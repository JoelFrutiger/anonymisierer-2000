import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { FileOutcome, Project, Person } from '../src/core/types'
import type { PersonIssue } from '../src/shared/api'
import { type AppState, AppStateContext } from '../src/renderer/lib/app-state'
import { ReviewSession } from '../src/renderer/lib/review-session'
import { PersonRow } from '../src/renderer/screens/PersonRow'
import { ResultStep } from '../src/renderer/screens/ResultStep'

const nothing = () => undefined

function person(first: string, last: string): Person {
  return {
    id: `${first}-${last}`, first, last, gender: 'u', fakeFirst: 'Petra', fakeLast: 'Hofmann', enabled: false,
    confidence: 'low', reasons: [], count: 1, variants: [], occurrences: [],
  }
}

/** The HTML and the text a user reads. */
function render(element: ReactElement): { html: string; text: string } {
  const state = { running: null, reveal: async () => undefined } as unknown as AppState
  const html = renderToStaticMarkup(createElement(AppStateContext, { value: state }, element))
  return { html, text: html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ') }
}

describe('result page', () => {
  const written: FileOutcome = { source: '/a.txt', output: '/neu/a.txt', replacements: 2, warnings: [] }
  const failed: FileOutcome = { source: '/b.txt', output: null, replacements: 0, error: 'Das Dokument wurde geändert.', warnings: [] }
  const project: Project = { version: 1, id: 'm', title: 'Titel', createdAt: '', updatedAt: '', persons: [], folders: { anonymized: '/neu', restored: '/alt' }, files: [] }

  const resultPage = (files: FileOutcome[], left: Person[]) =>
    render(createElement(ResultStep, { result: { files, project }, left, onBack: nothing, onScanFailed: nothing, onStartOver: nothing }))

  it('names the persons that were found but not replaced', () => {
    const { html, text } = resultPage([written], [person('', 'Sommer'), person('Nurcan', '')])
    expect(text).toContain('2 gefundene Namen stehen noch in den Kopien, weil sie nicht ausgewählt waren: Sommer, Nurcan.')
    expect(text).toContain('Ersetzt wurden nur die ausgewählten Namen.')
    expect(html).toContain('<span class="real-name">Sommer</span>')
  })

  it('shortens a long list', () => {
    const many = Array.from({ length: 30 }, (_, index) => person('', `Name${index}`))
    expect(resultPage([written], many).text).toContain('Name10, Name11 und 18 weitere.')
  })

  it('says nothing about names if all were replaced or nothing was written', () => {
    expect(resultPage([written], []).text).toContain('Ersetzt wurden nur Namen.')
    expect(resultPage([written], []).text).not.toContain('gefundene')
    expect(resultPage([failed], [person('', 'Sommer')]).text).not.toContain('in den Kopien')
  })

  it('offers a new scan if a document was refused', () => {
    expect(resultPage([written, failed], []).text).toContain('1 Dokument nicht anonymisiert.')
    expect(resultPage([written, failed], []).text).toContain('Dokument neu scannen')
    expect(resultPage([written], []).text).not.toContain('neu scannen')
  })
})

describe('row of a person', () => {
  it('shows an error and a warning of the same field', () => {
    const anna = person('Anna', 'Keller')
    const issues: PersonIssue[] = [
      { personId: anna.id, field: 'fakeLast', level: 'warning', message: 'Steht schon fest.' },
      { personId: anna.id, field: 'fakeLast', level: 'error', message: 'Kommt bereits vor.' },
    ]
    const session = new ReviewSession({} as ConstructorParameters<typeof ReviewSession>[0], [anna])
    const { html, text } = render(createElement(PersonRow, {
      person: anna, issues, sharedChange: null, open: false, session, onToggle: nothing, onNeverAnonymize: nothing, onRemove: nothing,
    }))
    expect(text).toContain('Steht schon fest.')
    expect(text).toContain('Kommt bereits vor.')
    expect(html.match(/aria-invalid="true"/g)).toHaveLength(1)
    const describedBy = /aria-describedby="([^"]+)"/.exec(html)![1]!
    expect(describedBy).toBe(`${anna.id}/fakeLast/warning ${anna.id}/fakeLast/error`)
  })
})
