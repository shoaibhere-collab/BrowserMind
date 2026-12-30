import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { TaskHistoryStorage } from '../services/jsonStorage.js'
import { TaskManager } from '../services/taskLifecycle.js'
import { maskSecret } from '../services/aiConsent.js'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'browsermind-phase67-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })))
})

describe('phase 6.7 secret masking and deletion', () => {
  it('masks secrets in task history', async () => {
    const dir = await makeTempDir()
    const storage = new TaskHistoryStorage(dir)
    const manager = new TaskManager({ historyStorage: storage })
    const task = manager.createTask({ task: 'password: hunter2abc12345' })
    await manager.flushPersistence()
    const stored = await storage.get(task.id)
    expect(stored?.task).not.toContain('hunter2abc12345')
    expect(stored?.task).toContain('[REDACTED]')
  })

  it('deletes a task and removes it from history', async () => {
    const dir = await makeTempDir()
    const storage = new TaskHistoryStorage(dir)
    const manager = new TaskManager({ historyStorage: storage })
    const task = manager.createTask({ task: 'to delete' })
    await manager.flushPersistence()
    const ok = await manager.deleteTask(task.id)
    expect(ok).toBe(true)
    expect(manager.getTask(task.id)).toBeUndefined()
    expect(await storage.get(task.id)).toBeUndefined()
  })

  it('deleted task does not reappear after restart', async () => {
    const dir = await makeTempDir()
    const storage = new TaskHistoryStorage(dir)
    const manager = new TaskManager({ historyStorage: storage })
    const task = manager.createTask({ task: 'gone forever' })
    await manager.flushPersistence()
    await manager.deleteTask(task.id)
    const restored = new TaskManager({ historyStorage: new TaskHistoryStorage(dir) })
    await restored.restore()
    expect(restored.getTask(task.id)).toBeUndefined()
  })

  it('clears all task data', async () => {
    const dir = await makeTempDir()
    const storage = new TaskHistoryStorage(dir)
    const manager = new TaskManager({ historyStorage: storage })
    manager.createTask({ task: 'a' })
    manager.createTask({ task: 'b' })
    await manager.flushPersistence()
    await manager.clearAll()
    const restored = new TaskManager({ historyStorage: new TaskHistoryStorage(dir) })
    await restored.restore()
    expect(restored.listTasks()).toHaveLength(0)
  })

  it('returns false when deleting unknown task', async () => {
    const manager = new TaskManager()
    expect(await manager.deleteTask('nope')).toBe(false)
  })
})
