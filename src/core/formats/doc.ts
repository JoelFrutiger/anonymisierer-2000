import { DocumentError, type Block, type FormatHost, type OpenDocument } from '../types'
import { applyEdits } from './edits'
import { decodeLettersInLinks } from './encoding'
import { readWord97, type WordText } from './word97'

/**
 * Word 97-2003. The format can only be read, the copy is a simple .docx.
 * Files with this extension often hold another format, which is then kept.
 */
export async function openDoc(bytes: Uint8Array, host: FormatHost): Promise<OpenDocument> {
  const start = Buffer.from(bytes.subarray(0, 1000)).toString('latin1')
  if (start.startsWith('PK')) return (await import('./ooxml')).openDocx(bytes, host)
  if (/^\s*\{\\rtf/.test(start)) return (await import('./rtf')).openRtf(bytes, host)
  if (/<html|<!doctype html/i.test(start)) return (await import('./html')).openHtml(bytes)
  if (!start.startsWith('\xd0\xcf\x11\xe0')) throw new DocumentError('Die Datei ist kein Word-Dokument.')

  const word = await readWordText(bytes)
  const parts = [
    { title: null, text: word.getBody({ filterUnicode: false }) },
    { title: 'Kopfzeilen', text: word.getHeaders({ filterUnicode: false, includeFooters: false }) },
    { title: 'Fusszeilen', text: word.getFooters({ filterUnicode: false }) },
    { title: 'Fussnoten', text: word.getFootnotes({ filterUnicode: false }) },
    { title: 'Endnoten', text: word.getEndnotes({ filterUnicode: false }) },
    { title: 'Kommentare', text: word.getAnnotations({ filterUnicode: false }) },
    { title: 'Textfelder', text: word.getTextboxes({ filterUnicode: false }) },
  ]

  const blocks: Block[] = []
  /** Fixed text and blocks in turn. */
  const paragraphs: (string | Block)[][] = []
  const newBlock = (content: Omit<Block, 'id' | 'kind'>): Block => {
    const block: Block = { id: blocks.length, kind: 'body', ...content }
    blocks.push(block)
    return block
  }
  let table = -1
  let row = 0
  for (const { title, text } of parts) {
    if (text.trim() === '') continue
    if (title !== null) paragraphs.push([], [title])
    let isInTable = false
    for (const line of decodeLettersInLinks(text).replace(/\n+$/, '').split('\n')) {
      // The reader ends every cell of a table with a tab.
      const isRow = line.endsWith('\t')
      if (isRow) {
        if (isInTable) row++
        else [table, row] = [table + 1, 0]
        paragraphs.push(line.slice(0, -1).split('\t').flatMap((cell, col) => [
          col > 0 ? '\t' : '',
          cell.trim() === '' ? cell : newBlock({ text: cell, cell: { table, row, col } }),
        ]))
      } else if (line.trim() !== '') paragraphs.push([newBlock({ text: line })])
      else if (title === null) paragraphs.push([])
      isInTable = isRow
    }
  }

  return {
    blocks,
    warnings: [
      'Altes Word-Format (.doc): Die Kopie wird als .docx gespeichert. Sie enthält den ganzen Text, aber nur eine vereinfachte Formatierung und keine Bilder.',
    ],
    async render(edits) {
      const { createDocx } = await import('./ooxml')
      const changed = (piece: string | Block) => (typeof piece === 'string' ? piece : applyEdits(piece.text, edits(piece)))
      return { bytes: createDocx(paragraphs.map((pieces) => pieces.map(changed).join(''))), extension: '.docx' }
    },
  }
}

async function readWordText(bytes: Uint8Array): Promise<WordText> {
  const { isEncrypted, isTooOld } = readHeader(Buffer.from(bytes))
  if (isEncrypted) throw new DocumentError('Das Word-Dokument ist mit einem Passwort geschützt. Bitte zuerst ohne Passwort speichern.')
  if (isTooOld) throw new DocumentError('Das Word-Dokument ist zu alt (vor Word 97). Bitte mit Word öffnen und als .docx speichern.')
  try {
    return await readWord97(bytes)
  } catch {
    throw new DocumentError('Das Word-Dokument ist beschädigt und kann nicht gelesen werden.')
  }
}

/** Finds the header of the text stream, which always begins at a sector boundary. */
function readHeader(file: Buffer): { isEncrypted: boolean; isTooOld: boolean } {
  for (let offset = 512; offset + 12 <= file.length; offset += 512) {
    const magic = file.readUInt16LE(offset)
    const version = file.readUInt16LE(offset + 2)
    if (magic === 0xa5ec && version >= 0xc0 && version <= 0x120) {
      return { isEncrypted: (file.readUInt16LE(offset + 10) & 0x0100) !== 0, isTooOld: false }
    }
    if ((magic === 0xa5dc || magic === 0xa5db || magic === 0xa5ec) && version >= 0x20 && version < 0xc0) {
      return { isEncrypted: false, isTooOld: true }
    }
  }
  return { isEncrypted: false, isTooOld: false }
}
