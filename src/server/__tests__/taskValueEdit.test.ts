import { describe, expect, it, vi } from 'vitest'
import { TaskManager } from '../services/taskLifecycle.js'

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

describe('task input value editing', () => {
  it('uses an edited value when approving a type step', async () => {
    const manager = new TaskManager()
    const executeStep = vi.fn(async () => ({ ok: true }))
    const task = manager.createTask({
      task: 'edit value',
      steps: [
        {
          action: 'type',
          target: 'role=searchbox',
          value: 'original',
          riskLevel: 'low',
          requiresApproval: true
        }
      ]
    })

    const runPromise = manager.runTask(task.id, {
      executeStep,
      requestApproval: (context) => manager.requestStepApproval(context)
    })

    await waitFor(() => manager.getPendingApproval(task.id) !== null)
    const pending = manager.getPendingApproval(task.id)!
    expect(pending.value).toBe('original')

    manager.approvePendingStep(
      task.id,
      pending.approvalId,
      { stepIndex: 0, action: 'type', target: 'role=searchbox' },
      'edited value'
    )

    const finished = await runPromise
    expect(finished.state).toBe('done')
    expect(executeStep).toHaveBeenCalledTimes(1)
    const call = (executeStep.mock.calls as unknown as Array<[any]>)[0]?.[0] as { step?: { value?: string } }
    expect(call.step).toMatchObject({ value: 'edited value' })
  })

  it('cancels the edit by rejecting approval', async () => {
    const manager = new TaskManager()
    const executeStep = vi.fn(async () => ({ ok: true }))
    const task = manager.createTask({
      task: 'cancel edit',
      steps: [
        {
          action: 'type',
          target: 'role=searchbox',
          value: 'original',
          riskLevel: 'low',
          requiresApproval: true
        }
      ]
    })

    const runPromise = manager.runTask(task.id, {
      executeStep,
      requestApproval: (context) => manager.requestStepApproval(context)
    })

    await waitFor(() => manager.getPendingApproval(task.id) !== null)
    const pending = manager.getPendingApproval(task.id)!

    const decision = manager.rejectPendingStep(task.id, pending.approvalId, {
      stepIndex: 0,
      action: 'type',
      target: 'role=searchbox'
    })
    expect(decision.decision).toBe('rejected')

    const finished = await runPromise
    expect(finished.state).toBe('failed')
    expect(finished.error).toBe('approval denied')
    expect(executeStep).not.toHaveBeenCalled()
  })
})
