import type { Edit, EditsForBlock, FormatHost, OpenDocument } from '../../src/core/types'

export const noEdits: EditsForBlock = () => []

export const hostWithoutPdf: FormatHost = {
  htmlToPdf: () => Promise.reject(new Error('This format does not print')),
}

/** Edits that replace every occurrence of the given words in every block. */
export function replaceWords(replacements: Record<string, string>): EditsForBlock {
  return (block) => {
    const edits: Edit[] = []
    for (const [word, text] of Object.entries(replacements)) {
      for (let start = block.text.indexOf(word); start !== -1; start = block.text.indexOf(word, start + word.length)) {
        edits.push({ start, end: start + word.length, text })
      }
    }
    return edits.sort((a, b) => a.start - b.start)
  }
}

export function textsOf(document: OpenDocument): string[] {
  return document.blocks.map((block) => block.text)
}

export function latin1(text: string): Uint8Array {
  return Uint8Array.from(Buffer.from(text, 'latin1'))
}

export function utf8(text: string): Uint8Array {
  return Uint8Array.from(Buffer.from(text, 'utf8'))
}
