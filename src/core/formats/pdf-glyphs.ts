/**
 * What a page draws, glyph by glyph. The texts that pdf.js reports have a space wherever
 * two letters stand apart, which is wrong for s p a c e d  l e t t e r s, and no colour.
 */
import { OPS, type PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'

export type Matrix = [number, number, number, number, number, number]

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0]

export function multiply(m: readonly number[], n: readonly number[]): Matrix {
  const [a, b, c, d, e, f] = m as Matrix
  const [a2, b2, c2, d2, e2, f2] = n as Matrix
  return [a * a2 + c * b2, b * a2 + d * b2, a * c2 + c * d2, b * c2 + d * d2, a * e2 + c * f2 + e, b * e2 + d * f2 + f]
}

export interface Glyph {
  isLetter: boolean
  /** Distance from the glyph before it, relative to the font size; NaN if that is not known or somewhere else. */
  gap: number
  /** What the file has between the glyph before and this one. Word declares the dots of an «ä» as a space without width. */
  before: 'nothing' | 'space' | 'accent'
  /** Usual gap between two letters of the same word. */
  spacing: number
  /** 0 is black, 1 is white paper. */
  lightness: number
  /** Followed by an optional hyphen that shows at the end of the line; pdf.js drops it. */
  hasSoftHyphen: boolean
}

/** A character of a text and the glyph that shows it; white space has none. */
export interface Letter {
  character: string
  glyph: Glyph | null
}

/** Usual gap from which on letters are spaced on purpose. */
const MIN_SPACING = 0.06
/** By how much two words are further apart than the letters of spaced text. */
const MIN_WORD_GAP = 0.15

export const isSpaced = ({ spacing }: Glyph): boolean => spacing >= MIN_SPACING

/** Is a space before this glyph real, or only a guess of pdf.js because of the distance? */
export function startsWord(glyph: Glyph): boolean {
  if (glyph.before === 'space') return true
  if (glyph.before === 'accent') return glyph.gap > MIN_WORD_GAP
  return !isSpaced(glyph) || glyph.gap > glyph.spacing + MIN_WORD_GAP
}

/** Does this glyph belong to the same s p a c e d text as the one before, although pdf.js begins a new text? */
export function continuesSpacedText(glyph: Glyph): boolean {
  return isSpaced(glyph) && glyph.gap < 2 * glyph.spacing + 0.6
}

export class DrawnGlyphs {
  /** All characters without white space, and which glyph each of them belongs to. */
  private readonly spelling: string
  private readonly glyphAt: Glyph[] = []
  private position = 0

  constructor(drawn: readonly { text: string; glyph: Glyph }[]) {
    this.spelling = drawn.map(({ text, glyph }) => {
      const spelling = spellingOf(text)
      for (let i = 0; i < spelling.length; i++) this.glyphAt.push(glyph)
      return spelling
    }).join('')
    measureSpacing(drawn.map(({ glyph }) => glyph))
  }

  /** null if the page does not draw this text. The texts of a page have to be looked up in their order. */
  lookUp(text: string): Letter[] | null {
    const spelling = spellingOf(text)
    const start = this.spelling.indexOf(spelling, this.position)
    if (spelling === '' || start < 0) return null
    this.position = start + spelling.length
    let position = start
    return Array.from(text, (character) => {
      const glyph = this.glyphAt[position]!
      const { length } = spellingOf(character)
      position += length
      return { character, glyph: length === 0 ? null : glyph }
    })
  }
}

function measureSpacing(glyphs: readonly Glyph[]): void {
  for (const line of splitBefore(glyphs, ({ gap }) => !(gap < 3))) {
    const usual = median(letterGaps(line))
    for (const word of splitBefore(line, ({ before }) => before === 'space')) {
      const gaps = letterGaps(word)
      const spacing = gaps.length > 1 ? median(gaps) : usual
      for (const glyph of word) glyph.spacing = spacing
    }
  }
}

