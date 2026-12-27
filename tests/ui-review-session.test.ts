import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Person } from '../src/core/types'
import type { Api, PersonIssue, ReviewResult } from '../src/shared/api'
import { SCAN_NEEDED } from '../src/shared/errors'
import { ReviewSession } from '../src/renderer/lib/review-session'

type ReviewApi = Pick<Api, 'review' | 'suggest' | 'addPerson'>

function person(id: string, first: string, last: string, changes: Partial<Person> = {}): Person {
  return {
    id, first, last, gender: 'f', fakeFirst: `Neu${first}`, fakeLast: last && `Neu${last}`,
    enabled: true, confidence: 'high', reasons: [], count: 1, variants: [], occurrences: [], ...changes,
  }
}

const unchanged = (persons: Person[]): ReviewResult => ({ persons, issues: [] })

function fakeApi(overrides: Partial<ReviewApi> = {}) {
  return {
    review: vi.fn(async (persons: Person[]) => unchanged(structuredClone(persons))),
    suggest: vi.fn<Api['suggest']>(async ({ persons, personId }) => {
      const target = persons.find((other) => other.id === personId)!
      return unchanged(persons.map((other) => ({
        ...other,
        fakeFirst: other.id === personId ? 'Vorschlag' : other.fakeFirst,
        fakeLast: other.last === target.last ? 'Vorschlagmann' : other.fakeLast,
      })))
    }),
    addPerson: vi.fn<Api['addPerson']>(async ({ persons, first, last, gender }) => (
      unchanged([person('added', first, last, { gender, manual: true }), ...persons])
    )),
    ...overrides,
  }
}

function open(api: ReviewApi, persons: Person[]) {
  const session = new ReviewSession(api, persons)
  return {
    session,
    get: (id: string) => session.getSnapshot().persons.find((other) => other.id === id)!,
  }
}

const family = () => [person('anna', 'Anna', 'Keller'), person('beat', 'Beat', 'Keller', { gender: 'm' }), person('reto', 'Reto', 'Zbinden', { gender: 'm' })]

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('order', () => {
  it('puts families together and inserts an added person at its place', async () => {
    const { session } = open(fakeApi(), [person('z', 'Zoe', 'Zbinden'), person('b', 'Beat', 'Keller'), person('a', 'Anna', 'Keller')])
    expect(session.getSnapshot().persons.map(({ id }) => id)).toEqual(['a', 'b', 'z'])
    expect(await session.add('Lena', 'Meier', 'f')).toBe('added')
    expect(session.getSnapshot().persons.map(({ id }) => id)).toEqual(['a', 'b', 'added', 'z'])
  })
})

describe('edits', () => {
  it('shows an edit at once and asks the engine once after a pause', async () => {
    const api = fakeApi()
    const { session, get } = open(api, family())
    session.editName('reto', 'fakeFirst', 'U')
    session.editName('reto', 'fakeFirst', 'Ur')
    session.editName('reto', 'fakeFirst', 'Urs')
    expect(get('reto').fakeFirst).toBe('Urs')
    expect(api.review).not.toHaveBeenCalled()
    await vi.runAllTimersAsync()
    expect(api.review).toHaveBeenCalledTimes(1)
  })

  it('changes a shared replacement surname for all relatives and says for how many', () => {
    const { session, get } = open(fakeApi(), family())
    session.editName('beat', 'fakeLast', 'Zimmerli')
    expect(get('anna').fakeLast).toBe('Zimmerli')
    expect(get('reto').fakeLast).toBe('NeuZbinden')
    expect(session.getSnapshot().sharedChange).toEqual({ personId: 'beat', part: 'last', namesakes: 1 })
    session.editName('reto', 'fakeLast', 'Graf')
    expect(session.getSnapshot().sharedChange).toBeNull()
  })

  it('keeps the identity of persons the engine did not change', async () => {
    const { session, get } = open(fakeApi(), family())
    const before = get('reto')
    session.editName('anna', 'first', 'Anne')
    await vi.runAllTimersAsync()
    expect(get('reto')).toBe(before)
  })

  it('counts blocking errors only', async () => {
    const issues: PersonIssue[] = [
      { personId: 'anna', field: 'fakeLast', level: 'error', message: 'Fehler' },
      { personId: 'reto', field: 'fakeFirst', level: 'warning', message: 'Warnung' },
    ]
    const { session } = open(fakeApi({ review: async (persons) => ({ persons, issues }) }), family())
    session.touch()
    expect(await session.settle()).toBe(true)
    expect(session.getSnapshot().errorCount).toBe(1)
    expect(session.getSnapshot().issues.get('reto')).toHaveLength(1)
  })

  it('knows whether the list was checked and whether documents were written with it', async () => {
    const { session } = open(fakeApi(), family())
    const state = () => {
      const { checked, edited, unused } = session.getSnapshot()
      return { checked, edited, unused }
    }
    expect(state()).toEqual({ checked: false, edited: false, unused: true })
    await session.settle()
    session.markUsed()
    expect(state()).toEqual({ checked: true, edited: false, unused: false })
    // The permanent list may lead to a new check, which is no edit.
    session.touch()
    await vi.runAllTimersAsync()
    expect(state().unused).toBe(false)
    session.setEnabled(['anna'], false)
    expect(state()).toEqual({ checked: true, edited: true, unused: true })
    expect(open(fakeApi(), []).session.getSnapshot().unused).toBe(false)
  })

  it('reports that the engine failed and recovers', async () => {
    const review = vi.fn<Api['review']>().mockRejectedValueOnce(new Error('Nochmals scannen.')).mockImplementation(async (persons) => unchanged(persons))
    const { session } = open(fakeApi({ review }), family())
    session.touch()
    expect(await session.settle()).toBe(false)
    expect(session.getSnapshot().failure).toBe('Nochmals scannen.')
    expect(await session.settle()).toBe(true)
    expect(session.getSnapshot().failure).toBeNull()
  })
})

