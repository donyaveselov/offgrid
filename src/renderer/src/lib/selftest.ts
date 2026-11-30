import type { Bridge } from '@shared/ipc'
import type { ChatDone, ChatTurn, DiagnosticInfo, ModelView } from '@shared/types'
import { bytes } from './format'

export type Status = 'pending' | 'running' | 'pass' | 'warn' | 'fail' | 'skip'

export interface CheckResult {
  id: string
  title: string
  status: Status
  detail: string
  ms: number
}

type Outcome = string | { status: 'pass' | 'warn' | 'skip'; detail: string }

export interface Deps {
  bridge: Pick<Bridge, 'call' | 'on'>
  signal: AbortSignal
  /** Receives the text of the answer being tested, so the page renders it for real. */
  preview: (text: string) => void
  /** Reports progress inside the running check. */
  note: (detail: string) => void
}

interface Context extends Deps {
  conversationId: string
  shared: {
    info?: DiagnosticInfo
    /** A model borrowed for the pause check, to be removed again whatever happens. */
    borrowed?: string
  }
}

interface Check {
  id: string
  title: string
  needs?: string[]
  timeoutMs: number
  run: (ctx: Context) => Promise<Outcome>
}

export const TEST_MODEL = 'QWEN3_600M_INST_Q4'
export const TEST_PREFIX = 'selftest-'
const CONTEXT = 4096
const STALL_MS = 120_000
const BORROW_STALL_MS = 45_000
const PAUSE_AT = 15e6
const GB = 1e9

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const warn = (detail: string): Outcome => ({ status: 'warn', detail })
const skip = (detail: string): Outcome => ({ status: 'skip', detail })
const quote = (text: string) => `“${text.trim().replace(/\s+/g, ' ').slice(0, 80)}”`

