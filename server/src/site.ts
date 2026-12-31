import fs from 'node:fs'
import path from 'node:path'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml'
}

export interface SiteFile {
  type: string
  body: Buffer
  /** HTML must revalidate so a new release's download links show up at once; assets can be cached. */
  cache: string
}

/**
 * Serves the download website from a folder. "/terms" finds terms.html, and `%NAME%` placeholders in
 * HTML are filled from `vars` so the same files work on any domain.
 */
export class Site {
  private readonly root: string

  constructor(
    dir: string,
    private readonly vars: Record<string, string>
  ) {
    this.root = path.resolve(dir)
  }

  private resolve(pathname: string): string | null {
    let rel: string
    try {
      rel = decodeURIComponent(pathname)
    } catch {
      return null
    }
    if (rel.includes('\0')) return null
    const base = path.resolve(this.root, '.' + path.posix.normalize('/' + rel))
    if (base !== this.root && !base.startsWith(this.root + path.sep)) return null
    for (const candidate of [base, path.join(base, 'index.html'), base + '.html']) {
      try {
        if (fs.statSync(candidate).isFile()) return candidate
      } catch {
        /* try the next form */
      }
    }
    return null
  }

  get(pathname: string): SiteFile | null {
    const file = this.resolve(pathname)
    if (!file) return null
    const ext = path.extname(file).toLowerCase()
    const type = TYPES[ext] ?? 'application/octet-stream'
    let body = fs.readFileSync(file)
    if (ext === '.html') body = Buffer.from(body.toString('utf8').replace(/%([A-Z_]+)%/g, (m, k: string) => this.vars[k] ?? m))
    return { type, body, cache: ext === '.html' ? 'no-cache' : 'public, max-age=3600' }
  }

  notFound(): SiteFile | null {
    return this.get('/404')
  }
}
