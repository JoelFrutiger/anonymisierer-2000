import type { Edit, Gender } from '../types'
import type { Gazetteer } from './gazetteer'
import {
  AFTER_EPONYMS, AFTER_OCCUPATIONS, ALSO_FIRST_NAMES, ALWAYS_NAMES, BEFORE_EPONYMS, BEFORE_MONTHS, BEFORE_PLACES, DETERMINERS, FOREIGN_WORDS, NOT_NAMES, ROLES, SALUTATIONS, TITLES,
} from './language'
import { addressesIn, adoptCase, dictionaryForm, fold, foldBare, isInitial, isParticle, nameParts, splitWords, toAscii, type NameField, type Word } from './words'

/** One person seen from the side that is searched for. */
export interface MatchEntry {
  id: string
  first: string
  last: string
  toFirst: string
  toLast: string
  gender: Gender
  /** false: the name is recognised but stays. */
  enabled: boolean
  variants: { text: string; part: string }[]
}

export interface Match extends Edit {
  owners: MatchEntry[]
  /** Key of the name part. */
  part: string
  /** Not an everyday word: must never be left over in an anonymised document. */
  distinctive: boolean
}

export interface MatchResult {
  matches: Match[]
  /** Everyday words equal to a name that were left alone: "der Koch". */
  kept: { start: number; end: number }[]
  /** Names of persons who stay as they are. */
  unticked: { start: number; end: number }[]
}

interface Target {
  part: string
  /** Exact lower-case spelling, to tell Mélanie from Melanie. */
  spelling: string
  field: NameField
  to: string
  owners: MatchEntry[]
  /** Several names written as one word: "hanspeter", "annamueller". */
  joined?: boolean
}

interface Hit {
  start: number
  end: number
  word: Word
  index: number
  target: Target
  suffix: string
  /** Part of a longer word or of an address: context rules do not apply. */
  embedded: boolean
  inAddress: boolean
}

interface Embedded { target: Target; at: number; length: number }

/** "Fritsches" is the genitive of Fritsche, "müllersche" belongs to Müller. */
const ENDINGS = [/^(.{3,})(s)$/, /^(.{3,})(sche[nrsm]?)$/]

/** Finds all forms of a set of names in running text and proposes the replacements. */
export class Matcher {
  /** By folded key; more than one entry if people differ only in an accent. */
  private readonly targets = new Map<string, Target[]>()
  /** "muller@..." for Müller; only looked at in addresses. */
  private readonly bare = new Map<string, Target>()
  /** The same addresses stand in every letterhead. */
  private readonly embedded = new Map<string, Embedded[]>()
  /** Spellings that consist of several words, by their first word. */
  private readonly phrases = new Map<string, { keys: string[]; target: Target }[]>()

  constructor(
    private readonly entries: readonly MatchEntry[],
    /** Single words that are never touched. */
    private readonly untouchable: ReadonlySet<string>,
    private readonly gazetteer: Gazetteer,
  ) {
    for (const entry of entries) {
      this.addField(entry, 'first', entry.first, entry.toFirst)
      this.addField(entry, 'last', entry.last, entry.toLast)
    }
    for (const entry of entries) this.addJoinedNames(entry)
    for (const entry of entries) {
      for (const variant of entry.variants) this.addVariant(entry, variant)
    }
  }

  /** The name part a word stands for, spelling variants and genitive included. */
  has(key: string): boolean {
    return this.lookUp(key) !== null
  }

  private addField(entry: MatchEntry, field: NameField, name: string, to: string): void {
    const parts = nameParts(name, field)
    const replacements = nameParts(to, field)
    parts.forEach((part, index) => {
      if (isInitial(part)) return
      this.addTarget(fold(part), { part: fold(part), spelling: dictionaryForm(part), field, to: replacements[index] ?? '', owners: [entry] })
      const bare = foldBare(part)
      if (bare !== fold(part) && !this.bare.has(bare)) this.bare.set(bare, this.targetFor(fold(part), part)!)
    })
  }

