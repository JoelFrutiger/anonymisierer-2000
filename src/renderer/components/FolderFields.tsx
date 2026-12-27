import { folderNameOf, projectFolders, withoutEnd } from '../../core/project-folders'
import type { Folders } from '../../core/types'

const FIELDS = [
  { key: 'anonymized', label: 'Anonymisierte Dateien' },
  { key: 'restored', label: 'Zurückgeführte Dateien' },
] as const satisfies readonly { key: keyof Folders; label: string }[]

interface FolderFieldsProps {
  /** The base folders. */
  value: Folders
  onChange(folders: Folders): void
  /** Shows the folder that will be made for a project with this title; left out where there is no project. */
  projectTitle?: string
}

export function FolderFields({ value, onChange, projectTitle }: FolderFieldsProps) {
  const own = projectTitle === undefined ? value : projectFolders(folderNameOf(projectTitle || 'Projektname'), value)

  async function choose(key: keyof Folders) {
    const folder = await window.anonymisierer.chooseFolder()
    if (folder) onChange({ ...value, [key]: folder })
  }

  return (
    <div className="folder-fields">
      {FIELDS.map(({ key, label }) => (
        <div key={key} role="group" aria-label={label}>
          <span className="folder-label">{label}</span>
          <Path base={value[key]} rest={projectTitle === undefined ? '' : own[key].slice(withoutEnd(value[key]).length)} />
          <button type="button" className="button" aria-label={`Basisordner für ${label} ändern`} onClick={() => void choose(key)}>
            Ändern …
          </button>
        </div>
      ))}
    </div>
  )
}

/** A long path loses its beginning, because the end tells more. */
export function Path({ base, rest = '' }: { base: string; rest?: string }) {
  return (
    <span className="path" title={rest ? `${withoutEnd(base)}${rest}` : base}>
      <bdi>{rest ? withoutEnd(base) : base}{rest && <strong>{rest}</strong>}</bdi>
    </span>
  )
}
