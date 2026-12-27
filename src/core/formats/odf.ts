import { DocumentError, type Block, type BlockKind, type FormatHost, type OpenDocument } from '../types'
import { applyEdits } from './edits'
import {
  ATTRIBUTE, ContainerDocument, FLOWING_TEXT, MarkupPart, PackageNotes, TEXT, URL_ATTRIBUTE,
  decodeRange, quoteReference, readFormula, readPart, sanitizeIdentifier, sanitizeSheetName, splitAtoms, unquoteReference, walkXml,
  type BlockDraft, type Codec, type MarkupAttribute, type NamespacePrefixes, type Renames, type XmlElement, type XmlVisitor,
} from './markup'
import { ZipArchive, newInflateBudget, passwordError, type ZipEntry } from './zip'

const EXTENSIONS: Readonly<Record<string, string>> = {
  text: '.odt', 'text-template': '.ott', 'text-master': '.odm',
  spreadsheet: '.ods', 'spreadsheet-template': '.ots',
  presentation: '.odp', 'presentation-template': '.otp',
  graphics: '.odg', 'graphics-template': '.otg',
}

export async function openOdf(bytes: Uint8Array, _host?: FormatHost, budget = newInflateBudget()): Promise<OpenDocument> {
  const archive = ZipArchive.open(bytes, budget)
  const mimetype = archive.get('mimetype')
  const type = mimetype && Buffer.from(mimetype.read()).toString('latin1').trim()
  const extension = EXTENSIONS[type?.replace('application/vnd.oasis.opendocument.', '') ?? '']
  if (!extension) throw new DocumentError('Die Datei enthält kein gültiges OpenDocument-Dokument. Bitte prüfen, ob die Endung stimmt.')

  const manifest = archive.get('META-INF/manifest.xml')
  if (manifest && /<(?:[\w-]+:)?encryption-data[\s/>]/.test(readPart(manifest).source)) throw passwordError()

  const document = new ContainerDocument(archive, extension)
  const partNames = new Set(archive.entries.map(({ name }) => name))
  const tableNames = tableNamesOf(archive.get('content.xml'))
  const notes = new PackageNotes()
  for (const entry of inReadingOrder(archive.entries)) {
    if (isRemoved(entry.name)) {
      document.removeEntry(entry)
      if (/signatures\.xml$/i.test(entry.name)) notes.signature = true
    } else if (/^(?:Basic|Scripts)\//.test(entry.name)) {
      notes.macros = true
    } else if (/(?:^|\/)(?:content|styles|meta|settings|manifest)\.xml$/.test(entry.name)) {
      const part = readPart(entry)
      walkXml(part.source, NAMESPACES, new PartReader(part, document, partNames, tableNames))
      document.addPart(entry, part)
    } else if (!/^mimetype$|^Configurations2\/|\/$|layout-cache$|\.(?:rdf|xml|ttf|otf)$/i.test(entry.name)) {
      // Replacement pictures of embedded objects have no extension.
      notes.count(/^ObjectReplacements\//.test(entry.name) ? `${entry.name}.png` : entry.name)
    }
  }
  document.warnings.push(...notes.warnings())
  return document.finish()
}

/** In lower case. Formulas can come before the table they refer to. */
function tableNamesOf(content: ZipEntry | undefined): ReadonlySet<string> {
  // The data that a chart brings along.
  const names = new Set(['table'])
  if (!content) return names
  const { source } = readPart(content)
  for (const { 0: tag, index } of source.matchAll(/<table:table\s[^>]*?table:name="[^"]*/g)) {
    const end = index + tag.length
    names.add(decodeRange(source, source.lastIndexOf('"', end - 1) + 1, end, ATTRIBUTE).toLowerCase())
  }
  return names
}

/** The preview shows page 1; a signature is broken by any change and contains the name of the signer. */
function isRemoved(name: string): boolean {
  return /^Thumbnails\/|^META-INF\/(?:document|macro)signatures\.xml$/i.test(name)
}

