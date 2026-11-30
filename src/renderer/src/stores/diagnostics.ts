import { create } from 'zustand'
import type { DiagnosticInfo } from '@shared/types'
import { call, on, reason } from '../lib/bridge'
import { blank, report, runChecks, TEST_MODEL, TEST_PREFIX, type CheckResult } from '../lib/selftest'
import { useChat } from './chat'
import { useModels } from './models'
import { useSettings } from './settings'
import { useUi } from './ui'

export const MANUAL = [
  'An answer appears in a normal chat and Stop works',
  'Copy on a code block pastes into another app',
  'A text file can be dropped onto the message box',
  'A link in an answer opens in the browser',
  'A chat exports to a Markdown file',
  'Light and dark theme both look right',
  'After quitting and reopening, chats and the model are still there',
  'With the internet off, the model still answers'
]

interface DiagnosticsState {
  results: CheckResult[]
  running: boolean
  finished: boolean
  preview: string
  manual: boolean[]
  run: () => Promise<void>
  cancel: () => void
  toggle: (index: number) => void
  text: () => Promise<string>
}

let controller: AbortController | null = null

export const useDiagnostics = create<DiagnosticsState>((set, get) => ({
  results: blank(),
  running: false,
  finished: false,
  preview: '',
  manual: MANUAL.map(() => false),

  run: async () => {
    if (get().running) return
    const notify = useUi.getState().notify
    if (useChat.getState().live) return notify('Wait for the current answer to finish, or stop it.')
    controller = new AbortController()
    const { signal } = controller
    const before = useModels.getState().status
    const wasDownloading = ['downloading', 'verifying'].includes(useModels.getState().models.find((m) => m.id === TEST_MODEL)?.state ?? '')
    set({ results: blank(), running: true, finished: false, preview: '' })
    useUi.setState({ testing: true })
    try {
      // Left behind if the app was closed during an earlier run.
      const leftovers = (await call('conversations:list')).filter((c) => c.id.startsWith(TEST_PREFIX))
      for (const { id } of leftovers) await call('conversations:delete', id)
      await runChecks(
        { bridge: { call, on }, signal, preview: (preview) => set({ preview }) },
        (result) => set({ results: get().results.map((r) => (r.id === result.id ? result : r)) })
      )
      // A download that was running before goes on; one the checks started does not.
      if (signal.aborted && !wasDownloading) await call('models:pause', TEST_MODEL)
      else if (wasDownloading && (await call('models:list')).some((m) => m.id === TEST_MODEL && m.state === 'paused')) await call('models:download', TEST_MODEL)
      // Give back whatever was in memory before, also when that was nothing.
      if (before.phase === 'ready') await call('engine:load', before.modelId, before.contextSize)
      else if (before.phase === 'loading') await call('engine:load', before.modelId, useSettings.getState().settings.contextSize)
      else if ((await call('engine:status')).phase !== 'idle') await call('engine:unload')
    } catch (error) {
      notify(reason(error))
    } finally {
      controller = null
      useUi.setState({ testing: false })
      set({ running: false, finished: true, preview: '' })
      void useModels.getState().hydrate()
      void useChat.getState().hydrate().catch(() => {})
    }
  },

  cancel: () => controller?.abort(),
  toggle: (index) => set({ manual: get().manual.map((done, i) => (i === index ? !done : done)) }),

  text: async () => {
    const info: DiagnosticInfo | null = await call('diagnostics:info').catch(() => null)
    const version = await call('system:info').then((i) => i.version, () => '')
    const log = await call('diagnostics:log').catch(() => [])
    return report(get().results, MANUAL.map((label, i) => ({ label, done: get().manual[i] ?? false })), info, version, log)
  }
}))
