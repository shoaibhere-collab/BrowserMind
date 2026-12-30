import { AsyncLocalStorage } from 'node:async_hooks'
import {
  mkdir,
  readFile,
  rename,
  unlink,
  writeFile
} from 'node:fs/promises'
import path from 'node:path'

export type JsonStorageOptions = {
  defaultValue?: unknown
  space?: number
}

export type JsonWriteOptions = {
  space?: number
}

export class JsonStorageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'JsonStorageError'
  }
}

const fileLocks = new Map<string, Promise<void>>()
const lockStorage = new AsyncLocalStorage<string>()

export async function withFileLock<T>(
  filePath: string,
  task: () => Promise<T>
): Promise<T> {
  if (lockStorage.getStore() === filePath) {
    return task()
  }

  const previous = fileLocks.get(filePath) ?? Promise.resolve()
  const resultPromise = previous.then(() => lockStorage.run(filePath, task))
  const cleanup = resultPromise.then(
    () => undefined,
    () => undefined
  )
  fileLocks.set(filePath, cleanup)

  try {
    return await resultPromise
  } finally {
    if (fileLocks.get(filePath) === cleanup) {
      fileLocks.delete(filePath)
    }
  }
}

function cloneValue<T>(value: T): T {
  if (value === undefined) {
    return value
  }
  return JSON.parse(JSON.stringify(value)) as T
}

async function ensureParentDirectory(filePath: string): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true })
}

async function preserveCorruptFile(filePath: string): Promise<string> {
  let candidate = `${filePath}.corrupt-${Date.now()}`
  let counter = 0
  while (true) {
    try {
      await readFile(candidate, 'utf8')
      counter += 1
      candidate = `${filePath}.corrupt-${Date.now()}-${counter}`
    } catch {
      break
    }
  }
  await rename(filePath, candidate)
  return candidate
}

export async function readJsonFile<T>(
  filePath: string,
  defaultValue?: T
): Promise<T> {
  try {
    const raw = await readFile(filePath, 'utf8')
    if (raw.trim().length === 0) {
      throw new SyntaxError('Empty JSON file')
    }
    return JSON.parse(raw) as T
  } catch (error) {
    const code = (error as { code?: string })?.code
    if (code === 'ENOENT') {
      return cloneValue(defaultValue as T)
    }

    if (error instanceof SyntaxError) {
      try {
        await preserveCorruptFile(filePath)
      } catch {
        // Keep the original file if it cannot be renamed.
      }
      console.warn(`Corrupt JSON at ${filePath}; starting fresh.`)
      if (defaultValue !== undefined) {
        await writeJsonFile(filePath, cloneValue(defaultValue))
      }
      return cloneValue(defaultValue as T)
    }

    throw error
  }
}

