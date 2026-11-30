import path from 'node:path'
import type {
  ChatDelta, ChatDone, ChatRequest, EngineStatus, GpuInfo, MessageStats, ModelFit, ModelView
} from '@shared/types'
import { PROMPT_CACHE_LIMIT } from '@shared/types'
import type { Events } from '@shared/ipc'
import { cannotFit, TOO_LONG } from '@shared/tokens'
import { CATALOG, type CatalogEntry } from './catalog'
import { fitHistory } from './history'
import { readJson, writeJson } from './json-file'
import { cachesToDrop, listPromptCaches } from './prompt-cache'

type Sdk = typeof import('@qvac/sdk')
type Emit = <N extends keyof Events>(name: N, payload: Events[N]) => void

interface Descriptor {
  name: string
  src: string
  expectedSize: number
}

interface Download {
  requestId: string
  state: 'downloading' | 'verifying'
  settled: Promise<void>
  bytes: number
  speed: number
  sampleAt: number
  sampleBytes: number
}

/** Tokens arrive faster than the screen refreshes; one IPC message per frame is enough. */
const FLUSH_MS = 32
const PROGRESS_MS = 200
/** With no bytes for this long the shown speed is stale. */
const STALL_MS = 5000
/** Estimating a model that is not on disk asks the registry, which never answers offline. */
const FIT_TIMEOUT_MS = 45_000

const CODE = { cancelled: 52419, overflow: 52421, fitRefused: 52212 }
/** 50209 is how the SDK refuses a model whose worker died while nothing was running. */
const WORKER_GONE = new Set([50203, 50205, 50206, 50209])

const codeOf = (error: unknown): number | undefined => (error as { code?: number } | null)?.code
const isCancelled = (error: unknown) => codeOf(error) === CODE.cancelled

export function friendlyError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (codeOf(error) === CODE.overflow) return 'This conversation no longer fits the context window. Raise it in Settings or start a new chat.'
  if (codeOf(error) === CODE.fitRefused) return 'There is not enough free memory for this model. Close other apps or choose a smaller model.'
  if (WORKER_GONE.has(codeOf(error) ?? 0)) return 'The model process stopped unexpectedly, often because memory ran out. Load the model again or choose a smaller one.'
  if (/ENOSPC|no space/i.test(message)) return 'The disk is full. Free some space and try again.'
  if (/vulkan/i.test(message)) return 'The graphics driver could not start Vulkan 1.4. Update your GPU driver and try again.'
  return message
}

export class Engine {
  private status: EngineStatus = { phase: 'idle' }
  /** SDK handle of the model in memory. */
  private handle: string | null = null
  /** Catalog id behind the handle. */
  private handleModel: string | null = null
  private sdkPromise: Promise<Sdk> | null = null
  /** Loads and unloads run one at a time. */
  private queue: Promise<unknown> = Promise.resolve()
  private loadSeq = 0
  private loadRequestId: string | null = null
  private readonly downloads = new Map<string, Download>()
  /** Bytes kept on disk by paused downloads, so they survive a restart. */
  private paused: Promise<Record<string, number>> | null = null
  private readonly errors = new Map<string, string>()
  private readonly runs = new Map<string, { requestId: string; conversationId: string; settled: Promise<void> }>()
  /** Runs waiting for the SDK; a stop that arrives now has to be remembered. */
  private readonly starting = new Map<string, { conversationId: string; stopped: boolean }>()
  /** Deleted chats whose prompt cache still has to be cleared; kept on disk until that worked. */
  private forgetting: Promise<Set<string>> | null = null
  /** SDK handles each model was ever loaded under; its prompt caches are filed by them. */
  private handles: Promise<Record<string, string[]>> | null = null
  /** Prompt caches are cleared one at a time, and no answer starts meanwhile. */
  private pruning: Promise<void> = Promise.resolve()
  private closing = false

  constructor(
    private readonly loadSdk: () => Promise<Sdk>,
    private readonly dataDir: string,
    private readonly emit: Emit,
    private readonly promptCacheLimit = PROMPT_CACHE_LIMIT
  ) {}

  private sdk(): Promise<Sdk> {
    if (this.closing) return Promise.reject(new Error('The app is closing.'))
    this.sdkPromise ??= this.loadSdk().then(
      (sdk) => {
        void this.retryForgets(sdk)
        void this.prunePromptCaches(sdk)
        return sdk
      },
      (error: unknown) => {
        this.sdkPromise = null
        throw error
      }
    )
    return this.sdkPromise
  }

  private entry(id: string): CatalogEntry {
    const entry = CATALOG.find((e) => e.id === id)
    if (!entry) throw new Error(`Unknown model: ${id}`)
    return entry
  }

