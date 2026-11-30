export type Role = 'user' | 'assistant'

export interface Attachment {
  name: string
  text: string
}

export interface MessageStats {
  tokensPerSecond?: number
  timeToFirstToken?: number
  generatedTokens?: number
  device?: 'cpu' | 'gpu' | 'npu'
}

export interface Message {
  id: string
  role: Role
  content: string
  thinking?: string
  attachments?: Attachment[]
  createdAt: number
  modelId?: string
  stats?: MessageStats
  /** Set when the answer did not end on its own. */
  ended?: 'stopped' | 'length' | 'error'
  error?: string
}

export interface Conversation {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  messages: Message[]
}

export type ConversationSummary = Omit<Conversation, 'messages'>

export type Theme = 'system' | 'light' | 'dark'

export interface Settings {
  theme: Theme
  systemPrompt: string
  temperature: number
  maxTokens: number
  contextSize: number
  thinking: boolean
  lastModelId: string | null
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  systemPrompt: 'You are a helpful assistant. Answer clearly and concisely.',
  temperature: 0.7,
  maxTokens: 2048,
  contextSize: 8192,
  thinking: false,
  lastModelId: null
}

/** The SDK never clears prompt caches that have a name, so the app keeps them within this size. */
export const PROMPT_CACHE_LIMIT = 4e9
export const MAX_SYSTEM_PROMPT = 8000
export const CONTEXT_SIZES = [2048, 4096, 8192, 16384, 32768]

export type DownloadState = 'absent' | 'downloading' | 'paused' | 'verifying' | 'ready'

export interface ModelFit {
  verdict: 'fits' | 'does-not-fit' | 'unknown'
  usedBytes?: number
  freeBytes?: number
}

export interface ModelView {
  id: string
  name: string
  maker: string
  summary: string
  params: string
  sizeBytes: number
  reasoning: boolean
  state: DownloadState
  downloadedBytes: number
  bytesPerSecond?: number
  fit?: ModelFit
  error?: string
}

export type EngineStatus =
  | { phase: 'idle' }
  | { phase: 'loading'; modelId: string }
  | { phase: 'ready'; modelId: string; contextSize: number }
  | { phase: 'error'; modelId: string; message: string }

export interface ChatTurn {
  role: 'system' | Role
  content: string
}

export interface ChatRequest {
  runId: string
  conversationId: string
  history: ChatTurn[]
  temperature: number
  maxTokens: number
  thinking: boolean
}

export interface ChatDelta {
  runId: string
  content: string
  thinking: string
}

export interface ChatDone {
  runId: string
  ended?: Message['ended']
  error?: string
  stats?: MessageStats
  /** Older turns left out because they no longer fit the context window. */
  droppedTurns: number
}

export interface GpuInfo {
  name: string
  vulkan: boolean | null
}

export interface DiagnosticInfo {
  os: string
  arch: string
  /** True when an x64 build runs on an ARM machine through emulation. */
  translated: boolean
  cpu: string
  cores: number
  totalMemory: number
  freeMemory: number
  freeDisk: number
  electron: string
  chrome: string
  packaged: boolean
  dataFolder: string
  gpus: GpuInfo[]
  /** Why graphics details are missing, when they are. */
  gpuError: string | null
}

export interface SystemInfo {
  platform: string
  arch: string
  cpu: string
  totalMemory: number
  freeMemory: number
  version: string
  modelsPath: string
}
