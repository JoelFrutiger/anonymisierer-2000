import { Fragment } from 'react'
import type { AnonymizeResult, Person } from '../../core/types'
import { IconButton, Notice } from '../components/controls'
import { FileOutcomes } from '../components/FileOutcomes'
import { Path } from '../components/FolderFields'
import { Screen } from '../components/Screen'
import { useAppState } from '../lib/app-state'
import { realName } from '../lib/persons'
import { documentCount, documentCountDative, formatNumber, quantity } from '../lib/text'

interface ResultStepProps {
  result: AnonymizeResult
  /** Found in the documents, but not ticked. */
  left: readonly Person[]
  /** Back to the names, e.g. to run again after a correction. */
  onBack(): void
  /** New scan of the documents without a copy. */
  onScanFailed(): void
  onStartOver(): void
}

const NAMES_AT_FIRST = 12

export function ResultStep({ result: { files, project }, left, onBack, onScanFailed, onStartOver }: ResultStepProps) {
  const { reveal, running } = useAppState()
  const written = files.filter((file) => !file.error).length
  const failed = files.length - written
  const outputDir = written > 0 ? project.folders?.anonymized : undefined

  function title(): string {
    if (written === 0) return 'Kein Dokument anonymisiert'
    if (written === files.length) return `${documentCount(written)} anonymisiert`
    return `${formatNumber(written)} von ${documentCountDative(files.length)} anonymisiert`
  }

  return (
    <Screen
      title={title()}
      subtitle={written > 0 && `Projekt «${project.title}»`}
      focusTitle
      leading={<IconButton icon="chevronLeft" label="Zurück zur Namensliste" onClick={onBack} />}
      footer={
        <>
          <span className="footer-path">{outputDir && <Path base={outputDir} />}</span>
          <button type="button" className="button button-large" onClick={onStartOver}>
            Weitere Dokumente anonymisieren
          </button>
          {outputDir && (
            <button type="button" className="button button-large button-primary" onClick={() => void reveal(outputDir)}>
              Im Finder zeigen
            </button>
          )}
        </>
      }
    >
      {failed > 0 && (
        <Notice tone="error">
          <strong>{documentCount(failed)} nicht anonymisiert.</strong> Der Grund steht unten bei der Datei.
          Mit einem neuen Scan können Sie es nochmals versuchen.
          <button type="button" className="button" onClick={onScanFailed} disabled={running !== null}>
            {failed === 1 ? 'Dokument neu scannen' : 'Dokumente neu scannen'}
          </button>
        </Notice>
      )}
      {written > 0 && left.length > 0 && <NamesLeft persons={left} onBack={onBack} />}
      {written > 0 && (
        <Notice>
          <strong>Ersetzt wurden nur {left.length > 0 && 'die ausgewählten '}Namen.</strong> Geburtsdaten, Adressen,
          Telefonnummern und AHV-Nummern stehen unverändert in den Kopien. Bitte prüfen Sie die Kopien, bevor Sie sie
          weitergeben.
        </Notice>
      )}
      <FileOutcomes files={files} failureLabel="Nicht kopiert" />
    </Screen>
  )
}

function NamesLeft({ persons, onBack }: { persons: readonly Person[]; onBack(): void }) {
  const shown = persons.slice(0, NAMES_AT_FIRST)
  const others = persons.length - shown.length
  return (
    <Notice icon="warning">
      <strong>{quantity(persons.length, 'gefundener Name steht', 'gefundene Namen stehen')} noch in den Kopien,</strong>{' '}
      weil {persons.length === 1 ? 'er' : 'sie'} nicht ausgewählt {persons.length === 1 ? 'war' : 'waren'}:{' '}
      {shown.map((person, index) => (
        <Fragment key={person.id}>
          {index > 0 && ', '}
          <span className="real-name">{realName(person)}</span>
        </Fragment>
      ))}
      {others > 0 && ` und ${quantity(others, 'weiterer', 'weitere')}`}.{' '}
      <button type="button" className="link" onClick={onBack}>Zur Namensliste</button>
    </Notice>
  )
}
