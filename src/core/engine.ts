/** Scan, review, anonymise, restore. Runs in its own process, without any network access. */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { setImmediate as nextTick } from 'node:timers/promises'
import type { NameSuggestionRequest, NewPersonRequest, PersonIssue, ReviewResult } from '../shared/api'
import { extensionOf, openDocument, rawTexts } from './formats'
import { applyEdits } from './formats/edits'
import { Detector, type DetectionBlock, type Mention } from './names/detect'
import { Gazetteer } from './names/gazetteer'
import { TITLES, SALUTATIONS } from './names/language'
import { isForeign, Matcher, type MatchEntry } from './names/matcher'
import { groupMentions, type PersonDraft } from './names/persons'
import { PartTable, ReplacementPicker } from './names/replacements'
import { findSpellings, isMisspelling, misspellingCandidates, Vocabulary, type Spelling, type VocabularyEntry } from './names/spellings'
import { addressesIn, fold, isInitial, mapNameParts, nameParts, properCase, splitWords, type NameField, type Word } from './names/words'
import { isSamePath, wayInside } from './project-folders'
import {
  DocumentError,
  type Block, type Edit, type FileOutcome, type FileProblem, type Folders, type FormatHost, type Project, type Occurrence, type OpenDocument,
  type Person, type Progress, type RestoreResult, type ScanResult, type SourceFile, type Variant,
} from './types'

/** Finds person names with a language model. Offsets are UTF-16 indices into the text. */
export interface NameModel {
  find(texts: string[], onProgress: (done: number, total: number) => void, signal: AbortSignal): Promise<ModelSpan[][]>
}
export interface ModelSpan { start: number; end: number; score: number }

export interface EngineOptions {
  /** Folder with firstnames.tsv, surnames.tsv, words.txt ... */
  dataDir: string
  host: FormatHost
  model: NameModel | null
}

export type OnProgress = (progress: Progress) => void

export interface ScanRequest {
  files: SourceFile[]
  /** Persons of the saved project the documents are added to. */
  known: Person[]
  never: string[]
  /** Replacement names of all other saved projects. Avoided, so that a restored text fits one project only. */
  avoid: string[]
}

export interface WriteRequest {
  files: SourceFile[]
  persons: Person[]
  never: string[]
  /** Existing or not yet existing folder; is created. Existing files are never overwritten. */
  outputDir: string
}

/** A project with a place for its restored documents. */
export type RestorableProject = Project & { folders: Folders }

interface CorpusBlock { file: string; text: string; words: Word[] }

const FIELDS = ['first', 'last'] as const
const MAX_OCCURRENCES = 25
const CONTEXT_LENGTH = 48
const LOCKED_MESSAGE = 'Dieser Ersatzname steht bereits in früher anonymisierten Dokumenten und kann nicht mehr geändert werden.'
const CHANGED_MESSAGE = 'Das Dokument wurde seit dem Scan geändert oder konnte dabei nicht gelesen werden. Bitte die Namen nochmals scannen.'

export class Engine {
  private corpus: CorpusBlock[] = []
  private vocabulary = new Vocabulary()
  private candidates: VocabularyEntry[] = []
  /** Similar words of the documents per name part; stays valid until the next scan. */
  private spellings = new Map<string, Spelling[]>()
  private countedInput = ''
  private counts = new Map<string, Pick<Person, 'count' | 'occurrences'>>()
  private table = new PartTable()
  private previous = new Map<string, Person>()
  /** Replacements that documents of an earlier run already contain. Changing them would make those unreadable. */
  private locked = new PartTable()
  /** Persons whose replacements those documents contain; more than one entry if a replacement was changed. */
  private known: Person[] = []
  private avoid: ReadonlySet<string> = new Set()
  private addressWords: string[] = []
  /** Checksums of the scanned files: what was not scanned must not be written. */
  private scanned = new Map<string, string>()
  private readonly detector: Detector

  private constructor(
    private readonly gazetteer: Gazetteer,
    private readonly host: FormatHost,
    private readonly model: NameModel | null,
    private readonly random: () => number,
  ) {
    this.detector = new Detector(gazetteer)
  }

  static async create(options: EngineOptions & { random?: () => number }): Promise<Engine> {
    return new Engine(await Gazetteer.load(options.dataDir), options.host, options.model, options.random ?? Math.random)
  }

  // --- scan ----------------------------------------------------------------

