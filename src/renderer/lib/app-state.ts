import { createContext, use, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Folders, ProjectSummary } from '../../core/types'
import type { Operation } from './progress'
import { isCancelled, readableError } from './text'

export interface AppState {
  /** The engine does one long task at a time. */
  running: Operation | null
  /** Resolves with null if the user cancelled the task; rejects if it failed. */
  run<Result>(operation: Operation, task: (signal: AbortSignal) => Promise<Result>): Promise<Result | null>
  /** Stops the running task. */
  cancel(): void
  projects: ProjectSummary[]
  projectsFailure: string | null
  refreshProjects(): Promise<void>
  /** Standard folders for new projects, null until they are loaded. */
  baseFolders: Folders | null
  baseFoldersFailure: string | null
  saveBaseFolders(folders: Folders): Promise<void>
  neverList: string[]
  neverListFailure: string | null
  saveNeverList(names: string[]): Promise<void>
  /** Shows a file or folder in Finder. */
  reveal(path: string): Promise<void>
  revealFailure: string | null
  dismissRevealFailure(): void
}

export const AppStateContext = createContext<AppState | null>(null)

export function useAppState(): AppState {
  const state = use(AppStateContext)
  if (!state) throw new Error('AppStateContext is missing')
  return state
}

export function useProvidedAppState(): AppState {
  const [running, setRunning] = useState<Operation | null>(null)
  const controller = useRef<AbortController | null>(null)
  const [projects, setProjects] = useState<ProjectSummary[]>([])
  const [projectsFailure, setProjectsFailure] = useState<string | null>(null)
  const [baseFolders, setBaseFolders] = useState<Folders | null>(null)
  const [baseFoldersFailure, setBaseFoldersFailure] = useState<string | null>(null)
  const [neverList, setNeverList] = useState<string[]>([])
  const [neverListFailure, setNeverListFailure] = useState<string | null>(null)
  const [revealFailure, setRevealFailure] = useState<string | null>(null)

  const run = useCallback(async <Result>(operation: Operation, task: (signal: AbortSignal) => Promise<Result>) => {
    setRunning(operation)
    controller.current = new AbortController()
    try {
      return await task(controller.current.signal)
    } catch (error) {
      if (isCancelled(error)) return null
      throw error
    } finally {
      setRunning(null)
    }
  }, [])

  const cancel = useCallback(() => {
    controller.current?.abort()
    void window.anonymisierer.cancel()
  }, [])

  const refreshProjects = useCallback(async () => {
    try {
      const found = await window.anonymisierer.listProjects()
      setProjects(found.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt)))
      setProjectsFailure(null)
    } catch (error) {
      setProjectsFailure(readableError(error))
    }
  }, [])

  const saveBaseFolders = useCallback(async (folders: Folders) => {
    setBaseFolders(await window.anonymisierer.setBaseFolders(folders))
  }, [])

  const saveNeverList = useCallback(async (names: string[]) => {
    // Saving on top of a list that could not be read would delete its names.
    if (neverListFailure) throw new Error(neverListFailure)
    setNeverList(await window.anonymisierer.setNeverList(names))
  }, [neverListFailure])

  const reveal = useCallback(async (path: string) => {
    try {
      await window.anonymisierer.reveal(path)
    } catch (error) {
      setRevealFailure(readableError(error))
    }
  }, [])
  const dismissRevealFailure = useCallback(() => setRevealFailure(null), [])

  useEffect(() => {
    void refreshProjects()
    window.anonymisierer.getBaseFolders().then(setBaseFolders, (error: unknown) => {
      setBaseFoldersFailure(readableError(error))
    })
    window.anonymisierer.getNeverList().then(setNeverList, (error: unknown) => {
      setNeverListFailure(readableError(error))
    })
  }, [refreshProjects])

  return useMemo(() => ({
    running, run, cancel, projects, projectsFailure, refreshProjects,
    baseFolders, baseFoldersFailure, saveBaseFolders, neverList, neverListFailure, saveNeverList,
    reveal, revealFailure, dismissRevealFailure,
  }), [
    running, run, cancel, projects, projectsFailure, refreshProjects,
    baseFolders, baseFoldersFailure, saveBaseFolders, neverList, neverListFailure, saveNeverList,
    reveal, revealFailure, dismissRevealFailure,
  ])
}
