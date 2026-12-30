import { describe, expect, it } from 'vitest'
import {
  validateTaskPlan,
  parseTaskPlan,
  TaskPlanValidationError,
  DEFAULT_MAX_TASK_STEPS
} from '../services/taskPlanValidator.js'

describe('task plan validation', () => {
  it('accepts a valid plan', () => {
    const plan = validateTaskPlan({
      steps: [
        {
          action: 'navigate',
          target: 'https://example.com',
          value: '',
          riskLevel: 'low',
          requiresApproval: false
        },
        {
          action: 'screenshot',
          target: '',
          value: '',
          riskLevel: 'low',
          requiresApproval: false
        }
      ]
    })

    expect(plan.steps).toHaveLength(2)
    expect(plan.steps[0].action).toBe('navigate')
  })

  it('accepts snake_case fields', () => {
    const plan = validateTaskPlan({
      steps: [
        {
          action: 'click',
          target: 'button',
          value: '',
          risk_level: 'medium',
          requires_approval: true
        }
      ]
    })

    expect(plan.steps[0].riskLevel).toBe('medium')
    expect(plan.steps[0].requiresApproval).toBe(true)
  })

  it('accepts a plan array at top level', () => {
    const plan = validateTaskPlan([
      {
        action: 'read',
        target: 'h1',
        value: '',
        riskLevel: 'low',
        requiresApproval: false
      }
    ])
    expect(plan.steps).toHaveLength(1)
  })

  it('rejects an unsupported action', () => {
    expect(() =>
      validateTaskPlan({
        steps: [
          {
            action: 'execute',
            target: 'x',
            value: '',
            riskLevel: 'low',
            requiresApproval: false
          }
        ]
      })
    ).toThrow(TaskPlanValidationError)
  })

  it('rejects an invalid risk level', () => {
    expect(() =>
      validateTaskPlan({
        steps: [
          {
            action: 'wait',
            target: '1s',
            value: '',
            riskLevel: 'extreme',
            requiresApproval: false
          }
        ]
      })
    ).toThrow(TaskPlanValidationError)
  })

  it('rejects a non-boolean approval flag', () => {
    expect(() =>
      validateTaskPlan({
        steps: [
          {
            action: 'type',
            target: 'input',
            value: 'text',
            riskLevel: 'low',
            requiresApproval: 'yes'
          }
        ]
      })
    ).toThrow(TaskPlanValidationError)
  })

  it('rejects an unknown step field', () => {
    expect(() =>
      validateTaskPlan({
        steps: [
          {
            action: 'read',
            target: 'h1',
            value: '',
            riskLevel: 'low',
            requiresApproval: false,
            extra: 1
          }
        ]
      })
    ).toThrow(TaskPlanValidationError)
  })

  it('rejects a missing required field', () => {
    expect(() =>
      validateTaskPlan({
        steps: [
          {
            action: 'read',
            target: 'h1',
            value: '',
            riskLevel: 'low'
          }
        ]
      })
    ).toThrow(TaskPlanValidationError)
  })

  it('rejects more than the default step limit', () => {
    const steps = Array.from({ length: DEFAULT_MAX_TASK_STEPS + 1 }, () => ({
      action: 'read',
      target: 'h1',
      value: '',
      riskLevel: 'low',
      requiresApproval: false
    }))
    expect(() => validateTaskPlan({ steps })).toThrow(TaskPlanValidationError)
  })

  it('rejects invalid JSON text', () => {
    expect(() => parseTaskPlan('{not json}')).toThrow(TaskPlanValidationError)
  })

  it('rejects a non-object plan', () => {
    expect(() => validateTaskPlan('nope')).toThrow(TaskPlanValidationError)
  })
})
