import { randomUUID } from 'node:crypto'

export type StoredConsent = {
  id: string
  granted: boolean
  task: string
  createdAt: number
}

export type ConsentStorage = {
  list(): Promise<StoredConsent[]>
  create(task: string): Promise<StoredConsent>
  find(id: string): Promise<StoredConsent | null>
}

const storedConsents = new Map<string, StoredConsent>()

export const memoryConsentStorage: ConsentStorage = {
  async list() {
    return [...storedConsents.values()].map((consent) => ({ ...consent }))
  },
  async create(task: string) {
    const consent: StoredConsent = {
      id: randomUUID(),
      granted: true,
      task,
      createdAt: Date.now()
    }
    storedConsents.set(consent.id, consent)
    return { ...consent }
  },
  async find(id: string) {
    const consent = storedConsents.get(id)
    return consent ? { ...consent } : null
  }
}
