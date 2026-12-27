import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Gender } from '../types'
import { dictionaryForm, fold } from './words'

interface FirstNameEntry { male: number; female: number }
export interface Eponym { cues: string[] }
interface Pools { male: string[]; female: string[]; last: string[] }

/** Name statistics and word lists that ship with the app. */
export class Gazetteer {
  private readonly compounds = new Map<string, boolean>()

  private constructor(
    private readonly firstNames: Map<string, FirstNameEntry>,
    private readonly surnames: Map<string, number>,
    private readonly words: Set<string>,
    private readonly kinds: Map<string, Set<string>>,
    private readonly eponyms: Map<string, Eponym>,
    private readonly places: Set<string>,
    readonly pools: Pools,
    /** Further common names, for practices with more patients than there are chosen replacements. */
    readonly reserve: Pools,
  ) {}

  static async load(directory: string): Promise<Gazetteer> {
    const lines = async (file: string) =>
      (await readFile(join(directory, file), 'utf8')).split(/\r?\n/).filter((line) => line !== '')
    const [first, last, words, ambiguous, eponyms, places, male, female, poolLast] = await Promise.all([
      lines('firstnames.tsv'), lines('surnames.tsv'), lines('words.txt'), lines('ambiguous.tsv'), lines('eponyms.txt'), lines('places.txt'),
      lines('replacement_first_m.txt'), lines('replacement_first_f.txt'), lines('replacement_last.txt'),
    ])

    const firstNames = new Map<string, FirstNameEntry>()
    for (const line of first) {
      const [name = '', , maleCount, femaleCount] = line.split('\t')
      const entry = firstNames.get(fold(name)) ?? { male: 0, female: 0 }
      entry.male += Number(maleCount)
      entry.female += Number(femaleCount)
      firstNames.set(fold(name), entry)
    }
    const surnames = new Map<string, number>()
    for (const line of last) {
      const [name = '', count] = line.split('\t')
      surnames.set(fold(name), (surnames.get(fold(name)) ?? 0) + Number(count))
    }
    const kinds = new Map<string, Set<string>>()
    for (const line of ambiguous) {
      const [token = '', list = ''] = line.split('\t')
      kinds.set(fold(token), new Set(list.split(',').map((kind) => kind.trim())))
    }
    const eponymMap = new Map<string, Eponym>()
    for (const line of eponyms) {
      const [name = '', cues = ''] = line.split('\t')
      eponymMap.set(fold(name), { cues: cues.split(',').map((cue) => fold(cue.trim())).filter(Boolean) })
    }
    const wordSet = new Set(words.map(dictionaryForm))
    const isSuitable = (name: string) => /^\p{Lu}\p{Ll}{3,}$/u.test(name) && !wordSet.has(dictionaryForm(name)) && !kinds.has(fold(name)) && !eponymMap.has(fold(name))
    const reserve: Pools = {
      male: first.flatMap((line) => { const [name = '', , m, f] = line.split('\t'); return Number(m) >= 50 && Number(f) * 50 < Number(m) && isSuitable(name) ? [name] : [] }),
      female: first.flatMap((line) => { const [name = '', , m, f] = line.split('\t'); return Number(f) >= 50 && Number(m) * 50 < Number(f) && isSuitable(name) ? [name] : [] }),
      last: last.flatMap((line) => { const [name = '', count] = line.split('\t'); return Number(count) >= 50 && !firstNames.has(fold(name)) && isSuitable(name) ? [name] : [] }),
    }
    return new Gazetteer(firstNames, surnames, wordSet, kinds, eponymMap, new Set(places.map(fold)), { male, female, last: poolLast }, reserve)
  }

  /** How many residents have this first name. */
  firstCount(key: string): number {
    const entry = this.firstNames.get(key)
    return entry ? entry.male + entry.female : 0
  }

  lastCount(key: string): number {
    return this.surnames.get(key) ?? 0
  }

  /** Usual gender of a first name, 'u' if unknown or used for both. */
  genderOf(key: string): Gender {
    const entry = this.firstNames.get(key)
    if (!entry) return 'u'
    const share = entry.female / (entry.male + entry.female)
    return share >= 0.85 ? 'f' : share <= 0.15 ? 'm' : 'u'
  }

  /** An ordinary German word, in any inflected form. */
  isWord(text: string): boolean {
    return this.words.has(dictionaryForm(text))
  }

  /**
   * Also recognises compounds that no word list contains ("Wortschatztest").
   * Rare surnames can look like one, so only use this where a name is unlikely.
   */
  isWordOrCompound(text: string): boolean {
    if (this.isWord(text)) return true
    const key = fold(text)
    if (key.length < 8 || this.lastCount(key) > 0 || this.firstCount(key) > 0) return false
    let known = this.compounds.get(key)
    if (known === undefined) {
      known = this.isCompound(dictionaryForm(text), 3)
      this.compounds.set(key, known)
    }
    return known
  }

  private isCompound(word: string, maxParts: number): boolean {
    for (let split = 4; split <= word.length - 4; split++) {
      if (!this.words.has(word.slice(0, split))) continue
      const rest = word.slice(split)
      for (const link of ['', 's', 'es', 'n', 'en', 'er', 'e']) {
        if (!rest.startsWith(link)) continue
        const tail = rest.slice(link.length)
        if (tail.length >= 4 && (this.words.has(tail) || (maxParts > 2 && this.isCompound(tail, maxParts - 1)))) return true
      }
    }
    return false
  }

  /** Also ordinary when written in lower case: "klein", "lang". */
  isLowerCaseWord(key: string): boolean {
    return this.kinds.get(key)?.has('lowerword') ?? false
  }

  isPlace(key: string): boolean {
    return this.places.has(key) || (this.kinds.get(key)?.has('place') ?? false)
  }

  isMonth(key: string): boolean {
    return this.kinds.get(key)?.has('month') ?? false
  }

  isPlaceOrMonth(key: string): boolean {
    return this.isPlace(key) || this.isMonth(key)
  }

  eponym(key: string): Eponym | undefined {
    return this.eponyms.get(key)
  }
}
