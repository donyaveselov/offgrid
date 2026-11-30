import type { Bridge } from '@shared/ipc'

declare global {
  interface Window { offgrid: Bridge }
}

export const call: Bridge['call'] = (name, ...args) => window.offgrid.call(name, ...args)
export const on: Bridge['on'] = (name, listener) => window.offgrid.on(name, listener)

/** Electron prefixes errors that cross IPC; people should only see the reason. */
export function reason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '')
}
