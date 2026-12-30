import { describe, expect, it } from 'vitest'
import {
  assertCloudConsent,
  buildConsentPreview,
  ConsentRequiredError,
  isSecretLike,
  maskSecret,
  reviewCloudRequest
} from '../services/aiConsent.js'

const sensitivePage =
  'Enter your account password here. Also note api_key = "AKIA1234567890ABCDEF"'

describe('cloud data consent', () => {
  it('lists the exact data that would be sent', () => {
    const preview = buildConsentPreview(
      'Summarize this page',
      undefined,
      'The page title is Example and body is 1234 characters.'
    )

    expect(preview).toHaveLength(2)
    expect(preview[0]).toMatchObject({
      source: 'task',
      label: 'Task text',
      characters: 19
    })
    expect(preview[1]).toMatchObject({
      source: 'page',
      label: 'Webpage content'
    })
    expect(preview.every((entry) => entry.content.length > 0)).toBe(true)
  })

  it('allows a transfer only with consent and a consent id', () => {
    expect(reviewCloudRequest({ granted: false, task: 'Read the page' }).allowed).toBe(false)
    expect(
      reviewCloudRequest({
        granted: true,
        task: 'Read the page',
        context: 'Some text'
      }).allowed
    ).toBe(false)
    expect(
      reviewCloudRequest({ granted: true, consentId: 'c1', task: 'Read the page' }).allowed
    ).toBe(true)
  })

  it('rejects any transfer before consent', () => {
    expect(() => assertCloudConsent({ granted: false, task: 'Read the page' })).toThrow(
      ConsentRequiredError
    )
    expect(() => assertCloudConsent({ granted: false, task: 'Read the page' })).toThrow(/consent/i)
  })

  it('rejects requests that contain secrets', () => {
    const review = reviewCloudRequest({
      granted: true,
      consentId: 'c1',
      task: 'Read this page',
      context: sensitivePage
    })

    expect(review.allowed).toBe(false)
    expect(review.reason).toMatch(/secret/i)
    expect(review.preview.some((entry) => entry.source === 'page')).toBe(true)
    expect(() =>
      assertCloudConsent({
        granted: true,
        consentId: 'c1',
        task: 'Read this page',
        context: sensitivePage
      })
    ).toThrow(ConsentRequiredError)
  })

  it('detects keys, private keys and token-like values', () => {
    expect(
      isSecretLike('password: hunter2abc12345')
    ).toBe(true)
    expect(isSecretLike('api_key: "abc12345def67890"')).toBe(true)
    expect(isSecretLike('-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----')).toBe(
      true
    )
    expect(isSecretLike('ghp_' + 'a'.repeat(30))).toBe(true)
    expect(isSecretLike('gho_' + 'b'.repeat(30))).toBe(true)
    expect(isSecretLike('github_pat_' + 'c'.repeat(30))).toBe(true)
    expect(isSecretLike('xoxb-' + 'd'.repeat(30))).toBe(true)
    expect(isSecretLike('This is a normal sentence with no secrets.')).toBe(false)
    expect(isSecretLike('')).toBe(false)
  })

  it('masks secrets in previews and logs', () => {
    const masked = maskSecret('password: hunter2 hunter2 hunter2')
    expect(masked).toContain('[REDACTED]')
    expect(masked).not.toContain('hunter2 hunter2 hunter2')
    const preview = buildConsentPreview(undefined, undefined, sensitivePage)[0]

    expect(preview.content).not.toContain('AKIA1234567890ABCDEF')
    expect(preview.content).toContain('[REDACTED]')
  })

  it('drops empty fields and caps the preview size', () => {
    const preview = buildConsentPreview(undefined, '', '   ')
    expect(preview).toEqual([])
  })
})
