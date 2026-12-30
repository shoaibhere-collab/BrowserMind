import { Router } from 'express'
import { taskHistoryStorage } from '../services/jsonStorage.js'
import { artifactService } from '../services/artifactService.js'
import { settingsStorage } from '../services/jsonStorage.js'
import { memoryConsentStorage } from '../services/consentStorage.js'
import type { TaskManager } from '../services/taskLifecycle.js'

export function createDataRouter(taskManager?: TaskManager): Router {
  const router = Router()

  const clearAll = async () => {
    if (taskManager) {
      await taskManager.clearTasks()
      await taskManager.flushPersistence()
    } else {
      await taskHistoryStorage.clear()
      await artifactService['metadata'].clear().catch(() => undefined)
    }
    await settingsStorage.delete().catch(() => undefined)
    try {
      if (typeof (memoryConsentStorage as any).clear === 'function') {
        await (memoryConsentStorage as any).clear()
      }
    } catch {
      // ignore
    }
  }

  const handler = async (_request: any, response: any, next: any) => {
    try {
      await clearAll()
      response.status(200).json({ deleted: true, cleared: true })
    } catch (error) {
      next(error)
    }
  }

  router.delete('/', handler)
  router.post('/', handler)
  router.post('/delete', handler)
  router.post('/clear', handler)
  router.delete('/all', handler)
  router.post('/all', handler)
  router.post('/delete-all', handler)
  router.delete('/local', handler)
  router.post('/local', handler)

  return router
}
