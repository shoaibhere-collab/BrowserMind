import { Router } from 'express'
import { validateRequest } from '../middleware/validateRequest.js'
import { GeminiProviderError } from '../services/geminiProvider.js'
import {
  generateTaskPlan,
  prepareTaskPlanning
} from '../services/taskPlanner.js'
import {
  ConsentRequiredError,
  reviewCloudRequest,
  type CloudConsentReview
} from '../services/aiConsent.js'
import {
  parseTaskPlan,
  TaskPlanValidationError
} from '../services/taskPlanValidator.js'
import { memoryConsentStorage } from '../services/consentStorage.js'

type PlanBody = {
  task?: unknown
  prompt?: unknown
  context?: unknown
  pageContent?: unknown
  consent?: { granted?: unknown; consentId?: unknown }
  consentId?: unknown
}

function validatePlan(request: { body?: unknown }) {
  const body = request.body as PlanBody | undefined
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, message: 'Request body must be a JSON object' }
  }

  const task = body.task ?? body.prompt
  if (typeof task !== 'string' || task.trim().length === 0) {
    return { ok: false, message: 'task must be a non-empty string' }
  }
  if (task.length > 10_000) {
    return { ok: false, message: 'task must be at most 10000 characters' }
  }

  const context = body.context ?? body.pageContent
  if (context !== undefined && typeof context !== 'string') {
    return { ok: false, message: 'context must be a string' }
  }

  if (body.consent !== undefined && typeof body.consent !== 'object') {
    return { ok: false, message: 'consent must be an object' }
  }
  if (body.consentId !== undefined && typeof body.consentId !== 'string') {
    return { ok: false, message: 'consentId must be a string' }
  }

  return { ok: true }
}

export function createPlanRouter(
  consentStorage = memoryConsentStorage
): Router {
  const router = Router()

  router.post('/', validateRequest(validatePlan), async (request, response, next) => {
    try {
      const body = request.body as PlanBody
      const task = (body.task ?? body.prompt) as string
      const context = (body.context ?? body.pageContent) as string | undefined

      const review = await resolveConsent(body, task, context, consentStorage)
      const result = await generateTaskPlan(
        task,
        context,
        review.allowed
          ? { granted: true, consentId: review.consentId as string }
          : undefined
      )
      const steps = result.plan.steps

      response.json({
        steps,
        plan: result.plan,
        model: result.model,
        consent: { allowed: true, consentId: review.consentId }
      })
    } catch (error) {
      if (error instanceof ConsentRequiredError) {
        response.status(403).json({
          error: error.message,
          code: 'consent_required',
          preview: error.review.preview
        })
        return
      }
      if (error instanceof GeminiProviderError) {
        response.status(error.statusCode).json({
          error: error.message,
          code: error.code
        })
        return
      }
      if (error instanceof TaskPlanValidationError) {
        response.status(502).json({
          error: error.message,
          code: 'invalid_task_plan'
        })
        return
      }
      next(error)
    }
  })

  router.post('/consent', validateRequest(validatePlan), async (request, response, next) => {
    try {
      const body = request.body as PlanBody
      const task = (body.task ?? body.prompt) as string
      const context = (body.context ?? body.pageContent) as string | undefined

      const consent = await consentStorage.create(task)
      const review = reviewCloudRequest({
        granted: true,
        consentId: consent.id,
        task,
        context
      })

      if (!review.allowed) {
        response.status(403).json({
          error: review.reason ?? 'Request contains a secret',
          code: 'secret_in_request',
          preview: review.preview
        })
        return
      }

      response.status(201).json({
        consentId: consent.id,
        granted: true,
        preview: review.preview
      })
    } catch (error) {
      next(error)
    }
  })

  router.post('/consent/preview', validateRequest(validatePlan), (request, response) => {
    const body = request.body as PlanBody
    const task = (body.task ?? body.prompt) as string
    const context = (body.context ?? body.pageContent) as string | undefined
    const review = reviewCloudRequest({ granted: false, task, context })

    response.status(200).json({
      allowed: false,
      code: 'consent_required',
      reason: review.reason,
      preview: review.preview
    })
  })

  router.post('/validate', (request, response) => {
    try {
      const plan = validatePlanBody(request.body)
      const validated = parseTaskPlan(JSON.stringify(plan))
      response.json({ valid: true, plan: validated })
    } catch (error) {
      if (error instanceof TaskPlanValidationError) {
        response.status(400).json({ valid: false, error: error.message, code: 'invalid_task_plan' })
        return
      }
      response.status(400).json({ valid: false, error: 'Invalid request' })
    }
  })

  return router
}

async function resolveConsent(
  body: PlanBody,
  task: string,
  context: string | undefined,
  consentStorage: typeof memoryConsentStorage
): Promise<CloudConsentReview & { consentId?: string }> {
  const declared = body.consent
  const consentId =
    (declared && typeof declared.consentId === 'string' && declared.consentId.trim().length > 0
      ? declared.consentId
      : undefined) ??
    (typeof body.consentId === 'string' ? body.consentId : undefined)

  if (!consentId) {
    const pending = reviewCloudRequest({ granted: false, task, context })
    throw new ConsentRequiredError(
      pending.reason ?? 'Consent required',
      pending
    )
  }

  const stored = await consentStorage.find(consentId)
  if (!stored || !stored.granted || stored.task !== task) {
    const pending = reviewCloudRequest({ granted: false, task, context })
    throw new ConsentRequiredError(
      'Consent is missing or does not match this task',
      pending
    )
  }

  const review = reviewCloudRequest({
    granted: true,
    consentId,
    task,
    context
  })
  if (!review.allowed) {
    throw new ConsentRequiredError(review.reason ?? 'Consent invalid', review)
  }
  return { ...review, consentId }
}

function validatePlanBody(body: unknown): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new TaskPlanValidationError('Request body must be a JSON object')
  }
  return body
}
