import { afterEach, describe, expect, it } from 'vitest'
import { newDb } from 'pg-mem'
import {
  PostgresTaskHistoryStorage,
  PostgresArtifactStorage,
  migrateTaskHistoryFromJson,
  migrateArtifactsFromJson
} from '../services/postgresStorage.js'
import { TaskHistoryStorage, ArtifactStorage } from '../services/jsonStorage.js'

function createDb() {
  const db = newDb()
  const { Pool } = db.adapters.createPg()
  return new Pool()
}

describe('PostgreSQL storage', () => {
  let pool: any

  afterEach(async () => {
    await pool?.end?.()
  })

  it('creates schema and performs task CRUD', async () => {
    pool = createDb()
    const storage = new PostgresTaskHistoryStorage(pool)

    await storage.save({
      id: 'task-1',
      ownerId: 'user-a',
      task: 'Open example',
      status: 'done',
      steps: [{ action: 'navigate' }],
      results: [{ ok: true }],
      currentStepIndex: 0,
      actionCount: 1,
      createdAt: new Date().toISOString()
    })

    expect(await storage.get('task-1')).toMatchObject({
      id: 'task-1',
      ownerId: 'user-a',
      status: 'done'
    })
    expect(await storage.list()).toHaveLength(1)

    await storage.delete('task-1')
    expect(await storage.get('task-1')).toBeUndefined()
  })

  it('performs artifact CRUD and task filtering', async () => {
    pool = createDb()
    const tasks = new PostgresTaskHistoryStorage(pool)
    await tasks.save({
      id: 'task-1',
      ownerId: 'user-a',
      task: 'Task',
      status: 'done',
      steps: [],
      results: [],
      currentStepIndex: -1,
      actionCount: 0,
      createdAt: new Date().toISOString()
    })
    const storage = new PostgresArtifactStorage(pool)

    await storage.save({
      id: 'artifact-1',
      ownerId: 'user-a',
      taskId: 'task-1',
      fileName: 'shot.png',
      mimeType: 'image/png',
      size: 12,
      storageKey: 'tasks/task-1/artifacts/shot.png',
      provider: 'local',
      createdAt: Date.now()
    })

    expect(await storage.get('artifact-1')).toMatchObject({ taskId: 'task-1' })
    expect(await storage.listByTask('task-1')).toHaveLength(1)
    expect(await storage.listByTask('other')).toHaveLength(0)

    await storage.deleteByTask('task-1')
    expect(await storage.list()).toHaveLength(0)
  })

  it('preserves data across storage instances', async () => {
    pool = createDb()
    const first = new PostgresTaskHistoryStorage(pool)
    await first.save({
      id: 'persisted',
      ownerId: 'user-a',
      task: 'Persist',
      status: 'done',
      steps: [],
      results: [],
      currentStepIndex: -1,
      actionCount: 0,
      createdAt: new Date().toISOString()
    })

    const second = new PostgresTaskHistoryStorage(pool)
    expect(await second.get('persisted')).toMatchObject({ id: 'persisted' })
  })

  it('migrates task and artifact data from JSON storage', async () => {
    pool = createDb()
    const dir = await (await import('node:fs/promises')).mkdtemp(
      (await import('node:os')).tmpdir() + '/pg-migrate-'
    )
    const jsonTasks = new TaskHistoryStorage(dir)
    const jsonArtifacts = new ArtifactStorage(dir)
    await jsonTasks.save({
      id: 'json-task',
      ownerId: 'user-b',
      task: 'JSON task',
      status: 'done',
      steps: [],
      results: [],
      currentStepIndex: -1,
      actionCount: 0,
      createdAt: new Date().toISOString()
    })
    await jsonArtifacts.save({
      id: 'json-artifact',
      ownerId: 'user-b',
      taskId: 'json-task',
      fileName: 'file.txt',
      mimeType: 'text/plain',
      size: 4,
      storageKey: 'tasks/json-task/artifacts/file.txt',
      provider: 'local',
      createdAt: Date.now()
    })

    const pgTasks = new PostgresTaskHistoryStorage(pool)
    const pgArtifacts = new PostgresArtifactStorage(pool)
    await migrateTaskHistoryFromJson(jsonTasks, pgTasks)
    await migrateArtifactsFromJson(jsonArtifacts, pgArtifacts)

    expect(await pgTasks.get('json-task')).toMatchObject({ ownerId: 'user-b' })
    expect(await pgArtifacts.get('json-artifact')).toMatchObject({ taskId: 'json-task' })
  })
})
