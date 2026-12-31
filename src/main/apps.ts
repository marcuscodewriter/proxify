import { execFile, spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { LAUNCHABLE, type AppInstance, type AppKind, type AppTarget } from '../shared/types.ts'

const run = promisify(execFile)

interface KnownApp {
  key: string
  name: string
  kind: AppKind
  win: string[]
  mac: string[]
  linux: string[]
  proc: { win32: string[]; darwin: string[]; linux: string[] }
}

const PF = process.env['ProgramFiles'] ?? 'C:\\Program Files'
const PF86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'
const LAD = process.env['LOCALAPPDATA'] ?? ''
const AD = process.env['APPDATA'] ?? ''

const KNOWN: KnownApp[] = [
  {
    key: 'chrome',
    name: 'Google Chrome',
    kind: 'chromium',
    win: [`${PF}\\Google\\Chrome\\Application\\chrome.exe`, `${PF86}\\Google\\Chrome\\Application\\chrome.exe`, `${LAD}\\Google\\Chrome\\Application\\chrome.exe`],
    mac: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
    linux: ['google-chrome-stable', 'google-chrome'],
    proc: { win32: ['chrome.exe'], darwin: ['Google Chrome'], linux: ['chrome'] }
  },
  {
    key: 'edge',
    name: 'Microsoft Edge',
    kind: 'chromium',
    win: [`${PF86}\\Microsoft\\Edge\\Application\\msedge.exe`, `${PF}\\Microsoft\\Edge\\Application\\msedge.exe`],
    mac: ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
    linux: ['microsoft-edge-stable', 'microsoft-edge'],
    proc: { win32: ['msedge.exe'], darwin: ['Microsoft Edge'], linux: ['msedge'] }
  },
  {
    key: 'brave',
    name: 'Brave',
    kind: 'chromium',
    win: [`${PF}\\BraveSoftware\\Brave-Browser\\Application\\brave.exe`, `${LAD}\\BraveSoftware\\Brave-Browser\\Application\\brave.exe`],
    mac: ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'],
    linux: ['brave-browser', 'brave'],
    proc: { win32: ['brave.exe'], darwin: ['Brave Browser'], linux: ['brave'] }
  },
  {
    key: 'chromium',
    name: 'Chromium',
    kind: 'chromium',
    win: [`${LAD}\\Chromium\\Application\\chrome.exe`],
    mac: ['/Applications/Chromium.app/Contents/MacOS/Chromium'],
    linux: ['chromium', 'chromium-browser'],
    proc: { win32: ['chrome.exe'], darwin: ['Chromium'], linux: ['chromium'] }
  },
  {
    key: 'vivaldi',
    name: 'Vivaldi',
    kind: 'chromium',
    win: [`${LAD}\\Vivaldi\\Application\\vivaldi.exe`, `${PF}\\Vivaldi\\Application\\vivaldi.exe`],
    mac: ['/Applications/Vivaldi.app/Contents/MacOS/Vivaldi'],
    linux: ['vivaldi-stable', 'vivaldi'],
    proc: { win32: ['vivaldi.exe'], darwin: ['Vivaldi'], linux: ['vivaldi-bin'] }
  },
  {
    key: 'opera',
    name: 'Opera',
    kind: 'chromium',
    win: [`${LAD}\\Programs\\Opera\\opera.exe`, `${PF}\\Opera\\opera.exe`],
    mac: ['/Applications/Opera.app/Contents/MacOS/Opera'],
    linux: ['opera'],
    proc: { win32: ['opera.exe'], darwin: ['Opera'], linux: ['opera'] }
  },
  {
    key: 'firefox',
    name: 'Mozilla Firefox',
    kind: 'firefox',
    win: [`${PF}\\Mozilla Firefox\\firefox.exe`, `${PF86}\\Mozilla Firefox\\firefox.exe`],
    mac: ['/Applications/Firefox.app/Contents/MacOS/firefox'],
    linux: ['firefox', 'firefox-esr'],
    proc: { win32: ['firefox.exe'], darwin: ['firefox'], linux: ['firefox', 'firefox-bin'] }
  },
  {
    key: 'telegram',
    name: 'Telegram Desktop',
    kind: 'telegram',
    win: [`${AD}\\Telegram Desktop\\Telegram.exe`],
    mac: ['/Applications/Telegram.app/Contents/MacOS/Telegram', '/Applications/Telegram Desktop.app/Contents/MacOS/Telegram'],
    linux: ['telegram-desktop', 'Telegram'],
    proc: { win32: ['telegram.exe'], darwin: ['Telegram'], linux: ['telegram-desktop', 'Telegram'] }
  }
]

function whichSync(cmd: string): string | null {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    const p = path.join(dir, cmd)
    try {
      if (fs.statSync(p).isFile()) return p
    } catch {
      /* not here */
    }
  }
  for (const p of [`/snap/bin/${cmd}`, `/var/lib/flatpak/exports/bin/${cmd}`]) if (fs.existsSync(p)) return p
  return null
}

