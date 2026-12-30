import fs from 'node:fs/promises'
import path from 'node:path'

import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand
} from '@aws-sdk/client-s3'

export type StorageObjectMetadata = {
  contentType?: string
  cacheControl?: string
}

export type StoredStorageObject = {
  key: string
  size: number
  provider: string
}

export interface StorageProvider {
  readonly name: string
  save(
    key: string,
    data: Buffer | Uint8Array,
    metadata?: StorageObjectMetadata
  ): Promise<StoredStorageObject>
  get(key: string): Promise<Buffer>
  delete(key: string): Promise<void>
  exists(key: string): Promise<boolean>
}

function safeJoin(base: string, key: string): string {
  const normalized = key.replace(/\\/g, '/').replace(/^\/+/, '')
  const resolved = path.resolve(base, normalized)
  if (!resolved.startsWith(base + path.sep) && resolved !== base) {
    throw new Error('Storage key is outside the storage root')
  }
  return resolved
}

export class LocalStorageProvider implements StorageProvider {
  readonly name = 'local'
  readonly baseDirectory: string

  constructor(baseDirectory?: string) {
    this.baseDirectory = path.resolve(
      baseDirectory ||
        process.env.STORAGE_LOCAL_DIR ||
        process.env.BROWSER_STORAGE_DIR ||
        path.resolve(process.cwd(), 'data', 'storage')
    )
  }

  private resolve(key: string): string {
    return safeJoin(this.baseDirectory, key)
  }

  async save(
    key: string,
    data: Buffer | Uint8Array,
    _metadata?: StorageObjectMetadata
  ): Promise<StoredStorageObject> {
    const filePath = this.resolve(key)
    await fs.mkdir(path.dirname(filePath), { recursive: true })
    await fs.writeFile(filePath, data)
    return { key, size: data.length, provider: this.name }
  }

  async get(key: string): Promise<Buffer> {
    return fs.readFile(this.resolve(key))
  }

  async delete(key: string): Promise<void> {
    try {
      await fs.unlink(this.resolve(key))
    } catch (error) {
      const code = (error as { code?: string })?.code
      if (code !== 'ENOENT') {
        throw error
      }
    }
  }

  async exists(key: string): Promise<boolean> {
    try {
      await fs.access(this.resolve(key))
      return true
    } catch {
      return false
    }
  }

  async put(key: string, data: Buffer | Uint8Array, metadata?: StorageObjectMetadata) {
    return this.save(key, data, metadata)
  }
  async read(key: string) {
    return this.get(key)
  }
  async remove(key: string) {
    return this.delete(key)
  }
  async upload(key: string, data: Buffer | Uint8Array, metadata?: StorageObjectMetadata) {
    return this.save(key, data, metadata)
  }
  async download(key: string) {
    return this.get(key)
  }
}

export type CloudStorageCredentials = {
  accessKeyId: string
  secretAccessKey: string
  sessionToken?: string
}

export type S3ClientLike = {
  send: (command: any) => Promise<any>
}

export type CloudStorageProviderOptions = {
  bucket?: string
  region?: string
  endpoint?: string
  credentials?: CloudStorageCredentials
  forcePathStyle?: boolean
  client?: S3ClientLike
}

function envBoolean(value: string | undefined): boolean | undefined {
  if (value === undefined || value.trim().length === 0) {
    return undefined
  }
  const normalized = value.trim().toLowerCase()
  if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
    return true
  }
  if (normalized === 'false' || normalized === '0' || normalized === 'no') {
    return false
  }
  return undefined
}

function resolveBucket(options?: CloudStorageProviderOptions): string | undefined {
  return (
    options?.bucket ||
    process.env.S3_BUCKET ||
    process.env.AWS_S3_BUCKET ||
    process.env.S3_BUCKET_NAME
  )
}

function resolveRegion(options?: CloudStorageProviderOptions): string {
  return (
    options?.region ||
    process.env.S3_REGION ||
    process.env.AWS_REGION ||
    process.env.AWS_DEFAULT_REGION ||
    'us-east-1'
  )
}

