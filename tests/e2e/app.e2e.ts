/**
 * Drives the built app (`npm run build` first) with real files in every format:
 * project, scan, review, anonymise, restore. `SHOTS=<folder>` keeps screenshots,
 * `APP=<executable>` tests a packaged app instead.
 */
import { access, copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openDocument } from '../../src/core/formats'
import { fold, splitWords } from '../../src/core/names/words'
import type { Folders, Project } from '../../src/core/types'
import { host, zip } from '../helpers/markup'
import {
  paragraph, presentationFiles, richWordFiles, run, spreadsheetFiles, textDocumentFiles, wordFiles, workbookFiles,
} from '../helpers/markup-fixtures'

const ROOT = resolve(import.meta.dirname, '../..')
const NAMES = ['Zgraggen', 'Martina', 'Sivakumaran', 'Thivyan', 'Hoxhaj', 'Besa', 'Zimmermann']

let app: ElectronApplication
let page: Page
let folder: string
let documents: string
let userData: string
/** The standard folders that the test chooses in the settings. */
let standard: Folders
const consoleErrors: string[] = []

const cell = (text: string) => `<w:tc>${paragraph(run(text))}</w:tc>`
const report = zip(wordFiles({
  body: [
    paragraph(run('Bericht über Frau '), run('Martina Zgrag', '<w:rPr><w:b/></w:rPr>'), run('gen')),
    paragraph(run('Frau Zgraggen lebt mit ihrem Partner Thivyan Sivakumaran in Thun. Martina schläft schlecht, Zgragen sagte sie am Telefon.')),
    paragraph(run('Morbus Parkinson beim Vater. Im Beck-Depressions-Inventar 24 Punkte. Herr Sivakumarans Mutter ist Köchin.')),
    `<w:tbl><w:tr>${cell('Hausärztin')}${cell('Dr. med. Besa Hoxhaj')}</w:tr><w:tr>${cell('Versicherte')}${cell('Zgraggen, Martina')}</w:tr></w:tbl>`,
  ].join(''),
}))

const TEXT = `Verlaufsnotiz 12.03.2024

Frau M. Zgraggen kam pünktlich. tel mit thivyan sivakumaran, er holt sie ab.
Kontakt: martina.zgraggen@bluewin.ch
Überweisung an Dr. Zimmermann.
`

async function createDocuments(): Promise<void> {
  const family = join(documents, 'Familie Zgraggen')
  await mkdir(family, { recursive: true })
  await writeFile(join(family, 'Bericht Zgraggen Martina.docx'), report)
  await writeFile(join(documents, 'Verlauf.docx'), zip(richWordFiles(zip(workbookFiles()))))
  await writeFile(join(documents, 'Tabelle.xlsx'), zip(workbookFiles()))
  await writeFile(join(documents, 'Vortrag.pptx'), zip(presentationFiles()))
  await writeFile(join(documents, 'Brief.odt'), zip(textDocumentFiles()))
  await writeFile(join(documents, 'Rechnung.ods'), zip(spreadsheetFiles()))
  await writeFile(join(family, 'Notiz.txt'), TEXT)
  await writeFile(join(family, 'Liste.csv'), 'Nr;Name;Vorname\r\n1;Zgraggen;Martina\r\n2;Hoxhaj;Besa\r\n')
  await writeFile(join(documents, 'Seite.html'), '<!DOCTYPE html><meta charset="utf-8"><p>Frau <b>Martina</b> Zgraggen &amp; Besa Hoxhaj</p>')
  await writeFile(join(documents, 'Brief.rtf'), String.raw`{\rtf1\ansi\ansicpg1252 Sehr geehrte Frau {\b Hox}haj, betrifft Martina Zgraggen.\par}`)
  await copyFile(join(ROOT, 'tests/fixtures/doc/bericht.doc'), join(documents, 'Alt.doc'))
  for (const name of ['bericht', 'spalten', 'formular']) {
    await copyFile(join(ROOT, `tests/fixtures/pdf/${name}.pdf`), join(documents, `${name}.pdf`))
  }
  await writeFile(join(documents, 'kaputt.docx'), 'no zip file')
  await writeFile(join(documents, 'Foto.png'), 'picture')
}

async function shot(name: string): Promise<void> {
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, `${name}.png`) })
}

/** The next open dialog returns these paths. */
const chooseNext = (paths: string[]) =>
  app.evaluate(({ dialog }, filePaths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths })
  }, paths)

