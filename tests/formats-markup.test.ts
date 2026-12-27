import { Zip, ZipDeflate, strToU8, unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { openDocument } from '../src/core/formats'
import { MarkupScanner, TEXT, URL_ATTRIBUTE, decodeRange, readAttributes, sliceAtoms, splitAtoms } from '../src/core/formats/markup'
import { ZipArchive, createZip, newInflateBudget } from '../src/core/formats/zip'
import { host, unzip, zip } from './helpers/markup'
import { textDocumentFiles } from './helpers/markup-fixtures'

const open = (bytes: Uint8Array): ZipArchive => ZipArchive.open(bytes, newInflateBudget())

/** Sizes and checksums behind the data instead of in front of it, as most programs that write streams do. */
function zipWithDataDescriptors(files: Record<string, string>): Uint8Array {
  const chunks: Uint8Array[] = []
  const stream = new Zip((_, chunk) => chunks.push(chunk))
  for (const [name, content] of Object.entries(files)) {
    const file = new ZipDeflate(name)
    stream.add(file)
    file.push(strToU8(content), true)
  }
  stream.end()
  return Buffer.concat(chunks)
}

describe('ZIP container', () => {
  it('reads data descriptors and UTF-8 names and keeps the order', () => {
    const files = { 'z.xml': 'eins', 'Ordner/Müller.xml': 'zwei', '1.xml': 'drei' }
    const archive = open(zipWithDataDescriptors(files))
    expect(archive.entries.map((entry) => [entry.name, Buffer.from(entry.read()).toString()])).toEqual(Object.entries(files))

    const changed = archive.rewrite(new Map([[archive.get('ORDNER/müller.xml')!, strToU8('neu')]]))
    expect(open(changed).entries.map(({ name }) => name)).toEqual(Object.keys(files))
    expect(unzip(changed)).toEqual({ ...files, 'Ordner/Müller.xml': 'neu' })
  })

  it('copies compressed bytes of unchanged entries and returns an unchanged container as it is', () => {
    const bytes = zip({ 'a.xml': 'a'.repeat(1000), 'b.xml': 'b' })
    const archive = open(bytes)
    expect(archive.rewrite(new Map())).toBe(bytes)
    const reopened = open(archive.rewrite(new Map([[archive.get('b.xml')!, null]])))
    expect(reopened.entries).toHaveLength(1)
    expect(reopened.entries[0]!.fields.compressed).toEqual(archive.entries[0]!.fields.compressed)
  })

  it('leaves out comments and extra fields, which can hold names', () => {
    const bytes = zipSync({ 'a.xml': [strToU8('Inhalt'), { comment: 'Julia', extra: { 0x7075: strToU8('Julia.xml') } }] })
    expect(Buffer.from(bytes).toString('latin1')).toContain('Julia')
    const copy = open(bytes).rewrite(new Map())
    expect(Buffer.from(copy).toString('latin1')).not.toContain('Julia')
    expect(unzip(copy)).toEqual({ 'a.xml': 'Inhalt' })
  })

  it('counts embedded OpenDocument files towards the limit of the document around them', async () => {
    const child = zip(textDocumentFiles())
    await expect(openDocument('a.odt', child, host, { remaining: 100 })).rejects.toThrow('zu gross')
    expect((await openDocument('a.odt', child, host)).blocks.length).toBeGreaterThan(0)
  })

  it('finds a container behind other data', () => {
    const bytes = Buffer.concat([strToU8('#!/bin/sh\n'), zip({ 'a.xml': 'Inhalt' })])
    expect(Buffer.from(open(bytes).get('a.xml')!.read()).toString()).toBe('Inhalt')
  })

  it('creates containers', () => {
    const bytes = createZip([{ name: 'ä.txt', bytes: strToU8('x') }, { name: 'leer.txt', bytes: new Uint8Array(0) }])
    expect(Object.keys(unzipSync(bytes))).toEqual(['ä.txt', 'leer.txt'])
    expect(open(bytes).entries.map((entry) => entry.read().length)).toEqual([1, 0])
  })

  it('reports damaged files in German', () => {
    const bytes = zip({ 'a.xml': 'Müller '.repeat(500), 'b.xml': 'x' })
    expect(() => open(bytes.subarray(0, bytes.length - 30))).toThrow('beschädigt')
    expect(() => open(bytes.subarray(40))).toThrow('beschädigt')
    expect(() => open(new Uint8Array(0))).toThrow('Die Datei ist leer.')
    const flipped = Uint8Array.from(bytes)
    flipped[60]! ^= 0xff
    expect(() => open(flipped).get('a.xml')!.read()).toThrow('beschädigt')
  })

  it('recognises password protected Office files', () => {
    const magic = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]
    expect(() => open(Uint8Array.from(magic))).toThrow('mit einem Passwort geschützt oder')
    expect(() => open(Buffer.concat([Uint8Array.from(magic), Buffer.from('EncryptedPackage', 'utf16le')])))
      .toThrow('Die Datei ist mit einem Passwort geschützt. Bitte')
  })

  it('stops at zip bombs, also if they lie about their size', () => {
    const bytes = zip({ 'a.xml': 'a'.repeat(100_000) })
    expect(() => ZipArchive.open(bytes, { remaining: 1000 }).get('a.xml')!.read()).toThrow('zu gross')
    const view = new DataView(bytes.buffer, bytes.byteOffset)
    const directory = view.getUint32(bytes.length - 6, true)
    view.setUint32(directory + 24, 10, true)
    expect(() => open(bytes).get('a.xml')!.read()).toThrow('beschädigt')
  })
})