  private descriptor(sdk: Sdk, id: string): Descriptor {
    this.entry(id)
    const descriptor = (sdk as unknown as Record<string, Descriptor | undefined>)[id]
    if (!descriptor) throw new Error(`This version of the QVAC SDK does not include ${id}.`)
    return descriptor
  }

  private get pausedFile() {
    return path.join(this.dataDir, 'downloads.json')
  }

  /** One shared map: callers that arrive while it is being read must not each get their own. */
  private pausedMap(): Promise<Record<string, number>> {
    this.paused ??= readJson<Record<string, number>>(this.pausedFile).then(
      (map) => map ?? {},
      (error: unknown) => {
        this.paused = null
        throw error
      }
    )
    return this.paused
  }

  private async setPaused(id: string, bytes: number | null): Promise<void> {
    const map = await this.pausedMap()
    if (bytes === null) delete map[id]
    else map[id] = bytes
    await writeJson(this.pausedFile, map)
  }

  // ---- Models

  async view(id: string): Promise<ModelView> {
    const sdk = await this.sdk()
    const entry = this.entry(id)
    const descriptor = this.descriptor(sdk, id)
    const base = { ...entry, sizeBytes: descriptor.expectedSize, error: this.errors.get(id) }

    const active = this.downloads.get(id)
    // A failed download is not retryable until it has fully settled, so its error waits too.
    if (active) return { ...base, error: undefined, state: active.state, downloadedBytes: active.bytes, bytesPerSecond: active.speed }

    const info = await sdk.getModelInfo({ name: descriptor.name })
    if (info.isCached) return { ...base, state: 'ready', downloadedBytes: descriptor.expectedSize }
    const kept = (await this.pausedMap())[id]
    return { ...base, state: kept === undefined ? 'absent' : 'paused', downloadedBytes: kept ?? 0 }
  }

  list(): Promise<ModelView[]> {
    return Promise.all(CATALOG.map((entry) => this.view(entry.id)))
  }

  private async changed(id: string): Promise<void> {
    if (this.closing) return
    this.emit('model:changed', await this.view(id))
  }

  async fit(id: string, contextSize: number): Promise<ModelFit> {
    const sdk = await this.sdk()
    const descriptor = this.descriptor(sdk, id)
    try {
      const result = await sdk.assessModelFit(
        { models: [{ modelSrc: descriptor as never, modelConfig: { ctx_size: contextSize } }] },
        { timeout: FIT_TIMEOUT_MS }
      )
      const pool = result.pools[0]
      return { verdict: result.verdict, usedBytes: pool?.usedBytes, freeBytes: pool?.freeBytes }
    } catch {
      // No estimate is not a reason to block the model.
      return { verdict: 'unknown' }
    }
  }

  async gpus(): Promise<GpuInfo[]> {
    const sdk = await this.sdk()
    const { gpus } = (await sdk.getSystemResources()).capabilities
    if (gpus.status !== 'supported') return []
    return gpus.value.map((gpu) => {
      const vulkan = gpu.drivers?.vulkan
      return {
        name: gpu.name.status === 'supported' ? String(gpu.name.value) : 'Unknown graphics device',
        vulkan: vulkan?.status === 'supported' ? Boolean(vulkan.value) : null
      }
    })
  }

  async download(id: string): Promise<void> {
    const sdk = await this.sdk()
    const descriptor = this.descriptor(sdk, id)
    const kept = (await this.pausedMap())[id] ?? 0
    if (this.downloads.has(id)) return
    this.errors.delete(id)

    let lastEmit = 0
    const operation = sdk.downloadAsset({
      assetSrc: descriptor as never,
      onProgress: (progress: { downloaded: number; total: number }) => {
        const now = Date.now()
        record.bytes = progress.downloaded
        if (progress.downloaded >= progress.total) record.state = 'verifying'
        const elapsed = now - record.sampleAt
        if (elapsed >= 1000) {
          const current = ((progress.downloaded - record.sampleBytes) / elapsed) * 1000
          record.speed = record.speed === 0 ? current : record.speed * 0.6 + current * 0.4
          record.sampleAt = now
          record.sampleBytes = progress.downloaded
        }
        if (now - lastEmit >= PROGRESS_MS || record.state === 'verifying') {
          lastEmit = now
          void this.changed(id).catch(() => {})
        }
      }
    })
    const record: Download = {
      requestId: operation.requestId, state: 'downloading', settled: Promise.resolve(),
      bytes: kept, speed: 0, sampleAt: Date.now(), sampleBytes: kept
    }
    this.downloads.set(id, record)
    // Written up front so a crash or power loss still shows as a resumable download.
    // Best effort: without it the download still works, so it must not skip the handlers below.
    const noted = this.setPaused(id, record.bytes).catch((error: unknown) => console.error('Could not note the download:', error))

    const watchdog = setInterval(() => {
      if (record.state !== 'downloading' || record.speed === 0 || Date.now() - record.sampleAt < STALL_MS) return
      record.speed = 0
      void this.changed(id).catch(() => {})
    }, 1000)

    record.settled = operation.then(
      () => this.setPaused(id, null),
      async (error: unknown) => {
        this.noteWorkerLoss(error)
        if (!isCancelled(error)) this.errors.set(id, friendlyError(error))
        await this.setPaused(id, record.bytes)
      }
    ).catch(() => {}).then(() => {
      clearInterval(watchdog)
      this.downloads.delete(id)
      return this.changed(id).catch(() => {})
    })
    await noted
    await this.changed(id)
  }

