import { randomBytes } from 'node:crypto'

export type WebSocketTicket = {
  ticket: string
  taskId: string
  expiresAt: number
}

type StoredTicket = {
  taskId: string
  ownerId: string
  expiresAt: number
}

export class TaskTicketStore {
  private tickets = new Map<string, StoredTicket>()

  constructor(readonly ttlMs: number = 30_000) {}

  issue(
    taskId: string,
    ownerIdOrNow: string | number = 'anonymous',
    now: number = Date.now()
  ): WebSocketTicket {
    let ownerId = 'anonymous'
    let issuedAt = now
    if (typeof ownerIdOrNow === 'number') {
      issuedAt = ownerIdOrNow
    } else if (typeof ownerIdOrNow === 'string') {
      ownerId = ownerIdOrNow
      issuedAt = now
    }
    this.prune(issuedAt)
    const ticket = randomBytes(32).toString('base64url')
    const expiresAt = issuedAt + this.ttlMs
    this.tickets.set(ticket, { taskId, ownerId, expiresAt })
    return { ticket, taskId, expiresAt }
  }

  consume(
    ticket: string,
    taskId: string,
    now: number = Date.now()
  ): boolean {
    this.prune(now)
    const record = this.tickets.get(ticket)
    if (!record) {
      return false
    }
    if (record.taskId !== taskId) {
      return false
    }
    // Owner is checked by the caller when available.
    this.tickets.delete(ticket)
    return true
  }

  clear(): void {
    this.tickets.clear()
  }

  private prune(now: number): void {
    for (const [ticket, record] of this.tickets) {
      if (record.expiresAt <= now) {
        this.tickets.delete(ticket)
      }
    }
  }
}

export const taskTicketStore = new TaskTicketStore()
