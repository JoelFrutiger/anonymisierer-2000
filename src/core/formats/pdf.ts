// The worker module registers itself as globalThis.pdfjsWorker: pdf.js then runs it in this
// process and never looks for a worker file, which would not exist in the bundled app.
import 'pdfjs-dist/legacy/build/pdf.worker.mjs'
import { getDocument, type PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { DocumentError, type Block, type FormatHost, type OpenDocument } from '../types'
import { applyEdits, applyEditsToPieces } from './edits'
import { decodeLettersInLinks } from './encoding'
import { continuesSpacedText, isSpaced, median, multiply, readGlyphs, startsWord, type DrawnGlyphs, type Letter } from './pdf-glyphs'
import { estimateWidth, layOutPage, type Font, type LayoutBlock, type Run, type Segment, type TextItem } from './pdf-layout'

/** Text of a page that runs in one direction. */
interface TextLayer {
  /** Clockwise, in degrees. */
  angle: number
  isWatermark: boolean
  segments: Segment[]
}

interface Page {
  width: number
  height: number
  layers: TextLayer[]
}

export async function openPdf(bytes: Uint8Array, host: FormatHost): Promise<OpenDocument> {
  const contents = await readPages(bytes)
  const pages: Page[] = []
  const layoutBlocks: LayoutBlock[] = []
  let tableCount = 0
  for (const { width, height, items } of contents) {
    const page: Page = { width, height, layers: [] }
    for (const { angle, isWatermark, items: rotated } of splitLayers(items)) {
      const layout = layOutPage(rotated, angle === 0 ? width : Math.max(width, height), tableCount)
      tableCount += layout.tableCount
      page.layers.push({ angle, isWatermark, segments: layout.segments })
      layoutBlocks.push(...layout.blocks)
    }
    pages.push(page)
  }
  if (layoutBlocks.length === 0) {
    throw new DocumentError('Die PDF-Datei enthält nur Bilder (Scan) ohne lesbaren Text. Bitte zuerst mit Texterkennung (OCR) umwandeln.')
  }

  const pieces = layoutBlocks.map(piecesOf)
  const comments = contents.flatMap((content, index) => content.comments.map((comment) => `Seite ${index + 1}: ${comment}`))
  const blocks = [
    ...layoutBlocks.map(({ cell }, index) => ({ text: pieces[index]!.map((piece) => piece.text).join(''), ...(cell && { cell }) })),
    ...comments.map((comment) => ({ text: comment })),
  ].map((block, id): Block => ({ id, kind: 'body', ...block }))

  const pagesWithoutText = contents.flatMap((content, index) => (content.items.length === 0 ? [index + 1] : []))
  const warnings = ['Die PDF-Kopie enthält nur den Text an seiner bisherigen Stelle. Bilder, Logos, Linien und Formulargrafiken werden nicht übernommen.']
  if (pagesWithoutText.length > 0) {
    warnings.push(`${pagesWithoutText.length === 1 ? 'Seite' : 'Seiten'} ${pagesWithoutText.join(', ')} ohne lesbaren Text (leer oder Scan): in der Kopie leer.`)
  }
  if (isMostlyUnreadable(blocks.map((block) => block.text).join(''))) {
    warnings.push('Ein grosser Teil des Textes ist in der PDF-Datei nicht lesbar gespeichert. Bitte die Kopie genau prüfen.')
  }

  return {
    blocks,
    warnings,
    async render(edits) {
      const newTexts = new Map<Run, string>()
      pieces.forEach((blockPieces, index) => {
        const texts = applyEditsToPieces(blockPieces, edits(blocks[index]!))
        blockPieces.forEach(({ run }, i) => run && texts[i] !== run.text && newTexts.set(run, texts[i]!))
      })
      const commentTexts = blocks.slice(layoutBlocks.length).map((block) => applyEdits(block.text, edits(block)))
      const largest = pages.reduce((a, b) => (b.width * b.height > a.width * a.height ? b : a))
      const html = renderHtml(pages, newTexts, commentTexts)
      return { bytes: await host.htmlToPdf(html, { widthPt: largest.width, heightPt: largest.height }), extension: '.pdf' }
    },
  }
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

async function readPages(bytes: Uint8Array): Promise<PageContent[]> {
  const loading = getDocument({
    // A copy, because pdf.js takes the memory away from its caller, and no Buffer, which it refuses in plain Node.
    data: new Uint8Array(bytes),
    verbosity: 0,
    // Only the text is needed: no fonts, pictures or decoders are loaded.
    maxImageSize: 0,
    disableFontFace: true,
    useSystemFonts: false,
    useWorkerFetch: false,
    useWasm: false,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    // Includes the font names.
    fontExtraProperties: true,
  })
  try {
    const pdf = await loading.promise
    const fonts = new FontCollection()
    const contents: PageContent[] = []
    for (let number = 1; number <= pdf.numPages; number++) contents.push(await readPage(await pdf.getPage(number), fonts))
    fonts.measure()
    return contents
  } catch (error) {
    if (error instanceof Error && error.name === 'PasswordException') {
      throw new DocumentError('Die PDF-Datei ist mit einem Passwort geschützt. Bitte zuerst ohne Passwort speichern.')
    }
    throw new DocumentError('Die PDF-Datei ist beschädigt und kann nicht gelesen werden.')
  } finally {
    await loading.destroy()
  }
}

interface PageItem extends TextItem {
  angle: number
  isWatermark: boolean
}

interface PageContent {
  width: number
  height: number
  items: PageItem[]
  comments: string[]
}

async function readPage(page: PDFPageProxy, fonts: FontCollection): Promise<PageContent> {
  const { width, height, transform: toPage } = page.getViewport({ scale: 1 })
  const text = await page.getTextContent()
  const glyphs = await readGlyphs(page)

  const items: PageItem[] = []
  for (const item of text.items) {
    if (!('str' in item)) continue
    if (item.str.trim() === '') {
      const previous = items.at(-1)
      if (previous && item.str !== '') previous.spaceAfter = true
      continue
    }
    const [a, b, c, d, x, y] = multiply(toPage, item.transform)
    const font = fonts.get(page, item.fontName, text.styles[item.fontName]?.fontFamily)
    const letters = glyphs.lookUp(item.str)
    const first = letters?.find(({ glyph }) => glyph)?.glyph
    const spacedLetters = letters?.filter(({ glyph }) => glyph && isSpaced(glyph)) ?? []
    const readable = font.toUnicode(decodeLettersInLinks(composeUmlauts(letters ? textOf(letters) : item.str)))
    const fontSize = Math.max(Math.hypot(c, d), 1)
    const angle = Math.round((Math.atan2(b, a) * 180) / Math.PI)
    const pageItem = trimItem({
      text: readable, x, y, fontSize, font: font.style, isLetterSpaced: spacedLetters.length > readable.length / 2,
      // Some fonts do not tell the width of their characters.
      width: item.width || estimateWidth(readable, font.style, fontSize),
      angle, isWatermark: isWatermark(angle, fontSize, first?.lightness ?? 0),
    })
    const previous = items.at(-1)
    if (first && previous && continuesSpacedText(first) && isSameStyle(previous, pageItem)) {
      previous.text += (startsWord(first) ? ' ' : '') + pageItem.text
      previous.width = Math.hypot(x - previous.x, y - previous.y) + pageItem.width
      previous.spaceAfter = pageItem.spaceAfter
      continue
    }
    items.push(pageItem)
    fonts.addSample(pageItem)
  }

  const annotations = await readAnnotations(page, toPage)
  page.cleanup()
  const isVisible = (item: PageItem) => item.x < width + 1 && item.x + item.width > -1 && item.y < height + item.fontSize && item.y > -1
  return { width, height, items: [...items, ...annotations.items].filter(isVisible), comments: annotations.comments }
}

function isSameStyle(a: PageItem, b: PageItem): boolean {
  return a.font === b.font && a.fontSize === b.fontSize && a.angle === b.angle && a.isWatermark === b.isWatermark
}

/** Removes the spaces that pdf.js puts between the letters of s p a c e d text and before accents, and adds hyphens that it drops. */
function textOf(letters: readonly Letter[]): string {
  let text = ''
  let space = ''
  letters.forEach(({ character, glyph }, index) => {
    if (!glyph) {
      space += character
      return
    }
    text += (startsWord(glyph) ? space : '') + character
    space = ''
    if (glyph.hasSoftHyphen && letters[index + 1]?.glyph !== glyph) text += '-'
  })
  return text + space
}

/** KOPIE, ENTWURF or VERTRAULICH across the page: large, oblique, pale, or at least two of these. */
function isWatermark(angle: number, fontSize: number, lightness: number): boolean {
  const isOblique = Math.abs(Math.sin((2 * angle * Math.PI) / 180)) > 0.3
  // White text stands on a dark background, which the copy does not have.
  const isPale = lightness > 0.7 && lightness < 0.98
  return [fontSize > 30, isOblique, isPale].filter(Boolean).length > 1
}

/** Letter and diaeresis can be two characters, in either order. */
function composeUmlauts(text: string): string {
  return text.replace(/¨ ?([aouAOU])/g, '$1\u0308').normalize('NFC')
}

/** Spaces at the ends would hide the gaps between columns. */
function trimItem(item: PageItem): PageItem {
  const text = item.text.trim()
  if (text.length === item.text.length) return item
  const share = (part: string) => (estimateWidth(part, item.font, 1) / estimateWidth(item.text, item.font, 1)) * item.width
  const leading = share(item.text.slice(0, item.text.indexOf(text)))
  const radians = (item.angle * Math.PI) / 180
  return {
    ...item, text,
    x: item.x + leading * Math.cos(radians),
    y: item.y + leading * Math.sin(radians),
    width: share(text),
    spaceAfter: /\s$/.test(item.text),
  }
}

/** Turns the coordinates so that every text runs from left to right. */
function splitLayers(items: readonly PageItem[]): { angle: number; isWatermark: boolean; items: TextItem[] }[] {
  const layers = new Map<string, { angle: number; isWatermark: boolean; items: TextItem[] }>()
  for (const { angle, isWatermark, ...item } of items) {
    const radians = (angle * Math.PI) / 180
    const [cos, sin] = [Math.cos(radians), Math.sin(radians)]
    const key = `${angle} ${isWatermark}`
    const layer = layers.get(key) ?? { angle, isWatermark, items: [] }
    layers.set(key, layer)
    layer.items.push({ ...item, x: item.x * cos + item.y * sin, y: item.y * cos - item.x * sin })
  }
  return [...layers.values()].sort((a, b) => Number(a.isWatermark) - Number(b.isWatermark) || Math.abs(a.angle) - Math.abs(b.angle))
}

// --- fonts -----------------------------------------------------------------

interface PdfFont {
  style: Font
  toUnicode(text: string): string
}

/** Characters of symbol fonts that are common in forms and lists. */
const SYMBOLS: Record<string, string> = {
  '\uf0b7': '•', '\uf0a7': '▪', '\uf06f': '☐', '\uf0a8': '☐', '\uf071': '☐', '\uf078': '☒', '\uf0fd': '☒', '\uf0fe': '☑', '\uf0fc': '✓', '\uf0fb': '✗', '\uf0d8': '➢', '\uf0e0': '→',
}

class FontCollection {
  private readonly fonts = new Map<string, PdfFont>()
  private readonly samples = new Map<Font, number[]>()

  get(page: PDFPageProxy, id: string, fallbackFamily: string | undefined): PdfFont {
    let font = this.fonts.get(id)
    if (!font) {
      const name = this.nameOf(page, id)
      font = { style: styleOf(name, fallbackFamily), toUnicode: /wingdings|webdings|symbol/i.test(name) ? symbolToUnicode : privateToUnicode }
      this.fonts.set(id, font)
    }
    return font
  }

  addSample({ text, width, fontSize, font, isLetterSpaced }: TextItem): void {
    if (text.length < 3 || width <= 0 || isLetterSpaced) return
    const samples = this.samples.get(font) ?? []
    this.samples.set(font, samples)
    samples.push(width / estimateWidth(text, font, fontSize))
  }

  /** The font of the copy may be wider or narrower than the original one. */
  measure(): void {
    for (const [font, ratios] of this.samples) {
      font.widthRatio = median(ratios)
    }
  }

  private nameOf(page: PDFPageProxy, id: string): string {
    if (!page.commonObjs.has(id)) return ''
    const font = page.commonObjs.get(id) as { name?: string } | null
    return font?.name ?? ''
  }
}

function styleOf(name: string, fallbackFamily = 'sans-serif'): Font {
  const isMono = fallbackFamily === 'monospace' || /courier|mono|consol|typewriter|menlo/i.test(name)
  const isSans = /arial|helvetica|calibri|verdana|tahoma|segoe|aptos|sans/i.test(name)
  const isSerif = fallbackFamily === 'serif' || /times|garamond|georgia|cambria|palatino|bookman|century|minion|roman|serif/i.test(name)
  return {
    family: isMono ? 'mono' : isSerif && !isSans ? 'serif' : 'sans',
    bold: /bold|black|heavy|demi/i.test(name),
    italic: /italic|oblique/i.test(name),
    widthRatio: 1,
  }
}

/** «▪» stands for characters without a meaning outside their font. */
function privateToUnicode(text: string): string {
  return text
    .replace(/[\0-\x1f\ue000-\uf8ff\ufffd]/g, (character) => SYMBOLS[character] ?? '▪')
    .replace(/[\u00ad\u2010\u2011]/g, '-')
}

/** Fonts like Wingdings have pictures in the place of letters. */
function symbolToUnicode(text: string): string {
  return privateToUnicode(text.replace(/[!-ÿ]/g, (character) => SYMBOLS[String.fromCharCode(0xf000 + character.charCodeAt(0))] ?? character))
}

function isMostlyUnreadable(text: string): boolean {
  return (text.match(/▪/g)?.length ?? 0) > 0.2 * text.length
}

// --- form fields and comments ----------------------------------------------

interface Annotation {
  subtype?: string
  rect: [number, number, number, number]
  hidden?: boolean
  fieldType?: string | null
  fieldValue?: unknown
  exportValue?: string
  buttonValue?: string | null
  checkBox?: boolean
  radioButton?: boolean
  multiLine?: boolean
  password?: boolean
  options?: { exportValue: string; displayValue: string }[]
  defaultAppearanceData?: { fontSize?: number }
  contentsObj?: { str?: string }
}

/** Texts that are not part of the page itself: values of form fields, text boxes and comments. */
async function readAnnotations(page: PDFPageProxy, toPage: readonly number[]): Promise<{ items: PageItem[]; comments: string[] }> {
  const items: PageItem[] = []
  const comments: string[] = []
  const font: Font = { family: 'sans', bold: false, italic: false, widthRatio: 1 }
  for (const annotation of await page.getAnnotations() as Annotation[]) {
    // Popups repeat the text of the comment they belong to.
    if (annotation.hidden || annotation.subtype === 'Popup' || annotation.subtype === 'Link') continue
    const text = textOfAnnotation(annotation)
    if (text.trim() === '') continue
    if (annotation.subtype !== 'Widget' && annotation.subtype !== 'FreeText') {
      comments.push(text)
      continue
    }

    const [x1, y1, x2, y2] = annotation.rect
    const corners = [[x1, y1], [x2, y2]].map(([x, y]) => multiply(toPage, [1, 0, 0, 1, x!, y!]))
    const left = Math.min(corners[0]![4], corners[1]![4])
    const right = Math.max(corners[0]![4], corners[1]![4])
    const top = Math.min(corners[0]![5], corners[1]![5])
    const bottom = Math.max(corners[0]![5], corners[1]![5])
    const isMultiLine = annotation.multiLine || annotation.subtype === 'FreeText'
    const fontSize = annotation.defaultAppearanceData?.fontSize || Math.min(Math.max((bottom - top) * (isMultiLine ? 0.2 : 0.7), 6), 11)
    const lines = isMultiLine ? wrapText(text, font, fontSize, right - left - 4) : [text.replace(/\s*\n\s*/g, ' ')]
    lines.forEach((line, index) => {
      if (line.trim() === '') return
      const y = isMultiLine ? top + fontSize * (1 + 1.15 * index) + 1 : (top + bottom) / 2 + 0.35 * fontSize
      items.push({ text: line, x: left + 2, y, width: estimateWidth(line, font, fontSize), fontSize, font, angle: 0, isWatermark: false })
    })
  }
  return { items, comments }
}

function textOfAnnotation(annotation: Annotation): string {
  if (annotation.subtype !== 'Widget') return normalizeLineBreaks(annotation.contentsObj?.str ?? '')
  const { fieldValue } = annotation
  if (annotation.checkBox) return fieldValue === annotation.exportValue ? '☒' : '☐'
  if (annotation.radioButton) return fieldValue === annotation.buttonValue ? '◉' : '○'
  if (annotation.password || annotation.fieldType === 'Sig') return ''
  const values = (Array.isArray(fieldValue) ? fieldValue : [fieldValue]).filter((value) => typeof value === 'string')
  const shown = values.map((value) => annotation.options?.find((option) => option.exportValue === value)?.displayValue ?? value)
  return normalizeLineBreaks(shown.join(', '))
}

function normalizeLineBreaks(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

function wrapText(text: string, font: Font, fontSize: number, width: number): string[] {
  return text.split('\n').flatMap((paragraph) => {
    const lines: string[] = []
    let line = ''
    for (const word of paragraph.split(' ')) {
      const longer = line === '' ? word : `${line} ${word}`
      if (line !== '' && estimateWidth(longer, font, fontSize) > width) {
        lines.push(line)
        line = word
      } else line = longer
    }
    return [...lines, line]
  })
}

// ---------------------------------------------------------------------------
// Blocks
// ---------------------------------------------------------------------------

interface Piece {
  text: string
  /** Missing for the characters between two runs. */
  run?: Run
  fixed?: boolean
}

function piecesOf(block: LayoutBlock): Piece[] {
  return block.lines.flatMap((segment, index) => segment.runs.flatMap((run, i) => {
    const separator = i > 0 ? run.separator : index > 0 ? '\n' : ''
    return [...(separator ? [{ text: separator, fixed: true }] : []), { text: run.text, run }]
  }))
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

const FONT_FAMILIES: Record<Font['family'], string> = {
  sans: 'Arial, Helvetica, sans-serif',
  serif: "'Times New Roman', Times, serif",
  mono: "'Courier New', Courier, monospace",
}

/**
 * One SVG per page. Unlike CSS, SVG can stretch a text to a given width, so
 * every line is as long as in the original although the font is another one.
 */
function renderHtml(pages: readonly Page[], newTexts: ReadonlyMap<Run, string>, comments: readonly string[]): string {
  const sizes = [...new Set(pages.map(sizeOf))]
  const sections = pages.map((page) => {
    // A watermark must not cover the text.
    const layers = page.layers.toSorted((a, b) => Number(b.isWatermark) - Number(a.isWatermark)).map(({ angle, isWatermark, segments }) => {
      const texts = segments.map((segment) => renderSegment(segment, newTexts)).join('')
      const attributes = `${angle === 0 ? '' : ` transform="rotate(${angle})"`}${isWatermark ? ' fill="#ddd"' : ''}`
      return attributes ? `<g${attributes}>${texts}</g>` : texts
    })
    return `<section class="s${sizes.indexOf(sizeOf(page))}"><svg viewBox="0 0 ${round(page.width)} ${round(page.height)}">${layers.join('')}</svg></section>`
  })
  if (comments.length > 0) {
    sections.push(`<section class="comments"><h1>Kommentare</h1>${comments.map((comment) => `<p>${escapeHtml(comment)}</p>`).join('')}</section>`)
  }
  const pageStyles = sizes.map((size, index) => {
    const [width, height] = size.split(' ')
    return `@page s${index}{size:${width}pt ${height}pt;margin:0}.s${index}{page:s${index};width:${width}pt;height:${height}pt}`
  })
  // The title would otherwise be the address of the page.
  return `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><title>Dokument</title><style>
${pageStyles.join('\n')}
@page comments{margin:2cm}
html,body{margin:0;padding:0}
section{overflow:hidden;break-after:page;break-inside:avoid}
section:last-child{break-after:auto}
svg{display:block;width:100%;height:100%}
text{white-space:pre;font-variant-ligatures:none}
.comments{page:comments;break-inside:auto;font:10pt/1.4 Arial,Helvetica,sans-serif;white-space:pre-wrap}
.comments h1{font-size:12pt}
</style></head><body>
${sections.join('\n')}
</body></html>`
}

function sizeOf(page: Page): string {
  return `${round(page.width)} ${round(page.height)}`
}

interface PlacedText {
  run: Run
  text: string
  x: number
  width: number
  wordSpacing: number
}

function renderSegment(segment: Segment, newTexts: ReadonlyMap<Run, string>): string {
  const placed: PlacedText[] = []
  let shift = 0
  let isAfterRemovedRun = false
  for (const run of segment.runs) {
    const newText = newTexts.get(run)
    let text = newText ?? run.text
    if (newText !== undefined && (placed.length === 0 || isAfterRemovedRun)) text = text.trimStart()
    if (text.trim() === '') {
      shift -= run.width
      isAfterRemovedRun = true
      continue
    }
    const spacing = wordSpacingOf(run)
    const natural = (content: string) => (
      estimateWidth(content, run.font, run.fontSize) * run.font.widthRatio + spacing * spacesIn(content)
    )
    // Compared with the original, the estimate is close for every font.
    const width = newText === undefined ? run.width : (natural(text) / natural(run.text)) * run.width
    if (isAfterRemovedRun && placed.length > 0) {
      const previous = placed.at(-1)!
      shift = previous.x + previous.width + (run.separator === '' ? 0 : 0.25 * run.fontSize) - run.x
    } else if (isAfterRemovedRun) shift = segment.x0 - run.x
    placed.push({ run, text, x: run.x + shift, width, wordSpacing: spacing })
    shift += width - run.width
    isAfterRemovedRun = false
  }
  if (placed.length === 0) return ''
  if (segment.runs.some((run) => newTexts.has(run))) fitIntoFreeSpace(placed, segment)
  return placed.map(renderText).join('')
}

function fitIntoFreeSpace(placed: PlacedText[], segment: Segment): void {
  const last = placed.at(-1)!
  const width = () => last.x + last.width - segment.x0
  const place = (start: number, scale: number) => {
    for (const text of placed) {
      text.x = start + (text.x - segment.x0) * scale
      text.width *= scale
    }
  }
  if (segment.anchor === 'right') {
    const scale = Math.min(1, (segment.x1 - segment.limitLeft) / width())
    return place(segment.x1 - width() * scale, scale)
  }
  if (segment.anchor === 'center') {
    const middle = (segment.x0 + segment.x1) / 2
    const scale = Math.min(1, (2 * Math.min(middle - segment.limitLeft, segment.limitRight - middle)) / width())
    return place(middle - (width() * scale) / 2, scale)
  }

  const columnWidth = segment.columnEnd - segment.x0
  const missing = columnWidth - width()
  if (missing < 0) {
    const removable = Math.max(sumOfSpaces(placed, (extra) => Math.max(extra, 0)), 0.01)
    changeSpaces(placed, (extra) => extra - Math.max(extra, 0) * Math.min(1, -missing / removable))
  } else if (segment.isJustified) {
    // Justified lines keep their end, unless the words would be too far apart.
    const perSpace = missing / sumOfSpaces(placed, () => 1)
    if (perSpace < 0.9 * segment.fontSize) changeSpaces(placed, (extra) => extra + perSpace)
  }
  // Slightly narrower letters look better than a line that sticks out of its paragraph.
  const available = width() * 0.88 <= columnWidth ? columnWidth : segment.limitRight - segment.x0
  place(segment.x0, Math.min(1, available / width()))
}

/** `change` gets and returns by how much a space is wider than a normal one. */
function changeSpaces(placed: PlacedText[], change: (extra: number) => number): void {
  const extras = placed.map((_, index) => extraSpaceBefore(placed, index))
  let shift = 0
  placed.forEach((text, index) => {
    const before = extras[index]
    if (before !== null && before !== undefined) shift += change(before) - before
    text.x += shift
    const inside = change(text.wordSpacing)
    const widening = (inside - text.wordSpacing) * spacesIn(text.text)
    text.wordSpacing = inside
    text.width += widening
    shift += widening
  })
}

function sumOfSpaces(placed: readonly PlacedText[], valueOf: (extra: number) => number): number {
  return placed.reduce((sum, text, index) => {
    const before = extraSpaceBefore(placed, index)
    return sum + (before === null ? 0 : valueOf(before)) + valueOf(text.wordSpacing) * spacesIn(text.text)
  }, 0)
}

/** null if a text is attached to the one before it. */
function extraSpaceBefore(placed: readonly PlacedText[], index: number): number | null {
  const previous = placed[index - 1]
  const text = placed[index]!
  if (!previous || text.run.separator === '') return null
  return text.x - previous.x - previous.width - 0.25 * text.run.fontSize
}

/** Additional space per word of justified text, in points of the page. */
function wordSpacingOf(run: Run): number {
  const spaces = spacesIn(run.text)
  if (spaces === 0 || run.isLetterSpaced) return 0
  return Math.max(0, (run.width - estimateWidth(run.text, run.font, run.fontSize) * run.font.widthRatio) / spaces)
}

function spacesIn(text: string): number {
  return text.split(' ').length - 1
}

function renderText({ run, text, x, width, wordSpacing }: PlacedText): string {
  const attributes = [
    `x="${round(x)}" y="${round(run.y)}"`,
    `textLength="${round(width)}" lengthAdjust="${run.isLetterSpaced ? 'spacing' : 'spacingAndGlyphs'}"`,
    `font-family="${FONT_FAMILIES[run.font.family]}" font-size="${round(run.fontSize)}"`,
    run.font.bold && 'font-weight="bold"',
    run.font.italic && 'font-style="italic"',
    wordSpacing > 0.01 && `word-spacing="${round(wordSpacing / run.font.widthRatio)}"`,
  ]
  return `<text ${attributes.filter(Boolean).join(' ')}>${escapeHtml(text)}</text>`
}

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function round(value: number): number {
  return Math.round(value * 100) / 100
}
