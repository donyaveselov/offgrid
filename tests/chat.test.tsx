import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Conversation } from '@shared/types'
import { Composer } from '../src/renderer/src/components/Composer'
import { MessageItem } from '../src/renderer/src/components/MessageItem'
import { Markdown } from '../src/renderer/src/components/Markdown'
import { useChat } from '../src/renderer/src/stores/chat'
import { useDrafts } from '../src/renderer/src/stores/drafts'
import { useModels } from '../src/renderer/src/stores/models'
import { useUi } from '../src/renderer/src/stores/ui'

const saved = new Map<string, Conversation>()
const call = vi.fn(async (name: string, ...args: unknown[]): Promise<unknown> => {
  if (name === 'conversations:save') saved.set((args[0] as Conversation).id, structuredClone(args[0] as Conversation))
  if (name === 'conversations:get') return saved.get(args[0] as string) ?? null
  return undefined
})

beforeEach(() => {
  call.mockClear()
  saved.clear()
  useDrafts.setState({ drafts: {} })
  window.offgrid = { call: call as never, on: () => () => {}, platform: 'darwin', devMode: false }
  useChat.setState({ summaries: [], active: null, live: null, dropped: 0 })
  useModels.setState({ status: { phase: 'ready', modelId: 'M', contextSize: 4096 } })
})

const send = async (text = 'Hello') => {
  await useChat.getState().send(text, [])
  return useChat.getState().live!.runId
}
const started = (runId: string) => vi.waitFor(() => expect(call).toHaveBeenCalledWith('chat:start', expect.objectContaining({ runId })))
const done = (runId: string, extra = {}) => useChat.getState().onDone({ runId, droppedTurns: 0, ...extra })

