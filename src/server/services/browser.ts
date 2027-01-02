import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import dns from 'node:dns/promises'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright'
import {
  CloudflareBrowserRunPrototype,
  readCloudflareBrowserRunConfig
} from './cloudflareBrowserRun.js'

export type BrowserLaunchOptions = {
  headless?: boolean
  executablePath?: string
  args?: string[]
  timeoutMs?: number
}

export type BrowserNavigationOptions = {
  timeoutMs?: number
  waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' | 'commit'
}

export type ElementInteractionOptions = {
  timeoutMs?: number
}

export type WaitOptions = {
  timeoutMs?: number
  state?: 'attached' | 'detached' | 'visible' | 'hidden'
}

export type PageWaitState = 'load' | 'domcontentloaded' | 'networkidle'

export type ScreenshotOptions = {
  fileName?: string
  path?: string
  fullPage?: boolean
  timeoutMs?: number
  directory?: string
}

export type ScreenshotResult = {
  path: string
  buffer: Buffer
}

export type PageContent = {
  url: string
  title: string
  text: string
}

export type ElementQuery = {
  text?: string
  role?: string
  selector?: string
  label?: string
  placeholder?: string
  exact?: boolean
}

export const DEFAULT_NAVIGATION_TIMEOUT_MS = 30_000
export const DEFAULT_ACTION_TIMEOUT_MS = 10_000

function getDefaultNavigationTimeout(): number {
  const value = Number(process.env.BROWSER_NAVIGATION_TIMEOUT_MS)
  return Number.isFinite(value) && value > 0
    ? value
    : DEFAULT_NAVIGATION_TIMEOUT_MS
}

function getDefaultActionTimeout(): number {
  const value = Number(process.env.BROWSER_ACTION_TIMEOUT_MS)
  return Number.isFinite(value) && value > 0
    ? value
    : DEFAULT_ACTION_TIMEOUT_MS
}

function normalizeHost(host: string): string {
  const trimmed = host.trim().toLowerCase().replace(/^\[/, '').replace(/\]$/, '')
  return trimmed.replace(/\.$/, '')
}

function parseIpv4(host: string): number[] | null {
  const dotted = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (dotted) {
    const octets = dotted.slice(1).map(Number)
    if (octets.some((octet) => octet > 255)) {
      return null
    }
    return octets
  }

  const hex = host.match(/^0x([0-9a-f]{1,8})$/i)
  if (hex) {
    const value = Number.parseInt(hex[1], 16)
    if (!Number.isFinite(value)) {
      return null
    }
    return [
      (value >>> 24) & 255,
      (value >>> 16) & 255,
      (value >>> 8) & 255,
      value & 255
    ]
  }

  if (/^\d+$/.test(host)) {
    const value = Number(host)
    if (!Number.isSafeInteger(value) || value < 0 || value > 0xffffffff) {
      return null
    }
    return [
      (value >>> 24) & 255,
      (value >>> 16) & 255,
      (value >>> 8) & 255,
      value & 255
    ]
  }

  return null
}

function isPrivateIpv4(octets: number[]): boolean {
  const [a, b, c] = octets
  if (a === 0) {
    return true
  }
  if (a === 10) {
    return true
  }
  if (a === 127) {
    return true
  }
  if (a === 169 && b === 254) {
    return true
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return true
  }
  if (a === 192 && b === 168) {
    return true
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return true
  }
  if (a >= 224) {
    return true
  }
  return false
}

function isPrivateIpv6(host: string): boolean {
  const value = host.toLowerCase()
  if (value === '::1' || value === '::') {
    return true
  }
  if (value.startsWith('fc') || value.startsWith('fd')) {
    return true
  }
  if (value.startsWith('fe80')) {
    return true
  }
  if (value.startsWith('ff')) {
    return true
  }

  const dotted = value.match(/:(\d{1,3}(?:\.\d{1,3}){3})$/)
  if (dotted) {
    const octets = parseIpv4(dotted[1])
    if (octets && isPrivateIpv4(octets)) {
      return true
    }
  }

  return false
}

