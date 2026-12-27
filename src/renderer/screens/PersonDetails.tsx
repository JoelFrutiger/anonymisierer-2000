import { useState } from 'react'
import type { Person, Variant } from '../../core/types'
import { Checkbox, IconButton, Select } from '../components/controls'
import { likelyPart, namePartsOf } from '../lib/persons'
import type { ReviewSession } from '../lib/review-session'
import { fileNameOf, formatNumber } from '../lib/text'

const OCCURRENCES_AT_FIRST = 6

interface PersonDetailsProps {
  person: Person
  session: ReviewSession
  onNeverAnonymize(): void
  onRemove(): void
}

export function PersonDetails({ person, session, onNeverAnonymize, onRemove }: PersonDetailsProps) {
  return (
    <div role="row" className="person-details">
      <div role="cell">
        {person.reasons.length > 0 && (
          <p className="reasons">{!person.manual && 'Erkannt an: '}{person.reasons.join(', ')}</p>
        )}
        <Occurrences person={person} />
        <Spellings person={person} session={session} />
        <div className="detail-actions">
          <button type="button" className="button" onClick={onNeverAnonymize}>Nie anonymisieren</button>
          <button type="button" className="button" onClick={onRemove}>Aus der Liste entfernen</button>
        </div>
      </div>
    </div>
  )
}

function Occurrences({ person }: { person: Person }) {
  const [showAll, setShowAll] = useState(false)
  const shown = showAll ? person.occurrences : person.occurrences.slice(0, OCCURRENCES_AT_FIRST)
  const hidden = person.occurrences.length - shown.length
  return (
    <section>
      <h3>
        Fundstellen
        {shown.length > 0 && shown.length < person.count && (
          <span> {formatNumber(shown.length)} von {formatNumber(person.count)}</span>
        )}
      </h3>
      {shown.length === 0 && <p className="quiet">Dieser Name kommt in den Dokumenten nicht vor.</p>}
      <ul className="occurrences">
        {shown.map((occurrence, index) => (
          <li key={index}>
            {/* A plain space at the end would jump to the other side of the reversed line. */}
            <span className="before"><span>{occurrence.before.replace(/ $/, '\u00A0')}</span></span>
            <mark className="real-name">{occurrence.match}</mark>
            <span className="after">{occurrence.after}</span>
            <span className="source" title={occurrence.file}>{fileNameOf(occurrence.file)}</span>
          </li>
        ))}
      </ul>
      {hidden > 0 && (
        <button type="button" className="link" onClick={() => setShowAll(true)}>
          {formatNumber(hidden)} weitere anzeigen
        </button>
      )}
    </section>
  )
}

function Spellings({ person, session }: { person: Person; session: ReviewSession }) {
  return (
    <section>
      <h3>Weitere Schreibweisen</h3>
      {person.variants.length > 0 && (
        <ul className="spellings">
          {person.variants.map((variant) => (
            <Spelling key={`${variant.part}/${variant.text}`} personId={person.id} variant={variant} session={session} />
          ))}
        </ul>
      )}
      <AddSpelling person={person} session={session} />
    </section>
  )
}

function Spelling({ personId, variant, session }: { personId: string; variant: Variant; session: ReviewSession }) {
  return (
    <li>
      <label>
        <Checkbox
          checked={variant.enabled}
          onChange={(enabled) => session.setVariantEnabled(personId, variant, enabled)}
        />
        <span>
          <span className="real-name">{variant.text}</span> für{' '}
          <span className="real-name">{variant.part}</span>, {formatNumber(variant.count)}×
        </span>
      </label>
      {variant.manual && (
        <IconButton
          icon="close"
          label={`Schreibweise ${variant.text} entfernen`}
          onClick={() => session.removeVariant(personId, variant)}
        />
      )}
    </li>
  )
}

function AddSpelling({ person, session }: { person: Person; session: ReviewSession }) {
  const [text, setText] = useState('')
  const [chosenPart, setChosenPart] = useState<string | null>(null)
  const parts = namePartsOf(person)
  const part = chosenPart ?? likelyPart(person, text)

  function add() {
    session.addVariant(person.id, text.trim(), part)
    setText('')
    setChosenPart(null)
  }

  return (
    <form
      className="add-spelling"
      onSubmit={(event) => {
        event.preventDefault()
        add()
      }}
    >
      <input
        className="text-field real-name"
        placeholder="Weitere Schreibweise"
        aria-label="Weitere Schreibweise"
        autoComplete="off"
        spellCheck={false}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      {parts.length > 1 && (
        <Select value={part} onChange={setChosenPart} label="Steht für">
          {parts.map((name) => <option key={name} value={name}>für {name}</option>)}
        </Select>
      )}
      <button type="submit" className="button" disabled={!text.trim()}>Hinzufügen</button>
    </form>
  )
}
