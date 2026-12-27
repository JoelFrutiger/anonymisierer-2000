import { fold, isParticle, nameParts, splitWords } from '../../core/names/words'
import type { Person } from '../../core/types'

export type NamePart = 'first' | 'last'
export type NameField = 'first' | 'last' | 'fakeFirst' | 'fakeLast'

export const FIELD_LABELS: Record<NameField, string> = {
  first: 'Vorname',
  last: 'Nachname',
  fakeFirst: 'Ersatz-Vorname',
  fakeLast: 'Ersatz-Nachname',
}

const collator = new Intl.Collator('de-CH', { sensitivity: 'base', numeric: true })

export const compareNames = (a: string, b: string) => collator.compare(a, b)

export function realName(person: Pick<Person, 'first' | 'last'>): string {
  return [person.first, person.last].filter(Boolean).join(' ')
}

export function replacementName(person: Pick<Person, 'fakeFirst' | 'fakeLast'>): string {
  return [person.fakeFirst, person.fakeLast].filter(Boolean).join(' ')
}

/** Who was found but not ticked and therefore still stands in the copies. `copied`: relative paths. */
export function personsLeftIn(copied: ReadonlySet<string>, persons: readonly Person[]): Person[] {
  // Only the first occurrences are listed; of the others nobody knows the file.
  const isInCopy = ({ occurrences, count }: Person) => (
    count > occurrences.length || occurrences.some(({ file }) => copied.has(file))
  )
  return persons.filter((person) => !person.enabled && person.count > 0 && isInCopy(person))
}

/** Names of ticked persons that also stand in a title, as they are written there. */
export function namesInTitle(title: string, persons: readonly Person[]): string[] {
  const names = persons.filter((person) => person.enabled)
    .flatMap(({ first, last }) => [...nameParts(first, 'first'), ...nameParts(last, 'last')])
  const keys = new Set(names.filter((name) => name.length > 2).map(fold))
  const found = splitWords(title).filter(({ key }) => !isParticle(key) && (keys.has(key) || (key.endsWith('s') && keys.has(key.slice(0, -1)))))
  return [...new Set(found.map(({ text }) => text))]
}

/** By surname, so that families stand together. */
export function comparePersons(a: Person, b: Person): number {
  return compareNames(a.last || a.first, b.last || b.first) || compareNames(a.first, b.first)
}

/** Typed names with two or more words: the last word is the surname. */
export function splitName(text: string): { first: string; last: string } {
  const words = text.trim().split(/\s+/)
  return words.length < 2
    ? { first: '', last: words[0] ?? '' }
    : { first: words.slice(0, -1).join(' '), last: words.at(-1)! }
}

function searchable(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

export function matchesSearch(person: Person, query: string): boolean {
  const words = searchable(query).split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  const spellings = person.variants.map((variant) => variant.text)
  const text = searchable([realName(person), replacementName(person), ...spellings].join(' '))
  return words.every((word) => text.includes(word))
}

/**
 * Other persons who share a first name or surname, even as a part of a double
 * name. A real name has one replacement, so a change for one changes them all.
 */
export function namesakesOf(persons: readonly Person[], person: Person, part: NamePart): Person[] {
  const keysOf = (other: Person) => nameParts(other[part], part).map(fold)
  const keys = new Set(keysOf(person))
  return persons.filter((other) => other.id !== person.id && keysOf(other).some((key) => keys.has(key)))
}

export function hasSameName(a: Person, b: Person, part: NamePart): boolean {
  return fold(a[part].trim()) === fold(b[part].trim())
}

/** The single names a further spelling can stand for: Hans, Peter and Müller for «Hans-Peter Müller». */
export function namePartsOf(person: Person): string[] {
  return [...nameParts(person.first, 'first'), ...nameParts(person.last, 'last')]
}

export function likelyPart(person: Person, spelling: string): string {
  const [first = '', ...others] = namePartsOf(person)
  return others.reduce(
    (best, part) => (editDistance(spelling, part) < editDistance(spelling, best) ? part : best),
    first,
  )
}

function editDistance(a: string, b: string): number {
  const left = searchable(a)
  const right = searchable(b)
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index)
  for (let row = 1; row <= left.length; row++) {
    const current = [row]
    for (let column = 1; column <= right.length; column++) {
      const substitution = previous[column - 1]! + (left[row - 1] === right[column - 1] ? 0 : 1)
      current.push(Math.min(substitution, previous[column]! + 1, current[column - 1]! + 1))
    }
    previous = current
  }
  return previous.at(-1)!
}

/**
 * Brings an answer of the engine into the list on screen. `base` is the list
 * the question was asked with; whatever the user changed since then wins over
 * the answer. Unchanged persons keep their identity, so their rows do not
 * render again.
 */
export function mergeAnswer(
  base: readonly Person[],
  answer: readonly Person[],
  current: readonly Person[],
): Person[] {
  const asked = new Map(base.map((person) => [person.id, person]))
  const answered = new Map(answer.map((person) => [person.id, person]))
  const merged = current.flatMap((person) => {
    const before = asked.get(person.id)
    if (!before) return [person]
    const after = answered.get(person.id)
    return after ? [mergePerson(before, after, person)] : []
  })
  const added = answer.filter((person) => !asked.has(person.id))
  return added.reduce(insertByName, merged)
}

function mergePerson(before: Person, after: Person, current: Person): Person {
  const untouched = Object.entries(after).filter(
    ([key]) => current[key as keyof Person] === before[key as keyof Person],
  )
  const merged: Person = { ...current, ...Object.fromEntries(untouched) }
  return JSON.stringify(merged) === JSON.stringify(current) ? current : merged
}

function insertByName(persons: Person[], added: Person): Person[] {
  const next = persons.findIndex((person) => comparePersons(person, added) > 0)
  return next === -1 ? [...persons, added] : persons.toSpliced(next, 0, added)
}
