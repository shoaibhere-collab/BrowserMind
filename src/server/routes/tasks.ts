import { Router, type NextFunction, type Request, type Response } from 'express'
import { validateRequest } from '../middleware/validateRequest.js'
import { browserService } from '../services/browser.js'
import { createBrowserStepExecutor, type BrowserTaskExecutor } from '../services/taskExecutor.js'
import {
  taskTicketStore,
  type TaskTicketStore
} from '../realtime/taskTickets.js'
import { artifactService } from '../services/artifactService.js'
import { taskManager,
  TaskApprovalError,
  TaskLifecycleError,
  type TaskManager
} from '../services/taskLifecycle.js'
import { TaskPlanValidationError,
  validateTaskPlan
} from '../services/taskPlanValidator.js'
import { getOwnerId } from '../middleware/authValidation.js'
import { generateTaskPlan } from '../services/taskPlanner.js'

type CreateBody = {
  task?: unknown
  steps?: unknown
  limits?: unknown
}

type RunBody = {
  steps?: unknown
}

type ApprovalBody = {
  stepIndex?: unknown
  action?: unknown
  target?: unknown
  value?: unknown
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function validateCreate(request: { body?: unknown }) {
  const body = request.body as CreateBody | undefined
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, message: 'Request body must be a JSON object' }
  }
  if (typeof body.task !== 'string' || body.task.trim().length === 0) {
    return { ok: false, message: 'task must be a non-empty string' }
  }
  if (body.steps !== undefined && !Array.isArray(body.steps)) {
    return { ok: false, message: 'steps must be an array' }
  }
  return { ok: true }
}

function validateRun(request: { body?: unknown }) {
  const body = (request.body ?? {}) as RunBody
  if (typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, message: 'Request body must be a JSON object' }
  }
  if (body.steps !== undefined && !Array.isArray(body.steps)) {
    return { ok: false, message: 'steps must be an array' }
  }
  return { ok: true }
}

function validateApproval(request: { body?: unknown }) {
  const body = request.body as ApprovalBody | undefined
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, message: 'Request body must be a JSON object' }
  }
  if (
    typeof body.stepIndex !== 'number' ||
    !Number.isInteger(body.stepIndex) ||
    body.stepIndex < 0
  ) {
    return { ok: false, message: 'stepIndex must be a non-negative integer' }
  }
  if (typeof body.action !== 'string' || body.action.length === 0) {
    return { ok: false, message: 'action must be a non-empty string' }
  }
  if (typeof body.target !== 'string') {
    return { ok: false, message: 'target must be a string' }
  }
  if (body.value !== undefined && typeof body.value !== 'string') {
    return { ok: false, message: 'value must be a string' }
  }
  return { ok: true }
}

function validateSteps(
  steps: unknown[]
): { ok: true; steps: unknown[] } | { ok: false; message: string } {
  try {
    return { ok: true, steps: validateTaskPlan({ steps }).steps }
  } catch (error) {
    if (error instanceof TaskPlanValidationError) {
      return { ok: false, message: error.message }
    }
    throw error
  }
}

