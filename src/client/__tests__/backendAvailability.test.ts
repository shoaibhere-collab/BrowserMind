import { afterEach, describe, expect, it, vi } from 'vitest'
import { generatePlan, getTask } from '../lib/api'

function mockFetchText(text: string, status = 404) {
  const fetchMock = vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 404 ? 'Not Found' : 'Error',
    text: async () => text
  }))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function mockFetchJson(body: unknown, status = 400) {
  const fetchMock = vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    statusText: 'Error',
    text: async () => JSON.stringify(body)
  }))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('backend availability', () => {
  it('reports a backend-unavailable message for a 404 HTML response', async () => {
    mockFetchText('<!DOCTYPE html><html><body>404</body></html>', 404)
    await expect(generatePlan('Test')).rejects.toThrow(
      'Backend unavailable. Check the API URL and network connection.'
    )
  })

  it('reports a backend-unavailable message for network failures', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    await expect(generatePlan('Test')).rejects.toThrow(
      'Backend unavailable. Check the API URL and network connection.'
    )
  })

  it('preserves normal backend error details', async () => {
    mockFetchJson({ error: 'Bad request' }, 400)
    await expect(generatePlan('Test')).rejects.toThrow('Bad request')
  })

  it('reports a backend-unavailable message for unavailable task endpoints', async () => {
    mockFetchText('<!DOCTYPE html><html><body>404</body></html>', 404)
    await expect(getTask('task-1')).rejects.toThrow(
      'Backend unavailable. Check the API URL and network connection.'
    )
  })
})
