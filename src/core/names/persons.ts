/** Turns many mentions ("Frau Müller", "Anna", "Mueller Anna") into a list of persons. */
import type { Confidence, Gender } from '../types'
import type { Mention } from './detect'
import type { Gazetteer } from './gazetteer'
import { isMisspelling } from './spellings'
import { editDistance, fold, isInitial, mapNameParts, nameParts, properCase, toAscii, type NameField } from './words'

export interface PersonDraft {
  first: string
  last: string
  gender: Gender
  confidence: Confidence
  reasons: string[]
  /** Misspelt names that were recognised as this person. */
  spellings: { text: string; part: string }[]
}

/** Every person is compared with every other one, so the keys are worked out only once. */
const keyCache = { first: new Map<string, string[]>(), last: new Map<string, string[]>() }
function keysOf(name: string, field: NameField): string[] {
  let keys = keyCache[field].get(name)
  if (!keys) {
    if (keyCache[field].size > 20_000) keyCache[field].clear()
    keys = name === '' ? [] : nameParts(name, field).map(fold)
    keyCache[field].set(name, keys)
  }
  return keys
}

class Group {
  readonly votes = { m: 0, f: 0 }
  readonly reasons = new Map<string, number>()
  readonly spellings: { text: string; part: string }[] = []
  weight = 0
  mentions = 0

  constructor(public first: string, public last: string) {}

  get firstKeys(): string[] { return keysOf(this.first, 'first') }
  get lastKeys(): string[] { return keysOf(this.last, 'last') }

  get gender(): Gender {
    return this.votes.m === this.votes.f ? 'u' : this.votes.m > this.votes.f ? 'm' : 'f'
  }

  get hasInitialOnly(): boolean {
    return this.first !== '' && nameParts(this.first, 'first').every((part) => part.length === 1)
  }

  add(mention: Mention): void {
    this.mentions++
    this.weight = Math.max(this.weight, mention.weight)
    this.reasons.set(mention.reason, (this.reasons.get(mention.reason) ?? 0) + 1)
    if (mention.gender !== 'u') this.votes[mention.gender] += mention.genderWeight
  }

  absorb(other: Group, withGender = true): void {
    this.mentions += other.mentions
    this.weight = Math.max(this.weight, other.weight)
    for (const [reason, count] of other.reasons) this.reasons.set(reason, (this.reasons.get(reason) ?? 0) + count)
    this.spellings.push(...other.spellings)
    if (withGender) {
      this.votes.m += other.votes.m
      this.votes.f += other.votes.f
    }
  }

  contradicts(other: Group): boolean {
    return this.gender !== 'u' && other.gender !== 'u' && this.gender !== other.gender
  }
}

const isSubset = (small: string[], large: string[]) => small.length > 0 && small.every((key) => large.includes(key))
const sameKeys = (a: string[], b: string[]) => a.length === b.length && isSubset(a, b)

export function groupMentions(mentions: readonly Mention[], gazetteer: Gazetteer): PersonDraft[] {
  const groups = collectGroups(mentions, gazetteer)
  const byEvidence = (a: Group, b: Group) => b.mentions - a.mentions || b.weight - a.weight
  const full = groups.filter((group) => group.first && group.last && !group.hasInitialOnly).sort(byEvidence)
  const persons: Group[] = []

  for (const group of full) {
    const same = persons.find((person) => isSamePerson(person, group, gazetteer))
    if (same) same.absorb(group)
    else persons.push(group)
  }

  // "Frau Müller" belongs to Anna Müller, but not to Hans Müller.
  for (const group of groups.filter((candidate) => candidate.last && (!candidate.first || candidate.hasInitialOnly)).sort(byEvidence)) {
    const relatives = persons.filter((person) => isSubset(group.lastKeys, person.lastKeys) && !person.contradicts(group)
      && (!group.first || !person.first || person.firstKeys[0]?.[0] === group.firstKeys[0]?.[0]))
    if (relatives.length > 0) {
      relatives[0]!.absorb(group, relatives.length === 1)
      if (!relatives[0]!.first && group.first) relatives[0]!.first = group.first
      continue
    }
    if (absorbMisspelling(persons, group, 'last', gazetteer)) continue
    persons.push(group)
  }

  for (const group of groups.filter((candidate) => !candidate.last).sort(byEvidence)) {
    const namesakes = persons.filter((person) => isSubset(group.firstKeys, person.firstKeys))
    if (namesakes.length > 0) {
      namesakes[0]!.absorb(group, namesakes.length === 1)
      continue
    }
    // A single name can also be the surname of somebody we know: "Martin".
    const relative = persons.find((person) => isSubset(group.firstKeys, person.lastKeys))
    if (relative) {
      relative.absorb(group, false)
      continue
    }
    if (absorbMisspelling(persons, group, 'first', gazetteer)) continue
    persons.push(group)
  }

  return persons.map((group) => ({
    first: group.first,
    last: group.last,
    gender: group.gender,
    confidence: confidenceOf(group),
    reasons: [...group.reasons].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([reason, count]) => (count > 1 ? `${reason} (${count}×)` : reason)),
    spellings: group.spellings,
  }))
}

