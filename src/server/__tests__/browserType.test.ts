process.env.BROWSERMIND_TEST_MODE = '1'
import { describe, expect, it } from 'vitest'
import { BrowserService, ElementNotFoundError } from '../services/browser.js'

const pageHtml = (title: string, body: string) =>
  `data:text/html,<html><head><title>${title}</title></head><body>${body}</body></html>`

describe('browser type action', () => {
  it('reports a missing input', async () => {
    const service = new BrowserService()
    try {
      const result = await service.navigate(pageHtml('Missing', '<p>none</p>'))
      await expect(
        service.typeText(result.page, { selector: 'input[name="q"]' }, 'BrowserMind', {
          timeoutMs: 500
        })
      ).rejects.toBeInstanceOf(ElementNotFoundError)
      await result.page.close()
    } finally {
      await service.close()
    }
  }, 60_000)

  it('waits for a delayed input before typing', async () => {
    const service = new BrowserService()
    try {
      const result = await service.navigate(
        pageHtml(
          'Delayed',
          '<div id="host"></div><script>setTimeout(() => { const i = document.createElement("input"); i.name = "q"; i.id = "late"; document.body.appendChild(i); }, 300);</script>'
        )
      )
      await service.typeText(result.page, { selector: '#late' }, 'BrowserMind', {
        timeoutMs: 5_000
      })
      expect(await result.page.locator('#late').inputValue()).toBe('BrowserMind')
      await result.page.close()
    } finally {
      await service.close()
    }
  }, 60_000)

  it('types into an alternative search input', async () => {
    const service = new BrowserService()
    try {
      const result = await service.navigate(
        pageHtml(
          'Alternative',
          '<textarea name="q" aria-label="Search" rows="1"></textarea>'
        )
      )
      await service.typeText(result.page, { selector: 'input[name="q"]' }, 'BrowserMind', {
        timeoutMs: 5_000
      })
      expect(await result.page.locator('[name="q"]').inputValue()).toBe('BrowserMind')
      await result.page.close()
    } finally {
      await service.close()
    }
  }, 60_000)

  it('types using an accessible locator', async () => {
    const service = new BrowserService()
    try {
      const result = await service.navigate(
        pageHtml('Accessible', '<input placeholder="Search..." />')
      )
      await service.typeText(
        result.page,
        { placeholder: 'Search...' },
        'BrowserMind',
        { timeoutMs: 5_000 }
      )
      expect(await result.page.locator('input').inputValue()).toBe('BrowserMind')
      await result.page.close()
    } finally {
      await service.close()
    }
  }, 60_000)
})