/** Serves the window's files under app://, because file:// pages cannot get a policy from a header. */
import { readFile } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { protocol } from 'electron'

export const APP_SCHEME = 'app'
const HOST = 'anonymisierer-2000'
export const APP_URL = `${APP_SCHEME}://${HOST}/index.html`

const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ')

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
}

/** Must run before the app is ready. */
export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: APP_SCHEME, privileges: { standard: true, secure: true } }])
}

export function serveApp(rendererDir: string): void {
  protocol.handle(APP_SCHEME, async ({ url }) => {
    const file = fileFor(url, rendererDir)
    const content = file === null ? null : await readFile(file).catch(() => null)
    if (file === null || content === null) return new Response(null, { status: 404 })
    return new Response(new Uint8Array(content), {
      headers: {
        'Content-Type': CONTENT_TYPES[extname(file)] ?? 'application/octet-stream',
        'Content-Security-Policy': CONTENT_SECURITY_POLICY,
        'X-Content-Type-Options': 'nosniff',
      },
    })
  })
}

function fileFor(url: string, rendererDir: string): string | null {
  const { host, pathname } = new URL(url)
  if (host !== HOST) return null
  const file = resolve(rendererDir, `.${pathname}`)
  return file.startsWith(rendererDir + sep) ? file : null
}
