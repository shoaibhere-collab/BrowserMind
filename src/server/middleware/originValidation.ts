import type { NextFunction, Request, Response } from 'express'
import type { Config } from '../config.js'

function parseList(value: string | undefined): string[] {
  if (!value) {
    return []
  }
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
}

export function getAllowedOrigins(config: Config): Set<string> {
  const origins = new Set<string>([
    `http://127.0.0.1:${config.port}`,
    `http://localhost:${config.port}`,
    'http://127.0.0.1:5173',
    'http://localhost:5173'
  ])

  for (const origin of parseList(process.env.ALLOWED_ORIGINS)) {
    origins.add(origin)
  }

  if (process.env.FRONTEND_URL?.trim()) {
    origins.add(process.env.FRONTEND_URL.trim())
  }

  return origins
}

export function originValidation(config: Config) {
  const allowedOrigins = getAllowedOrigins(config)

  return (request: Request, response: Response, next: NextFunction): void => {
    const origin = request.headers.origin

    if (origin !== undefined) {
      if (
        Array.isArray(origin) ||
        typeof origin !== 'string' ||
        origin === 'null' ||
        !allowedOrigins.has(origin)
      ) {
        response.status(403).json({ error: 'Invalid Origin header' })
        return
      }
    }

    const stateChangingMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
    if (stateChangingMethods.has(request.method)) {
      if (typeof origin !== 'string' || !allowedOrigins.has(origin)) {
        response.status(403).json({ error: 'Invalid Origin header' })
        return
      }
    }

    next()
  }
}
