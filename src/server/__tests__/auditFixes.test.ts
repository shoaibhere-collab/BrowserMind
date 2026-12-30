import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import http from 'node:http'
import fs from 'node:fs'
import { createApp } from '../app.js'
import { taskManager } from '../services/taskLifecycle.js'
import { artifactService } from '../services/artifactService.js'
import { sessionStore } from '../services/sessionStore.js'
import { userStore } from '../services/userStore.js'

type TestResponse = { statusCode: number; body: string; cookie?: string }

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
        response.on('end', () =>
          resolve({ statusCode: response.statusCode ?? 0, body, cookie: response.headers['set-cookie']?.[0] })
        )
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
  sessionStore.clear()
  userStore.clear()
  const app = createApp()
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

const USERS_FILE = 'data/users.json'
let originalUsers: string | null = null

beforeEach(() => {
  originalUsers = fs.existsSync(USERS_FILE) ? fs.readFileSync(USERS_FILE, 'utf8') : null
  if (fs.existsSync(USERS_FILE)) fs.unlinkSync(USERS_FILE)
})

afterEach(() => {
  if (originalUsers === null) {
    if (fs.existsSync(USERS_FILE)) fs.unlinkSync(USERS_FILE)
  } else {
    fs.writeFileSync(USERS_FILE, originalUsers, 'utf8')
  }
  delete process.env.SESSION_TTL_MS
})

describe('audit fixes', () => {
  it('keeps .env.example free of a real Gemini key', () => {
    const content = fs.readFileSync('.env.example', 'utf8')
    expect(content).not.toMatch(/AQ\.[A-Za-z0-9_-]{20,}/)
    expect(content).toContain('your-gemini-api-key')
  })

  it('defaults server binding to localhost', () => {
    const content = fs.readFileSync('src/server/config.ts', 'utf8')
    expect(content).not.toContain("0.0.0.0")
    expect(content).toContain("127.0.0.1")
  })

  it('clears in-memory tasks through /api/data', async () => {
    await withServer(async (port) => {
      const host = '127.0.0.1'
      const created = await request(port, {
        path: '/api/tasks',
        method: 'POST',
        headers: { Host: host, Origin: 'http://localhost:5173', 'Content-Type': 'application/json' },
        body: JSON.stringify({ task: 'demo task' })
      })
      expect(created.statusCode).toBe(201)
      const taskId = JSON.parse(created.body).taskId as string

      const cleared = await request(port, {
        path: '/api/data/clear',
        method: 'POST',
        headers: { Host: host, Origin: 'http://localhost:5173' }
      })
      expect(cleared.statusCode).toBe(200)

      const after = await request(port, {
        path: `/api/tasks/${taskId}`,
        method: 'GET',
        headers: { Host: host, Origin: 'http://localhost:5173' }
      })
      expect(after.statusCode).toBe(404)
      expect(taskManager.getTask(taskId)).toBeUndefined()
    })
  })

  it('derives cookie Max-Age from SESSION_TTL_MS', async () => {
    process.env.SESSION_TTL_MS = '5000'
    await withServer(async (port) => {
      const host = '127.0.0.1'
      const register = await request(port, {
        path: '/api/auth/register',
        method: 'POST',
        headers: { Host: host, Origin: 'http://localhost:5173', 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'alice', password: 'password123' })
      })
      expect(register.statusCode).toBe(201)
      expect(register.cookie).toContain('Max-Age=5')
    })
  })
})
