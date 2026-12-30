import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export interface StoredUser {
  id: string
  username: string
  passwordHash: string
  createdAt: string
}

const DATA_DIR = process.env.DATA_DIR?.trim() || 'data'
const USERS_FILE = path.join(DATA_DIR, 'users.json')

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true })
}

function readUsers(): StoredUser[] {
  try {
    if (!fs.existsSync(USERS_FILE)) return []
    const raw = fs.readFileSync(USERS_FILE, 'utf8')
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function writeUsers(users: StoredUser[]): void {
  ensureDataDir()
  fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2), 'utf8')
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex')
  const hash = crypto.scryptSync(password, salt, 64).toString('hex')
  return `scrypt$${salt}$${hash}`
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$')
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false
  const [, salt, hash] = parts
  try {
    const derived = crypto.scryptSync(password, salt, 64)
    return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), derived)
  } catch {
    return false
  }
}

class UserStore {
  private users: StoredUser[] = readUsers()

  clear(): void {
    this.users = []
    writeUsers(this.users)
  }

  hasUsers(): boolean {
    return this.users.length > 0
  }

  findByUsername(username: string): StoredUser | undefined {
    const normalized = username.trim().toLowerCase()
    return this.users.find((user) => user.username.toLowerCase() === normalized)
  }

  findById(id: string): StoredUser | undefined {
    return this.users.find((user) => user.id === id)
  }

  createUser(username: string, password: string): StoredUser | null {
    const normalized = username.trim()
    if (!normalized || this.findByUsername(normalized)) return null
    const user: StoredUser = {
      id: crypto.randomUUID(),
      username: normalized,
      passwordHash: hashPassword(password),
      createdAt: new Date().toISOString()
    }
    this.users.push(user)
    writeUsers(this.users)
    return user
  }
}

export const userStore = new UserStore()
