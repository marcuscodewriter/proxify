import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

async function sh(cmd: string, args: string[]): Promise<string> {
  const { stdout } = await run(cmd, args, { windowsHide: true, timeout: 15_000 })
  return stdout.toString()
}

async function has(cmd: string): Promise<boolean> {
  try {
    await sh(process.platform === 'win32' ? 'where' : 'which', [cmd])
    return true
  } catch {
    return false
  }
}

// ---------------- Windows ----------------

const WIN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'

interface WinBackup {
  platform: 'win32'
  ProxyEnable: number
  ProxyServer: string | null
  ProxyOverride: string | null
  AutoConfigURL: string | null
}

async function winRead(name: string): Promise<string | null> {
  try {
    const out = await sh('reg', ['query', WIN_KEY, '/v', name])
    const m = out.match(new RegExp(`${name}\\s+REG_\\w+\\s+(.*)`))
    return m ? m[1].trim() : null
  } catch {
    return null
  }
}

async function winWrite(name: string, type: 'REG_SZ' | 'REG_DWORD', value: string): Promise<void> {
  await sh('reg', ['add', WIN_KEY, '/v', name, '/t', type, '/d', value, '/f'])
}

async function winDelete(name: string): Promise<void> {
  try {
    await sh('reg', ['delete', WIN_KEY, '/v', name, '/f'])
  } catch {
    /* value did not exist */
  }
}

/** Tells WinINet-based apps the settings changed, so they take effect without a restart. */
async function winRefresh(): Promise<void> {
  const script = `
$sig = '[DllImport("wininet.dll", SetLastError = true)] public static extern bool InternetSetOption(IntPtr h, int o, IntPtr b, int l);'
$t = Add-Type -MemberDefinition $sig -Name WinInet -Namespace PM -PassThru
[void]$t::InternetSetOption([IntPtr]::Zero, 39, [IntPtr]::Zero, 0)
[void]$t::InternetSetOption([IntPtr]::Zero, 37, [IntPtr]::Zero, 0)`
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  try {
    await sh('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded])
  } catch {
    /* settings still apply to newly started apps */
  }
}

async function winBackup(): Promise<WinBackup> {
  return {
    platform: 'win32',
    ProxyEnable: Number(await winRead('ProxyEnable')) || 0,
    ProxyServer: await winRead('ProxyServer'),
    ProxyOverride: await winRead('ProxyOverride'),
    AutoConfigURL: await winRead('AutoConfigURL')
  }
}

async function winEnable(port: number): Promise<void> {
  await winWrite('ProxyServer', 'REG_SZ', `127.0.0.1:${port}`)
  await winWrite('ProxyOverride', 'REG_SZ', 'localhost;127.*;10.*;192.168.*;<local>')
  await winDelete('AutoConfigURL')
  await winWrite('ProxyEnable', 'REG_DWORD', '1')
  await winRefresh()
}

async function winRestore(b: WinBackup | null): Promise<void> {
  await winWrite('ProxyEnable', 'REG_DWORD', String(b?.ProxyEnable ?? 0))
  if (b?.ProxyServer) await winWrite('ProxyServer', 'REG_SZ', b.ProxyServer)
  else await winDelete('ProxyServer')
  if (b?.ProxyOverride) await winWrite('ProxyOverride', 'REG_SZ', b.ProxyOverride)
  else await winDelete('ProxyOverride')
  if (b?.AutoConfigURL) await winWrite('AutoConfigURL', 'REG_SZ', b.AutoConfigURL)
  await winRefresh()
}

async function winCurrentPort(): Promise<number | null> {
  if (Number(await winRead('ProxyEnable')) !== 1) return null
  const server = (await winRead('ProxyServer')) ?? ''
  const m = server.match(/(?:^|=)127\.0\.0\.1:(\d+)/)
  return m ? Number(m[1]) : null
}

// ---------------- macOS ----------------

interface MacProxyState {
  enabled: boolean
  server: string
  port: string
}

interface MacBackup {
  platform: 'darwin'
  services: Record<string, { web: MacProxyState; secure: MacProxyState }>
}

async function macServices(): Promise<string[]> {
  const out = await sh('networksetup', ['-listallnetworkservices'])
  return out
    .split('\n')
    .slice(1)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('*'))
}

