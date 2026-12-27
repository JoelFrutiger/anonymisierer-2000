import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { baseFoldersOf, folderNameOf, projectFolders, wayInside } from '../src/core/project-folders'
import type { Folders, Project } from '../src/core/types'
import { createProject, deleteProject, foldersFor, relocateProject, renameProject, withFolders } from '../src/main/projects'
import { Store } from '../src/main/store'

let root: string
let store: Store
let base: Folders

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'anonymisierer-projects-'))
  store = new Store(join(root, 'userData'))
  base = { anonymized: join(root, 'Anonymisiert'), restored: join(root, 'Zurückgeführt') }
})
afterEach(() => rm(root, { recursive: true, force: true }))

const create = (title: string, baseFolders = base) => createProject(store, { title, baseFolders })

/** A project with one written copy. */
async function createWithCopy(title: string, baseFolders = base): Promise<Project> {
  const project = await create(title, baseFolders)
  const output = join(project.folders!.anonymized, 'Bericht.txt')
  await writeFile(output, 'Kopie')
  return store.updateProject(project.id, (current) => ({ ...current, files: [{ source: join(root, 'Bericht.txt'), output }] }))
}

describe('folder names', () => {
  it.each([
    ['Fall 2026-14', 'Fall 2026-14'],
    ['Müller/Meier: Teil 1?', 'Müller-Meier- Teil 1-'],
    ['  ..versteckt.. ', 'versteckt'],
    ['...', 'Projekt'],
    ['Mu\u0308ller', 'M\u00fcller'],
    ['x'.repeat(300), 'x'.repeat(100)],
  ])('%j becomes %j', (title, name) => {
    expect(folderNameOf(title)).toBe(name)
  })

  it('keeps both kinds of files apart if there is only one base folder', () => {
    const shared = { anonymized: '/Ablage', restored: '/Ablage/' }
    const folders = projectFolders('Fall 1', shared)
    expect(folders).toEqual({ anonymized: '/Ablage/Fall 1/Anonymisiert', restored: '/Ablage/Fall 1/Zurückgeführt' })
    expect(baseFoldersOf(folders)).toEqual({ anonymized: '/Ablage', restored: '/Ablage' })
  })

  it('takes upper and lower case for the same folder', () => {
    const folders = projectFolders('Fall 1', { anonymized: '/Users/anna/Ablage', restored: '/Users/anna/ablage' })
    expect(folders.restored).toBe('/Users/anna/Ablage/Fall 1/Zurückgeführt')
    expect(wayInside('/A/Fall 1', '/a/fall 1/Unter/b.txt')).toBe('Unter/b.txt')
    expect(wayInside('/A/Fall 1', '/A/Fall 10/b.txt')).toBeNull()
  })

  it('does not lose the root of a disk', () => {
    for (const base of [{ anonymized: '/', restored: '/tmp' }, { anonymized: 'C:\\', restored: 'D:\\' }]) {
      expect(baseFoldersOf(projectFolders('Fall 1', base))).toEqual(base)
    }
  })

  it('knows the way back to the base folders', () => {
    const separate = { anonymized: 'C:\\A', restored: 'D:\\Z\\R' }
    expect(baseFoldersOf(projectFolders('Fall 1', separate))).toEqual(separate)
  })
})

