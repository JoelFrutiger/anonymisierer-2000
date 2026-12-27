/**
 * Rebuilds lines, columns, tables and paragraphs from the loose pieces of text
 * a PDF consists of. All lengths are in points, y grows downwards.
 */
import type { Block } from '../types'

export interface Font {
  family: 'sans' | 'serif' | 'mono'
  bold: boolean
  italic: boolean
  /** Real width divided by the estimated width, see `estimateWidth`. */
  widthRatio: number
}

/** Piece of text in one font, in the coordinates of its reading direction. */
export interface TextItem {
  text: string
  x: number
  /** Position of the baseline. */
  y: number
  width: number
  fontSize: number
  font: Font
  /** The PDF has a space between this piece and the next one. */
  spaceAfter?: boolean
  /** The letters stand apart from each other, l i k e  t h i s. */
  isLetterSpaced?: boolean
}

/** Text that is drawn at once; a replacement is written into one run. */
export interface Run extends TextItem {
  /** Between the previous run of the same segment and this one: a space or nothing. */
  separator: string
}

/** Part of a line without large gaps. */
export interface Segment {
  runs: Run[]
  x0: number
  x1: number
  y: number
  fontSize: number
  /** How far text may grow to either side before it touches something else. */
  limitLeft: number
  limitRight: number
  anchor: 'left' | 'center' | 'right'
  /** Right edge of the paragraph. */
  columnEnd: number
  /** The line is stretched to the right edge of the paragraph. */
  isJustified: boolean
}

/** A paragraph or table cell: consecutive lines of the same column. */
export interface LayoutBlock {
  lines: Segment[]
  cell?: Block['cell']
}

export interface PageLayout {
  segments: Segment[]
  /** In reading order. */
  blocks: LayoutBlock[]
  tableCount: number
}

/** Text at the same height, from left to right. */
interface Row {
  y: number
  fontSize: number
  items: TextItem[]
}

interface Line {
  y: number
  fontSize: number
  segments: Segment[]
}

/** Blocks that belong together when the reading order is determined. */
interface Unit {
  blocks: LayoutBlock[]
  lineCount: number
  x0: number
  x1: number
  y0: number
  y1: number
}

export function layOutPage(items: readonly TextItem[], pageWidth: number, firstTable: number): PageLayout {
  const lines = buildLines(items)
  joinJustifiedLines(lines)
  const { units, tableCount } = buildUnits(lines, firstTable)
  const segments = lines.flatMap((line) => line.segments)
  setFreeSpace(lines, pageWidth)
  for (const unit of units) for (const block of unit.blocks) setColumnEnd(block)
  return { segments, blocks: inReadingOrder(units).flatMap((unit) => unit.blocks), tableCount }
}

export function textOfSegment(segment: Segment): string {
  return segment.runs.map((run) => run.separator + run.text).join('')
}

// ---------------------------------------------------------------------------
// Width of text
// ---------------------------------------------------------------------------

/** Widths of the characters from space to «~» in thousandths of the font size. */
const HELVETICA = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556,
  556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
]
const TIMES = [
  250, 333, 408, 500, 500, 833, 778, 180, 333, 333, 500, 564, 250, 333, 250, 278, 500, 500, 500, 500, 500, 500, 500, 500,
  500, 500, 278, 278, 564, 564, 564, 444, 921, 722, 667, 667, 722, 611, 556, 722, 722, 333, 389, 722, 611, 889, 722, 722,
  556, 722, 667, 556, 611, 722, 722, 944, 722, 722, 611, 333, 278, 333, 469, 500, 333, 444, 500, 444, 500, 444, 333, 500,
  500, 278, 278, 500, 278, 778, 500, 500, 500, 500, 333, 389, 278, 500, 500, 722, 500, 500, 444, 480, 200, 480, 541,
]

/** Good enough to compare texts in the same font; the exact widths of the original are known anyway. */
export function estimateWidth(text: string, font: Font, fontSize: number): number {
  if (font.family === 'mono') return text.length * 0.6 * fontSize
  const widths = font.family === 'serif' ? TIMES : HELVETICA
  let width = 0
  for (const character of text) {
    const base = character < '\u0080' ? character : character.normalize('NFD')[0]!
    width += widths[base.charCodeAt(0) - 32] ?? (base > '←' ? 850 : 556)
  }
  return (width / 1000) * fontSize * (font.bold ? 1.06 : 1)
}

