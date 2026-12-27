/** Splitting text into words and comparing words independent of spelling details. */

export interface Word {
  start: number
  end: number
  /** As written, without soft hyphens and line-break hyphenation. */
  text: string
  /** Comparison key, see `fold`. */
  key: string
  shape: 'lower' | 'title' | 'upper' | 'mixed'
}

/** Soft hyphen, zero-width characters: invisible, but they split a name for a naive search. */
const INVISIBLE = '\\u00AD\\u200B-\\u200D\\u2060\\uFEFF'
/** "Mül-\nler" is one word, "Müller-\nund Meier-Kinder" is not. */
const HYPHENATION = '-[ \\t]*\\r?\\n[ \\t]*(?!(?:und|oder|bzw|sowie|bis|et|ou|and|or)\\b)(?=\\p{Ll})'
const WORD = new RegExp(`\\p{L}(?:[\\p{L}\\p{M}${INVISIBLE}]|${HYPHENATION})*`, 'gu')
const NOT_LETTERS = new RegExp(`[${INVISIBLE}]|-[ \\t]*\\r?\\n[ \\t]*`, 'gu')

export function splitWords(text: string): Word[] {
  const words: Word[] = []
  for (const match of text.matchAll(WORD)) {
    const raw = match[0]
    const clean = NOT_LETTERS.test(raw) ? raw.replace(NOT_LETTERS, '') : raw
    NOT_LETTERS.lastIndex = 0
    words.push({ start: match.index, end: match.index + raw.length, text: clean, key: fold(clean), shape: shapeOf(clean) })
  }
  return words
}

/** E-mail addresses, links and file paths. */
const ADDRESS = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+|(?:(?:https?|file):\/\/|www\.|\/Users\/|\b[A-Za-z]:\\)[^\s<>"]+/gu
const MAY_HAVE_ADDRESS = /@|:\/\/|www\.|\/Users\/|:\\/

export function addressesIn(text: string): { start: number; end: number }[] {
  if (!MAY_HAVE_ADDRESS.test(text)) return []
  return [...text.matchAll(ADDRESS)].map((match) => ({ start: match.index, end: match.index + match[0].length }))
}

export function shapeOf(text: string): Word['shape'] {
  const lower = text.toLowerCase()
  if (text === lower) return 'lower'
  const rest = text.slice(1)
  if (rest !== '' && text === text.toUpperCase()) return 'upper'
  return rest === lower.slice(1) ? 'title' : 'mixed'
}

const SPECIAL: Record<string, string> = {
  ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss', æ: 'ae', œ: 'oe', ø: 'oe', å: 'a',
  ł: 'l', đ: 'd', ð: 'd', þ: 'th', ı: 'i', ħ: 'h', ə: 'e',
}
const SPECIAL_LETTERS = /[äöüßæœøåłđðþıħə]/g
const foldCache = new Map<string, string>()

/** "Müller", "MÜLLER" and "Mueller" share one key; so do "José" and "Jose". */
export function fold(text: string): string {
  let key = foldCache.get(text)
  if (key === undefined) {
    key = text.normalize('NFC').toLowerCase()
    if (!/^[a-z]*$/.test(key)) {
      key = key.replace(SPECIAL_LETTERS, (letter) => SPECIAL[letter]!).normalize('NFD').replace(/\p{M}/gu, '')
    }
    if (foldCache.size > 400_000) foldCache.clear()
    foldCache.set(text, key)
  }
  return key
}

/** Like `fold`, but an umlaut loses its dots: "Muller" is a frequent way to write "Müller". */
export function foldBare(text: string): string {
  return text.normalize('NFC').toLowerCase().replace(/ß/g, 'ss').replace(/[øœ]/g, 'o').replace(/æ/g, 'a')
    .replace(SPECIAL_LETTERS, (letter) => ('äöü'.includes(letter) ? letter : SPECIAL[letter]!))
    .normalize('NFD').replace(/\p{M}/gu, '')
}

/** Lower case with umlauts kept, ß as ss: the spelling used in the German word list. */
export function dictionaryForm(text: string): string {
  return text.normalize('NFC').toLowerCase().replace(/ß/g, 'ss')
}

/** Edit distance where swapping two neighbouring letters counts once. Stops early above `limit`. */
export function editDistance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1
  let beforePrevious: number[] = []
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    let best = i
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1]
      let cost = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + (same ? 0 : 1))
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cost = Math.min(cost, beforePrevious[j - 2]! + 1)
      current.push(cost)
      if (cost < best) best = cost
    }
    if (best > limit) return limit + 1
    beforePrevious = previous
    previous = current
  }
  return previous[b.length]!
}

