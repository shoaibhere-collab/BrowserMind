import { randomUUID } from 'node:crypto'
import {
  taskHistoryStorage,
  type TaskHistoryStorage,
  type TaskHistoryStore,
  type StoredApprovalState,
  type StoredTask
} from './jsonStorage.js'
import { validateTaskPlan } from './taskPlanValidator.js'
import { maskSecret } from './aiConsent.js'

export const TASK_STATES = [
  'idle',
  'running',
  'waiting_approval',
  'done',
  'failed',
  'cancelled'
] as const

export type TaskState = (typeof TASK_STATES)[number]

export type TaskLimits = {
  maxSteps?: number
  maxActions?: number
  maxDurationMs?: number
  maxRetries?: number
}

export type TaskRecord = {
  id: string
  ownerId: string
  task: string
  state: TaskState
  steps: unknown[]
  currentStepIndex: number
  actionCount: number
  maxSteps: number
  maxActions: number
  maxDurationMs: number
  maxRetries: number
  startedAt: number | null
  finishedAt: number | null
  error: string | null
  cancelled: boolean
  results: unknown[]
}

export const DEFAULT_MAX_TASK_DURATION_MS = 10 * 60 * 1000
export const DEFAULT_MAX_TASK_ACTIONS = 100
export const DEFAULT_MAX_TASK_STEPS = 20
export const DEFAULT_MAX_TASK_RETRIES = 2

export type TaskStepContext = {
  task: TaskRecord
  step: unknown
  index: number
  signal: AbortSignal
  approved?: boolean
}

export type StepExecutionResult =
  | { ok: true; [key: string]: unknown }
  | { ok: false; error?: unknown; executed?: boolean; retryable?: boolean; [key: string]: unknown }

export type StepExecutor = (
  context: TaskStepContext
) => Promise<StepExecutionResult | void> | StepExecutionResult | void

export type TaskApprovalHandler = (context: TaskStepContext) => Promise<boolean> | boolean

export type CreateTaskInput = {
  task: string
  ownerId?: string
  steps?: unknown[]
  limits?: TaskLimits
}

export type RunTaskOptions = {
  steps?: unknown[]
  executeStep?: StepExecutor
  requestApproval?: TaskApprovalHandler
  now?: () => number
  maxRetries?: number
  replan?: (context: {
    task: TaskRecord
    step: unknown
    index: number
    error: unknown
  }) => Promise<unknown[] | null | undefined>
  maxReplans?: number
}

export type TaskManagerOptions = {
  historyStorage?: TaskHistoryStore
}

export type TaskStepStatus =
  | 'running'
  | 'completed'
  | 'failed'
  | 'waiting_approval'
  | 'cancelled'

export type TaskStepEventData = {
  index: number
  action: string
  target: string
  status: TaskStepStatus
}

export type TaskProgressEvent = {
  type: 'status' | 'step' | 'approval_required' | 'error'
  taskId: string
  timestamp: number
  status: TaskState
  currentStepIndex: number
  actionCount: number
  error: string | null
  step?: TaskStepEventData
  approval?: PendingApproval
}

export type TaskProgressListener = (event: TaskProgressEvent) => void

export class TaskLifecycleError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TaskLifecycleError'
  }
}

export type PendingApproval = {
  approvalId: string
  taskId: string
  stepIndex: number
  action: string
  target: string
  value: string
  riskLevel: 'low' | 'medium' | 'high'
  requiresApproval: boolean
  requestedAt: number
}

export type ApprovalStepIdentity = {
  stepIndex: number
  action: string
  target: string
}

export type ApprovalDecision = {
  taskId: string
  approvalId: string
  decision: 'approved' | 'rejected'
  step: PendingApproval
}

export class TaskApprovalError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string
  ) {
    super(message)
    this.name = 'TaskApprovalError'
  }
}

type StoredApproval = {
  record: PendingApproval
  settle: (approved: boolean) => void
}

