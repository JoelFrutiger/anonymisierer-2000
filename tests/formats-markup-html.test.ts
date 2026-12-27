import iconv from 'iconv-lite'
import { describe, expect, it } from 'vitest'
import { openHtml } from '../src/core/formats/html'
import { expectRoundTrip, findBlock, noEdits, replacing, textsOf } from './helpers/markup'

const utf8 = (text: string): Uint8Array => Buffer.from(text, 'utf8')

async function rendered(html: string, names: Record<string, string>): Promise<string> {
  const document = await openHtml(utf8(html))
  return Buffer.from((await document.render(replacing(names))).bytes).toString('utf8')
}

const PAGE = `<!DOCTYPE html>
<html lang="de"><head><meta charset="utf-8"><title>Bericht M&uuml;ller</title>
<meta name="author" content="Eva Keller"><meta name="description" content="Bericht zu Müller"><meta name=viewport content="width=device-width">
<style>.Müller { color: red }</style><script>const name = "Müller < 3"; if (a<b) {}</script></head>
<body><!-- Entwurf Keller -->
<h1>Frau <b>Mül</b><i>ler</i></h1>
<p>Zeile eins<br>Hans
   Müller wohnt in <a href="mailto:hans.m%C3%BCller@example.org" title="Mail an &quot;Müller&quot;">Bern</a>.</p>
<ul><li>Müller<li>Huber</ul>
<table><tr><th rowspan=2>Name<th>Vorname<tr><td>Anna</table>
<input value="Müller" placeholder='Name wie "Huber"'><img src=müller.jpg alt=Müller>
<img src="data:image/png;base64,AAAA"><pre>Name:  Müller
Ort:   Bern</pre>
<textarea><b>Müller</b></textarea></body></html>
`

describe('HTML', () => {
  it('finds texts, properties, attributes and comments', async () => {
    const document = await openHtml(utf8(PAGE))
    expect(textsOf(document, 'body').map((text) => text.trim())).toEqual([
      'Bericht Müller', 'Frau Müller', 'Zeile eins\nHans Müller wohnt in Bern.', 'Müller', 'Huber', 'Name', 'Vorname', 'Anna',
      'Name:  Müller\nOrt:   Bern', '<b>Müller</b>',
    ])
    expect(textsOf(document, 'author')).toEqual(['Eva Keller'])
    expect(textsOf(document, 'meta')).toEqual([
      'Bericht zu Müller', ' Entwurf Keller ', 'mailto:hans.müller@example.org', 'Mail an "Müller"', 'Müller', 'Name wie "Huber"', 'müller.jpg', 'Müller',
    ])
    expect(document.warnings).toEqual([
      '1 Bild wurde unverändert übernommen – bitte auf Namen prüfen.',
      'Die Skripte der Seite wurden unverändert übernommen – bitte auf Namen prüfen.',
    ])
  })

  it('gives cells their column even below a cell over several rows', async () => {
    const document = await openHtml(utf8(PAGE))
    expect(findBlock(document, 'Vorname').cell).toEqual({ table: 0, row: 0, col: 1 })
    expect(document.blocks.find(({ text }) => text.trim() === 'Anna')!.cell).toEqual({ table: 0, row: 1, col: 1 })
  })

  it('returns the same bytes without edits', async () => {
    const bytes = utf8(PAGE)
    expect((await (await openHtml(bytes)).render(noEdits)).bytes).toBe(bytes)
  })

  it('reads back exactly what it wrote', async () => {
    await expectRoundTrip(openHtml, utf8(PAGE))
  })

  it('changes only the names', async () => {
    expect(await rendered(PAGE, { 'Hans Müller': 'Urs Frei', 'hans.müller': 'urs.frei', Müller: 'Frei', müller: 'frei' })).toBe(
      PAGE.replace('M&uuml;ller', 'Frei').replace('zu Müller', 'zu Frei').replace('<b>Mül</b><i>ler</i>', '<b>Frei</b><i></i>')
        .replace('Hans\n   Müller', 'Urs Frei').replace('hans.m%C3%BCller', 'urs.frei').replace('&quot;Müller', '&quot;Frei')
        .replace('<li>Müller', '<li>Frei').replace('value="Müller"', 'value="Frei"').replace('müller.jpg alt=Müller', 'frei.jpg alt=Frei')
        .replace('Name:  Müller', 'Name:  Frei').replace('<textarea><b>Müller', '<textarea><b>Frei'),
    )
  })

  it('changes ids together with the links and labels that refer to them', async () => {
    const html = (name: string): string => `<h2 id="Hans-${name}">x</h2><a href="#Hans-${name}">x</a><label for=${name}>x</label><input id=${name} aria-labelledby="Hans-${name}">`
    expect(await rendered(html('Müller'), { Müller: 'Frei' })).toBe(html('Frei'))
    expect(textsOf(await openHtml(utf8(html('Müller'))), 'meta')).toEqual(['#Hans-Müller'])
  })

  it('finds names in links that stand in the text', async () => {
    const html = (name: string): string => `<a href="https://x.ch/${name}%20Hans">https://x.ch/${name}%20Hans</a> (50%)`
    expect(await rendered(html('M%C3%BCller'), { Müller: 'Frei' })).toBe(html('Frei'))
  })

  it('escapes what a value without quotes cannot contain', async () => {
    const html = await rendered('<img alt=Müller>', { Müller: 'Li "X" O\'Brien' })
    expect(html).toBe('<img alt=Li&#32;&quot;X&quot;&#32;O&#39;Brien>')
    expect(textsOf(await openHtml(utf8(html)))).toEqual(['Li "X" O\'Brien'])
  })

  it('reads entities without a semicolon like a browser', async () => {
    expect(textsOf(await openHtml(utf8('<p>M&uumlller &amp Co &unknown; &#228; &#8364 &#150; AT&T</p><a href="?a=1&copy=2">x</a>'))))
      .toEqual(['Müller & Co &unknown; ä € – AT&T', '?a=1&copy=2', 'x'])
  })
})

