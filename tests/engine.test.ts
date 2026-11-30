// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatRequest } from '@shared/types'
import { CATALOG } from '../src/main/catalog'
import { Engine, friendlyError } from '../src/main/engine'

const A = 'QWEN3_600M_INST_Q4'
const B = 'LLAMA_3_2_1B_INST_Q4_0'
const cancelled = () => Object.assign(new Error('cancelled'), { code: 52419 })

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b })
  return { promise, resolve, reject }
}

function fakeSdk() {
  let next = 0
  const pending = new Map<string, ReturnType<typeof deferred<string>>>()
  const cached = new Set<string>()
  const operation = () => {
    const requestId = `r${++next}`
    const d = deferred<string>()
    pending.set(requestId, d)
    return Object.assign(d.promise, { requestId })
  }
  let progress: (p: { downloaded: number; total: number }) => void = () => {}
  let events: unknown[] = []
  let hold: ReturnType<typeof deferred<void>> | null = null
  const sdk = {
    ...Object.fromEntries(CATALOG.map(({ id }) => [id, { name: id, src: `registry://${id}`, expectedSize: 1000 }])),
    getModelInfo: vi.fn(async ({ name }: { name: string }) => ({ isCached: cached.has(name) })),
    downloadAsset: vi.fn((options: { onProgress: typeof progress }) => { progress = options.onProgress; return operation() }),
    loadModel: vi.fn(operation),
    unloadModel: vi.fn(async () => ({})),
    deleteCache: vi.fn(async (_: unknown) => ({ success: true })),
    cancel: vi.fn(async ({ requestId }: { requestId: string }) => {
      pending.get(requestId)?.reject(cancelled())
      hold?.reject(cancelled())
    }),
    completion: vi.fn((_: unknown) => ({
      requestId: 'chat',
      final: Promise.resolve({}),
      events: (async function* () {
        yield* events
        if (hold) await hold.promise
      })()
    })),
    close: vi.fn(async () => {})
  }
  return {
    sdk, cached, pending,
    progress: (downloaded: number) => progress({ downloaded, total: 1000 }),
    script: (list: unknown[], wait = false) => { events = list; hold = wait ? deferred<void>() : null; hold?.promise.catch(() => {}) },
    fail: (error: unknown) => hold?.reject(error)
  }
}

let fake: ReturnType<typeof fakeSdk>
let emit: ReturnType<typeof vi.fn>
let engine: Engine
let dir: string
const make = () => new Engine(async () => fake.sdk as never, dir, emit as never)
const tick = () => new Promise((resolve) => setTimeout(resolve, 5))
const request = (runId = 'run'): ChatRequest => ({ runId, conversationId: 'c1', history: [{ role: 'user', content: 'Hi' }], temperature: 0.5, maxTokens: 100, thinking: false })
const emitted = (name: string) => emit.mock.calls.filter((c) => c[0] === name).map((c) => c[1])

async function load(id = A) {
  const loading = engine.load(id, 4096)
  await vi.waitFor(() => expect(fake.pending.size).toBeGreaterThan(0))
  for (const d of fake.pending.values()) d.resolve(`handle-${id}`)
  await loading
  fake.pending.clear()
}

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'offgrid-engine-'))
  fake = fakeSdk()
  emit = vi.fn()
  engine = make()
})