// ---------------------------------------------------------------------------
// Lines and segments
// ---------------------------------------------------------------------------

function buildLines(items: readonly TextItem[]): Line[] {
  const rows: Row[] = []
  for (const item of [...items].sort((a, b) => a.y - b.y)) {
    const row = rows.at(-1)
    if (row && item.y - row.y <= 0.25 * Math.min(row.fontSize, item.fontSize)) row.items.push(item)
    else rows.push({ y: item.y, fontSize: item.fontSize, items: [item] })
    const current = rows.at(-1)!
    if (item.fontSize > current.fontSize) [current.y, current.fontSize] = [item.y, item.fontSize]
  }
  moveRaisedItems(rows)
  const filledRows = rows.filter((row) => row.items.length > 0)
  for (const row of filledRows) {
    row.items = row.items.sort((a, b) => a.x - b.x).filter((item, index, items) => !isRepeated(item, items[index - 1]))
  }
  return filledRows.map((row, index) => ({ y: row.y, fontSize: row.fontSize, segments: buildSegments(row, neighboursOf(filledRows, index)) }))
}

/** Some programs print text twice to make it look bold. */
function isRepeated(item: TextItem, previous: TextItem | undefined): boolean {
  return previous !== undefined && previous.text === item.text && Math.abs(previous.x - item.x) < 0.15 * item.fontSize
}

/** Up to two rows above and two below. */
function neighboursOf(rows: readonly Row[], index: number): Row[] {
  const { y, fontSize } = rows[index]!
  return [index - 2, index - 1, index + 1, index + 2]
    .flatMap((i) => rows[i] ?? [])
    .filter((row) => Math.abs(row.y - y) < 5 * fontSize)
}

/** Moves footnote numbers and other small raised or lowered text into the line it belongs to. */
function moveRaisedItems(rows: readonly Row[]): void {
  rows.forEach((row, index) => {
    for (const host of [rows[index + 1], rows[index - 1]]) {
      if (!host || row.fontSize > 0.8 * host.fontSize) continue
      const rise = host.y - row.y
      if (rise > 0.6 * host.fontSize || rise < -0.35 * host.fontSize) continue
      const isAttached = (item: TextItem) => host.items.some((other) => (
        item.x + item.width > other.x - 0.3 * host.fontSize && item.x < other.x + other.width + 0.3 * host.fontSize
      ))
      host.items.push(...row.items.filter(isAttached))
      row.items = row.items.filter((item) => !isAttached(item))
    }
  })
}

const BULLET = /^(?:[•·▪■□☐☒✓●○◦*o–-]|\d{1,2}[.)]|[a-zA-Z][.)])$/

function buildSegments({ items }: Row, neighbours: readonly Row[]): Segment[] {
  const gaps = items.map((item, index) => (index === 0 ? 0 : item.x - (items[index - 1]!.x + items[index - 1]!.width)))
  const segments: Segment[] = []
  items.forEach((item, index) => {
    const previous = items[index - 1]
    const segment = segments.at(-1)
    if (!previous || !segment || isColumnGap(items, gaps, index, neighbours)) {
      segments.push(newSegment({ ...item, separator: '' }))
      return
    }
    const em = Math.max(previous.fontSize, item.fontSize)
    const gap = gaps[index]!
    const hasSpace = previous.spaceAfter || gap > 0.15 * em
    const isRaised = Math.abs(item.y - previous.y) > 0.15 * em
    const run = segment.runs.at(-1)!
    if (previous.font === item.font && previous.fontSize === item.fontSize && !isRaised && gap < 0.6 * em && gap > -0.15 * em) {
      run.text += (hasSpace ? ' ' : '') + item.text
      run.width = item.x + item.width - run.x
    } else {
      // A footnote number must not become a part of the word before it.
      segment.runs.push({ ...item, separator: hasSpace || isRaised ? ' ' : '' })
    }
    segment.x1 = Math.max(segment.x1, item.x + item.width)
    segment.fontSize = Math.max(segment.fontSize, item.fontSize)
    segment.y = Math.max(segment.y, item.y)
  })
  return segments
}

