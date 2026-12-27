import { describe, expect, it } from 'vitest'
import { openDocument, rawTexts } from '../src/core/formats'
import { host, replacing, zip } from './helpers/markup'
import { paragraph, presentationFiles, richWordFiles, run, spreadsheetFiles, textDocumentFiles, wordFiles, workbookFiles } from './helpers/markup-fixtures'

const wordsIn = (texts: string[]): string[] => texts.join('|').split(/[^\p{L}]+/u).filter(Boolean)

describe('raw texts of a container', () => {
  it('lists texts, values, comments and names of parts, decoded and apart from each other', () => {
    const part = '<a b="M&#252;ller"><c d=\'x_x00E4_y\'/>Hans<e/>Keller<!-- Zoë --><![CDATA[Eva]]></a><f g="https://x.ch/B%C3%A4hler%2FOtt" h="1 > 2 Urs"/>'
    const words = wordsIn(rawTexts('a.docx', zip({
      'word/Ida.xml': part,
      'word/_rels/x.rels': Buffer.from('\uFEFF<R T="Jörg"/>', 'utf16le'),
      'word/media/Bild.png': 'Rosa',
      'word/embeddings/Innen.xlsx': zip({ 'xl/x.xml': '<v>Käthi</v>' }),
    })))
    for (const word of ['Müller', 'xäy', 'Hans', 'Keller', 'Zoë', 'Eva', 'Bähler', 'Ott', 'Urs', 'Ida', 'Jörg', 'Käthi']) expect(words).toContain(word)
    expect(words).not.toContain('Rosa')
  })

  it('leaves out the vocabulary, fonts and binary data', () => {
    const base64 = `${`${'QUJDUm9zYQ+Eva+'.repeat(5)}&#xA;`.repeat(20)}`
    const words = wordsIn(rawTexts('a.xlsx', zip({
      'word/fontTable.xml': '<w:font w:name="Georgia"/>',
      'xl/styles.xml': '<font><name val="Georgia"/></font>',
      'word/document.xml': `<w:lang w:val="1"><w:kern w:graf="2"/><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia"/><a:latin typeface="Georgia"/><v:shape o:gfxdata="${base64}"/></w:lang>`,
    }))).slice(1)
    expect(words.filter((word) => !['word', 'xl', 'fontTable', 'styles', 'document', 'xml'].includes(word))).toEqual([])
  })

  it('looks into styles and attributes of web pages, and into hidden groups of RTF', () => {
    const html = '<style>p:before{content:"Julia"}</style><p class="Hans">Text</p>'
    expect(wordsIn(rawTexts('a.html', Buffer.from(html)))).toEqual(expect.arrayContaining(['Julia', 'Hans', 'Text']))
    const rtf = String.raw`{\rtf1\ansi{\fonttbl{\f0\froman Georgia;}}{\*\custom M\'fcller \u196?gypten}\b Text\par}`
    expect(wordsIn(rawTexts('a.rtf', Buffer.from(rtf)))).toEqual(['Müller', 'Ägypten', 'Text'])
  })

  it('is empty for plain formats', () => {
    expect(rawTexts('a.txt', Buffer.from('Hans'))).toEqual([])
    expect(rawTexts('a.pdf', Buffer.from('%PDF'))).toEqual([])
  })

  it('finds no name that the formats have replaced', async () => {
    const names = {
      Hans: 'Urs', hans: 'urs', Anna: 'Lea', Müller: 'Frei', müller: 'frei', mueller: 'frei', Huber: 'Graf', Eva: 'Pia', eva: 'pia', Keller: 'Sommer', keller: 'sommer',
    }
    const files = {
      'a.docx': richWordFiles(zip(workbookFiles())), 'a.xlsx': workbookFiles(), 'a.pptx': presentationFiles(), 'a.odt': textDocumentFiles(), 'a.ods': spreadsheetFiles(),
    }
    for (const [name, parts] of Object.entries(files)) {
      const original = zip(parts)
      expect(wordsIn(rawTexts(name, original))).toContain('Müller')
      const { bytes } = await (await openDocument(name, original, host)).render(replacing(names))
      const words = new Set(wordsIn(rawTexts(name, bytes)))
      expect(Object.keys(names).filter((word) => words.has(word)), name).toEqual([])
    }
  })

  it('is quick for a long document', () => {
    const text = 'Frau Müller berichtet, dass Herr Hans Müller seit dem Unfall &amp; der Operation unter Schmerzen leidet. '
    const page = Array.from({ length: 60 }, () => paragraph(run(text, '<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr>'))).join('')
    const bytes = zip(wordFiles({ body: page.repeat(400) }))
    const start = performance.now()
    expect(rawTexts('a.docx', bytes).join()).toContain('Hans Müller seit dem Unfall & der')
    expect(performance.now() - start).toBeLessThan(1000)
  })
})
