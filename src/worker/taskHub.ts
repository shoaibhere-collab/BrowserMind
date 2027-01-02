import { maskSecret } from '../server/services/aiConsent.js'
import {
  validateTaskPlan,
  TaskPlanValidationError
} from '../server/services/taskPlanValidator.js'

type TaskState =
  | 'idle'
  | 'running'
  | 'waiting_approval'
  | 'done'
  | 'failed'
  | 'cancelled'

type TaskStep = {
  action: string
  target: string
  value: string
  riskLevel: 'low' | 'medium' | 'high'
  requiresApproval: boolean
}

type TaskRecord = {
  id: string
  ownerId: string
  task: string
  state: TaskState
  steps: unknown[]
  currentStepIndex: number
  actionCount: number
  maxSteps: number
  maxActions: number
  maxDurationMs: number
  maxRetries: number
  startedAt: number | null
  finishedAt: number | null
  error: string | null
  cancelled: boolean
  results: unknown[]
  pendingApproval: PendingApproval | null
  approvalState: ApprovalState | null
  currentUrl: string | null
}

type PendingApproval = {
  approvalId: string
  taskId: string
  stepIndex: number
  action: string
  target: string
  value: string
  riskLevel: 'low' | 'medium' | 'high'
  requiresApproval: boolean
  requestedAt: number
}

type ApprovalState = PendingApproval & {
  decision: 'pending' | 'approved' | 'rejected' | 'cancelled'
  decidedAt?: number
}

type SqlCursor = {
  toArray(): Record<string, unknown>[]
  one(): Record<string, unknown>
}

type DoState = {
  storage: {
    sql: {
      exec(query: string, ...bindings: unknown[]): SqlCursor
    }
  }
  acceptWebSocket(socket: WebSocket, tags?: string[]): void
  getWebSockets(tag?: string): WebSocket[]
  waitUntil?(promise: Promise<unknown>): void
}

type HubEnv = {
  BROWSER?: unknown
  AUTH_TOKEN?: string
}

type BrowserLike = {
  newContext(): Promise<BrowserContextLike>
  close(): Promise<void>
}

type BrowserContextLike = {
  newPage(): Promise<PageLike>
  route(
    pattern: string,
    handler: (route: RouteLike) => Promise<void>
  ): Promise<void>
  close(): Promise<void>
}

type RouteLike = {
  request(): { url(): string }
  continue(): Promise<void>
  abort(): Promise<void>
}

type PageLike = {
  goto(url: string, options?: Record<string, unknown>): Promise<unknown>
  url(): string
  title(): Promise<string>
  innerText(selector: string): Promise<string>
  locator(selector: string): LocatorLike
  getByText(text: string): LocatorLike
  getByRole(role: string, options?: Record<string, unknown>): LocatorLike
  getByLabel(text: string, options?: Record<string, unknown>): LocatorLike
  getByPlaceholder(text: string, options?: Record<string, unknown>): LocatorLike
  screenshot(options?: Record<string, unknown>): Promise<unknown>
  waitForTimeout(ms: number): Promise<void>
  waitForLoadState(state: string, options?: Record<string, unknown>): Promise<void>
  close(): Promise<void>
}

type LocatorLike = {
  first(): LocatorLike
  waitFor(options: Record<string, unknown>): Promise<void>
  click(options?: Record<string, unknown>): Promise<void>
  fill(value: string, options?: Record<string, unknown>): Promise<void>
  selectOption(value: string, options?: Record<string, unknown>): Promise<unknown>
  press(key: string, options?: Record<string, unknown>): Promise<void>
  innerText(options?: Record<string, unknown>): Promise<string>
  count(): Promise<number>
}

const MAX_TEXT = 20_000
const STREAM_PATH = /^\/api\/tasks\/([^/]+)\/stream$/
const TASK_PATH = /^\/api\/tasks\/([^/]+)$/
const RUN_PATH = /^\/api\/tasks\/([^/]+)\/run$/
const CANCEL_PATH = /^\/api\/tasks\/([^/]+)\/cancel$/
const WS_TICKET_PATH = /^\/api\/tasks\/([^/]+)\/ws-ticket$/
const APPROVAL_PATH =
  /^\/api\/tasks\/([^/]+)\/approvals\/([^/]+)\/(approve|reject)$/

function now(): number {
  return Date.now()
}

function sanitize(value: unknown, maxLength = 500): string | null {
  if (typeof value !== 'string') return null
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, maxLength)
}

function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...headers
    }
  })
}

function randomId(): string {
  return crypto.randomUUID()
}

function randomTicket(): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function isBlockedHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[/, '').replace(/\]$/, '').replace(/\.$/, '')
  if (!host) return true
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (host === 'metadata' || host === 'metadata.google.internal' || host.includes('metadata')) return true
  if (
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.lan') ||
    host.endsWith('.home') ||
    host.endsWith('.corp') ||
    host.endsWith('.intranet') ||
    host.endsWith('.svc')
  ) {
    return true
  }
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (ipv4) {
    const octets = ipv4.slice(1).map(Number)
    if (octets.some((value) => value > 255)) return true
    const [a, b] = octets
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    )
  }
  if (host.includes(':')) {
    return (
      host === '::1' ||
      host === '::' ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('fe80') ||
      host.startsWith('ff')
    )
  }
  return false
}

function validateNavigationUrl(rawUrl: string): URL {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new Error('URL is not valid')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('URL protocol is not allowed')
  }
  if (url.port && url.port !== '80' && url.port !== '443') {
    throw new Error('URL port is not allowed')
  }
  if (!url.hostname) throw new Error('URL host is required')
  if (url.username || url.password) throw new Error('URL credentials are not allowed')
  if (isBlockedHost(url.hostname)) throw new Error('URL host is not allowed')
  return url
}

