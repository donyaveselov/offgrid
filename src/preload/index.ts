import { contextBridge, ipcRenderer } from 'electron'
import { isCall, isEvent, type Bridge } from '@shared/ipc'

// Only names in the shared contract cross the bridge; the renderer never gets ipcRenderer itself.
const bridge = {
  call: (name: string, ...args: unknown[]) =>
    isCall(name) ? ipcRenderer.invoke(name, ...args) : Promise.reject(new Error(`Unknown call: ${name}`)),
  on: (name: string, listener: (payload: unknown) => void) => {
    if (!isEvent(name)) throw new Error(`Unknown event: ${name}`)
    const handler = (_: unknown, payload: unknown) => listener(payload)
    ipcRenderer.on(name, handler)
    return () => ipcRenderer.removeListener(name, handler)
  },
  platform: process.platform,
  devMode: process.argv.includes('--offgrid-dev-mode')
}

contextBridge.exposeInMainWorld('offgrid', bridge as unknown as Bridge)
