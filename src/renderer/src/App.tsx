import { ChatView } from './components/ChatView'
import { DiagnosticsView } from './components/DiagnosticsView'
import { ModelsView } from './components/ModelsView'
import { SettingsView } from './components/SettingsView'
import { Sidebar } from './components/Sidebar'
import { useUi } from './stores/ui'

export function App() {
  const view = useUi((s) => s.view)
  const toast = useUi((s) => s.toast)
  return (
    <div className="app">
      <Sidebar />
      <main className="main">
        {view === 'chat' ? <ChatView /> : view === 'models' ? <ModelsView /> : view === 'settings' ? <SettingsView /> : <DiagnosticsView />}
      </main>
      <div className="toast-region" role="status">{toast && <div className="toast">{toast}</div>}</div>
    </div>
  )
}