function findExecutable(k: KnownApp): string | null {
  if (process.platform === 'win32') return k.win.find((p) => p && fs.existsSync(p)) ?? null
  if (process.platform === 'darwin') {
    const home = process.env.HOME ?? ''
    for (const p of k.mac) {
      if (fs.existsSync(p)) return p
      const user = path.join(home, p)
      if (fs.existsSync(user)) return user
    }
    return null
  }
  for (const c of k.linux) {
    const p = whichSync(c)
    if (p) return p
  }
  return null
}

export function usedPorts(apps: AppTarget[]): Set<number> {
  const used = new Set<number>()
  for (const a of apps) {
    if (a.localPort) used.add(a.localPort)
    for (const i of a.instances ?? []) used.add(i.localPort)
  }
  return used
}

export function nextPort(apps: AppTarget[], also: Iterable<number> = []): number {
  const used = usedPorts(apps)
  for (const p of also) used.add(p)
  let p = 24001
  while (used.has(p)) p++
  return p
}

export function isLaunchable(kind: AppKind): boolean {
  return LAUNCHABLE.includes(kind)
}

export function instanceLabel(kind: AppKind, n: number): string {
  return `${kind === 'custom' ? 'Instance' : 'Window'} ${n}`
}

/** Launchable apps always have at least one instance; older configs kept the proxy on the app itself. */
export function withInstances(app: AppTarget, all: AppTarget[]): AppTarget {
  if (!isLaunchable(app.kind)) return { ...app, instances: [] }
  if (app.instances?.length) return app
  const port = app.localPort || nextPort(all)
  return { ...app, instances: [{ id: 'main', name: instanceLabel(app.kind, 1), profileId: app.profileId, localPort: port }] }
}

export function newApp(apps: AppTarget[], partial: Partial<AppTarget> & Pick<AppTarget, 'id' | 'name' | 'kind'>): AppTarget {
  const app: AppTarget = {
    exePath: '',
    args: '',
    processNames: [],
    builtIn: false,
    profileId: null,
    enabled: false,
    localPort: 0,
    instances: [],
    ...partial
  }
  if (!app.localPort) app.localPort = nextPort(apps)
  return withInstances(app, [...apps, app])
}

/** The first window keeps the original folder so existing logins and cookies carry over. */
export function instanceProfileDir(profilesRoot: string, appId: string, instanceId: string): string {
  return path.join(profilesRoot, instanceId === 'main' ? appId : `${appId}--${instanceId}`)
}

/** Merges freshly detected apps into the saved list, keeping user choices for apps already known. */
export function detectApps(existing: AppTarget[]): AppTarget[] {
  const list: AppTarget[] = []
  for (const a of existing) list.push(withInstances(a, [...existing, ...list]))
  const plat = process.platform as 'win32' | 'darwin' | 'linux'

  if (!list.some((a) => a.id === 'system')) {
    list.unshift(newApp(list, { id: 'system', name: 'System-wide proxy', kind: 'system', builtIn: true }))
  }

  for (const k of KNOWN) {
    const exe = findExecutable(k)
    const idx = list.findIndex((a) => a.id === k.key)
    if (idx >= 0) {
      if (exe) list[idx] = { ...list[idx], exePath: exe }
      continue
    }
    if (!exe) continue
    list.push(newApp(list, { id: k.key, name: k.name, kind: k.kind, exePath: exe, builtIn: true, processNames: k.proc[plat] ?? [] }))
  }
  return list
}

export async function runningProcessNames(): Promise<Set<string>> {
  const names = new Set<string>()
  try {
    if (process.platform === 'win32') {
      const { stdout } = await run('tasklist', ['/fo', 'csv', '/nh'], { windowsHide: true, maxBuffer: 16 * 1024 * 1024 })
      for (const line of stdout.toString().split(/\r?\n/)) {
        const m = line.match(/^"([^"]+)"/)
        if (m) names.add(m[1].toLowerCase())
      }
    } else {
      const { stdout } = await run('ps', ['-A', '-o', 'comm='], { maxBuffer: 16 * 1024 * 1024 })
      for (const line of stdout.toString().split('\n')) {
        const n = line.trim()
        if (n) names.add(path.basename(n).toLowerCase())
      }
    }
  } catch {
    /* process listing unavailable */
  }
  return names
}

export function isAppRunning(app: AppTarget, names: Set<string>): boolean {
  return app.processNames.some((pn) => {
    const p = pn.toLowerCase()
    if (names.has(p)) return true
    // Linux truncates comm to 15 characters.
    for (const n of names) if (n.length === 15 && p.startsWith(n)) return true
    return false
  })
}

