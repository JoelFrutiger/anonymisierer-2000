import { useEffect, useEffectEvent, useState } from 'react'
import type { FileOutcome, FileProblem, RestoreResult } from '../../core/types'
import { Notice } from '../components/controls'
import { DropArea, DropOverlay } from '../components/DropArea'
import { FileOutcomes } from '../components/FileOutcomes'
import { ProjectSelect } from '../components/ProjectSelect'
import { NameTable } from '../components/NameTable'
import { ProblemList } from '../components/ProblemList'
import { ProgressPanel } from '../components/ProgressPanel'
import { Screen } from '../components/Screen'
import { useAppState } from '../lib/app-state'
import { withRetried } from '../lib/restore-result'
import { documentCount, documentCountDative, formatNumber, quantity, readableError } from '../lib/text'
import { useFileDrop } from '../lib/use-file-drop'
import type { ScreenContentProps } from './AnonymizeScreen'

export function RestoreScreen({ active, openRequests }: ScreenContentProps) {
  const { running, run, projects, reveal } = useAppState()
  const [chosenProjectId, setProjectId] = useState<string | null>(null)
  /** The project `result` was made with. */
  const [usedProjectId, setUsedProjectId] = useState<string | null>(null)
  const [paths, setPaths] = useState<string[]>([])
  const [rejected, setRejected] = useState<FileProblem[]>([])
  const [result, setResult] = useState<RestoreResult | null>(null)
  const [failure, setFailure] = useState<string | null>(null)

  const projectId = projects.some((project) => project.id === chosenProjectId) ? chosenProjectId : null
  const busy = running !== null
  const written = result?.files.filter((file) => file.output && !file.error) ?? []
  const failed = result?.files.filter((file) => file.error).map((file) => file.source) ?? []
  // What is already restored is left alone if other documents are still waiting for their project.
  const toRetry = !result ? paths : projectId === usedProjectId ? [] : failed.length > 0 ? failed : paths

  function title(): string {
    if (!result) return 'Zurückführen'
    if (written.length === 0) return 'Kein Dokument zurückgeführt'
    if (written.length === result.files.length) return `${documentCount(written.length)} zurückgeführt`
    return `${formatNumber(written.length)} von ${documentCountDative(result.files.length)} zurückgeführt`
  }

  /** False if it failed or was cancelled. */
  async function attempt(task: (signal: AbortSignal) => Promise<RestoreResult | null>): Promise<boolean> {
    setFailure(null)
    try {
      const restored = await run('restore', task)
      if (restored) setResult(restored)
      return restored !== null
    } catch (error) {
      setFailure(readableError(error))
      return false
    }
  }

  /** `earlier`: result of the documents that are not restored again. */
  function restore(documents: string[], withProject: string | null, earlier: RestoreResult | null): Promise<boolean> {
    return attempt(async () => {
      const restored = await window.anonymisierer.restore({ paths: documents, projectId: withProject })
      return earlier ? withRetried(earlier, restored) : restored
    })
  }

  async function restoreAll(documents: string[]) {
    const isDone = await restore(documents, projectId, documents.length < paths.length ? result : null)
    if (isDone) setUsedProjectId(projectId)
  }

  /** Reading a slow folder belongs to the operation, so that nothing else can be dropped meanwhile. */
  async function open(dropped: string[]) {
    if (dropped.length === 0) return
    await attempt(async (signal) => {
      const found = await window.anonymisierer.expand(dropped, 'restore')
      if (signal.aborted) return null
      const documents = found.files.map((file) => file.path)
      setRejected(found.rejected)
      setPaths(documents)
      setResult(null)
      setUsedProjectId(projectId)
      return documents.length > 0 ? window.anonymisierer.restore({ paths: documents, projectId }) : null
    })
  }

  async function chooseFiles() {
    await open(await window.anonymisierer.chooseFiles())
  }

  const dragging = useFileDrop(active && !busy, (dropped) => void open(dropped))
  const answerOpenRequest = useEffectEvent(() => {
    if (active && !busy) void chooseFiles()
  })
  useEffect(() => {
    if (openRequests > 0) answerOpenRequest()
  }, [openRequests])

  function describe(file: FileOutcome) {
    if (file.error) {
      return <RetryForm onRetry={(chosen) => void restore([file.source], chosen, result)} />
    }
    const used = projects.find((project) => project.id === file.projectId)
    return used && <p className="quiet">Projekt «{used.title}»</p>
  }

  return (
    <>
      <Screen
        title={title()}
        focusTitle={result !== null}
        subtitle={written.length > 0
          ? 'Die neuen Dateien enthalten wieder die echten Namen'
          : 'Ersatznamen wieder durch die echten Namen ersetzen'}
        footer={running === 'restore'
          ? <ProgressPanel operation="restore" />
          : (
            <>
              <ProjectSelect value={projectId} onChange={setProjectId} noneLabel="Automatisch erkennen" disabled={busy} />
              <span className="footer-message">
                {busy && 'Zuerst muss das Anonymisieren fertig sein.'}
              </span>
              {toRetry.length > 0 && (
                <button type="button" className="button button-large" onClick={() => void restoreAll(toRetry)} disabled={busy}>
                  {toRetry.length === 1 ? 'Erneut versuchen' : `${documentCount(toRetry.length)} erneut versuchen`}
                </button>
              )}
              {result && (
                <button type="button" className="button button-large" onClick={() => void chooseFiles()} disabled={busy}>
                  Weitere Dokumente …
                </button>
              )}
              {written[0] && (
                <button
                  type="button"
                  className="button button-large button-primary"
                  onClick={() => void reveal(written[0]!.output!)}
                >
                  Im Finder zeigen
                </button>
              )}
            </>
          )}
      >
        {failure && (
          <Notice tone="error"><strong>Das hat nicht geklappt.</strong> {failure}</Notice>
        )}
        {rejected.length > 0 && (
          <Notice tone="error">
            <strong>{documentCount(rejected.length)} nicht übernommen.</strong>
            <ProblemList problems={rejected} />
          </Notice>
        )}
        {!result && (
          <DropArea
            title="Dokumente mit Ersatznamen hierher ziehen"
            hint={
              <>
                Es beginnt sofort. Die App erkennt das Projekt an den Ersatznamen.
                <br />
                Das Ergebnis kommt in den Ordner für zurückgeführte Dateien dieses Projekts.
              </>
            }
            onChooseFiles={() => void chooseFiles()}
            disabled={busy}
          />
        )}
        {result && (
          <div inert={busy}>
            <FileOutcomes files={result.files} failureLabel="Nicht zurückgeführt" renderDetails={describe} />
            {result.restored.length > 0 && <NameTable rows={result.restored} countLabel="Ersetzt" />}
            {result.suspicious.length > 0 && <SuspiciousWords words={result.suspicious} />}
          </div>
        )}
      </Screen>
      {dragging && <DropOverlay text="Loslassen, um die echten Namen einzusetzen" />}
    </>
  )
}