describe('answers that arrive late', () => {
  /** Answers are released by hand, in any order. */
  function heldReview() {
    const pending: ((change: (persons: Person[]) => ReviewResult) => void)[] = []
    const review = vi.fn((persons: Person[]) => new Promise<ReviewResult>((resolve) => {
      pending.push((change) => resolve(change(structuredClone(persons))))
    }))
    return { review, pending }
  }

  it('never overwrite what was typed since, but bring in everything else', async () => {
    const { review, pending } = heldReview()
    const { session, get } = open(fakeApi({ review }), family())
    session.editName('anna', 'fakeFirst', 'Pe')
    await vi.advanceTimersByTimeAsync(400)
    session.editName('anna', 'fakeFirst', 'Petra')
    pending[0]!((persons) => ({
      persons: persons.map((other) => ({ ...other, count: 7 })),
      issues: [{ personId: 'anna', field: 'fakeFirst', level: 'error', message: 'zu kurz' }],
    }))
    await vi.advanceTimersByTimeAsync(0)
    expect(get('anna')).toMatchObject({ fakeFirst: 'Petra', count: 7 })
    expect(session.getSnapshot().errorCount).toBe(0)
    await vi.advanceTimersByTimeAsync(400)
    expect(review).toHaveBeenCalledTimes(2)
    expect(review.mock.calls[1]![0].find(({ id }) => id === 'anna')!.fakeFirst).toBe('Petra')
  })

  it('are dropped if a newer answer is already there', async () => {
    const { review, pending } = heldReview()
    const { session, get } = open(fakeApi({ review }), family())
    session.touch()
    await vi.advanceTimersByTimeAsync(400)
    session.suggest('reto')
    await vi.advanceTimersByTimeAsync(0)
    pending[0]!((persons) => unchanged(persons.map((other) => ({ ...other, fakeFirst: 'Veraltet' }))))
    await vi.advanceTimersByTimeAsync(0)
    expect([get('reto').fakeFirst, get('anna').fakeFirst]).toEqual(['Vorschlag', 'NeuAnna'])
  })

  it('hold back the next question, so that there is never more than one', async () => {
    const { review, pending } = heldReview()
    const { session } = open(fakeApi({ review }), family())
    session.touch()
    await vi.advanceTimersByTimeAsync(400)
    session.editName('reto', 'fakeLast', 'Graf')
    await vi.advanceTimersByTimeAsync(2000)
    expect(review).toHaveBeenCalledTimes(1)
    pending[0]!(unchanged)
    await vi.advanceTimersByTimeAsync(400)
    expect(review).toHaveBeenCalledTimes(2)
    expect(review.mock.calls[1]![0].find(({ id }) => id === 'reto')!.fakeLast).toBe('Graf')
  })

  it('end in peace even if the engine is slower than the user', async () => {
    const review = vi.fn(async (persons: Person[]) => {
      await new Promise((resolve) => setTimeout(resolve, 1000))
      return unchanged(structuredClone(persons))
    })
    const { session, get } = open(fakeApi({ review }), family())
    session.editName('anna', 'fakeLast', 'Graf')
    await vi.advanceTimersByTimeAsync(900)
    session.editName('reto', 'fakeLast', 'Wyss')
    await vi.advanceTimersByTimeAsync(1000)
    const settled = vi.fn()
    void session.settle().then(settled)
    await vi.advanceTimersByTimeAsync(3000)
    expect(settled).toHaveBeenCalledWith(true)
    expect([get('anna').fakeLast, get('reto').fakeLast]).toEqual(['Graf', 'Wyss'])
    const asked = review.mock.calls.length
    expect(asked).toBeLessThanOrEqual(3)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(review).toHaveBeenCalledTimes(asked)
  })

  it('do not bring back a removed person', async () => {
    const { review, pending } = heldReview()
    const { session } = open(fakeApi({ review }), family())
    session.touch()
    await vi.advanceTimersByTimeAsync(400)
    const removed = session.remove('beat')!
    pending[0]!(unchanged)
    await vi.advanceTimersByTimeAsync(0)
    expect(session.getSnapshot().persons.map(({ id }) => id)).toEqual(['anna', 'reto'])
    session.putBack(removed)
    expect(session.getSnapshot().persons.map(({ id }) => id)).toEqual(['anna', 'beat', 'reto'])
  })

  it('settle waits for the newest state', async () => {
    const { review, pending } = heldReview()
    const { session } = open(fakeApi({ review }), family())
    session.touch()
    const settled = vi.fn()
    void session.settle().then(settled)
    await vi.advanceTimersByTimeAsync(0)
    session.editName('reto', 'fakeLast', 'Graf')
    pending[0]!(unchanged)
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).not.toHaveBeenCalled()
    pending[1]!(unchanged)
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toHaveBeenCalledWith(true)
  })
})

