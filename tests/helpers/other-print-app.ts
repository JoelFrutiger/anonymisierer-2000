/** Runs inside Electron: prints every .html file of the folder given as last argument to a .pdf beside it. */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { htmlToPdf } from '../../src/main/print-pdf'

const folder = process.argv.at(-1)!

async function printAll(): Promise<void> {
  await app.whenReady()
  const names = readdirSync(folder).filter((name) => name.endsWith('.html'))
  await Promise.all(names.map(async (name) => {
    const page = JSON.parse(readFileSync(join(folder, `${name}.json`), 'utf8')) as { widthPt: number; heightPt: number }
    writeFileSync(join(folder, `${name}.pdf`), await htmlToPdf(readFileSync(join(folder, name), 'utf8'), page))
  }))
}

app.on('window-all-closed', () => {})
printAll().then(() => app.exit(0), (error: unknown) => {
  console.error(error)
  app.exit(1)
})
