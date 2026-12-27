import { useEffect, useEffectEvent, useState } from 'react'

function carriesFiles(event: DragEvent): boolean {
  return event.dataTransfer?.types.includes('Files') ?? false
}

/**
 * Accepts files dropped anywhere on the window while `active`. Returns whether
 * files are being dragged over the window at the moment.
 */
export function useFileDrop(active: boolean, onDrop: (paths: string[]) => void): boolean {
  const [dragging, setDragging] = useState(false)
  const drop = useEffectEvent(onDrop)
  useEffect(() => {
    if (!active) return
    const over = (event: DragEvent) => {
      if (!carriesFiles(event)) return
      event.dataTransfer!.dropEffect = 'copy'
      setDragging(true)
    }
    const leave = (event: DragEvent) => {
      // Without a related target the pointer has left the window, not just an element.
      if (!event.relatedTarget) setDragging(false)
    }
    const release = (event: DragEvent) => {
      if (!carriesFiles(event)) return
      setDragging(false)
      drop(window.anonymisierer.pathsOf([...event.dataTransfer!.files]))
    }
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', release)
    return () => {
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', release)
      setDragging(false)
    }
  }, [active])
  return dragging
}

/**
 * Without this a file dropped at the wrong moment would replace the page. Must
 * run before the first screen listens: the last listener decides on the cursor.
 */
export function refuseFilesByDefault(): void {
  for (const type of ['dragover', 'drop'] as const) {
    window.addEventListener(type, (event) => {
      if (!carriesFiles(event)) return
      event.preventDefault()
      event.dataTransfer!.dropEffect = 'none'
    })
  }
}
