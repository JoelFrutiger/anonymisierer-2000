import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { Progress } from '../core/types'
import type { Api } from '../shared/api'
import {
  channelOf, type IpcResponse, type MenuEvents, OPEN_FILES_CHANNEL, OPEN_SETTINGS_CHANNEL, PROGRESS_CHANNEL, type RemoteApi,
} from '../shared/ipc'

function remote<Method extends keyof RemoteApi>(method: Method): RemoteApi[Method] {
  const call = async (...args: unknown[]): Promise<unknown> => {
    const response = (await ipcRenderer.invoke(channelOf(method), ...args)) as IpcResponse
    if (response.ok) return response.value
    throw new Error(response.error.message)
  }
  return call as RemoteApi[Method]
}

const api: Api = {
  pathsOf: (files) => files.map((file) => webUtils.getPathForFile(file)),
  onProgress(listener) {
    const forward = (_event: unknown, progress: Progress) => listener(progress)
    ipcRenderer.on(PROGRESS_CHANNEL, forward)
    return () => void ipcRenderer.off(PROGRESS_CHANNEL, forward)
  },
  chooseFiles: remote('chooseFiles'),
  chooseFolder: remote('chooseFolder'),
  expand: remote('expand'),
  scan: remote('scan'),
  review: remote('review'),
  suggest: remote('suggest'),
  addPerson: remote('addPerson'),
  anonymize: remote('anonymize'),
  restore: remote('restore'),
  cancel: remote('cancel'),
  setUnusedReview: remote('setUnusedReview'),
  listProjects: remote('listProjects'),
  getProject: remote('getProject'),
  createProject: remote('createProject'),
  renameProject: remote('renameProject'),
  relocateProject: remote('relocateProject'),
  deleteProject: remote('deleteProject'),
  getBaseFolders: remote('getBaseFolders'),
  setBaseFolders: remote('setBaseFolders'),
  getNeverList: remote('getNeverList'),
  setNeverList: remote('setNeverList'),
  reveal: remote('reveal'),
}

/** The menu can also open the window, and then its event comes before the page listens. */
function menuEvent(channel: string): (listener: () => void) => () => void {
  let isMissed = false
  ipcRenderer.on(channel, () => {
    isMissed = ipcRenderer.listenerCount(channel) === 1
  })
  return (listener) => {
    if (isMissed) {
      isMissed = false
      listener()
    }
    const forward = () => listener()
    ipcRenderer.on(channel, forward)
    return () => void ipcRenderer.off(channel, forward)
  }
}

const menu: MenuEvents = {
  onOpenFiles: menuEvent(OPEN_FILES_CHANNEL),
  onOpenSettings: menuEvent(OPEN_SETTINGS_CHANNEL),
}

contextBridge.exposeInMainWorld('anonymisierer', api)
contextBridge.exposeInMainWorld('anonymisiererMenu', menu)
