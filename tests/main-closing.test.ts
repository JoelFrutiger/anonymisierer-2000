import { EventEmitter } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import type { BrowserWindow, MessageBoxOptions } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Loss, Service } from '../src/main/service'

const electron = vi.hoisted(() => ({ app: {} as unknown, dialog: { showMessageBox: vi.fn() } }))
vi.mock('electron', () => electron)

const KEEP_WORKING = 0
const QUIT = 1

/** Quits like Electron: asks the app first, then every window. */
class FakeApp extends EventEmitter {
  isGone = false

  constructor(private readonly window: FakeWindow) {
    super()
  }

  quit(): void {
    if (this.isRefused(this)) return
    this.isGone = !this.isRefused(this.window)
  }

  private isRefused(target: EventEmitter): boolean {
    const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true } }
    target.emit(target === this ? 'before-quit' : 'close', event)
    return event.defaultPrevented
  }
}

class FakeWindow extends EventEmitter {
  isVisible = true
  isInFullScreen = false

  isFullScreen = () => this.isInFullScreen
  hide(): void {
    this.isVisible = false
  }

  setFullScreen(value: boolean): void {
    this.isInFullScreen = value
    setImmediate(() => this.emit('leave-full-screen'))
  }

  /** The user clicks on the red button. */
  close(): void {
    this.emit('close', { preventDefault: () => undefined })
  }
}

let loss: Loss | null
let window: FakeWindow
let app: FakeApp
const cancel = vi.fn(async () => undefined)
const { platform } = process

async function start(system: NodeJS.Platform): Promise<void> {
  Object.defineProperty(process, 'platform', { value: system })
  const { guardClosing } = await import('../src/main/closing')
  const service = { lossOnQuit: () => loss, cancel } as Partial<Service> as Service
  guardClosing(service, () => window as unknown as BrowserWindow)(window as unknown as BrowserWindow)
}

beforeEach(() => {
  vi.resetModules()
  loss = null
  window = new FakeWindow()
  app = new FakeApp(window)
  electron.app = app
  electron.dialog.showMessageBox.mockReset().mockResolvedValue({ response: KEEP_WORKING })
  cancel.mockClear()
})
afterEach(() => void Object.defineProperty(process, 'platform', { value: platform }))

const asked = () => electron.dialog.showMessageBox.mock.calls.map(([, options]) => (options as MessageBoxOptions).message)

describe('closing the window', () => {
  it('only hides it on a Mac, without a question', async () => {
    await start('darwin')
    loss = 'review'
    window.close()
    await sleep(10)
    expect(window.isVisible).toBe(false)
    expect(app.isGone).toBe(false)
    expect(asked()).toEqual([])
  })

  it('leaves the full screen of a Mac first', async () => {
    await start('darwin')
    window.isInFullScreen = true
    window.close()
    expect(window.isVisible).toBe(true)
    await sleep(10)
    expect([window.isInFullScreen, window.isVisible]).toEqual([false, false])
  })

  it('quits elsewhere, but asks if a list of names is unused', async () => {
    await start('win32')
    loss = 'review'
    window.close()
    await sleep(10)
    expect(app.isGone).toBe(false)
    expect(asked()).toEqual(['Die Namensliste ist noch nicht verwendet worden. Trotzdem beenden?'])
    loss = null
    window.close()
    await sleep(10)
    expect(app.isGone).toBe(true)
    expect(asked()).toHaveLength(1)
  })
})

describe('quitting', () => {
  it('asks while an operation runs and lets it clean up first', async () => {
    await start('darwin')
    loss = 'operation'
    electron.dialog.showMessageBox.mockResolvedValue({ response: QUIT })
    cancel.mockImplementationOnce(async () => {
      await sleep(10)
      expect(app.isGone).toBe(false)
    })
    app.quit()
    expect(app.isGone).toBe(false)
    await vi.waitFor(() => expect(app.isGone).toBe(true))
    expect(cancel).toHaveBeenCalledOnce()
    expect(asked()).toEqual(['Es läuft noch ein Vorgang. Trotzdem beenden?'])
  })

  it('asks only once at a time', async () => {
    await start('darwin')
    loss = 'review'
    app.quit()
    app.quit()
    await sleep(10)
    expect(asked()).toHaveLength(1)
    app.quit()
    expect(asked()).toHaveLength(2)
  })
})
