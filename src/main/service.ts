/** Everything the window can ask for, without Electron so that it can be tested. */
import { isSamePath } from '../core/project-folders'
import type { Folders, Project } from '../core/types'
import { AbortError, SCAN_NEEDED, UserError } from '../shared/errors'
import type { RemoteApi } from '../shared/ipc'
import type { CallContext } from '../shared/rpc'
import { anonymize } from './anonymize'
import type { EngineProcess } from './engine-process'
import { expand } from './expand'
import { createProject, deleteProject, withFolders, relocateProject, renameProject } from './projects'
import { type Store, summaryOf } from './store'

export interface ServiceHost extends Pick<RemoteApi, 'chooseFiles' | 'chooseFolder'> {
  store: Store
  engine: Pick<EngineProcess, 'call' | 'generation'>
  onProgress: CallContext['onProgress']
  showInFinder(path: string): Promise<void>
  moveToTrash(path: string): Promise<void>
  /** Proposed as long as the user has not chosen any other. */
  defaultFolders: Folders
  /** Keeps the computer from falling asleep until the returned function is called. */
  stayAwake(): () => void
}

/** What would be lost if the app was closed now. */
export type Loss = 'operation' | 'review'

export interface Service extends RemoteApi {
  lossOnQuit(): Loss | null
}

export function createService({ store, engine, onProgress, showInFinder, moveToTrash, defaultFolders, stayAwake, ...dialogs }: ServiceHost): Service {
  let running: { controller: AbortController; finished: Promise<unknown> } | null = null
  let hasUnusedReview = false
  /** Engine process that did the last scan. */
  let scannedBy: number | null = null
  /** Listed or written since the start; `reveal` shows nothing else. */
  const knownPaths = new Set<string>()

  /** Runs one long operation at a time, so that «Abbrechen» is never ambiguous. */
  async function exclusively<Result>(work: (context: CallContext) => Promise<Result>): Promise<Result> {
    if (running) throw new UserError('Es läuft bereits ein Vorgang. Bitte warten oder zuerst abbrechen.')
    const mayFallAsleep = stayAwake()
    const controller = new AbortController()
    const operation = work({ signal: controller.signal, onProgress })
    const current = { controller, finished: operation.catch(() => undefined) }
    running = current
    try {
      return await operation
    } finally {
      running = null
      mayFallAsleep()
    }
  }

  /** Folders must not move while files are being written into them. */
  function requireIdle(): void {
    if (running) throw new UserError('Das geht erst, wenn der laufende Vorgang fertig ist.')
  }

  const getBaseFolders = async (): Promise<Folders> => (await store.getBaseFolders()) ?? defaultFolders

  /** A new engine process knows neither the words of the documents nor whether they have changed since. */
  function requireScannedDocuments(): void {
    if (scannedBy !== engine.generation) throw new UserError(SCAN_NEEDED)
  }

  return {
    ...dialogs,

    async expand(paths, purpose) {
      const result = await expand(paths, purpose, await store.listProjects())
      for (const { path } of result.files) knownPaths.add(path)
      return result
    },

    scan: (files, projectId) =>
      exclusively(async (context) => {
        const { persons: known } = await store.getProject(projectId)
        const others = (await store.allProjects()).filter(({ id }) => id !== projectId)
        const request = { files, known, never: await store.getNeverList(), avoid: replacementNamesOf(others) }
        const result = await engine.call('scan', request, context)
        context.signal.throwIfAborted()
        scannedBy = engine.generation
        return result
      }),

    async review(persons) {
      requireScannedDocuments()
      return engine.call('review', { persons, never: await store.getNeverList() })
    },

    async suggest(suggestion) {
      requireScannedDocuments()
      return engine.call('suggest', { suggestion, never: await store.getNeverList() })
    },

    async addPerson(person) {
      requireScannedDocuments()
      return engine.call('addPerson', { person, never: await store.getNeverList() })
    },

    anonymize: (request) =>
      exclusively(async (context) => {
        requireScannedDocuments()
        const result = await anonymize(request, await getBaseFolders(), { store, engine, moveToTrash }, context)
        for (const path of pathsIn(result.project)) knownPaths.add(path)
        return result
      }),

    restore: ({ paths, projectId }) =>
      exclusively(async (context) => {
        const chosen = projectId === null ? await store.allProjects() : [await store.getProject(projectId)]
        if (chosen.length === 0) throw new UserError('Es gibt noch kein Projekt.')
        const projects = await withFolders(store, chosen, await getBaseFolders())
        const result = await engine.call('restore', { paths, projects }, context)
        for (const { output } of result.files) if (output !== null) knownPaths.add(output)
        // Projects of version 1.0 keep the folder that was just made for them.
        const used = new Set(result.files.map((file) => file.projectId))
        for (const { id, folders } of projects) {
          if (used.has(id)) await store.updateProject(id, (current) => ({ ...current, folders: current.folders ?? folders }))
        }
        return result
      }),

    async cancel() {
      const current = running
      current?.controller.abort(new AbortError())
      await current?.finished
    },

    async setUnusedReview(unused) {
      hasUnusedReview = unused
    },

    lossOnQuit() {
      if (running) return 'operation'
      return hasUnusedReview ? 'review' : null
    },

    listProjects: () => store.listProjects(),
    getProject: (id) => store.getProject(id),
    createProject: async (request) => summaryOf(await createProject(store, request)),
    async renameProject(id, title) {
      requireIdle()
      await renameProject(store, id, title)
    },
    async relocateProject(id, baseFolders) {
      requireIdle()
      await relocateProject(store, id, baseFolders)
    },
    async deleteProject(id) {
      requireIdle()
      await deleteProject(store, id)
    },
    getBaseFolders,
    async setBaseFolders(folders) {
      await store.setBaseFolders(folders)
      return folders
    },
    getNeverList: () => store.getNeverList(),
    setNeverList: (names) => store.setNeverList(names),

    async reveal(path) {
      const isKnown = knownPaths.has(path) || (await store.allProjects()).some((project) => pathsIn(project).some((known) => isSamePath(known, path)))
      if (!isKnown) throw new UserError('Dieser Ordner gehört nicht zu Anonymisierer 2000.')
      await showInFinder(path)
    },
  }
}

function replacementNamesOf(projects: Project[]): string[] {
  const names = projects.flatMap(({ persons }) => persons.flatMap(({ fakeFirst, fakeLast }) => [fakeFirst, fakeLast]))
  return [...new Set(names)].filter((name) => name !== '')
}

function pathsIn({ folders, files }: Project): string[] {
  return [...(folders ? [folders.anonymized, folders.restored] : []), ...files.flatMap(({ source, output }) => [source, output])]
}
