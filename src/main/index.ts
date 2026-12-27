import { join } from 'node:path'
import { app, type BrowserWindow } from 'electron'
import { OPEN_FILES_CHANNEL, OPEN_SETTINGS_CHANNEL } from '../shared/ipc'
import { blockNodeNetwork } from '../shared/no-network'
import { setAboutPanel } from './about'
import { APP_URL, registerAppScheme, serveApp } from './app-protocol'
import { guardClosing } from './closing'
import { spawnEngine } from './engine-child'
import { EngineProcess } from './engine-process'
import { registerIpc } from './ipc'
import { setApplicationMenu } from './menu'
import { htmlToPdf } from './print-pdf'
import { hardenCommandLine, hardenSession, hardenWebContents } from './security'
import { Store } from './store'
import { createMainWindow } from './window'

const devServerUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL
const devServer = devServerUrl ? new URL(devServerUrl) : null
const pageUrl = devServer?.href ?? APP_URL

blockNodeNetwork()
hardenCommandLine(devServer)
registerAppScheme()
app.enableSandbox()
app.on('session-created', (session) => hardenSession(session, devServer))
app.on('web-contents-created', (_event, contents) => hardenWebContents(contents))

if (app.requestSingleInstanceLock()) void run()
else app.quit()

async function run(): Promise<void> {
  let mainWindow: BrowserWindow | null = null
  const engine = new EngineProcess(spawnEngine, { htmlToPdf: ({ html, page }) => htmlToPdf(html, page) })
  const service = registerIpc({
    store: new Store(app.getPath('userData')),
    engine,
    getWindow: () => mainWindow,
    isOwnPage: (url) => url.split(/[?#]/)[0] === pageUrl,
  })

  function showWindow(): BrowserWindow {
    if (!mainWindow) return openWindow()
    const { webContents } = mainWindow
    if (webContents.isCrashed()) webContents.reload()
    // A window that is still loading appears by itself as soon as there is something to see.
    else if (webContents.isLoading()) return mainWindow
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    return mainWindow
  }

  function openWindow(): BrowserWindow {
    const window = createMainWindow(pageUrl)
    mainWindow = window
    protect(window)
    window.on('closed', () => {
      mainWindow = null
    })
    return window
  }

  const protect = guardClosing(service, showWindow)

  function tellWindow(channel: string): void {
    const { webContents } = showWindow()
    const send = () => webContents.send(channel)
    if (webContents.isLoading()) webContents.once('did-finish-load', send)
    else send()
  }

  app.on('second-instance', () => void app.whenReady().then(showWindow))
  app.on('activate', () => void app.whenReady().then(showWindow))
  app.on('will-quit', () => engine.stop())

  await app.whenReady()
  serveApp(join(import.meta.dirname, '../renderer'))
  setAboutPanel()
  setApplicationMenu(() => tellWindow(OPEN_FILES_CHANNEL), () => tellWindow(OPEN_SETTINGS_CHANNEL))
  engine.start()
  showWindow()
}