  async scan({ files, known, never, avoid }: ScanRequest, onProgress: OnProgress, signal: AbortSignal): Promise<ScanResult> {
    const problems: FileProblem[] = []
    const warnings: FileProblem[] = []
    const documents: { file: SourceFile; blocks: Block[]; words: Word[][] }[] = []
    const scanned = new Map<string, string>()
    let wordCount = 0
    for (const [index, file] of files.entries()) {
      onProgress({ phase: 'read', done: index, total: files.length, file: file.relative })
      await pause(signal)
      try {
        const bytes = await readFile(file.path)
        const document = await openDocument(basename(file.path), bytes, this.host)
        scanned.set(file.path, checksum(bytes))
        const words = document.blocks.map((block) => splitWords(block.text))
        wordCount += words.reduce((sum, list) => sum + list.length, 0)
        documents.push({ file, blocks: document.blocks, words })
        warnings.push(...document.warnings.map((message) => ({ file: file.relative, message })))
      } catch (error) {
        problems.push({ file: file.relative, message: messageOf(error) })
      }
    }

    const spans = await this.askModel(documents, onProgress, signal)
    // "Frau Eich" in one place proves that "Rajmond Eich" in another is a full name.
    const confirmed = new Set<string>()
    let mentions: Mention[] = []
    for (const isFinal of [false, true]) {
      mentions = []
      for (const [index, { file, blocks, words }] of documents.entries()) {
        await pause(signal)
        const entries: DetectionBlock[] = blocks.map((block, position) => ({ block, words: words[position]!, spans: spans.found[index]?.[position] ?? [] }))
        for (const mention of this.detector.detectInFileName(file.relative.normalize('NFC'))) mentions.push(mention)
        for (const mention of this.detector.detect(entries, confirmed)) mentions.push(mention)
      }
      if (isFinal) break
      for (const { last, weight } of mentions) if (last !== '' && weight >= 3) for (const part of nameParts(last, 'last')) confirmed.add(fold(part))
    }

    this.corpus = []
    this.vocabulary = new Vocabulary()
    for (const { file, blocks, words } of documents) {
      const name = file.relative.normalize('NFC')
      this.corpus.push({ file: name, text: name, words: splitWords(name) })
      blocks.forEach((block, position) => this.corpus.push({ file: name, text: block.text, words: words[position]! }))
    }
    const addressWords = new Set<string>()
    for (const { text, words } of this.corpus) {
      const addresses = addressesIn(text)
      const isOtherLanguage = isForeign(words)
      for (const word of words) {
        const inAddress = addresses.some(({ start, end }) => word.start >= start && word.end <= end)
        if (inAddress) addressWords.add(word.key)
        // In French "petite" is no misspelt Petit.
        this.vocabulary.add(word, inAddress || (isOtherLanguage && word.shape === 'lower'))
      }
    }
    this.addressWords = [...addressWords]
    this.candidates = misspellingCandidates(this.vocabulary, this.gazetteer)
    this.spellings = new Map()
    this.countedInput = ''
    this.table = new PartTable()
    this.previous = new Map()
    this.scanned = scanned
    this.avoid = new Set(avoid.flatMap((name) => splitWords(name).map((word) => word.key)))
    this.locked = new PartTable()
    this.known = known.filter((person) => person.enabled)
    for (const person of known) {
      this.table.learn(person)
      if (person.enabled) this.locked.learn(person)
    }

    const drafts = groupMentions(mentions, this.gazetteer)
      .filter((draft) => !isKnown(draft, known) && !isNever(draft, never))
      .map((draft) => withNamesakeOnNeverList(draft, never))
    const respell = (name: string, field: NameField) => mapNameParts(name, field, (part) => this.vocabulary.spellingFor(part))
    const persons = [...known, ...drafts.map((draft) => personFrom({ ...draft, first: respell(draft.first, 'first'), last: respell(draft.last, 'last') }))]
    const reviewed = this.review(persons, never).persons
    onProgress({ phase: 'analyse', done: 1, total: 1 })
    return {
      persons: reviewed.filter((person) => person.count > 0 || known.some((other) => other.id === person.id)).sort(byConfidence),
      filesRead: documents.length, words: wordCount, problems, warnings, modelUsed: spans.used,
    }
  }

  private async askModel(documents: { blocks: Block[]; words: Word[][] }[], onProgress: OnProgress, signal: AbortSignal) {
    const found: ModelSpan[][][] = documents.map(({ blocks }) => blocks.map(() => []))
    if (!this.model) return { found, used: false }
    const positions: [number, number][] = []
    const texts: string[] = []
    documents.forEach(({ blocks, words }, document) => blocks.forEach((block, position) => {
      if (block.kind !== 'body' || !this.detector.isWorthReading(words[position]!)) return
      positions.push([document, position])
      texts.push(block.text)
    }))
    try {
      const spans = await this.model.find(texts, (done, total) => onProgress({ phase: 'analyse', done, total }), signal)
      spans.forEach((list, index) => {
        const [document, position] = positions[index]!
        found[document]![position] = list
      })
      return { found, used: true }
    } catch (error) {
      if (signal.aborted) throw cancelled()
      console.error('Language model failed:', error instanceof Error ? error.name : 'unknown')
      return { found: documents.map(({ blocks }) => blocks.map(() => [])), used: false }
    }
  }

  // --- review --------------------------------------------------------------

  /** Works out replacements, spellings, counts and problems for the list as the user sees it. */
  review(persons: Person[], never: string[]): ReviewResult {
    const issues: PersonIssue[] = []
    this.learnEdits(persons)
    const reviewed = persons.map((person) => ({ ...person, first: properCase(person.first), last: properCase(person.last) }))
    const picker = this.createPicker(reviewed, never)
    for (const person of reviewed) this.fillReplacements(person, reviewed, picker, issues)
    this.findVariants(reviewed, never, issues)
    this.count(reviewed, never)
    this.check(reviewed, never, issues)
    this.previous = new Map(reviewed.map((person) => [person.id, person]))
    return { persons: reviewed, issues }
  }

  suggest({ persons, personId }: NameSuggestionRequest, never: string[]): ReviewResult {
    const person = persons.find((candidate) => candidate.id === personId)
    if (!person) return this.review(persons, never)
    this.learnEdits(persons)
    // After a change of gender only the first name has to be replaced.
    const shown = this.gazetteer.genderOf(fold(nameParts(person.fakeFirst, 'first')[0] ?? ''))
    const wrongGender = person.first !== '' && person.gender !== 'u' && shown !== person.gender
    const picker = this.createPicker(persons, never)
    const updated = { ...person }
    let isChanged = false
    for (const field of wrongGender ? (['first'] as const) : FIELDS) {
      const real = person[field]
      if (real === '') continue
      const parts = nameParts(real, field)
      const avoidInitials = this.takenInitials(person, field, persons)
      const fresh = parts.map((part) => (isInitial(part) || this.locked.get(part) ? null : picker.pick(field, person.gender, part, avoidInitials)))
      parts.forEach((part, index) => fresh[index] && this.table.set(part, fresh[index]))
      isChanged ||= parts.every(isInitial) || fresh.some((name) => name !== null)
      const composed = parts.every(isInitial) ? '' : this.table.compose(real, field, (part) => part)
      if (field === 'first') updated.fakeFirst = composed
      else updated.fakeLast = composed
    }
    if (!isChanged) throw new DocumentError(LOCKED_MESSAGE)
    this.previous.set(person.id, updated)
    return this.review(persons.map((other) => (other.id === personId ? updated : other)), never)
  }

  addPerson({ persons, first, last, gender }: NewPersonRequest, never: string[]): ReviewResult {
    const names = { first: properCase(first.trim()), last: properCase(last.trim()) }
    if (splitWords(names.first + names.last).length === 0) throw new DocumentError('Bitte einen Vornamen oder Nachnamen eingeben.')
    const isListed = persons.some((person) => fold(person.first) === fold(names.first) && fold(person.last) === fold(names.last))
    if (isListed) throw new DocumentError(`«${`${names.first} ${names.last}`.trim()}» ist bereits in der Liste.`)
    const guessed = gender === 'u' ? this.gazetteer.genderOf(fold(nameParts(names.first, 'first')[0] ?? '')) : gender
    const person: Person = {
      ...personFrom({ ...names, gender: guessed, confidence: 'high', reasons: ['Von Hand hinzugefügt'], spellings: [] }), manual: true, enabled: true,
    }
    return this.review([person, ...persons], never)
  }

