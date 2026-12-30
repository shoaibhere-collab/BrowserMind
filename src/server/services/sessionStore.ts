import crypto from 'node:crypto'

interface Session {
  userId: string
  expiresAt: number
}

function sessionTtlMs(): number {
  return Number(process.env.SESSION_TTL_MS ?? 24 * 60 * 60 * 1000)
}

class SessionStore {
  private sessions = new Map<string, Session>()

  create(userId: string): string {
    const id = crypto.randomBytes(32).toString('hex')
    this.sessions.set(id, { userId, expiresAt: Date.now() + sessionTtlMs() })
    return id
  }

  get(sessionId: string): string | null {
    const session = this.sessions.get(sessionId)
    if (!session) return null
    if (Date.now() > session.expiresAt) {
      this.sessions.delete(sessionId)
      return null
    }
    return session.userId
  }

  destroy(sessionId: string): void {
    this.sessions.delete(sessionId)
  }

  clear(): void {
    this.sessions.clear()
  }
}

export const sessionStore = new SessionStore()