function splitBefore(glyphs: readonly Glyph[], isStart: (glyph: Glyph) => boolean): Glyph[][] {
  const parts: Glyph[][] = []
  for (const glyph of glyphs) {
    if (parts.length === 0 || isStart(glyph)) parts.push([])
    parts.at(-1)!.push(glyph)
  }
  return parts
}

/** Digits do not count: side by side they can be a scale or a table. */
function letterGaps(glyphs: readonly Glyph[]): number[] {
  return glyphs.flatMap(({ isLetter, gap }, index) => (isLetter && glyphs[index - 1]?.isLetter ? [gap] : []))
}

export function median(values: number[]): number {
  return values.sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0
}

/** pdf.js writes some characters, e.g. ligatures, in another form than the page. */
function spellingOf(text: string): string {
  return text.normalize('NFKD').replace(/\s/g, '')
}

/** Never fails: without the glyphs the text is still there, only details are lost. */
export async function readGlyphs(page: PDFPageProxy): Promise<DrawnGlyphs> {
  const reader = new GlyphReader(page)
  try {
    // Also loads the names of the fonts.
    const { fnArray, argsArray } = await page.getOperatorList()
    fnArray.forEach((operator, index) => reader.apply(operator, argsArray[index] as unknown[] | null))
  } catch {
    return new DrawnGlyphs([])
  }
  return new DrawnGlyphs(reader.drawn)
}

interface GraphicsState {
  matrix: Matrix
  fontSize: number
  /** Turns the width of a glyph into a share of the font size; NaN for vertical text. */
  widthScale: number
  characterSpacing: number
  wordSpacing: number
  horizontalScale: number
  leading: number
  fillLightness: number
  opacity: number
}

interface PdfGlyph {
  unicode: string
  width: number
  isSpace: boolean
}

class GlyphReader {
  readonly drawn: { text: string; glyph: Glyph }[] = []
  private state: GraphicsState = {
    matrix: IDENTITY, fontSize: 1, widthScale: 0.001, characterSpacing: 0, wordSpacing: 0, horizontalScale: 1, leading: 0,
    fillLightness: 0, opacity: 1,
  }
  private readonly savedStates: GraphicsState[] = []
  private textMatrix = IDENTITY
  /** Start of the line and position in it, in the coordinates of the text matrix. */
  private line = { x: 0, y: 0 }
  private x = 0
  /** Where the last glyph ends on the page; null if its width is not known. */
  private lastEnd: { x: number; y: number } | null = null
  private before: Glyph['before'] = 'nothing'

  constructor(private readonly page: PDFPageProxy) {}

  apply(operator: number, args: unknown[] | null): void {
    const { state } = this
    const numbers = args as number[]
    switch (operator) {
      case OPS.save: case OPS.beginGroup:
        this.savedStates.push({ ...state })
        break
      case OPS.restore: case OPS.endGroup: case OPS.paintFormXObjectEnd:
        this.state = this.savedStates.pop() ?? state
        break
      case OPS.paintFormXObjectBegin:
        this.savedStates.push({ ...state })
        if (args?.[0]) state.matrix = multiply(state.matrix, args[0] as number[])
        break
      case OPS.transform:
        state.matrix = multiply(state.matrix, numbers)
        break
      case OPS.setGState:
        this.setGraphicsState(args![0] as [string, unknown][])
        break
      case OPS.setFillRGBColor:
        state.fillLightness = lightnessOf(args![0] as string)
        break
      case OPS.setFillColorN: case OPS.setFillTransparent:
        state.fillLightness = 0
        break
      case OPS.beginText:
        this.moveTo(IDENTITY)
        break
      case OPS.setTextMatrix:
        this.moveTo(Array.from(args![0] as ArrayLike<number>) as Matrix)
        break
      case OPS.moveText:
        this.moveLine(numbers[0]!, numbers[1]!)
        break
      case OPS.setLeadingMoveText:
        state.leading = numbers[1]!
        this.moveLine(numbers[0]!, numbers[1]!)
        break
      case OPS.nextLine:
        this.moveLine(0, state.leading)
        break
      case OPS.setLeading:
        state.leading = -numbers[0]!
        break
      case OPS.setCharSpacing:
        state.characterSpacing = numbers[0]!
        break
      case OPS.setWordSpacing:
        state.wordSpacing = numbers[0]!
        break
      case OPS.setHScale:
        state.horizontalScale = numbers[0]! / 100
        break
      case OPS.setFont:
        this.setFont(args as [string, number])
        break
      case OPS.showText:
        this.showText(args![0] as (number | null | PdfGlyph)[])
        break
    }
  }