function inReadingOrder(entries: readonly ZipEntry[]): ZipEntry[] {
  const order = ['content.xml', 'styles.xml', 'meta.xml', 'settings.xml']
  const rank = ({ name }: ZipEntry): number => {
    const index = order.indexOf(name)
    return index < 0 ? 1 : index * 2
  }
  return entries.toSorted((a, b) => rank(a) - rank(b))
}

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

const OASIS = 'urn:oasis:names:tc:opendocument:xmlns:'

const NAMESPACES: NamespacePrefixes = {
  [`${OASIS}office:1.0`]: 'office',
  [`${OASIS}text:1.0`]: 'text',
  [`${OASIS}table:1.0`]: 'table',
  [`${OASIS}drawing:1.0`]: 'draw',
  [`${OASIS}svg-compatible:1.0`]: 'svg',
  [`${OASIS}presentation:1.0`]: 'presentation',
  [`${OASIS}meta:1.0`]: 'meta',
  [`${OASIS}form:1.0`]: 'form',
  [`${OASIS}chart:1.0`]: 'chart',
  [`${OASIS}style:1.0`]: 'style',
  [`${OASIS}config:1.0`]: 'config',
  [`${OASIS}manifest:1.0`]: 'manifest',
  'urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0': 'loext',
  'urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0': 'calcext',
  'http://purl.org/dc/elements/1.1/': 'dc',
  'http://www.w3.org/1999/xlink': 'xlink',
}

/** Elements with a block of their own. In meta.xml `dc:creator` is emptied instead. */
const SINGLE_TEXTS: Readonly<Record<string, BlockKind>> = {
  'dc:creator': 'author', 'meta:creator-initials': 'author', 'loext:sender-initials': 'author',
  'dc:title': 'meta', 'dc:subject': 'meta', 'dc:description': 'meta', 'meta:keyword': 'meta', 'meta:user-defined': 'meta',
  'svg:title': 'meta', 'svg:desc': 'meta', 'table:title': 'meta', 'table:desc': 'meta',
  'text:index-title-template': 'body', 'text:index-entry-span': 'body', 'text:ruby-text': 'body',
  'presentation:header-decl': 'body', 'presentation:footer-decl': 'body', 'presentation:date-time-decl': 'body',
  'form:option': 'body',
}

const EMPTIED: ReadonlySet<string> = new Set(['dc:creator', 'meta:initial-creator', 'meta:printed-by'])

/** Text inside of these does not belong to the paragraph around them, although they are `text:` elements. */
const APART_FROM_PARAGRAPH: ReadonlySet<string> = new Set(['text:note', 'text:note-citation', 'text:note-body', 'text:tracked-changes'])

/** Too frequent to look for attributes, which they hardly ever have. */
const WITHOUT_TEXT_ATTRIBUTES: ReadonlySet<string> = new Set(['text:tab', 'text:line-break', 'text:list-item', 'text:soft-page-break'])

type AttributeRole = BlockKind | 'url' | 'formula' | 'style'

const TEXT_ATTRIBUTES: Readonly<Record<string, AttributeRole>> = {
  'draw:name': 'meta', 'style:display-name': 'meta', 'meta:name': 'meta', 'office:title': 'meta', 'xlink:title': 'meta',
  'xlink:href': 'url', 'office:string-value': 'meta',
  'text:string-value': 'meta', 'text:string-value-if-true': 'meta', 'text:string-value-if-false': 'meta',
  'text:name': 'meta', 'text:ref-name': 'meta', 'text:bookmark-name': 'meta', 'text:description': 'meta', 'text:help': 'meta', 'text:hint': 'meta',
  'text:key1': 'meta', 'text:key2': 'meta', 'text:connection-name': 'meta',
  'text:author': 'meta', 'text:editor': 'meta', 'text:title': 'meta', 'text:booktitle': 'meta', 'text:journal': 'meta',
  'text:publisher': 'meta', 'text:institution': 'meta', 'text:organizations': 'meta', 'text:school': 'meta', 'text:series': 'meta',
  'text:note': 'meta', 'text:annote': 'meta', 'text:identifier': 'meta', 'text:url': 'url',
  'text:custom1': 'meta', 'text:custom2': 'meta', 'text:custom3': 'meta', 'text:custom4': 'meta', 'text:custom5': 'meta',
  'form:name': 'meta', 'form:label': 'meta', 'form:title': 'meta', 'form:value': 'meta', 'form:current-value': 'meta',
  'table:title': 'meta', 'table:comment': 'meta', 'table:value': 'meta', 'table:source-field-name': 'meta', 'table:field-name': 'meta',
  'text:value': 'meta',
  'loext:alias': 'meta', 'loext:tag': 'meta', 'loext:display-text': 'meta', 'loext:value': 'meta', 'loext:current-selected': 'meta',
  'calcext:value': 'formula',
}

