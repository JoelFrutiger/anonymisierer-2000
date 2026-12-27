import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { MessageChannel, type MessagePort } from 'node:worker_threads'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Engine, WriteRequest } from '../src/core/engine'
import { DocumentError, type Project, type Person, type Progress, type ScanResult, type SourceFile } from '../src/core/types'
import { createHandlers } from '../src/engine/handlers'
import { type EngineChild, EngineProcess } from '../src/main/engine-process'
import { createService } from '../src/main/service'
import { Store } from '../src/main/store'
import { type EngineMethods, type Handlers, type MainMethods, type RpcMessage, RpcPeer, type RpcPort } from '../src/shared/rpc'

const portOf = (port: MessagePort): RpcPort => ({
  post: (message) => port.postMessage(message),
  listen: (listener) => void port.on('message', (message: RpcMessage) => listener(message)),
})

const scanResult = (overrides: Partial<ScanResult> = {}): ScanResult => ({
  persons: [],
  filesRead: 0,
  words: 0,
  problems: [],
  warnings: [],
  modelUsed: false,
  ...overrides,
})

const makePerson = (id: string, overrides: Partial<Person> = {}): Person => ({
  id,
  first: 'Anna',
  last: 'Müller',
  gender: 'f',
  fakeFirst: 'Lea',
  fakeLast: 'Keller',
  enabled: true,
  confidence: 'high',
  reasons: [],
  count: 1,
  variants: [],
  occurrences: [],
  ...overrides,
})

/** An engine process without a process: same messages, same copying, same way to die. */
function fakeSpawn(engine: Partial<Engine>) {
  const children: { exit(): void; main: RpcPeer<MainMethods, EngineMethods> }[] = []
  const spawn = (): EngineChild => {
    const { port1, port2 } = new MessageChannel()
    const main = new RpcPeer<MainMethods, EngineMethods>(portOf(port2), createHandlers(async () => engine as Engine))
    const listeners: (() => void)[] = []
    const exit = () => {
      port1.close()
      port2.close()
      for (const listener of listeners.splice(0)) listener()
    }
    children.push({ exit, main })
    return { port: portOf(port1), onExit: (listener) => void listeners.push(listener), kill: exit }
  }
  return { spawn, children }
}

const htmlToPdf: Handlers<MainMethods>['htmlToPdf'] = async ({ html }) => new TextEncoder().encode(html)

function startEngine(engine: Partial<Engine>) {
  const { spawn, children } = fakeSpawn(engine)
  const process = new EngineProcess(spawn, { htmlToPdf })
  process.start()
  onTestFinished(() => process.stop())
  return { process, children }
}

/** Resolves when the signal is aborted, like an engine that stops at the next file. */
const untilAborted = (signal: AbortSignal) =>
  new Promise<never>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason as Error)))

const scanRequest = { files: [], known: [], never: [], avoid: [] }

describe('calls to the engine', () => {
  it('returns results, progress and calls back into main', async () => {
    const { process, children } = startEngine({
      async scan({ never }, onProgress) {
        onProgress({ phase: 'read', done: 1, total: 2 })
        onProgress({ phase: 'read', done: 2, total: 2 })
        const pdf = await children[0]!.main.call('htmlToPdf', { html: '<p>ä</p>', page: { widthPt: 1, heightPt: 1 } })
        return scanResult({ words: pdf.length, problems: never.map((file) => ({ file, message: '' })) })
      },
    })
    const progress: Progress[] = []
    const result = await process.call('scan', { ...scanRequest, never: ['Özil'] }, { onProgress: (event) => progress.push(event) })
    expect(result).toEqual(scanResult({ words: 9, problems: [{ file: 'Özil', message: '' }] }))
    expect(progress.map(({ done }) => done)).toEqual([1, 2])
  })

  it('passes on German messages and marks unexpected errors', async () => {
    const { process } = startEngine({
      scan: () => Promise.reject(new DocumentError('Die Datei ist mit einem Passwort geschützt.')),
      review() {
        throw new TypeError('kaputt')
      },
    })
    await expect(process.call('scan', scanRequest)).rejects.toMatchObject({
      name: 'DocumentError',
      message: 'Die Datei ist mit einem Passwort geschützt.',
    })
    await expect(process.call('review', { persons: [], never: [] })).rejects.toThrow('Unerwarteter Fehler: kaputt')
  })

  it('reports results and requests that cannot be sent', async () => {
    const { process } = startEngine({ scan: async () => ({ ...scanResult(), broken: () => undefined }) })
    await expect(process.call('scan', scanRequest)).rejects.toThrow('Unerwarteter Fehler')
    const unsendable = { ...scanRequest, never: [(() => undefined) as unknown as string] }
    await expect(process.call('scan', unsendable)).rejects.toThrow('could not be cloned')
  })

  it('refuses unknown and inherited methods', async () => {
    const { process } = startEngine({})
    for (const method of ['unbekannt', 'constructor', '__proto__']) {
      await expect(process.call(method as 'scan', scanRequest)).rejects.toThrow('Unbekannte Methode')
    }
  })

  it('rejects with «Abgebrochen» and keeps the process', async () => {
    const { process } = startEngine({ scan: (_request, _onProgress, signal) => untilAborted(signal), review: () => ({ persons: [], issues: [] }) })
    const controller = new AbortController()
    const call = process.call('scan', scanRequest, { signal: controller.signal })
    await sleep(20)
    controller.abort()
    await expect(call).rejects.toThrow(/^Abgebrochen$/)
    await expect(process.call('scan', scanRequest, { signal: controller.signal })).rejects.toThrow(/^Abgebrochen$/)
    expect(await process.call('review', { persons: [], never: [] })).toEqual({ persons: [], issues: [] })
    expect(process.generation).toBe(0)
  })
})

