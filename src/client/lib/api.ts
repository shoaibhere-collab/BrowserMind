export type TaskStatus =
  | 'idle'
  | 'running'
  | 'waiting_approval'
  | 'done'
  | 'failed'
  | 'cancelled'

export type RiskLevel = 'low' | 'medium' | 'high'

export type PendingApproval = {
  approvalId: string
  taskId: string
  stepIndex: number
  action: string
  target: string
  value: string
  riskLevel: RiskLevel
  requiresApproval: boolean
  requestedAt: number
}

export type ApprovalStepIdentity = {
  stepIndex: number
  action: string
  target: string
}

export type ApprovalDecisionResult = {
  taskId: string
  approvalId: string
  decision: 'approved' | 'rejected'
  step: PendingApproval
}

export type ArtifactRecord = {
  id: string
  taskId: string
  fileName: string
  mimeType: string
  size: number
  storageKey?: string
  provider?: string
  createdAt: number
  updatedAt?: number
  kind?: string
  downloadUrl?: string
  previewUrl?: string
  url?: string
}

export type TaskRecord = {
  taskId: string
  task: string
  status: TaskStatus
  currentStepIndex: number
  actionCount: number
  error: string | null
  pendingApproval: PendingApproval | null
  startedAt: number | null
  finishedAt: number | null
  results: unknown[]
  steps?: PlanStep[]
  artifacts?: ArtifactRecord[]
}

export type PlanStep = {
  action?: string
  target?: string
  value?: string
  riskLevel?: string
  risk?: string
  requiresApproval?: boolean
  [key: string]: unknown
}

export type ConsentPreviewEntry = {
  source: 'task' | 'prompt' | 'page'
  label: string
  characters: number
  content: string
}

export class ConsentRequiredError extends Error {
  constructor(
    message: string,
    readonly preview: ConsentPreviewEntry[] = []
  ) {
    super(message)
    this.name = 'ConsentRequiredError'
  }
}

export type PlanResult = {
  steps: PlanStep[]
  model?: string
  consentId?: string
}

export function getPlanStepRisk(step: PlanStep): RiskLevel {
  const raw = step.riskLevel ?? step.risk
  const normalized = typeof raw === 'string' ? raw.toLowerCase() : 'low'
  return normalized === 'high' || normalized === 'medium' ? normalized : 'low'
}

function toCanonicalPlanStep(step: PlanStep): Record<string, unknown> {
  return {
    action: typeof step.action === 'string' ? step.action : '',
    target: typeof step.target === 'string' ? step.target : '',
    value: typeof step.value === 'string' ? step.value : '',
    riskLevel: getPlanStepRisk(step),
    requiresApproval: step.requiresApproval === true
  }
}

export function getApiBaseUrl(): string {
  const value =
    import.meta.env.VITE_API_BASE_URL ??
    import.meta.env.VITE_API_URL ??
    import.meta.env.VITE_API_BASE ??
    import.meta.env.VITE_BACKEND_URL
  return typeof value === 'string' ? value.trim().replace(/\/+$/, '') : ''
}

export function apiUrl(path: string): string {
  const base = getApiBaseUrl()
  if (!base) {
    return path
  }
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  return `${base}${normalizedPath}`
}

function headers(extra?: HeadersInit): HeadersInit {
  return {
    'Content-Type': 'application/json',
    ...extra
  }
}

async function parseJson(response: Response): Promise<unknown> {
  const text = await response.text()
  if (!text) {
    return null
  }
  try {
    return JSON.parse(text) as unknown
  } catch {
    return text
  }
}

async function request(path: string, init?: RequestInit): Promise<unknown> {
  let response: Response
  try {
    response = await fetch(apiUrl(path), init)
  } catch {
    throw new Error('Backend unavailable. Check the API URL and network connection.')
  }
  const body = await parseJson(response)
  if (!response.ok) {
    const hasBackendError =
      typeof body === 'object' && body !== null && 'error' in body
    if (response.status === 404 && !hasBackendError) {
      throw new Error('Backend unavailable. Check the API URL and network connection.')
    }
    const message =
      hasBackendError
        ? String((body as { error: unknown }).error)
        : response.statusText || 'Backend unavailable. Check the API URL and network connection.'
    throw new Error(message)
  }
  return body
}