  /** Takes over replacements the user has typed. The person whose value changed since last time wins. */
  private learnEdits(persons: Person[]): void {
    for (const person of persons) {
      const before = this.previous.get(person.id)
      const isEdited = !before || before.fakeFirst !== person.fakeFirst || before.fakeLast !== person.fakeLast
      if (isEdited) this.table.learn(changedFields(person, before), before !== undefined)
    }
    // Whoever gets another surname leaves the old replacement to the relatives.
    const inUse = new Set(persons.flatMap((person) => FIELDS.flatMap((field) => nameParts(person[field], field).map(PartTable.key))))
    for (const person of persons) this.table.learn(person, false, (fake, part) => !this.table.isUsedFor(fake, part, inUse))
    this.table.override(this.locked)
  }

  private createPicker(persons: Person[], never: string[]): ReplacementPicker {
    const realParts = new Set<string>(never.flatMap((name) => splitWords(name).map((word) => word.key)))
    for (const person of persons) for (const field of FIELDS) for (const part of nameParts(person[field], field)) realParts.add(fold(part))
    // «Hanspeter» also stands for Hans-Peter, see Matcher.addJoinedFirstName.
    for (const person of persons) realParts.add(nameParts(person.first, 'first').map(fold).join(''))
    const used = [...this.table.usedKeys(), ...this.retiredReplacements(persons).map(({ fake }) => fold(fake))]
    return new ReplacementPicker(this.gazetteer, (key) => this.vocabulary.has(key), realParts, used, this.addressWords, this.avoid, this.random)
  }

  private fillReplacements(person: Person, all: Person[], picker: ReplacementPicker, issues: PersonIssue[]): void {
    for (const field of FIELDS) {
      const fakeField = field === 'first' ? 'fakeFirst' : 'fakeLast'
      const real = person[field].trim()
      if (real === '') {
        person[fakeField] = ''
        continue
      }
      const parts = nameParts(real, field)
      const typed = nameParts(person[fakeField], field)
      const before = this.previous.get(person.id)
      const wasCleared = person[fakeField].trim() === '' && before !== undefined && before[fakeField] !== '' && before[field] === person[field]
      if (wasCleared) {
        issues.push({ personId: person.id, field: fakeField, level: 'error', message: 'Bitte einen Ersatznamen eingeben.' })
        continue
      }
      const wasTyped = before !== undefined && before[fakeField] !== person[fakeField]
      if (parts.every((part) => this.locked.get(part))) {
        const given = person[fakeField]
        person[fakeField] = this.table.compose(real, field, (part) => part)
        if (wasTyped && given !== person[fakeField]) issues.push({ personId: person.id, field: fakeField, level: 'warning', message: LOCKED_MESSAGE })
        continue
      }
      if (typed.length !== parts.length && typed.length > 0 && wasTyped) {
        issues.push({
          personId: person.id, field: fakeField, level: 'error',
          message: parts.length === 1 ? 'Bitte nur einen einzelnen Namen eingeben.' : `Bitte ${parts.length} Namen eingeben, einen für jeden Teil von «${real}».`,
        })
        continue
      }
      if (wasTyped && parts.some((part, index) => !isInitial(part) && typed[index]?.length === 1)) {
        issues.push({ personId: person.id, field: fakeField, level: 'error', message: 'Bitte einen ganzen Namen eingeben. Ein einzelner Buchstabe lässt sich nicht zurückführen.' })
        continue
      }
      if (parts.every(isInitial)) {
        person[fakeField] = typed.length === parts.length && typed.every((part) => part.length === 1)
          ? person[fakeField]
          : parts.map(() => picker.pickInitial(this.takenInitials(person, 'first', all))).join(' ')
        continue
      }
      const given = person[fakeField]
      const avoidInitials = this.takenInitials(person, field, all)
      person[fakeField] = this.table.compose(real, field, (part) => picker.pick(field, person.gender, part, avoidInitials))
      if (wasTyped && given !== person[fakeField] && parts.some((part) => this.locked.get(part))) {
        issues.push({ personId: person.id, field: fakeField, level: 'warning', message: LOCKED_MESSAGE })
      }
    }
  }

  /**
   * First letters that must not be repeated: "A. Müller" has to stay unambiguous
   * among all Müllers, "Anna M." among all Annas. A name part shared by several
   * people counts for each of them.
   */
  private takenInitials(person: Person, field: NameField, all: Person[]): Set<string> {
    const other = field === 'first' ? 'last' : 'first'
    const shares = (a: Person, b: Person, name: NameField) => {
      const keys = keysOf(b[name], name)
      return keysOf(a[name], name).some((key) => keys.includes(key))
    }
    const namesakes = all.filter((one) => one.id === person.id || shares(one, person, field))
    const neighbours = all.filter((one) => !namesakes.includes(one) && namesakes.some((namesake) => shares(one, namesake, other)))
    const names = [person[field], ...neighbours.map((one) => (field === 'first' ? one.fakeFirst : one.fakeLast))]
    return new Set(names.flatMap((name) => fold(nameParts(name, field)[0] ?? '')[0]?.toUpperCase() ?? []))
  }

