import type { Files } from './markup'

const OFFICE = 'http://schemas.openxmlformats.org/'
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n'

export const WORD_NAMESPACES =
  `xmlns:w="${OFFICE}wordprocessingml/2006/main" xmlns:r="${OFFICE}officeDocument/2006/relationships" ` +
  `xmlns:wp="${OFFICE}drawingml/2006/wordprocessingDrawing" xmlns:mc="${OFFICE}markup-compatibility/2006" ` +
  'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:v="urn:schemas-microsoft-com:vml" ' +
  'xmlns:o="urn:schemas-microsoft-com:office:office"'
const DRAWING = `xmlns:a="${OFFICE}drawingml/2006/main"`
const SHEET = `xmlns="${OFFICE}spreadsheetml/2006/main" xmlns:r="${OFFICE}officeDocument/2006/relationships"`

const relationshipType = (name: string): string => `${OFFICE}officeDocument/2006/relationships/${name}`

export function relationships(...targets: [id: string, type: string, target: string, external?: boolean][]): string {
  return `${XML}<Relationships xmlns="${OFFICE}package/2006/relationships">` + targets.map(([id, type, target, external]) =>
    `<Relationship Id="${id}" Type="${type.includes('/') ? type : relationshipType(type)}" Target="${target}"${external ? ' TargetMode="External"' : ''}/>`).join('') +
    '</Relationships>'
}

function contentTypes(mainPart: string, mainType: string, others = ''): string {
  return `${XML}<Types xmlns="${OFFICE}package/2006/content-types">` +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/><Default Extension="jpeg" ContentType="image/jpeg"/>' +
    `<Override PartName="/${mainPart}" ContentType="application/vnd.openxmlformats-officedocument.${mainType}.main+xml"/>${others}</Types>`
}

const CORE =
  `${XML}<cp:coreProperties xmlns:cp="${OFFICE}package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">` +
  '<dc:title>Bericht Hans Müller</dc:title><dc:creator>Dr. Eva Keller</dc:creator><cp:keywords>Müller</cp:keywords>' +
  '<cp:lastModifiedBy>Eva Keller</cp:lastModifiedBy></cp:coreProperties>'

const APP =
  `${XML}<Properties xmlns="${OFFICE}officeDocument/2006/extended-properties" xmlns:vt="${OFFICE}officeDocument/2006/docPropsVTypes">` +
  '<Template>Keller.dotm</Template><Manager>Eva Keller</Manager><Company>Praxis Keller</Company>' +
  '<TitlesOfParts><vt:vector size="1" baseType="lpstr"><vt:lpstr>Hans Müller</vt:lpstr></vt:vector></TitlesOfParts></Properties>'

export interface WordOptions {
  /** Content of <w:body>. */
  body: string
  /** More parts, or replacements for the usual ones. */
  files?: Files
}

export function wordFiles({ body, files = {} }: WordOptions): Files {
  return {
    '[Content_Types].xml': contentTypes('word/document.xml', 'wordprocessingml.document'),
    '_rels/.rels': relationships(['rId1', 'officeDocument', 'word/document.xml']),
    'word/document.xml': `${XML}<w:document ${WORD_NAMESPACES}><w:body>${body}</w:body></w:document>`,
    ...files,
  }
}

export const wordPart = (root: string, content: string): string => `${XML}<w:${root} ${WORD_NAMESPACES}>${content}</w:${root}>`

export const run = (text: string, properties = ''): string => `<w:r>${properties}<w:t>${text}</w:t></w:r>`
export const paragraph = (...content: string[]): string => `<w:p w:rsidR="00A1">${content.join('')}</w:p>`

