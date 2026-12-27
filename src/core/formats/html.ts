import type { Block, Edit, OpenDocument } from '../types'
import {
  ATTRIBUTE, FLOWING_TEXT, MarkupPart, MarkupScanner, NO_RENAMES, TEXT, UNQUOTED_ATTRIBUTE, URL_ATTRIBUTE,
  askOnce, decodeMarkup, decodeRange, numberBlocks, readAttributes, splitAtoms, withOfficeEscapes,
  type BlockDraft, type Codec, type DraftKind, type MarkupAttribute, type MarkupSource,
} from './markup'

export async function openHtml(bytes: Uint8Array): Promise<OpenDocument> {
  const part = new MarkupPart(decodeHtml(bytes))
  const reader = new HtmlReader(part)
  reader.read()

  const blocks: Block[] = []
  const blockOf = new Map<BlockDraft, Block>()
  numberBlocks(part.drafts, blocks, blockOf)
  return {
    blocks,
    warnings: reader.warnings(),
    async render(edits) {
      const editsOnce = askOnce(edits)
      const editsOf = (draft: BlockDraft): readonly Edit[] => {
        const block = blockOf.get(draft)
        return block ? editsOnce(block) : []
      }
      const isEdited = blocks.some((block) => editsOnce(block).length > 0)
      return { bytes: part.render({ editsOf, renames: NO_RENAMES, isEdited }) ?? bytes, extension: '.html' }
    },
  }
}

