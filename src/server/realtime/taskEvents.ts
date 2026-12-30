import type { IncomingMessage, Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, WebSocket, type RawData } from 'ws'
import type { Config } from '../config.js'
import {
  extractAuthToken,
  getAllowedAuthTokens,
  hashAuthToken
} from '../middleware/authValidation.js'
import {
  taskTicketStore,
  type TaskTicketStore
} from './taskTickets.js'
import { getAllowedHosts } from '../middleware/hostValidation.js'
import { getAllowedOrigins } from '../middleware/originValidation.js'
import {
  type PendingApproval,
  type TaskManager,
  type TaskProgressEvent,
  type TaskRecord
} from '../services/taskLifecycle.js'

export type TaskStreamSnapshot = {
  type: 'snapshot'
  taskId: string
  timestamp: number
  status: TaskRecord['state']
  currentStepIndex: number
  actionCount: number
  error: string | null
  pendingApproval: PendingApproval | null
}

export type TaskStreamErrorEvent = {
  type: 'error'
  taskId: string
  timestamp: number
  status: TaskRecord['state']
  currentStepIndex: number
  actionCount: number
  error: string
  code?: string
}

export type TaskStreamPong = {
  type: 'pong'
  taskId: string
  timestamp: number
}

export type TaskStreamMessage =
  | TaskProgressEvent
  | TaskStreamSnapshot
  | TaskStreamErrorEvent
  | TaskStreamPong

export type TaskWebSocketServer = {
  wss: WebSocketServer
  close: () => Promise<void>
}

const STREAM_PATH = /^\/api\/tasks\/([^/]+)\/stream$/

function sanitizeText(value: unknown, maxLength = 500): string | null {
  if (typeof value !== 'string') {
    return null
  }
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, maxLength)
}

function rejectUpgrade(
  socket: Duplex,
  statusCode: number,
  statusText: string
): void {
  socket.write(
    `HTTP/1.1 ${statusCode} ${statusText}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`
  )
  socket.destroy()
}

function buildSnapshot(manager: TaskManager, task: TaskRecord): TaskStreamSnapshot {
  const pending = manager.getPendingApproval(task.id)
  return {
    type: 'snapshot',
    taskId: task.id,
    timestamp: Date.now(),
    status: task.state,
    currentStepIndex: task.currentStepIndex,
    actionCount: task.actionCount,
    error: sanitizeText(task.error),
    pendingApproval: pending ? { ...pending, value: '' } : null
  }
}

function buildProtocolError(
  task: TaskRecord | undefined,
  taskId: string,
  code: string,
  message: string
): TaskStreamErrorEvent {
  return {
    type: 'error',
    taskId,
    timestamp: Date.now(),
    status: task?.state ?? 'failed',
    currentStepIndex: task?.currentStepIndex ?? -1,
    actionCount: task?.actionCount ?? 0,
    error: message,
    code
  }
}

