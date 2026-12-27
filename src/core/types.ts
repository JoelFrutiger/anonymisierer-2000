/**
 * Shared contracts. Everything in src/core is plain TypeScript without any
 * Electron dependency, so it can be unit-tested in Node.
 */

export type Gender = 'm' | 'f' | 'u'

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

/**
 * One logical piece of text (paragraph, table cell, PDF text block, attribute
 * value ...). A name is never split over two blocks, even if the file format
 * splits it over several runs: joining those runs is the job of the format.
 */
export interface Block {
  /**
   * Index inside the document, equal to its position in `OpenDocument.blocks`;
   * -1 for technical names (style ids, themes), which only appear when rendering.
   */
  id: number
  text: string
  kind: BlockKind
  /** Present if the block is a cell of a table (docx, xlsx, csv, odt, html ...). */
  cell?: { table: number; row: number; col: number }
}

/**
 * body   visible text
 * meta   attribute values, comments' author names, link targets, sheet names
 * author value of a field that holds nothing but a person name (comment author)
 */
export type BlockKind = 'body' | 'meta' | 'author'

/** Replaces text[start, end) of a block. Edits of a block are sorted and never overlap. */
export interface Edit {
  start: number
  end: number
  text: string
}

/** Also called for technical names that are not in `OpenDocument.blocks`: they follow the replacements. */
export type EditsForBlock = (block: Block) => readonly Edit[]

export interface Rendered {
  bytes: Uint8Array
  /** Extension including the dot; differs from the input for formats we cannot write (.doc). */
  extension: string
}

export interface OpenDocument {
  blocks: Block[]
  /** Things the user must know, in German, e.g. images that are copied unchanged. */
  warnings: string[]
  /** Applies the edits and returns the new file. Everything else stays untouched. */
  render(edits: EditsForBlock): Promise<Rendered>
}

/** Services a format needs from its host. */
export interface FormatHost {
  /** Prints a self-contained HTML page to PDF (Chromium in the app, a stub in tests). */
  htmlToPdf(html: string, page: { widthPt: number; heightPt: number }): Promise<Uint8Array>
}

/** Expected failure with a German message for the user. */
export class DocumentError extends Error {
  override name = 'DocumentError'
}

// ---------------------------------------------------------------------------
// Persons and project
// ---------------------------------------------------------------------------

export type Confidence = 'high' | 'medium' | 'low'

/** An occurrence with a little context, for the review list. */
export interface Occurrence {
  file: string
  before: string
  match: string
  after: string
}

/** Another spelling found in the documents that belongs to one part of a person's name. */
export interface Variant {
  /** Spelling as found, e.g. "Mülller". */
  text: string
  /** The name part it stands for, e.g. "Müller". */
  part: string
  count: number
  /** false = the user decided that this is not the person. */
  enabled: boolean
  /** true = typed in by the user. */
  manual?: boolean
}

export interface Person {
  id: string
  first: string
  last: string
  gender: Gender
  fakeFirst: string
  fakeLast: string
  /** false = stays as it is in this run. */
  enabled: boolean
  confidence: Confidence
  /** Added by the user instead of the scan. */
  manual?: boolean
  /** Short German reasons, e.g. "Anrede «Frau»". */
  reasons: string[]
  count: number
  variants: Variant[]
  occurrences: Occurrence[]
}

export interface SourceFile {
  /** Absolute path. */
  path: string
  /** Path relative to the dropped folder, or just the file name. */
  relative: string
  size: number
}

export interface FileProblem {
  file: string
  message: string
}

export interface ScanResult {
  persons: Person[]
  filesRead: number
  words: number
  problems: FileProblem[]
  /** Non-fatal notes per file. */
  warnings: FileProblem[]
  /** false = language model could not be used, only rules and name lists were. */
  modelUsed: boolean
}

/** Absolute paths. */
export interface Folders {
  anonymized: string
  restored: string
}

/** A set of documents that belong together. This is the only place where real names are kept. */
export interface Project {
  version: 1
  id: string
  title: string
  createdAt: string
  updatedAt: string
  persons: Person[]
  /** null: made by version 1.0; gets its folders when they are needed for the first time. */
  folders: Folders | null
  files: ProjectFile[]
}

export interface ProjectFile {
  source: string
  output: string
  /** Of the copy as it was written, to notice later changes. Missing in files of version 1.0. */
  checksum?: string
}

export interface ProjectSummary {
  id: string
  title: string
  createdAt: string
  folders: Folders | null
  personCount: number
  fileCount: number
}

export interface FileOutcome {
  source: string
  /** Absolute path of the written copy, null if nothing was written. */
  output: string | null
  replacements: number
  /** Only when restoring: the project that was used for this file, null if none fitted. */
  projectId?: string | null
  error?: string
  warnings: string[]
}

export interface AnonymizeResult {
  project: Project
  files: FileOutcome[]
}

export interface RestoreResult {
  /** Each file is matched with a project of its own. */
  files: FileOutcome[]
  /** Replacement names found per person, most frequent first. */
  restored: { fake: string; real: string; count: number }[]
  /** Words that look like a misspelt replacement name and were left alone. */
  suspicious: { text: string; similarTo: string; count: number }[]
}

export interface Progress {
  phase: 'read' | 'analyse' | 'write'
  done: number
  total: number
  file?: string
}
