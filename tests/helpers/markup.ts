import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate'
import { expect } from 'vitest'
import { applyEdits } from '../../src/core/formats/edits'
import type { Block, Edit, EditsForBlock, FormatHost, OpenDocument } from '../../src/core/types'

export const host: FormatHost = {
  htmlToPdf: () => Promise.reject(new Error('not needed for these formats')),
}

export type Files = Record<string, string | Uint8Array>

export function zip(files: Files): Uint8Array {
  const entries: Zippable = {}
  for (const [name, content] of Object.entries(files)) {
    entries[name] = [typeof content === 'string' ? strToU8(content) : content, { level: name === 'mimetype' ? 0 : 6 }]
  }
  return zipSync(entries)
}

/** Reads with fflate, so that our own ZIP writer is checked by another program. */
export function unzip(bytes: Uint8Array): Record<string, string> {
  return Object.fromEntries(Object.entries(unzipSync(bytes)).map(([name, content]) => [name, strFromU8(content, true)]))
}

export function utf8Of(bytes: Uint8Array, name: string): string {
  return strFromU8(unzipSync(bytes)[name]!)
}

export const noEdits: EditsForBlock = () => []

/** Edits that replace every occurrence of some texts. */
export function replacing(names: Record<string, string>): EditsForBlock {
  const pattern = new RegExp(Object.keys(names).map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g')
  return ({ text }) => Array.from(text.matchAll(pattern), (match) => ({
    start: match.index, end: match.index + match[0].length, text: names[match[0]]!,
  }))
}

export const textsOf = (document: OpenDocument, kind?: Block['kind']): string[] =>
  document.blocks.filter((block) => !kind || block.kind === kind).map((block) => block.text)

export function findBlock(document: OpenDocument, text: string, kind?: Block['kind']): Block {
  const block = document.blocks.find((candidate) => candidate.text === text && (!kind || candidate.kind === kind))
  if (!block) throw new Error(`No block «${text}» in ${JSON.stringify(textsOf(document))}`)
  return block
}

/** Rendering without edits changes no byte of any part, except for the listed ones. */
export async function expectIdentity(document: OpenDocument, original: Uint8Array, exceptions: readonly string[] = []): Promise<void> {
  const before = unzip(original)
  const after = unzip((await document.render(noEdits)).bytes)
  const changed = Object.keys(before).filter((name) => before[name] !== after[name])
  expect(changed.toSorted()).toEqual(exceptions.toSorted())
  expect(Object.keys(after)).toEqual(Object.keys(before).filter((name) => name in after))
}

/** Every word becomes longer or shorter, body texts also get characters with a meaning in markup. */
const changeWords: EditsForBlock = ({ text, kind }) =>
  Array.from(text.matchAll(/[\p{L}\p{M}]{3,}/gu), (match, index): Edit => ({
    start: match.index,
    end: match.index + match[0].length,
    text: index % 3 === 2 ? 'Zoë' : kind === 'body' ? `Żö${index}<&>"'😀 ${match[0]}` : `Lang${match[0]}ü`,
  }))

/** What is written is exactly what is read again. */
export async function expectRoundTrip(
  open: (bytes: Uint8Array) => Promise<OpenDocument>, original: Uint8Array, edits: EditsForBlock = changeWords,
): Promise<OpenDocument> {
  const document = await open(original)
  const { bytes } = await document.render(edits)
  const reopened = await open(bytes)
  expect(textsOf(reopened)).toEqual(document.blocks.map((block) => applyEdits(block.text, edits(block))))
  expect(reopened.blocks.map(({ kind, cell }) => ({ kind, cell }))).toEqual(document.blocks.map(({ kind, cell }) => ({ kind, cell })))
  return reopened
}