describe('life of the engine process', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }))
  afterEach(() => void vi.useRealTimers())

  const hanging: Partial<Engine> = { scan: () => new Promise(() => undefined), review: () => ({ persons: [], issues: [] }) }

  it('rejects the pending call and starts again after a crash', async () => {
    const { process, children } = startEngine(hanging)
    const call = process.call('scan', scanRequest)
    vi.advanceTimersByTime(60_000)
    children[0]!.exit()
    await expect(call).rejects.toThrow('Die Verarbeitung wurde unerwartet beendet. Bitte nochmals versuchen.')
    expect(process.generation).toBe(1)
    expect(await process.call('review', { persons: [], never: [] })).toEqual({ persons: [], issues: [] })
  })

  it('does not restart in a loop, but tries again with the next call', async () => {
    const { process, children } = startEngine(hanging)
    children[0]!.exit()
    expect(children).toHaveLength(1)
    await process.call('review', { persons: [], never: [] })
    expect(children).toHaveLength(2)
  })

  it('ends a process that does not react to the cancellation', async () => {
    const { process, children } = startEngine(hanging)
    const controller = new AbortController()
    const call = process.call('scan', scanRequest, { signal: controller.signal })
    vi.advanceTimersByTime(60_000)
    controller.abort()
    vi.advanceTimersByTime(10_000)
    await expect(call).rejects.toThrow(/^Abgebrochen$/)
    expect(children).toHaveLength(2)
  })

  it('stays down after stop', () => {
    const { process, children } = startEngine(hanging)
    vi.advanceTimersByTime(60_000)
    process.stop()
    expect(children).toHaveLength(1)
  })
})

