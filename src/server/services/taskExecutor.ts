import type { Page } from 'playwright'
import {
  AmbiguousElementError,
  BrowserClosedError,
  BrowserTimeoutError,
  ElementInteractionError,
  ElementNotFoundError,
  type BrowserService,
  type ElementQuery,
  type PageWaitState
} from './browser.js'
import type {
  StepExecutionResult,
  StepExecutor,
  TaskRecord,
  TaskStepContext
} from './taskLifecycle.js'
import type { TaskPlanStep } from './taskPlanValidator.js'
import { artifactService, type ArtifactService } from './artifactService.js'

export type BrowserTaskExecutorOptions = {
  screenshotDirectory?: string
  artifactService?: ArtifactService
}

export type BrowserTaskExecutor = {
  executeStep: StepExecutor
  close: () => Promise<void>
  getPageState: () => Promise<string>
}

class StepError extends Error {
  constructor(
    message: string,
    readonly executed = false,
    readonly retryable = false
  ) {
    super(message)
    this.name = 'StepError'
  }
}

class TaskCancelledError extends Error {
  constructor() {
    super('task cancelled')
    this.name = 'TaskCancelledError'
  }
}

function needsApproval(step: unknown): boolean {
  if (!step || typeof step !== 'object' || Array.isArray(step)) {
    return false
  }
  const record = step as {
    requiresApproval?: unknown
    requires_approval?: unknown
    approvalRequired?: unknown
    approval_required?: unknown
    riskLevel?: unknown
    risk_level?: unknown
    risk?: unknown
  }
  const risk = record.riskLevel ?? record.risk_level ?? record.risk
  return (
    record.requiresApproval === true ||
    record.requires_approval === true ||
    record.approvalRequired === true ||
    record.approval_required === true ||
    (typeof risk === 'string' && risk.toLowerCase() === 'high')
  )
}