export function isBlockedHost(hostname: string): boolean {
  const host = normalizeHost(hostname)
  if (host.length === 0) {
    return true
  }

  if (
    process.env.BROWSERMIND_ALLOW_LOCALHOST === '1' &&
    (host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.startsWith('127.'))
  ) {
    return false
  }

  if (host === 'localhost' || host.endsWith('.localhost')) {
    return true
  }

  if (
    host === 'metadata' ||
    host === 'metadata.google.internal' ||
    host.includes('metadata') ||
    host === 'instance-data' ||
    host === '169.254.169.254'
  ) {
    return true
  }

  if (
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.lan') ||
    host.endsWith('.home') ||
    host.endsWith('.corp') ||
    host.endsWith('.intranet') ||
    host.endsWith('.svc') ||
    host.endsWith('.cluster.local')
  ) {
    return true
  }

  const ipVersion = net.isIP(host)
  if (ipVersion === 4) {
    const octets = parseIpv4(host)
    if (octets) {
      return isPrivateIpv4(octets)
    }
  }

  if (ipVersion === 6) {
    return isPrivateIpv6(host)
  }

  const octets = parseIpv4(host)
  if (octets) {
    return isPrivateIpv4(octets)
  }

  return false
}

export async function resolveAndValidateHost(hostname: string): Promise<void> {
  const host = normalizeHost(hostname)
  if (net.isIP(host) !== 0) {
    return
  }

  let addresses: Array<{ address: string }> = []
  try {
    addresses = await dns.lookup(host, { all: true, verbatim: true })
  } catch {
    return
  }

  for (const entry of addresses) {
    if (isBlockedHost(entry.address)) {
      throw new InvalidUrlError('URL host is not allowed')
    }
  }
}

export function validateNavigationUrl(rawUrl: string): URL {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new InvalidUrlError('URL is not valid')
  }

  const allowedProtocols =
    process.env.BROWSERMIND_TEST_MODE === '1'
      ? ['http:', 'https:', 'data:']
      : ['http:', 'https:']

  if (!allowedProtocols.includes(url.protocol)) {
    throw new InvalidUrlError('URL protocol is not allowed')
  }

  if (url.protocol === 'data:') {
    return url
  }

  if (
    process.env.BROWSERMIND_ALLOW_LOCALHOST !== '1' &&
    url.port.length > 0 &&
    url.port !== '80' &&
    url.port !== '443'
  ) {
    throw new InvalidUrlError('URL port is not allowed')
  }

  if (url.hostname.length === 0) {
    throw new InvalidUrlError('URL host is required')
  }

  if (url.username.length > 0 || url.password.length > 0) {
    throw new InvalidUrlError('URL credentials are not allowed')
  }

  if (isBlockedHost(url.hostname)) {
    throw new InvalidUrlError('URL host is not allowed')
  }

  return url
}

export async function validateResolvedNavigation(
  page: Page,
  response: any
): Promise<void> {
  const urls: string[] = []
  if (response) {
    let request: any = response.request()
    while (request) {
      urls.unshift(request.url())
      request = request.redirectedFrom()
    }
  }
  urls.push(page.url())

  for (const resolvedUrl of urls) {
    await validateNavigationTarget(resolvedUrl)
  }
}

export async function validateNavigationTarget(rawUrl: string): Promise<URL> {
  const url = validateNavigationUrl(rawUrl)
  if (url.protocol !== 'data:') {
    await resolveAndValidateHost(url.hostname)
  }
  return url
}

function isClosedBrowserError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /closed|disconnected|target page, context or browser has been closed/i.test(
    message
  )
}

function isTimeoutError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /timeout/i.test(message)
}