describe('downloads', () => {
  it('pauses, remembers the bytes across restarts and resumes', async () => {
    await engine.download(A)
    fake.progress(400)
    await engine.pause(A)
    expect(await engine.view(A)).toMatchObject({ state: 'paused', downloadedBytes: 400 })
    engine = make()
    expect(await engine.view(A)).toMatchObject({ state: 'paused', downloadedBytes: 400 })
    await engine.download(A)
    expect(await engine.view(A)).toMatchObject({ state: 'downloading', downloadedBytes: 400 })
    fake.cached.add(A)
    for (const d of fake.pending.values()) d.resolve('ok')
    await vi.waitFor(async () => expect((await engine.view(A)).state).toBe('ready'))
  })
  it('starts one download for two quick clicks', async () => {
    await Promise.all([engine.download(A), engine.download(A)])
    expect(fake.sdk.downloadAsset).toHaveBeenCalledTimes(1)
  })
  it('shows a failure and clears it on retry', async () => {
    await engine.download(A)
    for (const d of fake.pending.values()) d.reject(new Error('ENOSPC: no space left'))
    await vi.waitFor(async () => expect((await engine.view(A)).error).toMatch(/disk is full/))
    await engine.download(A)
    expect((await engine.view(A)).error).toBeUndefined()
  })
  it('recovers when the download cannot be noted on disk', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    // A folder in the way of the temporary file makes every write fail.
    const blocker = path.join(dir, 'downloads.json.tmp')
    mkdirSync(blocker)
    await engine.download(A)
    expect((await engine.view(A)).state).toBe('downloading')
    fake.progress(5)
    await engine.pause(A)
    expect((await engine.view(A)).state).toBe('paused')
    rmSync(blocker, { recursive: true })
    await engine.download(A)
    expect(fake.sdk.downloadAsset).toHaveBeenCalledTimes(2)
    log.mockRestore()
  })
  it('removes a paused download', async () => {
    await engine.download(A)
    fake.progress(10)
    await engine.remove(A)
    expect(fake.sdk.deleteCache).toHaveBeenCalledWith({ modelSrc: `registry://${A}` })
    expect((await engine.view(A)).state).toBe('absent')
  })
})

describe('loading', () => {
  it('keeps the worker alive when switching models', async () => {
    await load(A)
    await load(B)
    expect(fake.sdk.unloadModel).toHaveBeenCalledWith({ modelId: `handle-${A}`, autoClose: false })
    expect(engine.getStatus()).toEqual({ phase: 'ready', modelId: B, contextSize: 4096 })
  })
  it('only the newest of several quick requests ends up loaded', async () => {
    const first = engine.load(A, 4096)
    await vi.waitFor(() => expect(fake.sdk.loadModel).toHaveBeenCalledTimes(1))
    const second = engine.load(B, 4096)
    await first
    await vi.waitFor(() => expect(fake.sdk.loadModel).toHaveBeenCalledTimes(2))
    fake.pending.get('r2')!.resolve('handle-B')
    await second
    expect(engine.getStatus()).toMatchObject({ phase: 'ready', modelId: B })
  })
  it('a load requested during an unload keeps its status', async () => {
    await load(A)
    const gate = deferred<object>()
    fake.sdk.unloadModel.mockImplementationOnce(() => gate.promise as Promise<{}>)
    const unloading = engine.unload()
    await vi.waitFor(() => expect(fake.sdk.unloadModel).toHaveBeenCalled())
    const loading = engine.load(B, 4096)
    gate.resolve({})
    await unloading
    expect(engine.getStatus()).toEqual({ phase: 'loading', modelId: B })
    await vi.waitFor(() => expect(fake.pending.size).toBe(1))
    for (const d of fake.pending.values()) d.resolve('handle-B')
    await loading
    expect(engine.getStatus()).toMatchObject({ phase: 'ready', modelId: B })
  })
  it('a failed unload does not leave a stale status', async () => {
    await load(A)
    fake.sdk.unloadModel.mockRejectedValueOnce(new Error('x'))
    await expect(engine.unload()).rejects.toThrow('x')
    expect(engine.getStatus()).toEqual({ phase: 'idle' })
  })
  it('a model that could not be unloaded is unloaded at the next try', async () => {
    await load(A)
    fake.sdk.unloadModel.mockRejectedValueOnce(new Error('x'))
    await expect(engine.unload()).rejects.toThrow('x')
    await engine.remove(A)
    expect(fake.sdk.unloadModel).toHaveBeenCalledTimes(2)
  })
  it('reports a failed load', async () => {
    const loading = engine.load(A, 4096)
    await vi.waitFor(() => expect(fake.pending.size).toBe(1))
    fake.pending.get('r1')!.reject(new Error('broken file'))
    await loading
    expect(engine.getStatus()).toEqual({ phase: 'error', modelId: A, message: 'broken file' })
  })
  it('refuses names that are not in the catalog', async () => {
    await expect(engine.download('constructor')).rejects.toThrow('Unknown model')
    await expect(engine.load('close', 1)).rejects.toThrow('Unknown model')
  })
})

