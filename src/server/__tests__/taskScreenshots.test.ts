process.env.BROWSERMIND_TEST_MODE = '1'
import { beforeEach, describe, expect, it } from 'vitest'
import http from 'node:http'
import { createApp } from '../app.js'
import { browserService } from '../services/browser.js'

const pageHtml = (title: string, body: string) =>
  `data:text/html,<html><head><title>${title}</title></head><body>${body}</body></html>`

function request(port: number, options: { path: string; method: string; body?: string }) {
  return new Promise<{ statusCode: number; body: string; headers: Record<string, string | string[] | undefined> }>((resolve, reject) => {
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
        const chunks: Buffer[] = []
        response.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
        response.on('end', () =>
          resolve({
            statusCode: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
            headers: response.headers
          })
        )
      }
    )
    req.on('error', reject)
    if (options.body) req.write(options.body)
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
  if (!address || typeof address === 'string') throw new Error('no port')
  try {
    return await run(address.port)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

describe('task screenshots', () => {
  beforeEach(() => {
    // no-op
  })

  it('captures a screenshot when a step fails', async () => {
    const html = pageHtml('Shot', '<button id="save">Save</button>')
    try {
      await withServer(async (port) => {
        const created = await request(port, {
          path: '/api/tasks',
          method: 'POST',
          body: JSON.stringify({
            task: 'fail shot',
            steps: [
              { action: 'navigate', target: html, value: '', riskLevel: 'low', requiresApproval: false },
              { action: 'click', target: 'text:Missing', value: '', riskLevel: 'low', requiresApproval: false }
            ]
          })
        })
        expect(created.statusCode).toBe(201)
        const { taskId } = JSON.parse(created.body)

        const run = await request(port, {
          path: `/api/tasks/${taskId}/run`,
          method: 'POST',
          body: JSON.stringify({})
        })
        expect(run.statusCode).toBe(200)
        expect(JSON.parse(run.body).status).toBe('failed')

        const list = await request(port, {
          path: `/api/tasks/${taskId}/artifacts`,
          method: 'GET'
        })
        expect(list.statusCode).toBe(200)
        const artifacts = JSON.parse(list.body).artifacts as Array<{ kind: string }>
        expect(artifacts.some((artifact) => artifact.kind === 'screenshot')).toBe(true)
      })
    } finally {
      await browserService.close()
    }
  })

  it('supports on-demand screenshots during execution', async () => {
    const html = pageHtml('Shot', 'ok')
    try {
      await withServer(async (port) => {
        const created = await request(port, {
          path: '/api/tasks',
          method: 'POST',
          body: JSON.stringify({
            task: 'shot',
            steps: [
              { action: 'navigate', target: html, value: '', riskLevel: 'low', requiresApproval: false },
              { action: 'screenshot', target: 'manual.png', value: '', riskLevel: 'low', requiresApproval: false }
            ]
          })
        })
        const { taskId } = JSON.parse(created.body)

        const run = await request(port, {
          path: `/api/tasks/${taskId}/run`,
          method: 'POST',
          body: JSON.stringify({})
        })
        expect(run.statusCode).toBe(200)
        expect(JSON.parse(run.body).status).toBe('done')

        const list = await request(port, {
          path: `/api/tasks/${taskId}/artifacts`,
          method: 'GET'
        })
        const artifacts = JSON.parse(list.body).artifacts as Array<{ kind: string; fileName: string }>
        expect(artifacts.some((artifact) => artifact.kind === 'screenshot' && artifact.fileName === 'manual.png')).toBe(true)
      })
    } finally {
      await browserService.close()
    }
  })

  it('retrieves a screenshot artifact', async () => {
    const html = pageHtml('Shot', 'ok')
    try {
      await withServer(async (port) => {
        const created = await request(port, {
          path: '/api/tasks',
          method: 'POST',
          body: JSON.stringify({
            task: 'shot',
            steps: [
              { action: 'navigate', target: html, value: '', riskLevel: 'low', requiresApproval: false },
              { action: 'screenshot', target: 'manual.png', value: '', riskLevel: 'low', requiresApproval: false }
            ]
          })
        })
        const { taskId } = JSON.parse(created.body)

        await request(port, {
          path: `/api/tasks/${taskId}/run`,
          method: 'POST',
          body: JSON.stringify({})
        })

        const list = await request(port, {
          path: `/api/tasks/${taskId}/artifacts`,
          method: 'GET'
        })
        const artifact = JSON.parse(list.body).artifacts[0]
        const download = await request(port, {
          path: `/api/tasks/${taskId}/artifacts/${artifact.id}/download`,
          method: 'GET'
        })
        expect(download.statusCode).toBe(200)
        expect(String(download.headers['content-type'])).toContain('image/png')
      })
    } finally {
      await browserService.close()
    }
  })
})
