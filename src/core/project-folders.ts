/** Where the files of a project lie. Plain strings only: the window uses this as well, for the preview. */
import type { Folders } from './types'

/** Characters that Finder, Windows or a network drive do not accept in a folder name. */
const FORBIDDEN = /[/\\:*?"<>|\p{Cc}]+/gu
const MAX_LENGTH = 100

/** The title as the name of a folder. */
export function folderNameOf(title: string): string {
  const name = title.normalize('NFC').replace(FORBIDDEN, '-').replace(/\s+/g, ' ').slice(0, MAX_LENGTH)
  // A leading dot would hide the folder, Windows drops dots and spaces at the end.
  return name.replace(/^[\s.]+|[\s.]+$/g, '') || 'Projekt'
}

/** One folder for the project in each base folder; two inside one if both base folders are the same. */
export function projectFolders(folderName: string, base: Folders): Folders {
  if (isSamePath(base.anonymized, base.restored)) {
    const shared = joinPath(base.anonymized, folderName)
    return { anonymized: joinPath(shared, 'Anonymisiert'), restored: joinPath(shared, 'Zurückgeführt') }
  }
  return { anonymized: joinPath(base.anonymized, folderName), restored: joinPath(base.restored, folderName) }
}

/** The folder of the project itself holds both, see `projectFolders`. */
export function hasSharedRoot({ anonymized, restored }: Folders): boolean {
  return isSamePath(parentOf(anonymized), parentOf(restored))
}

/** The base folders that `projectFolders` has started from. */
export function baseFoldersOf(folders: Folders): Folders {
  if (hasSharedRoot(folders)) {
    const base = parentOf(parentOf(folders.anonymized))
    return { anonymized: base, restored: base }
  }
  return { anonymized: parentOf(folders.anonymized), restored: parentOf(folders.restored) }
}

/** Upper and lower case are the same on the disk of a Mac. */
export function isSamePath(a: string, b: string): boolean {
  return wayInside(a, b) === ''
}

/** The way from a folder to something inside it, '' for the folder itself, null if it lies elsewhere. */
export function wayInside(folder: string, path: string): string | null {
  const [outer, inner] = [folder, path].map((text) => withoutEnd(text.normalize('NFC')).split(/[/\\]+/)) as [string[], string[]]
  const isInside = outer.every((segment, index) => segment.toLowerCase() === inner[index]?.toLowerCase())
  return isInside ? inner.slice(outer.length).join('/') : null
}

function joinPath(folder: string, name: string): string {
  return `${withoutEnd(folder)}${folder.includes('\\') ? '\\' : '/'}${name}`
}

function parentOf(path: string): string {
  const parent = withoutEnd(path).replace(/[/\\]+[^/\\]*$/, '')
  if (parent === '') return '/'
  return /^[a-z]:$/i.test(parent) ? `${parent}\\` : parent
}

export function withoutEnd(path: string): string {
  return path.replace(/[/\\]+$/, '')
}
