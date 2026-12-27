import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { build } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { applyEdits } from '../src/core/formats/edits'
import { openPdf } from '../src/core/formats/pdf'
import { noEdits, replaceWords, textsOf } from './helpers/other-formats'
import { createPdf, line } from './helpers/other-pdf'

const electron = createRequire(import.meta.url)('electron') as string
const canOpenWindows = existsSync(electron) && (process.platform !== 'linux' || Boolean(process.env.DISPLAY))
const folder = mkdtempSync(join(tmpdir(), 'anonymisierer-print-test-'))
let printCount = 0

/** Prints with the real implementation in a real Electron process. */
async function print(pages: { html: string; page: { widthPt: number; heightPt: number } }[]): Promise<Uint8Array[]> {
  const jobs = join(folder, String(printCount++))
  mkdirSync(jobs)
  pages.forEach(({ html, page }, index) => {
    writeFileSync(join(jobs, `${index}.html`), html)
    writeFileSync(join(jobs, `${index}.html.json`), JSON.stringify(page))
  })
  await promisify(execFile)(electron, [join(folder, 'app.mjs'), jobs])
  return pages.map((_, index) => new Uint8Array(readFileSync(join(jobs, `${index}.html.pdf`))))
}

const printOne = async (html: string, page: { widthPt: number; heightPt: number }) => (await print([{ html, page }]))[0]!

/** Rendering a document prints it. */
const host = { htmlToPdf: printOne }

describe.skipIf(!canOpenWindows)('printing with Electron', () => {
  beforeAll(async () => {
    await build({
      configFile: false,
      logLevel: 'error',
      build: {
        ssr: resolve(import.meta.dirname, 'helpers/other-print-app.ts'),
        outDir: folder,
        emptyOutDir: false,
        rollupOptions: { external: ['electron'], output: { format: 'es', entryFileNames: 'app.mjs' } },
      },
    })
  })
  afterAll(() => rmSync(folder, { recursive: true, force: true }))

  it.each(['bericht', 'formular', 'spalten'])('%s: the copy has the same text at the same place', async (name) => {
    const document = await openPdf(new Uint8Array(readFileSync(resolve(import.meta.dirname, `fixtures/pdf/${name}.pdf`))), host)
    const copy = await openPdf((await document.render(noEdits)).bytes, host)
    expect(textsOf(copy)).toEqual(textsOf(document))
    expect(copy.blocks.map((block) => block.cell)).toEqual(document.blocks.map((block) => block.cell))

    const edits = replaceWords({ Oberholzer: 'Vonderschmitt', 'Hans-Peter': 'Šimon', Rosmarie: 'Eva', Wettstein: 'Ott' })
    const changedCopy = await openPdf((await document.render(edits)).bytes, host)
    expect(textsOf(changedCopy)).toEqual(document.blocks.map((block) => applyEdits(block.text, edits(block))))
  })

  it('replaces and restores names in capitals that are spaced', async () => {
    const lines = ['PRAXIS ANNA KELLER', 'Dr. med. Anna Keller, 044 123']
    const html = [0.1, 0.15, 0.25, 0.4, 0.7].flatMap((spacing) => [8, 14].flatMap((size) => lines.map((text) => (
      `<p style="font:${size}pt Arial;letter-spacing:${spacing}em;margin:40pt 0">${text}</p>`
    )))).join('')
    const document = await openPdf(await printOne(`<!DOCTYPE html><meta charset="utf-8"><title>Dokument</title>${html}`, { widthPt: 595, heightPt: 842 }), host)
    expect(new Set(textsOf(document))).toEqual(new Set(lines))
    const there = { ANNA: 'MILENA', KELLER: 'STIRNIMANN', Anna: 'Milena', Keller: 'Stirnimann' }
    const copy = await openPdf((await document.render(replaceWords(there))).bytes, host)
    expect(new Set(textsOf(copy))).toEqual(new Set(['PRAXIS MILENA STIRNIMANN', 'Dr. med. Milena Stirnimann, 044 123']))
    const back = Object.fromEntries(Object.entries(there).map(([name, replacement]) => [replacement, name]))
    const restored = await openPdf((await copy.render(replaceWords(back))).bytes, host)
    expect(textsOf(restored)).toEqual(textsOf(document))
  })

  it('keeps the size of every page and says nothing about the origin of the file', async () => {
    const document = await openPdf(createPdf([
      { content: line('Hoch', 50, 700) },
      { content: '' },
      { width: 842, height: 595, content: line('Quer', 50, 500) },
      { width: 420, height: 595, content: line('Klein', 50, 500) },
    ], { info: '/Author (Ruth Zbinden)' }), host)
    const { bytes } = await document.render(noEdits)
    const loading = getDocument({ data: bytes, verbosity: 0 })
    const pdf = await loading.promise
    const sizes: number[][] = []
    for (let number = 1; number <= pdf.numPages; number++) {
      const { width, height } = (await pdf.getPage(number)).getViewport({ scale: 1 })
      sizes.push([Math.round(width), Math.round(height)])
    }
    const { info } = await pdf.getMetadata()
    await loading.destroy()
    expect(sizes).toEqual([[595, 842], [595, 842], [842, 595], [420, 595]])
    expect(info).toMatchObject({ Title: 'Dokument', Creator: 'Chromium' })
    expect(JSON.stringify(info)).not.toContain('Zbinden')
  })

  it('runs no scripts and loads nothing', async () => {
    let requests = 0
    const server = createServer((_request, response) => {
      requests++
      response.end()
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const bytes = await printOne(
      `<!DOCTYPE html><title>Dokument</title><link rel="stylesheet" href="${address}/a.css"><style>@import "${address}/b.css";</style>`
        + `<p>Hans</p><img src="${address}/c.png"><iframe src="${address}/d"></iframe><script>document.body.textContent = 'Skript'</script>`,
      { widthPt: 595, heightPt: 842 },
    )
    server.close()
    expect(textsOf(await openPdf(bytes, host))).toEqual(['Hans'])
    expect(requests).toBe(0)
  })

  it('prints several large documents at once', async () => {
    const pageOf = (name: string) => `<section style="break-after:page">${`<p>${name} und noch viel mehr Text</p>`.repeat(30)}</section>`
    const pages = ['Hans', 'Eva', 'Urs'].map((name) => ({ html: `<!DOCTYPE html><title>Dokument</title>${pageOf(name).repeat(60)}`, page: { widthPt: 595, heightPt: 842 } }))
    pages[1]!.html += `<!-- ${'x'.repeat(5_000_000)} -->`
    const results = await print(pages)
    for (const [index, name] of ['Hans', 'Eva', 'Urs'].entries()) {
      const document = await openPdf(results[index]!, host)
      expect(document.blocks.length).toBeGreaterThanOrEqual(60)
      for (const text of textsOf(document)) expect(text).toMatch(new RegExp(`^${name} und`))
    }
  })
})