describe('chat', () => {
  it('needs a model', async () => {
    await expect(engine.chat(request())).rejects.toThrow('Load a model first')
  })
  it('joins tokens into few messages and loses none', async () => {
    await load()
    fake.script([
      ...Array.from({ length: 50 }, (_, i) => ({ type: 'contentDelta', text: `${i},` })),
      { type: 'completionStats', stats: { tokensPerSecond: 10, backendDevice: 'gpu' } },
      { type: 'completionDone', stopReason: 'eos' }
    ])
    await engine.chat(request())
    await vi.waitFor(() => expect(emitted('chat:done')).toHaveLength(1))
    const deltas = emitted('chat:delta')
    expect(deltas.length).toBeLessThan(5)
    expect(deltas.map((d) => d.content).join('')).toBe(Array.from({ length: 50 }, (_, i) => `${i},`).join(''))
    expect(emitted('chat:done')[0]).toMatchObject({ runId: 'run', stats: { tokensPerSecond: 10, device: 'gpu' }, droppedTurns: 0 })
  })
  it('turns thinking off only for models that have it', async () => {
    await load(A)
    await engine.chat(request())
    await tick()
    expect(fake.sdk.completion.mock.calls[0]![0]).toMatchObject({ kvCache: 'c1', generationParams: { reasoning_budget: 0 } })
    await load(B)
    await engine.chat(request('two'))
    expect((fake.sdk.completion.mock.calls[1]![0] as { generationParams: object }).generationParams).not.toHaveProperty('reasoning_budget')
  })
  it('stops', async () => {
    await load()
    fake.script([{ type: 'contentDelta', text: 'a' }], true)
    await engine.chat(request())
    await expect(engine.chat(request('two'))).rejects.toThrow('Another answer')
    await engine.stop('run')
    expect(emitted('chat:done')[0]).toMatchObject({ ended: 'stopped' })
  })
  it.each(['stop', 'forget'] as const)('%s right after the start prevents the run', async (action) => {
    await load()
    const starting = engine.chat(request())
    await (action === 'stop' ? engine.stop('run') : engine.forget('c1'))
    await starting
    expect(fake.sdk.completion).not.toHaveBeenCalled()
    expect(emitted('chat:done')).toEqual([{ runId: 'run', ended: 'stopped', droppedTurns: 0 }])
    await engine.chat(request('two'))
    expect(fake.sdk.completion).toHaveBeenCalledOnce()
  })
  it('a dead worker ends the answer and marks the model as gone', async () => {
    await load()
    fake.script([{ type: 'contentDelta', text: 'a' }], true)
    await engine.chat(request())
    await tick()
    fake.fail(Object.assign(new Error('x'), { code: 50205 }))
    await vi.waitFor(() => expect(emitted('chat:done')[0]).toMatchObject({ ended: 'error' }))
    expect(engine.getStatus().phase).toBe('error')
    await expect(engine.chat(request('two'))).rejects.toThrow('Load a model first')
  })
  it('a worker that died while idle is noticed on the next message', async () => {
    await load()
    fake.script([], true)
    await engine.chat(request())
    await tick()
    fake.fail(Object.assign(new Error('x'), { code: 50209 }))
    await vi.waitFor(() => expect(emitted('chat:done')[0]).toMatchObject({ ended: 'error' }))
    expect(engine.getStatus().phase).toBe('error')
  })
  it('a worker that died during a download takes the loaded model with it', async () => {
    await load()
    await engine.download(B)
    for (const d of fake.pending.values()) d.reject(Object.assign(new Error('x'), { code: 50205 }))
    await vi.waitFor(() => expect(engine.getStatus().phase).toBe('error'))
  })
  it('loads another model at the first try after the worker died', async () => {
    await load(A)
    fake.sdk.unloadModel.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 50209 }))
    await load(B)
    expect(engine.getStatus()).toMatchObject({ phase: 'ready', modelId: B })
  })
  it('forgets the prompt cache with the chat', async () => {
    await engine.forget('c1')
    expect(fake.sdk.deleteCache).toHaveBeenCalledWith({ kvCacheKey: 'c1' })
  })
  it('clears a prompt cache at the next start when it could not be cleared before', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    fake.sdk.deleteCache.mockRejectedValue(new Error('worker is gone'))
    await expect(engine.forget('c1')).rejects.toThrow('worker is gone')
    await tick()
    fake = fakeSdk()
    engine = make()
    await engine.list()
    await vi.waitFor(() => expect(fake.sdk.deleteCache).toHaveBeenCalledWith({ kvCacheKey: 'c1' }))
    await tick()
    fake = fakeSdk()
    engine = make()
    await engine.list()
    await tick()
    expect(fake.sdk.deleteCache).not.toHaveBeenCalled()
    log.mockRestore()
  })
  it('refuses a message that cannot fit', async () => {
    await load()
    await expect(engine.chat({ ...request(), history: [{ role: 'user', content: 'word '.repeat(12_000) }] })).rejects.toThrow('too long')
    expect(fake.sdk.completion).not.toHaveBeenCalled()
  })
})

