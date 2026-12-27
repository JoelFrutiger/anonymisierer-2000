/** Projects and the two folders each of them owns. */
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, realpath, rename, rm, rmdir } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { baseFoldersOf, folderNameOf, hasSharedRoot, isSamePath, projectFolders, wayInside } from '../core/project-folders'
import type { Folders, Project } from '../core/types'
import type { NewProjectRequest } from '../shared/api'
import { errorCode, UserError } from '../shared/errors'
import type { Store } from './store'

export async function createProject(store: Store, { title, baseFolders }: NewProjectRequest): Promise<Project> {
  const freeTitle = await checkTitle(store, title)
  const folders = await findFreeFolders(store, freeTitle, baseFolders)
  await makeFolders(folders)
  const now = new Date().toISOString()
  const project: Project = {
    version: 1, id: randomUUID(), title: freeTitle, createdAt: now, updatedAt: now, persons: [], folders, files: [],
  }
  try {
    await store.saveProject(project)
  } catch (error) {
    await removeEmptyFolders(folders)
    throw error
  }
  return project
}

/** The name of the project is the name of its folders, so they change together. */
export async function renameProject(store: Store, id: string, title: string): Promise<void> {
  const project = await store.getProject(id)
  const freeTitle = await checkTitle(store, title, id)
  const { folders } = project
  if (folders === null || folderNameOf(freeTitle) === folderNameOf(project.title)) {
    await store.updateProject(id, (current) => ({ ...current, title: freeTitle, updatedAt: new Date().toISOString() }))
    return
  }
  const renamed = await findFreeFolders(store, freeTitle, baseFoldersOf(folders), project)
  const own = await Promise.all(rootsOf(folders).map(placeOf))
  const guest = (await claimedPlaces(await otherProjects(store, project))).find(({ place }) => own.some((root) => isSameOrBelow(place, root)))
  if (guest) throw new UserError(`Im Ordner dieses Projekts liegt auch der Ordner des Projekts «${guest.title}». Bitte zuerst dort die Ordner ändern.`)
  const undo = await moveFolders(rootsOf(folders), rootsOf(renamed))
  try {
    await store.updateProject(id, (current) => ({
      ...current,
      title: freeTitle,
      folders: renamed,
      files: current.files.map((file) => ({ ...file, output: movedPath(file.output, folders.anonymized, renamed.anonymized) })),
      updatedAt: new Date().toISOString(),
    }))
  } catch (error) {
    await undo()
    throw error
  }
}

/** Files that are already there stay where they are. */
export async function relocateProject(store: Store, id: string, baseFolders: Folders): Promise<void> {
  const project = await store.getProject(id)
  const folders = await findFreeFolders(store, project.title, baseFolders, project)
  await makeFolders(folders)
  await store.updateProject(id, (current) => ({ ...current, folders, updatedAt: new Date().toISOString() }))
  if (project.folders) await removeEmptyFolders(project.folders, folders)
}

export async function deleteProject(store: Store, id: string): Promise<void> {
  const { folders } = await store.getProject(id).catch(() => ({ folders: null }))
  await store.deleteProject(id)
  if (folders) await removeEmptyFolders(folders)
}

/** The folders of a project, also if it is one of version 1.0 that has none yet. Nothing is created. */
export async function foldersFor(store: Store, project: Project, baseFolders: Folders): Promise<Folders> {
  return project.folders ?? findFreeFolders(store, project.title, baseFolders, project)
}

/** The same for several projects: titles of version 1.0 can repeat, but every project gets a folder of its own. */
export async function withFolders(store: Store, projects: Project[], baseFolders: Folders): Promise<(Project & { folders: Folders })[]> {
  const complete: (Project & { folders: Folders })[] = []
  for (const project of projects) {
    const folders = project.folders ?? (await findFreeFolders(store, project.title, baseFolders, project, complete))
    complete.push({ ...project, folders })
  }
  return complete
}

export async function makeFolders({ anonymized, restored }: Folders): Promise<void> {
  for (const folder of [anonymized, restored]) {
    try {
      await mkdir(folder, { recursive: true })
    } catch (error) {
      throw new UserError(reasonFor(folder, errorCode(error)))
    }
  }
}

export function reasonFor(folder: string, code: string): string {
  const place = `«${basename(folder)}» in «${dirname(folder)}»`
  if (code === 'ENOSPC') return `Auf dem Datenträger ist kein Platz mehr frei für den Ordner ${place}.`
  return `Der Ordner ${place} kann nicht benutzt werden. Vielleicht fehlt der Zugriff oder der Datenträger ist nicht angeschlossen. Bitte einen anderen Ordner wählen.`
}

async function checkTitle(store: Store, title: string, ownId?: string): Promise<string> {
  const wanted = title.normalize('NFC').replace(/\s+/g, ' ').trim()
  if (wanted === '') throw new UserError('Bitte einen Namen für das Projekt eingeben.')
  const isTaken = (await store.allProjects()).some((project) => project.id !== ownId && keyOf(project.title) === keyOf(wanted))
  if (isTaken) throw new UserError(`Es gibt bereits ein Projekt «${wanted}».`)
  return wanted
}

const keyOf = (text: string): string => text.normalize('NFC').toLocaleLowerCase('de')

