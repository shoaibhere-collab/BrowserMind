process.env.BROWSERMIND_TEST_MODE = '1'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import http from 'node:http'
import { createApp } from '../app.js'
import { browserService } from '../services/browser.js'

const { generateContentMock } = vi.hoisted(() => ({ generateContentMock: vi.fn() }))

vi.stubGlobal(
  'fetch',
  vi.fn(async () => {
    const result = (await generateContentMock()) as { text?: string } | undefined
    const text = result?.text ?? ''
    return new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text }] } }]
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )
  })
)

const pageHtml = (title: string, body: string) =>
  `data:text/html,<html><head><title>${title}</title></head><body>${body}</body></html>`

function request(port: number, options: { path: string; method: string; body?: string }) {
  return new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: options.path,
        method: options.method,
        headers: {
          Host: '127.0.0.1',
          Origin: 'http://localhost:5173',
          'Content-Type': 'application/json'
        }
      },
      (response) => {
        let body = ''
        response.setEncoding('utf8')
        response.on('data', (chunk) => {
          body += chunk
        })
        response.on('end', () => resolve({ statusCode: response.statusCode ?? 0, body }))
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
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

describe('task execution flow after consent', () => {
  beforeEach(() => {
    process.env.GEMINI_API_KEY = 'test-key'
    process.env.GEMINI_MODEL = 'gemini-helium'
    process.env.GEMINI_TIMEOUT_MS = '1000'
    generateContentMock.mockReset()
  })

  it('passes an approved plan to the browser executor and completes the task', async () => {
    const html = pageHtml('Flow Test', 'ok')
    const plan = {
      steps: [
        { action: 'navigate', target: html, value: '', riskLevel: 'low', requiresApproval: false },
        { action: 'read', target: 'title', value: '', riskLevel: 'low', requiresApproval: false }
      ]
    }
    generateContentMock.mockResolvedValue({ text: JSON.stringify(plan) })

    try {
      await withServer(async (port) => {
        const consented = await request(port, {
          path: '/api/plan/consent',
          method: 'POST',
          body: JSON.stringify({ task: 'Open page' })
        })
        expect(consented.statusCode).toBe(201)
        const consent = JSON.parse(consented.body)

        const planned = await request(port, {
          path: '/api/plan',
          method: 'POST',
          body: JSON.stringify({ task: 'Open page', consentId: consent.consentId })
        })
        expect(planned.statusCode).toBe(200)
        const plannedBody = JSON.parse(planned.body)

        const created = await request(port, {
          path: '/api/tasks',
          method: 'POST',
          body: JSON.stringify({ task: 'Open page', steps: plannedBody.steps })
        })
        expect(created.statusCode).toBe(201)
        const { taskId } = JSON.parse(created.body)

        const run = await request(port, {
          path: `/api/tasks/${taskId}/run`,
          method: 'POST',
          body: JSON.stringify({})
        })
        expect(run.statusCode).toBe(200)
        expect(JSON.parse(run.body)).toMatchObject({
          taskId,
          status: 'done',
          actionCount: 2
        })
      })
    } finally {
      await browserService.close()
    }
  })
})