function getScreenshotDirectory(override?: string): string {
  const base =
    override ?? process.env.BROWSER_SCREENSHOT_DIR ?? path.resolve(process.cwd(), 'data', 'screenshots')
  return path.resolve(base)
}

function sanitizeScreenshotName(name: string): string {
  const base = path.basename(name).replace(/[^a-zA-Z0-9._-]/g, '_')
  const cleaned = base.replace(/^\.+/g, '')
  if (!cleaned) {
    return `screenshot-${Date.now()}.png`
  }
  return cleaned.toLowerCase().endsWith('.png') ? cleaned : `${cleaned}.png`
}

export class BrowserLaunchError extends Error {
  constructor(message: string, public readonly cause?: unknown) {
    super(message)
    this.name = 'BrowserLaunchError'
  }
}

export class BrowserClosedError extends Error {
  constructor(message = 'Browser is closed', public readonly cause?: unknown) {
    super(message)
    this.name = 'BrowserClosedError'
  }
}

export class InvalidUrlError extends Error {
  constructor(message = 'Invalid URL', public readonly cause?: unknown) {
    super(message)
    this.name = 'InvalidUrlError'
  }
}

export class BrowserNavigationError extends Error {
  constructor(message: string, public readonly cause?: unknown) {
    super(message)
    this.name = 'BrowserNavigationError'
  }
}

export class ElementNotFoundError extends Error {
  constructor(message = 'Element was not found', public readonly cause?: unknown) {
    super(message)
    this.name = 'ElementNotFoundError'
  }
}

export class AmbiguousElementError extends Error {
  constructor(message = 'Element query matched multiple elements', public readonly cause?: unknown) {
    super(message)
    this.name = 'AmbiguousElementError'
  }
}

export class ElementInteractionError extends Error {
  constructor(message: string, public readonly cause?: unknown) {
    super(message)
    this.name = 'ElementInteractionError'
  }
}

export class BrowserTimeoutError extends Error {
  constructor(message = 'Browser operation timed out', public readonly cause?: unknown) {
    super(message)
    this.name = 'BrowserTimeoutError'
  }
}

export class InvalidPathError extends Error {
  constructor(message = 'Invalid screenshot path', public readonly cause?: unknown) {
    super(message)
    this.name = 'InvalidPathError'
  }
}

export class BrowserScreenshotError extends Error {
  constructor(message: string, public readonly cause?: unknown) {
    super(message)
    this.name = 'BrowserScreenshotError'
  }
}

export type BrowserProvider = 'local' | 'cloudflare'

export type BrowserServiceOptions = {
  provider?: BrowserProvider
  cloudflarePrototype?: CloudflareBrowserRunPrototype
  env?: NodeJS.ProcessEnv
}

export class BrowserService {
  private browser: Browser | null = null
  readonly provider: BrowserProvider
  private readonly cloudflare: CloudflareBrowserRunPrototype
  private readonly env: NodeJS.ProcessEnv
  private cloudflareLaunched = false
  private context: BrowserContext | null = null
  private launchPromise: Promise<Browser> | null = null
  private contextPromise: Promise<BrowserContext> | null = null
  private contextPromiseBrowser: Browser | null = null
  lastLaunchArgs: string[] = []

  constructor(
    providerOrOptions?: BrowserProvider | BrowserServiceOptions,
    options?: { cloudflarePrototype?: CloudflareBrowserRunPrototype }
  ) {
    const resolvedOptions =
      typeof providerOrOptions === 'string'
        ? { provider: providerOrOptions, ...options }
        : { ...providerOrOptions, ...options }

    this.env = resolvedOptions.env ?? process.env
    const requestedProvider =
      resolvedOptions.provider ??
      (this.env.BROWSER_PROVIDER === 'cloudflare' ? 'cloudflare' : 'local')
    if (requestedProvider !== 'local' && requestedProvider !== 'cloudflare') {
      throw new BrowserLaunchError(`Unsupported browser provider: ${requestedProvider}`)
    }
    this.provider = requestedProvider
    this.cloudflare =
      resolvedOptions.cloudflarePrototype ?? new CloudflareBrowserRunPrototype()
  }

