import type { Gender, Person, Variant } from '../../core/types'
import type { Api, PersonIssue, ReviewResult } from '../../shared/api'
import { SCAN_NEEDED } from '../../shared/errors'
import {
  comparePersons, hasSameName, mergeAnswer, namesakesOf, type NameField, type NamePart,
} from './persons'
import { readableError } from './text'

/** The replacement of a name was changed for one person, and with it for the namesakes. */
export interface SharedChange {
  personId: string
  part: NamePart
  namesakes: number
}

export interface ReviewSnapshot {
  persons: readonly Person[]
  issues: ReadonlyMap<string, readonly PersonIssue[]>
  /** The engine has looked at the list at least once. Until then nobody knows about errors. */
  checked: boolean
  errorCount: number
  /** The user changed something that a new scan would discard. */
  edited: boolean
  /** No document has been written with the list as it is now. */
  unused: boolean
  sharedChange: SharedChange | null
  /** German reason why the engine could not check the list. */
  failure: string | null
}

export interface RemovedPerson {
  person: Person
  index: number
}

const CHECK_DELAY_MS = 300
const NO_ISSUES: ReadonlyMap<string, readonly PersonIssue[]> = new Map()

/**
 * The list of persons while the user works on it. Every change is visible at
 * once; the engine is asked afterwards. `revision` counts the changes. An
 * answer to an older revision never touches what was changed since, and its
 * issues are ignored, because the check of the newer revision is already due.
 */
export class ReviewSession {
  private snapshot: ReviewSnapshot
  private readonly listeners = new Set<() => void>()
  private revision = 0
  private checkedRevision = -1
  /** Questions to the engine are numbered: an answer that was overtaken by a newer one is dropped. */
  private lastQuestion = 0
  private lastAnswer = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private disposed = false
  private checking: Promise<boolean> | null = null
  /** Requests for new names run one after the other, each on the latest list. */
  private queue: Promise<unknown> = Promise.resolve()
  /** Replacements typed by the user, as `personId/field`; they are never overwritten unasked. */
  private readonly typed = new Set<string>()

  constructor(
    private readonly api: Pick<Api, 'review' | 'suggest' | 'addPerson'>,
    persons: readonly Person[],
  ) {
    this.snapshot = {
      persons: persons.toSorted(comparePersons),
      issues: NO_ISSUES,
      checked: false,
      errorCount: 0,
      edited: false,
      unused: persons.length > 0,
      sharedChange: null,
      failure: null,
    }
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  readonly getSnapshot = (): ReviewSnapshot => this.snapshot

  editName(personId: string, field: NameField, value: string): void {
    const person = this.find(personId)
    if (!person || person[field] === value) return
    const part = field === 'fakeFirst' ? 'first' : field === 'fakeLast' ? 'last' : null
    if (part) this.typed.add(`${personId}/${field}`)
    const namesakes = part ? namesakesOf(this.snapshot.persons, person, part) : []
    // Double names are left to the engine, which knows which half has changed.
    const affected = new Set([
      personId,
      ...namesakes.filter((other) => part && hasSameName(other, person, part)).map((other) => other.id),
    ])
    this.change(
      (other) => (affected.has(other.id) ? { ...other, [field]: value } : other),
      part && namesakes.length > 0 ? { personId, part, namesakes: namesakes.length } : null,
    )
  }

  setEnabled(personIds: readonly string[], enabled: boolean): void {
    const affected = new Set(personIds)
    this.change((person) => (
      affected.has(person.id) && person.enabled !== enabled ? { ...person, enabled } : person
    ))
  }

  setGender(personId: string, gender: Gender): void {
    this.change((person) => (person.id === personId ? { ...person, gender } : person))
    const person = this.find(personId)
    if (person?.first && !this.typed.has(`${personId}/fakeFirst`)) this.replaceFirstName(personId)
  }

  /** New first name after a change of gender. The surname stays: it is shared with the relatives. */
  private replaceFirstName(personId: string): void {
    this.enqueue(async () => {
      const surnames = new Map(this.snapshot.persons.map((person) => [person.id, person.fakeLast]))
      await this.suggestFor(personId, (person) => ({
        ...person,
        fakeLast: surnames.get(person.id) ?? person.fakeLast,
      }))
      // The issues of the answer belong to the other surname.
      this.touch()
    })
  }

  suggest(personId: string): void {
    this.enqueue(async () => {
      try {
        await this.suggestFor(personId, (person) => person)
      } catch (error) {
        if (readableError(error) === SCAN_NEEDED) throw error
        return this.explain(personId, readableError(error))
      }
      this.typed.delete(`${personId}/fakeFirst`)
      this.typed.delete(`${personId}/fakeLast`)
      this.edit({})
    })
  }

  /** Says beside the name why there is no other suggestion. The next check removes the message. */
  private explain(personId: string, message: string): void {
    const field = this.find(personId)?.last ? 'fakeLast' : 'fakeFirst'
    const others = this.snapshot.issues.get(personId)?.filter((issue) => issue.message !== message) ?? []
    const issues = new Map(this.snapshot.issues).set(personId, [...others, { personId, field, level: 'warning', message }])
    this.update({ issues })
  }

  private async suggestFor(personId: string, adjust: (person: Person) => Person): Promise<void> {
    const before = this.find(personId)
    if (!before) return
    await this.consult(async (persons) => {
      const answer = await this.api.suggest({ persons, personId })
      return { ...answer, persons: answer.persons.map(adjust) }
    })
    this.update({ sharedChange: this.sharedChangeSince(before) })
  }

  /** Resolves with the id of the new person, or null if the engine added nobody. */
  async add(first: string, last: string, gender: Gender): Promise<string | null> {
    await this.queue
    const known = new Set(this.snapshot.persons.map((person) => person.id))
    try {
      await this.consult((persons) => this.api.addPerson({ persons, first, last, gender }))
    } catch (error) {
      // If a new scan is needed, the check says so above the list, with a button.
      this.touch()
      throw error
    }
    this.edit({})
    return this.snapshot.persons.find((person) => !known.has(person.id))?.id ?? null
  }

  setVariantEnabled(personId: string, variant: Variant, enabled: boolean): void {
    this.changeVariants(personId, (variants) => variants.map((other) => (
      other.text === variant.text && other.part === variant.part ? { ...other, enabled } : other
    )))
  }

  addVariant(personId: string, text: string, part: string): void {
    const known = this.find(personId)?.variants.find((variant) => variant.text === text)
    if (known) return this.setVariantEnabled(personId, known, true)
    this.changeVariants(personId, (variants) => [
      ...variants,
      { text, part, count: 0, enabled: true, manual: true },
    ])
  }

  removeVariant(personId: string, variant: Variant): void {
    this.changeVariants(personId, (variants) => variants.filter((other) => other !== variant))
  }

  remove(personId: string): RemovedPerson | null {
    const index = this.snapshot.persons.findIndex((person) => person.id === personId)
    const person = this.snapshot.persons[index]
    if (!person) return null
    this.edit({ persons: this.snapshot.persons.toSpliced(index, 1) })
    this.touch()
    return { person, index }
  }

  putBack({ person, index }: RemovedPerson): void {
    this.update({ persons: this.snapshot.persons.toSpliced(index, 0, person) })
    this.touch()
  }

  /** The documents were written with this list, so its names are saved. */
  markUsed(): void {
    this.update({ unused: false })
  }

  /** Asks the engine again, e.g. because the permanent list has changed. */
  touch(): void {
    if (this.disposed) return
    this.revision++
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.check(), CHECK_DELAY_MS)
  }

