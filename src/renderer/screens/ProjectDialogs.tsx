import { useState } from 'react'
import { baseFoldersOf } from '../../core/project-folders'
import type { Folders, ProjectSummary } from '../../core/types'
import { Notice } from '../components/controls'
import { Dialog } from '../components/Dialog'
import { FolderFields } from '../components/FolderFields'
import { useAppState } from '../lib/app-state'
import { readableError } from '../lib/text'

interface NewProjectDialogProps {
  submitLabel: string
  /** With the new project, or null if the dialog was cancelled. */
  onClose(project: ProjectSummary | null): void
}

export function NewProjectDialog({ submitLabel, onClose }: NewProjectDialogProps) {
  const { baseFolders, refreshProjects } = useAppState()
  const [title, setTitle] = useState('')
  const [chosen, setChosen] = useState<Folders | null>(null)
  const { failure, saving, save } = useSaving()
  const folders = chosen ?? baseFolders

  async function create() {
    if (!folders) return
    const project = await save(() => window.anonymisierer.createProject({ title, baseFolders: folders }))
    if (!project) return
    await refreshProjects()
    onClose(project)
  }

  return (
    <Dialog
      title="Neues Projekt"
      wide
      onClose={() => onClose(null)}
      onSubmit={() => void create()}
      actions={
        <>
          <button type="button" className="button" onClick={() => onClose(null)}>Abbrechen</button>
          <button type="submit" className="button button-primary" disabled={saving || !folders || !title.trim()}>
            {submitLabel}
          </button>
        </>
      }
    >
      <p>Ein Projekt hält zusammen, was zusammengehört: Dokumente, Ersatznamen und Ordner.</p>
      <div className="project-name">
        <label htmlFor="new-project">Name des Projekts</label>
        <input
          id="new-project"
          className="text-field"
          autoFocus
          autoComplete="off"
          spellCheck={false}
          placeholder="Zum Beispiel Fall 2026-14"
          aria-describedby="new-project-hint"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
        <p id="new-project-hint">Der Ordner heisst gleich. Nehmen Sie deshalb am besten keinen echten Namen.</p>
      </div>
      {folders && <FolderFields value={folders} onChange={setChosen} projectTitle={title.trim()} />}
      {failure && <Notice tone="error">{failure}</Notice>}
    </Dialog>
  )
}

interface RelocateDialogProps {
  project: ProjectSummary
  onClose(): void
}

export function RelocateDialog({ project, onClose }: RelocateDialogProps) {
  const { baseFolders, refreshProjects } = useAppState()
  const [chosen, setChosen] = useState<Folders | null>(project.folders && baseFoldersOf(project.folders))
  const { failure, saving, save } = useSaving()
  const folders = chosen ?? baseFolders

  async function relocate() {
    if (!folders) return
    const isDone = await save(async () => {
      await window.anonymisierer.relocateProject(project.id, folders)
      return true
    })
    if (!isDone) return
    await refreshProjects()
    onClose()
  }

  return (
    <Dialog
      title="Ordner des Projekts ändern"
      wide
      onClose={onClose}
      onSubmit={() => void relocate()}
      actions={
        <>
          <button type="button" className="button" onClick={onClose}>Abbrechen</button>
          <button type="submit" className="button button-primary" disabled={saving || !folders}>Ordner ändern</button>
        </>
      }
    >
      <p>Neue Dateien kommen in die neuen Ordner. Bereits erstellte Dateien bleiben, wo sie sind.</p>
      {folders && <FolderFields value={folders} onChange={setChosen} projectTitle={project.title} />}
      {failure && <Notice tone="error">{failure}</Notice>}
    </Dialog>
  )
}

/** `save` resolves with null if it failed; `failure` then says why. */
function useSaving() {
  const [failure, setFailure] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  async function save<Result>(task: () => Promise<Result>): Promise<Result | null> {
    setSaving(true)
    setFailure(null)
    try {
      return await task()
    } catch (error) {
      setFailure(readableError(error))
      return null
    } finally {
      setSaving(false)
    }
  }
  return { failure, saving, save }
}
