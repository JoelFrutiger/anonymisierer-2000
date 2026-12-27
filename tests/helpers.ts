import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { Engine, type NameModel, type RestorableProject } from '../src/core/engine'
import type { FileOutcome, FormatHost, Person, ScanResult, SourceFile } from '../src/core/types'

export const DATA_DIR = resolve('resources/data')
export const host: FormatHost = { htmlToPdf: async () => { throw new Error('not available in this test') } }
const quiet = () => {}
export const signal = new AbortController().signal

/** Repeatable "random" numbers. */
export function seeded(seed: number): () => number {
  let state = seed
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648
    return state / 2147483648
  }
}

export class Workspace {
  static async create(options: { model?: NameModel; seed?: number } = {}): Promise<Workspace> {
    const engine = await Engine.create({ dataDir: DATA_DIR, host, model: options.model ?? null, random: seeded(options.seed ?? 7) })
    return new Workspace(engine, await mkdtemp(join(tmpdir(), 'anonymisierer-')))
  }

  private constructor(readonly engine: Engine, readonly directory: string) {}

  async files(contents: Record<string, string>): Promise<SourceFile[]> {
    const files: SourceFile[] = []
    for (const [relative, text] of Object.entries(contents)) {
      const path = join(this.directory, 'in', relative)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, text)
      files.push({ path, relative, size: text.length })
    }
    return files
  }

  async scan(contents: Record<string, string>, never: string[] = [], known: Person[] = []): Promise<ScanResult & { files: SourceFile[] }> {
    const files = await this.files(contents)
    return { ...(await this.engine.scan({ files, known, never, avoid: [] }, quiet, signal)), files }
  }

  /** Scan, anonymise and restore; returns the texts of each step. */
  async roundTrip(contents: Record<string, string>, change: (persons: Person[]) => Person[] = (persons) => persons, never: string[] = []) {
    const { files, persons: found } = await this.scan(contents, never)
    const { persons, issues } = this.engine.review(change(found), never)
    const outputDir = join(this.directory, 'out')
    const result = await this.engine.anonymize({ files, persons, never, outputDir }, quiet, signal)
    const anonymous = await readAll(result.files)
    const folders = { anonymized: outputDir, restored: join(this.directory, 'back') }
    const project: RestorableProject = { version: 1, id: 'test', title: '', createdAt: '', updatedAt: '', persons: result.persons, folders, files: [] }
    const outputs = result.files.flatMap((file) => (file.output ? [file.output] : []))
    const restored = await this.engine.restore(outputs, [project], quiet, signal)
    const restoredTexts = await readAll(restored.files)
    return { persons, issues, anonymous, restored: restoredTexts, result, restoreResult: restored, project }
  }

  async remove(): Promise<void> {
    await rm(this.directory, { recursive: true, force: true })
  }
}

/** A file that was not written must not pass for one without names. */
function readAll(files: FileOutcome[]): Promise<string[]> {
  return Promise.all(files.map((file) => {
    if (file.output === null) throw new Error(`${file.source}: ${file.error}`)
    return readFile(file.output, 'utf8')
  }))
}

/** "Anna Müller f" for easy comparison. */
export function describePersons(persons: Person[], includeUncertain = false): string[] {
  return persons.filter((person) => includeUncertain || person.confidence !== 'low')
    .map((person) => `${`${person.first} ${person.last}`.trim()} ${person.gender}`).sort()
}
