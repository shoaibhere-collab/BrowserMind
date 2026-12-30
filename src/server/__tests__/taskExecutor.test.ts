process.env.BROWSERMIND_TEST_MODE = '1'
import { describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { BrowserService } from '../services/browser.js'
import { createBrowserStepExecutor } from '../services/taskExecutor.js'
import { TaskManager, type StepExecutor } from '../services/taskLifecycle.js'
import {
  TaskPlanValidationError,
  validateTaskPlan
} from '../services/taskPlanValidator.js'

const pageHtml = (title: string, body: string) =>
  `data:text/html,<html><head><title>${title}</title></head><body>${body}</body></html>`

describe('browser task executor', () => {
  it(
    'executes navigate, read, click, type, wait and screenshot steps',
    async () => {
      const browser = new BrowserService()
      const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'browsermind-exec-'))
      const executor = createBrowserStepExecutor(browser, {
        screenshotDirectory: directory
      })

      try {
        const html = pageHtml(
          'Executor Test',
          '<input id="name" type="text" /><button id="btn">Save</button><span id="out"></span><script>document.getElementById("btn").addEventListener("click", () => { document.getElementById("out").textContent = "clicked"; });</script>'
        )
        const steps = validateTaskPlan({
          steps: [
            { action: 'navigate', target: html, value: '', riskLevel: 'low', requiresApproval: false },
            { action: 'type', target: 'selector:#name', value: 'BrowserMind', riskLevel: 'low', requiresApproval: false },
            { action: 'click', target: 'text:Save', value: '', riskLevel: 'low', requiresApproval: false },
            { action: 'read', target: 'selector:#out', value: '', riskLevel: 'low', requiresApproval: false },
            { action: 'wait', target: '50ms', value: '', riskLevel: 'low', requiresApproval: false },
            { action: 'screenshot', target: 'executor.png', value: '', riskLevel: 'low', requiresApproval: false }
          ]
        }).steps

        const manager = new TaskManager()
        const task = manager.createTask({ task: 'demo', steps })
        await manager.runTask(task.id, { executeStep: executor.executeStep })

        expect(task.state, task.error ?? undefined).toBe('done')
        expect(task.actionCount).toBe(6)
        expect(task.results).toHaveLength(6)
        expect(task.results[3]).toMatchObject({ ok: true, text: 'clicked' })
        const shot = await fs.stat(path.join(directory, 'executor.png'))
        expect(shot.size).toBeGreaterThan(0)
      } finally {
        await executor.close()
        await fs.rm(directory, { recursive: true, force: true })
      }

      expect(browser.isLaunched()).toBe(false)
    },
    60_000
  )

  it('blocks approval-required and high-risk steps without approval', async () => {
    const browser = new BrowserService()
    const executor = createBrowserStepExecutor(browser)
    const manager = new TaskManager()

    try {
      const approvalTask = manager.createTask({ task: 'approval' })
      await manager.runTask(approvalTask.id, {
        steps: [{ action: 'click', target: 'Save', requiresApproval: true }],
        executeStep: executor.executeStep
      })
      expect(approvalTask.state).toBe('failed')
      expect(approvalTask.error).toBe('approval required')
      expect(approvalTask.actionCount).toBe(0)

      const highRiskTask = manager.createTask({ task: 'high risk' })
      await manager.runTask(highRiskTask.id, {
        steps: [{ action: 'click', target: 'Delete', riskLevel: 'high', requiresApproval: false }],
        executeStep: executor.executeStep
      })
      expect(highRiskTask.state).toBe('failed')
      expect(highRiskTask.error).toBe('approval required')
      expect(highRiskTask.actionCount).toBe(0)

      const direct = await executor.executeStep({
        task: highRiskTask,
        step: { action: 'click', target: 'Delete', riskLevel: 'high', requiresApproval: false },
        index: 0,
        signal: new AbortController().signal
      })
      expect(direct).toMatchObject({ ok: false, error: 'approval required' })
      expect(browser.isLaunched()).toBe(false)

      expect(() =>
        validateTaskPlan({
          steps: [
            {
              action: 'click',
              target: 'Delete',
              value: '',
              riskLevel: 'high',
              requiresApproval: false
            }
          ]
        })
      ).toThrow(TaskPlanValidationError)
    } finally {
      await executor.close()
    }
  })

  it('enforces action, step and duration limits', async () => {
    const browser = new BrowserService()
    const executor = createBrowserStepExecutor(browser)
    const manager = new TaskManager()

    try {
      const actionTask = manager.createTask({
        task: 'actions',
        limits: { maxActions: 1 }
      })
      await manager.runTask(actionTask.id, {
        steps: [
          { action: 'wait', target: '10ms' },
          { action: 'wait', target: '10ms' }
        ],
        executeStep: executor.executeStep
      })
      expect(actionTask.state).toBe('failed')
      expect(actionTask.error).toContain('action')
      expect(actionTask.actionCount).toBe(1)

      const durationTask = manager.createTask({
        task: 'duration',
        limits: { maxDurationMs: 20 }
      })
      await manager.runTask(durationTask.id, {
        steps: [{ action: 'wait', target: '100ms' }],
        executeStep: executor.executeStep
      })
      expect(durationTask.state).toBe('failed')
      expect(durationTask.error).toContain('duration')

      expect(() =>
        validateTaskPlan({
          steps: Array.from({ length: 21 }, () => ({
            action: 'read',
            target: '',
            value: '',
            riskLevel: 'low',
            requiresApproval: false
          }))
        })
      ).toThrow(TaskPlanValidationError)
    } finally {
      await executor.close()
    }
  }, 60_000)

  it(
    'cancels a running wait promptly and skips later steps',
    async () => {
      const browser = new BrowserService()
      const executor = createBrowserStepExecutor(browser)
      const manager = new TaskManager()
      let secondStepRan = false
      const countingExecutor: StepExecutor = async (context) => {
        if (context.index === 1) {
          secondStepRan = true
        }
        return executor.executeStep(context)
      }

      try {
        const task = manager.createTask({ task: 'cancel' })
        const started = Date.now()
        const runPromise = manager.runTask(task.id, {
          steps: [
            { action: 'wait', target: '5s' },
            { action: 'wait', target: '10ms' }
          ],
          executeStep: countingExecutor
        })

        await new Promise((resolve) => setTimeout(resolve, 50))
        manager.cancelTask(task.id)
        await runPromise

        expect(task.state).toBe('cancelled')
        expect(secondStepRan).toBe(false)
        expect(Date.now() - started).toBeLessThan(2000)
      } finally {
        await executor.close()
      }
    },
    30_000
  )

  it(
    'reports browser failures and never blindly retries side-effect actions',
    async () => {
      const browser = new BrowserService()
      const executor = createBrowserStepExecutor(browser)
      const manager = new TaskManager()

      try {
        const invalidTask = manager.createTask({ task: 'invalid url' })
        await manager.runTask(invalidTask.id, {
          steps: [{ action: 'navigate', target: 'javascript:alert(1)' }],
          executeStep: executor.executeStep
        })
        expect(invalidTask.state).toBe('failed')
        expect(invalidTask.error).toContain('URL protocol is not allowed')
        expect(invalidTask.actionCount).toBe(1)

        const retryTask = manager.createTask({
          task: 'no retry',
          limits: { maxDurationMs: 5_000 }
        })
        let clickAttempts = 0
        const countingExecutor: StepExecutor = async (context) => {
          if (context.index === 1) {
            clickAttempts += 1
          }
          return executor.executeStep(context)
        }
        const result = await manager.runTask(retryTask.id, {
          steps: [
            {
              action: 'navigate',
              target: pageHtml('Disabled', '<button disabled>Save</button>')
            },
            { action: 'click', target: 'text:Save' }
          ],
          maxRetries: 3,
          executeStep: countingExecutor
        })
        expect(result.state).toBe('failed')
        expect(clickAttempts).toBe(1)
        expect(result.actionCount).toBe(2)
      } finally {
        await executor.close()
      }

      expect(browser.isLaunched()).toBe(false)
    },
    60_000
  )

  it('captures a screenshot for non-throwing failed results', async () => {
    const browser = new BrowserService()
    const executor = createBrowserStepExecutor(browser)
    const manager = new TaskManager()

    try {
      const html = pageHtml('Shot', '<button>Save</button>')
      const task = manager.createTask({ task: 'non-throwing shot' })
      const signal = new AbortController().signal

      const navigated = (await executor.executeStep({
        task,
        step: { action: 'navigate', target: html, value: '', riskLevel: 'low', requiresApproval: false },
        index: 0,
        signal
      })) as { ok: boolean }

      const failed = (await executor.executeStep({
        task,
        step: { action: 'click', target: 'Save', value: '', riskLevel: 'low', requiresApproval: true },
        index: 1,
        signal,
        approved: false
      })) as { ok: boolean; error?: unknown; screenshotArtifactId?: string }
      expect(failed.ok).toBe(false)
      expect(failed.error).toBe('approval required')
      expect(typeof failed.screenshotArtifactId).toBe('string')
    } finally {
      await executor.close()
    }
  }, 60_000)

  it('preserves the original error when screenshot capture fails', async () => {
    const browser = new BrowserService()
    const executor = createBrowserStepExecutor(browser, {
      artifactService: {
        create: async () => {
          throw new Error('storage failed')
        }
      } as any
    })

    try {
      const html = pageHtml('Shot', '<button>Save</button>')
      const manager = new TaskManager()
      const task = manager.createTask({
        task: 'shot error',
        steps: [
          { action: 'navigate', target: html, value: '', riskLevel: 'low', requiresApproval: false },
          { action: 'click', target: 'text:Missing', value: '', riskLevel: 'low', requiresApproval: false }
        ]
      })

      await manager.runTask(task.id, { executeStep: executor.executeStep })

      expect(task.state).toBe('failed')
      expect(task.error).toBeTruthy()
      expect(task.error).not.toContain('storage failed')
    } finally {
      await executor.close()
    }
  }, 60_000)
})