  private setGraphicsState(entries: [string, unknown][]): void {
    for (const [key, value] of entries) {
      if (key === 'ca') this.state.opacity = value as number
      else if (key === 'Font') this.setFont(value as [string, number])
    }
  }

  private setFont([id, size]: [string, number]): void {
    const font = this.page.commonObjs.get(id) as { fontMatrix?: number[]; vertical?: boolean }
    this.state.fontSize = size
    this.state.widthScale = font.vertical ? NaN : font.fontMatrix?.[0] ?? 0.001
  }

  private moveTo(matrix: Matrix): void {
    this.textMatrix = matrix
    this.line = { x: 0, y: 0 }
    this.x = 0
  }

  private moveLine(x: number, y: number): void {
    this.line.x += x
    this.line.y += y
    this.x = this.line.x
  }

  private showText(glyphs: readonly (number | null | PdfGlyph)[]): void {
    const { matrix, fontSize, widthScale, characterSpacing, wordSpacing, horizontalScale, fillLightness, opacity } = this.state
    const toPage = multiply(matrix, this.textMatrix)
    for (const glyph of glyphs) {
      if (typeof glyph === 'number') {
        this.x -= (glyph / 1000) * fontSize * horizontalScale
        continue
      }
      if (!glyph) continue
      const width = glyph.width * widthScale * fontSize * horizontalScale
      if (glyph.unicode === '\u00AD') {
        const previous = this.drawn.at(-1)
        if (previous && width > 0) previous.glyph.hasSoftHyphen = true
      } else if (glyph.unicode.trim() === '') {
        if (glyph.width > 0) this.before = 'space'
        else if (this.before === 'nothing') this.before = 'accent'
      } else {
        this.drawn.push({
          text: glyph.unicode,
          glyph: {
            isLetter: /^\p{L}/u.test(glyph.unicode), gap: this.gapBefore(toPage), before: this.before, spacing: 0,
            lightness: 1 - opacity * (1 - fillLightness), hasSoftHyphen: false,
          },
        })
        this.before = 'nothing'
        this.lastEnd = width === 0 ? null : pointOf(toPage, this.x + width, this.line.y)
      }
      this.x += width + (characterSpacing + (glyph.isSpace ? wordSpacing : 0)) * horizontalScale
    }
  }

  private gapBefore(toPage: Matrix): number {
    if (!this.lastEnd) return NaN
    const { x, y } = pointOf(toPage, this.x, this.line.y)
    const [a, b, c, d] = toPage
    const { fontSize, horizontalScale } = this.state
    const [right, down] = [x - this.lastEnd.x, y - this.lastEnd.y]
    const scale = Math.hypot(a, b) * Math.hypot(c, d) * fontSize * Math.sign(horizontalScale)
    const along = (right * a + down * b) / scale
    const across = (down * a - right * b) / scale
    return Math.abs(across) < 0.5 && along > -0.5 ? along : NaN
  }
}

function pointOf([a, b, c, d, e, f]: Matrix, x: number, y: number): { x: number; y: number } {
  return { x: a * x + c * y + e, y: b * x + d * y + f }
}

/** `color`: «#rrggbb». */
function lightnessOf(color: string): number {
  const [red, green, blue] = [1, 3, 5].map((start) => Number.parseInt(color.slice(start, start + 2), 16) / 255) as [number, number, number]
  return 0.3 * red + 0.59 * green + 0.11 * blue
}
