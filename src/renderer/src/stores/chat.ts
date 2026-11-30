import { create } from 'zustand'
import type { Attachment, ChatDelta, ChatDone, Conversation, ConversationSummary, Message } from '@shared/types'
import { cannotFit, TOO_LONG } from '@shared/tokens'
import { call, reason } from '../lib/bridge'
import { titleFrom } from '../lib/format'
import { buildHistory } from '../lib/prompt'
import { useDrafts } from './drafts'
import { useModels } from './models'
import { useSettings } from './settings'
import { useUi } from './ui'

/** The answer being written. Kept apart from conversations so a token re-renders one message, not the list. */
export interface Live {
  runId: string
  conversationId: string
  message: Message
}

interface ChatState {
  summaries: ConversationSummary[]
  active: Conversation | null
  live: Live | null
  /** Turns the last answer could not see. */
  dropped: number
  hydrate: () => Promise<void>
  newChat: () => void
  open: (id: string) => Promise<void>
  rename: (id: string, title: string) => Promise<void>
  remove: (id: string) => Promise<void>
  send: (text: string, attachments: Attachment[]) => Promise<boolean>
  regenerate: () => Promise<void>
  stop: () => Promise<void>
  /** Saves what has been written of the running answer so far. */
  saveLive: () => void
  onDelta: (delta: ChatDelta) => void
  onDone: (done: ChatDone) => Promise<void>
}

const SAVE_LIVE_MS = 2000
const uid = () => crypto.randomUUID()
const summaryOf = ({ id, title, createdAt, updatedAt }: Conversation): ConversationSummary => ({ id, title, createdAt, updatedAt })

