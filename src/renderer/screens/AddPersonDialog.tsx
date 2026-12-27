import { useState } from 'react'
import type { Gender } from '../../core/types'
import { GenderControl, Notice } from '../components/controls'
import { Dialog } from '../components/Dialog'
import { splitName } from '../lib/persons'
import type { ReviewSession } from '../lib/review-session'
import { readableError } from '../lib/text'

interface AddPersonDialogProps {
  session: ReviewSession
  suggestedName: string
  /** With the id of the new person, or null if the dialog was cancelled. */
  onClose(addedId: string | null): void
}

export function AddPersonDialog({ session, suggestedName, onClose }: AddPersonDialogProps) {
  const [name, setName] = useState(() => splitName(suggestedName))
  const [gender, setGender] = useState<Gender>('u')
  const [failure, setFailure] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const first = name.first.trim()
  const last = name.last.trim()

  async function add() {
    setSaving(true)
    try {
      const addedId = await session.add(first, last, gender)
      if (addedId) onClose(addedId)
      else setFailure('Dieser Name steht bereits in der Liste.')
    } catch (error) {
      setFailure(readableError(error))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      title="Name hinzufügen"
      onClose={() => onClose(null)}
      onSubmit={() => void add()}
      actions={
        <>
          <button type="button" className="button" onClick={() => onClose(null)}>Abbrechen</button>
          <button type="submit" className="button button-primary" disabled={saving || (!first && !last)}>Hinzufügen</button>
        </>
      }
    >
      <p>Alle Dokumente werden nach diesem Namen durchsucht. Vor- oder Nachname allein genügt.</p>
      <div className="form-grid">
        <label htmlFor="new-first">Vorname:</label>
        <input
          id="new-first"
          className="text-field real-name"
          autoFocus
          autoComplete="off"
          spellCheck={false}
          value={name.first}
          onChange={(event) => setName({ ...name, first: event.target.value })}
        />
        <label htmlFor="new-last">Nachname:</label>
        <input
          id="new-last"
          className="text-field real-name"
          autoComplete="off"
          spellCheck={false}
          value={name.last}
          onChange={(event) => setName({ ...name, last: event.target.value })}
        />
        <span>Geschlecht:</span>
        <GenderControl value={gender} onChange={setGender} label="Geschlecht" />
      </div>
      {failure && <Notice tone="error">{failure}</Notice>}
    </Dialog>
  )
}