  private findVariants(persons: Person[], never: string[], issues: PersonIssue[]): void {
    const taken = new Set(never.flatMap((name) => splitWords(name).map((word) => word.key)))
    const partsOf = (person: Person) => FIELDS.flatMap((field) => (person[field] ? nameParts(person[field], field) : [])).filter((part) => !isInitial(part))
    for (const person of persons) for (const part of partsOf(person)) taken.add(fold(part))
    const isTaken = (key: string) => taken.has(key) || (key.endsWith('s') && taken.has(key.slice(0, -1)))

    // What the user or an earlier check has decided comes first.
    const assigned = new Set<string>()
    const variants = new Map<Person, Variant[]>()
    for (const person of persons) {
      const parts = partsOf(person)
      variants.set(person, person.variants.flatMap((variant) => {
        const keys = splitWords(variant.text).map((word) => word.key)
        const key = keys.join(' ')
        if (keys.length > 0 && keys.every((word) => word.length === 1)) {
          issues.push({ personId: person.id, field: 'last', level: 'warning', message: `«${variant.text}» ist zu kurz für eine Schreibweise und wurde nicht übernommen.` })
          return []
        }
        const part = parts.find((candidate) => fold(candidate) === fold(variant.part)) ?? (variant.manual ? parts.at(-1) : undefined)
        // A spelling found earlier may have become the name itself after a correction by the user.
        if (!part || key === '' || taken.has(key)) return []
        assigned.add(key)
        return [{ ...variant, part, count: this.vocabulary.entries.get(key)?.count ?? variant.count }]
      }))
    }

    // Every other similar word belongs to the name it is closest to.
    const closest = new Map<string, { part: string; spelling: Spelling }>()
    for (const part of new Set(persons.flatMap(partsOf).map(fold))) {
      for (const spelling of this.spellingsOf(part)) {
        const current = closest.get(spelling.key)
        if (isTaken(spelling.key) || assigned.has(spelling.key) || (current && current.spelling.distance <= spelling.distance)) continue
        closest.set(spelling.key, { part, spelling })
      }
    }
    const byPart = Map.groupBy(closest.values(), (entry) => entry.part)
    for (const person of persons) {
      const list = variants.get(person)!
      for (const part of partsOf(person)) {
        for (const { spelling } of byPart.get(fold(part)) ?? []) list.push({ text: spelling.text, part, count: spelling.count, enabled: true })
      }
      person.variants = list
    }
  }

  private spellingsOf(part: string): Spelling[] {
    let found = this.spellings.get(part)
    if (!found) {
      found = findSpellings(part, this.candidates, this.gazetteer)
      this.spellings.set(part, found)
    }
    return found
  }

  private count(persons: Person[], never: string[]): void {
    // Replacement names and check marks do not change what is found.
    const input = JSON.stringify([never, persons.map(({ id, first, last, gender, variants }) => [id, first, last, gender, variants.map(({ text, part, enabled }) => [text, part, enabled])])])
    if (input === this.countedInput) {
      for (const person of persons) Object.assign(person, this.counts.get(person.id))
      return
    }
    const byId = new Map(persons.map((person) => [person.id, person]))
    for (const person of persons) {
      person.count = 0
      person.occurrences = []
    }
    // Everyone counts here, including persons who stay as they are.
    const matcher = this.createMatcher(persons.map((person) => ({ ...person, enabled: true })), never)
    for (const { file, text, words } of this.corpus) {
      let lastEnd = -10
      let lastOwner = ''
      for (const match of matcher.find(text, words).matches) {
        // "Anna Müller" is one occurrence, not two.
        const continues = match.start - lastEnd <= 2 && match.owners.some((owner) => owner.id === lastOwner)
        lastEnd = match.end
        if (continues) {
          const occurrence = byId.get(lastOwner)?.occurrences.at(-1)
          if (occurrence && occurrence.file === file && text.startsWith(occurrence.match, match.start - occurrence.match.length - 1)) {
            occurrence.match = text.slice(match.start - occurrence.match.length - 1, match.end)
            occurrence.after = excerptAfter(text, match.end)
          }
          continue
        }
        lastOwner = match.owners[0]!.id
        for (const owner of match.owners) {
          const person = byId.get(owner.id)
          if (!person) continue
          person.count++
          if (person.occurrences.length < MAX_OCCURRENCES) person.occurrences.push(occurrenceAt(file, text, match.start, match.end))
        }
      }
    }
    this.countedInput = input
    this.counts = new Map(persons.map(({ id, count, occurrences }) => [id, { count, occurrences }]))
  }

  private check(persons: Person[], never: string[], issues: PersonIssue[]): void {
    const { single, full } = parseNever(never)
    const partKeys = (list: Person[]) => new Set(list.flatMap((person) => FIELDS.flatMap((field) => nameParts(person[field], field).map(fold))))
    const realParts = partKeys(persons)
    const replacedParts = partKeys(persons.filter((person) => person.enabled))
    /** Every form in which a replacement can stand in a copy: "Andreas" is a name and the genitive of "Andrea". */
    const owners = new Map<string, { part: string; fake: string; isLocked: boolean }>()
    const retired = this.retiredReplacements(persons)
    for (const { part, fake } of retired) for (const form of formsOf(fake)) owners.set(form, { part, fake, isLocked: true })
    // Copies of earlier runs still contain the replacement of a known person who is not ticked now. Known
    // persons come first, so that a conflict is reported where it can be solved.
    const isLocked = (person: Person) => FIELDS.some((field) => nameParts(person[field], field).some((part) => this.locked.get(part)))
    for (const person of persons.toSorted((a, b) => Number(isLocked(b)) - Number(isLocked(a)))) {
      const isKnownPerson = isLocked(person)
      if (!person.enabled && !isKnownPerson) continue
      const report = (field: PersonIssue['field'], level: PersonIssue['level'], message: string) => {
        // One message per field, but a warning must not hide an error.
        const isKnown = issues.some((issue) => issue.personId === person.id && issue.field === field && (level === 'warning' || issue.level === 'error'))
        if (!isKnown) issues.push({ personId: person.id, field, level, message })
      }
      if (splitWords(person.first + person.last).length === 0) {
        report('last', 'error', 'Bitte einen Vornamen oder Nachnamen eingeben.')
        continue
      }
      const shown = this.gazetteer.genderOf(fold(nameParts(person.fakeFirst, 'first')[0] ?? ''))
      if (person.first !== '' && person.gender !== 'u' && shown !== 'u' && shown !== person.gender) {
        report('fakeFirst', 'warning', `«${person.fakeFirst}» ist ein ${shown === 'm' ? 'männlicher' : 'weiblicher'} Vorname.`)
      }
      for (const field of FIELDS) {
        const fakeField = field === 'first' ? 'fakeFirst' : 'fakeLast'
        const parts = nameParts(person[field], field)
        if (parts.some((part) => single.has(fold(part)))) report(field, 'warning', 'Steht in der Liste «Nie anonymisieren» und bleibt deshalb stehen.')
        else if (field === 'last' && isProtected(person, full)) report(field, 'warning', 'Steht in der Liste «Nie anonymisieren» und bleibt deshalb stehen.')
        nameParts(person[fakeField], field).forEach((fake, index) => {
          const key = fold(fake)
          const part = PartTable.key(parts[index] ?? '')
          const isLockedPart = this.locked.get(parts[index] ?? '') !== undefined
          if (fake.length === 1) return
          for (const form of formsOf(fake)) {
            const owner = owners.get(form)
            if (owner === undefined) owners.set(form, { part, fake, isLocked: isLockedPart })
            else if (owner.part !== part) {
              // Two names that earlier copies contain already cannot be changed any more.
              const level = isLockedPart && owner.isLocked ? 'warning' : 'error'
              report(fakeField, level, fold(owner.fake) === key
                ? `«${fake}» wird schon für einen anderen Namen verwendet.`
                : `«${fake}» und «${owner.fake}» lassen sich im Genitiv nicht unterscheiden. Das Zurückführen wäre nicht eindeutig.`)
            }
          }
          const [, genitive] = formsOf(fake)
          const isGenitiveLeft = genitive !== undefined && this.vocabulary.has(genitive) && !replacedParts.has(genitive)
          if (realParts.has(key) || this.vocabulary.has(key) || isGenitiveLeft) {
            const way = this.locked.get(parts[index] ?? '') ? ' Bitte diese Dokumente in einem anderen Projekt anonymisieren.' : ''
            report(fakeField, 'error', `«${fake}» kommt in den Dokumenten bereits vor. Das Zurückführen wäre nicht eindeutig.${way}`)
          } else if (this.gazetteer.isWord(fake)) report(fakeField, 'warning', `«${fake}» ist auch ein gewöhnliches Wort. Beim Zurückführen kann das zu Verwechslungen führen.`)
        })
      }
    }
  }

