import type { Block, Edit, FormatHost, OpenDocument } from '../types'
import { applyEdits } from './edits'
import { PERCENT_ENCODED, decodePercent, decodeText, encodeText, type DecodedText } from './encoding'

const MAX_BLOCK_LENGTH = 5000

/** How a passage of the file is written down, e.g. with JSON escapes. */
interface Syntax {
  /** Matches everything that reads differently from how it is written. */
  escapes: RegExp
  decode(escape: string): string
  encode(text: string): string
  /** Last step for a changed passage. */
  finish?(changed: string): string
}

/** Range of the file that becomes a block. */
interface Passage extends Pick<Block, 'kind' | 'cell'> {
  start: number
  end: number
  syntax: Syntax
}

export async function openPlainText(bytes: Uint8Array, _host: FormatHost): Promise<OpenDocument> {
  const source = decodeText(bytes)
  return openPassages(bytes, source, paragraphs(source.text), '.txt')
}

export async function openDelimited(bytes: Uint8Array, _host: FormatHost): Promise<OpenDocument> {
  const source = decodeText(bytes)
  const delimiter = detectDelimiter(source.text)
  return openPassages(bytes, source, cells(source.text, delimiter), delimiter === '\t' ? '.tsv' : '.csv')
}

export async function openJson(bytes: Uint8Array, _host: FormatHost): Promise<OpenDocument> {
  const source = decodeText(bytes)
  if (isJson(source.text)) return openPassages(bytes, source, jsonStrings(source.text), '.json')
  return openPassages(bytes, source, paragraphs(source.text), '.json', [
    'Die Datei ist kein gültiges JSON und wurde als einfacher Text gelesen.',
  ])
}

function openPassages(
  bytes: Uint8Array,
  source: DecodedText,
  passages: readonly Passage[],
  extension: string,
  warnings: string[] = [],
): OpenDocument {
  const raw = source.text
  const blocks = passages.map(({ start, end, kind, cell, syntax }, id): Block => ({
    id,
    kind,
    text: raw.slice(start, end).replace(syntax.escapes, (escape) => syntax.decode(escape)),
    ...(cell && { cell }),
  }))

  return {
    blocks,
    warnings,
    async render(edits) {
      const changes: Edit[] = []
      passages.forEach(({ start, end, syntax }, index) => {
        const blockEdits = edits(blocks[index]!)
        if (blockEdits.length === 0) return
        const changed = changePassage(raw.slice(start, end), syntax, blockEdits)
        changes.push({ start, end, text: syntax.finish ? syntax.finish(changed) : changed })
      })
      if (changes.length === 0) return { bytes: bytes.slice(), extension }
      return { bytes: encodeText(applyEdits(raw, changes), source), extension }
    },
  }
}

/** Applies edits, whose offsets refer to the decoded text, to the text as written in the file. */
function changePassage(written: string, syntax: Syntax, edits: readonly Edit[]): string {
  const offsets: number[] = []
  let position = 0
  for (const match of written.matchAll(syntax.escapes)) {
    while (position < match.index) offsets.push(position++)
    for (let i = 0; i < syntax.decode(match[0]).length; i++) offsets.push(position)
    position += match[0].length
  }
  while (position <= written.length) offsets.push(position++)
  return applyEdits(written, edits.map((edit) => ({
    start: offsets[edit.start]!,
    end: offsets[edit.end]!,
    text: syntax.encode(edit.text),
  })))
}

// ---------------------------------------------------------------------------
// Plain text
// ---------------------------------------------------------------------------

/** «u» and «¨» as two characters (common on the Mac) read as «ü», and so does «%C3%BC» in a link. */
const ENCODED_CHARACTER = `\\p{L}\\p{M}+|${PERCENT_ENCODED}`

function decodeCharacter(written: string): string {
  return written.startsWith('%') ? decodePercent(written) : written.normalize('NFC')
}

