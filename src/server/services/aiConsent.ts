export type CloudDataConsent = {
  granted: boolean
  consentId: string
}

export const REQUIRED_CONSENT_FIELDS: ReadonlyArray<keyof CloudDataConsent> = [
  'granted',
  'consentId'
]

const SECRET_WORD = '(?:api[_-]?key|secret|passw(or)?d|token|credential|authorization)'

const SENSITIVE_PATTERNS: Array<{ name: string; pattern: RegExp }> = [
  {
    name: 'assignment secret',
    pattern: /(?:^|[\s;{},])\b(?:api[_-]?key|secret|passw(or)?d|token|credential|authorization)\b\s*[:=]\s*(?!REDACTED)[^\s"'&;,:]{8,}/i
  },
  {
    name: 'API key or credential pair',
    pattern: /\b(?:api[_-]?key|secret|passw(or)?d|token|credential|authorization)\b\s*[:=]\s*["'][^\s"']{6,}["']/i
  },
  {
    name: 'JSON secret field',
    pattern: new RegExp(
      `["'](?:api[_-]?key|secret|password|passwd|token|access[_-]?token|private[_-]?key)["']\s*:\s*['"][^'"]{6,}['"]`,
      'i'
    )
  },
  {
    name: 'private key block',
    pattern:
      /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/
  },
  {
    name: 'long token-like value',
    pattern: /\b(?:ghp|gho|github_pat|xox[baprs])[-_][A-Za-z0-9_-]{20,}\b/
  }
]

function truncate(value: string, maxLength = 500): string {
  return value.length > maxLength ? `${value.slice(0, maxLength)}...` : value
}

export type ConsentPreviewEntry = {
  source: 'task' | 'prompt' | 'page'
  label: string
  characters: number
  content: string
}

export type CloudConsentRequest = {
  granted: boolean
  consentId?: string
  task?: unknown
  prompt?: unknown
  context?: unknown
}

export type CloudConsentReview = {
  allowed: boolean
  reason: string | null
  preview: ConsentPreviewEntry[]
}

export function isSecretLike(text: string): boolean {
  return SENSITIVE_PATTERNS.some(({ pattern }) => pattern.test(text))
}

export function maskSecret(text: string): string {
  return text
    .replace(
      /(-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)[\s\S]*?(-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)/g,
      '$1[REDACTED PRIVATE KEY]$2'
    )
    .replace(
      /(\"?(?:api[_-]?key|secret|password|passwd|token|access[_-]?token|private[_-]?key)\"?\s*[:=]\s*)(\"[^\"]*\"|'[^']*'|[^\s,;}&]+)/gi,
      '$1[REDACTED]'
    )
    .replace(
      /(?:ghp|gho|github_pat|xox[baprs])[-_][A-Za-z0-9_-]{20,}/g,
      '[REDACTED_TOKEN]'
    )
}

export function buildConsentPreview(
  task: unknown,
  prompt: unknown,
  context: unknown
): ConsentPreviewEntry[] {
  const candidates: Array<{
    source: 'task' | 'prompt' | 'page'
    label: string
    value: string
  }> = []

  if (typeof task === 'string' && task.trim().length > 0) {
    candidates.push({ source: 'task', label: 'Task text', value: task })
  }
  if (typeof prompt === 'string' && prompt.trim().length > 0) {
    candidates.push({ source: 'prompt', label: 'Prompt text', value: prompt })
  }
  if (typeof context === 'string' && context.trim().length > 0) {
    candidates.push({ source: 'page', label: 'Webpage content', value: context })
  }

  return candidates.map((candidate) => ({
    source: candidate.source,
    label: candidate.label,
    characters: candidate.value.length,
    content: truncate(maskSecret(candidate.value))
  }))
}

export function reviewCloudRequest(request: CloudConsentRequest): CloudConsentReview {
  const preview = buildConsentPreview(
    request.task,
    request.prompt,
    request.context
  )

  if (request.granted !== true) {
    return {
      allowed: false,
      reason: 'User consent is required before any data is sent to Gemini',
      preview
    }
  }

  if (typeof request.consentId !== 'string' || request.consentId.trim().length === 0) {
    return {
      allowed: false,
      reason: 'A consent id is required before sending data to Gemini',
      preview
    }
  }

  for (const entry of preview) {
    if (isSecretLike(entry.content)) {
      return {
        allowed: false,
        reason: 'Request contains a secret and cannot be sent to Gemini',
        preview
      }
    }
  }

  return { allowed: true, reason: null, preview }
}

export class ConsentRequiredError extends Error {
  constructor(
    message: string,
    readonly review: CloudConsentReview
  ) {
    super(message)
    this.name = 'ConsentRequiredError'
  }
}

export function assertCloudConsent(request: CloudConsentRequest): CloudConsentReview {
  const review = reviewCloudRequest(request)
  if (!review.allowed) {
    throw new ConsentRequiredError(
      review.reason ?? 'Cloud consent required',
      review
    )
  }
  return review
}
