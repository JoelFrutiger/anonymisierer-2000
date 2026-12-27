import { useEffect, useEffectEvent, useState } from 'react'
import { Dialog } from './components/Dialog'
import { Icon, type IconName } from './components/Icon'
import { AppStateContext, useProvidedAppState } from './lib/app-state'
import { AnonymizeScreen } from './screens/AnonymizeScreen'
import { ProjectsScreen } from './screens/ProjectsScreen'
import { NeverListScreen } from './screens/NeverListScreen'
import { RestoreScreen } from './screens/RestoreScreen'
import { SettingsScreen } from './screens/SettingsScreen'

const SCREENS = [
  { name: 'anonymize', label: 'Anonymisieren', icon: 'mask', Content: AnonymizeScreen },
  { name: 'restore', label: 'Zurückführen', icon: 'back', Content: RestoreScreen },
  { name: 'projects', label: 'Projekte', icon: 'folder', Content: ProjectsScreen },
  { name: 'never', label: 'Nie anonymisieren', icon: 'personCheck', Content: NeverListScreen },
  { name: 'settings', label: 'Einstellungen', icon: 'settings', Content: SettingsScreen },
] as const satisfies readonly { name: string; label: string; icon: IconName; Content: unknown }[]

type ScreenName = (typeof SCREENS)[number]['name']

export function App() {
  const appState = useProvidedAppState()
  const [current, setCurrent] = useState<ScreenName>('anonymize')
  /** Counts the requests of the menu to open files; the visible screen answers them. */
  const [openRequests, setOpenRequests] = useState(0)
  const [requestedProject, setRequestedProject] = useState<{ id: string } | null>(null)

  const openFromMenu = useEffectEvent(() => {
    if (current !== 'restore') setCurrent('anonymize')
    setOpenRequests((count) => count + 1)
  })
  useEffect(() => {
    return window.anonymisiererMenu?.onOpenFiles(() => openFromMenu())
  }, [])
  useEffect(() => {
    return window.anonymisiererMenu?.onOpenSettings(() => setCurrent('settings'))
  }, [])

  function addDocuments(projectId: string) {
    setRequestedProject({ id: projectId })
    setCurrent('anonymize')
  }

  useEffect(() => {
    const switchScreen = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
      const screen = SCREENS[Number(event.key) - 1]
      if (!screen || document.querySelector('dialog[open]')) return
      event.preventDefault()
      setCurrent(screen.name)
    }
    window.addEventListener('keydown', switchScreen)
    return () => window.removeEventListener('keydown', switchScreen)
  }, [])

  return (
    <AppStateContext value={appState}>
      <div className="app">
        <nav className="sidebar" aria-label="Bereiche">
          <ul>
            {SCREENS.map(({ name, label, icon }) => (
              <li key={name}>
                <button
                  type="button"
                  className="sidebar-item"
                  aria-current={name === current ? 'page' : undefined}
                  onClick={() => setCurrent(name)}
                >
                  <Icon name={icon} />
                  {label}
                </button>
              </li>
            ))}
          </ul>
          <p className="sidebar-note">Alles bleibt auf diesem Computer. Die App arbeitet ohne Internet.</p>
        </nav>
        {/* All screens stay mounted: a scan goes on and edits survive a look at another screen. */}
        {SCREENS.map(({ name, Content }) => (
          <main key={name} className="screen" hidden={name !== current}>
            <Content
              active={name === current}
              openRequests={openRequests}
              requestedProject={requestedProject}
              onAddDocuments={addDocuments}
            />
          </main>
        ))}
        {appState.revealFailure && (
          <Dialog
            title="Im Finder nicht auffindbar"
            onClose={appState.dismissRevealFailure}
            onSubmit={appState.dismissRevealFailure}
            actions={<button type="submit" className="button button-primary">OK</button>}
          >
            <p>{appState.revealFailure}</p>
          </Dialog>
        )}
      </div>
    </AppStateContext>
  )
}