export async function generatePlan(task: string, consentId?: string): Promise<PlanResult> {
  const requestBody: Record<string, unknown> = { task }
  if (consentId) {
    requestBody.consentId = consentId
  }

  let response: Response
  try {
    response = await fetch(apiUrl('/api/plan'), {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify(requestBody)
    })
  } catch {
    throw new Error('Backend unavailable. Check the API URL and network connection.')
  }
  const body = await parseJson(response)

  if (!response.ok) {
    const hasBackendError =
      typeof body === 'object' && body !== null && 'error' in body
    if (response.status === 404 && !hasBackendError) {
      throw new Error('Backend unavailable. Check the API URL and network connection.')
    }
    if (
      response.status === 403 &&
      typeof body === 'object' &&
      body !== null &&
      (body as { code?: unknown }).code === 'consent_required'
    ) {
      const preview = (body as { preview?: unknown }).preview
      throw new ConsentRequiredError(
        typeof (body as { error?: unknown }).error === 'string'
          ? String((body as { error: string }).error)
          : 'User consent is required before any data is sent to Gemini.',
        Array.isArray(preview) ? (preview as ConsentPreviewEntry[]) : []
      )
    }

    const message =
      hasBackendError
        ? String((body as { error: unknown }).error)
        : response.statusText || 'Backend unavailable. Check the API URL and network connection.'
    throw new Error(message)
  }

  const record = body as { steps?: unknown; plan?: { steps?: unknown }; model?: string; consent?: { consentId?: string } }
  const rawSteps = Array.isArray(record.steps)
    ? (record.steps as PlanStep[])
    : Array.isArray(record.plan?.steps)
      ? (record.plan?.steps as PlanStep[])
      : []
  const steps = rawSteps.map((step) => ({
    ...step,
    riskLevel: getPlanStepRisk(step),
    requiresApproval: step.requiresApproval === true
  }))
  return {
    steps,
    model: record.model,
    consentId: record.consent?.consentId
  }
}

export async function createTask(task: string, steps: PlanStep[]): Promise<{ taskId: string; status: TaskStatus }> {
  const body = await request('/api/tasks', {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ task, steps: steps.map(toCanonicalPlanStep) })
  })
  const record = body as { taskId: string; status: TaskStatus }
  return { taskId: record.taskId, status: record.status }
}

export async function getTask(taskId: string): Promise<TaskRecord> {
  const body = await request(`/api/tasks/${taskId}`, {
    method: 'GET',
    headers: headers()
  })
  const record = body as {
    taskId: string
    task: string
    status: TaskStatus
    currentStepIndex: number
    actionCount: number
    error: string | null
    pendingApproval?: PendingApproval | null
    startedAt?: number | null
    finishedAt?: number | null
    results?: unknown
    steps?: unknown
    artifacts?: unknown
  }
  return {
    taskId: record.taskId,
    task: record.task,
    status: record.status,
    currentStepIndex: record.currentStepIndex,
    actionCount: record.actionCount,
    error: record.error,
    pendingApproval: record.pendingApproval ?? null,
    startedAt: typeof record.startedAt === 'number' ? record.startedAt : null,
    finishedAt: typeof record.finishedAt === 'number' ? record.finishedAt : null,
    results: Array.isArray(record.results) ? record.results : [],
    steps: Array.isArray(record.steps) ? (record.steps as PlanStep[]) : undefined,
    artifacts: Array.isArray(record.artifacts) ? (record.artifacts as ArtifactRecord[]) : undefined
  }
}

export async function runTask(taskId: string, steps?: PlanStep[]): Promise<TaskRecord> {
  const requestBody: Record<string, unknown> = {}
  if (Array.isArray(steps) && steps.length > 0) {
    requestBody.steps = steps.map(toCanonicalPlanStep)
  }
  const body = await request(`/api/tasks/${encodeURIComponent(taskId)}/run`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(requestBody)
  })
  const record = body as {
    taskId: string
    status: TaskStatus
    currentStepIndex?: number
    actionCount: number
    error: string | null
    pendingApproval?: PendingApproval | null
  }
  const task = await getTask(taskId)
  return {
    ...task,
    status: record.status,
    currentStepIndex: record.currentStepIndex ?? task.currentStepIndex,
    actionCount: record.actionCount,
    error: record.error,
    pendingApproval: record.pendingApproval ?? task.pendingApproval
  }
}

export async function approveTaskStep(
  taskId: string,
  approvalId: string,
  identity: ApprovalStepIdentity,
  value?: string
): Promise<ApprovalDecisionResult> {
  const body = await request(
    `/api/tasks/${encodeURIComponent(taskId)}/approvals/${encodeURIComponent(approvalId)}/approve`,
    {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify(value === undefined ? identity : { ...identity, value })
    }
  )
  return body as ApprovalDecisionResult
}