/** Line breaks read as «\n» and are written as in the rest of the file. */
function lineBreakSyntax(raw: string): Syntax {
  const lineBreak = /\r\n|\r|\n/.exec(raw)?.[0] ?? '\n'
  return {
    escapes: new RegExp(`\\r\\n|\\r|${ENCODED_CHARACTER}`, 'gu'),
    decode: (escape) => (escape.startsWith('\r') ? '\n' : decodeCharacter(escape)),
    encode: (text) => text.replaceAll('\n', lineBreak),
  }
}

/** Text between blank lines. */
function paragraphs(raw: string): Passage[] {
  const syntax = lineBreakSyntax(raw)
  const passages: Passage[] = []
  let lines: { start: number; end: number }[] = []
  const finishParagraph = () => {
    for (const { start, end } of limitLength(raw, lines)) passages.push({ start, end, kind: 'body', syntax })
    lines = []
  }
  for (const line of linesOf(raw)) {
    if (raw.slice(line.start, line.end).trim() === '') finishParagraph()
    else lines.push(line)
  }
  finishParagraph()
  return passages
}

function* linesOf(raw: string): Generator<{ start: number; end: number }> {
  let start = 0
  for (const lineBreak of raw.matchAll(/\r\n|\r|\n/g)) {
    yield { start, end: lineBreak.index }
    start = lineBreak.index + lineBreak[0].length
  }
  yield { start, end: raw.length }
}

/** Splits a long paragraph at line ends, if possible at the end of a sentence because a name cannot continue there. */
function* limitLength(raw: string, lines: readonly { start: number; end: number }[]): Generator<{ start: number; end: number }> {
  let first = 0
  while (first < lines.length) {
    const start = lines[first]!.start
    let last = first
    while (last + 1 < lines.length && lines[last + 1]!.end - start <= MAX_BLOCK_LENGTH) last++
    if (last + 1 < lines.length) {
      for (let i = last; i > first && lines[i]!.end - start > MAX_BLOCK_LENGTH / 2; i--) {
        if (/[.!?:;]\s*$/.test(raw.slice(lines[i]!.start, lines[i]!.end))) {
          last = i
          break
        }
      }
    }
    yield { start, end: lines[last]!.end }
    first = last + 1
  }
}

// ---------------------------------------------------------------------------
// CSV and TSV
// ---------------------------------------------------------------------------

/** In order of preference: a comma is also common inside German text. */
const DELIMITERS = ['\t', ';', '|', ',']

interface Field {
  start: number
  end: number
  /** The range excludes the quotes. */
  quoted: boolean
  row: number
  col: number
}