  /**
   * Replacements of persons that the user has removed, unticked or changed. The project keeps them for
   * the copies that contain them, so nobody else may get them.
   */
  private retiredReplacements(persons: Person[]): { part: string; fake: string }[] {
    return this.known.flatMap((known) => {
      const current = persons.find((person) => person.id === known.id && person.enabled)
      return FIELDS.flatMap((field) => {
        const fakeField = field === 'first' ? 'fakeFirst' : 'fakeLast'
        if (current && current[fakeField] === known[fakeField]) return []
        const parts = nameParts(known[field], field)
        return nameParts(known[fakeField], field).flatMap((fake, index) =>
          (fake.length > 1 && parts[index] !== undefined ? [{ part: PartTable.key(parts[index]), fake }] : []))
      })
    })
  }

  private createMatcher(persons: Person[], never: string[]): Matcher {
    const { single, full } = parseNever(never)
    const entries: MatchEntry[] = persons.map((person) => ({
      id: person.id, first: person.first, last: person.last, toFirst: person.fakeFirst, toLast: person.fakeLast,
      gender: person.gender, enabled: person.enabled, variants: person.variants.filter((variant) => variant.enabled),
    }))
    full.forEach((name, index) => entries.push({
      id: `never-${index}`, ...name, toFirst: '', toLast: '', gender: this.gazetteer.genderOf(fold(name.first.split(' ')[0]!)), enabled: false, variants: [],
    }))
    return new Matcher(entries, single, this.gazetteer)
  }

  // --- anonymise -----------------------------------------------------------

  async anonymize({ files, persons: listed, never, outputDir }: WriteRequest, onProgress: OnProgress, signal: AbortSignal): Promise<{ persons: Person[]; files: FileOutcome[] }> {
    const { full } = parseNever(never)
    const persons = listed.map((person) => (isProtected(person, full) ? { ...person, enabled: false } : person))
    const matcher = this.createMatcher(persons, never)
    const realParts = new Set(persons.filter((person) => person.enabled).flatMap((person) => FIELDS.flatMap((field) => nameParts(person[field], field).map(fold))))
    const outcomes: FileOutcome[] = []
    for (const [index, file] of files.entries()) {
      onProgress({ phase: 'write', done: index, total: files.length, file: file.relative })
      await pause(signal)
      try {
        outcomes.push(await this.anonymizeFile(file, matcher, realParts, outputDir))
      } catch (error) {
        outcomes.push({ source: file.path, output: null, replacements: 0, error: messageOf(error), warnings: [] })
      }
    }
    onProgress({ phase: 'write', done: files.length, total: files.length })
    // The user can go back to the list and write again without a new scan.
    if (outcomes.some(({ output }) => output !== null)) this.known = [...this.known, ...persons.filter((person) => person.enabled)]
    // The excerpts are only for the review; the saved project should not contain text from the documents.
    return { persons: persons.map((person) => ({ ...person, occurrences: [] })), files: outcomes }
  }

  private async anonymizeFile(file: SourceFile, matcher: Matcher, realParts: ReadonlySet<string>, outputDir: string): Promise<FileOutcome> {
    const bytes = await readFile(file.path)
    if (this.scanned.get(file.path) !== checksum(bytes)) throw new DocumentError(CHANGED_MESSAGE)
    const document = await openDocument(basename(file.path), bytes, this.host)
    const divided = editsOfDividedWords(document.blocks, matcher)
    const kept = new Map<string, number>()
    const unticked = new Set<string>()
    let replacements = 0
    const rendered = await document.render((block) => {
      const { matches, kept: left, unticked: others } = matcher.find(block.text)
      for (const { start, end } of others) unticked.add(block.text.slice(start, end))
      for (const { start, end } of left) {
        const word = block.text.slice(start, end)
        kept.set(word, (kept.get(word) ?? 0) + 1)
      }
      replacements += matches.length
      const isInitials = block.kind === 'author' && matches.length === 0 && block.text.trim().length <= 3
      return isInitials ? [{ start: 0, end: block.text.length, text: 'A' }] : combine(matches, divided.get(block.id))
    })

    // Read the result again as a stranger would: nothing may be left.
    const copy = await openDocument(`copy${rendered.extension}`, rendered.bytes, this.host)
    // What was left on purpose is reported below.
    const left = namesIn(copy.blocks.map((block) => block.text), matcher).filter((name) => !kept.has(name) && !unticked.has(name))
    if (left.length > 0) {
      throw new DocumentError(`In der Kopie waren noch Namen vorhanden (${left.slice(0, 5).join(', ')}). Sie wurde deshalb nicht gespeichert.`)
    }

    const target = withExtension(renamePath(file.relative, (name) => applyEdits(name, matcher.find(name).matches)), rendered.extension)
    const output = await writeNew(join(outputDir, target), rendered.bytes)
    const warnings = [...document.warnings]
    const hidden = namesIn(rawTexts(`copy${rendered.extension}`, rendered.bytes), matcher)
    if (hidden.length > 0) {
      warnings.push(`In den technischen Angaben der Datei steht noch: ${hidden.slice(0, 5).map((name) => `«${name}»`).join(', ')}. Das kann auch der Name einer Schrift sein. Bitte prüfen.`)
    }
    const inPath = this.namesInside(target, realParts)
    if (inPath.length > 0) {
      warnings.push(`Im Datei- oder Ordnernamen steht vielleicht noch ein Name: ${inPath.map((name) => `«${name}»`).join(', ')}. Bitte prüfen.`)
    }
    for (const [word, count] of kept) {
      warnings.push(`«${word}» wurde ${count}-mal als gewöhnliches Wort verstanden und stehen gelassen.`)
    }
    return { source: file.path, output, replacements, warnings }
  }

