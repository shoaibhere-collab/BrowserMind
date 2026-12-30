import express from 'express'
import { userStore, verifyPassword } from '../services/userStore.js'
import { sessionStore } from '../services/sessionStore.js'

function parseCookies(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {}
  if (!header) return result
  for (const part of header.split(';')) {
    const [name, ...value] = part.trim().split('=')
    if (name) result[name] = decodeURIComponent(value.join('='))
  }
  return result
}

function sessionTtlSeconds(): number {
  const raw = Number(process.env.SESSION_TTL_MS ?? 24 * 60 * 60 * 1000)
  const ms = Number.isFinite(raw) && raw > 0 ? raw : 24 * 60 * 60 * 1000
  return Math.floor(ms / 1000)
}

function setSessionCookie(response: express.Response, sessionId: string): void {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : ''
  response.setHeader(
    'Set-Cookie',
    `browsermind_session=${sessionId}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${sessionTtlSeconds()}${secure}`
  )
}

function clearSessionCookie(response: express.Response): void {
  response.setHeader(
    'Set-Cookie',
    'browsermind_session=; HttpOnly; Path=/; Max-Age=0'
  )
}

function validRegistration(body: any): body is { username: string; password: string } {
  return (
    typeof body?.username === 'string' &&
    typeof body?.password === 'string' &&
    body.username.trim().length >= 3 &&
    body.username.trim().length <= 32 &&
    /^[a-zA-Z0-9_]+$/.test(body.username.trim()) &&
    body.password.length >= 8
  )
}

export function createAuthRouter() {
  const router = express.Router()

  router.post('/register', async (request, response) => {
    if (!validRegistration(request.body)) {
      response.status(400).json({ error: 'Invalid registration details' })
      return
    }
    const username = request.body.username.trim()
    const password = request.body.password
    const user = userStore.createUser(username, password)
    if (!user) {
      response.status(400).json({ error: 'Invalid registration details' })
      return
    }
    const sessionId = sessionStore.create(user.id)
    setSessionCookie(response, sessionId)
    response.status(201).json({ user: { id: user.id, username: user.username } })
  })

  router.post('/login', async (request, response) => {
    const username = typeof request.body?.username === 'string' ? request.body.username.trim() : ''
    const password = typeof request.body?.password === 'string' ? request.body.password : ''
    const user = userStore.findByUsername(username)
    if (!user || !verifyPassword(password, user.passwordHash)) {
      response.status(401).json({ error: 'Invalid credentials' })
      return
    }
    const sessionId = sessionStore.create(user.id)
    setSessionCookie(response, sessionId)
    response.status(200).json({ user: { id: user.id, username: user.username } })
  })

  router.post('/logout', (request, response) => {
    const cookies = parseCookies(request.headers.cookie)
    const sessionId = cookies.browsermind_session
    if (sessionId) sessionStore.destroy(sessionId)
    clearSessionCookie(response)
    response.status(204).send()
  })

  router.get('/me', (request, response) => {
    const cookies = parseCookies(request.headers.cookie)
    const sessionId = cookies.browsermind_session
    const userId = sessionId ? sessionStore.get(sessionId) : null
    if (!userId) {
      response.status(401).json({ error: 'Unauthorized' })
      return
    }
    const user = userStore.findById(userId)
    if (!user) {
      response.status(401).json({ error: 'Unauthorized' })
      return
    }
    response.status(200).json({ user: { id: user.id, username: user.username } })
  })

  return router
}