export async function rejectTaskStep(
  taskId: string,
  approvalId: string,
  identity: ApprovalStepIdentity
): Promise<ApprovalDecisionResult> {
  const body = await request(
    `/api/tasks/${encodeURIComponent(taskId)}/approvals/${encodeURIComponent(approvalId)}/reject`,
    {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify(identity)
    }
  )
  return body as ApprovalDecisionResult
}

export async function createTaskStreamTicket(taskId: string): Promise<{
  ticket: string
  taskId: string
  expiresAt: number
}> {
  const body = await request(
    `/api/tasks/${encodeURIComponent(taskId)}/ws-ticket`,
    {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({})
    }
  )
  const record = body as { ticket: string; taskId: string; expiresAt: number }
  return {
    ticket: record.ticket,
    taskId: record.taskId,
    expiresAt: record.expiresAt
  }
}

export async function cancelTask(taskId: string): Promise<TaskStatus> {
  const body = await request(`/api/tasks/${taskId}/cancel`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({})
  })
  const record = body as { status: TaskStatus }
  return record.status
}

export async function requestConsentPreview(
  task: string,
  context?: string
): Promise<{ preview: ConsentPreviewEntry[]; reason: string | null }> {
  const body = await request('/api/plan/consent/preview', {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ task, context })
  })
  const record = body as { preview?: unknown; reason?: unknown }
  return {
    preview: Array.isArray(record.preview)
      ? (record.preview as ConsentPreviewEntry[])
      : [],
    reason: typeof record.reason === 'string' ? record.reason : null
  }
}

export async function createConsent(
  task: string,
  context?: string
): Promise<{ consentId: string; preview: ConsentPreviewEntry[] }> {
  const body = await request('/api/plan/consent', {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ task, context })
  })
  const record = body as { consentId?: unknown; preview?: unknown }
  if (typeof record.consentId !== 'string' || record.consentId.length === 0) {
    throw new Error('Consent was not created.')
  }
  return {
    consentId: record.consentId,
    preview: Array.isArray(record.preview)
      ? (record.preview as ConsentPreviewEntry[])
      : []
  }
}

export const approveConsent = createConsent
export const getConsentPreview = requestConsentPreview

export async function checkHealth(): Promise<string> {
  const body = await request('/api/health', { method: 'GET', headers: headers() })
  const record = body as { status?: string }
  return record.status ?? 'unknown'
}
export async function listTaskArtifacts(taskId: string): Promise<ArtifactRecord[]> {
  const body = await request(`/api/tasks/${encodeURIComponent(taskId)}/artifacts`, {
    method: 'GET',
    headers: headers()
  })
  const record = body as { artifacts?: unknown }
  return Array.isArray(record.artifacts) ? (record.artifacts as ArtifactRecord[]) : []
}

export function taskArtifactDownloadUrl(taskId: string, artifactId: string): string {
  return apiUrl(`/api/tasks/${encodeURIComponent(taskId)}/artifacts/${encodeURIComponent(artifactId)}/download`)
}

export function taskArtifactPreviewUrl(taskId: string, artifactId: string): string {
  return apiUrl(`/api/tasks/${encodeURIComponent(taskId)}/artifacts/${encodeURIComponent(artifactId)}/preview`)
}

export async function getTaskArtifact(taskId: string, artifactId: string): Promise<ArtifactRecord> {
  const body = await request(
    `/api/tasks/${encodeURIComponent(taskId)}/artifacts/${encodeURIComponent(artifactId)}`,
    { method: 'GET', headers: headers() }
  )
  const record = body as { artifact?: unknown }
  return record.artifact as ArtifactRecord
}

export async function createTaskArtifact(
  taskId: string,
  input: { fileName: string; mimeType?: string; content?: string; base64?: string; kind?: string }
): Promise<ArtifactRecord> {
  const body = await request(`/api/tasks/${encodeURIComponent(taskId)}/artifacts`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({
      fileName: input.fileName,
      mimeType: input.mimeType,
      content: input.content,
      base64: input.base64,
      kind: input.kind
    })
  })
  const record = body as { artifact?: unknown }
  return record.artifact as ArtifactRecord
}

export async function deleteTaskArtifact(taskId: string, artifactId: string): Promise<boolean> {
  const body = await request(
    `/api/tasks/${encodeURIComponent(taskId)}/artifacts/${encodeURIComponent(artifactId)}`,
    { method: 'DELETE', headers: headers() }
  )
  const record = body as { deleted?: unknown }
  return record.deleted === true
}