/** Answers the question before quitting and returns the questions asked so far. */
const answerQuestions = (response: number) =>
  app.evaluate(({ dialog }, answer) => {
    const questions: string[] = []
    dialog.showMessageBox = (async (_window: unknown, options: { message: string }) => {
      questions.push(options.message)
      return { response: answer, checkboxChecked: false }
    }) as typeof dialog.showMessageBox
    Object.assign(globalThis, { questions })
  }, response)
const questions = () => app.evaluate(() => (globalThis as unknown as { questions: string[] }).questions)

async function filesIn(directory: string): Promise<string[]> {
  return (await readdir(directory, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name))
}

async function textOf(path: string): Promise<string> {
  const document = await openDocument(basename(path), new Uint8Array(await readFile(path)), host)
  return document.blocks.map((block) => block.text).join('\n')
}

async function savedProject(title: string): Promise<Project & { folders: Folders }> {
  const files = await readdir(join(userData, 'mappings'))
  const projects = await Promise.all(files.map(async (file) => JSON.parse(await readFile(join(userData, 'mappings', file), 'utf8')) as Project))
  const project = projects.find((candidate) => candidate.title === title)
  if (!project?.folders) throw new Error(`No project «${title}» with folders`)
  return { ...project, folders: project.folders }
}

const exists = (path: string) => access(path).then(() => true, () => false)
const openScreen = (name: string) => page.getByRole('navigation').getByRole('button', { name, exact: true }).click()

/** Chooses a base folder in the settings or in a dialog. */
async function chooseBaseFolder(label: string, path: string): Promise<void> {
  await chooseNext([path])
  const field = page.locator('dialog[open], main:not([hidden])').last().getByRole('group', { name: label })
  await field.getByRole('button').click()
  await expect.poll(() => field.locator('.path').innerText()).toContain(path)
}

