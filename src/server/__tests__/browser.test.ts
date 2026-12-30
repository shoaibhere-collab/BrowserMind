process.env.BROWSERMIND_TEST_MODE = '1'
import { describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  BrowserService,
  BrowserLaunchError,
  BrowserClosedError,
  BrowserNavigationError,
  InvalidUrlError,
  ElementNotFoundError,
  AmbiguousElementError,
  ElementInteractionError,
  BrowserTimeoutError
} from '../services/browser.js'

const pageHtml = (title: string, body: string) =>
  `data:text/html,<html><head><title>${title}</title></head><body>${body}</body></html>`

describe('Playwright browser service', () => {
  it(
    'launches Chromium, opens a page, and reads its title',
    async () => {
      const service = new BrowserService()

      try {
        const page = await service.newPage()
        await page.goto(pageHtml('BrowserMind Test', 'ok'))
        expect(await page.title()).toBe('BrowserMind Test')
        expect(service.isLaunched()).toBe(true)
      } finally {
        await service.close()
      }
    },
    60_000
  )

  it(
    'navigates safely and returns page metadata',
    async () => {
      const service = new BrowserService()

      try {
        const result = await service.navigate(pageHtml('Navigation Test', 'hello'))
        expect(result.title).toBe('Navigation Test')
        expect(result.url).toContain('data:text/html')
        await result.page.close()
      } finally {
        await service.close()
      }
    },
    60_000
  )

  it(
    'reads the title and visible text',
    async () => {
      const service = new BrowserService()

      try {
        const result = await service.navigate(
          pageHtml('Readable Page', '<main>Hello visible text</main>')
        )
        const content = await service.readPage(result.page)
        expect(content.title).toBe('Readable Page')
        expect(content.text).toContain('Hello visible text')
        await result.page.close()
      } finally {
        await service.close()
      }
    },
    60_000
  )

  it(
    'finds elements by text, role, and selector',
    async () => {
      const service = new BrowserService()

      try {
        const result = await service.navigate(
          pageHtml(
            'Elements',
            '<button role="button">Save</button><span class="label">Status</span>'
          )
        )
        expect(
          await service.findElement(result.page, { text: 'Save' }).count()
        ).toBe(1)
        expect(
          await service.findElement(result.page, { role: 'button', text: 'Save' }).count()
        ).toBe(1)
        expect(
          await service.findElement(result.page, { selector: '.label' }).textContent()
        ).toBe('Status')
        await result.page.close()
      } finally {
        await service.close()
      }
    },
    60_000
  )

  it(
    'rejects an invalid URL',
    async () => {
      const service = new BrowserService()

      try {
        await expect(service.navigate('javascript:alert(1)')).rejects.toBeInstanceOf(
          InvalidUrlError
        )
      } finally {
        await service.close()
      }
    },
    60_000
  )

  it(
    'reports a navigation failure',
    async () => {
      const service = new BrowserService()

      try {
        await expect(
          service.navigate('http://192.0.2.1:80/', { timeoutMs: 1000 })
        ).rejects.toBeInstanceOf(BrowserNavigationError)
      } finally {
        await service.close()
      }
    },
    60_000
  )

  it(
    'reports a closed browser or page error',
    async () => {
      const service = new BrowserService()

      try {
        const result = await service.navigate(pageHtml('Closed Page', 'text'))
        await result.page.close()
        await expect(service.readPage(result.page)).rejects.toBeInstanceOf(
          BrowserClosedError
        )
      } finally {
        await service.close()
      }
    },
    60_000
  )

  it(
    'reports a launch failure for a missing executable',
    async () => {
      const service = new BrowserService()

      await expect(
        service.launch({ executablePath: 'C:\\\\definitely-missing\\\\chrome.exe' })
      ).rejects.toBeInstanceOf(BrowserLaunchError)

      expect(service.isLaunched()).toBe(false)
      await expect(service.close()).resolves.toBeUndefined()
    },
    60_000
  )

  it(
    'cleans up after launch',
    async () => {
      const service = new BrowserService()

      await service.launch()
      expect(service.isLaunched()).toBe(true)

      await service.close()
      expect(service.isLaunched()).toBe(false)
    },
    60_000
  )
})

