export type AiResponse = {
  response: string
}

export const AI_RESPONSE_SCHEMA = {
  type: 'object',
  required: ['response'],
  additionalProperties: false,
  properties: {
    response: {
      type: 'string',
      minLength: 1
    }
  }
} as const

export class AiResponseValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AiResponseValidationError'
  }
}

export function validateAiResponse(value: unknown): AiResponse {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AiResponseValidationError('AI response must be a JSON object')
  }

  const record = value as Record<string, unknown>
  const keys = Object.keys(record)

  if (keys.length !== 1 || !keys.includes('response')) {
    throw new AiResponseValidationError(
      'AI response must contain only the response field'
    )
  }

  if (typeof record.response !== 'string' || record.response.trim().length === 0) {
    throw new AiResponseValidationError(
      'AI response field response must be a non-empty string'
    )
  }

  return { response: record.response }
}

function stripCodeFence(text: string): string {
  const trimmed = text.trim()
  const match = trimmed.match(/^```(?:[a-zA-Z0-9_-]+)?\s*\n([\s\S]*?)\n```\s*$/)
  return match ? match[1].trim() : trimmed
}

export function parseAiResponse(text: string): AiResponse {
  let parsed: unknown

  try {
    parsed = JSON.parse(stripCodeFence(text))
  } catch {
    throw new AiResponseValidationError('AI response is not valid JSON')
  }

  return validateAiResponse(parsed)
}
