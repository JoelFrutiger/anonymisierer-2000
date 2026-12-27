/**
 * Contract between the window (renderer), the main process and the engine
 * process. The preload script exposes `Api` as `window.anonymisierer`.
 */
import type {
  AnonymizeResult,
  FileProblem,
  Folders,
  Gender,
  Project,
  ProjectSummary,
  Person,
  Progress,
  RestoreResult,
  ScanResult,
  SourceFile,
} from '../core/types'

export interface ExpandResult {
  files: SourceFile[]
  /** Dropped files that cannot be processed, with the reason in German. */
  rejected: FileProblem[]
}

export interface PersonIssue {
  personId: string
  field: 'first' | 'last' | 'fakeFirst' | 'fakeLast'
  /** German. `error` blocks the anonymisation, `warning` does not. */
  level: 'error' | 'warning'
  message: string
}

export interface ReviewResult {
  persons: Person[]
  issues: PersonIssue[]
}

export interface AnonymizeRequest {
  files: SourceFile[]
  persons: Person[]
  projectId: string
}

export interface RestoreRequest {
  paths: string[]
  /** null = pick the project whose replacement names occur most often. */
  projectId: string | null
}

export interface NewProjectRequest {
  title: string
  /** The project gets a folder of its own in each of them. */
  baseFolders: Folders
}

/** What dropped documents are for: earlier copies are left out when anonymising, but not when restoring. */
export type Purpose = 'anonymize' | 'restore'

export interface NameSuggestionRequest {
  persons: Person[]
  personId: string
}

export interface NewPersonRequest {
  persons: Person[]
  first: string
  last: string
  gender: Gender
}

export interface Api {
  /** Absolute paths of files dropped on the window. */
  pathsOf(files: File[]): string[]
  chooseFiles(): Promise<string[]>
  chooseFolder(): Promise<string | null>
  /** Resolves folders and sorts out what cannot be processed. */
  expand(paths: string[], purpose: Purpose): Promise<ExpandResult>

  /** Starts from the persons the project already knows. */
  scan(files: SourceFile[], projectId: string): Promise<ScanResult>
  /** Recounts, looks for spellings and checks the replacements after an edit by the user. */
  review(persons: Person[]): Promise<ReviewResult>
  /** New random replacement for one person; shared name parts change everywhere. */
  suggest(request: NameSuggestionRequest): Promise<ReviewResult>
  addPerson(request: NewPersonRequest): Promise<ReviewResult>
  anonymize(request: AnonymizeRequest): Promise<AnonymizeResult>
  restore(request: RestoreRequest): Promise<RestoreResult>
  /** Stops the running scan, anonymisation or restoration. That call rejects with "Abgebrochen". */
  cancel(): Promise<void>
  onProgress(listener: (progress: Progress) => void): () => void
  /** There is a list of names that no document has been written with yet: quitting asks first. */
  setUnusedReview(unused: boolean): Promise<void>

  listProjects(): Promise<ProjectSummary[]>
  getProject(id: string): Promise<Project>
  /** Creates the folders as well. */
  createProject(request: NewProjectRequest): Promise<ProjectSummary>
  /** The folders are renamed along with the project. */
  renameProject(id: string, title: string): Promise<void>
  /** New folders for everything that is written from now on. */
  relocateProject(id: string, baseFolders: Folders): Promise<void>
  /** Forgets the names. The written files stay. */
  deleteProject(id: string): Promise<void>

  /** Standard folders that are proposed for new projects. */
  getBaseFolders(): Promise<Folders>
  setBaseFolders(folders: Folders): Promise<Folders>

  /** Names that are never anonymised, in any run. */
  getNeverList(): Promise<string[]>
  setNeverList(names: string[]): Promise<string[]>

  /** Shows a file or folder in Finder. */
  reveal(path: string): Promise<void>
}

declare global {
  interface Window {
    anonymisierer: Api
  }
}