/** A Word document with every place in which a name can hide. */
export function richWordFiles(embeddedWorkbook: Uint8Array): Files {
  const box = (text: string): string => `<w:txbxContent>${paragraph(run(text))}</w:txbxContent>`
  const body = [
    paragraph(run('Frau Anna Mül', '<w:rPr><w:b/></w:rPr>'), '<w:proofErr w:type="spellStart"/><w:bookmarkStart w:id="0" w:name="Anna_Müller"/>', run('ler'), run(' wohnt&#160;in &#x5A;ürich &amp; Bern.')),
    paragraph('<w:pPr><w:tabs><w:tab w:val="left" w:pos="100"/></w:tabs></w:pPr>', '<w:r><w:t>Name:</w:t><w:tab/><w:t>Hans</w:t><w:br/><w:t>Müller</w:t><w:noBreakHyphen/><w:t>Huber</w:t></w:r>'),
    paragraph(
      run('Vor dem Kasten '),
      '<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor><wp:docPr id="1" name="Kasten Müller" descr="Bild von Hans Müller" title="Titel Müller"/>' +
      `<wps:wsp><wps:cNvPr id="2" name="Form Müller"/><wps:txbx>${box('Kasten: Anna Müller')}</wps:txbx></wps:wsp></wp:anchor></w:drawing></mc:Choice>` +
      `<mc:Fallback><w:pict><v:shape alt="Kasten Müller"><v:textbox>${box('Kasten: Anna Müller')}</v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>`,
      run('danach'),
    ),
    paragraph(
      run('Diagnose von '), '<w:del w:id="5" w:author="Eva Keller" w:date="2024-01-01T00:00:00Z"><w:r><w:delText>Hans Müller</w:delText></w:r></w:del>',
      '<w:ins w:id="6" w:author="Eva Keller"><w:r><w:t>Anna Müller</w:t></w:r></w:ins>', run(' bleibt.'),
    ),
    paragraph(
      '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> HYPERLINK "mailto:hans.m%C3%BC</w:instrText></w:r>' +
      '<w:r><w:instrText>ller@example.org" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>',
      run('Mail an Müller'), '<w:r><w:fldChar w:fldCharType="end"/></w:r>',
      '<w:hyperlink r:id="rId9" w:tooltip="Webseite von Hans Müller">', run('Link'), '</w:hyperlink>',
      '<w:commentRangeStart w:id="0"/>', '<w:r><w:commentReference w:id="0"/></w:r>',
    ),
    '<w:sdt><w:sdtPr><w:alias w:val="Patient Müller"/><w:tag w:val="mueller"/><w:id w:val="12"/><w:dropDownList><w:listItem w:displayText="Anna Müller" w:value="Müller"/></w:dropDownList></w:sdtPr><w:sdtContent>' +
      paragraph(run('Auswahl')) + '</w:sdtContent></w:sdt>',
    '<w:tbl><w:tblPr/><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>' + paragraph(run('Nachname')) + '</w:tc><w:tc>' + paragraph(run('Vorname')) + '</w:tc></w:tr>' +
      '<w:tr><w:tc>' + paragraph(run('Müller')) + paragraph(run('geborene Huber')) + '</w:tc><w:tc><w:tbl><w:tr><w:tc>' + paragraph(run('innen')) + '</w:tc></w:tr></w:tbl>' + paragraph(run('Anna')) + '</w:tc></w:tr></w:tbl>',
    '<w:sectPr/>',
  ].join('')
  return wordFiles({
    body,
    files: {
      '[Content_Types].xml': contentTypes('word/document.xml', 'wordprocessingml.document', '<Override PartName="/docProps/thumbnail.jpeg" ContentType="image/jpeg"/>'),
      '_rels/.rels': relationships(
        ['rId1', 'officeDocument', 'word/document.xml'],
        ['rId2', `${OFFICE}package/2006/relationships/metadata/thumbnail`, 'docProps/thumbnail.jpeg'],
        ['rId3', `${OFFICE}package/2006/relationships/metadata/core-properties`, 'docProps/core.xml'],
      ),
      'word/_rels/document.xml.rels': relationships(
        ['rId1', 'chart', 'charts/chart1.xml'], ['rId9', 'hyperlink', 'https://example.org/team/hans%20m%C3%BCller?a=1&amp;b=2', true],
        ['rId10', 'attachedTemplate', 'file:///C:\\Users\\Hans%20M%C3%BCller\\Vorlage.dotx', true],
      ),
      'word/header1.xml': wordPart('hdr', paragraph(run('Patientin: Müller, Anna'))),
      'word/footer1.xml': wordPart('ftr', paragraph(run('Praxis Dr. Keller'))),
      'word/footnotes.xml': wordPart('footnotes', `<w:footnote w:id="1">${paragraph(run('Fussnote zu Müller'))}</w:footnote>`),
      'word/endnotes.xml': wordPart('endnotes', `<w:endnote w:id="1">${paragraph(run('Endnote zu Müller'))}</w:endnote>`),
      'word/comments.xml': wordPart('comments', `<w:comment w:id="0" w:author="Eva Keller" w:initials="EK">${paragraph(run('Bitte Müller anrufen'))}</w:comment>`),
      'word/people.xml': `${XML}<w15:people xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"><w15:person w15:author="Eva Keller"><w15:presenceInfo w15:providerId="AD" w15:userId="S::eva.keller@example.org::1"/></w15:person></w15:people>`,
      'word/settings.xml': wordPart('settings', '<w:docVars><w:docVar w:name="Patient" w:val="Hans Müller"/></w:docVars><w:rsids><w:rsid w:val="00A1"/></w:rsids>'),
      'word/styles.xml': wordPart('styles', '<w:style w:type="paragraph" w:styleId="a"><w:name w:val="heading 1"/></w:style><w:style w:customStyle="1" w:styleId="b"><w:name w:val="Briefkopf Keller"/></w:style>'),
      'word/glossary/document.xml': wordPart('glossaryDocument', `<w:docParts><w:docPart><w:docPartPr><w:name w:val="Gruss Keller"/></w:docPartPr><w:docPartBody>${paragraph(run('Freundliche Grüsse, Eva Keller'))}</w:docPartBody></w:docPart></w:docParts>`),
      'word/charts/chart1.xml': `${XML}<c:chartSpace xmlns:c="${OFFICE}drawingml/2006/chart" ${DRAWING}><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>Verlauf Mül</a:t></a:r><a:r><a:t>ler</a:t></a:r></a:p></c:rich></c:tx></c:title>` +
        '<c:ser><c:tx><c:strRef><c:f>Müller!$B$1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>Hans Müller</c:v></c:pt></c:strCache></c:strRef></c:tx>' +
        '<c:val><c:numRef><c:f>Müller!$B$2</c:f><c:numCache><c:pt idx="0"><c:v>12</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:chart></c:chartSpace>',
      'word/diagrams/data1.xml': `${XML}<dgm:dataModel xmlns:dgm="${OFFICE}drawingml/2006/diagram" ${DRAWING}><dgm:ptLst><dgm:pt><dgm:t><a:bodyPr/><a:p><a:r><a:t>Mutter: Anna Müller</a:t></a:r></a:p></dgm:t></dgm:pt></dgm:ptLst></dgm:dataModel>`,
      'word/embeddings/Microsoft_Excel_Worksheet.xlsx': embeddedWorkbook,
      'word/embeddings/oleObject1.bin': new Uint8Array([1, 2, 3]),
      '[trash]/0000.dat': new Uint8Array([1, 2]),
      'word/media/image1.png': new Uint8Array([137, 80, 78, 71]),
      'word/media/image2.emf': new Uint8Array([1, 0, 0, 0]),
      'customXml/item1.xml': `<b:Sources xmlns:b="http://example.org/b" Stil="Müller"><b:Last>Müller</b:Last><b:Year>2020</b:Year><b:Bild>${'QUJD'.repeat(1000)}</b:Bild></b:Sources>`,
      'docProps/core.xml': CORE,
      'docProps/app.xml': APP,
      'docProps/thumbnail.jpeg': new Uint8Array([255, 216, 255]),
    },
  })
}