describe('Playwright browser interaction', () => {
  it(
    'clicks an element and updates the page',
    async () => {
      const service = new BrowserService()

      try {
        const html = pageHtml(
          'Click',
          '<button id="btn">Save</button><span id="out"></span><script>document.getElementById("btn").addEventListener("click", () => { document.getElementById("out").textContent = "clicked"; });</script>'
        )
        const result = await service.navigate(html)
        await service.clickElement(result.page, { text: 'Save' })
        expect(await result.page.locator('#out').textContent()).toBe('clicked')
        await result.page.close()
      } finally {
        await service.close()
      }
    },
    60_000
  )

  it(
    'types text into an input',
    async () => {
      const service = new BrowserService()

      try {
        const result = await service.navigate(
          pageHtml('Type', '<input id="name" type="text" />')
        )
        await service.typeText(result.page, { selector: '#name' }, 'BrowserMind')
        expect(await result.page.locator('#name').inputValue()).toBe('BrowserMind')
        await result.page.close()
      } finally {
        await service.close()
      }
    },
    60_000
  )

  it(
    'reports a missing element',
    async () => {
      const service = new BrowserService()

      try {
        const result = await service.navigate(pageHtml('Missing', '<p>none</p>'))
        await expect(
          service.clickElement(result.page, { text: 'Missing' })
        ).rejects.toBeInstanceOf(ElementNotFoundError)
        await result.page.close()
      } finally {
        await service.close()
      }
    },
    60_000
  )

  it(
    'reports an ambiguous element',
    async () => {
      const service = new BrowserService()

      try {
        const result = await service.navigate(
          pageHtml('Ambiguous', '<button>Save</button><button>Save</button>')
        )
        await expect(
          service.clickElement(result.page, { text: 'Save' })
        ).rejects.toBeInstanceOf(AmbiguousElementError)
        await result.page.close()
      } finally {
        await service.close()
      }
    },
    60_000
  )

  it(
    'reports a non-interactable element',
    async () => {
      const service = new BrowserService()

      try {
        const result = await service.navigate(
          pageHtml('Disabled', '<button disabled>Save</button>')
        )
        await expect(
          service.clickElement(result.page, { text: 'Save' })
        ).rejects.toBeInstanceOf(ElementInteractionError)
        await result.page.close()
      } finally {
        await service.close()
      }
    },
    60_000
  )
})

describe('Playwright browser waits and screenshots', () => {
  it(
    'waits for an element to become visible',
    async () => {
      const service = new BrowserService()

      try {
        const result = await service.navigate(
          pageHtml('Wait', '<div id="late">ready</div>')
        )
        await service.waitForElement(result.page, { selector: '#late' })
        expect(await result.page.locator('#late').textContent()).toBe('ready')
        await result.page.close()
      } finally {
        await service.close()
      }
    },
    60_000
  )

  it(
    'times out while waiting for a missing element',
    async () => {
      const service = new BrowserService()

      try {
        const result = await service.navigate(pageHtml('Wait', '<p>none</p>'))
        await expect(
          service.waitForElement(result.page, { text: 'Missing' }, { timeoutMs: 100 })
        ).rejects.toBeInstanceOf(BrowserTimeoutError)
        await result.page.close()
      } finally {
        await service.close()
      }
    },
    60_000
  )

  it(
    'waits for a page load state',
    async () => {
      const service = new BrowserService()

      try {
        const result = await service.navigate(pageHtml('State', '<p>done</p>'))
        await service.waitForPageState(result.page, 'domcontentloaded', {
          timeoutMs: 5_000
        })
        expect(await result.page.title()).toBe('State')
        await result.page.close()
      } finally {
        await service.close()
      }
    },
    60_000
  )

  it(
    'captures a screenshot on demand',
    async () => {
      const service = new BrowserService()
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'browsermind-shot-'))

      try {
        const result = await service.navigate(pageHtml('Shot', '<p>hello</p>'))
        const shot = await service.screenshot(result.page, {
          directory: dir,
          fileName: 'shot.png'
        })
        expect(shot.buffer.length).toBeGreaterThan(0)
        expect(path.basename(shot.path)).toBe('shot.png')
        expect((await fs.readFile(shot.path)).length).toBeGreaterThan(0)
        await result.page.close()
      } finally {
        await service.close()
        await fs.rm(dir, { recursive: true, force: true })
      }
    },
    60_000
  )

  it(
    'sanitizes screenshot filenames',
    async () => {
      const service = new BrowserService()
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'browsermind-shot-'))

      try {
        const result = await service.navigate(pageHtml('Safe', '<p>hello</p>'))
        const shot = await service.screenshot(result.page, {
          directory: dir,
          fileName: '../evil.png'
        })
        expect(path.basename(shot.path)).toBe('evil.png')
        await result.page.close()
      } finally {
        await service.close()
        await fs.rm(dir, { recursive: true, force: true })
      }
    },
    60_000
  )

  it(
    'reports a closed browser during screenshot',
    async () => {
      const service = new BrowserService()

      try {
        const result = await service.navigate(pageHtml('Closed', '<p>hello</p>'))
        await result.page.close()
        await expect(service.screenshot(result.page)).rejects.toBeInstanceOf(
          BrowserClosedError
        )
      } finally {
        await service.close()
      }
    },
    60_000
  )

  it(
    'captures a screenshot on failure',
    async () => {
      const service = new BrowserService()
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'browsermind-shot-'))

      try {
        const result = await service.navigate(pageHtml('Failure', '<p>hello</p>'))
        const shot = await service.screenshotOnFailure(result.page, {
          directory: dir,
          fileName: 'failure.png'
        })
        expect(shot?.path).toContain('failure.png')
        await result.page.close()
      } finally {
        await service.close()
        await fs.rm(dir, { recursive: true, force: true })
      }
    },
    60_000
  )
})