  /** "berichtjulia.txt": a word with a name in it is not replaced, because "Kern" is also in "kernthemen". */
  private namesInside(path: string, realParts: ReadonlySet<string>): string[] {
    const words = splitWords(path.slice(0, path.length - extensionOf(basename(path)).length))
    return words.filter(({ key, text }) => !this.gazetteer.isWord(text) && [...realParts].some((part) => part.length >= 4 && key.includes(part)))
      .map(({ text }) => text)
  }

  // --- restore -------------------------------------------------------------

  /**
   * Writes restored copies into the folder of the project. Every document is
   * matched with the project in `projects` that explains its names.
   */
  async restore(paths: string[], projects: RestorableProject[], onProgress: OnProgress, signal: AbortSignal): Promise<RestoreResult> {
    if (projects.length === 0) throw new DocumentError('Es gibt noch kein Projekt.')
    const candidates = projects.map((project) => ({ project, matcher: this.createRestoringMatcher(project) }))
    const files: FileOutcome[] = []
    const restored = new Map<string, RestoreResult['restored'][number]>()
    const suspicious = new Map<string, RestoreResult['suspicious'][number]>()
    for (const [index, path] of paths.entries()) {
      onProgress({ phase: 'write', done: index, total: paths.length, file: basename(path) })
      try {
        await pause(signal)
      } catch (error) {
        // Nobody would be told about the files that are there already.
        await Promise.all(files.map(({ output }) => output && rm(output, { force: true })))
        throw error
      }
      try {
        const document = await openDocument(basename(path), await readFile(path), this.host)
        const texts = [basename(path).normalize('NFC'), ...document.blocks.map((block) => block.text)]
        const { project, matcher, warnings } = this.chooseProject(candidates, path, texts)
        const { outcome, persons } = await this.restoreFile(path, document, project, matcher)
        files.push({ ...outcome, warnings: [...warnings, ...ambiguousNames(project, texts), ...outcome.warnings] })
        for (const [person, count] of persons) {
          const key = `${project.id}/${person.id}`
          const entry = restored.get(key) ?? { fake: `${person.first} ${person.last}`.trim(), real: `${person.toFirst} ${person.toLast}`.trim(), count: 0 }
          entry.count += count
          restored.set(key, entry)
        }
        for (const word of this.findSuspicious(project, texts, matcher)) {
          const entry = suspicious.get(word.text)
          if (entry) entry.count += word.count
          else suspicious.set(word.text, word)
        }
      } catch (error) {
        files.push({ source: path, output: null, replacements: 0, projectId: null, error: messageOf(error), warnings: [] })
      }
    }
    onProgress({ phase: 'write', done: paths.length, total: paths.length })
    const byCount = (a: { count: number }, b: { count: number }) => b.count - a.count
    return { files, restored: [...restored.values()].sort(byCount), suspicious: [...suspicious.values()].sort(byCount).slice(0, 50) }
  }

  private async restoreFile(path: string, document: OpenDocument, project: RestorableProject, matcher: Matcher) {
    const persons = new Map<MatchEntry, number>()
    const divided = editsOfDividedWords(document.blocks, matcher)
    let replacements = 0
    const rendered = await document.render((block) => {
      const { matches } = matcher.find(block.text)
      let lastEnd = -10
      for (const match of matches) {
        // First name and surname count as one mention.
        if (match.start - lastEnd > 2) persons.set(match.owners[0]!, (persons.get(match.owners[0]!) ?? 0) + 1)
        lastEnd = match.end
      }
      replacements += matches.length
      return combine(matches, divided.get(block.id))
    })
    const rename = (name: string) => applyEdits(name, matcher.find(name).matches)
    const name = rename(basename(path).normalize('NFC'))
    const extension = extensionOf(name)
    const target = withExtension(`${name.slice(0, name.length - extension.length)} (zurückgeführt)${extension}`, rendered.extension)
    const output = await writeNew(join(restoredFolderOf(path, project.folders, rename), target), rendered.bytes)
    return { outcome: { source: path, output, replacements, projectId: project.id, warnings: document.warnings }, persons }
  }

  private createRestoringMatcher(project: Project): Matcher {
    const entries: MatchEntry[] = project.persons.filter((person) => person.enabled).map((person) => ({
      id: person.id, first: person.fakeFirst, last: person.fakeLast, toFirst: person.first, toLast: person.last,
      gender: person.gender, enabled: true, variants: [],
    }))
    return new Matcher(entries, new Set(), this.gazetteer)
  }

