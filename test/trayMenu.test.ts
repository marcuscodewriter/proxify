import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { MenuItemConstructorOptions } from 'electron'
import type { AppRuntime, AppTarget, ProxyProfile } from '../src/shared/types.ts'
import { trayAppItems, traySignature, type TrayContext } from '../src/main/trayMenu.ts'

const profile = (id: string, name: string): ProxyProfile => ({ id, name, kind: 'residential', country: 'us' }) as ProxyProfile

const app = (over: Partial<AppTarget>): AppTarget => ({
  id: 'x',
  name: 'X',
  kind: 'telegram',
  exePath: '',
  args: '',
  processNames: [],
  builtIn: true,
  profileId: null,
  localPort: 0,
  enabled: false,
  instances: [],
  ...over
})

const brave = app({
  id: 'brave',
  name: 'Brave',
  kind: 'chromium',
  instances: [
    { id: 'w1', name: 'Window 1', profileId: null, localPort: 1 },
    { id: 'w2', name: 'Window 2', profileId: 'ma', localPort: 2 }
  ]
})
const system = app({ id: 'sys', name: 'System-wide proxy', kind: 'system', profileId: 'jay' })

const runtime = (appId: string, instances: Record<string, boolean>): AppRuntime => ({
  appId,
  active: Object.values(instances).some(Boolean),
  runningUnproxied: false,
  pid: null,
  startedAt: null,
  stats: null,
  instances: Object.fromEntries(Object.entries(instances).map(([id, active]) => [id, { instanceId: id, active, pid: null, startedAt: null, stats: null }]))
})

const ctx = (over: Partial<TrayContext> = {}): TrayContext => ({
  apps: [brave, system],
  profiles: [profile('jay', 'Jay'), profile('ma', 'Ma')],
  runtime: { brave: runtime('brave', { w2: true }) },
  signedIn: true,
  ...over
})

const sub = (item: MenuItemConstructorOptions): MenuItemConstructorOptions[] => item.submenu as MenuItemConstructorOptions[]

describe('tray menu', () => {
  test('lists the system-wide proxy first, then each app with its windows', () => {
    const calls: unknown[][] = []
    const items = trayAppItems(ctx(), { toggle: (...a) => calls.push(['toggle', ...a]), setProxy: (...a) => calls.push(['proxy', ...a]) })
    assert.deepEqual(
      items.map((i) => i.label),
      ['Applications', '○ System-wide proxy', '● Brave (1 of 2)']
    )

    const windows = sub(items[2])
    assert.deepEqual(
      windows.map((i) => i.label),
      ['○ Window 1 · no proxy', '● Window 2 · Ma', undefined, 'Turn all off and close']
    )

    const w1 = sub(windows[0])
    assert.equal(w1[0].enabled, false, "a window can't open without a proxy")
    const w2 = sub(windows[1])
    assert.equal(w2[0].label, 'Turn off and close')
    w2[0].click!({} as never, undefined, {} as never)
    const jay = w2.find((i) => i.label === 'Jay · Residential · US')!
    assert.equal(jay.type, 'radio')
    jay.click!({} as never, undefined, {} as never)
    w2.find((i) => i.label === 'Ma · Residential · US')!.click!({} as never, undefined, {} as never)
    windows[3].click!({} as never, undefined, {} as never)

    assert.deepEqual(calls, [
      ['toggle', 'brave', 'w2', false],
      ['proxy', 'brave', 'w2', 'jay'],
      ['toggle', 'brave', undefined, false]
    ])
  })

  test('single-window apps and the system proxy switch from one submenu', () => {
    const calls: unknown[][] = []
    const items = trayAppItems(ctx({ apps: [system] }), { toggle: (...a) => calls.push(a), setProxy: () => undefined })
    const on = sub(items[1])[0]
    assert.equal(on.type, 'checkbox')
    assert.equal(on.checked, false)
    on.click!({} as never, undefined, {} as never)
    assert.deepEqual(calls, [['sys', undefined, true]])
  })

  test('nothing can be switched while signed out', () => {
    const items = trayAppItems(ctx({ signedIn: false, runtime: {} }), { toggle: () => undefined, setProxy: () => undefined })
    assert.equal(items[0].label, 'Applications (sign in to switch proxies)')
    const flat = (list: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] => list.flatMap((i) => [i, ...(i.submenu ? flat(sub(i)) : [])])
    assert.ok(flat(items.slice(1)).filter((i) => i.click).every((i) => i.enabled === false))
  })

  test('traffic stats alone do not change the signature', () => {
    const a = ctx()
    const b = ctx({ runtime: { brave: { ...runtime('brave', { w2: true }), stats: { rateDown: 5 } as AppRuntime['stats'] } } })
    assert.equal(traySignature(a, null), traySignature(b, null))
    assert.notEqual(traySignature(a, null), traySignature(ctx({ runtime: {} }), null))
  })
})