const ALLOWED_TRANSITIONS: Record<TaskState, TaskState[]> = {
  idle: ['running', 'cancelled', 'failed'],
  running: ['waiting_approval', 'done', 'failed', 'cancelled'],
  waiting_approval: ['running', 'failed', 'cancelled'],
  done: [],
  failed: [],
  cancelled: []
}

export function isTaskState(value: unknown): value is TaskState {
  return typeof value === 'string' && TASK_STATES.includes(value as TaskState)
}

export function canTransitionTaskState(from: TaskState, to: TaskState): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to)
}

export function transitionTaskState(task: TaskRecord, next: TaskState): TaskRecord {
  if (!canTransitionTaskState(task.state, next)) {
    throw new TaskLifecycleError(
      `cannot transition task from ${task.state} to ${next}`
    )
  }
  task.state = next
  if (next === 'cancelled') {
    task.cancelled = true
  }
  if (next === 'done' || next === 'failed' || next === 'cancelled') {
    task.finishedAt = Date.now()
  }
  return task
}

export function canRetryStepError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false
  }
  const record = error as { executed?: unknown; unknown?: unknown; retryable?: unknown }
  if (record.executed === true || record.unknown === true) {
    return false
  }
  return record.retryable === true
}

function normalizeLimits(limits: TaskLimits = {}): {
  maxSteps: number
  maxActions: number
  maxDurationMs: number
  maxRetries: number
} {
  return {
    maxSteps:
      typeof limits.maxSteps === 'number' && limits.maxSteps > 0
        ? limits.maxSteps
        : DEFAULT_MAX_TASK_STEPS,
    maxActions:
      typeof limits.maxActions === 'number' && limits.maxActions > 0
        ? limits.maxActions
        : DEFAULT_MAX_TASK_ACTIONS,
    maxDurationMs:
      typeof limits.maxDurationMs === 'number' && limits.maxDurationMs > 0
        ? limits.maxDurationMs
        : DEFAULT_MAX_TASK_DURATION_MS,
    maxRetries:
      typeof limits.maxRetries === 'number' && limits.maxRetries >= 0
        ? limits.maxRetries
        : DEFAULT_MAX_TASK_RETRIES
  }
}

export class TaskManager {
  private tasks = new Map<string, TaskRecord>()
  private controllers = new Map<string, AbortController>()
  private pendingApprovals = new Map<string, StoredApproval>()
  private approvalStates = new Map<string, StoredApprovalState>()
  private historyStorage?: TaskHistoryStore
  private persistenceQueue: Promise<void> = Promise.resolve()
  private listeners = new Set<TaskProgressListener>()

  constructor(options: TaskManagerOptions = {}) {
    this.historyStorage = options.historyStorage
  }

