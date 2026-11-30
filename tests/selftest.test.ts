import { describe, expect, it, vi } from 'vitest'
import type { ChatDelta, ChatDone, ChatRequest } from '@shared/types'
import { redact } from '../src/main/diagnostics'
import { CHECKS, report, runChecks, type CheckResult } from '../src/renderer/src/lib/selftest'

interface Broken {
  fails?: string
  answer?: string
  silent?: boolean
  offline?: boolean
  restarts?: boolean
}

/** A healthy app, with one thing broken at a time. */
function app({ fails, answer, silent, offline, restarts }: Broken = {}) {
  const listeners = new Map<string, Set<(payload: never) => void>>()
  const send = (name: string, payload: unknown) => listeners.get(name)?.forEach((l) => l(payload as never))
  const chats = new Map<string, unknown>()
  const caches = new Set<string>()
  const running = new Set<string>()
  let phase = 'idle'
  const spare = { id: 'SPARE', name: 'Spare', state: 'absent', sizeBytes: 1e9, downloadedBytes: 0 }
  const removed: string[] = []
  const done = (d: Partial<ChatDone> & { runId: string }) => {
    if (!running.delete(d.runId)) return
    send('chat:done', { droppedTurns: 0, stats: { tokensPerSecond: 50, timeToFirstToken: 20, device: 'gpu' }, ...d })
  }
  const call = vi.fn(async (name: string, ...args: unknown[]): Promise<unknown> => {
    if (name === fails) throw new Error(`Error invoking remote method '${name}': Error: boom`)
    switch (name) {
      case 'diagnostics:info': return { os: 'Windows', arch: 'x64', translated: false, cpu: 'CPU', cores: 8, totalMemory: 16e9, freeMemory: 8e9, freeDisk: 90e9, dataFolder: '~', gpus: [{ name: 'GPU', vulkan: true }], gpuError: null }
      case 'diagnostics:hasPromptCache': return caches.has(args[0] as string)
      case 'conversations:save': return void chats.set((args[0] as { id: string }).id, args[0])
      case 'conversations:get': return chats.get(args[0] as string) ?? null
      case 'conversations:search': return [...chats.keys()]
      case 'conversations:delete': chats.delete(args[0] as string); return void caches.delete(args[0] as string)
      case 'models:list': return [{ id: 'QWEN3_600M_INST_Q4', state: 'ready', sizeBytes: 382e6, downloadedBytes: 382e6 }, { ...spare }]
      case 'models:download': {
        if (offline) return void (spare.state = 'downloading')
        spare.downloadedBytes = restarts && spare.downloadedBytes ? 1e6 : spare.downloadedBytes + 20e6
        return void (spare.state = 'downloading')
      }
      case 'models:pause': return void (spare.state = 'paused')
      case 'models:remove': removed.push(args[0] as string); return void Object.assign(spare, { state: 'absent', downloadedBytes: 0 })
      case 'models:fit': return { verdict: 'fits', usedBytes: 1e9, freeBytes: 8e9 }
      case 'engine:load': return void (phase = 'ready')
      case 'engine:unload': return void (phase = 'idle')
      case 'engine:status': return { phase }
      case 'chat:stop': return done({ runId: args[0] as string, ended: 'stopped' })
      case 'chat:start': {
        const request = args[0] as ChatRequest
        if (running.size) throw new Error('Another answer is still being written.')
        running.add(request.runId)
        caches.add(request.conversationId)
        if (silent) return
        const text = answer ?? 'teal, небо синее. This is a long enough answer to be useful here, in several pieces.'
        setTimeout(() => {
          for (const content of [text.slice(0, 5), text.slice(5)]) send('chat:delta', { runId: request.runId, content, thinking: request.thinking ? 'hm' : '' } satisfies ChatDelta)
          setTimeout(() => done({ runId: request.runId }))
        })
      }
    }
  })
  const on = (name: string, listener: (payload: never) => void) => {
    listeners.set(name, (listeners.get(name) ?? new Set()).add(listener))
    return () => listeners.get(name)!.delete(listener)
  }
  return { call, on, running, caches, listeners, spare, removed }
}

async function run(fake: ReturnType<typeof app>, signal = new AbortController().signal, checks = CHECKS) {
  // The page under test has no Node, unlike the test runner.
  const list = checks.map((c) => (c.id === 'sandbox' ? { ...c, run: async () => 'ok' } : c))
  const results = await runChecks({ bridge: fake as never, signal, preview: () => {} }, () => {}, list)
  return Object.fromEntries(results.map((r) => [r.id, r])) as Record<string, CheckResult>
}

