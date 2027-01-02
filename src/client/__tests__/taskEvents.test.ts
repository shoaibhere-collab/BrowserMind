import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  applyTaskStreamEvent,
  buildTaskStreamUrl,
  type TaskStreamEvent
} from '../lib/taskEvents'
import type { TaskRecord } from '../lib/api'

const baseTask: TaskRecord = {
  taskId: 'task-1',
  task: 'Live task',
  status: 'idle',
  currentStepIndex: -1,
  actionCount: 0,
  error: null,
  pendingApproval: null,
  startedAt: null,
  finishedAt: null,
  results: []
}

function event(partial: Partial<TaskStreamEvent>): TaskStreamEvent {
  return {
    type: 'status',
    taskId: 'task-1',
    timestamp: 1000,
    ...partial
  }
}

describe('task event client', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('uses the configured Worker WebSocket base URL', () => {
    vi.stubEnv('VITE_WS_BASE_URL', 'https://worker.example')
    expect(
      buildTaskStreamUrl('task-1', { ticket: 'short-lived-ticket' })
    ).toBe(
      'wss://worker.example/api/tasks/task-1/stream?ticket=short-lived-ticket'
    )
  })

  it('builds a ticket stream URL for the current protocol', () => {
    expect(
      buildTaskStreamUrl('task 1', {
        location: { protocol: 'http:', host: 'localhost:5173' },
        ticket: 'short-lived-ticket'
      })
    ).toBe(
      'ws://localhost:5173/api/tasks/task%201/stream?ticket=short-lived-ticket'
    )
    expect(
      buildTaskStreamUrl('task-1', {
        location: { protocol: 'https:', host: 'example.test' },
        ticket: 'short-lived-ticket'
      })
    ).toBe(
      'wss://example.test/api/tasks/task-1/stream?ticket=short-lived-ticket'
    )
  })

  it('applies snapshot and progress events to task state', () => {
    const snapshot = applyTaskStreamEvent(
      baseTask,
      event({
        type: 'snapshot',
        status: 'waiting_approval',
        currentStepIndex: 1,
        actionCount: 1,
        pendingApproval: {
          approvalId: 'approval-1',
          taskId: 'task-1',
          stepIndex: 1,
          action: 'click',
          target: 'Delete',
          value: '',
          riskLevel: 'high',
          requiresApproval: true,
          requestedAt: 1
        }
      }),
      { taskId: 'task-1', task: 'Live task' }
    )
    expect(snapshot).toMatchObject({
      status: 'waiting_approval',
      currentStepIndex: 1,
      actionCount: 1,
      pendingApproval: { approvalId: 'approval-1' }
    })

    const running = applyTaskStreamEvent(
      snapshot,
      event({
        type: 'step',
        status: 'running',
        currentStepIndex: 2,
        actionCount: 2,
        step: { index: 2, action: 'read', target: 'title', status: 'running' }
      }),
      { taskId: 'task-1', task: 'Live task' }
    )
    expect(running).toMatchObject({
      status: 'running',
      currentStepIndex: 2,
      actionCount: 2,
      pendingApproval: null
    })
  })

  it('ignores events for other tasks and stale non-terminal events', () => {
    const doneTask: TaskRecord = {
      ...baseTask,
      status: 'done',
      currentStepIndex: 0,
      actionCount: 1
    }

    expect(
      applyTaskStreamEvent(
        doneTask,
        event({ taskId: 'task-2', status: 'running' }),
        { taskId: 'task-1', task: 'Live task' }
      )
    ).toBe(doneTask)
    expect(
      applyTaskStreamEvent(
        doneTask,
        event({ status: 'running', currentStepIndex: 0, actionCount: 1 }),
        { taskId: 'task-1', task: 'Live task' }
      )
    ).toBe(doneTask)
    expect(
      applyTaskStreamEvent(
        doneTask,
        event({ type: 'pong' }),
        { taskId: 'task-1', task: 'Live task' }
      )
    ).toBe(doneTask)
  })

  it('applies approval-required events without exposing input values', () => {
    const waiting = applyTaskStreamEvent(
      baseTask,
      event({
        type: 'approval_required',
        status: 'waiting_approval',
        currentStepIndex: 0,
        actionCount: 0,
        approval: {
          approvalId: 'approval-2',
          taskId: 'task-1',
          stepIndex: 0,
          action: 'type',
          target: '#password',
          value: '',
          riskLevel: 'high',
          requiresApproval: true,
          requestedAt: 2
        }
      }),
      { taskId: 'task-1', task: 'Live task' }
    )
    expect(waiting?.pendingApproval).toMatchObject({
      approvalId: 'approval-2',
      action: 'type',
      target: '#password',
      value: ''
    })
  })
})