import { afterEach, describe, expect, it, vi } from 'vitest'
import http from 'node:http'
import { WebSocket } from 'ws'
import { createApp } from '../app.js'
import {
  attachTaskWebSocketServer,
  type TaskStreamMessage
} from '../realtime/taskEvents.js'
import { TaskTicketStore } from '../realtime/taskTickets.js'
import { TaskManager } from '../services/taskLifecycle.js'

type TestServer = {
  port: number
  manager: TaskManager
  ticketStore: TaskTicketStore
}

const closeHandlers: Array<() => Promise<void>> = []
const openSockets: WebSocket[] = []

afterEach(async () => {
  for (const socket of openSockets.splice(0)) {
    try {
      socket.terminate()
    } catch {
      // Ignore already closed sockets.
    }
  }
  for (const close of closeHandlers.splice(0)) {
    await close()
  }
})

async function listen(server: http.Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Test server did not provide a TCP port')
  }
  return address.port
}

function registerClose(server: http.Server, closeWs: () => Promise<void>): void {
  let closed = false
  closeHandlers.push(async () => {
    if (closed) {
      return
    }
    closed = true
    await closeWs()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
}

async function createTestServer(options: {
  authToken?: string
  manager?: TaskManager
  ticketTtlMs?: number
  heartbeatIntervalMs?: number
} = {}): Promise<TestServer> {
  const manager = options.manager ?? new TaskManager()
  const ticketStore = new TaskTicketStore(options.ticketTtlMs ?? 30_000)
  const server = http.createServer()
  const port = await listen(server)
  const wsServer = attachTaskWebSocketServer(server, {
    manager,
    ticketStore,
    heartbeatIntervalMs: options.heartbeatIntervalMs,
    config: {
      host: '127.0.0.1',
      port,
      authToken: options.authToken
    }
  })
  registerClose(server, wsServer.close)
  return { port, manager, ticketStore }
}

function rawUpgrade(
  port: number,
  options: { path: string; headers?: Record<string, string> }
): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: options.path,
      method: 'GET',
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': Buffer.from('1234567890123456').toString('base64'),
        ...options.headers
      }
    })

    req.on('upgrade', (_response, socket) => {
      socket.destroy()
      resolve(101)
    })
    req.on('response', (response) => {
      response.resume()
      resolve(response.statusCode ?? 0)
    })
    req.on('error', reject)
    req.end()
  })
}

function httpRequest(
  port: number,
  options: {
    path: string
    method: string
    headers?: Record<string, string>
    body?: string
  }
): Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: options.path,
        method: options.method,
        headers: options.headers
      },
      (response) => {
        let body = ''
        response.setEncoding('utf8')
        response.on('data', (chunk) => {
          body += chunk
        })
        response.on('end', () => {
          resolve({
            statusCode: response.statusCode ?? 0,
            headers: response.headers,
            body
          })
        })
      }
    )
    req.on('error', reject)
    if (options.body) {
      req.write(options.body)
    }
    req.end()
  })
}

async function connectClient(
  port: number,
  taskId: string,
  options: {
    ticketStore?: TaskTicketStore
    ticket?: string
    origin?: string
    autoPong?: boolean
  } = {}
): Promise<{ ws: WebSocket; messages: TaskStreamMessage[] }> {
  const ticket = options.ticket ?? options.ticketStore?.issue(taskId).ticket
  const query = ticket ? `?ticket=${encodeURIComponent(ticket)}` : ''
  const url = `ws://127.0.0.1:${port}/api/tasks/${encodeURIComponent(taskId)}/stream${query}`
  const ws = new WebSocket(url, {
    headers: { Origin: options.origin ?? 'http://localhost:5173' },
    ...(options.autoPong === false ? { autoPong: false } : {})
  })
  openSockets.push(ws)
  const messages: TaskStreamMessage[] = []
  ws.on('message', (data) => {
    try {
      messages.push(JSON.parse(data.toString()) as TaskStreamMessage)
    } catch {
      // Ignore malformed frames in tests.
    }
  })

  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve())
    ws.once('error', (error) => reject(error))
    ws.once('unexpected-response', (_request, response) => {
      reject(new Error(`Unexpected upgrade response ${response.statusCode}`))
    })
  })

  return { ws, messages }
}

async function waitForMessage(
  messages: TaskStreamMessage[],
  predicate: (message: TaskStreamMessage) => boolean,
  timeoutMs = 3000
): Promise<TaskStreamMessage> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const found = messages.find(predicate)
    if (found) {
      return found
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('Timed out waiting for WebSocket message')
}

