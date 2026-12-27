import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Project, Person } from '../src/core/types'
import { Store } from '../src/main/store'

const makePerson = (id: string, enabled = true): Person => ({
  id,
  first: 'Anna',
  last: 'Müller',
  gender: 'f',
  fakeFirst: 'Lea',
  fakeLast: 'Keller',
  enabled,
  confidence: 'high',
  reasons: [],
  count: 1,
  variants: [],
  occurrences: [],
})

const makeProject = (id: string, overrides: Partial<Project> = {}): Project => ({
  version: 1,
  id,
  title: `Titel ${id}`,
  createdAt: '2026-01-01T10:00:00.000Z',
  updatedAt: '2026-01-01T10:00:00.000Z',
  persons: [makePerson('p1')],
  folders: null,
  files: [],
  ...overrides,
})

let baseDir: string
let store: Store

beforeEach(async () => {
  baseDir = await mkdtemp(join(tmpdir(), 'anonymisierer-store-'))
  store = new Store(baseDir)
})
afterEach(() => rm(baseDir, { recursive: true, force: true }))

describe('projects', () => {
  it('starts empty without creating anything', async () => {
    expect(await store.listProjects()).toEqual([])
    expect(await readdir(baseDir)).toEqual([])
  })

  it('returns what was saved, umlauts included, also to a new instance', async () => {
    const project = makeProject('a-1')
    await store.saveProject(project)
    expect(await new Store(baseDir).getProject('a-1')).toEqual(project)
  })

  it('lists newest first and counts only replaced persons', async () => {
    await store.saveProject(makeProject('old', { createdAt: '2025-05-01T00:00:00.000Z' }))
    await store.saveProject(
      makeProject('new', {
        createdAt: '2026-05-01T00:00:00.000Z',
        persons: [makePerson('p1'), makePerson('p2', false)],
        files: [{ source: '/a', output: '/b' }],
      }),
    )
    expect(await store.listProjects()).toEqual([
      { id: 'new', title: 'Titel new', createdAt: '2026-05-01T00:00:00.000Z', folders: null, personCount: 1, fileCount: 1 },
      { id: 'old', title: 'Titel old', createdAt: '2025-05-01T00:00:00.000Z', folders: null, personCount: 1, fileCount: 0 },
    ])
  })

  it('skips damaged files and leaves them on the disk', async () => {
    await store.saveProject(makeProject('good'))
    const folder = join(baseDir, 'mappings')
    const damaged = {
      'cut.json': '{"version":1,"id":"cut","tit',
      'empty.json': '',
      'null.json': 'null',
      'future.json': JSON.stringify({ ...makeProject('future'), version: 2 }),
      'copy.json': JSON.stringify(makeProject('good')),
      'notizen.txt': 'hallo',
    }
    for (const [name, content] of Object.entries(damaged)) await writeFile(join(folder, name), content)
    expect((await store.listProjects()).map(({ id }) => id)).toEqual(['good'])
    await expect(store.getProject('cut')).rejects.toThrow('Dieses Projekt ist beschädigt')
    await expect(store.updateProject('cut', (project) => project)).rejects.toThrow('Dieses Projekt ist beschädigt')
    for (const [name, content] of Object.entries(damaged)) {
      expect(await readFile(join(folder, name), 'utf8')).toBe(content)
    }
  })

  it('serialises concurrent changes, so none is lost', async () => {
    await store.saveProject(makeProject('m', { title: '' }))
    const letters = [...'abcdefghijklmnopqrst']
    await Promise.all(letters.map((letter) => store.updateProject('m', (current) => ({ ...current, title: current.title + letter }))))
    expect((await store.getProject('m')).title).toBe(letters.join(''))
  })

  it('goes on writing after a failed write', async () => {
    const cyclic = makeProject('bad') as Project & { self?: unknown }
    cyclic.self = cyclic
    const failed = store.saveProject(cyclic)
    const saved = store.saveProject(makeProject('good'))
    await expect(failed).rejects.toThrow()
    await saved
    expect(await readdir(join(baseDir, 'mappings'))).toEqual(['good.json'])
  })

  it('leaves out a project with damaged persons, and keeps no text of the documents', async () => {
    const occurrences = [{ file: 'a.docx', before: 'Diagnose von ', match: 'Müller', after: '' }]
    const [person] = makeProject('m').persons
    await store.saveProject({ ...makeProject('m'), persons: [{ ...person!, occurrences }] })
    expect((await store.getProject('m')).persons[0]!.occurrences).toEqual([])
    await store.saveProject(makeProject('kaputt'))
    const file = join(baseDir, 'mappings', 'kaputt.json')
    await writeFile(file, JSON.stringify({ ...makeProject('kaputt'), persons: [null] }))
    expect((await store.listProjects()).map(({ id }) => id)).toEqual(['m'])
    expect(await readdir(join(baseDir, 'mappings'))).toContain('kaputt.json')
  })

  it('deletes', async () => {
    await store.saveProject(makeProject('m'))
    await store.deleteProject('m')
    await store.deleteProject('m')
    await expect(store.getProject('m')).rejects.toThrow('Dieses Projekt gibt es nicht mehr.')
  })

  it.each(['../never', '..\\never', 'a/b', '', 'A', 'a.b', 'ä', 'x'.repeat(65)])('refuses the id %j', async (id) => {
    await writeFile(join(baseDir, 'never.json'), '[]')
    await expect(store.getProject(id)).rejects.toThrow('Ungültiges Projekt.')
    await expect(store.deleteProject(id)).rejects.toThrow('Ungültiges Projekt.')
    await expect(store.saveProject(makeProject(id))).rejects.toThrow('Ungültiges Projekt.')
    expect(await readdir(baseDir)).toEqual(['never.json'])
  })

  it('removes its own temporary files of a crash, but nothing else', async () => {
    const folder = join(baseDir, 'mappings')
    await mkdir(folder)
    const leftover = 'm.json.0b0e7a52-6a0c-4d0e-9d0c-3f1f3c0c7a11.tmp'
    await writeFile(join(folder, leftover), '{')
    await writeFile(join(baseDir, 'chromium.tmp'), 'x')
    await store.saveProject(makeProject('m'))
    expect(await readdir(folder)).toEqual(['m.json'])
    expect((await readdir(baseDir)).sort()).toEqual(['chromium.tmp', 'mappings'])
  })

  it.skipIf(process.platform === 'win32')('keeps files private to the user', async () => {
    await store.saveProject(makeProject('m'))
    expect((await stat(join(baseDir, 'mappings'))).mode & 0o777).toBe(0o700)
    expect((await stat(join(baseDir, 'mappings', 'm.json'))).mode & 0o777).toBe(0o600)
  })
})

