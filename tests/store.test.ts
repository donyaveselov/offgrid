// @vitest-environment node
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type Conversation } from '@shared/types'
import { sanitizeSettings, Store, toMarkdown } from '../src/main/store'

let root: string
let store: Store
const chat = (id: string, updatedAt = 1, content = 'hello'): Conversation => ({
  id, title: id, createdAt: 1, updatedAt, messages: [{ id: 'm', role: 'user', content, createdAt: 1 }]
})

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'offgrid-store-'))
  store = new Store(root)
})

describe('Store', () => {
  it('saves, lists newest first, reads and deletes', async () => {
    await store.save(chat('a', 1))
    await store.save(chat('b', 2))
    expect((await store.list()).map((c) => c.id)).toEqual(['b', 'a'])
    expect(await store.get('a')).toEqual(chat('a', 1))
    await store.delete('a')
    expect(await store.get('a')).toBeNull()
  })
  it('keeps the last of many quick saves', async () => {
    await Promise.all(Array.from({ length: 20 }, (_, i) => store.save(chat('a', i))))
    expect((await store.get('a'))?.updatedAt).toBe(19)
  })
  it('reads the version still being written', async () => {
    await store.save(chat('a', 1))
    const saving = store.save(chat('a', 2))
    expect((await store.get('a'))?.updatedAt).toBe(2)
    await saving
  })
  it('refuses ids that could leave the folder', async () => {
    for (const id of ['../x', 'a/b', '', 'a.json', 'x'.repeat(65)]) expect(() => store.get(id)).toThrow('Invalid')
  })
  it('sets an unreadable chat aside and still lists the rest', async () => {
    await store.save(chat('good'))
    writeFileSync(path.join(root, 'conversations', 'bad.json'), '{oops')
    expect((await store.list()).map((c) => c.id)).toEqual(['good'])
    expect(readdirSync(path.join(root, 'conversations')).some((f) => f.startsWith('bad.json.corrupt-'))).toBe(true)
  })
  it('lists and searches the rest when one file cannot be opened', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await store.save(chat('good'))
    await store.save({ ...chat('odd'), messages: [{ id: 'm', role: 'user', createdAt: 1 } as never] })
    // Reading a folder as a file fails with EISDIR.
    mkdirSync(path.join(root, 'conversations', 'locked.json'))
    expect((await store.list()).map((c) => c.id).sort()).toEqual(['good', 'odd'])
    expect(await store.search('hello')).toEqual(['good'])
    log.mockRestore()
  })
  it('searches titles and messages', async () => {
    await store.save(chat('a', 1, 'The Lighthouse'))
    expect(await store.search('lighthouse')).toEqual(['a'])
    expect(await store.search('nothing')).toEqual([])
  })
  it('keeps the search up to date with saves and deletions', async () => {
    await store.save(chat('a', 1, 'lighthouse'))
    expect(await store.search('lighthouse')).toEqual(['a'])
    await store.save(chat('a', 2, 'harbour'))
    await store.save(chat('b', 3, 'lighthouse'))
    expect(await store.search('lighthouse')).toEqual(['b'])
    await store.delete('b')
    expect(await store.search('lighthouse')).toEqual([])
    expect((await store.list()).map((c) => c.id)).toEqual(['a'])
  })
  it('starts with defaults when settings cannot be opened, without overwriting them', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const file = path.join(root, 'settings.json')
    mkdirSync(file)
    expect(await store.getSettings()).toEqual(DEFAULT_SETTINGS)
    await expect(store.setSettings({ theme: 'dark' })).rejects.toThrow()
    rmSync(file, { recursive: true })
    writeFileSync(file, JSON.stringify({ theme: 'light' }))
    expect((await store.getSettings()).theme).toBe('light')
    log.mockRestore()
  })
  it('replaces bad settings with safe ones', () => {
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS)
    const bad = sanitizeSettings({ temperature: 99, contextSize: 7, maxTokens: NaN, theme: 'pink' as never })
    expect(bad).toMatchObject({ temperature: 2, contextSize: 8192, maxTokens: 2048, theme: 'system' })
  })
  it('exports markdown', () => {
    expect(toMarkdown(chat('T'))).toBe('# T\n\n## You\n\nhello\n')
  })
})
