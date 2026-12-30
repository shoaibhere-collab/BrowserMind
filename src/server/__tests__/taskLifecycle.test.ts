import { describe, expect, it, vi } from 'vitest'
import {
  TaskManager,
  transitionTaskState,
  canTransitionTaskState,
  canRetryStepError,
  TaskLifecycleError
} from '../services/taskLifecycle.js'

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

describe('task lifecycle', () => {
  it('starts idle and finishes done', async () => {
    const manager = new TaskManager()
    const task = manager.createTask({ task: 'demo' })

    expect(task.state).toBe('idle')

    await manager.runTask(task.id, {
      steps: [{ action: 'read', target: 'title' }]
    })

    expect(task.state).toBe('done')
    expect(task.actionCount).toBe(1)
  })

  it('validates state transitions', () => {
    const manager = new TaskManager()
    const task = manager.createTask({ task: 'demo' })

    expect(canTransitionTaskState('idle', 'running')).toBe(true)
    expect(canTransitionTaskState('idle', 'done')).toBe(false)
    expect(() => transitionTaskState(task, 'done')).toThrow(TaskLifecycleError)
  })

  it('fails when the duration limit is exceeded', async () => {
    const manager = new TaskManager()
    const task = manager.createTask({
      task: 'demo',
      limits: { maxDurationMs: 1 }
    })

    await manager.runTask(task.id, {
      steps: [{ action: 'wait', target: '1s' }],
      executeStep: async () => {
        await sleep(10)
        return { ok: true }
      }
    })

    expect(task.state).toBe('failed')
    expect(task.error).toContain('duration')
  })

  it('fails when the action limit is exceeded', async () => {
    const manager = new TaskManager()
    const task = manager.createTask({
      task: 'demo',
      limits: { maxActions: 1 }
    })

    await manager.runTask(task.id, {
      steps: [
        { action: 'read', target: 'a' },
        { action: 'read', target: 'b' }
      ]
    })

    expect(task.state).toBe('failed')
    expect(task.error).toContain('action')
    expect(task.actionCount).toBe(1)
  })

  it('fails when the planned step limit is exceeded', async () => {
    const manager = new TaskManager()
    const task = manager.createTask({ task: 'demo' })

    await manager.runTask(task.id, {
      steps: Array.from({ length: 21 }, () => ({ action: 'read', target: 'x' }))
    })

    expect(task.state).toBe('failed')
    expect(task.error).toContain('steps')
  })

  it('cancels a running task and stops further processing', async () => {
    const manager = new TaskManager()
    const task = manager.createTask({ task: 'demo' })
    let stepCalls = 0

    const runPromise = manager.runTask(task.id, {
      steps: [
        { action: 'read', target: 'first' },
        { action: 'read', target: 'second' }
      ],
      executeStep: async (context) => {
        stepCalls += 1
        if (stepCalls === 1) {
          return new Promise((resolve) => {
            const finish = () => resolve({ ok: true })
            context.signal.addEventListener('abort', finish, { once: true })
          })
        }
        return { ok: true }
      }
    })

    await sleep(10)
    manager.cancelTask(task.id)
    await runPromise

    expect(task.state).toBe('cancelled')
    expect(stepCalls).toBe(1)
  })

  it('does not blindly retry an action that may have executed', async () => {
    const manager = new TaskManager()
    const task = manager.createTask({ task: 'demo' })
    let calls = 0

    await manager.runTask(task.id, {
      steps: [{ action: 'click', target: 'submit' }],
      maxRetries: 3,
      executeStep: async () => {
        calls += 1
        const error = new Error('unknown result') as Error & {
          executed: boolean
          retryable: boolean
        }
        error.executed = true
        error.retryable = true
        throw error
      }
    })

    expect(calls).toBe(1)
    expect(task.state).toBe('failed')
  })

  it('supports approval transitions', async () => {
    const manager = new TaskManager()
    const task = manager.createTask({ task: 'demo' })

    await manager.runTask(task.id, {
      steps: [{ action: 'click', target: 'submit', requiresApproval: true }],
      requestApproval: async (context) => {
        expect(context.task.state).toBe('waiting_approval')
        return true
      }
    })

    expect(task.state).toBe('done')
  })

  it('rejects retry when executed or unknown', () => {
    expect(canRetryStepError({ retryable: true })).toBe(true)
    expect(canRetryStepError({ retryable: true, executed: true })).toBe(false)
    expect(canRetryStepError({ retryable: true, unknown: true })).toBe(false)
    expect(canRetryStepError({ retryable: false })).toBe(false)
  })

  it('re-plans after a failed step', async () => {
    const manager = new TaskManager()
    const task = manager.createTask({ task: 'demo' })
    const replan = vi.fn(async () => [
      { action: 'read', target: 'title', value: '', riskLevel: 'low', requiresApproval: false }
    ])

    await manager.runTask(task.id, {
      steps: [{ action: 'read', target: 'missing' }],
      executeStep: async (context) => {
        if ((context.step as { target?: string }).target === 'missing') {
          return { ok: false, error: 'not found', retryable: false }
        }
        return { ok: true }
      },
      replan
    })

    expect(task.state).toBe('done')
    expect(replan).toHaveBeenCalledTimes(1)
    expect(task.actionCount).toBe(2)
  })

  it('fails after repeated re-plan failures', async () => {
    const manager = new TaskManager()
    const task = manager.createTask({ task: 'demo' })
    const replan = vi.fn(async () => [
      { action: 'read', target: 'still-bad', value: '', riskLevel: 'low', requiresApproval: false }
    ])

    await manager.runTask(task.id, {
      steps: [{ action: 'read', target: 'bad' }],
      executeStep: async () => ({ ok: false, error: 'not found', retryable: false }),
      replan,
      maxReplans: 1
    })

    expect(task.state).toBe('failed')
    expect(replan).toHaveBeenCalledTimes(1)
  })

  it('does not bypass action limits during re-planning', async () => {
    const manager = new TaskManager()
    const task = manager.createTask({ task: 'demo', limits: { maxActions: 1 } })
    const replan = vi.fn(async () => [
      { action: 'read', target: 'title', value: '', riskLevel: 'low', requiresApproval: false }
    ])

    await manager.runTask(task.id, {
      steps: [{ action: 'read', target: 'bad' }],
      executeStep: async () => ({ ok: false, error: 'not found', retryable: false }),
      replan
    })

    expect(task.state).toBe('failed')
    expect(task.error).toContain('action')
    expect(replan).toHaveBeenCalledTimes(1)
  })
})
