import express from 'express'
import path from 'node:path'
import { config } from './config.js'
import { createHealthRouter } from './routes/health.js'
import { createAuthRouter } from './routes/auth.js'
import { createAiRouter } from './routes/ai.js'
import { createPlanRouter } from './routes/plan.js'
import { createTaskRouter } from './routes/tasks.js'
import { createDataRouter } from './routes/data.js'
import { createArtifactRouter } from './routes/artifacts.js'
import type { TaskManager } from './services/taskLifecycle.js'
import { taskManager as defaultTaskManager } from './services/taskLifecycle.js'
import type { TaskTicketStore } from './realtime/taskTickets.js'
import { hostValidation } from './middleware/hostValidation.js'
import { originValidation } from './middleware/originValidation.js'
import { authValidation } from './middleware/authValidation.js'
import { rateLimit } from './middleware/rateLimit.js'
import { errorHandler } from './middleware/errorHandler.js'
import { notFoundHandler } from './middleware/notFound.js'

export function createApp(
  options: { taskManager?: TaskManager; ticketStore?: TaskTicketStore } = {}
) {
  const app = express()

  app.use(express.json({ limit: '100kb' }))
  app.use(hostValidation(config))
  app.use(originValidation(config))
  app.use(authValidation(config))
  app.use('/api/health', createHealthRouter())
  app.use('/api/auth', rateLimit(), createAuthRouter())
  app.use('/api/tasks', rateLimit(), createTaskRouter(options.taskManager, options.ticketStore))
  app.use('/api/ai', rateLimit(), createAiRouter())
  app.use('/api/ai/plan', rateLimit(), createPlanRouter())
  app.use('/api/plan', rateLimit(), createPlanRouter())
  const dataTaskManager = options.taskManager ?? defaultTaskManager
  app.use('/api/data', createDataRouter(dataTaskManager))
  app.use('/api/local-data', createDataRouter(dataTaskManager))
  app.use('/api/storage', createDataRouter(dataTaskManager))
  app.use('/api', rateLimit(), createArtifactRouter(options.taskManager))

  if (process.env.NODE_ENV === 'production') {
    const clientDir = path.resolve(process.cwd(), 'dist', 'client')
    app.use(express.static(clientDir))
    app.get('*', (_request, response) => {
      response.sendFile(path.join(clientDir, 'index.html'))
    })
  }

  app.use(notFoundHandler)
  app.use(errorHandler)

  return app
}