/** macOS: picking "Foo.app" should launch the binary inside it so we can track and configure it. */
export function resolveMacBundle(p: string): string {
  if (process.platform !== 'darwin' || !p.endsWith('.app')) return p
  try {
    const plist = fs.readFileSync(path.join(p, 'Contents', 'Info.plist'), 'utf8')
    const exe = plist.match(/<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/)?.[1]
    if (exe) return path.join(p, 'Contents', 'MacOS', exe)
  } catch {
    /* fall through */
  }
  return p
}

function splitArgs(s: string): string[] {
  const out: string[] = []
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(s))) out.push(m[1] ?? m[2] ?? m[3])
  return out
}

function fillPlaceholders(args: string, port: number): string {
  return args
    .replaceAll('{proxy}', `http://127.0.0.1:${port}`)
    .replaceAll('{socks}', `socks5://127.0.0.1:${port}`)
    .replaceAll('{host}', '127.0.0.1')
    .replaceAll('{port}', String(port))
}

function writeFirefoxProfile(dir: string, port: number): void {
  fs.mkdirSync(dir, { recursive: true })
  const prefs: Record<string, string | number | boolean> = {
    'network.proxy.type': 1,
    'network.proxy.socks': '127.0.0.1',
    'network.proxy.socks_port': port,
    'network.proxy.socks_version': 5,
    'network.proxy.socks_remote_dns': true,
    'network.proxy.http': '',
    'network.proxy.ssl': '',
    'network.proxy.share_proxy_settings': false,
    'network.proxy.no_proxies_on': '',
    'network.trr.mode': 5,
    'media.peerconnection.ice.proxy_only_if_behind_proxy': true,
    'media.peerconnection.ice.default_address_only': true,
    'browser.shell.checkDefaultBrowser': false,
    'browser.aboutwelcome.enabled': false,
    'datareporting.policy.dataSubmissionPolicyBypassNotification': true
  }
  const body = Object.entries(prefs)
    .map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`)
    .join('\n')
  fs.writeFileSync(path.join(dir, 'user.js'), `// Managed by Proxify\n${body}\n`)
}

/**
 * Starts one instance. Browsers get their own profile folder, which makes them a separate browser process:
 * a proxy is set per process, so this is what lets two windows of the same browser use different IPs.
 */
export function launchApp(app: AppTarget, instance: AppInstance, profilesRoot: string): ChildProcess {
  const exe = resolveMacBundle(app.exePath)
  if (!exe || !fs.existsSync(exe)) throw new Error(`Cannot find ${app.name} at "${app.exePath}". Edit the app to fix its path.`)
  const port = instance.localPort
  const extra = splitArgs(fillPlaceholders(app.args, port))
  const profileDir = instanceProfileDir(profilesRoot, app.id, instance.id)
  let args: string[]
  let env: NodeJS.ProcessEnv = process.env

  if (app.kind === 'chromium') {
    args = [
      `--proxy-server=http://127.0.0.1:${port}`,
      `--user-data-dir=${profileDir}`,
      `--window-name=${instance.name}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--webrtc-ip-handling-policy=disable_non_proxied_udp',
      ...extra
    ]
  } else if (app.kind === 'firefox') {
    writeFirefoxProfile(profileDir, port)
    args = ['-profile', profileDir, '-no-remote', '-new-instance', ...extra]
  } else {
    const url = `http://127.0.0.1:${port}`
    env = {
      ...process.env,
      HTTP_PROXY: url,
      HTTPS_PROXY: url,
      ALL_PROXY: `socks5://127.0.0.1:${port}`,
      http_proxy: url,
      https_proxy: url,
      all_proxy: `socks5://127.0.0.1:${port}`,
      NO_PROXY: 'localhost,127.0.0.1',
      no_proxy: 'localhost,127.0.0.1'
    }
    args = extra
  }

  const child = spawn(exe, args, { cwd: path.dirname(exe), env, detached: process.platform !== 'win32', stdio: 'ignore', windowsHide: false })
  child.unref()
  return child
}

export async function killProcessTree(pid: number): Promise<void> {
  try {
    if (process.platform === 'win32') {
      try {
        await run('taskkill', ['/pid', String(pid), '/T'], { windowsHide: true })
        await new Promise((r) => setTimeout(r, 1500))
      } catch {
        /* graceful close refused, force below */
      }
      await run('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }).catch(() => undefined)
    } else {
      try {
        process.kill(-pid, 'SIGTERM')
      } catch {
        process.kill(pid, 'SIGTERM')
      }
    }
  } catch {
    /* already gone */
  }
}