export function workbookFiles(): Files {
  return {
    '[Content_Types].xml': contentTypes('xl/workbook.xml', 'spreadsheetml.sheet'),
    '_rels/.rels': relationships(['rId1', 'officeDocument', 'xl/workbook.xml']),
    'xl/workbook.xml': `${XML}<workbook ${SHEET}><sheets><sheet name="Übersicht" sheetId="1" r:id="rId1"/><sheet name="Müller" sheetId="2" r:id="rId2"/><sheet name="Hans Müller" sheetId="3" r:id="rId3"/></sheets>` +
      '<definedNames><definedName name="_xlnm.Print_Area" localSheetId="1">Müller!$A$1:$B$2</definedName><definedName name="Werte_Müller">\'Hans Müller\'!$A$1</definedName><definedName name="Slicer_Müller">#N/A</definedName></definedNames></workbook>',
    'xl/_rels/workbook.xml.rels': relationships(
      ['rId1', 'worksheet', 'worksheets/sheet1.xml'], ['rId2', 'worksheet', 'worksheets/sheet2.xml'], ['rId3', 'worksheet', '/xl/worksheets/sheet3.xml'],
      ['rId4', 'sharedStrings', 'sharedStrings.xml'],
    ),
    'xl/sharedStrings.xml': `${XML}<sst ${SHEET} count="9" uniqueCount="8"><si><t>Nachname</t></si><si><t>Vorname</t></si><si><r><t>Mül</t></r><r><rPr><b/></rPr><t xml:space="preserve">ler </t></r></si>` +
      '<si><t>Anna</t><rPh sb="0" eb="1"><t>Lautschrift</t></rPh><phoneticPr fontId="1"/></si><si><t>Zeile_x000D_\nMüller</t></si><si><t/></si><si><t>Unbenutzt Müller</t></si><si><t>Dr. Müller</t></si></sst>',
    'xl/worksheets/sheet1.xml': `${XML}<worksheet ${SHEET}><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>7</v></c></row>` +
      '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>3</v></c><c r="C2"><v>42</v></c></row><row r="3"><c t="s"><v>2</v></c><c t="inlineStr"><is><t>Hans Müller</t></is></c><c r="C3" t="str"><f>CONCATENATE("Frau ",Müller!A1,"&amp; Müller ""Hansi""")</f><v>Frau Müller</v></c></row>' +
      '<row r="4"><c r="A4"><f>SUM(\'Hans Müller\'!A1:A3)+Müller!B2+Werte_Müller+Tabelle_1[[#This Row],[Dr. Müller]]+#REF!</f><v>1</v></c></row></sheetData>' +
      '<dataValidations count="1"><dataValidation type="list" sqref="A9" promptTitle="Wahl" prompt="Müller wählen"><formula1>"Müller,Huber"</formula1></dataValidation></dataValidations>' +
      '<hyperlinks><hyperlink ref="A1" location="\'Hans Müller\'!A1" display="Zu Müller"/></hyperlinks>' +
      '<headerFooter><oddHeader>&amp;L&amp;"Arial,Fett"&amp;12Müller Hans&amp;RSeite &amp;P von &amp;N</oddHeader></headerFooter><tableParts count="1"><tablePart r:id="rId1"/></tableParts></worksheet>',
    'xl/worksheets/_rels/sheet1.xml.rels': relationships(['rId1', 'table', '../tables/table1.xml'], ['rId2', 'comments', '../comments1.xml']),
    'xl/worksheets/sheet2.xml': `${XML}<worksheet ${SHEET}><sheetData><row r="1"><c r="A1" t="s"><v>4</v></c></row></sheetData></worksheet>`,
    'xl/worksheets/sheet3.xml': `${XML}<worksheet ${SHEET}><sheetData/></worksheet>`,
    'xl/tables/table1.xml': `${XML}<table xmlns="${OFFICE}spreadsheetml/2006/main" id="1" name="Tabelle_1" displayName="Tabelle_1" ref="A1:C3"><tableColumns count="3"><tableColumn id="1" name="Nachname"/><tableColumn id="2" name="Vorname"/><tableColumn id="3" name="Dr. Müller"/></tableColumns></table>`,
    'xl/comments1.xml': `${XML}<comments ${SHEET}><authors><author>Eva Keller</author></authors><commentList><comment ref="A1" authorId="0"><text><r><t>Eva Keller:</t></r><r><t xml:space="preserve">\nMüller fragen</t></r></text></comment></commentList></comments>`,
    'xl/persons/person.xml': `${XML}<personList xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments"><person displayName="Eva Keller" id="{1}" userId="eva.keller@example.org" providerId="AD"/></personList>`,
    'xl/threadedComments/threadedComment1.xml': `${XML}<ThreadedComments xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments"><threadedComment ref="A1" personId="{1}" id="{2}"><text>Müller: @Eva Keller bitte prüfen</text><mentions><mention mentionpersonId="{1}" mentionId="{3}" startIndex="8" length="11"/></mentions></threadedComment></ThreadedComments>`,
    'xl/pivotCache/pivotCacheDefinition1.xml': `${XML}<pivotCacheDefinition ${SHEET} refreshedBy="Eva Keller"><cacheSource type="worksheet"><worksheetSource ref="A1:B2" sheet="Hans Müller"/></cacheSource><cacheFields count="1"><cacheField name="Nachname"><sharedItems count="1"><s v="Müller"/></sharedItems></cacheField></cacheFields></pivotCacheDefinition>`,
    'xl/slicerCaches/slicerCache1.xml': `${XML}<slicerCacheDefinition xmlns="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main" name="Slicer_Müller" sourceName="Müller"/>`,
    'xl/slicers/slicer1.xml': `${XML}<slicers xmlns="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"><slicer name="Auswahl" cache="Slicer_Müller" caption="Auswahl Müller"/></slicers>`,
    'xl/drawings/drawing1.xml': `${XML}<xdr:wsDr xmlns:xdr="${OFFICE}drawingml/2006/spreadsheetDrawing" ${DRAWING}><xdr:sp><xdr:nvSpPr><xdr:cNvPr id="1" name="Feld Müller"/></xdr:nvSpPr><xdr:txBody><a:p><a:r><a:t>Hans </a:t></a:r><a:r><a:t>Müller</a:t></a:r><a:br/><a:r><a:t>Zeile 2</a:t></a:r></a:p></xdr:txBody></xdr:sp></xdr:wsDr>`,
    'docProps/core.xml': CORE,
  }
}

