/**
 * Byte-faithful editing of XML and HTML. A document is never parsed into a tree
 * and written again: a scanner finds the texts together with their position in
 * the source, and an edit replaces exactly that piece of the source.
 */
import iconv from 'iconv-lite'
import type { Block, BlockKind, Edit, EditsForBlock, OpenDocument, Rendered } from '../types'
import { applyEdits, applyEditsToPieces } from './edits'
import { PERCENT_ENCODED, characterTable, decodePercent, decodeText, encodeText } from './encoding'
import { crc32, type ZipArchive, type ZipEntry } from './zip'

// ---------------------------------------------------------------------------
// Bytes and characters
// ---------------------------------------------------------------------------

export interface MarkupSource {
  text: string
  encode(text: string): Uint8Array
  /** Characters outside of this set must be written as numeric entities. */
  canEncode(character: string): boolean
}

const MULTI_BYTE_CHARSET = /^(?:shift|sjis|ms_kanji|gb|x-gbk|hz-|euc|big5|cn-big5|iso-2022|ks_c|cp9[345]\d)/i
const LATIN1_CHARSET = /^(?:iso-?8859-?1|latin-?1|us-ascii|ascii)$/i

/** `declared`: charset named in the document itself, null if there is none. */
export function decodeMarkup(bytes: Uint8Array, declared: string | null): MarkupSource {
  const decoded = decodeText(bytes)
  const isAscii = decoded.encoding === 'utf-8' && !decoded.bom && decoded.text.length === bytes.length
  const isUnicode = decoded.bom || decoded.encoding.startsWith('utf')
  // Valid UTF-8 with special characters is UTF-8, whatever the document claims.
  if (declared && (isAscii || !isUnicode) && !/^utf-?(?:8|16)/i.test(declared) && iconv.encodingExists(declared)) {
    return MULTI_BYTE_CHARSET.test(declared) ? decodeWithIconv(bytes, declared) : decodeWithTable(bytes, declared)
  }
  if (!isUnicode) return decodeWithTable(bytes, decoded.encoding)
  return { text: decoded.text, encode: (text) => encodeText(text, decoded), canEncode: () => true }
}

function decodeWithIconv(bytes: Uint8Array, charset: string): MarkupSource {
  const encoding = charset as Parameters<typeof iconv.decode>[1]
  return {
    text: iconv.decode(bytes, encoding),
    encode: (text) => iconv.encode(text, encoding),
    canEncode: (character) => iconv.decode(iconv.encode(character, encoding), encoding) === character,
  }
}

function decodeWithTable(bytes: Uint8Array, charset: string): MarkupSource {
  // Browsers read Latin-1 as windows-1252 as well.
  const table = characterTable(LATIN1_CHARSET.test(charset) ? 'windows-1252' : charset)
  const byteOf = new Map(table.map((character, byte) => [character, byte]))
  const parts: string[] = []
  for (let start = 0; start < bytes.length; start += 8192) {
    parts.push(Array.from(bytes.subarray(start, start + 8192), (byte) => table[byte]!).join(''))
  }
  return {
    text: parts.join(''),
    encode: (text) => Uint8Array.from({ length: text.length }, (_, index) => byteOf.get(text[index]!) ?? 0x3f),
    canEncode: (character) => byteOf.has(character),
  }
}

/** `encoding="..."` of an XML declaration. */
export function declaredXmlEncoding(bytes: Uint8Array): string | null {
  const head = Buffer.from(bytes.subarray(0, 200)).toString('latin1')
  return /^\s*<\?xml[^>]*?\sencoding\s*=\s*["']([^"']+)["']/.exec(head)?.[1] ?? null
}

// ---------------------------------------------------------------------------
// Codecs: how characters are written in a certain place of the source
// ---------------------------------------------------------------------------

export interface Codec {
  /**
   * Source sequences that stand for another text, and characters that `encode`
   * would write differently. All the rest means itself.
   */
  special: RegExp
  decode(sequence: string): string
  encode(text: string): string
}

const LATIN1_ENTITIES = (
  'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr ' +
  'deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest ' +
  'Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ' +
  'ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig ' +
  'agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml ' +
  'eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml'
).split(' ')

const OTHER_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  Tab: '\t', NewLine: '\n', period: '.', comma: ',', colon: ':', commat: '@', lowbar: '_', hyphen: '‐', dash: '‐',
  ensp: ' ', emsp: ' ', thinsp: ' ', zwnj: '\u200C', zwj: '\u200D', lrm: '‎', rlm: '‏',
  ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„', lsaquo: '‹', rsaquo: '›',
  dagger: '†', Dagger: '‡', bull: '•', hellip: '…', permil: '‰', euro: '€', trade: '™', larr: '←', rarr: '→',
  OElig: 'Œ', oelig: 'œ', Yuml: 'Ÿ', fnof: 'ƒ', circ: 'ˆ', tilde: '˜',
  Abreve: 'Ă', abreve: 'ă', Aogon: 'Ą', aogon: 'ą', Cacute: 'Ć', cacute: 'ć', Ccaron: 'Č', ccaron: 'č',
  Dcaron: 'Ď', dcaron: 'ď', Dstrok: 'Đ', dstrok: 'đ', Ecaron: 'Ě', ecaron: 'ě', Eogon: 'Ę', eogon: 'ę',
  Gbreve: 'Ğ', gbreve: 'ğ', Idot: 'İ', imath: 'ı', inodot: 'ı', Lstrok: 'Ł', lstrok: 'ł', Nacute: 'Ń', nacute: 'ń',
  Ncaron: 'Ň', ncaron: 'ň', Odblac: 'Ő', odblac: 'ő', Rcaron: 'Ř', rcaron: 'ř', Sacute: 'Ś', sacute: 'ś',
  Scaron: 'Š', scaron: 'š', Scedil: 'Ş', scedil: 'ş', Tcaron: 'Ť', tcaron: 'ť', Tcedil: 'Ţ', tcedil: 'ţ',
  Udblac: 'Ű', udblac: 'ű', Uring: 'Ů', uring: 'ů', Zacute: 'Ź', zacute: 'ź', Zcaron: 'Ž', zcaron: 'ž', Zdot: 'Ż', zdot: 'ż',
}

