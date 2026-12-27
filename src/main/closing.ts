/** Closing and quitting without losing work by accident. */
import { app, type BrowserWindow, dialog } from 'electron'
import type { Loss, Service } from './service'

const QUESTIONS: Record<Loss, { message: string; detail: string }> = {
  operation: {
    message: 'Es läuft noch ein Vorgang. Trotzdem beenden?',
    detail: 'Der Vorgang wird abgebrochen.',
  },
  review: {
    message: 'Die Namensliste ist noch nicht verwendet worden. Trotzdem beenden?',
    detail: 'Die Liste und Ihre Änderungen daran gehen verloren.',
  },
}
const KEEP_WORKING = 0

/** Returns the function that takes a new window under this protection. */
export function guardClosing(service: Service, showWindow: () => BrowserWindow): (window: BrowserWindow) => void {
  let state: 'open' | 'asking' | 'quitting' = 'open'

  async function quitIfConfirmed(loss: Loss): Promise<void> {
    state = 'asking'
    const { response } = await dialog.showMessageBox(showWindow(), {
      type: 'warning',
      ...QUESTIONS[loss],
      buttons: ['Weiterarbeiten', 'Trotzdem beenden'],
      defaultId: KEEP_WORKING,
      cancelId: KEEP_WORKING,
      noLink: true,
    })
    if (response === KEEP_WORKING) {
      state = 'open'
      return
    }
    // Lets a cancelled operation remove its unfinished copies.
    await service.cancel()
    state = 'quitting'
    app.quit()
  }

  app.on('before-quit', (event) => {
    if (state === 'quitting') return
    const loss = service.lossOnQuit()
    if (state === 'open' && loss === null) {
      state = 'quitting'
      return
    }
    event.preventDefault()
    if (state === 'open' && loss !== null) void quitIfConfirmed(loss)
  })

  return (window) => {
    window.on('close', (event) => {
      if (state === 'quitting') return
      event.preventDefault()
      if (process.platform === 'darwin') hide(window)
      // Not from within the event: the window is still in the middle of closing.
      else setImmediate(() => app.quit())
    })
  }
}

/** As in other Mac apps, the content is still there when the window is opened again. */
function hide(window: BrowserWindow): void {
  if (!window.isFullScreen()) {
    window.hide()
    return
  }
  // Hidden in full screen, it would leave a black screen behind.
  window.once('leave-full-screen', () => window.hide())
  window.setFullScreen(false)
}