export function presentationFiles(): Files {
  const namespaces = `xmlns:p="${OFFICE}presentationml/2006/main" ${DRAWING}`
  const text = (content: string): string => `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Titel Müller" descr="Foto Müller"/></p:nvSpPr><p:txBody><a:bodyPr/><a:p>${content}</a:p></p:txBody></p:sp>`
  return {
    '[Content_Types].xml': contentTypes('ppt/presentation.xml', 'presentationml.presentation'),
    '_rels/.rels': relationships(['rId1', 'officeDocument', 'ppt/presentation.xml']),
    'ppt/presentation.xml': `${XML}<p:presentation ${namespaces}><p:sldIdLst/></p:presentation>`,
    'ppt/slides/slide1.xml': `${XML}<p:sld ${namespaces}><p:cSld><p:spTree>${text('<a:r><a:t>Fall </a:t></a:r><a:r><a:t>Mül</a:t></a:r><a:r><a:t>ler</a:t></a:r><a:br/><a:fld type="slidenum"><a:t>1</a:t></a:fld>')}` +
      '<p:graphicFrame><a:tbl><a:tr><a:tc><a:txBody><a:p><a:r><a:t>Name</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>Hans Müller</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl></p:graphicFrame></p:spTree></p:cSld></p:sld>',
    'ppt/slides/slide10.xml': `${XML}<p:sld ${namespaces}><p:cSld><p:spTree>${text('<a:r><a:t>Zehnte</a:t></a:r>')}</p:spTree></p:cSld></p:sld>`,
    'ppt/slides/slide2.xml': `${XML}<p:sld ${namespaces}><p:cSld><p:spTree>${text('<a:r><a:t>Zweite</a:t></a:r>')}</p:spTree></p:cSld></p:sld>`,
    'ppt/notesSlides/notesSlide1.xml': `${XML}<p:notes ${namespaces}><p:cSld><p:spTree>${text('<a:r><a:t>Notiz zu Anna Müller</a:t></a:r>')}</p:spTree></p:cSld></p:notes>`,
    'ppt/slideLayouts/slideLayout1.xml': `${XML}<p:sldLayout ${namespaces}><p:cSld name="Titelfolie"><p:spTree>${text('<a:r><a:t>Praxis Keller</a:t></a:r>')}</p:spTree></p:cSld></p:sldLayout>`,
    'ppt/comments/comment1.xml': `${XML}<p:cmLst ${namespaces}><p:cm authorId="0"><p:pos x="1" y="2"/><p:text>Müller nachfragen</p:text></p:cm></p:cmLst>`,
    'ppt/commentAuthors.xml': `${XML}<p:cmAuthorLst ${namespaces}><p:cmAuthor id="0" name="Eva Keller" initials="EK" lastIdx="1" clrIdx="0"/></p:cmAuthorLst>`,
    'docProps/app.xml': APP,
  }
}

