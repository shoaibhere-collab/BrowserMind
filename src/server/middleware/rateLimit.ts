import type { NextFunction, Request, Response } from 'express'

type Bucket = { count: number; resetAt: number }

const buckets = new Map<string, Bucket>()

function parseNumber(value: string | undefined, fallback: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

export function rateLimit(options: { windowMs?: number; max?: number } = {}) {
  const windowMs = options.windowMs ?? parseNumber(process.env.RATE_LIMIT_WINDOW_MS, 60_000)
  const max = options.max ?? parseNumber(process.env.RATE_LIMIT_MAX, 1000)

  return (request: Request, response: Response, next: NextFunction): void => {
    const key = `${request.ip}:${request.path}`
    const now = Date.now()
    const bucket = buckets.get(key)

    if (!bucket || bucket.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + windowMs })
      next()
      return
    }

    bucket.count += 1
    if (bucket.count > max) {
      response.status(429).json({ error: 'Too many requests' })
      return
    }

    next()
  }
}

export function resetRateLimits(): void {
  buckets.clear()
}