describe('creating a project', () => {
  it('makes a folder with its name in both base folders, which need not exist', async () => {
    const project = await create('  Fall   1 ')
    expect(project).toMatchObject({
      title: 'Fall 1', persons: [], files: [],
      folders: { anonymized: join(base.anonymized, 'Fall 1'), restored: join(base.restored, 'Fall 1') },
    })
    expect(existsSync(project.folders!.anonymized) && existsSync(project.folders!.restored)).toBe(true)
    expect(await store.getProject(project.id)).toEqual(project)
  })

  it('refuses an empty title and one that is already used', async () => {
    await expect(create('  ')).rejects.toThrow('Bitte einen Namen für das Projekt eingeben.')
    await create('Fall 1')
    await expect(create('fall 1')).rejects.toThrow('Es gibt bereits ein Projekt «fall 1».')
    expect(await store.listProjects()).toHaveLength(1)
  })

  it('leaves a folder alone that already holds something', async () => {
    await mkdir(join(base.anonymized, 'Fall 1'), { recursive: true })
    await writeFile(join(base.anonymized, 'Fall 1', 'fremd.txt'), 'x')
    const { folders } = await create('Fall 1')
    expect(folders).toEqual({ anonymized: join(base.anonymized, 'Fall 1 (2)'), restored: join(base.restored, 'Fall 1 (2)') })
  })

  it('uses an empty folder', async () => {
    await mkdir(join(base.anonymized, 'Fall 1'), { recursive: true })
    await writeFile(join(base.anonymized, 'Fall 1', '.DS_Store'), '')
    expect((await create('Fall 1')).folders!.anonymized).toBe(join(base.anonymized, 'Fall 1'))
  })

  it('does not share a folder with a title that only differs in forbidden characters', async () => {
    const [first, second] = [await create('Fall 1/2'), await create('Fall 1:2')]
    expect(second.folders!.anonymized).not.toBe(first.folders!.anonymized)
  })

  it('sees that two paths are one folder', async () => {
    await mkdir(base.anonymized)
    await symlink(base.anonymized, base.restored, 'junction')
    const { folders } = await create('Fall 1')
    expect(folders).toEqual(projectFolders('Fall 1', { anonymized: base.anonymized, restored: base.anonymized }))
  })

  it('never puts the folder with the real names into the one with the copies', async () => {
    const { folders } = await create('Fall 1', { anonymized: root, restored: join(root, 'Fall 1') })
    expect(folders).toEqual({ anonymized: join(root, 'Fall 1 (2)'), restored: join(root, 'Fall 1', 'Fall 1 (2)') })
  })

  it('refuses the folder of another project as a base', async () => {
    const { folders } = await create('Fall 1')
    for (const inside of [folders!.anonymized, join(folders!.anonymized, 'Unterordner')]) {
      await expect(create('Fall 2', { ...base, restored: inside })).rejects.toThrow('Der gewählte Ordner gehört zum Projekt «Fall 1».')
    }
    expect(await readdir(folders!.anonymized)).toEqual([])
  })

  it('leaves no project behind if the folder cannot be made', async () => {
    await writeFile(join(root, 'Datei'), 'x')
    const blocked = { anonymized: join(root, 'Datei'), restored: base.restored }
    await expect(create('Fall 1', blocked)).rejects.toThrow('Bitte einen anderen Ordner wählen.')
    expect(await store.listProjects()).toEqual([])
  })
})

describe('renaming a project', () => {
  it('renames both folders and follows the copies', async () => {
    const project = await createWithCopy('Familie Keller')
    await renameProject(store, project.id, 'Fall 7')
    const renamed = await store.getProject(project.id)
    expect(renamed).toMatchObject({ title: 'Fall 7', folders: projectFolders('Fall 7', base) })
    expect(renamed.files[0]!.output).toBe(join(base.anonymized, 'Fall 7', 'Bericht.txt'))
    expect(await readFile(renamed.files[0]!.output, 'utf8')).toBe('Kopie')
    expect(await readdir(base.anonymized)).toEqual(['Fall 7'])
    expect(await readdir(base.restored)).toEqual(['Fall 7'])
  })

  it('renames the common folder if there is only one base folder', async () => {
    const shared = { anonymized: root, restored: root }
    const project = await createWithCopy('Alt', shared)
    await renameProject(store, project.id, 'Neu')
    const { folders, files } = await store.getProject(project.id)
    expect(folders).toEqual(projectFolders('Neu', shared))
    expect(await readFile(files[0]!.output, 'utf8')).toBe('Kopie')
    expect(existsSync(join(root, 'Alt'))).toBe(false)
  })

  it('changes upper and lower case', async () => {
    const project = await createWithCopy('fall 7')
    await renameProject(store, project.id, 'Fall 7')
    expect(await readdir(base.anonymized)).toEqual(['Fall 7'])
  })

  it('refuses the title of another project and keeps everything', async () => {
    const project = await createWithCopy('Fall 1')
    await create('Fall 2')
    await expect(renameProject(store, project.id, 'FALL 2')).rejects.toThrow('Es gibt bereits ein Projekt')
    expect(await store.getProject(project.id)).toEqual(project)
  })

  it('does not carry away the folder of another project', async () => {
    const project = await createWithCopy('Fall 1')
    const inside = join(project.folders!.anonymized, 'Fall 2')
    const other = await create('Fall 2')
    await store.updateProject(other.id, (current) => ({ ...current, folders: { ...current.folders!, restored: inside } }))
    await expect(renameProject(store, project.id, 'Fall 3')).rejects.toThrow('liegt auch der Ordner des Projekts «Fall 2»')
    expect(existsSync(project.folders!.anonymized)).toBe(true)
  })

  it('works if somebody has deleted a folder', async () => {
    const project = await createWithCopy('Fall 1')
    await rm(project.folders!.restored, { recursive: true })
    await renameProject(store, project.id, 'Fall 2')
    expect((await store.getProject(project.id)).folders).toEqual(projectFolders('Fall 2', base))
    expect(await readdir(base.anonymized)).toEqual(['Fall 2'])
  })
})

