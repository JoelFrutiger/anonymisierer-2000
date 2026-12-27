import iconv from 'iconv-lite'
import { describe, expect, it } from 'vitest'
import { decodeText } from '../src/core/formats/encoding'
import { openDelimited, openJson, openPlainText } from '../src/core/formats/text'
import { hostWithoutPdf as host, noEdits, replaceWords, textsOf, utf8 } from './helpers/other-formats'

const TEXT = 'Anamnese für Jürg Müller\r\n\r\nHerr Müller wohnt mit Käthi\r\nÖzdemir in Zürich – «gut».\r\n'

function encoded(text: string, encoding: string, addBOM = false): Uint8Array {
  return Uint8Array.from(iconv.encode(text, encoding, { addBOM }))
}

describe('encodings', () => {
  const variants: [string, Uint8Array, string][] = [
    ['UTF-8', encoded(TEXT, 'utf8'), 'utf-8'],
    ['UTF-8 with BOM', encoded(TEXT, 'utf8', true), 'utf-8'],
    ['UTF-16LE with BOM', encoded(TEXT, 'utf-16le', true), 'utf-16le'],
    ['UTF-16BE with BOM', encoded(TEXT, 'utf-16be', true), 'utf-16be'],
    ['UTF-16LE without BOM', encoded(TEXT, 'utf-16le'), 'utf-16le'],
    ['windows-1252', encoded(TEXT, 'windows-1252'), 'windows-1252'],
    ['Mac Roman', encoded(TEXT, 'macintosh'), 'macintosh'],
  ]
  it.each(variants)('%s: detected, unchanged without edits, kept after edits', async (_name, bytes, encoding) => {
    expect(decodeText(bytes)).toMatchObject({ text: TEXT, encoding })
    const document = await openPlainText(bytes, host)
    expect(textsOf(document)).toEqual(['Anamnese für Jürg Müller', 'Herr Müller wohnt mit Käthi\nÖzdemir in Zürich – «gut».'])
    expect((await document.render(noEdits)).bytes).toEqual(bytes)

    const { bytes: changed } = await document.render(replaceWords({ Müller: 'Bühler', 'Käthi\nÖzdemir': 'Änni\nWyss' }))
    expect(decodeText(changed)).toEqual({
      ...decodeText(bytes),
      text: TEXT.replaceAll('Müller', 'Bühler').replace('Käthi\r\nÖzdemir', 'Änni\r\nWyss'),
    })
  })

  it('recognises old Mac files by single umlauts and by punctuation', () => {
    for (const text of ['Frau Müller', 'Zürich', '„Ja“, sagte er', 'M. Günthör – Bern', 'Élodie Genève']) {
      expect(decodeText(encoded(text, 'macintosh'))).toMatchObject({ text, encoding: 'macintosh' })
      expect(decodeText(encoded(text, 'windows-1252'))).toMatchObject({ text, encoding: 'windows-1252' })
    }
    const slavic = 'Goran Šimić, Željko Šarić'.replaceAll('ć', 'c')
    expect(decodeText(encoded(slavic, 'windows-1252'))).toMatchObject({ text: slavic, encoding: 'windows-1252' })
  })

  it('keeps bytes that windows-1252 does not define', async () => {
    const bytes = Uint8Array.from([0x4d, 0xfc, 0x6c, 0x6c, 0x65, 0x72, 0x20, 0x81, 0x8d, 0x90, 0x20, 0x5a])
    const { bytes: changed } = await (await openPlainText(bytes, host)).render(replaceWords({ Müller: 'Kunz' }))
    expect(changed).toEqual(Uint8Array.from([0x4b, 0x75, 0x6e, 0x7a, 0x20, 0x81, 0x8d, 0x90, 0x20, 0x5a]).slice())
  })

  it('switches to UTF-8 if the replacement needs it', async () => {
    const document = await openPlainText(encoded('Herr Müller, Käthi', 'windows-1252'), host)
    const { bytes } = await document.render(replaceWords({ Müller: 'Šimić' }))
    expect(decodeText(bytes)).toEqual({ text: 'Herr Šimić, Käthi', encoding: 'utf-8', bom: true })
  })

  it('reads a UTF-8 file with one broken byte as UTF-8', async () => {
    const bytes = Uint8Array.from([...utf8('Jürg Müller, Zürich '), 0xe4, ...utf8('rger')])
    const document = await openPlainText(bytes, host)
    expect(textsOf(document)).toEqual(['Jürg Müller, Zürich ärger'])
    expect((await document.render(noEdits)).bytes).toEqual(bytes)
    expect(decodeText((await document.render(replaceWords({ Jürg: 'Urs' }))).bytes).text).toBe('Urs Müller, Zürich ärger')
  })

  it('handles empty files', async () => {
    for (const open of [openPlainText, openDelimited, openJson]) {
      const document = await open(new Uint8Array(), host)
      expect(document.blocks).toEqual([])
      expect((await document.render(noEdits)).bytes).toEqual(new Uint8Array())
    }
  })
})

