import { BrowserWindow, session, type Session } from 'electron'

/** Address of the page inside the print session. No file is involved: the content must not end up on the disk. */
const SCHEME = 'druck'

const pendingPages = new Map<string, string>()
let printSession: Session | null = null
let pageCount = 0

/**
 * Prints a self-contained HTML page to PDF. The page decides about its size with
 * CSS (`@page`); `page` is used if it does not. Runs in a hidden window without
 * JavaScript, without Node and without any access to the network or to files.
 */
export async function htmlToPdf(html: string, page: { widthPt: number; heightPt: number }): Promise<Uint8Array> {
  const url = `${SCHEME}:${++pageCount}`
  pendingPages.set(url, html)
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      session: isolatedSession(),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: false,
      webgl: false,
      images: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  })
  try {
    await window.loadURL(url)
    return await window.webContents.printToPDF({
      preferCSSPageSize: true,
      printBackground: true,
      pageSize: { width: page.widthPt / 72, height: page.heightPt / 72 },
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
    })
  } finally {
    pendingPages.delete(url)
    window.destroy()
  }
}

/** Lives in memory only and answers nothing but the pages to print. */
function isolatedSession(): Session {
  if (printSession) return printSession
  printSession = session.fromPartition('druck', { cache: false })
  printSession.protocol.handle(SCHEME, (request) => {
    const html = pendingPages.get(request.url)
    if (html === undefined) return new Response(null, { status: 404 })
    return new Response(html, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
      },
    })
  })
  printSession.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !details.url.startsWith(`${SCHEME}:`) }))
  printSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  return printSession
}
