import { Router } from 'express'
import {
  ConsentRequiredError,
  reviewCloudRequest
} from '../services/aiConsent.js'
import { validateRequest } from '../middleware/validateRequest.js'
import {
  generateText,
  GeminiProviderError
} from '../services/geminiProvider.js'
import {
  parseAiResponse,
  AiResponseValidationError
} from '../services/aiResponseValidator.js'

type PromptBody = {
  prompt?: unknown
}

function validatePrompt(request: { body?: unknown }) {
  const body = request.body as PromptBody | undefined

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, message: 'Request body must be a JSON object' }
  }

  const prompt = body.prompt

  if (typeof prompt !== 'string' || prompt.trim().length === 0) {
    return { ok: false, message: 'prompt must be a non-empty string' }
  }

  if (prompt.length > 10_000) {
    return { ok: false, message: 'prompt must be at most 10000 characters' }
  }

  return { ok: true }
}

export function createAiRouter(): Router {
  const router = Router()

  router.post('/prompt', validateRequest(validatePrompt), (request, response) => {
    const prompt = (request.body as PromptBody).prompt as string
    const review = reviewCloudRequest({ granted: false, prompt })

    response.status(200).json({
      allowed: false,
      code: 'consent_required',
      reason: review.reason,
      preview: review.preview
    })
  })

  router.post('/prompt/consent', validateRequest(validatePrompt), async (request, response, next) => {
    try {
      const prompt = (request.body as PromptBody).prompt as string
      const review = reviewCloudRequest({ granted: true, consentId: 'prompt', prompt })

      if (!review.allowed) {
        response.status(403).json({
          error: review.reason ?? 'Request contains a secret',
          code: 'secret_in_request',
          preview: review.preview
        })
        return
      }

      const result = await generateText(prompt)

      if (typeof result.text !== 'string' || result.text.trim().length === 0) {
        throw new GeminiProviderError(
          'Gemini returned an empty response',
          'empty_response',
          502
        )
      }

      const aiResponse = parseAiResponse(result.text)

      response.json({
        response: aiResponse.response,
        model: result.model,
        consent: { allowed: true, consentId: 'prompt' }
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
      if (error instanceof AiResponseValidationError) {
        response.status(502).json({
          error: error.message,
          code: 'invalid_ai_response'
        })
        return
      }
      next(error)
    }
  })

  return router
}