  /** "Hanspeter" for Hans-Peter, "annamueller" and "muelleranna" in addresses and file names. */
  private addJoinedNames(entry: MatchEntry): void {
    const first = nameParts(entry.first, 'first')
    const last = nameParts(entry.last, 'last')
    const [toFirst, toLast] = [nameParts(entry.toFirst, 'first').join(''), nameParts(entry.toLast, 'last').join('')]
    const add = (parts: string[], to: string) => {
      const key = parts.map(fold).join('')
      if (parts.length < 2 || parts.some(isInitial) || key.length < 6 || this.targets.has(key)) return
      this.targets.set(key, [{ part: key, spelling: key, field: 'first', to, owners: [entry], joined: true }])
    }
    add(first, entry.toFirst)
    if (first.length === 0 || last.length === 0) return
    add([...first, ...last], toFirst + toLast)
    add([...last, ...first], toLast + toFirst)
    // "MariaDaSilva.pdf"
    const [whole, toWhole] = [splitWords(entry.last), splitWords(entry.toLast)].map((words) => words.map((word) => word.text))
    if (whole!.length === last.length) return
    add([...first, ...whole!], toFirst + toWhole!.join(''))
    add([...whole!, ...first], toWhole!.join('') + toFirst)
  }

  private addTarget(key: string, target: Target): void {
    const list = this.targets.get(key) ?? []
    this.targets.set(key, list)
    const existing = list.find((other) => other.spelling === target.spelling)
    if (!existing) {
      list.push(target)
      return
    }
    if (!existing.owners.includes(target.owners[0]!)) existing.owners.push(target.owners[0]!)
    // A person who stays as is does not know the replacement; take it from one who does.
    if (!existing.owners[0]!.enabled && target.owners[0]!.enabled) {
      existing.to = target.to
      existing.owners.reverse()
    }
  }

  private addVariant(entry: MatchEntry, variant: { text: string; part: string }): void {
    const target = this.targetFor(fold(variant.part), variant.part)
    const keys = splitWords(variant.text).map((word) => word.key)
    if (!target || keys.length === 0) return
    if (keys.length === 1) {
      if (!this.targets.has(keys[0]!)) this.targets.set(keys[0]!, [target])
      return
    }
    const list = this.phrases.get(keys[0]!) ?? []
    list.push({ keys, target: { ...target, owners: [entry] } })
    this.phrases.set(keys[0]!, list)
  }

  private targetFor(key: string, text = ''): Target | undefined {
    const list = this.targets.get(key)
    if (!list || list.length === 1) return list?.[0]
    const spelling = dictionaryForm(text)
    return list.find((target) => target.spelling === spelling) ?? list.find((target) => target.owners.some((owner) => owner.enabled)) ?? list[0]
  }

  private lookUp(key: string, text = ''): { target: Target; suffix: string } | null {
    if (this.untouchable.has(key)) return null
    const exact = this.targetFor(key, text)
    if (exact) return { target: exact, suffix: '' }
    if (!key.endsWith('s') && !key.includes('sche')) return null
    for (const ending of ENDINGS) {
      const [, stem, suffix] = ending.exec(key) ?? []
      if (stem === undefined || suffix === undefined || this.untouchable.has(stem)) continue
      const target = this.targetFor(stem, text.slice(0, -suffix.length))
      if (target) return { target, suffix }
    }
    return null
  }

