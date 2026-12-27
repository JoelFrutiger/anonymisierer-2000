import iconv from 'iconv-lite'

export type TextEncoding = 'utf-8' | 'utf-16le' | 'utf-16be' | 'windows-1252' | 'macintosh'

export interface DecodedText {
  /** Without byte order mark. */
  text: string
  encoding: TextEncoding
  bom: boolean
}

const BYTE_ORDER_MARKS: readonly { encoding: 'utf-8' | 'utf-16le' | 'utf-16be'; bytes: readonly number[] }[] = [
  { encoding: 'utf-8', bytes: [0xef, 0xbb, 0xbf] },
  { encoding: 'utf-16le', bytes: [0xff, 0xfe] },
  { encoding: 'utf-16be', bytes: [0xfe, 0xff] },
]

export function decodeText(bytes: Uint8Array): DecodedText {
  for (const { encoding, bytes: mark } of BYTE_ORDER_MARKS) {
    if (!mark.every((byte, index) => bytes[index] === byte)) continue
    const content = bytes.subarray(mark.length)
    const text = encoding === 'utf-8' ? decodeUtf8(content) ?? decodeDamagedUtf8(content).text : decodeUtf16(content, encoding)
    return { text, encoding, bom: true }
  }

  const utf16 = guessUtf16(bytes)
  if (utf16) return { text: decodeUtf16(bytes, utf16), encoding: utf16, bom: false }

  const utf8 = decodeUtf8(bytes)
  if (utf8 !== null) return { text: utf8, encoding: 'utf-8', bom: false }

  // One broken byte must not turn every «ü» of a UTF-8 file into «Ã¼»: names would not be found.
  const damaged = decodeDamagedUtf8(bytes)
  if (damaged.validSequences > damaged.invalidBytes) return { text: damaged.text, encoding: 'utf-8', bom: false }

  const windows = decodeSingleByte(bytes, 'windows-1252')
  const mac = decodeSingleByte(bytes, 'macintosh')
  return plausibility(mac) > plausibility(windows)
    ? { text: mac, encoding: 'macintosh', bom: false }
    : { text: windows, encoding: 'windows-1252', bom: false }
}

/** Switches to UTF-8 (with byte order mark, so that Excel and Word notice) if a character does not exist in the old encoding. */
export function encodeText(text: string, { encoding, bom }: Pick<DecodedText, 'encoding' | 'bom'>): Uint8Array {
  if (encoding === 'windows-1252' || encoding === 'macintosh') {
    return encodeSingleByte(text, encoding) ?? withByteOrderMark(Buffer.from(text, 'utf8'), 'utf-8')
  }
  const content = encoding === 'utf-8' ? Buffer.from(text, 'utf8') : encodeUtf16(text, encoding)
  return bom ? withByteOrderMark(content, encoding) : content
}

function withByteOrderMark(content: Uint8Array, encoding: TextEncoding): Uint8Array {
  const mark = BYTE_ORDER_MARKS.find((candidate) => candidate.encoding === encoding)!
  return Buffer.concat([Uint8Array.from(mark.bytes), content])
}

// ---------------------------------------------------------------------------
// Unicode
// ---------------------------------------------------------------------------

function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    return null
  }
}

/** Reads invalid bytes as windows-1252. */
function decodeDamagedUtf8(bytes: Uint8Array): { text: string; validSequences: number; invalidBytes: number } {
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
  const fallback = characterTable('windows-1252')
  let text = ''
  let validSequences = 0
  let invalidBytes = 0
  let validFrom = 0
  let position = 0
  while (position < bytes.length) {
    const length = utf8SequenceLength(bytes, position)
    if (length > 0) {
      if (length > 1) validSequences++
      position += length
      continue
    }
    text += decoder.decode(bytes.subarray(validFrom, position)) + fallback[bytes[position]!]
    invalidBytes++
    position++
    validFrom = position
  }
  return { text: text + decoder.decode(bytes.subarray(validFrom)), validSequences, invalidBytes }
}

/** 0 if there is no valid sequence at this position. */
function utf8SequenceLength(bytes: Uint8Array, position: number): number {
  const first = bytes[position]!
  if (first < 0x80) return 1
  const length = first >= 0xc2 && first <= 0xdf ? 2 : first >= 0xe0 && first <= 0xef ? 3 : first >= 0xf0 && first <= 0xf4 ? 4 : 0
  for (let i = 1; i < length; i++) {
    const next = bytes[position + i]
    if (next === undefined || (next & 0xc0) !== 0x80) return 0
  }
  return length
}

function decodeUtf16(bytes: Uint8Array, encoding: 'utf-16le' | 'utf-16be'): string {
  const even = Buffer.from(bytes.subarray(0, bytes.length - (bytes.length % 2)))
  return (encoding === 'utf-16be' ? even.swap16() : even).toString('utf16le')
}

function encodeUtf16(text: string, encoding: 'utf-16le' | 'utf-16be'): Uint8Array {
  const content = Buffer.from(text, 'utf16le')
  return encoding === 'utf-16be' ? content.swap16() : content
}

