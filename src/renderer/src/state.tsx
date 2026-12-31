import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Account, AppRuntime, AppState, AppTarget, CheckoutKind, ProxyProfile, Settings, UpdateStatus } from '../../shared/types'
import type { Page } from './App'
import { api, bridge } from './api'
import { errMsg } from './util'

export interface Toast {
  id: number
  kind: 'success' | 'error' | 'info'
  text: string
}

export interface AuthRequest {
  mode: 'signin' | 'signup'
  /** Why sign-in is needed, e.g. "Sign in to route Chrome through a proxy." */
  reason?: string
}

/** What to do once the user has signed in (and verified their email), so they land where they were headed. */
export interface Intent {
  page: Page
  checkout?: { kind: CheckoutKind; id: string }
}

interface Ctx {
  ready: boolean
  signedIn: boolean
  settings: Settings | null
  profiles: ProxyProfile[]
  apps: AppTarget[]
  runtime: Record<string, AppRuntime>
  account: Account | null
  /** True once the first account load after sign-in has finished, whether or not it succeeded. */
  accountChecked: boolean
  update: UpdateStatus | null
  setUpdate(s: UpdateStatus): void
  setAccount(a: Account): void
  setState(s: AppState): void
  setSettings(s: Settings): void
  setProfiles(p: ProxyProfile[]): void
  setApps(a: AppTarget[]): void
  setRuntimeFor(id: string, r: AppRuntime): void
  /** Reloads plan and traffic; `fresh` also re-applies them to running proxies. */
  refreshAccount(fresh?: boolean): Promise<Account | null>
  toast(kind: Toast['kind'], text: string): void
  toasts: Toast[]
  dismissToast(id: number): void
  /** Runs an async action, toasting any error. Returns undefined on failure. */
  run<T>(fn: () => Promise<T>, success?: string): Promise<T | undefined>
  /** The sign-in dialog, open while not null. */
  auth: AuthRequest | null
  openSignIn(req?: Partial<AuthRequest> & { intent?: Intent }): void
  closeSignIn(): void
  intent: Intent | null
  /** Returns the pending intent and clears it. */
  takeIntent(): Intent | null
}

const AppCtx = createContext<Ctx | null>(null)

export function AppProvider({ children }: { children: ReactNode }): ReactNode {
  const [state, setState] = useState<AppState | null>(null)
  const [account, setAccount] = useState<Account | null>(null)
  const [accountChecked, setAccountChecked] = useState(false)
  const [update, setUpdate] = useState<UpdateStatus | null>(null)
  const [toasts, setToasts] = useState<Toast[]>([])
  const [auth, setAuth] = useState<AuthRequest | null>(null)
  const [intent, setIntent] = useState<Intent | null>(null)
  const intentRef = useRef<Intent | null>(null)
  intentRef.current = intent
  const nextId = useRef(1)

  const openSignIn = useCallback((req: Partial<AuthRequest> & { intent?: Intent } = {}) => {
    setAuth({ mode: req.mode ?? 'signin', reason: req.reason })
    setIntent(req.intent ?? null)
  }, [])
  const closeSignIn = useCallback(() => {
    setAuth(null)
    setIntent(null)
  }, [])
  const takeIntent = useCallback(() => {
    const i = intentRef.current
    intentRef.current = null
    setIntent(null)
    return i
  }, [])

  const toast = useCallback((kind: Toast['kind'], text: string) => {
    const id = nextId.current++
    setToasts((t) => [...t, { id, kind, text }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 7000 : 3500)
  }, [])

  const run = useCallback(
    async <T,>(fn: () => Promise<T>, success?: string): Promise<T | undefined> => {
      try {
        const r = await fn()
        if (success) toast('success', success)
        return r
      } catch (e) {
        toast('error', errMsg(e))
        return undefined
      }
    },
    [toast]
  )

  const refreshAccount = useCallback(async (fresh = false) => {
    try {
      const a = await api.account(fresh)
      setAccount(a)
      return a
    } catch {
      return null
    } finally {
      setAccountChecked(true)
    }
  }, [])

  const signedIn = !!state?.settings.signedIn
  useEffect(() => {
    void api.getState().then(setState)
    const offRuntime = bridge.onRuntime((runtime) => setState((s) => (s ? { ...s, runtime } : s)))
    const offState = bridge.onState(setState)
    void api.updateStatus().then(setUpdate)
    const offUpdate = bridge.onUpdate(setUpdate)
    return () => {
      offRuntime()
      offState()
      offUpdate()
    }
  }, [])

  useEffect(() => {
    if (!signedIn) {
      setAccount(null)
      setAccountChecked(false)
      return
    }
    setAuth(null)
    void refreshAccount()
    const t = setInterval(() => void refreshAccount(), 60_000)
    return () => clearInterval(t)
  }, [signedIn, refreshAccount])

  const value = useMemo<Ctx>(
    () => ({
      ready: !!state,
      signedIn,
      settings: state?.settings ?? null,
      profiles: state?.profiles ?? [],
      apps: state?.apps ?? [],
      runtime: state?.runtime ?? {},
      account,
      accountChecked,
      update,
      setUpdate,
      setAccount,
      setState,
      setSettings: (settings) => setState((s) => (s ? { ...s, settings } : s)),
      setProfiles: (profiles) => setState((s) => (s ? { ...s, profiles } : s)),
      setApps: (apps) => setState((s) => (s ? { ...s, apps } : s)),
      setRuntimeFor: (id, r) => setState((s) => (s ? { ...s, runtime: { ...s.runtime, [id]: r } } : s)),
      refreshAccount,
      toast,
      toasts,
      dismissToast: (id) => setToasts((t) => t.filter((x) => x.id !== id)),
      run,
      auth,
      openSignIn,
      closeSignIn,
      intent,
      takeIntent
    }),
    [state, signedIn, account, accountChecked, update, refreshAccount, toast, toasts, run, auth, openSignIn, closeSignIn, intent, takeIntent]
  )

  return <AppCtx.Provider value={value}>{children}</AppCtx.Provider>
}

export function useApp(): Ctx {
  const c = useContext(AppCtx)
  if (!c) throw new Error('useApp outside provider')
  return c
}

/** Small data-loading hook with reload + error state. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []): { data: T | undefined; error: string | null; loading: boolean; reload: () => Promise<void> } {
  const [data, setData] = useState<T>()
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const fnRef = useRef(fn)
  fnRef.current = fn
  const reload = useCallback(async () => {
    setLoading(true)
    try {
      setData(await fnRef.current())
      setError(null)
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => {
    void reload()
  }, deps)
  return { data, error, loading, reload }
}