describe('diagnostics', () => {
  it('find nothing wrong with a healthy app and leave nothing behind', async () => {
    const fake = app()
    const results = await run(fake)
    expect(Object.values(results).filter((r) => r.status === 'fail' || r.status === 'warn')).toEqual([])
    expect(fake.caches.size).toBe(0)
    expect([...fake.listeners.values()].every((set) => set.size === 0)).toBe(true)
  })
  it.each([
    ['diagnostics:storage', 'storage'], ['conversations:save', 'chats'], ['models:list', 'engine'], ['engine:load', 'load'], ['chat:start', 'answer']
  ])('a broken %s fails the %s check with the reason', async (fails, id) => {
    expect((await run(app({ fails })))[id]).toMatchObject({ status: 'fail', detail: 'boom' })
  })
  it('test pause on a spare model and leave nothing of it', async () => {
    const fake = app()
    expect((await run(fake))['pause']).toMatchObject({ status: 'pass', detail: expect.stringContaining('Spare') })
    expect(fake.removed).toEqual(['SPARE'])
    expect(fake.spare).toMatchObject({ state: 'absent', downloadedBytes: 0 })
  })
  it('never borrow a paused download', async () => {
    const fake = app()
    fake.spare.state = 'paused'
    expect((await run(fake))['pause']!.status).toBe('skip')
    expect(fake.removed).toEqual([])
  })
  it('notice a download that starts over, and still clean up', async () => {
    const fake = app({ restarts: true })
    expect((await run(fake))['pause']).toMatchObject({ status: 'fail', detail: expect.stringContaining('started over') })
    expect(fake.removed).toEqual(['SPARE'])
  })
  it('clean up a borrowed download when stopped', async () => {
    const fake = app({ offline: true })
    const controller = new AbortController()
    const running = run(fake, controller.signal)
    await vi.waitFor(() => expect(fake.spare.state).toBe('downloading'))
    controller.abort()
    expect((await running)['pause']!.status).toBe('skip')
    expect(fake.removed).toEqual(['SPARE'])
  })
  it('skip what depends on a failure instead of failing it too', async () => {
    const results = await run(app({ fails: 'engine:load' }))
    expect(results['answer']).toMatchObject({ status: 'skip', detail: 'Needs “The model loads into memory”.' })
    expect(results['chats']!.status).toBe('pass')
  })
  it('notice broken characters, leaked thinking and a forgotten fact', async () => {
    expect((await run(app({ answer: 'небо \uFFFD синее, and then some more text' })))['unicode']!.status).toBe('fail')
    expect((await run(app({ answer: '<think>hm</think> yes, 17 is a prime number' })))['thinking']!.status).toBe('fail')
    expect((await run(app({ answer: 'I am not sure about any of this, sorry' })))['memory']!.status).toBe('warn')
  })
  it('a hanging answer times out and does not block the next check', async () => {
    const fake = app({ silent: true })
    const ids = ['engine', 'download', 'load', 'answer', 'memory']
    const checks = CHECKS.filter((c) => ids.includes(c.id)).map((c) => ({ ...c, timeoutMs: c.needs?.includes('load') ? 50 : c.timeoutMs }))
    const results = await run(fake, undefined, checks)
    expect(results['answer']!.detail).toMatch(/No result/)
    expect(results['memory']!.detail).toMatch(/No result/)
    expect(fake.running.size).toBe(0)
  })
  it('stop at once when asked', async () => {
    const fake = app({ silent: true })
    const controller = new AbortController()
    const running = run(fake, controller.signal)
    await vi.waitFor(() => expect(fake.running.size).toBe(1))
    controller.abort()
    const results = await running
    expect(results['privacy']!.status).toBe('skip')
    expect(Object.values(results).some((r) => r.status === 'fail')).toBe(false)
    expect(fake.running.size).toBe(0)
  })
})

it('the report keeps failures and hides the account name', () => {
  const text = report([{ id: 'x', title: 'Engine', status: 'fail', detail: 'boom', ms: 1200 }], [{ label: 'Hand', done: true }], null, '1', ['a line'])
  expect(text).toContain('[FAIL] Engine (1.2 s)\n       boom')
  expect(text).toContain('[x] Hand')
  expect(redact('C:\\Users\\Ann\\x C:/Users/Ann/y C:\\\\Users\\\\Ann\\\\z', 'C:\\Users\\Ann')).toBe('~\\x ~/y ~\\\\z')
})
