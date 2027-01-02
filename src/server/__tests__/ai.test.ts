import { beforeEach, describe, expect, it, vi } from 'vitest'
import http from 'node:http'
import { createApp } from '../app.js'
import { getTimeoutMs } from '../services/geminiProvider.js'

const { generateContentMock } = vi.hoisted(() => ({
  generateContentMock: vi.fn()
}))

vi.stubGlobal(
  'fetch',
  vi.fn(async (_url: unknown, init?: { signal?: AbortSignal }) => {
    const signal = init?.signal
    const mockPromise = Promise.resolve().then(() => generateContentMock())
    let result: { text?: string } | undefined
    if (signal) {
      const abortPromise = new Promise<never>((_, reject) => {
        if (signal.aborted) {
          reject(new DOMException('Aborted', 'AbortError'))
        }
        signal.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true }
        )
      })
      result = (await Promise.race([mockPromise, abortPromise])) as
        | { text?: string }
        | undefined
    } else {
      result = (await mockPromise) as { text?: string } | undefined
    }
    const text = result?.text ?? ''
    return new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text }] } }]
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )
  })
)

type TestResponse = { statusCode: number; body: string }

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
          resolve({ statusCode: response.statusCode ?? 0, body })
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

const headers = {
  Host: '127.0.0.1',
  Origin: 'http://localhost:5173',
  'Content-Type': 'application/json'
}

