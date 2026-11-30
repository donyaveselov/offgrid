import { promises as fs, mkdirSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, session, shell, type IpcMainInvokeEvent } from 'electron'
import { callNames, type Calls, type CallName, type Events } from '@shared/ipc'
import type { Settings } from '@shared/types'
import { isFileUrl } from './app-url'
import { isDevMode } from './dev-mode'
import { diagnosticInfo, hasPromptCache, recentLog, recordLog, redact, testStorage } from './diagnostics'
import { Engine, friendlyError } from './engine'
import { flushWrites } from './json-file'
import { Store, toMarkdown } from './store'

// Tests point this at a throwaway folder so they never touch real conversations.
if (process.env['OFFGRID_DATA_DIR']) app.setPath('userData', process.env['OFFGRID_DATA_DIR'])
if (!app.requestSingleInstanceLock()) app.exit(0)

recordLog()
const userData = app.getPath('userData')
const modelsPath = path.join(userData, 'models')
const devMode = isDevMode(process.env, process.argv, app.isPackaged)
const devUrl = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL']
const indexFile = path.join(import.meta.dirname, '../renderer/index.html')

/** A page that crashes again this soon would only crash in a loop. */
const CRASH_LOOP_MS = 30_000

let window: BrowserWindow | null = null
let shuttingDown = false
let readyToQuit = false
let lastCrash = 0
let pageFlushed: () => void = () => {}

function emit<N extends keyof Events>(name: N, payload: Events[N]): void {
  if (window && !window.isDestroyed() && !window.webContents.isCrashed()) window.webContents.send(name, payload)
}

async function loadSdk() {
  // The SDK reads its config file once, when it starts, so write it before the first import.
  mkdirSync(modelsPath, { recursive: true })
  mkdirSync(path.join(userData, 'engine'), { recursive: true })
  const config = path.join(userData, 'qvac.config.json')
  writeFileSync(config, JSON.stringify({ cacheDirectory: modelsPath, plugins: ['@qvac/sdk/llamacpp-completion/plugin'] }))
  process.env['QVAC_CONFIG_PATH'] = config
  // The SDK keeps prompt caches, which hold chat content, in `<home>/.qvac`. This variable is the only
  // way it offers to move that home, and it keeps everything inside the app's own folder.
  process.env['SNAP_USER_COMMON'] = path.join(userData, 'engine')
  return import('@qvac/sdk')
}

const store = new Store(userData)
const engine = new Engine(loadSdk, userData, emit)

function applyTheme(settings: Settings): void {
  nativeTheme.themeSource = settings.theme
}

const handlers: { [N in CallName]: (...args: Parameters<Calls[N]>) => ReturnType<Calls[N]> | Promise<ReturnType<Calls[N]>> } = {
  'models:list': () => engine.list(),
  'models:fit': (id, contextSize) => engine.fit(id, contextSize),
  'models:download': (id) => engine.download(id),
  'models:pause': (id) => engine.pause(id),
  'models:remove': (id) => engine.remove(id),
  'engine:status': () => engine.getStatus(),
  'engine:load': (id, contextSize) => engine.load(id, contextSize),
  'engine:unload': () => engine.unload(),
  'chat:start': (request) => engine.chat(request),
  'chat:stop': (runId) => engine.stop(runId),
  'conversations:list': () => store.list(),
  'conversations:get': (id) => store.get(id),
  'conversations:save': (conversation) => store.save(conversation),
  'conversations:delete': async (id) => {
    await store.delete(id)
    await engine.forget(id).catch((error: unknown) => console.error('Could not clear the prompt cache:', error))
  },
  'conversations:export': async (id) => {
    const conversation = await store.get(id)
    if (!conversation || !window) return false
    const name = conversation.title.replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 60) || 'conversation'
    const result = await dialog.showSaveDialog(window, {
      defaultPath: path.join(app.getPath('documents'), `${name}.md`),
      filters: [{ name: 'Markdown', extensions: ['md'] }]
    })
    if (result.canceled || !result.filePath) return false
    await fs.writeFile(result.filePath, toMarkdown(conversation))
    return true
  },
  'conversations:search': (query) => store.search(query),
  'settings:get': () => store.getSettings(),
  'settings:set': async (patch) => {
    const settings = await store.setSettings(patch)
    applyTheme(settings)
    return settings
  },
  'system:info': () => ({
    platform: process.platform,
    arch: process.arch,
    cpu: os.cpus()[0]?.model ?? 'Unknown processor',
    totalMemory: os.totalmem(),
    freeMemory: os.freemem(),
    version: app.getVersion(),
    modelsPath
  }),
  'system:openModels': async () => {
    await fs.mkdir(modelsPath, { recursive: true })
    await shell.openPath(modelsPath)
  },
  'system:promptCache': () => engine.promptCacheBytes(),
  'system:clearPromptCache': () => engine.clearPromptCaches(),
  'app:flushed': () => pageFlushed(),
  'diagnostics:info': () => diagnosticInfo(userData, app.isPackaged, app.runningUnderARM64Translation, () => engine.gpus()),
  'diagnostics:storage': () => testStorage(userData),
  'diagnostics:hasPromptCache': (id) => hasPromptCache(path.join(userData, 'engine'), id),
  'diagnostics:log': () => recentLog(),
  'diagnostics:save': async (report) => {
    if (!window || typeof report !== 'string') return false
    const result = await dialog.showSaveDialog(window, {
      defaultPath: path.join(app.getPath('documents'), `offgrid-report-${process.platform}-${process.arch}.txt`),
      filters: [{ name: 'Text', extensions: ['txt'] }]
    })
    if (result.canceled || !result.filePath) return false
    await fs.writeFile(result.filePath, redact(report))
    return true
  }
}