/** Cologne phonetics: German words that sound alike get the same code ("Meier", "Mayr", "Meyer"). */
export function soundCode(key: string): string {
  let code = ''
  for (let i = 0; i < key.length; i++) {
    const letter = key[i]!
    const next = key[i + 1] ?? ''
    const before = key[i - 1] ?? ''
    if ('aeijouy'.includes(letter)) code += '0'
    else if (letter === 'b') code += '1'
    else if (letter === 'p') code += next === 'h' ? '3' : '1'
    else if (letter === 'd' || letter === 't') code += 'csz'.includes(next) && next ? '8' : '2'
    else if ('fvw'.includes(letter)) code += '3'
    else if ('gkq'.includes(letter)) code += '4'
    else if (letter === 'c') {
      if (i === 0) code += 'ahkloqrux'.includes(next) && next ? '4' : '8'
      else code += 'sz'.includes(before) ? '8' : 'ahkoqux'.includes(next) && next ? '4' : '8'
    } else if (letter === 'x') code += 'ckq'.includes(before) && before ? '8' : '48'
    else if (letter === 'l') code += '5'
    else if (letter === 'm' || letter === 'n') code += '6'
    else if (letter === 'r') code += '7'
    else if (letter === 's' || letter === 'z') code += '8'
  }
  const squeezed = code.replace(/(.)\1+/g, '$1')
  return squeezed.slice(0, 1) + squeezed.slice(1).replace(/0/g, '')
}

/** Small words inside surnames. They stay as they are: "von Allmen" becomes "von Zellweger". */
const PARTICLES = new Set([
  'von', 'van', 'vom', 'zu', 'zum', 'zur', 'zer', 'zen', 'der', 'den', 'dem', 'ten', 'ter', 'te', 'auf', 'aus', 'im', 'in', 'am', 'an',
  'de', 'del', 'della', 'delle', 'dello', 'dell', 'dei', 'degli', 'di', 'da', 'dal', 'dalla', 'do', 'dos', 'das', 'du', 'des',
  'la', 'le', 'les', 'lo', 'li', 'los', 'las', 'l', 'd', 'o', 'mc', 'mac', 'st', 'san', 'santa', 'saint',
  'el', 'al', 'ul', 'ur', 'bin', 'ben', 'ibn', 'bint', 'abu', 'abd', 'y', 'e', 'i',
])

export function isParticle(key: string): boolean {
  return PARTICLES.has(key)
}

/** An abbreviated first name: "H." */
export function isInitial(text: string): boolean {
  return /^\p{Lu}\.?$/u.test(text)
}

/** Typed into a name field by mistake: "Dr. Nadig". */
const ABBREVIATED_TITLES = new Set(['dr', 'prof', 'med', 'phil', 'dipl', 'lic'])

export type NameField = 'first' | 'last'

/**
 * The significant words of a name field: "von Allmen-Müller" gives "Allmen" and
 * "Müller". First names only skip small words in lower case, because "Ben" is a
 * name of its own. A field that consists of small words only is taken literally.
 */
export function nameParts(name: string, field: NameField): string[] {
  const all = splitWords(name)
  const parts = all.filter((word) => !(isParticle(word.key) && (field === 'last' || word.shape === 'lower')) && !ABBREVIATED_TITLES.has(word.key))
  return (parts.length > 0 ? parts : all).map((word) => word.text)
}

/** Replaces the significant words of a name field one by one and keeps the rest. */
export function mapNameParts(name: string, field: NameField, replace: (part: string, index: number) => string): string {
  const parts = nameParts(name, field)
  let index = 0
  let position = 0
  let result = ''
  for (const word of splitWords(name)) {
    const replacement = word.text === parts[index] ? replace(word.text, index++) : word.text
    result += name.slice(position, word.start) + replacement
    position = word.end
  }
  return result + name.slice(position)
}

/** "MÜLLER-MEIER" and "müller" as one would write them in a letter. */
export function properCase(name: string): string {
  // Names from Finder can have decomposed umlauts, which are longer.
  const composed = name.normalize('NFC')
  return splitWords(composed).reduce((result, word) => {
    if (word.shape !== 'upper' && word.shape !== 'lower') return result
    const particle = isParticle(word.key)
    const cased = particle ? word.text.toLowerCase() : word.text[0]!.toUpperCase() + word.text.slice(1).toLowerCase()
    return result.slice(0, word.start) + cased + result.slice(word.end)
  }, composed)
}

/** Writes a replacement in the manner of the word it replaces. */
export function adoptCase(model: Word, replacement: string): string {
  if (model.shape === 'upper') return replacement.toUpperCase()
  if (model.shape === 'lower') return replacement.toLowerCase()
  return replacement
}

/** "Zürcher" as part of an e-mail address or a link. */
export function toAscii(text: string): string {
  return text.normalize('NFC').replace(/[^\x00-\x7F]/g, (letter) => {
    const plain = fold(letter.toLowerCase())
    return letter === letter.toLowerCase() ? plain : plain[0]!.toUpperCase() + plain.slice(1)
  })
}
