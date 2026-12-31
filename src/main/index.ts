import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, shell, Tray } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { generateSid, MAX_SESSIONS, sessionsOf, upstreamToHostPort, upstreamToUrl } from '../shared/proxyString'
import type { AppInstance, AppRuntime, AppState, AppTarget, AuthResult, IpcResult, MainApi, ProxyProfile, Settings } from '../shared/types'
import { detectApps, instanceLabel, instanceProfileDir, isLaunchable, newApp, nextPort, resolveMacBundle, usedPorts, withInstances } from './apps'
import { Manager } from './manager'
import { LoopbackSignIn } from './oauth'
import { API_URL, ProxifyClient, specOf } from './proxify'
import { store } from './store'
import { checkSession, testUpstream } from './tester'
import { trayAppItems, traySignature, type TrayActions, type TrayContext } from './trayMenu'
import { Updater } from './updater'

const ICON = path.join(__dirname, '../../resources/icon.png')
const TRAY_ICON = path.join(__dirname, '../../resources/tray.png')
const PRODUCT = 'Proxify'

let win: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => showWindow())
}

const api = new ProxifyClient(
  () => store.token,
  () => void endSession()
)
const loopback = new LoopbackSignIn()
const manager = new Manager(api, (runtime) => {
  win?.webContents.send('runtime', runtime)
  updateTray(runtime)
})
const updater = new Updater(
  `${API_URL}/v1/updates/`,
  (s) => {
    win?.webContents.send('update', s)
    updateTray()
  },
  async () => {
    quitting = true
    await manager.shutdown()
  }
)

function settings(): Settings {
  return {
    signedIn: !!store.token,
    email: store.email || null,
    sessionEncrypted: store.tokenEncrypted,
    minimizeToTray: store.minimizeToTray,
    launchAtLogin: store.launchAtLogin,
    autoUpdate: store.autoUpdate,
    dataDir: app.getPath('userData'),
    platform: process.platform,
    version: app.getVersion()
  }
}

function state(): AppState {
  return { settings: settings(), profiles: store.profiles, apps: store.apps, runtime: manager.runtime() }
}

/** Clears the local session (sign-out or the server rejected the token) and stops every proxy. */
async function endSession(): Promise<void> {
  if (!store.token) return
  await manager.stopAll()
  store.clearSession()
  pushState()
}

async function startSession(r: AuthResult): Promise<AppState> {
  store.setSession(r.token, r.account.user.email)
  manager.invalidateCredentials()
  await pullProfiles().catch(() => undefined)
  return state()
}

/** The server is the source of truth for saved proxies; the local copy lets apps resume offline. */
async function pullProfiles(): Promise<ProxyProfile[]> {
  store.profiles = await api.profiles()
  const ids = new Set(store.profiles.map((p) => p.id))
  store.apps = withoutProfiles(store.apps, (id) => !ids.has(id))
  return store.profiles
}

/** Unassigns proxies that no longer exist from apps and their windows. */
function withoutProfiles(apps: AppTarget[], gone: (id: string) => boolean): AppTarget[] {
  return apps.map((a) => ({
    ...a,
    profileId: a.profileId && gone(a.profileId) ? null : a.profileId,
    instances: a.instances.map((i) => (i.profileId && gone(i.profileId) ? { ...i, profileId: null } : i))
  }))
}

function findApp(id: string): AppTarget {
  const a = store.apps.find((x) => x.id === id)
  if (!a) throw new Error('Unknown application')
  if (!isLaunchable(a.kind)) throw new Error(`${a.name} runs as a single instance.`)
  return a
}

async function replaceApp(next: AppTarget): Promise<AppTarget[]> {
  store.apps = store.apps.map((a) => (a.id === next.id ? next : a))
  await manager.refreshApp(next)
  return store.apps
}

function showWindow(): void {
  if (!win) return createWindow()
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 1020,
    minHeight: 640,
    show: false,
    backgroundColor: '#0c0a14',
    title: PRODUCT,
    icon: ICON,
    autoHideMenuBar: true,
    // The app's own top bar is the title bar. 51px keeps the bar's 1px bottom border visible under the buttons.
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 18, y: 18 } }
      : { titleBarStyle: 'hidden' as const, titleBarOverlay: { color: '#0c0a14', symbolColor: '#c4b5fd', height: 51 } }),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  win.once('ready-to-show', () => {
    if (!process.env['PROXIFY_HEADLESS']) return win?.show()
    // Automated UI checks: render off-screen without taking focus.
    win?.setSkipTaskbar(true)
    win?.setPosition(-5000, -5000)
    win?.showInactive()
  })
  win.on('close', (e) => {
    if (!quitting && store.minimizeToTray && tray) {
      e.preventDefault()
      win?.hide()
    }
  })
  win.on('closed', () => (win = null))
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (process.env['ELECTRON_RENDERER_URL'] && url.startsWith(process.env['ELECTRON_RENDERER_URL'])) return
    e.preventDefault()
  })

  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  else void win.loadFile(path.join(__dirname, '../renderer/index.html'))
}

