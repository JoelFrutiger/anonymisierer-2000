import type { Gender } from '../types'
import type { DetectionBlock, Mention, PendingForm } from './detect'
import type { Gazetteer } from './gazetteer'
import {
  AFTER_EPONYMS, ALSO_FIRST_NAMES, ALSO_SURNAMES, BEFORE_EPONYMS, BEFORE_PLACES, DETERMINERS, labelOf, NOT_NAMES, PLACE_ENDINGS, PLACE_WORDS, ROLES, SALUTATIONS, SHORT_FIRST_NAMES, TITLES, type Label,
} from './language'
import { addressesIn, fold, isParticle, splitWords, type NameField, type Word } from './words'

/**
 * How sure we are that a name starts here:
 * title "Frau ...", role "Tochter ...", label "Patient: ...", field "Nachname: ...",
 * free without any announcement, model announced by the language model.
 */
type Mode = 'title' | 'role' | 'label' | 'field' | 'free' | 'model'
interface Unit { words: Word[]; kind: 'name' | 'initial' | 'particle' }
interface ReadName {
  first: string
  last: string
  /** Index of the first word after the name. */
  next: number
  /** The surname is in the statistics. */
  knownLast: boolean
  /** The surname is also an everyday word. */
  wordLast: boolean
}

const SPACE = /^[ \t\u00A0]+$/
const SPACE_OR_LINE = /^[ \u00A0]*\r?\n?[ \u00A0]*$/
const PARTICLE_GAP = /^(?:['’]|[ \u00A0]+)$/
const LINE_LABEL = /(?:^|[\n\t;|])[ \u00A0]*(?:[-–•*▪]\s*)?([^:：\n\t;|]{2,60})[:：][ \t\u00A0]*/g
/** "Frisium 10-0-10 mg", "Meronem 2x1 g": a drug, not a person. */
const DOSE = /^[\s*(–-]*(?:\d+(?:[.,]\d+)?\s*(?:mg|g|ml|mcg|[µμu]g|IE|Hub|Tbl|Trpf|gtt|x\s?\d)|\d+(?:[.,]\d+)?-\d+(?:[.,]\d+)?-\d)/iu
/** Small words that start a surname even in lower case in the middle of a sentence. */
const LOWER_PARTICLES = new Set(['von', 'van', 'vom', 'de', 'del', 'della', 'di', 'da', 'dal', 'do', 'dos', 'du', 'la', 'le', 'zu', 'zur', 'zum', 'ten', 'ter', 'el', 'al', 'ben', 'bin', 'ibn', 'abu'])
/** Small words that only follow another one: "von der", "de la". */
const SECOND_PARTICLES = new Set(['der', 'den', 'dem', 'das', 'des', 'la', 'le', 'los', 'las'])
const TITLE_STARTS = new Set(['dr', 'dres', 'prof', 'professor', 'professorin', 'doktor', 'doktorin', 'dipl', 'lic', 'pd', 'mag'])
const FAMILY = /^(?:kinds|stief|gross|schwieger|halb|zwillings|ex)?(?:vaters?|mutter|sohn|sohnes|tochter|toechter|soehne|bruders?|brueder|schwestern?|onkel|tante|neffen?|nichte|cousine?|enkel|enkelin|kind|kindes|kinder|baby|zwillinge?|mann|frau|ehefrau|ehemann|ehemannes|freund|freundes|freundin|partner|partners|partnerin|opa|oma|papa|mama|junge|genannt|namens)$/

/** Reads one block and collects the persons it mentions. */
export class BlockReader {
  readonly mentions: Mention[] = []
  private readonly text: string
  private readonly words: Word[]
  private readonly taken: boolean[]

  constructor(
    private readonly entry: DetectionBlock,
    private readonly gazetteer: Gazetteer,
    private readonly pending: PendingForm,
    private readonly blockIndex: number,
    /** Keys of surnames that other places have established beyond doubt. */
    private readonly confirmed: ReadonlySet<string> = new Set(),
    private readonly isFileName = false,
  ) {
    this.text = entry.block.text
    this.words = entry.words
    this.taken = new Array<boolean>(entry.words.length).fill(false)
  }

  read(cellLabel: Label | null): void {
    if (this.words.length === 0) return
    if (this.entry.block.kind === 'author') {
      this.readAuthor()
      return
    }
    if (cellLabel) this.readLabelled(0, cellLabel, this.text.length)
    this.readLineLabels()
    this.readAddresses()
    for (let i = 0; i < this.words.length; i++) {
      if (this.taken[i]) continue
      const next = this.readAfterSalutation(i) ?? this.readAfterRole(i) ?? this.readGenitive(i) ?? this.readReversed(i) ?? this.readFree(i)
      if (next !== null) i = next - 1
    }
    this.readModelSpans()
  }

  // --- sources of evidence -------------------------------------------------

  /** The field holds nothing but a person's name (or initials) by definition. */
  private readAuthor(): void {
    const name = this.readName(0, 'field')
    if (name && (name.first.length > 2 || name.last.length > 2)) this.add(name, 3, 'Autor in den Dokumenteigenschaften')
  }

  private readLineLabels(): void {
    for (const match of this.text.matchAll(LINE_LABEL)) {
      const label = labelOf(match[1]!)
      if (!label) continue
      const start = match.index + match[0].length
      const lineEnd = this.text.indexOf('\n', start)
      this.readLabelled(start, label, lineEnd < 0 ? this.text.length : lineEnd)
    }
  }

  /** "rahel.gerber@kjpd.ch" names a person even if the text does not. */
  private readAddresses(): void {
    const { gazetteer } = this
    for (const { start, end } of addressesIn(this.text)) {
      const at = this.text.indexOf('@', start)
      if (at < 0 || at > end) continue
      const local = this.words.filter((word) => word.start >= start && word.end <= at)
      this.words.forEach((word, index) => { if (word.start >= start && word.end <= end) this.taken[index] = true })
      const first = local.find((word) => gazetteer.firstCount(word.key) >= 20 && !this.isRatherSurname(word))
      const last = local.find((word) => word !== first && gazetteer.lastCount(word.key) >= 20 && (first !== undefined || !gazetteer.isWord(word.text)))
      if (!last || (local.length > 2 && !first)) continue
      const isPair = first !== undefined
      this.add({ first: isPair ? first.text : '', last: last.text, next: 0, knownLast: true, wordLast: false }, isPair ? 2.5 : local.length === 2 ? 1.4 : 0.8, 'E-Mail-Adresse')
    }
  }

  private readLabelled(from: number, label: Label, to: number): void {
    let i = this.words.findIndex((word) => word.start >= from)
    if (i < 0 || this.words[i]!.start > from + 40) return
    const field = label.field === 'full' ? undefined : label.field
    let isAfterFullName = false
    for (let count = 0; count < 12 && i < this.words.length && this.words[i]!.end <= to; count++) {
      let gender = label.gender
      // "Patient:" and "Arzt:" stand on forms for everybody.
      let genderWeight = gender === 'u' ? 0 : gender === 'm' ? 1 : 3
      while (this.words[i] && this.words[i]!.text.length > 1 && (SALUTATIONS.has(this.words[i]!.key) || TITLES.has(this.words[i]!.key))) {
        const salutation = SALUTATIONS.get(this.words[i]!.key)
        if (salutation && salutation !== 'u') [gender, genderWeight] = [salutation, 5]
        i++
      }
      if (!this.words[i] || this.taken[i]) return
      if (count > 0 && !this.isListed(i)) return
      // "Vater: Georges Lachat, Bauer": after a full name comes the occupation.
      if (isAfterFullName && this.gazetteer.isWord(this.words[i]!.text)) return
      const name = (field ? null : this.readReversedName(i)) ?? this.readName(i, field ? 'field' : 'label', field)
      if (!name) return
      this.take(i, name.next)
      isAfterFullName = name.first !== '' && name.last !== ''
      const mention = this.mention(name, 3, 'Formularfeld', gender, genderWeight)
      if (!this.pending.offer(mention, this.blockIndex, label.field !== 'full')) this.mentions.push(mention)

      const nextWord = this.words[name.next]
      if (!nextWord || field) return
      const gap = this.gapBefore(name.next)
      const isList = /^\s*[,;/&+]\s*$/.test(gap)
      if (!isList && !(nextWord.key === 'und' && SPACE.test(gap))) return
      i = isList ? name.next : name.next + 1
    }
  }

  /** "Frau Dr. med. Anna Müller", "Prof. Keller" */
  private readAfterSalutation(i: number): number | null {
    const word = this.words[i]!
    const isShortName = this.isShortFirstName(i)
    const gender = isShortName ? undefined : SALUTATIONS.get(word.key)
    const isTitle = (TITLE_STARTS.has(word.key) && word.shape !== 'lower') || isShortName
    if (gender === undefined && !isTitle) return null
    if (word.shape === 'lower' && word.text.length < 4) return null
    if (word.shape === 'upper' && word.text.length < 3) return null // "MR Schädel" is no mister.
    let j = i + 1
    while (this.words[j] && j - i < 9 && this.isTitleGap(j) && (TITLES.has(this.words[j]!.key) || this.isShortFirstName(j) || this.isTitleRole(j))) j++
    if (!this.words[j] || !this.isTitleGap(j) || this.taken[j]) return null
    const name = this.readName(j, 'title')
    if (!name) return null
    this.take(i, name.next)
    const reason = gender !== undefined ? `Anrede «${word.text}»` : `Titel «${word.text}»`
    this.mentions.push(this.mention(name, 3, reason, gender ?? 'u', gender && gender !== 'u' ? 5 : 0))
    return this.readSecondAfterTitle(name, reason) ?? name.next
  }

  /** "Dres. Hug und Pfister" */
  private readSecondAfterTitle(name: ReadName, reason: string): number | null {
    const i = name.next + 1
    if (name.first || this.words[name.next]?.key !== 'und' || !this.words[i] || !SPACE.test(this.gapBefore(i)) || this.taken[i]) return null
    if (this.words[i]!.shape === 'lower' || !this.isRatherSurname(this.words[i]!) || !this.isListed(i)) return null
    const second = this.readName(i, 'title')
    if (!second || second.first) return null
    this.take(i, second.next)
    this.mentions.push(this.mention(second, 2.5, reason, 'u', 0))
    return second.next
  }

  /** "Th. Keller", but not "St. Gallen" or "Fr. Keller" */
  private isShortFirstName(i: number): boolean {
    const word = this.words[i]!
    const next = this.words[i + 1]
    return SHORT_FIRST_NAMES.has(word.key) && !SALUTATIONS.has(word.key) && word.shape === 'title' && this.text[word.end] === '.' && next !== undefined
      && next.shape === 'title' && this.isRatherSurname(next) && !this.gazetteer.isPlace(next.key)
  }

  private isTitleGap(j: number): boolean {
    return /^[.,]?[ \u00A0\n]*(?:-[ ]?)?$/.test(this.gapBefore(j))
  }

  /** "Frau Oberärztin Müller", but not "Frau Mutter". */
  private isTitleRole(j: number): boolean {
    const word = this.words[j]!
    const following = this.words[j + 1]
    return word.shape === 'title' && word.text.length > 1 && (ROLES.has(word.key) || NOT_NAMES.has(word.key)) && !isParticle(word.key)
      && !ALSO_SURNAMES.has(word.key) && !ALSO_FIRST_NAMES.has(word.key)
      && following !== undefined && following.shape !== 'lower' && SPACE.test(this.gapBefore(j + 1))
  }

  /** "Tochter Lea", "Patientin Müller", "Ehemann (Besnik)" */
  private readAfterRole(i: number): number | null {
    const role = this.words[i]!
    const gender = ROLES.get(role.key)
    if (gender === undefined || (role.shape === 'lower' && role.key !== 'namens' && role.key !== 'genannt')) return null
    const j = i + 1
    if (!this.words[j] || this.taken[j] || !/^(?:[ \u00A0\n]+|,[ ]|[ ]?\([ ]?)$/.test(this.gapBefore(j))) return null
    if (SALUTATIONS.has(this.words[j]!.key) || TITLES.has(this.words[j]!.key)) return null
    const name = this.readName(j, 'role')
    if (!name) return null
    // Relatives go by their first name, even if it is not in the statistics.
    const single = fold(name.last)
    if (FAMILY.test(role.key) && !name.first && this.gazetteer.lastCount(single) <= 3 * this.gazetteer.firstCount(single)) {
      name.first = name.last
      name.last = ''
    }
    this.take(j, name.next)
    // "Rosa ist die Mutter, Hans der Vater": after a comma the role can belong to somebody else.
    const usual = this.gazetteer.genderOf(splitWords(name.first)[0]?.key ?? '')
    const isOtherPerson = this.gapBefore(j).startsWith(',') && usual !== 'u' && usual !== gender
    if (isOtherPerson) this.add(name, 2.5, 'Vor- und Nachname')
    else this.mentions.push(this.mention(name, 2.5, `Bezeichnung «${role.text}»`, gender, gender === 'u' ? 0 : 3))
    return name.next
  }

  /** "Müllers Ehefrau", "Annas Mutter" */
  private readGenitive(i: number): number | null {
    const word = this.words[i]!
    const after = this.words[i + 1]
    if (word.shape !== 'title' || word.text.length < 4 || !word.key.endsWith('s') || !after || !SPACE.test(this.gapBefore(i + 1))) return null
    if (after.shape === 'lower' || !ROLES.has(after.key) || ROLES.has(word.key) || NOT_NAMES.has(word.key) || this.isEponymUse(i)) return null
    const stem = word.key.slice(0, -1)
    const asFirst = this.gazetteer.firstCount(stem)
    const asLast = this.gazetteer.lastCount(stem)
    if (asFirst < 50 && asLast < 100) return null
    this.take(i, i + 1)
    const name = word.text.slice(0, -1)
    const isFirst = asFirst > asLast
    this.add({ first: isFirst ? name : '', last: isFirst ? '' : name, next: i + 1, knownLast: !isFirst, wordLast: false }, 2, `Steht vor «${after.text}»`)
    return i + 1
  }

  /** "Müller, Hans" and "Müller Hans" at the start of a line or in a file name. */
  private readReversed(i: number): number | null {
    const gap = this.gapBefore(i)
    if (!this.isFileName && !(i === 0 ? /^[^\p{L}]*$/u : /\n[^\p{L}]*$/u).test(gap)) return null
    const name = this.readReversedName(i)
    if (!name) return null
    this.take(i, name.next)
    this.add(name, 2.5, 'Nachname und Vorname')
    return name.next
  }

  private readReversedName(i: number): ReadName | null {
    const { gazetteer } = this
    let j = i
    let core: Word | undefined
    while (this.words[j] && j - i < 4) {
      const word = this.words[j]!
      const particle = isParticle(word.key)
      // "Der Schüler Kajan", but "Von Allmen Hans"
      const next = this.words[j + 1]
      if (particle && j === i && word.shape !== 'lower' && DETERMINERS.has(word.key) && next && gazetteer.lastCount(`${word.key} ${next.key}`) === 0) return null
      if (!particle && (word.shape === 'lower' || NOT_NAMES.has(word.key) || ROLES.has(word.key) || TITLES.has(word.key))) return null
      core = word
      j++
      if (!this.words[j] || !(particle ? /^['’ ]$/ : /^-$/).test(this.gapBefore(j))) break
    }
    const firstWord = this.words[j]
    if (!firstWord || !core || isParticle(core.key) || firstWord.shape === 'lower' || firstWord.text.length < 2) return null
    const gap = this.gapBefore(j)
    const hasComma = /^,[ \u00A0]?$/.test(gap)
    if (!hasComma && !SPACE.test(gap)) return null

    const surname = { last: gazetteer.lastCount(core.key), first: gazetteer.firstCount(core.key) }
    const firstName = { last: gazetteer.lastCount(firstWord.key), first: gazetteer.firstCount(firstWord.key) }
    const inCapitals = core.shape === 'upper' && firstWord.shape === 'title'
    if (firstName.first < 20 || NOT_NAMES.has(firstWord.key)) return null
    if (gazetteer.isWord(firstWord.text) && !hasComma && !inCapitals) return null
    if (inCapitals) {
      if ((gazetteer.isWord(core.text) || core.text.length < 4) && surname.last < 20) return null // "KM Sandra"
    } else {
      if (surname.first > surname.last || (firstName.last > firstName.first && !hasComma)) return null
      if (surname.last < 5 && (!hasComma || gazetteer.isWord(core.text))) return null
      if (!hasComma && surname.first * 3 > surname.last) return null
    }

    // "Müller, Hans Peter" and "Müller, Hans-Peter"
    let next = j + 1
    while (this.words[next] && next - j < 3 && /^[- ]$/.test(this.gapBefore(next)) && this.isFurtherFirstName(this.words[next]!, this.gapBefore(next) === '-')) next++
    return {
      first: clean(this.text.slice(firstWord.start, this.words[next - 1]!.end)),
      last: clean(this.text.slice(this.words[i]!.start, core.end)),
      next, knownLast: surname.last >= 5, wordLast: false,
    }
  }

  private isFurtherFirstName(word: Word, isHyphenated: boolean): boolean {
    return word.shape !== 'lower' && this.gazetteer.firstCount(word.key) >= 20 && !NOT_NAMES.has(word.key)
      && (isHyphenated || !this.gazetteer.isWord(word.text))
  }

  /** Names that stand in the text without any announcement. */
  private readFree(i: number): number | null {
    const word = this.words[i]!
    if (!this.isNameCased(i) || NOT_NAMES.has(word.key) || this.isEponymUse(i) || this.isPlaceName(i)) return null
    const { gazetteer } = this
    const isInitial = this.isInitialAt(i)
    const firstCount = gazetteer.firstCount(word.key)
    const score = this.modelScore(i, i + 1)
    if (!isInitial && score === 0 && this.isAbbreviationOrFragment(i)) return null
    if (!isInitial && firstCount < 5) return this.readLoneSurname(i, score)

    const isDate = /^\.?\s*\d/.test(this.text.slice(word.end, word.end + 4)) || /\d\.\s*$/.test(this.gapBefore(i))
    if (isDate && (gazetteer.isPlaceOrMonth(word.key) || word.key === 'jan')) return null
    const name = this.readName(i, 'free')
    if (!name) return null
    if (name.first && name.last) {
      const pairScore = this.modelScore(i, name.next)
      if (isInitial && !name.knownLast && pairScore === 0) return null
      if (name.wordLast && pairScore === 0 && gazetteer.isWord(word.text)) return null
      this.take(i, name.next)
      const weight = name.knownLast && !name.wordLast ? 3 : pairScore > 0 ? 2.5 : isInitial ? 1.5 : 2
      this.add(name, weight, isInitial ? 'Initiale und Nachname' : 'Vor- und Nachname')
      return name.next
    }
    if (isInitial) return null
    if ((gazetteer.isWord(word.text) || gazetteer.isPlaceOrMonth(word.key)) && score < 0.8 && !this.isCommonFirstName(i)) return null
    if (gazetteer.lastCount(word.key) > firstCount) return this.readLoneSurname(i, score)
    this.take(i, name.next)
    this.add({ ...name, first: name.first || name.last, last: '' }, score >= 0.6 ? 2.5 : firstCount >= 500 ? 1.6 : firstCount >= 50 || score > 0 ? 1 : 0.6, 'Bekannter Vorname')
    return name.next
  }

  private readLoneSurname(i: number, score: number): number | null {
    const word = this.words[i]!
    const { gazetteer } = this
    if (score > 0) return null // Read together with the rest of the model's span.
    if (word.text.length < 3 || gazetteer.lastCount(word.key) < 20) return null
    if (gazetteer.isWord(word.text) || gazetteer.isPlaceOrMonth(word.key) || gazetteer.eponym(word.key)) return null
    this.take(i, i + 1)
    this.add({ first: '', last: word.text, next: i + 1, knownLast: true, wordLast: false }, 0.8, 'Steht in der Liste der Nachnamen')
    return i + 1
  }

  private readModelSpans(): void {
    const { gazetteer } = this
    for (const span of this.entry.spans) {
      let i = this.words.findIndex((word) => word.end > span.start)
      while (i >= 0 && i < this.words.length && this.words[i]!.start < span.end) {
        const word = this.words[i]!
        const name = this.taken[i] || !this.isNameCased(i) || this.isPlaceName(i) ? null : this.readName(i, 'model')
        if (!name) {
          i++
          continue
        }
        const parts = this.words.slice(i, name.next)
        const known = parts.some((part) => gazetteer.lastCount(part.key) >= 5 || gazetteer.firstCount(part.key) >= 5)
        const ordinary = parts.every((part) => gazetteer.isWord(part.text) || gazetteer.isPlaceOrMonth(part.key) || gazetteer.eponym(part.key))
        this.take(i, name.next)
        const afterPlaceWord = parts.length === 1 && !known && i > 0 && BEFORE_PLACES.has(this.words[i - 1]!.key) && SPACE.test(this.gapBefore(i))
        const isDrug = !known && DOSE.test(this.text.slice(parts.at(-1)!.end, parts.at(-1)!.end + 16))
        const weight = afterPlaceWord || isDrug ? 0.8 : ordinary ? (known && span.score > 0.9 ? 1.4 : 0.8) : known || span.score > 0.85 ? 2 : 1.2
        this.add(name, weight, 'Vom Sprachmodell als Name erkannt')
        i = name.next
      }
    }
  }

  // --- reading one name ----------------------------------------------------

  /** Reads "Anna-Maria von Allmen-Müller" starting at word i and decides which part is what. */
  private readName(i: number, mode: Mode, field?: NameField): ReadName | null {
    const units: Unit[] = []
    let next = i
    while (next < this.words.length && units.length < 7 && !this.taken[next]) {
      if (units.length > 0 && !this.continuesName(units, next)) break
      if (mode !== 'field' && this.isInitialAt(next)) {
        units.push({ words: [this.words[next]!], kind: 'initial' })
        next++
        continue
      }
      const particles = this.particlesAt(next, mode, units)
      const unit = this.unitAt(next + particles, mode, units, particles > 0, field)
      if (!unit) break
      for (let k = 0; k < particles; k++) units.push({ words: [this.words[next + k]!], kind: 'particle' })
      units.push(unit)
      next += particles + unit.words.length
    }
    if (!units.some((unit) => unit.kind === 'name')) return null
    return { ...this.assign(units, mode, field), next }
  }

  private continuesName(units: Unit[], next: number): boolean {
    const gap = this.gapBefore(next)
    if (units.at(-1)!.kind === 'initial') return /^\.[ \u00A0]*$/.test(gap) && (units[0]!.kind === 'initial' || units.length < 3)
    if (SPACE.test(gap)) return true
    // A line break inside a name only counts while the surname is still missing.
    const onlyFirstNames = units.every((unit) => unit.kind === 'name' && !this.isRatherSurname(unit.words[0]!) && this.gazetteer.firstCount(unit.words[0]!.key) >= 5)
    return onlyFirstNames && SPACE_OR_LINE.test(gap)
  }

  /** "H." but not the letters of "z.B." */
  private isInitialAt(i: number): boolean {
    const word = this.words[i]!
    if (word.text.length !== 1 || word.shape === 'lower' || this.text[word.end] !== '.') return false
    return !/\p{Ll}\.\s?$/u.test(this.text.slice(Math.max(0, word.start - 3), word.start)) || /\p{L}{2}\.\s?$/u.test(this.text.slice(Math.max(0, word.start - 4), word.start))
  }

  /** Number of small words ("von der") at i that are followed by a surname. */
  private particlesAt(i: number, mode: Mode, before: Unit[]): number {
    const hasFirst = before.length > 0
    const composed: string[] = []
    for (let k = i; k < i + 3; k++) {
      const word = this.words[k]
      if (!word || (k > i && !PARTICLE_GAP.test(this.gapBefore(k)))) return 0
      const fits = isParticle(word.key)
        && (word.shape !== 'lower' || (k === i ? LOWER_PARTICLES : SECOND_PARTICLES).has(word.key))
      if (!fits) break
      composed.push(word.key)
    }
    const count = composed.length
    const core = this.words[i + count]
    if (count === 0 || !core || core.shape === 'lower' || !PARTICLE_GAP.test(this.gapBefore(i + count))) return 0
    if (NOT_NAMES.has(core.key)) return 0
    // "Ben" and "Al" are first names themselves.
    if (!hasFirst && this.words[i]!.shape !== 'lower' && mode !== 'title' && this.gazetteer.firstCount(this.words[i]!.key) >= 50) return 0
    const isAnnounced = mode === 'title' || mode === 'field' || mode === 'label'
    if (!hasFirst && !isAnnounced && mode !== 'model') return 0
    if (this.gazetteer.lastCount([...composed, core.key].join(' ')) > 0) return count
    // "Anna von Känel", but not "Frau Wurster zur Abklärung"
    if (before.some((unit) => unit.kind === 'name' && this.isRatherSurname(unit.words[0]!))) return 0
    if (hasFirst && before.every((unit) => unit.kind === 'initial')) return count
    const isOrdinary = this.gazetteer.isWordOrCompound(core.text) || this.gazetteer.isPlaceOrMonth(core.key)
    return isOrdinary && mode !== 'field' ? 0 : count
  }

  /** One name with its hyphenated continuation, or null if the word cannot belong to a name here. */
  private unitAt(i: number, mode: Mode, before: Unit[], afterParticle: boolean, field?: NameField): Unit | null {
    const word = this.words[i]
    if (!word || this.taken[i] || !(afterParticle || this.isAcceptable(i, mode, before, field))) return null
    const words = [word]
    for (let next = i + 1; next < this.words.length && this.gapBefore(next) === '-'; next++) {
      const part = this.words[next]!
      // "Haueter-de-la-Croix"
      if (part.shape === 'lower' && LOWER_PARTICLES.has(part.key) && this.isFollowedByHyphenatedName(next)) {
        words.push(part)
        continue
      }
      const known = this.gazetteer.lastCount(part.key) >= 5 || this.gazetteer.firstCount(part.key) >= 5
      if (part.shape === 'lower' || (NOT_NAMES.has(part.key) && !ALSO_SURNAMES.has(part.key)) || (AFTER_EPONYMS.has(part.key) && !known) || (this.gazetteer.isWord(part.text) && !known)) break
      words.push(part)
    }
    return { words, kind: 'name' }
  }

  /** "Frau Mutter" is a surname, "Frau Müller Mutter Anna" and "Alter: 34" are not. */
  private isRoleHere(i: number, before: Unit[]): boolean {
    if (/^\s*:/.test(this.text.slice(this.words[i]!.end, this.words[i]!.end + 3))) return true
    if (!ROLES.has(this.words[i]!.key)) return false
    const previous = before.at(-1)?.words[0]
    const next = this.words[i + 1]
    // "Annas Mutter"
    const isGenitive = previous !== undefined && previous.key.endsWith('s') && this.gazetteer.firstCount(previous.key.slice(0, -1)) >= 5
    return isGenitive || (previous !== undefined && this.isRatherSurname(previous))
      || (next !== undefined && next.shape !== 'lower' && SPACE.test(this.gapBefore(i + 1)) && this.gazetteer.firstCount(next.key) >= 20)
  }

  private isFollowedByHyphenatedName(i: number): boolean {
    let next = i + 1
    while (this.words[next]?.shape === 'lower' && isParticle(this.words[next]!.key) && this.gapBefore(next) === '-') next++
    return this.words[next] !== undefined && this.gapBefore(next) === '-' && this.words[next]!.shape !== 'lower'
  }

  private isAcceptable(i: number, mode: Mode, before: Unit[], field?: NameField): boolean {
    const word = this.words[i]!
    const { gazetteer } = this
    if (word.text.length < 2 || (mode !== 'field' && !this.isNameCased(i))) return false
    const isAnnounced = mode === 'title' || mode === 'label' || mode === 'field' || before.some((unit) => unit.kind === 'name')
    if (isAnnounced && ALSO_SURNAMES.has(word.key) && !this.isRoleHere(i, before)) return true
    if (mode !== 'free' && mode !== 'role' && ALSO_FIRST_NAMES.has(word.key) && this.words[i + 1] && this.words[i + 1]!.shape !== 'lower') return true
    if (NOT_NAMES.has(word.key) || SALUTATIONS.has(word.key) || TITLES.has(word.key) || ROLES.has(word.key)) return false
    if (this.isEponymUse(i)) return false
    // "SL Imhof", "Di Lang"
    if ((mode === 'model' || mode === 'free') && word.text.length < 4 && word.shape === 'upper' && !this.isKnown(word)) return false
    if (mode === 'free' && word.text.length === 2 && isParticle(word.key)) return false

    const firstCount = gazetteer.firstCount(word.key)
    const lastCount = gazetteer.lastCount(word.key)
    const follows = before.some((unit) => unit.kind === 'name')
    const isWord = (follows ? gazetteer.isWordOrCompound(word.text) : gazetteer.isWord(word.text)) || gazetteer.isPlaceOrMonth(word.key)
    const covered = this.modelScore(i, i + 1) >= 0.6
    if (mode === 'field') {
      // Whatever fills a field "Nachname" is a surname, unless a sentence starts there.
      const isAlone = /^[ \u00A0]*(?:$|[\n\r\t,;/(\d-])/.test(this.text.slice(word.end, word.end + 4))
      return !field || !isWord || firstCount >= 5 || lastCount >= 5 || (isAlone && (firstCount > 0 || lastCount > 0))
    }

    const names = before.filter((unit) => unit.kind === 'name').map((unit) => unit.words[0]!)
    if (names.length > 0) {
      if (before.at(-1)!.kind === 'initial' && !gazetteer.isWord(word.text)) return true // "Holger M. Recklinghausen"
      const onlyFirstNames = names.every((name) => gazetteer.firstCount(name.key) >= 5 && (names.length === 1 || !this.isRatherSurname(name)))
      const looksLikeFirstNames = onlyFirstNames && !names.every((name) => this.isRatherSurname(name) && gazetteer.firstCount(name.key) < 200)
      const isNamesake = gazetteer.eponym(word.key) !== undefined && (mode === 'title' || this.modelScore(i, i + 1) > 0) // "Janina Parkinson"
      if (looksLikeFirstNames) return isWord ? lastCount >= 200 || covered || isNamesake || this.confirmed.has(word.key) : true
      // After a surname only a first name ("Müller Hans") or a second surname may follow.
      if (isWord) return covered
      return covered || (firstCount >= 50 && mode !== 'free') || lastCount >= 100
    }
    if (before.length > 0) return isWord ? lastCount >= 100 || covered || this.confirmed.has(word.key) : true // after an initial
    if (mode === 'title') {
      // "Frau Müllers Tochter": the genitive is an ordinary word as well, the surname is known without the s.
      const isGenitive = word.key.endsWith('s') && gazetteer.lastCount(word.key.slice(0, -1)) >= 20
      return !isWord || lastCount >= 20 || firstCount >= 20 || isGenitive || covered
    }
    if (mode === 'model') return true
    if (mode === 'label') return isWord ? lastCount >= 50 || firstCount >= 50 : true
    if (mode === 'role') return isWord ? covered : firstCount >= 5 || lastCount >= 20 || covered
    return firstCount >= 5
  }

  private isKnown(word: Word): boolean {
    return this.gazetteer.firstCount(word.key) >= 20 || this.gazetteer.lastCount(word.key) >= 20
  }

  private isRatherSurname(word: Word): boolean {
    return this.gazetteer.lastCount(word.key) > this.gazetteer.firstCount(word.key)
  }

  /** Splits the words of a name into first names and surname. */
  private assign(units: Unit[], mode: Mode, field?: NameField): Omit<ReadName, 'next'> {
    const { gazetteer } = this
    const result = (first: Unit[], last: Unit[]) => {
      const core = last.filter((unit) => unit.kind === 'name').at(-1)?.words[0]
      return {
        first: this.textOf(first),
        last: this.textOf(last),
        knownLast: core !== undefined && gazetteer.lastCount(core.key) >= 5,
        wordLast: core !== undefined && (gazetteer.isWord(core.text) || gazetteer.isPlaceOrMonth(core.key)),
      }
    }
    if (field === 'first') return result(units, [])
    if (field === 'last') return result([], units)

    const particle = units.findIndex((unit) => unit.kind === 'particle')
    if (particle >= 0) return result(units.slice(0, particle), units.slice(particle))
    const firstName = units.findIndex((unit) => unit.kind === 'name')
    if (firstName > 0) return result(units.slice(0, firstName), units.slice(firstName))
    const names = units.filter((unit) => unit.kind === 'name')
    if (units.at(-1)!.kind === 'initial') {
      const split = units.findIndex((unit) => unit.kind === 'initial')
      // In "Müller H." the first name is abbreviated, in "Anna M." the surname.
      return this.isRatherSurname(units[0]!.words[0]!) ? result(units.slice(split), units.slice(0, split)) : result(units.slice(0, split), [])
    }

    if (names.length === 1) {
      const { key } = names[0]!.words[0]!
      const asFirst = gazetteer.firstCount(key)
      const asLast = gazetteer.lastCount(key)
      // Nobody writes "Frau Anna", but "Frau Martin" is Mrs Martin.
      const isFirst = mode === 'title' ? asLast < 20 && asFirst > asLast * 5 : asFirst > asLast
      return isFirst ? result(units, []) : result([], units)
    }
    // "MÜLLER Hans": the surname is often set in capitals.
    const capitals = names.filter((unit) => unit.words[0]!.shape === 'upper')
    if (capitals.length > 0 && capitals.length < names.length) {
      return result(names.filter((unit) => !capitals.includes(unit)), capitals)
    }
    const [head, second] = [names[0]!.words[0]!, names[1]!.words[0]!]
    const headIsSurname = this.isRatherSurname(head) && gazetteer.firstCount(head.key) * 5 < gazetteer.lastCount(head.key)
    if (names.length === 2 && headIsSurname && gazetteer.firstCount(second.key) >= 50 && !this.isRatherSurname(second)) {
      return result([names[1]!], [names[0]!])
    }
    let split = 1
    while (split < units.length - 1 && this.isFurtherFirstNameUnit(units[split]!)) split++
    return result(units.slice(0, split), units.slice(split))
  }

  private isFurtherFirstNameUnit(unit: Unit): boolean {
    const word = unit.words[0]!
    return unit.kind === 'initial' || (this.gazetteer.firstCount(word.key) >= 20 && !this.isRatherSurname(word))
  }

  private textOf(units: Unit[]): string {
    if (units.length === 0) return ''
    const pieces = units.map((unit) => this.text.slice(unit.words[0]!.start, unit.words.at(-1)!.end) + (unit.kind === 'initial' ? '.' : ''))
    return clean(units.every((unit, index) => index === 0 || this.follows(units[index - 1]!, unit))
      ? this.text.slice(units[0]!.words[0]!.start, units.at(-1)!.words.at(-1)!.end) + (units.at(-1)!.kind === 'initial' ? '.' : '')
      : pieces.join(' '))
  }

  private follows(left: Unit, right: Unit): boolean {
    return this.words.indexOf(right.words[0]!) === this.words.indexOf(left.words.at(-1)!) + 1
  }

  // --- helpers -------------------------------------------------------------

  /** "Parkinson" always, "Beck" only in "Beck-Depressions-Inventar". */
  private isEponymUse(i: number): boolean {
    const word = this.words[i]!
    const eponym = this.gazetteer.eponym(word.key) ?? (word.key.endsWith('s') ? this.gazetteer.eponym(word.key.slice(0, -1)) : undefined)
    if (!eponym) return false
    const before = this.words[i - 1]
    if (eponym.cues.length === 0 && this.gazetteer.lastCount(word.key) < 20 && !this.isAnnounced(i)) return true
    if (before && /^\.? ?$/.test(this.gapBefore(i)) && BEFORE_EPONYMS.has(before.key) && before.key !== 'm') return true
    const after = this.words[i + 1]
    if (!after || !/^[ -]$/.test(this.gapBefore(i + 1))) return false
    // "Weber Depression" is a patient, "Beck-Depressions-Inventar" a test.
    if (AFTER_EPONYMS.has(after.key) && (this.gapBefore(i + 1) === '-' || eponym.cues.length === 0)) return true
    const isChain = this.gapBefore(i + 1) === '-' && this.words[i + 2] !== undefined && this.gapBefore(i + 2) === '-'
    if (this.gapBefore(i + 1) !== '-' && this.gazetteer.firstCount(after.key) >= 50) return false
    return eponym.cues.some((cue) => after.key.startsWith(cue) || (isChain && this.words[i + 2]!.key.startsWith(cue)))
  }

  /** "Dr. Crohn", "Janina Parkinson", "Holger M. Recklinghausen" */
  private isAnnounced(i: number): boolean {
    const before = this.words[i - 1]
    if (!before || !/^\.?[ \u00A0]$/.test(this.gapBefore(i))) return false
    if (SALUTATIONS.has(before.key) || TITLES.has(before.key)) return true
    if (before.text.length === 1) return i > 1 && this.isAnnounced(i - 1)
    return before.shape !== 'lower' && this.gazetteer.firstCount(before.key) >= (this.gazetteer.isWord(before.text) ? 1000 : 20)
  }

  /** In statistics or seen by the language model. */
  private isListed(i: number): boolean {
    const { key } = this.words[i]!
    return this.gazetteer.firstCount(key) >= 5 || this.gazetteer.lastCount(key) >= 20 || this.modelScore(i, i + 1) >= 0.6
  }

  /** Capitalised, or a name in hasty notes: "tel mit markus wenger". */
  private isNameCased(i: number): boolean {
    const word = this.words[i]!
    if (word.shape !== 'lower') return true
    const { gazetteer } = this
    if (word.text.length < 3 || NOT_NAMES.has(word.key) || isParticle(word.key)) return false
    const before = i > 0 && /^\.?[ \u00A0]$/.test(this.gapBefore(i)) ? this.words[i - 1] : undefined
    // "herr kurz hat abgesagt", but not "eine frau kurz nach ..."
    if (gazetteer.isLowerCaseWord(word.key)) {
      return before !== undefined && /^(?:herrn?|frau)$/.test(before.text) && !DETERMINERS.has(this.words[i - 2]?.key ?? '')
        && gazetteer.lastCount(word.key) >= 100
    }
    const isWord = gazetteer.isWord(word.text)
    const isFirstName = (other: Word | undefined) => other !== undefined && other.shape === 'lower' && gazetteer.firstCount(other.key) >= 100 && !gazetteer.isWord(other.text)
    if (before && SALUTATIONS.has(before.key) && before.text.length > 2) return !isWord || gazetteer.lastCount(word.key) >= 100
    if (isFirstName(before) && gazetteer.lastCount(word.key) >= 50) return true
    const after = this.words[i + 1]
    if (after && isFirstName(word) && SPACE.test(this.gapBefore(i + 1)) && gazetteer.lastCount(after.key) >= 50 && !gazetteer.isLowerCaseWord(after.key)) return true
    return !isWord && this.modelScore(i, i + 1) >= 0.5
  }

  /** "Beat" and "Rosa" are ordinary words, too, but in the middle of a sentence rarely meant as such. */
  private isCommonFirstName(i: number): boolean {
    const before = this.words[i - 1]
    return this.gazetteer.firstCount(this.words[i]!.key) >= 2000 && this.words[i]!.shape === 'title'
      && before !== undefined && SPACE.test(this.gapBefore(i))
      && (!DETERMINERS.has(before.key) || (before.key === 'als' && before.shape === 'title')) // "Als Beat fünf war"
  }

  /** "Robert-Koch-Strasse 17", "St. Anna" */
  private isPlaceName(i: number): boolean {
    const before = this.words[i - 1]
    const isStefan = before?.key === 'st' && this.isRatherSurname(this.words[i]!) && !this.gazetteer.isPlace(this.words[i]!.key)
    if (before && !isStefan && /^(?:st|ste|sankt|santa|san)$/.test(before.key) && /^\.?[ -]$/.test(this.gapBefore(i))) return true
    let end = i
    while (this.words[end + 1] && this.gapBefore(end + 1) === '-') end++
    const last = this.words[end]!.key
    return end > i && PLACE_ENDINGS.test(last) && (PLACE_WORDS.test(last) || this.gazetteer.lastCount(last) < 20)
  }

  /** "MI II", "Metamizol-Na", "17 Uli", "RITA-Therapie" */
  private isAbbreviationOrFragment(i: number): boolean {
    const word = this.words[i]!
    if (word.text.length < 3 || (word.shape === 'upper' && word.text.length < 4)) return true
    const gap = this.gapBefore(i)
    if ((gap.endsWith('-') && i > 0 && !this.taken[i - 1]) || /\d[ \u00A0]$/.test(gap)) return true
    const after = this.words[i + 1]
    return after !== undefined && this.gapBefore(i + 1) === '-' && (after.shape === 'lower' || (!this.isListed(i + 1) && this.gazetteer.isWordOrCompound(after.text)))
  }

  private gapBefore(i: number): string {
    return this.text.slice(i === 0 ? 0 : this.words[i - 1]!.end, this.words[i]!.start)
  }

  /** Best score of the language model for the words [from, to). */
  private modelScore(from: number, to: number): number {
    const start = this.words[from]!.start
    const end = this.words[to - 1]!.end
    return this.entry.spans.reduce((best, span) => (span.start < end && span.end > start ? Math.max(best, span.score) : best), 0)
  }

  private take(from: number, to: number): void {
    this.taken.fill(true, from, to)
  }

  private add(name: ReadName, weight: number, reason: string): void {
    this.mentions.push(this.mention(name, weight, reason, 'u', 0))
  }

  private mention(name: ReadName, weight: number, reason: string, gender: Gender, genderWeight: number): Mention {
    if (genderWeight < 2) {
      const [first] = splitWords(name.first)
      const usual = first ? this.gazetteer.genderOf(first.key) : 'u'
      if (usual !== 'u') [gender, genderWeight] = [usual, 2]
    }
    return { first: name.first, last: name.last, gender, genderWeight, weight, reason }
  }
}

function clean(name: string): string {
  return name.replace(/-[ \t]*\r?\n[ \t]*(?=\p{Ll})/gu, '').replace(/\s+/g, ' ').replace(/[\u00AD\u200B-\u200D\u2060\uFEFF]/g, '').trim()
}
