import crypto from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'

const TIMEOUT_MS = 5 * 60_000

const resultPage = (ok: boolean, message: string): string => `<!doctype html><html><head><meta charset="utf-8"><title>Proxify</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:radial-gradient(circle at 30% 20%,#2a1250,#0c0818 60%);color:#ece8f7;font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}
.card{width:min(420px,90vw);padding:36px;border-radius:20px;background:rgba(24,16,44,.85);border:1px solid rgba(167,139,250,.25);text-align:center}
.icon{font-size:34px;margin-bottom:10px}h1{font-size:22px;margin:0 0 8px}p{color:#b8afd1;margin:0}</style></head>
<body><div class="card"><div class="icon">${ok ? '✓' : '⚠'}</div><h1>${ok ? "You're signed in" : 'Sign-in failed'}</h1><p>${message
  .replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)}</p></div></body></html>`

export class OAuthCanceled extends Error {
  constructor() {
    super('Sign-in was canceled.')
  }
}

/**
 * Runs one browser sign-in: listens on a random loopback port, opens the start URL, and resolves with the
 * one-time code and the verifier the server needs to redeem it. Only one sign-in can run at a time.
 */
export class LoopbackSignIn {
  private cancelCurrent: (() => void) | null = null

  cancel(): void {
    this.cancelCurrent?.()
  }

  async run(startUrl: (port: number, challenge: string) => string, open: (url: string) => void, onReturn: () => void): Promise<{ code: string; verifier: string }> {
    this.cancel()
    const verifier = crypto.randomBytes(32).toString('base64url')
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
    const server = http.createServer()
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const port = (server.address() as AddressInfo).port

    try {
      const code = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Sign-in timed out. Please try again.')), TIMEOUT_MS)
        this.cancelCurrent = () => {
          clearTimeout(timer)
          reject(new OAuthCanceled())
        }
        server.on('request', (req, res) => {
          const url = new URL(req.url ?? '/', 'http://127.0.0.1')
          if (req.method !== 'GET' || url.pathname !== '/callback') {
            res.writeHead(404).end()
            return
          }
          const code = url.searchParams.get('code')
          const error = url.searchParams.get('error')
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
          res.end(resultPage(!!code, code ? 'You can close this tab and return to Proxify.' : (error ?? 'Please return to Proxify and try again.')))
          clearTimeout(timer)
          onReturn()
          if (code) resolve(code)
          else reject(new Error(error ?? 'Sign-in failed. Please try again.'))
        })
        open(startUrl(port, challenge))
      })
      return { code, verifier }
    } finally {
      this.cancelCurrent = null
      server.close()
      server.closeAllConnections()
    }
  }
}
