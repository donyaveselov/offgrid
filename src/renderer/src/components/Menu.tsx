import { useEffect, useRef, useState, type ReactNode } from 'react'

export interface MenuItem {
  label: string
  run: () => void
  danger?: boolean
  /** Asks once more, in place, before running. */
  confirm?: string
}

export function Menu({ label, trigger, items, className }: { label: string; trigger: ReactNode; items: MenuItem[]; className?: string }) {
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null)
  const [confirming, setConfirming] = useState<MenuItem | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const open = place !== null

  const close = () => {
    setPlace(null)
    setConfirming(null)
  }

  useEffect(() => {
    if (!open) return
    root.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus()
    const outside = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) close() }
    window.addEventListener('pointerdown', outside)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('pointerdown', outside)
      window.removeEventListener('blur', close)
    }
  }, [open, confirming])

  const toggle = () => {
    if (open) return close()
    const rect = button.current!.getBoundingClientRect()
    // Fixed position, because the chat list scrolls and would clip it.
    const height = items.length * 34 + 12
    const top = rect.bottom + 4 + height > window.innerHeight ? rect.top - height - 4 : rect.bottom + 4
    setPlace({ top, left: Math.max(8, Math.min(rect.left, window.innerWidth - 228)) })
  }

  const move = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      close()
      button.current?.focus()
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const entries = [...(root.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])]
    const index = entries.indexOf(document.activeElement as HTMLElement)
    entries[(index + (e.key === 'ArrowDown' ? 1 : -1) + entries.length) % entries.length]?.focus()
  }

  const pick = (item: MenuItem) => {
    if (item.confirm && confirming !== item) return setConfirming(item)
    close()
    item.run()
  }

  return (
    <div className={`menu ${className ?? ''}`} ref={root} onKeyDown={move} data-open={open || undefined}>
      <button ref={button} className="menu-trigger" aria-haspopup="menu" aria-expanded={open} aria-label={label} onClick={toggle}>{trigger}</button>
      {place && (
        <div className="menu-panel" role="menu" aria-label={label} style={place}>
          {confirming ? (
            <>
              <p>{confirming.confirm}</p>
              <button role="menuitem" className="danger" onClick={() => pick(confirming)}>{confirming.label}</button>
              <button role="menuitem" onClick={close}>Keep</button>
            </>
          ) : (
            items.map((item) => (
              <button key={item.label} role="menuitem" className={item.danger ? 'danger' : ''} onClick={() => pick(item)}>{item.label}</button>
            ))
          )}
        </div>
      )}
    </div>
  )
}