function ensure(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

class Stalled extends Error {}

async function model(ctx: Context, id = TEST_MODEL): Promise<ModelView> {
  const found = (await ctx.bridge.call('models:list')).find((m) => m.id === id)
  ensure(found, 'The test model is missing from the list.')
  return found
}

interface Answer {
  content: string
  thinking: string
  deltas: number
  done: ChatDone
}

async function ask(ctx: Context, history: ChatTurn[], options: { thinking?: boolean; maxTokens?: number; stopAfter?: number; id?: string } = {}): Promise<Answer> {
  const { bridge } = ctx
  const runId = crypto.randomUUID()
  let content = ''
  let thinking = ''
  let deltas = 0
  let stopping = false
  let finish!: (done: ChatDone) => void
  const finished = new Promise<ChatDone>((resolve) => { finish = resolve })
  const stop = () => void bridge.call('chat:stop', runId).catch(() => {})
  const offs = [
    bridge.on('chat:delta', (delta) => {
      if (delta.runId !== runId) return
      deltas++
      content += delta.content
      thinking += delta.thinking
      ctx.preview(content || thinking)
      if (options.stopAfter && !stopping && content.length >= options.stopAfter) {
        stopping = true
        stop()
      }
    }),
    bridge.on('chat:done', (done) => { if (done.runId === runId) finish(done) })
  ]
  ctx.signal.addEventListener('abort', stop)
  try {
    await bridge.call('chat:start', {
      runId, conversationId: options.id ?? ctx.conversationId, history, temperature: 0,
      maxTokens: options.maxTokens ?? 256, thinking: options.thinking ?? false
    })
    const done = await finished
    ensure(done.ended !== 'error', done.error ?? 'The answer failed.')
    return { content, thinking, deltas, done }
  } finally {
    ctx.signal.removeEventListener('abort', stop)
    offs.forEach((off) => off())
  }
}

/** Waits for a model state, failing when nothing changes for a while instead of after a fixed time. */
async function until(ctx: Context, test: (m: ModelView) => boolean, id = TEST_MODEL, stallMs = STALL_MS): Promise<ModelView> {
  let last = ''
  let changed = Date.now()
  for (;;) {
    const m = await model(ctx, id)
    if (test(m)) return m
    if (m.error) throw new Error(m.error)
    ensure(!ctx.signal.aborted, 'Stopped.')
    const now = `${m.state}${m.downloadedBytes}`
    if (now !== last) {
      last = now
      changed = Date.now()
      ctx.note(`${bytes(m.downloadedBytes)} of ${bytes(m.sizeBytes)}${m.bytesPerSecond ? `, ${bytes(m.bytesPerSecond)}/s` : ''}`)
    }
    if (Date.now() - changed >= stallMs) throw new Stalled(`No bytes arrived for ${stallMs / 1000} seconds. Check the internet connection, firewall and VPN.`)
    await wait(400)
  }
}

async function pauseAndResume(ctx: Context, id: string, stallMs = STALL_MS): Promise<string> {
  const before = await model(ctx, id)
  const goal = before.downloadedBytes + Math.min(PAUSE_AT, before.sizeBytes * 0.03)
  await ctx.bridge.call('models:download', id)
  const at = await until(ctx, (m) => m.downloadedBytes >= goal || m.state === 'ready', id, stallMs)
  await ctx.bridge.call('models:pause', id)
  const paused = await model(ctx, id)
  ensure(paused.state === 'paused', `Expected a paused download, got ${paused.state}.`)
  ensure(paused.downloadedBytes >= at.downloadedBytes, `Bytes were lost: ${bytes(at.downloadedBytes)} before the pause, ${bytes(paused.downloadedBytes)} after.`)
  ensure(!ctx.signal.aborted, 'Stopped.')
  await ctx.bridge.call('models:download', id)
  const resumed = await until(ctx, (m) => {
    ensure(m.downloadedBytes >= paused.downloadedBytes, `The download started over at ${bytes(m.downloadedBytes)}.`)
    return m.downloadedBytes > paused.downloadedBytes || m.state === 'ready'
  }, id, stallMs)
  await ctx.bridge.call('models:pause', id)
  return `Paused at ${bytes(paused.downloadedBytes)}, resumed past ${bytes(resumed.downloadedBytes)}`
}

export const CHECKS: Check[] = [
  {
    id: 'system', title: 'This computer meets the requirements', timeoutMs: 60_000,
    run: async (ctx) => {
      const info = await ctx.bridge.call('diagnostics:info')
      ctx.shared.info = info
      const text = `${info.os}, ${info.arch}, ${info.cpu}, ${bytes(info.totalMemory)} memory (${bytes(info.freeMemory)} free), ${bytes(info.freeDisk)} free on disk`
      if (info.translated) return warn(`${text}. Running through emulation, which is much slower.`)
      if (info.totalMemory < 4 * GB) return warn(`${text}. At least 4 GB of memory is recommended.`)
      if (info.freeDisk < 2 * GB) return warn(`${text}. The disk is nearly full.`)
      return text
    }
  },
  {
    id: 'sandbox', title: 'The interface is isolated from the system', timeoutMs: 5000,
    run: async () => {
      const page = globalThis as Record<string, unknown>
      ensure(page['require'] === undefined && page['process'] === undefined, 'The page can reach Node.')
      return 'No Node access in the page'
    }
  },
  {
    id: 'storage', title: 'Files can be written to the data folder', timeoutMs: 15_000,
    run: async (ctx) => {
      await ctx.bridge.call('diagnostics:storage')
      return ctx.shared.info?.dataFolder ?? 'Written, replaced and read back'
    }
  },
  {
    id: 'engine', title: 'The QVAC engine starts', timeoutMs: 90_000,
    run: async (ctx) => `${(await ctx.bridge.call('models:list')).length} models in the list`
  },
  {
    id: 'chats', title: 'Chats are saved, found and deleted', timeoutMs: 60_000,
    run: async (ctx) => {
      const id = `${TEST_PREFIX}${crypto.randomUUID()}`
      const marker = `маяк-${id.slice(-8)}`
      const now = Date.now()
      const chat = { id, title: 'Self-test', createdAt: now, updatedAt: now, messages: [{ id: 'm', role: 'user' as const, content: `Привет 👋 ${marker}`, createdAt: now }] }
      try {
        await ctx.bridge.call('conversations:save', chat)
        ensure((await ctx.bridge.call('conversations:get', id))?.messages[0]?.content === chat.messages[0]!.content, 'The chat read back differently.')
        ensure((await ctx.bridge.call('conversations:search', marker)).includes(id), 'Search did not find the chat.')
      } finally {
        await ctx.bridge.call('conversations:delete', id)
      }
      ensure((await ctx.bridge.call('conversations:get', id)) === null, 'The chat was still there after deleting it.')
      return 'Saved, searched and deleted, including Cyrillic and emoji'
    }
  },
  {
    id: 'gpu', title: 'A graphics device is available', needs: ['engine'], timeoutMs: 60_000,
    run: async (ctx) => {
      const { os, gpus, gpuError } = await ctx.bridge.call('diagnostics:info')
      if (gpuError) return warn(gpuError)
      if (gpus.length === 0) return warn('No graphics device reported. Answers will use the processor.')
      return gpus.map((g) => `${g.name}${g.vulkan === null || os.startsWith('Darwin') ? '' : g.vulkan ? ', Vulkan available' : ', no Vulkan'}`).join('; ')
    }
  },
  {
    id: 'fit', title: 'Memory use is estimated before loading', needs: ['engine'], timeoutMs: 90_000,
    run: async (ctx) => {
      const fit = await ctx.bridge.call('models:fit', TEST_MODEL, CONTEXT)
      if (fit.verdict === 'unknown') return warn('No estimate. This needs the internet until the model is downloaded.')
      const text = `Needs ${bytes(fit.usedBytes ?? 0)}, ${bytes(fit.freeBytes ?? 0)} free`
      return fit.verdict === 'fits' ? text : warn(text)
    }
  },
  {
    id: 'pause', title: 'A download pauses and resumes', needs: ['engine'], timeoutMs: 30 * 60_000,
    run: async (ctx) => {
      if ((await model(ctx)).state !== 'ready') return pauseAndResume(ctx, TEST_MODEL)
      // Only a model with nothing on disk: a paused download belongs to the person.
      const spare = (await ctx.bridge.call('models:list')).find((m) => m.state === 'absent')
      if (!spare) return skip('Every model is already downloaded or paused.')
      ctx.shared.borrowed = spare.id
      try {
        const detail = await pauseAndResume(ctx, spare.id, BORROW_STALL_MS)
        await ctx.bridge.call('models:remove', spare.id)
        ctx.shared.borrowed = undefined
        ensure((await model(ctx, spare.id)).state === 'absent', 'The test download was not removed.')
        return `${detail}, then removed (tested with ${spare.name})`
      } catch (error) {
        // Everything else works offline once a model is here, so no network is not a failure.
        if (error instanceof Stalled) return skip('No internet connection, so there was nothing to download.')
        throw error
      }
    }
  },
  {
    id: 'download', title: 'The model downloads and passes its checksum', needs: ['engine'], timeoutMs: 60 * 60_000,
    run: async (ctx) => {
      const before = await model(ctx)
      if (before.state === 'ready') return `Already here, ${bytes(before.sizeBytes)}`
      await ctx.bridge.call('models:download', TEST_MODEL)
      const ready = await until(ctx, (m) => m.state === 'ready')
      return before.downloadedBytes > 0 ? `Resumed at ${bytes(before.downloadedBytes)}, complete at ${bytes(ready.sizeBytes)}` : bytes(ready.sizeBytes)
    }
  },
  {
    id: 'load', title: 'The model loads into memory', needs: ['download'], timeoutMs: 180_000,
    run: async (ctx) => {
      await ctx.bridge.call('engine:load', TEST_MODEL, CONTEXT)
      const status = await ctx.bridge.call('engine:status')
      ensure(status.phase === 'ready', status.phase === 'error' ? status.message : `The engine is ${status.phase}.`)
      return 'Loaded'
    }
  },
  {
    id: 'answer', title: 'The model answers, piece by piece', needs: ['load'], timeoutMs: 240_000,
    run: async (ctx) => {
      const { content, deltas, done } = await ask(ctx, [{ role: 'user', content: 'Describe the sea in about eighty words.' }])
      ensure(content.trim().length > 20, `The answer was too short: ${quote(content)}.`)
      const s = done.stats
      const text = `${s?.tokensPerSecond?.toFixed(0) ?? '?'} tokens/s on ${(s?.device ?? 'unknown device').toUpperCase()}, first token after ${s?.timeToFirstToken?.toFixed(0) ?? '?'} ms, ${deltas} updates`
      if (deltas < 2) return warn(`${text}. The answer arrived all at once.`)
      if (s?.device === 'cpu') return warn(`${text}. The graphics device was not used.`)
      return text
    }
  },
  {
    id: 'smooth', title: 'The interface stays smooth while an answer is written', needs: ['load'], timeoutMs: 240_000,
    run: async (ctx) => {
      if (document.hidden) return skip('The window was hidden. Keep it visible and run again.')
      const gaps: number[] = []
      let running = true
      let previous = performance.now()
      const frame = (now: number) => {
        gaps.push(now - previous)
        previous = now
        if (running) requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
      try {
        await ask(ctx, [{ role: 'user', content: 'Write a markdown list of ten sea animals with one sentence about each, then a short Python code block.' }], { maxTokens: 500, id: `${ctx.conversationId}-b` })
      } finally {
        running = false
      }
      if (document.hidden) return skip('The window was hidden during the check.')
      if (gaps.length === 0) return skip('The answer was too short to measure.')
      gaps.sort((a, b) => a - b)
      const worst = gaps[gaps.length - 1]!
      const typical = gaps[Math.floor(gaps.length * 0.95)]!
      const text = `95% of frames within ${typical.toFixed(0)} ms, slowest ${worst.toFixed(0)} ms`
      return worst > 500 || typical > 50 ? warn(`${text}. Streaming may look jerky.`) : text
    }
  },
  {
    id: 'memory', title: 'A follow-up remembers the chat', needs: ['load'], timeoutMs: 240_000,
    run: async (ctx) => {
      const { content } = await ask(ctx, [
        { role: 'user', content: 'My favourite colour is teal. Reply with OK.' }, { role: 'assistant', content: 'OK' },
        { role: 'user', content: 'What is my favourite colour? One word.' }
      ])
      return /teal/i.test(content) ? quote(content) : warn(`Expected “teal”, got ${quote(content)}. Small models can miss this.`)
    }
  },
  {
    id: 'unicode', title: 'Cyrillic text survives both ways', needs: ['load'], timeoutMs: 240_000,
    run: async (ctx) => {
      const { content } = await ask(ctx, [{ role: 'user', content: 'Ответь по-русски одним коротким предложением: какого цвета небо?' }])
      ensure(!content.includes('�'), `Broken characters in ${quote(content)}.`)
      return /[а-яё]/i.test(content) ? quote(content) : warn(`The model did not answer in Russian: ${quote(content)}.`)
    }
  },
  {
    id: 'thinking', title: 'Thinking is kept apart from the answer', needs: ['load'], timeoutMs: 240_000,
    run: async (ctx) => {
      const { content, thinking } = await ask(ctx, [{ role: 'user', content: 'Is 17 prime? One sentence.' }], { thinking: true, maxTokens: 1500 })
      ensure(!/<\/?think>/.test(content), 'Thinking markers leaked into the answer.')
      return thinking.trim() ? `${thinking.length} characters of thinking` : warn('The model did not think for this question.')
    }
  },
  {
    id: 'stop', title: 'Stop ends an answer quickly', needs: ['load'], timeoutMs: 240_000,
    run: async (ctx) => {
      const { content, done } = await ask(ctx, [{ role: 'user', content: 'Write a detailed story about a lighthouse keeper, at least 1500 words, with many chapters.' }], { maxTokens: 2000, stopAfter: 60 })
      if (done.ended !== 'stopped') return warn('The answer finished before it could be stopped.')
      return `Stopped after ${content.length} characters`
    }
  },
  {
    id: 'reload', title: 'The model is freed and loads again', needs: ['load'], timeoutMs: 240_000,
    run: async (ctx) => {
      await ctx.bridge.call('engine:unload')
      ensure((await ctx.bridge.call('engine:status')).phase === 'idle', 'The model stayed in memory.')
      await ctx.bridge.call('engine:load', TEST_MODEL, CONTEXT)
      const status = await ctx.bridge.call('engine:status')
      ensure(status.phase === 'ready', status.phase === 'error' ? status.message : `The engine is ${status.phase}.`)
      const { content } = await ask(ctx, [{ role: 'user', content: 'Say hello.' }])
      ensure(content.trim(), 'No answer after loading again.')
      return quote(content)
    }
  },
  {
    id: 'privacy', title: 'Deleting a chat clears its prompt cache', needs: ['answer'], timeoutMs: 60_000,
    run: async (ctx) => {
      const id = ctx.conversationId
      if (!(await ctx.bridge.call('diagnostics:hasPromptCache', id))) return warn('No prompt cache was found to delete.')
      await ctx.bridge.call('conversations:delete', id)
      await ctx.bridge.call('conversations:delete', `${id}-b`)
      ensure(!(await ctx.bridge.call('diagnostics:hasPromptCache', id)), 'The prompt cache was still on disk.')
      return 'Removed from disk'
    }
  }
]

function withTimeout<T>(work: Promise<T>, ms: number, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`No result after ${Math.round(ms / 1000)} seconds.`)), ms)
    const abort = () => reject(new Error('Stopped.'))
    signal.addEventListener('abort', abort, { once: true })
    void work.then(resolve, reject).finally(() => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
    })
  })
}