function toElementQuery(target: string): ElementQuery {
  const value = target.trim()
  if (value.startsWith('selector:')) {
    return { selector: value.slice('selector:'.length).trim() }
  }
  if (value.startsWith('css=')) {
    return { selector: value.slice(4).trim() }
  }
  if (value.startsWith('text=')) {
    return { text: value.slice(5).trim() }
  }
  if (value.startsWith('text:')) {
    return { text: value.slice(5).trim() }
  }
  if (value.startsWith('role=')) {
    const rest = value.slice(5)
    const bracket = rest.indexOf('[')
    if (bracket >= 0 && rest.endsWith(']')) {
      const role = rest.slice(0, bracket).trim()
      const inner = rest.slice(bracket + 1, -1)
      const match = inner.match(/^name=(?:"([^"]*)"|'([^']*)'|(.*))$/)
      const name = match ? (match[1] ?? match[2] ?? match[3])?.trim() : undefined
      return { role, text: name }
    }
    return { role: rest.trim() }
  }
  if (value.startsWith('label=')) {
    return { label: value.slice(6).trim() }
  }
  if (value.startsWith('label:')) {
    return { label: value.slice(6).trim() }
  }
  if (value.startsWith('placeholder=')) {
    return { placeholder: value.slice(12).trim() }
  }
  if (value.startsWith('placeholder:')) {
    return { placeholder: value.slice(12).trim() }
  }
  if (/^[#.[]/.test(value)) {
    return { selector: value }
  }
  return { text: value }
}

function remainingTimeoutMs(task: TaskRecord): number {
  if (!task.startedAt) {
    return Math.max(1, Math.min(task.maxDurationMs, 30_000))
  }
  const remaining = task.maxDurationMs - (Date.now() - task.startedAt)
  return Math.max(1, Math.min(remaining, 30_000))
}

function waitForDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new TaskCancelledError())
      return
    }

    let onAbort: (() => void) | undefined
    const timer = setTimeout(() => {
      if (onAbort) {
        signal.removeEventListener('abort', onAbort)
      }
      resolve()
    }, ms)

    onAbort = () => {
      clearTimeout(timer)
      reject(new TaskCancelledError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

async function runOperation<T>(
  page: Page | null,
  browser: BrowserService,
  signal: AbortSignal,
  action: () => Promise<T>
): Promise<T> {
  if (signal.aborted) {
    throw new TaskCancelledError()
  }

  let onAbort: (() => void) | undefined
  const abortPromise = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      if (page) {
        void page.close().catch(() => undefined)
      } else {
        void browser.close().catch(() => undefined)
      }
      reject(new TaskCancelledError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })

  try {
    return await Promise.race([action(), abortPromise])
  } finally {
    if (onAbort) {
      signal.removeEventListener('abort', onAbort)
    }
  }
}

function errorResult(error: unknown, action: string): StepExecutionResult {
  if (error instanceof StepError) {
    return {
      ok: false,
      error: error.message,
      executed: error.executed,
      retryable: error.retryable
    }
  }

  const message = error instanceof Error ? error.message : String(error)

  if (error instanceof TaskCancelledError) {
    return { ok: false, error: message, executed: false, retryable: false }
  }

  if (error instanceof BrowserClosedError) {
    return {
      ok: false,
      error: message,
      executed: action === 'navigate' || action === 'click' || action === 'type',
      retryable: false
    }
  }

  if (action === 'navigate' || action === 'click' || action === 'type') {
    return { ok: false, error: message, executed: true, retryable: false }
  }

  if (
    error instanceof BrowserTimeoutError ||
    error instanceof ElementNotFoundError ||
    error instanceof AmbiguousElementError ||
    error instanceof ElementInteractionError
  ) {
    return { ok: false, error: message, executed: false, retryable: true }
  }

  return { ok: false, error: message, executed: false, retryable: false }
}

export function createBrowserStepExecutor(
  browser: BrowserService,
  options: BrowserTaskExecutorOptions = {}
): BrowserTaskExecutor {
  let page: Page | null = null

  async function closePage(): Promise<void> {
    const current = page
    page = null
    if (current && !current.isClosed()) {
      await current.close().catch(() => undefined)
    }
  }

  function requirePage(): Page {
    if (!page || page.isClosed()) {
      throw new StepError('No active page. Add a navigate step first.')
    }
    return page
  }

  async function captureFailureScreenshot(
    context: TaskStepContext
  ): Promise<Awaited<ReturnType<ArtifactService['create']>> | null> {
    if (!page || page.isClosed()) {
      return null
    }
    try {
      const shot = await browser.screenshot(page, {
        fileName: `failure-${Date.now()}.png`,
        directory: options.screenshotDirectory,
        timeoutMs: 5000
      })
      const service = options.artifactService ?? artifactService
      return await service.create({
        taskId: context.task.id,
        fileName: `failure-${Date.now()}.png`,
        mimeType: 'image/png',
        data: shot.buffer,
        kind: 'screenshot'
      })
    } catch {
      return null
    }
  }

  const executeStepImpl: StepExecutor = async (context: TaskStepContext): Promise<StepExecutionResult> => {
    const step = context.step as Partial<TaskPlanStep>
    const action = typeof step.action === 'string' ? step.action : ''
    const target = typeof step.target === 'string' ? step.target.trim() : ''
    const value = typeof step.value === 'string' ? step.value : ''

    if (needsApproval(step) && context.approved !== true) {
      return { ok: false, error: 'approval required', executed: false, retryable: false }
    }

    if (context.signal.aborted) {
      return { ok: false, error: 'task cancelled', executed: false, retryable: false }
    }

    const timeoutMs = remainingTimeoutMs(context.task)

    try {
      switch (action) {
        case 'navigate': {
          if (!target) {
            throw new StepError('navigate target is required')
          }
          await closePage()
          const result = await runOperation(null, browser, context.signal, () =>
            browser.navigate(target, { timeoutMs })
          )
          if (context.signal.aborted) {
            await result.page.close().catch(() => undefined)
            throw new TaskCancelledError()
          }
          page = result.page
          return { ok: true, url: result.url, title: result.title }
        }

        case 'read': {
          const activePage = requirePage()
          const content = await runOperation(activePage, browser, context.signal, () =>
            browser.readPage(activePage)
          )
          const lower = target.toLowerCase()
          if (lower === 'title') {
            return { ok: true, url: content.url, title: content.title, text: content.title }
          }
          if (lower === 'url') {
            return { ok: true, url: content.url, title: content.title, text: content.url }
          }
          if (target.startsWith('selector:') || target.startsWith('css=') || /^[#.[]/.test(target)) {
            const query = toElementQuery(target)
            const text = await runOperation(activePage, browser, context.signal, async () => {
              await browser.waitForElement(activePage, query, { timeoutMs })
              const locator = browser.findElement(activePage, query)
              return (await locator.first().innerText({ timeout: timeoutMs })).trim()
            })
            return { ok: true, url: content.url, title: content.title, text }
          }
          return { ok: true, url: content.url, title: content.title, text: content.text }
        }

        case 'click': {
          const activePage = requirePage()
          if (!target) {
            throw new StepError('click target is required')
          }
          await runOperation(activePage, browser, context.signal, () =>
            browser.clickElement(activePage, toElementQuery(target), { timeoutMs })
          )
          return { ok: true }
        }

        case 'type': {
          const activePage = requirePage()
          if (!target) {
            throw new StepError('type target is required')
          }
          await runOperation(activePage, browser, context.signal, () =>
            browser.typeText(activePage, toElementQuery(target), value, { timeoutMs })
          )
          return { ok: true }
        }

        case 'wait': {
          const duration = target.match(/^(\d+)\s*(ms|s)$/i)
          if (duration) {
            const amount = Number(duration[1])
            const ms = duration[2].toLowerCase() === 's' ? amount * 1000 : amount
            await waitForDelay(ms, context.signal)
            return { ok: true }
          }

          const activePage = requirePage()
          const lower = target.toLowerCase()
          if (lower === 'load' || lower === 'domcontentloaded' || lower === 'networkidle') {
            await runOperation(activePage, browser, context.signal, () =>
              browser.waitForPageState(activePage, lower as PageWaitState, { timeoutMs })
            )
            return { ok: true }
          }

          if (!target) {
            await runOperation(activePage, browser, context.signal, () =>
              browser.waitForPageState(activePage, 'load', { timeoutMs })
            )
            return { ok: true }
          }

          await runOperation(activePage, browser, context.signal, () =>
            browser.waitForElement(activePage, toElementQuery(target), { timeoutMs })
          )
          return { ok: true }
        }

        case 'screenshot': {
          const activePage = requirePage()
          const shot = await runOperation(activePage, browser, context.signal, () =>
            browser.screenshot(activePage, {
              fileName: target || undefined,
              directory: options.screenshotDirectory,
              timeoutMs
            })
          )
          const service = options.artifactService ?? artifactService
          let artifact: Awaited<ReturnType<ArtifactService['create']>> | null = null
          try {
            artifact = await service.create({
              taskId: context.task.id,
              fileName: target || shot.path.split(/[\\/]/).pop() || `screenshot-${Date.now()}.png`,
              mimeType: 'image/png',
              data: shot.buffer,
              kind: 'screenshot'
            })
          } catch {
            artifact = null
          }
          return {
            ok: true,
            screenshotPath: artifact ? artifact.id : undefined,
            screenshotUrl: artifact
              ? `/api/tasks/${encodeURIComponent(context.task.id)}/artifacts/${encodeURIComponent(artifact.id)}/download`
              : undefined,
            screenshotArtifactId: artifact?.id,
            artifact,
            artifacts: artifact ? [artifact] : []
          }
        }

        default:
          return {
            ok: false,
            error: `Unsupported task action: ${action || 'unknown'}`,
            executed: false,
            retryable: false
          }
      }
    } catch (error) {
      return errorResult(error, action)
    }
  }

  const executeStep: StepExecutor = async (context: TaskStepContext): Promise<StepExecutionResult> => {
    const result = (await executeStepImpl(context)) as StepExecutionResult
    if (result.ok === false) {
      const failureArtifact = await captureFailureScreenshot(context)
      if (failureArtifact) {
        result.screenshotArtifactId = failureArtifact.id
        result.screenshotUrl = `/api/tasks/${encodeURIComponent(context.task.id)}/artifacts/${encodeURIComponent(failureArtifact.id)}/download`
        result.artifacts = [failureArtifact]
      }
    }
    return result
  }

  async function close(): Promise<void> {
    await closePage()
    await browser.close().catch(() => undefined)
  }

  async function getPageState(): Promise<string> {
    if (!page || page.isClosed()) {
      return ''
    }
    try {
      const content = await browser.readPage(page)
      return `URL: ${content.url}\nTitle: ${content.title}\n${content.text}`.slice(0, 4000)
    } catch {
      return ''
    }
  }

  return { executeStep, close, getPageState }
}