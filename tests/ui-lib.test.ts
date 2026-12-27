import { describe, expect, it } from 'vitest'
import type { FileOutcome, Person } from '../src/core/types'
import { hasSameName, likelyPart, matchesSearch, namesakesOf, namesInTitle, personsLeftIn, splitName } from '../src/renderer/lib/persons'
import { overallFraction, RemainingTime, remainingTimeText } from '../src/renderer/lib/progress'
import { withRetried } from '../src/renderer/lib/restore-result'
import { documentType, fileSize, isCancelled } from '../src/renderer/lib/text'

function person(first: string, last: string, changes: Partial<Person> = {}): Person {
  return {
    id: `${first} ${last}`, first, last, gender: 'u', fakeFirst: 'Petra', fakeLast: 'Hofmann', enabled: true,
    confidence: 'high', reasons: [], count: 1, variants: [], occurrences: [], ...changes,
  }
}

describe('names', () => {
  it('finds a person by any name or spelling, without accents', () => {
    const muller = person('João', 'Müller', { variants: [{ text: 'Mülller', part: 'Müller', count: 1, enabled: true }] })
    for (const query of ['muller', 'joao mü', 'hofm petra', 'Mülller', '  ']) expect(matchesSearch(muller, query)).toBe(true)
    expect(matchesSearch(muller, 'müller weber')).toBe(false)
  })

  it('knows namesakes', () => {
    const anna = person('Anna', 'Keller')
    const persons = [
      anna, person('Beat', 'KELLER'), person('Anna', 'von Gunten'), person('Luca', ''), person('Urs', 'Keller-von Arx'),
    ]
    expect(namesakesOf(persons, anna, 'last')).toEqual([persons[1], persons[4]])
    expect(namesakesOf(persons, anna, 'first')).toEqual([persons[2]])
    expect(namesakesOf(persons, persons[2]!, 'last')).toEqual([])
    expect(namesakesOf(persons, persons[3]!, 'last')).toEqual([])
    expect([hasSameName(anna, persons[1]!, 'last'), hasSameName(anna, persons[4]!, 'last')]).toEqual([true, false])
  })

  it('guesses which name a misspelling stands for', () => {
    const hans = person('Hans-Peter', 'Müller')
    expect(likelyPart(hans, 'Mülller')).toBe('Müller')
    expect(likelyPart(hans, 'Petr')).toBe('Peter')
    expect(likelyPart(person('', 'Wyss'), 'Weiss')).toBe('Wyss')
  })

  it('knows whose name is still in the copies', () => {
    const inFile = (file: string) => ({ file, before: '', match: '', after: '' })
    const persons = [
      person('', 'Sommer', { enabled: false, count: 2, occurrences: [inFile('a.txt'), inFile('b.txt')] }),
      person('', 'Rosa', { enabled: false, count: 1, occurrences: [inFile('b.txt')] }),
      person('', 'Wolf', { enabled: false, count: 30, occurrences: [inFile('b.txt')] }),
      person('', 'Iris', { enabled: false, count: 0 }),
      person('', 'Keller', { count: 1, occurrences: [inFile('a.txt')] }),
    ]
    expect(personsLeftIn(new Set(['a.txt']), persons).map(({ last }) => last)).toEqual(['Sommer', 'Wolf'])
  })

  it('notices a real name in the title of a project', () => {
    const persons = [person('Anna', 'von Keller'), person('Beat', 'Wyss', { enabled: false }), person('H.', 'Le')]
    expect(namesInTitle('Kellers Unterlagen von Anna, Wyss und H.', persons)).toEqual(['Kellers', 'Anna'])
    expect(namesInTitle('Fall 2026-14', persons)).toEqual([])
  })

  it('splits a typed name', () => {
    expect(splitName('Anna Maria Keller')).toEqual({ first: 'Anna Maria', last: 'Keller' })
    expect(splitName(' Keller ')).toEqual({ first: '', last: 'Keller' })
  })
})

describe('texts', () => {
  it('formats sizes and types', () => {
    expect([fileSize(640), fileSize(84_210), fileSize(1_284_300)]).toEqual(['640 Byte', '84 KB', '1.3 MB'])
    expect([documentType('A.DOCX'), documentType('b.pdf'), documentType('c.log')]).toEqual(['Word', 'PDF', 'Text'])
  })

  it('recognises a cancelled task', () => {
    expect(isCancelled(new Error('Abgebrochen'))).toBe(true)
    expect(isCancelled(new Error('Der Datenträger ist voll.'))).toBe(false)
  })
})

