import { call, on } from './lib/bridge'
import { useChat } from './stores/chat'
import { useModels } from './stores/models'
import { useSettings } from './stores/settings'
import { useUi } from './stores/ui'

/** Wires main-process events to the stores once, then loads the starting state. */
export function connect(): void {
  on('model:changed', (model) => useModels.getState().apply(model))
  on('engine:changed', (status) => useModels.getState().setStatus(status))
  on('chat:delta', (delta) => useChat.getState().onDelta(delta))
  on('chat:done', (done) => void useChat.getState().onDone(done))
  on('menu:newChat', () => useChat.getState().newChat())
  on('menu:settings', () => useUi.getState().show('settings'))
  on('app:flush', () => {
    useChat.getState().saveLive()
    void call('app:flushed')
  })
  document.documentElement.dataset['platform'] = window.offgrid.platform

  void useChat.getState().hydrate().catch(() => useUi.getState().notify('Your chats could not be read.'))
  void (async () => {
    await useSettings.getState().hydrate().catch(() => useUi.getState().notify('Your settings could not be read.'))
    const models = useModels.getState()
    await models.hydrate()
    const last = useSettings.getState().settings.lastModelId
    const { models: list, status } = useModels.getState()
    if (last && status.phase === 'idle' && list.some((m) => m.id === last && m.state === 'ready')) await models.use(last)
  })()
}
