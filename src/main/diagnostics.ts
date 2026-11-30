import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { inspect } from 'node:util'
import type { DiagnosticInfo, GpuInfo } from '@shared/types'

const LOG_LIMIT = 200
const log: string[] = []

/** A report gets sent to someone else, so it must not carry the account name. */
export function redact(text: string, home = os.homedir()): string {
  const forms = [home, home.replaceAll('\\', '/'), home.replaceAll('\\', '\\\\')]
  return forms.reduce((result, form) => (form ? result.replaceAll(form, '~') : result), text)
}

/** Keeps recent warnings and errors: a packaged Windows app has no console to read them from. */
export function recordLog(): void {
  for (const level of ['warn', 'error'] as const) {
    const original = console[level].bind(console)
    console[level] = (...args: unknown[]) => {
      original(...args)
      const text = args.map((arg) => (typeof arg === 'string' ? arg : inspect(arg, { depth: 3 }))).join(' ')
      log.push(`${new Date().toISOString()} ${level} ${redact(text).slice(0, 2000)}`)
      if (log.length > LOG_LIMIT) log.shift()
    }
  }
}

export const recentLog = (): string[] => [...log]

export async function diagnosticInfo(
  dataFolder: string, packaged: boolean, translated: boolean, gpus: () => Promise<GpuInfo[]>
): Promise<DiagnosticInfo> {
  const disk = await fs.statfs(dataFolder)
  let found: GpuInfo[] = []
  let gpuError: string | null = null
  try {
    found = await gpus()
  } catch (error) {
    gpuError = redact(error instanceof Error ? error.message : String(error))
  }
  return {
    os: `${os.version()} ${os.release()}`,
    arch: process.arch,
    translated,
    cpu: os.cpus()[0]?.model.trim() ?? 'Unknown processor',
    cores: os.cpus().length,
    totalMemory: os.totalmem(),
    freeMemory: os.freemem(),
    freeDisk: disk.bavail * disk.bsize,
    electron: process.versions['electron'] ?? '',
    chrome: process.versions['chrome'] ?? '',
    packaged,
    dataFolder: redact(dataFolder),
    gpus: found,
    gpuError
  }
}

/** Writes, replaces, reads back and deletes a file with a non-Latin name in the data folder. */
export async function testStorage(dataFolder: string): Promise<void> {
  const file = path.join(dataFolder, 'проверка-self-test.json')
  const temp = `${file}.tmp`
  const value = JSON.stringify({ text: 'Привет, 世界 👋' })
  try {
    for (let i = 0; i < 3; i++) {
      await fs.writeFile(temp, value)
      await fs.rename(temp, file)
    }
    if ((await fs.readFile(file, 'utf8')) !== value) throw new Error('The file read back differently from what was written.')
  } finally {
    await fs.rm(file, { force: true })
    await fs.rm(temp, { force: true })
  }
}

export async function hasPromptCache(engineFolder: string, conversationId: string): Promise<boolean> {
  if (typeof conversationId !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(conversationId)) throw new Error('Invalid conversation id')
  return fs.access(path.join(engineFolder, '.qvac', 'kv-cache', conversationId)).then(() => true, () => false)
}
