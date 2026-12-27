import { describe, expect, it } from 'vitest'
import { createDocx, openDocx, openPptx, openXlsx } from '../src/core/formats/ooxml'
import type { OpenDocument } from '../src/core/types'
import {
  expectIdentity, expectRoundTrip, findBlock, host, noEdits, replacing, textsOf, unzip, utf8Of, zip, type Files,
} from './helpers/markup'
import {
  paragraph, presentationFiles, relationships, richWordFiles, run, wordFiles, wordPart, workbookFiles,
} from './helpers/markup-fixtures'

const docx = (bytes: Uint8Array): Promise<OpenDocument> => openDocx(bytes, host)
const xlsx = (bytes: Uint8Array): Promise<OpenDocument> => openXlsx(bytes, host)
const pptx = (bytes: Uint8Array): Promise<OpenDocument> => openPptx(bytes, host)

const wordWith = (body: string, files?: Files): Uint8Array => zip(wordFiles({ body, ...(files && { files }) }))

async function renderedBody(body: string, names: Record<string, string>): Promise<string> {
  const document = await docx(wordWith(body))
  const xml = utf8Of((await document.render(replacing(names))).bytes, 'word/document.xml')
  return /<w:body>(.*)<\/w:body>/s.exec(xml)![1]!
}

describe('Word: text', () => {
  it('joins the runs of a paragraph and decodes entities', async () => {
    const document = await docx(zip(richWordFiles(zip(workbookFiles()))))
    findBlock(document, 'Frau Anna Müller wohnt\u00a0in Zürich & Bern.')
    findBlock(document, 'Name:\tHans\nMüller-Huber')
  })

  it('writes a name that is split over runs into the first of them', async () => {
    expect(await renderedBody(paragraph(run('Frau Mül', '<w:rPr><w:b/></w:rPr>'), '<w:proofErr w:type="spellEnd"/>', run('ler kommt.')), { Müller: 'Meier' }))
      .toBe(paragraph(run('Frau Meier', '<w:rPr><w:b/></w:rPr>'), '<w:proofErr w:type="spellEnd"/>', '<w:r><w:t xml:space="preserve"> kommt.</w:t></w:r>'))
  })

  it('leaves entities next to a replaced name as they are', async () => {
    expect(await renderedBody(paragraph(run('&#xDC;ber M&#252;ller &quot;x&quot; &gt; > y')), { Müller: 'A&B' }))
      .toBe(paragraph(run('&#xDC;ber A&amp;B &quot;x&quot; &gt; > y')))
  })

  it('handles surrogate pairs and CDATA', async () => {
    expect(await renderedBody(paragraph(run('😀 Müller 😀<![CDATA[ <Müller> ]]>')), { Müller: '𝒳]]>' }))
      .toBe(paragraph(run('😀 𝒳]]&gt; 😀<![CDATA[ <𝒳]]]]><![CDATA[>> ]]>')))
  })

  it('replaces hyphens that are elements together with a double-barrelled name', async () => {
    const body = paragraph('<w:r><w:t>Müller</w:t><w:noBreakHyphen/><w:t>Hu</w:t><w:softHyphen/><w:t>ber</w:t><w:tab/><w:t>x</w:t></w:r>')
    expect(await renderedBody(body, { 'Müller-Hu\u00adber': 'Meier-Keller' }))
      .toBe(paragraph('<w:r><w:t>Meier-Keller</w:t><w:t></w:t><w:t></w:t><w:tab/><w:t>x</w:t></w:r>'))
    expect(await renderedBody(paragraph('<w:r><w:t>A</w:t><w:noBreakHyphen/><w:t>B</w:t></w:r>'), { '-': '+' }))
      .toBe(paragraph('<w:r><w:t>A</w:t><w:t xml:space="preserve">+</w:t><w:t>B</w:t></w:r>'))
  })

  it('gives nested paragraphs blocks of their own', async () => {
    const document = await docx(zip(richWordFiles(zip(workbookFiles()))))
    findBlock(document, 'Vor dem Kasten danach')
    expect(textsOf(document).filter((text) => text === 'Kasten: Anna Müller')).toHaveLength(2)
  })

  it('ignores tab stops, which have the same element name as tabs', async () => {
    const document = await docx(wordWith(paragraph('<w:pPr><w:tabs><w:tab w:val="left" w:pos="1"/></w:tabs></w:pPr>', run('a'))))
    expect(textsOf(document)).toEqual(['a'])
  })

  it('understands other namespace prefixes, strict documents and UTF-16', async () => {
    const strict = '<?xml version="1.0" encoding="UTF-16"?><ns0:document xmlns:ns0="http://purl.oclc.org/ooxml/wordprocessingml/main">' +
      '<ns0:body><ns0:p><ns0:r><ns0:t>Mül</ns0:t></ns0:r><ns0:r><ns0:t>ler ja</ns0:t></ns0:r></ns0:p></ns0:body></ns0:document>'
    const bytes = zip(wordFiles({ body: '', files: { 'word/document.xml': Buffer.from(`\ufeff${strict}`, 'utf16le') } }))
    const document = await docx(bytes)
    expect(textsOf(document)).toEqual(['Müller ja'])
    await expectIdentity(document, bytes)
    const reopened = await docx((await document.render(replacing({ Müller: 'Böhm' }))).bytes)
    expect(textsOf(reopened)).toEqual(['Böhm ja'])
  })

  it('keeps a byte order mark', async () => {
    const files = wordFiles({ body: paragraph(run('Müller')) })
    files['word/document.xml'] = `\ufeff${files['word/document.xml'] as string}`
    const { bytes } = await (await docx(zip(files))).render(replacing({ Müller: 'Meier' }))
    expect(unzip(bytes)['word/document.xml']!.slice(0, 5)).toBe('\xef\xbb\xbf<?')
  })
})