  /** `words`: the words of the text, if they are known already. */
  find(text: string, words: Word[] = splitWords(text)): MatchResult {
    const result: MatchResult = { matches: [], kept: [], unticked: [] }
    if (this.targets.size === 0) return result
    const hits = this.collectHits(text, words)
    if (hits.length === 0) return result

    const byIndex = new Map<number, Hit>()
    for (const hit of hits) if (!byIndex.has(hit.index)) byIndex.set(hit.index, hit)
    for (const hit of hits) {
      const owners = this.ownersInContext(text, words, byIndex, hit)
      if (!owners.some((owner) => owner.enabled)) {
        result.unticked.push({ start: hit.start, end: hit.end })
        continue
      }
      if (!this.isMeantAsName(text, words, byIndex, hit)) {
        result.kept.push({ start: hit.start, end: hit.end })
        continue
      }
      const apostrophe = hasGenitiveApostrophe(text, hit)
      result.matches.push({
        start: hit.start,
        end: apostrophe ? hit.end + 1 : hit.end,
        text: this.replacementFor(hit, apostrophe),
        owners,
        part: hit.target.part,
        distinctive: !this.isEverydayWord(hit.word) && !hit.embedded,
      })
      this.addInitials(text, words, hit, owners, result.matches)
    }
    result.matches.sort((a, b) => a.start - b.start || a.end - b.end)
    result.matches = result.matches.filter((match, index, all) => index === 0 || match.start >= all[index - 1]!.end)
    return result
  }

  private collectHits(text: string, words: Word[]): Hit[] {
    const hits: Hit[] = []
    const addresses = addressesIn(text)
    for (let index = 0; index < words.length; index++) {
      const word = words[index]!
      const phrase = this.phraseAt(text, words, index)
      if (phrase) {
        hits.push({ start: word.start, end: words[index + phrase.keys.length - 1]!.end, word, index, target: phrase.target, suffix: '', embedded: false, inAddress: false })
        index += phrase.keys.length - 1
        continue
      }
      const inAddress = addresses.some((address) => word.start >= address.start && word.end <= address.end)
      const bare = inAddress && !this.untouchable.has(word.key) ? this.bare.get(word.key) : undefined
      const found = this.lookUp(word.key, word.text) ?? (bare ? { target: bare, suffix: '' } : null)
      // The end of a domain ("hin.ch") is never a name.
      if (inAddress && word.text.length < 4 && addresses.some((address) => word.end === address.end)) continue
      if (found) {
        hits.push({ start: word.start, end: word.end, word, index, ...found, embedded: inAddress || found.target.joined === true, inAddress })
      } else if (inAddress) {
        this.collectEmbedded(word, index, hits)
      } else if (word.shape === 'mixed') {
        this.collectCamelCase(word, index, hits)
      }
    }
    return hits
  }

  private phraseAt(text: string, words: Word[], index: number) {
    return this.phrases.get(words[index]!.key)?.find((phrase) =>
      phrase.keys.every((key, offset) => {
        const word = words[index + offset]
        return word?.key === key && (offset === 0 || isClose(text, words[index + offset - 1]!, word))
      }))
  }

  /** "hmueller@..." contains "mueller", "ottlea@..." even two names. */
  private collectEmbedded(word: Word, index: number, hits: Hit[]): void {
    let found = this.embedded.get(word.text)
    if (!found) this.embedded.set(word.text, found = this.findEmbedded(word.text.toLowerCase()))
    for (const { target, at, length } of found) {
      const start = word.start + at
      hits.push({ start, end: start + length, word, index, target, suffix: '', embedded: true, inAddress: true })
    }
  }

  private findEmbedded(text: string): Embedded[] {
    // "zuerich" contains Erich and "kellermann" Keller, but they are words of their own.
    const key = fold(text)
    if (this.gazetteer.isPlace(key) || this.gazetteer.isWord(text) || this.gazetteer.firstCount(key) >= 20 || this.gazetteer.lastCount(key) >= 20) return []
    const candidates: Embedded[] = []
    const collect = (part: string, target: Target) => {
      const at = part.length >= 3 && !this.untouchable.has(part) ? text.indexOf(part) : -1
      if (at >= 0) candidates.push({ target, at, length: part.length })
    }
    for (const [part, [target]] of this.targets) collect(part, target!)
    for (const [part, target] of this.bare) collect(part, target)
    const found: Embedded[] = []
    for (const candidate of candidates.sort((a, b) => b.length - a.length)) {
      if (found.every((other) => candidate.at >= other.at + other.length || other.at >= candidate.at + candidate.length)) found.push(candidate)
    }
    // Three letters alone are found in many words; next to the other half of the name they are the name.
    return found.filter((one) => one.length > 3 || found.some((other) => other !== one && other.length > 3 && other.target.owners.some((owner) => one.target.owners.includes(owner))))
  }

