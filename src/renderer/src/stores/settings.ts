import { create } from 'zustand'
import { DEFAULT_SETTINGS, type Settings } from '@shared/types'
import { call } from '../lib/bridge'

interface SettingsState {
  settings: Settings
  hydrate: () => Promise<void>
  update: (patch: Partial<Settings>) => Promise<void>
}

/** Updates still being saved, and the last settings known to be saved. */
let pending = 0
let updateSeq = 0
let saved: Settings = DEFAULT_SETTINGS

export const useSettings = create<SettingsState>((set, get) => ({
  settings: DEFAULT_SETTINGS,
  hydrate: async () => set({ settings: await call('settings:get') }),
  update: async (patch) => {
    if (pending === 0) saved = get().settings
    const seq = ++updateSeq
    pending++
    // Shown at once; main answers with the validated version.
    set({ settings: { ...get().settings, ...patch } })
    try {
      saved = (await call('settings:set', patch)) ?? get().settings
    } finally {
      pending--
      // A newer change is already on screen and brings its own answer. After a failure this undoes the change.
      if (seq === updateSeq) set({ settings: saved })
    }
  }
}))
