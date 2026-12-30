import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { ResultSummary } from '../components/ResultSummary'
import type { TaskRecord } from '../lib/api'

const completedTask: TaskRecord = {
  taskId: 'task-1',
  task: 'Open example.com and report the title',
  status: 'done',
  currentStepIndex: 1,
  actionCount: 2,
  error: null,
  pendingApproval: null,
  startedAt: 1000,
  finishedAt: 2500,
  results: [
    { ok: true, url: 'https://example.com', title: 'Example Domain' },
    { ok: true, url: 'https://example.com', title: 'Example Domain', text: 'Example Domain' }
  ],
  steps: [
    { action: 'navigate', target: 'https://example.com', riskLevel: 'low', requiresApproval: false },
    { action: 'read', target: 'title', riskLevel: 'low', requiresApproval: false }
  ]
}

describe('result summary', () => {
  it('shows the original task, timing, and completed actions', () => {
    const html = renderToStaticMarkup(<ResultSummary task={completedTask} />)
    expect(html).toContain('Open example.com and report the title')
    expect(html).toContain('Started')
    expect(html).toContain('Completed')
    expect(html).toContain('Duration')
    expect(html).toContain('navigate')
    expect(html).toContain('read')
    expect(html).toContain('Completed')
    expect(html).toContain('Example Domain')
  })

  it('shows failed action errors', () => {
    const failedTask: TaskRecord = {
      ...completedTask,
      status: 'failed',
      error: 'step failed',
      finishedAt: 2000,
      results: [{ ok: false, error: 'step failed' }]
    }
    const html = renderToStaticMarkup(<ResultSummary task={failedTask} />)
    expect(html).toContain('step failed')
    expect(html).toContain('Failed')
  })
})
