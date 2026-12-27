import { useEffect, useState } from 'react'
import type { Project, ProjectSummary } from '../../core/types'
import { IconButton, Notice } from '../components/controls'
import { ConfirmDialog } from '../components/Dialog'
import { Path } from '../components/FolderFields'
import { NameTable } from '../components/NameTable'
import { Screen } from '../components/Screen'
import { useAppState } from '../lib/app-state'
import { compareNames, realName, replacementName } from '../lib/persons'
import { compactDate, dateAndTime, documentCount, fileNameOf, personCount, readableError } from '../lib/text'
import type { ScreenContentProps } from './AnonymizeScreen'
import { NewProjectDialog, RelocateDialog } from './ProjectDialogs'

export function ProjectsScreen({ active, onAddDocuments }: ScreenContentProps) {
  const { projects, projectsFailure, refreshProjects } = useAppState()
  const [chosenId, setChosenId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const selected = projects.find((project) => project.id === chosenId) ?? projects[0]

  useEffect(() => {
    if (active) void refreshProjects()
  }, [active, refreshProjects])

  const newProject = <button type="button" className="button" onClick={() => setCreating(true)}>Neues Projekt …</button>

  return (
    <Screen
      title="Projekte"
      subtitle="Dokumente, Ersatznamen und Ordner, die zusammengehören"
      tools={selected && newProject}
    >
      {projectsFailure && (
        <Notice tone="error"><strong>Die Projekte konnten nicht geladen werden.</strong> {projectsFailure}</Notice>
      )}
      {!selected && !projectsFailure && (
        <div className="empty">
          <h2>Noch kein Projekt</h2>
          <p>Jedes Projekt merkt sich, welcher Ersatzname für wen steht, und hat eigene Ordner für seine Dateien.</p>
          {newProject}
        </div>
      )}
      {selected && (
        <div className="projects">
          <ul className="project-list" aria-label="Projekte">
            {projects.map((project) => (
              <li key={project.id}>
                <button
                  type="button"
                  aria-current={project === selected ? 'true' : undefined}
                  onClick={() => setChosenId(project.id)}
                >
                  <span className="project-title">{project.title}</span>
                  <span className="project-facts">
                    {compactDate(project.createdAt)}, {documentCount(project.fileCount)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <ProjectDetail
            key={selected.id}
            summary={selected}
            onChanged={refreshProjects}
            onAddDocuments={() => onAddDocuments(selected.id)}
          />
        </div>
      )}
      {creating && (
        <NewProjectDialog
          submitLabel="Erstellen"
          onClose={(created) => {
            setCreating(false)
            if (created) setChosenId(created.id)
          }}
        />
      )}
    </Screen>
  )
}

interface ProjectDetailProps {
  summary: ProjectSummary
  onChanged(): Promise<void>
  onAddDocuments(): void
}

function ProjectDetail({ summary, onChanged, onAddDocuments }: ProjectDetailProps) {
  const { reveal, running } = useAppState()
  const [project, setProject] = useState<Project | null>(null)
  const [title, setTitle] = useState(summary.title)
  const [failure, setFailure] = useState<string | null>(null)
  const [confirmingDeletion, setConfirmingDeletion] = useState(false)
  const [relocating, setRelocating] = useState(false)
  const busy = running !== null
  const { folders } = summary

  useEffect(() => {
    let current = true
    window.anonymisierer.getProject(summary.id).then(
      (loaded) => current && setProject(loaded),
      (error: unknown) => current && setFailure(readableError(error)),
    )
    return () => {
      current = false
    }
  }, [summary])

  async function attempt(task: () => Promise<void>) {
    try {
      await task()
      setFailure(null)
    } catch (error) {
      setTitle(summary.title)
      setFailure(readableError(error))
    }
    await onChanged()
  }

  function rename() {
    const wanted = title.trim()
    if (!wanted) return setTitle(summary.title)
    if (wanted !== summary.title) void attempt(() => window.anonymisierer.renameProject(summary.id, wanted))
  }

  const names = (project?.persons ?? [])
    .filter((person) => person.enabled)
    .map((person) => ({ fake: replacementName(person), real: realName(person), count: person.count }))
    .toSorted((a, b) => compareNames(a.fake, b.fake))
  const documents = (project?.files ?? []).toSorted((a, b) => compareNames(fileNameOf(a.output), fileNameOf(b.output)))

  return (
    <article className="project-detail" aria-label={summary.title}>
      <header>
        <input
          className="title-input"
          aria-label="Name des Projekts"
          title="Projekt und Ordner umbenennen"
          autoComplete="off"
          spellCheck={false}
          disabled={busy}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          onBlur={rename}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur()
            if (event.key === 'Escape') setTitle(summary.title)
          }}
        />
        <p className="quiet">
          Erstellt am {dateAndTime(summary.createdAt)}
          <br />
          {documentCount(summary.fileCount)}, {personCount(summary.personCount)}
        </p>
        {folders && (
          <dl className="project-folders">
            <dt>Anonymisiert</dt>
            <dd>
              <Path base={folders.anonymized} />
              <IconButton icon="folder" label="Ordner der anonymisierten Dateien zeigen" onClick={() => void reveal(folders.anonymized)} />
            </dd>
            <dt>Zurückgeführt</dt>
            <dd>
              <Path base={folders.restored} />
              <IconButton icon="folder" label="Ordner der zurückgeführten Dateien zeigen" onClick={() => void reveal(folders.restored)} />
            </dd>
          </dl>
        )}
        <div className="project-actions">
          <button type="button" className="button" onClick={onAddDocuments} disabled={busy}>Dokumente hinzufügen …</button>
          <button type="button" className="button" onClick={() => setRelocating(true)} disabled={busy}>Ordner ändern …</button>
          <button type="button" className="button" onClick={() => setConfirmingDeletion(true)} disabled={busy}>Löschen …</button>
        </div>
      </header>
      {failure && <Notice tone="error">{failure}</Notice>}
      {documents.length > 0 && (
        <section className="project-files">
          <h2>Anonymisierte Dokumente</h2>
          <ul>
            {documents.map(({ source, output }) => (
              <li key={output}>
                <span className="file-name" title={output}>{fileNameOf(output)}</span>
                <span className="file-name quiet" title={source}>aus {fileNameOf(source)}</span>
                <IconButton icon="folder" label={`${fileNameOf(output)} im Finder zeigen`} onClick={() => void reveal(output)} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {names.length > 0 && <NameTable rows={names} countLabel="Anzahl" />}
      {relocating && <RelocateDialog project={summary} onClose={() => setRelocating(false)} />}
      {confirmingDeletion && (
        <ConfirmDialog
          title={`Projekt «${summary.title}» löschen?`}
          message="Nur hier ist gespeichert, welcher Ersatzname für wen steht. Ohne das Projekt lassen sich die anonymisierten Dokumente nicht mehr zurückführen. Die Dateien in den Ordnern werden nicht gelöscht."
          confirmLabel="Löschen"
          onConfirm={() => {
            setConfirmingDeletion(false)
            void attempt(() => window.anonymisierer.deleteProject(summary.id))
          }}
          onClose={() => setConfirmingDeletion(false)}
        />
      )}
    </article>
  )
}
