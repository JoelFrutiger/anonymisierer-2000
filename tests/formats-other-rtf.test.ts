import { describe, expect, it } from 'vitest'
import { openRtf } from '../src/core/formats/rtf'
import { DocumentError } from '../src/core/types'
import { hostWithoutPdf as host, latin1, noEdits, replaceWords, textsOf } from './helpers/other-formats'

const WORD = String.raw`{\rtf1\ansi\ansicpg1252\uc1 \deff0{\fonttbl{\f0\froman\fcharset0\fprq2{\*\panose 02020603050405020304}Times New Roman{\*\falt Times};}
{\f1\fswiss\fcharset238 Arial CE;}{\f2\fnil\fcharset2 Symbol;}}{\colortbl;\red0\green0\blue0;}
{\stylesheet{\ql \fs24 \snext0 Normal;}{\*\cs10 \additive Default Paragraph Font;}}
{\*\revtbl {Unknown;}{Ruth Zbinden;}}{\*\generator Msftedit 5.41;}
{\info{\title Bericht M\'fcller}{\author Ruth Zbinden}{\operator rz}{\*\company Praxis Zbinden}{\creatim\yr2024\mo1\dy2}}
{\header \pard\plain Vertraulich \endash  Hans M\'fcller\par}
\pard\plain \fs24 Herr {\b\insrsid123 Ha}{\insrsid124 ns M}\'fcller wohnt in Z\u252\'fcrich.\par
\pard {\field{\*\fldinst {\insrsid1  HYPERLINK "mailto:hans.}{mueller@example.ch" }}{\fldrslt {\ul Hans}}} M\'fcller\line Tel.\~044\par
Text{\footnote \pard\plain {\super\chftn} Mutter: Rosa M\'fcller} nach der Note.{\*\atnid RZ}{\*\atnauthor Ruth Zbinden}{\*\annotation \pard Hans fragen\par}\par
\f1 Vater: Milan \'8aimi\'e6\f0 , {\f2\'b7} Ende\par
\trowd\cellx100\cellx200\pard\intbl Name\cell Hans\par M\'fcller\cell\row
\trowd\cellx100\cellx200\pard\intbl {Ort\cell Bern\cell}\row
\pard danach\par
{\*\shppict{\pict{\*\picprop{\sp{\sn wzDescription}{\sv Foto Hans M\'fcller}}{\sp{\sn fLine}{\sv 0}}}\pngblip ffd8ffe000}}{\nonshppict{\pict\wmetafile8 0102}}
{\*\unbekannt {Hans}{Rosa}}
\par}`.replaceAll('\n', '\r\n')

async function edited(source: string, replacements: Record<string, string>): Promise<string> {
  const { bytes } = await (await openRtf(latin1(source), host)).render(replaceWords(replacements))
  return Buffer.from(bytes).toString('latin1')
}

describe('RTF as written by Word', () => {
  it('lists all text, joined over formatting', async () => {
    const document = await openRtf(latin1(WORD), host)
    expect(document.blocks.map(({ kind, text, cell }) => (cell ? [kind, text, cell.table, cell.row, cell.col] : [kind, text]))).toEqual([
      ['author', 'Ruth Zbinden'],
      ['meta', 'Bericht Müller'],
      ['author', 'Ruth Zbinden'],
      ['author', 'rz'],
      ['meta', 'Praxis Zbinden'],
      ['body', 'Vertraulich – Hans Müller'],
      ['body', 'Herr Hans Müller wohnt in Zürich.'],
      ['meta', ' HYPERLINK "mailto:hans.mueller@example.ch" '],
      ['body', 'Hans Müller\nTel.\u00a0044'],
      ['body', ' Mutter: Rosa Müller'],
      ['author', 'RZ'],
      ['author', 'Ruth Zbinden'],
      ['body', 'Hans fragen'],
      ['body', 'Text nach der Note.'],
      ['body', 'Vater: Milan Šimić, · Ende'],
      ['body', 'Name', 0, 0, 0],
      ['body', 'Hans', 0, 0, 1],
      ['body', 'Müller', 0, 0, 1],
      ['body', 'Ort', 0, 1, 0],
      ['body', 'Bern', 0, 1, 1],
      ['body', 'danach'],
      ['meta', 'Foto Hans Müller'],
      ['meta', 'Hans'],
      ['meta', 'Rosa'],
    ])
    expect(document.warnings).toEqual([expect.stringContaining('Bilder')])
    // Only the document properties about the author go.
    expect(Buffer.from((await document.render(noEdits)).bytes).toString('latin1'))
      .toBe(WORD.replace(/(\\author|\\operator|\\company) [^}]+/g, '$1 '))
  })

  it('changes only the edited runs and empties the personal properties', async () => {
    const result = await edited(WORD, { 'Hans Müller': 'Peter Bähler', Šimić: 'Šarić' })
    const expected = WORD
      .replace(String.raw`{\author Ruth Zbinden}{\operator rz}{\*\company Praxis Zbinden}`, String.raw`{\author }{\operator }{\*\company }`)
      .replace(String.raw`Hans M\'fcller\par}`, String.raw`Peter B\u228?hler\par}`)
      .replace(String.raw`{\b\insrsid123 Ha}{\insrsid124 ns M}\'fcller`, String.raw`{\b\insrsid123 Peter B\u228?hler}{\insrsid124 }`)
      .replace(String.raw`{\ul Hans}}} M\'fcller\line`, String.raw`{\ul Peter B\u228?hler}}}\line`)
      .replace(String.raw`\'8aimi\'e6\f0`, String.raw`\u352?ari\u263?\f0`)
      .replace(String.raw`Foto Hans M\'fcller`, String.raw`Foto Peter B\u228?hler`)
    expect(result).toBe(expected)
  })
})

