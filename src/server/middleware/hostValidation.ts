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

export function getAllowedHosts(config: Config): Set<string> {
  const hosts = new Set<string>([
    '127.0.0.1',
    'localhost',
    `127.0.0.1:${config.port}`,
    `localhost:${config.port}`
  ])

  for (const host of parseList(process.env.ALLOWED_HOSTS)) {
    hosts.add(host)
    if (!host.includes(':')) {
      hosts.add(`${host}:${config.port}`)
    }
  }

  if (process.env.PUBLIC_HOST?.trim()) {
    const publicHost = process.env.PUBLIC_HOST.trim()
    hosts.add(publicHost)
    if (!publicHost.includes(':')) {
      hosts.add(`${publicHost}:${config.port}`)
    }
  }

  return hosts
}

export function hostValidation(config: Config) {
  const allowedHosts = getAllowedHosts(config)

  return (request: Request, response: Response, next: NextFunction): void => {
    const host = request.headers.host

    if (typeof host !== 'string' || !allowedHosts.has(host)) {
      response.status(403).json({ error: 'Invalid Host header' })
      return
    }

    next()
  }
}
