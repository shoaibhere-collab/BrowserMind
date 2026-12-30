import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  readJsonFile,
  TaskHistoryStorage,
  type StoredTask
} from '../services/jsonStorage.js'
import { TaskManager } from '../services/taskLifecycle.js'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'browsermind-history-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true }))
  )
})

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error('Timed out waiting for condition')
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function highRiskStep() {
  return {
    action: 'click',
    target: 'Delete',
    value: '',
    riskLevel: 'high',
    requiresApproval: true
  }
}

describe('task history persistence', () => {
  it('persists creation, progress and final results, then restores them', async () => {
    const dir = await makeTempDir()
    const storage = new TaskHistoryStorage(dir)
    const manager = new TaskManager({ historyStorage: storage })
    const steps = [
      { action: 'read', target: 'title' },
      { action: 'wait', target: '10ms' }
    ]
    const task = manager.createTask({ task: 'Persist this task', steps })

    await manager.flushPersistence()
    const created = await storage.get(task.id)
    expect(created).toMatchObject({
      id: task.id,
      task: 'Persist this task',
      status: 'idle',
      currentStepIndex: -1,
      actionCount: 0
    })
    expect(created?.steps).toHaveLength(2)
    expect(created?.createdAt).toBeTruthy()

    await manager.runTask(task.id, {
      executeStep: async () => ({ ok: true, value: 'result' })
    })
    await manager.flushPersistence()

    const finished = await storage.get(task.id)
    expect(finished).toMatchObject({
      id: task.id,
      status: 'done',
      currentStepIndex: 1,
      actionCount: 2,
      error: null
    })
    expect(finished?.results).toEqual([
      { ok: true, value: 'result' },
      { ok: true, value: 'result' }
    ])

    const restoredManager = new TaskManager({
      historyStorage: new TaskHistoryStorage(dir)
    })
    await restoredManager.restore()
    const restored = restoredManager.getTask(task.id)
    expect(restored).toMatchObject({
      id: task.id,
      task: 'Persist this task',
      state: 'done',
      currentStepIndex: 1,
      actionCount: 2,
      results: [
        { ok: true, value: 'result' },
        { ok: true, value: 'result' }
      ]
    })
    expect(restored?.steps).toHaveLength(2)
  })

  it('restores idle tasks and marks interrupted tasks failed', async () => {
    const dir = await makeTempDir()
    const storage = new TaskHistoryStorage(dir)
    const manager = new TaskManager({ historyStorage: storage })
    const idle = manager.createTask({
      task: 'Idle task',
      steps: [{ action: 'wait', target: '10ms' }]
    })
    const waiting = manager.createTask({
      task: 'Waiting task',
      steps: [highRiskStep()]
    })
    const executeStep = vi.fn(async (_context: unknown) => ({ ok: true }))
    const runPromise = manager.runTask(waiting.id, {
      executeStep,
      requestApproval: (context) => manager.requestStepApproval(context)
    })

    await waitFor(
      () => waiting.state === 'waiting_approval' && manager.getPendingApproval(waiting.id) !== null
    )
    await manager.flushPersistence()

    const storedWaiting = await storage.get(waiting.id)
    expect(storedWaiting).toMatchObject({
      status: 'waiting_approval',
      pendingApproval: {
        stepIndex: 0,
        action: 'click',
        target: 'Delete',
        decision: 'pending'
      }
    })
    expect(storedWaiting?.approval?.decision).toBe('pending')

    const restoredManager = new TaskManager({
      historyStorage: new TaskHistoryStorage(dir)
    })
    await restoredManager.restore()

    expect(restoredManager.getTask(idle.id)).toMatchObject({
      state: 'idle',
      task: 'Idle task'
    })
    expect(restoredManager.getTask(waiting.id)).toMatchObject({
      state: 'failed',
      error: 'task interrupted by server restart'
    })
    expect(restoredManager.getPendingApproval(waiting.id)).toBeNull()
    expect(restoredManager.getApprovalState(waiting.id)?.decision).toBe('cancelled')

    const idleRun = await restoredManager.runTask(idle.id)
    expect(idleRun.state).toBe('done')
    await restoredManager.flushPersistence()

    manager.cancelTask(waiting.id)
    await runPromise
    await manager.flushPersistence()
  })

  it('records explicit approvals and never restores an unrecorded approval as granted', async () => {
    const dir = await makeTempDir()
    const storage = new TaskHistoryStorage(dir)
    const manager = new TaskManager({ historyStorage: storage })
    const executeStep = vi.fn(async (_context: unknown) => ({ ok: true }))
    const task = manager.createTask({
      task: 'Approved task',
      steps: [highRiskStep()]
    })
    const runPromise = manager.runTask(task.id, {
      executeStep,
      requestApproval: (context) => manager.requestStepApproval(context)
    })

    await waitFor(() => manager.getPendingApproval(task.id) !== null)
    const pending = manager.getPendingApproval(task.id)!
    manager.approvePendingStep(task.id, pending.approvalId, {
      stepIndex: 0,
      action: 'click',
      target: 'Delete'
    })
    await runPromise
    await manager.flushPersistence()

    const stored = await storage.get(task.id)
    expect(stored?.approval).toMatchObject({ decision: 'approved' })
    expect(stored?.pendingApproval).toBeNull()

    const restoredManager = new TaskManager({
      historyStorage: new TaskHistoryStorage(dir)
    })
    await restoredManager.restore()
    expect(restoredManager.getTask(task.id)?.state).toBe('done')
    expect(restoredManager.getApprovalState(task.id)?.decision).toBe('approved')

    const raw = await readJsonFile<StoredTask[]>(storage.filePath, [])
    const index = raw.findIndex((entry) => entry.id === task.id)
    expect(index).toBeGreaterThanOrEqual(0)
    const malformed = raw[index].approval as Record<string, unknown>
    delete malformed.decision
    malformed.approved = true
    await fs.writeFile(storage.filePath, JSON.stringify(raw, null, 2), 'utf8')

    const failClosedManager = new TaskManager({
      historyStorage: new TaskHistoryStorage(dir)
    })
    await failClosedManager.restore()
    expect(failClosedManager.getApprovalState(task.id)?.decision).toBe('pending')
  })

  it('recovers from a corrupt history file and preserves the corrupt copy', async () => {
    const dir = await makeTempDir()
    const storage = new TaskHistoryStorage(dir)
    await fs.writeFile(storage.filePath, '{not valid json', 'utf8')

    const manager = new TaskManager({ historyStorage: storage })
    await manager.restore()
    expect(manager.listTasks()).toHaveLength(0)

    const files = await fs.readdir(dir)
    expect(
      files.some((file) => file.startsWith('task-history.json.corrupt-'))
    ).toBe(true)

    const task = manager.createTask({ task: 'After corrupt file' })
    await manager.flushPersistence()
    expect(await storage.get(task.id)).toMatchObject({
      task: 'After corrupt file'
    })
  })

  it('ignores leftover temp files from interrupted writes', async () => {
    const dir = await makeTempDir()
    const storage = new TaskHistoryStorage(dir)
    const manager = new TaskManager({ historyStorage: storage })
    const first = manager.createTask({ task: 'Before interrupted write' })
    await manager.flushPersistence()

    const tempPath = `${storage.filePath}.999.${Date.now()}.deadbeef.tmp`
    await fs.writeFile(tempPath, '{"id":"partial"', 'utf8')

    const restoredManager = new TaskManager({
      historyStorage: new TaskHistoryStorage(dir)
    })
    await restoredManager.restore()
    expect(restoredManager.getTask(first.id)?.task).toBe(
      'Before interrupted write'
    )

    const second = restoredManager.createTask({ task: 'After interrupted write' })
    await restoredManager.flushPersistence()

    const finalManager = new TaskManager({
      historyStorage: new TaskHistoryStorage(dir)
    })
    await finalManager.restore()
    expect(finalManager.listTasks().map((task) => task.task)).toEqual(
      expect.arrayContaining([
        'Before interrupted write',
        'After interrupted write'
      ])
    )
  })

  it('serializes concurrent task writes without corrupting history', async () => {
    const dir = await makeTempDir()
    const storage = new TaskHistoryStorage(dir)
    const manager = new TaskManager({ historyStorage: storage })
    const tasks = Array.from({ length: 10 }, (_, index) =>
      manager.createTask({
        task: `Concurrent task ${index}`,
        steps: [{ action: 'wait', target: '5ms' }]
      })
    )

    await Promise.all(tasks.map((task) => manager.runTask(task.id)))
    await manager.flushPersistence()

    const restoredManager = new TaskManager({
      historyStorage: new TaskHistoryStorage(dir)
    })
    await restoredManager.restore()
    expect(restoredManager.listTasks()).toHaveLength(tasks.length)
    for (const task of tasks) {
      expect(restoredManager.getTask(task.id)).toMatchObject({
        task: task.task,
        state: 'done',
        actionCount: 1
      })
    }

    const raw = await readJsonFile<StoredTask[]>(storage.filePath, [])
    expect(raw).toHaveLength(tasks.length)

    const otherManager = new TaskManager({
      historyStorage: new TaskHistoryStorage(dir)
    })
    const extra = otherManager.createTask({ task: 'Other manager task' })
    manager.createTask({ task: 'Late task' })
    await Promise.all([
      manager.flushPersistence(),
      otherManager.flushPersistence()
    ])

    const finalManager = new TaskManager({
      historyStorage: new TaskHistoryStorage(dir)
    })
    await finalManager.restore()
    expect(finalManager.getTask(extra.id)?.task).toBe('Other manager task')
    expect(finalManager.listTasks().length).toBeGreaterThanOrEqual(tasks.length + 2)
  }, 30_000)
})