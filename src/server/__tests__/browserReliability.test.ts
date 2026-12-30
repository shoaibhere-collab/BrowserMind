process.env.BROWSERMIND_TEST_MODE = '1'
import { describe, expect, it } from 'vitest'
import { BrowserService, InvalidUrlError, BrowserClosedError } from '../services/browser.js'

const pageHtml = (title: string, body: string) =>
  `data:text/html,<html><head><title>${title}</title></head><body>${body}</body></html>`

describe('browser reliability', () => {
  it('reuses one browser instance for repeated launches', async () => {
    const service = new BrowserService()
    try {
      const first = await service.launch()
      const second = await service.launch()
      expect(second).toBe(first)
      expect(service.isLaunched()).toBe(true)
    } finally {
      await service.close()
    }
  }, 60000)

  it('closes and relaunches cleanly', async () => {
    const service = new BrowserService()
    await service.launch()
    await service.close()
    expect(service.isLaunched()).toBe(false)

    const page = await service.newPage()
    await page.goto(pageHtml('Relaunch', 'ok'))
    expect(await page.title()).toBe('Relaunch')
    await page.close()
    await service.close()
  }, 60000)

  it('close is idempotent', async () => {
    const service = new BrowserService()
    await service.launch()
    await service.close()
    await expect(service.close()).resolves.toBeUndefined()
    expect(service.isLaunched()).toBe(false)
  }, 60000)

  it('recovers after an external browser close', async () => {
    const service = new BrowserService()
    try {
      const browser = await service.launch()
      await service.newPage()
      await browser.close()
      await new Promise((resolve) => setTimeout(resolve, 100))

      expect(service.isLaunched()).toBe(false)
      const page = await service.newPage()
      await page.goto(pageHtml('Recovered', 'ok'))
      expect(await page.title()).toBe('Recovered')
      await page.close()
    } finally {
      await service.close()
    }
  }, 60000)

  it('rejects an invalid URL in readPageTitle', async () => {
    const service = new BrowserService()
    try {
      await expect(service.readPageTitle('javascript:alert(1)')).rejects.toBeInstanceOf(
        InvalidUrlError
      )
    } finally {
      await service.close()
    }
  }, 60000)

})