function newSegment(run: Run): Segment {
  const x1 = run.x + run.width
  return {
    runs: [run], x0: run.x, x1, y: run.y, fontSize: run.fontSize,
    limitLeft: 0, limitRight: Infinity, anchor: 'left', columnEnd: x1, isJustified: false,
  }
}

function isColumnGap(items: readonly TextItem[], gaps: readonly number[], index: number, neighbours: readonly Row[]): boolean {
  const previous = items[index - 1]!
  const item = items[index]!
  const em = Math.max(previous.fontSize, item.fontSize)
  const gap = gaps[index]!
  if (gap <= em) return false
  if (index === 1 && BULLET.test(previous.text)) return gap > 4 * em
  if (gap > 4 * em) return true

  // The spaces of justified text can be wide, but within a line they are all alike.
  const spaces = gaps.filter((other, i) => i > 0 && i !== index && other > 0.15 * em)
  const isLikeOthers = spaces.some((other) => Math.abs(other - gap) < 0.12 * gap)
  if (!isLikeOthers) return gap > 1.5 * em || !spaces.some((other) => gap <= 1.8 * other)
  // Unlike such spaces, the gaps between columns continue in the rows above and below.
  const continued = neighbours.filter((row) => hasGap(row, item.x - gap, item.x, 0.8 * em))
  const required = [Infinity, 1, 2, 2, 3][neighbours.length]!
  return continued.length >= required
}

/** Is there text on both sides of a range and an empty part inside it? */
function hasGap({ items }: Row, from: number, to: number, width: number): boolean {
  if (!items.some((item) => item.x < from) || !items.some((item) => item.x + item.width > to)) return false
  let start = from
  for (const item of items) {
    if (item.x + item.width <= from || item.x >= to) continue
    if (item.x - start >= width) return true
    start = item.x + item.width
  }
  return to - start >= width
}

/** Two words of a justified line can be far apart: the lines around them show that this is no gap between columns. */
function joinJustifiedLines(lines: readonly Line[]): void {
  lines.forEach((line, index) => {
    const neighbours = [lines[index - 1], lines[index + 1]].filter((other) => (
      other !== undefined && Math.abs(other.y - line.y) < 1.7 * line.fontSize
    ))
    for (let i = line.segments.length - 1; i > 0; i--) {
      const left = line.segments[i - 1]!
      const right = line.segments[i]!
      if (right.x0 - left.x1 > 4 * line.fontSize) continue
      const isCovered = neighbours.some((other) => other!.segments.some((segment) => (
        Math.abs(segment.x0 - left.x0) < 1.5 && Math.abs(segment.x1 - right.x1) < 1.5
      )))
      if (!isCovered) continue
      right.runs[0]!.separator = ' '
      left.runs.push(...right.runs)
      left.x1 = right.x1
      line.segments.splice(i, 1)
    }
  })
}

/** Finds out in which direction and how far a segment can grow. */
function setFreeSpace(lines: readonly Line[], pageWidth: number): void {
  const segments = lines.flatMap((line) => line.segments)
  const left = Math.min(...segments.map((segment) => segment.x0))
  const right = Math.max(...segments.map((segment) => segment.x1))
  for (const { segments: neighbours, fontSize } of lines) {
    neighbours.forEach((segment, index) => {
      const obstacles = segments.filter((other) => other.x0 >= segment.x1 && Math.abs(other.y - segment.y) < fontSize)
      const edge = Math.min(...obstacles.map((other) => other.x0 - 0.8 * fontSize), Math.max(right, pageWidth - 28))
      segment.limitRight = Math.max(segment.x1, edge)
      segment.limitLeft = Math.min(segment.x0, index > 0 ? neighbours[index - 1]!.x1 + 0.8 * fontSize : 28)
      const isAlignedLeft = segments.some((other) => other !== segment && Math.abs(other.x0 - segment.x0) < 1)
      if (isAlignedLeft || segment.x0 < left + 2 * fontSize) return
      const middle = (segment.x0 + segment.x1) / 2
      if (neighbours.length === 1 && Math.min(Math.abs(middle - pageWidth / 2), Math.abs(middle - (left + right) / 2)) < 2) {
        segment.anchor = 'center'
      } else if (index === neighbours.length - 1 && Math.abs(segment.x1 - right) < 1.5) segment.anchor = 'right'
    })
  }
}

