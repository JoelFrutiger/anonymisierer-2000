import type { ReactNode } from 'react'
import type { FileOutcome } from '../../core/types'
import { useAppState } from '../lib/app-state'
import { fileNameOf, quantity } from '../lib/text'
import { IconButton } from './controls'
import { Icon } from './Icon'

interface FileOutcomesProps {
  files: readonly FileOutcome[]
  /** What an error means for the file, e.g. "Nicht kopiert". */
  failureLabel: string
  /** More about a file, below its name. */
  renderDetails?(file: FileOutcome): ReactNode
}

/** Written files; those with errors come first. */
export function FileOutcomes({ files, failureLabel, renderDetails }: FileOutcomesProps) {
  const sorted = files.toSorted((a, b) => Number(Boolean(b.error)) - Number(Boolean(a.error)))
  return (
    <ul className="outcomes">
      {sorted.map((file) => (
        <Outcome key={file.source} file={file} failureLabel={failureLabel} details={renderDetails?.(file)} />
      ))}
    </ul>
  )
}

interface OutcomeProps {
  file: FileOutcome
  failureLabel: string
  details: ReactNode
}

function Outcome({ file, failureLabel, details }: OutcomeProps) {
  const { reveal } = useAppState()
  const { output, error } = file
  const sourceName = fileNameOf(file.source)
  const name = output ? fileNameOf(output) : sourceName
  return (
    <li className="outcome" data-failed={Boolean(error)}>
      <Icon name={error ? 'warning' : 'check'} />
      <div className="outcome-text">
        <p className="file-name" title={output ?? file.source}>{name}</p>
        {name !== sourceName && <p className="quiet">aus {sourceName}</p>}
        {error && <p className="outcome-error"><strong>{failureLabel}.</strong> {error}</p>}
        {details}
        {file.warnings.map((warning) => <p key={warning} className="quiet">{warning}</p>)}
      </div>
      <span className="outcome-count">
        {!error && quantity(file.replacements, 'Ersetzung', 'Ersetzungen')}
      </span>
      {output
        ? <IconButton icon="folder" label={`${name} im Finder zeigen`} onClick={() => void reveal(output)} />
        : <span />}
    </li>
  )
}
