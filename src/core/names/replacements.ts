import type { Gender, Person } from '../types'
import type { Gazetteer } from './gazetteer'
import { dictionaryForm, fold, isInitial, mapNameParts, nameParts, properCase, type NameField } from './words'

/** Chooses random replacement names that cannot be confused with anything in the documents. */
export class ReplacementPicker {
  private readonly used = new Set<string>()
  /** All real name parts with up to one letter left out. */
  private shortened: Set<string> | null = null

  constructor(
    private readonly gazetteer: Gazetteer,
    /** Words of the documents: a replacement that also occurs there could not be undone. */
    private readonly occursInDocuments: (key: string) => boolean,
    /** Keys of all real name parts. */
    private readonly realParts: ReadonlySet<string>,
    usedKeys: Iterable<string>,
    /** Words of e-mail addresses and links; a replacement inside one of them would be mistaken for a name. */
    private readonly addressWords: readonly string[],
    /** Replacements in other saved mappings: only repeated if nothing else is left. */
    private readonly avoid: ReadonlySet<string>,
    private readonly random: () => number,
  ) {
    for (const key of usedKeys) this.used.add(key)
  }

  /** `avoidInitials`: letters that relatives already have, because "A. Müller" would become ambiguous. */
  pick(field: NameField, gender: Gender, realPart: string, avoidInitials: ReadonlySet<string> = new Set()): string {
    const kind = field === 'last' ? 'last' : gender === 'm' || (gender === 'u' && this.random() < 0.5) ? 'male' : 'female'
    const realKey = fold(realPart)
    // The last round accepts what is merely unpretty, never what is ambiguous.
    for (const [pool, strict] of [[this.gazetteer.pools[kind], true], [this.gazetteer.reserve[kind], true], [this.gazetteer.reserve[kind], false]] as const) {
      const start = Math.floor(this.random() * pool.length)
      for (let i = 0; i < pool.length; i++) {
        const candidate = pool[(start + i) % pool.length]!
        const key = fold(candidate)
        if (this.isUsed(key) || this.isTaken(key) || this.isTaken(`${key}s`)) continue
        if (strict && (key[0] === realKey[0] || avoidInitials.has(key[0]!.toUpperCase()) || this.avoid.has(key) || this.resemblesRealName(key))) continue
        this.used.add(key)
        return candidate
      }
    }
    throw new Error('Es sind keine freien Ersatznamen mehr vorhanden.')
  }

  /** A single letter for an abbreviated first name, different from the letters already used for this surname. */
  pickInitial(taken: ReadonlySet<string>): string {
    const letters = [...'ABCDEFGHJKLMNPRSTUVW'].filter((letter) => !taken.has(letter))
    return `${letters[Math.floor(this.random() * letters.length)] ?? 'X'}.`
  }

  /** "Andreas" is also the genitive of "Andrea". */
  private isUsed(key: string): boolean {
    return this.used.has(key) || this.used.has(`${key}s`) || (key.endsWith('s') && this.used.has(key.slice(0, -1)))
  }

  private isTaken(key: string): boolean {
    return this.realParts.has(key) || this.occursInDocuments(key) || this.addressWords.some((word) => word.includes(key))
  }

  private resemblesRealName(key: string): boolean {
    // Two words that differ in one letter are equal once that letter is left out of both.
    this.shortened ??= new Set([...this.realParts].flatMap(withoutOneLetter))
    if (withoutOneLetter(key).some((shorter) => this.shortened!.has(shorter))) return true
    // "kellerhals@..." would contain a Keller.
    for (const real of this.realParts) if (real.length >= 4 && key.includes(real)) return true
    return false
  }
}

function withoutOneLetter(key: string): string[] {
  return [key, ...Array.from(key, (_, index) => key.slice(0, index) + key.slice(index + 1))]
}

/** The one replacement for each name part. Relatives share a surname, so they share its replacement. */
export class PartTable {
  private readonly replacements = new Map<string, string>()

  /** Mélanie and Melanie are different people and must come back with their own spelling. */
  static key(part: string): string {
    return dictionaryForm(part)
  }

  /**
   * Reads the replacements of a person. Entries that exist already win unless `override` is set.
   * `isFree` tells whether a replacement may be used for a name part.
   */
  learn(
    person: Pick<Person, 'first' | 'last' | 'fakeFirst' | 'fakeLast'>, override = false,
    isFree: (fake: string, part: string) => boolean = () => true,
  ): void {
    for (const field of ['first', 'last'] as const) {
      const parts = nameParts(person[field], field)
      // Typed in lower case, it could not be told from the way it is written in the text.
      const fakes = nameParts(properCase(field === 'first' ? person.fakeFirst : person.fakeLast), field)
      if (parts.length !== fakes.length) continue
      parts.forEach((part, index) => {
        // A single letter cannot be found again when restoring.
        if (isInitial(part) || fakes[index]!.length === 1) return
        const key = PartTable.key(part)
        if ((override || !this.replacements.has(key)) && isFree(fakes[index]!, part)) this.replacements.set(key, fakes[index]!)
      })
    }
  }

  get(part: string): string | undefined {
    return this.replacements.get(PartTable.key(part))
  }

  set(part: string, fake: string): void {
    this.replacements.set(PartTable.key(part), fake)
  }

  /** Takes over all replacements of another table. */
  override(other: PartTable): void {
    for (const [key, fake] of other.replacements) this.replacements.set(key, fake)
  }

  /** Whether a replacement already stands for another name part that is still in use. */
  isUsedFor(fake: string, exceptPart: string, partsInUse: ReadonlySet<string>): boolean {
    const own = PartTable.key(exceptPart)
    for (const [key, other] of this.replacements) if (other === fake && key !== own && partsInUse.has(key)) return true
    return false
  }

  usedKeys(): string[] {
    return [...this.replacements.values()].map(fold)
  }

  /** Writes the whole replacement for a name field and picks what is missing. */
  compose(name: string, field: NameField, pick: (part: string) => string): string {
    return mapNameParts(name, field, (part) => {
      if (isInitial(part)) return part
      const known = this.get(part)
      if (known) return known
      const fake = pick(part)
      this.set(part, fake)
      return fake
    })
  }
}
