import { describe, expect, it } from 'vitest'
import http from 'node:http'
import { createApp } from '../app.js'

type TestResponse = {
  statusCode: number
  body: string
}

function request(
  port: number,
  options: {
    path: string
    method: string
    headers?: Record<string, string>
    body?: string
  }
): Promise<TestResponse> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: options.path,
        method: options.method,
        headers: options.headers
      },
      (response) => {
        let body = ''
        response.setEncoding('utf8')
        response.on('data', (chunk) => {
          body += chunk
        })
        response.on('end', () => {
          resolve({
            statusCode: response.statusCode ?? 0,
            body
          })
        })
      }
    )

    req.on('error', reject)

    if (options.body) {
      req.write(options.body)
    }

    req.end()
  })
}

async function withServer<T>(run: (port: number) => Promise<T>): Promise<T> {
  const app = createApp()
  const server = app.listen(0, '127.0.0.1')

  await new Promise<void>((resolve, reject) => {
    server.once('listening', () => resolve())
    server.once('error', reject)
  })

  const address = server.address()

  if (!address || typeof address === 'string') {
    throw new Error('Server did not provide a TCP port')
  }

  try {
    return await run(address.port)
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
    })
  }
}

describe('backend security', () => {
  it('accepts a valid health request', async () => {
    await withServer(async (port) => {
      const response = await request(port, {
        path: '/api/health',
        method: 'GET',
        headers: { Host: '127.0.0.1' }
      })

      expect(response.statusCode).toBe(200)
      expect(JSON.parse(response.body)).toMatchObject({ status: 'ok' })
    })
  })

  it('accepts a valid local frontend Origin', async () => {
    await withServer(async (port) => {
      const response = await request(port, {
        path: '/api/health',
        method: 'GET',
        headers: {
          Host: '127.0.0.1',
          Origin: 'http://localhost:5173'
        }
      })

      expect(response.statusCode).toBe(200)
    })
  })

  it('rejects an invalid Host header', async () => {
    await withServer(async (port) => {
      const response = await request(port, {
        path: '/api/health',
        method: 'GET',
        headers: { Host: 'evil.example' }
      })

      expect(response.statusCode).toBe(403)
    })
  })

  it('rejects an invalid Origin header', async () => {
    await withServer(async (port) => {
      const response = await request(port, {
        path: '/api/health',
        method: 'GET',
        headers: {
          Host: '127.0.0.1',
          Origin: 'http://evil.example'
        }
      })

      expect(response.statusCode).toBe(403)
    })
  })

  it('rejects a state-changing request without an Origin', async () => {
    await withServer(async (port) => {
      const response = await request(port, {
        path: '/api/health',
        method: 'POST',
        headers: { Host: '127.0.0.1' }
      })

      expect(response.statusCode).toBe(403)
    })
  })
})
