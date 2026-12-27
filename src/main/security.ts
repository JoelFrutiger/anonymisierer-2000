import { app, type Session, type WebContents } from 'electron'
import { APP_SCHEME } from './app-protocol'

const LOCAL_PROTOCOLS = new Set(['file:', 'devtools:', 'data:', 'blob:', `${APP_SCHEME}:`])

/** Chromium switches; must run before the app is ready. `devServer`: only set during development. */
export function hardenCommandLine(devServer: URL | null): void {
  const { commandLine } = app
  commandLine.appendSwitch('disable-background-networking')
  commandLine.appendSwitch('disable-component-update')
  commandLine.appendSwitch('disable-domain-reliability')
  commandLine.appendSwitch('disable-sync')
  commandLine.appendSwitch('no-pings')
  // Without it, looking for a proxy may already ask the network.
  commandLine.appendSwitch('no-proxy-server')
  const exception = devServer ? `, EXCLUDE ${devServer.hostname}` : ''
  commandLine.appendSwitch('host-resolver-rules', `MAP * ~NOTFOUND${exception}`)
}

/** Every session, also the ones of invisible windows. */
export function hardenSession(session: Session, devServer: URL | null): void {
  session.webRequest.onBeforeRequest(({ url }, respond) => respond({ cancel: !isLocalUrl(url, devServer) }))
  session.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
  session.setPermissionCheckHandler(() => false)
  session.setDevicePermissionHandler(() => false)
  session.on('will-download', (event) => event.preventDefault())
  // Would load dictionaries on Windows and Linux.
  session.setSpellCheckerEnabled(false)
}

export function hardenWebContents(contents: WebContents): void {
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event) => {
    // Reloading the same page is what the dev server does after a change.
    if (event.url !== contents.getURL()) event.preventDefault()
  })
  contents.on('will-attach-webview', (event) => event.preventDefault())
}

function isLocalUrl(url: string, devServer: URL | null): boolean {
  const target = URL.parse(url)
  if (target === null) return false
  return LOCAL_PROTOCOLS.has(target.protocol) || (devServer !== null && target.host === devServer.host)
}