describe('Word: hiding places', () => {
  it('finds tracked changes, comments, fields, attributes and properties', async () => {
    const document = await docx(zip(richWordFiles(zip(workbookFiles()))))
    findBlock(document, 'Diagnose von Anna Müller bleibt.')
    findBlock(document, 'Hans Müller')
    expect(findBlock(document, ' HYPERLINK "mailto:hans.müller@example.org" ').kind).toBe('meta')
    for (const text of [
      'Patientin: Müller, Anna', 'Praxis Dr. Keller', 'Fussnote zu Müller', 'Endnote zu Müller', 'Bitte Müller anrufen',
      'Freundliche Grüsse, Eva Keller', 'Verlauf Müller', 'Mutter: Anna Müller',
    ]) expect(findBlock(document, text).kind).toBe('body')
    for (const text of [
      'Kasten Müller', 'Bild von Hans Müller', 'Titel Müller', 'Form Müller', 'Patient Müller', 'mueller', 'Anna_Müller',
      'Webseite von Hans Müller', 'https://example.org/team/hans müller?a=1&b=2', 'Vorlage.dotx',
      'Briefkopf Keller', 'Gruss Keller', 'S::eva.keller@example.org::1', 'Bericht Hans Müller', 'Keller.dotm', 'Patient',
    ]) expect(findBlock(document, text).kind).toBe('meta')
    expect(new Set(textsOf(document, 'author'))).toEqual(new Set(['Eva Keller', 'EK']))
    expect(textsOf(document)).not.toContain('heading 1')
    expect(textsOf(document)).not.toContain('Dr. Eva Keller')
  })

  it('changes the bookmark of a heading together with the link to it', async () => {
    const heading = (name: string): string => `${paragraph(`<w:bookmarkStart w:id="1" w:name="${name}"/>`, run('Bericht'))}` +
      paragraph(`<w:hyperlink w:anchor="${name}">`, run('siehe oben'), '</w:hyperlink>')
    expect(await renderedBody(heading('_Bericht_Hans_Müller'), { Müller: 'Frei' })).toBe(heading('_Bericht_Hans_Frei'))
    // Of the bookmarks that Word itself has named, only the links are read.
    const technical = ['_Toc123456', '_Ref98', '_GoBack', '_MON_1234']
    expect(textsOf(await docx(wordWith(technical.map(heading).join(''))), 'meta')).toEqual(technical)
  })

  it('finds names in rare attributes', async () => {
    const body = (name: string, copy = ''): string => [
      paragraph(`<w:r><w:pict><v:shape id="Bild 1"${copy} alt="Genogramm ${name}"><o:signatureline v:ext="edit" o:suggestedsigner="Dr. ${name}" o:suggestedsigner2="Praxis ${name}"/></v:shape></w:pict></w:r>`),
      `<w:tbl><w:tblPr><w:tblCaption w:val="Medikation ${name}"/><w:tblDescription w:val="Liste von ${name}"/></w:tblPr></w:tbl>`,
      `<w:sdt><w:sdtPr><w:dropDownList w:lastValue="Dr. ${name}"/></w:sdtPr></w:sdt><w:sdt><w:sdtPr><w:comboBox w:lastValue="${name}"/></w:sdtPr></w:sdt>`,
      `<w:permStart w:id="1" w:ed="${name}@example.org"/>`,
    ].join('')
    const copy = ' o:gfxdata="UEsDBBQABgAI&#xD;&#xA;AAAA"'
    // The encoded copy of the shape would still contain its alternative text.
    expect(await renderedBody(body('Müller', copy), { Müller: 'Frei' })).toBe(body('Frei', ' '))
    expect(await renderedBody(body('Müller', copy), { Keller: 'Frei' })).toBe(body('Müller', copy))
  })

  it('renames styles that the user has named', async () => {
    const styles = (id: string): string => wordPart('styles', '<w:style w:type="paragraph" w:styleId="Titel"><w:name w:val="Title"/></w:style>' +
      `<w:style w:type="paragraph" w:customStyle="1" w:styleId="${id}"><w:name w:val="Briefkopf"/><w:basedOn w:val="Titel"/><w:next w:val="${id}"/></w:style>`)
    const body = (id: string): string => paragraph(`<w:pPr><w:pStyle w:val="${id}"/></w:pPr>`, run('Praxis')) + paragraph('<w:pPr><w:pStyle w:val="Titel"/></w:pPr>')
    const document = await docx(wordWith(body('BriefkopfKeller'), { 'word/styles.xml': styles('BriefkopfKeller') }))
    // The id is no block, so that nobody is found there.
    expect(textsOf(document)).toEqual(['Praxis', 'Briefkopf'])
    const { bytes } = await document.render(replacing({ Keller: 'Frei' }))
    expect(utf8Of(bytes, 'word/styles.xml')).toBe(styles('BriefkopfFrei'))
    expect(utf8Of(bytes, 'word/document.xml')).toContain(body('BriefkopfFrei'))
  })

  it('replaces names in the name of a theme, where nobody is found', async () => {
    const theme = (name: string): string => `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="${name}"><a:clrScheme name="${name}"/></a:theme>`
    const document = await docx(wordWith('', { 'word/theme/theme1.xml': theme('Praxis Keller') }))
    expect(textsOf(document)).toEqual([])
    expect(utf8Of((await document.render(replacing({ Keller: 'Frei' }))).bytes, 'word/theme/theme1.xml')).toBe(theme('Praxis Frei'))
  })

  it('keeps nothing but the file name of a template', async () => {
    for (const target of ['file:////Users/annakeller/Library/Vorlage%20Keller.dotx', 'file:///C:\\Users\\annakeller\\Vorlage%20Keller.dotx', 'Vorlage%20Keller.dotx']) {
      const files = { 'word/_rels/settings.xml.rels': relationships(['rId1', 'attachedTemplate', target, true]) }
      const document = await docx(wordWith('', files))
      findBlock(document, 'Vorlage Keller.dotx')
      expect(utf8Of((await document.render(replacing({ Keller: 'Frei' }))).bytes, 'word/_rels/settings.xml.rels')).toContain('Target="Vorlage%20Frei.dotx"')
    }
  })

  it('warns about pictures and embedded objects', async () => {
    const { warnings } = await docx(zip(richWordFiles(zip(workbookFiles()))))
    expect(warnings).toEqual([
      '2 Bilder wurden unverändert übernommen – bitte auf Namen prüfen.',
      '1 eingebettetes Objekt wurde unverändert übernommen – bitte auf Namen prüfen.',
    ])
  })

  it('empties authors and removes the preview picture, but changes nothing else', async () => {
    const bytes = zip(richWordFiles(zip(workbookFiles())))
    const document = await docx(bytes)
    await expectIdentity(document, bytes, [
      '[Content_Types].xml', '[trash]/0000.dat', '_rels/.rels', 'docProps/app.xml', 'docProps/core.xml', 'docProps/thumbnail.jpeg',
      'word/_rels/document.xml.rels', 'word/embeddings/Microsoft_Excel_Worksheet.xlsx',
    ])
    const rendered = (await document.render(noEdits)).bytes
    const parts = unzip(rendered)
    expect(parts['docProps/thumbnail.jpeg']).toBeUndefined()
    expect(parts['_rels/.rels']).not.toContain('thumbnail')
    expect(parts['[Content_Types].xml']).not.toContain('thumbnail')
    expect(utf8Of(rendered, 'docProps/core.xml')).toContain('<dc:creator></dc:creator>')
    expect(utf8Of(rendered, 'docProps/core.xml')).toContain('<cp:lastModifiedBy></cp:lastModifiedBy>')
    expect(utf8Of(rendered, 'docProps/app.xml')).toContain('<Manager></Manager><Company></Company>')
    expect(parts['word/_rels/document.xml.rels']).toContain('Target="Vorlage.dotx"')
  })

  it('reads back exactly what it wrote, everywhere', async () => {
    await expectRoundTrip(docx, zip(richWordFiles(zip(workbookFiles()))))
  })

  it('leaves no name behind', async () => {
    const document = await docx(zip(richWordFiles(zip(workbookFiles()))))
    const names = { Hans: 'Urs', hans: 'urs', Anna: 'Lea', Müller: 'Frei', Huber: 'Graf', Eva: 'Pia', Keller: 'Sommer', keller: 'sommer', mueller: 'frei', müller: 'frei' }
    const { bytes } = await document.render(replacing(names))
    const embedded = Buffer.from(unzip(bytes)['word/embeddings/Microsoft_Excel_Worksheet.xlsx']!, 'latin1')
    for (const container of [bytes, embedded]) {
      for (const [name, content] of Object.entries(unzip(container))) {
        if (name.endsWith('.xlsx')) continue
        const text = Buffer.from(content, 'latin1').toString('utf8').replace(/xmlns:\w+="[^"]*"/g, '')
        expect(`${name}: ${/M(?:ü|&#252;|%C3%BC)l|Mül|Huber|Keller|Hans\b|Anna/i.exec(text)?.[0] ?? 'clean'}`).toBe(`${name}: clean`)
      }
    }
  })

  it('numbers table cells by their position in the row', async () => {
    const document = await docx(zip(richWordFiles(zip(workbookFiles()))))
    const cellOf = (text: string): unknown => findBlock(document, text, 'body').cell
    expect(cellOf('Vorname')).toEqual({ table: 0, row: 0, col: 1 })
    expect(cellOf('Müller')).toEqual({ table: 0, row: 1, col: 0 })
    expect(cellOf('geborene Huber')).toEqual({ table: 0, row: 1, col: 0 })
    expect(cellOf('innen')).toEqual({ table: 1, row: 0, col: 0 })
    expect(cellOf('Anna')).toEqual({ table: 0, row: 1, col: 1 })
    expect(cellOf('Auswahl')).toBeUndefined()
  })

  it('asks for the edits of every block exactly once', async () => {
    const document = await docx(zip(richWordFiles(zip(workbookFiles()))))
    const asked: number[] = []
    await document.render((block) => { asked.push(block.id); return [] })
    // -1 is a technical name that is no block of the document.
    expect(asked.filter((id) => id >= 0).toSorted((a, b) => a - b)).toEqual(document.blocks.map(({ id }) => id))
    expect(document.blocks.map(({ id }) => id)).toEqual(document.blocks.map((_, index) => index))
  })

  it('warns if a tracked deletion splits a word', async () => {
    const deletion = (text: string): string => `<w:del w:author="x"><w:r><w:delText>${text}</w:delText></w:r></w:del>`
    const insertion = (text: string): string => `<w:ins w:author="x">${run(text)}</w:ins>`
    const warningsOf = async (...content: string[]): Promise<number> => (await docx(wordWith(paragraph(...content)))).warnings.length
    expect(await warningsOf(run('M'), deletion('üller'), insertion('eier'))).toBe(1)
    expect(await warningsOf(run('Frau '), deletion('Müller'), insertion('Meier'), run(' kommt'))).toBe(0)
  })
})

