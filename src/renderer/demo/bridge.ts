// A `window.offgrid` for the web preview: the same contract as the preload, answered from memory. Looking around works
// as in the app; anything that needs the engine or the disk shows the notice and leaves the state as it was.
import type { Bridge, CallName, Calls, EventName, Events } from '@shared/ipc'
import { isCall, isEvent } from '@shared/ipc'
import type { Conversation, EngineStatus, Settings } from '@shared/types'
import * as data from './data'

type Handlers = { [N in CallName]: (...args: Parameters<Calls[N]>) => ReturnType<Calls[N]> }

const WHY = {
  chat: 'Answers are written by a model running on your own computer, and nothing runs in a browser tab.',
  download: 'Models download to your own computer, and a browser tab has nowhere to keep them.',
  files: 'Files and folders live on your own computer, which a browser tab cannot reach.'
}

export function createDemoBridge(notice: (reason: string) => void): Bridge {
  const listeners = new Map<EventName, Set<(payload: never) => void>>()
  const emit = <N extends EventName>(name: N, payload: Events[N]) => {
    for (const listener of listeners.get(name) ?? []) (listener as (payload: Events[N]) => void)(payload)
  }

  const models = data.models()
  const chats = new Map(data.conversations().map((c) => [c.id, c]))
  let settings: Settings = data.settings()
  let status: EngineStatus = { phase: 'ready', modelId: data.READY_MODEL, contextSize: settings.contextSize }
  let cacheBytes = 48e6
  let loadSeq = 0

  const setStatus = (next: EngineStatus) => {
    status = next
    emit('engine:changed', next)
  }
  // In the app the main process sets the native theme; here the page's color-scheme does the same job.
  const applyTheme = () => { document.documentElement.style.colorScheme = settings.theme === 'system' ? '' : settings.theme }

  const handlers: Handlers = {
    'models:list': () => structuredClone(models),
    'models:fit': (id) => data.fit(id),
    'models:download': () => notice(WHY.download),
    'models:pause': () => {},
    'models:remove': () => notice('Deleting a model frees space on your own computer, and this preview has none to free.'),
    'engine:status': () => status,
    'engine:load': (id, contextSize) => {
      if (!models.some((m) => m.id === id && m.state === 'ready')) throw new Error('This model is not downloaded.')
      const seq = ++loadSeq
      setStatus({ phase: 'loading', modelId: id })
      // A short pause so the lamp warms up as it does in the app.
      setTimeout(() => { if (seq === loadSeq) setStatus({ phase: 'ready', modelId: id, contextSize }) }, 700)
    },
    'engine:unload': () => {
      loadSeq++
      setStatus({ phase: 'idle' })
    },
    'chat:start': ({ runId }) => {
      notice(WHY.chat)
      // Ends the run the way a failed answer ends, after the store has finished starting it.
      setTimeout(() => emit('chat:done', { runId, ended: 'error', error: 'No answer in the web preview. Offgrid writes answers on your own computer.', droppedTurns: 0 }))
    },
    'chat:stop': () => {},
    'conversations:list': () =>
      [...chats.values()].map(({ messages: _, ...summary }) => summary).sort((a, b) => b.updatedAt - a.updatedAt),
    'conversations:get': (id) => structuredClone(chats.get(id) ?? null),
    'conversations:save': (conversation: Conversation) => void chats.set(conversation.id, structuredClone(conversation)),
    'conversations:delete': (id) => void chats.delete(id),
    'conversations:export': () => {
      notice(WHY.files)
      return false
    },
    'conversations:search': (query) => {
      const q = query.trim().toLowerCase()
      return [...chats.values()]
        .filter((c) => c.title.toLowerCase().includes(q) || c.messages.some((m) => m.content.toLowerCase().includes(q)))
        .map((c) => c.id)
    },
    'settings:get': () => settings,
    'settings:set': (patch) => {
      settings = { ...settings, ...patch }
      applyTheme()
      return settings
    },
    'system:info': () => data.systemInfo(),
    'system:openModels': () => notice(WHY.files),
    'system:promptCache': () => cacheBytes,
    'system:clearPromptCache': () => { cacheBytes = 0 },
    'app:flushed': () => {},
    'diagnostics:info': () => data.diagnosticInfo(),
    'diagnostics:storage': () => {},
    'diagnostics:hasPromptCache': () => false,
    'diagnostics:log': () => [],
    'diagnostics:save': () => {
      notice(WHY.files)
      return false
    }
  }

  return {
    call: (async (name: string, ...args: unknown[]) => {
      if (!isCall(name)) throw new Error(`Unknown call: ${name}`)
      return (handlers[name] as (...a: unknown[]) => unknown)(...args)
    }) as Bridge['call'],
    on: (name, listener) => {
      if (!isEvent(name)) throw new Error(`Unknown event: ${name}`)
      const set = listeners.get(name) ?? new Set()
      listeners.set(name, set)
      set.add(listener as (payload: never) => void)
      return () => void set.delete(listener as (payload: never) => void)
    },
    // Not 'darwin' or 'win32': the app's window chrome (the drag strip for the traffic lights) has no place in a page.
    platform: 'web',
    devMode: false
  }
}