describe('service', () => {
  let root: string
  let store: Store
  let source: SourceFile
  let revealed: string[]
  /** «Falls asleep» is reported with false. */
  let awake: boolean[]
  let trashed: string[]
  let project: Project

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'anonymisierer-service-'))
    store = new Store(join(root, 'userData'))
    const documents = join(root, 'Dokumente')
    await mkdir(documents)
    source = { path: join(documents, 'a.docx'), relative: 'a.docx', size: 6 }
    await writeFile(source.path, 'Inhalt')
    revealed = []
    awake = []
    trashed = []
    const folders = { anonymized: join(root, 'A', 'Fall 1'), restored: join(root, 'Z', 'Fall 1') }
    await mkdir(folders.anonymized, { recursive: true })
    project = { version: 1, id: 'p', title: 'Fall 1', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '', persons: [], folders, files: [] }
    await store.saveProject(project)
  })
  afterEach(() => rm(root, { recursive: true, force: true }))

  function serve(engine: Partial<Engine>) {
    const { process, children } = startEngine({ scan: async () => scanResult(), ...engine })
    const service = createService({
      store,
      engine: process,
      onProgress: () => undefined,
      chooseFiles: async () => [],
      chooseFolder: async () => null,
      showInFinder: async (path) => void revealed.push(path),
      async moveToTrash(path) {
        trashed.push(path)
        await rm(path)
      },
      defaultFolders: { anonymized: join(root, 'Standard', 'A'), restored: join(root, 'Standard', 'Z') },
      stayAwake() {
        awake.push(true)
        return () => void awake.push(false)
      },
    })
    return { service, children }
  }

  /** Documents have to be scanned before they can be anonymised. */
  async function serveScanned(engine: Partial<Engine>) {
    const served = serve(engine)
    await served.service.scan([source], 'p')
    return served
  }

  const requestFor = (persons: Person[]) => ({ files: [source], persons, projectId: 'p' })

  async function writeCopy({ outputDir, files }: WriteRequest, content = 'Kopie'): Promise<string> {
    const output = join(outputDir, files[0]!.relative)
    await writeFile(output, content)
    return output
  }
  const outcome = (output: string | null) => ({ source: source.path, output, replacements: 1, warnings: [] })
  /** Everything in the folder of the project, hidden files included. */
  const written = () => readdir(project.folders!.anonymized)

  it('saves the names before the first file is written and completes the project afterwards', async () => {
    let savedBefore: Project[] = []
    let filesBefore: string[] = []
    let rawBefore = ''
    const { service } = await serveScanned({
      async anonymize(request) {
        const output = await writeCopy(request)
        savedBefore = await new Store(join(root, 'userData')).allProjects()
        rawBefore = await readFile(join(root, 'userData', 'mappings', 'p.json'), 'utf8')
        filesBefore = (await written()).filter((name) => !name.startsWith('.'))
        return { persons: [{ ...request.persons[0]!, count: 7 }], files: [outcome(output)] }
      },
    })
    const occurrences = [{ file: 'a.docx', before: 'Diagnose von ', match: 'Müller', after: '' }]
    const { project: done, files } = await service.anonymize(requestFor([makePerson('p1', { occurrences })]))
    // Text from the documents is only for the review.
    expect(rawBefore).not.toContain('Diagnose')
    expect(savedBefore).toMatchObject([{ id: 'p', persons: [{ fakeLast: 'Keller' }], files: [] }])
    expect(filesBefore).toEqual([])
    expect(await store.getProject('p')).toEqual(done)
    expect(done.persons[0]!.count).toBe(7)
    const output = join(project.folders!.anonymized, 'a.docx')
    expect(done.files).toEqual([{ source: source.path, output, checksum: expect.stringMatching(/^[0-9a-f]{64}$/) }])
    expect(files[0]!.output).toBe(output)
    expect(await written()).toEqual(['a.docx'])
  })

  describe('a second run in the same project', () => {
    const anna = makePerson('anna', { first: 'Anna', fakeFirst: 'Lea', count: 3 })
    const beat = makePerson('beat', { first: 'Beat', last: 'Keller', fakeFirst: 'Urs', fakeLast: 'Graf', count: 2 })

    async function secondRun(persons: Person[]): Promise<Person[]> {
      await store.saveProject({ ...project, persons: [anna, beat] })
      const { service } = await serveScanned({
        anonymize: async (request) => ({ persons: request.persons, files: [outcome(await writeCopy(request))] }),
      })
      await service.anonymize(requestFor(persons))
      return (await store.getProject('p')).persons
    }

    it('adds up how often a person was found', async () => {
      expect(await secondRun([{ ...anna, count: 5 }, { ...beat, count: 0 }])).toEqual([{ ...anna, count: 8 }, beat])
    })

    it('keeps a person that was unticked: the copies of the first run still need it', async () => {
      expect(await secondRun([anna, { ...beat, enabled: false, count: 4 }])).toEqual([{ ...anna, count: 6 }, beat])
    })

    it('keeps the replacement that disappears with a changed name', async () => {
      const cleared = { ...beat, first: '', fakeFirst: '', last: 'Kellner', count: 1 }
      const persons = await secondRun([anna, cleared])
      expect(persons.slice(1)).toEqual([cleared, { ...beat, id: expect.any(String), last: 'Kellner' }])
      expect(new Set(persons.map(({ id }) => id)).size).toBe(3)
    })

    it('corrects a name whose replacement stays the same for all copies', async () => {
      const corrected = { ...beat, last: 'Kellner', count: 1 }
      expect(await secondRun([anna, corrected])).toEqual([{ ...anna, count: 6 }, { ...corrected, count: 3 }])
    })
  })

  describe('a new copy of the same document', () => {
    let content: string

    /** Two runs; `between` is what happens in Finder in the meantime. */
    async function runTwice(between: (copy: string) => Promise<unknown>) {
      const { service } = await serveScanned({
        anonymize: async (request) => ({ persons: request.persons, files: [outcome(await writeCopy(request, content))] }),
      })
      content = 'mit Leck'
      const first = await service.anonymize(requestFor([makePerson('p1')]))
      await between(first.files[0]!.output!)
      content = 'sauber'
      return service.anonymize(requestFor([makePerson('p1')]))
    }

    it('replaces the earlier one, which can still contain a missed name', async () => {
      const { files, project: done } = await runTwice(async () => undefined)
      const copy = join(project.folders!.anonymized, 'a.docx')
      expect(trashed).toEqual([copy])
      expect(await readFile(copy, 'utf8')).toBe('sauber')
      expect(await written()).toEqual(['a.docx'])
      expect(done.files).toHaveLength(1)
      expect(files[0]!.warnings).toEqual(['Ersetzt die frühere Kopie. Diese liegt im Papierkorb.'])
    })

    it('leaves an earlier one alone that was edited, and says so', async () => {
      const { files, project: done } = await runTwice((copy) => writeFile(copy, 'von Hand ergänzt'))
      expect(trashed).toEqual([])
      expect((await written()).sort()).toEqual(['a (2).docx', 'a.docx'])
      expect(await readFile(join(project.folders!.anonymized, 'a.docx'), 'utf8')).toBe('von Hand ergänzt')
      expect(done.files).toHaveLength(2)
      expect(files[0]!.warnings[0]).toContain('bleibt erhalten, weil sie seither bearbeitet wurde')
    })

    it('keeps the earlier one if the new one cannot be stored', async () => {
      let isBroken = false
      const { service } = await serveScanned({
        anonymize: async (request) => ({
          persons: request.persons, files: [outcome(isBroken ? join(request.outputDir, 'fehlt.docx') : await writeCopy(request))],
        }),
      })
      await service.anonymize(requestFor([]))
      isBroken = true
      const { files, project: done } = await service.anonymize(requestFor([]))
      expect(files[0]).toMatchObject({ output: null, error: expect.stringContaining('kann nicht benutzt werden') })
      expect(trashed).toEqual([])
      expect(await written()).toEqual(['a.docx'])
      expect(done.files).toHaveLength(1)
    })

    it('does not forget an earlier one on a drive that is not connected', async () => {
      const elsewhere = join(root, 'Laufwerk')
      const { service } = await serveScanned({
        anonymize: async (request) => ({ persons: request.persons, files: [outcome(await writeCopy(request))] }),
      })
      const earlier = { source: source.path, output: join(elsewhere, 'a.docx'), checksum: '0' }
      await store.updateProject('p', (current) => ({ ...current, files: [earlier] }))
      const { files, project: done } = await service.anonymize(requestFor([]))
      expect(done.files).toEqual([earlier, expect.objectContaining({ output: join(project.folders!.anonymized, 'a.docx') })])
      expect(files[0]!.warnings[0]).toContain('zurzeit nicht erreichbar')
    })

    it('forgets an earlier one that is gone', async () => {
      const { files, project: done } = await runTwice((copy) => rm(copy))
      expect(done.files).toHaveLength(1)
      expect(files[0]!.warnings).toEqual([])
    })
  })

  it('never overwrites a file that somebody has put into the folder', async () => {
    await writeFile(join(project.folders!.anonymized, 'a.docx'), 'fremd')
    const { service } = await serveScanned({
      anonymize: async (request) => ({ persons: request.persons, files: [outcome(await writeCopy(request))] }),
    })
    const { files } = await service.anonymize(requestFor([]))
    expect(files[0]!.output).toBe(join(project.folders!.anonymized, 'a (2).docx'))
    expect(await readFile(join(project.folders!.anonymized, 'a.docx'), 'utf8')).toBe('fremd')
  })

  it('leaves the project as it was if no file was written', async () => {
    const { service } = await serveScanned({
      anonymize: async ({ persons }) => ({ persons, files: [{ ...outcome(null), error: 'Kaputt' }] }),
    })
    const { files, project: after } = await service.anonymize(requestFor([makePerson('p1')]))
    expect(files[0]!.error).toBe('Kaputt')
    expect(after).toEqual(project)
    expect(await written()).toEqual([])
    expect(await store.getProject('p')).toEqual(project)
  })

  it('leaves nothing unfinished behind after a cancellation, but everything that was there', async () => {
    await writeFile(join(project.folders!.anonymized, 'früher.docx'), 'Kopie')
    const started = Promise.withResolvers<void>()
    const { service } = await serveScanned({
      async anonymize(request, _onProgress, signal) {
        await writeCopy(request)
        started.resolve()
        return untilAborted(signal)
      },
    })
    const rejected = expect(service.anonymize(requestFor([makePerson('p9')]))).rejects.toThrow(/^Abgebrochen$/)
    await started.promise
    expect(await written()).toHaveLength(2)
    await service.cancel()
    // The operation is over as soon as `cancel` has answered.
    expect(await written()).toEqual(['früher.docx'])
    expect(await store.allProjects()).toEqual([project])
    await rejected
  })

  it('leaves nothing unfinished behind if the engine dies, nor from an earlier crash of the app', async () => {
    await mkdir(join(project.folders!.anonymized, '.anonymisierer-0b7c8a52-3f7e-4d64-9f0e-2f1c5a7b9d10'))
    // Not ours, only a similar name.
    await writeFile(join(project.folders!.anonymized, '.anonymisierer-backup'), 'x')
    const { service, children } = await serveScanned({
      async anonymize(request) {
        expect(await written()).toHaveLength(2)
        await writeCopy(request)
        children[0]!.exit()
        return new Promise(() => undefined)
      },
    })
    await expect(service.anonymize(requestFor([makePerson('p1')]))).rejects.toThrow('unerwartet beendet')
    expect(await written()).toEqual(['.anonymisierer-backup'])
    expect(await store.allProjects()).toEqual([project])
  })

  it('makes the folder again if it was deleted, and folders for a project of version 1.0', async () => {
    const { service } = await serveScanned({
      anonymize: async (request) => ({ persons: request.persons, files: [outcome(await writeCopy(request))] }),
    })
    await rm(project.folders!.anonymized, { recursive: true })
    await service.anonymize(requestFor([]))
    expect(await written()).toEqual(['a.docx'])
    await store.saveProject({ ...project, id: 'alt', title: 'Alt', folders: null })
    const { project: old } = await service.anonymize({ ...requestFor([]), projectId: 'alt' })
    expect(old.folders).toEqual({ anonymized: join(root, 'Standard', 'A', 'Alt'), restored: join(root, 'Standard', 'Z', 'Alt') })
    expect(old.files[0]!.output).toBe(join(root, 'Standard', 'A', 'Alt', 'a.docx'))
  })

  it('does not move or delete the folders while it writes', async () => {
    const started = Promise.withResolvers<void>()
    const { service } = await serveScanned({
      anonymize: (_request, _onProgress, signal) => {
        started.resolve()
        return untilAborted(signal)
      },
    })
    const rejected = expect(service.anonymize(requestFor([]))).rejects.toThrow(/^Abgebrochen$/)
    await started.promise
    for (const change of [service.renameProject('p', 'Neu'), service.deleteProject('p'), service.relocateProject('p', project.folders!)]) {
      await expect(change).rejects.toThrow('Das geht erst, wenn der laufende Vorgang fertig ist.')
    }
    await service.cancel()
    await rejected
    await service.renameProject('p', 'Neu')
  })

  it('proposes the standard folders until others are chosen', async () => {
    const { service } = serve({})
    const chosen = { anonymized: join(root, 'X'), restored: join(root, 'Y') }
    expect(await service.getBaseFolders()).toEqual({ anonymized: join(root, 'Standard', 'A'), restored: join(root, 'Standard', 'Z') })
    await service.setBaseFolders(chosen)
    expect(await service.getBaseFolders()).toEqual(chosen)
    const summary = await service.createProject({ title: 'Neu', baseFolders: chosen })
    expect(summary).toMatchObject({ title: 'Neu', personCount: 0, fileCount: 0, folders: { anonymized: join(root, 'X', 'Neu') } })
    expect((await service.listProjects()).map(({ title }) => title)).toEqual(['Neu', 'Fall 1'])
  })

  it('passes known persons, the never list and the replacement names of all other projects to the scan', async () => {
    const scan = vi.fn<Engine['scan']>(async () => scanResult())
    const { service } = serve({ scan })
    const save = (id: string, persons: Person[]) => store.saveProject({ ...project, id, title: id, createdAt: id, persons })
    await save('a', [makePerson('p1')])
    await save('b', [makePerson('p1', { fakeFirst: 'Petra', fakeLast: 'Graf' }), makePerson('p2', { fakeFirst: '', fakeLast: 'Graf', enabled: false })])
    await save('c', [makePerson('p1', { fakeFirst: 'Urs', fakeLast: 'Wyss' })])
    await service.setNeverList(['Rorschach'])
    await service.scan([source], 'a')
    expect(scan.mock.calls[0]![0]).toEqual({ files: [source], known: [makePerson('p1')], never: ['Rorschach'], avoid: ['Urs', 'Wyss', 'Petra', 'Graf'] })
  })

  it('runs one operation at a time and answers a cancellation without any', async () => {
    const { service } = serve({ scan: (_request, _onProgress, signal) => untilAborted(signal) })
    await service.cancel()
    const first = expect(service.scan([source], 'p')).rejects.toThrow(/^Abgebrochen$/)
    await expect(service.scan([source], 'p')).rejects.toThrow('Es läuft bereits ein Vorgang.')
    await service.cancel()
    await first
  })

  it('asks for a new scan if the engine that knew the documents is gone', async () => {
    const { service, children } = serve({
      review: (persons) => ({ persons, issues: [] }),
      anonymize: async (request) => ({ persons: request.persons, files: [outcome(await writeCopy(request))] }),
    })
    await expect(service.anonymize(requestFor([]))).rejects.toThrow('Bitte die Namen nochmals scannen.')
    await service.scan([source], 'p')
    await service.review([])
    children[0]!.exit()
    await expect(service.review([])).rejects.toThrow('Bitte die Namen nochmals scannen.')
    await expect(service.anonymize(requestFor([]))).rejects.toThrow('Bitte die Namen nochmals scannen.')
    expect(await written()).toEqual([])
    await service.scan([source], 'p')
    await service.review([])
    await service.anonymize(requestFor([]))
  })

  it('keeps the computer awake only while it works', async () => {
    const { service } = serve({ scan: () => Promise.reject(new DocumentError('kaputt')) })
    await expect(service.scan([source], 'p')).rejects.toThrow('kaputt')
    expect(awake).toEqual([true, false])
    await service.listProjects()
    expect(awake).toHaveLength(2)
  })

  it('knows what would be lost by quitting', async () => {
    const { service } = serve({ scan: (_request, _onProgress, signal) => untilAborted(signal) })
    expect(service.lossOnQuit()).toBeNull()
    await service.setUnusedReview(true)
    expect(service.lossOnQuit()).toBe('review')
    const scan = expect(service.scan([source], 'p')).rejects.toThrow(/^Abgebrochen$/)
    expect(service.lossOnQuit()).toBe('operation')
    await service.cancel()
    await scan
    await service.setUnusedReview(false)
    expect(service.lossOnQuit()).toBeNull()
  })

  it('restores with the chosen project or with all of them, each with a folder', async () => {
    const restore = vi.fn<Engine['restore']>(async () => ({ files: [{ ...outcome('/fertig'), projectId: 'alt' }], restored: [], suspicious: [] }))
    const { service } = serve({ restore })
    await store.saveProject({ ...project, id: 'alt', title: 'Alt', createdAt: '2025', folders: null })
    await store.saveProject({ ...project, id: 'unbenutzt', title: 'Unbenutzt', createdAt: '2024', folders: null })
    await service.restore({ paths: ['/x'], projectId: null })
    await service.restore({ paths: ['/x'], projectId: 'p' })
    const calls = restore.mock.calls.map(([, projects]) => projects.map(({ id, folders }) => [id, folders.restored]))
    expect(calls).toEqual([
      [['p', project.folders!.restored], ['alt', join(root, 'Standard', 'Z', 'Alt')], ['unbenutzt', join(root, 'Standard', 'Z', 'Unbenutzt')]],
      [['p', project.folders!.restored]],
    ])
    // The folder that was used now belongs to the project.
    expect((await store.getProject('alt')).folders).toEqual({ anonymized: join(root, 'Standard', 'A', 'Alt'), restored: join(root, 'Standard', 'Z', 'Alt') })
    expect((await store.getProject('unbenutzt')).folders).toBeNull()
    await service.reveal('/fertig')
    expect(revealed).toEqual(['/fertig'])
    for (const id of ['p', 'alt', 'unbenutzt']) await store.deleteProject(id)
    await expect(service.restore({ paths: ['/x'], projectId: null })).rejects.toThrow('Es gibt noch kein Projekt.')
  })

  it('reveals only what it has listed, written or saved', async () => {
    const { service } = serve({})
    await expect(service.reveal(source.path)).rejects.toThrow('gehört nicht zu Anonymisierer 2000')
    await service.expand([source.path], 'anonymize')
    await service.reveal(source.path)
    await service.reveal(project.folders!.restored)
    expect(revealed).toEqual([source.path, project.folders!.restored])
    expect(existsSync(source.path)).toBe(true)
  })
})
