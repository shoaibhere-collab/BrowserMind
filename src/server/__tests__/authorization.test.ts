import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import http from 'node:http'
import { createApp } from '../app.js'
import { taskManager } from '../services/taskLifecycle.js'
import { artifactService } from '../services/artifactService.js'

type TestResponse = { statusCode: number; body: string }

function request(
  port: number,
  options: { path: string; method: string; headers?: Record<string, string>; body?: string }
): Promise<TestResponse> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: options.path, method: options.method, headers: options.headers },
      (response) => {
        let body = ''
        response.setEncoding('utf8')
        response.on('data', (chunk) => (body += chunk))
        response.on('end', () => resolve({ statusCode: response.statusCode ?? 0, body }))
      }
    )
    req.on('error', reject)
    if (options.body) req.write(options.body)
    req.end()
  })
}

async function withServer<T>(run: (port: number) => Promise<T>): Promise<T> {
  await taskManager.clearTasks()
  await artifactService['metadata'].clear().catch(() => undefined)
  const app = createApp({ taskManager })
  const server = app.listen(0, '127.0.0.1')
  await new Promise<void>((resolve, reject) => {
    server.once('listening', () => resolve())
    server.once('error', reject)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no port')
  try {
    return await run(address.port)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

describe('cross-user authorization', () => {
  const originalAuthToken = process.env.AUTH_TOKEN

  beforeEach(() => {
    process.env.AUTH_TOKEN = 'user-a-token,user-b-token'
  })

  afterEach(() => {
    if (originalAuthToken === undefined) delete process.env.AUTH_TOKEN
    else process.env.AUTH_TOKEN = originalAuthToken
  })

  it('denies cross-user task and artifact access', async () => {
    await withServer(async (port) => {
      const host = '127.0.0.1'
      const create = await request(port, {
        path: '/api/tasks',
        method: 'POST',
        headers: {
          Host: host,
          Origin: 'http://localhost:5173',
          Authorization: 'Bearer user-a-token',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ task: 'secret task' })
      })
      expect(create.statusCode).toBe(201)
      const taskId = JSON.parse(create.body).taskId as string

      const crossGet = await request(port, {
        path: `/api/tasks/${taskId}`,
        method: 'GET',
        headers: { Host: host, Authorization: 'Bearer user-b-token' }
      })
      expect(crossGet.statusCode).toBe(404)

      const artifact = await request(port, {
        path: `/api/tasks/${taskId}/artifacts`,
        method: 'POST',
        headers: {
          Host: host,
          Origin: 'http://localhost:5173',
          Authorization: 'Bearer user-a-token',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ fileName: 'secret.txt', content: 'secret' })
      })
      expect(artifact.statusCode).toBe(201)
      const artifactId = JSON.parse(artifact.body).artifact.id as string

      const crossArtifact = await request(port, {
        path: `/api/tasks/${taskId}/artifacts/${artifactId}`,
        method: 'GET',
        headers: { Host: host, Authorization: 'Bearer user-b-token' }
      })
      expect(crossArtifact.statusCode).toBe(404)

      const crossDownload = await request(port, {
        path: `/api/tasks/${taskId}/artifacts/${artifactId}/download`,
        method: 'GET',
        headers: { Host: host, Authorization: 'Bearer user-b-token' }
      })
      expect(crossDownload.statusCode).toBe(404)
    })
  })
})
