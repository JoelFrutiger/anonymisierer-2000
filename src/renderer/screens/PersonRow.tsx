import { memo, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { Person } from '../../core/types'
import type { PersonIssue } from '../../shared/api'
import { Checkbox, GenderControl, IconButton } from '../components/controls'
import { Icon } from '../components/Icon'
import { FIELD_LABELS, realName, type NameField } from '../lib/persons'
import type { ReviewSession, SharedChange } from '../lib/review-session'
import { formatNumber, quantity } from '../lib/text'
import { PersonDetails } from './PersonDetails'

interface PersonRowProps {
  person: Person
  issues: readonly PersonIssue[] | undefined
  /** The last edit of this row also changed other persons. */
  sharedChange: SharedChange | null
  open: boolean
  session: ReviewSession
  onToggle(personId: string): void
  onNeverAnonymize(person: Person): void
  onRemove(person: Person): void
}

/** Memoised: with several hundred rows only the edited one may render again. */
export const PersonRow = memo(function PersonRow(props: PersonRowProps) {
  const { person, issues = [], sharedChange, open, session } = props
  const name = realName(person)
  const field = (key: NameField) => (
    <NameInput
      id={`${person.id}/${key}`}
      side={key === 'first' || key === 'last' ? 'real' : 'replacement'}
      label={`${FIELD_LABELS[key]} für ${name}`}
      value={person[key]}
      issues={issues.filter((issue) => issue.field === key)}
      onChange={(value) => session.editName(person.id, key, value)}
    />
  )
  const messagesFor = (...fields: NameField[]) => issues
    .filter((issue) => fields.includes(issue.field))
    .map((issue) => <IssueMessage key={messageId(issue)} issue={issue} />)
  const realMessages = messagesFor('first', 'last')
  const replacementMessages = messagesFor('fakeFirst', 'fakeLast')

  return (
    <div className="person" data-enabled={person.enabled} data-open={open}>
      <div role="row" className="person-grid person-row">
        <span role="cell">
          <button
            type="button"
            className="disclosure"
            aria-expanded={open}
            aria-label={`Details zu ${name}`}
            title="Details"
            onClick={() => props.onToggle(person.id)}
          >
            <Icon name="chevronRight" size={12} />
          </button>
        </span>
        <span role="cell">
          <Checkbox
            checked={person.enabled}
            onChange={(enabled) => session.setEnabled([person.id], enabled)}
            label={`${name} anonymisieren`}
          />
        </span>
        <span role="cell">{field('first')}</span>
        <span role="cell">{field('last')}</span>
        <span role="cell">
          <GenderControl
            value={person.gender}
            onChange={(gender) => session.setGender(person.id, gender)}
            label={`Geschlecht von ${name}`}
          />
        </span>
        <span role="cell" className="arrow"><Icon name="arrowRight" /></span>
        <span role="cell">{field('fakeFirst')}</span>
        <span role="cell">{field('fakeLast')}</span>
        <span role="cell">
          <IconButton icon="reload" label={`Anderer Vorschlag für ${name}`} onClick={() => session.suggest(person.id)} />
        </span>
        <span role="cell" className="numeric" title={quantity(person.count, 'Fundstelle', 'Fundstellen')}>
          {formatNumber(person.count)}
        </span>
        {realMessages.length > 0 && (
          <div role="cell" className="messages messages-real">{realMessages}</div>
        )}
        {(replacementMessages.length > 0 || sharedChange) && (
          <div role="cell" className="messages messages-replacement">
            {replacementMessages}
            {sharedChange && (
              <p role="status">
                Gilt auch für {quantity(sharedChange.namesakes, 'weitere Person', 'weitere Personen')} mit
                diesem {sharedChange.part === 'last' ? 'Nachnamen' : 'Vornamen'}.
              </p>
            )}
          </div>
        )}
      </div>
      {open && (
        <PersonDetails
          person={person}
          session={session}
          onNeverAnonymize={() => props.onNeverAnonymize(person)}
          onRemove={() => props.onRemove(person)}
        />
      )}
    </div>
  )
})

/** A field can have an error and a warning at the same time. */
const messageId = ({ personId, field, level }: PersonIssue) => `${personId}/${field}/${level}`

function IssueMessage({ issue }: { issue: PersonIssue }) {
  const message = useRef<HTMLParagraphElement>(null)
  const id = messageId(issue)
  useEffect(() => {
    // The message appears below the field, which may be the last visible row.
    if (document.activeElement?.getAttribute('aria-describedby')?.split(' ').includes(id)) {
      message.current?.scrollIntoView({ block: 'nearest' })
    }
  }, [id])
  return (
    <p ref={message} id={id} data-level={issue.level}>
      <Icon name={issue.level === 'error' ? 'warning' : 'info'} size={12} />
      {issue.message}
    </p>
  )
}

interface NameInputProps {
  id: string
  side: 'real' | 'replacement'
  label: string
  value: string
  issues: readonly PersonIssue[]
  onChange(value: string): void
}

function NameInput({ id, side, label, value, issues, onChange }: NameInputProps) {
  // While typing, the field shows exactly what was typed, even if the engine tidies up the name.
  const [draft, setDraft] = useState<{ text: string; original: string } | null>(null)

  function handleKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape' && draft) {
      onChange(draft.original)
      setDraft(null)
    }
    if (event.key === 'Enter') focusSameFieldInNextRow(event.currentTarget, event.shiftKey)
  }

  return (
    <input
      id={id}
      className={`name-input ${side}-name`}
      value={draft?.text ?? value}
      placeholder="–"
      title={value}
      autoComplete="off"
      spellCheck={false}
      aria-label={label}
      aria-invalid={issues.some((issue) => issue.level === 'error')}
      aria-describedby={issues.map(messageId).join(' ') || undefined}
      onChange={(event) => {
        setDraft({ text: event.target.value, original: draft?.original ?? value })
        onChange(event.target.value)
      }}
      onKeyDown={handleKey}
      onBlur={() => setDraft(null)}
    />
  )
}

function focusSameFieldInNextRow(input: HTMLInputElement, upwards: boolean) {
  const field = input.id.slice(input.id.lastIndexOf('/'))
  const column = [...document.querySelectorAll<HTMLInputElement>('.person-table .name-input')]
    .filter((other) => other.id.endsWith(field))
  const next = column[column.indexOf(input) + (upwards ? -1 : 1)]
  next?.focus()
  next?.select()
}
