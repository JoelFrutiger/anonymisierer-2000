import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access, copyFile, mkdir, readdir, readFile, rename, rm } from 'node:fs/promises'
import { basename, dirname, join, relative } from 'node:path'
import { extensionOf } from '../core/formats/index'
import { isSamePath } from '../core/project-folders'
import type { AnonymizeResult, FileOutcome, Folders, Person, Project, ProjectFile } from '../core/types'
import type { AnonymizeRequest } from '../shared/api'
import { errorCode, UserError } from '../shared/errors'
import type { CallContext } from '../shared/rpc'
import type { EngineProcess } from './engine-process'
import { foldersFor, makeFolders, reasonFor } from './projects'
import type { Store } from './store'

export interface AnonymizeHost {
  store: Store
  engine: Pick<EngineProcess, 'call'>
  moveToTrash(path: string): Promise<void>
}

/**
 * The folder of a project also holds the copies of earlier runs. A run writes into a hidden
 * folder inside it, and only a complete one is taken over; whatever stops it before that
 * leaves nothing behind.
 */
const UNFINISHED = '.anonymisierer-'
/** Nothing else may be deleted that only looks similar. */
const UNFINISHED_FOLDER = /^\.anonymisierer-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/

export async function anonymize(
  { files, persons, projectId }: AnonymizeRequest,
  baseFolders: Folders,
  { store, engine, moveToTrash }: AnonymizeHost,
  context: CallContext,
): Promise<AnonymizeResult> {
  const never = await store.getNeverList()
  const known = await store.getProject(projectId)
  const folders = await foldersFor(store, known, baseFolders)
  await makeFolders(folders)
  context.signal.throwIfAborted()
  const unfinished = await createUnfinishedFolder(folders.anonymized)

  const before: Project = { ...known, folders }
  const update = (changes: Partial<Project>) => store.updateProject(projectId, (current) => ({ ...current, ...changes }))
  try {
    let outcome
    try {
      // Before the first file: a crash must never leave anonymised files without the names that belong to them.
      await update({ folders, persons: withEarlierRuns(persons, before), updatedAt: new Date().toISOString() })
      outcome = await engine.call('anonymize', { files, persons, never, outputDir: unfinished }, context)
    } catch (error) {
      await update(before)
      throw error
    }
    if (outcome.files.every((file) => file.output === null)) return { project: await update(before), files: outcome.files }

    // From here on there are copies in the folder of the project, so the names must stay whatever happens.
    const taken = await takeOver(outcome.files, unfinished, before, folders.anonymized, moveToTrash)
    if (taken.outcomes.every((file) => file.output === null)) return { project: await update(before), files: taken.outcomes }
    const project = await update({
      persons: withEarlierRuns(outcome.persons, before), files: taken.projectFiles, updatedAt: new Date().toISOString(),
    })
    return { project, files: taken.outcomes }
  } finally {
    await rm(unfinished, { recursive: true, force: true })
  }
}

async function createUnfinishedFolder(parent: string): Promise<string> {
  const folder = join(parent, `${UNFINISHED}${randomUUID()}`)
  try {
    // Only one run at a time, so others were left behind by a crash.
    const leftovers = (await readdir(parent, { withFileTypes: true })).filter((entry) => entry.isDirectory() && UNFINISHED_FOLDER.test(entry.name))
    await Promise.all(leftovers.map(({ name }) => rm(join(parent, name), { recursive: true, force: true })))
    await mkdir(folder)
    return folder
  } catch (error) {
    throw new UserError(reasonFor(parent, errorCode(error)))
  }
}

