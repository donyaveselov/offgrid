import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/types'
import { SettingsView } from '../src/renderer/src/components/SettingsView'
import { useSettings } from '../src/renderer/src/stores/settings'

it('keeps instructions when the view closes with the cursor still in the field', async () => {
  const call = vi.fn(async (name: string): Promise<unknown> => {
    if (name === 'system:info') throw new Error('not needed')
    return undefined
  })
  window.offgrid = { call: call as never, on: () => () => {}, platform: 'darwin', devMode: false }
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS, systemPrompt: '' } })
  const view = render(<SettingsView />)
  const field = screen.getByLabelText('Instructions')
  await userEvent.type(field, 'Be brief')
  expect(field).toHaveFocus()
  view.unmount()
  expect(call).toHaveBeenLastCalledWith('settings:set', { systemPrompt: 'Be brief' })
})

describe('settings store', () => {
  const bridge = (call: unknown) => { window.offgrid = { call: call as never, on: () => () => {}, platform: 'darwin', devMode: false } }
  it('takes over the validated version', async () => {
    useSettings.setState({ settings: DEFAULT_SETTINGS })
    bridge(async () => ({ ...DEFAULT_SETTINGS, systemPrompt: 'short' }))
    await useSettings.getState().update({ systemPrompt: 'too long' })
    expect(useSettings.getState().settings.systemPrompt).toBe('short')
  })
  it('undoes a change that could not be saved', async () => {
    useSettings.setState({ settings: DEFAULT_SETTINGS })
    bridge(async () => { throw new Error('disk') })
    await expect(useSettings.getState().update({ theme: 'dark' })).rejects.toThrow('disk')
    expect(useSettings.getState().settings.theme).toBe('system')
  })
  it('a slow answer does not replace newer typing', async () => {
    useSettings.setState({ settings: DEFAULT_SETTINGS })
    const answers: (() => void)[] = []
    bridge((_: string, patch: object) => new Promise((resolve) => { answers.push(() => resolve({ ...DEFAULT_SETTINGS, ...patch })) }))
    const first = useSettings.getState().update({ systemPrompt: 'a' })
    const second = useSettings.getState().update({ systemPrompt: 'ab' })
    answers[0]!()
    await first
    expect(useSettings.getState().settings.systemPrompt).toBe('ab')
    answers[1]!()
    await second
    expect(useSettings.getState().settings.systemPrompt).toBe('ab')
  })
})
