import type { NextFunction, Request, Response } from 'express'

export type ValidationResult = {
  ok: boolean
  message?: string
}

export function validateRequest(
  validator: (request: Request) => ValidationResult
) {
  return (request: Request, response: Response, next: NextFunction): void => {
    try {
      const result = validator(request)

      if (!result.ok) {
        response.status(400).json({
          error: result.message ?? 'Invalid request'
        })
        return
      }

      next()
    } catch (error) {
      next(error)
    }
  }
}
