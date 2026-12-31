import type { AppRuntime, AppState, IpcResult, MainApiAsync, UpdateStatus } from '../../shared/types'

interface Bridge {
  invoke(name: string, ...args: unknown[]): Promise<IpcResult<unknown>>
  onRuntime(cb: (runtime: Record<string, AppRuntime>) => void): () => void
  onState(cb: (state: AppState) => void): () => void
  onUpdate(cb: (status: UpdateStatus) => void): () => void
  platform: NodeJS.Platform
}

declare global {
  interface Window {
    pm: Bridge
  }
}

export const bridge = window.pm

/** Typed proxy over IPC: `api.nmMe()` calls the `nmMe` handler in the main process. */
export const api = new Proxy({} as MainApiAsync, {
  get: (_t, name: string) =>
    async (...args: unknown[]) => {
      const res = await bridge.invoke(name, ...args)
      if (!res.ok) throw new Error(res.error)
      return res.data
    }
})
