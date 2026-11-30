import { call, reason } from '../lib/bridge'
import { summarize, type Status } from '../lib/selftest'
import { MANUAL, useDiagnostics } from '../stores/diagnostics'
import { useUi } from '../stores/ui'
import { Markdown } from './Markdown'

const LABEL: Record<Status, string> = { pending: 'Waiting', running: 'Running', pass: 'Passed', warn: 'Warning', fail: 'Failed', skip: 'Skipped' }

export function DiagnosticsView() {
  const results = useDiagnostics((s) => s.results)
  const running = useDiagnostics((s) => s.running)
  const finished = useDiagnostics((s) => s.finished)
  const preview = useDiagnostics((s) => s.preview)
  const manual = useDiagnostics((s) => s.manual)
  const { run, cancel, toggle, text } = useDiagnostics.getState()
  const notify = useUi.getState().notify
  const counts = summarize(results)
  const complete = results.filter((r) => r.status !== 'pending' && r.status !== 'running').length

  const share = async (work: (report: string) => Promise<string>) => {
    try {
      const message = await work(await text())
      if (message) notify(message)
    } catch (error) {
      notify(reason(error))
    }
  }

  return (
    <div className="page">
      <header>
        <h1>Diagnostics</h1>
        <p>Runs the real app on this computer: storage, the engine, a download, and answers from Qwen3 0.6B (382 MB, kept afterwards). If that model is already here, about 20 MB of another one is downloaded and removed. Your chats are not touched. Keep this window visible.</p>
      </header>
      <div className="diag-bar">
        {running
          ? <button className="secondary" onClick={cancel}>Stop the checks</button>
          : <button className="primary" onClick={() => void run()}>{finished ? 'Run again' : 'Run all checks'}</button>}
        {finished && (
          <>
            <button className="secondary" onClick={() => void share(async (r) => { await navigator.clipboard.writeText(r); return 'Report copied.' })}>Copy report</button>
            <button className="secondary" onClick={() => void share(async (r) => ((await call('diagnostics:save', r)) ? 'Report saved.' : ''))}>Save report</button>
          </>
        )}
      </div>
      <p className="diag-summary" role="status">
        {running && `${complete} of ${results.length} done`}
        {finished && !running && `${counts.pass} passed, ${counts.warn} warnings, ${counts.fail} failed, ${counts.skip} skipped`}
      </p>
      {preview && <div className="diag-preview" aria-hidden="true"><Markdown source={preview} /></div>}
      <ol className="checks">
        {results.map((r) => (
          <li key={r.id} data-check={r.id} data-status={r.status}>
            <span className="state">{LABEL[r.status]}</span>
            <span>{r.title}</span>
            <time>{r.ms > 0 ? `${(r.ms / 1000).toFixed(1)} s` : ''}</time>
            {r.detail && <span className="detail">{r.detail}</span>}
          </li>
        ))}
      </ol>
      <section className="group">
        <h2>Check by hand</h2>
        <ul className="manual">
          {MANUAL.map((label, i) => (
            <li key={label}><label><input type="checkbox" checked={manual[i] ?? false} onChange={() => toggle(i)} />{label}</label></li>
          ))}
        </ul>
      </section>
    </div>
  )
}
