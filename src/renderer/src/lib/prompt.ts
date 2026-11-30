import type { ChatTurn, Message } from '@shared/types'

export const MAX_ATTACHMENT_CHARS = 60_000

export function turnContent(message: Message): string {
  const files = (message.attachments ?? []).map((file) => {
    // A fence longer than any in the file, so its contents cannot close it early.
    const longest = Math.max(2, ...[...file.text.matchAll(/`+/g)].map((match) => match[0].length))
    const fence = '`'.repeat(longest + 1)
    return `File: ${file.name}\n${fence}\n${file.text}\n${fence}`
  })
  return [...files, message.content].filter(Boolean).join('\n\n')
}

export function buildHistory(messages: Message[], systemPrompt: string): ChatTurn[] {
  const turns = messages
    .filter((message) => message.role === 'user' || message.content.trim() !== '')
    .map((message): ChatTurn => ({ role: message.role, content: turnContent(message) }))
  const system = systemPrompt.trim()
  return system ? [{ role: 'system', content: system }, ...turns] : turns
}