describe('RTF as written by TextEdit', () => {
  const source = String.raw`{\rtf1\ansi\ansicpg1252\cocoartf2761
\cocoatextscaling0\cocoaplatform0{\fonttbl\f0\fswiss\fcharset0 Helvetica;\f1\fswiss\fcharset0 Helvetica-Bold;\f2\fnil\fcharset77 Geneva;}
{\colortbl;\red255\green255\blue255;}
{\*\expandedcolortbl;;}
\paperw11900\paperh16840\margl1440\margr1440\vieww11520\viewh8400\viewkind0
\pard\tx566\pardirnatural\partightenfactor0

\f0\fs24 \cf0 Patient: 
\f1\b J\'fcrg
\f0\b0  M\'fcller\
Vater \uc0\u350 ahin, \f2 K\'8athi\f0 \
\
Ende}`

  it('reads paragraphs and keeps single bytes', async () => {
    const document = await openRtf(latin1(source), host)
    expect(textsOf(document)).toEqual(['Patient: Jürg Müller', 'Vater Şahin, Käthi', 'Ende'])
    expect((await document.render(noEdits)).bytes).toEqual(latin1(source))
  })

  it('respects the fallback length for the replacement', async () => {
    const result = await edited(source, { Jürg: 'Änni', Şahin: 'Yılmaz', Käthi: 'Zoë' })
    expect(result).toBe(source
      .replace(String.raw`J\'fcrg`, String.raw`\u196?nni`)
      .replace(String.raw`\u350 ahin`, String.raw` Y\u305 lmaz`)
      .replace(String.raw`K\'8athi`, String.raw`Zo\u235 `))
    expect(textsOf(await openRtf(latin1(result), host))).toEqual(['Patient: Änni Müller', 'Vater Yılmaz, Zoë', 'Ende'])
  })
})