  subscribe(listener: TaskProgressListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  async restore(): Promise<void> {
    if (!this.historyStorage) {
      return
    }

    const stored = await this.historyStorage.list()
    const repaired: TaskRecord[] = []

    for (const entry of stored) {
      if (
        !entry ||
        typeof entry !== 'object' ||
        typeof entry.id !== 'string' ||
        entry.id.length === 0 ||
        typeof entry.task !== 'string'
      ) {
        continue
      }

      const validState = isTaskState(entry.status)
      const storedState: TaskState = isTaskState(entry.status)
        ? entry.status
        : 'failed'
      const interrupted =
        storedState === 'running' || storedState === 'waiting_approval'
      const state: TaskState = interrupted ? 'failed' : storedState
      const limits = normalizeLimits(entry.limits)
      const results = Array.isArray(entry.results)
        ? cloneJson(entry.results)
        : entry.result !== undefined
          ? cloneJson(Array.isArray(entry.result) ? entry.result : [entry.result])
          : []

      const task: TaskRecord = {
        id: entry.id,
        ownerId: typeof entry.ownerId === 'string' ? entry.ownerId : 'anonymous',
        task: entry.task,
        state,
        steps: Array.isArray(entry.steps) ? cloneJson(entry.steps) : [],
        currentStepIndex:
          typeof entry.currentStepIndex === 'number' ? entry.currentStepIndex : -1,
        actionCount:
          typeof entry.actionCount === 'number' ? entry.actionCount : 0,
        maxSteps: limits.maxSteps,
        maxActions: limits.maxActions,
        maxDurationMs: limits.maxDurationMs,
        maxRetries: limits.maxRetries,
        startedAt: typeof entry.startedAt === 'number' ? entry.startedAt : null,
        finishedAt:
          typeof entry.finishedAt === 'number'
            ? entry.finishedAt
            : interrupted
              ? Date.now()
              : null,
        error: interrupted
          ? 'task interrupted by server restart'
          : validState
            ? typeof entry.error === 'string'
              ? entry.error
              : null
            : 'task state could not be restored',
        cancelled: entry.cancelled === true || state === 'cancelled',
        results
      }

      const approvalState = normalizeStoredApproval(
        entry.approval ?? entry.pendingApproval,
        task.id
      )
      if (approvalState) {
        if (interrupted && approvalState.decision === 'pending') {
          approvalState.decision = 'cancelled'
          approvalState.decidedAt = Date.now()
        }
        this.approvalStates.set(task.id, approvalState)
      }

      this.tasks.set(task.id, task)
      if (interrupted || !validState) {
        repaired.push(task)
      }
    }

    for (const task of repaired) {
      this.enqueuePersist(task)
    }
    await this.flushPersistence()
  }

  async flushPersistence(): Promise<void> {
    await this.persistenceQueue
  }

  getApprovalState(taskId: string): StoredApprovalState | null {
    const state = this.approvalStates.get(taskId)
    return state ? { ...state } : null
  }

  private buildStoredTask(task: TaskRecord): StoredTask {
    const pending = this.pendingApprovals.get(task.id)?.record
    const approvalState = this.approvalStates.get(task.id)
    const pendingState: StoredApprovalState | null = pending
      ? { ...pending, decision: 'pending' }
      : null

    return {
      id: task.id,
      ownerId: task.ownerId,
      task: maskSecret(task.task),
      status: task.state,
      steps: cloneJson(task.steps),
      result: cloneJson(task.results),
      results: cloneJson(task.results),
      currentStepIndex: task.currentStepIndex,
      actionCount: task.actionCount,
      limits: {
        maxSteps: task.maxSteps,
        maxActions: task.maxActions,
        maxDurationMs: task.maxDurationMs,
        maxRetries: task.maxRetries
      },
      startedAt: task.startedAt,
      finishedAt: task.finishedAt,
      error: typeof task.error === 'string' ? maskSecret(task.error) : task.error,
      cancelled: task.cancelled,
      pendingApproval: pendingState,
      approval: approvalState ? { ...approvalState } : pendingState
    }
  }

  private emitTaskEvent(
    task: TaskRecord,
    type: TaskProgressEvent['type'],
    extra: { step?: TaskStepEventData; approval?: PendingApproval } = {}
  ): void {
    const event: TaskProgressEvent = {
      type,
      taskId: task.id,
      timestamp: Date.now(),
      status: task.state,
      currentStepIndex: task.currentStepIndex,
      actionCount: task.actionCount,
      error: sanitizeEventError(task.error),
      ...(extra.step ? { step: extra.step } : {}),
      ...(extra.approval
        ? { approval: { ...extra.approval, value: '' } }
        : {})
    }

    for (const listener of [...this.listeners]) {
      try {
        listener(event)
      } catch {
        // A progress listener must not break task execution.
      }
    }
  }

  private emitStepStatus(
    task: TaskRecord,
    index: number,
    status: TaskStepStatus
  ): void {
    const identity = readStepIdentity(task.steps[index])
    this.emitTaskEvent(task, 'step', {
      step: {
        index,
        action: identity.action,
        target: identity.target,
        status
      }
    })
  }

  private enqueuePersist(task: TaskRecord): void {
    const storage = this.historyStorage
    if (!storage) {
      return
    }

    let snapshot: StoredTask
    try {
      snapshot = this.buildStoredTask(task)
    } catch (error) {
      console.warn(
        `Could not prepare task history for ${task.id}:`,
        error instanceof Error ? error.message : error
      )
      return
    }

    const write = () =>
      storage.save(snapshot).catch((error) => {
        console.warn(
          `Could not persist task history for ${task.id}:`,
          error instanceof Error ? error.message : error
        )
      })
    this.persistenceQueue = this.persistenceQueue.then(write, write)
  }

  createTask(input: CreateTaskInput): TaskRecord {
    if (typeof input.task !== 'string' || input.task.trim().length === 0) {
      throw new TaskLifecycleError('task must be a non-empty string')
    }
    const limits = normalizeLimits(input.limits)
    const task: TaskRecord = {
      id: randomUUID(),
      ownerId: input.ownerId || 'anonymous',
      task: maskSecret(input.task),
      state: 'idle',
      steps: Array.isArray(input.steps) ? [...input.steps] : [],
      currentStepIndex: -1,
      actionCount: 0,
      maxSteps: limits.maxSteps,
      maxActions: limits.maxActions,
      maxDurationMs: limits.maxDurationMs,
      maxRetries: limits.maxRetries,
      startedAt: null,
      finishedAt: null,
      error: null,
      cancelled: false,
      results: []
    }
    this.tasks.set(task.id, task)
    this.enqueuePersist(task)
    this.emitTaskEvent(task, 'status')
    return task
  }

  getTask(id: string): TaskRecord | undefined {
    return this.tasks.get(id)
  }

  getTaskForOwner(id: string, ownerId: string): TaskRecord | undefined {
    const task = this.tasks.get(id)
    if (!task || task.ownerId !== ownerId) {
      return undefined
    }
    return task
  }

  listTasks(): TaskRecord[] {
    return [...this.tasks.values()]
  }

  async deleteTask(id: string): Promise<boolean> {
    const task = this.tasks.get(id)
    if (!task) {
      return false
    }
    this.tasks.delete(id)
    this.controllers.delete(id)
    this.pendingApprovals.delete(id)
    this.approvalStates.delete(id)
    if (this.historyStorage) {
      await this.historyStorage.delete(id)
    }
    await this.flushPersistence()
    return true
  }

  async delete(id: string): Promise<boolean> {
    return this.deleteTask(id)
  }

  async removeTask(id: string): Promise<boolean> {
    return this.deleteTask(id)
  }

  async clearTasks(): Promise<void> {
    this.tasks.clear()
    this.controllers.clear()
    this.pendingApprovals.clear()
    this.approvalStates.clear()
    if (this.historyStorage) {
      await this.historyStorage.clear()
    }
    await this.flushPersistence()
  }

  async clear(): Promise<void> {
    await this.clearTasks()
  }

  async clearAll(): Promise<void> {
    await this.clearTasks()
  }

  async deleteAll(): Promise<void> {
    await this.clearTasks()
  }

  async deleteAllTasks(): Promise<void> {
    await this.clearTasks()
  }

  async deleteAllData(): Promise<void> {
    await this.clearTasks()
  }

  cancelTask(id: string): TaskRecord {
    const task = this.getTask(id)
    if (!task) {
      throw new TaskLifecycleError('task not found')
    }
    if ((task.state as TaskState) === 'done' || (task.state as TaskState) === 'failed' || (task.state as TaskState) === 'cancelled') {
      return task
    }
    task.cancelled = true
    if ((task.state as TaskState) === 'idle') {
      transitionTaskState(task, 'cancelled')
    } else if ((task.state as TaskState) === 'running' || (task.state as TaskState) === 'waiting_approval') {
      transitionTaskState(task, 'cancelled')
    }
    const controller = this.controllers.get(id)
    controller?.abort()
    if (task.state === 'cancelled') {
      if (task.currentStepIndex >= 0) {
        this.emitStepStatus(task, task.currentStepIndex, 'cancelled')
      }
      this.emitTaskEvent(task, 'status')
    }
    this.enqueuePersist(task)
    return task
  }

  getPendingApproval(taskId: string): PendingApproval | null {
    const pending = this.pendingApprovals.get(taskId)
    return pending ? { ...pending.record } : null
  }

  requestStepApproval(context: TaskStepContext): Promise<boolean> {
    const { task, step, index, signal } = context
    if (this.pendingApprovals.has(task.id)) {
      throw new TaskLifecycleError('task already has a pending approval')
    }

    const identity = readStepIdentity(step)
    const record: PendingApproval = {
      approvalId: randomUUID(),
      taskId: task.id,
      stepIndex: index,
      ...identity,
      requiresApproval: true,
      requestedAt: Date.now()
    }

    return new Promise<boolean>((resolve) => {
      let settled = false
      let onAbort: (() => void) | undefined

      const settle = (approved: boolean) => {
        if (settled) {
          return
        }
        settled = true
        if (onAbort) {
          signal.removeEventListener('abort', onAbort)
        }
        const current = this.pendingApprovals.get(task.id)
        if (current?.record.approvalId === record.approvalId) {
          this.pendingApprovals.delete(task.id)
        }
        resolve(approved)
      }

      if (signal.aborted) {
        settle(false)
        return
      }

      onAbort = () => {
        const current = this.approvalStates.get(task.id)
        if (
          current?.approvalId === record.approvalId &&
          current.decision === 'pending'
        ) {
          this.approvalStates.set(task.id, {
            ...current,
            decision: 'cancelled',
            decidedAt: Date.now()
          })
        }
        settle(false)
      }
      signal.addEventListener('abort', onAbort, { once: true })
      this.pendingApprovals.set(task.id, { record, settle })
      this.approvalStates.set(task.id, { ...record, decision: 'pending' })
      this.enqueuePersist(task)
      this.emitTaskEvent(task, 'approval_required', { approval: record })
    })
  }

  approvePendingStep(
    taskId: string,
    approvalId: string,
    identity: ApprovalStepIdentity,
    editedValue?: string
  ): ApprovalDecision {
    return this.decidePendingStep(taskId, approvalId, identity, true, editedValue)
  }

  rejectPendingStep(
    taskId: string,
    approvalId: string,
    identity: ApprovalStepIdentity
  ): ApprovalDecision {
    return this.decidePendingStep(taskId, approvalId, identity, false)
  }

  private decidePendingStep(
    taskId: string,
    approvalId: string,
    identity: ApprovalStepIdentity,
    approved: boolean,
    editedValue?: string
  ): ApprovalDecision {
    const task = this.getTask(taskId)
    if (!task) {
      throw new TaskApprovalError(404, 'task_not_found', 'task not found')
    }
    if (task.state !== 'waiting_approval') {
      throw new TaskApprovalError(
        409,
        'invalid_task_state',
        'task is not waiting for approval'
      )
    }

    const pending = this.pendingApprovals.get(taskId)
    if (!pending) {
      throw new TaskApprovalError(
        409,
        'no_pending_approval',
        'task has no pending approval'
      )
    }

    const record = pending.record
    if (record.approvalId !== approvalId) {
      throw new TaskApprovalError(
        409,
        'stale_approval',
        'approval request is stale or invalid'
      )
    }
    if (record.stepIndex !== task.currentStepIndex) {
      throw new TaskApprovalError(
        409,
        'stale_approval',
        'approval step is no longer current'
      )
    }
    if (
      identity.stepIndex !== record.stepIndex ||
      identity.action !== record.action ||
      identity.target !== record.target
    ) {
      throw new TaskApprovalError(
        409,
        'approval_mismatch',
        'approval does not match the pending step'
      )
    }

    if (approved && typeof editedValue === 'string') {
      const step = task.steps[record.stepIndex]
      if (step && typeof step === 'object' && !Array.isArray(step)) {
        ;(step as Record<string, unknown>).value = editedValue
      }
      record.value = editedValue
    }

    const decision = approved ? 'approved' : 'rejected'
    this.approvalStates.set(taskId, {
      ...record,
      decision,
      decidedAt: Date.now()
    })
    pending.settle(approved)
    this.enqueuePersist(task)
    return {
      taskId,
      approvalId,
      decision,
      step: { ...record }
    }
  }

  async runTask(id: string, options: RunTaskOptions = {}): Promise<TaskRecord> {
    const task = this.getTask(id)
    if (!task) {
      throw new TaskLifecycleError('task not found')
    }
    if (task.state !== 'idle') {
      throw new TaskLifecycleError('task is not idle')
    }

    const steps = Array.isArray(options.steps) ? options.steps : task.steps
    if (steps.length === 0) {
      task.error = 'task has no steps to execute'
      transitionTaskState(task, 'failed')
      this.emitTaskEvent(task, 'error')
      this.emitTaskEvent(task, 'status')
      this.enqueuePersist(task)
      return task
    }
    if (steps.length > task.maxSteps) {
      task.error = `task plan exceeds the maximum of ${task.maxSteps} steps`
      transitionTaskState(task, 'failed')
      this.emitTaskEvent(task, 'error')
      this.emitTaskEvent(task, 'status')
      this.enqueuePersist(task)
      return task
    }
    task.steps = [...steps]

    const now = options.now ?? (() => Date.now())
    const executeStep = options.executeStep ?? (async () => ({ ok: true }))
    const maxRetries =
      typeof options.maxRetries === 'number' && options.maxRetries >= 0
        ? options.maxRetries
        : task.maxRetries

    task.startedAt = now()
    transitionTaskState(task, 'running')
    this.emitTaskEvent(task, 'status')
    this.enqueuePersist(task)
    const controller = new AbortController()
    this.controllers.set(id, controller)

    try {
      const maxReplans =
        typeof options.maxReplans === 'number' && options.maxReplans >= 0
          ? options.maxReplans
          : 1
      let replanAttempts = 0
      let index = 0
      while (index < task.steps.length) {
        if (task.cancelled) {
          if ((task.state as TaskState) === 'running') {
            transitionTaskState(task, 'cancelled')
          }
          return task
        }

        const elapsed = now() - (task.startedAt ?? now())
        if (elapsed > task.maxDurationMs) {
          task.error = 'task exceeded maximum duration'
          if ((task.state as TaskState) === 'running') {
            transitionTaskState(task, 'failed')
          }
          this.emitTaskEvent(task, 'error')
          this.emitTaskEvent(task, 'status')
          return task
        }

        if (task.actionCount >= task.maxActions) {
          task.error = 'task exceeded maximum action count'
          if ((task.state as TaskState) === 'running') {
            transitionTaskState(task, 'failed')
          }
          this.emitTaskEvent(task, 'error')
          this.emitTaskEvent(task, 'status')
          return task
        }

        const step = task.steps[index]
        task.currentStepIndex = index
        let approved = false

        if (isApprovalRequired(step) || isHighRiskStep(step)) {
          if (!options.requestApproval) {
            task.error = 'approval required'
            if ((task.state as TaskState) === 'running') {
              transitionTaskState(task, 'failed')
            }
            this.emitStepStatus(task, index, 'failed')
            this.emitTaskEvent(task, 'error')
            this.emitTaskEvent(task, 'status')
            return task
          }

          transitionTaskState(task, 'waiting_approval')
          this.emitStepStatus(task, index, 'waiting_approval')
          this.emitTaskEvent(task, 'status')
          this.enqueuePersist(task)
          const accepted = await options.requestApproval({
            task,
            step,
            index,
            signal: controller.signal
          })
          if (task.cancelled) {
            if ((task.state as TaskState) === 'waiting_approval') {
              transitionTaskState(task, 'cancelled')
            }
            return task
          }
          if (!accepted) {
            task.error = 'approval denied'
            if ((task.state as TaskState) === 'waiting_approval') {
              transitionTaskState(task, 'failed')
            }
            this.emitStepStatus(task, index, 'failed')
            this.emitTaskEvent(task, 'error')
            this.emitTaskEvent(task, 'status')
            return task
          }
          approved = true
          if ((task.state as TaskState) === 'waiting_approval') {
            transitionTaskState(task, 'running')
            this.emitTaskEvent(task, 'status')
            this.enqueuePersist(task)
          }
        }

        task.actionCount += 1
        this.emitStepStatus(task, index, 'running')
        this.enqueuePersist(task)
        const context: TaskStepContext = {
          task,
          step,
          index,
          signal: controller.signal,
          approved
        }

        let outcome: StepExecutionResult | void
        try {
          outcome = await this.executeWithRetry(
            executeStep,
            context,
            maxRetries,
            task,
            now,
            controller
          )
        } catch (error) {
          outcome = { ok: false, error, executed: false, retryable: false }
        }

        if (task.cancelled) {
          if ((task.state as TaskState) === 'running') {
            transitionTaskState(task, 'cancelled')
          }
          return task
        }

        const elapsedAfter = now() - (task.startedAt ?? now())
        if (elapsedAfter > task.maxDurationMs) {
          task.error = 'task exceeded maximum duration'
          if ((task.state as TaskState) === 'running') {
            transitionTaskState(task, 'failed')
          }
          this.emitStepStatus(task, index, 'failed')
          this.emitTaskEvent(task, 'error')
          this.emitTaskEvent(task, 'status')
          return task
        }

        if (outcome && typeof outcome === 'object' && 'ok' in outcome && outcome.ok === false) {
          const failedError = outcome.error ?? 'step failed'
          if (options.replan && replanAttempts < maxReplans) {
            replanAttempts += 1
            let replacement: unknown[] | null | undefined
            try {
              replacement = await options.replan({
                task,
                step,
                index,
                error: failedError
              })
            } catch {
              replacement = null
            }

            let validatedReplacement: unknown[] | null = null
            if (Array.isArray(replacement) && replacement.length > 0) {
              try {
                const validated = validateTaskPlan({ steps: replacement })
                if (index + validated.steps.length <= task.maxSteps) {
                  validatedReplacement = validated.steps
                }
              } catch {
                validatedReplacement = null
              }
            }

            if (validatedReplacement) {
              task.steps = [...task.steps.slice(0, index), ...validatedReplacement]
              task.error = null
              this.emitStepStatus(task, index, 'failed')
              this.enqueuePersist(task)
              continue
            }
          }

          task.error = stringifyError(failedError)
          if ((task.state as TaskState) === 'running') {
            transitionTaskState(task, 'failed')
          }
          this.emitStepStatus(task, index, 'failed')
          this.emitTaskEvent(task, 'error')
          this.emitTaskEvent(task, 'status')
          return task
        }

        task.results.push(outcome ?? { ok: true })
        this.emitStepStatus(task, index, 'completed')
        this.enqueuePersist(task)
        index += 1
      }

      if ((task.state as TaskState) === 'running') {
        transitionTaskState(task, 'done')
      }
      this.emitTaskEvent(task, 'status')
      return task
    } catch (error) {
      task.error = stringifyError(error)
      if ((task.state as TaskState) === 'running' || (task.state as TaskState) === 'waiting_approval') {
        transitionTaskState(task, 'failed')
      }
      this.emitTaskEvent(task, 'error')
      this.emitTaskEvent(task, 'status')
      return task
    } finally {
      this.controllers.delete(id)
      this.enqueuePersist(task)
    }
  }

  private async executeWithRetry(
    executeStep: StepExecutor,
    context: TaskStepContext,
    maxRetries: number,
    task: TaskRecord,
    now: () => number,
    controller: AbortController
  ): Promise<StepExecutionResult | void> {
    let lastError: unknown
    let attempt = 0

    while (attempt <= maxRetries) {
      if (task.cancelled || controller.signal.aborted) {
        throw new TaskLifecycleError('task cancelled')
      }
      const elapsed = now() - (task.startedAt ?? now())
      if (elapsed > task.maxDurationMs) {
        throw new TaskLifecycleError('task exceeded maximum duration')
      }

      try {
        const result = await executeStep(context)
        if (result && typeof result === 'object' && 'ok' in result && result.ok === false) {
          if (result.executed === true || result.unknown === true || !result.retryable) {
            return result
          }
          lastError = result.error ?? new Error('step failed')
          if (attempt >= maxRetries || !canRetryStepError(result)) {
            return result
          }
        } else {
          return result
        }
      } catch (error) {
        lastError = error
        if (attempt >= maxRetries || !canRetryStepError(error)) {
          throw error
        }
      }

      attempt += 1
    }

    if (lastError && typeof lastError === 'object' && 'ok' in (lastError as object)) {
      return lastError as StepExecutionResult
    }
    throw lastError instanceof Error ? lastError : new Error('step failed')
  }
}

function readStepIdentity(step: unknown): {
  action: string
  target: string
  value: string
  riskLevel: 'low' | 'medium' | 'high'
} {
  if (!step || typeof step !== 'object' || Array.isArray(step)) {
    return { action: 'unknown', target: '', value: '', riskLevel: 'low' }
  }
  const record = step as Record<string, unknown>
  const action = typeof record.action === 'string' ? record.action : 'unknown'
  const target = typeof record.target === 'string' ? record.target : ''
  const value = typeof record.value === 'string' ? record.value : ''
  const rawRisk = record.riskLevel ?? record.risk_level ?? record.risk
  const normalizedRisk = typeof rawRisk === 'string' ? rawRisk.toLowerCase() : 'low'
  const riskLevel =
    normalizedRisk === 'high' || normalizedRisk === 'medium'
      ? normalizedRisk
      : 'low'
  return { action, target, value, riskLevel }
}

function isApprovalRequired(step: unknown): boolean {
  if (!step || typeof step !== 'object' || Array.isArray(step)) {
    return false
  }
  const record = step as {
    requiresApproval?: unknown
    requires_approval?: unknown
    approvalRequired?: unknown
    approval_required?: unknown
  }
  return (
    record.requiresApproval === true ||
    record.requires_approval === true ||
    record.approvalRequired === true ||
    record.approval_required === true
  )
}

function isHighRiskStep(step: unknown): boolean {
  if (!step || typeof step !== 'object' || Array.isArray(step)) {
    return false
  }
  const record = step as { riskLevel?: unknown; risk_level?: unknown; risk?: unknown }
  const risk = record.riskLevel ?? record.risk_level ?? record.risk
  return typeof risk === 'string' && risk.toLowerCase() === 'high'
}

function stringifyError(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }
  if (typeof error === 'string') {
    return error
  }
  try {
    return JSON.stringify(error)
  } catch {
    return String(error)
  }
}