  async pause(id: string): Promise<void> {
    const record = this.downloads.get(id)
    if (!record) return
    const sdk = await this.sdk()
    await sdk.cancel({ requestId: record.requestId })
    await record.settled
  }

  /** Deletes a downloaded model, or throws away a paused or running download. */
  async remove(id: string): Promise<void> {
    const sdk = await this.sdk()
    const descriptor = this.descriptor(sdk, id)
    await this.pause(id)
    // Idle with a handle means an earlier unload failed and the model is still in memory.
    const inMemory = this.status.phase === 'idle' ? this.handleModel === id : this.status.modelId === id
    if (inMemory) await this.unload()
    await sdk.deleteCache({ modelSrc: descriptor.src })
    await this.dropModelCaches(sdk, id).catch((error: unknown) => console.error('Could not clear the prompt caches of a model:', error))
    this.errors.delete(id)
    await this.setPaused(id, null)
    await this.changed(id)
  }

  // ---- Model in memory

  getStatus(): EngineStatus {
    return this.status
  }

  private setStatus(status: EngineStatus): void {
    this.status = status
    if (!this.closing) this.emit('engine:changed', status)
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.catch(() => {}).then(work)
    this.queue = next.catch(() => {})
    return next
  }

  async load(id: string, contextSize: number): Promise<void> {
    this.entry(id)
    // Only the newest request wins; clicking through models must not load each one.
    const seq = ++this.loadSeq
    this.setStatus({ phase: 'loading', modelId: id })
    await this.cancelLoad()
    return this.enqueue(async () => {
      if (seq !== this.loadSeq) return
      try {
        const sdk = await this.sdk()
        const descriptor = this.descriptor(sdk, id)
        await this.release(sdk)
        if (seq !== this.loadSeq) return
        const operation = sdk.loadModel({
          modelSrc: descriptor as never,
          modelConfig: { ctx_size: contextSize },
          // The screen warns about a tight fit; the choice stays with the person.
          modelFitPolicy: 'log'
        } as never) as Promise<string> & { requestId: string }
        this.loadRequestId = operation.requestId
        this.handle = await operation
        this.handleModel = id
        void this.noteHandle(id, this.handle)
        if (seq === this.loadSeq) this.setStatus({ phase: 'ready', modelId: id, contextSize })
        // The worker may have been restarted after a crash that made a deletion fail.
        void this.retryForgets(sdk)
      } catch (error) {
        if (seq !== this.loadSeq) return
        if (isCancelled(error)) this.setStatus({ phase: 'idle' })
        else this.setStatus({ phase: 'error', modelId: id, message: friendlyError(error) })
      } finally {
        this.loadRequestId = null
      }
    })
  }

  async unload(): Promise<void> {
    const seq = ++this.loadSeq
    try {
      await this.cancelLoad()
      await this.enqueue(async () => {
        await this.release(await this.sdk())
      })
    } finally {
      // A load requested meanwhile owns the status now.
      if (seq === this.loadSeq) this.setStatus({ phase: 'idle' })
    }
  }

  private async cancelLoad(): Promise<void> {
    if (!this.loadRequestId) return
    const sdk = await this.sdk()
    await sdk.cancel({ requestId: this.loadRequestId }).catch(() => {})
  }

  private async release(sdk: Sdk): Promise<void> {
    const handle = this.handle
    if (!handle) return
    await Promise.all([...this.runs.keys()].map((runId) => this.stop(runId)))
    this.handle = null
    // autoClose would stop the worker, and with it any running download.
    try {
      await sdk.unloadModel({ modelId: handle, autoClose: false })
    } catch (error) {
      // A dead worker has already freed the model.
      if (!WORKER_GONE.has(codeOf(error) ?? 0)) {
        // Still in memory, so the next load or unload has to try again.
        this.handle = handle
        throw error
      }
    }
    this.handleModel = null
  }

