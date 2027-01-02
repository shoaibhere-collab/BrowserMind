import { describe, expect, it, vi } from 'vitest'
import {
  CloudflareBrowserRunError,
  CloudflareBrowserRunPrototype,
  readCloudflareBrowserRunConfig
} from '../services/cloudflareBrowserRun'

describe('Cloudflare Browser Run prototype', () => {
  it('returns null when credentials are missing', () => {
    expect(readCloudflareBrowserRunConfig({} as NodeJS.ProcessEnv)).toBeNull()
  })

  it('builds the documented endpoint and Bearer authentication', () => {
    const config = readCloudflareBrowserRunConfig({
      CF_ACCOUNT_ID: 'account-1',
      CF_API_TOKEN: 'token-1'
    } as NodeJS.ProcessEnv)

    expect(config?.endpoint).toBe(
      'wss://api.cloudflare.com/client/v4/accounts/account-1/browser-rendering/devtools/protocol'
    )
  })

  it('adds keep_alive only when configured', () => {
    const config = readCloudflareBrowserRunConfig({
      CF_ACCOUNT_ID: 'account-1',
      CF_API_TOKEN: 'token-1',
      CF_BROWSER_RUN_KEEP_ALIVE_MS: '60000'
    } as NodeJS.ProcessEnv)

    expect(config?.endpoint).toContain('keep_alive=60000')
  })

  it('throws a clear error when it is not configured', async () => {
    const service = new CloudflareBrowserRunPrototype(vi.fn())
    await expect(service.connectBrowser({} as NodeJS.ProcessEnv)).rejects.toThrow(
      'Cloudflare Browser Run is not configured.'
    )
  })

  it('connects with a 30-second timeout and bearer token', async () => {
    const browser = { isConnected: () => true, on: vi.fn(), close: vi.fn() }
    const connect = vi.fn().mockResolvedValue(browser)
    const service = new CloudflareBrowserRunPrototype(connect)

    const result = await service.connectBrowser({
      CF_ACCOUNT_ID: 'account-1',
      CF_API_TOKEN: 'token-1'
    } as NodeJS.ProcessEnv)

    expect(result).toBe(browser)
    expect(connect).toHaveBeenCalledWith(
      'wss://api.cloudflare.com/client/v4/accounts/account-1/browser-rendering/devtools/protocol',
      { timeout: 30000, headers: { Authorization: 'Bearer token-1' } }
    )
  })

  it('maps 429 responses to a safe error', async () => {
    const service = new CloudflareBrowserRunPrototype(
      vi.fn().mockRejectedValue(new Error('HTTP 429 Too Many Requests'))
    )

    await expect(
      service.connectBrowser({
        CF_ACCOUNT_ID: 'account-1',
        CF_API_TOKEN: 'token-1'
      } as NodeJS.ProcessEnv)
    ).rejects.toBeInstanceOf(CloudflareBrowserRunError)
  })

  it('maps timeout responses to a safe error', async () => {
    const service = new CloudflareBrowserRunPrototype(
      vi.fn().mockRejectedValue(new Error('connect timeout'))
    )

    await expect(
      service.connectBrowser({
        CF_ACCOUNT_ID: 'account-1',
        CF_API_TOKEN: 'token-1'
      } as NodeJS.ProcessEnv)
    ).rejects.toThrow('Cloudflare Browser Run connection timed out.')
  })

  it('creates an isolated context and applies navigation checks', async () => {
    const page = { on: vi.fn() }
    const context = {
      route: vi.fn().mockResolvedValue(undefined),
      newPage: vi.fn().mockResolvedValue(page),
      close: vi.fn().mockResolvedValue(undefined),
      on: vi.fn()
    }
    const browser = {
      isConnected: () => true,
      on: vi.fn(),
      newContext: vi.fn().mockResolvedValue(context),
      close: vi.fn().mockResolvedValue(undefined)
    }
    const service = new CloudflareBrowserRunPrototype(vi.fn().mockResolvedValue(browser))

    const result = await service.newPage({
      CF_ACCOUNT_ID: 'account-1',
      CF_API_TOKEN: 'token-1'
    } as NodeJS.ProcessEnv)

    expect(result).toBe(page)
    expect(context.route).toHaveBeenCalledWith('**/*', expect.any(Function))
  })

  it('closes page, context, and browser in runOneOff finally', async () => {
    const page = { close: vi.fn().mockResolvedValue(undefined) }
    const context = {
      route: vi.fn().mockResolvedValue(undefined),
      newPage: vi.fn().mockResolvedValue(page),
      close: vi.fn().mockResolvedValue(undefined)
    }
    const browser = {
      isConnected: () => true,
      on: vi.fn(),
      newContext: vi.fn().mockResolvedValue(context),
      close: vi.fn().mockResolvedValue(undefined)
    }
    const service = new CloudflareBrowserRunPrototype(vi.fn().mockResolvedValue(browser))

    const result = await service.runOneOff(
      async (currentPage) => {
        expect(currentPage).toBe(page)
        return 'done'
      },
      {
        CF_ACCOUNT_ID: 'account-1',
        CF_API_TOKEN: 'token-1'
      } as NodeJS.ProcessEnv
    )

    expect(result).toBe('done')
    expect(page.close).toHaveBeenCalled()
    expect(context.close).toHaveBeenCalled()
    expect(browser.close).toHaveBeenCalled()
  })

  it('closes the remote browser', async () => {
    const browser = {
      isConnected: () => true,
      on: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined)
    }
    const service = new CloudflareBrowserRunPrototype(vi.fn().mockResolvedValue(browser))

    await service.connectBrowser({
      CF_ACCOUNT_ID: 'account-1',
      CF_API_TOKEN: 'token-1'
    } as NodeJS.ProcessEnv)
    await service.close()

    expect(browser.close).toHaveBeenCalled()
  })
})