function cells(raw: string, delimiter: string | null): Passage[] {
  const lineBreaks = lineBreakSyntax(raw)
  const quoted: Syntax = {
    escapes: new RegExp(`""|${lineBreaks.escapes.source}`, 'gu'),
    decode: (escape) => (escape === '""' ? '"' : lineBreaks.decode(escape)),
    encode: (text) => lineBreaks.encode(text).replaceAll('"', '""'),
  }
  const unquoted: Syntax = {
    ...lineBreaks,
    finish: (changed) => {
      const needsQuotes = /["\r\n]/.test(changed) || (delimiter !== null && changed.includes(delimiter))
      return needsQuotes ? `"${changed.replaceAll('"', '""')}"` : changed
    },
  }
  const passages: Passage[] = []
  for (const field of fieldsOf(raw, delimiter)) {
    if (field.start === field.end) continue
    const { start, end, row, col } = field
    passages.push({ start, end, kind: 'body', cell: { table: 0, row, col }, syntax: field.quoted ? quoted : unquoted })
  }
  return passages
}

/** Quotes as in RFC 4180. A field whose quotes do not match up is taken literally. */
function* fieldsOf(raw: string, delimiter: string | null): Generator<Field> {
  let position = 0
  let row = 0
  let col = 0
  let quotesAreBroken = false
  const isFieldEnd = (index: number) => index === raw.length || raw[index] === '\r' || raw[index] === '\n' || raw[index] === delimiter

  while (position < raw.length) {
    let end = -1
    let quoted = false
    if (raw[position] === '"' && !quotesAreBroken) {
      const closing = closingQuote(raw, position + 1)
      if (closing === -1) quotesAreBroken = true
      else if (isFieldEnd(closing + 1)) {
        quoted = true
        end = closing + 1
      }
    }
    if (!quoted) {
      end = position
      while (!isFieldEnd(end)) end++
    }
    yield quoted
      ? { start: position + 1, end: end - 1, quoted, row, col }
      : { start: position, end, quoted, row, col }

    if (raw[end] === delimiter) {
      col++
      position = end + 1
    } else {
      row++
      col = 0
      position = raw.startsWith('\r\n', end) ? end + 2 : end + 1
    }
  }
}

function closingQuote(raw: string, from: number): number {
  let quote = raw.indexOf('"', from)
  while (quote !== -1 && raw[quote + 1] === '"') quote = raw.indexOf('"', quote + 2)
  return quote
}

/** null = the file has a single column. */
function detectDelimiter(raw: string): string | null {
  // Excel's own way to name the delimiter in the first line.
  const declared = /^sep=(.)\r?\n/i.exec(raw)?.[1]
  if (declared) return declared

  const sample = raw.slice(0, 100_000)
  let best: { delimiter: string; regularity: number } | null = null
  for (const delimiter of DELIMITERS) {
    const regularity = regularityOf(sample, delimiter)
    if (regularity > 0.9) return delimiter
    if (regularity > (best?.regularity ?? 0)) best = { delimiter, regularity }
  }
  return best && best.regularity > 0.4 ? best.delimiter : null
}

/** Share of the rows that have the most frequent number of columns, 0 if that number is 1. */
function regularityOf(sample: string, delimiter: string): number {
  const columnsOfRow = new Map<number, number>()
  for (const field of fieldsOf(sample, delimiter)) {
    if (field.row >= 200) break
    if (field.col > 0 || field.end > field.start) columnsOfRow.set(field.row, field.col + 1)
  }
  const frequency = new Map<number, number>()
  for (const columns of columnsOfRow.values()) frequency.set(columns, (frequency.get(columns) ?? 0) + 1)
  const [columns, rows] = [...frequency].sort((a, b) => b[1] - a[1])[0] ?? [1, 0]
  return columns > 1 ? rows / columnsOfRow.size : 0
}

// ---------------------------------------------------------------------------
// JSON
// ---------------------------------------------------------------------------

/** Also accepts one JSON value per line («JSON Lines»). */
function isJson(raw: string): boolean {
  const isValid = (text: string) => {
    try {
      JSON.parse(text)
      return true
    } catch {
      return false
    }
  }
  return isValid(raw) || (raw.trim() !== '' && raw.split('\n').every((line) => line.trim() === '' || isValid(line)))
}

function jsonStrings(raw: string): Passage[] {
  const isAscii = !/[^\x00-\x7f]/.test(raw)
  const syntax: Syntax = {
    escapes: new RegExp(`\\\\(?:u[0-9a-fA-F]{4}|[^u])|${ENCODED_CHARACTER}`, 'gu'),
    decode: (escape) => (escape.startsWith('\\') ? JSON.parse(`"${escape}"`) as string : decodeCharacter(escape)),
    encode: (text) => {
      const escaped = JSON.stringify(text).slice(1, -1)
      return isAscii ? escaped.replace(/[^\x00-\x7f]/g, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`) : escaped
    },
  }
  const passages: Passage[] = []
  let quote = raw.indexOf('"')
  while (quote !== -1) {
    const start = quote + 1
    let end = start
    while (raw[end] !== '"') end += raw[end] === '\\' ? 2 : 1
    let next = end + 1
    while (/\s/.test(raw[next] ?? '')) next++
    if (end > start) passages.push({ start, end, kind: raw[next] === ':' ? 'meta' : 'body', syntax })
    quote = raw.indexOf('"', end + 1)
  }
  return passages
}
