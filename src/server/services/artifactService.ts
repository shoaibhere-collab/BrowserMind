import { randomUUID } from 'node:crypto'
import {
  ArtifactStorage,
  type ArtifactStore,
  type StoredArtifact
} from './jsonStorage.js'
import {
  createStorageProvider,
  type StorageProvider
} from './storageProvider.js'
import { isPostgresEnabled, getDefaultPool } from './postgresStorage.js'

export type ArtifactRecord = StoredArtifact

export type CreateArtifactInput = {
  taskId: string
  ownerId?: string
  fileName: string
  mimeType?: string
  data?: Buffer | Uint8Array | string
  content?: Buffer | Uint8Array | string
  text?: string
  base64?: string
  kind?: string
  storageProvider?: StorageProvider
}

export type ArtifactServiceOptions = {
  storageProvider?: StorageProvider
  metadataStorage?: ArtifactStore
}

export class ArtifactService {
  readonly provider: StorageProvider
  readonly metadata: ArtifactStore

  constructor(options: ArtifactServiceOptions = {}) {
    this.provider = options.storageProvider ?? createStorageProvider()
    this.metadata = options.metadataStorage ?? defaultArtifactMetadata
  }

  async list(taskId: string): Promise<ArtifactRecord[]> {
    return this.metadata.listByTask(taskId)
  }

  async get(id: string): Promise<ArtifactRecord | undefined> {
    return this.metadata.get(id)
  }

  async getForTask(taskId: string, id: string): Promise<ArtifactRecord | undefined> {
    const record = await this.metadata.get(id)
    if (!record || record.taskId !== taskId) {
      return undefined
    }
    return record
  }

  async create(input: CreateArtifactInput): Promise<ArtifactRecord> {
    const id = randomUUID()
    const fileName = sanitizeFileName(input.fileName)
    const mimeType = input.mimeType || mimeTypeFromFileName(fileName)
    const raw =
      input.data ?? input.content ?? input.text ?? input.base64 ?? ''
    const data = toBuffer(raw)
    const provider = input.storageProvider ?? this.provider
    const storageKey = `tasks/${input.taskId}/artifacts/${id}-${fileName}`

    await provider.save(storageKey, data, { contentType: mimeType })

    const record: ArtifactRecord = {
      id,
      ownerId: input.ownerId || 'anonymous',
      taskId: input.taskId,
      fileName,
      mimeType,
      size: data.length,
      storageKey,
      provider: provider.name,
      createdAt: Date.now(),
      kind: input.kind ?? 'file'
    }

    await this.metadata.save(record)
    return record
  }

  async readBuffer(id: string): Promise<Buffer> {
    const record = await this.metadata.get(id)
    if (!record) {
      throw new Error('artifact not found')
    }
    const provider = this.provider
    return provider.get(record.storageKey)
  }

  async readBufferForTask(taskId: string, id: string): Promise<Buffer> {
    const record = await this.getForTask(taskId, id)
    if (!record) {
      throw new Error('artifact not found')
    }
    return this.provider.get(record.storageKey)
  }

  async delete(id: string): Promise<boolean> {
    const record = await this.metadata.get(id)
    if (!record) {
      return false
    }
    await this.provider.delete(record.storageKey)
    await this.metadata.delete(id)
    return true
  }

  async upload(input: CreateArtifactInput) {
    return this.create(input)
  }
  async download(id: string) {
    return this.readBuffer(id)
  }
  async remove(id: string) {
    return this.delete(id)
  }
  async getArtifact(id: string) {
    return this.get(id)
  }

  async deleteForTask(taskId: string, id: string): Promise<boolean> {
    const record = await this.getForTask(taskId, id)
    if (!record) {
      return false
    }
    await this.provider.delete(record.storageKey)
    await this.metadata.delete(id)
    return true
  }

  async deleteByTask(taskId: string): Promise<void> {
    const records = await this.metadata.listByTask(taskId)
    for (const record of records) {
      await this.provider.delete(record.storageKey).catch(() => undefined)
      await this.metadata.delete(record.id).catch(() => undefined)
    }
  }
}

let defaultArtifactMetadata: any
if (isPostgresEnabled()) {
  const { PostgresArtifactStorage } = await import('./postgresStorage.js')
  defaultArtifactMetadata = new PostgresArtifactStorage(getDefaultPool())
} else {
  defaultArtifactMetadata = new ArtifactStorage()
}
export const artifactService = new ArtifactService({ metadataStorage: defaultArtifactMetadata })

// Aliases for compatibility.
export const ArtifactServiceAlias = ArtifactService
export const ArtifactManager = ArtifactService
export const artifactManager = artifactService
export const artifacts = artifactService
export const createArtifactService = (options?: ArtifactServiceOptions) =>
  new ArtifactService(options)
export const createArtifactManager = createArtifactService
export const createArtifactStorage = (dir?: string) => new ArtifactStorage(dir)

function sanitizeFileName(name: string): string {
  const base = String(name || 'artifact').trim()
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '')
  return cleaned.length > 0 ? cleaned : `artifact-${Date.now()}`
}

function mimeTypeFromFileName(fileName: string): string {
  const lower = fileName.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.svg')) return 'image/svg+xml'
  if (lower.endsWith('.pdf')) return 'application/pdf'
  if (lower.endsWith('.csv')) return 'text/csv'
  if (lower.endsWith('.json')) return 'application/json'
  if (lower.endsWith('.txt')) return 'text/plain'
  if (lower.endsWith('.html')) return 'text/html'
  return 'application/octet-stream'
}

function toBuffer(data: Buffer | Uint8Array | string): Buffer {
  if (Buffer.isBuffer(data)) {
    return data
  }
  if (data instanceof Uint8Array) {
    return Buffer.from(data)
  }
  if (typeof data === 'string') {
    const trimmed = data.trim()
    if (isBase64(trimmed)) {
      return Buffer.from(trimmed, 'base64')
    }
    return Buffer.from(data, 'utf8')
  }
  return Buffer.from(JSON.stringify(data), 'utf8')
}

function isBase64(value: string): boolean {
  if (value.length === 0 || value.length % 4 !== 0) {
    return false
  }
  return /^[A-Za-z0-9+/\r\n]+=*$/.test(value)
}

export default artifactService
