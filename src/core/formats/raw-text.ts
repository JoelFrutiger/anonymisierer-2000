/**
 * All text of a container, wherever it stands and whatever it means. The readers
 * of the formats know where to look; this is for the places that nobody has thought of.
 */
import { DocumentError } from '../types'
import { PERCENT_ENCODED, decodePercent } from './encoding'
import { decodeHtml } from './html'
import { decodeEntity, decodeMarkup, declaredXmlEncoding } from './markup'
import { ZipArchive, newInflateBudget, type InflateBudget } from './zip'

const CONTAINER = /\.(?:do[ct][xm]|xl[st][xm]|(?:pp[tsa]|pot|sld)[xm]|o[dt][tspgfm])$/i
const MARKUP = /\.(?:xml|rels|vml|rdf|html?)$/i
/** Lists of fonts and of the media types of parts. */
const WITHOUT_NAMES = /(?:^|\/)(?:fontTable|\[Content_Types\]|webSettings)\.xml$/i

/** Not comments and CDATA, which hold text. */
const TAG = /<[/\w][^>]*>/g
/** Pictures and other data in base64, in one or many lines. */
const BINARY_DATA = /(?:[\w+/=]{60,}(?:\s|&#x?[\da-fA-F]+;)*){3,}/g
/** Everything in a tag but the values, and also values with fonts and languages: Georgia and Roman are first names, too. */
const TAG_SYNTAX = new RegExp([
  '^<(?:name|rFont|family|scheme|style:font-face|w:lsdException)\\s.*',
  '^<[^\\s<>]*',
  '\\s(?:xmlns(?::[\\w.-]+)?|typeface|w:(?:ascii|hAnsi|eastAsia|cs|bidi)|(?:style|fo|svg):font-(?:name|family)[\\w-]*|\\w+:Ignorable)="[^"]*"',
  '\\s[\\w:.-]+\\s*=\\s*["\']',
].join('|'), 'g')

const ENCODED = new RegExp(`&(?:#\\d+|#[xX][\\da-fA-F]+|\\w+);|_x[\\da-fA-F]{4}_|${PERCENT_ENCODED}`, 'g')

function decode(sequence: string): string {
  if (sequence.startsWith('&')) return decodeEntity(sequence)
  if (sequence.startsWith('%')) return decodePercent(sequence)
  return String.fromCharCode(Number.parseInt(sequence.slice(2, 6), 16))
}

/**
 * One text per part, with «|» in the place of markup. Empty for formats that hold nothing but text.
 * Attributes follow behind the text and only once, because most tags occur again and again.
 */
export function rawTexts(fileName: string, bytes: Uint8Array): string[] {
  if (/\.html?$/i.test(fileName)) return [withoutMarkup(decodeHtml(bytes).text)]
  if (/\.rtf$/i.test(fileName)) return [withoutControlWords(Buffer.from(bytes).toString('latin1'))]
  return CONTAINER.test(fileName) ? textsIn(bytes, newInflateBudget()) : []
}

function textsIn(bytes: Uint8Array, budget: InflateBudget): string[] {
  const { entries } = ZipArchive.open(bytes, budget)
  return [
    entries.map(({ name }) => name).join('|'),
    ...entries.flatMap((entry) => {
      if (CONTAINER.test(entry.name)) return nestedTexts(entry.read(), budget)
      if (!MARKUP.test(entry.name) || WITHOUT_NAMES.test(entry.name)) return []
      const content = entry.read()
      return [withoutMarkup(decodeMarkup(content, declaredXmlEncoding(content)).text)]
    }),
  ]
}

/** Pictures and embedded files. */
const HEX_DATA = /[\da-f]{40,}\s*/gi
/** Roman is a first name and a kind of font. */
const FONT_TABLE = /\{\\fonttbl(?:[^{}]|\{[^{}]*\})*\}/g

function withoutControlWords(source: string): string {
  return source.replace(HEX_DATA, '|').replace(FONT_TABLE, '|')
    .replace(/\\u(-?\d+) ?(?:\\'[\da-f]{2}|\?)?/gi, (_, code: string) => String.fromCharCode(Number(code) & 0xffff))
    .replace(/(?:\\'[\da-f]{2})+/gi, (codes) => new TextDecoder('windows-1252').decode(Buffer.from(codes.replaceAll("\\'", ''), 'hex')))
    .replace(/\\(?:[a-z]+-?\d* ?|[^a-z])|[{}]/gi, '|')
}

/** Embedded documents with a password are copied as they are, and the user is told so. */
function nestedTexts(bytes: Uint8Array, budget: InflateBudget): string[] {
  try {
    return textsIn(bytes, budget)
  } catch (error) {
    if (error instanceof DocumentError) return []
    throw error
  }
}

/** Every row and cell of a large sheet has a tag of its own, with nothing but its position. */
const isCell = (tag: string): boolean => tag.startsWith('<c r=') || tag.startsWith('<row r=')

function withoutMarkup(source: string): string {
  const tags = new Set<string>()
  const text = source.replace(TAG, (tag) => {
    if (tag.includes('=') && !isCell(tag)) tags.add(tag)
    return '|'
  })
  const values = Array.from(tags, (tag) => tag.replace(TAG_SYNTAX, '|'))
  return [text, ...values].join('|').replace(BINARY_DATA, '|').replace(ENCODED, decode)
}
