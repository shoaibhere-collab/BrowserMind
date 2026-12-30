process.env.BROWSERMIND_TEST_MODE = '1'
import { describe, expect, it, vi } from 'vitest'
import http from 'node:http'
import { createApp } from '../app.js'
import { browserService } from '../services/browser.js'
import {
  TaskApprovalError,
  TaskManager
} from '../services/taskLifecycle.js'

const pageHtml = (title: string, body: string) =>
  `data:text/html,<html><head><title>${title}</title></head><body>${body}</body></html>`

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error('Timed out waiting for condition')
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function highRiskStep() {
  return {
    action: 'click',
    target: 'Delete',
    value: '',
    riskLevel: 'high',
    requiresApproval: true
  }
}

function request(
  port: number,
  options: {
    path: string
    method: string
    body?: string
    omitOrigin?: boolean
  }
): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {
      Host: '127.0.0.1',
      'Content-Type': 'application/json'
    }
    if (!options.omitOrigin) {
      headers.Origin = 'http://localhost:5173'
    }

    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: options.path,
        method: options.method,
        headers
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

async function pollTask(
  port: number,
  taskId: string,
  timeoutMs = 30000
): Promise<Record<string, unknown>> {
  const started = Date.now()
  let last: Record<string, unknown> = {}

  while (Date.now() - started < timeoutMs) {
    const response = await request(port, {
      path: `/api/tasks/${taskId}`,
      method: 'GET'
    })
    last = JSON.parse(response.body) as Record<string, unknown>
    if (
      last.status === 'done' ||
      last.status === 'failed' ||
      last.status === 'cancelled'
    ) {
      return last
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }

  return last
}

describe('task approval manager', () => {
  it('gates high-risk execution and validates approval identity and status', async () => {
    const manager = new TaskManager()
    const executeStep = vi.fn(async (_context: unknown) => ({ ok: true }))
    const task = manager.createTask({
      task: 'approve high risk',
      steps: [highRiskStep()]
    })

    const runPromise = manager.runTask(task.id, {
      executeStep,
      requestApproval: (context) => manager.requestStepApproval(context)
    })

    await waitFor(
      () => task.state === 'waiting_approval' && manager.getPendingApproval(task.id) !== null
    )

    const pending = manager.getPendingApproval(task.id)
    expect(pending).toMatchObject({
      taskId: task.id,
      stepIndex: 0,
      action: 'click',
      target: 'Delete',
      value: '',
      riskLevel: 'high',
      requiresApproval: true
    })
    expect(executeStep).not.toHaveBeenCalled()

    const identity = { stepIndex: 0, action: 'click', target: 'Delete' }
    expect(() =>
      manager.approvePendingStep(task.id, 'stale-id', identity)
    ).toThrow(TaskApprovalError)
    expect(() =>
      manager.approvePendingStep(task.id, pending!.approvalId, {
        ...identity,
        stepIndex: 1
      })
    ).toThrow(TaskApprovalError)
    expect(() =>
      manager.approvePendingStep(task.id, pending!.approvalId, {
        ...identity,
        target: 'Other'
      })
    ).toThrow(TaskApprovalError)
    expect(executeStep).not.toHaveBeenCalled()

    const decision = manager.approvePendingStep(
      task.id,
      pending!.approvalId,
      identity
    )
    expect(decision).toMatchObject({
      taskId: task.id,
      approvalId: pending!.approvalId,
      decision: 'approved'
    })

    const finished = await runPromise
    expect(finished.state).toBe('done')
    expect(executeStep).toHaveBeenCalledTimes(1)
    expect(executeStep.mock.calls[0][0]).toMatchObject({
      approved: true,
      index: 0
    })
    expect(manager.getPendingApproval(task.id)).toBeNull()
    expect(() =>
      manager.approvePendingStep(task.id, pending!.approvalId, identity)
    ).toThrow(TaskApprovalError)
  })

  it('fails safely on rejection and clears pending approval on cancellation', async () => {
    const manager = new TaskManager()
    const executeStep = vi.fn(async (_context: unknown) => ({ ok: true }))

    const rejectTask = manager.createTask({
      task: 'reject high risk',
      steps: [highRiskStep()]
    })
    const rejectRun = manager.runTask(rejectTask.id, {
      executeStep,
      requestApproval: (context) => manager.requestStepApproval(context)
    })
    await waitFor(() => manager.getPendingApproval(rejectTask.id) !== null)

    const rejectPending = manager.getPendingApproval(rejectTask.id)!
    const rejected = manager.rejectPendingStep(
      rejectTask.id,
      rejectPending.approvalId,
      { stepIndex: 0, action: 'click', target: 'Delete' }
    )
    expect(rejected.decision).toBe('rejected')
    const rejectedTask = await rejectRun
    expect(rejectedTask.state).toBe('failed')
    expect(rejectedTask.error).toBe('approval denied')
    expect(executeStep).not.toHaveBeenCalled()
    expect(manager.getPendingApproval(rejectTask.id)).toBeNull()

    const cancelTask = manager.createTask({
      task: 'cancel high risk',
      steps: [highRiskStep()]
    })
    const cancelRun = manager.runTask(cancelTask.id, {
      executeStep,
      requestApproval: (context) => manager.requestStepApproval(context)
    })
    await waitFor(() => manager.getPendingApproval(cancelTask.id) !== null)

    const cancelPending = manager.getPendingApproval(cancelTask.id)!
    manager.cancelTask(cancelTask.id)
    const cancelledTask = await cancelRun
    expect(cancelledTask.state).toBe('cancelled')
    expect(manager.getPendingApproval(cancelTask.id)).toBeNull()
    expect(() =>
      manager.approvePendingStep(cancelTask.id, cancelPending.approvalId, {
        stepIndex: 0,
        action: 'click',
        target: 'Delete'
      })
    ).toThrow(TaskApprovalError)
  })
})

describe('task approval routes', () => {
  it(
    'approves the exact pending step and then runs the high-risk action',
    async () => {
      try {
        await withServer(async (port) => {
          const html = pageHtml(
            'Approval Route',
            '<button id="btn">Delete</button><span id="out"></span><script>document.getElementById("btn").addEventListener("click", () => { document.getElementById("out").textContent = "deleted"; });</script>'
          )
          const steps = [
            {
              action: 'navigate',
              target: html,
              value: '',
              riskLevel: 'low',
              requiresApproval: false
            },
            {
              action: 'click',
              target: 'text:Delete',
              value: '',
              riskLevel: 'high',
              requiresApproval: true
            },
            {
              action: 'read',
              target: 'selector:#out',
              value: '',
              riskLevel: 'low',
              requiresApproval: false
            }
          ]

          const created = await request(port, {
            path: '/api/tasks',
            method: 'POST',
            body: JSON.stringify({ task: 'approval route', steps })
          })
          expect(created.statusCode).toBe(201)
          const { taskId } = JSON.parse(created.body) as { taskId: string }

          const run = await request(port, {
            path: `/api/tasks/${taskId}/run`,
            method: 'POST',
            body: JSON.stringify({})
          })
          expect(run.statusCode).toBe(202)
          const waiting = JSON.parse(run.body) as {
            status: string
            actionCount: number
            pendingApproval: {
              approvalId: string
              taskId: string
              stepIndex: number
              action: string
              target: string
              riskLevel: string
              requiresApproval: boolean
              requestedAt: number
            }
          }
          expect(waiting).toMatchObject({
            taskId,
            status: 'waiting_approval',
            actionCount: 1,
            pendingApproval: {
              taskId,
              stepIndex: 1,
              action: 'click',
              target: 'text:Delete',
              riskLevel: 'high',
              requiresApproval: true
            }
          })
          const approvalId = waiting.pendingApproval.approvalId
          expect(typeof approvalId).toBe('string')
          expect(waiting.pendingApproval.requestedAt).toBeGreaterThan(0)

          const identity = {
            stepIndex: 1,
            action: 'click',
            target: 'text:Delete'
          }
          const approvePath = `/api/tasks/${taskId}/approvals/${approvalId}/approve`

          const missingOrigin = await request(port, {
            path: approvePath,
            method: 'POST',
            body: JSON.stringify(identity),
            omitOrigin: true
          })
          expect(missingOrigin.statusCode).toBe(403)

          const mismatch = await request(port, {
            path: approvePath,
            method: 'POST',
            body: JSON.stringify({ ...identity, target: 'text:Other' })
          })
          expect(mismatch.statusCode).toBe(409)
          expect(JSON.parse(mismatch.body)).toMatchObject({
            code: 'approval_mismatch'
          })

          const staleId = await request(port, {
            path: `/api/tasks/${taskId}/approvals/stale-id/approve`,
            method: 'POST',
            body: JSON.stringify(identity)
          })
          expect(staleId.statusCode).toBe(409)
          expect(JSON.parse(staleId.body)).toMatchObject({
            code: 'stale_approval'
          })

          const stillWaiting = await request(port, {
            path: `/api/tasks/${taskId}`,
            method: 'GET'
          })
          expect(JSON.parse(stillWaiting.body)).toMatchObject({
            status: 'waiting_approval',
            pendingApproval: { approvalId }
          })

          const approved = await request(port, {
            path: approvePath,
            method: 'POST',
            body: JSON.stringify(identity)
          })
          expect(approved.statusCode).toBe(200)
          expect(JSON.parse(approved.body)).toMatchObject({
            taskId,
            approvalId,
            decision: 'approved'
          })

          const duplicate = await request(port, {
            path: approvePath,
            method: 'POST',
            body: JSON.stringify(identity)
          })
          expect(duplicate.statusCode).toBe(409)

          const finalTask = await pollTask(port, taskId)
          expect(finalTask).toMatchObject({
            taskId,
            status: 'done',
            actionCount: 3,
            pendingApproval: null
          })
        })
      } finally {
        await browserService.close()
      }

      expect(browserService.isLaunched()).toBe(false)
    },
    60_000
  )

  it('rejects pending steps and rejects stale decisions after cancellation', async () => {
    await withServer(async (port) => {
      const created = await request(port, {
        path: '/api/tasks',
        method: 'POST',
        body: JSON.stringify({ task: 'reject route', steps: [highRiskStep()] })
      })
      expect(created.statusCode).toBe(201)
      const { taskId } = JSON.parse(created.body) as { taskId: string }

      const run = await request(port, {
        path: `/api/tasks/${taskId}/run`,
        method: 'POST',
        body: JSON.stringify({})
      })
      expect(run.statusCode).toBe(202)
      const approvalId = (
        JSON.parse(run.body) as { pendingApproval: { approvalId: string } }
      ).pendingApproval.approvalId

      const identity = { stepIndex: 0, action: 'click', target: 'Delete' }
      const rejected = await request(port, {
        path: `/api/tasks/${taskId}/approvals/${approvalId}/reject`,
        method: 'POST',
        body: JSON.stringify(identity)
      })
      expect(rejected.statusCode).toBe(200)
      expect(JSON.parse(rejected.body)).toMatchObject({ decision: 'rejected' })

      const finalTask = await pollTask(port, taskId)
      expect(finalTask).toMatchObject({
        status: 'failed',
        error: 'approval denied',
        actionCount: 0,
        pendingApproval: null
      })

      const secondCreated = await request(port, {
        path: '/api/tasks',
        method: 'POST',
        body: JSON.stringify({ task: 'cancel route', steps: [highRiskStep()] })
      })
      const secondId = (
        JSON.parse(secondCreated.body) as { taskId: string }
      ).taskId
      const secondRun = await request(port, {
        path: `/api/tasks/${secondId}/run`,
        method: 'POST',
        body: JSON.stringify({})
      })
      expect(secondRun.statusCode).toBe(202)
      const staleApprovalId = (
        JSON.parse(secondRun.body) as { pendingApproval: { approvalId: string } }
      ).pendingApproval.approvalId

      const cancelled = await request(port, {
        path: `/api/tasks/${secondId}/cancel`,
        method: 'POST',
        body: JSON.stringify({})
      })
      expect(cancelled.statusCode).toBe(200)

      const stale = await request(port, {
        path: `/api/tasks/${secondId}/approvals/${staleApprovalId}/approve`,
        method: 'POST',
        body: JSON.stringify(identity)
      })
      expect(stale.statusCode).toBe(409)

      const cancelledTask = await request(port, {
        path: `/api/tasks/${secondId}`,
        method: 'GET'
      })
      expect(JSON.parse(cancelledTask.body)).toMatchObject({
        status: 'cancelled',
        pendingApproval: null
      })
    })
  })
})