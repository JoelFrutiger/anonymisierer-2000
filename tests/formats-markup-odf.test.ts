import { describe, expect, it } from 'vitest'
import { openOdf } from '../src/core/formats/odf'
import {
  expectIdentity, expectRoundTrip, findBlock, noEdits, replacing, textsOf, unzip, utf8Of, zip,
} from './helpers/markup'
import { spreadsheetFiles, textDocumentFiles } from './helpers/markup-fixtures'

describe('OpenDocument text', () => {
  it('joins spans and keeps notes, comments and frames apart', async () => {
    const document = await openOdf(zip(textDocumentFiles()))
    expect(textsOf(document, 'body')).toEqual([
      'Gelöscht: Hans Müller', 'Bericht Müller', 'Hans   Müller\tgeb.\n1960 in Bern.', 'Kommentar zu Müller', 'Fussnote Müller',
      'MailObjekt', 'Kasten Müller', 'Name', 'Hans Müller', 'Kopfzeile Müller',
    ])
    expect(textsOf(document, 'author')).toEqual(['Eva Keller', 'Eva Keller'])
    expect(textsOf(document, 'meta')).toEqual([
      'Rahmen Müller', 'Bild Müller', 'mailto:hans.müller@example.org', 'Personen Müller', 'Bericht Müller', 'Hans Müller', 'Patient',
    ])
  })

  it('counts a cell over several columns once', async () => {
    const document = await openOdf(zip(textDocumentFiles()))
    expect(findBlock(document, 'Name').cell).toEqual({ table: 0, row: 0, col: 0 })
    expect(findBlock(document, 'Hans Müller', 'body').cell).toEqual({ table: 0, row: 0, col: 1 })
  })

  it('empties the authors and removes the preview, but changes nothing else', async () => {
    const bytes = zip(textDocumentFiles())
    const document = await openOdf(bytes)
    await expectIdentity(document, bytes, ['META-INF/manifest.xml', 'Thumbnails/thumbnail.png', 'meta.xml'])
    const rendered = await document.render(noEdits)
    expect(rendered.extension).toBe('.odt')
    expect(utf8Of(rendered.bytes, 'META-INF/manifest.xml')).not.toContain('Thumbnails')
    expect(utf8Of(rendered.bytes, 'META-INF/manifest.xml')).toContain('manifest:full-path="/"')
    expect(utf8Of(rendered.bytes, 'meta.xml')).toContain('<meta:initial-creator></meta:initial-creator><dc:creator></dc:creator>')
  })

  it('keeps the mimetype first and uncompressed', async () => {
    const document = await openOdf(zip(textDocumentFiles()))
    const { bytes } = await document.render(replacing({ Müller: 'Meier' }))
    const head = Buffer.from(bytes.subarray(0, 100)).toString('latin1')
    expect(head.slice(30)).toMatch(/^mimetypeapplication\/vnd\.oasis\.opendocument\.text/)
    expect(Object.keys(unzip(bytes))[0]).toBe('mimetype')
  })

  it('writes names over several spans, with white space between them', async () => {
    const document = await openOdf(zip(textDocumentFiles()))
    const { bytes } = await document.render(({ text }) => {
      const start = text.indexOf('Müller')
      return start < 0 ? [] : [{ start, end: start + 6, text: 'Li & Co' }]
    })
    const content = utf8Of(bytes, 'content.xml')
    expect(content).toContain('<text:span text:style-name="T1">Li &amp; Co</text:span><text:span></text:span>')
    expect(content).toContain('Hans<text:s text:c="3"/>Li &amp; Co<text:tab/>')
    expect(content).toContain('</office:annotation> in\n   Bern<text:note>')
  })

  it('reads back exactly what it wrote', async () => {
    await expectRoundTrip(openOdf, zip(textDocumentFiles()))
  })

  it('finds names in lists, content controls, styles and the path of the template', async () => {
    const files = textDocumentFiles()
    const loext = 'xmlns:loext="urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0"'
    const content = (name: string): string => `<text:p text:style-name="Briefkopf_20_${name}" ${loext}>` +
      `<text:drop-down><text:label text:value="Dr. ${name}"/></text:drop-down><loext:content-control loext:alias="Arzt ${name}">` +
      `<loext:list-item loext:display-text="${name}" loext:value="${name}"/>x</loext:content-control></text:p>`
    const styles = (name: string): string => `<style:style xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" style:name="Briefkopf_20_${name}" style:parent-style-name="Standard"/>`
    const template = (href: string): string => `<meta:template xlink:type="simple" xlink:href="${href}"/>`
    const insert = (part: string, before: string, text: string): void => {
      files[part] = (files[part] as string).replace(before, text + before)
    }
    insert('content.xml', '</office:text>', content('Müller'))
    insert('styles.xml', '</office:master-styles>', styles('Müller'))
    insert('meta.xml', '</office:meta>', template('../../../Users/annakeller/Vorlage%20M%C3%BCller.ott'))
    const { bytes } = await (await openOdf(zip(files))).render(replacing({ Müller: 'Frei' }))
    expect(utf8Of(bytes, 'content.xml')).toContain(content('Frei'))
    expect(utf8Of(bytes, 'styles.xml')).toContain(styles('Frei'))
    expect(utf8Of(bytes, 'meta.xml')).toContain(template('Vorlage%20Frei.ott'))
  })

  it('rejects encrypted and foreign files', async () => {
    const files = textDocumentFiles()
    files['META-INF/manifest.xml'] = (files['META-INF/manifest.xml'] as string).replace(
      '<manifest:file-entry manifest:full-path="/"', '<manifest:file-entry manifest:full-path="content.xml"><manifest:encryption-data/></manifest:file-entry><manifest:file-entry manifest:full-path="/"',
    )
    await expect(openOdf(zip(files))).rejects.toThrow('mit einem Passwort geschützt')
    await expect(openOdf(zip({ mimetype: 'text/plain' }))).rejects.toThrow('kein gültiges OpenDocument-Dokument')
  })
})

