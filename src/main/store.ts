import { promises as fs } from 'node:fs'
import path from 'node:path'
import { CONTEXT_SIZES, DEFAULT_SETTINGS, MAX_SYSTEM_PROMPT, type Conversation, type ConversationSummary, type Settings } from '@shared/types'
import { readJson, removeFile, writeJson } from './json-file'

const ID = /^[A-Za-z0-9-]{1,64}$/

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback
}

export function sanitizeSettings(input: Partial<Settings> | null): Settings {
  const s = { ...DEFAULT_SETTINGS, ...input }
  return {
    theme: s.theme === 'light' || s.theme === 'dark' ? s.theme : 'system',
    systemPrompt: typeof s.systemPrompt === 'string' ? s.systemPrompt.slice(0, MAX_SYSTEM_PROMPT) : DEFAULT_SETTINGS.systemPrompt,
    temperature: clamp(s.temperature, 0, 2, DEFAULT_SETTINGS.temperature),
    maxTokens: Math.round(clamp(s.maxTokens, 64, 16384, DEFAULT_SETTINGS.maxTokens)),
    contextSize: CONTEXT_SIZES.includes(s.contextSize) ? s.contextSize : DEFAULT_SETTINGS.contextSize,
    thinking: s.thinking === true,
    lastModelId: typeof s.lastModelId === 'string' ? s.lastModelId : null
  }
}

interface Entry {
  summary: ConversationSummary
  /** Lower-case title and messages, ready to be searched. */
  texts: string[]
}

function entryOf(conversation: Conversation | null): Entry | null {
  if (!conversation || !Array.isArray(conversation.messages)) return null
  const { id, title, createdAt, updatedAt, messages } = conversation
  const texts = [title, ...messages.map((m) => m?.content)].filter((text) => typeof text === 'string').map((text) => text.toLowerCase())
  return { summary: { id, title, createdAt, updatedAt }, texts }
}

export class Store {
  private index: Promise<Map<string, Entry>> | null = null
  private settings: Settings | null = null

  constructor(private readonly root: string) {}

  private conversationFile(id: string): string {
    // Ids arrive over IPC and become file names.
    if (typeof id !== 'string' || !ID.test(id)) throw new Error('Invalid conversation id')
    return path.join(this.root, 'conversations', `${id}.json`)
  }

  /** Every chat in short form, read from disk once and then kept up to date by save and delete. */
  private entries(): Promise<Map<string, Entry>> {
    if (this.index) return this.index
    const building = this.readEntries().then(({ entries, complete }) => {
      // A chat that could not be opened now may open next time.
      if (!complete && this.index === building) this.index = null
      return entries
    })
    this.index = building
    return building
  }

  private async readEntries(): Promise<{ entries: Map<string, Entry>; complete: boolean }> {
    const dir = path.join(this.root, 'conversations')
    const entries = new Map<string, Entry>()
    let complete = true
    const names = await fs.readdir(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') complete = false
      return [] as string[]
    })
    await Promise.all(names.filter((name) => name.endsWith('.json')).map(async (name) => {
      try {
        const entry = entryOf(await readJson<Conversation>(path.join(dir, name)))
        if (entry) entries.set(name.slice(0, -'.json'.length), entry)
      } catch (error) {
        // One file that cannot be opened must not hide every other chat.
        complete = false
        console.error(`Could not read ${name}:`, error)
      }
    }))
    return { entries, complete }
  }

  async list(): Promise<ConversationSummary[]> {
    return [...(await this.entries()).values()].map((entry) => entry.summary).sort((a, b) => b.updatedAt - a.updatedAt)
  }

  async search(query: string): Promise<string[]> {
    const needle = query.trim().toLowerCase()
    if (!needle) return []
    return [...(await this.entries()).values()]
      .filter((entry) => entry.texts.some((text) => text.includes(needle)))
      .map((entry) => entry.summary.id)
  }

  get(id: string): Promise<Conversation | null> {
    return readJson<Conversation>(this.conversationFile(id))
  }

  save(conversation: Conversation): Promise<void> {
    const { id } = conversation
    const write = writeJson(this.conversationFile(id), conversation)
    const entry = entryOf(conversation)
    if (entry) void this.index?.then((entries) => entries.set(id, entry))
    // What is on disk is unknown now, so read it again.
    write.catch(() => { this.index = null })
    return write
  }

  async delete(id: string): Promise<void> {
    await removeFile(this.conversationFile(id))
    ;(await this.index)?.delete(id)
  }

  private async loadSettings(): Promise<Settings> {
    this.settings ??= sanitizeSettings(await readJson<Partial<Settings>>(path.join(this.root, 'settings.json')))
    return this.settings
  }

  /** Falls back to the defaults for now when the file cannot be opened; the app has to start anyway. */
  getSettings(): Promise<Settings> {
    return this.loadSettings().catch((error: unknown) => {
      console.error('Could not read the settings:', error)
      return DEFAULT_SETTINGS
    })
  }

  async setSettings(patch: Partial<Settings>): Promise<Settings> {
    // Not getSettings: its fallback would overwrite settings that could not be read.
    const next = sanitizeSettings({ ...(await this.loadSettings()), ...patch })
    this.settings = next
    try {
      await writeJson(path.join(this.root, 'settings.json'), next)
    } catch (error) {
      // Not saved, so go back to what is on disk.
      if (this.settings === next) this.settings = null
      throw error
    }
    return next
  }
}

export function toMarkdown(conversation: Conversation): string {
  const parts = conversation.messages.map((m) => {
    const files = (m.attachments ?? []).map((a) => `_Attached: ${a.name}_\n\n`).join('')
    return `## ${m.role === 'user' ? 'You' : 'Assistant'}\n\n${files}${m.content}`
  })
  return `# ${conversation.title}\n\n${parts.join('\n\n')}\n`
}
