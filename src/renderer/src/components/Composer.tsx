import { ArrowUp, FileText, Paperclip, Square, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Attachment } from '@shared/types'
import { MAX_ATTACHMENT_CHARS } from '../lib/prompt'
import { useChat } from '../stores/chat'
import { EMPTY_DRAFT, NEW_CHAT, useDrafts } from '../stores/drafts'
import { useModels } from '../stores/models'
import { useUi } from '../stores/ui'

const ACCEPT = '.txt,.md,.csv,.json,.yaml,.yml,.xml,.html,.css,.js,.jsx,.ts,.tsx,.vue,.py,.rb,.go,.rs,.java,.kt,.swift,.c,.h,.cpp,.cs,.sql,.sh,.toml,.ini,.log'

async function readFiles(files: Iterable<File>): Promise<Attachment[]> {
  const notify = useUi.getState().notify
  const result: Attachment[] = []
  for (const file of files) {
    if (file.size > MAX_ATTACHMENT_CHARS * 4) {
      notify(`${file.name} is too large. Attach up to about 60,000 characters of text.`)
      continue
    }
    let text: string
    try {
      text = await file.text()
    } catch {
      // Folders end up here too.
      notify(`${file.name} could not be read.`)
      continue
    }
    if (text.includes('\0')) notify(`${file.name} is not a text file.`)
    else if (text.length > MAX_ATTACHMENT_CHARS) notify(`${file.name} is too large. Attach up to about 60,000 characters of text.`)
    else result.push({ name: file.name, text })
  }
  return result
}

export function Composer() {
  const [dragging, setDragging] = useState(false)
  const area = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const busy = useChat((s) => s.live !== null)
  const activeId = useChat((s) => s.active?.id)
  const draftKey = activeId ?? NEW_CHAT
  const { text, files } = useDrafts((s) => s.drafts[draftKey] ?? EMPTY_DRAFT)
  const { setText, setFiles, clear } = useDrafts.getState()
  const ready = useModels((s) => s.status.phase === 'ready')

  useEffect(() => area.current?.focus(), [activeId])
  useEffect(() => {
    const el = area.current
    if (!el) return
    el.style.height = 'auto'
    const height = el.scrollHeight
    el.style.height = `${Math.min(height, 220)}px`
    el.style.overflowY = height > 220 ? 'auto' : 'hidden'
  }, [text, draftKey])

  const add = async (list: Iterable<File>) => {
    const added = await readFiles(list)
    if (added.length > 0) setFiles(draftKey, (current) => [...current, ...added])
  }

  const submit = async () => {
    const sent = await useChat.getState().send(text, files)
    if (sent) clear(draftKey)
  }

  const testing = useUi((s) => s.testing)
  const canSend = ready && !testing && !busy && (text.trim() !== '' || files.length > 0)
  return (
    <div
      className="composer" data-dragging={dragging || undefined}
      onDragOver={(e) => { e.preventDefault(); setDragging(true) }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDragging(false)
        void add([...e.dataTransfer.files])
      }}
    >
      {files.length > 0 && (
        <div className="composer-files">
          {files.map((file, index) => (
            <span className="file-chip" key={index}>
              <FileText size={14} />{file.name}
              <button aria-label={`Remove ${file.name}`} onClick={() => setFiles(draftKey, (current) => current.filter((_, i) => i !== index))}><X size={12} /></button>
            </span>
          ))}
        </div>
      )}
      <textarea
        ref={area} rows={1} value={text} aria-label="Message"
        placeholder={testing ? 'Diagnostics are running' : ready ? 'Ask anything. It stays on this device.' : 'Load a model to start'}
        onChange={(e) => setText(draftKey, e.target.value)}
        onPaste={(e) => {
          if (e.clipboardData.files.length === 0) return
          e.preventDefault()
          void add([...e.clipboardData.files])
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
          e.preventDefault()
          void submit()
        }}
      />
      <div className="composer-row">
        <button className="icon-button" onClick={() => picker.current?.click()}><Paperclip size={16} />Attach text</button>
        <input
          ref={picker} type="file" multiple hidden accept={ACCEPT}
          onChange={(e) => {
            void add([...(e.target.files ?? [])])
            e.target.value = ''
          }}
        />
        {busy ? (
          <button key="stop" className="send" aria-label="Stop" onClick={() => void useChat.getState().stop()}><Square size={14} fill="currentColor" /></button>
        ) : (
          <button key="send" className="send" aria-label="Send" disabled={!canSend} onClick={() => void submit()}><ArrowUp size={18} /></button>
        )}
      </div>
    </div>
  )
}