  /** "HansMüller" as in file names. */
  private collectCamelCase(word: Word, index: number, hits: Hit[]): void {
    if (word.end - word.start !== word.text.length) return
    for (const piece of word.text.matchAll(/\p{Lu}[\p{Ll}\p{M}]+|\p{Lu}+(?!\p{Ll})/gu)) {
      const [part] = splitWords(piece[0])
      const found = part && this.lookUp(part.key, part.text)
      if (!found) continue
      const start = word.start + piece.index
      hits.push({ start, end: start + piece[0].length, word: { ...part, start, end: start + piece[0].length }, index, ...found, embedded: true, inAddress: false })
    }
  }

  /** Narrows "Müller" down to the right member of the family where the text allows it. */
  private ownersInContext(text: string, words: Word[], hits: Map<number, Hit>, hit: Hit): MatchEntry[] {
    let owners = hit.target.owners
    if (owners.length === 1) return owners
    if (hit.target.field === 'last' && !hit.embedded) {
      const initials = this.initialsBeside(text, words, hit)
      const abbreviated = initials.length > 0 ? owners.filter((owner) => matchesInitials(owner.first, initials)) : []
      if (abbreviated.length > 0) return abbreviated
    }
    if (hit.target.field === 'first' && !hit.embedded) {
      const initial = this.surnameInitialAfter(text, words, hit)
      const abbreviated = initial ? owners.filter((owner) => matchesSurnameInitial(owner, initial)) : []
      if (abbreviated.length > 0) return abbreviated
    }
    // In "Müller Beat, Müller Anna" the name directly beside counts more than the one after the comma.
    const isDirect = (other: Hit) => /^[ \u00A0-]*$/.test(text.slice(Math.min(other.end, hit.end), Math.max(other.start, hit.start)))
    const neighbours = this.neighbours(text, words, hits, hit).sort((a, b) => Number(isDirect(b)) - Number(isDirect(a)))
    for (const neighbour of neighbours) {
      const shared = owners.filter((owner) => neighbour.target.owners.includes(owner) && neighbour.target.field !== hit.target.field)
      if (shared.length > 0) owners = shared
    }
    if (owners.length > 1) {
      const gender = SALUTATIONS.get(this.titleBefore(text, words, hit.index) ?? '')
      const matching = owners.filter((owner) => owner.gender === gender)
      if (matching.length > 0) owners = matching
    }
    return owners
  }

  private neighbours(text: string, words: Word[], hits: Map<number, Hit>, hit: Hit): Hit[] {
    const found: Hit[] = []
    for (const step of [-1, 1]) {
      let index = hit.index
      for (let distance = 0; distance < 4; distance++) {
        const from = words[index]!
        const to = words[index + step]
        if (!to || !isClose(text, step < 0 ? to : from, step < 0 ? from : to)) break
        index += step
        const neighbour = hits.get(index)
        if (neighbour) found.push(neighbour)
        else if (!isParticle(to.key) && !(to.text.length === 1 && to.shape !== 'lower')) break
      }
    }
    return found
  }

