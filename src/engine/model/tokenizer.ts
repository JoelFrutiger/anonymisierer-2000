/**
 * Byte-level BPE as used by RoBERTa models, with offsets into the original string (UTF-16).
 * Strings such as "<s>" inside a document are ordinary text here, never control tokens.
 */

/** Tokens of a text without special tokens. start/end are offsets into the original string. */
export interface TokenizedText {
  ids: Int32Array
  start: Int32Array
  end: Int32Array
}

export interface TextTokenizer {
  /** [CLS] / <s> */
  readonly bosId: number
  /** [SEP] / </s> */
  readonly eosId: number
  tokenize(text: string): TokenizedText
}

function pack(ids: number[], start: number[], end: number[]): TokenizedText {
  return { ids: Int32Array.from(ids), start: Int32Array.from(start), end: Int32Array.from(end) }
}

/** The GPT-2 table that maps each byte to a printable character. */
function byteAlphabet(): string[] {
  const table: string[] = new Array<string>(256)
  let extra = 0
  for (let b = 0; b < 256; b++) {
    const printable = (b >= 33 && b <= 126) || (b >= 161 && b <= 172) || (b >= 174 && b <= 255)
    table[b] = String.fromCharCode(printable ? b : 256 + extra++)
  }
  return table
}

// Unicode White_Space, which is what \s means in the Rust regex. JS \s differs: it has U+FEFF and lacks U+0085.
const WS = '\\t\\n\\v\\f\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000'
const GPT2_SPLIT = new RegExp(
  `'s|'t|'re|'ve|'m|'ll|'d| ?\\p{L}+| ?\\p{N}+| ?[^${WS}\\p{L}\\p{N}]+|[${WS}]+(?![^${WS}])|[${WS}]+`,
  'gu',
)
const isWs = (() => {
  const re = new RegExp(`^[${WS}]$`, 'u')
  return (ch: string): boolean => re.test(ch)
})()

export class ByteBpeTokenizer implements TextTokenizer {
  readonly bosId: number
  readonly eosId: number
  readonly #vocab: Map<string, number>
  readonly #rank = new Map<string, number>()
  readonly #alphabet = byteAlphabet()
  readonly #cache = new Map<string, string[]>()
  readonly #unk: number

  /** @param vocabJson contents of vocab.json  @param mergesTxt contents of merges.txt */
  constructor(vocabJson: string, mergesTxt: string) {
    this.#vocab = new Map(Object.entries(JSON.parse(vocabJson) as Record<string, number>))
    let rank = 0
    for (const line of mergesTxt.split('\n')) {
      const l = line.endsWith('\r') ? line.slice(0, -1) : line
      if (l === '' || l.startsWith('#version')) continue
      this.#rank.set(l, rank++)
    }
    this.bosId = this.#need('<s>')
    this.eosId = this.#need('</s>')
    this.#unk = this.#need('<unk>')
  }

  #need(token: string): number {
    const id = this.#vocab.get(token)
    if (id === undefined) throw new Error(`token ${token} is missing from the vocabulary`)
    return id
  }

  #bpe(word: string): string[] {
    const hit = this.#cache.get(word)
    if (hit) return hit
    const parts = Array.from(word) // the alphabet has only BMP characters
    while (parts.length > 1) {
      let best = Infinity
      let at = -1
      for (let i = 0; i + 1 < parts.length; i++) {
        const r = this.#rank.get(`${parts[i]} ${parts[i + 1]}`)
        if (r !== undefined && r < best) {
          best = r
          at = i
        }
      }
      if (at < 0) break
      parts.splice(at, 2, `${parts[at]}${parts[at + 1]}`)
    }
    if (this.#cache.size > 50_000) this.#cache.clear()
    this.#cache.set(word, parts)
    return parts
  }

  tokenize(text: string): TokenizedText {
    const ids: number[] = []
    const start: number[] = []
    const end: number[] = []
    for (const match of text.matchAll(GPT2_SPLIT)) {
      const piece = match[0]
      // byte i of the piece belongs to the character that spans [from[i], to[i])
      const from: number[] = []
      const to: number[] = []
      let word = ''
      let pos = match.index
      for (const ch of piece) {
        const bytes = utf8(ch)
        for (const b of bytes) {
          word += this.#alphabet[b]!
          from.push(pos)
          to.push(pos + ch.length)
        }
        pos += ch.length
      }
      let at = 0
      for (const token of this.#bpe(word)) {
        let s = from[at]!
        let e = to[at + token.length - 1]!
        at += token.length
        // trim_offsets=true: blanks do not belong to the token
        while (s < e && text[s] === ' ') s++
        while (e > s && text[e - 1] === ' ') e--
        ids.push(this.#vocab.get(token) ?? this.#unk)
        start.push(s)
        end.push(e)
      }
    }
    return pack(ids, start, end)
  }
}

/** UTF-8 bytes of one code point; a lone surrogate becomes U+FFFD like in TextEncoder. */
function utf8(ch: string): number[] {
  let c = ch.codePointAt(0)!
  if (c < 0x80) return [c]
  if (c < 0x800) return [0xc0 | (c >> 6), 0x80 | (c & 63)]
  if (c >= 0xd800 && c <= 0xdfff) c = 0xfffd
  if (c < 0x10000) return [0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)]
  return [0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)]
}