  async launch(options: BrowserLaunchOptions = {}): Promise<Browser> {
    if (this.provider === 'cloudflare') {
      if (this.cloudflareLaunched) {
        return this.browser ?? (null as unknown as Browser)
      }
      if (!this.cloudflare.isConfigured(this.env)) {
        throw new BrowserLaunchError(
          'Cloudflare Browser Run is not configured. Set CF_ACCOUNT_ID and CF_API_TOKEN.'
        )
      }
      this.cloudflareLaunched = true
      return this.browser ?? (null as unknown as Browser)
    }

    if (this.browser && !this.browser.isConnected()) {
      this.browser = null
      this.context = null
      this.contextPromise = null
      this.contextPromiseBrowser = null
    }

    if (this.context) {
      const contextBrowser = this.context.browser()
      if (!contextBrowser || !contextBrowser.isConnected()) {
        this.context = null
        this.contextPromise = null
        this.contextPromiseBrowser = null
      }
    }

    if (this.browser?.isConnected()) {
      return this.browser
    }

    if (this.launchPromise) {
      return this.launchPromise
    }

    const launchOptions = {
      headless: options.headless ?? false,
      executablePath: options.executablePath,
      args: options.args ?? [
        '--disable-dev-shm-usage',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        '--disable-sync',
        '--disable-background-networking'
      ],
      timeout: options.timeoutMs ?? 30_000
    }

    this.lastLaunchArgs = [...launchOptions.args]

    this.launchPromise = chromium
      .launch(launchOptions)
      .then((browser) => {
        this.browser = browser
        this.launchPromise = null
        browser.on('disconnected', () => {
          this.browser = null
          this.context = null
          this.contextPromise = null
          this.contextPromiseBrowser = null
          this.launchPromise = null
        })
        return browser
      })
      .catch((error) => {
        this.launchPromise = null
        throw new BrowserLaunchError('Failed to launch Chromium', error)
      })

    return this.launchPromise
  }

  private async createContext(browser: Browser): Promise<BrowserContext> {
    if (!this.contextPromise || this.contextPromiseBrowser !== browser) {
      this.contextPromiseBrowser = browser
      this.contextPromise = browser
        .newContext()
        .then(async (context) => {
          await context.route('**/*', async (route) => {
            try {
              await validateNavigationTarget(route.request().url())
            } catch {
              await route.abort()
              return
            }
            await route.continue()
          })
          this.context = context
          return context
        })
        .catch((error) => {
          this.context = null
          this.contextPromise = null
          this.contextPromiseBrowser = null
          throw error
        })
    }

    await this.contextPromise

    if (!this.context) {
      throw new BrowserClosedError('Browser is closed')
    }

    return this.context
  }

  private clearStaleContext(): void {
    if (this.context) {
      const contextBrowser = this.context.browser()
      if (!contextBrowser || !contextBrowser.isConnected()) {
        this.context = null
        this.contextPromise = null
        this.contextPromiseBrowser = null
      }
    }
  }

  async newPage(): Promise<Page> {
    if (this.provider === 'cloudflare') {
      await this.launch().catch(() => undefined)
      return this.cloudflare.newPage(this.env)
    }

    const browser = await this.launch()
    this.clearStaleContext()

    let context: BrowserContext
    try {
      context = await this.createContext(browser)
      return await context.newPage()
    } catch (error) {
      if (!isClosedBrowserError(error)) {
        throw error
      }

      this.context = null
      this.contextPromise = null
      this.contextPromiseBrowser = null

      if (this.browser && !this.browser.isConnected()) {
        this.browser = null
        this.launchPromise = null
      }

      const nextBrowser = await this.launch()
      this.clearStaleContext()
      context = await this.createContext(nextBrowser)
      return await context.newPage()
    }
  }