const ENTITIES = new Map<string, string>([
  ...LATIN1_ENTITIES.map((name, index): [string, string] => [name, String.fromCharCode(0xa0 + index)]),
  ...Object.entries(OTHER_ENTITIES),
])

const FULL_ENTITY = '&#\\d{1,8};?|&#[xX][\\da-fA-F]{1,6};?|&[A-Za-z][A-Za-z\\d]{1,31};'
/** HTML allows the oldest names without a semicolon. */
const OPEN_ENTITY = `&(?:${[...LATIN1_ENTITIES, 'amp', 'lt', 'gt', 'quot'].join('|')})`
const TEXT_ENTITY = `${FULL_ENTITY}|${OPEN_ENTITY}`
const ATTRIBUTE_ENTITY = `${FULL_ENTITY}|${OPEN_ENTITY}(?![=A-Za-z\\d])`

export function decodeEntity(entity: string): string {
  const name = entity.replace(/^&|;$/g, '')
  if (!name.startsWith('#')) return ENTITIES.get(name) ?? entity
  const code = /^#x/i.test(name) ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10)
  // Old web pages number the special characters of Windows.
  if (code >= 0x80 && code <= 0x9f) return characterTable('windows-1252')[code]!
  const isCharacter = code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
  return isCharacter ? String.fromCodePoint(code) : entity
}

function decodeSequence(sequence: string): string {
  if (sequence.startsWith('&')) return decodeEntity(sequence)
  return sequence.length > 1 && sequence.startsWith('%') ? decodePercent(sequence) : sequence
}

const escapeText = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

/** `&#39;` instead of `&apos;` because old HTML does not know the latter. */
const escapeAttribute = (text: string): string =>
  escapeText(text).replaceAll('"', '&quot;').replaceAll("'", '&#39;')
    .replaceAll('\t', '&#9;').replaceAll('\n', '&#10;').replaceAll('\r', '&#13;')

export const TEXT: Codec = {
  special: new RegExp(`${TEXT_ENTITY}|${PERCENT_ENCODED}|[&<>]`, 'g'),
  decode: decodeSequence,
  encode: escapeText,
}

/** Text in which any amount of white space is shown as one space. */
export const FLOWING_TEXT: Codec = {
  special: new RegExp(`${TEXT_ENTITY}|${PERCENT_ENCODED}|[&<>]|[ \\t\\n\\f\\r]{2,}|[\\t\\n\\f\\r]`, 'g'),
  decode: (sequence) => (/^\s/.test(sequence) ? ' ' : decodeSequence(sequence)),
  encode: escapeText,
}

export const CDATA: Codec = {
  special: new RegExp(PERCENT_ENCODED, 'g'),
  decode: decodePercent,
  encode: (text) => text.replaceAll(']]>', ']]]]><![CDATA[>'),
}

export const ATTRIBUTE: Codec = {
  special: new RegExp(`${ATTRIBUTE_ENTITY}|${PERCENT_ENCODED}|[&<>"'\\t\\n\\r]`, 'g'),
  decode: decodeSequence,
  encode: escapeAttribute,
}

/** HTML attribute value without quotes. */
export const UNQUOTED_ATTRIBUTE: Codec = {
  special: new RegExp(`${ATTRIBUTE_ENTITY}|${PERCENT_ENCODED}|[&<>"'=\`]`, 'g'),
  decode: decodeSequence,
  encode: (text) => escapeAttribute(text).replaceAll(' ', '&#32;').replaceAll('=', '&#61;').replaceAll('`', '&#96;'),
}

/** In a place that holds nothing but an address, everything can be encoded. */
const PERCENT_SEQUENCE =
  '%[0-7][\\da-fA-F]|%[c-dC-D][\\da-fA-F]%[89abAB][\\da-fA-F]|%[eE][\\da-fA-F](?:%[89abAB][\\da-fA-F]){2}' +
  '|%[fF][0-7](?:%[89abAB][\\da-fA-F]){3}|%[89a-fA-F][\\da-fA-F]'