  /** The project with the most different names. If two projects fit equally well, only the user can decide. */
  private chooseProject(candidates: { project: RestorableProject; matcher: Matcher }[], path: string, texts: string[]) {
    const rated = candidates.map(({ project, matcher }) => {
      /** Name part -> what it would be replaced by. */
      const found = new Map<string, string>()
      const distinctive = new Map<string, string>()
      for (const text of texts) {
        for (const match of matcher.find(text).matches) {
          found.set(match.part, match.text.toLowerCase())
          if (match.distinctive) distinctive.set(match.part, text.slice(match.start, match.end))
        }
      }
      return { project, matcher, found, distinctive, meaning: JSON.stringify([...found].sort()) }
    })
    const own = rated.find(({ project, found }) => found.size > 0 && project.files.some((file) => isSamePath(file.output, path)))
    if (own) return { ...own, warnings: [] }
    const best = Math.max(...rated.map(({ found }) => found.size))
    if (best === 0) throw new DocumentError('In diesem Dokument wurde kein Ersatzname gefunden.')
    const fitting = rated.filter(({ found }) => found.size === best)
    if (new Set(fitting.map((candidate) => candidate.meaning)).size > 1) {
      const titles = fitting.slice(0, 4).map(({ project }) => `«${project.title}»${project.createdAt ? ` vom ${new Date(project.createdAt).toLocaleDateString('de-CH')}` : ''}`).join(', ')
      throw new DocumentError(`Die Ersatznamen passen zu mehreren Projekten: ${titles}. Bitte das Projekt unten auswählen.`)
    }
    const chosen = fitting[0]!
    const warnings = rated.flatMap(({ project, distinctive }) => {
      const others = [...distinctive].filter(([part]) => !chosen.found.has(part)).map(([, text]) => `«${text}»`)
      return others.length === 0 ? [] : [
        `${others.slice(0, 5).join(', ')} ${others.length === 1 ? 'ist' : 'sind'} auch im Projekt «${project.title}» als Ersatzname gespeichert und ${others.length === 1 ? 'wurde' : 'wurden'} hier nicht verändert.`,
      ]
    })
    return { ...chosen, warnings }
  }

  private findSuspicious(project: Project, texts: string[], matcher: Matcher): RestoreResult['suspicious'] {
    const vocabulary = new Vocabulary()
    for (const text of texts) for (const word of splitWords(text)) vocabulary.add(word)
    const candidates = misspellingCandidates(vocabulary, this.gazetteer).filter((candidate) => !matcher.has(candidate.key))
    const found = new Map<string, { text: string; similarTo: string; count: number }>()
    for (const person of project.persons) {
      if (!person.enabled) continue
      for (const fake of [...nameParts(person.fakeFirst, 'first'), ...nameParts(person.fakeLast, 'last')]) {
        for (const candidate of candidates) {
          if (!found.has(candidate.key) && isMisspelling(fold(fake), candidate.key, this.gazetteer)) {
            found.set(candidate.key, { text: candidate.text, similarTo: fake, count: candidate.count })
          }
        }
      }
    }
    return [...found.values()].sort((a, b) => b.count - a.count).slice(0, 50)
  }
}

// --- helpers ---------------------------------------------------------------

