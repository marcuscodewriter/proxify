import { contextBridge, ipcRenderer } from 'electron'
import type { AppRuntime, AppState, IpcResult, UpdateStatus } from '../shared/types'

function subscribe<T>(channel: string, cb: (value: T) => void): () => void {
  const listener = (_e: unknown, value: T): void => cb(value)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.off(channel, listener)
}

contextBridge.exposeInMainWorld('pm', {
  invoke: (name: string, ...args: unknown[]): Promise<IpcResult<unknown>> => ipcRenderer.invoke(`pm:${name}`, ...args),
  onRuntime: (cb: (runtime: Record<string, AppRuntime>) => void): (() => void) => subscribe('runtime', cb),
  /** Fires when the main process replaces state wholesale, e.g. the session expired. */
  onState: (cb: (state: AppState) => void): (() => void) => subscribe('state', cb),
  onUpdate: (cb: (status: UpdateStatus) => void): (() => void) => subscribe('update', cb),
  platform: process.platform
})