async function macGet(flag: string, service: string): Promise<MacProxyState> {
  const out = await sh('networksetup', [flag, service])
  const get = (k: string): string => out.match(new RegExp(`^${k}:\\s*(.*)$`, 'm'))?.[1]?.trim() ?? ''
  return { enabled: get('Enabled') === 'Yes', server: get('Server'), port: get('Port') }
}

async function macBackup(): Promise<MacBackup> {
  const services: MacBackup['services'] = {}
  for (const s of await macServices()) {
    services[s] = { web: await macGet('-getwebproxy', s), secure: await macGet('-getsecurewebproxy', s) }
  }
  return { platform: 'darwin', services }
}

async function macEnable(port: number): Promise<void> {
  for (const s of await macServices()) {
    await sh('networksetup', ['-setwebproxy', s, '127.0.0.1', String(port)])
    await sh('networksetup', ['-setsecurewebproxy', s, '127.0.0.1', String(port)])
    await sh('networksetup', ['-setproxybypassdomains', s, 'localhost', '127.0.0.1', '*.local', '169.254/16'])
  }
}

async function macRestore(b: MacBackup | null): Promise<void> {
  for (const s of await macServices()) {
    const prev = b?.services?.[s]
    for (const [kind, setFlag, stateFlag] of [
      ['web', '-setwebproxy', '-setwebproxystate'],
      ['secure', '-setsecurewebproxy', '-setsecurewebproxystate']
    ] as const) {
      const p = prev?.[kind]
      if (p?.enabled && p.server && p.port) await sh('networksetup', [setFlag, s, p.server, p.port])
      else await sh('networksetup', [stateFlag, s, 'off'])
    }
  }
}

async function macCurrentPort(): Promise<number | null> {
  for (const s of await macServices()) {
    const web = await macGet('-getwebproxy', s)
    if (web.enabled && web.server === '127.0.0.1') return Number(web.port) || null
  }
  return null
}

// ---------------- Linux (GNOME and KDE) ----------------

interface LinuxBackup {
  platform: 'linux'
  gnome: { mode: string; httpHost: string; httpPort: string; httpsHost: string; httpsPort: string } | null
  kde: { tool: string; type: string; http: string; https: string } | null
}

const G = 'org.gnome.system.proxy'

async function kdeTool(): Promise<string | null> {
  for (const t of ['kwriteconfig6', 'kwriteconfig5']) if (await has(t)) return t
  return null
}

async function kdeRead(key: string): Promise<string> {
  const tool = (await has('kreadconfig6')) ? 'kreadconfig6' : 'kreadconfig5'
  try {
    return (await sh(tool, ['--file', 'kioslaverc', '--group', 'Proxy Settings', '--key', key])).trim()
  } catch {
    return ''
  }
}

async function linuxBackup(): Promise<LinuxBackup> {
  const b: LinuxBackup = { platform: 'linux', gnome: null, kde: null }
  if (await has('gsettings')) {
    const g = async (schema: string, key: string): Promise<string> => (await sh('gsettings', ['get', schema, key])).trim()
    b.gnome = {
      mode: await g(G, 'mode'),
      httpHost: await g(`${G}.http`, 'host'),
      httpPort: await g(`${G}.http`, 'port'),
      httpsHost: await g(`${G}.https`, 'host'),
      httpsPort: await g(`${G}.https`, 'port')
    }
  }
  const tool = await kdeTool()
  if (tool) b.kde = { tool, type: await kdeRead('ProxyType'), http: await kdeRead('httpProxy'), https: await kdeRead('httpsProxy') }
  return b
}

const unquote = (v: string): string => v.replace(/^'(.*)'$/, '$1')