export function decodeHtml(bytes: Uint8Array): MarkupSource {
  const head = Buffer.from(bytes.subarray(0, 4096)).toString('latin1')
  const declared = /<meta[^>]+charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(head)?.[1] ?? /^\s*<\?xml[^>]+encoding\s*=\s*["']([\w.:-]+)/i.exec(head)?.[1]
  const source = decodeMarkup(bytes, declared ?? null)
  // A browser has to guess the charset, so a new umlaut must not depend on it.
  const isUndeclaredAscii = !declared && /^[\x00-\x7f]*$/.test(source.text)
  return isUndeclaredAscii ? { ...source, canEncode: () => false } : source
}

/** Elements that end the text before and after them. All others belong to a line of text. */
const BLOCK_ELEMENTS: ReadonlySet<string> = new Set((
  'address article aside audio blockquote body button canvas caption center col colgroup datalist dd details dialog dir div dl dt fieldset ' +
  'figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html iframe legend li link main menu meta nav ' +
  'noframes noscript object ol optgroup option output p pre script section select style summary table tbody td template textarea tfoot th ' +
  'thead title tr ul video xml v:textbox v:shape'
).split(' '))

const VOID_ELEMENTS: ReadonlySet<string> = new Set(
  'area base br col embed frame hr img input link meta param source track wbr'.split(' '),
)

/** Their content is no markup. */
const CODE_ELEMENTS: ReadonlySet<string> = new Set(['script', 'style'])
const PLAIN_TEXT_ELEMENTS: ReadonlySet<string> = new Set(['title', 'textarea'])

type AttributeRole = DraftKind | 'url'

const TEXT_ATTRIBUTES: Readonly<Record<string, AttributeRole>> = {
  alt: 'meta', title: 'meta', placeholder: 'meta', value: 'meta', label: 'meta', summary: 'meta', content: 'meta', srcdoc: 'meta',
  'aria-label': 'meta', 'aria-description': 'meta', 'aria-valuetext': 'meta', 'o:title': 'meta', string: 'meta', sdttag: 'meta',
  'v:shape': 'meta', 'v:shapes': 'meta',
  'o:suggestedsigner': 'author', 'o:suggestedsigner2': 'meta', 'o:suggestedsigneremail': 'meta', 'o:signinginstructions': 'meta',
  // Links and labels refer to an id: all of them change in the same way.
  id: 'technical', for: 'technical', headers: 'technical', list: 'technical',
  'aria-labelledby': 'technical', 'aria-describedby': 'technical', 'aria-controls': 'technical',
  href: 'url', src: 'url', cite: 'url', action: 'url', longdesc: 'url', background: 'url', poster: 'url',
}

const NAMED_ELEMENTS: ReadonlySet<string> = new Set('a button fieldset form iframe input map object output select textarea'.split(' '))

const AUTHOR_META = /^(?:author|creator|dc\.creator|dcterms\.creator|article:author|changedby|last-?modified-?by|manager)$/i
/** Settings for the browser; everything else in a <meta> is a text about the document. */
const TECHNICAL_META = /^(?:viewport|generator|progid|originator|robots|googlebot|referrer|theme-color|color-scheme|format-detection|created|changed)$/i

const QUOTED = withOfficeEscapes(ATTRIBUTE)
const UNQUOTED = withOfficeEscapes(UNQUOTED_ATTRIBUTE)

/** Names that Word writes as styles, e.g. `mso-comment-author:"Eva Keller"`. */
const NAMES_IN_STYLES = /(mso-(comment-author|comment-userid|bookmark):\s*)(?:("|&quot;)(.*?)\3|([^_;"&][^;"&]*))/gs

/** Document properties that Word writes into the file. */
const EMPTIED_ELEMENTS: ReadonlySet<string> = new Set(['o:author', 'o:lastauthor', 'o:manager', 'o:company'])

interface Table {
  number: number
  row: number
  col: number
  inCell: boolean
  /** First row per column that is not covered by a cell from above. */
  freeFrom: number[]
  outer: Table | null
}

class HtmlReader {
  private readonly scanner: MarkupScanner
  private draft: BlockDraft | null = null
  private table: Table | null = null
  private tableCount = 0
  private preformatted = 0
  /** Inside of the data islands that Word writes. */
  private inDataIsland = false
  private inEmptiedElement = false
  private pictures = 0
  private hasScripts = false

  constructor(private readonly part: MarkupPart) {
    this.scanner = new MarkupScanner(part.source, true)
  }

  warnings(): string[] {
    return [
      this.pictures === 1 && '1 Bild wurde unverändert übernommen – bitte auf Namen prüfen.',
      this.pictures > 1 && `${this.pictures} Bilder wurden unverändert übernommen – bitte auf Namen prüfen.`,
      this.hasScripts && 'Die Skripte der Seite wurden unverändert übernommen – bitte auf Namen prüfen.',
    ].filter((warning) => warning !== false)
  }

  read(): void {
    const { scanner } = this
    while (scanner.next()) {
      switch (scanner.type) {
        case 'open': this.open(); break
        case 'close': this.close(scanner.name.toLowerCase()); break
        case 'text': this.text(); break
        case 'comment': this.comment(); break
      }
    }
  }

  private open(): void {
    const { scanner } = this
    const name = scanner.name.toLowerCase()
    const isEmpty = scanner.selfClosing || VOID_ELEMENTS.has(name)
    const attributes = readAttributes(this.part.source, scanner.contentStart, scanner.contentEnd)
    this.addAttributes(name, attributes)
    if (BLOCK_ELEMENTS.has(name)) this.draft = null
    this.inEmptiedElement = EMPTIED_ELEMENTS.has(name) && !isEmpty
    if (name === 'br') this.currentDraft().addFixed('\n')
    if (isEmpty) return

    if (CODE_ELEMENTS.has(name)) {
      if (scanner.readRawText(name) && name === 'script' && scanner.contentEnd > scanner.contentStart) this.hasScripts = true
    } else if (PLAIN_TEXT_ELEMENTS.has(name)) {
      if (scanner.readRawText(name)) this.part.block('body', scanner.contentStart, scanner.contentEnd, name === 'title' ? FLOWING_TEXT : TEXT, this.cell())
    } else if (name === 'pre') {
      this.preformatted++
    } else if (name === 'xml') {
      this.inDataIsland = true
    } else {
      this.openTableElement(name, attributes)
    }
  }

  private close(name: string): void {
    this.inEmptiedElement = false
    if (BLOCK_ELEMENTS.has(name)) this.draft = null
    if (name === 'pre') this.preformatted = Math.max(0, this.preformatted - 1)
    else if (name === 'xml') this.inDataIsland = false
    else if (name === 'table') this.table = this.table?.outer ?? null
    else if ((name === 'td' || name === 'th') && this.table) this.table.inCell = false
  }

  private text(): void {
    const { contentStart, contentEnd } = this.scanner
    if (this.inEmptiedElement) {
      this.part.remove(contentStart, contentEnd)
      return
    }
    if (this.inDataIsland) {
      this.part.block('meta', contentStart, contentEnd, TEXT)
      return
    }
    const codec = this.preformatted > 0 ? TEXT : FLOWING_TEXT
    this.currentDraft().add(splitAtoms(this.part.source, contentStart, contentEnd, codec), codec)
  }

  private comment(): void {
    const { contentStart, contentEnd } = this.scanner
    // <![if !vml]> and <![endif]> are switches for Word and Outlook.
    if (/^\[(?:if|endif)/i.test(this.part.source.slice(contentStart, contentStart + 6))) return
    this.part.block('meta', contentStart, contentEnd, TEXT)
  }

  private currentDraft(): BlockDraft {
    this.draft ??= this.part.draft('body', this.cell())
    return this.draft
  }

  // -------------------------------------------------------------------------
  // Tables
  // -------------------------------------------------------------------------

  private cell(): Block['cell'] {
    if (!this.table?.inCell) return undefined
    const { number, row, col } = this.table
    return { table: number, row, col }
  }

  private openTableElement(name: string, attributes: readonly MarkupAttribute[]): void {
    if (name === 'table') {
      this.table = { number: this.tableCount++, row: -1, col: -1, inCell: false, freeFrom: [], outer: this.table }
      return
    }
    const { table } = this
    if (!table) return
    if (name === 'tr') {
      Object.assign(table, { row: table.row + 1, col: -1, inCell: false })
    } else if (name === 'td' || name === 'th') {
      table.row = Math.max(table.row, 0)
      do table.col++
      while (table.row < (table.freeFrom[table.col] ?? 0))
      table.inCell = true
      table.freeFrom[table.col] = table.row + (Number.parseInt(this.valueOf(attributes, 'rowspan'), 10) || 1)
    }
  }

  // -------------------------------------------------------------------------
  // Attributes
  // -------------------------------------------------------------------------

  private valueOf(attributes: readonly MarkupAttribute[], name: string): string {
    const attribute = attributes.find((candidate) => candidate.name.toLowerCase() === name)
    return attribute ? decodeRange(this.part.source, attribute.start, attribute.end, ATTRIBUTE) : ''
  }

  private addAttributes(elementName: string, attributes: readonly MarkupAttribute[]): void {
    if (elementName === 'meta') {
      const property = this.valueOf(attributes, 'name') || this.valueOf(attributes, 'property') || this.valueOf(attributes, 'itemprop')
      const content = attributes.find(({ name }) => name.toLowerCase() === 'content')
      if (content && property && !TECHNICAL_META.test(property)) this.addAttribute(content, AUTHOR_META.test(property) ? 'author' : 'meta')
      return
    }
    for (const attribute of attributes) {
      const name = attribute.name.toLowerCase()
      const role = this.roleOf(elementName, name, attribute)
      if (role) this.addAttribute(attribute, role)
      else if (name === 'style') this.addNamesInStyle(attribute)
      else if (name === 'o:gfxdata') this.part.removeIfEdited(attribute)
    }
  }

  private roleOf(elementName: string, name: string, { start, end }: MarkupAttribute): AttributeRole | undefined {
    const { source } = this.part
    const role = TEXT_ATTRIBUTES[name]
    if (role === 'url' && /^\s*(?:data|javascript|blob|about):/i.test(source.slice(start, Math.min(end, start + 40)))) {
      if (/^\s*data:image/i.test(source.slice(start, start + 40))) this.pictures++
      return undefined
    }
    // Numbers of drawings, e.g. _x0000_s1026.
    if (source.startsWith('_x0000_', start)) return undefined
    if (name === 'id' && elementName.startsWith('v:')) return 'meta'
    if (role) return role
    // Bookmarks and form fields.
    if (name === 'name' && NAMED_ELEMENTS.has(elementName)) return 'meta'
    return name.startsWith('data-') ? 'meta' : undefined
  }

  private addNamesInStyle({ start, end }: MarkupAttribute): void {
    for (const match of this.part.source.slice(start, end).matchAll(NAMES_IN_STYLES)) {
      const [, label, property, quote = '', quotedName, bareName] = match
      const from = start + match.index + label!.length + quote.length
      this.part.block(property === 'comment-author' ? 'author' : 'meta', from, from + (quotedName ?? bareName)!.length, QUOTED)
    }
  }

  private addAttribute({ start, end, quoted }: MarkupAttribute, role: AttributeRole): void {
    const codec: Codec = role === 'url' ? URL_ATTRIBUTE : quoted ? QUOTED : UNQUOTED
    this.part.block(role === 'url' ? 'meta' : role, start, end, codec)
  }
}