/** The choice belongs to one document: others may be those of another patient. */
function RetryForm({ onRetry }: { onRetry(projectId: string | null): void }) {
  const [projectId, setProjectId] = useState<string | null>(null)
  return (
    <form
      className="retry"
      onSubmit={(event) => {
        event.preventDefault()
        onRetry(projectId)
      }}
    >
      <ProjectSelect value={projectId} onChange={setProjectId} noneLabel="Automatisch erkennen" />
      <button type="submit" className="button">Erneut versuchen</button>
    </form>
  )
}

function SuspiciousWords({ words }: { words: RestoreResult['suspicious'] }) {
  return (
    <section className="suspicious">
      <h2>Bitte im Dokument kontrollieren</h2>
      <p className="quiet">
        {quantity(words.length, 'Wort ähnelt', 'Wörter ähneln')} einem Ersatznamen und{' '}
        {words.length === 1 ? 'wurde' : 'wurden'} nicht verändert, vielleicht ein Tippfehler.
      </p>
      <ul>
        {words.map((word) => (
          <li key={`${word.text}/${word.similarTo}`}>
            <strong>{word.text}</strong> <span className="quiet">{formatNumber(word.count)}×, ähnlich wie</span>{' '}
            <span className="replacement-name">{word.similarTo}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}