  // ---- Chat

  async chat(request: ChatRequest): Promise<void> {
    const start = { conversationId: request.conversationId, stopped: false }
    this.starting.set(request.runId, start)
    let sdk: Sdk
    try {
      sdk = await this.sdk()
      await this.pruning
    } finally {
      this.starting.delete(request.runId)
    }
    if (start.stopped) {
      if (!this.closing) this.emit('chat:done', { runId: request.runId, ended: 'stopped', droppedTurns: 0 })
      return
    }
    const handle = this.handle
    const status = this.status
    if (!handle || status.phase !== 'ready') throw new Error('Load a model first.')
    if (this.runs.has(request.runId)) throw new Error('This answer is already running.')
    if (this.runs.size > 0) throw new Error('Another answer is still being written.')

    if (cannotFit(request.history, status.contextSize)) throw new Error(TOO_LONG)
    const { history, dropped } = fitHistory(request.history, status.contextSize, request.maxTokens)
    const run = sdk.completion({
      modelId: handle,
      history,
      stream: true,
      captureThinking: true,
      // One cache per conversation, so a follow-up only processes the new turn.
      kvCache: request.conversationId,
      generationParams: {
        temp: request.temperature,
        predict: request.maxTokens,
        ...(this.entry(status.modelId).reasoning ? { reasoning_budget: request.thinking ? -1 : 0 } : {})
      }
    })
    const settled = this.consume(run, request.runId, dropped).finally(() => {
      this.runs.delete(request.runId)
      void this.prunePromptCaches(sdk)
    })
    this.runs.set(request.runId, { requestId: run.requestId, conversationId: request.conversationId, settled })
  }

  private async consume(run: ReturnType<Sdk['completion']>, runId: string, droppedTurns: number): Promise<void> {
    let content = ''
    let thinking = ''
    let timer: NodeJS.Timeout | null = null
    let stats: MessageStats | undefined
    let done: Pick<ChatDone, 'ended' | 'error'> = {}

    const flush = () => {
      if (timer) clearTimeout(timer)
      timer = null
      if (!content && !thinking) return
      const delta: ChatDelta = { runId, content, thinking }
      content = ''
      thinking = ''
      if (!this.closing) this.emit('chat:delta', delta)
    }
    // `final` rejects on cancel; the outcome is already read from the events below.
    run.final.catch(() => {})

    try {
      for await (const event of run.events) {
        if (event.type === 'contentDelta') content += event.text
        else if (event.type === 'thinkingDelta') thinking += event.text
        else if (event.type === 'completionStats') {
          stats = {
            tokensPerSecond: event.stats.tokensPerSecond,
            timeToFirstToken: event.stats.timeToFirstToken,
            generatedTokens: event.stats.generatedTokens,
            device: event.stats.backendDevice
          }
        } else if (event.type === 'completionDone') {
          if (event.stopReason === 'error') done = { ended: 'error', error: friendlyError(new Error(event.error.message)) }
          else if (event.stopReason === 'cancelled') done = { ended: 'stopped' }
          else if (event.stopReason === 'length') done = { ended: 'length' }
        }
        if (content || thinking) timer ??= setTimeout(flush, FLUSH_MS)
      }
    } catch (error) {
      this.noteWorkerLoss(error)
      done = isCancelled(error) ? { ended: 'stopped' } : { ended: 'error', error: friendlyError(error) }
    }
    flush()
    if (!this.closing) this.emit('chat:done', { runId, ...done, stats, droppedTurns })
  }

  /** The worker holds the model, so when it dies the model is gone too. */
  private noteWorkerLoss(error: unknown): void {
    if (!WORKER_GONE.has(codeOf(error) ?? 0) || this.status.phase === 'idle') return
    this.handle = null
    this.handleModel = null
    this.setStatus({ phase: 'error', modelId: this.status.modelId, message: friendlyError(error) })
  }

  async stop(runId: string): Promise<void> {
    const start = this.starting.get(runId)
    if (start) start.stopped = true
    const run = this.runs.get(runId)
    if (!run) return
    const sdk = await this.sdk()
    await sdk.cancel({ requestId: run.requestId }).catch(() => {})
    await run.settled
  }

  async stopAll(): Promise<void> {
    for (const start of this.starting.values()) start.stopped = true
    await Promise.allSettled([...this.runs.keys()].map((runId) => this.stop(runId)))
  }

  // ---- Prompt caches