const REFERENCE_ATTRIBUTE = /^(?:table|text|chart|form|calcext|draw|style):(?:.*(?:-address(?:es)?|-ranges?)|formula|condition|expression|linked-cell)$/

const STYLE_REFERENCE = /(?:style|page|layout)-name$/

function attributeRoleOf(name: string): AttributeRole | undefined {
  return TEXT_ATTRIBUTES[name] ?? (REFERENCE_ATTRIBUTE.test(name) ? 'formula' : STYLE_REFERENCE.test(name) ? 'style' : undefined)
}

/** 1 text constant, 2 quoted table or file, 3 table, 4 name of a range */
const FORMULA_TOKEN = new RegExp([
  '"((?:[^"]|"")*)"',
  "'((?:[^']|'')+)'(?=[.#])",
  '([\\p{L}_][\\p{L}\\p{N}_]*)(?=\\.\\$?[A-Z]{1,3}\\$?\\d)',
  "([\\p{L}_][\\p{L}\\p{N}_]*)(?![\\p{L}\\p{N}_]*[(.:'])",
].join('|'), 'gu')

// ---------------------------------------------------------------------------
// Parts
// ---------------------------------------------------------------------------

interface Table {
  number: number
  row: number
  col: number
  /** How often the current row and cell are repeated. */
  height: number
  width: number
  /** Cells hidden behind a cell that spans several columns. */
  covered: number
  inCell: boolean
  outer: Table | null
}

/** Where the text directly inside of an element goes. */
interface Target {
  element: XmlElement
  draft: BlockDraft | null
  codec: Codec
  outer: Target | null
}

class PartReader implements XmlVisitor {
  private target: Target | null = null
  private table: Table | null = null
  private currentSetting = ''

  constructor(
    private readonly part: MarkupPart, private readonly document: ContainerDocument,
    private readonly partNames: ReadonlySet<string>, private readonly tableNames: ReadonlySet<string>,
  ) {}

  open(element: XmlElement, attributes: () => MarkupAttribute[]): void {
    const { name, parent } = element
    const isEmptied = EMPTIED.has(name) && parent?.name === 'office:meta'
    if (name === 'text:p' || name === 'text:h') {
      this.enter(element, this.part.draft('body', this.currentCell()), FLOWING_TEXT)
    } else if (SINGLE_TEXTS[name] && !isEmptied) {
      this.enter(element, this.part.draft(SINGLE_TEXTS[name]), TEXT)
    } else if (this.target && (APART_FROM_PARAGRAPH.has(name) || !/^(?:text|loext):/.test(name))) {
      this.enter(element, null, TEXT)
    }

    if (WITHOUT_TEXT_ATTRIBUTES.has(name)) return
    const found = attributes()
    switch (name) {
      case 'manifest:file-entry':
        if (isRemoved(this.valueOf(found, 'manifest:full-path') ?? '')) this.removeElement(element)
        return
      case 'config:config-item':
        this.currentSetting = this.valueOf(found, 'config:type') === 'string' ? this.valueOf(found, 'config:name') ?? '' : ''
        return
      case 'config:config-item-map-entry': {
        const sheet = found.find((attribute) => attribute.name === 'config:name')
        if (sheet) this.followRename(sheet, 'sheets', ATTRIBUTE)
        return
      }
      case 'text:s':
        // Limited because a damaged file could ask for any number of spaces.
        this.target?.draft?.addFixed(' '.repeat(Math.min(Number(this.valueOf(found, 'text:c') ?? 1) || 1, 100)))
        return
      case 'table:table':
        this.table = {
          number: this.document.nextTable(), row: 0, col: 0, height: 0, width: 0, covered: 0, inCell: false, outer: this.table,
        }
        break
      case 'table:table-row':
        if (this.table) {
          const height = Number(this.valueOf(found, 'table:number-rows-repeated') ?? 1) || 1
          Object.assign(this.table, { row: this.table.row + this.table.height, height, col: 0, width: 0, covered: 0 })
        }
        break
      case 'table:table-cell': case 'table:covered-table-cell':
        this.openCell(name, found)
        break
    }
    for (const attribute of found) this.addAttribute(attribute, name)
  }

