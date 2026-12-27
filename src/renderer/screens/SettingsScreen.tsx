import { useState } from 'react'
import type { Folders } from '../../core/types'
import { Notice } from '../components/controls'
import { FolderFields } from '../components/FolderFields'
import { Screen } from '../components/Screen'
import { useAppState } from '../lib/app-state'
import { readableError } from '../lib/text'

export function SettingsScreen() {
  const { baseFolders, baseFoldersFailure, saveBaseFolders } = useAppState()
  const [failure, setFailure] = useState<string | null>(null)

  async function save(folders: Folders) {
    try {
      await saveBaseFolders(folders)
      setFailure(null)
    } catch (error) {
      setFailure(readableError(error))
    }
  }

  return (
    <Screen title="Einstellungen">
      <div className="settings">
        <h2>Standardordner</h2>
        <p>
          Jedes neue Projekt bekommt in diesen beiden Ordnern einen eigenen Ordner mit seinem Namen. Beim Erstellen
          eines Projekts können Sie andere wählen. Bestehende Projekte bleiben, wo sie sind.
        </p>
        {baseFolders && <FolderFields value={baseFolders} onChange={(folders) => void save(folders)} />}
        {baseFoldersFailure && (
          <Notice tone="error"><strong>Die Einstellungen konnten nicht geladen werden.</strong> {baseFoldersFailure}</Notice>
        )}
        {failure && (
          <Notice tone="error"><strong>Der Ordner konnte nicht gespeichert werden.</strong> {failure}</Notice>
        )}
      </div>
    </Screen>
  )
}