describe('gender and suggestions', () => {
  it('asks for a fitting first name, keeps the family name', async () => {
    const { session, get } = open(fakeApi(), family())
    session.setGender('anna', 'm')
    await vi.runAllTimersAsync()
    expect(get('anna')).toMatchObject({ gender: 'm', fakeFirst: 'Vorschlag', fakeLast: 'NeuKeller' })
    expect(get('beat').fakeLast).toBe('NeuKeller')
  })

  it('leaves a typed replacement alone', async () => {
    const api = fakeApi()
    const { session, get } = open(api, family())
    session.editName('anna', 'fakeFirst', 'Petra')
    session.setGender('anna', 'm')
    await vi.runAllTimersAsync()
    expect(api.suggest).not.toHaveBeenCalled()
    expect(get('anna').fakeFirst).toBe('Petra')
  })

  it('does not ask for persons without a first name', async () => {
    const api = fakeApi()
    const { session } = open(api, [person('wyss', '', 'Wyss', { fakeFirst: '' })])
    session.setGender('wyss', 'm')
    await vi.runAllTimersAsync()
    expect(api.suggest).not.toHaveBeenCalled()
  })

  it('another suggestion replaces typed names as well and shows whom it concerns', async () => {
    const { session, get } = open(fakeApi(), family())
    session.editName('anna', 'fakeFirst', 'Petra')
    session.suggest('anna')
    await vi.runAllTimersAsync()
    expect(get('anna')).toMatchObject({ fakeFirst: 'Vorschlag', fakeLast: 'Vorschlagmann' })
    expect(get('beat').fakeLast).toBe('Vorschlagmann')
    expect(session.getSnapshot().sharedChange).toEqual({ personId: 'anna', part: 'last', namesakes: 1 })
  })
})

describe('refused requests', () => {
  it('explains beside the name why there is no other suggestion', async () => {
    const suggest = vi.fn<Api['suggest']>().mockRejectedValue(new Error('Steht bereits fest.'))
    const { session } = open(fakeApi({ suggest }), family())
    session.suggest('anna')
    session.suggest('anna')
    await vi.advanceTimersByTimeAsync(0)
    expect(session.getSnapshot()).toMatchObject({ failure: null, errorCount: 0, edited: false })
    expect(session.getSnapshot().issues.get('anna')).toEqual([
      { personId: 'anna', field: 'fakeLast', level: 'warning', message: 'Steht bereits fest.' },
    ])
  })

  it('says above the list that a new scan is needed', async () => {
    const gone = () => Promise.reject(new Error(SCAN_NEEDED))
    const api = fakeApi({ review: gone, suggest: gone, addPerson: gone })
    const first = open(api, family()).session
    first.suggest('anna')
    await vi.advanceTimersByTimeAsync(0)
    expect(first.getSnapshot().failure).toBe(SCAN_NEEDED)
    const second = open(api, family()).session
    await expect(second.add('Lena', 'Meier', 'f')).rejects.toThrow(SCAN_NEEDED)
    await vi.advanceTimersByTimeAsync(400)
    expect(second.getSnapshot().failure).toBe(SCAN_NEEDED)
  })
})

describe('spellings', () => {
  it('adds, switches and removes them', () => {
    const { session, get } = open(fakeApi(), family())
    session.addVariant('anna', 'Kellr', 'Keller')
    expect(get('anna').variants).toEqual([{ text: 'Kellr', part: 'Keller', count: 0, enabled: true, manual: true }])
    session.setVariantEnabled('anna', get('anna').variants[0]!, false)
    expect(get('anna').variants[0]!.enabled).toBe(false)
    session.addVariant('anna', 'Kellr', 'Keller')
    expect(get('anna').variants).toHaveLength(1)
    expect(get('anna').variants[0]!.enabled).toBe(true)
    session.removeVariant('anna', get('anna').variants[0]!)
    expect(get('anna').variants).toEqual([])
  })
})