function toLocator(page: PageLike, target: string): LocatorLike {
  const value = target.trim()
  if (value.startsWith('selector:')) return page.locator(value.slice(9).trim())
  if (value.startsWith('css=')) return page.locator(value.slice(4).trim())
  if (value.startsWith('text=')) return page.getByText(value.slice(5).trim())
  if (value.startsWith('label=')) return page.getByLabel(value.slice(6).trim())
  if (value.startsWith('placeholder=')) return page.getByPlaceholder(value.slice(12).trim())
  if (value.startsWith('role=')) {
    const rest = value.slice(5).trim()
    const match = rest.match(/^(\w+)(?:\[name="([^"]*)"\])?$/)
    if (match) {
      const role = match[1]
      const name = match[2]
      return name ? page.getByRole(role, { name }) : page.getByRole(role)
    }
    return page.getByRole(rest)
  }
  if (/^[#.[]/.test(value)) return page.locator(value)
  return page.getByText(value)
}

function readIdentity(step: unknown): { action: string; target: string; value: string; riskLevel: 'low' | 'medium' | 'high' } {
  if (!step || typeof step !== 'object' || Array.isArray(step)) {
    return { action: 'unknown', target: '', value: '', riskLevel: 'low' }
  }
  const record = step as Record<string, unknown>
  const rawRisk = record.riskLevel ?? record.risk_level ?? record.risk
  const risk = typeof rawRisk === 'string' ? rawRisk.toLowerCase() : 'low'
  return {
    action: typeof record.action === 'string' ? record.action : 'unknown',
    target: typeof record.target === 'string' ? record.target : '',
    value: typeof record.value === 'string' ? record.value : '',
    riskLevel: risk === 'high' || risk === 'medium' ? risk : 'low'
  }
}

function stepNeedsApproval(step: unknown): boolean {
  if (!step || typeof step !== 'object' || Array.isArray(step)) return false
  const record = step as Record<string, unknown>
  const risk = record.riskLevel ?? record.risk_level ?? record.risk
  return (
    record.requiresApproval === true ||
    record.requires_approval === true ||
    record.approvalRequired === true ||
    record.approval_required === true ||
    (typeof risk === 'string' && risk.toLowerCase() === 'high')
  )
}

function parseObjectBody(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function validateCreateBody(body: unknown): { ok: true; task: string; steps?: unknown[]; limits?: Record<string, unknown> } | { ok: false; error: string; code?: string } {
  const record = parseObjectBody(body)
  if (!record) return { ok: false, error: 'Request body must be a JSON object' }
  if (typeof record.task !== 'string' || record.task.trim().length === 0) {
    return { ok: false, error: 'task must be a non-empty string' }
  }
  let steps: unknown[] | undefined
  if (record.steps !== undefined) {
    if (!Array.isArray(record.steps)) return { ok: false, error: 'steps must be an array' }
    try {
      steps = validateTaskPlan({ steps: record.steps }).steps
    } catch (error) {
      if (error instanceof TaskPlanValidationError) {
        return { ok: false, error: error.message, code: 'invalid_task_plan' }
      }
      throw error
    }
  }
  const limits = parseObjectBody(record.limits) ?? undefined
  return { ok: true, task: record.task, steps, limits }
}

function validateSteps(raw: unknown[]): { ok: true; steps: unknown[] } | { ok: false; error: string; code: string } {
  try {
    return { ok: true, steps: validateTaskPlan({ steps: raw }).steps }
  } catch (error) {
    if (error instanceof TaskPlanValidationError) {
      return { ok: false, error: error.message, code: 'invalid_task_plan' }
    }
    throw error
  }
}

async function snapshot(task: TaskRecord, hub?: TaskHub): Promise<Record<string, unknown>> {
  const artifacts = hub
    ? hub.listArtifactRows(task.id, task.ownerId).map((row) => hub.publicArtifact(row, task.id))
    : []
  return {
    taskId: task.id,
    task: task.task,
    status: task.state,
    currentStepIndex: task.currentStepIndex,
    actionCount: task.actionCount,
    error: task.error,
    startedAt: task.startedAt,
    finishedAt: task.finishedAt,
    results: task.results,
    steps: task.steps,
    pendingApproval: task.pendingApproval ? { ...task.pendingApproval } : null,
    artifacts
  }
}

function streamSnapshot(task: TaskRecord): Record<string, unknown> {
  return {
    type: 'snapshot',
    taskId: task.id,
    timestamp: now(),
    status: task.state,
    currentStepIndex: task.currentStepIndex,
    actionCount: task.actionCount,
    error: sanitize(task.error),
    pendingApproval: task.pendingApproval ? { ...task.pendingApproval, value: '' } : null
  }
}

function protocolError(task: TaskRecord | null, taskId: string, code: string, message: string): Record<string, unknown> {
  return {
    type: 'error',
    taskId,
    timestamp: now(),
    status: task?.state ?? 'failed',
    currentStepIndex: task?.currentStepIndex ?? -1,
    actionCount: task?.actionCount ?? 0,
    error: message,
    code
  }
}

export class TaskHub {
  private initialized = false
  private active = new Set<string>()

  constructor(
    private readonly ctx: DoState,
    private readonly env: HubEnv
  ) {}

  private sql(): DoState['storage']['sql'] {
    return this.ctx.storage.sql
  }

  private init(): void {
    if (this.initialized) return
    this.initialized = true
    const sql = this.sql()
    sql.exec(
      `CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        data TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )`
    )
    sql.exec(
      `CREATE TABLE IF NOT EXISTS tickets (
        ticket TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      )`
    )
    sql.exec(
      `CREATE TABLE IF NOT EXISTS artifacts (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        file_name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        kind TEXT NOT NULL,
        size INTEGER NOT NULL,
        data TEXT NOT NULL,
        created_at INTEGER NOT NULL
      )`
    )
    const rows = sql.exec('SELECT id, data FROM tasks').toArray()
    for (const row of rows) {
      const task = this.parseTask(String(row.data))
      if (!task) continue
      if (task.state === 'running') {
        task.state = 'failed'
        task.finishedAt = now()
        task.error = 'task interrupted by server restart'
        task.pendingApproval = null
        this.saveTask(task)
      }
    }
  }

  private parseTask(data: string): TaskRecord | null {
    try {
      const parsed = JSON.parse(data) as Partial<TaskRecord>
      if (!parsed || typeof parsed !== 'object') return null
      if (typeof parsed.id !== 'string' || typeof parsed.ownerId !== 'string') return null
      return {
        id: parsed.id,
        ownerId: parsed.ownerId,
        task: typeof parsed.task === 'string' ? parsed.task : '',
        state: (parsed.state ?? 'idle') as TaskState,
        steps: Array.isArray(parsed.steps) ? parsed.steps : [],
        currentStepIndex: typeof parsed.currentStepIndex === 'number' ? parsed.currentStepIndex : -1,
        actionCount: typeof parsed.actionCount === 'number' ? parsed.actionCount : 0,
        maxSteps: typeof parsed.maxSteps === 'number' ? parsed.maxSteps : 20,
        maxActions: typeof parsed.maxActions === 'number' ? parsed.maxActions : 100,
        maxDurationMs: typeof parsed.maxDurationMs === 'number' ? parsed.maxDurationMs : 600_000,
        maxRetries: typeof parsed.maxRetries === 'number' ? parsed.maxRetries : 2,
        startedAt: typeof parsed.startedAt === 'number' ? parsed.startedAt : null,
        finishedAt: typeof parsed.finishedAt === 'number' ? parsed.finishedAt : null,
        error: typeof parsed.error === 'string' ? parsed.error : null,
        cancelled: parsed.cancelled === true,
        results: Array.isArray(parsed.results) ? parsed.results : [],
        pendingApproval: parsed.pendingApproval ?? null,
        approvalState: parsed.approvalState ?? null,
        currentUrl: typeof parsed.currentUrl === 'string' ? parsed.currentUrl : null
      }
    } catch {
      return null
    }
  }

  private getTask(id: string): TaskRecord | null {
    this.init()
    const row = this.sql().exec('SELECT data FROM tasks WHERE id = ?', id).toArray()[0]
    return row ? this.parseTask(String(row.data)) : null
  }

  private getTaskForOwner(id: string, ownerId: string): TaskRecord | null {
    const task = this.getTask(id)
    if (!task || task.ownerId !== ownerId) return null
    return task
  }

  private saveTask(task: TaskRecord): void {
    this.sql().exec(
      `INSERT INTO tasks (id, owner_id, data, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET owner_id = excluded.owner_id, data = excluded.data, updated_at = excluded.updated_at`,
      task.id,
      task.ownerId,
      JSON.stringify(task),
      now()
    )
  }

  private deleteTaskRow(id: string): void {
    this.sql().exec('DELETE FROM tasks WHERE id = ?', id)
  }

  private createArtifactRecord(
    taskId: string,
    ownerId: string,
    fileName: string,
    mimeType: string,
    dataBase64: string,
    kind: string
  ): { id: string; taskId: string; fileName: string; mimeType: string; size: number; createdAt: number; kind: string; ownerId: string } {
    const id = randomId()
    const createdAt = now()
    const size = Math.floor((dataBase64.length * 3) / 4)
    this.sql().exec(
      `INSERT INTO artifacts (id, task_id, owner_id, file_name, mime_type, kind, size, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      taskId,
      ownerId,
      fileName,
      mimeType,
      kind,
      size,
      dataBase64,
      createdAt
    )
    return { id, taskId, fileName, mimeType, size, createdAt, kind, ownerId }
  }

  public listArtifactRows(taskId: string, ownerId: string): Array<Record<string, unknown>> {
    // Tenant isolation: ensure task belongs to owner.
    const task = this.getTaskForOwner(taskId, ownerId)
    if (!task) return []
    return this.sql().exec(
      'SELECT id, task_id, file_name, mime_type, kind, size, created_at FROM artifacts WHERE task_id = ? ORDER BY created_at ASC',
      taskId
    ).toArray()
  }

  private getArtifactRow(taskId: string, artifactId: string, ownerId: string): Record<string, unknown> | null {
    const task = this.getTaskForOwner(taskId, ownerId)
    if (!task) return null
    const rows = this.sql().exec(
      'SELECT id, task_id, owner_id, file_name, mime_type, kind, size, data, created_at FROM artifacts WHERE task_id = ? AND id = ?',
      taskId,
      artifactId
    ).toArray()
    if (rows.length > 0) return rows[0]
    // Fall back to file-name lookup.
    const byName = this.sql().exec(
      'SELECT id, task_id, owner_id, file_name, mime_type, kind, size, data, created_at FROM artifacts WHERE task_id = ? AND file_name = ?',
      taskId,
      artifactId
    ).toArray()
    return byName.length > 0 ? byName[0] : null
  }

  private readArtifactData(artifactId: string): string | null {
    const rows = this.sql().exec('SELECT data FROM artifacts WHERE id = ?', artifactId).toArray()
    if (rows.length === 0) return null
    return String(rows[0].data)
  }

  private deleteArtifactRow(taskId: string, artifactId: string, ownerId: string): boolean {
    const task = this.getTaskForOwner(taskId, ownerId)
    if (!task) return false
    const row = this.getArtifactRow(taskId, artifactId, ownerId)
    if (!row) return false
    this.sql().exec('DELETE FROM artifacts WHERE id = ?', String(row.id))
    return true
  }

  public publicArtifact(row: Record<string, unknown>, taskId: string): Record<string, unknown> {
    const id = String(row.id)
    const fileName = String(row.file_name)
    return {
      id,
      taskId,
      fileName,
      mimeType: String(row.mime_type),
      size: Number(row.size),
      createdAt: Number(row.created_at),
      kind: String(row.kind),
      downloadUrl: `/api/tasks/${encodeURIComponent(taskId)}/artifacts/${encodeURIComponent(id)}/download`,
      previewUrl: `/api/tasks/${encodeURIComponent(taskId)}/artifacts/${encodeURIComponent(id)}/preview`,
      url: `/api/tasks/${encodeURIComponent(taskId)}/artifacts/${encodeURIComponent(id)}/download`
    }
  }

  private emit(task: TaskRecord, type: 'status' | 'step' | 'approval_required' | 'error', extra: { step?: Record<string, unknown>; approval?: PendingApproval } = {}): void {
    const event: Record<string, unknown> = {
      type,
      taskId: task.id,
      timestamp: now(),
      status: task.state,
      currentStepIndex: task.currentStepIndex,
      actionCount: task.actionCount,
      error: sanitize(task.error)
    }
    if (extra.step) event.step = extra.step
    if (extra.approval) event.approval = { ...extra.approval, value: '' }
    this.broadcast(task.id, event)
  }

  private emitStep(task: TaskRecord, index: number, status: string): void {
    const identity = readIdentity(task.steps[index])
    this.emit(task, 'step', {
      step: {
        index,
        action: identity.action,
        target: identity.target,
        status
      }
    })
  }

  private broadcast(taskId: string, payload: Record<string, unknown>): void {
    const text = JSON.stringify(payload)
    for (const ws of this.ctx.getWebSockets(`task:${taskId}`)) {
      try {
        ws.send(text)
      } catch {
        // Closed sockets are cleaned up by the runtime.
      }
    }
  }

  private owner(request: Request): string {
    return request.headers.get('x-browsermind-owner') || 'anonymous'
  }

  async fetch(request: Request): Promise<Response> {
    this.init()
    const url = new URL(request.url)
    const pathname = url.pathname
    const method = request.method.toUpperCase()
    const ownerId = this.owner(request)

    const streamMatch = STREAM_PATH.exec(pathname)
    if (method === 'GET' && streamMatch) {
      return this.handleStream(request, decodeURIComponent(streamMatch[1]), url.searchParams.get('ticket') ?? '')
    }

    if (pathname === '/api/tasks' && method === 'POST') {
      return this.handleCreate(request, ownerId)
    }
    if (pathname === '/api/tasks' && method === 'DELETE') {
      return this.handleClear()
    }
    if ((pathname === '/api/tasks/clear' || pathname === '/api/tasks/delete-all') && method === 'POST') {
      return this.handleClear()
    }

    const runMatch = RUN_PATH.exec(pathname)
    if (method === 'POST' && runMatch) {
      return this.handleRun(request, decodeURIComponent(runMatch[1]), ownerId)
    }

    const cancelMatch = CANCEL_PATH.exec(pathname)
    if (method === 'POST' && cancelMatch) {
      return this.handleCancel(decodeURIComponent(cancelMatch[1]), ownerId)
    }

    const ticketMatch = WS_TICKET_PATH.exec(pathname)
    if (method === 'POST' && ticketMatch) {
      return this.handleTicket(decodeURIComponent(ticketMatch[1]), ownerId)
    }

    const approvalMatch = APPROVAL_PATH.exec(pathname)
    if (method === 'POST' && approvalMatch) {
      return this.handleApproval(
        request,
        decodeURIComponent(approvalMatch[1]),
        decodeURIComponent(approvalMatch[2]),
        approvalMatch[3] === 'approve',
        ownerId
      )
    }

    const artifactsListMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/artifacts$/)
    if (artifactsListMatch) {
      const taskId = decodeURIComponent(artifactsListMatch[1])
      if (method === 'GET') return this.handleListArtifacts(taskId, ownerId)
      if (method === 'POST') return this.handleCreateArtifact(request, taskId, ownerId)
    }

    const artifactMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/artifacts\/([^/]+)(?:\/(preview|download|content))?$/)
    if (artifactMatch) {
      const taskId = decodeURIComponent(artifactMatch[1])
      const artifactId = decodeURIComponent(artifactMatch[2])
      const action = artifactMatch[3]
      if (method === 'GET') {
        if (action === 'preview') return this.handleArtifactBinary(taskId, artifactId, ownerId, true)
        if (action === 'download') return this.handleArtifactBinary(taskId, artifactId, ownerId, false)
        if (action === 'content') return this.handleArtifactBinary(taskId, artifactId, ownerId, true)
        return this.handleGetArtifact(taskId, artifactId, ownerId)
      }
      if (method === 'DELETE') return this.handleDeleteArtifact(taskId, artifactId, ownerId)
    }

    const taskMatch = TASK_PATH.exec(pathname)
    if (taskMatch) {
      const taskId = decodeURIComponent(taskMatch[1])
      if (method === 'GET') {
        const task = this.getTaskForOwner(taskId, ownerId)
        if (!task) return json({ error: 'task not found' }, 404)
        return json(await snapshot(task, this))
      }
      if (method === 'DELETE') {
        return this.handleDelete(taskId, ownerId)
      }
    }

    return json({ error: 'Not found' }, 404)
  }

  private async handleCreate(request: Request, ownerId: string): Promise<Response> {
    let body: unknown
    try {
      body = await request.json()
    } catch {
      return json({ error: 'Request body must be a JSON object' }, 400)
    }
    const validated = validateCreateBody(body)
    if (!validated.ok) {
      return json({ error: validated.error, ...(validated.code ? { code: validated.code } : {}) }, 400)
    }
    const limits = validated.limits ?? {}
    const task: TaskRecord = {
      id: randomId(),
      ownerId,
      task: maskSecret(validated.task),
      state: 'idle',
      steps: validated.steps ?? [],
      currentStepIndex: -1,
      actionCount: 0,
      maxSteps: typeof limits.maxSteps === 'number' && limits.maxSteps > 0 ? limits.maxSteps : 20,
      maxActions: typeof limits.maxActions === 'number' && limits.maxActions > 0 ? limits.maxActions : 100,
      maxDurationMs: typeof limits.maxDurationMs === 'number' && limits.maxDurationMs > 0 ? limits.maxDurationMs : 600_000,
      maxRetries: typeof limits.maxRetries === 'number' && limits.maxRetries >= 0 ? limits.maxRetries : 2,
      startedAt: null,
      finishedAt: null,
      error: null,
      cancelled: false,
      results: [],
      pendingApproval: null,
      approvalState: null,
      currentUrl: null
    }
    this.saveTask(task)
    this.emit(task, 'status')
    return json({ taskId: task.id, status: task.state }, 201)
  }

  private async handleRun(request: Request, taskId: string, ownerId: string): Promise<Response> {
    let body: unknown = {}
    try {
      const text = await request.text()
      body = text ? JSON.parse(text) : {}
    } catch {
      return json({ error: 'Request body must be a JSON object' }, 400)
    }
    const record = parseObjectBody(body)
    if (!record) return json({ error: 'Request body must be a JSON object' }, 400)
    if (record.steps !== undefined && !Array.isArray(record.steps)) {
      return json({ error: 'steps must be an array' }, 400)
    }

    const task = this.getTaskForOwner(taskId, ownerId)
    if (!task) return json({ error: 'task not found' }, 404)
    if (task.state !== 'idle') {
      return json({ error: 'task is not idle' }, 409)
    }

    const rawSteps = Array.isArray(record.steps) ? record.steps : task.steps
    const validated = validateSteps(rawSteps)
    if (!validated.ok) {
      return json({ error: validated.error, code: validated.code }, 400)
    }
    if (validated.steps.length === 0) {
      task.error = 'task has no steps to execute'
      task.state = 'failed'
      task.finishedAt = now()
      this.saveTask(task)
      this.emit(task, 'error')
      this.emit(task, 'status')
      return json(await snapshot(task, this))
    }
    if (validated.steps.length > task.maxSteps) {
      task.error = `task plan exceeds the maximum of ${task.maxSteps} steps`
      task.state = 'failed'
      task.finishedAt = now()
      this.saveTask(task)
      this.emit(task, 'error')
      this.emit(task, 'status')
      return json(await snapshot(task, this))
    }

    task.steps = validated.steps
    task.startedAt = now()
    task.state = 'running'
    this.saveTask(task)
    this.emit(task, 'status')

    this.active.add(taskId)
    try {
      const result = await this.execute(task, 0, -1, null)
      return json(await snapshot(result, this), result.state === 'waiting_approval' ? 202 : 200)
    } finally {
      this.active.delete(taskId)
    }
  }

  private async handleApproval(
    request: Request,
    taskId: string,
    approvalId: string,
    approved: boolean,
    ownerId: string
  ): Promise<Response> {
    let body: unknown
    try {
      body = await request.json()
    } catch {
      return json({ error: 'Request body must be a JSON object' }, 400)
    }
    const record = parseObjectBody(body)
    if (!record) return json({ error: 'Request body must be a JSON object' }, 400)
    if (typeof record.stepIndex !== 'number' || !Number.isInteger(record.stepIndex) || record.stepIndex < 0) {
      return json({ error: 'stepIndex must be a non-negative integer' }, 400)
    }
    if (typeof record.action !== 'string' || record.action.length === 0) {
      return json({ error: 'action must be a non-empty string' }, 400)
    }
    if (typeof record.target !== 'string') {
      return json({ error: 'target must be a string' }, 400)
    }
    if (record.value !== undefined && typeof record.value !== 'string') {
      return json({ error: 'value must be a string' }, 400)
    }

    const task = this.getTaskForOwner(taskId, ownerId)
    if (!task) return json({ error: 'task not found' }, 404)
    if (task.state !== 'waiting_approval') {
      return json({ error: 'task is not waiting for approval', code: 'invalid_task_state' }, 409)
    }
    const pending = task.pendingApproval
    if (!pending) {
      return json({ error: 'task has no pending approval', code: 'no_pending_approval' }, 409)
    }
    if (pending.approvalId !== approvalId || pending.stepIndex !== task.currentStepIndex) {
      return json({ error: 'approval request is stale or invalid', code: 'stale_approval' }, 409)
    }
    if (
      record.stepIndex !== pending.stepIndex ||
      record.action !== pending.action ||
      record.target !== pending.target
    ) {
      return json({ error: 'approval does not match the pending step', code: 'approval_mismatch' }, 409)
    }

    const decision = approved ? 'approved' : 'rejected'
    const decidedStep: PendingApproval = { ...pending }
    if (approved && typeof record.value === 'string') {
      decidedStep.value = record.value
      const step = task.steps[pending.stepIndex]
      if (step && typeof step === 'object' && !Array.isArray(step)) {
        ;(step as Record<string, unknown>).value = record.value
      }
    }
    task.approvalState = {
      ...decidedStep,
      decision,
      decidedAt: now()
    }
    task.pendingApproval = null

    if (!approved) {
      task.error = 'approval denied'
      task.state = 'failed'
      task.finishedAt = now()
      this.saveTask(task)
      this.emitStep(task, task.currentStepIndex, 'failed')
      this.emit(task, 'error')
      this.emit(task, 'status')
      return json({
        taskId,
        approvalId,
        decision: 'rejected',
        step: decidedStep
      })
    }

    task.state = 'running'
    task.error = null
    this.saveTask(task)
    this.emit(task, 'status')

    this.active.add(taskId)
    const run = this.execute(task, pending.stepIndex, pending.stepIndex, task.currentUrl).finally(() => {
      this.active.delete(taskId)
    })
    if (this.ctx.waitUntil) {
      this.ctx.waitUntil(run.catch(() => undefined))
    } else {
      void run.catch(() => undefined)
    }

    return json({
      taskId,
      approvalId,
      decision: 'approved',
      step: decidedStep
    })
  }

  private async handleCancel(taskId: string, ownerId: string): Promise<Response> {
    const task = this.getTaskForOwner(taskId, ownerId)
    if (!task) return json({ error: 'task not found' }, 404)
    if (task.state === 'done' || task.state === 'failed' || task.state === 'cancelled' || task.state === 'idle') {
      if (task.state === 'idle') {
        task.cancelled = true
        task.state = 'cancelled'
        task.finishedAt = now()
        this.saveTask(task)
        this.emit(task, 'status')
      }
      return json({ taskId: task.id, status: task.state })
    }
    task.cancelled = true
    task.state = 'cancelled'
    task.finishedAt = now()
    task.pendingApproval = null
    if (task.approvalState?.decision === 'pending') {
      task.approvalState = { ...task.approvalState, decision: 'cancelled', decidedAt: now() }
    }
    this.saveTask(task)
    if (task.currentStepIndex >= 0) this.emitStep(task, task.currentStepIndex, 'cancelled')
    this.emit(task, 'status')
    return json({ taskId: task.id, status: task.state })
  }

  private handleDelete(taskId: string, ownerId: string): Response {
    const task = this.getTaskForOwner(taskId, ownerId)
    if (!task) return json({ error: 'task not found' }, 404)
    if (task.state !== 'done' && task.state !== 'failed' && task.state !== 'cancelled') {
      task.cancelled = true
      task.state = 'cancelled'
      task.finishedAt = now()
      this.saveTask(task)
      this.emit(task, 'status')
    }
    this.deleteTaskRow(taskId)
    return json({ deleted: true, taskId })
  }

  private handleClear(): Response {
    this.sql().exec('DELETE FROM tasks')
    this.sql().exec('DELETE FROM tickets')
    return json({ deleted: true, cleared: true })
  }

  private handleTicket(taskId: string, ownerId: string): Response {
    const task = this.getTaskForOwner(taskId, ownerId)
    if (!task) return json({ error: 'task not found' }, 404)
    const ticket = randomTicket()
    const expiresAt = now() + 30_000
    this.sql().exec('DELETE FROM tickets WHERE expires_at <= ?', now())
    this.sql().exec(
      'INSERT INTO tickets (ticket, task_id, owner_id, expires_at) VALUES (?, ?, ?, ?)',
      ticket,
      taskId,
      ownerId,
      expiresAt
    )
    return json({ ticket, taskId, expiresAt }, 201, { 'Cache-Control': 'no-store' })
  }

  private handleStream(request: Request, taskId: string, ticket: string): Response {
    const upgrade = request.headers.get('upgrade')
    if (upgrade?.toLowerCase() !== 'websocket') {
      return json({ error: 'Expected WebSocket upgrade' }, 426)
    }
    const row = this.sql().exec(
      'SELECT task_id, owner_id, expires_at FROM tickets WHERE ticket = ?',
      ticket
    ).toArray()[0]
    if (!row) return json({ error: 'Invalid or missing stream ticket' }, 401)
    this.sql().exec('DELETE FROM tickets WHERE ticket = ?', ticket)
    if (Number(row.expires_at) <= now() || String(row.task_id) !== taskId) {
      return json({ error: 'Invalid or expired stream ticket' }, 401)
    }
    const task = this.getTaskForOwner(taskId, String(row.owner_id))
    if (!task) return json({ error: 'task not found' }, 404)

    const Pair = (globalThis as any).WebSocketPair
    if (!Pair) return json({ error: 'WebSocket unavailable' }, 500)
    const pair = new Pair()
    const client = pair[0] as WebSocket
    const server = pair[1] as WebSocket
    ;(server as any).serializeAttachment({ taskId })
    this.ctx.acceptWebSocket(server, [`task:${taskId}`])
    try {
      server.send(JSON.stringify(streamSnapshot(task)))
    } catch {
      // The client may have disconnected immediately.
    }
    return new Response(null, { status: 101, webSocket: client } as any)
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    const attachment = (ws as any).deserializeAttachment?.() as { taskId?: string } | undefined
    const taskId = attachment?.taskId
    if (!taskId) {
      try { ws.close(1011, 'Missing task') } catch { /* ignore */ }
      return
    }
    const task = this.getTask(taskId)
    const send = (payload: Record<string, unknown>) => {
      try { ws.send(JSON.stringify(payload)) } catch { /* ignore */ }
    }
    let parsed: unknown
    try {
      const text = typeof message === 'string' ? message : new TextDecoder().decode(message)
      parsed = JSON.parse(text)
    } catch {
      send(protocolError(task, taskId, 'invalid_message', 'Message must be valid JSON'))
      return
    }
    const record = parseObjectBody(parsed)
    if (!record) {
      send(protocolError(task, taskId, 'invalid_message', 'Message must be a JSON object'))
      return
    }
    if (record.type === 'subscribe') {
      if (typeof record.taskId !== 'string' || record.taskId !== taskId) {
        send(protocolError(task, taskId, 'forbidden_task', 'Not authorized for this task'))
        try { ws.close(4403, 'Forbidden task') } catch { /* ignore */ }
        return
      }
      if (!task) {
        send(protocolError(null, taskId, 'task_not_found', 'task not found'))
        return
      }
      send(streamSnapshot(task))
      return
    }
    if (record.type === 'ping') {
      send({ type: 'pong', taskId, timestamp: now() })
    }
  }

  webSocketClose(ws: WebSocket, code: number, reason: string): void {
    try { ws.close(code || 1000, reason || '') } catch { /* ignore */ }
  }

  webSocketError(ws: WebSocket): void {
    try { ws.close(1011, 'WebSocket error') } catch { /* ignore */ }
  }

  private handleListArtifacts(taskId: string, ownerId: string): Response {
    const task = this.getTaskForOwner(taskId, ownerId)
    if (!task) return json({ error: 'task not found' }, 404)
    const rows = this.listArtifactRows(taskId, ownerId)
    const artifacts = rows.map((row) => this.publicArtifact(row, taskId))
    return json({ taskId, artifacts })
  }

  private async handleCreateArtifact(request: Request, taskId: string, ownerId: string): Promise<Response> {
    const task = this.getTaskForOwner(taskId, ownerId)
    if (!task) return json({ error: 'task not found' }, 404)
    let body: unknown
    try {
      const text = await request.text()
      body = text ? JSON.parse(text) : {}
    } catch {
      return json({ error: 'Request body must be a JSON object' }, 400)
    }
    const record = parseObjectBody(body)
    if (!record) return json({ error: 'Request body must be a JSON object' }, 400)
    const fileName =
      typeof record.fileName === 'string' && record.fileName.trim().length > 0
        ? record.fileName
        : typeof record.name === 'string' && record.name.trim().length > 0
          ? record.name
          : typeof record.filename === 'string' && record.filename.trim().length > 0
            ? record.filename
            : 'artifact.txt'
    const mimeType =
      typeof (record.mimeType ?? record.contentType ?? record.type) === 'string'
        ? String(record.mimeType ?? record.contentType ?? record.type)
        : 'application/octet-stream'
    const kind = typeof record.kind === 'string' ? record.kind : 'file'
    // Decode base64 content.
    const raw =
      typeof record.contentBase64 === 'string'
        ? record.contentBase64
        : typeof record.dataBase64 === 'string'
          ? record.dataBase64
          : typeof record.base64 === 'string'
            ? record.base64
            : typeof record.content === 'string'
              ? record.content
              : typeof record.data === 'string'
                ? record.data
                : ''
    const cleaned = raw.trim()
    let base64 = cleaned
    if (!/^[A-Za-z0-9+/\r\n]+=*$/.test(cleaned) || cleaned.length % 4 !== 0) {
      // Treat as text content.
      base64 = btoa(unescape(encodeURIComponent(cleaned)))
    }
    const artifact = this.createArtifactRecord(taskId, ownerId, fileName, mimeType, base64, kind)
    return json({ taskId, artifact: this.publicArtifact({
      id: artifact.id,
      task_id: taskId,
      file_name: artifact.fileName,
      mime_type: artifact.mimeType,
      kind: artifact.kind,
      size: artifact.size,
      created_at: artifact.createdAt
    }, taskId) }, 201)
  }

  private handleGetArtifact(taskId: string, artifactId: string, ownerId: string): Response {
    const row = this.getArtifactRow(taskId, artifactId, ownerId)
    if (!row) return json({ error: 'artifact not found' }, 404)
    return json({ taskId, artifact: this.publicArtifact(row, taskId) })
  }

  private handleArtifactBinary(taskId: string, artifactId: string, ownerId: string, inline: boolean): Response {
    const task = this.getTaskForOwner(taskId, ownerId)
    if (!task) return json({ error: 'task not found' }, 404)
    const row = this.getArtifactRow(taskId, artifactId, ownerId)
    if (!row) return json({ error: 'artifact not found' }, 404)
    const data = this.readArtifactData(String(row.id))
    if (data === null) return json({ error: 'artifact not found' }, 404)
    let bytes: Uint8Array
    try {
      const binary = atob(data)
      bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    } catch {
      return json({ error: 'artifact not found' }, 404)
    }
    const headers: Record<string, string> = {
      'Content-Type': String(row.mime_type),
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${String(row.file_name)}"`
    }
    return new Response(bytes as unknown as BodyInit, { status: 200, headers })
  }

  private handleDeleteArtifact(taskId: string, artifactId: string, ownerId: string): Response {
    const deleted = this.deleteArtifactRow(taskId, artifactId, ownerId)
    if (!deleted) return json({ error: 'artifact not found' }, 404)
    return json({ deleted: true, taskId, artifactId })
  }

  private async execute(
    task: TaskRecord,
    startIndex: number,
    approvedIndex: number,
    resumeUrl: string | null
  ): Promise<TaskRecord> {
    let browser: BrowserLike | null = null
    let context: BrowserContextLike | null = null
    let page: PageLike | null = null
    let currentUrl = resumeUrl

    const close = async () => {
      await page?.close().catch(() => undefined)
      await context?.close().catch(() => undefined)
      await browser?.close().catch(() => undefined)
      page = null
      context = null
      browser = null
    }

    try {
      for (let index = startIndex; index < task.steps.length; index += 1) {
        const latest = this.getTask(task.id)
        if (!latest || latest.cancelled || latest.state === 'cancelled') {
          task.cancelled = true
          task.state = 'cancelled'
          if (!task.finishedAt) task.finishedAt = now()
          this.saveTask(task)
          await close()
          return task
        }
        const step = task.steps[index]
        task.currentStepIndex = index

        if (stepNeedsApproval(step) && index !== approvedIndex) {
          const identity = readIdentity(step)
          const approval: PendingApproval = {
            approvalId: randomId(),
            taskId: task.id,
            stepIndex: index,
            action: identity.action,
            target: identity.target,
            value: identity.value,
            riskLevel: identity.riskLevel,
            requiresApproval: true,
            requestedAt: now()
          }
          task.pendingApproval = approval
          task.approvalState = { ...approval, decision: 'pending' }
          task.state = 'waiting_approval'
          task.currentUrl = currentUrl
          this.saveTask(task)
          this.emitStep(task, index, 'waiting_approval')
          this.emit(task, 'status')
          this.emit(task, 'approval_required', { approval })
          await close()
          return task
        }

        task.actionCount += 1
        this.emitStep(task, index, 'running')
        this.saveTask(task)

        const outcome = await this.runStep(
          task,
          step,
          index,
          browser,
          context,
          page,
          currentUrl,
          (next) => {
            browser = next.browser
            context = next.context
            page = next.page
            currentUrl = next.currentUrl
          }
        )

        const latestAfter = this.getTask(task.id)
        if (!latestAfter || latestAfter.cancelled || task.cancelled) {
          task.cancelled = true
          task.state = 'cancelled'
          if (!task.finishedAt) task.finishedAt = now()
          task.currentUrl = currentUrl
          this.saveTask(task)
          await close()
          return task
        }

        if (!outcome.ok) {
          task.error = outcome.error
          task.state = 'failed'
          task.finishedAt = now()
          task.currentUrl = currentUrl
          this.saveTask(task)
          this.emitStep(task, index, 'failed')
          this.emit(task, 'error')
          this.emit(task, 'status')
          await close()
          return task
        }

        task.results.push(outcome.result)
        task.currentUrl = currentUrl
        this.emitStep(task, index, 'completed')
        this.saveTask(task)
      }

      task.state = 'done'
      task.finishedAt = now()
      task.currentUrl = currentUrl
      this.saveTask(task)
      this.emit(task, 'status')
      await close()
      return task
    } catch (error) {
      task.error = error instanceof Error ? error.message : String(error)
      task.state = 'failed'
      task.finishedAt = now()
      this.saveTask(task)
      this.emit(task, 'error')
      this.emit(task, 'status')
      await close()
      return task
    }
  }

  private async launchBrowser(attempt = 0): Promise<BrowserLike> {
    const { launch } = await import('@cloudflare/playwright')
    try {
      return (await launch(this.env.BROWSER as any)) as unknown as BrowserLike
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const isRateLimit = /429|rate limit/i.test(message)
      if (isRateLimit && attempt < 5) {
        const retryMatch = message.match(/retry[- ]?after[:\s]*(\d+)/i)
        const retryAfterMs = retryMatch
          ? Number(retryMatch[1]) * 1000
          : 5000 * Math.pow(2, attempt)
        await new Promise((resolve) => setTimeout(resolve, retryAfterMs))
        return this.launchBrowser(attempt + 1)
      }
      if (isRateLimit) {
        throw new Error('Cloudflare Browser Run rate limit exceeded (429). Retry after a short wait.')
      }
      if (/timeout/i.test(message)) {
        throw new Error('Cloudflare Browser Run connection timed out.')
      }
      throw new Error('Cloudflare Browser Run connection failed.')
    }
  }

  private async runStep(
    task: TaskRecord,
    rawStep: unknown,
    index: number,
    browser: BrowserLike | null,
    context: BrowserContextLike | null,
    page: PageLike | null,
    currentUrl: string | null,
    update: (state: {
      browser: BrowserLike | null
      context: BrowserContextLike | null
      page: PageLike | null
      currentUrl: string | null
    }) => void
  ): Promise<{ ok: true; result: Record<string, unknown> } | { ok: false; error: string }> {
    const step = rawStep as Partial<TaskStep>
    const action = typeof step.action === 'string' ? step.action : ''
    const target = typeof step.target === 'string' ? step.target.trim() : ''
    const value = typeof step.value === 'string' ? step.value : ''
    const timeoutMs = task.startedAt
      ? Math.max(1, Math.min(task.maxDurationMs - (now() - task.startedAt), 20_000))
      : 20_000

    const ensurePage = async (): Promise<PageLike> => {
      if (page) return page
      if (!this.env.BROWSER) throw new Error('Cloudflare Browser Run binding is not configured')
      if (!browser) {
        browser = await this.launchBrowser()
      }
      if (!context) {
        context = await browser.newContext()
        await context.route('**/*', async (route) => {
          try {
            validateNavigationUrl(route.request().url())
            await route.continue()
          } catch {
            await route.abort()
          }
        })
      }
      if (!page) page = await context.newPage()
      if (currentUrl) {
        validateNavigationUrl(currentUrl)
        await page.goto(currentUrl, { timeout: timeoutMs, waitUntil: 'domcontentloaded' })
      }
      update({ browser, context, page, currentUrl })
      return page
    }

    const requirePage = async (): Promise<PageLike> => {
      if (!page) throw new Error('No active page. Add a navigate step first.')
      return page
    }

    try {
      switch (action) {
        case 'navigate': {
          if (!target) return { ok: false, error: 'navigate target is required' }
          const valid = validateNavigationUrl(target)
          if (!this.env.BROWSER) return { ok: false, error: 'Cloudflare Browser Run binding is not configured' }
          await page?.close().catch(() => undefined)
          page = null
          if (!browser) {
            browser = await this.launchBrowser()
          }
          if (!context) {
            context = await browser.newContext()
            await context.route('**/*', async (route) => {
              try {
                validateNavigationUrl(route.request().url())
                await route.continue()
              } catch {
                await route.abort()
              }
            })
          }
          page = await context.newPage()
          await page.goto(valid.href, { timeout: timeoutMs, waitUntil: 'domcontentloaded' })
          const finalUrl = page.url()
          validateNavigationUrl(finalUrl)
          const title = await page.title()
          currentUrl = finalUrl
          update({ browser, context, page, currentUrl })
          return { ok: true, result: { ok: true, url: finalUrl, title } }
        }

        case 'read': {
          const active = page ? await requirePage() : await ensurePage()
          const contentUrl = active.url()
          const title = await active.title()
          const lower = target.toLowerCase()
          if (lower === 'title') {
            return { ok: true, result: { ok: true, url: contentUrl, title, text: title } }
          }
          if (lower === 'url') {
            return { ok: true, result: { ok: true, url: contentUrl, title, text: contentUrl } }
          }
          if (target.startsWith('selector:') || target.startsWith('css=') || /^[#.[]/.test(target)) {
            const locator = toLocator(active, target).first()
            await locator.waitFor({ state: 'visible', timeout: timeoutMs })
            const text = (await locator.innerText({ timeout: timeoutMs })).trim()
            return { ok: true, result: { ok: true, url: contentUrl, title, text } }
          }
          const text = (await active.innerText('body')).trim().slice(0, MAX_TEXT)
          return { ok: true, result: { ok: true, url: contentUrl, title, text } }
        }

        case 'click': {
          const active = page ? await requirePage() : await ensurePage()
          if (!target) return { ok: false, error: 'click target is required' }
          const locator = toLocator(active, target)
          await locator.first().waitFor({ state: 'visible', timeout: timeoutMs })
          const count = await locator.count()
          if (count > 1) return { ok: false, error: `Element query matched ${count} elements` }
          await locator.click({ timeout: timeoutMs })
          currentUrl = active.url()
          update({ browser, context, page: active, currentUrl })
          return { ok: true, result: { ok: true } }
        }

        case 'type': {
          const active = page ? await requirePage() : await ensurePage()
          if (!target) return { ok: false, error: 'type target is required' }
          const locator = toLocator(active, target)
          await locator.first().waitFor({ state: 'visible', timeout: timeoutMs })
          const count = await locator.count()
          if (count > 1) return { ok: false, error: `Element query matched ${count} elements` }
          let filled = false
          try {
            await locator.fill(value, { timeout: timeoutMs })
            filled = true
            if (/search/i.test(`${target} ${value}`)) {
              await locator.press('Enter', { timeout: timeoutMs }).catch(() => undefined)
            }
          } catch {
            filled = false
          }
          if (!filled) {
            await locator.selectOption(value, { timeout: timeoutMs })
          }
          currentUrl = active.url()
          update({ browser, context, page: active, currentUrl })
          return { ok: true, result: { ok: true } }
        }

        case 'wait': {
          const duration = target.match(/^(\d+)\s*(ms|s)$/i)
          if (duration) {
            const amount = Number(duration[1])
            const ms = duration[2].toLowerCase() === 's' ? amount * 1000 : amount
            await new Promise((resolve) => setTimeout(resolve, Math.min(ms, 20_000)))
            return { ok: true, result: { ok: true } }
          }
          const active = page ? await requirePage() : await ensurePage()
          const lower = target.toLowerCase()
          if (lower === 'load' || lower === 'domcontentloaded' || lower === 'networkidle') {
            await active.waitForLoadState(lower, { timeout: timeoutMs })
          } else if (target) {
            const locator = toLocator(active, target).first()
            await locator.waitFor({ state: 'visible', timeout: timeoutMs })
          } else {
            await active.waitForLoadState('load', { timeout: timeoutMs })
          }
          return { ok: true, result: { ok: true } }
        }

        case 'screenshot': {
          const shotPage = page ? page : await ensurePage()
          let shot: unknown
          try {
            shot = await shotPage.screenshot({})
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            return { ok: false, error: message }
          }
          const bytes =
            shot instanceof ArrayBuffer
              ? new Uint8Array(shot)
              : shot instanceof Uint8Array
                ? shot
                : null
          if (!bytes) {
            return { ok: false, error: 'Screenshot capture returned no data' }
          }
          let binary = ''
          for (const byte of bytes) binary += String.fromCharCode(byte)
          const base64 = btoa(binary)
          const fileName = (target && target.trim().length > 0 ? target.trim() : `screenshot-${Date.now()}.png`)
            .replace(/[^a-zA-Z0-9._-]/g, '_')
          const finalName = fileName.toLowerCase().endsWith('.png') ? fileName : `${fileName}.png`
          const artifact = this.createArtifactRecord(
            task.id,
            task.ownerId,
            finalName,
            'image/png',
            base64,
            'screenshot'
          )
          const artifactId = artifact.id
          const previewUrl = `/api/tasks/${encodeURIComponent(task.id)}/artifacts/${encodeURIComponent(artifactId)}/preview`
          const downloadUrl = `/api/tasks/${encodeURIComponent(task.id)}/artifacts/${encodeURIComponent(artifactId)}/download`
          return {
            ok: true,
            result: {
              ok: true,
              screenshotArtifactId: artifactId,
              screenshotUrl: previewUrl,
              artifactId,
              previewUrl,
              downloadUrl
            }
          }
        }

        default:
          return { ok: false, error: `Unsupported task action: ${action || 'unknown'}` }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false, error: message }
    }
  }
}