async function linuxEnable(port: number): Promise<void> {
  let applied = false
  if (await has('gsettings')) {
    await sh('gsettings', ['set', `${G}.http`, 'host', '127.0.0.1'])
    await sh('gsettings', ['set', `${G}.http`, 'port', String(port)])
    await sh('gsettings', ['set', `${G}.https`, 'host', '127.0.0.1'])
    await sh('gsettings', ['set', `${G}.https`, 'port', String(port)])
    await sh('gsettings', ['set', G, 'mode', 'manual'])
    applied = true
  }
  const tool = await kdeTool()
  if (tool) {
    const w = (k: string, v: string): Promise<string> => sh(tool, ['--file', 'kioslaverc', '--group', 'Proxy Settings', '--key', k, v])
    await w('httpProxy', `http://127.0.0.1 ${port}`)
    await w('httpsProxy', `http://127.0.0.1 ${port}`)
    await w('ProxyType', '1')
    applied = true
  }
  if (!applied) throw new Error('No supported desktop proxy settings found (GNOME gsettings or KDE kwriteconfig). Use per-app routing instead.')
}

async function linuxRestore(b: LinuxBackup | null): Promise<void> {
  if (await has('gsettings')) {
    const g = b?.gnome
    await sh('gsettings', ['set', G, 'mode', g ? unquote(g.mode) : 'none'])
    if (g) {
      await sh('gsettings', ['set', `${G}.http`, 'host', unquote(g.httpHost)])
      await sh('gsettings', ['set', `${G}.http`, 'port', g.httpPort])
      await sh('gsettings', ['set', `${G}.https`, 'host', unquote(g.httpsHost)])
      await sh('gsettings', ['set', `${G}.https`, 'port', g.httpsPort])
    }
  }
  const tool = await kdeTool()
  if (tool) {
    const k = b?.kde
    const w = (key: string, v: string): Promise<string> => sh(tool, ['--file', 'kioslaverc', '--group', 'Proxy Settings', '--key', key, v])
    await w('ProxyType', k?.type || '0')
    if (k) {
      await w('httpProxy', k.http)
      await w('httpsProxy', k.https)
    }
  }
}

async function linuxCurrentPort(): Promise<number | null> {
  if (await has('gsettings')) {
    const mode = unquote((await sh('gsettings', ['get', G, 'mode'])).trim())
    const host = unquote((await sh('gsettings', ['get', `${G}.http`, 'host'])).trim())
    if (mode === 'manual' && host === '127.0.0.1') return Number((await sh('gsettings', ['get', `${G}.http`, 'port'])).trim()) || null
  }
  if (await kdeTool()) {
    const m = (await kdeRead('httpProxy')).match(/127\.0\.0\.1[ :](\d+)/)
    if ((await kdeRead('ProxyType')) === '1' && m) return Number(m[1])
  }
  return null
}

// ---------------- public API ----------------

export async function backupSystemProxy(): Promise<unknown> {
  if (process.platform === 'win32') return winBackup()
  if (process.platform === 'darwin') return macBackup()
  return linuxBackup()
}

export async function enableSystemProxy(port: number): Promise<void> {
  if (process.platform === 'win32') return winEnable(port)
  if (process.platform === 'darwin') return macEnable(port)
  return linuxEnable(port)
}

export async function restoreSystemProxy(backup: unknown): Promise<void> {
  const b = backup as { platform?: string } | null
  const mine = b?.platform === process.platform ? b : null
  if (process.platform === 'win32') return winRestore(mine as WinBackup | null)
  if (process.platform === 'darwin') return macRestore(mine as MacBackup | null)
  return linuxRestore(mine as LinuxBackup | null)
}

/** Port of our relay if the OS proxy currently points at 127.0.0.1, else null. */
export async function currentSystemProxyPort(): Promise<number | null> {
  try {
    if (process.platform === 'win32') return await winCurrentPort()
    if (process.platform === 'darwin') return await macCurrentPort()
    return await linuxCurrentPort()
  } catch {
    return null
  }
}
