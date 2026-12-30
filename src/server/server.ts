import 'dotenv/config'
import fs from 'node:fs'
import path from 'node:path'
import { createApp } from './app.js'

const builtClientIndex = path.resolve(process.cwd(), 'dist', 'client', 'index.html')
if (fs.existsSync(builtClientIndex) && process.env.NODE_ENV !== 'test') {
  process.env.NODE_ENV = 'production'
}
import { config } from './config.js'
import { attachTaskWebSocketServer } from './realtime/taskEvents.js'
import { taskManager } from './services/taskLifecycle.js'
import { taskHistoryStorage } from './services/jsonStorage.js'
import { artifactService } from './services/artifactService.js'

export async function startServer() {
  await taskManager.restore()
  const app = createApp()
  const server = app.listen(config.port, config.host, () => {
    console.log(`BrowserMind backend listening on http://${config.host}:${config.port}`)
  })

  const taskWebSocketServer = attachTaskWebSocketServer(server, {
    manager: taskManager,
    config
  })

  server.on('close', () => {
    void taskWebSocketServer.close()
    void taskHistoryStorage.close?.()
    void artifactService.metadata.close?.()
  })

  return server
}
