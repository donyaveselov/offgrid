import { Download, Pause, Play, Trash2 } from 'lucide-react'
import { memo, useEffect, useState } from 'react'
import type { ModelFit, ModelView as Model } from '@shared/types'
import { call } from '../lib/bridge'
import { bytes, duration } from '../lib/format'
import { useModels } from '../stores/models'
import { useSettings } from '../stores/settings'
import { Lamp } from './Lamp'

export function ModelsView() {
  const models = useModels((s) => s.models)
  const loaded = useModels((s) => s.loaded)
  const loadError = useModels((s) => s.loadError)
  const contextSize = useSettings((s) => s.settings.contextSize)
  const phase = useModels((s) => s.status.phase)

  // Free memory changes when a model is loaded or freed, so check again then.
  useEffect(() => {
    if (loaded && phase !== 'loading') void useModels.getState().assess()
  }, [loaded, contextSize, phase])

  return (
    <div className="page">
      <header>
        <h1>Models</h1>
        <p>Each model is one download that stays on this computer. Bigger models write better and need more memory.</p>
      </header>
      {loadError && <p className="notice error">{loadError}</p>}
      {!loaded && <p className="quiet">Starting the local engine</p>}
      <ul className="models">{models.map((model) => <ModelRow key={model.id} model={model} />)}</ul>
      <button className="link" onClick={() => void call('system:openModels')}>Open the models folder</button>
    </div>
  )
}

function fitText(fit: ModelFit | undefined): { text: string; tone: string } {
  if (!fit) return { text: 'Checking memory', tone: '' }
  if (fit.verdict === 'fits') return { text: `Fits. Uses about ${bytes(fit.usedBytes ?? 0)} of memory`, tone: 'good' }
  if (fit.verdict === 'does-not-fit') {
    const free = fit.freeBytes === undefined ? '' : `, ${bytes(fit.freeBytes)} free now`
    return { text: `Tight. Needs about ${bytes(fit.usedBytes ?? 0)}${free}`, tone: 'bad' }
  }
  return { text: 'Memory need unknown', tone: '' }
}

const ModelRow = memo(function ModelRow({ model }: { model: Model }) {
  const fit = useModels((s) => s.fits[model.id])
  const status = useModels((s) => s.status)
  const { download, pause, remove, use, unload } = useModels.getState()
  const [confirming, setConfirming] = useState(false)
  const mine = status.phase !== 'idle' && status.modelId === model.id ? status : null
  const memory = fitText(fit)
  const progress = model.sizeBytes > 0 ? model.downloadedBytes / model.sizeBytes : 0
  const left = model.bytesPerSecond ? (model.sizeBytes - model.downloadedBytes) / model.bytesPerSecond : NaN
  const partial = model.state === 'downloading' || model.state === 'paused' || model.state === 'verifying'

  return (
    <li className="model" data-ready={mine?.phase === 'ready' || undefined}>
      <div className="model-main">
        <h2>{mine && <Lamp phase={mine.phase} />}{model.name}<span>{model.maker}</span></h2>
        <p>{model.summary}</p>
        <p className="specs">
          <span>{model.params} parameters</span>
          <span>{bytes(model.sizeBytes)}</span>
          {model.reasoning && <span>can think first</span>}
          <span data-tone={memory.tone}>{mine?.phase === 'ready' ? 'In memory now' : memory.text}</span>
        </p>
        {partial && (
          <div className="progress">
            <div role="progressbar" aria-label={`${model.name} download`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(progress * 100)}>
              <span style={{ transform: `scaleX(${progress})` }} data-paused={model.state === 'paused' || undefined} />
            </div>
            <p>
              {model.state === 'verifying' ? 'Checking the file' : `${bytes(model.downloadedBytes)} of ${bytes(model.sizeBytes)}`}
              {model.state === 'paused' && ', paused'}
              {model.state === 'downloading' && (model.bytesPerSecond ? `, ${bytes(model.bytesPerSecond)}/s, ${duration(left)}` : ', looking for sources')}
            </p>
          </div>
        )}
        {(model.error || mine?.phase === 'error') && <p className="notice error">{mine?.phase === 'error' ? mine.message : model.error}</p>}
      </div>
      <div className="model-actions">
        {model.state === 'absent' && <button className="secondary" onClick={() => void download(model.id)}><Download size={15} />Download</button>}
        {model.state === 'downloading' && <button className="secondary" onClick={() => void pause(model.id)}><Pause size={15} />Pause</button>}
        {model.state === 'paused' && <button className="secondary" onClick={() => void download(model.id)}><Play size={15} />Resume</button>}
        {model.state === 'ready' && (mine?.phase === 'ready' || mine?.phase === 'loading'
          ? <button className="secondary" onClick={() => void unload()}>{mine.phase === 'loading' ? 'Cancel loading' : 'Free the memory'}</button>
          : <button className="primary" onClick={() => void use(model.id)}>Use</button>)}
        {(model.state === 'ready' || model.state === 'paused') && (
          <button
            className="icon-button" data-danger={confirming || undefined}
            onBlur={() => setConfirming(false)}
            onClick={() => {
              if (!confirming) return setConfirming(true)
              setConfirming(false)
              void remove(model.id)
            }}
          ><Trash2 size={14} />{confirming ? `Delete ${bytes(model.downloadedBytes)}?` : 'Delete'}</button>
        )}
      </div>
    </li>
  )
})
