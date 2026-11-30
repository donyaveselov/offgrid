export function bytes(value: number): string {
  if (value >= 1e9) return `${(value / 1e9).toFixed(value >= 1e10 ? 0 : 1)} GB`
  if (value >= 1e6) return `${Math.round(value / 1e6)} MB`
  return `${Math.max(0, Math.round(value / 1e3))} KB`
}

export function duration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return ''
  if (seconds < 60) return `${Math.ceil(seconds)} s left`
  if (seconds < 3600) return `${Math.ceil(seconds / 60)} min left`
  return `${Math.floor(seconds / 3600)} h ${Math.ceil((seconds % 3600) / 60)} min left`
}

export function dayGroup(timestamp: number, now = Date.now()): string {
  const start = new Date(now)
  start.setHours(0, 0, 0, 0)
  if (timestamp >= start.getTime()) return 'Today'
  start.setDate(start.getDate() - 1)
  if (timestamp >= start.getTime()) return 'Yesterday'
  start.setDate(start.getDate() - 6)
  return timestamp >= start.getTime() ? 'This week' : 'Earlier'
}

export function titleFrom(text: string): string {
  const line = text.trim().split('\n')[0]?.replace(/\s+/g, ' ').trim() ?? ''
  if (!line) return 'New chat'
  return line.length > 48 ? `${line.slice(0, 47).trimEnd()}…` : line
}