describe('the built app', () => {
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'anonymisierer-e2e-'))
    documents = join(folder, 'Dokumente')
    userData = join(folder, 'userdata')
    standard = { anonymized: join(folder, 'Ablage Anonymisiert'), restored: join(folder, 'Ablage Zurückgeführt') }
    await createDocuments()
    if (process.env.SHOTS) await mkdir(process.env.SHOTS, { recursive: true })
    app = await _electron.launch({
      executablePath: process.env.APP ?? (createRequire(import.meta.url)('electron') as string),
      args: [...(process.env.APP ? [] : [ROOT]), `--user-data-dir=${userData}`],
    })
    page = await app.firstWindow()
    page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()) })
    page.on('pageerror', (error) => consoleErrors.push(String(error)))
    // If a test fails half-way, nothing may keep the app from quitting.
    await answerQuestions(1)
  })

  afterAll(async () => {
    await app?.close()
    await rm(folder, { recursive: true, force: true })
  })

  it('keeps the standard folders for new projects', async () => {
    await openScreen('Einstellungen')
    await expect.poll(() => page.locator('main:not([hidden]) .path').allInnerTexts())
      .toEqual(['Anonymisiert', 'Zurückgeführt'].map((name) => expect.stringMatching(new RegExp(`Anonymisierer 2000.${name}$`))))
    await chooseBaseFolder('Anonymisierte Dateien', standard.anonymized)
    await chooseBaseFolder('Zurückgeführte Dateien', standard.restored)
    await expect.poll(async () => JSON.parse(await readFile(join(userData, 'settings.json'), 'utf8'))).toEqual({ baseFolders: standard })
    await shot('0-einstellungen')
    await openScreen('Anonymisieren')
  })

  it('takes a folder and says what it cannot read', async () => {
    await chooseNext([documents])
    await page.getByRole('button', { name: /Dateien auswählen/ }).click()
    await page.getByRole('table', { name: 'Ausgewählte Dokumente' }).waitFor()
    await expect.poll(() => page.locator('body').innerText()).toContain('Foto.png')
    await shot('1-dokumente')
  })

  it('asks for a project and makes its folders in the standard folders', async () => {
    await page.getByRole('button', { name: 'Namen scannen' }).click()
    const dialog = page.getByRole('dialog', { name: 'Neues Projekt' })
    await dialog.getByLabel('Name des Projekts').fill('Fall 14/2026')
    expect(await dialog.locator('.path').allInnerTexts()).toEqual([
      join(standard.anonymized, 'Fall 14-2026'), join(standard.restored, 'Fall 14-2026'),
    ])
    await shot('1-neues-projekt')
    expect(await exists(standard.anonymized)).toBe(false)
  })

  it('finds the persons, also after a double click', async () => {
    const button = (await page.getByRole('button', { name: 'Erstellen und scannen' }).boundingBox())!
    const click = () => page.mouse.click(button.x + button.width / 2, button.y + button.height / 2)
    await click()
    await page.waitForTimeout(250)
    await click()
    await page.getByRole('heading', { name: 'Namen prüfen' }).waitFor({ timeout: 120_000 })
    await shot('2-pruefen')
    expect(await page.locator('body').innerText()).not.toContain('Sprachmodell war nicht verfügbar')
    const names = await page.locator('.person input[type="text"], .person input:not([type])').evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value))
    for (const name of ['Zgraggen', 'Martina', 'Sivakumaran', 'Thivyan', 'Hoxhaj', 'Besa']) expect(names).toContain(name)
    expect(names).not.toContain('Parkinson')
    expect(names).not.toContain('Beck')
  })

  it('asks before the list of names is lost', async () => {
    await answerQuestions(0)
    await app.evaluate((electron) => electron.app.quit())
    await expect.poll(questions).toEqual(['Die Namensliste ist noch nicht verwendet worden. Trotzdem beenden?'])
    expect(await page.getByRole('heading', { name: 'Namen prüfen' }).isVisible()).toBe(true)
    await answerQuestions(1)
  })

  it('writes anonymised copies in all formats', async () => {
    await page.getByRole('button', { name: /Dokumente? anonymisieren$/ }).click()
    await page.getByRole('heading', { name: /anonymisiert/ }).waitFor({ timeout: 120_000 })
    await shot('3-resultat')
    const { folders, persons, files } = await savedProject('Fall 14/2026')
    expect(folders).toEqual({ anonymized: join(standard.anonymized, 'Fall 14-2026'), restored: join(standard.restored, 'Fall 14-2026') })
    const copies = await filesIn(folders.anonymized)
    expect(copies.length).toBe(files.length)
    expect(files.map((file) => file.source.split('.').at(-1)).sort())
      .toEqual(['csv', 'doc', 'docx', 'docx', 'html', 'ods', 'odt', 'pdf', 'pdf', 'pdf', 'pptx', 'rtf', 'txt', 'xlsx'])
    expect(persons.every((person) => person.occurrences.length === 0)).toBe(true)
    for (const copy of copies) {
      const words = new Set(splitWords(`${copy.slice(folders.anonymized.length)}\n${await textOf(copy)}`).map((word) => word.key))
      for (const name of NAMES) expect(words, `${name} in ${copy}`).not.toContain(fold(name))
    }
  })

  it('restores the copies into the folder of the project', async () => {
    const { folders, persons, files, title } = await savedProject('Fall 14/2026')
    const martina = persons.find((person) => person.first === 'Martina')!
    const summary = join(folder, 'Zusammenfassung.txt')
    await writeFile(summary, `Frau ${martina.fakeLast} (${martina.fakeFirst}) macht Fortschritte. ${martina.fakeLast}s Schlaf ist besser.`)
    await openScreen('Zurückführen')
    await chooseNext([...files.map((file) => file.output), summary])
    await page.getByRole('button', { name: /Dateien auswählen/ }).last().click()
    await page.getByRole('heading', { name: /zurückgeführt/ }).waitFor({ timeout: 120_000 })
    await shot('4-zurueckfuehren')
    expect(await page.locator('.outcome').filter({ hasText: `Projekt «${title}»` }).count()).toBe(files.length + 1)

    expect(await readFile(join(folders.restored, 'Zusammenfassung (zurückgeführt).txt'), 'utf8'))
      .toBe('Frau Zgraggen (Martina) macht Fortschritte. Zgraggens Schlaf ist besser.')
    expect((await filesIn(folders.anonymized)).sort()).toEqual(files.map((file) => file.output).sort())
    const restored = await filesIn(folders.restored)
    expect(restored).toHaveLength(files.length + 1)
    const note = restored.find((path) => basename(path).startsWith('Notiz'))!
    expect(await readFile(note, 'utf8')).toBe(TEXT)
    const word = restored.find((path) => basename(path).startsWith('Bericht Zgraggen Martina'))!
    expect(await textOf(word)).toBe((await textOf(join(documents, 'Familie Zgraggen/Bericht Zgraggen Martina.docx'))).replace('Zgragen', 'Zgraggen'))
  })

  it('renames a project together with its folders', async () => {
    await openScreen('Projekte')
    await page.getByRole('list', { name: 'Projekte' }).waitFor()
    await shot('5-projekte')
    const title = page.getByRole('textbox', { name: 'Name des Projekts' })
    await title.fill('Fall 15')
    await title.press('Enter')
    await expect.poll(() => page.locator('.project-folders .path').allInnerTexts())
      .toEqual([join(standard.anonymized, 'Fall 15'), join(standard.restored, 'Fall 15')])
    expect(await readdir(standard.anonymized)).toEqual(['Fall 15'])
    for (const { output } of (await savedProject('Fall 15')).files) expect(await exists(output), output).toBe(true)
  })

  it('remembers names that are never anonymised', async () => {
    await openScreen('Nie anonymisieren')
    await page.getByLabel(/Namen hinzufügen, getrennt/).fill('Besa Hoxhaj')
    await page.getByRole('button', { name: 'Hinzufügen', exact: true }).last().click()
    await expect.poll(() => readFile(join(userData, 'never.json'), 'utf8').catch(() => '')).toContain('Besa Hoxhaj')
    await shot('6-nie')
  })

  it('says which names were left and scans a changed document again', async () => {
    const later = join(folder, 'Nachtrag')
    await mkdir(later)
    await writeFile(join(later, 'Brief.txt'), 'Frau Verena Aeschlimann kam mit Herrn Kwabena Boateng. Herr Boateng ist gesund.\n')
    await writeFile(join(later, 'Notiz.txt'), 'Frau Verena Aeschlimann schläft gut.\n')
    const elsewhere = join(folder, 'Server')
    await openScreen('Projekte')
    await page.getByRole('button', { name: 'Neues Projekt …' }).click()
    await page.getByRole('dialog').getByLabel('Name des Projekts').fill('Nachtrag')
    await chooseBaseFolder('Anonymisierte Dateien', elsewhere)
    await chooseBaseFolder('Zurückgeführte Dateien', elsewhere)
    await shot('7-andere-ordner')
    await page.getByRole('button', { name: 'Erstellen', exact: true }).click()
    await page.getByRole('article', { name: 'Nachtrag' }).getByRole('button', { name: 'Dokumente hinzufügen …' }).click()
    await page.getByRole('heading', { name: 'Dokumente für das Projekt «Nachtrag» hierher ziehen' }).waitFor()
    await chooseNext([later])
    await page.getByRole('button', { name: /Dateien auswählen/ }).first().click()
    await page.getByRole('button', { name: 'Namen scannen' }).click()
    await page.getByRole('heading', { name: 'Namen prüfen' }).waitFor({ timeout: 120_000 })
    await page.getByLabel('Kwabena Boateng anonymisieren').uncheck()
    await writeFile(join(later, 'Notiz.txt'), 'Frau Verena Aeschlimann schläft gut. Nachtrag: Herr Thivyan Sivakumaran rief an.\n')
    await page.getByRole('button', { name: /Dokumente? anonymisieren$/ }).click()
    await page.getByRole('heading', { name: '1 von 2 Dokumenten anonymisiert' }).waitFor()
    await shot('8-nicht-alle')
    expect(await page.locator('main:not([hidden])').innerText()).toContain('weil er nicht ausgewählt war: Kwabena Boateng')

    await page.getByRole('button', { name: 'Dokument neu scannen' }).click()
    await page.getByRole('heading', { name: 'Namen prüfen' }).waitFor({ timeout: 120_000 })
    await page.getByRole('button', { name: /Dokumente? anonymisieren$/ }).click()
    await page.getByRole('heading', { name: '1 Dokument anonymisiert' }).waitFor()
    const added = await savedProject('Nachtrag')
    expect(added.folders).toEqual({ anonymized: join(elsewhere, 'Nachtrag', 'Anonymisiert'), restored: join(elsewhere, 'Nachtrag', 'Zurückgeführt') })
    expect((await filesIn(elsewhere)).sort()).toEqual(added.files.map((file) => file.output).sort())
    expect(added.files.map((file) => basename(file.source)).sort()).toEqual(['Brief.txt', 'Notiz.txt'])
    const note = added.files.find((file) => file.source.endsWith('Notiz.txt'))!.output
    expect(await readFile(note, 'utf8')).not.toMatch(/Verena|Aeschlimann|Thivyan|Sivakumaran/)
  })

  it('ran without errors in the window', () => {
    expect(consoleErrors).toEqual([])
  })
})
