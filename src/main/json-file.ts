import { promises as fs } from 'node:fs'
import path from 'node:path'

const queues = new Map<string, Promise<void>>()

/** Waits for writes already queued for the file, so it never returns an older version. */
export async function readJson<T>(file: string): Promise<T | null> {
  await queues.get(file)?.catch(() => {})
  let text: string
  try {
    text = await fs.readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  try {
    return JSON.parse(text) as T
  } catch {
    // Keep the unreadable file for recovery instead of overwriting it.
    await fs.rename(file, `${file}.corrupt-${Date.now()}`).catch(() => {})
    return null
  }
}

/** Atomic, and ordered per file: a later write never lands before an earlier one. */
export function writeJson(file: string, value: unknown): Promise<void> {
  const text = JSON.stringify(value)
  const previous = queues.get(file) ?? Promise.resolve()
  const next = previous.catch(() => {}).then(async () => {
    await fs.mkdir(path.dirname(file), { recursive: true })
    const temp = `${file}.tmp`
    await fs.writeFile(temp, text, { mode: 0o600 })
    await fs.rename(temp, file)
  })
  queues.set(file, next)
  void next.catch(() => {}).then(() => {
    if (queues.get(file) === next) queues.delete(file)
  })
  return next
}

export async function removeFile(file: string): Promise<void> {
  await queues.get(file)?.catch(() => {})
  await fs.rm(file, { force: true })
}

/** Waits for every write already queued. */
export async function flushWrites(): Promise<void> {
  await Promise.allSettled([...queues.values()])
}
