import { describe, expect, it } from 'vitest'
import { BrowserService, InvalidUrlError, isSafeUrl } from '../services/browser.js'

describe('browser profile security', () => {
  it('launches with sandbox and hardening arguments', async () => {
    const service = new BrowserService()
    try {
      await service.launch()
      expect(service.lastLaunchArgs).toContain('--disable-extensions')
      expect(service.lastLaunchArgs).toContain('--disable-sync')
      expect(service.lastLaunchArgs).not.toContain('--no-sandbox')
      expect(service.isLaunched()).toBe(true)
    } finally {
      await service.close()
      expect(service.isLaunched()).toBe(false)
    }
  }, 60_000)
})

describe('browser URL security', () => {
  it('rejects unsafe schemes', async () => {
    const service = new BrowserService()
    try {
      await expect(service.navigate('javascript:alert(1)')).rejects.toBeInstanceOf(InvalidUrlError)
      await expect(service.navigate('file:///etc/passwd')).rejects.toBeInstanceOf(InvalidUrlError)
      await expect(service.navigate('vbscript:msgbox(1)')).rejects.toBeInstanceOf(InvalidUrlError)
    } finally {
      await service.close()
    }
  })

  it('rejects localhost and loopback addresses', async () => {
    const service = new BrowserService()
    try {
      await expect(service.navigate('http://localhost/')).rejects.toBeInstanceOf(InvalidUrlError)
      await expect(service.navigate('http://127.0.0.1/')).rejects.toBeInstanceOf(InvalidUrlError)
      await expect(service.navigate('http://[::1]/')).rejects.toBeInstanceOf(InvalidUrlError)
    } finally {
      await service.close()
    }
  })

  it('rejects private and link-local network addresses', async () => {
    const service = new BrowserService()
    try {
      await expect(service.navigate('http://10.0.0.1/')).rejects.toBeInstanceOf(InvalidUrlError)
      await expect(service.navigate('http://172.16.0.1/')).rejects.toBeInstanceOf(InvalidUrlError)
      await expect(service.navigate('http://192.168.1.1/')).rejects.toBeInstanceOf(InvalidUrlError)
      await expect(service.navigate('http://169.254.169.254/')).rejects.toBeInstanceOf(InvalidUrlError)
    } finally {
      await service.close()
    }
  })

  it('rejects internal service hostnames', async () => {
    const service = new BrowserService()
    try {
      await expect(service.navigate('http://metadata.google.internal/')).rejects.toBeInstanceOf(InvalidUrlError)
      await expect(service.navigate('http://foo.internal/')).rejects.toBeInstanceOf(InvalidUrlError)
      await expect(service.navigate('http://bar.local/')).rejects.toBeInstanceOf(InvalidUrlError)
    } finally {
      await service.close()
    }
  })

  it('rejects DNS names that resolve to private addresses', async () => {
    const service = new BrowserService()
    try {
      await expect(service.navigate('http://localtest.me/')).rejects.toBeInstanceOf(
        InvalidUrlError
      )
    } finally {
      await service.close()
    }
  })

  it('allows safe public URLs to pass validation', () => {
    expect(isSafeUrl('https://example.com/')).toBe(true)
    expect(isSafeUrl('data:text/html,hello')).toBe(false)
    expect(isSafeUrl('http://example.com:22/')).toBe(false)
    expect(isSafeUrl('http://example.com:3306/')).toBe(false)
  })
})
