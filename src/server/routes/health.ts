import { Router } from 'express'
import { validateRequest } from '../middleware/validateRequest.js'

export function createHealthRouter(): Router {
  const router = Router()

  router.get('/', validateRequest(() => ({ ok: true })), (_request, response) => {
    response.json({
      status: 'ok',
      service: 'browsermind-backend'
    })
  })

  return router
}