describe('OpenDocument spreadsheet', () => {
  it('knows the position of cells although empty rows are repeated', async () => {
    const document = await openOdf(zip(spreadsheetFiles()))
    expect(findBlock(document, 'Hans').cell).toEqual({ table: 0, row: 0, col: 2 })
    expect(findBlock(document, 'Müller', 'body').cell).toEqual({ table: 0, row: 0, col: 2 })
    expect(findBlock(document, 'Ende').cell).toEqual({ table: 0, row: 3, col: 0 })
    findBlock(document, ' Frau Müller')
  })

  it('keeps references to renamed sheets intact', async () => {
    const document = await openOdf(zip(spreadsheetFiles()))
    const { bytes, extension } = await document.render(replacing({ 'Hans Müller': "Urs d'Arc", Müller: 'Frei-Graf' }))
    expect(extension).toBe('.ods')
    const content = utf8Of(bytes, 'content.xml')
    expect(content).toContain(
      'table:formula="of:=[$&#39;Urs d&#39;&#39;Arc&#39;.A1]&amp;&quot; Frau Frei-Graf&quot;+SUM([.A1:.B2])+[&#39;Frei-Graf&#39;.C3]"',
    )
    expect(content).toContain('table:base-cell-address="$&#39;Frei-Graf&#39;.$A$1"')
    const settings = utf8Of(bytes, 'settings.xml')
    expect(settings).toContain('config:type="string">Frei-Graf</config:config-item>')
    expect(settings).toContain('config:name="Urs d&#39;Arc"')
  })

  it('finds names in references to other files and to tables that are missing', async () => {
    const files = spreadsheetFiles()
    const cell = (file: string, table: string): string => `<table:table-cell table:formula="of:=['file:///C:/Patienten/${file}.ods'#$Tabelle1.A1]+[$${table}.B2]"/>`
    files['content.xml'] = (files['content.xml'] as string).replace('</table:table-row>', `${cell('Huber', 'Huber')}</table:table-row>`)
    const document = await openOdf(zip(files))
    findBlock(document, 'file:///C:/Patienten/Huber.ods')
    const content = utf8Of((await document.render(replacing({ Huber: 'Frei-Graf' }))).bytes, 'content.xml')
    expect(content).toContain(cell('Frei-Graf', "'Frei-Graf'").replaceAll("'", '&#39;'))
  })

  it('changes nothing without edits and reads back what it wrote', async () => {
    const bytes = zip(spreadsheetFiles())
    await expectIdentity(await openOdf(bytes), bytes, ['META-INF/manifest.xml', 'Thumbnails/thumbnail.png', 'meta.xml'])
    await expectRoundTrip(openOdf, bytes)
  })
})