/** Sends the whole state to the window after a change made outside it, e.g. from the tray menu. */
function pushState(): void {
  win?.webContents.send('state', state())
  updateTray()
}

function trayFailed(e: unknown): void {
  dialog.showErrorBox(PRODUCT, e instanceof Error ? e.message : String(e))
}

const trayActions: TrayActions = {
  toggle: (appId, instanceId, on) => void (on ? manager.enable(appId, instanceId) : manager.disable(appId, instanceId)).catch(trayFailed),
  setProxy: (appId, instanceId, profileId) =>
    void (async () => {
      const a = store.apps.find((x) => x.id === appId)
      if (!a) return
      const inst = instanceId && a.instances.find((i) => i.id === instanceId)
      if (instanceId && !inst) return
      await (inst ? handlers.updateInstance(appId, { ...inst, profileId }) : handlers.saveApp({ ...a, profileId }))
      pushState()
    })().catch(trayFailed)
}

let traySig = ''

function updateTray(runtime: Record<string, AppRuntime> = manager.runtime()): void {
  if (!tray) return
  const ctx: TrayContext = { apps: store.apps, profiles: store.profiles, runtime, signedIn: !!store.token }
  const update = updater.status
  const sig = traySignature(ctx, [update.phase, update.version])
  if (sig === traySig) return
  traySig = sig

  const active = store.apps.filter((a) => runtime[a.id]?.active).length
  tray.setToolTip(active ? `${PRODUCT}: ${active} protected` : `${PRODUCT}: nothing protected`)
  const menu = Menu.buildFromTemplate([
    { label: `Open ${PRODUCT}`, click: showWindow },
    ...(update.phase === 'ready' ? [{ label: `Restart to update to ${update.version}`, click: () => void updater.install() }] : []),
    { type: 'separator' },
    ...trayAppItems(ctx, trayActions),
    { type: 'separator' },
    { label: 'Quit', click: () => void requestQuit() }
  ])
  tray.setContextMenu(menu)
}

function createTray(): void {
  try {
    const img = nativeImage.createFromPath(TRAY_ICON)
    tray = new Tray(process.platform === 'darwin' ? img.resize({ width: 18, height: 18 }) : img)
    tray.on('click', showWindow)
    updateTray()
  } catch {
    tray = null
  }
}

async function requestQuit(): Promise<void> {
  const active = manager.activeCount()
  if (active) {
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      buttons: ['Quit and disconnect', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      title: `Quit ${PRODUCT}?`,
      message: `${active} application${active > 1 ? 's are' : ' is'} routed through your proxies.`,
      detail:
        'Quitting stops the local proxy relays, closes browsers that were opened through a proxy, and restores your original system proxy settings. System-wide and endpoint proxies resume automatically next time you open the app.'
    })
    if (response !== 0) return
  }
  quitting = true
  await manager.shutdown()
  app.quit()
}

// ---------------- IPC ----------------

function findProfile(id: string): ProxyProfile {
  const p = store.profiles.find((x) => x.id === id)
  if (!p) throw new Error('Proxy not found')
  return p
}