/** Western text in UTF-16 has a zero in nearly every second byte. */
function guessUtf16(bytes: Uint8Array): 'utf-16le' | 'utf-16be' | null {
  const length = Math.min(bytes.length, 4096) & ~1
  if (length < 4) return null
  let zerosAtEven = 0
  let zerosAtOdd = 0
  for (let i = 0; i < length; i += 2) {
    if (bytes[i] === 0) zerosAtEven++
    if (bytes[i + 1] === 0) zerosAtOdd++
  }
  const many = (length / 2) * 0.7
  if (zerosAtOdd > many && zerosAtEven === 0) return 'utf-16le'
  if (zerosAtEven > many && zerosAtOdd === 0) return 'utf-16be'
  return null
}

// ---------------------------------------------------------------------------
// Code pages with one byte per character
// ---------------------------------------------------------------------------

const characterTables = new Map<string, readonly string[]>()

/** Character per byte value. Bytes without a character get a private one, so decoding stays reversible. */
export function characterTable(encoding: string): readonly string[] {
  let table = characterTables.get(encoding)
  if (!table) {
    table = Array.from({ length: 256 }, (_, byte) => {
      const character = iconv.decode(Buffer.from([byte]), encoding)
      return character.length === 1 && character !== '\ufffd' ? character : String.fromCharCode(0xf700 + byte)
    })
    characterTables.set(encoding, table)
  }
  return table
}

function decodeSingleByte(bytes: Uint8Array, encoding: string): string {
  const table = characterTable(encoding)
  const parts: string[] = []
  for (let start = 0; start < bytes.length; start += 8192) {
    parts.push(Array.from(bytes.subarray(start, start + 8192), (byte) => table[byte]!).join(''))
  }
  return parts.join('')
}

function encodeSingleByte(text: string, encoding: string): Uint8Array | null {
  const byteOf = new Map(characterTable(encoding).map((character, byte) => [character, byte]))
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) {
    const byte = byteOf.get(text[i]!)
    if (byte === undefined) return null
    bytes[i] = byte
  }
  return bytes
}

const COMMON_LETTERS = new Set('äöüÄÖÜßéèêëàâçîïôûùñÉÈÀÇ')
const COMMON_PUNCTUATION = new Set('«»„“”‘’‚–—…•°§€\u00a0')

/** How much the characters beyond ASCII look like German (or French, Italian) text. */
function plausibility(text: string): number {
  let score = 0
  for (let i = 0; i < text.length; i++) {
    const character = text[i]!
    if (character < '\u0080') continue
    const afterLetter = /[A-Za-z]/.test(text[i - 1] ?? '')
    const beforeLetter = /[A-Za-z]/.test(text[i + 1] ?? '')
    const insideWord = afterLetter && beforeLetter
    // «Šimic», «Željko»: in a Mac file these bytes would be «ä» and «é», which hardly ever precede a vowel.
    const slavic = insideWord ? /[šž]/ : /[šžŠŽ]/
    if (slavic.test(character) && /[aeiou]/.test(text[i + 1] ?? '')) score += 2
    else if (COMMON_LETTERS.has(character)) score += afterLetter || beforeLetter ? 2 : 0
    else if (COMMON_PUNCTUATION.has(character)) score += insideWord && character !== '’' ? -1 : 1
    else if (!/\p{L}/u.test(character)) score += insideWord ? -2 : -1
  }
  return score
}

// ---------------------------------------------------------------------------
// Percent-encoding
// ---------------------------------------------------------------------------

/** Letters as they stand in a pasted link: `M%C3%BCller` or, from old programs, `M%FCller`. */
const ENCODED_LETTER =
  '%[cC][2-9a-fA-F]%[89abAB][\\da-fA-F]|%[dD][\\da-fA-F]%[89abAB][\\da-fA-F]|%[eE][\\da-fA-F](?:%[89abAB][\\da-fA-F]){2}' +
  '|%[fF][0-4](?:%[89abAB][\\da-fA-F]){3}|(?<=[A-Za-z/])%[c-fC-F][\\da-fA-F]'
/** Punctuation, which would stick to a name: `%2FMeier`. Not all of ASCII, because of «NaCl 0.9%500ml». */
const ENCODED_PUNCTUATION = '%(?:2[\\da-fA-F]|3[a-fA-F]|40|5[b-fB-F]|60|7[b-eB-E])'

/** What is percent-encoded in ordinary text. A number such as «50%» is not affected. */
export const PERCENT_ENCODED = `${ENCODED_LETTER}|${ENCODED_PUNCTUATION}`

/** `sequence`: one character in UTF-8, or one byte in windows-1252. */
export function decodePercent(sequence: string): string {
  try {
    return decodeURIComponent(sequence)
  } catch {
    return characterTable('windows-1252')[Number.parseInt(sequence.slice(1, 3), 16)]!
  }
}

const ENCODED_LETTERS = new RegExp(ENCODED_LETTER, 'g')

/** For formats whose text is written anew, so that links keep their other sequences. */
export function decodeLettersInLinks(text: string): string {
  return text.includes('%') ? text.replace(ENCODED_LETTERS, decodePercent) : text
}
