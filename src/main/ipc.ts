/** Connects the window to the service: checks sender and arguments, translates errors. */
import { stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import {
  app, type BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent, type OpenDialogOptions, powerSaveBlocker, shell,
} from 'electron'
import { SUPPORTED_EXTENSIONS } from '../core/formats/index'
import { errorCode, serializeError, UserError } from '../shared/errors'
import { channelOf, type IpcResponse, PROGRESS_CHANNEL, type RemoteApi } from '../shared/ipc'
import type { EngineProcess } from './engine-process'
import { isPackage } from './expand'
import { createService, type Service } from './service'
import type { Store } from './store'
import { ARGUMENT_CHECKS } from './validate'

export function registerIpc(options: {
  store: Store
  engine: EngineProcess
  getWindow(): BrowserWindow | null
  isOwnPage(url: string): boolean
}): Service {
  const { store, engine, getWindow, isOwnPage } = options

  const service = createService({
    store,
    engine,
    showInFinder,
    moveToTrash: (path) => shell.trashItem(path),
    defaultFolders: {
      anonymized: join(app.getPath('documents'), 'Anonymisierer 2000', 'Anonymisiert'),
      restored: join(app.getPath('documents'), 'Anonymisierer 2000', 'Zurückgeführt'),
    },
    onProgress: (progress) => getWindow()?.webContents.send(PROGRESS_CHANNEL, progress),
    stayAwake: () => {
      const blocker = powerSaveBlocker.start('prevent-app-suspension')
      return () => void powerSaveBlocker.stop(blocker)
    },
    chooseFiles: () =>
      choose(getWindow(), {
        title: 'Dateien hinzufügen',
        buttonLabel: 'Hinzufügen',
        filters: [{ name: 'Dokumente', extensions: SUPPORTED_EXTENSIONS.map((extension) => extension.slice(1)) }],
        // Only macOS can offer files and folders in the same dialog.
        properties: ['openFile', 'multiSelections', ...(process.platform === 'darwin' ? (['openDirectory'] as const) : [])],
      }),
    chooseFolder: async () => {
      const [folder] = await choose(getWindow(), {
        title: 'Ordner wählen',
        buttonLabel: 'Auswählen',
        properties: ['openDirectory', 'createDirectory'],
      })
      return folder ?? null
    },
  })

  const isTrusted = ({ sender, senderFrame }: IpcMainInvokeEvent): boolean =>
    sender === getWindow()?.webContents && senderFrame === sender.mainFrame && isOwnPage(senderFrame.url)

  for (const method of Object.keys(ARGUMENT_CHECKS) as (keyof RemoteApi)[]) {
    const call = service[method] as (...args: unknown[]) => Promise<unknown>
    ipcMain.handle(channelOf(method), async (event, ...args): Promise<IpcResponse> => {
      try {
        if (!isTrusted(event)) throw new UserError('Ungültige Anfrage.')
        return { ok: true, value: await call(...ARGUMENT_CHECKS[method](args)) }
      } catch (error) {
        return { ok: false, error: serializeError(error) }
      }
    })
  }
  return service
}

async function choose(window: BrowserWindow | null, options: OpenDialogOptions): Promise<string[]> {
  const { filePaths } = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
  return filePaths
}

async function showInFinder(path: string): Promise<void> {
  const info = await stat(path).catch((error: unknown) => {
    if (errorCode(error) === 'ENOENT') throw new UserError('Der Ordner oder die Datei wurde verschoben oder gelöscht.')
    throw error
  })
  // Opening a package would start it.
  if (info.isDirectory() && !isPackage(basename(path))) await shell.openPath(path)
  else shell.showItemInFolder(path)
}