function sanitizeEventError(error: string | null): string | null {
  if (typeof error !== 'string') {
    return null
  }
  return error.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 500)
}

function cloneJson<T>(value: T): T {
  if (value === undefined) {
    return value
  }
  try {
    return JSON.parse(JSON.stringify(value)) as T
  } catch {
    return value
  }
}

function normalizeStoredApproval(
  value: unknown,
  taskId: string
): StoredApprovalState | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const record = value as Record<string, unknown>
  if (
    typeof record.approvalId !== 'string' ||
    record.approvalId.length === 0 ||
    typeof record.stepIndex !== 'number' ||
    !Number.isInteger(record.stepIndex) ||
    typeof record.action !== 'string' ||
    typeof record.target !== 'string'
  ) {
    return null
  }

  const decision =
    record.decision === 'approved' ||
    record.decision === 'rejected' ||
    record.decision === 'cancelled'
      ? record.decision
      : 'pending'
  const rawRisk = record.riskLevel
  const riskLevel =
    rawRisk === 'high' || rawRisk === 'medium' || rawRisk === 'low'
      ? rawRisk
      : 'low'

  return {
    approvalId: record.approvalId,
    taskId,
    stepIndex: record.stepIndex,
    action: record.action,
    target: record.target,
    value: typeof record.value === 'string' ? record.value : '',
    riskLevel,
    requiresApproval: record.requiresApproval === true,
    requestedAt:
      typeof record.requestedAt === 'number' ? record.requestedAt : Date.now(),
    decision,
    decidedAt:
      typeof record.decidedAt === 'number' ? record.decidedAt : undefined
  }
}

export const taskManager = new TaskManager({
  historyStorage: taskHistoryStorage
})