describe('Word: containers', () => {
  it('reports the extension of the actual file type', async () => {
    const files = wordFiles({ body: '' })
    const types = files['[Content_Types].xml'] as string
    files['[Content_Types].xml'] = types.replace('application/vnd.openxmlformats-officedocument.wordprocessingml.document.main', 'application/vnd.ms-word.document.macroEnabled.main')
    files['word/vbaProject.bin'] = new Uint8Array([1])
    const document = await docx(zip(files))
    expect((await document.render(noEdits)).extension).toBe('.docm')
    expect(document.warnings).toEqual(['Die Makros wurden unverändert übernommen – bitte auf Namen prüfen.'])
  })

  it('removes signatures', async () => {
    const files = wordFiles({
      body: '',
      files: {
        '_rels/.rels': relationships(['rId1', 'officeDocument', 'word/document.xml'], ['rId2', 'http://schemas.openxmlformats.org/package/2006/relationships/digital-signature/origin', '_xmlsignatures/origin.sigs']),
        '_xmlsignatures/origin.sigs': '', '_xmlsignatures/sig1.xml': '<Signature>Eva Keller</Signature>',
      },
    })
    const document = await docx(zip(files))
    expect(document.warnings).toHaveLength(1)
    const parts = unzip((await document.render(noEdits)).bytes)
    expect(Object.keys(parts).filter((name) => name.startsWith('_xml'))).toEqual([])
    expect(parts['_rels/.rels']).not.toContain('origin.sigs')
  })

  it('copies embedded documents that cannot be read and says so', async () => {
    const broken = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0, 0])
    const bytes = wordWith(paragraph(run('x')), { 'word/embeddings/Dokument.docx': broken })
    const document = await docx(bytes)
    expect(document.warnings.join()).toMatch(/«Dokument.docx» wurde unverändert übernommen.*Passwort/)
    await expectIdentity(document, bytes)
  })

  it('handles documents embedded in embedded documents, and HTML', async () => {
    const inner = wordWith(paragraph(run('Innen: Müller')))
    const middle = wordWith(paragraph(run('Mitte: Müller')), { 'word/embeddings/a.docx': inner, 'word/afchunk.html': '<p>M&uuml;ller</p>' })
    const bytes = wordWith(paragraph(run('Aussen: Müller')), { 'word/embeddings/b.docx': middle })
    expect(textsOf(await docx(bytes))).toEqual(['Aussen: Müller', 'Mitte: Müller', 'Müller', 'Innen: Müller'])
    await expectIdentity(await docx(bytes), bytes)
    await expectRoundTrip(docx, bytes)
  })

  it('rejects other files with a helpful message', async () => {
    await expect(xlsx(wordWith(''))).rejects.toThrow('Die Datei enthält kein gültiges Excel-Dokument')
    await expect(docx(zip({ 'a.txt': 'x' }))).rejects.toThrow('kein gültiges Word-Dokument')
    await expect(docx(Buffer.from('<html>'))).rejects.toThrow('beschädigt')
  })
})