function isAppUrl(url: string): boolean {
  if (devUrl && url.startsWith(devUrl)) return true
  return isFileUrl(url, indexFile)
}

function registerIpc(): void {
  for (const name of callNames) {
    ipcMain.handle(name, async (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      if (!event.senderFrame || !isAppUrl(event.senderFrame.url)) throw new Error('Blocked call from an unknown page.')
      if (name.startsWith('diagnostics:') && !devMode) throw new Error('Diagnostics need dev mode.')
      try {
        return await (handlers[name] as (...a: unknown[]) => unknown)(...args)
      } catch (error) {
        console.error(`${name} failed:`, error)
        // Electron keeps only the message, so make it the readable one.
        throw new Error(friendlyError(error))
      }
    })
  }
}

function showWindow(): void {
  if (!window || shuttingDown) return
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

function buildMenu(): void {
  // On macOS the menu stays available while the window is hidden.
  const menuAction = (name: 'menu:settings' | 'menu:newChat') => () => {
    showWindow()
    emit(name, null)
  }
  const isMac = process.platform === 'darwin'
  const settingsItem = { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: menuAction('menu:settings') }
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(isMac
      ? [{
          label: app.name,
          submenu: [
            { role: 'about' as const }, { type: 'separator' as const }, settingsItem, { type: 'separator' as const },
            { role: 'hide' as const }, { role: 'hideOthers' as const }, { role: 'unhide' as const },
            { type: 'separator' as const }, { role: 'quit' as const }
          ]
        }]
      : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Chat', accelerator: 'CmdOrCtrl+N', click: menuAction('menu:newChat') },
        { type: 'separator' },
        ...(isMac ? [{ role: 'close' as const }] : [settingsItem, { type: 'separator' as const }, { role: 'quit' as const }])
      ]
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' },
        ...(devMode ? [{ role: 'reload' as const }, { role: 'toggleDevTools' as const }] : [])
      ]
    },
    { role: 'windowMenu' }
  ]))
}

/** The page is gone but the engine is not, so end the answer nobody is showing and start the page again. */
async function recoverPage(): Promise<void> {
  const again = Date.now() - lastCrash < CRASH_LOOP_MS
  lastCrash = Date.now()
  await within(3000, () => engine.stopAll())
  if (shuttingDown || !window || window.isDestroyed()) return
  if (again) {
    const { response } = await dialog.showMessageBox({
      type: 'error', message: 'Offgrid stopped unexpectedly more than once.', detail: 'Your saved chats are safe.',
      buttons: ['Reload', 'Quit'], defaultId: 0, cancelId: 1
    })
    if (response === 1) return app.quit()
    if (shuttingDown || !window || window.isDestroyed()) return
  }
  window.webContents.reload()
}

function createWindow(): void {
  window = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 720,
    minHeight: 520,
    show: false,
    title: 'Offgrid',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#171c28' : '#f2f3f6',
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 18, y: 18 } } : { autoHideMenuBar: true }),
    webPreferences: {
      preload: path.join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: devMode,
      additionalArguments: devMode ? ['--offgrid-dev-mode'] : [],
      spellcheck: false
    }
  })
  window.once('ready-to-show', () => window?.show())
  // On macOS closing the window only hides it, so an answer in progress keeps going.
  window.on('close', (event) => {
    if (readyToQuit) return
    event.preventDefault()
    window?.hide()
    // The page holds the answer being written, so it has to outlive the shutdown.
    if (process.platform !== 'darwin') app.quit()
  })
  window.on('closed', () => { window = null })

  window.webContents.on('render-process-gone', (_event, { reason, exitCode }) => {
    if (reason === 'clean-exit' || shuttingDown) return
    console.error(`The page is gone: ${reason} (${exitCode})`)
    void recoverPage()
  })

  // Model output can contain links. They open in the browser, never inside the app.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, url) => {
    if (!isAppUrl(url)) event.preventDefault()
  })

  if (devUrl) void window.loadURL(devUrl)
  // Unlike loadFile, this also encodes `%` in the install path.
  else void window.loadURL(pathToFileURL(indexFile).href)
}

app.on('second-instance', showWindow)

void app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((_contents, permission, allow) => allow(permission === 'clipboard-sanitized-write'))
  applyTheme(await store.getSettings())
  registerIpc()
  buildMenu()
  createWindow()
  app.on('activate', () => {
    if (window) showWindow()
    else if (!shuttingDown) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

/** Never lets one step of the shutdown hang the quit or skip the next step. */
async function within(ms: number, work: () => Promise<unknown>): Promise<void> {
  const limit = new Promise<void>((resolve) => setTimeout(resolve, ms))
  try {
    await Promise.race([work(), limit])
  } catch (error) {
    console.error('Shutdown failed:', error)
  }
}

/** Resolves once the page has sent every save; they arrive in order, before this reply. */
function flushPage(): Promise<void> {
  if (!window || window.isDestroyed()) return Promise.resolve()
  return new Promise((resolve) => {
    pageFlushed = resolve
    emit('app:flush', null)
  })
}

async function shutdown(): Promise<void> {
  // Pauses downloads and stops the worker.
  await within(5000, () => engine.shutdown())
  await within(1000, flushPage)
  await within(2000, flushWrites)
}

app.on('before-quit', (event) => {
  if (readyToQuit) return
  // Also for a second Quit, which must not cut the shutdown short.
  event.preventDefault()
  if (shuttingDown) return
  shuttingDown = true
  void shutdown().finally(() => {
    readyToQuit = true
    app.exit(0)
  })
})