function resolveEndpoint(options?: CloudStorageProviderOptions): string | undefined {
  return options?.endpoint || process.env.S3_ENDPOINT || process.env.AWS_ENDPOINT_URL
}

function resolveCredentials(
  options?: CloudStorageProviderOptions
): CloudStorageCredentials | undefined {
  if (options?.credentials) {
    return options.credentials
  }
  const accessKeyId =
    process.env.S3_ACCESS_KEY_ID || process.env.AWS_ACCESS_KEY_ID
  const secretAccessKey =
    process.env.S3_SECRET_ACCESS_KEY || process.env.AWS_SECRET_ACCESS_KEY
  if (accessKeyId && secretAccessKey) {
    return {
      accessKeyId,
      secretAccessKey,
      sessionToken:
        process.env.S3_SESSION_TOKEN || process.env.AWS_SESSION_TOKEN
    }
  }
  return undefined
}

function resolveForcePathStyle(
  options?: CloudStorageProviderOptions
): boolean | undefined {
  if (options?.forcePathStyle !== undefined) {
    return options.forcePathStyle
  }
  return envBoolean(process.env.S3_FORCE_PATH_STYLE)
}

function isNotFoundError(error: unknown): boolean {
  const candidate = error as {
    name?: string
    Code?: string
    code?: string
    $metadata?: { httpStatusCode?: number }
  }
  if (candidate?.$metadata?.httpStatusCode === 404) {
    return true
  }
  const code = candidate?.name || candidate?.Code || candidate?.code
  return (
    code === 'NotFound' ||
    code === 'NoSuchKey' ||
    code === '404' ||
    code === 'NoSuchBucket'
  )
}

function toBuffer(data: unknown): Buffer {
  if (Buffer.isBuffer(data)) {
    return data
  }
  if (data instanceof Uint8Array) {
    return Buffer.from(data)
  }
  if (typeof data === 'string') {
    return Buffer.from(data, 'utf8')
  }
  return Buffer.from(JSON.stringify(data), 'utf8')
}

export class CloudStorageProvider implements StorageProvider {
  readonly name = 'cloud'
  readonly bucket?: string
  readonly region: string
  readonly endpoint?: string
  readonly forcePathStyle?: boolean
  private readonly client: S3ClientLike | null
  private readonly credentials?: CloudStorageCredentials
  private readonly configured: boolean
  private readonly configurationError?: string

  constructor(options: CloudStorageProviderOptions = {}) {
    this.bucket = resolveBucket(options)
    this.region = resolveRegion(options)
    this.endpoint = resolveEndpoint(options)
    this.credentials = resolveCredentials(options)
    this.forcePathStyle = resolveForcePathStyle(options)

    if (options.client) {
      this.client = options.client
      this.configured = true
      return
    }

    if (!this.bucket) {
      this.client = null
      this.configured = false
      this.configurationError = 'S3_BUCKET is required for cloud storage'
      return
    }

    if (!this.credentials) {
      this.client = null
      this.configured = false
      this.configurationError =
        'S3 credentials are required for cloud storage (set S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY)'
      return
    }

    this.client = new S3Client({
      region: this.region,
      endpoint: this.endpoint,
      credentials: this.credentials,
      forcePathStyle: this.forcePathStyle
    })
    this.configured = true
  }

  private ensureConfigured(): { client: S3ClientLike; bucket: string } {
    if (!this.configured || !this.client || !this.bucket) {
      throw new Error(
        this.configurationError ||
          'Cloud storage is not configured. Set S3_BUCKET and S3 credentials.'
      )
    }
    return { client: this.client, bucket: this.bucket }
  }

