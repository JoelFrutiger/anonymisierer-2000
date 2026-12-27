import {
  useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore,
} from 'react'
import type { ProjectSummary, Person, ScanResult } from '../../core/types'
import { SCAN_NEEDED } from '../../shared/errors'
import { IconButton, Notice } from '../components/controls'
import { Icon } from '../components/Icon'
import { Path } from '../components/FolderFields'
import { ProgressPanel } from '../components/ProgressPanel'
import { Screen } from '../components/Screen'
import { useAppState } from '../lib/app-state'
import { matchesSearch, namesInTitle, realName } from '../lib/persons'
import type { ReviewSession } from '../lib/review-session'
import { documentCountDative, formatNumber, personCount, quantity } from '../lib/text'
import { AddPersonDialog } from './AddPersonDialog'
import { DOUBTFUL_TITLE_ID, PersonTable } from './PersonTable'
import { ScanNotices } from './ScanNotices'
import { UndoBar, type UndoableRemoval } from './UndoBar'

interface ReviewStepProps {
  scan: ScanResult
  session: ReviewSession
  active: boolean
  failure: string | null
  /** null if it was deleted in the meantime. */
  project: ProjectSummary | null
  onBack(): void
  onScanAgain(): void
  onWrite(): void
}

export function ReviewStep(props: ReviewStepProps) {
  const { scan, session, active, failure, project } = props
  const { running, neverList, saveNeverList } = useAppState()
  const review = useSyncExternalStore(session.subscribe, session.getSnapshot)
  const { persons } = review
  const [query, setQuery] = useState('')
  const [adding, setAdding] = useState(false)
  const [removal, setRemoval] = useState<UndoableRemoval | null>(null)
  const [saveFailure, setSaveFailure] = useState<string | null>(null)
  /** Id of a field or heading that gets the focus as soon as it is on screen. */
  const [elementToShow, setElementToShow] = useState<string | null>(null)
  const searchField = useRef<HTMLInputElement>(null)
  const notices = useRef<HTMLDivElement>(null)
  const deferredQuery = useDeferredValue(query)
  const busy = running !== null
  const enabledCount = persons.filter((person) => person.enabled).length
  const namesInFolder = project ? namesInTitle(project.title, persons) : []

  // Edits are left out on purpose: a row must not vanish while its name is being typed.
  const membership = persons.length
  const matching = useMemo(
    () => new Set(
      session.getSnapshot().persons.filter((person) => matchesSearch(person, deferredQuery)).map(({ id }) => id),
    ),
    [session, deferredQuery, membership],
  )
  const visible = persons.filter((person) => matching.has(person.id))

  useEffect(() => {
    if (!active) return
    const find = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key !== 'f') return
      event.preventDefault()
      searchField.current?.focus()
      searchField.current?.select()
    }
    window.addEventListener('keydown', find)
    return () => window.removeEventListener('keydown', find)
  }, [active])

  useEffect(() => {
    const element = elementToShow && document.getElementById(elementToShow)
    if (!element) return
    element.scrollIntoView({ block: 'center' })
    element.focus()
    setElementToShow(null)
  }, [elementToShow, visible])

  // The notices stand above the list, which may be scrolled down.
  useEffect(() => {
    if (failure || review.failure) notices.current?.scrollIntoView()
  }, [failure, review.failure])

  function showElement(id: string) {
    setQuery('')
    setElementToShow(id)
  }

  const setAside = useCallback((person: Person, consequence: string, alsoUndo?: () => void) => {
    const removed = session.remove(person.id)
    if (!removed) return
    setRemoval({
      person,
      consequence,
      undo: () => {
        session.putBack(removed)
        alsoUndo?.()
        setElementToShow(`${person.id}/first`)
      },
    })
  }, [session])

  const removePerson = useCallback((person: Person) => setAside(person, 'ist aus der Liste entfernt.'), [setAside])

  const neverAnonymize = useCallback(async (person: Person) => {
    const name = realName(person)
    try {
      await saveNeverList([...neverList, name])
      setSaveFailure(null)
      // The list may have changed on its own screen since.
      setAside(person, 'wird nie anonymisiert.', async () => {
        const latest = await window.anonymisierer.getNeverList()
        await saveNeverList(latest.filter((other) => other !== name))
      })
    } catch {
      setSaveFailure(`«${name}» konnte nicht in die Liste «Nie anonymisieren» aufgenommen werden.`)
    }
  }, [neverList, saveNeverList, setAside])

  const scanButton = <button type="button" className="button" onClick={props.onScanAgain}>Neu scannen</button>

  return (
    <Screen
      title="Namen prüfen"
      subtitle={`${personCount(persons.length)} in ${documentCountDative(scan.filesRead)}, ${formatNumber(enabledCount)} ausgewählt`}
      focusTitle
      leading={<IconButton icon="chevronLeft" label="Zurück zu den Dokumenten" onClick={props.onBack} disabled={busy} />}
      tools={
        <>
          <label className="search-field">
            <Icon name="search" />
            <input
              ref={searchField}
              type="search"
              placeholder="Suchen"
              aria-label="Namen suchen"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <button type="button" className="button" onClick={() => setAdding(true)} disabled={busy}>Name hinzufügen …</button>
        </>
      }
      footer={running === 'write'
        ? <ProgressPanel operation="write" />
        : <ReviewFooter {...props} onShowElement={showElement} />}
    >
      <div ref={notices} inert={busy}>
        {failure && (
          <Notice tone="error">
            <strong>Die Dokumente wurden nicht anonymisiert.</strong> {failure}
            {failure === SCAN_NEEDED && !review.failure && scanButton}
          </Notice>
        )}
        {saveFailure && <Notice tone="error">{saveFailure}</Notice>}
        {review.failure && (
          <Notice tone="error">
            <strong>Die Liste konnte nicht geprüft werden.</strong> {review.failure}
            {scanButton}
          </Notice>
        )}
        {project && namesInFolder.length > 0 && (
          <Notice icon="warning">
            <strong>Der Ordnername verrät einen echten Namen:</strong>{' '}
            <span className="real-name">{namesInFolder.join(', ')}</span>. Der Ordner der Kopien heisst wie das Projekt
            «{project.title}». Unter «Projekte» können Sie beides umbenennen.
          </Notice>
        )}
        <ScanNotices scan={scan} onScanAgain={props.onScanAgain} />
        {persons.length === 0 && (
          <div className="empty">
            <h2>Keine Namen gefunden</h2>
            <p>Fehlt ein Name, können Sie ihn über «Name hinzufügen» selbst eintragen.</p>
          </div>
        )}
        {persons.length > 0 && visible.length === 0 && (
          <div className="empty">
            <h2>Kein Eintrag für «{deferredQuery.trim()}»</h2>
            <button type="button" className="button" onClick={() => setAdding(true)}>Name hinzufügen …</button>
          </div>
        )}
        {visible.length > 0 && (
          <PersonTable
            persons={visible}
            review={review}
            session={session}
            onNeverAnonymize={neverAnonymize}
            onRemove={removePerson}
          />
        )}
      </div>
      {removal && <UndoBar key={removal.person.id} removal={removal} onClose={() => setRemoval(null)} />}
      {adding && (
        <AddPersonDialog
          session={session}
          suggestedName={visible.length === 0 ? query : ''}
          onClose={(addedId) => {
            setAdding(false)
            if (addedId) showElement(`${addedId}/fakeFirst`)
          }}
        />
      )}
    </Screen>
  )
}