export const useChat = create<ChatState>((set, get) => {
  let lastLiveSave = 0
  /** Conversation that owns the running answer, even after the person opens another one. */
  let owner: Conversation | null = null
  /** The owner as it was before "Try again", kept until the new answer has content. */
  let previous: Conversation | null = null
  /** Run the engine has been told about. Until then a stop is handled here. */
  let startedRun: string | null = null
  let openSeq = 0

  const track = (conversation: Conversation) => {
    const rest = get().summaries.filter((s) => s.id !== conversation.id)
    set({ summaries: [summaryOf(conversation), ...rest].sort((a, b) => b.updatedAt - a.updatedAt) })
    if (get().active?.id === conversation.id) set({ active: conversation })
  }

  const save = async (conversation: Conversation) => {
    try {
      await call('conversations:save', conversation)
    } catch (error) {
      useUi.getState().notify(`This chat could not be saved. ${reason(error)}`)
    }
  }

  const finish = async (message: Message | null) => {
    const conversation = owner
    const replaced = previous
    owner = null
    previous = null
    set({ live: null })
    if (!conversation) return
    const replacedAnswer = replaced?.messages.slice(conversation.messages.length).some((m) => m.content.trim()) ?? false
    if (replaced && (!message || (replacedAnswer && !message.content.trim()))) {
      track(replaced)
      if (message && message.ended !== 'stopped') {
        useUi.getState().notify(message.error ?? 'No new answer was written, so the previous one is kept.')
      }
      await save(replaced)
      return
    }
    if (!message) return
    const updated = { ...conversation, messages: [...conversation.messages, message], updatedAt: Date.now() }
    track(updated)
    await save(updated)
  }

  const answer = async (conversation: Conversation, replaces: Conversation | null = null) => {
    const { settings } = useSettings.getState()
    const { status } = useModels.getState()
    if (status.phase !== 'ready') return
    const runId = uid()
    const message: Message = { id: uid(), role: 'assistant', content: '', createdAt: Date.now(), modelId: status.modelId }
    owner = conversation
    previous = replaces
    startedRun = null
    lastLiveSave = Date.now()
    set({ live: { runId, conversationId: conversation.id, message }, dropped: 0 })
    // When replacing an answer the saved chat stays as it is until there is a new one.
    if (!replaces) await save(conversation)
    // Stopped or deleted while saving.
    if (get().live?.runId !== runId) return
    startedRun = runId
    try {
      await call('chat:start', {
        runId,
        conversationId: conversation.id,
        history: buildHistory(conversation.messages, settings.systemPrompt),
        temperature: settings.temperature,
        maxTokens: settings.maxTokens,
        thinking: settings.thinking
      })
    } catch (error) {
      if (get().live?.runId === runId) await finish({ ...message, ended: 'error', error: reason(error) })
    }
  }

  return {
    summaries: [],
    active: null,
    live: null,
    dropped: 0,

    hydrate: async () => set({ summaries: await call('conversations:list') }),

    newChat: () => {
      openSeq++
      set({ active: null, dropped: 0 })
      useUi.getState().show('chat')
    },

    open: async (id) => {
      const seq = ++openSeq
      useUi.getState().show('chat')
      const conversation = owner?.id === id ? owner : await call('conversations:get', id)
      if (seq !== openSeq) return
      if (!conversation) {
        set({ summaries: get().summaries.filter((s) => s.id !== id) })
        useUi.getState().notify('This chat could not be read.')
        return
      }
      // A save made mid-answer holds a partial copy of it; the live message replaces that copy.
      const live = get().live
      const messages = live ? conversation.messages.filter((m) => m.id !== live.message.id) : conversation.messages
      set({ active: { ...conversation, messages }, dropped: 0 })
    },

    rename: async (id, title) => {
      const clean = title.trim()
      const inMemory = () => (get().active?.id === id ? get().active : owner?.id === id ? owner : null)
      let current = inMemory()
      if (!current) {
        const stored = await call('conversations:get', id)
        // Opened or answered while it was being read: that copy is newer.
        current = inMemory() ?? stored
      }
      if (!clean || !current) return
      const updated = { ...current, title: clean }
      if (owner?.id === id) {
        owner = updated
        if (previous) previous = { ...previous, title: clean }
      }
      track(updated)
      await save(owner?.id === id && previous ? previous : updated)
    },

    remove: async (id) => {
      const { live, stop } = get()
      if (live?.conversationId === id) {
        owner = null
        previous = null
        await stop()
        set({ live: null })
      }
      set({ summaries: get().summaries.filter((s) => s.id !== id) })
      if (get().active?.id === id) set({ active: null })
      useDrafts.getState().clear(id)
      await call('conversations:delete', id)
    },

    send: async (text, attachments) => {
      const content = text.trim()
      if ((!content && attachments.length === 0) || get().live || useUi.getState().testing || useModels.getState().status.phase !== 'ready') return false
      const { status } = useModels.getState()
      const now = Date.now()
      const message: Message = { id: uid(), role: 'user', content, createdAt: now, ...(attachments.length ? { attachments } : {}) }
      // Refused before it becomes part of the chat, so the draft stays editable.
      if (status.phase === 'ready' && cannotFit(buildHistory([message], useSettings.getState().settings.systemPrompt), status.contextSize)) {
        useUi.getState().notify(TOO_LONG)
        return false
      }
      const base = get().active ?? {
        id: uid(), title: titleFrom(content || attachments[0]?.name || ''), createdAt: now, updatedAt: now, messages: []
      }
      const conversation = { ...base, updatedAt: now, messages: [...base.messages, message] }
      set({ active: conversation })
      track(conversation)
      void answer(conversation)
      return true
    },

    regenerate: async () => {
      const { active, live } = get()
      if (!active || live || useUi.getState().testing || useModels.getState().status.phase !== 'ready') return
      const last = active.messages.findLastIndex((m) => m.role === 'user')
      if (last < 0) return
      const conversation = { ...active, messages: active.messages.slice(0, last + 1), updatedAt: Date.now() }
      track(conversation)
      await answer(conversation, active)
    },

    stop: async () => {
      const { live } = get()
      if (!live) return
      if (startedRun !== live.runId) {
        await finish(null)
        return
      }
      try {
        await call('chat:stop', live.runId)
      } catch (error) {
        useUi.getState().notify(reason(error))
      }
    },

    saveLive: () => {
      const message = get().live?.message
      if (!message || !owner || (!message.content.trim() && (previous || !message.thinking))) return
      lastLiveSave = Date.now()
      void save({ ...owner, messages: [...owner.messages, { ...message, ended: 'stopped' }] })
    },

    onDelta: ({ runId, content, thinking }) => {
      const { live } = get()
      if (live?.runId !== runId) return
      const message = {
        ...live.message,
        content: live.message.content + content,
        ...(thinking || live.message.thinking ? { thinking: (live.message.thinking ?? '') + thinking } : {})
      }
      set({ live: { ...live, message } })
      // So a crash or a quit mid-answer keeps what was already written.
      if (Date.now() - lastLiveSave > SAVE_LIVE_MS) get().saveLive()
    },

    onDone: async ({ runId, ended, error, stats, droppedTurns }) => {
      const { live } = get()
      if (live?.runId !== runId) return
      const message: Message = {
        ...live.message,
        content: live.message.content.trim(),
        ...(ended ? { ended } : {}),
        ...(error ? { error } : {}),
        ...(stats ? { stats } : {})
      }
      if (get().active?.id === live.conversationId) set({ dropped: droppedTurns })
      const empty = !message.content && !message.thinking && ended === 'stopped'
      await finish(empty ? null : message)
    }
  }
})
