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
          resolve({
            statusCode: response.statusCode ?? 0,
            body,
            cookie: response.headers['set-cookie']?.[0]
          })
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
})

describe('user authentication', () => {
  it('registers and logs in a user', async () => {
    await withServer(async (port) => {
      const host = '127.0.0.1'
      const register = await request(port, {
        path: '/api/auth/register',
        method: 'POST',
        headers: { Host: host, Origin: 'http://localhost:5173', 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'alice', password: 'password123' })
      })
      expect(register.statusCode).toBe(201)
      expect(register.cookie).toContain('browsermind_session')

      const login = await request(port, {
        path: '/api/auth/login',
        method: 'POST',
        headers: { Host: host, Origin: 'http://localhost:5173', 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'alice', password: 'password123' })
      })
      expect(login.statusCode).toBe(200)
    })
  })

  it('rejects invalid credentials without revealing account existence', async () => {
    await withServer(async (port) => {
      const host = '127.0.0.1'
      await request(port, {
        path: '/api/auth/register',
        method: 'POST',
        headers: { Host: host, Origin: 'http://localhost:5173', 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'alice', password: 'password123' })
      })
      const unknown = await request(port, {
        path: '/api/auth/login',
        method: 'POST',
        headers: { Host: host, Origin: 'http://localhost:5173', 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'bob', password: 'password123' })
      })
      const wrong = await request(port, {
        path: '/api/auth/login',
        method: 'POST',
        headers: { Host: host, Origin: 'http://localhost:5173', 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'alice', password: 'wrongpassword' })
      })
      expect(unknown.statusCode).toBe(401)
      expect(wrong.statusCode).toBe(401)
      expect(unknown.body).toBe(wrong.body)
    })
  })

  it('expires sessions', async () => {
    process.env.SESSION_TTL_MS = '1'
    await withServer(async (port) => {
      const host = '127.0.0.1'
      const register = await request(port, {
        path: '/api/auth/register',
        method: 'POST',
        headers: { Host: host, Origin: 'http://localhost:5173', 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'alice', password: 'password123' })
      })
      const cookie = register.cookie?.split(';')[0]
      await new Promise((resolve) => setTimeout(resolve, 10))
      const me = await request(port, {
        path: '/api/auth/me',
        method: 'GET',
        headers: { Host: host, Cookie: cookie ?? '' }
      })
      expect(me.statusCode).toBe(401)
    })
    delete process.env.SESSION_TTL_MS
  })

  it('logs out and invalidates the session', async () => {
    await withServer(async (port) => {
      const host = '127.0.0.1'
      const register = await request(port, {
        path: '/api/auth/register',
        method: 'POST',
        headers: { Host: host, Origin: 'http://localhost:5173', 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'alice', password: 'password123' })
      })
      const cookie = register.cookie?.split(';')[0] ?? ''
      const logout = await request(port, {
        path: '/api/auth/logout',
        method: 'POST',
        headers: { Host: host, Origin: 'http://localhost:5173', Cookie: cookie }
      })
      expect(logout.statusCode).toBe(204)
      const me = await request(port, {
        path: '/api/auth/me',
        method: 'GET',
        headers: { Host: host, Cookie: cookie }
      })
      expect(me.statusCode).toBe(401)
    })
  })

  it('denies cross-user task access for authenticated users', async () => {
    await withServer(async (port) => {
      const host = '127.0.0.1'
      const regA = await request(port, {
        path: '/api/auth/register',
        method: 'POST',
        headers: { Host: host, Origin: 'http://localhost:5173', 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'alice', password: 'password123' })
      })
      const cookieA = regA.cookie?.split(';')[0] ?? ''
      const regB = await request(port, {
        path: '/api/auth/register',
        method: 'POST',
        headers: { Host: host, Origin: 'http://localhost:5173', 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'bob', password: 'password123' })
      })
      const cookieB = regB.cookie?.split(';')[0] ?? ''

      const create = await request(port, {
        path: '/api/tasks',
        method: 'POST',
        headers: { Host: host, Origin: 'http://localhost:5173', Cookie: cookieA, 'Content-Type': 'application/json' },
        body: JSON.stringify({ task: 'secret task' })
      })
      expect(create.statusCode).toBe(201)
      const taskId = JSON.parse(create.body).taskId as string

      const crossGet = await request(port, {
        path: `/api/tasks/${taskId}`,
        method: 'GET',
        headers: { Host: host, Cookie: cookieB }
      })
      expect(crossGet.statusCode).toBe(404)
    })
  })
})