  /** The salutation, title or role directly before a name: "Frau Dr. med. Müller" gives "frau". */
  private titleBefore(text: string, words: Word[], index: number): string | null {
    let title: string | null = null
    for (let i = index - 1; i >= Math.max(0, index - 6); i--) {
      const word = words[i]!
      if (!isClose(text, word, words[i + 1]!)) break
      if (SALUTATIONS.has(word.key)) return word.key
      if (TITLES.has(word.key)) title = word.key
      else if (ROLES.has(word.key)) return title ?? word.key
      else if (!isParticle(word.key) && !(word.text.length === 1) && this.gazetteer.firstCount(word.key) === 0) break
    }
    return title
  }

  private isEverydayWord(word: Word): boolean {
    if (ALWAYS_NAMES.has(word.key)) return false
    return this.gazetteer.isWord(word.text) || this.gazetteer.isPlaceOrMonth(word.key) || NOT_NAMES.has(word.key) || (isParticle(word.key) && word.shape === 'lower')
  }

  private isMeantAsName(text: string, words: Word[], hits: Map<number, Hit>, hit: Hit): boolean {
    if (hit.embedded) return true
    const { word, index } = hit
    const isPartOfFullName = this.neighbours(text, words, hits, hit).some((other) =>
      other.target.part !== hit.target.part && other.target.owners.some((owner) => hit.target.owners.includes(owner)))
    const isAnnounced = isPartOfFullName || this.titleBefore(text, words, index) !== null
    if (this.isEponymUse(text, words, index, isAnnounced)) return false
    // A cell or line that holds nothing but the name: a list of patients.
    if (word.shape !== 'lower' && text.trim() === text.slice(hit.start, hit.end)) return true
    // "Ben" and "Mari" are small words in other languages only.
    const isFirstName = hit.target.field === 'first' && word.shape !== 'lower' && (isParticle(word.key) || (ALSO_FIRST_NAMES.has(word.key) && !this.gazetteer.isMonth(word.key)))
    if (isFirstName && !this.gazetteer.isWord(word.text)) return true
    const functionWord = (isParticle(word.key) && (word.shape === 'lower' || this.gazetteer.isWord(word.text))) || NOT_NAMES.has(word.key)
    const ambiguous = word.shape === 'lower' ? this.gazetteer.isLowerCaseWord(word.key) || functionWord || isForeign(words) : this.isEverydayWord(word)
    if (!ambiguous) return true

    const previous = index > 0 && isClose(text, words[index - 1]!, word) ? words[index - 1]! : null
    if (word.shape === 'lower') {
      // "peter weiss" and "herr weiss" are names, "Peter weiss nicht" is not.
      return previous !== null && previous.shape === 'lower' && (hits.has(index - 1) || SALUTATIONS.has(previous.key))
    }
    if (isAnnounced) return true
    if (previous && previous.shape !== 'lower' && this.gazetteer.firstCount(previous.key) >= 50 && !this.gazetteer.isWord(previous.text)) return true
    if (functionWord) return false
    // Only a word directly before counts: in "Sie willigt ein. Keller geht." the sentence ends in between.
    const determiner = previous && /^\s+$/.test(text.slice(previous.end, word.start)) ? previous : null
    // "van den Berg" is a surname with its small words.
    if (determiner && hit.target.owners.some((owner) => fold(owner.last).includes(`${determiner.key} ${word.key}`))) return true
    const after = words[index + 1]
    // "Die Keller-Akte liegt bei Mathys."
    if (text[word.end] === '-' && after && after.start === word.end + 1 && after.shape !== 'lower') return true
    // "in Roths Akte", but not "in Roth"
    if (hit.suffix === 's' && determiner && this.gazetteer.isPlace(word.key.slice(0, -1)) && BEFORE_PLACES.has(determiner.key)) return true
    // "die Beiständin, die Keller betreut"
    if (determiner && /^(?:die|das|den|dem)$/.test(determiner.text) && /,\s*$/.test(text.slice(0, determiner.start)) && after?.shape === 'lower'
      && !AFTER_OCCUPATIONS.has(after.key) && !/^(?:ist|war|sei|wird|wurde|werden|gelernt|aus)$/.test(after.text)) return true
    if (determiner?.key === 'als') return determiner.shape === 'title' || this.startsClause(text, words, index)
    if (determiner && DETERMINERS.has(determiner.key)) return false
    if (determiner && this.gazetteer.isPlace(word.key) && BEFORE_PLACES.has(determiner.key)) return false
    if (this.gazetteer.isMonth(word.key)) {
      if (determiner && BEFORE_MONTHS.has(determiner.key)) return false
      if (/\d\.?\s*$/.test(text.slice(Math.max(0, word.start - 4), word.start))) return false
      if (/^\s*\d{4}\b/.test(text.slice(word.end, word.end + 8))) return false
    }
    return true
  }

