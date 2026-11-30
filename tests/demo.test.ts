import { describe, expect, it, vi } from 'vitest'
import { callNames } from '@shared/ipc'
import type { ChatDone, EngineStatus } from '@shared/types'
import { createDemoBridge } from '../src/renderer/demo/bridge'
import { READY_MODEL } from '../src/renderer/demo/data'

const request = { runId: 'r', conversationId: 'c', history: [], temperature: 0.7, maxTokens: 512, thinking: false }

describe('web preview bridge', () => {
  it('answers every call of the contract and rejects others', async () => {
    const call = createDemoBridge(() => {}).call as (name: string, ...args: unknown[]) => Promise<unknown>
    const args: Record<string, unknown[]> = {
      'engine:load': [READY_MODEL, 4096],
      'chat:start': [request],
      'conversations:save': [{ id: 'x', title: 'x', createdAt: 0, updatedAt: 0, messages: [] }],
      'settings:set': [{}]
    }
    for (const name of callNames) await call(name, ...(args[name] ?? ['x']))
    await expect(call('fs:read')).rejects.toThrow('Unknown call')
  })

  it('starts with a model in memory and chats to open', async () => {
    const bridge = createDemoBridge(() => {})
    expect(await bridge.call('engine:status')).toMatchObject({ phase: 'ready', modelId: READY_MODEL })
    expect((await bridge.call('models:list')).filter((m) => m.state === 'ready').map((m) => m.id)).toEqual([READY_MODEL])
    const [first] = await bridge.call('conversations:list')
    expect((await bridge.call('conversations:get', first!.id))?.messages.length).toBeGreaterThan(0)
  })

  it('shows the notice and ends the run instead of answering', async () => {
    const notice = vi.fn()
    const bridge = createDemoBridge(notice)
    const done = new Promise<ChatDone>((resolve) => bridge.on('chat:done', resolve))
    const deltas = vi.fn()
    bridge.on('chat:delta', deltas)
    await bridge.call('chat:start', request)
    expect(await done).toMatchObject({ runId: 'r', ended: 'error' })
    expect(deltas).not.toHaveBeenCalled()
    expect(notice).toHaveBeenCalledTimes(1)
  })

  it('shows the notice for a download and keeps the model list as it was', async () => {
    const notice = vi.fn()
    const bridge = createDemoBridge(notice)
    const before = await bridge.call('models:list')
    const absent = before.find((m) => m.state === 'absent')!
    await bridge.call('models:download', absent.id)
    expect(notice).toHaveBeenCalledTimes(1)
    expect(await bridge.call('models:list')).toEqual(before)
  })

  it('loads only the model it has', async () => {
    const bridge = createDemoBridge(() => {})
    const seen: EngineStatus[] = []
    bridge.on('engine:changed', (s) => seen.push(s))
    await bridge.call('engine:unload')
    await expect(bridge.call('engine:load', 'QWEN3_8B_INST_Q4_K_M', 4096)).rejects.toThrow()
    vi.useFakeTimers()
    await bridge.call('engine:load', READY_MODEL, 4096)
    vi.runAllTimers()
    vi.useRealTimers()
    expect(seen.map((s) => s.phase)).toEqual(['idle', 'loading', 'ready'])
  })
})