/** Moves the finished copies to their place. A new copy of the same document replaces the earlier one. */
async function takeOver(
  outcomes: FileOutcome[], unfinished: string, project: Project, folder: string, moveToTrash: AnonymizeHost['moveToTrash'],
): Promise<{ outcomes: FileOutcome[]; projectFiles: ProjectFile[] }> {
  let projectFiles = project.files
  const results: FileOutcome[] = []
  for (const outcome of outcomes) {
    if (outcome.output === null) {
      results.push(outcome)
      continue
    }
    const wanted = join(folder, relative(unfinished, outcome.output))
    let checksum: string
    let output: string
    try {
      checksum = checksumOf(await readFile(outcome.output))
      output = await copyToFreeName(outcome.output, wanted)
    } catch (error) {
      results.push({ ...outcome, output: null, replacements: 0, error: reasonFor(folder, errorCode(error)) })
      continue
    }
    // Only now, when the new copy is safe, can the earlier one go.
    const warnings = [...outcome.warnings]
    for (const earlier of project.files.filter((file) => file.source.normalize('NFC') === outcome.source.normalize('NFC'))) {
      // If the new copy got the name of an earlier one, that one was gone already.
      const note = isSamePath(earlier.output, output) ? { isGone: true, message: null } : await removeEarlierCopy(earlier, moveToTrash)
      if (note.message) warnings.unshift(note.message)
      if (note.isGone) projectFiles = projectFiles.filter((file) => file !== earlier)
    }
    output = await takeNameIfFree(output, wanted)
    projectFiles = [...projectFiles, { source: outcome.source, output, checksum }]
    results.push({ ...outcome, output, warnings })
  }
  return { outcomes: results, projectFiles }
}

/** An earlier copy can still contain a name that was missed, so it must not stay beside the new one. */
async function removeEarlierCopy({ output, checksum }: ProjectFile, moveToTrash: AnonymizeHost['moveToTrash']) {
  const name = basename(output)
  let content
  try {
    content = await readFile(output)
  } catch (error) {
    // Without its folder nobody knows: the drive may just not be connected.
    if (errorCode(error) === 'ENOENT' && (await exists(dirname(output)))) return { isGone: true, message: null }
    return { isGone: false, message: `Eine frühere Kopie in «${dirname(output)}» ist zurzeit nicht erreichbar und bleibt dort liegen.` }
  }
  if (checksum === undefined) return { isGone: false, message: `Eine frühere Kopie liegt noch in «${dirname(output)}».` }
  if (checksumOf(content) !== checksum) {
    return { isGone: false, message: `Die frühere Kopie «${name}» bleibt erhalten, weil sie seither bearbeitet wurde.` }
  }
  try {
    await moveToTrash(output)
    return { isGone: true, message: 'Ersetzt die frühere Kopie. Diese liegt im Papierkorb.' }
  } catch {
    return { isGone: false, message: `Die frühere Kopie «${name}» konnte nicht entfernt werden und liegt noch im Ordner.` }
  }
}

/** Never overwrites anything: takes "name (2)" if there is already a file with that name. */
async function copyToFreeName(source: string, target: string): Promise<string> {
  await mkdir(dirname(target), { recursive: true })
  const extension = extensionOf(basename(target))
  const stem = target.slice(0, target.length - extension.length)
  for (let number = 1; ; number++) {
    const candidate = number === 1 ? target : `${stem} (${number})${extension}`
    try {
      await copyFile(source, candidate, constants.COPYFILE_EXCL)
      return candidate
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw error
    }
  }
}

/** The earlier copy had the name of the new one, which is "name (2)" until then. */
async function takeNameIfFree(path: string, wanted: string): Promise<string> {
  if (path === wanted || (await exists(wanted))) return path
  return rename(path, wanted).then(() => wanted, () => path)
}

const exists = (path: string): Promise<boolean> => access(path).then(() => true, () => false)

function checksumOf(content: Uint8Array): string {
  return createHash('sha256').update(content).digest('hex')
}

/**
 * The copies of earlier runs still contain the replacement names of that time. Whoever was replaced
 * then stays in the project, even if the user has unticked, changed or removed the person since.
 */
function withEarlierRuns(persons: Person[], previous: Project): Person[] {
  const before = new Map(previous.persons.map((person) => [person.id, person]))
  const changed: Person[] = []
  const current = persons.map((person) => {
    const earlier = before.get(person.id)
    before.delete(person.id)
    if (!earlier?.enabled) return person
    if (!person.enabled) return earlier
    if (earlier.fakeFirst === person.fakeFirst && earlier.fakeLast === person.fakeLast) {
      return { ...person, count: earlier.count + person.count }
    }
    changed.push(earlierVersion(earlier, person))
    return person
  })
  return [...current, ...changed, ...before.values()]
}

/** A name that was corrected while its replacement stayed the same is corrected for the earlier copies as well. */
function earlierVersion(earlier: Person, current: Person): Person {
  return {
    ...earlier,
    id: randomUUID(),
    first: earlier.fakeFirst === current.fakeFirst ? current.first : earlier.first,
    last: earlier.fakeLast === current.fakeLast ? current.last : earlier.last,
  }
}
