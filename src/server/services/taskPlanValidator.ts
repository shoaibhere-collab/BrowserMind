export const TASK_ACTIONS = [
  'navigate',
  'read',
  'click',
  'type',
  'wait',
  'screenshot'
] as const

export type TaskAction = (typeof TASK_ACTIONS)[number]

export const RISK_LEVELS = ['low', 'medium', 'high'] as const

export type RiskLevel = (typeof RISK_LEVELS)[number]

export type TaskPlanStep = {
  action: TaskAction
  target: string
  value: string
  riskLevel: RiskLevel
  requiresApproval: boolean
}

export type TaskPlan = {
  steps: TaskPlanStep[]
}

export const DEFAULT_MAX_TASK_STEPS = 20

export const TASK_PLAN_STEP_SCHEMA = {
  type: 'object',
  required: ['action', 'target', 'value', 'riskLevel', 'requiresApproval'],
  additionalProperties: false,
  properties: {
    action: { type: 'string', enum: [...TASK_ACTIONS] },
    target: { type: 'string' },
    value: { type: 'string' },
    riskLevel: { type: 'string', enum: [...RISK_LEVELS] },
    requiresApproval: { type: 'boolean' }
  }
} as const

export const TASK_PLAN_SCHEMA = {
  type: 'object',
  required: ['steps'],
  additionalProperties: false,
  properties: {
    steps: {
      type: 'array',
      maxItems: DEFAULT_MAX_TASK_STEPS,
      items: TASK_PLAN_STEP_SCHEMA
    }
  }
} as const

export class TaskPlanValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TaskPlanValidationError'
  }
}

const STEP_KEY_ALIASES: Record<string, string> = {
  action: 'action',
  target: 'target',
  value: 'value',
  riskLevel: 'riskLevel',
  risk_level: 'riskLevel',
  risk: 'riskLevel',
  requiresApproval: 'requiresApproval',
  requires_approval: 'requiresApproval',
  approvalRequired: 'requiresApproval',
  approval_required: 'requiresApproval',
  approval: 'requiresApproval'
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function normalizeStepKeys(step: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(step)) {
    const canonical = STEP_KEY_ALIASES[key]
    if (!canonical) {
      result[key] = value
      continue
    }
    if (Object.prototype.hasOwnProperty.call(result, canonical)) {
      throw new TaskPlanValidationError(
        `duplicate field for ${canonical} in task step`
      )
    }
    result[canonical] = value
  }
  return result
}

function validateStep(step: unknown): TaskPlanStep {
  if (!isPlainObject(step)) {
    throw new TaskPlanValidationError('each task step must be a JSON object')
  }

  const normalized = normalizeStepKeys(step)
  const keys = Object.keys(normalized)

  const required = ['action', 'target', 'value', 'riskLevel', 'requiresApproval']
  for (const field of required) {
    if (!keys.includes(field)) {
      throw new TaskPlanValidationError(`task step is missing ${field}`)
    }
  }

  const unknown = keys.filter((key) => !required.includes(key))
  if (unknown.length > 0) {
    throw new TaskPlanValidationError(
      `task step contains unsupported field: ${unknown[0]}`
    )
  }

  const action = normalized.action
  if (
    typeof action !== 'string' ||
    !TASK_ACTIONS.includes(action as TaskAction)
  ) {
    throw new TaskPlanValidationError('task step action is not supported')
  }

  const target = normalized.target
  if (typeof target !== 'string') {
    throw new TaskPlanValidationError('task step target must be a string')
  }

  const value = normalized.value
  if (typeof value !== 'string') {
    throw new TaskPlanValidationError('task step value must be a string')
  }

  const riskLevel = normalized.riskLevel
  if (
    typeof riskLevel !== 'string' ||
    !RISK_LEVELS.includes(riskLevel as RiskLevel)
  ) {
    throw new TaskPlanValidationError('task step riskLevel is invalid')
  }

  const requiresApproval = normalized.requiresApproval
  if (typeof requiresApproval !== 'boolean') {
    throw new TaskPlanValidationError(
      'task step requiresApproval must be a boolean'
    )
  }

  if (riskLevel === 'high' && !requiresApproval) {
    throw new TaskPlanValidationError(
      'high-risk task steps require approval'
    )
  }

  return {
    action: action as TaskAction,
    target,
    value,
    riskLevel: riskLevel as RiskLevel,
    requiresApproval
  }
}

export function validateTaskPlan(
  value: unknown,
  options: { maxSteps?: number } = {}
): TaskPlan {
  const maxSteps =
    typeof options.maxSteps === 'number' && options.maxSteps > 0
      ? options.maxSteps
      : DEFAULT_MAX_TASK_STEPS

  let candidate: unknown = value

  if (Array.isArray(value)) {
    candidate = { steps: value }
  }

  if (!isPlainObject(candidate)) {
    throw new TaskPlanValidationError('task plan must be a JSON object')
  }

  const record = candidate as Record<string, unknown>
  const topKeys = Object.keys(record)
  const allowedTop = ['steps', 'plan']
  const unknownTop = topKeys.filter((key) => !allowedTop.includes(key))
  if (unknownTop.length > 0) {
    throw new TaskPlanValidationError(
      `task plan contains unsupported field: ${unknownTop[0]}`
    )
  }

  let stepsValue: unknown
  if (Array.isArray(record.steps)) {
    stepsValue = record.steps
  } else if (Array.isArray(record.plan)) {
    stepsValue = record.plan
  } else if (record.steps === undefined && record.plan === undefined) {
    throw new TaskPlanValidationError('task plan must contain a steps array')
  } else {
    throw new TaskPlanValidationError('task plan steps must be an array')
  }

  const steps = stepsValue as unknown[]
  if (steps.length > maxSteps) {
    throw new TaskPlanValidationError(
      `task plan exceeds the maximum of ${maxSteps} steps`
    )
  }

  return { steps: steps.map(validateStep) }
}

function stripCodeFence(text: string): string {
  const trimmed = text.trim()
  const match = trimmed.match(/^```(?:[a-zA-Z0-9_-]+)?\s*\n([\s\S]*?)\n```\s*$/)
  return match ? match[1].trim() : trimmed
}

export function parseTaskPlan(text: string): TaskPlan {
  let parsed: unknown
  try {
    parsed = JSON.parse(stripCodeFence(text))
  } catch {
    throw new TaskPlanValidationError('task plan is not valid JSON')
  }
  return validateTaskPlan(parsed)
}
