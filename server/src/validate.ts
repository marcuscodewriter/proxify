import type { IpFilter, LocationLevel, ProxyKind, ProxyProfile, ProxySpec, SessionMode } from '../../src/shared/api.ts'
import { MAX_SESSIONS, TTL_MAX, TTL_MIN } from '../../src/shared/proxyString.ts'
import { HttpError } from './accounts.ts'

const KINDS: ProxyKind[] = ['residential', 'mobile']
const SESSIONS: SessionMode[] = ['rotating', 'sticky', 'no_rotation']
const FILTERS: IpFilter[] = ['quality', 'quality_speed', 'speed', 'max_pool']
export const LEVELS: LocationLevel[] = ['countries', 'regions', 'cities', 'carriers']

const bad = (msg: string): HttpError => new HttpError(400, 'invalid_request', msg)

function str(v: unknown, field: string, max: number, pattern?: RegExp): string {
  if (v === undefined || v === null) return ''
  if (typeof v !== 'string' || v.length > max) throw bad(`${field} is invalid`)
  const s = v.trim()
  if (s && pattern && !pattern.test(s)) throw bad(`${field} is invalid`)
  return s
}

function oneOf<T extends string>(v: unknown, field: string, allowed: T[]): T {
  if (!allowed.includes(v as T)) throw bad(`${field} must be one of ${allowed.join(', ')}`)
  return v as T
}

/** Location codes never contain the separator used in gateway usernames. */
const CODE = /^[a-z0-9_ ]+$/i
const SID = /^[a-z0-9]+$/i

export function parseSpec(v: unknown): ProxySpec {
  if (!v || typeof v !== 'object') throw bad('Proxy settings are missing')
  const o = v as Record<string, unknown>
  const ttl = Number(o.ttlSeconds)
  return {
    kind: oneOf(o.kind, 'kind', KINDS),
    protocol: oneOf(o.protocol, 'protocol', ['http', 'socks5']),
    country: str(o.country, 'country', 8, /^[a-z]{2}$/i).toLowerCase(),
    region: str(o.region, 'region', 64, CODE),
    city: str(o.city, 'city', 64, CODE),
    zip: str(o.zip, 'zip', 10, /^\d{3,10}$/),
    carrier: str(o.carrier, 'carrier', 64, CODE),
    ipv4Only: o.ipv4Only === true,
    session: oneOf(o.session, 'session', SESSIONS),
    ttlSeconds: Number.isFinite(ttl) ? Math.max(TTL_MIN, Math.min(TTL_MAX, Math.round(ttl))) : 1800,
    sid: str(o.sid, 'sid', 24, SID),
    filter: oneOf(o.filter, 'filter', FILTERS)
  }
}

export function parseSids(v: unknown): string[] {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v) || v.length > MAX_SESSIONS) throw bad(`Up to ${MAX_SESSIONS} sessions per proxy`)
  const out = v.map((s) => str(s, 'session', 24, SID)).filter(Boolean)
  return [...new Set(out)]
}

export function parseProfile(v: unknown, id: string): ProxyProfile {
  const o = (v ?? {}) as Record<string, unknown>
  const name = str(o.name, 'name', 80)
  if (!name) throw bad('Give the proxy a name')
  const now = Date.now()
  const spec = parseSpec(v)
  const sessions = parseSids(o.sessions)
  if (spec.sid && !sessions.includes(spec.sid)) sessions.unshift(spec.sid)
  if (sessions.length > MAX_SESSIONS) throw bad(`Up to ${MAX_SESSIONS} sessions per proxy`)
  return {
    ...spec,
    id,
    name,
    color: str(o.color, 'color', 16, /^#[0-9a-f]{3,8}$/i) || '#8b5cf6',
    sessions,
    createdAt: Number(o.createdAt) || now,
    updatedAt: now
  }
}

export function parseEmail(v: unknown): string {
  const email = typeof v === 'string' ? v.trim().toLowerCase() : ''
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw bad('Enter a valid email address')
  return email
}

export function parsePassword(v: unknown): string {
  const password = typeof v === 'string' ? v : ''
  if (password.length < 8 || password.length > 200) throw bad('Password must be at least 8 characters')
  return password
}

export function parseCode(v: unknown): string {
  const code = typeof v === 'string' ? v.replace(/\D/g, '') : ''
  if (code.length !== 6) throw bad('Enter the 6-digit code from the email')
  return code
}

export function parseCredentials(v: unknown): { email: string; password: string; name: string } {
  const o = (v ?? {}) as Record<string, unknown>
  const name = typeof o.name === 'string' ? o.name.trim().slice(0, 80) : ''
  return { email: parseEmail(o.email), password: parsePassword(o.password), name }
}
