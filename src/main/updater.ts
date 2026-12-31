import { app } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { UpdateStatus } from '../shared/types'

const FIRST_CHECK_MS = 15_000
const CHECK_EVERY_MS = 6 * 3600_000

function unsupportedReason(): string | null {
  if (!app.isPackaged) return 'Updates are only available in installed builds.'
  if (process.env['PORTABLE_EXECUTABLE_DIR']) return "The portable version doesn't update itself. Download the newest version from the website, or use the installer to get automatic updates."
  if (process.platform === 'linux' && !process.env['APPIMAGE']) return 'Installed from a .deb package: install the newest .deb from the website to update, or use the AppImage for automatic updates.'
  return null
}

/**
 * Background updates through electron-updater. The feed is the Proxify server's /v1/updates/, which redirects
 * to wherever the installers are hosted (DOWNLOADS_URL), so release hosting can move without an app update.
 */
export class Updater {
  private s: UpdateStatus
  private timer: NodeJS.Timeout | null = null

  constructor(
    feedUrl: string,
    private readonly onChange: (s: UpdateStatus) => void,
    /** Stops relays and restores the system proxy before the installer replaces the app. */
    private readonly beforeInstall: () => Promise<void>
  ) {
    const reason = unsupportedReason()
    this.s = { supported: !reason, unsupportedReason: reason, phase: 'idle', version: null, percent: 0, error: null, checkedAt: null }
    if (reason) return
    autoUpdater.setFeedURL({ provider: 'generic', url: feedUrl })
    autoUpdater.autoInstallOnAppQuit = true
    autoUpdater.on('checking-for-update', () => this.set({ phase: 'checking', error: null }))
    autoUpdater.on('update-available', (info) => this.set({ phase: autoUpdater.autoDownload ? 'downloading' : 'available', version: info.version, percent: 0, checkedAt: Date.now() }))
    autoUpdater.on('update-not-available', () => this.set({ phase: 'latest', checkedAt: Date.now() }))
    autoUpdater.on('download-progress', (p) => this.set({ phase: 'downloading', percent: Math.round(p.percent) }))
    autoUpdater.on('update-downloaded', (info) => this.set({ phase: 'ready', version: info.version, percent: 100 }))
    autoUpdater.on('error', (e) => this.set({ phase: 'error', error: friendly(e), checkedAt: Date.now() }))
  }

  get status(): UpdateStatus {
    return this.s
  }

  private set(patch: Partial<UpdateStatus>): void {
    // A finished download stays ready even if a later background check fails.
    if (this.s.phase === 'ready' && patch.phase && patch.phase !== 'ready') return
    this.s = { ...this.s, ...patch }
    this.onChange(this.s)
  }

  start(autoDownload: boolean): void {
    if (!this.s.supported) return
    autoUpdater.autoDownload = autoDownload
    const tick = (): void => {
      void this.check()
      this.timer = setTimeout(tick, CHECK_EVERY_MS)
    }
    this.timer = setTimeout(tick, FIRST_CHECK_MS)
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer)
  }

  setAutoDownload(on: boolean): void {
    if (!this.s.supported) return
    autoUpdater.autoDownload = on
    if (on && this.s.phase === 'available') void this.download()
  }

  async check(): Promise<UpdateStatus> {
    if (!this.s.supported || this.s.phase === 'ready' || this.s.phase === 'downloading') return this.s
    await autoUpdater.checkForUpdates().catch(() => undefined)
    return this.s
  }

  async download(): Promise<void> {
    if (this.s.phase !== 'available') return
    this.set({ phase: 'downloading', percent: 0 })
    await autoUpdater.downloadUpdate().catch(() => undefined)
  }

  async install(): Promise<void> {
    if (this.s.phase !== 'ready') throw new Error('No update has been downloaded yet.')
    await this.beforeInstall()
    // Silent install, then relaunch the new version.
    autoUpdater.quitAndInstall(true, true)
  }
}

function friendly(e: Error): string {
  const m = e?.message ?? String(e)
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|net::ERR_|getaddrinfo/i.test(m)) return "Couldn't reach the update server. Check your internet connection."
  if (/404|No published versions|Cannot find .*latest/i.test(m)) return 'No updates have been published yet.'
  if (/signature|code sign|not signed/i.test(m)) return "The downloaded update isn't signed correctly, so it wasn't installed."
  return m.split('\n')[0].slice(0, 200)
}
