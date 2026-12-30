import crypto from 'node:crypto'
import type { NextFunction, Request, Response } from 'express'
import type { Config } from '../config.js'
import { sessionStore } from '../services/sessionStore.js'
import { userStore } from '../services/userStore.js'

declare global {
  namespace Express {
    interface Request {
      ownerId?: string
    }
  }
}

type HeaderSource = {
  headers: Record<string, string | string[] | undefined>
}

function getHeader(request: HeaderSource, name: string): string | undefined {
  const value = request.headers[name]
  if (typeof value === 'string') {
    return value
  }
  if (Array.isArray(value) && value.length > 0) {
    return value[0]
  }
  return undefined
}

export function extractAuthToken(request: HeaderSource): string | undefined {
  const authorization = getHeader(request, 'authorization')
  if (authorization) {
    if (authorization.toLowerCase().startsWith('bearer ')) {
      return authorization.slice(7).trim()
    }
    return authorization.trim()
  }

  return (
    getHeader(request, 'x-auth-token') ??
    getHeader(request, 'x-api-token') ??
    getHeader(request, 'x-browsermind-token')
  )?.trim()
}

export function getAllowedAuthTokens(): string[] {
  const raw = process.env.AUTH_TOKEN?.trim()
  if (!raw) {
    return []
  }
  return raw
    .split(',')
    .map((token) => token.trim())
    .filter(Boolean)
}

function ownerIdForToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex')
}

function parseCookies(header: string | string[] | undefined): Record<string, string> {
  const result: Record<string, string> = {}
  const raw = Array.isArray(header) ? header[0] : header
  if (!raw) return result
  for (const part of raw.split(';')) {
    const [name, ...value] = part.trim().split('=')
    if (name) result[name] = decodeURIComponent(value.join('='))
  }
  return result
}

export function authValidation(config: Config) {
  const allowedTokens = getAllowedAuthTokens()

  return (request: Request, response: Response, next: NextFunction): void => {
    if (request.path === '/api/health' || request.path.startsWith('/api/auth/')) {
      request.ownerId = 'anonymous'
      next()
      return
    }

    const cookies = parseCookies(request.headers.cookie)
    const sessionId = cookies.browsermind_session
    const sessionUserId = sessionId ? sessionStore.get(sessionId) : null
    if (sessionUserId) {
      request.ownerId = `user:${sessionUserId}`
      next()
      return
    }

    if (allowedTokens.length === 0) {
      if (userStore.hasUsers()) {
        response.status(401).json({ error: 'Authentication required' })
        return
      }
      request.ownerId = 'anonymous'
      next()
      return
    }

    const presented = extractAuthToken(request)
    if (!presented || !allowedTokens.includes(presented)) {
      response.status(401).json({ error: 'Invalid or missing auth token' })
      return
    }

    request.ownerId = ownerIdForToken(presented)
    next()
  }
}

export function getOwnerId(request: { ownerId?: string }): string {
  return request.ownerId || 'anonymous'
}

export function hashAuthToken(token: string): string {
  return ownerIdForToken(token)
}