async function writeJsonFileUnlocked(
  filePath: string,
  value: unknown,
  options: JsonWriteOptions = {}
): Promise<void> {
  await ensureParentDirectory(filePath)
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random()
    .toString(16)
    .slice(2)}.tmp`

  try {
    await writeFile(
      tempPath,
      JSON.stringify(value, null, options.space ?? 2),
      'utf8'
    )
    await rename(tempPath, filePath)
  } catch (error) {
    await unlink(tempPath).catch(() => undefined)
    throw error
  }
}

export async function writeJsonFile(
  filePath: string,
  value: unknown,
  options: JsonWriteOptions = {}
): Promise<void> {
  await withFileLock(filePath, async () => {
    await writeJsonFileUnlocked(filePath, value, options)
  })
}

export async function deleteJsonFile(filePath: string): Promise<void> {
  try {
    await unlink(filePath)
  } catch (error) {
    const code = (error as { code?: string })?.code
    if (code !== 'ENOENT') {
      throw error
    }
  }
}

export class JsonStorage<T = unknown> {
  readonly filePath: string
  private readonly defaultValue: T | undefined
  private readonly space: number

  constructor(
    filePathOrOptions:
      | string
      | {
          filePath: string
          path?: string
          defaultValue?: T
          default?: T
          space?: number
        },
    defaultValue?: T,
    options?: { space?: number }
  ) {
    if (typeof filePathOrOptions === 'string') {
      this.filePath = filePathOrOptions
      this.defaultValue = defaultValue
      this.space = options?.space ?? 2
    } else {
      this.filePath = filePathOrOptions.filePath ?? filePathOrOptions.path ?? ''
      this.defaultValue =
        filePathOrOptions.defaultValue ?? filePathOrOptions.default ?? defaultValue
      this.space = filePathOrOptions.space ?? options?.space ?? 2
    }

    if (!this.filePath) {
      throw new JsonStorageError('filePath is required')
    }
  }

  async read(): Promise<T> {
    return readJsonFile(this.filePath, this.defaultValue)
  }

  async write(value: T): Promise<void> {
    await writeJsonFile(this.filePath, value, { space: this.space })
  }

  async update(
    updater: (current: T) => T | Promise<T>
  ): Promise<T> {
    return withFileLock(this.filePath, async () => {
      const current = await readJsonFile(this.filePath, this.defaultValue)
      const next = await updater(current)
      await writeJsonFileUnlocked(this.filePath, next, { space: this.space })
      return next
    })
  }

  async delete(): Promise<void> {
    await deleteJsonFile(this.filePath)
  }

  async exists(): Promise<boolean> {
    try {
      await readFile(this.filePath, 'utf8')
      return true
    } catch {
      return false
    }
  }
}

export type StoredApprovalDecision =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'cancelled'

export type StoredApprovalState = {
  approvalId: string
  taskId?: string
  stepIndex: number
  action: string
  target: string
  value?: string
  riskLevel?: string
  requiresApproval?: boolean
  requestedAt?: number
  decision: StoredApprovalDecision
  decidedAt?: number
}

export type StoredTaskLimits = {
  maxSteps?: number
  maxActions?: number
  maxDurationMs?: number
  maxRetries?: number
}

export type StoredTask = {
  id: string
  ownerId?: string
  task: string
  status: string
  createdAt?: string
  updatedAt?: string
  steps?: unknown[]
  result?: unknown
  error?: string | null
  currentStepIndex?: number
  actionCount?: number
  limits?: StoredTaskLimits
  startedAt?: number | null
  finishedAt?: number | null
  cancelled?: boolean
  results?: unknown[]
  pendingApproval?: StoredApprovalState | null
  approval?: StoredApprovalState | null
}

export interface TaskHistoryStore {
  list(): Promise<StoredTask[]>
  get(id: string): Promise<StoredTask | undefined>
  save(entry: StoredTask): Promise<void>
  delete(id: string): Promise<void>
  clear(): Promise<void>
  close?(): Promise<void>
}

export class TaskHistoryStorage implements TaskHistoryStore {
  readonly directory: string
  readonly filePath: string

  constructor(directoryOrFilePath?: string) {
    if (!directoryOrFilePath) {
      const dataDirectory = process.env.DATA_DIR || process.env.BROWSER_DATA_DIR
      this.directory = dataDirectory
        ? path.resolve(dataDirectory)
        : path.resolve(process.cwd(), 'data')
      this.filePath = path.join(this.directory, 'task-history.json')
      return
    }

    if (directoryOrFilePath.endsWith('.json')) {
      this.filePath = path.resolve(directoryOrFilePath)
      this.directory = path.dirname(this.filePath)
    } else {
      this.directory = path.resolve(directoryOrFilePath)
      this.filePath = path.join(this.directory, 'task-history.json')
    }
  }

  async list(): Promise<StoredTask[]> {
    const value = await readJsonFile(this.filePath, [])
    return Array.isArray(value) ? (value as StoredTask[]) : []
  }

  async get(id: string): Promise<StoredTask | undefined> {
    const items = await this.list()
    return items.find((item) => item.id === id)
  }

  async save(entry: StoredTask): Promise<void> {
    await withFileLock(this.filePath, async () => {
      const items = await readJsonFile(this.filePath, [])
      const list = Array.isArray(items) ? (items as StoredTask[]) : []
      const index = list.findIndex((item) => item.id === entry.id)
      const now = new Date().toISOString()
      const record = {
        ...entry,
        createdAt: entry.createdAt ?? now,
        updatedAt: now
      }

      if (index >= 0) {
        list[index] = { ...list[index], ...record }
      } else {
        list.push(record)
      }

      await writeJsonFileUnlocked(this.filePath, list, { space: 2 })
    })
  }

  async delete(id: string): Promise<void> {
    await withFileLock(this.filePath, async () => {
      const items = await readJsonFile(this.filePath, [])
      const list = Array.isArray(items) ? (items as StoredTask[]) : []
      await writeJsonFileUnlocked(
        this.filePath,
        list.filter((item) => item.id !== id),
        { space: 2 }
      )
    })
  }

  async clear(): Promise<void> {
    await writeJsonFile(this.filePath, [])
  }
}

export class SettingsStorage {
  readonly filePath: string

  constructor(filePath?: string) {
    const dataDirectory = process.env.DATA_DIR || process.env.BROWSER_DATA_DIR
    const defaultSettingsPath = dataDirectory
      ? path.resolve(dataDirectory, 'settings.json')
      : path.resolve(process.cwd(), 'data', 'settings.json')
    this.filePath =
      filePath && filePath.trim().length > 0
        ? path.resolve(filePath)
        : defaultSettingsPath
  }

  async read(): Promise<Record<string, unknown>> {
    const value = await readJsonFile(this.filePath, {})
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {}
  }

  async write(settings: Record<string, unknown>): Promise<void> {
    await writeJsonFile(this.filePath, settings)
  }

  async patch(settings: Record<string, unknown>): Promise<Record<string, unknown>> {
    return withFileLock(this.filePath, async () => {
      const current = await readJsonFile(this.filePath, {})
      const base =
        current && typeof current === 'object' && !Array.isArray(current)
          ? (current as Record<string, unknown>)
          : {}
      const next = { ...base, ...settings }
      await writeJsonFileUnlocked(this.filePath, next, { space: 2 })
      return next
    })
  }

  async delete(): Promise<void> {
    await deleteJsonFile(this.filePath)
  }

  async getValue(key: string): Promise<unknown> {
    const settings = await this.read()
    return settings[key]
  }

  async setValue(key: string, value: unknown): Promise<void> {
    await this.patch({ [key]: value })
  }
}

export const JsonFileStorage = JsonStorage
export const JsonStore = JsonStorage
export const LocalJsonStorage = JsonStorage

export const createJsonStorage = <T = unknown>(
  filePathOrOptions:
    | string
    | {
        filePath: string
        path?: string
        defaultValue?: T
        default?: T
        space?: number
      },
  defaultValue?: T,
  options?: { space?: number }
): JsonStorage<T> => new JsonStorage<T>(filePathOrOptions, defaultValue, options)

export const createJsonStore = createJsonStorage
export const createLocalJsonStorage = createJsonStorage

export async function readJson<T>(filePath: string, defaultValue?: T): Promise<T> {
  return readJsonFile(filePath, defaultValue)
}

export async function writeJson(filePath: string, value: unknown, options?: JsonWriteOptions): Promise<void> {
  return writeJsonFile(filePath, value, options)
}

export const readJsonSafe = readJsonFile
export const writeJsonSafe = writeJsonFile
export const writeJsonAtomic = writeJsonFile
export const atomicWriteJson = writeJsonFile
export const readJsonAtomic = readJsonFile

export const jsonStorage = {
  readJsonFile,
  writeJsonFile,
  deleteJsonFile,
  withFileLock,
  createJsonStorage,
  JsonStorage
}

export const localJsonStorage = jsonStorage
export const storage = jsonStorage

export const defaultDataDirectory = path.resolve(process.cwd(), 'data')
import { isPostgresEnabled, getDefaultPool } from './postgresStorage.js'

let taskHistoryStorageInstance: TaskHistoryStore
if (isPostgresEnabled()) {
  const { PostgresTaskHistoryStorage } = await import('./postgresStorage.js')
  taskHistoryStorageInstance = new PostgresTaskHistoryStorage(getDefaultPool())
} else {
  taskHistoryStorageInstance = new TaskHistoryStorage()
}
export const taskHistoryStorage = taskHistoryStorageInstance
export const settingsStorage = new SettingsStorage()

export type StoredArtifact = {
  id: string
  ownerId?: string
  taskId: string
  fileName: string
  mimeType: string
  size: number
  storageKey: string
  provider: string
  createdAt: number
  updatedAt?: number
  kind?: string
}

export interface ArtifactStore {
  list(): Promise<StoredArtifact[]>
  listByTask(taskId: string): Promise<StoredArtifact[]>
  get(id: string): Promise<StoredArtifact | undefined>
  save(entry: StoredArtifact): Promise<void>
  delete(id: string): Promise<void>
  deleteByTask(taskId: string): Promise<void>
  clear(): Promise<void>
  close?(): Promise<void>
}

export class ArtifactStorage implements ArtifactStore {
  readonly filePath: string

  constructor(filePathOrDirectory?: string) {
    if (!filePathOrDirectory || filePathOrDirectory.trim().length === 0) {
      const dataDirectory = process.env.DATA_DIR || process.env.BROWSER_DATA_DIR
      this.filePath = dataDirectory
        ? path.resolve(dataDirectory, 'artifacts.json')
        : path.resolve(process.cwd(), 'data', 'artifacts.json')
      return
    }
    if (filePathOrDirectory.endsWith('.json')) {
      this.filePath = path.resolve(filePathOrDirectory)
      return
    }
    this.filePath = path.resolve(filePathOrDirectory, 'artifacts.json')
  }

  async list(): Promise<StoredArtifact[]> {
    const value = await readJsonFile(this.filePath, [])
    return Array.isArray(value) ? (value as StoredArtifact[]) : []
  }

  async listByTask(taskId: string): Promise<StoredArtifact[]> {
    const items = await this.list()
    return items.filter((item) => item.taskId === taskId)
  }

  async get(id: string): Promise<StoredArtifact | undefined> {
    const items = await this.list()
    return items.find((item) => item.id === id)
  }

  async save(entry: StoredArtifact): Promise<void> {
    await withFileLock(this.filePath, async () => {
      const items = await readJsonFile(this.filePath, [])
      const list = Array.isArray(items) ? (items as StoredArtifact[]) : []
      const index = list.findIndex((item) => item.id === entry.id)
      const now = Date.now()
      const record = {
        ...entry,
        createdAt: entry.createdAt || now,
        updatedAt: now
      }
      if (index >= 0) {
        list[index] = { ...list[index], ...record }
      } else {
        list.push(record)
      }
      await writeJsonFileUnlocked(this.filePath, list, { space: 2 })
    })
  }

  async delete(id: string): Promise<void> {
    await withFileLock(this.filePath, async () => {
      const items = await readJsonFile(this.filePath, [])
      const list = Array.isArray(items) ? (items as StoredArtifact[]) : []
      await writeJsonFileUnlocked(
        this.filePath,
        list.filter((item) => item.id !== id),
        { space: 2 }
      )
    })
  }

  async deleteByTask(taskId: string): Promise<void> {
    await withFileLock(this.filePath, async () => {
      const items = await readJsonFile(this.filePath, [])
      const list = Array.isArray(items) ? (items as StoredArtifact[]) : []
      await writeJsonFileUnlocked(
        this.filePath,
        list.filter((item) => item.taskId !== taskId),
        { space: 2 }
      )
    })
  }

  async clear(): Promise<void> {
    await writeJsonFile(this.filePath, [])
  }
}
