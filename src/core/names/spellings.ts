/** Finds misspelt and differently spelt forms of known names among the words of the documents. */
import type { Gazetteer } from './gazetteer'
import { NOT_NAMES, ROLES, SALUTATIONS, TITLES } from './language'
import { dictionaryForm, editDistance, fold, isParticle, properCase, soundCode, type Word } from './words'

export interface VocabularyEntry {
  /** Most frequent spelling outside of addresses, if there is one. */
  text: string
  key: string
  count: number
  /** Occurs at least once with a capital letter. */
  capitalised: boolean
  /** Occurs outside of e-mail addresses and links. */
  inText: boolean
}

export class Vocabulary {
  readonly entries = new Map<string, VocabularyEntry>()
  private readonly spellings = new Map<string, Map<string, number>>()

  add(word: Word, inAddress = false): void {
    let entry = this.entries.get(word.key)
    if (!entry) {
      entry = { text: word.text, key: word.key, count: 0, capitalised: false, inText: false }
      this.entries.set(word.key, entry)
      this.spellings.set(word.key, new Map())
    }
    entry.count++
    if (word.shape !== 'lower') entry.capitalised = true
    if (inAddress) return
    if (!entry.inText) entry.text = word.text
    entry.inText = true
    const spellings = this.spellings.get(word.key)!
    const count = (spellings.get(word.text) ?? 0) + 1
    spellings.set(word.text, count)
    if (count > (spellings.get(entry.text) ?? 0)) entry.text = word.text
  }

  has(key: string): boolean {
    return this.entries.has(key)
  }

  /** "Dávid" for "David" if the text only knows the former; addresses have no accents. */
  spellingFor(part: string): string {
    const entry = this.entries.get(fold(part))
    const isUsed = [...(this.spellings.get(fold(part))?.keys() ?? [])].some((spelling) => dictionaryForm(spelling) === dictionaryForm(part))
    return entry?.inText && !isUsed ? properCase(entry.text) : part
  }
}

export interface Spelling { text: string; key: string; count: number; distance: number }

/** Words that could be a misspelling at all; worked out once per scan. */
export function misspellingCandidates(vocabulary: Vocabulary, gazetteer: Gazetteer): VocabularyEntry[] {
  return [...vocabulary.entries.values()].filter(({ key, text, capitalised, inText }) => {
    if (!inText) return false
    if (key.length < 4 || (!capitalised && key.length < 6)) return false
    if (NOT_NAMES.has(key) || ROLES.has(key) || SALUTATIONS.has(key) || TITLES.has(key) || isParticle(key)) return false
    if (gazetteer.eponym(key) || gazetteer.isPlaceOrMonth(key)) return false
    return !gazetteer.isWord(text) && !(key.endsWith('s') && gazetteer.isWord(text.slice(0, -1)))
  })
}

/** Spellings of one name part among the unusual words of the documents. */
export function findSpellings(part: string, candidates: readonly VocabularyEntry[], gazetteer: Gazetteer): Spelling[] {
  const found: Spelling[] = []
  for (const { key, text, count } of candidates) {
    if (isMisspelling(part, key, gazetteer)) {
      found.push({ text, key, count, distance: editDistance(part, key, 2) })
    } else if (key.endsWith('s') && !part.endsWith('s') && isMisspelling(part, key.slice(0, -1), gazetteer)) {
      found.push({ text: text.slice(0, -1), key: key.slice(0, -1), count, distance: editDistance(part, key.slice(0, -1), 2) })
    }
  }
  return found.sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
}

export function isMisspelling(part: string, word: string, gazetteer: Gazetteer): boolean {
  if (part === word || part.length < 4 || word.length < 4) return false
  if (word === `${part}s` || part === `${word}s`) return false // the genitive
  if (word === `${part}a` || part === `${word}a`) return false // Thivyan and Thivyana
  // "Asndra" is Sandra, but Dilushan is not Nilushan.
  const sameStart = part[0] === word[0]
  if (!sameStart && !(part.length >= 6 && part[0] === word[1] && part[1] === word[0])) return false
  // Cheap checks first: this runs for every name with every unusual word of the documents.
  const limit = sameStart && part.length >= 5 ? 2 : 1
  const distance = editDistance(part, word, limit)
  if (distance > limit) return false
  const soundsAlike = soundCode(part) === soundCode(word)
  if (distance === 2 && part.length < 9 && !soundsAlike) return false

  // A name in its own right ("Daniel" and "Daniela", "Keller" and "Heller") is another person,
  // unless it is merely another way to write the same sound ("Meier" and "Meyer").
  const isKnownName = gazetteer.firstCount(word) >= 20 || gazetteer.lastCount(word) >= 20
  if (!isKnownName) return true
  if (!soundsAlike || !sameStart) return false
  const [a, b] = [gazetteer.genderOf(part), gazetteer.genderOf(word)]
  return a === 'u' || b === 'u' || a === b
}
