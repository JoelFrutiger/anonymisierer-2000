import { useAppState } from '../lib/app-state'
import { compactDate } from '../lib/text'
import { Select } from './controls'

interface ProjectSelectProps {
  /** Id of a project or null for the choice without one. */
  value: string | null
  onChange(id: string | null): void
  /** What happens without a project, e.g. "Neues Projekt …". */
  noneLabel: string
  /** Heading above the projects. */
  groupLabel?: string
  disabled?: boolean
}

export function ProjectSelect({ value, onChange, noneLabel, groupLabel, disabled }: ProjectSelectProps) {
  const { projects } = useAppState()
  // Titles of version 1.0 can repeat, the time cannot.
  const options = projects.map((project) => (
    <option key={project.id} value={project.id}>{project.title} ({compactDate(project.createdAt)})</option>
  ))
  return (
    <label className="project-select">
      Projekt:
      <Select value={value ?? ''} onChange={(id) => onChange(id || null)} label={groupLabel ?? 'Projekt'} disabled={disabled}>
        <option value="">{noneLabel}</option>
        {groupLabel ? <optgroup label={groupLabel}>{options}</optgroup> : options}
      </Select>
    </label>
  )
}
