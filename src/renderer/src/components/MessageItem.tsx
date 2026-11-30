import { ChevronRight, FileText, RotateCcw } from 'lucide-react'
import { memo, useState } from 'react'
import type { Message } from '@shared/types'
import { useChat } from '../stores/chat'
import { useModels } from '../stores/models'
import { CopyButton, Markdown } from './Markdown'

interface Props {
  message: Message
  live?: boolean
  last?: boolean
}

export const MessageItem = memo(function MessageItem({ message, live = false, last = false }: Props) {
  if (message.role === 'user') {
    return (
      <article className="message user" aria-label="You">
        {message.attachments?.map((file, index) => <span className="file-chip" key={index}><FileText size={14} />{file.name}</span>)}
        {message.content && <div className="bubble">{message.content}</div>}
        {/* Stopped before the answer began. */}
        {last && <footer><TryAgain /></footer>}
      </article>
    )
  }
  const waiting = live && !message.content && !message.thinking
  return (
    <article className="message assistant" aria-label="Assistant" aria-busy={live}>
      {message.thinking?.trim() && <Thinking text={message.thinking} active={live && !message.content} />}
      {waiting ? <p className="waiting"><span className="writing" />Reading your message</p> : <Markdown source={message.content} />}
      {message.error && <p className="notice error">{message.error}</p>}
      {message.ended === 'length' && <p className="notice">The answer reached the length limit. Raise it in Settings to get longer answers.</p>}
      {!live && <Footer message={message} last={last} />}
    </article>
  )
})

function Thinking({ text, active }: { text: string; active: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="thinking">
      <button aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight size={14} />{active ? 'Thinking' : 'Thought it through'}
        {active && <span className="writing" />}
      </button>
      {open && <div className="thinking-text">{text.trim()}</div>}
    </div>
  )
}

function TryAgain() {
  const ready = useModels((s) => s.status.phase === 'ready')
  return <button className="icon-button" disabled={!ready} onClick={() => void useChat.getState().regenerate()}><RotateCcw size={14} />Try again</button>
}

function Footer({ message, last }: { message: Message; last: boolean }) {
  const modelName = useModels((s) => s.models.find((m) => m.id === message.modelId)?.name)
  const { stats } = message
  const facts = [
    modelName,
    stats?.tokensPerSecond ? `${stats.tokensPerSecond.toFixed(0)} tokens/s` : null,
    stats?.timeToFirstToken && stats.timeToFirstToken >= 100 ? `${(stats.timeToFirstToken / 1000).toFixed(1)} s to start` : null,
    stats?.device ? `on ${stats.device.toUpperCase()}` : null,
    message.ended === 'stopped' ? 'stopped' : null
  ].filter(Boolean)
  return (
    <footer>
      {message.content && <CopyButton text={message.content} />}
      {last && <TryAgain />}
      <span className="facts">{facts.join('  ·  ')}</span>
    </footer>
  )
}