  /** "als Keller anrief", but not "als Koch im Restaurant" */
  private startsClause(text: string, words: Word[], index: number): boolean {
    const after = words[index + 1]
    return after !== undefined && after.shape === 'lower' && !AFTER_OCCUPATIONS.has(after.key) && /^\s+$/.test(text.slice(words[index]!.end, after.start))
  }

  /** "Morbus Parkinson", "Beck-Depressions-Inventar". */
  private isEponymUse(text: string, words: Word[], index: number, isAnnounced: boolean): boolean {
    const word = words[index]!
    const eponym = this.gazetteer.eponym(word.key) ?? (word.key.endsWith('s') ? this.gazetteer.eponym(word.key.slice(0, -1)) : undefined)
    if (!eponym) return false
    // "Beck" is a common surname, "Parkinson" is not.
    const isSurname = eponym.cues.length > 0 || this.gazetteer.lastCount(word.key) >= 20
    const before = words[index - 1]
    if (before && isClose(text, before, word) && BEFORE_EPONYMS.has(before.key) && !((isSurname || isAnnounced) && before.key === 'm')) return true
    if (isAnnounced && text[word.end] !== '-') return false
    if (!isSurname) return true
    const after = words[index + 1]
    if (!after || !/^[ \u00A0-]$/.test(text.slice(word.end, after.start))) return false
    // "Weber Depression" is a patient, "Beck-Depressions-Inventar" a test.
    if (text[word.end] === '-' && AFTER_EPONYMS.has(after.key)) return true
    if (text[word.end] !== '-') return false
    const second = words[index + 2]
    const isChain = second !== undefined && text.slice(after.end, second.start) === '-'
    return eponym.cues.some((cue) => after.key.startsWith(cue) || (isChain && second.key.startsWith(cue)))
  }

  private replacementFor({ target, suffix, word, embedded, inAddress }: Hit, apostrophe: boolean): string {
    let replacement = inAddress ? target.to.replace(/[\s-]/g, '') : target.to
    if (suffix.startsWith('sche')) replacement += suffix
    // "Hans’ Mutter" becomes "Beats Mutter" and vice versa.
    else if (suffix === 's' || apostrophe) replacement += /[sxzß]$/i.test(replacement) ? '’' : 's'
    replacement = adoptCase(word, replacement)
    const isPlain = inAddress || (embedded && target.joined && toAscii(word.text) === word.text)
    return isPlain ? toAscii(replacement) : replacement
  }

  /** The "M." in "Anna M." */
  private surnameInitialAfter(text: string, words: Word[], hit: Hit): Word | null {
    const next = words[hit.index + 1]
    return next && isAbbreviated(text, next) && /^[ \u00A0]+$/.test(text.slice(hit.end, next.start)) ? next : null
  }

