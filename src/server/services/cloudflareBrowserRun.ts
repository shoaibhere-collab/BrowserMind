import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'

export type CloudflareBrowserRunConfig = {
  accountId: string
  apiToken: string
  endpoint: string
}

export type ConnectOverCdp = (
  endpoint: string,
  options?: { timeout?: number; headers?: Record<string, string> }
) => Promise<Browser>

export function readCloudflareBrowserRunConfig(
  env: NodeJS.ProcessEnv = process.env
): CloudflareBrowserRunConfig | null {
  const accountId = env.CF_ACCOUNT_ID?.trim()
  const apiToken = env.CF_API_TOKEN?.trim()
  if (!accountId || !apiToken) {
    return null
  }

  const baseEndpoint = `wss://api.cloudflare.com/client/v4/accounts/${accountId}/browser-rendering/devtools/protocol`
  const keepAliveMs = env.CF_BROWSER_RUN_KEEP_ALIVE_MS?.trim()
  const endpointUrl = new URL(baseEndpoint)

  if (keepAliveMs && /^\d+$/.test(keepAliveMs)) {
    endpointUrl.searchParams.set('keep_alive', keepAliveMs)
  }

  return {
    accountId,
    apiToken,
    endpoint: endpointUrl.toString()
  }
}

export class CloudflareBrowserRunError extends Error {
  constructor(message: string, public readonly cause?: unknown) {
    super(message)
    this.name = 'CloudflareBrowserRunError'
  }
}

export class CloudflareBrowserRunPrototype {
  private readonly browsers = new Set<Browser>()

  constructor(private readonly connect: ConnectOverCdp = chromium.connectOverCDP.bind(chromium)) {}

  isConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
    return readCloudflareBrowserRunConfig(env) !== null
  }

  async connectBrowser(env: NodeJS.ProcessEnv = process.env): Promise<Browser> {
    const config = readCloudflareBrowserRunConfig(env)
    if (!config) {
      throw new CloudflareBrowserRunError('Cloudflare Browser Run is not configured.')
    }

    try {
      const browser = await this.connect(config.endpoint, {
        timeout: 30_000,
        headers: {
          Authorization: `Bearer ${config.apiToken}`
        }
      })

      this.browsers.add(browser)
      browser.on('disconnected', () => {
        this.browsers.delete(browser)
      })

      return browser
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (/429/.test(message)) {
        throw new CloudflareBrowserRunError('Cloudflare Browser Run rate limit exceeded (429).', error)
      }
      if (/timeout/i.test(message)) {
        throw new CloudflareBrowserRunError('Cloudflare Browser Run connection timed out.', error)
      }
      throw new CloudflareBrowserRunError('Cloudflare Browser Run connection failed.', error)
    }
  }

  async createPage(browser: Browser, env: NodeJS.ProcessEnv = process.env): Promise<Page> {
    const context: BrowserContext = await browser.newContext()

    try {
      await context.route('**/*', async (route) => {
        try {
          const { validateNavigationTarget } = await import('./browser.js')
          await validateNavigationTarget(route.request().url())
          await route.continue()
        } catch {
          await route.abort()
        }
      })

      const page = await context.newPage()
      page.on('close', () => {
        void context.close().catch(() => undefined)
      })
      return page
    } catch (error) {
      await context.close().catch(() => undefined)
      throw error
    }
  }

  async newPage(env: NodeJS.ProcessEnv = process.env): Promise<Page> {
    const browser = await this.connectBrowser(env)
    const context: BrowserContext = await browser.newContext()

    try {
      await context.route('**/*', async (route) => {
        try {
          const { validateNavigationTarget } = await import('./browser.js')
          await validateNavigationTarget(route.request().url())
          await route.continue()
        } catch {
          await route.abort()
        }
      })

      const page = await context.newPage()
      page.on('close', () => {
        void context.close().catch(() => undefined)
      })
      context.on('close', () => {
        void browser.close().catch(() => undefined)
        this.browsers.delete(browser)
      })
      return page
    } catch (error) {
      await context.close().catch(() => undefined)
      await browser.close().catch(() => undefined)
      this.browsers.delete(browser)
      throw error
    }
  }

  async runOneOff<T>(
    action: (page: Page) => Promise<T>,
    env: NodeJS.ProcessEnv = process.env
  ): Promise<T> {
    const browser = await this.connectBrowser(env)
    let context: BrowserContext | null = null
    let page: Page | null = null

    try {
      context = await browser.newContext()
      await context.route('**/*', async (route) => {
        try {
          const { validateNavigationTarget } = await import('./browser.js')
          await validateNavigationTarget(route.request().url())
          await route.continue()
        } catch {
          await route.abort()
        }
      })
      page = await context.newPage()
      return await action(page)
    } finally {
      await page?.close().catch(() => undefined)
      await context?.close().catch(() => undefined)
      await browser.close().catch(() => undefined)
      this.browsers.delete(browser)
    }
  }

  async close(): Promise<void> {
    const browsers = [...this.browsers]
    this.browsers.clear()
    await Promise.all(browsers.map((browser) => browser.close().catch(() => undefined)))
  }
}
