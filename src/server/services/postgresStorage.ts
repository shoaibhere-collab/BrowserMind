import { Pool } from 'pg'
import type {
  StoredTask,
  StoredArtifact,
  TaskHistoryStore,
  ArtifactStore
} from './jsonStorage.js'

export type SqlQueryable = {
  query(text: string, params?: unknown[]): Promise<{ rows: any[] }>
  connect?(): Promise<{
    query(text: string, params?: unknown[]): Promise<{ rows: any[] }>
    release(): void
  }>
  end?(): Promise<void>
}

export function isPostgresEnabled(): boolean {
  return (
    process.env.DB_PROVIDER?.toLowerCase() === 'postgres' ||
    Boolean(process.env.DATABASE_URL || process.env.POSTGRES_URL)
  )
}

const migrationPromises = new WeakMap<object, Promise<void>>()

export async function runMigrations(db: SqlQueryable): Promise<void> {
  const key = db as object
  const existingPromise = migrationPromises.get(key)
  if (existingPromise) {
    return existingPromise
  }

  const promise = (async () => {
    try {
      const existing = await db.query(
        "SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'users'"
      )
      if (existing.rows.length > 0) {
        return
      }
    } catch {
      // Fall through to CREATE TABLE.
    }
    await db.query(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `)

    await db.query(`
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      task TEXT NOT NULL,
      status TEXT NOT NULL,
      steps JSONB NOT NULL DEFAULT '[]'::jsonb,
      result JSONB,
      results JSONB NOT NULL DEFAULT '[]'::jsonb,
      current_step_index INTEGER NOT NULL DEFAULT -1,
      action_count INTEGER NOT NULL DEFAULT 0,
      limits JSONB,
      started_at BIGINT,
      finished_at BIGINT,
      error TEXT,
      cancelled BOOLEAN NOT NULL DEFAULT FALSE,
      pending_approval JSONB,
      approval JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `)

    await db.query(`
    CREATE TABLE IF NOT EXISTS artifacts (
      id TEXT PRIMARY KEY,
      owner_id TEXT,
      task_id TEXT NOT NULL,
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size BIGINT NOT NULL DEFAULT 0,
      storage_key TEXT NOT NULL,
      provider TEXT NOT NULL,
      kind TEXT,
      created_at BIGINT,
      updated_at BIGINT
    )
  `)

    await db.query('CREATE INDEX IF NOT EXISTS idx_tasks_owner_id ON tasks(owner_id)')
    await db.query('CREATE INDEX IF NOT EXISTS idx_artifacts_task_id ON artifacts(task_id)')
    await db.query('CREATE INDEX IF NOT EXISTS idx_artifacts_owner_id ON artifacts(owner_id)')

  const foreignKeys = [
    'ALTER TABLE tasks ADD CONSTRAINT tasks_owner_id_fk FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE',
    'ALTER TABLE artifacts ADD CONSTRAINT artifacts_task_id_fk FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE',
    'ALTER TABLE artifacts ADD CONSTRAINT artifacts_owner_id_fk FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE SET NULL'
  ]
  for (const statement of foreignKeys) {
    try {
      await db.query(statement)
    } catch {
      // Ignore unsupported or already-existing constraints.
    }
  }
  })()

  migrationPromises.set(key, promise)
  return promise
}

function toJson(value: unknown): unknown {
  if (value === undefined) {
    return null
  }
  return value
}

function toIso(value: unknown): string | undefined {
  if (value instanceof Date) {
    return value.toISOString()
  }
  if (typeof value === 'string') {
    return value
  }
  return undefined
}

function rowToTask(row: any): StoredTask {
  return {
    id: row.id,
    ownerId: row.owner_id,
    task: row.task,
    status: row.status,
    steps: Array.isArray(row.steps) ? row.steps : [],
    result: row.result ?? undefined,
    results: Array.isArray(row.results) ? row.results : [],
    currentStepIndex:
      typeof row.current_step_index === 'number' ? row.current_step_index : -1,
    actionCount: typeof row.action_count === 'number' ? row.action_count : 0,
    limits: row.limits ?? undefined,
    startedAt: typeof row.started_at === 'number' ? row.started_at : null,
    finishedAt: typeof row.finished_at === 'number' ? row.finished_at : null,
    error: typeof row.error === 'string' ? row.error : null,
    cancelled: row.cancelled === true,
    pendingApproval: row.pending_approval ?? null,
    approval: row.approval ?? null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at)
  }
}

function rowToArtifact(row: any): StoredArtifact {
  return {
    id: row.id,
    ownerId: row.owner_id ?? undefined,
    taskId: row.task_id,
    fileName: row.file_name,
    mimeType: row.mime_type,
    size: typeof row.size === 'string' ? Number(row.size) : row.size,
    storageKey: row.storage_key,
    provider: row.provider,
    kind: row.kind ?? undefined,
    createdAt: typeof row.created_at === 'number' ? row.created_at : Date.now(),
    updatedAt: typeof row.updated_at === 'number' ? row.updated_at : undefined
  }
}

export class PostgresTaskHistoryStorage {
  private migrationPromise: Promise<void>

  constructor(private readonly db: SqlQueryable) {
    this.migrationPromise = runMigrations(db).catch((error) => {
      throw error
    })
  }

  private async ready(): Promise<void> {
    await this.migrationPromise
  }

  async list(): Promise<StoredTask[]> {
    await this.ready()
    const result = await this.db.query('SELECT * FROM tasks ORDER BY created_at ASC')
    return result.rows.map(rowToTask)
  }

  async get(id: string): Promise<StoredTask | undefined> {
    await this.ready()
    const result = await this.db.query('SELECT * FROM tasks WHERE id = $1', [id])
    return result.rows[0] ? rowToTask(result.rows[0]) : undefined
  }

  async save(entry: StoredTask): Promise<void> {
    await this.ready()
    const ownerId = entry.ownerId || 'anonymous'
    const run = async (query: (text: string, params?: unknown[]) => Promise<{ rows: any[] }>) => {
      await query(
        'INSERT INTO users (id) VALUES ($1) ON CONFLICT (id) DO NOTHING',
        [ownerId]
      )
      await query(
      `INSERT INTO tasks (
        id, owner_id, task, status, steps, result, results,
        current_step_index, action_count, limits, started_at, finished_at,
        error, cancelled, pending_approval, approval, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb,
        $8, $9, $10::jsonb, $11, $12, $13, $14, $15::jsonb, $16::jsonb, NOW(), NOW()
      )
      ON CONFLICT (id) DO UPDATE SET
        owner_id = EXCLUDED.owner_id,
        task = EXCLUDED.task,
        status = EXCLUDED.status,
        steps = EXCLUDED.steps,
        result = EXCLUDED.result,
        results = EXCLUDED.results,
        current_step_index = EXCLUDED.current_step_index,
        action_count = EXCLUDED.action_count,
        limits = EXCLUDED.limits,
        started_at = EXCLUDED.started_at,
        finished_at = EXCLUDED.finished_at,
        error = EXCLUDED.error,
        cancelled = EXCLUDED.cancelled,
        pending_approval = EXCLUDED.pending_approval,
        approval = EXCLUDED.approval,
        updated_at = NOW()`,
      [
        entry.id,
        ownerId,
        entry.task,
        entry.status,
        JSON.stringify(entry.steps ?? []),
        entry.result === undefined ? null : JSON.stringify(entry.result),
        JSON.stringify(entry.results ?? []),
        entry.currentStepIndex ?? -1,
        entry.actionCount ?? 0,
        entry.limits === undefined ? null : JSON.stringify(entry.limits),
        entry.startedAt ?? null,
        entry.finishedAt ?? null,
        entry.error ?? null,
        entry.cancelled === true,
        toJson(entry.pendingApproval) === null
          ? null
          : JSON.stringify(entry.pendingApproval),
        toJson(entry.approval) === null ? null : JSON.stringify(entry.approval)
      ]
    )
    }
    await this.runInTransaction(run)
  }

  private async runInTransaction(
    work: (query: (text: string, params?: unknown[]) => Promise<{ rows: any[] }>) => Promise<void>
  ): Promise<void> {
    if (typeof this.db.connect === 'function') {
      const client = await this.db.connect()
      try {
        await client.query('BEGIN')
        await work((text, params) => client.query(text, params))
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {})
        throw error
      } finally {
        client.release()
      }
    } else {
      await work((text, params) => this.db.query(text, params))
    }
  }

  async delete(id: string): Promise<void> {
    await this.ready()
    await this.db.query('DELETE FROM tasks WHERE id = $1', [id])
  }

  async clear(): Promise<void> {
    await this.ready()
    await this.db.query('DELETE FROM artifacts')
    await this.db.query('DELETE FROM tasks')
  }

  async close(): Promise<void> {
    if (typeof this.db.end === 'function') {
      await this.db.end()
    }
  }
}

export class PostgresArtifactStorage {
  private migrationPromise: Promise<void>

  constructor(private readonly db: SqlQueryable) {
    this.migrationPromise = runMigrations(db).catch((error) => {
      throw error
    })
  }

  private async ready(): Promise<void> {
    await this.migrationPromise
  }

  async list(): Promise<StoredArtifact[]> {
    await this.ready()
    const result = await this.db.query('SELECT * FROM artifacts ORDER BY created_at ASC')
    return result.rows.map(rowToArtifact)
  }

  async listByTask(taskId: string): Promise<StoredArtifact[]> {
    await this.ready()
    const result = await this.db.query(
      'SELECT * FROM artifacts WHERE task_id = $1 ORDER BY created_at ASC',
      [taskId]
    )
    return result.rows.map(rowToArtifact)
  }

  async get(id: string): Promise<StoredArtifact | undefined> {
    await this.ready()
    const result = await this.db.query('SELECT * FROM artifacts WHERE id = $1', [id])
    return result.rows[0] ? rowToArtifact(result.rows[0]) : undefined
  }

  async save(entry: StoredArtifact): Promise<void> {
    await this.ready()
    const ownerId = entry.ownerId || 'anonymous'
    const run = async (query: (text: string, params?: unknown[]) => Promise<{ rows: any[] }>) => {
      await query(
        'INSERT INTO users (id) VALUES ($1) ON CONFLICT (id) DO NOTHING',
        [ownerId]
      )
      await query(
      `INSERT INTO artifacts (
        id, owner_id, task_id, file_name, mime_type, size,
        storage_key, provider, kind, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      ON CONFLICT (id) DO UPDATE SET
        owner_id = EXCLUDED.owner_id,
        task_id = EXCLUDED.task_id,
        file_name = EXCLUDED.file_name,
        mime_type = EXCLUDED.mime_type,
        size = EXCLUDED.size,
        storage_key = EXCLUDED.storage_key,
        provider = EXCLUDED.provider,
        kind = EXCLUDED.kind,
        updated_at = EXCLUDED.updated_at`,
      [
        entry.id,
        ownerId,
        entry.taskId,
        entry.fileName,
        entry.mimeType,
        entry.size,
        entry.storageKey,
        entry.provider,
        entry.kind ?? null,
        entry.createdAt ?? Date.now(),
        entry.updatedAt ?? Date.now()
      ]
    )
    }
    await this.runInTransaction(run)
  }

  private async runInTransaction(
    work: (query: (text: string, params?: unknown[]) => Promise<{ rows: any[] }>) => Promise<void>
  ): Promise<void> {
    if (typeof this.db.connect === 'function') {
      const client = await this.db.connect()
      try {
        await client.query('BEGIN')
        await work((text, params) => client.query(text, params))
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {})
        throw error
      } finally {
        client.release()
      }
    } else {
      await work((text, params) => this.db.query(text, params))
    }
  }

  async delete(id: string): Promise<void> {
    await this.ready()
    await this.db.query('DELETE FROM artifacts WHERE id = $1', [id])
  }

  async deleteByTask(taskId: string): Promise<void> {
    await this.ready()
    await this.db.query('DELETE FROM artifacts WHERE task_id = $1', [taskId])
  }

  async clear(): Promise<void> {
    await this.ready()
    await this.db.query('DELETE FROM artifacts')
  }

  async close(): Promise<void> {
    if (typeof this.db.end === 'function') {
      await this.db.end()
    }
  }
}

let defaultPool: Pool | null = null

export function getDefaultPool(): Pool {
  if (!defaultPool) {
    defaultPool = createPostgresPool()
  }
  return defaultPool
}

export async function migrateTaskHistoryFromJson(
  source: TaskHistoryStore,
  target: PostgresTaskHistoryStorage
): Promise<void> {
  const items = await source.list()
  for (const item of items) {
    await target.save(item)
  }
}

export async function migrateArtifactsFromJson(
  source: ArtifactStore,
  target: PostgresArtifactStorage
): Promise<void> {
  const items = await source.list()
  for (const item of items) {
    await target.save(item)
  }
}

export function createPostgresPool(): Pool {
  const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL
  if (!connectionString) {
    throw new Error('DATABASE_URL or POSTGRES_URL is required for PostgreSQL storage')
  }
  return new Pool({ connectionString })
}
