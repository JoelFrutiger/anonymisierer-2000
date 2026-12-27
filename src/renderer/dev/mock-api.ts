import { folderNameOf, projectFolders } from '../../core/project-folders'
import type { FileOutcome, Folders, Person, Progress, Project, ProjectSummary } from '../../core/types'
import type { Api, PersonIssue, ReviewResult } from '../../shared/api'
import { SCAN_NEEDED } from '../../shared/errors'
import { realName, replacementName } from '../lib/persons'
import { fileNameOf } from '../lib/text'
import {
  REPLACEMENT_FIRST_NAMES, REPLACEMENT_SURNAMES, SAMPLE_FOLDER, sampleFiles, samplePersons, sampleRejected,
} from './mock-data'

/**
 * Stands in for the engine while working on the interface in a browser.
 * URL parameters: persons=300 (length of the list), step=20 (milliseconds per
 * step of a long task), empty (nothing saved yet), nomodel (language model missing),
 * fail=read|scan|write|restore|engine (one unreadable document, a task that breaks off, or
 * an engine that had to be restarted after the scan). A document to restore whose name
 * contains «mehrdeutig» fits two projects, one with «ohne» fits none.
 */
export function createMockApi(parameters: URLSearchParams): Api {
  const personTotal = Number(parameters.get('persons') ?? samplePersons().length)
  const stepMs = Number(parameters.get('step') ?? 180)
  const failing = parameters.get('fail')
  const progressListeners = new Set<(progress: Progress) => void>()
  let cancelled = false
  let nextId = 1000
  let neverList = parameters.has('empty') ? [] : ['Regula Ammann', 'Ammann', 'Dr. Sibylle Zumstein', 'Pestalozzi']
  let projects: Project[] = parameters.has('empty') ? [] : savedProjects()
  let baseFolders = STANDARD_FOLDERS

  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

  async function work(phases: Progress['phase'][], files: string[], task: string) {
    cancelled = false
    for (const phase of phases) {
      for (const [done, file] of files.entries()) {
        const progress = { phase, done, total: files.length, ...(phase !== 'analyse' && { file }) }
        for (const listener of progressListeners) listener(progress)
        await pause(stepMs)
        if (cancelled) throw new Error('Abgebrochen')
        if (failing === task && done === 3) throw new Error('Der Datenträger ist voll.')
      }
    }
  }

  function check(persons: Person[]): ReviewResult {
    const realParts = new Set(persons.flatMap((person) => [person.first, person.last]).filter(Boolean))
    const issues = persons.flatMap((person): PersonIssue[] => {
      if (!person.enabled) return []
      const found: PersonIssue[] = []
      const report = (field: PersonIssue['field'], level: PersonIssue['level'], message: string) => {
        found.push({ personId: person.id, field, level, message })
      }
      if (!person.first && !person.last) report('first', 'error', 'Bitte einen Vornamen oder Nachnamen eingeben.')
      if (person.first && !person.fakeFirst.trim()) report('fakeFirst', 'error', 'Bitte einen Ersatznamen eingeben.')
      if (person.last && !person.fakeLast.trim()) report('fakeLast', 'error', 'Bitte einen Ersatznamen eingeben.')
      if (realParts.has(person.fakeFirst)) report('fakeFirst', 'warning', `«${person.fakeFirst}» ist auch ein gewöhnliches Wort. Beim Zurückführen kann das zu Verwechslungen führen.`)
      if (realParts.has(person.fakeLast)) report('fakeLast', 'error', `«${person.fakeLast}» kommt in den Dokumenten bereits vor. Das Zurückführen wäre nicht eindeutig.`)
      if (person.count === 0) report('last', 'warning', 'Kommt in den Dokumenten nicht vor.')
      return found
    })
    return { persons, issues }
  }

  return {
    pathsOf: (files) => files.map((file) => `/Users/praxis/Desktop/${file.name}`),
    chooseFiles: async () => [SAMPLE_FOLDER],
    chooseFolder: async () => '/Volumes/Praxisserver/Ablage/Weitergabe an Dritte',
    expand: async (paths) => {
      if (paths.includes(SAMPLE_FOLDER)) return { files: sampleFiles, rejected: sampleRejected }
      const readable = paths.filter((path) => !/\.(jpg|pages)$/.test(path))
      return {
        files: readable.map((path, index) => ({ path, relative: fileNameOf(path), size: 24_000 + index * 9_000 })),
        rejected: paths.filter((path) => !readable.includes(path)).map((file) => ({ file, message: sampleRejected[0]!.message })),
      }
    },
    scan: async (files) => {
      await work(['read', 'analyse'], files.map((file) => file.relative), 'scan')
      return {
        persons: samplePersons(personTotal),
        filesRead: files.length,
        words: 48_210,
        problems: failing === 'read' ? [{ file: files[0]!.relative, message: 'Die Datei ist mit einem Passwort geschützt.' }] : [],
        warnings: [
          { file: 'Austrittsbericht Klinik Südhang.pdf', message: 'Seite 3 besteht nur aus einem Bild. Dessen Text kann nicht gelesen werden.' },
          { file: 'Befund alt.doc', message: 'Altes Word-Format: Die Kopie wird als .docx gespeichert.' },
        ],
        modelUsed: !parameters.has('nomodel'),
      }
    },
    review: async (persons) => {
      await pause(120)
      if (failing === 'engine') throw new Error(SCAN_NEEDED)
      return check(persons)
    },
    suggest: async ({ persons, personId }) => {
      await pause(80)
      const target = persons.find((person) => person.id === personId)!
      const firstNames = REPLACEMENT_FIRST_NAMES[target.gender].filter((name) => name !== target.fakeFirst)
      const surnames = REPLACEMENT_SURNAMES.filter((name) => name !== target.fakeLast)
      const fakeFirst = target.first && firstNames[Math.floor(Math.random() * firstNames.length)]!
      const fakeLast = target.last && surnames[Math.floor(Math.random() * surnames.length)]!
      return check(persons.map((person) => {
        if (person.id === personId) return { ...person, fakeFirst, fakeLast }
        return target.last && person.last === target.last ? { ...person, fakeLast } : person
      }))
    },
    addPerson: async ({ persons, first, last, gender }) => {
      await pause(120)
      if (persons.some((person) => person.first === first && person.last === last)) return check(persons)
      const relative = persons.find((person) => person.last === last && last)
      const added: Person = {
        id: `person-${nextId++}`,
        first, last, gender,
        fakeFirst: first && REPLACEMENT_FIRST_NAMES[gender][0]!,
        fakeLast: last && (relative?.fakeLast ?? REPLACEMENT_SURNAMES[0]!),
        enabled: true, confidence: 'high', manual: true, reasons: ['Von Ihnen hinzugefügt'],
        count: 0, variants: [], occurrences: [],
      }
      return check([...persons, added])
    },
    anonymize: async ({ files, persons, projectId }) => {
      await work(['write'], files.map((file) => file.relative), 'write')
      const current = projects.find((candidate) => candidate.id === projectId)!
      const folder = current.folders!.anonymized
      const outcomes = files.map((file, index): FileOutcome => {
        const failed = file.relative.endsWith('.csv')
        return {
          source: file.path,
          output: failed ? null : `${folder}/${fileNameOf(file.path).replaceAll('Keller', 'Hofmann').replaceAll('Krasniqi', 'Berisha').replace(/\.doc$/, '.docx')}`,
          replacements: failed ? 0 : 12 + (index * 17) % 90,
          ...(failed && { error: 'In der Kopie war noch ein echter Name lesbar. Sie wurde deshalb verworfen.' }),
          warnings: file.path.endsWith('Südhang.pdf') ? ['Seite 3 besteht nur aus einem Bild und wurde unverändert übernommen.'] : [],
        }
      })
      const project: Project = {
        ...current, persons, files: outcomes.flatMap(({ source, output }) => (output ? [{ source, output }] : [])),
      }
      projects = projects.map((other) => (other.id === project.id ? project : other))
      return { project, files: outcomes }
    },
    restore: async ({ paths, projectId }) => {
      await work(['write'], paths.map(fileNameOf), 'restore')
      const [newest, second] = projects
      if (!newest || !second) throw new Error('Es gibt noch kein Projekt.')
      const project = projects.find((candidate) => candidate.id === projectId) ?? newest
      const problemOf = (path: string): string | null => {
        if (path.includes('ohne')) return 'In diesem Dokument wurde kein Ersatzname gefunden.'
        if (projectId !== null || !path.includes('mehrdeutig')) return null
        return `Die Ersatznamen passen zu mehreren Projekten: «${newest.title}», «${second.title}». Bitte das Projekt unten auswählen.`
      }
      const nothingFound = paths.every(problemOf)
      return {
        files: paths.map((path): FileOutcome => {
          const error = problemOf(path)
          if (error) return { source: path, output: null, replacements: 0, projectId: null, error, warnings: [] }
          const output = `${project.folders!.restored}/${fileNameOf(path).replace(/(\.\w+)$/, ' (zurückgeführt)$1')}`
          return { source: path, output, replacements: 41, projectId: project.id, warnings: [] }
        }),
        restored: nothingFound ? [] : project.persons.slice(0, 8).map((person, index) => ({
          fake: replacementName(person), real: realName(person), count: 24 - index * 3,
        })),
        suspicious: nothingFound ? [] : [
          { text: 'Hofman', similarTo: 'Hofmann', count: 2 },
          { text: 'Berischa', similarTo: 'Berisha', count: 1 },
        ],
      }
    },
    cancel: async () => {
      cancelled = true
    },
    setUnusedReview: async () => {},
    onProgress: (listener) => {
      progressListeners.add(listener)
      return () => progressListeners.delete(listener)
    },
    listProjects: async () => projects.map(summaryOf),
    getProject: async (id) => projects.find((project) => project.id === id)!,
    createProject: async ({ title, baseFolders: base }) => {
      if (projects.some((project) => project.title === title.trim())) throw new Error(`Es gibt bereits ein Projekt «${title.trim()}».`)
      const now = new Date().toISOString()
      const project: Project = {
        version: 1, id: `project-${nextId++}`, title: title.trim(), createdAt: now, updatedAt: now,
        persons: [], folders: projectFolders(folderNameOf(title), base), files: [],
      }
      projects = [project, ...projects]
      return summaryOf(project)
    },
    renameProject: async (id, title) => {
      projects = projects.map((project) => (
        project.id === id ? { ...project, title, folders: projectFolders(folderNameOf(title), STANDARD_FOLDERS) } : project
      ))
    },
    relocateProject: async (id, base) => {
      projects = projects.map((project) => (
        project.id === id ? { ...project, folders: projectFolders(folderNameOf(project.title), base) } : project
      ))
    },
    deleteProject: async (id) => {
      projects = projects.filter((project) => project.id !== id)
    },
    getBaseFolders: async () => baseFolders,
    setBaseFolders: async (folders) => {
      baseFolders = folders
      return folders
    },
    getNeverList: async () => neverList,
    setNeverList: async (names) => {
      neverList = names
      return neverList
    },
    reveal: async () => {},
  }
}

