import { useEffect, useEffectEvent, useState, useSyncExternalStore } from 'react'
import type { AnonymizeResult, FileProblem, Person, ProjectSummary, ScanResult, SourceFile } from '../../core/types'
import { ConfirmDialog } from '../components/Dialog'
import { DropOverlay } from '../components/DropArea'
import { useAppState } from '../lib/app-state'
import { personsLeftIn } from '../lib/persons'
import { ReviewSession } from '../lib/review-session'
import { readableError } from '../lib/text'
import { useFileDrop } from '../lib/use-file-drop'
import { DocumentsStep } from './DocumentsStep'
import { NewProjectDialog } from './ProjectDialogs'
import { ResultStep } from './ResultStep'
import { ReviewStep } from './ReviewStep'

export interface ScreenContentProps {
  active: boolean
  /** Changes whenever the user asks for a file dialog through the menu. */
  openRequests: number
  /** Project whose documents are to be added; a new object for every request. */
  requestedProject: { id: string } | null
  onAddDocuments(projectId: string): void
}

/** A finished scan with the input it belongs to. */
interface Review {
  scan: ScanResult
  session: ReviewSession
  files: SourceFile[]
  projectId: string
}

/** What was written, and the names that were found but not ticked at that time. */
interface Written {
  result: AnonymizeResult
  left: Person[]
}

type Step = 'documents' | 'review' | 'result'

const NOTHING_TO_WATCH = () => () => {}

