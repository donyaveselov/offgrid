import { Activity, Boxes, MoreHorizontal, Search, Settings, SquarePen } from 'lucide-react'
import { memo, useEffect, useMemo, useState } from 'react'
import type { ConversationSummary } from '@shared/types'
import { call, reason } from '../lib/bridge'
import { dayGroup } from '../lib/format'
import { useChat } from '../stores/chat'
import { useModels } from '../stores/models'
import { useUi } from '../stores/ui'
import { Lamp } from './Lamp'
import { Menu } from './Menu'

export function Sidebar() {
  const summaries = useChat((s) => s.summaries)
  const activeId = useChat((s) => s.active?.id)
  const liveId = useChat((s) => s.live?.conversationId)
  const newChat = useChat((s) => s.newChat)
  const view = useUi((s) => s.view)
  const show = useUi((s) => s.show)
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<Set<string> | null>(null)

  useEffect(() => {
    if (!query.trim()) {
      setHits(null)
      return
    }
    let stale = false
    const timer = setTimeout(() => {
      void call('conversations:search', query).then((ids) => { if (!stale) setHits(new Set(ids)) }).catch(() => {})
    }, 150)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [query])

  const groups = useMemo(() => {
    const result = new Map<string, ConversationSummary[]>()
    for (const summary of summaries) {
      if (hits && !hits.has(summary.id)) continue
      const group = dayGroup(summary.updatedAt)
      result.set(group, [...(result.get(group) ?? []), summary])
    }
    return [...result]
  }, [summaries, hits])

  return (
    <aside className="sidebar">
      <div className="drag-strip" />
      <button className="new-chat" onClick={newChat}><SquarePen size={16} />New chat</button>
      <label className="search">
        <Search size={14} aria-hidden="true" />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search chats" aria-label="Search chats" />
      </label>
      <nav className="chats" aria-label="Chats">
        {groups.map(([name, items]) => (
          <section key={name}>
            <h2>{name}</h2>
            {items.map((item) => (
              <ChatRow key={item.id} item={item} active={view === 'chat' && item.id === activeId} writing={item.id === liveId} />
            ))}
          </section>
        ))}
        {hits && groups.length === 0 && <p className="quiet">No chats mention “{query.trim()}”.</p>}
      </nav>
      <div className="sidebar-foot">
        <button className="nav-item" aria-current={view === 'models' ? 'page' : undefined} onClick={() => show('models')}>
          <Boxes size={16} />Models
        </button>
        <button className="nav-item" aria-current={view === 'settings' ? 'page' : undefined} onClick={() => show('settings')}>
          <Settings size={16} />Settings
        </button>
        {window.offgrid.devMode && (
          <button className="nav-item" aria-current={view === 'diagnostics' ? 'page' : undefined} onClick={() => show('diagnostics')}>
            <Activity size={16} />Diagnostics
          </button>
        )}
        <EngineLine />
      </div>
    </aside>
  )
}

function EngineLine() {
  const status = useModels((s) => s.status)
  const name = useModels((s) => (status.phase === 'idle' ? '' : s.models.find((m) => m.id === status.modelId)?.name ?? ''))
  const text = {
    idle: 'No model in memory',
    loading: `Loading ${name}`,
    ready: `${name} on this device`,
    error: `${name} did not load`
  }[status.phase]
  return <p className="engine-line"><Lamp phase={status.phase} />{text}</p>
}

const ChatRow = memo(function ChatRow({ item, active, writing }: { item: ConversationSummary; active: boolean; writing: boolean }) {
  const [editing, setEditing] = useState(false)
  const { open, rename, remove } = useChat.getState()
  const notify = useUi.getState().notify
  const guard = (work: Promise<unknown>) => void work.catch((error: unknown) => notify(reason(error)))

  if (editing) {
    return (
      <input
        className="rename" autoFocus defaultValue={item.title} aria-label="Chat name" maxLength={120}
        onFocus={(e) => e.target.select()}
        onBlur={(e) => {
          setEditing(false)
          guard(rename(item.id, e.target.value))
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') {
            e.currentTarget.value = item.title
            e.currentTarget.blur()
          }
        }}
      />
    )
  }
  return (
    <div className="chat-row" data-active={active || undefined}>
      <button className="chat-open" aria-current={active ? 'page' : undefined} onClick={() => guard(open(item.id))} title={item.title}>
        {writing && <span className="writing" aria-label="Writing" />}
        <span className="ellipsis">{item.title}</span>
      </button>
      <Menu
        label={`Options for ${item.title}`}
        trigger={<MoreHorizontal size={16} />}
        items={[
          { label: 'Rename', run: () => setEditing(true) },
          { label: 'Export as Markdown', run: () => guard(call('conversations:export', item.id)) },
          { label: 'Delete', danger: true, confirm: 'Delete this chat for good?', run: () => guard(remove(item.id)) }
        ]}
      />
    </div>
  )
})