function setColumnEnd({ lines }: LayoutBlock): void {
  const end = Math.max(...lines.map((segment) => segment.x1))
  const isFull = lines.map((segment) => end - segment.x1 < 0.8)
  lines.forEach((segment, index) => {
    segment.columnEnd = end
    // One line can end there by chance.
    segment.isJustified = isFull[index]! && Boolean(isFull[index - 1] || isFull[index + 1])
  })
}

// ---------------------------------------------------------------------------
// Tables and paragraphs
// ---------------------------------------------------------------------------

function buildUnits(lines: readonly Line[], firstTable: number): { units: Unit[]; tableCount: number } {
  const units: Unit[] = []
  let tableCount = 0
  let rest: Line[] = []
  for (let index = 0; index < lines.length;) {
    const table = findColumns(lines, index)
    if (!table || isFlowingText(table)) {
      const count = table?.lines.length ?? 1
      rest.push(...lines.slice(index, index + count))
      index += count
      continue
    }
    units.push(...buildParagraphs(rest).map((block) => newUnit([block])))
    rest = []
    units.push(newUnit(buildTable(table, firstTable + tableCount++)))
    index += table.lines.length
  }
  units.push(...buildParagraphs(rest).map((block) => newUnit([block])))
  return { units, tableCount }
}

function newUnit(blocks: LayoutBlock[]): Unit {
  const segments = blocks.flatMap((block) => block.lines)
  return {
    blocks,
    lineCount: Math.max(...blocks.map((block) => block.lines.length)),
    x0: Math.min(...segments.map((segment) => segment.x0)),
    x1: Math.max(...segments.map((segment) => segment.x1)),
    y0: Math.min(...segments.map((segment) => segment.y - 0.8 * segment.fontSize)),
    y1: Math.max(...segments.map((segment) => segment.y + 0.2 * segment.fontSize)),
  }
}

interface Table {
  lines: Line[]
  columns: { x0: number; x1: number }[]
}

/** Consecutive lines whose segments stand in the same columns: a table or text in columns. */
function findColumns(lines: readonly Line[], start: number): Table | null {
  if (lines[start]!.segments.length < 2) return null
  let columns: Table['columns'] = []
  let end = start
  for (; end < lines.length; end++) {
    const line = lines[end]!
    const extended = extendColumns(columns, line.segments)
    if (!extended) break
    // A row can be far from the one above it; text on its own in the first column is more likely a paragraph.
    const isAlone = line.segments.length === 1 && columnOf(extended, line.segments[0]!) === 0
    if (end > start && line.y - lines[end - 1]!.y > (isAlone ? 1.7 : 4) * line.fontSize) break
    columns = extended
  }
  // Short text below the first column is not part of the table.
  while (end > start + 1 && lines[end - 1]!.segments.length === 1 && columnOf(columns, lines[end - 1]!.segments[0]!) === 0) end--
  const found = lines.slice(start, end)
  return found.filter((line) => line.segments.length > 1).length >= 2 ? { lines: found, columns } : null
}

/** null if a segment touches two columns. */
function extendColumns(columns: Table['columns'], segments: readonly Segment[]): Table['columns'] | null {
  const extended = columns.map((column) => ({ ...column }))
  for (const { x0, x1 } of segments) {
    const touched = extended.filter((column) => x0 < column.x1 && x1 > column.x0)
    if (touched.length > 1) return null
    if (touched.length === 0) extended.push({ x0, x1 })
    else Object.assign(touched[0]!, { x0: Math.min(x0, touched[0]!.x0), x1: Math.max(x1, touched[0]!.x1) })
  }
  extended.sort((a, b) => a.x0 - b.x0)
  return extended.every((column, index) => index === 0 || extended[index - 1]!.x1 <= column.x0) ? extended : null
}