function waitForClose(ws: WebSocket, timeoutMs = 3000): Promise<number> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Timed out waiting for WebSocket close'))
    }, timeoutMs)
    ws.once('close', (code) => {
      clearTimeout(timer)
      resolve(code)
    })
  })
}

describe('task progress WebSocket', () => {
  it('rejects query tokens and missing credentials, and accepts valid tickets or auth headers', async () => {
    const { port, manager, ticketStore } = await createTestServer({
      authToken: 'secret-token'
    })
    const task = manager.createTask({ task: 'auth task', ownerId: '930bbdc51b6aed5c2a5678fd6e28dee7a05e8a4b643cfc0b4427c3efb86c0d94' })
    const path = `/api/tasks/${task.id}/stream`

    expect(
      await rawUpgrade(port, {
        path,
        headers: { Origin: 'http://localhost:5173' }
      })
    ).toBe(401)
    expect(
      await rawUpgrade(port, {
        path: `${path}?token=secret-token`,
        headers: { Origin: 'http://localhost:5173' }
      })
    ).toBe(401)
    expect(
      await rawUpgrade(port, {
        path,
        headers: {
          Origin: 'http://localhost:5173',
          Authorization: 'Bearer wrong-token'
        }
      })
    ).toBe(401)
    expect(
      await rawUpgrade(port, {
        path,
        headers: {
          Origin: 'http://localhost:5173',
          'x-auth-token': 'secret-token'
        }
      })
    ).toBe(101)

    const rawTicket = ticketStore.issue(task.id).ticket
    expect(
      await rawUpgrade(port, {
        path: `${path}?ticket=${encodeURIComponent(rawTicket)}`,
        headers: { Origin: 'http://localhost:5173' }
      })
    ).toBe(101)

    const client = await connectClient(port, task.id, { ticketStore })
    const snapshot = await waitForMessage(
      client.messages,
      (message) => message.type === 'snapshot'
    )
    expect(snapshot).toMatchObject({ taskId: task.id, status: 'idle' })
  })

  it('enforces Host and Origin validation before accepting upgrades', async () => {
    const { port, manager, ticketStore } = await createTestServer()
    const task = manager.createTask({ task: 'origin task' })
    const path = `/api/tasks/${task.id}/stream`

    expect(await rawUpgrade(port, { path })).toBe(403)
    expect(
      await rawUpgrade(port, {
        path,
        headers: { Origin: 'null' }
      })
    ).toBe(403)
    expect(
      await rawUpgrade(port, {
        path,
        headers: { Origin: 'http://evil.example' }
      })
    ).toBe(403)
    expect(
      await rawUpgrade(port, {
        path,
        headers: {
          Origin: 'http://localhost:5173',
          Host: 'evil.example'
        }
      })
    ).toBe(403)

    const client = await connectClient(port, task.id, { ticketStore })
    const snapshot = await waitForMessage(
      client.messages,
      (message) => message.type === 'snapshot'
    )
    expect(snapshot.taskId).toBe(task.id)
  })

  it('accepts a single-use ticket bound to one task and rejects reuse, expiry, or wrong tasks', async () => {
    const { port, manager, ticketStore } = await createTestServer()
    const taskA = manager.createTask({ task: 'Ticket task A' })
    const taskB = manager.createTask({ task: 'Ticket task B' })
    const ticket = ticketStore.issue(taskA.id).ticket
    const pathA = `/api/tasks/${taskA.id}/stream`

    const client = await connectClient(port, taskA.id, { ticket })
    const snapshot = await waitForMessage(
      client.messages,
      (message) => message.type === 'snapshot'
    )
    expect(snapshot.taskId).toBe(taskA.id)

    expect(
      await rawUpgrade(port, {
        path: `${pathA}?ticket=${encodeURIComponent(ticket)}`,
        headers: { Origin: 'http://localhost:5173' }
      })
    ).toBe(401)

    const wrongTaskTicket = ticketStore.issue(taskA.id).ticket
    expect(
      await rawUpgrade(port, {
        path: `/api/tasks/${taskB.id}/stream?ticket=${encodeURIComponent(wrongTaskTicket)}`,
        headers: { Origin: 'http://localhost:5173' }
      })
    ).toBe(401)

    const expiringStore = new TaskTicketStore(10)
    const expiringTicket = expiringStore.issue(taskA.id, 1000).ticket
    expect(expiringStore.consume(expiringTicket, taskA.id, 1011)).toBe(false)

    const expiryServer = await createTestServer({ ticketTtlMs: 10 })
    const expiryTask = expiryServer.manager.createTask({ task: 'Expiry task' })
    const staleTicket = expiryServer.ticketStore.issue(expiryTask.id).ticket
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(
      await rawUpgrade(expiryServer.port, {
        path: `/api/tasks/${expiryTask.id}/stream?ticket=${encodeURIComponent(staleTicket)}`,
        headers: { Origin: 'http://localhost:5173' }
      })
    ).toBe(401)
  })

  it('issues single-use tickets through the HTTP endpoint', async () => {
    const manager = new TaskManager()
    const ticketStore = new TaskTicketStore()
    const app = createApp({ taskManager: manager, ticketStore })
    const server = http.createServer(app)
    const port = await listen(server)
    const wsServer = attachTaskWebSocketServer(server, {
      manager,
      ticketStore,
      config: { host: '127.0.0.1', port, authToken: undefined }
    })
    registerClose(server, wsServer.close)

    const task = manager.createTask({ task: 'ticket endpoint task' })
    const response = await httpRequest(port, {
      path: `/api/tasks/${task.id}/ws-ticket`,
      method: 'POST',
      headers: {
        Host: '127.0.0.1',
        Origin: 'http://localhost:5173',
        'Content-Type': 'application/json'
      },
      body: '{}'
    })
    expect(response.statusCode).toBe(201)
    expect(response.headers['cache-control']).toContain('no-store')
    const issued = JSON.parse(response.body) as {
      ticket: string
      taskId: string
      expiresAt: number
    }
    expect(issued).toMatchObject({ taskId: task.id })
    expect(typeof issued.ticket).toBe('string')
    expect(issued.expiresAt).toBeGreaterThan(Date.now())

    const client = await connectClient(port, task.id, { ticket: issued.ticket })
    const snapshot = await waitForMessage(
      client.messages,
      (message) => message.type === 'snapshot'
    )
    expect(snapshot).toMatchObject({ taskId: task.id, status: 'idle' })

    expect(
      await rawUpgrade(port, {
        path: `/api/tasks/${task.id}/stream?ticket=${encodeURIComponent(issued.ticket)}`,
        headers: { Origin: 'http://localhost:5173' }
      })
    ).toBe(401)
  })

  it('scopes subscriptions to the connected task and rejects cross-task subscribe', async () => {
    const { port, manager, ticketStore } = await createTestServer({
      authToken: 'secret-token'
    })
    const taskA = manager.createTask({ task: 'Task A' })
    const taskB = manager.createTask({ task: 'Task B' })

    expect(
      await rawUpgrade(port, {
        path: '/api/tasks/missing-task/stream',
        headers: {
          Origin: 'http://localhost:5173',
          Authorization: 'Bearer secret-token'
        }
      })
    ).toBe(404)

    const client = await connectClient(port, taskA.id, { ticketStore })
    const snapshot = await waitForMessage(
      client.messages,
      (message) => message.type === 'snapshot'
    )
    expect(snapshot.taskId).toBe(taskA.id)

    const closePromise = waitForClose(client.ws)
    client.ws.send(JSON.stringify({ type: 'subscribe', taskId: taskB.id }))
    const error = await waitForMessage(
      client.messages,
      (message) =>
        message.type === 'error' &&
        'code' in message &&
        message.code === 'forbidden_task'
    )
    expect(error).toMatchObject({
      type: 'error',
      taskId: taskA.id,
      code: 'forbidden_task'
    })
    expect(client.messages.every((message) => message.taskId === taskA.id)).toBe(true)
    expect(await closePromise).toBe(4403)
  })

  it('streams status, step, approval-required and terminal events without secrets', async () => {
    const { port, manager, ticketStore } = await createTestServer()
    const task = manager.createTask({
      task: 'event task',
      steps: [
        {
          action: 'navigate',
          target: 'https://example.test',
          value: '',
          riskLevel: 'low',
          requiresApproval: false
        },
        {
          action: 'type',
          target: '#password',
          value: 'super-secret-password',
          riskLevel: 'high',
          requiresApproval: true
        }
      ]
    })

    const client = await connectClient(port, task.id, { ticketStore })
    await waitForMessage(
      client.messages,
      (message) => message.type === 'snapshot' && message.status === 'idle'
    )

    const executeStep = vi.fn(async (_context: unknown) => ({
      ok: true,
      text: 'SENSITIVE_PAGE_TEXT'
    }))
    const runPromise = manager.runTask(task.id, {
      executeStep,
      requestApproval: (context) => manager.requestStepApproval(context)
    })

    const approvalEvent = await waitForMessage(
      client.messages,
      (message) => message.type === 'approval_required'
    )
    expect(approvalEvent).toMatchObject({
      type: 'approval_required',
      taskId: task.id,
      status: 'waiting_approval',
      approval: {
        stepIndex: 1,
        action: 'type',
        target: '#password',
        riskLevel: 'high',
        requiresApproval: true,
        value: ''
      }
    })

    const pending = manager.getPendingApproval(task.id)
    expect(pending).not.toBeNull()
    manager.approvePendingStep(task.id, pending!.approvalId, {
      stepIndex: 1,
      action: 'type',
      target: '#password'
    })
    await runPromise

    const doneEvent = await waitForMessage(
      client.messages,
      (message) => message.type === 'status' && message.status === 'done'
    )
    expect(doneEvent).toMatchObject({
      taskId: task.id,
      status: 'done',
      actionCount: 2
    })
    expect(
      client.messages.some(
        (message) =>
          message.type === 'step' &&
          message.step?.index === 0 &&
          message.step.status === 'completed'
      )
    ).toBe(true)
    expect(
      client.messages.some(
        (message) =>
          message.type === 'step' &&
          message.step?.index === 1 &&
          message.step.status === 'waiting_approval'
      )
    ).toBe(true)

    const serialized = JSON.stringify(client.messages)
    expect(serialized).not.toContain('super-secret-password')
    expect(serialized).not.toContain('SENSITIVE_PAGE_TEXT')
    expect(serialized).not.toContain('"results"')
  })

  it('streams error events when a task step fails', async () => {
    const { port, manager, ticketStore } = await createTestServer()
    const task = manager.createTask({
      task: 'error task',
      steps: [
        {
          action: 'click',
          target: '#missing',
          value: '',
          riskLevel: 'low',
          requiresApproval: false
        }
      ]
    })
    const client = await connectClient(port, task.id, { ticketStore })
    await waitForMessage(
      client.messages,
      (message) => message.type === 'snapshot'
    )

    await manager.runTask(task.id, {
      executeStep: async () => ({
        ok: false,
        error: 'Element was not found',
        executed: true,
        retryable: false
      })
    })

    const errorEvent = await waitForMessage(
      client.messages,
      (message) => message.type === 'error'
    )
    expect(errorEvent).toMatchObject({
      type: 'error',
      taskId: task.id,
      status: 'failed',
      error: 'Element was not found'
    })
    await waitForMessage(
      client.messages,
      (message) => message.type === 'status' && message.status === 'failed'
    )
    expect(
      client.messages.some(
        (message) =>
          message.type === 'step' && message.step?.status === 'failed'
      )
    ).toBe(true)
  })

  it('cleans up disconnected clients and sends a fresh snapshot on reconnect', async () => {
    const { port, manager, ticketStore } = await createTestServer()
    const task = manager.createTask({
      task: 'disconnect task',
      steps: [
        {
          action: 'wait',
          target: '10ms',
          value: '',
          riskLevel: 'low',
          requiresApproval: false
        }
      ]
    })

    const first = await connectClient(port, task.id, { ticketStore })
    await waitForMessage(
      first.messages,
      (message) => message.type === 'snapshot'
    )
    const closePromise = waitForClose(first.ws)
    first.ws.close()
    await closePromise

    await manager.runTask(task.id)

    const second = await connectClient(port, task.id, { ticketStore })
    const snapshot = await waitForMessage(
      second.messages,
      (message) => message.type === 'snapshot' && message.status === 'done'
    )
    expect(snapshot).toMatchObject({
      taskId: task.id,
      status: 'done',
      actionCount: 1
    })
  })

  it('terminates a connection that stops answering heartbeat pings', async () => {
    const { port, manager, ticketStore } = await createTestServer({
      heartbeatIntervalMs: 30
    })
    const task = manager.createTask({ task: 'heartbeat task' })
    const client = await connectClient(port, task.id, {
      ticketStore,
      autoPong: false
    })
    await waitForMessage(
      client.messages,
      (message) => message.type === 'snapshot'
    )

    const closeCode = await waitForClose(client.ws, 2000)
    expect(closeCode).toBe(1006)
  })
})