describe('chat store', () => {
  it('streams into one answer and saves it', async () => {
    const runId = await send()
    useChat.getState().onDelta({ runId, content: 'Hi ', thinking: '' })
    useChat.getState().onDelta({ runId, content: 'there', thinking: 'hm' })
    await done(runId)
    const [chat] = [...saved.values()]
    expect(chat!.title).toBe('Hello')
    expect(chat!.messages.map((m) => m.content)).toEqual(['Hello', 'Hi there'])
    expect(chat!.messages[1]!.thinking).toBe('hm')
    expect(useChat.getState().live).toBeNull()
  })
  it('does not replace the message list while tokens arrive', async () => {
    const runId = await send()
    const before = useChat.getState().active!.messages
    useChat.getState().onDelta({ runId, content: 'x', thinking: '' })
    expect(useChat.getState().active!.messages).toBe(before)
  })
  it('saves the answer to its own chat after another one is opened', async () => {
    const runId = await send('First')
    const id = useChat.getState().active!.id
    useChat.getState().newChat()
    useChat.getState().onDelta({ runId, content: 'Answer', thinking: '' })
    await done(runId)
    expect(saved.get(id)!.messages[1]!.content).toBe('Answer')
    expect(useChat.getState().active).toBeNull()
  })
  it('ignores tokens from a run that is over', async () => {
    const runId = await send()
    await done(runId)
    useChat.getState().onDelta({ runId, content: 'late', thinking: '' })
    expect(useChat.getState().live).toBeNull()
  })
  it('sends nothing without a model or while an answer is running', async () => {
    useModels.setState({ status: { phase: 'idle' } })
    expect(await useChat.getState().send('x', [])).toBe(false)
    useModels.setState({ status: { phase: 'ready', modelId: 'M', contextSize: 4096 } })
    await send()
    expect(await useChat.getState().send('again', [])).toBe(false)
  })
  it('refuses a message that cannot fit and leaves the chat alone', async () => {
    expect(await useChat.getState().send('Sum up', [{ name: 'a.txt', text: 'word '.repeat(10_000) }])).toBe(false)
    expect(useChat.getState().active).toBeNull()
    expect(useUi.getState().toast).toMatch(/too long/)
  })
  it('saves a young answer when the app closes', async () => {
    const runId = await send()
    useChat.getState().onDelta({ runId, content: 'Half an ans', thinking: '' })
    useChat.getState().saveLive()
    const [chat] = [...saved.values()]
    expect(chat!.messages[1]).toMatchObject({ content: 'Half an ans', ended: 'stopped' })
  })
  it('shows why a run could not start', async () => {
    call.mockImplementationOnce(async () => undefined)
    call.mockImplementationOnce(async () => { throw new Error("Error invoking remote method 'chat:start': Error: Load a model first.") })
    await useChat.getState().send('x', [])
    await vi.waitFor(() => expect(useChat.getState().live).toBeNull())
    expect(useChat.getState().active!.messages[1]).toMatchObject({ ended: 'error', error: 'Load a model first.' })
  })
  it('try again replaces the last answer', async () => {
    await done(await send())
    await useChat.getState().regenerate()
    expect(useChat.getState().active!.messages).toHaveLength(1)
    expect(useChat.getState().live).not.toBeNull()
  })
  it('a deleted chat does not come back when its answer ends', async () => {
    const runId = await send()
    const id = useChat.getState().active!.id
    await useChat.getState().remove(id)
    saved.clear()
    await done(runId)
    expect(saved.size).toBe(0)
  })

  const answered = async () => {
    const runId = await send()
    useChat.getState().onDelta({ runId, content: 'Good answer', thinking: '' })
    await done(runId)
    const id = useChat.getState().active!.id
    await useChat.getState().regenerate()
    const next = useChat.getState().live!.runId
    await started(next)
    return { id, runId: next }
  }
  const contents = (id: string) => saved.get(id)!.messages.map((m) => m.content)

  it('try again keeps the old answer on disk until there is a new one', async () => {
    const { id, runId } = await answered()
    expect(contents(id)).toEqual(['Hello', 'Good answer'])
    useChat.getState().onDelta({ runId, content: 'Better', thinking: '' })
    await done(runId)
    expect(contents(id)).toEqual(['Hello', 'Better'])
  })
  it('try again brings the old answer back when stopped early or failed', async () => {
    for (const end of [{ ended: 'stopped' }, { ended: 'error', error: 'boom' }]) {
      const { id, runId } = await answered()
      await done(runId, end)
      expect(contents(id)).toEqual(['Hello', 'Good answer'])
      expect(useChat.getState().active!.messages.map((m) => m.content)).toEqual(['Hello', 'Good answer'])
      useChat.setState({ active: null })
    }
    expect(useUi.getState().toast).toBe('boom')
  })
  it('renaming during try again does not lose the old answer', async () => {
    const { id, runId } = await answered()
    await useChat.getState().rename(id, 'New name')
    expect(contents(id)).toEqual(['Hello', 'Good answer'])
    await done(runId, { ended: 'stopped' })
    expect(saved.get(id)).toMatchObject({ title: 'New name' })
    expect(contents(id)).toEqual(['Hello', 'Good answer'])
  })
  it('a message stopped before its answer can be tried again', async () => {
    const runId = await send()
    await started(runId)
    await done(runId, { ended: 'stopped' })
    const [message] = useChat.getState().active!.messages
    render(<MessageItem message={message!} last />)
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    const next = useChat.getState().live!.runId
    useChat.getState().onDelta({ runId: next, content: 'Hi', thinking: '' })
    await done(next)
    expect(useChat.getState().active!.messages.map((m) => m.content)).toEqual(['Hello', 'Hi'])
  })
  it('renaming does not lose a message sent while the chat was being read', async () => {
    const chat: Conversation = { id: 'c', title: 'Old', createdAt: 1, updatedAt: 1, messages: [] }
    let read!: (value: Conversation) => void
    call.mockImplementationOnce(() => new Promise((resolve) => { read = resolve as never }))
    const renaming = useChat.getState().rename('c', 'New')
    useChat.setState({ active: chat })
    const runId = await send()
    read(chat)
    await renaming
    useChat.getState().onDelta({ runId, content: 'Hi', thinking: '' })
    await done(runId)
    expect(saved.get('c')).toMatchObject({ title: 'New' })
    expect(contents('c')).toEqual(['Hello', 'Hi'])
  })
  it.each(['stop', 'remove'] as const)('%s while the message is being saved never starts the answer', async (action) => {
    let release!: () => void
    call.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve(undefined) }))
    await send()
    if (action === 'stop') await useChat.getState().stop()
    else await useChat.getState().remove(useChat.getState().active!.id)
    release()
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(call.mock.calls.map(([name]) => name)).not.toContain('chat:start')
    expect(useChat.getState().live).toBeNull()
  })
})

