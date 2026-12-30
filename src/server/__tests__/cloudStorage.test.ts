import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CloudStorageProvider,
  createStorageProvider
} from '../services/storageProvider.js'

type MockStore = Map<string, Buffer>

function createMockClient() {
  const store: MockStore = new Map()
  const send = vi.fn(async (command: any) => {
    const input = command?.input ?? {}
    const name = command?.constructor?.name

    if (name === 'PutObjectCommand') {
      store.set(input.Key, Buffer.from(input.Body))
      return {}
    }
    if (name === 'GetObjectCommand') {
      const value = store.get(input.Key)
      if (!value) {
        const error: any = new Error('The specified key does not exist.')
        error.name = 'NotFound'
        error.$metadata = { httpStatusCode: 404 }
        throw error
      }
      return {
        Body: {
          transformToByteArray: async () => new Uint8Array(value)
        }
      }
    }
    if (name === 'DeleteObjectCommand') {
      store.delete(input.Key)
      return {}
    }
    if (name === 'HeadObjectCommand') {
      if (!store.has(input.Key)) {
        const error: any = new Error('Not found')
        error.name = 'NotFound'
        error.$metadata = { httpStatusCode: 404 }
        throw error
      }
      return {}
    }
    throw new Error(`Unexpected command: ${name}`)
  })

  return { store, send }
}

describe('cloud (S3-compatible) storage provider', () => {
  const originalProvider = process.env.STORAGE_PROVIDER
  const originalBucket = process.env.S3_BUCKET
  const originalAccess = process.env.S3_ACCESS_KEY_ID
  const originalSecret = process.env.S3_SECRET_ACCESS_KEY

  beforeEach(() => {
    delete process.env.STORAGE_PROVIDER
    delete process.env.S3_BUCKET
    delete process.env.S3_ACCESS_KEY_ID
    delete process.env.S3_SECRET_ACCESS_KEY
  })

  afterEach(() => {
    if (originalProvider === undefined) delete process.env.STORAGE_PROVIDER
    else process.env.STORAGE_PROVIDER = originalProvider
    if (originalBucket === undefined) delete process.env.S3_BUCKET
    else process.env.S3_BUCKET = originalBucket
    if (originalAccess === undefined) delete process.env.S3_ACCESS_KEY_ID
    else process.env.S3_ACCESS_KEY_ID = originalAccess
    if (originalSecret === undefined) delete process.env.S3_SECRET_ACCESS_KEY
    else process.env.S3_SECRET_ACCESS_KEY = originalSecret
  })

  it('uploads, downloads, checks, and deletes objects through the mocked client', async () => {
    const mock = createMockClient()
    const provider = new CloudStorageProvider({
      bucket: 'test-bucket',
      region: 'us-east-1',
      credentials: { accessKeyId: 'key', secretAccessKey: 'secret' },
      client: { send: mock.send } as any
    })

    const saved = await provider.save('tasks/t1/artifacts/a.txt', Buffer.from('hello'), {
      contentType: 'text/plain'
    })
    expect(saved).toMatchObject({ key: 'tasks/t1/artifacts/a.txt', size: 5, provider: 'cloud' })
    expect(await provider.exists('tasks/t1/artifacts/a.txt')).toBe(true)
    expect(await provider.get('tasks/t1/artifacts/a.txt')).toEqual(Buffer.from('hello'))

    await provider.delete('tasks/t1/artifacts/a.txt')
    expect(await provider.exists('tasks/t1/artifacts/a.txt')).toBe(false)
  })

  it('returns false from exists when the object is missing', async () => {
    const mock = createMockClient()
    const provider = new CloudStorageProvider({
      bucket: 'test-bucket',
      credentials: { accessKeyId: 'key', secretAccessKey: 'secret' },
      client: { send: mock.send } as any
    })

    expect(await provider.exists('missing.txt')).toBe(false)
  })

  it('throws a clear error when the bucket is missing', async () => {
    const provider = new CloudStorageProvider({})
    await expect(provider.save('k', Buffer.from('x'))).rejects.toThrow(/S3_BUCKET is required/)
  })

  it('throws a clear error when credentials are missing', async () => {
    const provider = new CloudStorageProvider({ bucket: 'test-bucket' })
    await expect(provider.save('k', Buffer.from('x'))).rejects.toThrow(/S3 credentials are required/)
  })

  it('wraps upload failures from the client', async () => {
    const send = vi.fn(async () => {
      throw new Error('network down')
    })
    const provider = new CloudStorageProvider({
      bucket: 'test-bucket',
      credentials: { accessKeyId: 'key', secretAccessKey: 'secret' },
      client: { send } as any
    })

    await expect(provider.save('k', Buffer.from('x'))).rejects.toThrow(/Cloud storage upload failed/)
  })

  it('returns buffers from stream-like bodies', async () => {
    const send = vi.fn(async () => ({
      Body: (async function* () {
        yield Buffer.from('streamed')
      })()
    }))
    const provider = new CloudStorageProvider({
      bucket: 'test-bucket',
      credentials: { accessKeyId: 'key', secretAccessKey: 'secret' },
      client: { send } as any
    })

    await expect(provider.get('k')).resolves.toEqual(Buffer.from('streamed'))
  })

  it('createStorageProvider selects cloud when STORAGE_PROVIDER=s3', () => {
    process.env.STORAGE_PROVIDER = 's3'
    process.env.S3_BUCKET = 'bucket'
    process.env.S3_ACCESS_KEY_ID = 'key'
    process.env.S3_SECRET_ACCESS_KEY = 'secret'
    const provider = createStorageProvider()
    expect(provider.name).toBe('cloud')
  })
})