function columnOf(columns: Table['columns'], segment: Segment): number {
  return columns.findIndex((column) => segment.x0 < column.x1 && segment.x1 > column.x0)
}

/** Text in columns fills them nearly to the end, line by line. */
function isFlowingText({ lines, columns }: Table): boolean {
  const flows = columns.map((column, index) => {
    const segments = lines.flatMap((line) => line.segments.filter((segment) => columnOf(columns, segment) === index))
    const full = segments.filter((segment) => (
      segment.x1 - segment.x0 > 0.8 * (column.x1 - column.x0) && textOfSegment(segment).length > 25
    ))
    return segments.length > 1 && full.length > 0.6 * segments.length
  })
  // Without larger gaps between rows this is text with notes beside it.
  return flows.every(Boolean) || (flows.some(Boolean) && smallestRowGap(lines) === null)
}

/** Distance that separates rows from the lines within a cell, null if all lines have the same distance. */
function smallestRowGap(lines: readonly Line[]): number | null {
  const gaps = lines.slice(1).map((line, index) => (line.y - lines[index]!.y) / line.fontSize)
    // Smaller distances come from cells that are centred next to cells with several lines.
    .filter((gap) => gap >= 0.9)
    .sort((a, b) => a - b)
  let best = { jump: 1.15, gap: null as number | null }
  gaps.slice(1).forEach((gap, index) => {
    const jump = gap / gaps[index]!
    if (gaps[index]! <= 1.6 && jump > best.jump) best = { jump, gap }
  })
  return best.gap
}

function buildTable({ lines, columns }: Table, table: number): LayoutBlock[] {
  const startsRow = rowStarts(lines, columns)
  const rows: LayoutBlock[][] = []
  lines.forEach((line, index) => {
    if (startsRow[index]) rows.push([])
    const cells = rows.at(-1)!
    for (const segment of line.segments) {
      const col = columnOf(columns, segment)
      if (cells[col]) cells[col].lines.push(segment)
      else cells[col] = { lines: [segment], cell: { table, row: rows.length - 1, col } }
    }
  })
  // flat() leaves out the empty cells.
  return rows.flat()
}

/** Tells the first line of a row from the further lines of cells with several lines. */
function rowStarts(lines: readonly Line[], columns: Table['columns']): boolean[] {
  const gaps = lines.map((line, index) => (index === 0 ? Infinity : (line.y - lines[index - 1]!.y) / line.fontSize))
  const hasFirstCell = lines.map((line) => line.segments.some((segment) => columnOf(columns, segment) === 0))

  const rowGap = smallestRowGap(lines)
  if (rowGap !== null) {
    const starts = gaps.map((gap) => gap > 0.99 * rowGap)
    const inLargerRows = lines.map((_, index) => !starts[index] || starts[index + 1] === false)
    const lineCount = inLargerRows.filter(Boolean).length
    const firstCellCount = inLargerRows.filter((isInside, index) => isInside && hasFirstCell[index]).length
    // Otherwise only the header is further away.
    if (firstCellCount <= 0.6 * lineCount) return starts
  }
  return lines.map((_, index) => index === 0 || (hasFirstCell[index]! && gaps[index]! >= 0.9))
}

function buildParagraphs(lines: readonly Line[]): LayoutBlock[] {
  const spacing = typicalLineSpacing(lines)
  const segments = lines.flatMap((line) => line.segments)
  const blocks: LayoutBlock[] = []
  for (const segment of segments) {
    const previous = blocks.filter((block) => continues(block.lines.at(-1)!, segment, spacing, segments))
      .sort((a, b) => b.lines.at(-1)!.y - a.lines.at(-1)!.y)[0]
    if (previous) previous.lines.push(segment)
    else blocks.push({ lines: [segment] })
  }
  return blocks
}

