/**
 * Person names in long texts: overlapping windows -> token probabilities -> whole words -> spans.
 * The model itself is injected as `InferFn`.
 */
import type { TextTokenizer, TokenizedText } from './tokenizer'

/** Runs one window. Returns the logits, row by row: [length x labels]. */
export type InferFn = (inputIds: BigInt64Array, attentionMask: BigInt64Array) => Promise<Float32Array>

export interface LabelScheme {
  /** number of labels of the model */
  count: number
  /** "B-PERSON" ids (or the plain ids of a model without BIO prefixes) */
  begin: readonly number[]
  /** "I-PERSON" ids */
  inside: readonly number[]
}

export interface PersonSpan {
  /** offsets into the original string, text === original.slice(start, end) */
  start: number
  end: number
  text: string
  /** lowest word score of the span, 0..1 */
  score: number
}

export interface NerOptions {
  /** tokens per window including the two special tokens, at most 512 */
  windowSize?: number
  /** tokens shared by neighbouring windows */
  overlap?: number
  /** a word is part of a name if P(person) of one of its tokens reaches this value */
  threshold?: number
  /** look at lines in CAPITALS a second time in normal case; the model misses about 7 % of names in them */
  capitalsPass?: boolean
  onProgress?: (done: number, total: number) => void
  signal?: AbortSignal
}

export const DEFAULTS = { windowSize: 512, overlap: 64, threshold: 0.2, capitalsPass: true } as const

/** Reads the label ids from the id2label table of config.json. */
export function labelScheme(id2label: Record<string, string>, names: readonly string[] = ['PERSON']): LabelScheme {
  const entries = Object.entries(id2label)
  const pick = (test: (label: string) => boolean): number[] => entries.filter(([, l]) => test(l)).map(([id]) => Number(id))
  const begin = pick((l) => names.some((n) => l === `B-${n}` || l === `S-${n}` || l === n))
  const inside = pick((l) => names.some((n) => l === `I-${n}` || l === `E-${n}`))
  if (begin.length === 0) throw new Error('the model has no person label')
  return { count: entries.length, begin, inside }
}

export interface Window { from: number; to: number } // token indices, `to` is exclusive

/** Splits [0, n) into overlapping windows that start at a line, else at a sentence, else at a word. */
export function planWindows(text: string, tokens: TokenizedText, windowSize: number, overlap: number): Window[] {
  const n = tokens.ids.length
  const room = windowSize - 2 // <s> and </s>
  if (room < 16 || overlap < 0 || overlap >= room / 2) throw new RangeError('unsuitable window size or overlap')
  const quality = (i: number): number => {
    const gap = text.slice(tokens.end[i - 1]!, tokens.start[i]!)
    if (gap.includes('\n') || text[tokens.start[i]! - 1] === '\n') return 3
    if (gap === '' && !/\s/.test(text[tokens.start[i]!] ?? '')) return 0
    return /[.!?:;]/.test(text[tokens.end[i - 1]! - 1] ?? '') ? 2 : 1
  }
  const windows: Window[] = []
  let from = 0
  while (from < n) {
    const to = Math.min(n, from + room)
    // Between two blocks nothing is cut apart, so no overlap is needed there.
    let gap = to
    while (to < n && gap > from + room / 2 && !text.slice(tokens.start[gap - 1]!, tokens.end[gap]!).includes('\n\n')) gap--
    if (to < n && gap > from + room / 2) {
      windows.push({ from, to: gap })
      from = gap
      continue
    }
    windows.push({ from, to })
    if (to === n) break
    // the next window starts between one and two overlaps before the end of this one
    const latest = to - overlap
    const earliest = Math.max(from + 1, latest - overlap)
    let best = latest
    let bestQuality = -1
    for (let i = latest; i >= earliest && bestQuality < 3; i--) {
      const q = quality(i)
      if (q > bestQuality) {
        best = i
        bestQuality = q
      }
    }
    from = best
  }
  return windows
}

interface Scores {
  /** P(person) per token */
  person: Float32Array
  /** P(a new name begins here) per token */
  begin: Float32Array
}

