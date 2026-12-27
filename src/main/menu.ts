import { app, Menu, type MenuItemConstructorOptions } from 'electron'

const APP_NAME = 'Anonymisierer 2000'
const SEPARATOR: MenuItemConstructorOptions = { type: 'separator' }

/** Electron's own labels are English, hence the explicit ones. */
export function setApplicationMenu(onOpenFiles: () => void, onOpenSettings: () => void): void {
  const isMac = process.platform === 'darwin'
  const settings: MenuItemConstructorOptions = { label: 'Einstellungen …', accelerator: 'CmdOrCtrl+,', click: onOpenSettings }

  const appMenu: MenuItemConstructorOptions = {
    label: APP_NAME,
    submenu: [
      { role: 'about', label: `Über ${APP_NAME}` },
      SEPARATOR,
      settings,
      SEPARATOR,
      { role: 'services', label: 'Dienste' },
      SEPARATOR,
      { role: 'hide', label: `${APP_NAME} ausblenden` },
      { role: 'hideOthers', label: 'Andere ausblenden' },
      { role: 'unhide', label: 'Alle einblenden' },
      SEPARATOR,
      { role: 'quit', label: `${APP_NAME} beenden` },
    ],
  }

  const fileMenu: MenuItemConstructorOptions = {
    label: 'Ablage',
    submenu: [
      { label: 'Dateien hinzufügen …', accelerator: 'CmdOrCtrl+O', click: onOpenFiles },
      ...(isMac ? [] : [settings]),
      SEPARATOR,
      isMac ? { role: 'close', label: 'Fenster schliessen' } : { role: 'quit', label: 'Beenden' },
    ],
  }

  const editMenu: MenuItemConstructorOptions = {
    label: 'Bearbeiten',
    submenu: [
      { role: 'undo', label: 'Widerrufen' },
      { role: 'redo', label: 'Wiederholen' },
      SEPARATOR,
      { role: 'cut', label: 'Ausschneiden' },
      { role: 'copy', label: 'Kopieren' },
      { role: 'paste', label: 'Einsetzen' },
      { role: 'delete', label: 'Löschen' },
      { role: 'selectAll', label: 'Alles auswählen' },
    ],
  }

  const developerItems: MenuItemConstructorOptions[] = [
    SEPARATOR,
    { role: 'reload', label: 'Neu laden' },
    { role: 'toggleDevTools', label: 'Entwicklerwerkzeuge' },
  ]

  const viewMenu: MenuItemConstructorOptions = {
    label: 'Darstellung',
    submenu: [
      { role: 'resetZoom', label: 'Originalgrösse' },
      { role: 'zoomIn', label: 'Vergrössern' },
      { role: 'zoomOut', label: 'Verkleinern' },
      SEPARATOR,
      { role: 'togglefullscreen', label: 'Vollbild' },
      ...(app.isPackaged ? [] : developerItems),
    ],
  }

  const windowMenu: MenuItemConstructorOptions = {
    role: 'window',
    label: 'Fenster',
    submenu: [
      { role: 'minimize', label: 'Im Dock ablegen' },
      { role: 'zoom', label: 'Zoomen' },
      SEPARATOR,
      { role: 'front', label: 'Alle nach vorne bringen' },
    ],
  }

  Menu.setApplicationMenu(
    Menu.buildFromTemplate([...(isMac ? [appMenu] : []), fileMenu, editMenu, viewMenu, ...(isMac ? [windowMenu] : [])]),
  )
}