/** Is `segment` the next line of the column that `previous` belongs to? */
function continues(previous: Segment, segment: Segment, spacing: number, all: readonly Segment[]): boolean {
  const size = Math.max(previous.fontSize, segment.fontSize)
  const distance = segment.y - previous.y
  if (distance <= 0.3 * size || distance > 2.7 * size) return false
  if (Math.min(previous.fontSize, segment.fontSize) < 0.8 * size) return false
  const overlap = Math.min(previous.x1, segment.x1) - Math.max(previous.x0, segment.x0)
  if (overlap <= 0.5 * Math.min(previous.x1 - previous.x0, segment.x1 - segment.x0)) return false
  const isUsualDistance = distance <= 1.12 * spacing * size
  return (isUsualDistance && isBold(previous) === isBold(segment)) || isWrapped(previous, segment, all)
}

function isBold(segment: Segment): boolean {
  return segment.runs.every((run) => run.font.bold)
}

/** Did the line end only because the next word had no space? Then a name can continue on the next line, whatever the distance. */
function isWrapped(previous: Segment, segment: Segment, all: readonly Segment[]): boolean {
  if (textOfSegment(previous).length < 25 || Math.abs(previous.x0 - segment.x0) > 2 * segment.fontSize) return false
  const { text, font, fontSize } = segment.runs[0]!
  const nextWord = estimateWidth(` ${text.split(' ')[0]}`, font, fontSize) * font.widthRatio
  const columnEnd = Math.max(...all.filter((other) => Math.abs(other.x0 - previous.x0) < 2).map((other) => other.x1))
  return previous.x1 + nextWord > columnEnd
}

/** Most frequent distance of two lines, relative to the font size. */
function typicalLineSpacing(lines: readonly Line[]): number {
  const frequency = new Map<number, number>()
  lines.forEach((line, index) => {
    const previous = lines[index - 1]
    if (!previous) return
    const spacing = Math.round(((line.y - previous.y) / Math.max(line.fontSize, previous.fontSize)) * 10) / 10
    if (spacing >= 0.9 && spacing <= 2.6) frequency.set(spacing, (frequency.get(spacing) ?? 0) + 1)
  })
  const [mostFrequent] = [...frequency].sort((a, b) => b[1] - a[1])
  return Math.max(mostFrequent?.[0] ?? 0, 1.4)
}

// ---------------------------------------------------------------------------
// Reading order
// ---------------------------------------------------------------------------

/** Top to bottom, but column by column where the text clearly runs in columns. */
function inReadingOrder(units: readonly Unit[]): Unit[] {
  if (units.length <= 1) return [...units]
  const columns = separate(units, 'x0', 'x1', 6)
  if (columns.length > 1 && columns.every(isTextColumn)) return columns.flatMap(inReadingOrder)

  const rows = separate(units, 'y0', 'y1', 0)
  // Units next to each other rarely begin at exactly the same height.
  const height = (unit: Unit) => Math.round(unit.y0 / 6)
  if (rows.length === 1) return [...units].sort((a, b) => height(a) - height(b) || a.x0 - b.x0)
  const ordered: Unit[] = []
  for (let start = 0; start < rows.length;) {
    // As many rows as possible that share their columns.
    let end = rows.length
    let shared: Unit[][] = []
    for (; end > start + 1; end--) {
      if (start === 0 && end === rows.length) continue
      shared = separate(rows.slice(start, end).flat(), 'x0', 'x1', 6)
      if (shared.length > 1 && shared.every(isTextColumn)) break
    }
    ordered.push(...(end > start + 1 ? shared.flatMap(inReadingOrder) : inReadingOrder(rows[start]!)))
    start = end
  }
  return ordered
}

function isTextColumn(units: readonly Unit[]): boolean {
  return units.reduce((sum, unit) => sum + unit.lineCount, 0) >= 4
}

/** Groups units that overlap in one direction. */
function separate(units: readonly Unit[], start: 'x0' | 'y0', end: 'x1' | 'y1', minimumGap: number): Unit[][] {
  const groups: Unit[][] = []
  let reached = -Infinity
  for (const unit of [...units].sort((a, b) => a[start] - b[start])) {
    if (groups.length === 0 || unit[start] >= reached + minimumGap) groups.push([unit])
    else groups.at(-1)!.push(unit)
    reached = Math.max(reached, unit[end])
  }
  return groups
}
