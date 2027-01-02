import { describe, expect, it, vi } from 'vitest'
import { BrowserService } from '../services/browser.js'

describe('browser provider selection', () => {
  it('defaults to local provider', () => {
    expect(new BrowserService().provider).toBe('local')
  })

  it('selects cloudflare from options', () => {
    const prototype = {
      isConfigured: () => true,
      connectBrowser: vi.fn(),
      createPage: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined)
    }

    expect(
      new BrowserService({ provider: 'cloudflare', cloudflarePrototype: prototype as any }).provider
    ).toBe('cloudflare')
  })

  it('selects cloudflare from BROWSER_PROVIDER', () => {
    const prototype = {
      isConfigured: () => true,
      connectBrowser: vi.fn(),
      createPage: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined)
    }

    const service = new BrowserService({
      env: { BROWSER_PROVIDER: 'cloudflare' } as NodeJS.ProcessEnv,
      cloudflarePrototype: prototype as any
    })

    expect(service.provider).toBe('cloudflare')
  })

  it('throws for unsupported providers', () => {
    expect(() => new BrowserService('invalid' as never)).toThrow()
  })
})

describe('browser provider modes', () => {
  it('launches local Chromium', async () => {
    const service = new BrowserService('local')
    try {
      const page = await service.newPage()
      await page.goto('data:text/html,<title>Local Mode</title>')
      expect(await page.title()).toBe('Local Mode')
      await page.close()
    } finally {
      await service.close()
    }
  }, 60_000)

  it('uses the Cloudflare prototype without live requests', async () => {
    const page = {
      goto: vi.fn(),
      title: vi.fn().mockResolvedValue('Cloudflare Mode'),
      close: vi.fn().mockResolvedValue(undefined),
      isClosed: () => false
    }
    const browser = { isConnected: () => true, close: vi.fn().mockResolvedValue(undefined), on: vi.fn() }
    const prototype = {
      isConfigured: () => true,
      connectBrowser: vi.fn().mockResolvedValue(browser),
      newPage: vi.fn().mockResolvedValue(page),
      close: vi.fn().mockImplementation(async () => {
        await browser.close()
      })
    }

    const service = new BrowserService({
      provider: 'cloudflare',
      cloudflarePrototype: prototype as any,
      env: { CF_ACCOUNT_ID: 'account', CF_API_TOKEN: 'token' } as NodeJS.ProcessEnv
    })

    try {
      const result = await service.newPage()
      expect(result).toBe(page)
      expect(prototype.newPage).toHaveBeenCalledWith(expect.any(Object))
      await service.close()
      expect(browser.close).toHaveBeenCalled()
    } finally {
      await service.close()
    }
  })

  it('fails clearly when Cloudflare credentials are missing', async () => {
    const prototype = {
      isConfigured: () => false,
      connectBrowser: vi.fn(),
      createPage: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined)
    }

    const service = new BrowserService({
      provider: 'cloudflare',
      cloudflarePrototype: prototype as any,
      env: {} as NodeJS.ProcessEnv
    })

    await expect(service.launch()).rejects.toThrow(/not configured/i)
    expect(prototype.connectBrowser).not.toHaveBeenCalled()
  })

  it('does not share Cloudflare sessions across pages', async () => {
    const firstPage = { close: vi.fn().mockResolvedValue(undefined) }
    const secondPage = { close: vi.fn().mockResolvedValue(undefined) }
    const prototype = {
      isConfigured: () => true,
      connectBrowser: vi.fn(),
      newPage: vi
        .fn()
        .mockResolvedValueOnce(firstPage)
        .mockResolvedValueOnce(secondPage),
      close: vi.fn().mockResolvedValue(undefined)
    }

    const service = new BrowserService({
      provider: 'cloudflare',
      cloudflarePrototype: prototype as any,
      env: { CF_ACCOUNT_ID: 'account', CF_API_TOKEN: 'token' } as NodeJS.ProcessEnv
    })

    const [first, second] = await Promise.all([
      service.newPage(),
      service.newPage()
    ])

    expect(first).toBe(firstPage)
    expect(second).toBe(secondPage)
    expect(first).not.toBe(second)
    expect(prototype.newPage).toHaveBeenCalledTimes(2)
    await service.close()
  })
})