  close(element: XmlElement, start: number): void {
    const { name, parent } = element
    if (EMPTIED.has(name) && parent?.name === 'office:meta') this.part.remove(element.end, start)
    if (this.target?.element === element) this.target = this.target.outer
    switch (name) {
      case 'text:tab':
        this.target?.draft?.addFixed('\t')
        break
      case 'text:line-break':
        this.target?.draft?.addFixed('\n')
        break
      case 'table:table':
        this.table = this.table?.outer ?? null
        break
      case 'table:table-cell': case 'table:covered-table-cell':
        if (this.table) this.table.inCell = false
        break
    }
  }

  text(start: number, end: number, codec: Codec, parent: XmlElement | null): void {
    if (parent?.name === 'config:config-item') return this.addSetting(start, end)
    if (!this.target?.draft) return
    const ownCodec = codec === TEXT ? this.target.codec : codec
    this.target.draft.add(splitAtoms(this.part.source, start, end, ownCodec), ownCodec)
  }

  comment(start: number, end: number): void {
    this.part.block('meta', start, end, TEXT)
  }

  private enter(element: XmlElement, draft: BlockDraft | null, codec: Codec): void {
    this.target = { element, draft, codec, outer: this.target }
  }

  private valueOf(attributes: readonly MarkupAttribute[], name: string): string | undefined {
    const attribute = attributes.find((candidate) => candidate.name === name)
    return attribute && decodeRange(this.part.source, attribute.start, attribute.end, ATTRIBUTE)
  }

  private removeElement(element: XmlElement): void {
    const closing = element.selfClosing ? element.end : this.part.source.indexOf('</', element.end)
    this.part.remove(element.start, element.selfClosing ? closing : this.part.source.indexOf('>', closing) + 1)
  }

  // -------------------------------------------------------------------------
  // Tables
  // -------------------------------------------------------------------------

  private currentCell(): Block['cell'] {
    if (!this.table?.inCell) return undefined
    const { number, row, col } = this.table
    return { table: number, row, col }
  }

  /** A cell over several columns counts once, so that the value is the next cell after its label. */
  private openCell(name: string, attributes: readonly MarkupAttribute[]): void {
    const { table } = this
    if (!table) return
    const repeated = Number(this.valueOf(attributes, 'table:number-columns-repeated') ?? 1) || 1
    if (name === 'table:covered-table-cell' && table.covered > 0) {
      table.covered -= repeated
      return
    }
    table.col += table.width
    table.width = repeated
    table.inCell = true
    if (name === 'table:table-cell') table.covered = (Number(this.valueOf(attributes, 'table:number-columns-spanned') ?? 1) || 1) - 1
  }

  // -------------------------------------------------------------------------
  // Attributes and settings
  // -------------------------------------------------------------------------

