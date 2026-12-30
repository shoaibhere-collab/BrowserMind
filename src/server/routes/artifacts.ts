import { Router } from 'express'
import type { TaskManager } from '../services/taskLifecycle.js'
import { getOwnerId } from '../middleware/authValidation.js'
import {
  artifactService,
  type ArtifactRecord,
  type ArtifactService
} from '../services/artifactService.js'

function publicArtifact(record: ArtifactRecord) {
  const downloadUrl = `/api/tasks/${encodeURIComponent(record.taskId)}/artifacts/${encodeURIComponent(record.id)}/download`
  const previewUrl = `/api/tasks/${encodeURIComponent(record.taskId)}/artifacts/${encodeURIComponent(record.id)}/preview`
  return {
    ...record,
    downloadUrl,
    previewUrl,
    url: downloadUrl
  }
}

function sanitizeMimeType(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return undefined
  }
  return value.trim()
}

function decodeContent(body: any): Buffer | string {
  const candidates = [
    body?.contentBase64,
    body?.dataBase64,
    body?.base64,
    body?.content,
    body?.data,
    body?.file,
    body?.text
  ]

  for (const candidate of candidates) {
    if (typeof candidate === 'string') {
      if (candidate.trim().length === 0) {
        continue
      }
      // Treat obvious base64 as base64.
      if (/^[A-Za-z0-9+/\r\n]+=*$/.test(candidate.trim()) && candidate.trim().length % 4 === 0) {
        try {
          return Buffer.from(candidate.trim(), 'base64')
        } catch {
          // fall through
        }
      }
      // If the field is named base64/contentBase64, force base64.
      return candidate
    }
    if (candidate && typeof candidate === 'object') {
      return JSON.stringify(candidate)
    }
  }

  return Buffer.alloc(0)
}

