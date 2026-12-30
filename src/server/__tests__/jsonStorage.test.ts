import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  readJsonFile,
  writeJsonFile,
  deleteJsonFile,
  JsonStorage,
  TaskHistoryStorage,
  SettingsStorage,
  withFileLock
} from '../services/jsonStorage.js'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'browsermind-storage-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true }))
  )
})

describe('local JSON storage', () => {
  it('persists and reads JSON values', async () => {
    const dir = await makeTempDir()
    const filePath = path.join(dir, 'value.json')

    await writeJsonFile(filePath, { name: 'BrowserMind', count: 2 })
    const value = await readJsonFile<{ name: string; count: number }>(filePath)

    expect(value).toEqual({ name: 'BrowserMind', count: 2 })
  })

  it('uses atomic temporary-file writes', async () => {
    const dir = await makeTempDir()
    const filePath = path.join(dir, 'atomic.json')

    await writeJsonFile(filePath, { ok: true })
    const files = await fs.readdir(dir)

    expect(files).toContain('atomic.json')
    expect(files.some((file) => file.endsWith('.tmp'))).toBe(false)
  })

  it('serializes concurrent writes', async () => {
    const dir = await makeTempDir()
    const filePath = path.join(dir, 'counter.json')
    await writeJsonFile(filePath, { count: 0 })

    await Promise.all(
      Array.from({ length: 20 }, () =>
        withFileLock(filePath, async () => {
          const current = await readJsonFile<{ count: number }>(filePath)
          await writeJsonFile(filePath, { count: current.count + 1 })
        })
      )
    )

    const final = await readJsonFile<{ count: number }>(filePath)
    expect(final.count).toBe(20)
  })

  it('preserves corrupt JSON and starts fresh', async () => {
    const dir = await makeTempDir()
    const filePath = path.join(dir, 'corrupt.json')
    await fs.writeFile(filePath, '{not json}', 'utf8')

    const value = await readJsonFile(filePath, { fallback: true })
    const files = await fs.readdir(dir)

    expect(value).toEqual({ fallback: true })
    expect(files.some((file) => file.startsWith('corrupt.json.corrupt-'))).toBe(
      true
    )
    expect(await fs.readFile(filePath, 'utf8')).toContain('fallback')
  })

  it('deletes a JSON file', async () => {
    const dir = await makeTempDir()
    const filePath = path.join(dir, 'delete.json')
    await writeJsonFile(filePath, { value: 1 })

    await deleteJsonFile(filePath)

    expect(await readJsonFile(filePath, { value: 0 })).toEqual({ value: 0 })
  })

  it('supports JsonStorage update and delete', async () => {
    const dir = await makeTempDir()
    const storage = new JsonStorage(path.join(dir, 'store.json'), { value: 0 })

    const updated = await storage.update((current) => ({
      value: current.value + 5
    }))
    expect(updated).toEqual({ value: 5 })
    expect(await storage.read()).toEqual({ value: 5 })

    await storage.delete()
    expect(await storage.exists()).toBe(false)
  })

  it('stores and deletes task history', async () => {
    const dir = await makeTempDir()
    const history = new TaskHistoryStorage(dir)

    await history.save({
      id: 'task-1',
      task: 'Open example.com',
      status: 'done'
    })
    expect(await history.get('task-1')).toMatchObject({
      id: 'task-1',
      status: 'done'
    })

    await history.delete('task-1')
    expect(await history.get('task-1')).toBeUndefined()
  })

  it('patches settings without losing prior values', async () => {
    const dir = await makeTempDir()
    const settings = new SettingsStorage(path.join(dir, 'settings.json'))

    await settings.write({ theme: 'light' })
    await settings.patch({ language: 'en' })

    expect(await settings.read()).toEqual({ theme: 'light', language: 'en' })
  })
})