describe('HTML from Word', () => {
  const page = '<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta http-equiv=Content-Type content="text/html; charset=windows-1252">' +
    '<!--[if gte mso 9]><xml><o:DocumentProperties><o:Author>Eva Keller</o:Author><o:LastAuthor>Eva Keller</o:LastAuthor><o:Subject>Müller</o:Subject></o:DocumentProperties></xml><![endif]--></head>' +
    '<body><p class=MsoNormal>Frau <span style=\'mso-spacerun:yes\'>Mül</span>ler<o:p></o:p></p>' +
    '<![if !supportLists]>1.<![endif]><ins cite="mailto:Hans%20M%FCller" datetime="2024">neu</ins>' +
    '<!--[if gte vml 1]><v:shape alt="Foto Müller"><v:imagedata src="image001.jpg" o:title="Müller"/></v:shape><![endif]-->' +
    '<a style=\'mso-comment-author:"Eva Keller"\'>K</a>' +
    '<span style="mso-bookmark:Hans_Müller"></span><span style="mso-bookmark:_Toc12"></span><v:shape id="Form_x0020_Müller"/><v:shape id="_x0000_s1026"/></body></html>'
  const bytes = iconv.encode(page, 'windows-1252')

  it('reads conditional comments and empties the author', async () => {
    const document = await openHtml(bytes)
    expect(textsOf(document)).toEqual([
      'Müller', 'Frau Müller', '1.neu', 'mailto:Hans Müller', 'Foto Müller', 'image001.jpg', 'Müller', 'Eva Keller', 'K', 'Hans_Müller', 'Form Müller',
    ])
    const result = iconv.decode(Buffer.from((await document.render(noEdits)).bytes), 'windows-1252')
    expect(result).toBe(page.replace('<o:Author>Eva Keller', '<o:Author>').replace('<o:LastAuthor>Eva Keller', '<o:LastAuthor>'))
  })

  it('removes the encoded copy of a drawing if something is replaced', async () => {
    const drawing = (name: string, copy: string): string => `<!--[if gte vml 1]><v:shape alt="Foto ${name}"${copy}><o:signatureline o:suggestedsigner="Dr. ${name}"/></v:shape><![endif]-->`
    const copy = ' o:gfxdata="UEsDBBQABgAI"'
    expect(await rendered(drawing('Müller', copy), { Müller: 'Frei' })).toBe(drawing('Frei', ' '))
    expect(await rendered(drawing('Müller', copy), {  Huber: 'Frei' })).toBe(drawing('Müller', copy))
  })

  it('writes the same charset, and entities for all other characters', async () => {
    const { bytes: changed } = await (await openHtml(bytes)).render(replacing({ Müller: 'Žižović-Böhm' }))
    const result = iconv.decode(Buffer.from(changed), 'windows-1252')
    expect(result).toContain("<span style='mso-spacerun:yes'>Žižovi&#263;-Böhm</span>")
    expect(textsOf(await openHtml(changed))).toContain('Frau Žižović-Böhm')
  })
})

describe('HTML charsets', () => {
  const names = { Müller: 'Böhm' }

  it('uses entities if the page has no umlauts and no charset', async () => {
    expect(await rendered('<p>Mueller</p>', { Mueller: 'Böhm' })).toBe('<p>B&#246;hm</p>')
  })

  it('guesses windows-1252 and keeps UTF-8 and UTF-16', async () => {
    for (const encoding of ['windows-1252', 'utf8'] as const) {
      const { bytes } = await (await openHtml(iconv.encode('<p>Frau Müller</p>', encoding))).render(replacing(names))
      expect(iconv.decode(Buffer.from(bytes), encoding)).toBe('<p>Frau Böhm</p>')
    }
    const utf16 = iconv.encode('<p>Frau Müller</p>', 'utf-16le', { addBOM: true })
    const { bytes } = await (await openHtml(utf16)).render(replacing(names))
    expect(iconv.decode(Buffer.from(bytes), 'utf-16le')).toBe('<p>Frau Böhm</p>')
    expect(bytes[0]).toBe(0xff)
  })

  it('believes the bytes more than a wrong declaration', async () => {
    const document = await openHtml(utf8('<meta charset="iso-8859-1"><p>Müller</p>'))
    findBlock(document, 'Müller')
  })
})

describe('malformed HTML', () => {
  it.each([
    ['1 < 2 & Müller > 3', '1 < 2 & Müller > 3'],
    ['<p>Müller', 'Müller'],
    ['<p Müller', '<p Müller'],
    ['<a title="Müller>x</a> y', '<a title="Müller>x y'],
    ['</p></div>Müller</span></td>', 'Müller'],
    ['<!-- Müller', '<!-- Müller'],
    ['<script>var a = "Müller"', 'var a = "Müller"'],
    ['<td>Müller<td>Huber', 'Müller'],
    ['<title>Müller<p>x', 'Müller'],
    ['<', '<'],
  ])('%s', async (html, text) => {
    const document = await openHtml(utf8(html))
    findBlock(document, text)
    await expectRoundTrip(openHtml, utf8(html), replacing({ Müller: 'Frei' }))
  })

  it('takes linear time', async () => {
    for (const piece of ['<', '<a ', '<!--', '<a b="', "<a b='<c d=\"", '<script>', '</', '&', '<?', '<!doctype [']) {
      const start = performance.now()
      await openHtml(utf8(piece.repeat(200_000)))
      expect(performance.now() - start, piece).toBeLessThan(1500)
    }
  })
})
