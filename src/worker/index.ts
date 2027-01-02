export interface WorkerEnv {
  BROWSER?: unknown
  AUTH_TOKEN?: string
  ALLOWED_ORIGINS?: string
  FRONTEND_URL?: string
  GEMINI_API_KEY?: string
  GEMINI_MODEL?: string
  GEMINI_TIMEOUT_MS?: string
  TASK_HUB?: {
    idFromName(name: string): unknown
    get(id: unknown): { fetch(request: Request): Promise<Response> }
  }
}

export { TaskHub } from './taskHub.js'

import {
  generateTaskPlan
} from '../server/services/taskPlanner.js'
import {
  reviewCloudRequest,
  ConsentRequiredError
} from '../server/services/aiConsent.js'
import {
  TaskPlanValidationError
} from '../server/services/taskPlanValidator.js'
import { GeminiProviderError } from '../server/services/geminiProvider.js'

type PlanBody = {
  task?: unknown
  prompt?: unknown
  context?: unknown
  pageContent?: unknown
  consent?: { granted?: unknown; consentId?: unknown }
  consentId?: unknown
}

export function __resetPlanConsentsForTests(): void {
  // Stateless signed consents do not require reset.
}

function getPlanConsentSecret(env: WorkerEnv): string {
  const tokens = getAllowedAuthTokens(env)
  if (tokens.length > 0) {
    return tokens[0]
  }
  return 'browsermind-plan-consent-fallback'
}

function base64UrlEncode(value: string): string {
  return btoa(value).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function base64UrlDecode(value: string): string {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/')
  const padLength = (4 - (padded.length % 4)) % 4
  return atob(padded + '='.repeat(padLength))
}

async function signPlanConsent(payload: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload))
  return [...new Uint8Array(signature)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

async function createPlanConsent(
  env: WorkerEnv,
  ownerId: string,
  task: string
): Promise<string> {
  const payload = JSON.stringify({
    ownerId,
    task,
    granted: true,
    createdAt: Date.now(),
    exp: Date.now() + 10 * 60 * 1000
  })
  const encoded = base64UrlEncode(payload)
  const signature = await signPlanConsent(encoded, getPlanConsentSecret(env))
  return `${encoded}.${signature}`
}

async function findPlanConsent(
  env: WorkerEnv,
  ownerId: string,
  id: string,
  task: string
): Promise<{ id: string; granted: boolean; task: string; createdAt: number; ownerId: string } | null> {
  const parts = id.split('.')
  if (parts.length !== 2) {
    return null
  }
  const [encoded, signature] = parts
  const expected = await signPlanConsent(encoded, getPlanConsentSecret(env))
  if (signature !== expected) {
    return null
  }
  let payload: { ownerId?: string; task?: string; granted?: boolean; createdAt?: number; exp?: number }
  try {
    payload = JSON.parse(base64UrlDecode(encoded))
  } catch {
    return null
  }
  if (payload.ownerId !== ownerId || payload.task !== task || payload.granted !== true) {
    return null
  }
  if (typeof payload.exp === 'number' && payload.exp < Date.now()) {
    return null
  }
  return {
    id,
    granted: true,
    task,
    createdAt: typeof payload.createdAt === 'number' ? payload.createdAt : Date.now(),
    ownerId
  }
}


function validatePlanBody(body: unknown): {
  ok: true
  task: string
  context?: string
  consent?: PlanBody['consent']
  consentId?: string
} | { ok: false; message: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, message: 'Request body must be a JSON object' }
  }

  const record = body as PlanBody
  const task = record.task ?? record.prompt
  if (typeof task !== 'string' || task.trim().length === 0) {
    return { ok: false, message: 'task must be a non-empty string' }
  }
  if (task.length > 10_000) {
    return { ok: false, message: 'task must be at most 10000 characters' }
  }

  const context = record.context ?? record.pageContent
  if (context !== undefined && typeof context !== 'string') {
    return { ok: false, message: 'context must be a string' }
  }

  if (record.consent !== undefined && (typeof record.consent !== 'object' || Array.isArray(record.consent))) {
    return { ok: false, message: 'consent must be an object' }
  }
  if (record.consentId !== undefined && typeof record.consentId !== 'string') {
    return { ok: false, message: 'consentId must be a string' }
  }

  const consentId =
    typeof record.consent?.consentId === 'string'
      ? record.consent.consentId
      : typeof record.consentId === 'string'
        ? record.consentId
        : undefined

  return {
    ok: true,
    task,
    context,
    consent: record.consent,
    consentId
  }
}