function ReviewFooter(props: ReviewStepProps & { onShowElement(id: string): void }) {
  const { session, project } = props
  const { running } = useAppState()
  const { persons, issues, errorCount, checked } = useSyncExternalStore(session.subscribe, session.getSnapshot)
  const nobodySelected = persons.every((person) => !person.enabled)
  const doubtfulLeft = persons.filter((person) => person.confidence === 'low' && !person.enabled && person.count > 0).length

  function showFirstError() {
    const withError = persons.flatMap((person) => issues.get(person.id) ?? []).find((issue) => issue.level === 'error')
    if (withError) props.onShowElement(`${withError.personId}/${withError.field}`)
  }

  return (
    <>
      <div className="output-settings">
        <span>Projekt:</span>
        <span className="output-value">{project?.title ?? 'Wurde gelöscht'}</span>
        {project?.folders && (
          <>
            <span>Ablage:</span>
            <span className="output-value"><Path base={project.folders.anonymized} /></span>
          </>
        )}
      </div>
      <div className="footer-submit">
        <div className="footer-hints">
          {running === 'restore' && <span className="footer-message">Zuerst muss das Zurückführen fertig sein.</span>}
          {errorCount > 0 && (
            <button type="button" className="link footer-error" onClick={showFirstError}>
              <Icon name="warning" />
              {quantity(errorCount, 'Fehler', 'Fehler')} beheben
            </button>
          )}
          {doubtfulLeft > 0 && (
            <button type="button" className="link" onClick={() => props.onShowElement(DOUBTFUL_TITLE_ID)}>
              {quantity(doubtfulLeft, 'unsicherer Name bleibt', 'unsichere Namen bleiben')} stehen
            </button>
          )}
        </div>
        <button
          type="button"
          className="button button-large button-primary"
          onClick={props.onWrite}
          disabled={running !== null || !checked || errorCount > 0 || nobodySelected}
        >
          Dokumente anonymisieren
        </button>
      </div>
    </>
  )
}