describe('RTF details', () => {
  const wrap = (content: string) => `{\\rtf1\\ansi ${content}}`
  const read = async (content: string) => textsOf(await openRtf(latin1(wrap(content)), host))

  it('decodes \\u with fallbacks, negative values and surrogates', async () => {
    expect(await read('\\u8364?A\\uc2\\u252\\\'fc\\\'fcB{\\uc0\\u246C}\\uc1\\u-10179?\\u-8704?\\u65279\\\'20Z')).toEqual(['€AüBöC😀\ufeffZ'])
  })

  it('inserts the space a control word needs before new text', async () => {
    expect(await edited(wrap(String.raw`\b\'c4nni`), { Änni: 'Eva' })).toBe(wrap(String.raw`\b Eva`))
    expect(await edited(wrap(String.raw`Mei\b\'e9r`), { Meié: 'Ku' })).toBe(wrap(String.raw`Ku\b r`))
  })

  it('joins words with optional hyphens and removes these with the name', async () => {
    expect(await read(String.raw`M\u252?l\-ler\_Meier`)).toEqual(['Müller-Meier'])
    expect(await edited(wrap(String.raw`M\u252?l\-ler\_Meier`), { Müller: 'Kunz' })).toBe(wrap(String.raw`Kunz\_Meier`))
  })

  it('replaces names in the names of styles, which are no blocks', async () => {
    const content = String.raw`{\stylesheet{\s0 Normal;}{\s15\sbasedon0 Briefkopf Keller;}}\s15 Praxis`
    expect(await read(content)).toEqual(['Praxis'])
    expect(await edited(wrap(content), { Keller: 'Kunz' })).toBe(wrap(content.replace('Keller', 'Kunz')))
  })

  it('uses the document code page', async () => {
    const mac = await openRtf(latin1(String.raw`{\rtf1\mac\ansicpg10000{\fonttbl{\f0\fnil\fcharset256 Times;}}\f0 M\'9fller ` + '\x80}'), host)
    expect(textsOf(mac)).toEqual(['Müller Ä'])
    const utf8 = await openRtf(latin1(String.raw`{\rtf1\ansi\ansicpg65001 M\'c3\'bcller ${Buffer.from('Zürich', 'utf8').toString('latin1')}}`), host)
    expect(textsOf(utf8)).toEqual(['Müller Zürich'])
    expect(Buffer.from((await utf8.render(replaceWords({ Müller: 'Kunz' }))).bytes).toString('latin1')).toContain(' Kunz ZÃ¼rich')
  })

  it('finds names in links, in the text and in the field', async () => {
    const link = String.raw`{\field{\*\fldinst HYPERLINK "https://x.ch/M%C3%BCller%20Hans"}{\fldrslt \b https://x.ch/M%C3%BCller%20Hans (50%)}}`
    expect(await read(link)).toEqual(['HYPERLINK "https://x.ch/Müller Hans"', 'https://x.ch/Müller Hans (50%)'])
    expect(await edited(wrap(link), {})).toBe(wrap(link))
    expect(await edited(wrap(link), { Müller: 'Kunz' })).toBe(wrap(link.replaceAll('M%C3%BCller', 'Kunz')))
  })

  it('escapes special characters of a replacement', async () => {
    const result = await edited(wrap('Hans'), { Hans: 'A{\\}\n\tB' })
    expect(result).toBe(wrap(String.raw`A\{\\\}\line \tab B`))
  })

  it('skips binary data and warns about pictures and objects', async () => {
    const document = await openRtf(latin1(wrap('Hans{\\pict\\bin5 }}{{\\}{\\object{\\*\\objdata 0105}{\\result{\\b Eva}}}')), host)
    expect(textsOf(document)).toEqual(['HansEva'])
    expect(document.warnings).toHaveLength(2)
  })

  it('empties the author and hidden copies that cannot be searched, also if no name was found', async () => {
    const info = String.raw`{\info{\author Dr. Anna Meier}{\title Befund}}`
    expect(await edited(wrap(info), {})).toBe(wrap(info.replace('Dr. Anna Meier', '')))
    const content = 'Hans{\\shp{\\*\\shpinst{\\sp{\\sn metroBlob}{\\sv {\\*\\svb 504b0304}}}}}{\\*\\datastore 0105}'
    expect(await read(content)).toEqual(['Hans'])
    const emptied = wrap(content).replace('504b0304', '').replace('0105', '')
    expect(await edited(wrap(content), {})).toBe(emptied)
    expect(await edited(wrap(content), { Hans: 'Urs' })).toBe(emptied.replace('Hans', 'Urs'))
  })

  it('reads text boxes, also in their old form', async () => {
    const box = String.raw`A{\shp{\*\shpinst{\sp{\sn pib}{\sv {\pict ab}}}{\shptxt \pard Hans\par}}{\shprslt{\*\do\dptxbx{\dptxbxtext \pard Hans\par}}}}B`
    expect(await read(box)).toEqual(['Hans', 'Hans', 'AB'])
    expect(await edited(wrap(box), { Hans: 'Urs' })).toBe(wrap(box.replaceAll('Hans', 'Urs')))
  })

  it('rejects other files', async () => {
    await expect(openRtf(latin1('Hallo'), host)).rejects.toThrow(DocumentError)
  })

  it('survives truncated files', async () => {
    for (let length = 6; length < WORD.length; length += 7) {
      const bytes = latin1(WORD.slice(0, length))
      const document = await openRtf(bytes, host)
      await document.render(noEdits)
      await document.render((block) => [{ start: 0, end: block.text.length, text: 'X' }])
    }
  })
})
