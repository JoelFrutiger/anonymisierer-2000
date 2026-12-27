/** The reader for Word 97-2003 of the package word-extractor, with two errors of version 1.0.4 corrected. */
// @ts-expect-error The package has no type declarations.
import BufferReader from 'word-extractor/lib/buffer-reader.js'
// @ts-expect-error The package has no type declarations.
import UntypedExtractor from 'word-extractor/lib/word-ole-extractor.js'

interface TextOptions {
  /** true replaces «typographic» quotes and dashes by ASCII characters. */
  filterUnicode: boolean
  includeFooters?: boolean
}

export interface WordText {
  getBody(options: TextOptions): string
  getHeaders(options: TextOptions): string
  getFooters(options: TextOptions): string
  getFootnotes(options: TextOptions): string
  getEndnotes(options: TextOptions): string
  getAnnotations(options: TextOptions): string
  getTextboxes(options: TextOptions): string
}

/** Text that is stored in one place of the file. Its length must not change. */
interface Piece {
  text: string
  startFilePos: number
  endFilePos: number
  /** Bytes per character. */
  bpc: number
}

interface Extractor {
  readonly _pieces: Piece[]
  extract(reader: unknown): Promise<WordText>
  writePieces(file: Buffer, table: Buffer): void
  writeCharacterProperties(file: Buffer, table: Buffer): void
}

export function readWord97(bytes: Uint8Array): Promise<WordText> {
  return new Word97Extractor().extract(new BufferReader(Buffer.from(bytes)))
}

const PAGE_SIZE = 512
/** «sprmCFRMarkDel»: the text is deleted, but the deletion is not accepted yet. */
const DELETED = 0x0800

class Word97Extractor extends (UntypedExtractor as new () => Extractor) {
  /** The original loses hyphens that do not break and writes «undefined» for optional ones. */
  override writePieces(file: Buffer, table: Buffer): void {
    super.writePieces(file, table)
    for (const piece of this._pieces) piece.text = piece.text.replaceAll('\x1e', '-').replaceAll('\x1f', '\u00AD')
  }

  /** Blanks out deleted text. The original also takes some letter spacings for a deletion and drops the text. */
  override writeCharacterProperties(file: Buffer, table: Buffer): void {
    const start = file.readUInt32LE(0x00fa)
    const pageCount = (file.readUInt32LE(0x00fe) - 4) / 8
    for (let index = 0; index < pageCount; index++) {
      const pageStart = table.readUInt32LE(start + (pageCount + 1 + index) * 4) * PAGE_SIZE
      const page = file.subarray(pageStart, pageStart + PAGE_SIZE)
      const runCount = page.readUInt8(PAGE_SIZE - 1)
      for (let run = 0; run < runCount; run++) {
        const position = page.readUInt8((runCount + 1) * 4 + run) * 2
        if (position === 0) continue
        const properties = page.subarray(position + 1, position + 1 + page.readUInt8(position))
        if (isDeleted(properties)) this.blankOut(page.readUInt32LE(run * 4), page.readUInt32LE((run + 1) * 4))
      }
    }
  }

  private blankOut(start: number, end: number): void {
    for (const piece of this._pieces) {
      const from = (Math.max(start, piece.startFilePos) - piece.startFilePos) / piece.bpc
      const to = (Math.min(end, piece.endFilePos) - piece.startFilePos) / piece.bpc
      if (from < to) piece.text = piece.text.slice(0, from) + '\0'.repeat(to - from) + piece.text.slice(to)
    }
  }
}

function isDeleted(properties: Buffer): boolean {
  let deleted = false
  for (let position = 0; position + 2 < properties.length;) {
    const code = properties.readUInt16LE(position)
    position += 2
    if (code === DELETED) deleted = (properties[position]! & 1) === 1
    position += operandLength(code, properties[position]!)
  }
  return deleted
}

/** The three highest bits tell the length; 6 means that the first byte holds it. */
function operandLength(code: number, firstByte: number): number {
  return [1, 1, 2, 4, 2, 2, 1 + firstByte, 3][code >> 13]!
}
