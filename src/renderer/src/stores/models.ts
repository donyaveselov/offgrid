import { create } from 'zustand'
import type { EngineStatus, ModelFit, ModelView } from '@shared/types'
import { call, reason } from '../lib/bridge'
import { useSettings } from './settings'
import { useUi } from './ui'

interface ModelsState {
  models: ModelView[]
  fits: Record<string, ModelFit>
  status: EngineStatus
  loaded: boolean
  loadError: string | null
  hydrate: () => Promise<void>
  assess: () => Promise<void>
  apply: (model: ModelView) => void
  setStatus: (status: EngineStatus) => void
  download: (id: string) => Promise<void>
  pause: (id: string) => Promise<void>
  remove: (id: string) => Promise<void>
  use: (id: string) => Promise<void>
  unload: () => Promise<void>
}

async function attempt(work: () => Promise<unknown>): Promise<void> {
  try {
    await work()
  } catch (error) {
    useUi.getState().notify(reason(error))
  }
}

/** Only the newest assessment may write its results. */
let assessSeq = 0
let assessedContext: number | null = null

export const useModels = create<ModelsState>((set, get) => ({
  models: [],
  fits: {},
  status: { phase: 'idle' },
  loaded: false,
  loadError: null,
  hydrate: async () => {
    set({ loadError: null })
    try {
      const [models, status] = await Promise.all([call('models:list'), call('engine:status')])
      set({ models, status, loaded: true })
    } catch (error) {
      set({ loaded: true, loadError: reason(error) })
    }
  },
  assess: async () => {
    const seq = ++assessSeq
    const { contextSize } = useSettings.getState().settings
    // Estimates for another context size are wrong now, not just old.
    if (assessedContext !== contextSize) set({ fits: {} })
    assessedContext = contextSize
    for (const { id } of get().models) {
      if (seq !== assessSeq) return
      await attempt(async () => {
        const fit = await call('models:fit', id, contextSize)
        if (seq === assessSeq) set({ fits: { ...get().fits, [id]: fit } })
      })
    }
  },
  apply: (model) => {
    const previous = get().models.find((m) => m.id === model.id)
    set({ models: get().models.map((m) => (m.id === model.id ? model : m)) })
    const finished = previous && (previous.state === 'downloading' || previous.state === 'verifying') && model.state === 'ready'
    // The first model someone downloads should be usable without another step.
    if (finished && get().status.phase === 'idle' && !useUi.getState().testing) void get().use(model.id)
  },
  setStatus: (status) => set({ status }),
  download: (id) => attempt(() => call('models:download', id)),
  pause: (id) => attempt(() => call('models:pause', id)),
  remove: (id) => attempt(() => call('models:remove', id)),
  use: (id) =>
    attempt(async () => {
      const { settings, update } = useSettings.getState()
      // Only remembered for the next start, so failing to must not stop the load.
      await update({ lastModelId: id }).catch((error: unknown) => useUi.getState().notify(reason(error)))
      await call('engine:load', id, settings.contextSize)
    }),
  unload: () => attempt(() => call('engine:unload'))
}))