export const URL_ATTRIBUTE: Codec = {
  special: new RegExp(`${ATTRIBUTE_ENTITY}|${PERCENT_SEQUENCE}|[&<>"'%\`{|}^\\s]`, 'g'),
  decode: decodeSequence,
  encode: (text) => escapeAttribute(text.replace(/[\s"<>%`{|}^]/g, encodeURIComponent)),
}

/** Text that may contain an address, e.g. the field code HYPERLINK "mailto:hans.m%C3%BCller@example.org". */
export const TEXT_WITH_ADDRESSES: Codec = {
  special: new RegExp(`${PERCENT_SEQUENCE}|${TEXT.special.source}`, 'g'),
  decode: decodeSequence,
  encode: escapeText,
}

/** Excel writes characters that XML forbids or changes as `_x000D_`, Word writes spaces in ids as `_x0020_`. */
export function withOfficeEscapes(codec: Codec): Codec {
  return {
    special: new RegExp(`_x[\\da-fA-F]{4}_|${codec.special.source}`, 'g'),
    decode: (sequence) =>
      sequence.startsWith('_x') ? String.fromCharCode(Number.parseInt(sequence.slice(2, 6), 16)) : codec.decode(sequence),
    encode: (text) => codec.encode(text.replace(/_(?=x[\da-fA-F]{4}_)/g, '_x005F_')),
  }
}

/** A stretch of source and the text it stands for: identical, or one special sequence. */
export interface Atom {
  text: string
  start: number
  end: number
}

export function splitAtoms(source: string, start: number, end: number, codec: Codec): Atom[] {
  const raw = source.slice(start, end)
  const atoms: Atom[] = []
  let position = 0
  for (const match of raw.matchAll(codec.special)) {
    if (match.index > position) atoms.push({ text: raw.slice(position, match.index), start: start + position, end: start + match.index })
    position = match.index + match[0].length
    atoms.push({ text: codec.decode(match[0]), start: start + match.index, end: start + position })
  }
  if (position < raw.length) atoms.push({ text: raw.slice(position), start: start + position, end })
  return atoms
}

export const textOfAtoms = (atoms: readonly Atom[]): string => atoms.map((atom) => atom.text).join('')

/** Atoms of the decoded range [from, to). */
export function sliceAtoms(atoms: readonly Atom[], from: number, to: number): Atom[] {
  const result: Atom[] = []
  let offset = 0
  for (const atom of atoms) {
    const start = Math.max(from - offset, 0)
    const end = Math.min(to - offset, atom.text.length)
    offset += atom.text.length
    if (start >= end) continue
    const isWhole = start === 0 && end === atom.text.length
    result.push(isWhole ? atom : { text: atom.text.slice(start, end), start: atom.start + start, end: atom.start + end })
  }
  return result
}

export function decodeRange(source: string, start: number, end: number, codec: Codec): string {
  return textOfAtoms(splitAtoms(source, start, end, codec))
}

// ---------------------------------------------------------------------------
// Blocks under construction
// ---------------------------------------------------------------------------

interface Piece {
  text: string
  /** A virtual piece that stands for an element such as a tab. */
  fixed?: boolean
  start: number
  end: number
  codec: Codec
  /** Element whose white space at the edges is dropped unless it says xml:space="preserve". */
  holder?: XmlElement
}

/**
 * technical: names of styles, ids and the like. They follow the replacements, but are no blocks of the
 * document: nobody shall be found there, because Office has a theme called Larissa and a font called Roman.
 */
export type DraftKind = BlockKind | 'technical'

export class BlockDraft {
  readonly pieces: Piece[] = []

  constructor(readonly kind: DraftKind, public cell?: Block['cell']) {}

  get text(): string {
    return this.pieces.map((piece) => piece.text).join('')
  }

  add(atoms: readonly Atom[], codec: Codec, holder?: XmlElement): this {
    for (const { text, start, end } of atoms) this.pieces.push({ text, start, end, codec, ...(holder && { holder }) })
    return this
  }

  addFixed(text: string): void {
    this.pieces.push({ text, fixed: true, start: 0, end: 0, codec: TEXT })
  }
}

/** New names by old name in lower case, for things that other places refer to. */
export interface Renames {
  sheets: ReadonlyMap<string, string>
  columns: ReadonlyMap<string, string>
  identifiers: ReadonlyMap<string, string>
  styles: ReadonlyMap<string, string>
}

export const NO_RENAMES: Renames = { sheets: new Map(), columns: new Map(), identifiers: new Map(), styles: new Map() }

/** The edits of one `render` call. */
export interface RenderContext {
  editsOf(draft: BlockDraft): readonly Edit[]
  renames: Renames
  /** false if the whole document has no edits. */
  isEdited: boolean
}

interface Rewrite {
  start: number
  end: number
  /** New source text, or null to leave it as it is. */
  compute(context: RenderContext): string | null
}

/** One XML part or HTML file: its source, its blocks, and changes that are no blocks. */
export class MarkupPart {
  readonly source: string
  readonly drafts: BlockDraft[] = []
  private readonly detached = new Set<BlockDraft>()
  private readonly rewrites: Rewrite[] = []

  constructor(private readonly origin: MarkupSource) {
    this.source = origin.text
  }

  draft(kind: DraftKind, cell?: Block['cell']): BlockDraft {
    const draft = new BlockDraft(kind, cell)
    this.drafts.push(draft)
    return draft
  }

  /** Block for a single range of the source. */
  block(kind: DraftKind, start: number, end: number, codec: Codec, cell?: Block['cell']): BlockDraft {
    return this.draft(kind, cell).add(splitAtoms(this.source, start, end, codec), codec)
  }

  /** A block that is not written by itself but by a rewrite, because its new text needs a check first. */
  detachedBlock(kind: DraftKind, start: number, end: number, codec: Codec): BlockDraft {
    const draft = this.block(kind, start, end, codec)
    this.detached.add(draft)
    return draft
  }

  rewrite(start: number, end: number, compute: Rewrite['compute']): void {
    this.rewrites.push({ start, end, compute })
  }

  remove(start: number, end: number): void {
    if (end > start) this.rewrite(start, end, () => '')
  }

  /** For encoded second versions of a text, which cannot be searched. Office opens the document without them. */
  removeIfEdited({ nameStart, end, quoted }: MarkupAttribute): void {
    this.rewrite(nameStart, quoted ? end + 1 : end, ({ isEdited }) => (isEdited ? '' : null))
  }

  /** Path of a template: the folders contain the name of the user and are of no use in a copy. */
  fileNameBlock({ start, end }: MarkupAttribute): void {
    const folders = /^.*(?:[/\\]|%2[fF]|%5[cC])/s.exec(this.source.slice(start, end))?.[0] ?? ''
    this.remove(start, start + folders.length)
    this.block('meta', start + folders.length, end, URL_ATTRIBUTE)
  }

  /** null = nothing has changed. */
  render(context: RenderContext): Uint8Array | null {
    const patches: Edit[] = []
    for (const { start, end, compute } of this.rewrites) {
      const text = compute(context)
      if (text !== null) patches.push({ start, end, text: this.escapeUnencodable(text) })
    }
    for (const draft of this.drafts) {
      if (this.detached.has(draft)) continue
      const edits = context.editsOf(draft)
      if (edits.length > 0) this.addPatches(patches, draft, edits)
    }
    if (patches.length === 0) return null
    patches.sort((a, b) => a.start - b.start || a.end - b.end)
    const result = applyEdits(this.source, patches)
    return result === this.source ? null : this.origin.encode(result)
  }

  private addPatches(patches: Edit[], draft: BlockDraft, edits: readonly Edit[]): void {
    const texts = applyEditsToPieces(draft.pieces, edits)
    const holders = new Map<XmlElement, { before: string; after: string }>()
    draft.pieces.forEach((piece, index) => {
      const text = texts[index]!
      if (text !== piece.text) {
        patches.push({ start: piece.start, end: piece.end, text: this.escapeUnencodable(piece.codec.encode(text)) })
      }
      if (!piece.holder) return
      const holder = holders.get(piece.holder) ?? { before: '', after: '' }
      holders.set(piece.holder, { before: holder.before + piece.text, after: holder.after + text })
    })
    for (const [element, { before, after }] of holders) {
      const hasNewEdge = (/^\s/.test(after) && !/^\s/.test(before)) || (/\s$/.test(after) && !/\s$/.test(before))
      if (!hasNewEdge || this.source.slice(element.start, element.end).includes('xml:space')) continue
      const position = element.start + 1 + element.rawName.length
      patches.push({ start: position, end: position, text: ' xml:space="preserve"' })
    }
  }

  private escapeUnencodable(text: string): string {
    return text.replace(/[^\x00-\x7f]/gu, (character) =>
      this.origin.canEncode(character) ? character : `&#${character.codePointAt(0)};`)
  }
}

export function readPart(entry: ZipEntry): MarkupPart {
  const bytes = entry.read()
  return new MarkupPart(decodeMarkup(bytes, declaredXmlEncoding(bytes)))
}

/** Base64, e.g. a picture inside of an XML part. */
const isBinaryData = (text: string): boolean => text.length > 2000 && /^[\w+/=\r\n-]+$/.test(text)

/** Gives every draft that can hold a name a block. Those with a number are the blocks of the document. */
export function numberBlocks(drafts: readonly BlockDraft[], blocks: Block[], blockOf: Map<BlockDraft, Block>): void {
  for (const draft of drafts) {
    const { kind, cell, text } = draft
    if (!(kind === 'body' ? /\S/ : /\p{L}/u).test(text) || isBinaryData(text)) continue
    const isTechnical = kind === 'technical'
    const block: Block = { id: isTechnical ? -1 : blocks.length, text, kind: isTechnical ? 'meta' : kind, ...(cell && { cell }) }
    if (!isTechnical) blocks.push(block)
    blockOf.set(draft, block)
  }
}

// ---------------------------------------------------------------------------
// Documents made of parts in a ZIP container
// ---------------------------------------------------------------------------

type RenameScope = keyof Renames
const RENAME_SCOPES: readonly RenameScope[] = ['sheets', 'columns', 'identifiers', 'styles']

/** A name that other places refer to. `sanitize` returns a name that the program accepts. */
export interface NamedThing {
  scope: RenameScope
  draft: BlockDraft
  sanitize(name: string, taken: ReadonlySet<string>): string
}

export class ContainerDocument implements OpenDocument {
  readonly blocks: Block[] = []
  readonly warnings: string[] = []
  readonly named: NamedThing[] = []
  private readonly items: { entry: ZipEntry; part?: MarkupPart; child?: OpenDocument }[] = []
  private readonly removed: ZipEntry[] = []
  private readonly blockOf = new Map<BlockDraft, Block>()
  private readonly firstBlockOf = new Map<OpenDocument, number>()
  private tableCount = 0

  constructor(private readonly archive: ZipArchive, private readonly extension: string) {}

  addPart(entry: ZipEntry, part: MarkupPart): void {
    this.items.push({ entry, part })
  }

  addChild(entry: ZipEntry, child: OpenDocument): void {
    this.items.push({ entry, child })
  }

  removeEntry(entry: ZipEntry): void {
    this.removed.push(entry)
  }

  nextTable(): number {
    return this.tableCount++
  }

  /** Numbers the blocks once all parts have been read. */
  finish(): this {
    for (const { part, child } of this.items) {
      if (part) numberBlocks(part.drafts, this.blocks, this.blockOf)
      if (child) this.adopt(child)
    }
    return this
  }

  private adopt(child: OpenDocument): void {
    this.firstBlockOf.set(child, this.blocks.length)
    const firstTable = this.tableCount
    for (const block of child.blocks) {
      const cell = block.cell && { ...block.cell, table: firstTable + block.cell.table }
      if (cell) this.tableCount = Math.max(this.tableCount, cell.table + 1)
      this.blocks.push({ ...block, id: this.blocks.length, ...(cell && { cell }) })
    }
  }

  async render(edits: EditsForBlock): Promise<Rendered> {
    const editsOnce = askOnce(edits)
    const context: RenderContext = {
      editsOf: (draft) => this.editsOf(draft, editsOnce),
      renames: this.renames(editsOnce),
      isEdited: this.blocks.some((block) => editsOnce(block).length > 0),
    }
    const changes = new Map<ZipEntry, Uint8Array | null>(this.removed.map((entry) => [entry, null]))
    for (const { entry, part, child } of this.items) {
      const content = part
        ? part.render(context)
        : changedBytes(entry, await child!.render(this.editsForChild(child!, editsOnce)))
      if (content) changes.set(entry, content)
    }
    return { bytes: this.archive.rewrite(changes), extension: this.extension }
  }

  private editsOf(draft: BlockDraft, edits: EditsForBlock): readonly Edit[] {
    const block = this.blockOf.get(draft)
    return block ? edits(block) : []
  }

  private editsForChild(child: OpenDocument, edits: EditsForBlock): EditsForBlock {
    const first = this.firstBlockOf.get(child)!
    return (block) => edits(this.blocks[first + block.id] ?? block)
  }

  private renames(edits: EditsForBlock): Renames {
    const renames = Object.fromEntries(RENAME_SCOPES.map((scope) => [scope, new Map<string, string>()])) as
      Record<RenameScope, Map<string, string>>
    for (const scope of RENAME_SCOPES) {
      const things = this.named.filter((thing) => thing.scope === scope)
      const taken = new Set(things.map(({ draft }) => draft.text.toLowerCase()))
      for (const { draft, sanitize } of things) {
        const before = draft.text
        const wanted = applyEdits(before, this.editsOf(draft, edits))
        const key = before.toLowerCase()
        if (wanted === before || renames[scope].has(key)) continue
        taken.delete(key)
        const after = sanitize(wanted, taken)
        taken.add(after.toLowerCase())
        renames[scope].set(key, after)
      }
    }
    // A chart refers to the sheets of the workbook that is embedded for it.
    for (const { child } of this.items) {
      if (!(child instanceof ContainerDocument)) continue
      const inner = child.renames(this.editsForChild(child, edits))
      for (const scope of RENAME_SCOPES) renames[scope] = new Map([...inner[scope], ...renames[scope]])
    }
    return renames
  }
}

/** The caller may count replacements while it is asked, so every block is asked for once. */
export function askOnce(edits: EditsForBlock): EditsForBlock {
  const known = new Map<Block, readonly Edit[]>()
  return (block) => {
    let result = known.get(block)
    if (!result) {
      result = edits(block)
      known.set(block, result)
    }
    return result
  }
}

function changedBytes(entry: ZipEntry, { bytes }: Rendered): Uint8Array | null {
  const { size, crc } = entry.fields
  return bytes.length === size && crc32(bytes) === crc ? null : bytes
}

/** Collects what the user has to check by hand. */
export class PackageNotes {
  signature = false
  macros = false
  private images = 0
  private media = 0
  private objects = 0
  private dataModel = false

  count(name: string): void {
    if (/\.(?:png|jpe?g|jfif|gif|bmp|dib|tiff?|emf|wmf|emz|wmz|svg|webp|heic|ico|wdp|jxr|pict?|pcz)$/i.test(name)) this.images++
    else if (/vbaProject\.bin$/i.test(name)) this.macros = true
    else if (/\/model\/item\.data$/i.test(name)) this.dataModel = true
    else if (/\/media\//i.test(name)) this.media++
    else if (!/\/printerSettings\/|vbaProjectSignature|vbaData|\.(?:odttf|fntdata|ttf)$/i.test(name)) this.objects++
  }

  warnings(): string[] {
    const check = 'bitte auf Namen prüfen.'
    return [
      this.images === 1 && `1 Bild wurde unverändert übernommen – ${check}`,
      this.images > 1 && `${this.images} Bilder wurden unverändert übernommen – ${check}`,
      this.media > 0 && `Ton- oder Videodateien wurden unverändert übernommen – ${check}`,
      this.objects === 1 && `1 eingebettetes Objekt wurde unverändert übernommen – ${check}`,
      this.objects > 1 && `${this.objects} eingebettete Objekte wurden unverändert übernommen – ${check}`,
      this.macros && `Die Makros wurden unverändert übernommen – ${check}`,
      this.dataModel && `Das Excel-Datenmodell (Power Pivot) wurde unverändert übernommen – ${check}`,
      this.signature && 'Die digitale Signatur wurde entfernt, weil sie nach einer Änderung ungültig ist und den Namen der unterzeichnenden Person enthält.',
    ].filter((warning) => warning !== false)
  }
}

// ---------------------------------------------------------------------------
// Names and formulas in spreadsheets
// ---------------------------------------------------------------------------

function uniqueName(name: string, taken: ReadonlySet<string>, numbered: (name: string, number: number) => string): string {
  let result = name
  for (let number = 2; taken.has(result.toLowerCase()); number++) result = numbered(name, number)
  return result
}

export function sanitizeSheetName(name: string, taken: ReadonlySet<string>, maxLength = Infinity): string {
  const allowed = name.replace(/[:\\/?*[\]]/g, ' ').replace(/^'+|'+$/g, '').slice(0, maxLength)
  return uniqueName(allowed, taken, (base, number) => `${base.slice(0, maxLength - 5)} (${number})`)
}

export function sanitizeIdentifier(name: string, taken: ReadonlySet<string>): string {
  return uniqueName(name.replace(/[^\p{L}\p{N}_.\\]/gu, '_'), taken, (base, number) => `${base}_${number}`)
}

const stringCodecs = new Map<Codec, Codec>()

/** For text constants inside a formula, where a quotation mark is doubled. */
function formulaStringCodec(codec: Codec): Codec {
  let result = stringCodecs.get(codec)
  if (result) return result
  result = {
    special: new RegExp(`""|&quot;&quot;|${codec.special.source}`, 'g'),
    decode: (sequence) => (/^(?:""|&quot;&quot;)$/.test(sequence) ? '"' : codec.decode(sequence)),
    encode: (text) => codec.encode(text.replaceAll('"', '""')),
  }
  stringCodecs.set(codec, result)
  return result
}

type FollowRename = (context: RenderContext) => string | null | undefined

/**
 * Text constants of a formula become blocks. References to sheets, ranges and
 * columns follow the new names; they are no blocks, because a reference that
 * differs from the name by one character breaks the workbook.
 *
 * @param token first group: inside of a text constant
 * @param follow returns how a token that is no constant changes, or null if it never does;
 *   `draftOf` makes a block of a group of the token, for references to something that is not in the document
 */
export function readFormula(
  part: MarkupPart, start: number, end: number, codec: Codec, token: RegExp,
  follow: (match: RegExpExecArray, draftOf: (group: string) => BlockDraft) => FollowRename | null,
): void {
  const atoms = splitAtoms(part.source, start, end, codec)
  for (const match of textOfAtoms(atoms).matchAll(token)) {
    const rangeOf = (from: number, to: number): [number, number] => {
      const covered = sliceAtoms(atoms, from, to)
      return [covered[0]!.start, covered.at(-1)!.end]
    }
    const tokenEnd = match.index + match[0].length
    if (match[1] !== undefined) {
      if (match[1] !== '') part.block('meta', ...rangeOf(match.index + 1, tokenEnd - 1), formulaStringCodec(codec))
      continue
    }
    const rename = follow(match, (group) => {
      const from = match.index + match[0].indexOf(group)
      return part.detachedBlock('meta', ...rangeOf(from, from + group.length), codec)
    })
    if (!rename) continue
    part.rewrite(...rangeOf(match.index, tokenEnd), (context) => {
      const renamed = rename(context)
      return renamed == null ? null : codec.encode(renamed)
    })
  }
}

/** Formulas write the names of sheets and files in quotes and double the quotes in them. */
export const quoteReference = (name: string): string => `'${name.replaceAll("'", "''")}'`
export const unquoteReference = (quoted: string): string => quoted.replaceAll("''", "'")

// ---------------------------------------------------------------------------
// Scanner
// ---------------------------------------------------------------------------

export type TokenType = 'open' | 'close' | 'text' | 'cdata' | 'comment' | 'other'

const TAB = 9
const LINE_FEED = 10
const FORM_FEED = 12
const CARRIAGE_RETURN = 13
const SPACE = 32
const QUOTE = 34
const APOSTROPHE = 39
const SLASH = 47
const LESS = 60
const EQUALS = 61
const GREATER = 62

const isSpace = (code: number): boolean =>
  code === SPACE || code === LINE_FEED || code === CARRIAGE_RETURN || code === TAB || code === FORM_FEED

/**
 * Splits markup into tokens without gaps. Anything that is no complete tag is
 * reported as text, so broken markup is still searched for names.
 */
export class MarkupScanner {
  type: TokenType = 'text'
  start = 0
  end = 0
  /** Tag name for `open` and `close`. */
  name = ''
  selfClosing = false
  /** Inner range of `text`, `cdata` and `comment`; for `open` the attributes. */
  contentStart = 0
  contentEnd = 0
  /** Terminators that do not occur any more: broken files must not take quadratic time. */
  private readonly missing = new Set<string>()

  constructor(private readonly source: string, private readonly html: boolean) {}

  next(): boolean {
    this.start = this.end
    if (this.start >= this.source.length) return false
    if (this.source.charCodeAt(this.start) !== LESS) return this.readText(this.start)
    const failedAt = this.readMarkup()
    return failedAt < 0 || this.readText(failedAt + 1)
  }

  /** After the start tag of an element such as <script>: reads up to its end tag, false if there is none. */
  readRawText(name: string): boolean {
    const terminator = `</${name}`
    if (this.missing.has(terminator)) return false
    const pattern = new RegExp(`</${name}(?=[\\s/>])`, 'gi')
    pattern.lastIndex = this.end
    const match = pattern.exec(this.source)
    if (!match) {
      this.missing.add(terminator)
      return false
    }
    this.start = this.end
    this.finish('text', this.start, match.index, match.index)
    return true
  }

  private readText(searchFrom: number): boolean {
    let next = this.source.indexOf('<', searchFrom)
    while (this.html && next >= 0 && !/[a-zA-Z/!?]/.test(this.source[next + 1] ?? '')) next = this.source.indexOf('<', next + 1)
    const end = next < 0 ? this.source.length : next
    this.finish('text', this.start, end, end)
    return true
  }

  private finish(type: TokenType, contentStart: number, contentEnd: number, end: number): void {
    this.type = type
    this.contentStart = contentStart
    this.contentEnd = contentEnd
    this.end = end
  }

  private find(terminator: string, from: number): number {
    if (this.missing.has(terminator)) return -1
    const position = this.source.indexOf(terminator, from)
    if (position < 0) this.missing.add(terminator)
    return position
  }

  /** Returns -1, or the position up to which the source is no markup. */
  private readMarkup(): number {
    switch (this.source[this.start + 1]) {
      case '!': return this.readDeclaration()
      case '?': return this.readUntil('other', this.start + 2, this.html ? '>' : '?>')
      case '/': return this.readEndTag()
      default: return this.readStartTag()
    }
  }

  private readUntil(type: TokenType, contentStart: number, terminator: string): number {
    const position = this.find(terminator, contentStart)
    if (position < 0) return this.start
    this.finish(type, contentStart, position, position + terminator.length)
    return -1
  }

  private readDeclaration(): number {
    const { source, start } = this
    if (source.startsWith('<!--', start)) {
      // The content of a conditional comment is markup that Word and Outlook read.
      const isTagLike = this.html && /^<!--(?:\[if [^\]>]*\]>|-?>)/.test(source.slice(start, start + 200))
      return isTagLike ? this.readUntil('other', start + 4, '>') : this.readUntil('comment', start + 4, '-->')
    }
    if (!this.html && source.startsWith('<![CDATA[', start)) return this.readUntil('cdata', start + 9, ']]>')
    if (/^<!doctype/i.test(source.slice(start, start + 9))) {
      const head = source.slice(start, this.find('>', start))
      return this.readUntil('other', start + 9, head.includes('[') ? ']>' : '>')
    }
    return this.readUntil('comment', start + 2, '>')
  }

  private readEndTag(): number {
    const { source, start } = this
    if (this.html && !/[a-zA-Z]/.test(source[start + 2] ?? '')) return start
    const end = this.find('>', start)
    if (end < 0) return start
    this.type = 'close'
    this.name = source.slice(start + 2, this.nameEnd(start + 2, end))
    this.end = end + 1
    return -1
  }

  private readStartTag(): number {
    const { source, start } = this
    if (this.find('>', start) < 0) return start
    let afterEquals = false
    for (let i = start + 1; i < source.length; i++) {
      const code = source.charCodeAt(i)
      if (code === GREATER) {
        this.type = 'open'
        this.selfClosing = source.charCodeAt(i - 1) === SLASH
        this.contentEnd = this.selfClosing ? i - 1 : i
        this.contentStart = this.nameEnd(start + 1, this.contentEnd)
        this.name = source.slice(start + 1, this.contentStart)
        this.end = i + 1
        return -1
      }
      if (code === EQUALS) {
        afterEquals = true
      } else if (code === QUOTE || code === APOSTROPHE) {
        if (afterEquals) {
          const closing = source.indexOf(source[i]!, i + 1)
          if (closing < 0) return i
          i = closing
        }
        afterEquals = false
      } else if (!isSpace(code)) {
        afterEquals = false
      }
    }
    return source.length
  }

  private nameEnd(from: number, limit: number): number {
    let position = from
    while (position < limit && !isSpace(this.source.charCodeAt(position)) && this.source.charCodeAt(position) !== SLASH) position++
    return position
  }
}

export interface MarkupAttribute {
  name: string
  nameStart: number
  /** Range of the value without quotes. */
  start: number
  end: number
  quoted: boolean
}

/** Attributes with a value in source[start, end), the inside of a start tag after its name. */
export function readAttributes(source: string, start: number, end: number): MarkupAttribute[] {
  const attributes: MarkupAttribute[] = []
  let position = start
  const skipSpace = (): void => {
    while (position < end && isSpace(source.charCodeAt(position))) position++
  }
  for (;;) {
    while (position < end && (isSpace(source.charCodeAt(position)) || source.charCodeAt(position) === SLASH)) position++
    if (position >= end) return attributes
    const nameStart = position
    position++
    while (position < end) {
      const code = source.charCodeAt(position)
      if (isSpace(code) || code === EQUALS || code === SLASH) break
      position++
    }
    const name = source.slice(nameStart, position)
    skipSpace()
    if (position >= end || source.charCodeAt(position) !== EQUALS) continue
    position++
    skipSpace()
    const quote = source.charCodeAt(position)
    const quoted = quote === QUOTE || quote === APOSTROPHE
    const valueStart = quoted ? position + 1 : position
    if (quoted) {
      position = source.indexOf(source[position]!, valueStart)
    } else {
      while (position < end && !isSpace(source.charCodeAt(position))) position++
    }
    attributes.push({ name, nameStart, start: valueStart, end: position, quoted })
    if (quoted) position++
  }
}

// ---------------------------------------------------------------------------
// XML with namespaces
// ---------------------------------------------------------------------------

export interface XmlElement {
  /** With the usual prefix of its namespace, whatever prefix the file uses. */
  name: string
  rawName: string
  /** Range of the start tag. */
  start: number
  end: number
  selfClosing: boolean
  parent: XmlElement | null
}

export interface XmlVisitor {
  /** `attributes` may only be called before `open` returns. */
  open(element: XmlElement, attributes: () => MarkupAttribute[]): void
  /** [start, end) is the end tag; empty and behind the start tag for self-closing elements. */
  close(element: XmlElement, start: number, end: number): void
  text(start: number, end: number, codec: Codec, parent: XmlElement | null): void
  comment(start: number, end: number): void
}

/** Usual prefixes by namespace. */
export type NamespacePrefixes = Readonly<Record<string, string>>

class NamespaceScope {
  private readonly elementNames = new Map<string, string>()
  private readonly attributeNames = new Map<string, string>()

  constructor(private readonly prefixes: ReadonlyMap<string, string>) {}

  extend(declarations: readonly [string, string][]): NamespaceScope {
    return new NamespaceScope(new Map([...this.prefixes, ...declarations]))
  }

  element(rawName: string): string {
    return this.lookUp(this.elementNames, rawName, this.prefixes.get('') ?? '')
  }

  /** Attributes without a prefix do not belong to the default namespace. */
  attribute(rawName: string): string {
    return this.lookUp(this.attributeNames, rawName, '')
  }

  private lookUp(known: Map<string, string>, rawName: string, defaultPrefix: string): string {
    let name = known.get(rawName)
    if (name === undefined) {
      const colon = rawName.indexOf(':')
      const rawPrefix = rawName.slice(0, Math.max(colon, 0))
      const prefix = rawPrefix ? this.prefixes.get(rawPrefix) ?? rawPrefix : defaultPrefix
      name = prefix ? `${prefix}:${rawName.slice(colon + 1)}` : rawName
      known.set(rawName, name)
    }
    return name
  }
}

export function walkXml(source: string, prefixes: NamespacePrefixes, visitor: XmlVisitor): void {
  const scanner = new MarkupScanner(source, false)
  const outerScopes = new Map<XmlElement, NamespaceScope>()
  let scope = new NamespaceScope(new Map())
  let parent = null as XmlElement | null
  let nextDeclaration = source.indexOf('xmlns')
  const usualPrefixes = new Set(Object.values(prefixes))

  const attributes = (): MarkupAttribute[] => {
    const found = readAttributes(source, scanner.contentStart, scanner.contentEnd)
    for (const attribute of found) attribute.name = scope.attribute(attribute.name)
    return found
  }

  const close = (element: XmlElement, start: number, end: number): void => {
    visitor.close(element, start, end)
    parent = element.parent
    scope = outerScopes.get(element) ?? scope
  }

  while (scanner.next()) {
    const { type, start, end, contentStart, contentEnd } = scanner
    if (type === 'open') {
      while (nextDeclaration >= 0 && nextDeclaration < start) nextDeclaration = source.indexOf('xmlns', nextDeclaration + 5)
      const outerScope = scope
      if (nextDeclaration >= 0 && nextDeclaration < end) {
        const declarations = readAttributes(source, contentStart, contentEnd)
          .filter(({ name }) => name === 'xmlns' || name.startsWith('xmlns:'))
          .map((attribute): [string, string] => {
            const prefix = attribute.name.slice('xmlns:'.length)
            // An unknown namespace must not be mistaken for the one that usually has this prefix.
            const unknown = usualPrefixes.has(prefix) ? `${prefix}?` : prefix
            return [prefix, prefixes[source.slice(attribute.start, attribute.end)] ?? unknown]
          })
        if (declarations.length > 0) scope = scope.extend(declarations)
      }
      const element: XmlElement = {
        name: scope.element(scanner.name), rawName: scanner.name, start, end, selfClosing: scanner.selfClosing, parent,
      }
      if (scope !== outerScope) outerScopes.set(element, outerScope)
      parent = element
      visitor.open(element, attributes)
      if (element.selfClosing) close(element, end, end)
    } else if (type === 'close') {
      let match = parent
      while (match && match.rawName !== scanner.name) match = match.parent
      if (!match) continue
      while (parent && parent !== match) close(parent, start, start)
      close(match, start, end)
    } else if (type === 'text') {
      visitor.text(contentStart, contentEnd, TEXT, parent)
    } else if (type === 'cdata') {
      visitor.text(contentStart, contentEnd, CDATA, parent)
    } else if (type === 'comment') {
      visitor.comment(contentStart, contentEnd)
    }
  }
  while (parent) close(parent, source.length, source.length)
}