  async save(
    key: string,
    data: Buffer | Uint8Array,
    metadata?: StorageObjectMetadata
  ): Promise<StoredStorageObject> {
    const { client, bucket } = this.ensureConfigured()
    const body = toBuffer(data)
    try {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: body,
          ContentType: metadata?.contentType,
          CacheControl: metadata?.cacheControl
        })
      )
    } catch (error) {
      throw new Error(
        `Cloud storage upload failed: ${error instanceof Error ? error.message : String(error)}`
      )
    }
    return { key, size: body.length, provider: this.name }
  }

  async get(key: string): Promise<Buffer> {
    const { client, bucket } = this.ensureConfigured()
    let response: any
    try {
      response = await client.send(
        new GetObjectCommand({ Bucket: bucket, Key: key })
      )
    } catch (error) {
      throw new Error(
        `Cloud storage download failed: ${error instanceof Error ? error.message : String(error)}`
      )
    }

    const body = response?.Body
    if (!body) {
      throw new Error('Cloud storage download failed: empty response body')
    }
    if (typeof body.transformToByteArray === 'function') {
      return Buffer.from(await body.transformToByteArray())
    }
    if (typeof body.transformToBuffer === 'function') {
      return Buffer.from(await body.transformToBuffer())
    }
    // Fallback for stream-like bodies.
    const chunks: Buffer[] = []
    for await (const chunk of body) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }
    return Buffer.concat(chunks)
  }

  async delete(key: string): Promise<void> {
    const { client, bucket } = this.ensureConfigured()
    try {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }))
    } catch (error) {
      if (isNotFoundError(error)) {
        return
      }
      throw new Error(
        `Cloud storage delete failed: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }

  async exists(key: string): Promise<boolean> {
    const { client, bucket } = this.ensureConfigured()
    try {
      await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }))
      return true
    } catch (error) {
      if (isNotFoundError(error)) {
        return false
      }
      throw new Error(
        `Cloud storage exists check failed: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }

  async getSignedUrl(key: string, expiresIn = 300): Promise<string> {
    const { bucket } = this.ensureConfigured()
    if (!this.client) {
      throw new Error('Cloud storage client is not available')
    }
    try {
      const presigner = await import('@aws-sdk/s3-request-presigner')
      const { GetObjectCommand: GetCmd } = await import('@aws-sdk/client-s3')
      return await presigner.getSignedUrl(
        this.client as any,
        new GetCmd({ Bucket: bucket, Key: key }),
        { expiresIn }
      )
    } catch (error) {
      throw new Error(
        `Cloud storage signed URL failed: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }

  // Compatibility aliases used elsewhere in the codebase.
  async put(key: string, data: Buffer | Uint8Array, metadata?: StorageObjectMetadata) {
    return this.save(key, data, metadata)
  }
  async read(key: string) {
    return this.get(key)
  }
  async remove(key: string) {
    return this.delete(key)
  }
  async upload(key: string, data: Buffer | Uint8Array, metadata?: StorageObjectMetadata) {
    return this.save(key, data, metadata)
  }
  async download(key: string) {
    return this.get(key)
  }
}

export function createStorageProvider(): StorageProvider {
  const requested = (process.env.STORAGE_PROVIDER || 'local').toLowerCase()
  if (requested === 'local' || requested === 'filesystem' || requested === 'disk') {
    return new LocalStorageProvider()
  }
  if (requested === 's3' || requested === 'cloud' || requested === 'object' || requested === 'r2') {
    return new CloudStorageProvider()
  }
  throw new Error(`Unsupported STORAGE_PROVIDER: ${requested}`)
}

export const storageProvider = createStorageProvider()

export const localStorageProvider =
  storageProvider instanceof LocalStorageProvider
    ? storageProvider
    : new LocalStorageProvider()

export const cloudStorageProvider = new CloudStorageProvider()

export type StorageProviderName = 'local' | 's3' | 'cloud' | 'object' | 'r2'

export function getStorageProvider(): StorageProvider {
  return storageProvider
}

export default {
  createStorageProvider,
  storageProvider,
  LocalStorageProvider,
  CloudStorageProvider
}
