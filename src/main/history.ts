import type { ChatTurn } from '@shared/types'

/**
 * Upper-leaning token estimate. UTF-8 bytes track tokenizers better than
 * characters do: Cyrillic and CJK cost more tokens per character than Latin.
 * Some tokenizers spend a whole token on each digit.
 */
export function estimateTokens(text: string): number {
  const digits = text.match(/[0-9]/g)?.length ?? 0
  return Math.ceil((Buffer.byteLength(text, 'utf8') - digits) / 3) + digits + 8
}

/** Drops the oldest turns until the rest fits, always keeping system turns and the last turn. */
export function fitHistory(history: ChatTurn[], contextSize: number, reserve: number): { history: ChatTurn[]; dropped: number } {
  const budget = contextSize - Math.min(reserve, Math.floor(contextSize / 2))
  const system = history.filter((turn) => turn.role === 'system')
  const turns = history.filter((turn) => turn.role !== 'system')

  let used = system.reduce((sum, turn) => sum + estimateTokens(turn.content), 0)
  let start = turns.length
  while (start > 0) {
    const cost = estimateTokens(turns[start - 1]!.content)
    if (start < turns.length && used + cost > budget) break
    used += cost
    start--
  }
  // An answer whose question was dropped reads as noise, so start on a user turn.
  while (start < turns.length - 1 && turns[start]!.role !== 'user') start++
  return { history: [...system, ...turns.slice(start)], dropped: start }
}