const ODF = 'urn:oasis:names:tc:opendocument:xmlns:'
const ODF_NAMESPACES =
  `xmlns:office="${ODF}office:1.0" xmlns:text="${ODF}text:1.0" xmlns:table="${ODF}table:1.0" xmlns:draw="${ODF}drawing:1.0" ` +
  `xmlns:svg="${ODF}svg-compatible:1.0" xmlns:meta="${ODF}meta:1.0" xmlns:config="${ODF}config:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xlink="http://www.w3.org/1999/xlink"`

function odfFiles(type: string, content: string, manifestEntries = ''): Files {
  return {
    mimetype: `application/vnd.oasis.opendocument.${type}`,
    'Thumbnails/thumbnail.png': new Uint8Array([137, 80, 78, 71]),
    'content.xml': `${XML}<office:document-content ${ODF_NAMESPACES}><office:body>${content}</office:body></office:document-content>`,
    'meta.xml': `${XML}<office:document-meta ${ODF_NAMESPACES}><office:meta><meta:initial-creator>Eva Keller</meta:initial-creator><dc:creator>Eva Keller</dc:creator><dc:title>Bericht Müller</dc:title><meta:user-defined meta:name="Patient">Hans Müller</meta:user-defined></office:meta></office:document-meta>`,
    'META-INF/manifest.xml': `${XML}<manifest:manifest xmlns:manifest="${ODF}manifest:1.0"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.${type}"/><manifest:file-entry manifest:full-path="Thumbnails/thumbnail.png" manifest:media-type="image/png"/>${manifestEntries}</manifest:manifest>`,
  }
}

