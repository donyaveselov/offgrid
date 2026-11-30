import { expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type ModelFit, type ModelView } from '@shared/types'
import { useModels } from '../src/renderer/src/stores/models'
import { useSettings } from '../src/renderer/src/stores/settings'

it('a slow estimate for an earlier context size never replaces a newer one', async () => {
  const pending: { context: number; resolve: (fit: ModelFit) => void }[] = []
  const call = vi.fn((_: string, _id: string, context: number) => new Promise((resolve) => { pending.push({ context, resolve }) }))
  window.offgrid = { call: call as never, on: () => () => {}, platform: 'darwin', devMode: false }
  useModels.setState({ models: [{ id: 'a' }, { id: 'b' }] as ModelView[], fits: {} })
  const use = (contextSize: number) => useSettings.setState({ settings: { ...DEFAULT_SETTINGS, contextSize } })

  use(32768)
  const old = useModels.getState().assess()
  use(4096)
  const current = useModels.getState().assess()
  pending[1]!.resolve({ verdict: 'fits' })
  await vi.waitFor(() => expect(pending).toHaveLength(3))
  pending[2]!.resolve({ verdict: 'fits' })
  await current
  pending[0]!.resolve({ verdict: 'does-not-fit' })
  await old
  expect(useModels.getState().fits).toEqual({ a: { verdict: 'fits' }, b: { verdict: 'fits' } })
  expect(pending.map((p) => p.context)).toEqual([32768, 4096, 4096])
})