export function AnonymizeScreen({ active, openRequests, requestedProject }: ScreenContentProps) {
  const { running, run, projects, refreshProjects, neverList } = useAppState()
  const [step, setStep] = useState<Step>('documents')
  const [files, setFiles] = useState<SourceFile[]>([])
  const [rejected, setRejected] = useState<FileProblem[]>([])
  const [chosenProjectId, setProjectId] = useState<string | null>(null)
  const [review, setReview] = useState<Review | null>(null)
  const [written, setWritten] = useState<Written | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  /** Asks before the edited list of names is given up. */
  const [confirming, setConfirming] = useState<'scan' | 'clear' | null>(null)
  /** Documents that wait for a new project before they are scanned. */
  const [homeless, setHomeless] = useState<SourceFile[] | null>(null)

  // The chosen project may have been deleted on its own screen in the meantime.
  const project = projects.find((candidate) => candidate.id === chosenProjectId) ?? null
  const projectId = project?.id ?? null
  const reviewIsCurrent = review !== null && review.files === files && review.projectId === projectId

  const reviewIsUnused = useSyncExternalStore(
    review?.session.subscribe ?? NOTHING_TO_WATCH,
    () => review?.session.getSnapshot().unused ?? false,
  )
  useEffect(() => {
    void window.anonymisierer.setUnusedReview(reviewIsUnused)
  }, [reviewIsUnused])

  function startOver() {
    setConfirming(null)
    review?.session.dispose()
    setStep('documents')
    setFiles([])
    setRejected([])
    setProjectId(null)
    setReview(null)
    setWritten(null)
    setFailure(null)
  }

  function clear() {
    if (reviewIsUnused && review?.session.getSnapshot().edited) setConfirming('clear')
    else startOver()
  }

  async function addPaths(paths: string[]) {
    if (paths.length === 0) return
    if (step === 'result') startOver()
    setStep('documents')
    setFailure(null)
    try {
      const found = await window.anonymisierer.expand(paths, 'anonymize')
      setFiles((known) => {
        const knownPaths = new Set(known.map((file) => file.path))
        const added = found.files.filter((file) => !knownPaths.has(file.path))
        return added.length > 0 ? [...known, ...added] : known
      })
      setRejected(found.rejected)
    } catch (error) {
      setFailure(readableError(error))
    }
  }

  async function chooseFiles() {
    await addPaths(await window.anonymisierer.chooseFiles())
  }

  async function scan(documents = files, addTo = projectId) {
    setConfirming(null)
    setFailure(null)
    setFiles(documents)
    if (addTo === null) {
      setHomeless(documents)
      return
    }
    setProjectId(addTo)
    // Shows the progress, and is the place to go on after a cancellation.
    setStep('documents')
    try {
      const found = await run('scan', () => window.anonymisierer.scan(documents, addTo))
      if (!found) return
      review?.session.dispose()
      const session = new ReviewSession(window.anonymisierer, found.persons)
      setReview({ scan: found, session, files: documents, projectId: addTo })
      setStep('review')
    } catch (error) {
      setFailure(readableError(error))
    }
  }

  function scanInNewProject(created: ProjectSummary | null) {
    setHomeless(null)
    if (created && homeless) void scan(homeless, created.id)
  }

  function scanAgain() {
    if (review?.session.getSnapshot().edited) setConfirming('scan')
    else void scan()
  }

  /** The names of the other documents are already saved in the project and are found again. */
  function scanFailedDocuments({ project: { id }, files: outcomes }: AnonymizeResult) {
    const failed = new Set(outcomes.filter((file) => file.error).map((file) => file.source))
    if (failed.size === outcomes.length) scanAgain()
    else void scan(files.filter((file) => failed.has(file.path)), id)
  }

  async function write() {
    if (!review) return
    // The project was deleted on its own screen: the scan asks for another one.
    if (projectId === null) return scanAgain()
    const { session } = review
    setFailure(null)
    try {
      const done = await run('write', async (signal): Promise<Written | null> => {
        const checked = await session.settle()
        const { errorCount, persons } = session.getSnapshot()
        if (!checked || errorCount > 0 || signal.aborted) return null
        const result = await window.anonymisierer.anonymize({ files, persons: [...persons], projectId })
        const sources = new Set(result.files.filter((file) => file.output).map((file) => file.source))
        const copied = new Set(files.filter((file) => sources.has(file.path)).map((file) => file.relative))
        return { result, left: personsLeftIn(copied, persons) }
      })
      if (!done) return
      if (done.result.files.some((file) => file.output)) session.markUsed()
      setWritten(done)
      setStep('result')
      await refreshProjects()
    } catch (error) {
      setFailure(readableError(error))
    }
  }

  const dragging = useFileDrop(active && running === null, (paths) => void addPaths(paths))

  const answerOpenRequest = useEffectEvent(() => {
    if (active && running === null) void chooseFiles()
  })
  useEffect(() => {
    if (openRequests > 0) answerOpenRequest()
  }, [openRequests])

  const useRequestedProject = useEffectEvent(({ id }: { id: string }) => {
    if (running !== null) return
    if (step === 'result') startOver()
    else setStep('documents')
    setProjectId(id)
  })
  useEffect(() => {
    if (requestedProject) useRequestedProject(requestedProject)
  }, [requestedProject])

  // The permanent list can change on its own screen while a review is open.
  useEffect(() => review?.session.touch(), [neverList, review])

  return (
    <>
      {step === 'documents' && (
        <DocumentsStep
          files={files}
          rejected={rejected}
          failure={failure}
          projectId={projectId}
          reviewState={!review ? 'none' : reviewIsCurrent ? 'current' : 'outdated'}
          onChooseFiles={() => void chooseFiles()}
          onRemoveFile={(file) => {
            if (files.length > 1) setFiles(files.filter((other) => other !== file))
            else clear()
          }}
          onRemoveAll={clear}
          onDismissRejected={() => setRejected([])}
          onProjectChange={setProjectId}
          onScan={scanAgain}
          onReview={() => setStep('review')}
        />
      )}
      {step === 'review' && review && (
        <ReviewStep
          scan={review.scan}
          session={review.session}
          active={active}
          failure={failure}
          project={project}
          onBack={() => setStep('documents')}
          onScanAgain={scanAgain}
          onWrite={() => void write()}
        />
      )}
      {step === 'result' && written && (
        <ResultStep
          result={written.result}
          left={written.left}
          onBack={() => setStep('review')}
          onScanFailed={() => scanFailedDocuments(written.result)}
          onStartOver={startOver}
        />
      )}
      {homeless && <NewProjectDialog submitLabel="Erstellen und scannen" onClose={scanInNewProject} />}
      {confirming === 'scan' && (
        <ConfirmDialog
          title="Namen neu scannen?"
          message="Beim neuen Scan gehen Ihre Änderungen an der Namensliste verloren."
          confirmLabel="Neu scannen"
          onConfirm={() => void scan()}
          onClose={() => setConfirming(null)}
        />
      )}
      {confirming === 'clear' && (
        <ConfirmDialog
          title="Liste leeren?"
          message="Die Namensliste mit Ihren Änderungen ist noch nicht verwendet worden und geht dabei verloren."
          confirmLabel="Liste leeren"
          onConfirm={startOver}
          onClose={() => setConfirming(null)}
        />
      )}
      {dragging && <DropOverlay text="Loslassen, um die Dokumente hinzuzufügen" />}
    </>
  )
}