  /** The abbreviated first names in "H. P. von Müller" or "Müller, H.", but not the "R." in "Thomas R. Keller". */
  private initialsBeside(text: string, words: Word[], hit: Hit): Word[] {
    const before: Word[] = []
    let i = hit.index - 1
    for (; i >= 0 && isClose(text, words[i]!, words[i + 1]!) && !text.slice(words[i]!.end, words[i + 1]!.start).includes('\n'); i--) {
      const word = words[i]!
      if (isAbbreviated(text, word)) before.unshift(word)
      else if (before.length === 0 && isParticle(word.key) && word.text.length > 1) continue
      else if (before.length > 0 && this.targetFor(word.key)?.field === 'first') return []
      else break
    }
    if (before.length > 0) return before
    const after = words[hit.index + 1]
    return after && isAbbreviated(text, after) && /^,?\s+$/.test(text.slice(hit.end, after.start)) ? [after] : []
  }

  /** "H. Müller", "Müller, H." and "Hans M.": the abbreviated part has to follow the new name. */
  private addInitials(text: string, words: Word[], hit: Hit, owners: MatchEntry[], matches: Match[]): void {
    if (hit.embedded) return
    const push = (word: Word, replacement: string, owner: MatchEntry) => {
      matches.push({ start: word.start, end: word.end, text: replacement, owners: [owner], part: hit.target.part, distinctive: false })
    }
    if (hit.target.field === 'first') {
      const next = this.surnameInitialAfter(text, words, hit)
      if (!next) return
      const owner = owners.find((candidate) => candidate.enabled && matchesSurnameInitial(candidate, next))
      const replacement = owner && nameParts(owner.toLast, 'last')[0]
      if (replacement) push(next, replacement[0]!, owner)
      return
    }

    const initials = this.initialsBeside(text, words, hit)
    if (initials.length === 0) return
    const owner = owners.find((candidate) => candidate.enabled && matchesInitials(candidate.first, initials))
    if (!owner) return
    const replacements = nameParts(owner.toFirst, 'first')
    initials.forEach((word, position) => {
      const replacement = replacements[position]
      if (replacement) push(word, replacement[0]!, owner)
    })
  }
}

function isAbbreviated(text: string, word: Word): boolean {
  return word.text.length === 1 && word.shape !== 'lower' && text[word.end] === '.'
}

function matchesSurnameInitial(owner: MatchEntry, initial: Word): boolean {
  return fold(nameParts(owner.last, 'last')[0] ?? '').startsWith(initial.key[0]!)
}

function matchesInitials(first: string, initials: Word[]): boolean {
  const parts = nameParts(first, 'first')
  return parts.length >= initials.length && initials.every((word, index) => fold(parts[index]!)[0] === word.key[0])
}

/** Only a space, a hyphen, a comma or the like is between two words. */
export function isClose(text: string, left: Word, right: Word): boolean {
  return right.start - left.end <= 4 && /^(?:[\s\u00A0]*[-–.,_/’'(]?[\s\u00A0]*)$/.test(text.slice(left.end, right.start))
}

/** "Hans’ Mutter", but not the end of a quotation. */
function hasGenitiveApostrophe(text: string, hit: Hit): boolean {
  if (hit.suffix !== '' || hit.embedded || !/[sxz]$/.test(hit.word.key)) return false
  const after = text.slice(hit.end, hit.end + 2)
  if (!/^['’]/.test(after) || splitWords(after).length > 0 || /['’‘‚]/.test(text[hit.start - 1] ?? '')) return false
  const isInQuotation = OPEN_QUOTATION.test(text.slice(Math.max(0, hit.start - 300), hit.start))
  return !isInQuotation || /['’‘]/.test(after[1] ?? '')
}

/** A single quotation mark that no other one has closed yet. */
const OPEN_QUOTATION = /(?:^|[\s(\[«„"])['‚‘’](?=\S)(?:[^'‘’]|['‘’](?=\p{L}))*$/u

/** French or Italian: there "petit" and "conti" in lower case are ordinary words. */
export function isForeign(words: readonly Word[]): boolean {
  return new Set(words.filter((word) => FOREIGN_WORDS.has(word.key)).map((word) => word.key)).size >= 3
}
