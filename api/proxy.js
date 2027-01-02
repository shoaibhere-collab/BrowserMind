const DEFAULT_ORIGINS = [
  'https://browsermind-frontend.vercel.app',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'http://localhost:5173',
  'http://127.0.0.1:5173'
]

const STATE_CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const MAX_BODY_BYTES = 128 * 1024

function parseList(value) {
  if (!value) return []
  return String(value)
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
}

function allowedOrigins() {
  const origins = new Set(DEFAULT_ORIGINS)
  for (const origin of parseList(process.env.ALLOWED_ORIGINS)) origins.add(origin)
  if (process.env.FRONTEND_URL && process.env.FRONTEND_URL.trim()) {
    origins.add(process.env.FRONTEND_URL.trim())
  }
  return origins
}

function headerValue(request, name) {
  const value = request.headers[name]
  return Array.isArray(value) ? value[0] : value
}

function sourceOrigin(request) {
  const origin = headerValue(request, 'origin')
  if (typeof origin === 'string' && origin.trim()) return origin.trim()
  const referer = headerValue(request, 'referer')
  if (typeof referer === 'string' && referer.trim()) {
    try {
      return new URL(referer).origin
    } catch {
      return null
    }
  }
  return null
}

function sendJson(response, status, payload) {
  response.statusCode = status
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.setHeader('Cache-Control', 'no-store')
  response.end(JSON.stringify(payload))
}

async function readBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > MAX_BODY_BYTES) {
      throw new Error('Request body is too large')
    }
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

export default async function handler(request, response) {
  const method = String(request.method || 'GET').toUpperCase()
  const requestUrl = new URL(request.url || '/', 'http://localhost')
  let pathname = requestUrl.pathname
  if (pathname === '/api/proxy') {
    const requestedPath = requestUrl.searchParams.get('path')
    if (typeof requestedPath === 'string' && requestedPath.trim()) {
      pathname = requestedPath.startsWith('/') ? requestedPath : `/${requestedPath}`
    }
  }

  if (!pathname.startsWith('/api/')) {
    sendJson(response, 404, { error: 'Not found' })
    return
  }

  const isHealth = pathname === '/api/health'
  if (!isHealth) {
    const source = sourceOrigin(request)
    const allowed = allowedOrigins()
    if (source && !allowed.has(source)) {
      sendJson(response, 403, { error: 'Invalid Origin header' })
      return
    }
    if (STATE_CHANGING.has(method)) {
      const origin = headerValue(request, 'origin')
      if (typeof origin !== 'string' || !allowed.has(origin)) {
        sendJson(response, 403, { error: 'Invalid Origin header' })
        return
      }
    } else if (!source) {
      sendJson(response, 403, { error: 'Invalid Origin header' })
      return
    }
  }

  const workerBase = (process.env.WORKER_BASE_URL || 'https://browsermind-worker.browsermind.workers.dev').replace(/\/+$/, '')
  const target = new URL(`${workerBase}${pathname}${requestUrl.search}`)
  const headers = new Headers()
  for (const name of [
    'accept',
    'content-type',
    'origin',
    'referer',
    'user-agent',
    'sec-fetch-site',
    'sec-fetch-mode',
    'sec-fetch-dest'
  ]) {
    const value = headerValue(request, name)
    if (typeof value === 'string' && value) headers.set(name, value)
  }
  const token = process.env.AUTH_TOKEN?.trim()
  if (token) {
    headers.set('authorization', `Bearer ${token}`)
  }

  let body
  if (method !== 'GET' && method !== 'HEAD') {
    try {
      body = await readBody(request)
    } catch (error) {
      sendJson(response, 413, { error: error instanceof Error ? error.message : 'Request body is too large' })
      return
    }
  }

  let upstream
  try {
    upstream = await fetch(target, {
      method,
      headers,
      body: body && body.length > 0 ? body : undefined,
      redirect: 'manual'
    })
  } catch {
    sendJson(response, 502, { error: 'Backend unavailable' })
    return
  }

  response.statusCode = upstream.status
  for (const name of ['content-type', 'cache-control', 'www-authenticate', 'retry-after']) {
    const value = upstream.headers.get(name)
    if (value) response.setHeader(name, value)
  }
  const payload = Buffer.from(await upstream.arrayBuffer())
  response.end(payload)
}
