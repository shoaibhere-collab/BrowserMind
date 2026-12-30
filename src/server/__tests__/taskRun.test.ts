process.env.BROWSERMIND_TEST_MODE = '1'
import { describe, expect, it } from 'vitest'
import http from 'node:http'
import { createApp } from '../app.js'
import { browserService } from '../services/browser.js'
import { TaskManager } from '../services/taskLifecycle.js'

const pageHtml = (title: string, body: string) =>
  `data:text/html,<html><head><title>${title}</title></head><body>${body}</body></html>`

function request(
  port: number,
  options: {
    path: string
    method: string
    body?: string
  }
): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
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
  const app = createApp({ taskManager: new TaskManager() })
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

describe('task run integration', () => {
  it(
    'runs validated steps through browserService and closes the browser',
    async () => {
      try {
        await withServer(async (port) => {
          const steps = [
            {
              action: 'navigate',
              target: pageHtml('Run Route', 'ok'),
              value: '',
              riskLevel: 'low',
              requiresApproval: false
            }
          ]

          const created = await request(port, {
            path: '/api/tasks',
            method: 'POST',
            body: JSON.stringify({ task: 'run route', steps })
          })
          expect(created.statusCode).toBe(201)
          const { taskId } = JSON.parse(created.body) as { taskId: string }

          const run = await request(port, {
            path: `/api/tasks/${taskId}/run`,
            method: 'POST',
            body: JSON.stringify({})
          })
          expect(run.statusCode).toBe(200)
          expect(JSON.parse(run.body)).toMatchObject({
            taskId,
            status: 'done',
            actionCount: 1
          })
        })
      } finally {
        await browserService.close()
      }

      expect(browserService.isLaunched()).toBe(false)
    },
    60_000
  )

  it('waits for explicit approval before high-risk steps and can be cancelled', async () => {
    try {
      await withServer(async (port) => {
        const steps = [
          {
            action: 'click',
            target: 'Delete',
            value: '',
            riskLevel: 'high',
            requiresApproval: true
          }
        ]

        const created = await request(port, {
          path: '/api/tasks',
          method: 'POST',
          body: JSON.stringify({ task: 'blocked', steps })
        })
        expect(created.statusCode).toBe(201)
        const { taskId } = JSON.parse(created.body) as { taskId: string }

        const run = await request(port, {
          path: `/api/tasks/${taskId}/run`,
          method: 'POST',
          body: JSON.stringify({})
        })
        expect(run.statusCode).toBe(202)
        expect(JSON.parse(run.body)).toMatchObject({
          taskId,
          status: 'waiting_approval',
          pendingApproval: {
            taskId,
            stepIndex: 0,
            action: 'click',
            target: 'Delete',
            riskLevel: 'high',
            requiresApproval: true
          }
        })

        const cancelled = await request(port, {
          path: `/api/tasks/${taskId}/cancel`,
          method: 'POST',
          body: JSON.stringify({})
        })
        expect(cancelled.statusCode).toBe(200)

        const task = await request(port, {
          path: `/api/tasks/${taskId}`,
          method: 'GET'
        })
        expect(JSON.parse(task.body)).toMatchObject({
          taskId,
          status: 'cancelled',
          pendingApproval: null
        })
      })
    } finally {
      await browserService.close()
    }
  })
})