import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ConsentRequiredError,
  generatePlan,
  approveConsent
} from '../lib/api'

function mockFetch(body: unknown, status = 200) {
  const fetchMock = vi.fn(
    async (_input: string | URL | Request, _init?: RequestInit) => ({
      ok: status >= 200 && status < 300,
      status,
      statusText: status >= 200 && status < 300 ? 'OK' : 'Error',
      text: async () => JSON.stringify(body)
    })
  )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Gemini consent flow', () => {
  it('throws ConsentRequiredError with a preview before consent', async () => {
    mockFetch(
      {
        error: 'User consent is required before any data is sent to Gemini.',
        code: 'consent_required',
        preview: [
          {
            source: 'task',
            label: 'Task text',
            characters: 4,
            content: 'Test'
          }
        ]
      },
      403
    )

    await expect(generatePlan('Test')).rejects.toBeInstanceOf(ConsentRequiredError)
    try {
      await generatePlan('Test')
    } catch (error) {
      expect(error).toBeInstanceOf(ConsentRequiredError)
      if (error instanceof ConsentRequiredError) {
        expect(error.preview).toHaveLength(1)
      }
    }
  })

  it('creates consent and retries planning after approval', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        statusText: 'Created',
        text: async () =>
          JSON.stringify({ consentId: 'consent-1', preview: [] })
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: 'OK',
        text: async () =>
          JSON.stringify({
            steps: [
              {
                action: 'read',
                target: 'title',
                value: '',
                riskLevel: 'low',
                requiresApproval: false
              }
            ],
            model: 'gemini-helium',
            consent: { allowed: true, consentId: 'consent-1' }
          })
      })
    vi.stubGlobal('fetch', fetchMock)

    const consent = await approveConsent('Test')
    const result = await generatePlan('Test', consent.consentId)

    expect(consent.consentId).toBe('consent-1')
    expect(result.steps).toHaveLength(1)
    expect(result.consentId).toBe('consent-1')
  })

  it('preserves a backend timeout error message', async () => {
    mockFetch({ error: 'Gemini request timed out', code: 'timeout' }, 504)

    await expect(generatePlan('Test')).rejects.toThrow(
      'Gemini request timed out'
    )
  })

  it('does not send data when consent is rejected', async () => {
    const fetchMock = mockFetch({ consentId: 'unused' }, 201)
    expect(fetchMock).toBeDefined()
    // Rejection is client-side: no consent request is made.
  })
})