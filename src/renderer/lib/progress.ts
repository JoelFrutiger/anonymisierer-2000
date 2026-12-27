import type { Progress } from '../../core/types'

export type Operation = 'scan' | 'write' | 'restore'

type Phase = Progress['phase']

/**
 * Share of the bar per phase, so that it fills once instead of once per phase.
 * Reading takes seconds, the search for names minutes.
 */
const PHASE_SHARES: Record<Operation, Partial<Record<Phase, [start: number, end: number]>>> = {
  scan: { read: [0, 0.03], analyse: [0.03, 1] },
  write: { write: [0, 1] },
  restore: { write: [0, 1] },
}

export const PHASE_LABELS: Record<Phase, string> = {
  read: 'Dokumente werden gelesen',
  analyse: 'Namen werden gesucht',
  write: 'Kopien werden geschrieben',
}

export function overallFraction(operation: Operation, progress: Progress): number {
  const [start, end] = PHASE_SHARES[operation][progress.phase] ?? [0, 1]
  const inPhase = progress.total > 0 ? Math.min(progress.done / progress.total, 1) : 0
  return start + (end - start) * inPhase
}

/** An estimate needs that much time and that much of the work behind it. */
const MIN_ELAPSED_MS = 10_000
const MIN_SHARE = 0.03
/** Nothing takes that long between two steps: the computer was asleep. */
const MAX_PAUSE_MS = 60_000

/** Estimates from the speed so far how long an operation still takes. */
export class RemainingTime {
  private start: { at: number; fraction: number } | null = null
  private lastAt = 0
  private shown: number | null = null

  constructor(private readonly operation: Operation) {}

  /** Minutes, 0 for less than one, or null if a reliable estimate is not possible yet. */
  update({ phase, done, total }: Progress, now: number): number | null {
    // Reading is over quickly and says nothing about the search that follows.
    if (total === 0 || (this.operation === 'scan' && phase !== 'analyse')) return null
    const fraction = done / total
    if (!this.start || now - this.lastAt > MAX_PAUSE_MS) {
      this.start = { at: now, fraction }
      this.shown = null
    }
    this.lastAt = now

    const elapsed = now - this.start.at
    const share = fraction - this.start.fraction
    if (elapsed < MIN_ELAPSED_MS || share < MIN_SHARE) return null
    const minutes = (elapsed / share) * (1 - fraction) / 60_000
    const step = minutes > 20 ? 5 : 1
    // Near the middle between two steps the text would jump back and forth.
    if (this.shown === null || Math.abs(minutes - this.shown) > 0.75 * step) this.shown = Math.round(minutes / step) * step
    return this.shown
  }
}

export function remainingTimeText(minutes: number): string {
  if (minutes === 0) return 'noch weniger als eine Minute'
  return minutes === 1 ? 'noch etwa eine Minute' : `noch etwa ${minutes} Minuten`
}