describe('plain text', () => {
  it('splits at blank lines and keeps every other character', async () => {
    const text = '  Hans\n\t \nPeter\rAnna\r\n\n\nEnde'
    const document = await openPlainText(utf8(text), host)
    expect(textsOf(document)).toEqual(['  Hans', 'Peter\nAnna', 'Ende'])
    const { bytes } = await document.render(replaceWords({ Anna: 'Eva', Hans: 'Urs' }))
    expect(Buffer.from(bytes).toString()).toBe('  Urs\n\t \nPeter\rEva\r\n\n\nEnde')
  })

  it('reads umlauts that consist of two characters', async () => {
    const text = 'Jürg Müller, Zürich'.normalize('NFD')
    const document = await openPlainText(utf8(text), host)
    expect(textsOf(document)).toEqual(['Jürg Müller, Zürich'])
    expect((await document.render(noEdits)).bytes).toEqual(utf8(text))
    const { bytes } = await document.render(replaceWords({ Müller: 'Kunz' }))
    expect(Buffer.from(bytes).toString()).toBe('Jürg Kunz, Zürich'.normalize('NFD'))
    const json = await openJson(utf8(JSON.stringify([text])), host)
    expect(textsOf(json)).toEqual(['Jürg Müller, Zürich'])
  })

  it.each([
    ['text', openPlainText, 'Ablage: LINK (50%)', 'Ablage: LINK (50%)'],
    ['CSV', openDelimited, 'Ablage;Quote\n"LINK, ""gut""";50%\n', 'LINK, "gut"'],
    ['JSON', openJson, '["LINK\\n50%"]', 'LINK\n50%'],
  ])('finds names in links: %s', async (_name, open, content, text) => {
    const written = 'https://praxis.ch/Patienten/M%C3%BCller%20Hans.docx'
    const source = content.replace('LINK', written)
    const document = await open(utf8(source), host)
    expect(textsOf(document)).toContain(text.replace('LINK', 'https://praxis.ch/Patienten/Müller Hans.docx'))
    expect((await document.render(noEdits)).bytes).toEqual(utf8(source))
    const { bytes } = await document.render(replaceWords({ Müller: 'Gschwind', Hans: 'Igor' }))
    expect(Buffer.from(bytes).toString()).toBe(source.replace('M%C3%BCller%20Hans', 'Gschwind%20Igor'))
  })

  it('splits long paragraphs at line ends, preferably after a sentence', async () => {
    const lines = Array.from({ length: 400 }, (_, i) => (i % 10 === 9 ? `Ende von Satz ${i}.` : `Zeile ${i} mit etwas Text über Hans`))
    const document = await openPlainText(utf8(lines.join('\n')), host)
    expect(document.blocks.length).toBeGreaterThan(2)
    for (const block of document.blocks) expect(block.text.length).toBeLessThanOrEqual(5000)
    for (const block of document.blocks.slice(0, -1)) expect(block.text).toMatch(/\.$/)
    expect(textsOf(document).join('\n')).toBe(lines.join('\n'))
  })
})