export function textDocumentFiles(): Files {
  return {
    ...odfFiles('text', '<office:text><text:tracked-changes><text:changed-region><text:deletion><office:change-info><dc:creator>Eva Keller</dc:creator><dc:date>2024-01-01</dc:date></office:change-info><text:p>Gelöscht: Hans Müller</text:p></text:deletion></text:changed-region></text:tracked-changes>' +
      '<text:h>Bericht <text:span text:style-name="T1">Mül</text:span><text:span>ler</text:span></text:h>' +
      '<text:p>Hans<text:s text:c="3"/>Müller<text:tab/>geb.<text:line-break/>1960<office:annotation><dc:creator>Eva Keller</dc:creator><dc:date>2024-01-01</dc:date><text:p>Kommentar zu Müller</text:p></office:annotation> in\n   Bern' +
      '<text:note><text:note-citation>1</text:note-citation><text:note-body><text:p>Fussnote Müller</text:p></text:note-body></text:note>.</text:p>' +
      '<text:p><draw:frame draw:name="Rahmen Müller"><draw:text-box><text:p>Kasten Müller</text:p></draw:text-box><svg:title>Bild Müller</svg:title></draw:frame><text:a xlink:href="mailto:hans.m%C3%BCller@example.org">Mail</text:a><text:a xlink:href="./Object 1">Objekt</text:a></text:p>' +
      '<table:table table:name="Personen Müller"><table:table-row><table:table-cell table:number-columns-spanned="2"><text:p>Name</text:p></table:table-cell><table:covered-table-cell/><table:table-cell><text:p>Hans Müller</text:p></table:table-cell></table:table-row></table:table></office:text>'),
    'styles.xml': `${XML}<office:document-styles ${ODF_NAMESPACES}><office:master-styles><text:p>Kopfzeile Müller</text:p></office:master-styles></office:document-styles>`,
  }
}

export function spreadsheetFiles(): Files {
  return {
    ...odfFiles('spreadsheet', '<office:spreadsheet><table:table table:name="Müller"><table:table-row table:number-rows-repeated="3"><table:table-cell table:number-columns-repeated="2"/><table:table-cell table:formula="of:=[$\'Hans Müller\'.A1]&amp;&quot; Frau Müller&quot;+SUM([.A1:.B2])+[Müller.C3]"><text:p>Hans</text:p><text:p>Müller</text:p></table:table-cell></table:table-row>' +
      '<table:table-row><table:table-cell><text:p>Ende</text:p></table:table-cell></table:table-row></table:table><table:table table:name="Hans Müller"/>' +
      '<table:named-expressions><table:named-range table:name="Werte" table:base-cell-address="$Müller.$A$1" table:cell-range-address="$\'Hans Müller\'.$A$1:.$B$2"/></table:named-expressions></office:spreadsheet>'),
    'settings.xml': `${XML}<office:document-settings ${ODF_NAMESPACES}><office:settings><config:config-item-map-named config:name="Tables"><config:config-item-map-entry config:name="Hans Müller"/></config:config-item-map-named><config:config-item config:name="ActiveTable" config:type="string">Müller</config:config-item><config:config-item config:name="Zoom" config:type="int">100</config:config-item></office:settings></office:document-settings>`,
  }
}