describe('standard folders', () => {
  it('are kept, and a damaged file counts as none', async () => {
    const folders = { anonymized: join(baseDir, 'A'), restored: join(baseDir, 'Z') }
    expect(await store.getBaseFolders()).toBeNull()
    await store.setBaseFolders(folders)
    expect(await new Store(baseDir).getBaseFolders()).toEqual(folders)
    for (const content of ['{"baseFol', '{}', '{"baseFolders":{"anonymized":"relativ","restored":"/x"}}', 'null']) {
      await writeFile(join(baseDir, 'settings.json'), content)
      expect(await store.getBaseFolders()).toBeNull()
    }
  })
})

describe('never list', () => {
  it('cleans, sorts and keeps the names', async () => {
    expect(await store.getNeverList()).toEqual([])
    const saved = await store.setNeverList([' Zoe  Meier ', 'Özil', '', 'özil', 'Berger'])
    expect(saved).toEqual(['Berger', 'Özil', 'Zoe Meier'])
    expect(await new Store(baseDir).getNeverList()).toEqual(saved)
  })

  it('keeps a damaged list aside instead of overwriting it', async () => {
    await writeFile(join(baseDir, 'never.json'), '["Berger", "Mei')
    expect(await store.getNeverList()).toEqual([])
    await store.setNeverList(['Keller'])
    expect(await store.getNeverList()).toEqual(['Keller'])
    const aside = (await readdir(baseDir)).find((name) => name.startsWith('never.beschaedigt-'))!
    expect(await readFile(join(baseDir, aside), 'utf8')).toBe('["Berger", "Mei')
  })
})
