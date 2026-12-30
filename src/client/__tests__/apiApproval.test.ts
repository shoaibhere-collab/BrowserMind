import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  approveTaskStep,
  createTask,
  generatePlan,
  rejectTaskStep
} from '../lib/api'

function mockFetch(body: unknown, status = 200) {
  const fetchMock = vi.fn(
    async (_input: string | URL | Request, _init?: RequestInit) => ({
      ok: status >= 200 && status < 300,
      status,
      statusText: status >= 200 && status < 300 ? 'OK' : 'Error',
      text: async () => JSON.stringify(body)
    })
  )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('approval API client', () => {
  it('posts the exact step identity to the approve endpoint', async () => {
    const fetchMock = mockFetch({
      taskId: 'task-1',
      approvalId: 'approval-1',
      decision: 'approved',
      step: {
        approvalId: 'approval-1',
        taskId: 'task-1',
        stepIndex: 1,
        action: 'click',
        target: 'text:Delete',
        value: '',
        riskLevel: 'high',
        requiresApproval: true,
        requestedAt: 1
      }
    })

    const identity = { stepIndex: 1, action: 'click', target: 'text:Delete' }
    const result = await approveTaskStep('task-1', 'approval-1', identity)
    expect(result.decision).toBe('approved')

    const call = fetchMock.mock.calls[0]
    expect(String(call[0])).toBe(
      '/api/tasks/task-1/approvals/approval-1/approve'
    )
    expect((call[1] as RequestInit).method).toBe('POST')
    expect(JSON.parse(String((call[1] as RequestInit).body))).toEqual(identity)
  })

  it('posts the exact step identity to the reject endpoint', async () => {
    const fetchMock = mockFetch({
      taskId: 'task-1',
      approvalId: 'approval-1',
      decision: 'rejected',
      step: {
        approvalId: 'approval-1',
        taskId: 'task-1',
        stepIndex: 1,
        action: 'click',
        target: 'text:Delete',
        value: '',
        riskLevel: 'high',
        requiresApproval: true,
        requestedAt: 1
      }
    })

    const identity = { stepIndex: 1, action: 'click', target: 'text:Delete' }
    const result = await rejectTaskStep('task-1', 'approval-1', identity)
    expect(result.decision).toBe('rejected')

    const call = fetchMock.mock.calls[0]
    expect(String(call[0])).toBe(
      '/api/tasks/task-1/approvals/approval-1/reject'
    )
    expect((call[1] as RequestInit).method).toBe('POST')
    expect(JSON.parse(String((call[1] as RequestInit).body))).toEqual(identity)
  })

  it('sends only canonical riskLevel in task steps', async () => {
    const fetchMock = mockFetch({ taskId: 'task-1', status: 'idle' })

    await createTask('Delete an item', [
      {
        action: 'click',
        target: 'Delete',
        value: '',
        risk: 'high',
        riskLevel: 'high',
        requiresApproval: true
      }
    ])

    const call = fetchMock.mock.calls[0]
    const body = JSON.parse(String((call[1] as RequestInit).body)) as {
      steps: Record<string, unknown>[]
    }
    expect(body.steps[0]).toEqual({
      action: 'click',
      target: 'Delete',
      value: '',
      riskLevel: 'high',
      requiresApproval: true
    })
    expect('risk' in body.steps[0]).toBe(false)
  })

  it('normalizes legacy risk aliases from generated plans', async () => {
    mockFetch({
      steps: [
        {
          action: 'click',
          target: 'Delete',
          value: '',
          risk: 'high',
          requiresApproval: true
        }
      ],
      model: 'test-model'
    })

    const result = await generatePlan('Delete an item')
    expect(result.steps[0]).toMatchObject({
      riskLevel: 'high',
      requiresApproval: true
    })
  })
})