async function scoreTokens(
  tokens: TokenizedText, windows: readonly Window[], tokenizer: TextTokenizer, labels: LabelScheme, infer: InferFn,
  step: () => void, signal?: AbortSignal,
): Promise<Scores> {
  const n = tokens.ids.length
  const person = new Float32Array(n)
  const begin = new Float32Array(n)
  const context = new Float64Array(n).fill(-1)
  for (const { from, to } of windows) {
    signal?.throwIfAborted()
    const length = to - from + 2
    const ids = new BigInt64Array(length)
    ids[0] = BigInt(tokenizer.bosId)
    for (let i = from; i < to; i++) ids[i - from + 1] = BigInt(tokens.ids[i]!)
    ids[length - 1] = BigInt(tokenizer.eosId)
    const logits = await infer(ids, new BigInt64Array(length).fill(1n))
    if (logits.length !== length * labels.count) throw new Error('unexpected output size of the name model')
    for (let i = from; i < to; i++) {
      // where windows overlap, the one with more context on the shorter side decides
      const left = from === 0 ? Infinity : i - from
      const right = to === n ? Infinity : to - 1 - i
      const c = Math.min(left, right, 1e9)
      if (c <= context[i]!) continue
      context[i] = c
      const row = (i - from + 1) * labels.count
      let max = -Infinity
      for (let k = 0; k < labels.count; k++) max = Math.max(max, logits[row + k]!)
      let sum = 0
      for (let k = 0; k < labels.count; k++) sum += Math.exp(logits[row + k]! - max)
      let b = 0
      let p = 0
      for (const k of labels.begin) b += Math.exp(logits[row + k]! - max)
      for (const k of labels.inside) p += Math.exp(logits[row + k]! - max)
      begin[i] = b / sum
      person[i] = (b + p) / sum
    }
    step()
  }
  return { person, begin }
}

