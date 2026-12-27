import type { Api } from './api'
import type { SerializedError } from './errors'

/** The part of the API that is answered by the main process. */
export type RemoteApi = Omit<Api, 'pathsOf' | 'onProgress'>

export type IpcResponse = { ok: true; value: unknown } | { ok: false; error: SerializedError }

export const channelOf = (method: keyof RemoteApi): string => `anonymisierer:${method}`
export const PROGRESS_CHANNEL = 'anonymisierer:progress'
export const OPEN_FILES_CHANNEL = 'menu:files'
export const OPEN_SETTINGS_CHANNEL = 'menu:settings'

/** Exposed as `window.anonymisiererMenu`. */
export interface MenuEvents {
  /** «Dateien hinzufügen» was chosen in the application menu. */
  onOpenFiles(listener: () => void): () => void
  onOpenSettings(listener: () => void): () => void
}
