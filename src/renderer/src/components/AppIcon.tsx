import { AppWindow, Compass, Earth, Flame, Globe, Monitor, Plug, Send, Shield } from 'lucide-react'
import type { ReactNode } from 'react'
import type { AppTarget } from '../../../shared/types'

const STYLES: Record<string, { bg: string; icon: ReactNode }> = {
  system: { bg: 'linear-gradient(135deg,#a78bfa,#6d28d9)', icon: <Monitor size={22} /> },
  chrome: { bg: 'linear-gradient(135deg,#ea4335,#fbbc05 55%,#34a853)', icon: <Earth size={22} /> },
  edge: { bg: 'linear-gradient(135deg,#0c59a4,#35c1f1 60%,#54c766)', icon: <Compass size={22} /> },
  brave: { bg: 'linear-gradient(135deg,#fb542b,#ff7c4b)', icon: <Shield size={22} /> },
  chromium: { bg: 'linear-gradient(135deg,#1a73e8,#5f9cf2)', icon: <Earth size={22} /> },
  vivaldi: { bg: 'linear-gradient(135deg,#ef3939,#b72d2d)', icon: <Globe size={22} /> },
  opera: { bg: 'linear-gradient(135deg,#ff1b2d,#a70014)', icon: <Globe size={22} /> },
  firefox: { bg: 'linear-gradient(135deg,#ff9400,#ff3750 60%,#9059ff)', icon: <Flame size={22} /> },
  telegram: { bg: 'linear-gradient(135deg,#2aabee,#229ed9)', icon: <Send size={20} /> }
}

export function AppIcon({ app, size = 44 }: { app: AppTarget; size?: number }): ReactNode {
  const s = STYLES[app.id] ?? (app.kind === 'endpoint' ? { bg: 'linear-gradient(135deg,#64748b,#334155)', icon: <Plug size={22} /> } : null)
  return (
    <div className="app-icon" style={{ width: size, height: size, background: s?.bg ?? 'linear-gradient(135deg,#6366f1,#8b5cf6)' }}>
      {s?.icon ?? (app.name ? <span className="app-icon-letter">{app.name[0].toUpperCase()}</span> : <AppWindow size={22} />)}
    </div>
  )
}
