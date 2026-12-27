/** Projects, settings and the never-anonymise list as JSON files below one folder. */
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, open, readFile, readdir, rename, rm } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { Folders, Person, Project, ProjectFile, ProjectSummary } from '../core/types'
import { errorCode, UserError } from '../shared/errors'

const MAPPING_FILE = /^([a-z0-9-]+)\.json$/
/** The base folder is shared with Chromium, so only our own files may match. */
const TEMPORARY_FILE = /\.json\.[0-9a-f-]{36}\.tmp$/

export function isProjectId(value: string): boolean {
  return /^[a-z0-9-]{1,64}$/.test(value)
}

export class Store {
  readonly #baseDir: string
  readonly #projectsDir: string
  readonly #neverFile: string
  readonly #settingsFile: string
  /** End of the queue of writes; every write waits for the one before it. */
  #lastWrite: Promise<unknown> = Promise.resolve()
  #foldersReady = false

  constructor(baseDir: string) {
    this.#baseDir = baseDir
    // The name is from version 1.0.
    this.#projectsDir = join(baseDir, 'mappings')
    this.#neverFile = join(baseDir, 'never.json')
    this.#settingsFile = join(baseDir, 'settings.json')
  }

  /** Newest first. Damaged files are left out and stay on the disk. */
  async listProjects(): Promise<ProjectSummary[]> {
    const projects = await this.allProjects()
    return projects.map(summaryOf)
  }

  async allProjects(): Promise<Project[]> {
    const names = await readdir(this.#projectsDir).catch((error: unknown) => {
      if (errorCode(error) === 'ENOENT') return []
      throw error
    })
    const ids = names.flatMap((name) => MAPPING_FILE.exec(name)?.[1] ?? [])
    const projects = await Promise.all(ids.map((id) => this.#readProject(id).catch(() => null)))
    return projects
      .filter((project) => project !== null)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.title.localeCompare(b.title, 'de'))
  }

  async getProject(id: string): Promise<Project> {
    try {
      return await this.#readProject(id)
    } catch (error) {
      if (errorCode(error) === 'ENOENT') throw new UserError('Dieses Projekt gibt es nicht mehr.')
      if (error instanceof SyntaxError) throw new UserError('Dieses Projekt ist beschädigt und kann nicht gelesen werden.')
      throw error
    }
  }

  async saveProject(project: Project): Promise<void> {
    const file = this.#projectFile(project.id)
    await this.#enqueue(() => this.#write(file, withoutExcerpts(project)))
  }