const handlers: { [K in keyof MainApi]: (...args: Parameters<MainApi[K]>) => ReturnType<MainApi[K]> | Promise<ReturnType<MainApi[K]>> } = {
  getState: () => state(),
  signIn: async (email, password) => startSession(await api.signIn(email, password)),
  signUp: async (name, email, password, acceptTerms) => startSession(await api.signUp(name, email, password, acceptTerms)),
  meta: () => api.meta().catch(() => null),
  acceptTerms: async () => {
    const account = await api.acceptTerms()
    await manager.refreshAll()
    return account
  },
  signOut: async () => {
    await api.signOut().catch(() => undefined)
    await endSession()
    return state()
  },
  authProviders: () => api.authProviders().catch(() => []),
  oauthSignIn: async (provider) => {
    const { code, verifier } = await loopback.run(
      (port, challenge) => api.oauthStartUrl(provider, port, challenge),
      (url) => void shell.openExternal(url),
      showWindow
    )
    return startSession(await api.oauthExchange(code, verifier))
  },
  cancelOAuth: () => loopback.cancel(),
  verifyEmail: (code) => api.verifyEmail(code),
  resendVerification: async () => {
    await api.resendVerification()
  },
  forgotPassword: async (email) => {
    await api.forgotPassword(email)
  },
  resetPassword: async (email, code, password) => startSession(await api.resetPassword(email, code, password)),
  updateSettings: (patch) => {
    store.setPrefs(patch)
    if (patch.launchAtLogin !== undefined) app.setLoginItemSettings({ openAtLogin: patch.launchAtLogin, args: ['--hidden'] })
    if (patch.autoUpdate !== undefined) updater.setAutoDownload(patch.autoUpdate)
    return settings()
  },
  updateStatus: () => updater.status,
  checkForUpdates: () => updater.check(),
  downloadUpdate: () => updater.download(),
  installUpdate: () => updater.install(),
  openExternal: (url) => {
    if (/^(https?|tg):\/\//.test(url)) void shell.openExternal(url)
  },
  copyText: (text) => clipboard.writeText(text),
  pickExecutable: async () => {
    const res = await dialog.showOpenDialog(win!, {
      title: 'Choose an application',
      properties: ['openFile'],
      filters:
        process.platform === 'win32'
          ? [{ name: 'Applications', extensions: ['exe', 'bat', 'cmd'] }, { name: 'All files', extensions: ['*'] }]
          : process.platform === 'darwin'
            ? [{ name: 'Applications', extensions: ['app', '*'] }]
            : [{ name: 'All files', extensions: ['*'] }],
      defaultPath: process.platform === 'darwin' ? '/Applications' : undefined
    })
    return res.canceled || !res.filePaths[0] ? null : res.filePaths[0]
  },

  account: async (fresh) => {
    const account = await api.account(fresh)
    // A plan change (renewal, upgrade, cancellation) changes what the gateway accepts.
    if (fresh) await manager.refreshAll()
    return account
  },
  plans: () => api.plans(),
  checkout: async (kind, id) => {
    const start = await api.checkout(kind, id)
    await shell.openExternal(start.url)
    return start
  },
  openBillingPortal: async () => {
    await shell.openExternal(await api.portal())
  },
  usage: (period) => api.usage(period),
  locations: (level, query) => api.locations(level, query),

  syncProfiles: () => pullProfiles(),
  saveProfile: async (profile) => {
    if (profile.session !== 'rotating' && !profile.sid) profile.sid = generateSid()
    const saved = await api.putProfile(profile)
    const list = store.profiles
    const idx = list.findIndex((p) => p.id === saved.id)
    if (idx >= 0) list[idx] = saved
    else list.push(saved)
    store.profiles = list
    await manager.refreshProfile(saved.id).catch(() => undefined)
    return store.profiles
  },
  deleteProfile: async (id) => {
    await api.deleteProfile(id)
    store.profiles = store.profiles.filter((p) => p.id !== id)
    await manager.refreshProfile(id)
    store.apps = withoutProfiles(store.apps, (p) => p === id)
    return store.profiles
  },
  rotateSession: async (id) => {
    const p = findProfile(id)
    const sid = generateSid()
    return handlers.saveProfile({ ...p, sid, sessions: sessionsOf(p).map((s) => (s === p.sid ? sid : s)) })
  },
  profileSessions: async (id) => {
    const p = findProfile(id)
    const sids = sessionsOf(p)
    if (!sids.length) return []
    const ups = await api.upstreams(specOf(p), sids)
    return sids.map((sid, i) => ({ sid, active: sid === p.sid, hostPort: upstreamToHostPort(ups[i]), url: upstreamToUrl(ups[i]) }))
  },
  addSessions: async (id, count) => {
    const p = findProfile(id)
    if (p.session === 'rotating') throw new Error('Rotating proxies get a new IP on every connection. Switch to sticky to use sessions.')
    const sessions = sessionsOf(p)
    const room = MAX_SESSIONS - sessions.length
    if (room <= 0) throw new Error(`A proxy can hold up to ${MAX_SESSIONS} sessions. Remove some first.`)
    for (let i = 0; i < Math.min(room, Math.max(1, Math.floor(count))); i++) sessions.push(generateSid())
    return handlers.saveProfile({ ...p, sessions })
  },
  removeSessions: async (id, sids) => {
    const p = findProfile(id)
    if (p.sid && sids.includes(p.sid)) throw new Error('Your apps use the active session. Make another session active first.')
    const gone = new Set(sids)
    return handlers.saveProfile({ ...p, sessions: sessionsOf(p).filter((s) => !gone.has(s)) })
  },
  useSession: async (id, sid) => {
    const p = findProfile(id)
    if (!sessionsOf(p).includes(sid)) throw new Error('That session no longer exists.')
    return handlers.saveProfile({ ...p, sid })
  },
  checkSession: async (id, sid) => {
    const p = findProfile(id)
    return checkSession(await manager.upstreamFor({ ...p, sid }), sid)
  },
  testProfile: async (id) => {
    try {
      return await testUpstream(await manager.upstreamFor(findProfile(id)))
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  },
  verifyProfile: (id) => api.verify(specOf(findProfile(id))),
  profileStrings: async (id) => {
    const up = await manager.upstreamFor(findProfile(id))
    return { hostPort: upstreamToHostPort(up), url: upstreamToUrl(up) }
  },

  saveApp: async (target) => {
    const list = store.apps
    const t: AppTarget = { ...target, exePath: target.exePath ? resolveMacBundle(target.exePath) : target.exePath }
    // Windows are managed through the instance calls; an editor opened earlier may hold a stale copy.
    const existing = list.find((a) => a.id === t.id)
    if (existing && isLaunchable(existing.kind)) t.instances = existing.instances
    if (t.kind === 'custom' && !t.processNames.length && t.exePath) t.processNames = [path.basename(t.exePath)]
    const ports = isLaunchable(t.kind) ? t.instances.map((i) => i.localPort) : [t.localPort]
    for (const port of ports.filter(Boolean)) {
      if (port < 1024 || port > 65535) throw new Error('Local port must be between 1024 and 65535.')
      if (usedPorts(list.filter((a) => a.id !== t.id)).has(port)) throw new Error(`Local port ${port} is already used by another application.`)
    }
    if (new Set(ports).size !== ports.length) throw new Error('Each window needs its own local port.')
    const idx = list.findIndex((a) => a.id === t.id)
    if (idx >= 0) list[idx] = withInstances(t, list)
    else list.push(newApp(list, t))
    store.apps = list
    await manager.refreshApp(store.apps.find((a) => a.id === t.id)!)
    return store.apps
  },
  deleteApp: async (id) => {
    await manager.disable(id)
    store.apps = store.apps.filter((a) => a.id !== id || a.builtIn)
    return store.apps
  },
  rescanApps: () => {
    store.apps = detectApps(store.apps)
    return store.apps
  },
  enableApp: (id, instanceId) => manager.enable(id, instanceId),
  disableApp: (id, instanceId) => manager.disable(id, instanceId),
  addInstance: (appId, profileId) => {
    const a = findApp(appId)
    const taken = new Set(a.instances.map((i) => i.name))
    let n = a.instances.length + 1
    while (taken.has(instanceLabel(a.kind, n))) n++
    const instance: AppInstance = { id: crypto.randomUUID().slice(0, 8), name: instanceLabel(a.kind, n), profileId, localPort: nextPort(store.apps) }
    return replaceApp({ ...a, instances: [...a.instances, instance] })
  },
  updateInstance: (appId, instance) => {
    const a = findApp(appId)
    if (!a.instances.some((i) => i.id === instance.id)) throw new Error('That window no longer exists.')
    const name = instance.name.trim().slice(0, 40)
    if (!name) throw new Error('Give the window a name.')
    return replaceApp({ ...a, instances: a.instances.map((i) => (i.id === instance.id ? { ...i, name, profileId: instance.profileId } : i)) })
  },
  removeInstance: async (appId, instanceId) => {
    const a = findApp(appId)
    if (a.instances.length <= 1) throw new Error(`${a.name} needs at least one window.`)
    await manager.disable(appId, instanceId)
    const list = await replaceApp({ ...a, instances: a.instances.filter((i) => i.id !== instanceId) })
    // The browser may hold its profile files for a moment after closing.
    const dir = instanceProfileDir(path.join(app.getPath('userData'), 'app-profiles'), appId, instanceId)
    setTimeout(() => void fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(() => undefined), 2000)
    return list
  }
}

for (const [name, fn] of Object.entries(handlers)) {
  ipcMain.handle(`pm:${name}`, async (_e, ...args: unknown[]): Promise<IpcResult<unknown>> => {
    try {
      const data = await (fn as (...a: unknown[]) => unknown)(...args)
      // Apps, windows and proxies edited in the window also appear in the tray menu.
      updateTray()
      return { ok: true, data }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  })
}

// ---------------- lifecycle ----------------

app.whenReady().then(async () => {
  if (process.platform === 'win32') app.setAppUserModelId('app.proxify.desktop')
  store.load()
  store.apps = detectApps(store.apps)
  createTray()
  manager.start()
  updater.start(store.autoUpdate)
  if (!process.argv.includes('--hidden')) createWindow()
  if (store.token) await pullProfiles().catch(() => undefined)
  const problems = store.token ? await manager.restore() : []
  updateTray()
  if (problems.length) {
    void dialog.showMessageBox({ type: 'warning', title: 'Some proxies could not resume', message: 'Some proxies could not be resumed', detail: problems.join('\n') })
  }
  app.on('activate', showWindow)
})

app.on('before-quit', (e) => {
  if (quitting) return
  e.preventDefault()
  void requestQuit()
})

app.on('window-all-closed', () => {
  if (!tray || !store.minimizeToTray) void requestQuit()
})