/**
 * A folder that already holds something belongs to somebody else: then "Name (2)" is used. No folder of a
 * project lies in another one: whoever passes on the anonymised copies must not pass on real names with them.
 * `unsaved` projects count as well.
 */
async function findFreeFolders(store: Store, title: string, base: Folders, own?: Project, unsaved: Project[] = []): Promise<Folders> {
  const others = await claimedPlaces([...(await otherProjects(store, own)), ...unsaved])
  const ownPlaces = own ? await claimedPlaces([own]) : []
  const basePlaces = await Promise.all([base.anonymized, base.restored].map(placeOf))
  const owner = [...others, ...ownPlaces].find(({ place }) => basePlaces.some((basePlace) => isSameOrBelow(basePlace, place)))
  if (owner) throw new UserError(`Der gewählte Ordner gehört zum Projekt «${owner.title}». Bitte einen anderen wählen.`)

  // One folder can be chosen twice under different paths.
  const distinct = basePlaces[0] === basePlaces[1] ? { anonymized: base.anonymized, restored: base.anonymized } : base
  const isFree = async (folder: string, place: string) =>
    !others.some((other) => isSameOrBelow(place, other.place) || isSameOrBelow(other.place, place))
    && (ownPlaces.some((mine) => mine.place === place) || (await isEmptyOrMissing(folder)))
  for (let number = 1; number < 1000; number++) {
    const name = folderNameOf(title)
    const folders = projectFolders(number === 1 ? name : `${name} (${number})`, distinct)
    const roots = rootsOf(folders)
    const places = await Promise.all(roots.map(placeOf))
    if (places.length === 2 && (isSameOrBelow(places[0]!, places[1]!) || isSameOrBelow(places[1]!, places[0]!))) continue
    const free = await Promise.all(roots.map((folder, index) => isFree(folder, places[index]!)))
    if (free.every(Boolean)) return folders
  }
  throw new UserError(reasonFor(base.anonymized, ''))
}

async function otherProjects(store: Store, own: Project | undefined): Promise<Project[]> {
  return (await store.allProjects()).filter((project) => project.id !== own?.id)
}

async function claimedPlaces(projects: Project[]): Promise<{ place: string; title: string }[]> {
  const claims = projects.flatMap(({ folders, title }) => (folders ? rootsOf(folders).map((folder) => ({ folder, title })) : []))
  return Promise.all(claims.map(async ({ folder, title }) => ({ place: await placeOf(folder), title })))
}

/** Equal for all paths of one folder: through a link, or in upper case on a disk that does not care. */
async function placeOf(path: string): Promise<string> {
  return keyOf(await realPathOf(resolve(path)))
}

/** Of a folder that does not exist yet, the part that does. */
async function realPathOf(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch {
    const parent = dirname(path)
    return parent === path ? path : join(await realPathOf(parent), basename(path))
  }
}

function isSameOrBelow(place: string, folder: string): boolean {
  return place === folder || place.startsWith(folder.endsWith(sep) ? folder : folder + sep)
}

/** The outermost folders that belong to the project alone. */
function rootsOf({ anonymized, restored }: Folders): string[] {
  return hasSharedRoot({ anonymized, restored }) ? [dirname(anonymized)] : [anonymized, restored]
}

/** Returns a function that puts everything back. */
async function moveFolders(from: string[], to: string[]): Promise<() => Promise<void>> {
  const moved: [from: string, to: string][] = []
  const undo = async () => {
    for (const [source, target] of moved.reverse()) await rename(target, source)
  }
  for (const [index, source] of from.entries()) {
    const target = to[index]!
    try {
      if (keyOf(source) !== keyOf(target)) await removeIfEmpty(target)
      await rename(source, target)
      moved.push([source, target])
    } catch (error) {
      // Somebody has deleted the folder: it is created again when it is needed.
      if (errorCode(error) === 'ENOENT') continue
      await undo()
      throw new UserError(`Der Ordner «${basename(source)}» konnte nicht umbenannt werden. Ist noch eine Datei daraus geöffnet?`)
    }
  }
  return undo
}

function movedPath(path: string, from: string, to: string): string {
  const way = wayInside(from, path)
  return way === null ? path : join(to, way)
}

/** Finder leaves this file in every folder it has shown. */
const FINDER_FILE = '.DS_Store'

async function isEmptyOrMissing(folder: string): Promise<boolean> {
  try {
    return (await readdir(folder)).every((name) => name === FINDER_FILE)
  } catch (error) {
    const code = errorCode(error)
    if (code === 'ENOENT') return true
    if (code === 'ENOTDIR') return false
    // Without access nobody knows whether it is empty.
    throw new UserError(reasonFor(folder, code))
  }
}

/** `kept`: folders that stay in use. */
async function removeEmptyFolders(folders: Folders, kept?: Folders): Promise<void> {
  const all = ({ anonymized, restored }: Folders) => [anonymized, restored, ...rootsOf({ anonymized, restored })]
  const inUse = kept ? all(kept) : []
  for (const folder of new Set(all(folders))) {
    if (!inUse.some((other) => isSamePath(other, folder))) await removeIfEmpty(folder)
  }
}

async function removeIfEmpty(folder: string): Promise<void> {
  if (!(await isEmptyOrMissing(folder).catch(() => false))) return
  await rm(join(folder, FINDER_FILE), { force: true })
  // It is no loss if an empty folder stays.
  await rmdir(folder).catch(() => undefined)
}
