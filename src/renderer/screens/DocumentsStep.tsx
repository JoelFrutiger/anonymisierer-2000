import type { FileProblem, SourceFile } from '../../core/types'
import { IconButton, Notice } from '../components/controls'
import { DropArea } from '../components/DropArea'
import { ProjectSelect } from '../components/ProjectSelect'
import { ProgressPanel } from '../components/ProgressPanel'
import { Screen } from '../components/Screen'
import { useAppState } from '../lib/app-state'
import { documentCount, documentType, fileNameOf, fileSize, folderOf } from '../lib/text'

interface DocumentsStepProps {
  files: SourceFile[]
  rejected: FileProblem[]
  failure: string | null
  projectId: string | null
  reviewState: 'none' | 'current' | 'outdated'
  onChooseFiles(): void
  onRemoveFile(file: SourceFile): void
  onRemoveAll(): void
  onDismissRejected(): void
  onProjectChange(id: string | null): void
  onScan(): void
  onReview(): void
}

export function DocumentsStep(props: DocumentsStepProps) {
  const { files, rejected, failure, projectId, reviewState } = props
  const { running, projects } = useAppState()
  const busy = running !== null
  const totalSize = files.reduce((sum, file) => sum + file.size, 0)
  const project = projects.find((candidate) => candidate.id === projectId)

  return (
    <Screen
      title="Anonymisieren"
      subtitle={files.length > 0
        ? `${documentCount(files.length)}, ${fileSize(totalSize)}`
        : 'Namen in Dokumenten durch Ersatznamen ersetzen'}
      tools={files.length > 0 && (
        <>
          <button type="button" className="button" onClick={props.onRemoveAll} disabled={busy}>Liste leeren</button>
          <button type="button" className="button" onClick={props.onChooseFiles} disabled={busy}>
            Dateien hinzufügen …
          </button>
        </>
      )}
      footer={files.length > 0 && (
        running === 'scan' ? <ProgressPanel operation="scan" /> : (
          <>
            {projects.length > 0 && (
              <ProjectSelect
                value={projectId}
                onChange={props.onProjectChange}
                noneLabel="Neues Projekt …"
                groupLabel="Zu bestehendem Projekt hinzufügen"
                disabled={busy}
              />
            )}
            <span className="footer-message">
              {reviewState === 'outdated' && 'Die Auswahl hat sich geändert, ein neuer Scan ist nötig.'}
              {running === 'restore' && 'Zuerst muss das Zurückführen fertig sein.'}
            </span>
            {reviewState === 'current' ? (
              <>
                <button type="button" className="button button-large" onClick={props.onScan} disabled={busy}>
                  Neu scannen
                </button>
                <button type="button" className="button button-large button-primary" onClick={props.onReview}>
                  Weiter zur Namensliste
                </button>
              </>
            ) : (
              <button type="button" className="button button-large button-primary" onClick={props.onScan} disabled={busy}>
                Namen scannen
              </button>
            )}
          </>
        )
      )}
    >
      {failure && (
        <Notice tone="error">
          <strong>Das hat nicht geklappt.</strong> {failure}
        </Notice>
      )}
      {files.length === 0 ? (
        <DropArea
          title={project ? `Dokumente für das Projekt «${project.title}» hierher ziehen` : 'Dokumente oder Ordner hierher ziehen'}
          hint={
            <>
              Word, PDF, Excel, PowerPoint, OpenDocument, RTF, HTML und Textdateien.
              <br />
              Die Originale bleiben unverändert, es entstehen Kopien.
            </>
          }
          onChooseFiles={props.onChooseFiles}
          disabled={busy}
        />
      ) : (
        <div role="table" className="file-table" aria-label="Ausgewählte Dokumente" inert={busy}>
          <div role="row" className="file-row file-head">
            <span role="columnheader">Name</span>
            <span role="columnheader">Art</span>
            <span role="columnheader" className="numeric">Grösse</span>
            <span role="columnheader" aria-label="Entfernen" />
          </div>
          {files.map((file) => (
            <div role="row" key={file.path} className="file-row">
              <span role="cell" className="file-name" title={file.path}>
                {fileNameOf(file.relative)}
                {folderOf(file.relative) && <span className="file-folder">{folderOf(file.relative)}</span>}
              </span>
              <span role="cell" className="quiet">{documentType(file.path)}</span>
              <span role="cell" className="quiet numeric">{fileSize(file.size)}</span>
              <span role="cell">
                <IconButton
                  icon="close"
                  label={`${fileNameOf(file.relative)} entfernen`}
                  onClick={() => props.onRemoveFile(file)}
                />
              </span>
            </div>
          ))}
        </div>
      )}
      {rejected.length > 0 && (
        <section className="rejected" aria-labelledby="rejected-title">
          <header>
            <h2 id="rejected-title">Nicht übernommen ({rejected.length})</h2>
            <button type="button" className="link" onClick={props.onDismissRejected}>Ausblenden</button>
          </header>
          <ul>
            {rejected.map((problem, index) => (
              <li key={index}>
                <span className="file-name" title={problem.file}>{fileNameOf(problem.file)}</span>
                <span>{problem.message}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </Screen>
  )
}
