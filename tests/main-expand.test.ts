import { mkdir, mkdtemp, open, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isOutputFolder } from '../src/core/output-folder'
import type { ProjectSummary } from '../src/core/types'
import { expand as expandFor } from '../src/main/expand'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'anonymisierer-expand-'))
})
afterEach(() => rm(root, { recursive: true, force: true }))

const expand = (paths: string[]) => expandFor(paths, 'anonymize', [])

async function create(...files: string[]): Promise<void> {
  for (const file of files) {
    await mkdir(dirname(join(root, file)), { recursive: true })
    await writeFile(join(root, file), 'Inhalt')
  }
}

describe('expand', () => {
  it('walks folders in natural order and keeps their inner structure', async () => {
    await create('Akten/Bericht 10.docx', 'Akten/Bericht 2.docx', 'Akten/2025/Test/a.PDF', 'einzeln.txt')
    const { files, rejected } = await expand([join(root, 'Akten'), join(root, 'einzeln.txt')])
    expect(files.map(({ relative }) => relative)).toEqual(['2025/Test/a.PDF', 'Bericht 2.docx', 'Bericht 10.docx', 'einzeln.txt'])
    expect(files[0]).toEqual({ path: join(root, 'Akten', '2025', 'Test', 'a.PDF'), relative: '2025/Test/a.PDF', size: 6 })
    expect(rejected).toEqual([])
  })

  it('lists a file only once', async () => {
    await create('Akten/a.docx')
    const file = join(root, 'Akten', 'a.docx')
    const { files } = await expand([file, join(root, 'Akten'), file])
    expect(files).toEqual([{ path: file, relative: 'a.docx', size: 6 }])
  })

  it('ignores hidden and system files inside folders', async () => {
    await create('Akten/.DS_Store', 'Akten/.versteckt/a.docx', 'Akten/~$a.docx', 'Akten/.~lock.a.odt#', 'Akten/Thumbs.db', 'Akten/a.docx')
    const { files, rejected } = await expand([join(root, 'Akten')])
    expect(files.map(({ relative }) => relative)).toEqual(['a.docx'])
    expect(rejected).toEqual([])
  })

  it('explains what cannot be processed', async () => {
    await create(
      'Akten/Foto.jpg',
      'Akten/Programm.app/Contents/Info.txt',
      'Akten/Brief.pages/index.txt',
      'Akten/Notiz.rtfd/TXT.rtf',
      'Akten/.Bericht.docx.icloud',
      'Akten/Anonymisiert 2026-01-02 03.04 (2)/a.docx',
      'Akten/Zurückgeführt 2026-01-02 03.04/a.docx',
      'Akten/a.docx',
      '~$b.docx',
    )
    await writeFile(join(root, 'Akten', 'leer.txt'), '')
    const { files, rejected } = await expand([join(root, 'Akten'), join(root, '~$b.docx'), join(root, 'fehlt.docx'), 'relativ.docx'])
    expect(files.map(({ relative }) => relative)).toEqual(['a.docx'])
    const messages = Object.fromEntries(rejected.map(({ file, message }) => [file, message]))
    expect(messages).toEqual({
      'Foto.jpg': expect.stringContaining('Bilder enthalten keinen lesbaren Text'),
      'Programm.app': 'Programme und Pakete können nicht verarbeitet werden.',
      'Brief.pages': expect.stringContaining('Pages-Dokumente'),
      'Notiz.rtfd': expect.stringContaining('RTFD-Pakete'),
      'Bericht.docx': expect.stringContaining('iCloud'),
      'Anonymisiert 2026-01-02 03.04 (2)': 'Übersprungen: Der Ordner enthält anonymisierte Dokumente eines früheren Durchlaufs.',
      'Zurückgeführt 2026-01-02 03.04': 'Übersprungen: Der Ordner enthält zurückgeführte Dokumente eines früheren Durchlaufs.',
      'leer.txt': 'Die Datei ist leer.',
      '~$b.docx': expect.stringContaining('Sperrdatei'),
      'fehlt.docx': 'Die Datei oder der Ordner wurde nicht gefunden.',
      'relativ.docx': 'Der Speicherort der Datei ist nicht bekannt.',
    })
    expect(rejected).toHaveLength(11)
  })

  it('accepts the folder of an earlier run if it is dropped itself', async () => {
    await create('Anonymisiert 2026-01-02 03.04/a.docx')
    const { files } = await expand([join(root, 'Anonymisiert 2026-01-02 03.04')])
    expect(files.map(({ relative }) => relative)).toEqual(['a.docx'])
  })

  it('rejects files above 100 MB and accepts exactly 100 MB', async () => {
    for (const [name, size] of [['gross.txt', 100 * 1024 * 1024 + 1], ['passt.txt', 100 * 1024 * 1024]] as const) {
      const handle = await open(join(root, name), 'w')
      await handle.truncate(size)
      await handle.close()
    }
    const { files, rejected } = await expand([root])
    expect(files.map(({ relative }) => relative)).toEqual(['passt.txt'])
    expect(rejected).toEqual([{ file: 'gross.txt', message: 'Die Datei ist grösser als 100 MB.' }])
  })

  it('ends loops of links', async () => {
    await create('Akten/innen/a.docx')
    await symlink(join(root, 'Akten'), join(root, 'Akten', 'innen', 'zurück'), 'junction')
    const { files, rejected } = await expand([join(root, 'Akten')])
    expect(files.map(({ relative }) => relative)).toEqual(['innen/a.docx'])
    expect(rejected).toEqual([])
  })

  it('composes umlauts in relative paths but keeps the real path', async () => {
    await create('Mu\u0308ller.docx')
    const { files } = await expand([root])
    expect(files[0]).toMatchObject({ path: join(root, 'Mu\u0308ller.docx'), relative: 'M\u00fcller.docx' })
  })
})