function collectGroups(mentions: readonly Mention[], gazetteer: Gazetteer): Group[] {
  const known = { first: new Map<string, number>(), last: new Map<string, number>() }
  for (const mention of mentions) {
    for (const field of ['first', 'last'] as const) {
      if (mention[field]) for (const part of nameParts(mention[field], field)) known[field].set(fold(part), (known[field].get(fold(part)) ?? 0) + 1)
    }
  }
  const groups = new Map<string, Group>()
  for (const mention of mentions) {
    // Only the last word of a name can carry the genitive: "Anna Müllers Mutter".
    const first = tidy(mention.first, 'first', mention.last === '', known.first, gazetteer)
    const last = tidy(mention.last, 'last', true, known.last, gazetteer)
    if (!first && !last) continue
    // "Herr Müller" and "Frau Müller" are two people.
    const salutation = first === '' && mention.genderWeight >= 5 ? `|${mention.gender}` : ''
    const key = `${first ? nameParts(first, 'first').map(fold).join(' ') : ''}|${last ? nameParts(last, 'last').map(fold).join(' ') : ''}${salutation}`
    let group = groups.get(key)
    if (!group) {
      group = new Group(first, last)
      groups.set(key, group)
    }
    // The spelling with accents is the original, "Mueller" the makeshift.
    if (toAscii(first) !== first && toAscii(group.first) === group.first) group.first = first
    if (toAscii(last) !== last && toAscii(group.last) === group.last) group.last = last
    group.add(mention)
  }
  return [...groups.values()]
}

function tidy(name: string, field: NameField, mayBeGenitive: boolean, known: Map<string, number>, gazetteer: Gazetteer): string {
  if (name === '') return ''
  const cased = properCase(name)
  if (!mayBeGenitive) return cased
  const parts = nameParts(cased, field)
  const final = parts.at(-1)!
  const key = fold(final)
  if (key.length < 4 || !key.endsWith('s') || isInitial(final)) return cased
  const stem = key.slice(0, -1)
  const count = (candidate: string) => (field === 'first' ? gazetteer.firstCount(candidate) : gazetteer.lastCount(candidate))
  const isGenitive = count(key) < 20 && (count(stem) > 10 * count(key) + 5 || (known.get(stem) ?? 0) > 0)
  return isGenitive ? mapNameParts(cased, field, (part, index) => (index === parts.length - 1 ? part.slice(0, -1) : part)) : cased
}

function isSamePerson(person: Group, other: Group, gazetteer: Gazetteer): boolean {
  if (person.contradicts(other) && !sameKeys(person.firstKeys, other.firstKeys)) return false
  const firstFits = isSubset(person.firstKeys, other.firstKeys) || isSubset(other.firstKeys, person.firstKeys)
  const lastFits = isSubset(person.lastKeys, other.lastKeys) || isSubset(other.lastKeys, person.lastKeys)
  if (firstFits && lastFits) {
    if (other.firstKeys.length > person.firstKeys.length) person.first = other.first
    if (other.lastKeys.length > person.lastKeys.length) person.last = other.last
    return true
  }
  if (firstFits) return addMisspelling(person, other, 'last', gazetteer)
  if (lastFits) return addMisspelling(person, other, 'first', gazetteer)
  return false
}

/** "Hans Mülller" is Hans Müller with a typing error. */
function addMisspelling(person: Group, other: Group, field: NameField, gazetteer: Gazetteer): boolean {
  const known = field === 'first' ? person.firstKeys : person.lastKeys
  const found = nameParts(other[field], field)
  if (known.length !== found.length) return false
  const differing = found.map((part, index) => ({ part, original: known[index]! })).filter(({ part, original }) => fold(part) !== original)
  // Meier and Meyer are two people. A needless split costs nothing, a wrong merge cannot be undone.
  if (differing.some(({ part }) => gazetteer.lastCount(fold(part)) > 0 || gazetteer.firstCount(fold(part)) > 0)) return false
  if (differing.length !== 1 || !isMisspelling(differing[0]!.original, fold(differing[0]!.part), gazetteer)) return false
  const original = nameParts(person[field], field).find((part) => fold(part) === differing[0]!.original)!
  person.spellings.push({ text: differing[0]!.part, part: original })
  return true
}

function absorbMisspelling(persons: Group[], group: Group, field: NameField, gazetteer: Gazetteer): boolean {
  const parts = nameParts(group[field], field)
  if (parts.length !== 1) return false
  const key = fold(parts[0]!)
  // On its own a real name is more likely another person than a typing error.
  if (gazetteer.firstCount(key) >= 20 || gazetteer.lastCount(key) >= 20 || gazetteer.isPlaceOrMonth(key)) return false
  let closest: { person: Group; original: string; distance: number } | null = null
  for (const person of persons) {
    if (!person[field] || person.contradicts(group)) continue
    for (const original of nameParts(person[field], field)) {
      const distance = editDistance(fold(original), key, 2)
      if (isMisspelling(fold(original), key, gazetteer) && (!closest || distance < closest.distance)) closest = { person, original, distance }
    }
  }
  if (!closest) return false
  closest.person.spellings.push({ text: parts[0]!, part: closest.original })
  closest.person.absorb(group)
  return true
}

function confidenceOf(group: Group): Confidence {
  const weight = group.weight + (group.mentions >= 3 && group.weight >= 1 ? 0.5 : 0)
  return weight >= 2.4 ? 'high' : weight >= 1.2 ? 'medium' : 'low'
}