  /** Waits until everything is checked. False if the engine could not check the list. */
  async settle(): Promise<boolean> {
    await this.queue
    while (this.checkedRevision !== this.revision) {
      if (!(await this.check())) return false
      await this.queue
    }
    return true
  }

  /** After a new scan the engine must not hear about the old list any more. */
  dispose(): void {
    this.disposed = true
    clearTimeout(this.timer)
    this.listeners.clear()
  }

  /** False if the engine failed. */
  private check(): Promise<boolean> {
    clearTimeout(this.timer)
    // One question at a time: overlapping answers would outdate each other for ever.
    this.checking ??= this.askReview().finally(() => { this.checking = null })
    return this.checking
  }

  private async askReview(): Promise<boolean> {
    try {
      await this.consult((persons) => this.api.review(persons))
      return true
    } catch (error) {
      this.update({ failure: readableError(error) })
      return false
    }
  }

  /** Asks the engine about the current list and brings the answer into the list on screen. */
  private async consult(question: (persons: Person[]) => Promise<ReviewResult>): Promise<void> {
    const number = ++this.lastQuestion
    const { revision } = this
    const base = this.snapshot.persons
    const answer = await question([...base])
    if (number < this.lastAnswer) return
    this.lastAnswer = number

    const isCurrent = revision === this.revision && base === this.snapshot.persons
    this.update({ persons: mergeAnswer(base, answer.persons, this.snapshot.persons), failure: null })
    if (!isCurrent) return this.touch()
    this.checkedRevision = revision
    this.update({
      checked: true,
      issues: Map.groupBy(answer.issues, (issue) => issue.personId),
      errorCount: answer.issues.filter((issue) => issue.level === 'error').length,
    })
  }

  private enqueue(task: () => Promise<void>): void {
    this.queue = this.queue.then(task).catch((error: unknown) => {
      this.update({ failure: readableError(error) })
    })
  }

  private sharedChangeSince(before: Person): SharedChange | null {
    const after = this.find(before.id)
    if (!after) return null
    const relatives = namesakesOf(this.snapshot.persons, after, 'last').length
    if (relatives > 0 && before.fakeLast !== after.fakeLast) {
      return { personId: after.id, part: 'last', namesakes: relatives }
    }
    const namesakes = namesakesOf(this.snapshot.persons, after, 'first').length
    if (namesakes > 0 && before.fakeFirst !== after.fakeFirst) {
      return { personId: after.id, part: 'first', namesakes }
    }
    return null
  }

  private find(personId: string): Person | undefined {
    return this.snapshot.persons.find((person) => person.id === personId)
  }

  private changeVariants(personId: string, transform: (variants: Variant[]) => Variant[]): void {
    this.change((person) => (
      person.id === personId ? { ...person, variants: transform(person.variants) } : person
    ))
  }

  private change(transform: (person: Person) => Person, sharedChange: SharedChange | null = null): void {
    this.edit({ persons: this.snapshot.persons.map(transform), sharedChange })
    this.touch()
  }

  private edit(changes: Partial<ReviewSnapshot>): void {
    this.update({ ...changes, edited: true, unused: true })
  }

  private update(changes: Partial<ReviewSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...changes }
    for (const listener of this.listeners) listener()
  }
}