export function attachTaskWebSocketServer(
  server: Server,
  options: {
    manager: TaskManager
    config: Config
    ticketStore?: TaskTicketStore
    heartbeatIntervalMs?: number
  }
): TaskWebSocketServer {
  const { manager, config } = options
  const ticketStore = options.ticketStore ?? taskTicketStore
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? 30_000
  const allowedHosts = getAllowedHosts(config)
  const allowedOrigins = getAllowedOrigins(config)
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 })

  function handleConnection(ws: WebSocket, taskId: string): void {
    let closed = false
    let alive = true
    let heartbeat: ReturnType<typeof setInterval> | undefined

    const send = (payload: TaskStreamMessage): void => {
      if (closed || ws.readyState !== WebSocket.OPEN) {
        return
      }
      try {
        ws.send(JSON.stringify(payload))
      } catch {
        // The close handler will clean up this connection.
      }
    }

    const sendSnapshot = (): void => {
      const task = manager.getTask(taskId)
      if (!task) {
        send(buildProtocolError(task, taskId, 'task_not_found', 'task not found'))
        return
      }
      send(buildSnapshot(manager, task))
    }

    const unsubscribe = manager.subscribe((event) => {
      if (closed || event.taskId !== taskId) {
        return
      }
      send(event)
    })

    const cleanup = (): void => {
      if (closed) {
        return
      }
      closed = true
      if (heartbeat) {
        clearInterval(heartbeat)
      }
      unsubscribe()
    }

    heartbeat = setInterval(() => {
      if (closed || ws.readyState !== WebSocket.OPEN) {
        return
      }
      if (!alive) {
        try {
          ws.terminate()
        } catch {
          // Ignore errors from an already closed socket.
        }
        return
      }
      alive = false
      try {
        ws.ping()
      } catch {
        try {
          ws.terminate()
        } catch {
          // Ignore errors from an already closed socket.
        }
      }
    }, heartbeatIntervalMs)
    heartbeat.unref?.()
    ws.on('pong', () => {
      alive = true
    })

    ws.on('message', (data: RawData) => {
      if (closed) {
        return
      }

      let parsed: unknown
      try {
        parsed = JSON.parse(data.toString())
      } catch {
        send(
          buildProtocolError(
            manager.getTask(taskId),
            taskId,
            'invalid_message',
            'Message must be valid JSON'
          )
        )
        return
      }

      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        send(
          buildProtocolError(
            manager.getTask(taskId),
            taskId,
            'invalid_message',
            'Message must be a JSON object'
          )
        )
        return
      }

      const message = parsed as { type?: unknown; taskId?: unknown }
      if (message.type === 'subscribe') {
        if (typeof message.taskId !== 'string' || message.taskId !== taskId) {
          send(
            buildProtocolError(
              manager.getTask(taskId),
              taskId,
              'forbidden_task',
              'Not authorized for this task'
            )
          )
          ws.close(4403, 'Forbidden task')
          return
        }
        sendSnapshot()
        return
      }

      if (message.type === 'ping') {
        send({ type: 'pong', taskId, timestamp: Date.now() })
      }
    })

    ws.on('close', cleanup)
    ws.on('error', () => {
      cleanup()
      try {
        ws.terminate()
      } catch {
        // Ignore errors from an already closed socket.
      }
    })

    sendSnapshot()
  }

  const handleUpgrade = (
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer
  ): void => {
    let url: URL
    try {
      url = new URL(request.url ?? '/', 'http://localhost')
    } catch {
      rejectUpgrade(socket, 400, 'Bad Request')
      return
    }

    const match = STREAM_PATH.exec(url.pathname)
    if (!match) {
      rejectUpgrade(socket, 404, 'Not Found')
      return
    }

    let taskId: string
    try {
      taskId = decodeURIComponent(match[1])
    } catch {
      rejectUpgrade(socket, 400, 'Bad Request')
      return
    }
    if (!taskId) {
      rejectUpgrade(socket, 404, 'Not Found')
      return
    }

    const host = request.headers.host
    if (typeof host !== 'string' || !allowedHosts.has(host)) {
      rejectUpgrade(socket, 403, 'Forbidden')
      return
    }

    const origin = request.headers.origin
    if (
      typeof origin !== 'string' ||
      origin === 'null' ||
      !allowedOrigins.has(origin)
    ) {
      rejectUpgrade(socket, 403, 'Forbidden')
      return
    }

    const task = manager.getTask(taskId)
    if (!task) {
      rejectUpgrade(socket, 404, 'Not Found')
      return
    }

    const presentedToken = extractAuthToken(request)
    const allowedTokens = String(config.authToken ?? '')
      .split(',')
      .map((token) => token.trim())
      .filter(Boolean)
    const effectiveAllowed =
      allowedTokens.length > 0 ? allowedTokens : getAllowedAuthTokens()
    const headerAuthorized =
      Boolean(presentedToken) &&
      effectiveAllowed.includes(presentedToken as string)
    if (headerAuthorized) {
      const ownerId = presentedToken ? hashAuthToken(presentedToken) : 'anonymous'
      if (task.ownerId !== ownerId) {
        rejectUpgrade(socket, 404, 'Not Found')
        return
      }
    }
    if (!headerAuthorized) {
      const ticket = url.searchParams.get('ticket')?.trim()
      if (!ticket || !ticketStore.consume(ticket, taskId)) {
        rejectUpgrade(socket, 401, 'Unauthorized')
        return
      }
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      handleConnection(ws, taskId)
    })
  }

  server.on('upgrade', handleUpgrade)

  async function close(): Promise<void> {
    server.off('upgrade', handleUpgrade)
    for (const client of wss.clients) {
      try {
        client.terminate()
      } catch {
        // Ignore errors from an already closed socket.
      }
    }
    await new Promise<void>((resolve) => {
      wss.close(() => resolve())
    })
  }

  return { wss, close }
}
