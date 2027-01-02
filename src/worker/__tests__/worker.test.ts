import { beforeEach, describe, expect, it, vi } from 'vitest'

import worker, { __resetPlanConsentsForTests } from '../index.js'

process.env.BROWSERMIND_TEST_MODE = '1'

const fetchMock = vi.fn()

function geminiResponse(text: string): Response {
  return new Response(
    JSON.stringify({
      candidates: [{ content: { parts: [{ text }] } }]
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  )
}

vi.stubGlobal('fetch', fetchMock)

async function call(
  path: string,
  options: {
    method?: string
    headers?: Record<string, string>
    body?: string
    env?: Record<string, string>
  } = {}
): Promise<Response> {
  const request = new Request(`https://worker.example${path}`, {
    method: options.method ?? 'GET',
    headers: options.headers,
    body: options.body
  })
  return worker.fetch(request, options.env ?? {})
}

const authHeaders = {
  Origin: 'http://localhost:5173',
  'Content-Type': 'application/json',
  Authorization: 'Bearer secret-token'
}

const baseHeaders = {
  Origin: 'http://localhost:5173',
  'Content-Type': 'application/json'
}

const validPlan = {
  steps: [
    {
      action: 'navigate',
      target: 'https://example.com',
      value: '',
      riskLevel: 'low',
      requiresApproval: false
    },
    {
      action: 'read',
      target: 'title',
      value: '',
      riskLevel: 'low',
      requiresApproval: false
    }
  ]
}

describe('Cloudflare Worker Gemini planning slice', () => {
  beforeEach(() => {
    process.env.GEMINI_API_KEY = 'test-key'
    process.env.GEMINI_MODEL = 'gemini-helium'
    process.env.GEMINI_TIMEOUT_MS = '10'
    fetchMock.mockReset()
    __resetPlanConsentsForTests()
  })

  it('returns a validated plan after consent on /api/plan', async () => {
    fetchMock.mockResolvedValue(geminiResponse(JSON.stringify(validPlan)))

    const response = await call('/api/plan/consent', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ task: 'Open example.com' }),
      env: { AUTH_TOKEN: 'secret-token' }
    })

    expect(response.status).toBe(201)
    const consent = await response.json()
    expect(typeof consent.consentId).toBe('string')

    const planned = await call('/api/plan', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        task: 'Open example.com',
        consentId: consent.consentId
      }),
      env: { AUTH_TOKEN: 'secret-token' }
    })

    expect(planned.status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(await planned.json()).toMatchObject({
      steps: validPlan.steps,
      model: expect.any(String),
      consent: { allowed: true }
    })
  })

  it('rejects a plan without consent before calling Gemini', async () => {
    const response = await call('/api/plan', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ task: 'Open example.com' }),
      env: { AUTH_TOKEN: 'secret-token' }
    })

    expect(response.status).toBe(403)
    expect((await response.json()).code).toBe('consent_required')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects an invalid plan after consent', async () => {
    fetchMock.mockResolvedValue(geminiResponse('not json'))

    const consented = await call('/api/plan/consent', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ task: 'Do something' }),
      env: { AUTH_TOKEN: 'secret-token' }
    })
    expect(consented.status).toBe(201)
    const consent = await consented.json()

    const response = await call('/api/plan', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ task: 'Do something', consentId: consent.consentId }),
      env: { AUTH_TOKEN: 'secret-token' }
    })

    expect(response.status).toBe(502)
    expect((await response.json()).code).toBe('invalid_task_plan')
  })

  it('rejects a plan that contains a secret', async () => {
    const response = await call('/api/plan/consent', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ task: 'Open page api_key = "AKIA1234567890ABCDEF"' }),
      env: { AUTH_TOKEN: 'secret-token' }
    })

    expect(response.status).toBe(403)
    expect((await response.json()).code).toBe('secret_in_request')
  })

  it('requires the auth token for planning', async () => {
    const response = await call('/api/plan', {
      method: 'POST',
      headers: baseHeaders,
      body: JSON.stringify({ task: 'Do something' })
    })

    expect(response.status).toBe(401)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects an unknown plan path', async () => {
    const response = await call('/api/plan/not-a-known-route', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ task: 'Do something' }),
      env: { AUTH_TOKEN: 'secret-token' }
    })

    expect(response.status).toBe(404)
  })

  it('rejects an invalid origin for planning', async () => {
    const response = await call('/api/plan', {
      method: 'POST',
      headers: { Origin: 'http://evil.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ task: 'Do something' }),
      env: { AUTH_TOKEN: 'secret-token' }
    })

    expect(response.status).toBe(403)
    expect((await response.json()).error).toBe('Invalid Origin header')
  })
})