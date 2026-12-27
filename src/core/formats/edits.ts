import type { Edit } from '../types'

/** Applies sorted, non-overlapping edits to a string. */
export function applyEdits(text: string, edits: readonly Edit[]): string {
  if (edits.length === 0) return text
  let result = ''
  let position = 0
  for (const edit of edits) {
    if (edit.start < position || edit.end < edit.start || edit.end > text.length) {
      throw new RangeError('Edits must be sorted, inside the text and must not overlap')
    }
    result += text.slice(position, edit.start) + edit.text
    position = edit.end
  }
  return result + text.slice(position)
}

/**
 * Distributes edits of a joined text over the pieces it was joined from.
 * The replacement goes into the first piece it touches, so it takes over that
 * piece's formatting; the rest of the replaced range is removed from the
 * following pieces. Pieces with `fixed: true` are virtual (a tab, a line break
 * element) and never change.
 */
export function applyEditsToPieces(
  pieces: readonly { text: string; fixed?: boolean }[],
  edits: readonly Edit[],
): string[] {
  const result = pieces.map((piece) => piece.text)
  if (edits.length === 0) return result
  let offset = 0
  let first = 0
  pieces.forEach((piece, index) => {
    const start = offset
    const end = offset + piece.text.length
    offset = end
    while (first < edits.length && edits[first]!.end <= start) first++
    if (piece.fixed || piece.text.length === 0) return
    const local: Edit[] = []
    for (let i = first; i < edits.length && edits[i]!.start < end; i++) {
      const edit = edits[i]!
      const owner = ownerOf(pieces, edit)
      local.push({
        start: Math.max(edit.start, start) - start,
        end: Math.min(edit.end, end) - start,
        text: owner === index ? edit.text : '',
      })
    }
    result[index] = applyEdits(piece.text, local)
  })
  return result
}

/** Index of the first changeable piece that an edit touches. */
function ownerOf(pieces: readonly { text: string; fixed?: boolean }[], edit: Edit): number {
  let offset = 0
  for (let i = 0; i < pieces.length; i++) {
    const end = offset + pieces[i]!.text.length
    if (!pieces[i]!.fixed && edit.start < end && edit.end > offset) return i
    offset = end
  }
  return -1
}
