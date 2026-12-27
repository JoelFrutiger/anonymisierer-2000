import { useEffect, useEffectEvent, useRef } from 'react'
import type { Person } from '../../core/types'
import { IconButton } from '../components/controls'
import { realName } from '../lib/persons'

export interface UndoableRemoval {
  person: Person
  consequence: string
  undo(): void
}

const VISIBLE_MS = 10_000

/** Takes the focus, because the row that had it is gone. */
export function UndoBar({ removal, onClose }: { removal: UndoableRemoval; onClose(): void }) {
  const bar = useRef<HTMLDivElement>(null)
  const undoButton = useRef<HTMLButtonElement>(null)

  const closeUnlessInUse = useEffectEvent(() => {
    if (!bar.current?.matches(':hover, :has(:focus-visible)')) onClose()
  })
  useEffect(() => {
    undoButton.current?.focus()
    const timer = setInterval(() => closeUnlessInUse(), VISIBLE_MS)
    return () => clearInterval(timer)
  }, [])

  return (
    <div ref={bar} className="undo-bar" role="status">
      <span className="undo-text">
        <span className="real-name">{realName(removal.person)}</span> {removal.consequence}
      </span>
      <button
        ref={undoButton}
        type="button"
        className="button"
        onClick={() => {
          removal.undo()
          onClose()
        }}
      >
        Rückgängig
      </button>
      <IconButton icon="close" label="Hinweis schliessen" onClick={onClose} />
    </div>
  )
}
