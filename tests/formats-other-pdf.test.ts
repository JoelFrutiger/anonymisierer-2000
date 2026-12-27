import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openPdf } from '../src/core/formats/pdf'
import { DocumentError, type FormatHost, type OpenDocument } from '../src/core/types'
import { noEdits, replaceWords, textsOf } from './helpers/other-formats'
import { createPdf, line } from './helpers/other-pdf'

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/pdf/${name}.pdf`, import.meta.url)))

/** Keeps the page instead of printing it. */
class TestHost implements FormatHost {
  html = ''
  page = { widthPt: 0, heightPt: 0 }

  htmlToPdf(html: string, page: { widthPt: number; heightPt: number }): Promise<Uint8Array> {
    this.html = html
    this.page = page
    return Promise.resolve(new Uint8Array())
  }
}

interface PrintedText {
  text: string
  x: number
  y: number
  width: number
}

function printedTexts(html: string): PrintedText[] {
  return [...html.matchAll(/<text x="([-\d.]+)" y="([-\d.]+)" textLength="([-\d.]+)"[^>]*>([^<]*)<\/text>/g)].map((match) => ({
    x: Number(match[1]), y: Number(match[2]), width: Number(match[3]), text: match[4]!,
  }))
}

async function printed(document: OpenDocument, host: TestHost, replacements: Record<string, string> = {}): Promise<PrintedText[]> {
  await document.render(replaceWords(replacements))
  return printedTexts(host.html)
}

const cellsOf = (document: OpenDocument, table: number) => document.blocks
  .filter((block) => block.cell?.table === table)
  .map(({ text, cell }) => [cell!.row, cell!.col, text])

afterEach(() => void vi.restoreAllMocks())

describe('PDF text', () => {
  it('reads a report: header, letter, headings, paragraphs, footer', async () => {
    const texts = textsOf(await openPdf(fixture('bericht'), new TestHost()))
    expect(texts.slice(0, 6)).toEqual([
      'Praxis Dr. phil. Ruth Zbinden',
      'Patient: Oberholzer Hans-Peter',
      'Frau\nDr. med. Käthi Özdemir\n8400 Winterthur',
      'Bern, 14. April 2024',
      'Bericht über Hans-Peter Oberholzer',
      'Anamnese',
    ])
    expect(texts[7]).toMatch(/^Herr Hans-Peter Oberholzer wurde von Dr\. med\. .*\n.*\n.*\n.*\n.*\nNoémie und Zoë wohnen bei der Mutter\.$/)
    expect(texts[8]).toBe('Vertraulich – Seite 1 von 2')
  })

  it('keeps widely spaced lines together', async () => {
    const texts = textsOf(await openPdf(fixture('bericht'), new TestHost()))
    expect(texts.at(-2)).toMatch(/^Herr Hans-Peter .*\nzugewiesen\. .*\nWinterthur\. .* Mutter\.$/)
  })

  it('reads columns one after the other', async () => {
    const document = await openPdf(fixture('spalten'), new TestHost())
    expect(textsOf(document).map((text) => text.slice(0, 11))).toEqual([
      'Familienges', 'Abschnitt 1', 'Abschnitt 2', 'Abschnitt 3', 'Abschnitt 4', 'Abschnitt 5', 'Abschnitt 6',
    ])
    for (const text of textsOf(document).slice(1)) expect(text).toMatch(/seiner Ehefrau\nRosmarie Oberholzer-Wettstein allein in\nWinterthur\./)
  })

  it('finds rows and columns of forms and tables, with and without lines', async () => {
    const document = await openPdf(fixture('formular'), new TestHost())
    expect(cellsOf(document, 0)).toEqual([
      [0, 0, 'Name:'], [0, 1, 'Oberholzer'], [1, 0, 'Vorname:'], [1, 1, 'Hans-Peter'], [2, 0, 'Adresse:'], [2, 1, 'Lindenweg 3, 8400\nWinterthur'],
    ])
    expect(cellsOf(document, 1).slice(0, 8)).toEqual([
      [0, 0, 'Name'], [0, 1, 'Vorname'], [0, 2, 'Geburtsdatum'], [0, 3, 'Wohnort'],
      [1, 0, 'Oberholzer'], [1, 1, 'Hans-Peter'], [1, 2, '12.03.1979'], [1, 3, 'Winterthur'],
    ])
    // The cells of a row are centred: their lines are at different heights.
    expect(cellsOf(document, 2).slice(3)).toEqual([
      [1, 0, '02.02.2024'], [1, 1, 'Zbinden Ruth'],
      [1, 2, 'Erstgespräch mit Herrn Oberholzer. Er berichtet\nüber den Konflikt mit Rosmarie Wettstein und die\nSorge um die Tochter Noémie Oberholzer.'],
      [2, 0, '09.02.2024'], [2, 1, 'Sekretariat, Frau Anna Bieri-\nHofmann'], [2, 2, 'Termin verschoben.'],
    ])
    expect(cellsOf(document, 3)).toHaveLength(12)
  })

  it('separates words, footnote numbers and columns made of spaces', async () => {
    const content = line('Fussnote bei Müller', 50, 700, 12) + line('2', 156, 705, 7) + line('und Meier', 163, 700, 12)
      + line('Fett', 50, 650, 12) + line('Fett', 50.3, 650, 12)
      + line('Name:        Müller      Hans', 50, 600)
    const document = await openPdf(createPdf([{ content }]), new TestHost())
    expect(textsOf(document)).toEqual(['Fussnote bei Müller 2 und Meier', 'Fett', 'Name:', 'Müller', 'Hans'])
  })

  it('removes accents that the file declares as spaces, and gaps between letters', async () => {
    // Word writes «ä» in some fonts as a letter and dots without width.
    const widths = Array.from({ length: 255 }, (_, index) => (index === 0 ? 0 : 500)).join(' ')
    const font = `/Subtype /Type1 /BaseFont /Helvetica /FirstChar 1 /LastChar 255 /Widths [${widths}] /Encoding << /BaseEncoding /WinAnsiEncoding /Differences [1 /space] >>`
    const content = 'BT /F4 10 Tf 50 700 Td [(Frau Br\xe4) 97 (\x01) -97 (ndli)] TJ ET\n' + 'BT /F1 14 Tf 5 Tc 50 600 Td (Herr M\xfcller) Tj ET\n'
    const document = await openPdf(createPdf([{ content }], { font }), new TestHost())
    expect(textsOf(document)).toEqual(['Frau Brändli', 'Herr Müller'])
  })

  it.each([0.08, 0.15, 0.25, 0.5, 0.8])('finds the words of text with a letter-spacing of %d em', async (spacing) => {
    const spaced = (x: number, y: number, ...operators: string[]) => (
      `q BT /F1 12 Tf ${12 * spacing} Tc ${x} ${y} Td ${operators.join(' ')} ET Q\n`
    )
    const content = spaced(50, 700, ...Array.from('DR. ANNA KELLER', (letter) => `(${letter}) Tj`))
      // The words have a place of their own instead of a space.
      + spaced(50, 650, '(ANNA) Tj', `${33.3 + 3.3 + 4 * 12 * spacing} 0 Td`, '(KELLER) Tj')
      + spaced(50, 600, '(Tel. 044 123, Eva) Tj')
      + line('Patient: ', 50, 550, 12) + spaced(98, 550, '(EVA OTT) Tj')
      // The way of the Mac: distances instead of a spacing, and the size in the matrix.
      + `q 2 0 0 2 0 0 cm BT /F1 1 Tf 6 0 0 6 25 250 Tm [${Array.from('HANS MEIER', (letter) => (
        letter === ' ' ? -278 - 1000 * spacing : `(${letter}) ${-1000 * spacing}`
      )).join(' ')}] TJ ET Q\n`
    const document = await openPdf(createPdf([{ content }]), new TestHost())
    expect(textsOf(document)).toEqual(['DR. ANNA KELLER', 'ANNA KELLER', 'Tel. 044 123, Eva', 'Patient: EVA OTT', 'HANS MEIER'])
  })

  it('finds names in links', async () => {
    const document = await openPdf(createPdf([{ content: line('Ablage: https://praxis.ch/M%C3%BCller%20Hans.docx (50%)', 50, 700) }]), new TestHost())
    expect(textsOf(document)).toEqual(['Ablage: https://praxis.ch/Müller%20Hans.docx (50%)'])
  })

  it('leaves digits and letters in columns apart', async () => {
    const columns = (...texts: string[]) => texts.map((text, index) => line(text, 50 + 10 * index, 700)).join('')
    const document = await openPdf(createPdf([{ content: columns('1', '2', '3', '4', '5') }]), new TestHost())
    expect(textsOf(document)).toEqual(['1 2 3 4 5'])
  })

  it('keeps the hyphen of a divided word that the file declares as optional', async () => {
    const widths = Array.from({ length: 255 }, () => 500).join(' ')
    const font = `/Subtype /Type1 /BaseFont /Helvetica /FirstChar 1 /LastChar 255 /Widths [${widths}] /Encoding << /BaseEncoding /WinAnsiEncoding /Differences [1 /softhyphen] >>`
    const content = line('Gespräch mit Hans Ober\x01', 50, 700, 10, 'F4') + line('holzer am Montag', 50, 688, 10, 'F4')
    const document = await openPdf(createPdf([{ content }], { font }), new TestHost())
    expect(textsOf(document)).toEqual(['Gespräch mit Hans Ober-\nholzer am Montag'])
  })

  it('reads form fields and text boxes at their place and lists comments', async () => {
    const field = (rect: string, content: string) => `/Subtype /Widget /F 4 /Rect [${rect}] /DA (/Helv 10 Tf 0 g) ${content}`
    const host = new TestHost()
    const document = await openPdf(createPdf([{
      content: line('Name:', 50, 740) + line('Raucher:', 50, 700) + line('Zivilstand:', 50, 680) + line('Bemerkung:', 50, 650),
      annotations: [
        field('130 735 280 752', '/FT /Tx /T (n) /V (M\xfcller)'),
        field('130 698 140 708', '/FT /Btn /T (r) /V /Ja /AS /Ja /AP << /N << /Ja 3 0 R /Off 3 0 R >> >>'),
        field('130 676 280 692', '/FT /Ch /Ff 131072 /T (z) /V (g) /Opt [[(l) (ledig)] [(g) (getrennt)]]'),
        field('130 600 330 662', '/FT /Tx /Ff 4096 /T (b) /V (Herr M\xfcller wohnt mit seiner Schwester Rosa Br\xe4ndli in Bern.)'),
        '/Subtype /FreeText /F 4 /Rect [300 500 540 540] /Contents (Rosa Br\xe4ndli anrufen) /DA (/Helv 11 Tf 0 g)',
        '/Subtype /Text /F 4 /Rect [20 700 40 720] /Contents (R\xfcckfrage bei Frau Br\xe4ndli) /T (Ruth Zbinden)',
      ],
    }]), host)
    expect(textsOf(document)).toEqual([
      'Name:', 'Müller', 'Raucher:', '☒', 'Zivilstand:', 'getrennt', 'Bemerkung:',
      'Herr Müller wohnt mit seiner Schwester\nRosa Brändli in Bern.', 'Rosa Brändli anrufen', 'Seite 1: Rückfrage bei Frau Brändli',
    ])
    const texts = await printed(document, host, { Brändli: 'Ott' })
    expect(texts.find(({ text }) => text === 'Müller')).toMatchObject({ x: 132 })
    expect(host.html).toContain('<p>Seite 1: Rückfrage bei Frau Ott</p>')
    expect(host.html).not.toMatch(/Brändli|Zbinden/)
  })
})

describe('PDF copy', () => {
  it('puts every text where it was', async () => {
    const host = new TestHost()
    const document = await openPdf(createPdf([{ content: line('Müller <Hans> & Co.', 50, 700, 12, 'F2') + line('Bern', 300, 650, 9, 'F3') }]), host)
    const { extension } = await document.render(noEdits)
    expect(extension).toBe('.pdf')
    expect(host.page).toEqual({ widthPt: 595, heightPt: 842 })
    expect(host.html).toContain('>Müller &lt;Hans&gt; &amp; Co.</text>')
    expect(printedTexts(host.html).map(({ x, y }) => [x, y])).toEqual([[50, 142], [300, 192]])
    expect(host.html).toMatch(/font-family="Arial[^>]*font-size="12" font-weight="bold"/)
    expect(host.html).toMatch(/font-family="'Times New Roman'[^>]*font-size="9"/)
  })

  it('does not take wide spaces of justified text for columns', async () => {
    const words = (y: number, ...placed: [string, number][]) => placed.map(([word, x]) => line(word, x, y)).join('')
    const content = line('Im Gespräch war Frau', 50, 700)
      + words(688, ['Anna', 50], ['Ott', 90], ['dabei', 120])
      + words(676, ['Rosa', 50], ['Schwarzenberg', 80])
    const document = await openPdf(createPdf([{ content }]), new TestHost())
    expect(textsOf(document)).toEqual(['Im Gespräch war Frau\nAnna Ott dabei\nRosa Schwarzenberg'])
  })

  it('moves the rest of the line and squeezes it only if necessary', async () => {
    const host = new TestHost()
    const document = await openPdf(createPdf([{
      content: line('Herr', 50, 700) + line('Kunz', 73, 700, 10, 'F2') + line('wohnt hier.', 101, 700)
        + line('Kunz', 50, 600) + line('Bern', 100, 600) + line('Eva', 50, 570) + line('Thun', 100, 570),
    }]), host)
    const before = await printed(document, host)
    const after = await printed(document, host, { Kunz: 'Hinterberger-Oberholzer' })
    const right = ({ x, width }: PrintedText) => x + width
    expect(after[1]!.width).toBeGreaterThan(3 * before[1]!.width)
    expect(after[2]!.x).toBeGreaterThan(right(after[1]!))
    expect(after[2]!.width).toBeCloseTo(before[2]!.width, 1)
    // In the table the next column stays where it is.
    expect(after[4]).toEqual(before[4])
    expect(right(after[3]!)).toBeLessThan(100)

    const shorter = await printed(document, host, { 'Kunz wohnt': 'Ott wohnt' })
    expect(right(shorter[1]!)).toBeLessThan(shorter[2]!.x)
  })

  it('replaces names that continue on the next line', async () => {
    const host = new TestHost()
    const document = await openPdf(createPdf([{ content: line('Gespräch mit Hans', 50, 700) + line('Müller am Montag', 50, 687) }]), host)
    const texts = await printed(document, host, { 'Hans\nMüller': 'Peter Kunz' })
    expect(texts.map(({ text, x }) => [text, x])).toEqual([['Gespräch mit Peter Kunz', 50], ['am Montag', 50]])
  })

  it('keeps right-aligned and centred lines in place', async () => {
    const host = new TestHost()
    const document = await openPdf(createPdf([{
      content: line('Bericht vom Montag, ein Satz am linken Rand der Seite', 50, 760) + line('Patient Müller', 480, 740) + line('Müller', 285, 700)
        + line('Ende', 50, 660),
    }]), host)
    const before = await printed(document, host)
    const after = await printed(document, host, { Müller: 'Kunz' })
    expect(after[1]!.x + after[1]!.width).toBeCloseTo(before[1]!.x + before[1]!.width, 1)
    const middle = ({ x, width }: PrintedText) => x + width / 2
    expect(Math.abs(middle(before[2]!) - 595 / 2)).toBeLessThan(2)
    expect(middle(after[2]!)).toBeCloseTo(middle(before[2]!), 1)

    const long = await printed(document, host, { Müller: 'Oberholzer-Hinterberger '.repeat(8) })
    for (const { x, width } of long) {
      expect(x).toBeGreaterThanOrEqual(27)
      expect(x + width).toBeLessThanOrEqual(596)
    }
  })

  it('handles rotated pages, rotated text and mixed page sizes', async () => {
    const host = new TestHost()
    const document = await openPdf(createPdf([
      { content: line('Hochformat', 50, 700) },
      { rotate: 90, content: line('Quer Müller', 100, 700) },
      { width: 842, height: 1191, content: 'BT /F1 12 Tf 0 1 -1 0 400 300 Tm (Rand M\xfcller) Tj ET' },
    ]), host)
    expect(textsOf(document)).toEqual(['Hochformat', 'Quer Müller', 'Rand Müller'])
    await document.render(replaceWords({ Müller: 'Kunz' }))
    expect(host.page).toEqual({ widthPt: 842, heightPt: 1191 })
    expect(host.html).toContain('@page s0{size:595pt 842pt;margin:0}')
    expect(host.html).toContain('@page s1{size:842pt 595pt;margin:0}')
    expect(host.html).toContain('@page s2{size:842pt 1191pt;margin:0}')
    expect(host.html).toMatch(/<g transform="rotate\(90\)"><text [^>]*>Quer Kunz</)
    expect(host.html).toMatch(/<g transform="rotate\(-90\)"><text [^>]*>Rand Kunz</)
  })

  it('puts a pale watermark behind the text and keeps it out of the lines', async () => {
    const host = new TestHost()
    const pale = (content: string) => `q 0.9 g ${content} Q\n`
    const document = await openPdf(createPdf([{
      content: line('Herr Hans', 50, 400, 12) + pale(line('KOPIE', 60, 399, 90)) + line('Müller kommt.', 108, 400, 12)
        + pale('BT /F1 80 Tf 0.7 0.7 -0.7 0.7 150 150 Tm (VERTRAULICH) Tj ET')
        + 'q 1 g BT /F1 40 Tf 50 700 Td (Praxis Kunz) Tj ET Q\n',
    }]), host)
    expect(textsOf(document)).toEqual(['Praxis Kunz', 'Herr Hans Müller kommt.', 'KOPIE', 'VERTRAULICH'])
    await document.render(noEdits)
    const [, body] = host.html.split('<svg')
    expect(body!.replace(/<text[^>]*>/g, '').replaceAll('</text>', '|')).toMatch(
      /<g fill="#ddd">KOPIE\|<\/g><g transform="rotate\(-45\)" fill="#ddd">VERTRAULICH\|<\/g>Praxis Kunz\|Herr Hans Müller kommt\.\|/,
    )
  })

  it('takes nothing over from the document information', async () => {
    const host = new TestHost()
    const document = await openPdf(createPdf([{ content: line('Text', 50, 700) }], { info: '/Author (Ruth Zbinden) /Title (Akte Meier)' }), host)
    await document.render(noEdits)
    expect(host.html).not.toMatch(/Zbinden|Meier/)
    expect(document.warnings).toEqual([expect.stringContaining('Bilder, Logos')])
  })
})

describe('PDF problems', () => {
  const picture = 'q 400 0 0 300 50 300 cm BI /W 2 /H 2 /CS /G /BPC 8 ID abcd EI Q\n'

  it('explains why a file cannot be read, without printing to the console', async () => {
    const output = [vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')]
    const host = new TestHost()
    await expect(openPdf(createPdf([{ content: picture }]), host)).rejects.toThrow(/nur Bilder \(Scan\)/)
    await expect(openPdf(createPdf([{ content: line('Geheim', 50, 700) }], { isEncrypted: true }), host)).rejects.toThrow(/Passwort/)
    await expect(openPdf(new TextEncoder().encode('kein PDF'), host)).rejects.toThrow(DocumentError)
    await expect(openPdf(new Uint8Array(), host)).rejects.toThrow(DocumentError)
    for (const method of output) expect(method).not.toHaveBeenCalled()
  })

  it('names pages without text', async () => {
    const pages = [{ content: line('Hans', 50, 700) }, { content: picture }, { content: line('Eva', 50, 700) }, { content: '' }]
    const document = await openPdf(createPdf(pages), new TestHost())
    expect(document.warnings).toContainEqual(expect.stringContaining('Seiten 2, 4 ohne lesbaren Text'))
  })

  it('leaves the given bytes alone', async () => {
    const bytes = fixture('formular')
    const copy = bytes.slice()
    await openPdf(bytes, new TestHost())
    expect(bytes).toEqual(copy)
    expect(textsOf(await openPdf(Buffer.from(bytes), new TestHost()))).toContain('Oberholzer')
  })
})