  private addAttribute(attribute: MarkupAttribute, elementName: string): void {
    const { name, start, end } = attribute
    if (name === 'table:name') return this.addTableName(attribute, elementName)
    if (name === 'style:name' && elementName !== 'style:font-face') return this.addStyleName(attribute)
    if (name === 'xlink:href' && elementName === 'meta:template') return this.part.fileNameBlock(attribute)
    const role = attributeRoleOf(name)
    if (role === undefined) return
    if (role === 'formula') this.addFormula(start, end)
    else if (role === 'style') this.followStyle(attribute)
    else if (role !== 'url') this.part.block(role, start, end, ATTRIBUTE)
    else if (!this.isInternal(decodeRange(this.part.source, start, end, ATTRIBUTE))) this.part.block('meta', start, end, URL_ATTRIBUTE)
  }

  /** Pictures and objects inside of the document are referred to in the same way as web pages. */
  private isInternal(target: string): boolean {
    const path = target.replace(/^\.\//, '')
    return target.startsWith('./') || this.partNames.has(path) || this.partNames.has(`${path}/content.xml`)
  }

  private addTableName(attribute: MarkupAttribute, elementName: string): void {
    switch (elementName) {
      case 'table:table':
        this.addNamed(attribute, 'sheets', sanitizeSheetName)
        break
      case 'table:named-range': case 'table:named-expression': case 'table:database-range':
        this.addNamed(attribute, 'identifiers', sanitizeIdentifier)
        break
      case 'table:data-pilot-table': case 'table:data-pilot-member': case 'table:data-pilot-group': case 'table:scenario':
        this.part.block('meta', attribute.start, attribute.end, ATTRIBUTE)
        break
    }
  }

  /** The names of automatic styles, e.g. P12, are only looked up. */
  private addStyleName(attribute: MarkupAttribute): void {
    if (this.isSpokenName(attribute)) this.addNamed(attribute, 'styles', sanitizeIdentifier)
  }

  private followStyle(attribute: MarkupAttribute): void {
    if (this.isSpokenName(attribute)) this.followRename(attribute, 'styles', ATTRIBUTE)
  }

  private isSpokenName({ start, end }: MarkupAttribute): boolean {
    return /\p{L}{3}/u.test(this.part.source.slice(start, end))
  }

  private addNamed(
    attribute: MarkupAttribute, scope: keyof Renames, sanitize: (name: string, taken: ReadonlySet<string>) => string,
  ): void {
    const draft = this.part.detachedBlock(scope === 'styles' ? 'technical' : 'meta', attribute.start, attribute.end, ATTRIBUTE)
    this.document.named.push({ scope, draft, sanitize })
    this.followRename(attribute, scope, ATTRIBUTE)
  }

  private followRename({ start, end }: Pick<MarkupAttribute, 'start' | 'end'>, scope: keyof Renames, codec: Codec): void {
    const key = decodeRange(this.part.source, start, end, codec).toLowerCase()
    this.part.rewrite(start, end, ({ renames }) => {
      const renamed = renames[scope].get(key)
      return renamed === undefined ? null : codec.encode(renamed)
    })
  }

  private addFormula(start: number, end: number): void {
    readFormula(this.part, start, end, ATTRIBUTE, FORMULA_TOKEN, ([, , quotedTable, table, identifier], draftOf) => {
      if (identifier !== undefined) return ({ renames }) => renames.identifiers.get(identifier.toLowerCase())
      const written = quotedTable ?? table!
      const name = unquoteReference(written)
      // Another file, or a table that is not in this one.
      const draft = this.tableNames.has(name.toLowerCase()) ? null : draftOf(written)
      return ({ renames, editsOf }) => {
        const edited = draft ? unquoteReference(applyEdits(draft.text, editsOf(draft))) : name
        const renamed = renames.sheets.get(name.toLowerCase()) ?? edited
        return renamed === name ? null : quoteReference(renamed)
      }
    })
  }

  private addSetting(start: number, end: number): void {
    if (this.currentSetting === 'ActiveTable') this.followRename({ start, end }, 'sheets', TEXT)
    else if (this.currentSetting) this.part.block('meta', start, end, TEXT)
  }
}