describe('Composer', () => {
  const box = () => screen.getByRole('textbox', { name: 'Message' })
  it('keeps the draft across views, apart for each chat', async () => {
    const { unmount } = render(<Composer />)
    await userEvent.type(box(), 'unsent')
    unmount()
    render(<Composer />)
    expect(box()).toHaveValue('unsent')
    act(() => useChat.setState({ active: { id: 'c', title: 'c', createdAt: 1, updatedAt: 1, messages: [] } }))
    expect(box()).toHaveValue('')
    act(() => useChat.setState({ active: null }))
    expect(box()).toHaveValue('unsent')
  })
  it('attaches the readable files and names the one that is not', async () => {
    const { container } = render(<Composer />)
    const bad = new File([''], 'folder.txt')
    bad.text = () => Promise.reject(new Error('NotReadableError'))
    const good = new File(['hi'], 'notes.txt')
    good.text = async () => 'hi'
    await userEvent.upload(container.querySelector('input')!, [bad, good])
    expect(await screen.findByText('notes.txt')).toBeInTheDocument()
    expect(useUi.getState().toast).toBe('folder.txt could not be read.')
  })
  it('sends on Enter, adds a line on Shift+Enter, then clears', async () => {
    render(<Composer />)
    const box = screen.getByRole('textbox', { name: 'Message' })
    await userEvent.type(box, 'one{Shift>}{Enter}{/Shift}two{Enter}')
    expect(useChat.getState().active!.messages[0]!.content).toBe('one\ntwo')
    expect(box).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Stop' })).toBeEnabled()
  })
  it('keeps the draft when no model is loaded', async () => {
    useModels.setState({ status: { phase: 'idle' } })
    render(<Composer />)
    const box = screen.getByRole('textbox', { name: 'Message' })
    await userEvent.type(box, 'draft{Enter}')
    expect(box).toHaveValue('draft')
  })
})

describe('Markdown', () => {
  it('treats HTML from the model as text and loads no remote images', () => {
    const { container } = render(<Markdown source={'<img src=x onerror=alert(1)>\n\n![pixel](https://evil.example/p.png)\n\n[x](javascript:alert(1))'} />)
    expect(container.querySelector('img, script')).toBeNull()
    expect(container.innerHTML).not.toContain('javascript:')
  })
  it('escapes code before highlighting', () => {
    const { container } = render(<Markdown source={'```js\nconst a = "<b>"\n```'} />)
    expect(container.querySelector('.hljs-keyword')).toHaveTextContent('const')
    expect(container.querySelector('pre b')).toBeNull()
  })
  it('resolves link and footnote definitions from later blocks', () => {
    const { container } = render(<Markdown source={'See [the docs][1] and a note[^n].\n\n[1]: https://example.com/\n\n[^n]: The note'} />)
    expect(screen.getByRole('link', { name: 'the docs' })).toHaveAttribute('href', 'https://example.com/')
    expect(container).toHaveTextContent('The note')
  })
  it('keeps finished blocks mounted while text streams in', () => {
    const { container, rerender } = render(<Markdown source={'one\n\ntwo'} />)
    const first = container.querySelector('p')
    act(() => rerender(<Markdown source={'one\n\ntwo three\n\nfour'} />))
    expect(container.querySelector('p')).toBe(first)
  })
})
