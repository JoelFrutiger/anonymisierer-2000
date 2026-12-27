/** Expected failure; the German message is shown to the user as it is. */
export class UserError extends Error {
  override name = 'UserError'
}

/** The user stopped the operation. */
export class AbortError extends UserError {
  override name = 'AbortError'
  constructor() {
    super('Abgebrochen')
  }
}

/** The window offers a new scan together with this message. */
export const SCAN_NEEDED = 'Die Verarbeitung musste neu gestartet werden. Bitte die Namen nochmals scannen.'

/** What is left of an error on its way to another process. */
export interface SerializedError {
  name: string
  message: string
}

const NO_PERMISSION = 'Keine Berechtigung für diese Datei oder diesen Ordner.'
const SYSTEM_ERRORS: Record<string, string> = {
  ENOENT: 'Die Datei oder der Ordner wurde nicht gefunden.',
  EACCES: NO_PERMISSION,
  EPERM: NO_PERMISSION,
  EROFS: 'Auf diesem Datenträger kann nicht gespeichert werden.',
  ENOSPC: 'Auf dem Datenträger ist kein Platz mehr frei.',
  EBUSY: 'Die Datei wird gerade von einem anderen Programm verwendet.',
}

export function errorCode(error: unknown): string {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : ''
}

export function serializeError(error: unknown): SerializedError {
  if (!(error instanceof Error)) return { name: 'Error', message: 'Unerwarteter Fehler.' }
  const { name, message } = error
  if (name === 'AbortError') return { name, message: new AbortError().message }
  if (error instanceof UserError || name === 'DocumentError') return { name, message }
  return { name, message: SYSTEM_ERRORS[errorCode(error)] ?? `Unerwarteter Fehler: ${message}` }
}

export function deserializeError({ name, message }: SerializedError): Error {
  const error = new UserError(message)
  error.name = name
  return error
}
