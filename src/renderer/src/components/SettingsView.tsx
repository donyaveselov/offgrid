import { useEffect, useState, type ReactNode } from 'react'
import { CONTEXT_SIZES, DEFAULT_SETTINGS, MAX_SYSTEM_PROMPT, PROMPT_CACHE_LIMIT, type Settings, type SystemInfo, type Theme } from '@shared/types'
import { call, reason } from '../lib/bridge'
import { bytes } from '../lib/format'
import { useModels } from '../stores/models'
import { useSettings } from '../stores/settings'
import { useUi } from '../stores/ui'

function Field({ label, hint, children, id }: { label: string; hint: string; children: ReactNode; id: string }) {
  return (
    <div className="field">
      <div><label htmlFor={id}>{label}</label><p id={`${id}-hint`}>{hint}</p></div>
      {children}
    </div>
  )
}

export function SettingsView() {
  const settings = useSettings((s) => s.settings)
  const update = useSettings((s) => s.update)
  const status = useModels((s) => s.status)
  const [info, setInfo] = useState<SystemInfo | null>(null)
  const [cacheBytes, setCacheBytes] = useState(0)
  const [clearing, setClearing] = useState(false)
  const measure = () => call('system:promptCache').then(setCacheBytes).catch(() => {})
  useEffect(() => {
    void call('system:info').then(setInfo).catch(() => {})
    void measure()
  }, [])

  const clearCache = async () => {
    setClearing(true)
    await call('system:clearPromptCache').catch((error: unknown) => useUi.getState().notify(reason(error)))
    await measure()
    setClearing(false)
  }

  const set = (patch: Partial<Settings>) => void update(patch).catch((error: unknown) => useUi.getState().notify(reason(error)))
  const needsReload = status.phase === 'ready' && status.contextSize !== settings.contextSize

  return (
    <div className="page">
      <header><h1>Settings</h1></header>

      <section className="group">
        <h2>Answers</h2>
        <Field id="prompt" label="Instructions" hint="Sent at the start of every chat.">
          <textarea id="prompt" aria-describedby="prompt-hint" rows={4} maxLength={MAX_SYSTEM_PROMPT} value={settings.systemPrompt}
            onChange={(e) => set({ systemPrompt: e.target.value })} />
        </Field>
        <Field id="thinking" label="Think before answering" hint="Slower and often more accurate. Works with Qwen3 models.">
          <input id="thinking" type="checkbox" className="switch" role="switch" aria-describedby="thinking-hint" checked={settings.thinking}
            onChange={(e) => set({ thinking: e.target.checked })} />
        </Field>
        <Field id="temp" label="Temperature" hint="Low values stay focused, high values vary more.">
          <span className="range">
            <input id="temp" type="range" min={0} max={1.5} step={0.1} aria-describedby="temp-hint" value={settings.temperature}
              onChange={(e) => set({ temperature: Number(e.target.value) })} />
            <output>{settings.temperature.toFixed(1)}</output>
          </span>
        </Field>
        <Field id="max" label="Longest answer" hint="In tokens. One token is about three quarters of an English word.">
          <select id="max" aria-describedby="max-hint" value={settings.maxTokens} onChange={(e) => set({ maxTokens: Number(e.target.value) })}>
            {[512, 1024, 2048, 4096, 8192].map((n) => <option key={n} value={n}>{n.toLocaleString('en-US')}</option>)}
          </select>
        </Field>
      </section>

      <section className="group">
        <h2>Memory</h2>
        <Field id="ctx" label="Context window" hint="How much of a chat the model can see. Larger windows use more memory.">
          <select id="ctx" aria-describedby="ctx-hint" value={settings.contextSize} onChange={(e) => set({ contextSize: Number(e.target.value) })}>
            {CONTEXT_SIZES.map((n) => <option key={n} value={n}>{n.toLocaleString('en-US')} tokens</option>)}
          </select>
        </Field>
        {needsReload && (
          <p className="notice">The loaded model still uses {status.contextSize.toLocaleString('en-US')} tokens.{' '}
            <button className="link" onClick={() => void useModels.getState().use(status.modelId)}>Reload it now</button>
          </p>
        )}
      </section>

      <section className="group">
        <h2>Appearance</h2>
        <Field id="theme" label="Theme" hint="Follows your system unless you choose one.">
          <select id="theme" aria-describedby="theme-hint" value={settings.theme} onChange={(e) => set({ theme: e.target.value as Theme })}>
            <option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option>
          </select>
        </Field>
      </section>

      {info && (
        <section className="group">
          <h2>This device</h2>
          <dl>
            <dt>Processor</dt><dd>{info.cpu}</dd>
            <dt>Memory</dt><dd>{bytes(info.totalMemory)}</dd>
            <dt>Models folder</dt><dd className="path">{info.modelsPath}</dd>
            <dt>Prompt cache</dt>
            <dd>
              {bytes(cacheBytes)}{' '}
              {cacheBytes > 0 && <button className="link" disabled={clearing} onClick={() => void clearCache()}>Clear</button>}
              <p className="quiet">Makes follow-ups start sooner. The oldest is cleared above {bytes(PROMPT_CACHE_LIMIT)}.</p>
            </dd>
            <dt>Version</dt><dd>{info.version}</dd>
          </dl>
        </section>
      )}
      <button className="link" onClick={() => set({ ...DEFAULT_SETTINGS, lastModelId: settings.lastModelId })}>Restore default settings</button>
    </div>
  )
}