const STANDARD_FOLDERS: Folders = {
  anonymized: '/Users/praxis/Documents/Anonymisierer 2000/Anonymisiert',
  restored: '/Users/praxis/Documents/Anonymisierer 2000/Zurückgeführt',
}

function summaryOf({ id, title, createdAt, folders, persons, files }: Project): ProjectSummary {
  return { id, title, createdAt, folders, personCount: persons.length, fileCount: files.length }
}

function savedProjects(): Project[] {
  const persons = samplePersons().filter((person) => person.enabled)
  const saved = (id: string, title: string, createdAt: string, from: number, to: number, fileCount: number): Project => ({
    version: 1, id, title, createdAt, updatedAt: createdAt,
    persons: persons.slice(from, to),
    folders: projectFolders(folderNameOf(title), STANDARD_FOLDERS),
    files: sampleFiles.slice(0, fileCount).map((file) => ({ source: file.path, output: file.path })),
  })
  return [
    saved('project-1', 'Fall 2026-14', '2026-12-18T14:32:00Z', 0, 8, 9),
    saved('project-2', 'Abklärung Herbst', '2026-11-27T08:05:00Z', 4, 13, 4),
    saved('project-3', 'Supervision Herbst mit Unterlagen der Schule und der Klinik', '2026-10-02T16:47:00Z', 0, 18, 14),
    saved('project-4', 'Gutachten Keller', '2026-08-19T09:20:00Z', 10, 14, 1),
  ]
}