export const blank = (): CheckResult[] => CHECKS.map(({ id, title }) => ({ id, title, status: 'pending', detail: '', ms: 0 }))

export async function runChecks(deps: Omit<Deps, 'note'>, update: (result: CheckResult) => void, checks: Check[] = CHECKS): Promise<CheckResult[]> {
  const results = new Map<string, CheckResult>()
  let current: CheckResult | null = null
  const ctx: Context = {
    ...deps,
    conversationId: `${TEST_PREFIX}${crypto.randomUUID()}`,
    shared: {},
    note: (detail) => { if (current) update((current = { ...current, detail })) }
  }
  for (const check of checks) {
    const base: CheckResult = { id: check.id, title: check.title, status: 'running', detail: '', ms: 0 }
    const broken = check.needs?.find((id) => results.get(id)?.status === 'fail' || results.get(id)?.status === 'skip')
    let result: CheckResult
    if (deps.signal.aborted) result = { ...base, status: 'skip', detail: 'Stopped before this check.' }
    else if (broken) result = { ...base, status: 'skip', detail: `Needs “${checks.find((c) => c.id === broken)?.title}”.` }
    else {
      update((current = base))
      const start = performance.now()
      // A check that times out must also stop the answer it started, or the next one could not begin.
      const own = new AbortController()
      const forward = () => own.abort()
      deps.signal.addEventListener('abort', forward)
      try {
        const outcome = await withTimeout(check.run({ ...ctx, signal: own.signal }), check.timeoutMs, deps.signal)
        const { status, detail } = typeof outcome === 'string' ? { status: 'pass' as const, detail: outcome } : outcome
        result = { ...base, status, detail }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        result = deps.signal.aborted
          ? { ...base, status: 'skip', detail: 'Stopped.' }
          : { ...base, status: 'fail', detail: message.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '') }
      }
      deps.signal.removeEventListener('abort', forward)
      own.abort()
      result.ms = performance.now() - start
      current = null
      deps.preview('')
    }
    results.set(check.id, result)
    update(result)
  }
  // Also after a stop: test chats must not leave anything on disk.
  for (const id of [ctx.conversationId, `${ctx.conversationId}-b`]) await deps.bridge.call('conversations:delete', id).catch(() => {})
  if (ctx.shared.borrowed) await deps.bridge.call('models:remove', ctx.shared.borrowed).catch(() => {})
  return [...results.values()]
}

