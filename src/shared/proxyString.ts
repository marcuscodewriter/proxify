import type { ProxyProfile, Upstream } from './api'

export type { Upstream }

export const TTL_MIN = 60
export const TTL_MAX = 86400
export const MAX_SESSIONS = 50

/** A proxy's sessions with the active one included; proxies saved before sessions existed only have `sid`. */
export function sessionsOf(p: Pick<ProxyProfile, 'sid' | 'sessions' | 'session'>): string[] {
  if (p.session === 'rotating') return []
  const list = [...(p.sessions ?? [])]
  if (p.sid && !list.includes(p.sid)) list.unshift(p.sid)
  return list
}

/** Location values use underscores instead of spaces and are lower-case. */
export function normalizeLocation(value: string): string {
  return value.trim().toLowerCase().replace(/[\s-]+/g, '_')
}

export function generateSid(): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789'
  let out = ''
  for (let i = 0; i < 13; i++) out += chars[Math.floor(Math.random() * chars.length)]
  return out
}

/** 500 -> "8m20s", 3600 -> "1h" */
export function formatTtl(seconds: number): string {
  const s = Math.max(TTL_MIN, Math.min(TTL_MAX, Math.round(seconds)))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  return `${h ? `${h}h` : ''}${m ? `${m}m` : ''}${sec ? `${sec}s` : ''}`
}

export function upstreamToHostPort(u: Upstream): string {
  return `${u.host}:${u.port}:${u.username}:${u.password}`
}

export function upstreamToUrl(u: Upstream): string {
  return `${u.protocol}://${encodeURIComponent(u.username)}:${encodeURIComponent(u.password)}@${u.host}:${u.port}`
}
