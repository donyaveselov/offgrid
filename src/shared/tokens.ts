import type { ChatTurn } from './types'

/**
 * Lower-leaning token estimate, so a text is refused only when it clearly cannot fit.
 * Long runs of spaces or separators cost few tokens and are counted once.
 */
export function leastTokens(text: string): number {
  const compact = text.replace(/([^\p{L}\p{N}])\1+/gu, '$1')
  let ascii = 0
  for (let i = 0; i < compact.length; i++) if (compact.charCodeAt(i) < 128) ascii++
  return Math.floor(ascii / 5 + (compact.length - ascii) / 4)
}

/** True when the instructions and the last message alone exceed the context window. */
export function cannotFit(history: ChatTurn[], contextSize: number): boolean {
  const last = history.findLast((turn) => turn.role !== 'system')
  return history
    .filter((turn) => turn.role === 'system' || turn === last)
    .reduce((sum, turn) => sum + leastTokens(turn.content), 0) > contextSize
}

export const TOO_LONG = 'This message is too long for the context window. Shorten it, attach less, or raise the window in Settings and reload the model.'
