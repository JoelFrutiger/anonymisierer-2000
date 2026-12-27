import { useCallback, useState } from 'react'
import type { Person } from '../../core/types'
import { Checkbox } from '../components/controls'
import type { ReviewSession, ReviewSnapshot } from '../lib/review-session'
import { PersonRow } from './PersonRow'

export const DOUBTFUL_TITLE_ID = 'doubtful-title'

interface PersonTableProps {
  /** Rows that match the search. */
  persons: readonly Person[]
  review: ReviewSnapshot
  session: ReviewSession
  onNeverAnonymize(person: Person): void
  onRemove(person: Person): void
}

export function PersonTable({ persons, review, session, onNeverAnonymize, onRemove }: PersonTableProps) {
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(new Set())
  const toggle = useCallback((id: string) => {
    setOpenIds((open) => {
      const next = new Set(open)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }, [])

  const certain = persons.filter((person) => person.confidence !== 'low')
  const doubtful = persons.filter((person) => person.confidence === 'low')
  const rowsOf = (section: readonly Person[]) => section.map((person) => (
    <PersonRow
      key={person.id}
      person={person}
      issues={review.issues.get(person.id)}
      sharedChange={review.sharedChange?.personId === person.id ? review.sharedChange : null}
      open={openIds.has(person.id)}
      session={session}
      onToggle={toggle}
      onNeverAnonymize={onNeverAnonymize}
      onRemove={onRemove}
    />
  ))

  return (
    <div role="table" aria-label="Gefundene Personen" className="person-table">
      <div role="rowgroup" className="table-head">
        <div role="row" className="person-grid">
          <span role="columnheader" aria-label="Details" />
          <span role="columnheader">
            <SelectAll persons={certain} session={session} label="Alle sichtbaren Personen anonymisieren" />
          </span>
          <span role="columnheader">Vorname</span>
          <span role="columnheader">Nachname</span>
          <span role="columnheader">Geschlecht</span>
          <span role="columnheader" aria-label="wird ersetzt durch" />
          <span role="columnheader">Ersatz-Vorname</span>
          <span role="columnheader">Ersatz-Nachname</span>
          <span role="columnheader" aria-label="Anderer Vorschlag" />
          <span role="columnheader" className="numeric">Anzahl</span>
        </div>
      </div>
      <div role="rowgroup">{rowsOf(certain)}</div>
      {doubtful.length > 0 && (
        <div role="rowgroup" aria-labelledby={DOUBTFUL_TITLE_ID}>
          <div role="row" className="section-row person-grid">
            <span role="cell" className="section-select">
              <SelectAll persons={doubtful} session={session} label="Alle sichtbaren unsicheren Treffer anonymisieren" />
            </span>
            <div role="cell" className="section-text">
              <h2 id={DOUBTFUL_TITLE_ID} tabIndex={-1}>Bitte prüfen</h2>
              <p>
                Unsichere Treffer, zum Beispiel Wörter, die auch Namen sein können.
                Sie werden nur ersetzt, wenn Sie sie auswählen.
              </p>
            </div>
          </div>
          {rowsOf(doubtful)}
        </div>
      )}
    </div>
  )
}

function SelectAll({ persons, session, label }: { persons: Person[]; session: ReviewSession; label: string }) {
  const enabledCount = persons.filter((person) => person.enabled).length
  return (
    <Checkbox
      checked={persons.length > 0 && enabledCount === persons.length}
      mixed={enabledCount > 0 && enabledCount < persons.length}
      onChange={(enabled) => session.setEnabled(persons.map((person) => person.id), enabled)}
      label={label}
      disabled={persons.length === 0}
    />
  )
}
