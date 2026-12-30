import { describe, expect, it } from 'vitest'
import { BrowserService } from '../services/browser.js'
import { createBrowserStepExecutor } from '../services/taskExecutor.js'
import { TaskManager } from '../services/taskLifecycle.js'

describe('browser approval gate security', () => {
  it('blocks every action type without approval when required', async () => {
    const browser = new BrowserService()
    const executor = createBrowserStepExecutor(browser)
    const manager = new TaskManager()
    const task = manager.createTask({ task: 'approval' })

    for (const action of ['navigate', 'read', 'click', 'type', 'wait', 'screenshot']) {
      const result = await executor.executeStep({
        task,
        step: { action, target: 'x', requiresApproval: true },
        index: 0,
        signal: new AbortController().signal
      })
      expect(result).toMatchObject({ ok: false, error: 'approval required' })
    }

    await executor.close()
  })

  it('blocks high-risk steps even when requiresApproval is omitted', async () => {
    const browser = new BrowserService()
    const executor = createBrowserStepExecutor(browser)
    const manager = new TaskManager()
    const task = manager.createTask({ task: 'high risk' })

    const result = await executor.executeStep({
      task,
      step: { action: 'click', target: 'Delete', riskLevel: 'high' },
      index: 0,
      signal: new AbortController().signal
    })
    expect(result).toMatchObject({ ok: false, error: 'approval required' })

    await executor.close()
  })
})
