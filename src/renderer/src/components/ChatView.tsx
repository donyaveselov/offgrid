import { ArrowDown, ChevronDown } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { bytes } from '../lib/format'
import { useChat } from '../stores/chat'
import { useModels } from '../stores/models'
import { useUi } from '../stores/ui'
import { Composer } from './Composer'
import { Lamp } from './Lamp'
import { Menu } from './Menu'
import { MessageItem } from './MessageItem'

export function ChatView() {
  const active = useChat((s) => s.active)
  return (
    <div className="chat">
      <header className="topbar">
        <ModelPicker />
        <h1 className="ellipsis">{active?.title ?? ''}</h1>
      </header>
      {active ? <Messages key={active.id} /> : <Welcome />}
      <div className="composer-dock">
        <Composer />
        <p className="quiet">Small models make mistakes. Check anything that matters.</p>
      </div>
    </div>
  )
}

function ModelPicker() {
  const models = useModels((s) => s.models)
  const status = useModels((s) => s.status)
  const current = status.phase === 'idle' ? null : models.find((m) => m.id === status.modelId)
  const { use, unload } = useModels.getState()
  const label = !current ? 'Choose a model' : status.phase === 'loading' ? `Loading ${current.name}` : current.name
  return (
    <Menu
      className="picker"
      label={`Model: ${label}`}
      trigger={<><Lamp phase={status.phase} />{label}<ChevronDown size={14} /></>}
      items={[
        ...models.filter((m) => m.state === 'ready' && m.id !== (status.phase === 'ready' ? current?.id : null))
          .map((m) => ({ label: `Use ${m.name}`, run: () => void use(m.id) })),
        ...(status.phase === 'ready' || status.phase === 'loading' ? [{ label: 'Free the memory', run: () => void unload() }] : []),
        { label: 'Get more models', run: () => useUi.getState().show('models') }
      ]}
    />
  )
}

function Messages() {
  const messages = useChat((s) => s.active!.messages)
  const activeId = useChat((s) => s.active!.id)
  const live = useChat((s) => (s.live?.conversationId === activeId ? s.live : null))
  const dropped = useChat((s) => s.dropped)
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const [away, setAway] = useState(false)

  useLayoutEffect(() => {
    const el = scroller.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [messages, live])

  // Sending should always bring the new message into view.
  const lastUser = messages.findLast((m) => m.role === 'user')?.id
  useLayoutEffect(() => {
    stick.current = true
    const el = scroller.current
    if (el) el.scrollTop = el.scrollHeight
  }, [lastUser])

  const toBottom = () => {
    const el = scroller.current
    if (!el) return
    stick.current = true
    el.scrollTop = el.scrollHeight
  }

  return (
    <div className="messages-wrap">
      <div
        className="messages" ref={scroller} tabIndex={0} aria-label="Conversation" role="region"
        onScroll={(e) => {
          const el = e.currentTarget
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
          setAway(!stick.current)
        }}
      >
        <div className="column">
          {dropped > 0 && <p className="notice">The last answer could not see the first {dropped} messages. They no longer fit the context window.</p>}
          {messages.map((message, index) => (
            <MessageItem key={message.id} message={message} last={!live && index === messages.length - 1} />
          ))}
          {live && <MessageItem key={live.message.id} message={live.message} live />}
        </div>
      </div>
      {away && <button className="to-bottom" aria-label="Scroll to the latest message" onClick={toBottom}><ArrowDown size={16} /></button>}
    </div>
  )
}

const STARTERS = [
  'Explain how a local language model works, in plain words',
  'Rewrite this to sound friendlier: ',
  'Write a Python function that removes duplicate lines from a file'
]

function Welcome() {
  const models = useModels((s) => s.models)
  const status = useModels((s) => s.status)
  const loaded = useModels((s) => s.loaded)
  const loadError = useModels((s) => s.loadError)
  const show = useUi((s) => s.show)
  const starter = models[0]
  const downloading = models.find((m) => m.state === 'downloading' || m.state === 'verifying')
  const ready = models.filter((m) => m.state === 'ready')

  if (!loaded) return <div className="welcome"><p className="quiet">Starting the local engine</p></div>
  if (loadError) {
    return (
      <div className="welcome">
        <h2>The local engine did not start</h2>
        <p>{loadError}</p>
        <button className="primary" onClick={() => void useModels.getState().hydrate()}>Try again</button>
      </div>
    )
  }
  if (status.phase === 'error') {
    return (
      <div className="welcome">
        <h2>The model did not load</h2>
        <p>{status.message}</p>
        <button className="primary" onClick={() => show('models')}>See models</button>
      </div>
    )
  }
  if (ready.length === 0) {
    return (
      <div className="welcome">
        <h2>A chat that never leaves this device</h2>
        <p>Download a model once. After that Offgrid works without the internet, and your chats stay in a folder on this computer.</p>
        {downloading ? (
          <button className="primary" onClick={() => show('models')}>
            Downloading {downloading.name}, {Math.floor((downloading.downloadedBytes / downloading.sizeBytes) * 100)}%
          </button>
        ) : starter && (
          <div className="row">
            <button className="primary" onClick={() => void useModels.getState().download(starter.id)}>
              Download {starter.name}, {bytes(starter.sizeBytes)}
            </button>
            <button className="secondary" onClick={() => show('models')}>See all models</button>
          </div>
        )}
      </div>
    )
  }
  return (
    <div className="welcome">
      <h2>What do you want to work on?</h2>
      {status.phase === 'ready' ? (
        <ul className="starters">
          {STARTERS.map((text) => (
            <li key={text}><button onClick={() => {
              const area = document.querySelector<HTMLTextAreaElement>('.composer textarea')
              if (!area) return
              // Goes through the input event so React sees the change.
              Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, text)
              area.dispatchEvent(new Event('input', { bubbles: true }))
              area.focus()
            }}>{text.trim().replace(/:$/, '')}</button></li>
          ))}
        </ul>
      ) : status.phase === 'loading' ? (
        <p className="quiet">Loading the model into memory</p>
      ) : (
        <button className="primary" onClick={() => void useModels.getState().use(ready[0]!.id)}>Load {ready[0]!.name}</button>
      )}
    </div>
  )
}