describe('scanner', () => {
  function tokens(source: string, html = false): string[] {
    const scanner = new MarkupScanner(source, html)
    const result: string[] = []
    let position = 0
    while (scanner.next()) {
      expect(scanner.start).toBe(position)
      position = scanner.end
      result.push(`${scanner.type} ${source.slice(scanner.start, scanner.end)}`)
    }
    expect(position).toBe(source.length)
    return result
  }

  it('splits markup without gaps', () => {
    expect(tokens('<?xml version="1.0"?><!DOCTYPE a [<!ENTITY b "c">]><a b="1>2" c=\'"\'>x<![CDATA[<y>]]><!-- - --><d/></a>\n')).toEqual([
      'other <?xml version="1.0"?>', 'other <!DOCTYPE a [<!ENTITY b "c">]>', 'open <a b="1>2" c=\'"\'>', 'text x', 'cdata <![CDATA[<y>]]>',
      'comment <!-- - -->', 'open <d/>', 'close </a>', 'text \n',
    ])
  })

  it('reads attributes in every notation', () => {
    const source = ` a = "1" b='2"' c=3/4 checked data-x="" `
    expect(readAttributes(source, 0, source.length).map(({ name, start, end, quoted }) => [name, source.slice(start, end), quoted])).toEqual([
      ['a', '1', true], ['b', '2"', true], ['c', '3/4', false], ['data-x', '', true],
    ])
  })
})

describe('codecs', () => {
  it('maps decoded offsets to the source', () => {
    const source = 'x&#252;y&amp;z'
    const atoms = splitAtoms(source, 0, source.length, TEXT)
    expect(sliceAtoms(atoms, 1, 4).map(({ text, start, end }) => [text, source.slice(start, end)])).toEqual([['ü', '&#252;'], ['y', 'y'], ['&', '&amp;']])
    expect(sliceAtoms(atoms, 0, 0)).toEqual([])
  })

  it('keeps entities that are not valid', () => {
    const source = '&#0; &#xD800; &#99999999; &nix; &'
    expect(decodeRange(source, 0, source.length, TEXT)).toBe(source)
  })

  it('decodes the letters of links in ordinary text', () => {
    const decoded = (source: string): string => decodeRange(source, 0, source.length, TEXT)
    expect(decoded('https://x.ch/?id=%2FM%C3%BCller%20Hans%2Edocx')).toBe('https://x.ch/?id=/Müller Hans.docx')
    expect(decoded('/M%FCller, Zoe%CC%88, %F0%9F%98%80')).toBe('/Müller, Zoe\u0308, 😀')
    const others = '50% der Fälle, 100%Fabian, NaCl 0.9%500ml, 5 %, %, 3%4, %zz'
    expect(decoded(others)).toBe(others)
  })

  it('decodes addresses character by character', () => {
    const source = 'mailto:J%C3%B6rg%20M%FCller@x.ch?subject=100%&amp;b=%F0%9F%98%80'
    expect(decodeRange(source, 0, source.length, URL_ATTRIBUTE)).toBe('mailto:Jörg Müller@x.ch?subject=100%&b=😀')
    expect(URL_ATTRIBUTE.encode('Jörg "M" 5%')).toBe('Jörg%20%22M%22%205%25')
  })
})