describe('createDocx', () => {
  it('builds a document that can be read again', async () => {
    const bytes = createDocx(['Frau Müller\t<Zürich> & Bern', '', ' zwei\nZeilen\x07 '])
    expect(textsOf(await docx(bytes))).toEqual(['Frau Müller\t<Zürich> & Bern', ' zwei\nZeilen '])
    await expectIdentity(await docx(bytes), bytes)
  })
})

describe('Excel', () => {
  it('finds texts with their cells', async () => {
    const document = await xlsx(zip(workbookFiles()))
    expect(findBlock(document, 'Vorname').cell).toEqual({ table: 0, row: 0, col: 1 })
    expect(findBlock(document, 'Müller ').cell).toEqual({ table: 0, row: 1, col: 0 })
    expect(findBlock(document, 'Hans Müller', 'body').cell).toEqual({ table: 0, row: 2, col: 1 })
    expect(findBlock(document, 'Frau Müller').cell).toEqual({ table: 0, row: 2, col: 2 })
    expect(findBlock(document, 'Zeile\r\nMüller').cell).toEqual({ table: 1, row: 0, col: 0 })
    expect(findBlock(document, 'Unbenutzt Müller').cell).toBeUndefined()
    expect(textsOf(document)).not.toContain('Lautschrift')
  })

  it('finds formulas, sheet names, comments and headers', async () => {
    const document = await xlsx(zip(workbookFiles()))
    for (const text of ['Frau ', '& Müller "Hansi"', 'Müller,Huber', 'Müller wählen', 'Zu Müller', 'Werte_Müller', 'Übersicht', 'Feld Müller']) {
      expect(findBlock(document, text).kind).toBe('meta')
    }
    findBlock(document, 'Hans Müller\nZeile 2')
    findBlock(document, 'Eva Keller:\nMüller fragen')
    findBlock(document, 'Müller: @Eva Keller bitte prüfen')
    findBlock(document, '\nMüller Hans\nSeite   von  ')
    expect(textsOf(document, 'author')).toEqual(['Eva Keller', 'Eva Keller', 'Eva Keller'])
  })

  it('changes nothing without edits', async () => {
    const bytes = zip(workbookFiles())
    await expectIdentity(await xlsx(bytes), bytes, ['docProps/core.xml'])
  })

  it('reads back exactly what it wrote', async () => {
    await expectRoundTrip(xlsx, zip(workbookFiles()))
  })

  it('keeps references to renamed sheets, tables and columns intact', async () => {
    const document = await xlsx(zip(workbookFiles()))
    const { bytes } = await document.render(replacing({ 'Hans Müller': "Urs d'Arc-Frei", Müller: 'Frei-Graf', Tabelle_1: 'Liste-1' }))
    const sheet = utf8Of(bytes, 'xl/worksheets/sheet1.xml')
    expect(sheet).toContain(`CONCATENATE("Frau ",'Frei-Graf'!A1,"&amp; Frei-Graf ""Hansi""")`)
    expect(sheet).toContain("SUM('Urs d''Arc-Frei'!A1:A3)+'Frei-Graf'!B2+Werte_Frei_Graf+Liste_1[[#This Row],[Dr. Frei-Graf]]+#REF!")
    expect(sheet).toContain('location="&#39;Urs d&#39;&#39;Arc-Frei&#39;!A1" display="Zu Frei-Graf"')
    expect(sheet).toContain('&amp;L&amp;"Arial,Fett"&amp;12Frei-Graf Hans&amp;RSeite &amp;P von &amp;N')
    const workbook = utf8Of(bytes, 'xl/workbook.xml')
    expect(workbook).toContain(`<definedName name="_xlnm.Print_Area" localSheetId="1">'Frei-Graf'!$A$1:$B$2</definedName>`)
    expect(workbook).toContain(`<definedName name="Werte_Frei_Graf">'Urs d''Arc-Frei'!$A$1</definedName>`)
    expect(utf8Of(bytes, 'xl/tables/table1.xml')).toContain('name="Liste_1" displayName="Liste_1"')
    expect(utf8Of(bytes, 'xl/tables/table1.xml')).toContain('name="Dr. Frei-Graf"')
    expect(utf8Of(bytes, 'xl/sharedStrings.xml')).toContain('<t>Dr. Frei-Graf</t>')
    expect(utf8Of(bytes, 'xl/slicerCaches/slicerCache1.xml')).toContain('name="Slicer_Frei_Graf" sourceName="Frei-Graf"')
    expect(utf8Of(bytes, 'xl/slicers/slicer1.xml')).toContain('cache="Slicer_Frei_Graf"')
    expect(utf8Of(bytes, 'xl/pivotCache/pivotCacheDefinition1.xml')).toContain('sheet="Urs d&#39;Arc-Frei"')
  })

  it('finds names in references to other workbooks and to sheets that are missing', async () => {
    const chart = (reference: string): string => `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:f>${reference}</c:f></c:chartSpace>`
    const renamed = async (reference: string): Promise<string> => {
      const document = await docx(wordWith('', { 'word/charts/chart1.xml': chart(reference) }))
      expect(utf8Of((await document.render(noEdits)).bytes, 'word/charts/chart1.xml')).toBe(chart(reference))
      const xml = utf8Of((await document.render(replacing({ Müller: "O'Hara", Hans: 'Urs' }))).bytes, 'word/charts/chart1.xml')
      return /<c:f>(.*)<\/c:f>/.exec(xml)![1]!
    }
    expect(await renamed("'[Verlauf Müller Hans.xlsx]Tabelle1'!$B$1")).toBe("'[Verlauf O''Hara Urs.xlsx]Tabelle1'!$B$1")
    expect(await renamed('[Müller.xlsx]Tabelle1!$B$1')).toBe("'[O''Hara.xlsx]Tabelle1'!$B$1")
    expect(await renamed("'C:\\Hans\\[Verlauf.xlsx]Tab Müller'!$B$1+[Müller.xlsx]!Wert")).toBe("'C:\\Urs\\[Verlauf.xlsx]Tab O''Hara'!$B$1+'[O''Hara.xlsx]'!Wert")
    expect(await renamed('Müller!$B$1')).toBe("'O''Hara'!$B$1")
    expect(await renamed('[1]Tabelle1!$B$1:$B$3')).toBe('[1]Tabelle1!$B$1:$B$3')
  })

  it('follows a renamed sheet in drawings, charts and consolidations', async () => {
    const files = workbookFiles()
    const textBox = (sheet: string): string => `<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"><xdr:sp macro="" textlink="${sheet}!$A$1"/></xdr:wsDr>`
    const chart = (sheet: string): string => '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:c15="http://schemas.microsoft.com/office/drawing/2012/chart">' +
      `<c15:formulaRef><c15:sqref>${sheet}!$A$2:$A$9</c15:sqref></c15:formulaRef></c:chartSpace>`
    const sheet = files['xl/worksheets/sheet3.xml'] as string
    files['xl/drawings/drawing2.xml'] = textBox('Müller')
    files['xl/charts/chart1.xml'] = chart('Müller')
    files['xl/worksheets/sheet3.xml'] = sheet.replace('<sheetData/>', '<sheetPr codeName="Hans_Müller"/><sheetData/><dataConsolidate><dataRefs count="1"><dataRef ref="A1" sheet="Hans Müller"/></dataRefs></dataConsolidate>')
    const { bytes } = await (await xlsx(zip(files))).render(replacing({ Müller: 'Frei' }))
    expect(utf8Of(bytes, 'xl/drawings/drawing2.xml')).toBe(textBox('&#39;Frei&#39;'))
    expect(utf8Of(bytes, 'xl/charts/chart1.xml')).toBe(chart("'Frei'"))
    expect(utf8Of(bytes, 'xl/worksheets/sheet3.xml')).toContain('<sheetPr codeName="Hans_Frei"/>')
    expect(utf8Of(bytes, 'xl/worksheets/sheet3.xml')).toContain('<dataRef ref="A1" sheet="Hans Frei"/>')
  })

  it('removes the folder that Excel has stored', async () => {
    const files = workbookFiles()
    const path = '<x15ac:absPath url="/Users/annakeller/Documents/" xmlns:x15ac="http://schemas.microsoft.com/office/spreadsheetml/2010/11/ac"/>'
    const holder = (content: string): string => `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="x15">${content}</mc:Choice></mc:AlternateContent><sheets>`
    const workbook = files['xl/workbook.xml'] as string
    files['xl/workbook.xml'] = workbook.replace('<sheets>', holder(path))
    const { bytes } = await (await xlsx(zip(files))).render(noEdits)
    expect(utf8Of(bytes, 'xl/workbook.xml')).toBe(workbook.replace('<sheets>', holder('')))
  })

  it('keeps sheet names within the limits of Excel', async () => {
    const document = await xlsx(zip(workbookFiles()))
    const { bytes } = await document.render(replacing({ 'Hans Müller': 'Maximiliane Schwarzenberger-Oberholzer', Müller: 'Maximiliane Schwarzenberger-Unterholzer' }))
    const names = Array.from(utf8Of(bytes, 'xl/workbook.xml').matchAll(/<sheet name="([^"]*)"/g), (match) => match[1]!)
    expect(names).toEqual(['Übersicht', 'Maximiliane Schwarzenberger-Unt', 'Maximiliane Schwarzenberger-Obe'])
    expect(utf8Of(bytes, 'xl/worksheets/sheet1.xml')).toContain("SUM('Maximiliane Schwarzenberger-Obe'!A1:A3)")
  })

  it('moves mentions along with the text of a comment', async () => {
    const document = await xlsx(zip(workbookFiles()))
    const { bytes } = await document.render(replacing({ Müller: 'Li', 'Eva Keller': 'Konstantina Keller' }))
    const comment = utf8Of(bytes, 'xl/threadedComments/threadedComment1.xml')
    expect(comment).toContain('<text>Li: @Konstantina Keller bitte prüfen</text>')
    expect(comment).toContain('startIndex="4" length="19"')
  })

  it('renames the sheet of an embedded workbook in the chart of the document', async () => {
    const document = await docx(zip(richWordFiles(zip(workbookFiles()))))
    const { bytes } = await document.render(replacing({ Müller: 'Frei' }))
    expect(utf8Of(bytes, 'word/charts/chart1.xml')).toContain("<c:f>'Frei'!$B$1</c:f>")
  })
})