describe('Gemini provider endpoint', () => {
  beforeEach(() => {
    process.env.GEMINI_API_KEY = 'test-key'
    process.env.GEMINI_MODEL = 'gemini-helium'
    process.env.GEMINI_TIMEOUT_MS = '10'
    generateContentMock.mockReset()
  })

  it('returns a model response for a valid prompt', async () => {
    generateContentMock.mockResolvedValue({
      text: JSON.stringify({ response: 'Hello from Gemini' })
    })

    await withServer(async (port) => {
      const response = await request(port, {
        path: '/api/ai/prompt/consent',
        method: 'POST',
        headers,
        body: JSON.stringify({ prompt: 'Say hello' })
      })

      expect(response.statusCode).toBe(200)
      expect(JSON.parse(response.body)).toMatchObject({
        response: 'Hello from Gemini',
        model: 'gemini-helium'
      })
    })
  })

  it('rejects malformed JSON from the model', async () => {
    generateContentMock.mockResolvedValue({ text: '{not json}' })

    await withServer(async (port) => {
      const response = await request(port, {
        path: '/api/ai/prompt/consent',
        method: 'POST',
        headers,
        body: JSON.stringify({ prompt: 'Say hello' })
      })

      expect(response.statusCode).toBe(502)
      expect(JSON.parse(response.body)).toMatchObject({ code: 'invalid_ai_response' })
    })
  })

  it('rejects a missing response field', async () => {
    generateContentMock.mockResolvedValue({ text: JSON.stringify({ answer: 'hello' }) })

    await withServer(async (port) => {
      const response = await request(port, {
        path: '/api/ai/prompt/consent',
        method: 'POST',
        headers,
        body: JSON.stringify({ prompt: 'Say hello' })
      })

      expect(response.statusCode).toBe(502)
      expect(JSON.parse(response.body)).toMatchObject({ code: 'invalid_ai_response' })
    })
  })

  it('rejects an unexpected response value', async () => {
    generateContentMock.mockResolvedValue({ text: JSON.stringify({ response: 42 }) })

    await withServer(async (port) => {
      const response = await request(port, {
        path: '/api/ai/prompt/consent',
        method: 'POST',
        headers,
        body: JSON.stringify({ prompt: 'Say hello' })
      })

      expect(response.statusCode).toBe(502)
      expect(JSON.parse(response.body)).toMatchObject({ code: 'invalid_ai_response' })
    })
  })

  it('rejects an empty prompt', async () => {
    await withServer(async (port) => {
      const response = await request(port, {
        path: '/api/ai/prompt/consent',
        method: 'POST',
        headers,
        body: JSON.stringify({ prompt: '   ' })
      })

      expect(response.statusCode).toBe(400)
      expect(generateContentMock).not.toHaveBeenCalled()
    })
  })

  it('rejects a non-object body', async () => {
    await withServer(async (port) => {
      const response = await request(port, {
        path: '/api/ai/prompt/consent',
        method: 'POST',
        headers,
        body: JSON.stringify('not an object')
      })

      expect(response.statusCode).toBe(400)
      expect(generateContentMock).not.toHaveBeenCalled()
    })
  })

  it('returns 503 when the API key is missing', async () => {
    delete process.env.GEMINI_API_KEY

    await withServer(async (port) => {
      const response = await request(port, {
        path: '/api/ai/prompt/consent',
        method: 'POST',
        headers,
        body: JSON.stringify({ prompt: 'Say hello' })
      })

      expect(response.statusCode).toBe(503)
      expect(JSON.parse(response.body)).toMatchObject({ code: 'missing_key' })
      expect(generateContentMock).not.toHaveBeenCalled()
    })
  })

  it('uses the default 60-second timeout when no timeout is configured', () => {
    delete process.env.GEMINI_TIMEOUT_MS
    expect(getTimeoutMs()).toBe(60_000)
  })

  it('caps a configured timeout at 120 seconds', () => {
    process.env.GEMINI_TIMEOUT_MS = '999999'
    expect(getTimeoutMs()).toBe(120_000)
  })

  it('returns 504 on timeout', async () => {
    generateContentMock.mockReturnValue(new Promise(() => {}))

    await withServer(async (port) => {
      const response = await request(port, {
        path: '/api/ai/prompt/consent',
        method: 'POST',
        headers,
        body: JSON.stringify({ prompt: 'Say hello' })
      })

      expect(response.statusCode).toBe(504)
      const body = JSON.parse(response.body)
      expect(body).toMatchObject({ code: 'timeout' })
      expect(body.error).toBe('Gemini request timed out')
    })

    expect(generateContentMock).toHaveBeenCalledTimes(1)
  })

  it('returns 504 after the configured 30-second timeout without retrying', async () => {
    process.env.GEMINI_TIMEOUT_MS = '30000'
    generateContentMock.mockReturnValue(new Promise(() => {}))

    await withServer(async (port) => {
      const response = await request(port, {
        path: '/api/ai/prompt/consent',
        method: 'POST',
        headers,
        body: JSON.stringify({ prompt: 'Say hello' })
      })

      expect(response.statusCode).toBe(504)
      expect(JSON.parse(response.body)).toMatchObject({ code: 'timeout' })
    })

    expect(generateContentMock).toHaveBeenCalledTimes(1)
  })

  it('retries once after temporary service unavailability', async () => {
    generateContentMock
      .mockRejectedValueOnce({ status: 503, message: 'high demand' })
      .mockResolvedValueOnce({
        text: JSON.stringify({ response: 'Recovered from Gemini' })
      })

    await withServer(async (port) => {
      const response = await request(port, {
        path: '/api/ai/prompt/consent',
        method: 'POST',
        headers,
        body: JSON.stringify({ prompt: 'Say hello' })
      })

      expect(response.statusCode).toBe(200)
      expect(JSON.parse(response.body)).toMatchObject({
        response: 'Recovered from Gemini',
        model: 'gemini-helium'
      })
    })

    expect(generateContentMock).toHaveBeenCalledTimes(2)
  })

  it('fails after one bounded retry', async () => {
    generateContentMock.mockRejectedValue({ status: 503, message: 'high demand' })

    await withServer(async (port) => {
      const response = await request(port, {
        path: '/api/ai/prompt/consent',
        method: 'POST',
        headers,
        body: JSON.stringify({ prompt: 'Say hello' })
      })

      expect(response.statusCode).toBe(503)
      expect(JSON.parse(response.body)).toMatchObject({ code: 'service_unavailable' })
    })

    expect(generateContentMock).toHaveBeenCalledTimes(2)
  })

  it('returns 429 on rate limit', async () => {
    generateContentMock.mockRejectedValue({ status: 429, message: 'rate limit exceeded' })

    await withServer(async (port) => {
      const response = await request(port, {
        path: '/api/ai/prompt/consent',
        method: 'POST',
        headers,
        body: JSON.stringify({ prompt: 'Say hello' })
      })

      expect(response.statusCode).toBe(429)
      expect(JSON.parse(response.body)).toMatchObject({ code: 'rate_limit' })
    })
  })

  it('returns 503 on temporary service unavailability', async () => {
    generateContentMock.mockRejectedValue({ status: 503, message: 'high demand' })

    await withServer(async (port) => {
      const response = await request(port, {
        path: '/api/ai/prompt/consent',
        method: 'POST',
        headers,
        body: JSON.stringify({ prompt: 'Say hello' })
      })

      expect(response.statusCode).toBe(503)
      expect(JSON.parse(response.body)).toMatchObject({ code: 'service_unavailable' })
    })
  })

  it('returns 502 on API error', async () => {
    generateContentMock.mockRejectedValue(new Error('upstream failure'))

    await withServer(async (port) => {
      const response = await request(port, {
        path: '/api/ai/prompt/consent',
        method: 'POST',
        headers,
        body: JSON.stringify({ prompt: 'Say hello' })
      })

      expect(response.statusCode).toBe(502)
      expect(JSON.parse(response.body)).toMatchObject({ code: 'api_error' })
    })
  })

  it('returns 502 for an empty model response', async () => {
    generateContentMock.mockResolvedValue({})

    await withServer(async (port) => {
      const response = await request(port, {
        path: '/api/ai/prompt/consent',
        method: 'POST',
        headers,
        body: JSON.stringify({ prompt: 'Say hello' })
      })

      expect(response.statusCode).toBe(502)
      expect(JSON.parse(response.body)).toMatchObject({ code: 'empty_response' })
    })
  })

  it('does not expose an API key in the response', async () => {
    process.env.GEMINI_API_KEY = 'super-secret-key'
    generateContentMock.mockResolvedValue({
      text: JSON.stringify({ response: 'Hello from Gemini' })
    })

    await withServer(async (port) => {
      const response = await request(port, {
        path: '/api/ai/prompt/consent',
        method: 'POST',
        headers,
        body: JSON.stringify({ prompt: 'Say hello' })
      })

      expect(response.statusCode).toBe(200)
      expect(response.body).not.toContain('super-secret-key')
    })
  })

  it('logs safe diagnostic details on Gemini failure', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    generateContentMock.mockRejectedValue({ status: 503, message: 'high demand' })

    await withServer(async (port) => {
      const response = await request(port, {
        path: '/api/ai/prompt/consent',
        method: 'POST',
        headers,
        body: JSON.stringify({ prompt: 'Say hello' })
      })

      expect(response.statusCode).toBe(503)
    })

    const logged = consoleSpy.mock.calls.map((call) => call.join(' ')).join('\n')
    expect(logged).toContain('errorType=service_unavailable')
    expect(logged).toContain('httpStatus=503')
    expect(logged).toContain('elapsedMs=')
    expect(logged).toContain('retryCount=')
    expect(logged).not.toContain('super-secret-key')
    consoleSpy.mockRestore()
  })
})