describe('other folders and the end of a project', () => {
  it('leaves written files where they are and cleans up empty folders', async () => {
    const project = await createWithCopy('Fall 1')
    const other = { anonymized: join(root, 'Server'), restored: join(root, 'Tresor') }
    await relocateProject(store, project.id, other)
    const { folders, files } = await store.getProject(project.id)
    expect(folders).toEqual(projectFolders('Fall 1', other))
    expect(files).toEqual(project.files)
    expect(existsSync(files[0]!.output)).toBe(true)
    expect(await readdir(base.restored)).toEqual([])
  })

  it('keeps the folder that did not change, even if it is empty', async () => {
    const project = await create('Fall 1')
    await relocateProject(store, project.id, { ...base, anonymized: join(root, 'Server') })
    expect(existsSync(project.folders!.restored)).toBe(true)
    expect(existsSync(project.folders!.anonymized)).toBe(false)
  })

  it('stays in its folder if the same base folders are chosen again', async () => {
    const project = await createWithCopy('Fall 1')
    await relocateProject(store, project.id, base)
    expect((await store.getProject(project.id)).folders).toEqual(project.folders)
  })

  it('deletes the names and empty folders, but no file', async () => {
    const project = await createWithCopy('Fall 1')
    await deleteProject(store, project.id)
    expect(await store.listProjects()).toEqual([])
    expect(await readdir(project.folders!.anonymized)).toEqual(['Bericht.txt'])
    expect(await readdir(base.restored)).toEqual([])
  })
})

describe('projects of version 1.0', () => {
  it('get folders of their own that are not those of another project', async () => {
    const old = { version: 1, id: 'alt', title: 'Bericht', createdAt: '', updatedAt: '', persons: [], outputDir: '/alt', files: [] }
    await store.saveProject(old as unknown as Project)
    const loaded = await store.getProject('alt')
    expect(loaded.folders).toBeNull()
    expect(await foldersFor(store, loaded, base)).toEqual(projectFolders('Bericht', base))
    await store.updateProject('alt', (current) => ({ ...current, title: 'Fall 1' }))
    await create('Bericht')
    await store.updateProject('alt', (current) => ({ ...current, title: 'Bericht' }))
    expect(await foldersFor(store, await store.getProject('alt'), base)).toEqual(projectFolders('Bericht (2)', base))
    expect(existsSync(join(base.anonymized, 'Bericht (2)'))).toBe(false)
  })

  it('do not share a folder if several with the same title get theirs at once', async () => {
    const { folders, ...known } = await create('Neu')
    const old = ['a', 'b'].map((id): Project => ({ ...known, id, title: 'Bericht', folders: null }))
    for (const project of old) await store.saveProject(project)
    expect((await withFolders(store, [{ ...known, folders }, ...old], base)).map((project) => project.folders))
      .toEqual([folders, projectFolders('Bericht', base), projectFolders('Bericht (2)', base)])
  })
})
