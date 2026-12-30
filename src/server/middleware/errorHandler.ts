import type { NextFunction, Request, Response } from 'express'
import { maskSecret } from '../services/aiConsent.js'

export function errorHandler(
  error: unknown,
  _request: Request,
  response: Response,
  _next: NextFunction
): void {
  if (error instanceof Error) {
    console.error(maskSecret(error.stack ?? error.message))
  } else {
    console.error(maskSecret(String(error)))
  }

  const status =
    typeof (error as { status?: unknown })?.status === 'number'
      ? (error as { status: number }).status
      : typeof (error as { statusCode?: unknown })?.statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : 500

  response.status(status).json({ error: 'Request could not be processed' })
}
