import { app, safeStorage } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import type { AppTarget, ProxyProfile } from '../shared/types'

interface StoreFile {
  version: 2
  /** Proxify sign-in token. */
  token: string
  email: string
  minimizeToTray: boolean
  launchAtLogin: boolean
  /** Download updates in the background and install them on quit. */
  autoUpdate: boolean
  /** Local copy of the account's saved proxies, so apps resume even when offline. */
  profiles: ProxyProfile[]
  apps: AppTarget[]
  /** System proxy settings captured before we changed them, so they can be restored. */
  systemProxyBackup: unknown
}

const DEFAULTS: StoreFile = {
  version: 2,
  token: '',
  email: '',
  minimizeToTray: true,
  launchAtLogin: false,
  autoUpdate: true,
  profiles: [],
  apps: [],
  systemProxyBackup: null
}

const ENC_PREFIX = 'enc:'

export function canEncrypt(): boolean {
  try {
    return safeStorage.isEncryptionAvailable()
  } catch {
    return false
  }
}

function encrypt(value: string): string {
  if (!value || !canEncrypt()) return value
  return ENC_PREFIX + safeStorage.encryptString(value).toString('base64')
}

function decrypt(value: string): string {
  if (!value?.startsWith(ENC_PREFIX)) return value
  try {
    return safeStorage.decryptString(Buffer.from(value.slice(ENC_PREFIX.length), 'base64'))
  } catch {
    return ''
  }
}

class Store {
  private data: StoreFile = { ...DEFAULTS }
  readonly file: string

  constructor() {
    this.file = path.join(app.getPath('userData'), 'config.json')
  }

  load(): void {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<StoreFile>
      this.data = { ...DEFAULTS, ...raw, version: 2 }
    } catch {
      this.data = { ...DEFAULTS }
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = `${this.file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 })
    fs.renameSync(tmp, this.file)
  }

  get token(): string {
    return decrypt(this.data.token)
  }

  get email(): string {
    return this.data.email
  }

  get tokenEncrypted(): boolean {
    return this.data.token.startsWith(ENC_PREFIX)
  }

  setSession(token: string, email: string): void {
    this.data.token = encrypt(token)
    this.data.email = email
    this.save()
  }

  clearSession(): void {
    this.data.token = ''
    this.data.email = ''
    this.data.profiles = []
    this.data.apps = this.data.apps.map((a) => ({ ...a, profileId: null, enabled: false, instances: (a.instances ?? []).map((i) => ({ ...i, profileId: null })) }))
    this.save()
  }

  get minimizeToTray(): boolean {
    return this.data.minimizeToTray
  }

  get launchAtLogin(): boolean {
    return this.data.launchAtLogin
  }

  get autoUpdate(): boolean {
    return this.data.autoUpdate
  }

  setPrefs(p: { minimizeToTray?: boolean; launchAtLogin?: boolean; autoUpdate?: boolean }): void {
    Object.assign(this.data, p)
    this.save()
  }

  get profiles(): ProxyProfile[] {
    return this.data.profiles
  }

  set profiles(list: ProxyProfile[]) {
    this.data.profiles = list
    this.save()
  }

  get apps(): AppTarget[] {
    return this.data.apps
  }

  set apps(list: AppTarget[]) {
    this.data.apps = list
    this.save()
  }

  get systemProxyBackup(): unknown {
    return this.data.systemProxyBackup
  }

  set systemProxyBackup(v: unknown) {
    this.data.systemProxyBackup = v
    this.save()
  }
}

export const store = new Store()