export function createTaskRouter(
  manager: TaskManager = taskManager,
  ticketStore: TaskTicketStore = taskTicketStore
): Router {
  const router = Router()
  const executors = new Map<string, BrowserTaskExecutor>()

  router.post('/', validateRequest(validateCreate), async (request, response, next) => {
    try {
      const body = request.body as CreateBody
      let steps: unknown[] | undefined

      if (Array.isArray(body.steps)) {
        const validated = validateSteps(body.steps)
        if (!validated.ok) {
          response.status(400).json({ error: validated.message, code: 'invalid_task_plan' })
          return
        }
        steps = validated.steps
      }

      const ownerId = getOwnerId(request)
      const task = manager.createTask({
        ownerId,
        task: body.task as string,
        steps,
        limits:
          body.limits && typeof body.limits === 'object' && !Array.isArray(body.limits)
            ? (body.limits as Record<string, unknown>)
            : undefined
      })
      await manager.flushPersistence()

      response.status(201).json({
        taskId: task.id,
        status: task.state
      })
    } catch (error) {
      next(error)
    }
  })

  router.get('/:id', async (request, response) => {
    const ownerId = getOwnerId(request)
    const task = manager.getTaskForOwner(String(request.params.id), ownerId)
    if (!task) {
      response.status(404).json({ error: 'task not found' })
      return
    }

    const artifacts = await artifactService.list(task.id)
    response.json({
      taskId: task.id,
      task: task.task,
      status: task.state,
      currentStepIndex: task.currentStepIndex,
      actionCount: task.actionCount,
      error: task.error,
      startedAt: task.startedAt,
      finishedAt: task.finishedAt,
      results: task.results,
      steps: task.steps,
      pendingApproval: manager.getPendingApproval(task.id),
      artifacts
    })
  })

  router.post('/:id/cancel', async (request, response) => {
    try {
      const ownerId = getOwnerId(request)
      const existing = manager.getTaskForOwner(String(request.params.id), ownerId)
      if (!existing) {
        response.status(404).json({ error: 'task not found' })
        return
      }
      const task = manager.cancelTask(String(request.params.id))
      await manager.flushPersistence()
      response.json({
        taskId: task.id,
        status: task.state
      })
    } catch {
      response.status(404).json({ error: 'task not found' })
    }
  })

  router.post('/:id/run', validateRequest(validateRun), async (request, response, next) => {
    try {
      const taskId = String(request.params.id)
      const ownerId = getOwnerId(request)
      const existing = manager.getTaskForOwner(taskId, ownerId)
      if (!existing) {
        response.status(404).json({ error: 'task not found' })
        return
      }

      const body = (request.body ?? {}) as RunBody
      const rawSteps = Array.isArray(body.steps) ? body.steps : existing.steps
      const validated = validateSteps(rawSteps)
      if (!validated.ok) {
        response.status(400).json({ error: validated.message, code: 'invalid_task_plan' })
        return
      }

      const executor = createBrowserStepExecutor(browserService, { artifactService })
      executors.set(taskId, executor)
      const replan = async (context: { step: unknown; error: unknown }) => {
        const pageState = await executor.getPageState()
        const failedStep = context.step
        const untrustedContext =
          `Failed step: ${JSON.stringify(failedStep)}\n` +
          `Error: ${String(context.error)}\n` +
          `Current page state:\n${pageState}`
        try {
          const result = await generateTaskPlan(existing.task, untrustedContext)
          return result.plan.steps
        } catch {
          return null
        }
      }
      const runPromise = manager.runTask(taskId, {
        steps: validated.steps,
        executeStep: executor.executeStep,
        requestApproval: (context) => manager.requestStepApproval(context),
        replan,
        maxReplans: 1
      })
      const finalized = runPromise.finally(() => {
        executors.delete(taskId)
        return executor.close()
      })

      let snapshot = manager.getTask(taskId)
      while (snapshot && snapshot.state === 'running') {
        await delay(10)
        snapshot = manager.getTask(taskId)
      }

      if (snapshot && snapshot.state === 'waiting_approval') {
        void finalized.catch(() => undefined)
        await manager.flushPersistence()
        response.status(202).json({
          taskId: snapshot.id,
          status: snapshot.state,
          currentStepIndex: snapshot.currentStepIndex,
          actionCount: snapshot.actionCount,
          error: snapshot.error,
          startedAt: snapshot.startedAt,
          finishedAt: snapshot.finishedAt,
          results: snapshot.results,
          steps: snapshot.steps,
          pendingApproval: manager.getPendingApproval(snapshot.id),
          artifacts: await artifactService.list(snapshot.id)
        })
        return
      }

      const task = await finalized
      await manager.flushPersistence()
      response.json({
        taskId: task.id,
        status: task.state,
        currentStepIndex: task.currentStepIndex,
        actionCount: task.actionCount,
        error: task.error,
        startedAt: task.startedAt,
        finishedAt: task.finishedAt,
        results: task.results,
        steps: task.steps,
        pendingApproval: manager.getPendingApproval(task.id),
        artifacts: await artifactService.list(task.id)
      })
    } catch (error) {
      if (error instanceof TaskLifecycleError) {
        response.status(409).json({ error: error.message })
        return
      }
      next(error)
    }
  })

  async function handleApproval(
    decision: 'approve' | 'reject',
    request: Request,
    response: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const taskId = String(request.params.id)
      const approvalId = String(request.params.approvalId)
      const body = request.body as ApprovalBody
      const identity = {
        stepIndex: body.stepIndex as number,
        action: body.action as string,
        target: body.target as string
      }
      const ownerId = getOwnerId(request)
      const task = manager.getTaskForOwner(taskId, ownerId)
      if (!task) {
        response.status(404).json({ error: 'task not found' })
        return
      }
      const editedValue =
        typeof body.value === 'string' ? body.value : undefined
      const result =
        decision === 'approve'
          ? manager.approvePendingStep(taskId, approvalId, identity, editedValue)
          : manager.rejectPendingStep(taskId, approvalId, identity)
      await manager.flushPersistence()
      response.json(result)
    } catch (error) {
      if (error instanceof TaskApprovalError) {
        response.status(error.statusCode).json({ error: error.message, code: error.code })
        return
      }
      next(error)
    }
  }

  router.post(
    '/:id/approvals/:approvalId/approve',
    validateRequest(validateApproval),
    (request, response, next) => handleApproval('approve', request, response, next)
  )

  router.post(
    '/:id/approvals/:approvalId/reject',
    validateRequest(validateApproval),
    (request, response, next) => handleApproval('reject', request, response, next)
  )

  router.delete('/:id', async (request, response, next) => {
    try {
      const id = String(request.params.id)
      const ownerId = getOwnerId(request)
      const existing = manager.getTaskForOwner(id, ownerId)
      if (!existing) {
        response.status(404).json({ error: 'task not found' })
        return
      }
      try {
        manager.cancelTask(id)
      } catch {
        // Ignore cancellation errors for non-running tasks.
      }
      const executor = executors.get(id)
      if (executor) {
        await executor.close().catch(() => undefined)
        executors.delete(id)
      } else {
        await browserService.close().catch(() => undefined)
      }
      await artifactService.deleteByTask(id).catch(() => undefined)
      const deleted = await manager.deleteTask(id)
      if (!deleted) {
        response.status(404).json({ error: 'task not found' })
        return
      }
      await manager.flushPersistence()
      response.status(200).json({ deleted: true, taskId: id })
    } catch (error) {
      next(error)
    }
  })

  async function closeAllExecutors(): Promise<void> {
    for (const [id, executor] of [...executors.entries()]) {
      await executor.close().catch(() => undefined)
      executors.delete(id)
    }
    await browserService.close().catch(() => undefined)
  }

  router.delete('/', async (_request, response, next) => {
    try {
      await closeAllExecutors()
      await artifactService['metadata'].clear().catch(() => undefined)
      await manager.clearTasks()
      await manager.flushPersistence()
      response.status(200).json({ deleted: true, cleared: true })
    } catch (error) {
      next(error)
    }
  })

  router.post('/clear', async (_request, response, next) => {
    try {
      await closeAllExecutors()
      await artifactService['metadata'].clear().catch(() => undefined)
      await manager.clearTasks()
      await manager.flushPersistence()
      response.status(200).json({ deleted: true, cleared: true })
    } catch (error) {
      next(error)
    }
  })

  router.post('/delete-all', async (_request, response, next) => {
    try {
      await closeAllExecutors()
      await artifactService['metadata'].clear().catch(() => undefined)
      await manager.clearTasks()
      await manager.flushPersistence()
      response.status(200).json({ deleted: true, cleared: true })
    } catch (error) {
      next(error)
    }
  })

  router.post('/:id/ws-ticket', (request, response) => {
    const ownerId = getOwnerId(request)
    const task = manager.getTaskForOwner(String(request.params.id), ownerId)
    if (!task) {
      response.status(404).json({ error: 'task not found' })
      return
    }

    const issued = ticketStore.issue(task.id, ownerId)
    response.setHeader('Cache-Control', 'no-store')
    response.status(201).json(issued)
  })

  return router
}