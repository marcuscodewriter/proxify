import type { ReactNode } from 'react'
import logoUrl from '../assets/logo.svg'

export function Logo({ big }: { big?: boolean }): ReactNode {
  return <img src={logoUrl} alt="Proxify" className={`brand-logo${big ? ' big' : ''}`} draggable={false} />
}
