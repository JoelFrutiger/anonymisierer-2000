import type { ReactNode } from 'react'
import { Icon } from './Icon'

interface DropAreaProps {
  title: string
  hint: ReactNode
  onChooseFiles(): void
  disabled?: boolean
}

export function DropArea({ title, hint, onChooseFiles, disabled }: DropAreaProps) {
  return (
    <div className="drop-area">
      <Icon name="documents" size={36} />
      <h2>{title}</h2>
      <button type="button" className="button button-large" onClick={onChooseFiles} disabled={disabled}>
        Dateien auswählen …
      </button>
      <p>{hint}</p>
    </div>
  )
}

export function DropOverlay({ text }: { text: string }) {
  return (
    <div className="drop-overlay">
      <p>{text}</p>
    </div>
  )
}
