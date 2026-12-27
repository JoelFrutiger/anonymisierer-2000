import { join } from 'node:path'
import { app, BrowserWindow, nativeTheme } from 'electron'

export function createMainWindow(url: string): BrowserWindow {
  const window = new BrowserWindow({
    title: 'Anonymisierer 2000',
    width: 1180,
    height: 780,
    minWidth: 940,
    minHeight: 620,
    show: false,
    ...appearance(),
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      navigateOnDragDrop: false,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  })
  window.once('ready-to-show', () => window.show())
  void window.loadURL(url)
  return window
}

function appearance(): Electron.BrowserWindowConstructorOptions {
  if (process.platform === 'darwin') {
    // No background colour: it would cover the translucent sidebar.
    return { titleBarStyle: 'hiddenInset', vibrancy: 'sidebar', visualEffectState: 'followWindow' }
  }
  return { backgroundColor: nativeTheme.shouldUseDarkColors ? '#1e1e20' : '#ffffff' }
}