function checksum(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** The key of a replacement and, unless it only gets an apostrophe, that of its genitive. */
function formsOf(fake: string): string[] {
  const key = fold(fake)
  return /[sxz]$/.test(key) ? [key] : [key, `${key}s`]
}

/** Version 1.0 could give out "Andrea" and "Andreas" in one project; one of them then has two meanings. */
function ambiguousNames(project: Project, texts: string[]): string[] {
  const meanings = new Map<string, Set<string>>()
  for (const person of project.persons) {
    if (!person.enabled) continue
    for (const field of FIELDS) {
      const parts = nameParts(person[field], field)
      nameParts(field === 'first' ? person.fakeFirst : person.fakeLast, field).forEach((fake, index) => {
        const part = parts[index]
        if (part === undefined || fake.length === 1) return
        for (const form of formsOf(fake)) meanings.set(form, (meanings.get(form) ?? new Set()).add(part))
      })
    }
  }
  const found = new Map(texts.flatMap((text) => splitWords(text).map((word) => [word.key, word.text] as const)))
  return [...meanings].flatMap(([form, parts]) => (parts.size > 1 && found.has(form)
    ? [`«${found.get(form)!}» kann in diesem Projekt für mehrere Namen stehen: ${[...parts].join(', ')}. Bitte prüfen.`]
    : []))
}

/** Distinctive names that are still in a text. */
function namesIn(texts: string[], matcher: Matcher): string[] {
  const names = new Set<string>()
  for (const text of texts) {
    for (const match of matcher.find(text).matches) if (match.distinctive) names.add(text.slice(match.start, match.end))
  }
  return [...names]
}

function combine(matches: readonly Edit[], divided: Edit[] | undefined): readonly Edit[] {
  if (!divided) return matches
  const others = matches.filter((match) => divided.every((edit) => match.end <= edit.start || match.start >= edit.end))
  return [...others, ...divided].sort((a, b) => a.start - b.start)
}

/** "... mit Hans Ober-" at the end of a page and "holzer über ..." on the next one, possibly after a page header. */
function editsOfDividedWords(blocks: readonly Block[], matcher: Matcher): Map<number, Edit[]> {
  const edits = new Map<number, Edit[]>()
  /** Continuations that are used up; a second "Ober-" before the same "holzer" is replaced on its own. */
  const joined = new Set<number>()
  const add = (block: Block, edit: Edit) => edits.set(block.id, [...(edits.get(block.id) ?? []), edit])
  const body = blocks.filter((block) => block.kind === 'body')
  body.forEach((block, index) => {
    const start = /(\p{L}{2,})[-\u00AD]\s*$/u.exec(block.text)
    if (!start) return
    for (const next of body.slice(index + 1, index + 5)) {
      const end = /^\s*(\p{Ll}[\p{L}\p{M}]*)\s*/u.exec(next.text)
      if (!end) continue
      const word = start[1]! + end[1]!
      const [match] = matcher.find(word).matches
      if (!match || match.start !== 0 || match.end !== word.length) continue
      add(block, { start: start.index, end: block.text.length, text: match.text })
      if (!joined.has(next.id)) add(next, { start: 0, end: end[0].length, text: '' })
      joined.add(next.id)
      return
    }
  })
  return edits
}

async function pause(signal: AbortSignal): Promise<void> {
  await nextTick()
  if (signal.aborted) throw cancelled()
}

function cancelled(): Error {
  const error = new Error('Abgebrochen')
  error.name = 'AbortError'
  return error
}

function messageOf(error: unknown): string {
  if (error instanceof DocumentError) return error.message
  const code = (error as NodeJS.ErrnoException | null)?.code
  if (code === 'ENOENT') return 'Die Datei wurde nicht gefunden. Wurde sie verschoben?'
  if (code === 'EACCES' || code === 'EPERM') return 'Kein Zugriff auf die Datei.'
  if (code === 'ENOSPC') return 'Der Datenträger ist voll.'
  return 'Die Datei konnte nicht verarbeitet werden. Möglicherweise ist sie beschädigt.'
}

/** Only the fields the user has changed, so that an edit of the surname does not touch the first name. */
function changedFields(person: Person, before: Person | undefined): Person {
  if (!before) return person
  return {
    ...person,
    first: before.fakeFirst === person.fakeFirst ? '' : person.first,
    last: before.fakeLast === person.fakeLast ? '' : person.last,
  }
}

function personFrom(draft: PersonDraft): Person {
  return {
    id: randomUUID(), first: draft.first, last: draft.last, gender: draft.gender, fakeFirst: '', fakeLast: '',
    enabled: draft.confidence !== 'low', confidence: draft.confidence, reasons: draft.reasons, count: 0,
    variants: draft.spellings.map(({ text, part }) => ({ text, part, count: 0, enabled: true })), occurrences: [],
  }
}

const RANK = { high: 0, medium: 1, low: 2 }
function byConfidence(a: Person, b: Person): number {
  return RANK[a.confidence] - RANK[b.confidence] || b.count - a.count || a.last.localeCompare(b.last, 'de') || a.first.localeCompare(b.first, 'de')
}

const keysOf = (name: string, field: NameField) => (name === '' ? [] : nameParts(name, field).map(fold))
const covers = (large: string[], small: string[]) => small.every((key) => large.includes(key))

function isKnown(draft: PersonDraft, known: Person[]): boolean {
  return known.some((person) => covers(keysOf(person.first, 'first'), keysOf(draft.first, 'first')) && covers(keysOf(person.last, 'last'), keysOf(draft.last, 'last'))
    && (draft.gender === 'u' || person.gender === 'u' || draft.gender === person.gender))
}

/** "Dr. Hans Muster" protects the full name, "Muster" every occurrence of the word. */
function parseNever(never: string[]): { single: Set<string>; full: { first: string; last: string }[] } {
  const single = new Set<string>()
  const full: { first: string; last: string }[] = []
  for (const name of never) {
    const words = splitWords(name).filter((word) => !TITLES.has(word.key) && !SALUTATIONS.has(word.key))
    if (words.length === 1) single.add(words[0]!.key)
    else if (words.length > 1) full.push({ first: words.slice(0, -1).map((word) => word.text).join(' '), last: words.at(-1)!.text })
  }
  return { single, full }
}

function isNever(draft: PersonDraft, never: string[]): boolean {
  const { single, full } = parseNever(never)
  const parts = [...keysOf(draft.first, 'first'), ...keysOf(draft.last, 'last')]
  if (parts.every((part) => single.has(part))) return true
  return draft.first !== '' && draft.last !== '' && full.some((name) => mayBe(draft, name))
}

const mayBe = (draft: PersonDraft, name: { first: string; last: string }) =>
  covers(keysOf(name.first, 'first'), keysOf(draft.first, 'first')) && covers(keysOf(name.last, 'last'), keysOf(draft.last, 'last'))

/** "Frau Oberholzer" can be the wife of the Hans Oberholzer who is never anonymised: the user has to decide. */
function withNamesakeOnNeverList(draft: PersonDraft, never: string[]): PersonDraft {
  const namesake = parseNever(never).full.find((name) => mayBe(draft, name))
  if (!namesake) return draft
  return { ...draft, reasons: [...draft.reasons, `gleicher Name wie «${namesake.first} ${namesake.last}» in «Nie anonymisieren»`] }
}

/** Is on the list with exactly this full name. */
function isProtected(person: Person, full: { first: string; last: string }[]): boolean {
  return full.some((name) => fold(name.first) === fold(person.first) && fold(name.last) === fold(person.last))
}

function occurrenceAt(file: string, text: string, start: number, end: number): Occurrence {
  const from = Math.max(0, start - CONTEXT_LENGTH)
  const before = text.slice(from, start).replace(/\s+/g, ' ')
  return { file, before: from > 0 ? `…${before.slice(before.indexOf(' ') + 1)}` : before, match: text.slice(start, end), after: excerptAfter(text, end) }
}

function excerptAfter(text: string, end: number): string {
  const after = text.slice(end, end + CONTEXT_LENGTH).replace(/\s+/g, ' ')
  return end + CONTEXT_LENGTH < text.length ? `${after.slice(0, Math.max(0, after.lastIndexOf(' ')))}…` : after
}

/** Copies from the folder of the project keep their place in its sub-folders. */
function restoredFolderOf(path: string, folders: Folders, rename: (segment: string) => string): string {
  const way = wayInside(folders.anonymized, dirname(path))
  return way === null ? folders.restored : join(folders.restored, renamePath(way, rename))
}

/** Folder names can contain names as well, so every segment is renamed. */
function renamePath(relative: string, rename: (segment: string) => string): string {
  return relative.normalize('NFC').split(/[/\\]/).filter((segment) => segment !== '' && segment !== '.' && segment !== '..').map(rename).join('/')
}

function withExtension(path: string, extension: string): string {
  const current = extensionOf(basename(path))
  // ".md" is written as text and ".htm" as HTML: that is no reason to rename the file.
  const isSameKind = current === extension || (current !== '.doc' && ['.txt', '.html', '.csv', '.tsv', '.json'].includes(extension))
  return isSameKind ? path : path.slice(0, path.length - current.length) + extension
}

/** Creates a file under the wanted name or, if that is taken, "name (2)". Returns the path. */
async function writeNew(path: string, bytes: Uint8Array): Promise<string> {
  await mkdir(dirname(path), { recursive: true })
  const extension = extensionOf(basename(path))
  const stem = path.slice(0, path.length - extension.length)
  for (let attempt = 1; ; attempt++) {
    const candidate = attempt === 1 ? path : `${stem} (${attempt})${path.slice(stem.length)}`
    try {
      await writeFile(candidate, bytes, { flag: 'wx' })
      return candidate
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || attempt >= 1000) throw error
    }
  }
}