  /** Reads, changes and writes without another write in between. */
  async updateProject(id: string, change: (current: Project) => Project): Promise<Project> {
    return this.#enqueue(async () => {
      const project = withoutExcerpts(change(await this.getProject(id)))
      await this.#write(this.#projectFile(id), project)
      return project
    })
  }

  async deleteProject(id: string): Promise<void> {
    const file = this.#projectFile(id)
    await this.#enqueue(() => rm(file, { force: true }))
  }

  /** Standard folders for new projects, null as long as the user has not chosen any. */
  async getBaseFolders(): Promise<Folders | null> {
    try {
      const settings = JSON.parse(await readFile(this.#settingsFile, 'utf8')) as { baseFolders?: unknown } | null
      return isFolders(settings?.baseFolders) ? settings.baseFolders : null
    } catch (error) {
      if (errorCode(error) === 'ENOENT' || error instanceof SyntaxError) return null
      throw error
    }
  }

  async setBaseFolders(baseFolders: Folders): Promise<void> {
    await this.#enqueue(() => this.#write(this.#settingsFile, { baseFolders }))
  }

  async getNeverList(): Promise<string[]> {
    return (await this.#readNeverList()) ?? []
  }

  async setNeverList(names: string[]): Promise<string[]> {
    const list = normaliseNames(names)
    await this.#enqueue(async () => {
      if ((await this.#readNeverList()) === null) {
        await rename(this.#neverFile, join(this.#baseDir, `never.beschaedigt-${randomUUID()}.json`))
      }
      await this.#write(this.#neverFile, list)
    })
    return list
  }

  /** null = the file is there but damaged. */
  async #readNeverList(): Promise<string[] | null> {
    try {
      const list: unknown = JSON.parse(await readFile(this.#neverFile, 'utf8'))
      return Array.isArray(list) && list.every((name) => typeof name === 'string') ? list : null
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return []
      if (error instanceof SyntaxError) return null
      throw error
    }
  }

  /** The only place where an id becomes a path. */
  #projectFile(id: string): string {
    if (!isProjectId(id)) throw new UserError('Ungültiges Projekt.')
    return join(this.#projectsDir, `${id}.json`)
  }

  async #readProject(id: string): Promise<Project> {
    const project: unknown = JSON.parse(await readFile(this.#projectFile(id), 'utf8'))
    if (!isProject(project) || project.id !== id) throw new SyntaxError('Not a project')
    return { ...project, folders: isFolders(project.folders) ? project.folders : null }
  }

  #enqueue<Result>(write: () => Promise<Result>): Promise<Result> {
    const result = this.#lastWrite.then(async () => {
      if (!this.#foldersReady) await this.#prepareFolders()
      this.#foldersReady = true
      return write()
    })
    this.#lastWrite = result.catch(() => undefined)
    return result
  }

  async #prepareFolders(): Promise<void> {
    await mkdir(this.#projectsDir, { recursive: true, mode: 0o700 })
    await chmod(this.#projectsDir, 0o700)
    // Left behind by a crash between writing and renaming; they hold real names.
    for (const folder of [this.#baseDir, this.#projectsDir]) {
      const leftovers = (await readdir(folder)).filter((name) => TEMPORARY_FILE.test(name))
      await Promise.all(leftovers.map((name) => rm(join(folder, name), { force: true })))
    }
  }

  /** The file is either the old one or the new one, never a part of it, even after a power cut. */
  async #write(file: string, content: unknown): Promise<void> {
    const temporary = `${file}.${randomUUID()}.tmp`
    try {
      const handle = await open(temporary, 'wx', 0o600)
      try {
        await handle.writeFile(JSON.stringify(content, null, 2), 'utf8')
        await handle.sync()
      } finally {
        await handle.close()
      }
      await rename(temporary, file)
    } catch (error) {
      await rm(temporary, { force: true })
      throw error
    }
  }
}

/** The excerpts are only for the review: no text from the documents gets onto the disk, not even for a moment. */
function withoutExcerpts(project: Project): Project {
  return { ...project, persons: project.persons.map((person) => ({ ...person, occurrences: [] })) }
}

export function summaryOf({ id, title, createdAt, folders, persons, files }: Project): ProjectSummary {
  return {
    id, title, createdAt, folders, personCount: persons.filter((person) => person.enabled).length, fileCount: files.length,
  }
}

function isFolders(value: unknown): value is Folders {
  const folders = value as Partial<Folders> | null | undefined
  return [folders?.anonymized, folders?.restored].every((folder) => typeof folder === 'string' && isAbsolute(folder))
}

/** Only what the app relies on, so that files of older versions stay readable. */
function isProject(value: unknown): value is Project {
  const project = value as Partial<Project> | null
  return (
    typeof project === 'object' &&
    project !== null &&
    project.version === 1 &&
    typeof project.id === 'string' &&
    typeof project.title === 'string' &&
    typeof project.createdAt === 'string' &&
    Array.isArray(project.persons) &&
    project.persons.every(isPerson) &&
    Array.isArray(project.files) &&
    project.files.every((file: Partial<ProjectFile> | null) => typeof file?.source === 'string' && typeof file.output === 'string')
  )
}

function isPerson(value: unknown): value is Person {
  const person = value as Partial<Person> | null
  return [person?.id, person?.first, person?.last, person?.fakeFirst, person?.fakeLast].every((text) => typeof text === 'string')
    && typeof person?.enabled === 'boolean' && Array.isArray(person.variants)
}

/** Names pasted from file names on a Mac may use decomposed umlauts. */
function normaliseNames(names: string[]): string[] {
  const byKey = new Map<string, string>()
  for (const name of names) {
    const clean = name.normalize('NFC').replace(/\s+/g, ' ').trim()
    const key = clean.toLocaleLowerCase('de')
    if (clean !== '' && !byKey.has(key)) byKey.set(key, clean)
  }
  return [...byKey.values()].sort((a, b) => a.localeCompare(b, 'de'))
}