/** A word with its hyphens and apostrophes: Meier-Huber, O'Connor, Gian-Andrea. Soft hyphens belong to it. */
const WORD = /[\p{L}\p{M}\p{N}\u00ad]+(?:['\u2019\u2010\u2011-][\p{L}\p{M}\p{N}\u00ad]+)*/gu

/** Words the model sometimes includes at the edge of a name but that must not be replaced. Lower case, without dot. */
const TITLES = new Set([
  'herr', 'herrn', 'herren', 'hr', 'hrn', 'frau', 'fr', 'fräulein', 'dr', 'dres', 'drs', 'prof', 'pd', 'med', 'phil',
  'iur', 'lic', 'dipl', 'psych', 'pract', 'prakt', 'msc', 'bsc', 'nat', 'rer', 'sr', 'mme', 'mlle', 'madame', 'monsieur',
  'mr', 'mrs', 'ms', 'signor', 'signora', 'sig', 'dott', 'dottoressa', 'pat', 'patient', 'patientin', 'familie', 'fam',
])

interface Word { start: number; end: number; score: number; begins: boolean }

function toWords(text: string, tokens: TokenizedText, scores: Scores): Word[] {
  const words: Word[] = []
  const n = tokens.ids.length
  let t = 0
  for (const m of text.matchAll(WORD)) {
    const start = m.index
    const end = start + m[0].length
    while (t < n && tokens.end[t]! <= start) t++
    let score = 0
    let begins = false
    for (let i = t; i < n && tokens.start[i]! < end; i++) {
      if (tokens.end[i]! <= start) continue
      score = Math.max(score, scores.person[i]!)
      if (i === t) begins = scores.begin[i]! > scores.person[i]! - scores.begin[i]!
    }
    words.push({ start, end, score, begins })
  }
  return words
}

/** Joins neighbouring name words. A comma, a tab, a wide gap or a new "B-" label starts a new span. */
export function toSpans(text: string, words: readonly Word[], threshold: number): PersonSpan[] {
  const spans: PersonSpan[] = []
  let open: PersonSpan | null = null
  let previous = -2
  words.forEach((w, i) => {
    if (w.score < threshold) return
    const word = text.slice(w.start, w.end)
    if (word.length > 1 && TITLES.has(word.toLowerCase())) return
    if (!/\p{L}/u.test(word)) return
    const gap = open ? text.slice(open.end, w.start) : ''
    const initial = open !== null && /(?:^|[\s.-])\p{L}\p{M}*\p{Ll}?$/u.test(open.text) // "A" or "Th" before a dot
    const joins =
      open !== null && previous === i - 1 &&
      (/^[ \u00a0]$/.test(gap) || (/^\.[ \u00a0]?-?$/.test(gap) && initial) || (/^[ \u00a0]?\r?\n$/.test(gap) && !w.begins)) &&
      !(w.begins && w.score > 0.5 && gap !== '.' && !initial)
    if (open && joins) {
      open.end = w.end
      open.text = text.slice(open.start, w.end)
      open.score = Math.min(open.score, w.score)
    } else {
      open = { start: w.start, end: w.end, text: word, score: w.score }
      spans.push(open)
    }
    previous = i
  })
  return spans
}

/**
 * The text with lines in CAPITALS rewritten in normal case ("PATIENT: RUTH MEIER" -> "Patient: Ruth Meier"), or null
 * if there are none. The length never changes, so all offsets stay valid.
 */
export function softenCapitals(text: string): string | null {
  let changed = false
  const out = text.replace(/[^\n]+/g, (line) => {
    const words = line.match(/\p{L}{3,}/gu) ?? []
    const capitals = words.filter((w) => w === w.toUpperCase() && w !== w.toLowerCase())
    if (capitals.length < 2 || capitals.length < words.length * 0.6) return line
    return line.replace(/\p{Lu}{2,}/gu, (w) => {
      const soft = w[0]! + w.slice(1).toLowerCase()
      if (soft.length !== w.length) return w // İ becomes two characters
      changed = true
      return soft
    })
  })
  return changed ? out : null
}

/** `at`: position in the joined text, `start`: position in the whole text. */
function changedLines(text: string, soft: string): { text: string; start: number; at: number }[] {
  const lines: { text: string; start: number; at: number }[] = []
  let at = 0
  for (const { 0: line, index: start } of soft.matchAll(/[^\n]+/g)) {
    if (text.startsWith(line, start)) continue
    lines.push({ text: line, start, at })
    at += line.length + 2
  }
  return lines
}

const SEPARATOR = /[,;:|/()\t\n]|[.!?]\s/

export async function findPersons(
  text: string, tokenizer: TextTokenizer, labels: LabelScheme, infer: InferFn, options: NerOptions = {},
): Promise<PersonSpan[]> {
  const { windowSize, overlap, threshold, capitalsPass } = { ...DEFAULTS, ...options }
  const tokens = tokenizer.tokenize(text)
  if (tokens.ids.length === 0) return []
  const windows = planWindows(text, tokens, windowSize, overlap)

  const soft = capitalsPass ? softenCapitals(text) : null
  // Only the lines in capitals are read a second time.
  const softLines = soft === null ? [] : changedLines(text, soft)
  const softText = softLines.map((line) => line.text).join('\n\n')
  const softTokens = tokenizer.tokenize(softText)
  const softWindows = planWindows(softText, softTokens, windowSize, overlap)

  const total = windows.length + softWindows.length
  let done = 0
  const step = (): void => options.onProgress?.(++done, total)
  const words = toWords(text, tokens, await scoreTokens(tokens, windows, tokenizer, labels, infer, step, options.signal))
  if (soft !== null) {
    const second = new Map<number, Word>()
    let line = 0
    for (const word of toWords(softText, softTokens, await scoreTokens(softTokens, softWindows, tokenizer, labels, infer, step, options.signal))) {
      while (line + 1 < softLines.length && softLines[line + 1]!.at <= word.start) line++
      second.set(word.start - softLines[line]!.at + softLines[line]!.start, word)
    }
    // Only where the first look found nothing between two separators: in normal case, verbs look like surnames
    // ("Frau Meier Verneint ..."), so a segment that already has a name is left alone.
    let from = 0
    for (let i = 1; i <= words.length; i++) {
      if (i < words.length && !SEPARATOR.test(text.slice(words[i - 1]!.end, words[i]!.start))) continue
      const segment = words.slice(from, i)
      if (!segment.some((w) => w.score >= Math.max(threshold, 0.5))) {
        segment.forEach((w) => {
          const again = second.get(w.start)
          if (!again || again.score <= w.score) return
          if (text.slice(w.start, w.end) === soft.slice(w.start, w.end)) return
          w.score = again.score
          w.begins = again.begins
        })
      }
      from = i
    }
  }
  return toSpans(text, words, threshold)
}