describe('prompt caches', () => {
  const cache = (key: string, bytes: number, age: number) => {
    const folder = path.join(dir, 'engine', '.qvac', 'kv-cache', key, 'model')
    mkdirSync(folder, { recursive: true })
    const file = path.join(folder, 'x.bin')
    writeFileSync(file, Buffer.alloc(bytes))
    utimesSync(file, 1e6 - age, 1e6 - age)
  }
  const dropped = () => fake.sdk.deleteCache.mock.calls.map(([options]) => options)
  it('drops the least recently used above the limit', async () => {
    for (const [key, age] of [['newest', 0], ['old', 20], ['oldest', 30], ['recent', 10]] as const) cache(key, 100, age)
    engine = new Engine(async () => fake.sdk as never, dir, emit as never, 250)
    await engine.list()
    await vi.waitFor(() => expect(dropped()).toEqual([{ kvCacheKey: 'oldest' }, { kvCacheKey: 'old' }]))
  })
  it('keeps the newest however large, and everything within the limit', async () => {
    cache('only', 500, 0)
    engine = new Engine(async () => fake.sdk as never, dir, emit as never, 250)
    await engine.list()
    await tick()
    expect(dropped()).toEqual([])
  })
  it('reports the size and clears all but the chat being answered', async () => {
    cache('c1', 100, 0)
    cache('c2', 50, 5)
    await load()
    fake.script([], true)
    await engine.chat(request())
    expect(await engine.promptCacheBytes()).toBe(150)
    await engine.clearPromptCaches()
    expect(dropped()).toEqual([{ kvCacheKey: 'c2' }])
    await engine.stop('run')
  })
  it('deleting a model clears its caches, also after a restart', async () => {
    cache('c1', 100, 0)
    await load(A)
    await tick()
    engine = make()
    await engine.remove(A)
    expect(dropped()).toContainEqual({ kvCacheKey: 'c1', modelId: `handle-${A}` })
    expect(dropped()).not.toContainEqual({ kvCacheKey: 'c1' })
  })
})

describe('shutdown', () => {
  it('does not start the engine just to close it', async () => {
    await engine.shutdown()
    expect(fake.sdk.close).not.toHaveBeenCalled()
  })
  it('pauses downloads, then closes', async () => {
    await engine.download(A)
    fake.progress(300)
    await engine.shutdown()
    expect(fake.sdk.close).toHaveBeenCalledOnce()
    engine = make()
    expect(await engine.view(A)).toMatchObject({ state: 'paused', downloadedBytes: 300 })
  })
})

it('explains a full context window', () => {
  expect(friendlyError(Object.assign(new Error('x'), { code: 52421 }))).toMatch(/context window/)
})
