import type {
  ChatDelta, ChatDone, ChatRequest, Conversation, ConversationSummary, DiagnosticInfo, EngineStatus, ModelFit, ModelView, Settings, SystemInfo
} from './types'

/** Renderer to main, request and response. */
export interface Calls {
  'models:list': () => ModelView[]
  'models:fit': (id: string, contextSize: number) => ModelFit
  'models:download': (id: string) => void
  'models:pause': (id: string) => void
  'models:remove': (id: string) => void
  'engine:status': () => EngineStatus
  'engine:load': (id: string, contextSize: number) => void
  'engine:unload': () => void
  'chat:start': (request: ChatRequest) => void
  'chat:stop': (runId: string) => void
  'conversations:list': () => ConversationSummary[]
  'conversations:get': (id: string) => Conversation | null
  'conversations:save': (conversation: Conversation) => void
  'conversations:delete': (id: string) => void
  'conversations:export': (id: string) => boolean
  'conversations:search': (query: string) => string[]
  'settings:get': () => Settings
  'settings:set': (patch: Partial<Settings>) => Settings
  'system:info': () => SystemInfo
  'system:openModels': () => void
  /** Bytes the prompt caches take on disk. */
  'system:promptCache': () => number
  'system:clearPromptCache': () => void
  'app:flushed': () => void
  'diagnostics:info': () => DiagnosticInfo
  'diagnostics:storage': () => void
  'diagnostics:hasPromptCache': (conversationId: string) => boolean
  'diagnostics:log': () => string[]
  'diagnostics:save': (report: string) => boolean
}

/** Main to renderer, pushed. */
export interface Events {
  'model:changed': ModelView
  'engine:changed': EngineStatus
  'chat:delta': ChatDelta
  'chat:done': ChatDone
  'menu:newChat': null
  'menu:settings': null
  /** The app is closing: save what is unsaved, then call `app:flushed`. */
  'app:flush': null
}

export type CallName = keyof Calls
export type EventName = keyof Events

const calls: Record<CallName, true> = {
  'models:list': true, 'models:fit': true, 'models:download': true, 'models:pause': true, 'models:remove': true,
  'engine:status': true, 'engine:load': true, 'engine:unload': true, 'chat:start': true, 'chat:stop': true,
  'conversations:list': true, 'conversations:get': true, 'conversations:save': true, 'conversations:delete': true,
  'conversations:export': true, 'conversations:search': true, 'settings:get': true, 'settings:set': true,
  'system:info': true, 'system:openModels': true, 'system:promptCache': true, 'system:clearPromptCache': true, 'app:flushed': true, 'diagnostics:info': true, 'diagnostics:storage': true,
  'diagnostics:hasPromptCache': true, 'diagnostics:log': true, 'diagnostics:save': true
}
const events: Record<EventName, true> = {
  'model:changed': true, 'engine:changed': true, 'chat:delta': true, 'chat:done': true, 'menu:newChat': true, 'menu:settings': true, 'app:flush': true
}

export const isCall = (name: string): name is CallName => Object.hasOwn(calls, name)
export const isEvent = (name: string): name is EventName => Object.hasOwn(events, name)
export const callNames = Object.keys(calls) as CallName[]

export interface Bridge {
  call<N extends CallName>(name: N, ...args: Parameters<Calls[N]>): Promise<ReturnType<Calls[N]>>
  on<N extends EventName>(name: N, listener: (payload: Events[N]) => void): () => void
  platform: string
  devMode: boolean
}
