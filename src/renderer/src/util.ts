import { LAUNCHABLE, type AppRuntime, type AppTarget, type RelayStats } from '../../shared/types'

export function formatBytes(bytes: number | null | undefined, digits = 1): string {
  if (bytes == null || !Number.isFinite(bytes)) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = Math.abs(bytes)
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${bytes < 0 ? '-' : ''}${v.toFixed(i === 0 ? 0 : digits)} ${units[i]}`
}

export function formatRate(bps: number): string {
  return `${formatBytes(bps)}/s`
}

export const GB = 1024 ** 3

export function formatDate(value: string | number | null | undefined): string {
  if (!value) return '—'
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

export function formatMoney(cents: number, currency: string): string {
  const whole = cents % 100 === 0
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: currency.toUpperCase(), minimumFractionDigits: whole ? 0 : 2 }).format(cents / 100)
}

export function formatDuration(ms: number): string {
  const s = Math.floor(ms / 1000)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (h) return `${h}h ${m}m`
  if (m) return `${m}m ${s % 60}s`
  return `${s}s`
}

export function uid(): string {
  return crypto.randomUUID()
}

export function flag(code: string): string {
  if (!/^[a-z]{2}$/i.test(code)) return '🌐'
  return String.fromCodePoint(...[...code.toUpperCase()].map((c) => 0x1f1a5 + c.charCodeAt(0)))
}

export function titleCase(s: string): string {
  return s.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
}

export function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** One proxied unit of an app: the app itself, or one of its windows for launchable apps. */
export interface Slot {
  key: string
  label: string
  instanceId: string | null
  profileId: string | null
  active: boolean
  stats: RelayStats | null
}

export function slotsOf(app: AppTarget, rt: AppRuntime | undefined): Slot[] {
  if (!LAUNCHABLE.includes(app.kind)) {
    return [{ key: app.id, label: app.name, instanceId: null, profileId: app.profileId, active: !!rt?.active, stats: rt?.stats ?? null }]
  }
  const many = app.instances.length > 1
  return app.instances.map((i) => ({
    key: `${app.id}#${i.id}`,
    label: many ? `${app.name} · ${i.name}` : app.name,
    instanceId: i.id,
    profileId: i.profileId,
    active: !!rt?.instances[i.id]?.active,
    stats: rt?.instances[i.id]?.stats ?? null
  }))
}

export const PROFILE_COLORS = ['#8b5cf6', '#c084fc', '#22c55e', '#38bdf8', '#f59e0b', '#ef4444', '#ec4899', '#14b8a6']
