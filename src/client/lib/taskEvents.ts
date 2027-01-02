import type { PendingApproval, TaskRecord, TaskStatus } from './api'
import { getApiBaseUrl } from './api'

export type TaskStepStatus =
  | 'running'
  | 'completed'
  | 'failed'
  | 'waiting_approval'
  | 'cancelled'

export type TaskStepEventData = {
  index: number
  action: string
  target: string
  status: TaskStepStatus
}

export type TaskStreamEvent = {
  type: 'snapshot' | 'status' | 'step' | 'approval_required' | 'error' | 'pong'
  taskId: string
  timestamp: number
  status?: TaskStatus
  currentStepIndex?: number
  actionCount?: number
  error?: string | null
  step?: TaskStepEventData
  approval?: PendingApproval
  pendingApproval?: PendingApproval | null
  code?: string
}

export type TaskStreamConnectionState =
  | 'connecting'
  | 'open'
  | 'reconnecting'
  | 'closed'

export type TaskStreamHandlers = {
  onEvent: (event: TaskStreamEvent) => void
  onState?: (state: TaskStreamConnectionState) => void
}

type TaskStreamLocation = {
  protocol: string
  host: string
}

type TaskStreamOptions = {
  getTicket: () => Promise<string>
  location?: TaskStreamLocation
  WebSocketImpl?: typeof WebSocket
  initialReconnectDelayMs?: number
  maxReconnectDelayMs?: number
}

function isTaskStatus(value: unknown): value is TaskStatus {
  return (
    value === 'idle' ||
    value === 'running' ||
    value === 'waiting_approval' ||
    value === 'done' ||
    value === 'failed' ||
    value === 'cancelled'
  )
}

function isTerminalStatus(status: TaskStatus): boolean {
  return status === 'done' || status === 'failed' || status === 'cancelled'
}

function toStreamLocation(value: string | undefined): TaskStreamLocation | null {
  if (typeof value !== 'string' || !value.trim()) {
    return null
  }
  try {
    const parsed = new URL(value.trim())
    if (parsed.protocol === 'https:' || parsed.protocol === 'wss:') {
      return { protocol: 'https:', host: parsed.host }
    }
    if (parsed.protocol === 'http:' || parsed.protocol === 'ws:') {
      return { protocol: 'http:', host: parsed.host }
    }
  } catch {
    return null
  }
  return null
}

export function buildTaskStreamUrl(
  taskId: string,
  options: { location?: TaskStreamLocation; ticket?: string } = {}
): string {
  const wsBase =
    import.meta.env.VITE_WS_BASE_URL ??
    import.meta.env.VITE_WS_URL
  const wsLocation = toStreamLocation(
    typeof wsBase === 'string' ? wsBase : undefined
  )
  const envLocation = toStreamLocation(getApiBaseUrl())
  const location =
    options.location ??
    wsLocation ??
    envLocation ??
    (typeof window !== 'undefined'
      ? window.location
      : { protocol: 'http:', host: '127.0.0.1:3000' })
  const protocol = location.protocol === 'https:' ? 'wss' : 'ws'
  const url = new URL(
    `${protocol}://${location.host}/api/tasks/${encodeURIComponent(taskId)}/stream`
  )
  if (options.ticket) {
    url.searchParams.set('ticket', options.ticket)
  }
  return url.toString()
}

export function applyTaskStreamEvent(
  current: TaskRecord | null,
  event: TaskStreamEvent,
  fallback: { taskId: string; task: string }
): TaskRecord | null {
  if (event.type === 'pong' || event.taskId !== fallback.taskId) {
    return current
  }
  if (!isTaskStatus(event.status)) {
    return current
  }

  const status = event.status
  const base: TaskRecord =
    current ?? {
      taskId: fallback.taskId,
      task: fallback.task,
      status: 'idle',
      currentStepIndex: -1,
      actionCount: 0,
      error: null,
      pendingApproval: null,
      startedAt: null,
      finishedAt: null,
      results: []
    }
  if (current && isTerminalStatus(current.status) && !isTerminalStatus(status)) {
    return current
  }

  let pendingApproval = base.pendingApproval
  if (event.type === 'snapshot') {
    pendingApproval = event.pendingApproval ?? null
  } else if (event.type === 'approval_required' && event.approval) {
    pendingApproval = event.approval
  } else if (status !== 'waiting_approval') {
    pendingApproval = null
  }

  return {
    ...base,
    status,
    currentStepIndex:
      typeof event.currentStepIndex === 'number'
        ? event.currentStepIndex
        : base.currentStepIndex,
    actionCount:
      typeof event.actionCount === 'number'
        ? event.actionCount
        : base.actionCount,
    error: typeof event.error === 'string' ? event.error : null,
    pendingApproval,
    startedAt: base.startedAt,
    finishedAt: base.finishedAt,
    results: base.results
  }
}

export function subscribeToTaskEvents(
  taskId: string,
  handlers: TaskStreamHandlers,
  options: TaskStreamOptions
): () => void {
  const WebSocketImpl =
    options.WebSocketImpl ??
    (typeof WebSocket !== 'undefined' ? WebSocket : undefined)
  if (!WebSocketImpl) {
    handlers.onState?.('closed')
    return () => undefined
  }
  const SocketImpl = WebSocketImpl

  const initialDelay = options.initialReconnectDelayMs ?? 500
  const maxDelay = options.maxReconnectDelayMs ?? 5000
  let stopped = false
  let socket: WebSocket | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let delay = initialDelay
  let attempt = 0

  async function connect(): Promise<void> {
    if (stopped) {
      return
    }
    handlers.onState?.(attempt === 0 ? 'connecting' : 'reconnecting')

    let ticket: string
    try {
      ticket = await options.getTicket()
    } catch {
      if (!stopped) {
        scheduleReconnect()
      }
      return
    }
    if (stopped) {
      return
    }

    const url = buildTaskStreamUrl(taskId, {
      location: options.location,
      ticket
    })

    try {
      socket = new SocketImpl(url)
    } catch {
      socket = null
      scheduleReconnect()
      return
    }

    socket.onopen = () => {
      if (stopped) {
        socket?.close(1000, 'Client closed')
        return
      }
      attempt = 0
      delay = initialDelay
      handlers.onState?.('open')
    }

    socket.onmessage = (messageEvent) => {
      if (stopped) {
        return
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(String(messageEvent.data))
      } catch {
        return
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return
      }
      const event = parsed as TaskStreamEvent
      if (event.taskId !== taskId) {
        return
      }
      if (event.type === 'pong') {
        return
      }
      handlers.onEvent(event)
      if (
        event.type !== 'snapshot' &&
        isTaskStatus(event.status) &&
        isTerminalStatus(event.status)
      ) {
        stopped = true
        if (reconnectTimer) {
          clearTimeout(reconnectTimer)
          reconnectTimer = null
        }
        handlers.onState?.('closed')
        socket?.close(1000, 'Task finished')
      }
    }

    socket.onerror = () => {
      // onclose handles reconnect or cleanup.
    }

    socket.onclose = () => {
      socket = null
      if (stopped) {
        return
      }
      scheduleReconnect()
    }
  }

  function scheduleReconnect(): void {
    if (stopped) {
      return
    }
    handlers.onState?.('reconnecting')
    const wait = delay
    delay = Math.min(delay * 2, maxDelay)
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      attempt += 1
      void connect()
    }, wait)
  }

  void connect()

  return () => {
    stopped = true
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    const current = socket
    socket = null
    if (current) {
      try {
        current.close(1000, 'Client closed')
      } catch {
        // The socket may already be closed.
      }
    }
    handlers.onState?.('closed')
  }
}