describe('CSV', () => {
  const csv = 'Name;Bemerkung;Ort\r\n"Müller; Hans";"sagt ""Hallo""\r\nund geht";Zürich\r\nMeier Eva;;"Bern"\r\n'

  it('lists cells and changes only what is edited', async () => {
    const document = await openDelimited(utf8(csv), host)
    expect(document.blocks.map(({ text, cell }) => [cell!.row, cell!.col, text])).toEqual([
      [0, 0, 'Name'], [0, 1, 'Bemerkung'], [0, 2, 'Ort'],
      [1, 0, 'Müller; Hans'], [1, 1, 'sagt "Hallo"\nund geht'], [1, 2, 'Zürich'],
      [2, 0, 'Meier Eva'], [2, 2, 'Bern'],
    ])
    expect((await document.render(noEdits)).bytes).toEqual(utf8(csv))
    const { bytes } = await document.render(replaceWords({ Müller: 'Keller', 'und geht': 'und "bleibt"', 'Meier Eva': 'Kunz; Ida' }))
    expect(Buffer.from(bytes).toString()).toBe(
      'Name;Bemerkung;Ort\r\n"Keller; Hans";"sagt ""Hallo""\r\nund ""bleibt""";Zürich\r\n"Kunz; Ida";;"Bern"\r\n',
    )
  })

  it.each([
    ['tab', 'Name\tOrt\nHans, Dr.\tBern\nEva\tThun\n', 'Hans, Dr.'],
    ['comma', 'Name,Ort\nHans,Bern\nEva,Thun\n', 'Hans'],
    ['pipe', 'Name|Ort\nHans, Dr.|Bern\nEva, Dr.|Thun\n', 'Hans, Dr.'],
    ['semicolon with a comma in every row', 'Name, Vorname;Ort\nMuster, Hans;Bern\nMeier, Eva;Thun\n', 'Muster, Hans'],
    ['a single column', 'Name\nHans\nEva\n', 'Hans'],
    ['declared for Excel', 'sep=|\nName|Ort\nHans|Bern;Thun\n', 'Hans'],
  ])('detects the delimiter: %s', async (_name, text, cell) => {
    const document = await openDelimited(utf8(text), host)
    expect(textsOf(document)).toContain(cell)
    expect((await document.render(noEdits)).bytes).toEqual(utf8(text))
  })

  it('takes broken quotes literally', async () => {
    const text = 'a;b\n5" Rohr;"Hans" Muster\n"offen;Eva\nUrs;x\n'
    const document = await openDelimited(utf8(text), host)
    expect(textsOf(document)).toEqual(['a', 'b', '5" Rohr', '"Hans" Muster', '"offen', 'Eva', 'Urs', 'x'])
    expect((await document.render(noEdits)).bytes).toEqual(utf8(text))
  })
})

describe('JSON', () => {
  it('decodes escapes and writes them back', async () => {
    const text = '{ "name" : "J\\u00fcrg M\\u00fcller",\n "notiz":"Zeile 1\\nHerr \\"M\\u00fcller\\"\\\\", "n": [1, "", "x\\/y"] }'
    const document = await openJson(utf8(text), host)
    expect(document.blocks.map(({ kind, text: value }) => [kind, value])).toEqual([
      ['meta', 'name'], ['body', 'Jürg Müller'], ['meta', 'notiz'], ['body', 'Zeile 1\nHerr "Müller"\\'], ['meta', 'n'], ['body', 'x/y'],
    ])
    expect((await document.render(noEdits)).bytes).toEqual(utf8(text))
    const { bytes } = await document.render(replaceWords({ Müller: 'Bähler "B"' }))
    const expected = text.replaceAll('M\\u00fcller', 'B\\u00e4hler \\"B\\"')
    expect(Buffer.from(bytes).toString()).toBe(expected)
  })

  it('writes umlauts directly if the file does', async () => {
    const document = await openJson(utf8('["Müller 😀"]'), host)
    const { bytes } = await document.render(replaceWords({ Müller: 'Bähler' }))
    expect(Buffer.from(bytes).toString()).toBe('["Bähler 😀"]')
  })

  it('reads JSON Lines and falls back to text for everything else', async () => {
    const lines = await openJson(utf8('{"a":"Hans"}\n{"a":"Eva"}\n'), host)
    expect(textsOf(lines)).toEqual(['a', 'Hans', 'a', 'Eva'])
    expect(lines.warnings).toEqual([])
    const invalid = await openJson(utf8('{ name: Hans }'), host)
    expect(textsOf(invalid)).toEqual(['{ name: Hans }'])
    expect(invalid.warnings).toHaveLength(1)
  })
})