describe('PowerPoint', () => {
  it('finds texts in reading order', async () => {
    const document = await pptx(zip(presentationFiles()))
    expect(textsOf(document, 'body').slice(0, 5)).toEqual(['Fall Müller\n1', 'Name', 'Hans Müller', 'Zweite', 'Zehnte'])
    expect(findBlock(document, 'Hans Müller').cell).toEqual({ table: 0, row: 0, col: 1 })
    for (const text of ['Notiz zu Anna Müller', 'Praxis Keller', 'Müller nachfragen']) expect(findBlock(document, text).kind).toBe('body')
    expect(textsOf(document, 'author')).toEqual(['Eva Keller', 'EK'])
  })

  it('changes nothing without edits and reads back what it wrote', async () => {
    const bytes = zip(presentationFiles())
    await expectIdentity(await pptx(bytes), bytes, ['docProps/app.xml'])
    await expectRoundTrip(pptx, bytes)
  })

  it('never writes xml:space, which DrawingML does not allow', async () => {
    const document = await pptx(zip(presentationFiles()))
    const { bytes } = await document.render(replacing({ 'Fall Mül': 'X' }))
    expect(utf8Of(bytes, 'ppt/slides/slide1.xml')).not.toContain('xml:space')
  })
})

describe('speed', () => {
  it('opens and writes a document of 300 pages well below 2 s', async () => {
    const text = 'Frau Müller berichtet, dass Herr Hans Müller seit dem Unfall &amp; der Operation unter Schmerzen leidet. '
    const page = Array.from({ length: 12 }, () => paragraph(
      '<w:pPr><w:pStyle w:val="Textkörper"/><w:spacing w:after="120"/><w:rPr><w:lang w:val="de-CH"/></w:rPr></w:pPr>',
      ...Array.from({ length: 5 }, () => run(text, '<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/><w:sz w:val="22"/><w:lang w:val="de-CH"/></w:rPr>')),
    )).join('')
    const bytes = wordWith(page.repeat(300), { 'word/header1.xml': wordPart('hdr', paragraph(run('Müller'))) })
    expect(utf8Of(bytes, 'word/document.xml').length).toBeGreaterThan(4_000_000)

    const start = performance.now()
    const document = await docx(bytes)
    const rendered = await document.render(replacing({ Müller: 'Meier', Hans: 'Urs' }))
    expect(performance.now() - start).toBeLessThan(2000)
    expect(utf8Of(rendered.bytes, 'word/document.xml')).not.toContain('Müller')
  })
})
