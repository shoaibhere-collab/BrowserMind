process.env.BROWSERMIND_TEST_MODE = '1'
import { describe, expect, it } from 'vitest'
import http from 'node:http'
import { createApp } from '../app.js'
import { browserService } from '../services/browser.js'
import { TaskManager } from '../services/taskLifecycle.js'

const pageHtml = (title: string, body: string) =>
  `data:text/html,<html><head><title>${title}</title></head><body>${body}</body></html>`

function request(port: number, path: string, method: string, body?: string) {
  return new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path, method, headers: { Host: '127.0.0.1', Origin: 'http://localhost:5173', 'Content-Type': 'application/json' } },
      (res) => {
        let data = ''
        res.setEncoding('utf8')
        res.on('data', (c) => (data += c))
        res.on('end', () => resolve({ statusCode: res.statusCode ?? 0, body: data }))
      }
    )
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}

async function withServer(run: (port: number) => Promise<void>) {
  const app = createApp({ taskManager: new TaskManager() })
  const server = app.listen(0, '127.0.0.1')
  await new Promise<void>((resolve, reject) => {
    server.once('listening', () => resolve())
    server.once('error', reject)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no port')
  try {
    await run(address.port)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await browserService.close()
  }
}

describe('browser cleanup on task deletion', () => {
  it('closes the browser after deleting a completed task', async () => {
    await withServer(async (port) => {
      const steps = [{ action: 'navigate', target: pageHtml('Done', 'ok'), value: '', riskLevel: 'low', requiresApproval: false }]
      const created = await request(port, '/api/tasks', 'POST', JSON.stringify({ task: 'done', steps }))
      const { taskId } = JSON.parse(created.body)
      await request(port, `/api/tasks/${taskId}/run`, 'POST', JSON.stringify({}))
      await request(port, `/api/tasks/${taskId}`, 'DELETE')
      expect(browserService.isLaunched()).toBe(false)
    })
  })

  it('closes the browser when deleting an active task', async () => {
    await withServer(async (port) => {
      const steps = [{ action: 'wait', target: '5s', value: '', riskLevel: 'low', requiresApproval: false }]
      const created = await request(port, '/api/tasks', 'POST', JSON.stringify({ task: 'active', steps }))
      const { taskId } = JSON.parse(created.body)
      void request(port, `/api/tasks/${taskId}/run`, 'POST', JSON.stringify({}))
      await new Promise((r) => setTimeout(r, 100))
      await request(port, `/api/tasks/${taskId}`, 'DELETE')
      expect(browserService.isLaunched()).toBe(false)
    })
  })

  it('leaves no browser running after a failed deletion', async () => {
    await withServer(async (port) => {
      const res = await request(port, '/api/tasks/missing', 'DELETE')
      expect(res.statusCode).toBe(404)
      expect(browserService.isLaunched()).toBe(false)
    })
  })
})