function getPlanSuffix(pathname: string): string | null {
  for (const prefix of ['/api/plan', '/api/ai/plan']) {
    if (pathname === prefix) {
      return ''
    }
    if (pathname.startsWith(`${prefix}/`)) {
      return pathname.slice(prefix.length)
    }
  }
  return null
}

async function resolvePlanConsent(
  env: WorkerEnv,
  task: string,
  context: string | undefined,
  consentId: string | undefined,
  ownerId: string
): Promise<{ consentId: string; [key: string]: unknown }> {
  if (!consentId) {
    const pending = reviewCloudRequest({ granted: false, task, context })
    throw new ConsentRequiredError(
      pending.reason ?? 'Consent required',
      pending
    )
  }

  const stored = consentId
    ? await findPlanConsent(env, ownerId, consentId, task)
    : null
  if (!stored || !stored.granted || stored.task !== task) {
    const pending = reviewCloudRequest({ granted: false, task, context })
    throw new ConsentRequiredError(
      'Consent is missing or does not match this task',
      pending
    )
  }

  const review = reviewCloudRequest({
    granted: true,
    consentId,
    task,
    context
  })
  if (!review.allowed) {
    throw new ConsentRequiredError(review.reason ?? 'Consent invalid', review)
  }
  return { ...review, consentId }
}

async function handlePlanRequest(
  request: Request,
  env: WorkerEnv,
  origin: string | null,
  ownerId: string
): Promise<Response> {
  for (const key of ['GEMINI_API_KEY', 'GEMINI_MODEL', 'GEMINI_TIMEOUT_MS']) {
    const value = (env as Record<string, unknown>)[key]
    if (typeof value === 'string' && value.trim().length > 0) {
      process.env[key] = value
    }
  }


  const url = new URL(request.url)
  const suffix = getPlanSuffix(url.pathname)
  if (suffix === null) {
    return jsonResponse({ error: 'Not found' }, 404, origin)
  }

  const method = request.method.toUpperCase()
  if (method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405, origin)
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return jsonResponse({ error: 'Request body must be a JSON object' }, 400, origin)
  }

  const validated = validatePlanBody(body)
  if (!validated.ok) {
    return jsonResponse({ error: validated.message }, 400, origin)
  }

  const task = validated.task
  const context = validated.context

  if (suffix === '/consent/preview') {
    const review = reviewCloudRequest({ granted: false, task, context })
    return jsonResponse(
      {
        allowed: false,
        code: 'consent_required',
        reason: review.reason,
        preview: review.preview
      },
      200,
      origin
    )
  }

  if (suffix === '/consent') {
    const consent = await createPlanConsent(env, ownerId, task)
    const review = reviewCloudRequest({
      granted: true,
      consentId: consent,
      task,
      context
    })
    if (!review.allowed) {
      return jsonResponse(
        {
          error: review.reason ?? 'Request contains a secret',
          code: 'secret_in_request',
          preview: review.preview
        },
        403,
        origin
      )
    }
    return jsonResponse(
      {
        consentId: consent,
        granted: true,
        preview: review.preview
      },
      201,
      origin
    )
  }

  if (suffix !== '' && suffix !== '/') {
    return jsonResponse({ error: 'Not found' }, 404, origin)
  }

  try {
    const review = await resolvePlanConsent(env, task, context, validated.consentId, ownerId)
    const result = await generateTaskPlan(task, context, {
      granted: true,
      consentId: review.consentId as string
    })
    return jsonResponse(
      {
        steps: result.plan.steps,
        plan: result.plan,
        model: result.model,
        consent: { allowed: true, consentId: review.consentId }
      },
      200,
      origin
    )
  } catch (error) {
    if (error instanceof ConsentRequiredError) {
      return jsonResponse(
        {
          error: error.message,
          code: 'consent_required',
          preview: error.review.preview
        },
        403,
        origin
      )
    }
    if (error instanceof GeminiProviderError) {
      return jsonResponse(
        { error: error.message, code: error.code },
        error.statusCode,
        origin
      )
    }
    if (error instanceof TaskPlanValidationError) {
      return jsonResponse(
        { error: error.message, code: 'invalid_task_plan' },
        502,
        origin
      )
    }
    return jsonResponse({ error: 'Internal server error' }, 500, origin)
  }
}

