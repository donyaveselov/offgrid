import { create } from 'zustand'

export type View = 'chat' | 'models' | 'settings' | 'diagnostics'

interface UiState {
  view: View
  toast: string | null
  /** Diagnostics own the model while they run, so chatting waits. */
  testing: boolean
  show: (view: View) => void
  notify: (message: string) => void
}

let timer: ReturnType<typeof setTimeout> | undefined

export const useUi = create<UiState>((set) => ({
  view: 'chat',
  toast: null,
  testing: false,
  show: (view) => set({ view }),
  notify: (toast) => {
    clearTimeout(timer)
    set({ toast })
    timer = setTimeout(() => set({ toast: null }), 5000)
  }
}))