  /** They only make the next answer start sooner, so any of them can go while its chat is not being answered. */
  private dropPromptCaches(sdk: Sdk, choose: () => Promise<string[]>): Promise<void> {
    const next = this.pruning.then(async () => {
      for (const key of await choose()) {
        if (this.closing) return
        const busy = [...this.runs.values(), ...this.starting.values()].some((run) => run.conversationId === key)
        if (!busy) await sdk.deleteCache({ kvCacheKey: key })
      }
    })
    this.pruning = next.catch(() => {})
    return next
  }

  private prunePromptCaches(sdk: Sdk): Promise<void> {
    return this.dropPromptCaches(sdk, async () => cachesToDrop(await listPromptCaches(this.dataDir), this.promptCacheLimit))
      .catch((error: unknown) => console.error('Could not limit the prompt caches:', error))
  }

  async promptCacheBytes(): Promise<number> {
    return (await listPromptCaches(this.dataDir)).reduce((sum, cache) => sum + cache.bytes, 0)
  }

  async clearPromptCaches(): Promise<void> {
    await this.dropPromptCaches(await this.sdk(), async () => (await listPromptCaches(this.dataDir)).map((cache) => cache.key))
  }

  private get handlesFile() {
    return path.join(this.dataDir, 'handles.json')
  }

  private handleMap(): Promise<Record<string, string[]>> {
    this.handles ??= readJson<Record<string, string[]>>(this.handlesFile).then((map) => map ?? {}, () => ({}))
    return this.handles
  }

  /** Best effort: without the note the size limit still clears the caches in time. */
  private async noteHandle(id: string, handle: string): Promise<void> {
    const map = await this.handleMap()
    if (map[id]?.includes(handle)) return
    map[id] = [...(map[id] ?? []), handle]
    await writeJson(this.handlesFile, map).catch((error: unknown) => console.error('Could not note the model handle:', error))
  }

  /** Nothing can use the prompt caches of a deleted model. */
  private async dropModelCaches(sdk: Sdk, id: string): Promise<void> {
    const map = await this.handleMap()
    const handles = map[id]
    if (!handles) return
    for (const { key } of await listPromptCaches(this.dataDir)) {
      for (const modelId of handles) await sdk.deleteCache({ kvCacheKey: key, modelId })
    }
    delete map[id]
    await writeJson(this.handlesFile, map)
  }

  /** Conversation text also lives in the SDK's prompt cache, so deleting a chat clears it there too. */
  async forget(conversationId: string): Promise<void> {
    for (const start of this.starting.values()) if (start.conversationId === conversationId) start.stopped = true
    // Noted before the cache is touched, so a crash or a failure below is made up for at the next start.
    await this.noteForget(conversationId, true)
    for (const [runId, run] of this.runs) if (run.conversationId === conversationId) await this.stop(runId)
    const sdk = await this.sdk()
    await sdk.deleteCache({ kvCacheKey: conversationId })
    await this.noteForget(conversationId, false)
  }

  private get forgetFile() {
    return path.join(this.dataDir, 'forget.json')
  }

  private forgetSet(): Promise<Set<string>> {
    this.forgetting ??= readJson<string[]>(this.forgetFile)
      .catch((error: unknown) => {
        console.error('Could not read the list of caches to clear:', error)
        return null
      })
      .then((ids) => new Set(Array.isArray(ids) ? ids : []))
    return this.forgetting
  }

  /** Best effort: failing to write the note must not stop the deletion itself. */
  private async noteForget(id: string, pending: boolean): Promise<void> {
    const ids = await this.forgetSet()
    if (ids.has(id) === pending) return
    if (pending) ids.add(id)
    else ids.delete(id)
    await writeJson(this.forgetFile, [...ids]).catch((error: unknown) => console.error('Could not note the cache to clear:', error))
  }

  private async retryForgets(sdk: Sdk): Promise<void> {
    for (const id of [...(await this.forgetSet())]) {
      if (this.closing) return
      // A chat still being answered is cleared by its own forget().
      if ([...this.runs.values()].some((run) => run.conversationId === id)) continue
      try {
        await sdk.deleteCache({ kvCacheKey: id })
        await this.noteForget(id, false)
      } catch (error) {
        console.error('Could not clear the prompt cache:', error)
      }
    }
  }

  async shutdown(): Promise<void> {
    if (this.closing) return
    const sdkPromise = this.sdkPromise
    if (!sdkPromise) {
      this.closing = true
      return
    }
    await Promise.allSettled([...this.downloads.keys()].map((id) => this.pause(id)))
    await this.stopAll()
    this.closing = true
    await (await sdkPromise).close()
  }
}