  async readPageTitle(url: string): Promise<string> {
    const validUrl = await validateNavigationTarget(url)
    const page = await this.newPage()
    try {
      page.setDefaultTimeout(getDefaultNavigationTimeout())
      page.setDefaultNavigationTimeout(getDefaultNavigationTimeout())
      const response = await page.goto(validUrl.href, { timeout: getDefaultNavigationTimeout() })
      await validateResolvedNavigation(page, response)
      return await page.title()
    } catch (error) {
      await page.close().catch(() => undefined)
      if (isClosedBrowserError(error)) {
        throw new BrowserClosedError('Browser is closed', error)
      }
      throw new BrowserNavigationError(`Failed to read title from ${url}`, error)
    } finally {
      await page.close().catch(() => undefined)
    }
  }

  async navigate(
    url: string,
    options: BrowserNavigationOptions = {}
  ): Promise<{ page: Page; url: string; title: string }> {
    const validUrl = await validateNavigationTarget(url)
    const timeoutMs = options.timeoutMs ?? getDefaultNavigationTimeout()
    const page = await this.newPage()

    try {
      page.setDefaultTimeout(timeoutMs)
      page.setDefaultNavigationTimeout(timeoutMs)
      const response = await page.goto(validUrl.href, {
        timeout: timeoutMs,
        waitUntil: options.waitUntil ?? 'domcontentloaded'
      })

      await validateResolvedNavigation(page, response)

      return {
        page,
        url: page.url(),
        title: await page.title()
      }
    } catch (error) {
      await page.close().catch(() => undefined)
      if (isClosedBrowserError(error)) {
        throw new BrowserClosedError('Browser is closed', error)
      }
      throw new BrowserNavigationError(
        `Failed to navigate to ${url}`,
        error
      )
    }
  }

  async readPage(
    page: Page,
    options: { maxTextLength?: number } = {}
  ): Promise<PageContent> {
    const maxTextLength = options.maxTextLength ?? 20_000
    const timeoutMs = getDefaultActionTimeout()

    try {
      page.setDefaultTimeout(timeoutMs)
      const title = await page.title()
      const text = await page.innerText('body')
      return {
        url: page.url(),
        title,
        text: text.trim().slice(0, maxTextLength)
      }
    } catch (error) {
      if (isClosedBrowserError(error)) {
        throw new BrowserClosedError('Browser is closed', error)
      }
      throw new BrowserNavigationError('Failed to read page', error)
    }
  }

  findElement(page: Page, query: ElementQuery) {
    if (query.selector) {
      return page.locator(query.selector)
    }

    if (query.role) {
      return page.getByRole(query.role as never, {
        name: query.text,
        exact: query.exact
      })
    }

    if (query.label) {
      return page.getByLabel(query.label, { exact: query.exact })
    }

    if (query.placeholder) {
      return page.getByPlaceholder(query.placeholder, { exact: query.exact })
    }

    if (query.text) {
      return page.getByText(query.text, { exact: query.exact })
    }

    throw new InvalidUrlError('Element query must include text, role, or selector')
  }

  private async resolveElement(
    page: Page,
    query: ElementQuery,
    timeoutMs: number
  ) {
    const locator = this.findElement(page, query)

    try {
      await locator.first().waitFor({ state: 'visible', timeout: timeoutMs })
    } catch (error) {
      if (isClosedBrowserError(error)) {
        throw new BrowserClosedError('Browser is closed', error)
      }
      throw new ElementNotFoundError('Element was not found', error)
    }

    const count = await locator.count()
    if (count === 0) {
      throw new ElementNotFoundError('Element was not found')
    }
    if (count > 1) {
      throw new AmbiguousElementError(
        `Element query matched ${count} elements`
      )
    }

    return locator
  }

