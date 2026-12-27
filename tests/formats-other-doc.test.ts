import { readFileSync } from 'node:fs'
import { unzipSync, strFromU8 } from 'fflate'
import { describe, expect, it } from 'vitest'
import { openDoc } from '../src/core/formats/doc'
import { DocumentError } from '../src/core/types'
import { hostWithoutPdf as host, latin1, noEdits, replaceWords, textsOf } from './helpers/other-formats'

/** Written by Word 16 in the format «Word 97-2003». */
const fixture = () => new Uint8Array(readFileSync(new URL('./fixtures/doc/bericht.doc', import.meta.url)))

/** Overwrites a part of the fixture that occurs exactly once. */
function patched(from: string, to: string, encoding: 'utf16le' | 'hex'): Uint8Array {
  const file = Buffer.from(fixture())
  const at = file.indexOf(from, 0, encoding)
  expect(at).toBeGreaterThan(0)
  expect(file.lastIndexOf(from, file.length, encoding)).toBe(at)
  file.write(to, at, encoding)
  return new Uint8Array(file)
}

/** The header of the document stream is in the first sector of this file. */
const HEADER = 512

function visibleText(docx: Uint8Array): string {
  const xml = strFromU8(unzipSync(docx)['word/document.xml']!)
  return xml.replace(/<\/w:p>/g, '\n').replace(/<w:tab\/>/g, '\t').replace(/<[^>]+>/g, '')
}

describe('Word 97-2003', () => {
  it('lists the text of all parts and the cells of tables', async () => {
    const document = await openDoc(fixture(), host)
    expect(document.blocks.map((block, index) => block.id === index).every(Boolean)).toBe(true)
    const texts = textsOf(document)
    expect(texts.slice(0, 2)).toEqual([
      'Psychologischer Bericht über Jürg Müller',
      'Patient: Jürg Müller, geb. 12.03.1980, wohnhaft in 8000 Zürich',
    ])
    expect(texts).toContain('Vertraulich – Jürg Müller')
    expect(texts).toContain('Praxis Ruth Zbinden, Bern')
    expect(texts).toContain(' Auskunft von Rosa Brändli.')
    expect(texts).toContain('Bitte bei Käthi Özdemir nachfragen.')
    expect(texts).toContain('Textfeld: Rosa Brändli')
    expect(texts.join()).toContain('«gerne»')
    expect(document.blocks.filter((block) => block.cell).map(({ text, cell }) => [cell!.table, cell!.row, cell!.col, text])).toEqual([
      [0, 0, 0, 'Name'], [0, 0, 1, 'Vorname'], [0, 0, 2, 'Beziehung'],
      [0, 1, 0, 'Müller'], [0, 1, 1, 'Elisabeth'], [0, 1, 2, 'Mutter, wohnt in einem Haus in Bern und kommt oft zu Besuch'],
      [0, 2, 0, 'Brändli'], [0, 2, 1, 'Rosa'], [0, 2, 2, 'Partnerin'],
    ])
  })

  it('writes the edited text as .docx', async () => {
    const document = await openDoc(fixture(), host)
    expect(document.warnings).toEqual([expect.stringContaining('.docx')])
    const { bytes, extension } = await document.render(replaceWords({ Müller: 'Bähler', Jürg: 'Peter' }))
    expect(extension).toBe('.docx')
    const text = visibleText(bytes)
    expect(text).toContain('Psychologischer Bericht über Peter Bähler\n')
    expect(text).toContain('Bähler\tElisabeth\tMutter')
    expect(text).toContain('Vertraulich – Peter Bähler')
    expect(text).not.toMatch(/Müller|Jürg/)
  })

  it('reads optional hyphens and hyphens that do not break', async () => {
    const optional = await openDoc(patched('Müller-Brändli', 'Müller\x1fBrändli', 'utf16le'), host)
    expect(textsOf(optional).join()).toContain('Elisabeth Müller\u00ADBrändli')
    const { bytes } = await optional.render(noEdits)
    expect(strFromU8(unzipSync(bytes)['word/document.xml']!)).toContain('Müller</w:t><w:softHyphen/><w:t xml:space="preserve">Brändli')
    const unbreakable = await openDoc(patched('Hans-Peter', 'Hans\x1ePeter', 'utf16le'), host)
    expect(textsOf(unbreakable).join()).toContain('Hans-Peter')
  })

  it('leaves out deleted text, but no text with letter-spacing', async () => {
    const withoutChanges = textsOf(await openDoc(fixture(), host))
    // The character properties of «Patient: »: bold and two fonts.
    const [bold, fonts] = ['350881', '4f4a0300514a0300']
    const spacing = '40880f00'
    expect(textsOf(await openDoc(patched(bold + fonts, bold + spacing + fonts.slice(8), 'hex'), host))).toEqual(withoutChanges)
    const deletion = '000801'
    const deleted = textsOf(await openDoc(patched(bold + fonts, bold + deletion + bold + '0000', 'hex'), host))
    expect(deleted).toEqual(withoutChanges.map((text) => text.replace('Patient: ', '')))
  })

  it('rejects encrypted, old, damaged and other files with a reason', async () => {
    const encrypted = fixture()
    encrypted[HEADER + 11]! |= 0x01
    await expect(openDoc(encrypted, host)).rejects.toThrow(/Passwort/)

    const word95 = fixture()
    word95.set([0xdc, 0xa5, 0x65, 0x00], HEADER)
    await expect(openDoc(word95, host)).rejects.toThrow(/Word 97/)

    await expect(openDoc(fixture().slice(0, 4000), host)).rejects.toThrow(/beschädigt/)
    await expect(openDoc(latin1('Hallo'), host)).rejects.toThrow(DocumentError)
  })

  it('reads an RTF file with the extension .doc', async () => {
    const document = await openDoc(latin1('{\\rtf1\\ansi Hans}'), host)
    expect(textsOf(document)).toEqual(['Hans'])
    expect((await document.render(noEdits)).extension).toBe('.rtf')
  })
})
