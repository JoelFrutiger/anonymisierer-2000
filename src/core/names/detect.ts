/** Finds mentions of persons in the blocks of one document. */
import type { Block, Gender } from '../types'
import type { Gazetteer } from './gazetteer'
import { BlockReader } from './block-reader'
import { ALSO_SURNAMES, labelOf, NOT_NAMES, TITLES, type Label } from './language'
import { fold, isParticle, splitWords, type NameField, type Word } from './words'

export interface Mention {
  /** As written; empty if not mentioned. An abbreviated first name keeps its dot: "H." */
  first: string
  last: string
  gender: Gender
  /** Reliability of `gender`. */
  genderWeight: number
  /** Strength of the evidence that this is a person: 3 certain, 1 a guess. */
  weight: number
  reason: string
}

export interface Span { start: number; end: number; score: number }

export interface DetectionBlock {
  block: Block
  words: Word[]
  /** Person names found by the language model. */
  spans: readonly Span[]
}

export class Detector {
  constructor(private readonly gazetteer: Gazetteer) {}

  /** Whether a block can contain a name at all. Saves the slow language model most of the text. */
  isWorthReading(words: readonly Word[]): boolean {
    return words.some((word) => word.text.length > 1)
  }

  /** `confirmed`: surnames that are established by other places, see `BlockReader`. */
  detect(blocks: readonly DetectionBlock[], confirmed: ReadonlySet<string> = new Set()): Mention[] {
    const mentions: Mention[] = []
    const labels = this.labelCells(blocks, mentions)
    const pending = new PendingForm()
    blocks.forEach((entry, index) => {
      if (labels.done.has(index)) return
      const reader = new BlockReader(entry, this.gazetteer, pending, index, confirmed)
      reader.read(labels.byBlock.get(index) ?? null)
      mentions.push(...reader.mentions)
    })
    return mentions
  }

  /** The file name counts as a block in which any separator is a space. */
  detectInFileName(relativePath: string): Mention[] {
    const text = relativePath.replace(/\.[^./\\]+$/, '').replace(/[_+.\-–]/g, ' ').replace(/[/\\]/g, '\n')
    const block: Block = { id: 0, kind: 'meta', text }
    const reader = new BlockReader({ block, words: splitWords(text), spans: [] }, this.gazetteer, new PendingForm(), 0, new Set(), true)
    reader.read(null)
    return reader.mentions
  }

  /**
   * Tables: a label names the cell to its right ("Name | Müller") or, in a header
   * row, the cells below it. Separate columns for surname and first name are joined.
   */
  private labelCells(blocks: readonly DetectionBlock[], mentions: Mention[]) {
    const byBlock = new Map<number, Label>()
    const done = new Set<number>()
    for (const rows of groupCells(blocks).values()) {
      let header = new Map<number, Label>()
      const order = [...rows.keys()].sort((a, b) => a - b)
      for (const row of order) {
        const cells = rows.get(row)!
        const labels = new Map<number, Label>()
        let bareName = -1
        for (const [col, indices] of cells) {
          const heading = indices.map((index) => blocks[index]!.block.text).join(' ').trim()
          const label = labelOf(heading)
          if (label) labels.set(col, { ...label })
          if (/^namen?\s*:?$/i.test(heading)) bareName = col
        }
        // Below a header with several labels, a single "Bruder" is a value.
        if (labels.size === 0 || (header.size > 1 && labels.size === 1)) {
          this.readRow(blocks, cells, header, byBlock, done, mentions)
          continue
        }
        // Next to a column "Vorname", "Name" means the surname, but "Kontaktperson" still a whole name.
        const surname = labels.get(bareName)
        if (surname && [...labels.values()].some((label) => label.field === 'first')) surname.field = 'last'
        if (row === order[0] || labels.size > 1) header = labels
        // "Name | Vorname | Beziehung" is a header, "Name | Müller | Vorname | Hans" a form.
        if ([...labels.keys()].some((col) => labels.has(col + 1))) continue
        for (const [col, label] of labels) {
          // With merged cells the value can be further to the right than the next column.
          const right = [...cells.keys()].filter((other) => other > col).sort((a, b) => a - b)[0]
          if (right === undefined || labels.has(right)) continue
          for (const index of cells.get(right)!) byBlock.set(index, label)
        }
      }
    }
    return { byBlock, done }
  }

  private readRow(
    blocks: readonly DetectionBlock[], cells: Map<number, number[]>, header: Map<number, Label>,
    byBlock: Map<number, Label>, done: Set<number>, mentions: Mention[],
  ): void {
    const fields = new Map<NameField, { index: number; text: string }>()
    for (const [col, label] of header) {
      const indices = cells.get(col) ?? []
      for (const index of indices) {
        // Below a header a value is only a name if it looks like one: use the careful mode.
        if (!byBlock.has(index)) byBlock.set(index, { field: 'full', gender: label.gender })
      }
      const [index] = indices
      if (label.field !== 'full' && !fields.has(label.field) && index !== undefined && indices.length === 1 && this.looksLikeName(blocks[index]!.words)) {
        fields.set(label.field, { index, text: blocks[index]!.block.text.trim() })
      }
    }
    const first = fields.get('first')
    const last = fields.get('last')
    if (!first || !last) return
    done.add(first.index).add(last.index)
    const gender = this.gazetteer.genderOf(splitWords(first.text)[0]?.key ?? fold(first.text))
    mentions.push({
      first: first.text, last: last.text, weight: 3, reason: 'Tabellenspalten für Vor- und Nachname', gender, genderWeight: gender === 'u' ? 0 : 2,
    })
  }

  private looksLikeName(words: readonly Word[]): boolean {
    return words.length > 0 && words.length <= 4 && words.every((word) => !NOT_NAMES.has(word.key) || isParticle(word.key) || ALSO_SURNAMES.has(word.key))
      && words.some((word) => !this.gazetteer.isWord(word.text) || this.gazetteer.lastCount(word.key) >= 5 || this.gazetteer.firstCount(word.key) >= 5)
  }
}

/** table -> row -> column -> block indices */
function groupCells(blocks: readonly DetectionBlock[]): Map<number, Map<number, Map<number, number[]>>> {
  const tables = new Map<number, Map<number, Map<number, number[]>>>()
  blocks.forEach(({ block }, index) => {
    if (!block.cell) return
    const { table, row, col } = block.cell
    if (!tables.has(table)) tables.set(table, new Map())
    const rows = tables.get(table)!
    if (!rows.has(row)) rows.set(row, new Map())
    const cells = rows.get(row)!
    if (!cells.has(col)) cells.set(col, [])
    cells.get(col)!.push(index)
  })
  return tables
}

/** Joins "Name: Müller" with a "Vorname: Hans" that follows shortly after, or the other way round. */
export class PendingForm {
  private open: { mention: Mention; block: number; isPart: boolean } | null = null

  /** Returns true if the mention was merged into the previous one. */
  offer(mention: Mention, block: number, isPart: boolean): boolean {
    const open = this.open
    this.open = { mention, block, isPart }
    if (!open || block - open.block > 4 || !(open.isPart || isPart)) return false
    if (open.mention.last && !open.mention.first && mention.first && !mention.last) open.mention.first = mention.first
    else if (open.mention.first && !open.mention.last && mention.last && !mention.first) open.mention.last = mention.last
    else return false
    if (mention.genderWeight > open.mention.genderWeight) {
      open.mention.gender = mention.gender
      open.mention.genderWeight = mention.genderWeight
    }
    this.open = null
    return true
  }
}
