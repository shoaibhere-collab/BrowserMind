process.env.BROWSERMIND_TEST_MODE = '1'
import { describe, expect, it } from 'vitest'
import {
  BrowserService,
  BrowserClosedError
} from '../services/browser.js'

const pageHtml = (title: string, body: string) =>
  `data:text/html,<html><head><title>${title}</title></head><body>${body}</body></html>`

describe('browser crash recovery', () => {
  it('clears state after unexpected browser closure', async () => {
    const service = new BrowserService()
    try {
      const browser = await service.launch()
      const page = await service.newPage()
      await browser.close()

      expect(service.isLaunched()).toBe(false)
      await expect(service.readPage(page)).rejects.toBeInstanceOf(
        BrowserClosedError
      )

      const recoveredPage = await service.newPage()
      await recoveredPage.goto(pageHtml('Recovered Browser', 'ok'))
      expect(await recoveredPage.title()).toBe('Recovered Browser')
      await recoveredPage.close()
    } finally {
      await service.close()
    }
  }, 60000)

  it('clears stale context after unexpected context closure', async () => {
    const service = new BrowserService()
    try {
      const browser = await service.launch()
      const page = await service.newPage()
      const [context] = browser.contexts()
      await context.close()

      expect(service.isLaunched()).toBe(true)
      await expect(service.readPage(page)).rejects.toBeInstanceOf(
        BrowserClosedError
      )

      const recoveredPage = await service.newPage()
      await recoveredPage.goto(pageHtml('Recovered Context', 'ok'))
      expect(await recoveredPage.title()).toBe('Recovered Context')
      await recoveredPage.close()
    } finally {
      await service.close()
    }
  }, 60000)

  it('completes shutdown after a simulated browser crash', async () => {
    const service = new BrowserService()
    const browser = await service.launch()
    await service.newPage()
    await browser.close()

    await expect(service.close()).resolves.toBeUndefined()
    expect(service.isLaunched()).toBe(false)
  }, 60000)

  it('does not leak context resources after crash cleanup', async () => {
    const service = new BrowserService()
    const browser = await service.launch()
    await service.newPage()
    await browser.close()

    await service.close()
    const relaunchedBrowser = await service.launch()
    expect(relaunchedBrowser.isConnected()).toBe(true)
    const page = await service.newPage()
    await page.goto(pageHtml('Clean Relaunch', 'ok'))
    expect(await page.title()).toBe('Clean Relaunch')
    await page.close()
    await service.close()
  }, 60000)
})
