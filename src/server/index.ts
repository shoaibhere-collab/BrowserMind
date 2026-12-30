import { startServer } from './server.js'

startServer().catch((error) => {
  console.error(
    'BrowserMind failed to start:',
    error instanceof Error ? error.message : error
  )
  process.exitCode = 1
})