  async clickElement(
    page: Page,
    query: ElementQuery,
    options: ElementInteractionOptions = {}
  ): Promise<void> {
    const timeoutMs = options.timeoutMs ?? getDefaultActionTimeout()

    try {
      page.setDefaultTimeout(timeoutMs)
      const locator = await this.resolveElement(page, query, timeoutMs)
      await locator.click({ timeout: timeoutMs })
    } catch (error) {
      if (
        error instanceof ElementNotFoundError ||
        error instanceof AmbiguousElementError ||
        error instanceof BrowserClosedError
      ) {
        throw error
      }
      if (isClosedBrowserError(error)) {
        throw new BrowserClosedError('Browser is closed', error)
      }
      throw new ElementInteractionError('Failed to click element', error)
    }
  }

  private async waitForPageReady(page: Page, timeoutMs: number): Promise<void> {
    try {
      await page.waitForLoadState('domcontentloaded', { timeout: timeoutMs })
    } catch {
      // Continue when the load state is already past or unavailable.
    }
    try {
      await page.waitForLoadState('load', { timeout: Math.min(timeoutMs, 5_000) })
    } catch {
      // Do not block typing on slow or never-idle pages.
    }
  }

  private buildTypeFallbacks(query: ElementQuery): ElementQuery[] {
    const fallbacks: ElementQuery[] = []
    const selectors = new Set<string>()

    if (query.selector) {
      const selector = query.selector.trim()
      selectors.add(selector)
      if (/^input\b/i.test(selector)) {
        selectors.add(selector.replace(/^input\b/i, 'textarea'))
        selectors.add(selector.replace(/^input\b/i, '*'))
      }
      const nameMatch = selector.match(/name\s*=\s*['"]?([^'"\]]+)['"]?/i)
      if (nameMatch?.[1]) {
        const name = nameMatch[1]
        selectors.add(`[name="${name}"]`)
        selectors.add(`textarea[name="${name}"]`)
        fallbacks.push({ label: name })
        fallbacks.push({ placeholder: name })
      }
      const placeholderMatch = selector.match(
        /placeholder\s*=\s*['"]?([^'"\]]+)['"]?/i
      )
      if (placeholderMatch?.[1]) {
        fallbacks.push({ placeholder: placeholderMatch[1] })
      }
      const idMatch = selector.match(/#([A-Za-z0-9_-]+)/)
      if (idMatch?.[1]) {
        selectors.add(`#${idMatch[1]}`)
      }
    }

    for (const selector of selectors) {
      if (selector && selector !== query.selector) {
        fallbacks.push({ selector })
      }
    }

    fallbacks.push({ selector: 'input, textarea, [contenteditable="true"], [role="searchbox"], [role="combobox"], [role="textbox"]' })
    fallbacks.push({ role: 'searchbox' })
    fallbacks.push({ role: 'combobox' })
    fallbacks.push({ role: 'textbox' })
    if (query.text) {
      fallbacks.push({ label: query.text })
      fallbacks.push({ placeholder: query.text })
    }
    if (query.label) {
      fallbacks.push({ placeholder: query.label })
    }
    if (query.placeholder) {
      fallbacks.push({ label: query.placeholder })
    }

    return fallbacks
  }

  async typeText(
    page: Page,
    query: ElementQuery,
    text: string,
    options: ElementInteractionOptions = {}
  ): Promise<void> {
    const timeoutMs = options.timeoutMs ?? getDefaultActionTimeout()

    try {
      page.setDefaultTimeout(timeoutMs)
      if (page.isClosed()) {
        throw new BrowserClosedError('Browser is closed')
      }

      // Inspect the actual page before interacting.
      const pageUrl = page.url()
      if (!pageUrl) {
        throw new ElementNotFoundError('Element was not found')
      }

      await this.waitForPageReady(page, timeoutMs)

      const candidates = [query, ...this.buildTypeFallbacks(query)]
      let locator: ReturnType<BrowserService['findElement']> | null = null
      let lastError: unknown

      for (const candidate of candidates) {
        try {
          locator = await this.resolveElement(page, candidate, timeoutMs)
          break
        } catch (error) {
          lastError = error
          if (error instanceof AmbiguousElementError) {
            throw error
          }
          if (error instanceof BrowserClosedError) {
            throw error
          }
        }
      }

      if (!locator) {
        throw (
          lastError instanceof Error
            ? lastError
            : new ElementNotFoundError('Element was not found')
        )
      }

      await locator.fill(text, { timeout: timeoutMs })

      // Never report success unless the text was actually entered.
      let entered: string | null = null
      try {
        entered = await locator.first().inputValue({ timeout: timeoutMs })
      } catch {
        try {
          entered = await locator.first().textContent({ timeout: timeoutMs })
        } catch {
          entered = null
        }
      }
      if (entered !== text) {
        throw new ElementInteractionError('Failed to type into element')
      }

      // Submit search-like inputs with Enter so search flows complete.
      const tagName = await locator
        .first()
        .evaluate((element) => element.tagName.toLowerCase())
        .catch(() => '')
      const isTextarea = tagName === 'textarea'
      const shouldSubmit =
        !isTextarea &&
        (query.role === 'searchbox' ||
          query.role === 'combobox' ||
          query.role === 'textbox' ||
          /search|\bq\b/i.test(query.selector ?? '') ||
          /search/i.test(query.label ?? '') ||
          /search/i.test(query.placeholder ?? '') ||
          /search/i.test(query.text ?? ''))
      if (shouldSubmit) {
        try {
          await locator.first().press('Enter', { timeout: timeoutMs })
        } catch {
          // Enter submission is best-effort; typing already succeeded.
        }
      }
    } catch (error) {
      if (
        error instanceof ElementNotFoundError ||
        error instanceof AmbiguousElementError ||
        error instanceof BrowserClosedError
      ) {
        throw error
      }
      if (isClosedBrowserError(error)) {
        throw new BrowserClosedError('Browser is closed', error)
      }
      throw new ElementInteractionError('Failed to type into element', error)
    }
  }

  async waitForElement(
    page: Page,
    query: ElementQuery,
    options: WaitOptions = {}
  ): Promise<void> {
    const timeoutMs = options.timeoutMs ?? getDefaultActionTimeout()
    const state = options.state ?? 'visible'

    try {
      page.setDefaultTimeout(timeoutMs)
      const locator = this.findElement(page, query)
      await locator.waitFor({ state, timeout: timeoutMs })
    } catch (error) {
      if (isClosedBrowserError(error)) {
        throw new BrowserClosedError('Browser is closed', error)
      }
      if (isTimeoutError(error)) {
        throw new BrowserTimeoutError('Timed out waiting for element', error)
      }
      throw new BrowserNavigationError('Failed to wait for element', error)
    }
  }

  async waitForPageState(
    page: Page,
    state: PageWaitState = 'load',
    options: { timeoutMs?: number } = {}
  ): Promise<void> {
    const timeoutMs = options.timeoutMs ?? getDefaultNavigationTimeout()

    try {
      page.setDefaultTimeout(timeoutMs)
      await page.waitForLoadState(state, { timeout: timeoutMs })
    } catch (error) {
      if (isClosedBrowserError(error)) {
        throw new BrowserClosedError('Browser is closed', error)
      }
      if (isTimeoutError(error)) {
        throw new BrowserTimeoutError('Timed out waiting for page state', error)
      }
      throw new BrowserNavigationError('Failed to wait for page state', error)
    }
  }

  async screenshot(
    page: Page,
    options: ScreenshotOptions = {}
  ): Promise<ScreenshotResult> {
    const timeoutMs = options.timeoutMs ?? getDefaultActionTimeout()
    const baseDirectory = getScreenshotDirectory(options.directory)
    const fileName = sanitizeScreenshotName(
      options.fileName ?? options.path ?? `screenshot-${Date.now()}.png`
    )
    const filePath = path.resolve(baseDirectory, fileName)

    if (
      filePath !== path.join(baseDirectory, fileName) ||
      !filePath.startsWith(baseDirectory + path.sep)
    ) {
      throw new InvalidPathError('Screenshot path is outside the storage directory')
    }

    try {
      page.setDefaultTimeout(timeoutMs)
      const buffer = await page.screenshot({
        fullPage: options.fullPage ?? false,
        timeout: timeoutMs
      })
      await fs.mkdir(baseDirectory, { recursive: true })
      await fs.writeFile(filePath, buffer)
      return { path: filePath, buffer }
    } catch (error) {
      if (isClosedBrowserError(error)) {
        throw new BrowserClosedError('Browser is closed', error)
      }
      if (isTimeoutError(error)) {
        throw new BrowserTimeoutError('Timed out taking screenshot', error)
      }
      throw new BrowserScreenshotError('Failed to capture screenshot', error)
    }
  }

  async screenshotOnFailure(
    page: Page,
    options: ScreenshotOptions = {}
  ): Promise<ScreenshotResult | null> {
    try {
      return await this.screenshot(page, options)
    } catch {
      return null
    }
  }

  async runWithScreenshot<T>(
    page: Page,
    action: () => Promise<T>,
    options: ScreenshotOptions = {}
  ): Promise<T> {
    try {
      return await action()
    } catch (error) {
      await this.screenshotOnFailure(page, options)
      throw error
    }
  }

  async close(): Promise<void> {
    if (this.provider === 'cloudflare') {
      this.cloudflareLaunched = false
      await this.cloudflare.close().catch(() => undefined)
      return
    }

    if (this.launchPromise) {
      try {
        await this.launchPromise
      } catch {
        // Ignore launch errors during shutdown.
      } finally {
        this.launchPromise = null
      }
    }

    if (this.contextPromise) {
      try {
        await this.contextPromise
      } catch {
        // Ignore context creation errors during shutdown.
      } finally {
        this.contextPromise = null
        this.contextPromiseBrowser = null
      }
    }

    try {
      await this.context?.close()
    } catch {
      // Ignore cleanup errors during shutdown.
    } finally {
      this.context = null
    }

    try {
      await this.browser?.close()
    } catch {
      // Ignore cleanup errors during shutdown.
    } finally {
      this.browser = null
      this.launchPromise = null
      this.contextPromise = null
      this.contextPromiseBrowser = null
    }
  }

  isLaunched(): boolean {
    if (this.provider === 'cloudflare') {
      return this.cloudflareLaunched
    }
    return this.browser?.isConnected() === true
  }
}

export function registerBrowserShutdown(service: BrowserService): void {
  const shutdown = async () => {
    try {
      await service.close()
    } finally {
      process.exit(0)
    }
  }

  process.once('SIGINT', () => {
    void shutdown()
  })
  process.once('SIGTERM', () => {
    void shutdown()
  })
}

export function validateUrl(rawUrl: string): URL {
  return validateNavigationUrl(rawUrl)
}

export function validateBrowserUrl(rawUrl: string): URL {
  return validateNavigationUrl(rawUrl)
}

export function assertSafeUrl(rawUrl: string): URL {
  return validateNavigationUrl(rawUrl)
}

export function isSafeUrl(rawUrl: string): boolean {
  try {
    validateNavigationUrl(rawUrl)
    return true
  } catch {
    return false
  }
}

export const isSafeNavigationUrl = isSafeUrl
export const isAllowedUrl = isSafeUrl
export const isUnsafeUrl = (rawUrl: string): boolean => !isSafeUrl(rawUrl)

export { isBlockedHost as isBlockedBrowserHost }
export { isBlockedHost as isPrivateOrInternalHost }

export const browserService = new BrowserService()