describe('progress', () => {
  it('fills the bar once over all phases', () => {
    expect(overallFraction('scan', { phase: 'read', done: 0, total: 4 })).toBe(0)
    expect(overallFraction('scan', { phase: 'read', done: 4, total: 4 })).toBe(0.03)
    expect(overallFraction('scan', { phase: 'analyse', done: 1, total: 1 })).toBe(1)
    expect(overallFraction('write', { phase: 'write', done: 1, total: 2 })).toBe(0.5)
    expect(overallFraction('write', { phase: 'write', done: 0, total: 0 })).toBe(0)
  })
})

describe('remaining time', () => {
  /** Steps of equal length, as the language model works. */
  function estimates(steps: number, msPerStep: number, upTo = steps) {
    const remaining = new RemainingTime('scan')
    remaining.update({ phase: 'read', done: 0, total: 5 }, 0)
    return Array.from({ length: upTo + 1 }, (_, done) => remaining.update({ phase: 'analyse', done, total: steps }, 1000 + done * msPerStep))
  }

  it('appears after a while and counts down without going back', () => {
    const minutes = estimates(300, 1000)
    expect(minutes.slice(0, 10).every((value) => value === null)).toBe(true)
    expect(minutes[10]).toBe(5)
    const shown = minutes.filter((value) => value !== null)
    expect(shown).toEqual(shown.toSorted((a, b) => b - a))
    expect(new Set(shown)).toEqual(new Set([5, 4, 3, 2, 1, 0]))
  })

  it('needs a share of a long scan and is rounded there', () => {
    const minutes = estimates(2700, 1000, 200)
    expect(minutes[80]).toBeNull()
    expect(minutes[81]).toBe(45)
  })

  it('does not jitter with an uneven speed', () => {
    const remaining = new RemainingTime('write')
    let now = 0
    const minutes = Array.from({ length: 101 }, (_, done) => {
      now += done % 2 === 0 ? 1500 : 2500
      return remaining.update({ phase: 'write', done, total: 200, file: 'a' }, now)
    })
    expect(minutes.filter((value, index) => value !== null && value !== minutes[index - 1])).toEqual([6, 5, 4])
  })

  it('starts again if the computer was asleep', () => {
    const remaining = new RemainingTime('scan')
    const at = (done: number, now: number) => remaining.update({ phase: 'analyse', done, total: 100 }, now)
    at(0, 0)
    expect(at(20, 20_000)).toBe(1)
    expect(at(21, 8 * 3_600_000)).toBeNull()
    expect(at(41, 8 * 3_600_000 + 20_000)).toBe(1)
  })

  it('is written in words', () => {
    expect([0, 1, 3].map(remainingTimeText)).toEqual(['noch weniger als eine Minute', 'noch etwa eine Minute', 'noch etwa 3 Minuten'])
  })
})

describe('restored documents', () => {
  const file = (source: string, output: string | null): FileOutcome => ({ source, output, replacements: 1, warnings: [] })

  it('brings a second attempt into the first result', () => {
    const failed = { ...file('/b.txt', null), error: 'mehrere' }
    const first = {
      files: [file('/a.txt', '/a2.txt'), failed],
      restored: [{ fake: 'Lea Graf', real: 'Anna Müller', count: 2 }],
      suspicious: [],
    }
    const second = {
      files: [file('/b.txt', '/b2.txt')],
      restored: [{ fake: 'Urs Wyss', real: 'Beat Keller', count: 3 }, { fake: 'Lea Graf', real: 'Anna Müller', count: 2 }],
      suspicious: [{ text: 'Grraf', similarTo: 'Graf', count: 1 }],
    }
    expect(withRetried(first, second)).toEqual({
      files: [file('/a.txt', '/a2.txt'), file('/b.txt', '/b2.txt')],
      restored: [{ fake: 'Lea Graf', real: 'Anna Müller', count: 4 }, { fake: 'Urs Wyss', real: 'Beat Keller', count: 3 }],
      suspicious: [{ text: 'Grraf', similarTo: 'Graf', count: 1 }],
    })
  })
})