const STREAM_PATH = /^\/api\/tasks\/[^/]+\/stream$/

const DEV_ORIGINS = [
  'http://127.0.0.1:3000',
  'http://localhost:3000',
  'http://127.0.0.1:5173',
  'http://localhost:5173'
]

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const CORS_ALLOW_HEADERS =
  'Content-Type, Authorization, X-Auth-Token, X-API-Token, X-BrowserMind-Token'
const CORS_ALLOW_METHODS = 'GET, POST, PUT, PATCH, DELETE, OPTIONS'
const SIMPLE_CONTENT_TYPES = new Set(['text/plain', 'application/json'])

function parseList(value: string | undefined): string[] {
  if (!value) {
    return []
  }
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
}

export function getAllowedOrigins(env: WorkerEnv = {}): Set<string> {
  const origins = new Set<string>(DEV_ORIGINS)
  for (const origin of parseList(env.ALLOWED_ORIGINS)) {
    origins.add(origin)
  }
  if (env.FRONTEND_URL?.trim()) {
    origins.add(env.FRONTEND_URL.trim())
  }
  return origins
}

function withCors(response: Response, origin: string | null): Response {
  if (!origin) {
    return response
  }
  const headers = new Headers(response.headers)
  headers.set('Access-Control-Allow-Origin', origin)
  headers.set('Access-Control-Allow-Credentials', 'true')
  headers.set('Access-Control-Allow-Headers', CORS_ALLOW_HEADERS)
  headers.set('Vary', 'Origin')
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  })
}

function jsonResponse(
  payload: unknown,
  status: number,
  origin: string | null
): Response {
  const response = new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8'
    }
  })
  return withCors(response, origin)
}

function invalidOriginResponse(): Response {
  return jsonResponse({ error: 'Invalid Origin header' }, 403, null)
}

function getAllowedAuthTokens(env: WorkerEnv = {}): string[] {
  return parseList(env.AUTH_TOKEN)
}

function extractAuthToken(request: Request): string | undefined {
  const authorization = request.headers.get('authorization')
  if (authorization) {
    if (authorization.toLowerCase().startsWith('bearer ')) {
      return authorization.slice(7).trim()
    }
    return authorization.trim()
  }

  return (
    request.headers.get('x-auth-token') ??
    request.headers.get('x-api-token') ??
    request.headers.get('x-browsermind-token')
  )?.trim()
}

function isAuthExempt(pathname: string): boolean {
  return (
    pathname === '/health' ||
    pathname === '/api/health' ||
    pathname.startsWith('/api/auth/') ||
    STREAM_PATH.test(pathname)
  )
}

async function ownerIdForToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

