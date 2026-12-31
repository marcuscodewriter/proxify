import type { MenuItemConstructorOptions } from 'electron'
import { LAUNCHABLE, type AppInstance, type AppRuntime, type AppTarget, type ProxyProfile } from '../shared/types.ts'

export interface TrayContext {
  apps: AppTarget[]
  profiles: ProxyProfile[]
  runtime: Record<string, AppRuntime>
  signedIn: boolean
}

export interface TrayActions {
  /** `instanceId` picks one window of a launchable app. */
  toggle(appId: string, instanceId: string | undefined, on: boolean): void
  setProxy(appId: string, instanceId: string | undefined, profileId: string): void
}

const ON = '●'
const OFF = '○'

/** Windows and Linux read "&" in a menu label as a keyboard-shortcut marker. */
const text = (s: string): string => (process.platform === 'darwin' ? s : s.replace(/&/g, '&&'))

export function profileLabel(p: ProxyProfile): string {
  return text(`${p.name} · ${p.kind === 'mobile' ? 'Mobile' : 'Residential'}${p.country ? ` · ${p.country.toUpperCase()}` : ''}`)
}

/** Same order as the Applications page: the system-wide proxy first. */
function ordered(apps: AppTarget[]): AppTarget[] {
  return [...apps.filter((a) => a.kind === 'system'), ...apps.filter((a) => a.kind !== 'system')]
}

function proxyChoices(ctx: TrayContext, current: string | null, pick: (profileId: string) => void): MenuItemConstructorOptions[] {
  if (!ctx.profiles.length) return [{ label: 'No proxies yet', enabled: false }]
  return [
    { label: 'Proxy', enabled: false },
    ...ctx.profiles.map(
      (p): MenuItemConstructorOptions => ({
        label: profileLabel(p),
        type: 'radio',
        checked: p.id === current,
        enabled: ctx.signedIn,
        click: () => p.id !== current && pick(p.id)
      })
    )
  ]
}

function instanceItems(ctx: TrayContext, app: AppTarget, inst: AppInstance, act: TrayActions): MenuItemConstructorOptions[] {
  const active = !!ctx.runtime[app.id]?.instances[inst.id]?.active
  const hasProxy = ctx.profiles.some((p) => p.id === inst.profileId)
  return [
    {
      label: active ? 'Turn off and close' : hasProxy ? 'Open with proxy' : 'Open with proxy (choose a proxy first)',
      enabled: ctx.signedIn && (active || hasProxy),
      click: () => act.toggle(app.id, inst.id, !active)
    },
    { type: 'separator' },
    ...proxyChoices(ctx, inst.profileId, (id) => act.setProxy(app.id, inst.id, id))
  ]
}

function appItem(ctx: TrayContext, app: AppTarget, act: TrayActions): MenuItemConstructorOptions {
  const rt = ctx.runtime[app.id]
  const active = !!rt?.active
  const warning = rt?.runningUnproxied ? ' · running without proxy' : ''

  if (!LAUNCHABLE.includes(app.kind)) {
    const hasProxy = ctx.profiles.some((p) => p.id === app.profileId)
    return {
      label: `${active ? ON : OFF} ${text(app.name)}${warning}`,
      submenu: [
        {
          label: 'Proxy on',
          type: 'checkbox',
          checked: active,
          enabled: ctx.signedIn && (active || hasProxy),
          click: () => act.toggle(app.id, undefined, !active)
        },
        { type: 'separator' },
        ...proxyChoices(ctx, app.profileId, (id) => act.setProxy(app.id, undefined, id))
      ]
    }
  }

  const on = app.instances.filter((i) => rt?.instances[i.id]?.active).length
  const count = app.instances.length > 1 && on ? ` (${on} of ${app.instances.length})` : ''
  const label = `${active ? ON : OFF} ${text(app.name)}${count}${warning}`
  if (app.instances.length === 1) return { label, submenu: instanceItems(ctx, app, app.instances[0], act) }

  return {
    label,
    submenu: [
      ...app.instances.map((inst): MenuItemConstructorOptions => {
        const proxy = ctx.profiles.find((p) => p.id === inst.profileId)
        return {
          label: `${rt?.instances[inst.id]?.active ? ON : OFF} ${text(inst.name)} · ${proxy ? text(proxy.name) : 'no proxy'}`,
          submenu: instanceItems(ctx, app, inst, act)
        }
      }),
      { type: 'separator' },
      { label: 'Turn all off and close', enabled: on > 0, click: () => act.toggle(app.id, undefined, false) }
    ]
  }
}

/** One submenu per application, with the same switches and proxy choices as the Applications page. */
export function trayAppItems(ctx: TrayContext, act: TrayActions): MenuItemConstructorOptions[] {
  if (!ctx.apps.length) return [{ label: 'No applications found', enabled: false }]
  return [
    { label: ctx.signedIn ? 'Applications' : 'Applications (sign in to switch proxies)', enabled: false },
    ...ordered(ctx.apps).map((a) => appItem(ctx, a, act))
  ]
}

/** Changes only when something shown in the menu changes, so live traffic stats don't rebuild it every second. */
export function traySignature(ctx: TrayContext, extra: unknown): string {
  return JSON.stringify([
    extra,
    ctx.signedIn,
    ctx.profiles.map((p) => [p.id, p.name, p.kind, p.country]),
    ctx.apps.map((a) => {
      const rt = ctx.runtime[a.id]
      return [
        a.id,
        a.name,
        a.profileId,
        !!rt?.active,
        !!rt?.runningUnproxied,
        a.instances.map((i) => [i.id, i.name, i.profileId, !!rt?.instances[i.id]?.active])
      ]
    })
  ])
}
