import iconv from 'iconv-lite'
import { DocumentError, type Block, type BlockKind, type Edit, type FormatHost, type OpenDocument } from '../types'
import { applyEdits } from './edits'
import { PERCENT_ENCODED, characterTable, decodePercent } from './encoding'

export async function openRtf(bytes: Uint8Array, _host: FormatHost): Promise<OpenDocument> {
  // RTF is a byte format: latin1 keeps one character per byte.
  const source = Buffer.from(bytes).toString('latin1')
  if (!/^\s*\{\\rtf/.test(source)) throw new DocumentError('Die Datei ist keine gültige RTF-Datei.')
  const reader = new RtfReader(source)
  reader.read()

  const blocks: Block[] = []
  const blockOf = new Map<Paragraph, Block>()
  for (const paragraph of reader.paragraphs) {
    const { text, kind, cell, isStyleName } = paragraph
    const block = { id: isStyleName ? -1 : blocks.length, text, kind, ...(cell && { cell }) }
    // The names of styles follow the replacements, but nobody shall be found there.
    if (!isStyleName) blocks.push(block)
    blockOf.set(paragraph, block)
  }
  const warnings: string[] = []
  if (reader.hasPictures) warnings.push('Bilder werden unverändert übernommen. Bitte prüfen, ob darauf Namen zu sehen sind.')
  if (reader.hasObjects) warnings.push('Eingebettete Objekte (z. B. Excel-Tabellen) werden unverändert übernommen und nicht nach Namen durchsucht.')

  return {
    blocks,
    warnings,
    async render(edits) {
      const changes: Edit[] = []
      let isEdited = false
      for (const [paragraph, block] of blockOf) {
        const blockEdits = edits(block)
        if (blockEdits.length === 0) continue
        isEdited = true
        if (!paragraph.isEmptied) changes.push(...changeRuns(paragraph.runs, blockEdits))
      }
      if (!isEdited && reader.emptiedRanges.length === 0) return { bytes: bytes.slice(), extension: '.rtf' }
      for (const { start, end } of reader.emptiedRanges) changes.push({ start, end, text: '' })
      changes.sort((a, b) => a.start - b.start)
      return { bytes: Uint8Array.from(Buffer.from(applyEdits(source, changes), 'latin1')), extension: '.rtf' }
    },
  }
}

/** Piece of a paragraph as written in the file. */
interface Run {
  text: string
  start: number
  end: number
  /** One byte per character; otherwise the run is an escape that can only be replaced as a whole. */
  isPlain: boolean
  /** A control word such as \tab that stands for `text` and never changes. */
  isFixed: boolean
  /** Follows a control word without a space in between: new text needs that space. */
  needsDelimiter: boolean
  /** Number of characters after \uN that readers without Unicode show instead. */
  fallbackLength: number
}

interface Paragraph {
  text: string
  kind: BlockKind
  cell?: Block['cell']
  runs: Run[]
  isEmptied: boolean
  isStyleName: boolean
}

/** Writes a replacement into the first run it touches, so it takes over that run's formatting. */
function changeRuns(runs: readonly Run[], edits: readonly Edit[]): Edit[] {
  const changes: Edit[] = []
  for (const edit of edits) {
    let isWritten = false
    let offset = 0
    for (const run of runs) {
      const from = Math.max(edit.start - offset, 0)
      const to = Math.min(edit.end - offset, run.text.length)
      const isInvisibleInside = run.text === '' && edit.start < offset && offset < edit.end
      offset += run.text.length
      if (run.isFixed || (from >= to && !isInvisibleInside)) continue
      const text = isWritten || isInvisibleInside ? '' : encodeText(edit.text, run.fallbackLength)
      isWritten ||= !isInvisibleInside
      changes.push({
        start: run.isPlain ? run.start + from : run.start,
        end: run.isPlain ? run.start + to : run.end,
        text: run.needsDelimiter && from === 0 ? ` ${text}` : text,
      })
    }
  }
  return changes
}

function encodeText(text: string, fallbackLength: number): string {
  return text.replace(/[^ -[\]-z|~]/g, (character) => {
    if (character === '\\' || character === '{' || character === '}') return `\\${character}`
    if (character === '\n') return '\\line '
    if (character === '\t') return '\\tab '
    const code = character.charCodeAt(0)
    return `\\u${code > 0x7fff ? code - 0x10000 : code}${'?'.repeat(fallbackLength) || ' '}`
  })
}

// ---------------------------------------------------------------------------
// Reader
// ---------------------------------------------------------------------------

/** A sequence of paragraphs, e.g. the body or one footnote. */
interface Stream {
  kind: BlockKind
  runs: Run[]
  table: { index: number; row: number; col: number } | null
  /** Nested groups hold separate values instead of formatted parts of one text. */
  splitsAtGroups: boolean
  isStylesheet: boolean
}

/** Everything that the end of a group restores. */
interface Group {
  /** What to do with text: container = ignore it, but look into nested groups. */
  content: 'text' | 'container' | 'skip' | 'fonts' | 'info' | 'authors'
  stream: Stream
  font: number | null
  fallbackLength: number
  isInTable: boolean
  /** Set if everything from here to the end of the group is removed from a changed copy. */
  emptiedFrom: number | null
}

/** Data and settings that hold no text written by a person. */
const SKIPPED_DESTINATIONS = new Set([
  'colortbl', 'expandedcolortbl', 'latentstyles', 'listtable', 'listoverridetable', 'listpicture', 'rsidtbl',
  'generator', 'xmlnstbl', 'themedata', 'colorschememapping', 'mmathPr', 'wgrffmtfilter', 'pgptbl', 'pgdsctbl',
  'defchp', 'defpap', 'fchars', 'lchars', 'datafield', 'objdata', 'objclass', 'blipuid', 'blipupi', 'passwordhash',
  'fontemb', 'fontfile', 'falt', 'panose', 'fname', 'pnseclvl', 'pn', 'nonesttables', 'nonshppict', 'sn',
  'atnref', 'atntime', 'atndate', 'atnicn', 'atnparent', 'atrfstart', 'atrfend',
])
const CONTAINERS = new Set(['pict', 'picprop', 'shp', 'shpinst', 'shpgrp', 'sp', 'do', 'background'])
const TEXT_DESTINATIONS = new Set([
  'header', 'headerl', 'headerr', 'headerf', 'footer', 'footerl', 'footerr', 'footerf', 'footnote', 'annotation',
  'ftnsep', 'ftnsepc', 'ftncn', 'aftnsep', 'aftnsepc', 'aftncn', 'shptxt', 'dptxbxtext', 'shprslt',
])
/** Not visible in the page itself: field codes, index entries, properties of shapes and form fields. */
const META_DESTINATIONS = new Set([
  'fldinst', 'xe', 'rxe', 'tc', 'tcn', 'sv', 'bkmkstart', 'bkmkend', 'ffname', 'ffdeftext', 'ffl', 'ffhelptext', 'ffstattext',
])
const AUTHOR_DESTINATIONS = new Set(['atnid', 'atnauthor'])
const AUTHOR_TABLES = new Set(['revtbl', 'protusertbl'])
/** Hold parts of the surrounding text. */
const TRANSPARENT_DESTINATIONS = new Set(['field', 'fldrslt', 'object', 'result', 'shppict', 'upr', 'ud', 'listtext', 'pntext'])

const PERSONAL_PROPERTIES = new Set(['author', 'operator', 'manager', 'company'])
/** Encoded second versions of shapes and properties: may repeat text and cannot be searched. Word opens the file without them. */
const HIDDEN_COPIES = new Set(['svb', 'datastore'])
const TEXT_PROPERTIES = new Set(['title', 'subject', 'category', 'keywords', 'comment', 'doccomm', 'hlinkbase'])

const CHARACTERS: Record<string, string> = {
  emdash: '—', endash: '–', emspace: '\u2003', enspace: '\u2002', qmspace: '\u2005', bullet: '•',
  lquote: '‘', rquote: '’', ldblquote: '“', rdblquote: '”', tab: '\t', line: '\n', softline: '\n', lbr: '\n',
}
const PARAGRAPH_ENDS = new Set(['par', 'sect', 'page', 'column', 'nestcell', 'nestrow'])

const CODE_PAGE_OF_CHARSET: Record<number, number> = {
  0: 1252, 77: 10000, 128: 932, 129: 949, 134: 936, 136: 950, 161: 1253, 162: 1254, 163: 1258,
  177: 1255, 178: 1256, 186: 1257, 204: 1251, 222: 874, 238: 1250, 254: 437, 255: 850,
}
const MULTI_BYTE_CODE_PAGES = new Set([932, 936, 949, 950, 65001])

class RtfReader {
  readonly paragraphs: Paragraph[] = []
  readonly emptiedRanges: { start: number; end: number }[] = []
  hasPictures = false
  hasObjects = false

  private position = 0
  private group: Group = {
    content: 'text', stream: newStream('body'), font: null, fallbackLength: 1, isInTable: false, emptiedFrom: null,
  }
  private readonly outerGroups: Group[] = []
  private isGroupStart = false
  private isIgnorable = false
  private tableCount = 0

  private documentCodePage = 1252
  private defaultFont: number | null = null
  private readonly codePageOfFont = new Map<number, number>()
  private describedFont = 0
  private incompleteCharacter: { bytes: number[]; start: number; end: number } | null = null
  /** End of the last control word if no space follows it. */
  private undelimitedEnd = -1

  constructor(private readonly source: string) {}

  read(): void {
    this.position = this.source.indexOf('{')
    do {
      const character = this.source[this.position]
      if (character === '{') this.openGroup()
      else if (character === '}') this.closeGroup()
      else if (character === '\\') this.readControl()
      else if (character === '\r' || character === '\n' || character === '\0') this.position++
      else this.readText()
    } while (this.outerGroups.length > 0 && this.position < this.source.length)
    while (this.outerGroups.length > 0) this.closeGroup()
  }

  private openGroup(): void {
    this.position++
    if (this.group.stream.splitsAtGroups) this.endParagraph()
    this.outerGroups.push({ ...this.group })
    if (this.group.content === 'authors') this.openStream('author')
    this.isGroupStart = true
    this.isIgnorable = false
  }

  private closeGroup(): void {
    const { stream, emptiedFrom } = this.group
    const outer = this.outerGroups.pop()!
    if (stream !== outer.stream || stream.splitsAtGroups || this.outerGroups.length === 0) this.endParagraph()
    if (emptiedFrom !== null && outer.emptiedFrom === null) this.emptiedRanges.push({ start: emptiedFrom, end: this.position })
    this.position++
    this.group = outer
    this.isGroupStart = false
  }

  private openStream(kind: BlockKind, splitsAtGroups = false): void {
    this.group.content = 'text'
    this.group.stream = { ...newStream(kind), splitsAtGroups }
    this.group.isInTable = false
  }

  // --- control words -------------------------------------------------------

  private readControl(): void {
    const start = this.position
    CONTROL_WORD.lastIndex = start
    const match = CONTROL_WORD.exec(this.source)
    if (!match) return this.readSymbol()

    const [written, word, digits, delimiter] = match as unknown as [string, string, string?, string?]
    const parameter = digits === undefined ? null : Number(digits)
    this.position += written.length
    if (word === 'u' && parameter !== null) return this.readUnicode(start, parameter, delimiter === undefined)
    if (delimiter === undefined) this.undelimitedEnd = this.position
    if (word === 'bin') {
      this.position += Math.max(parameter ?? 0, 0)
      return
    }
    const isGroupStart = this.isGroupStart
    this.isGroupStart = false
    if (this.group.content === 'skip') return
    if (isGroupStart && this.openDestination(word)) return
    this.applyControlWord(word, parameter, start)
  }

  /** Returns false if the word does not start a destination. */
  private openDestination(word: string): boolean {
    const { group } = this
    if (SKIPPED_DESTINATIONS.has(word)) group.content = 'skip'
    else if (HIDDEN_COPIES.has(word)) {
      group.content = 'skip'
      group.emptiedFrom = this.position
    }
    else if (word === 'fonttbl') group.content = 'fonts'
    else if (word === 'info') group.content = 'info'
    else if (AUTHOR_TABLES.has(word)) group.content = 'authors'
    else if (TRANSPARENT_DESTINATIONS.has(word)) this.hasObjects ||= word === 'object'
    else if (CONTAINERS.has(word)) {
      group.content = 'container'
      this.hasPictures ||= word === 'pict'
    } else if (word === 'stylesheet') {
      this.openStream('meta', true)
      group.stream.isStylesheet = true
    } else if (group.content === 'info' && PERSONAL_PROPERTIES.has(word)) {
      this.openStream(word === 'company' ? 'meta' : 'author')
      group.emptiedFrom = this.position
    } else if (group.content === 'info' && TEXT_PROPERTIES.has(word)) this.openStream('meta')
    else if (TEXT_DESTINATIONS.has(word)) this.openStream('body')
    else if (META_DESTINATIONS.has(word)) this.openStream('meta')
    else if (AUTHOR_DESTINATIONS.has(word)) this.openStream('author')
    // Text in an unknown place still has to be found.
    else if (this.isIgnorable && !group.stream.isStylesheet) this.openStream('meta', true)
    else return false
    return true
  }

  private applyControlWord(word: string, parameter: number | null, start: number): void {
    const { group } = this
    if (group.content === 'fonts') {
      if (word === 'f') this.describedFont = parameter ?? 0
      else if (word === 'fcharset' && CODE_PAGE_OF_CHARSET[parameter ?? 0]) {
        this.codePageOfFont.set(this.describedFont, CODE_PAGE_OF_CHARSET[parameter ?? 0]!)
      } else if (word === 'cpg' && parameter) this.codePageOfFont.set(this.describedFont, parameter)
      return
    }
    const character = CHARACTERS[word]
    if (character !== undefined) return this.addRun({ text: character, start, end: this.position, isFixed: character < ' ' })
    if (PARAGRAPH_ENDS.has(word)) return this.endParagraph()
    switch (word) {
      case 'cell': return this.endCell()
      case 'row': return this.endRow()
      case 'pard':
        group.isInTable = false
        return
      case 'intbl':
        group.isInTable = parameter !== 0
        return
      case 'f':
        group.font = parameter
        return
      case 'plain':
        group.font = null
        return
      case 'uc':
        group.fallbackLength = Math.max(parameter ?? 1, 0)
        return
      case 'deff':
        this.defaultFont = parameter
        return
      case 'mac':
        this.documentCodePage = 10000
        return
      case 'pc':
        this.documentCodePage = 437
        return
      case 'pca':
        this.documentCodePage = 850
        return
      case 'ansicpg':
        if (parameter && (iconv.encodingExists(String(parameter)) || parameter === 65001)) this.documentCodePage = parameter
        return
    }
  }

  private readSymbol(): void {
    const start = this.position
    const symbol = this.source[start + 1]
    if (symbol === '*') {
      this.isIgnorable = this.isGroupStart
      this.position += 2
      return
    }
    this.isGroupStart = false
    if (symbol === "'") {
      const byte = Number.parseInt(this.source.slice(start + 2, start + 4), 16)
      this.position = Math.min(start + 4, this.source.length)
      if (!Number.isNaN(byte)) this.addByte(byte, start, this.position)
      return
    }
    this.position += 2
    const end = this.position
    if (symbol === '\r' || symbol === '\n') {
      if (symbol === '\r' && this.source[end] === '\n') this.position++
      this.endParagraph()
    } else if (symbol === '\\' || symbol === '{' || symbol === '}') this.addRun({ text: symbol, start, end })
    else if (symbol === '~') this.addRun({ text: '\u00a0', start, end })
    else if (symbol === '_') this.addRun({ text: '-', start, end })
    // Only shows at the end of a line: part of a word, but not of its text.
    else if (symbol === '-') this.addRun({ text: '', start, end })
  }

  private readUnicode(start: number, code: number, isUndelimited: boolean): void {
    this.isGroupStart = false
    let remaining = this.group.fallbackLength
    let isFollowedByFallback = false
    while (remaining > 0 && this.position < this.source.length) {
      FALLBACK_CHARACTER.lastIndex = this.position
      const fallback = FALLBACK_CHARACTER.exec(this.source)
      if (!fallback) break
      this.position += fallback[0].length
      isFollowedByFallback = true
      remaining--
    }
    if (isUndelimited && !isFollowedByFallback) this.undelimitedEnd = this.position
    this.addRun({ text: String.fromCharCode(code & 0xffff), start, end: this.position })
  }

  // --- text ----------------------------------------------------------------

  private readText(): void {
    const start = this.position
    PLAIN_TEXT.lastIndex = start
    const written = PLAIN_TEXT.exec(this.source)![0]
    this.position += written.length
    this.isGroupStart = false
    if (this.group.content !== 'text') return
    const codePage = this.codePage()
    if (MULTI_BYTE_CODE_PAGES.has(codePage) && (this.incompleteCharacter || /[^\x00-\x7f]/.test(written))) {
      for (let i = 0; i < written.length; i++) this.addByte(written.charCodeAt(i), start + i, start + i + 1)
      return
    }
    const table = characterTable(encodingOf(codePage))
    const text = written.replace(/[^\x00-\x7f]/g, (character) => table[character.charCodeAt(0)]!)
    let position = 0
    for (const { 0: encoded, index } of text.matchAll(PERCENT_SEQUENCES)) {
      if (index > position) this.addRun({ text: text.slice(position, index), start: start + position, end: start + index, isPlain: true })
      position = index + encoded.length
      this.addRun({ text: decodePercent(encoded), start: start + index, end: start + position })
    }
    if (position < text.length) this.addRun({ text: text.slice(position), start: start + position, end: this.position, isPlain: true })
  }

  /** A byte in the current code page, written directly or as \'hh. */
  private addByte(byte: number, start: number, end: number): void {
    const codePage = this.codePage()
    if (!MULTI_BYTE_CODE_PAGES.has(codePage)) {
      return this.addRun({ text: characterTable(encodingOf(codePage))[byte]!, start, end })
    }
    const character = this.incompleteCharacter ?? { bytes: [], start, end }
    character.bytes.push(byte)
    character.end = end
    this.incompleteCharacter = null
    if (character.bytes.length < characterLength(character.bytes[0]!, codePage)) {
      this.incompleteCharacter = character
      return
    }
    const text = iconv.decode(Buffer.from(character.bytes), encodingOf(codePage))
    this.addRun({ text, start: character.start, end })
  }

  private codePage(): number {
    const font = this.group.font ?? this.defaultFont
    return (font === null ? undefined : this.codePageOfFont.get(font)) ?? this.documentCodePage
  }

  private addRun(run: Pick<Run, 'text' | 'start' | 'end'> & Partial<Run>): void {
    this.incompleteCharacter = null
    if (this.group.content !== 'text') return
    this.group.stream.runs.push({
      isPlain: false,
      isFixed: false,
      needsDelimiter: run.start === this.undelimitedEnd,
      fallbackLength: this.group.fallbackLength,
      ...run,
    })
  }

  // --- paragraphs and tables -----------------------------------------------

  private endParagraph(): void {
    const { stream, isInTable } = this.group
    if (isInTable) this.openTable(stream)
    else stream.table = null
    this.addParagraph(stream)
  }

  private endCell(): void {
    const { stream } = this.group
    const table = this.openTable(stream)
    this.addParagraph(stream)
    table.col++
  }

  private endRow(): void {
    const { stream } = this.group
    const table = this.openTable(stream)
    this.addParagraph(stream)
    table.row++
    table.col = 0
  }

  private openTable(stream: Stream): NonNullable<Stream['table']> {
    return (stream.table ??= { index: this.tableCount++, row: 0, col: 0 })
  }

  private addParagraph(stream: Stream): void {
    const { runs, kind, table } = stream
    stream.runs = []
    let text = runs.map((run) => run.text).join('')
    if (kind === 'author') text = text.replace(/;\s*$/, '')
    // Word starts every table of authors with an entry «Unknown».
    if (text.trim() === '' || (kind !== 'body' && !/\p{L}/u.test(text)) || (kind === 'author' && text === 'Unknown')) return
    this.paragraphs.push({
      text, kind, runs,
      isEmptied: this.group.emptiedFrom !== null,
      isStyleName: stream.isStylesheet,
      ...(table && { cell: { table: table.index, row: table.row, col: table.col } }),
    })
  }
}

const CONTROL_WORD = /\\([a-zA-Z]+)(-?\d+)?( )?/y
const PLAIN_TEXT = /[^\\{}\r\n\0]+/y
/** In the address of a link, which can also stand in the text. */
const PERCENT_SEQUENCES = new RegExp(PERCENT_ENCODED, 'g')
/** One character that stands in for a preceding \uN; line breaks in the file do not count. */
const FALLBACK_CHARACTER = /[\r\n]*(?:\\'[0-9a-fA-F]{2}|\\[^a-zA-Z*\r\n]|[^\\{}\r\n])/y

function newStream(kind: BlockKind): Stream {
  return { kind, runs: [], table: null, splitsAtGroups: false, isStylesheet: false }
}

function encodingOf(codePage: number): string {
  return codePage === 65001 ? 'utf8' : String(codePage)
}

function characterLength(firstByte: number, codePage: number): number {
  if (firstByte < 0x80) return 1
  if (codePage === 65001) return firstByte >= 0xf0 ? 4 : firstByte >= 0xe0 ? 3 : firstByte >= 0xc0 ? 2 : 1
  const isHalfWidthKatakana = codePage === 932 && firstByte >= 0xa1 && firstByte <= 0xdf
  return isHalfWidthKatakana ? 1 : 2
}
