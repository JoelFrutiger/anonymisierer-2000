import { useEffect, useRef, useState } from 'react'
import type { Progress } from '../../core/types'
import { useAppState } from '../lib/app-state'
import { overallFraction, PHASE_LABELS, RemainingTime, remainingTimeText, type Operation } from '../lib/progress'
import { fileNameOf } from '../lib/text'

/** The button to cancel appears below the pointer, where a double click on the button to start still goes on. */
const DOUBLE_CLICK_MS = 600

export function ProgressPanel({ operation }: { operation: Operation }) {
  const { cancel } = useAppState()
  const [progress, setProgress] = useState<Progress | null>(null)
  const [minutes, setMinutes] = useState<number | null>(null)
  const [cancelling, setCancelling] = useState(false)
  // Whatever order the phases come in, the bar must never run backwards.
  const furthest = useRef(0)
  const shownAt = useRef(0)
  useEffect(() => {
    shownAt.current = performance.now()
    const remaining = new RemainingTime(operation)
    return window.anonymisierer.onProgress((latest) => {
      setProgress(latest)
      setMinutes(remaining.update(latest, performance.now()))
    })
  }, [operation])

  if (progress) furthest.current = Math.max(furthest.current, overallFraction(operation, progress))
  const percent = Math.round(furthest.current * 100)
  const phase = progress ? PHASE_LABELS[progress.phase] : 'Wird vorbereitet'
  // Without a file the steps are parts of a text, and their number tells the user nothing.
  const position = progress?.file && `${Math.min(progress.done + 1, progress.total)} von ${progress.total}`
  const remaining = minutes !== null && remainingTimeText(minutes)

  return (
    <div className="progress-panel">
      <div className="progress-text">
        <span className="progress-phase">{phase}</span>
        {progress?.file && <span className="progress-file">{fileNameOf(progress.file)}</span>}
        <span className="progress-position">{[position, remaining].filter(Boolean).join(', ')}</span>
      </div>
      <div
        className="progress-bar"
        role="progressbar"
        aria-label={phase}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <div style={{ transform: `scaleX(${furthest.current})` }} />
      </div>
      <button
        type="button"
        className="button"
        disabled={cancelling}
        onClick={() => {
          if (performance.now() - shownAt.current < DOUBLE_CLICK_MS) return
          setCancelling(true)
          cancel()
        }}
      >
        {cancelling ? 'Wird abgebrochen …' : 'Abbrechen'}
      </button>
      {/* Announced in steps: every percent would talk without a pause. */}
      <p className="visually-hidden" role="status">{phase}, {Math.floor(percent / 25) * 25} Prozent</p>
    </div>
  )
}
