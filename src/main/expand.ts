/** Turns dropped files and folders into the list of documents to process. */
import { readdir, realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import { extensionOf, rejectionReason } from '../core/formats/index'
import { isOutputFolder } from '../core/output-folder'
import type { FileProblem, ProjectSummary, SourceFile } from '../core/types'
import type { ExpandResult, Purpose } from '../shared/api'
import { serializeError, UserError } from '../shared/errors'

const MAX_FILE_SIZE = 100 * 1024 * 1024
/** Somebody who drops the whole disk by mistake must get an answer. */
const MAX_FILES = 10_000

/** Folders that Finder shows as one file. */
const PACKAGE_EXTENSIONS = new Set([
  '.app', '.pages', '.numbers', '.key', '.rtfd', '.bundle', '.framework', '.plugin', '.kext', '.pkg', '.workflow',
  '.photoslibrary', '.imovielibrary', '.musiclibrary', '.tvlibrary', '.fcpbundle', '.band', '.logicx', '.xcodeproj',
])
const DOCUMENT_PACKAGES = new Set(['.pages', '.numbers', '.key', '.rtfd'])
const SYSTEM_FILES = new Set(['thumbs.db', 'desktop.ini', 'icon\r'])
/** Placeholder of a document whose content has not been downloaded. */
const ICLOUD_PLACEHOLDER = /^\.(.+)\.icloud$/

export function isPackage(folderName: string): boolean {
  return PACKAGE_EXTENSIONS.has(extensionOf(folderName))
}

export async function expand(paths: readonly string[], purpose: Purpose, projects: readonly ProjectSummary[]): Promise<ExpandResult> {
  const walk = new Walk(purpose, await foldersToSkip(purpose, projects))
  for (const path of paths) {
    const name = basename(path)
    if (!isAbsolute(path)) walk.reject(path, 'Der Speicherort der Datei ist nicht bekannt.')
    else if (isLockFile(name)) walk.reject(name, 'Das ist nur eine temporäre Sperrdatei von Office.')
    else await walk.visit(path, name, null)
  }
  return { files: walk.files, rejected: walk.rejected }
}

/** Real path of the folders the app has written itself, with the reason to leave them out. */
async function foldersToSkip(purpose: Purpose, projects: readonly ProjectSummary[]): Promise<Map<string, string>> {
  const folders = new Map<string, string>()
  const add = async (folder: string, content: string, title: string) => {
    const real = await realpath(folder).catch(() => null)
    if (real) folders.set(real, `Übersprungen: Der Ordner enthält ${content} Dokumente des Projekts «${title}».`)
  }
  for (const { title, folders: own } of projects) {
    if (!own) continue
    if (purpose === 'anonymize') await add(own.anonymized, 'anonymisierte', title)
    await add(own.restored, 'zurückgeführte', title)
  }
  return folders
}

class Walk {
  readonly files: SourceFile[] = []
  readonly rejected: FileProblem[] = []
  /** Real paths; also ends loops of symbolic links. */
  readonly #seen = new Set<string>()
  readonly #purpose: Purpose
  readonly #skipped: ReadonlyMap<string, string>

  constructor(purpose: Purpose, skipped: ReadonlyMap<string, string>) {
    this.#purpose = purpose
    this.#skipped = skipped
  }

  reject(file: string, message: string): void {
    this.rejected.push({ file, message })
  }

  /** `relative`: path below the dropped folder, null for the dropped item itself. */
  async visit(path: string, name: string, relative: string | null): Promise<void> {
    const label = relative ?? name
    try {
      const info = await stat(path)
      const real = await realpath(path)
      if (this.#seen.has(real)) return
      this.#seen.add(real)
      const reason = relative === null ? undefined : this.#skipped.get(real)
      if (reason) this.reject(label, reason)
      else if (info.isDirectory()) await this.#visitFolder(path, name, relative)
      else if (info.isFile()) this.#visitFile(path, name, label, info.size)
      else this.reject(label, 'Das ist keine Datei.')
    } catch (error) {
      if (error instanceof UserError) throw error
      this.reject(label, serializeError(error).message)
    }
  }

  async #visitFolder(path: string, name: string, relative: string | null): Promise<void> {
    const extension = extensionOf(name)
    if (isPackage(name)) {
      const reason = DOCUMENT_PACKAGES.has(extension) ? rejectionReason(name) : null
      this.reject(relative ?? name, reason ?? 'Programme und Pakete können nicht verarbeitet werden.')
      return
    }
    if (relative !== null && isOutputFolder(name)) {
      const isAnonymised = name.startsWith('Anonymisiert')
      if (!isAnonymised || this.#purpose === 'anonymize') {
        const kind = isAnonymised ? 'anonymisierte' : 'zurückgeführte'
        this.reject(relative, `Übersprungen: Der Ordner enthält ${kind} Dokumente eines früheren Durchlaufs.`)
        return
      }
    }
    const children = (await readdir(path)).sort((a, b) => a.localeCompare(b, 'de', { numeric: true }))
    for (const child of children) {
      const childRelative = relative === null ? child : `${relative}/${child}`
      const placeholder = ICLOUD_PLACEHOLDER.exec(child)?.[1]
      if (placeholder) this.reject(placeholder, 'Die Datei liegt nur in iCloud. Bitte zuerst im Finder herunterladen.')
      else if (!isIgnored(child)) await this.visit(join(path, child), child, childRelative)
    }
  }

  #visitFile(path: string, name: string, label: string, size: number): void {
    const reason = rejectionReason(name) ?? sizeProblem(size)
    if (reason) this.reject(label, reason)
    // Finder may hand out decomposed umlauts; names inside paths must be found as well.
    else this.files.push({ path, relative: label.normalize('NFC'), size })
    if (this.files.length + this.rejected.length > MAX_FILES) {
      throw new UserError('Das sind mehr als 10 000 Dateien. Bitte einen kleineren Ordner wählen.')
    }
  }
}

function sizeProblem(size: number): string | null {
  if (size === 0) return 'Die Datei ist leer.'
  return size > MAX_FILE_SIZE ? 'Die Datei ist grösser als 100 MB.' : null
}

function isLockFile(name: string): boolean {
  return name.startsWith('~$') || name.startsWith('.~lock.')
}

function isIgnored(name: string): boolean {
  return name.startsWith('.') || isLockFile(name) || SYSTEM_FILES.has(name.toLowerCase())
}
