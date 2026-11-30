import { describe, expect, it } from 'vitest'
import type { Message } from '@shared/types'
import { cannotFit } from '@shared/tokens'
import { estimateTokens, fitHistory } from '../src/main/history'
import { splitBlocks } from '../src/renderer/src/lib/blocks'
import { bytes, dayGroup, duration, titleFrom } from '../src/renderer/src/lib/format'
import { buildHistory, turnContent } from '../src/renderer/src/lib/prompt'

describe('splitBlocks', () => {
  it('loses no text', () => {
    const source = '# A\n\ntext\n\n- a\n\n- b\n\n```js\nconst a = 1\n\nconst b = 2\n```\n\nend'
    expect(splitBlocks(source).join('\n')).toBe(source)
  })
  it('keeps blank lines inside a fence, also while the fence is still open', () => {
    expect(splitBlocks('```\na\n\nb\n```\n\nc')).toHaveLength(2)
    expect(splitBlocks('```\na\n\nb')).toHaveLength(1)
  })
  it('does not close a fence on a shorter or labelled run', () => {
    expect(splitBlocks('````\n```\n\nx\n```\n````')).toHaveLength(1)
    expect(splitBlocks('```\n```js\n\nx')).toHaveLength(1)
  })
  it('keeps a loose list together', () => {
    expect(splitBlocks('1. a\n\n2. b\n\n   more\n\nafter')).toHaveLength(2)
  })
  it('ignores definitions inside a fence', () => {
    expect(splitBlocks('a\n\n```\n[1]: x\n```\n\nb')).toHaveLength(3)
  })
  it('leaves finished blocks unchanged as text is added', () => {
    const first = splitBlocks('one\n\ntwo')
    expect(splitBlocks('one\n\ntwo three\n\nfour')[0]).toBe(first[0])
  })
})

describe('fitHistory', () => {
  const turn = (role: 'user' | 'assistant' | 'system', size: number) => ({ role, content: 'a'.repeat(size) })
  it('keeps everything that fits', () => {
    const history = [turn('system', 10), turn('user', 10), turn('assistant', 10)]
    expect(fitHistory(history, 4096, 512)).toEqual({ history, dropped: 0 })
  })
  it('drops the oldest turns, keeps the system turn and starts on a user turn', () => {
    const result = fitHistory([turn('system', 30), turn('user', 3000), turn('assistant', 900), turn('user', 900), turn('assistant', 300), turn('user', 30)], 1400, 512)
    expect(result.history.map((t) => t.role)).toEqual(['system', 'user', 'assistant', 'user'])
    expect(result.dropped).toBe(2)
  })
  it('never drops the last turn, however long', () => {
    expect(fitHistory([turn('user', 50), turn('user', 99_999)], 1024, 512).history).toHaveLength(1)
  })
  it('counts every digit', () => {
    expect(estimateTokens('1'.repeat(300))).toBeGreaterThanOrEqual(300)
  })
  it('counts Cyrillic as more expensive than Latin', () => {
    expect(estimateTokens('привет')).toBeGreaterThan(estimateTokens('privet'))
  })
})

describe('cannotFit', () => {
  const user = (content: string) => [{ role: 'user' as const, content }]
  it('refuses only what is clearly too long', () => {
    expect(cannotFit(user('word '.repeat(10_000)), 8192)).toBe(true)
    expect(cannotFit(user('слово '.repeat(2500)), 8192)).toBe(false)
    expect(cannotFit(user(`x${' '.repeat(59_000)}y`), 8192)).toBe(false)
  })
  it('looks at the last message, not at older ones that can be dropped', () => {
    expect(cannotFit([...user('word '.repeat(10_000)), ...user('Hi')], 8192)).toBe(false)
  })
})

describe('prompt', () => {
  const user = (extra: Partial<Message>): Message => ({ id: '1', role: 'user', content: 'Q', createdAt: 0, ...extra })
  it('uses a fence longer than any inside the file', () => {
    expect(turnContent(user({ attachments: [{ name: 'a.md', text: '```js\nx\n```' }] }))).toContain('\n````\n```js')
  })
  it('skips empty answers and blank instructions', () => {
    expect(buildHistory([user({}), { id: '2', role: 'assistant', content: ' ', createdAt: 0 }], '  ')).toEqual([{ role: 'user', content: 'Q' }])
  })
})

describe('format', () => {
  it('writes sizes and times for people', () => {
    expect(bytes(382_156_480)).toBe('382 MB')
    expect(bytes(2_500_000_000)).toBe('2.5 GB')
    expect(duration(45)).toBe('45 s left')
    expect(duration(NaN)).toBe('')
  })
  it('groups by calendar day', () => {
    const now = new Date(2026, 10, 30, 0, 30).getTime()
    expect(dayGroup(now - 60_000, now)).toBe('Today')
    expect(dayGroup(now - 3_600_000, now)).toBe('Yesterday')
  })
  it('makes a title from the first line', () => {
    expect(titleFrom('  Hello\nworld')).toBe('Hello')
    expect(titleFrom('')).toBe('New chat')
    expect(titleFrom('x'.repeat(80))).toHaveLength(48)
  })
})