describe('folders the app has written', () => {
  const project = (): ProjectSummary => ({
    id: 'p', title: 'Fall 1', createdAt: '', personCount: 0, fileCount: 0,
    folders: { anonymized: join(root, 'Ablage', 'Anonymisiert', 'Fall 1'), restored: join(root, 'Ablage', 'Zurückgeführt', 'Fall 1') },
  })

  beforeEach(() => create('Ablage/Anonymisiert/Fall 1/a.docx', 'Ablage/Zurückgeführt/Fall 1/b.docx', 'Ablage/c.docx', 'Ablage/Anonymisiert 2026-01-02 03.04/d.docx'))

  it('are left out when anonymising', async () => {
    const { files, rejected } = await expandFor([join(root, 'Ablage')], 'anonymize', [project()])
    expect(files.map(({ relative }) => relative)).toEqual(['c.docx'])
    expect(rejected).toContainEqual({ file: 'Anonymisiert/Fall 1', message: 'Übersprungen: Der Ordner enthält anonymisierte Dokumente des Projekts «Fall 1».' })
    expect(rejected).toHaveLength(3)
  })

  it('are the ones to restore, apart from those that are restored already', async () => {
    const { files, rejected } = await expandFor([join(root, 'Ablage')], 'restore', [project()])
    expect(files.map(({ relative }) => relative).sort()).toEqual(['Anonymisiert 2026-01-02 03.04/d.docx', 'Anonymisiert/Fall 1/a.docx', 'c.docx'])
    expect(rejected).toEqual([{ file: 'Zurückgeführt/Fall 1', message: 'Übersprungen: Der Ordner enthält zurückgeführte Dokumente des Projekts «Fall 1».' }])
  })

  it('of version 1.0 are recognised by their exact name only', () => {
    expect(isOutputFolder('Anonymisiert 2026-01-02 03.04')).toBe(true)
    expect(isOutputFolder('Anonymisiert 2026-01-02 03.04 (12)')).toBe(true)
    expect(isOutputFolder('Zurückgeführt 2026-01-02 03.04')).toBe(true)
    expect(isOutputFolder('Anonymisiert')).toBe(false)
    expect(isOutputFolder('Anonymisiert 2026-01-02 03.04 Kopie')).toBe(false)
  })
})
