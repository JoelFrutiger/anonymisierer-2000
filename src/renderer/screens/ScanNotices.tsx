import type { ScanResult } from '../../core/types'
import { Notice } from '../components/controls'
import { Icon } from '../components/Icon'
import { ProblemList } from '../components/ProblemList'
import { documentCount, documentCountDative } from '../lib/text'

interface ScanNoticesProps {
  scan: ScanResult
  onScanAgain(): void
}

/** What the scan could not do, above the list of names. */
export function ScanNotices({ scan, onScanAgain }: ScanNoticesProps) {
  const { problems, warnings, modelUsed } = scan
  return (
    <>
      {problems.length > 0 && (
        <Notice tone="error">
          <strong>{documentCount(problems.length)} {problems.length === 1 ? 'konnte' : 'konnten'} nicht gelesen werden.</strong>{' '}
          Davon entsteht keine anonymisierte Kopie. Sobald das Problem behoben ist, bitte neu scannen.
          <ProblemList problems={problems} />
          <button type="button" className="button" onClick={onScanAgain}>Neu scannen</button>
        </Notice>
      )}
      {!modelUsed && (
        <Notice icon="warning">
          <strong>Das Sprachmodell war nicht verfügbar.</strong> Die Namen wurden nur mit Regeln und Namenslisten gesucht.
          Bitte kontrollieren Sie besonders sorgfältig, ob Namen fehlen.
        </Notice>
      )}
      {warnings.length > 0 && (
        <Notice>
          <details>
            <summary>
              Hinweise zu {documentCountDative(new Set(warnings.map(({ file }) => file)).size)}
              <Icon name="chevronRight" size={12} />
            </summary>
            <ProblemList problems={warnings} />
          </details>
        </Notice>
      )}
    </>
  )
}