export function summarize(results: CheckResult[]): Record<'pass' | 'warn' | 'fail' | 'skip', number> {
  const count = (status: Status) => results.filter((r) => r.status === status).length
  return { pass: count('pass'), warn: count('warn'), fail: count('fail'), skip: count('skip') }
}

export function report(results: CheckResult[], manual: { label: string; done: boolean }[], info: DiagnosticInfo | null, version: string, log: string[]): string {
  const s = summarize(results)
  return [
    `Offgrid ${version} diagnostics, ${new Date().toISOString()}`,
    `${s.pass} passed, ${s.warn} warnings, ${s.fail} failed, ${s.skip} skipped`,
    '',
    info ? `${info.os} | ${info.arch}${info.translated ? ' (emulated)' : ''} | ${info.cpu} x${info.cores} | Electron ${info.electron}, Chrome ${info.chrome} | ${info.packaged ? 'packaged' : 'development'}` : 'System details are not available.',
    ...(info ? [`Graphics: ${info.gpuError ?? (info.gpus.map((g) => `${g.name} (Vulkan: ${g.vulkan ?? 'unknown'})`).join('; ') || 'none')}`] : []),
    '',
    ...results.map((r) => `[${r.status.toUpperCase().padEnd(4)}] ${r.title} (${(r.ms / 1000).toFixed(1)} s)${r.detail ? `\n       ${r.detail}` : ''}`),
    '',
    'By hand:',
    ...manual.map((m) => `[${m.done ? 'x' : ' '}] ${m.label}`),
    '',
    'Recent warnings and errors:',
    ...(log.length ? log : ['none']),
    ''
  ].join('\n')
}
