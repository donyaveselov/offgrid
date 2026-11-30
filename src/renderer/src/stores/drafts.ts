import { create } from 'zustand'
import type { Attachment } from '@shared/types'

export interface Draft {
  text: string
  files: Attachment[]
}

/** Key of the draft for a chat that does not exist yet. */
export const NEW_CHAT = 'new'
export const EMPTY_DRAFT: Draft = { text: '', files: [] }

interface DraftsState {
  drafts: Record<string, Draft>
  setText: (key: string, text: string) => void
  setFiles: (key: string, change: (files: Attachment[]) => Attachment[]) => void
  clear: (key: string) => void
}

/** Unsent messages, one per chat. In memory only, so text that was never sent is not written to disk. */
export const useDrafts = create<DraftsState>((set, get) => {
  const patch = (key: string, change: Partial<Draft>) => {
    const { drafts } = get()
    set({ drafts: { ...drafts, [key]: { ...(drafts[key] ?? EMPTY_DRAFT), ...change } } })
  }
  return {
    drafts: {},
    setText: (key, text) => patch(key, { text }),
    setFiles: (key, change) => patch(key, { files: change((get().drafts[key] ?? EMPTY_DRAFT).files) }),
    clear: (key) => {
      const { [key]: _, ...rest } = get().drafts
      set({ drafts: rest })
    }
  }
})
