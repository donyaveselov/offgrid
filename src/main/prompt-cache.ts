import { promises as fs } from 'node:fs'
import path from 'node:path'

export interface PromptCache {
  /** The conversation the cache belongs to. */
  key: string
  bytes: number
  /** When it was last written, which happens after every answer. */
  usedAt: number
}

const KEY = /^[A-Za-z0-9-]{1,64}$/

/** Sizes of the SDK's prompt caches, laid out as `<conversation>/<model>/<hash>.bin`. */
export async function listPromptCaches(dataDir: string): Promise<PromptCache[]> {
  const root = path.join(dataDir, 'engine', '.qvac', 'kv-cache')
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => [])
  return Promise.all(entries.filter((entry) => entry.isDirectory() && KEY.test(entry.name)).map(async ({ name }) => {
    const files = await fs.readdir(path.join(root, name), { recursive: true }).catch(() => [])
    const cache: PromptCache = { key: name, bytes: 0, usedAt: 0 }
    for (const file of files) {
      const stat = await fs.stat(path.join(root, name, file)).catch(() => null)
      if (!stat?.isFile()) continue
      cache.bytes += stat.size
      cache.usedAt = Math.max(cache.usedAt, stat.mtimeMs)
    }
    return cache
  }))
}

/** The least recently used caches that have to go to get under the limit. The newest one always stays. */
export function cachesToDrop(caches: PromptCache[], limit: number): string[] {
  let total = caches.reduce((sum, cache) => sum + cache.bytes, 0)
  const drop: string[] = []
  for (const cache of caches.filter((c) => c.bytes > 0).sort((a, b) => a.usedAt - b.usedAt).slice(0, -1)) {
    if (total <= limit) break
    total -= cache.bytes
    drop.push(cache.key)
  }
  return drop
}
