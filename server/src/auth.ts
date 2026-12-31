import crypto from 'node:crypto'
import { promisify } from 'node:util'

const scrypt = promisify(crypto.scrypt) as (pw: string, salt: Buffer, len: number, opts: crypto.ScryptOptions) => Promise<Buffer>
const PARAMS = { N: 16384, r: 8, p: 1 }
const KEY_LEN = 64

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16)
  const key = await scrypt(password, salt, KEY_LEN, PARAMS)
  return `scrypt$${PARAMS.N}$${PARAMS.r}$${PARAMS.p}$${salt.toString('base64')}$${key.toString('base64')}`
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, n, r, p, salt, hash] = stored.split('$')
  if (algo !== 'scrypt') return false
  const expected = Buffer.from(hash, 'base64')
  const key = await scrypt(password, Buffer.from(salt, 'base64'), expected.length, { N: Number(n), r: Number(r), p: Number(p) })
  return crypto.timingSafeEqual(key, expected)
}

/** Fixed-window limiter for login and signup attempts, keyed by IP. */
export class RateLimiter {
  private hits = new Map<string, { start: number; count: number }>()

  constructor(
    private readonly max: number,
    private readonly windowMs: number
  ) {}

  allow(key: string): boolean {
    const now = Date.now()
    const h = this.hits.get(key)
    if (!h || now - h.start > this.windowMs) {
      this.hits.set(key, { start: now, count: 1 })
      if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (now - v.start > this.windowMs) this.hits.delete(k)
      return true
    }
    h.count++
    return h.count <= this.max
  }
}