async function forwardToTaskHub(
  request: Request,
  env: WorkerEnv,
  ownerId: string | null
): Promise<Response> {
  if (!env.TASK_HUB) {
    return jsonResponse({ error: 'Task storage is not configured' }, 503, null)
  }
  const url = new URL(request.url)
  const headers = new Headers(request.headers)
  if (ownerId) {
    headers.set('x-browsermind-owner', ownerId)
  }
  const method = request.method.toUpperCase()
  const hasBody = method !== 'GET' && method !== 'HEAD'
  const forwarded = new Request(`https://task-hub.internal${url.pathname}${url.search}`, {
    method,
    headers,
    body: hasBody ? request.body : undefined
  })
  const id = env.TASK_HUB.idFromName('global')
  return env.TASK_HUB.get(id).fetch(forwarded)
}

function checkOrigin(
  request: Request,
  allowedOrigins: Set<string>
): { origin: string | null; error?: Response } {
  const origin = request.headers.get('origin')

  if (origin !== null && (origin === 'null' || !allowedOrigins.has(origin))) {
    return { origin: null, error: invalidOriginResponse() }
  }

  if (STATE_CHANGING_METHODS.has(request.method.toUpperCase())) {
    if (!origin || !allowedOrigins.has(origin)) {
      return { origin: null, error: invalidOriginResponse() }
    }
  }

  return { origin }
}

export async function handleRequest(
  request: Request,
  env: WorkerEnv = {}
): Promise<Response> {
  const url = new URL(request.url)
  const pathname = url.pathname
  const method = request.method.toUpperCase()
  const allowedOrigins = getAllowedOrigins(env)
  const checked = checkOrigin(request, allowedOrigins)

  if (checked.error) {
    return checked.error
  }

  const origin = checked.origin

  const rawContentType = request.headers.get('content-type') ?? 'text/plain'
  const normalizedContentType = rawContentType.split(';')[0].trim().toLowerCase()
  if (method !== 'OPTIONS' && !SIMPLE_CONTENT_TYPES.has(normalizedContentType)) {
    return jsonResponse({ error: 'Unsupported Content-Type' }, 415, origin)
  }

  if (method === 'OPTIONS') {
    if (!origin) {
      return invalidOriginResponse()
    }
    const headers = new Headers()
    headers.set('Access-Control-Allow-Origin', origin)
    headers.set('Access-Control-Allow-Credentials', 'true')
    headers.set('Access-Control-Allow-Headers', CORS_ALLOW_HEADERS)
    headers.set('Access-Control-Allow-Methods', CORS_ALLOW_METHODS)
    headers.set('Vary', 'Origin')
    return new Response(null, { status: 204, headers })
  }

  let ownerId: string | null = null
  if (!isAuthExempt(pathname)) {
    const allowedTokens = getAllowedAuthTokens(env)
    if (allowedTokens.length === 0) {
      return jsonResponse(
        { error: 'Invalid or missing auth token' },
        401,
        origin
      )
    }
    const presented = extractAuthToken(request)
    if (!presented || !allowedTokens.includes(presented)) {
      return jsonResponse(
        { error: 'Invalid or missing auth token' },
        401,
        origin
      )
    }
    ownerId = await ownerIdForToken(presented)
  }

  if (method === 'GET' && (pathname === '/health' || pathname === '/api/health')) {
    return jsonResponse(
      { status: 'ok', service: 'browsermind-backend' },
      200,
      origin
    )
  }

  const planSuffix = getPlanSuffix(pathname)
  if (planSuffix !== null) {
    return handlePlanRequest(request, env, origin, ownerId ?? 'anonymous')
  }

  if (
    pathname === '/api/tasks' ||
    pathname.startsWith('/api/tasks/') ||
    pathname === '/api/artifacts' ||
    pathname.startsWith('/api/artifacts/')
  ) {
    const stream = method === 'GET' && STREAM_PATH.test(pathname)
    const response = await forwardToTaskHub(
      request,
      env,
      stream ? null : ownerId ?? 'anonymous'
    )
    return stream ? response : withCors(response, origin)
  }

  return jsonResponse({ error: 'Not found' }, 404, origin)
}

export default {
  fetch(request: Request, env: WorkerEnv = {}): Promise<Response> {
    return handleRequest(request, env)
  }
}