export function createArtifactRouter(
  taskManager?: TaskManager,
  service: ArtifactService = artifactService
): Router {
  const router = Router()

  function taskExists(taskId: string): boolean {
    if (!taskManager) {
      return true
    }
    return Boolean(taskManager.getTask(taskId))
  }

  function taskAccessible(taskId: string, ownerId: string): boolean {
    if (!taskManager) {
      return true
    }
    return Boolean(taskManager.getTaskForOwner(taskId, ownerId))
  }

  async function findArtifact(taskId: string | undefined, idOrName: string) {
    if (taskId) {
      const direct = await service.getForTask(taskId, idOrName)
      if (direct) return direct
      const records = await service.list(taskId)
      return records.find((record) => record.fileName === idOrName)
    }
    const all = await service['metadata'].list()
    const direct = all.find((record) => record.id === idOrName)
    if (direct) return direct
    return all.find((record) => record.fileName === idOrName)
  }

  // List artifacts for a task.
  router.get('/tasks/:taskId/artifacts', async (request, response, next) => {
    try {
      const taskId = String(request.params.taskId)
      const ownerId = getOwnerId(request)
      if (!taskAccessible(taskId, ownerId)) {
        response.status(404).json({ error: 'task not found' })
        return
      }
      const records = await service.list(taskId)
      response.json({ taskId, artifacts: records.map(publicArtifact) })
    } catch (error) {
      next(error)
    }
  })

  // Create/upload an artifact for a task.
  router.post('/tasks/:taskId/artifacts', async (request, response, next) => {
    try {
      const taskId = String(request.params.taskId)
      const ownerId = getOwnerId(request)
      if (!taskAccessible(taskId, ownerId)) {
        response.status(404).json({ error: 'task not found' })
        return
      }
      const body = request.body ?? {}
      const fileName =
        typeof body.fileName === 'string' && body.fileName.trim().length > 0
          ? body.fileName
          : typeof body.name === 'string' && body.name.trim().length > 0
            ? body.name
            : typeof body.filename === 'string' && body.filename.trim().length > 0
              ? body.filename
              : 'artifact.txt'

      const record = await service.create({
        taskId,
        ownerId,
        fileName,
        mimeType: sanitizeMimeType(body.mimeType ?? body.contentType ?? body.type),
        data: decodeContent(body),
        kind: typeof body.kind === 'string' ? body.kind : 'file'
      })

      response.status(201).json({ taskId, artifact: publicArtifact(record) })
    } catch (error) {
      next(error)
    }
  })

  // Get artifact metadata.
  router.get('/tasks/:taskId/artifacts/:artifactId', async (request, response, next) => {
    try {
      const taskId = String(request.params.taskId)
      const artifactId = String(request.params.artifactId)
      const ownerId = getOwnerId(request)
      if (!taskAccessible(taskId, ownerId)) {
        response.status(404).json({ error: 'task not found' })
        return
      }
      const record = await service.getForTask(taskId, artifactId)
      if (!record) {
        // Fall back to file-name lookup.
        const byName = (await service.list(taskId)).find((item) => item.fileName === artifactId)
        if (!byName) {
          response.status(404).json({ error: 'artifact not found' })
          return
        }
        response.json({ taskId, artifact: publicArtifact(byName) })
        return
      }
      response.json({ taskId, artifact: publicArtifact(record) })
    } catch (error) {
      next(error)
    }
  })

  // Preview (inline).
  router.get('/tasks/:taskId/artifacts/:artifactId/preview', async (request, response, next) => {
    try {
      const taskId = String(request.params.taskId)
      const artifactId = String(request.params.artifactId)
      const ownerId = getOwnerId(request)
      if (!taskAccessible(taskId, ownerId)) {
        response.status(404).json({ error: 'task not found' })
        return
      }
      const record = await findArtifact(taskId, artifactId)
      if (!record || record.taskId !== taskId) {
        response.status(404).json({ error: 'artifact not found' })
        return
      }
      const buffer = await service.readBufferForTask(taskId, record.id)
      response.setHeader('Content-Type', record.mimeType)
      response.setHeader('Content-Disposition', `inline; filename="${record.fileName}"`)
      response.send(buffer)
    } catch (error) {
      next(error)
    }
  })

  // Download.
  router.get('/tasks/:taskId/artifacts/:artifactId/download', async (request, response, next) => {
    try {
      const taskId = String(request.params.taskId)
      const artifactId = String(request.params.artifactId)
      const ownerId = getOwnerId(request)
      if (!taskAccessible(taskId, ownerId)) {
        response.status(404).json({ error: 'task not found' })
        return
      }
      const record = await findArtifact(taskId, artifactId)
      if (!record || record.taskId !== taskId) {
        response.status(404).json({ error: 'artifact not found' })
        return
      }
      const buffer = await service.readBufferForTask(taskId, record.id)
      response.setHeader('Content-Type', record.mimeType)
      response.setHeader('Content-Disposition', `attachment; filename="${record.fileName}"`)
      response.send(buffer)
    } catch (error) {
      next(error)
    }
  })

  // Content alias.
  router.get('/tasks/:taskId/artifacts/:artifactId/content', async (request, response, next) => {
    try {
      const taskId = String(request.params.taskId)
      const artifactId = String(request.params.artifactId)
      const ownerId = getOwnerId(request)
      if (!taskAccessible(taskId, ownerId)) {
        response.status(404).json({ error: 'task not found' })
        return
      }
      const record = await findArtifact(taskId, artifactId)
      if (!record || record.taskId !== taskId) {
        response.status(404).json({ error: 'artifact not found' })
        return
      }
      const buffer = await service.readBufferForTask(taskId, record.id)
      response.setHeader('Content-Type', record.mimeType)
      response.send(buffer)
    } catch (error) {
      next(error)
    }
  })

  // Delete artifact.
  router.delete('/tasks/:taskId/artifacts/:artifactId', async (request, response, next) => {
    try {
      const taskId = String(request.params.taskId)
      const artifactId = String(request.params.artifactId)
      const ownerId = getOwnerId(request)
      if (!taskAccessible(taskId, ownerId)) {
        response.status(404).json({ error: 'task not found' })
        return
      }
      const record = await findArtifact(taskId, artifactId)
      if (!record || record.taskId !== taskId) {
        response.status(404).json({ error: 'artifact not found' })
        return
      }
      const deleted = await service.deleteForTask(taskId, record.id)
      response.json({ deleted, taskId, artifactId: record.id })
    } catch (error) {
      next(error)
    }
  })

  // Global artifact access by id.
  router.get('/artifacts/:artifactId', async (request, response, next) => {
    try {
      const artifactId = String(request.params.artifactId)
      const record = await service.get(artifactId)
      if (!record) {
        response.status(404).json({ error: 'artifact not found' })
        return
      }
      const ownerId = getOwnerId(request)
      if (taskManager) {
        const task = taskManager.getTaskForOwner(record.taskId, ownerId)
        if (!task) {
          response.status(404).json({ error: 'task not found' })
          return
        }
      }
      response.json({ artifact: publicArtifact(record) })
    } catch (error) {
      next(error)
    }
  })

  router.get('/artifacts/:artifactId/download', async (request, response, next) => {
    try {
      const artifactId = String(request.params.artifactId)
      const record = await service.get(artifactId)
      if (!record) {
        response.status(404).json({ error: 'artifact not found' })
        return
      }
      const ownerId = getOwnerId(request)
      if (taskManager) {
        const task = taskManager.getTaskForOwner(record.taskId, ownerId)
        if (!task) {
          response.status(404).json({ error: 'task not found' })
          return
        }
      }
      const buffer = await service.readBuffer(record.id)
      response.setHeader('Content-Type', record.mimeType)
      response.setHeader('Content-Disposition', `attachment; filename="${record.fileName}"`)
      response.send(buffer)
    } catch (error) {
      next(error)
    }
  })

  router.get('/artifacts/:artifactId/preview', async (request, response, next) => {
    try {
      const artifactId = String(request.params.artifactId)
      const record = await service.get(artifactId)
      if (!record) {
        response.status(404).json({ error: 'artifact not found' })
        return
      }
      const ownerId = getOwnerId(request)
      if (taskManager) {
        const task = taskManager.getTaskForOwner(record.taskId, ownerId)
        if (!task) {
          response.status(404).json({ error: 'task not found' })
          return
        }
      }
      const buffer = await service.readBuffer(record.id)
      response.setHeader('Content-Type', record.mimeType)
      response.setHeader('Content-Disposition', `inline; filename="${record.fileName}"`)
      response.send(buffer)
    } catch (error) {
      next(error)
    }
  })

  router.delete('/artifacts/:artifactId', async (request, response, next) => {
    try {
      const artifactId = String(request.params.artifactId)
      const record = await service.get(artifactId)
      if (!record) {
        response.status(404).json({ error: 'artifact not found' })
        return
      }
      const ownerId = getOwnerId(request)
      if (taskManager) {
        const task = taskManager.getTaskForOwner(record.taskId, ownerId)
        if (!task) {
          response.status(404).json({ error: 'task not found' })
          return
        }
      }
      const deleted = await service.delete(record.id)
      response.json({ deleted, artifactId: record.id })
    } catch (error) {
      next(error)
    }
  })

  // Screenshots / files by name (best-effort).
  router.get('/screenshots/:name', async (request, response, next) => {
    try {
      const name = String(request.params.name)
      const all = await service['metadata'].list()
      const record = all.find((item) => item.fileName === name)
      if (!record) {
        response.status(404).json({ error: 'artifact not found' })
        return
      }
      const ownerId = getOwnerId(request)
      if (taskManager) {
        const task = taskManager.getTaskForOwner(record.taskId, ownerId)
        if (!task) {
          response.status(404).json({ error: 'task not found' })
          return
        }
      }
      const buffer = await service.readBuffer(record.id)
      response.setHeader('Content-Type', record.mimeType)
      response.setHeader('Content-Disposition', `inline; filename="${record.fileName}"`)
      response.send(buffer)
    } catch (error) {
      next(error)
    }
  })

  router.get('/files/:name', async (request, response, next) => {
    try {
      const name = String(request.params.name)
      const all = await service['metadata'].list()
      const record = all.find((item) => item.fileName === name)
      if (!record) {
        response.status(404).json({ error: 'artifact not found' })
        return
      }
      const ownerId = getOwnerId(request)
      if (taskManager) {
        const task = taskManager.getTaskForOwner(record.taskId, ownerId)
        if (!task) {
          response.status(404).json({ error: 'task not found' })
          return
        }
      }
      const buffer = await service.readBuffer(record.id)
      response.setHeader('Content-Type', record.mimeType)
      response.setHeader('Content-Disposition', `attachment; filename="${record.fileName}"`)
      response.send(buffer)
    } catch (error) {
      next(error)
    }
  })

  return router
}

export default createArtifactRouter
