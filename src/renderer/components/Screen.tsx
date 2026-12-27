import { useEffect, useRef, type ReactNode } from 'react'

interface ScreenProps {
  title: string
  subtitle?: ReactNode
  /** In front of the title, e.g. a way back. */
  leading?: ReactNode
  tools?: ReactNode
  footer?: ReactNode
  children: ReactNode
  /** Moves the focus to the title when the content of the screen was exchanged. */
  focusTitle?: boolean
}

/** Title bar, scrolling content and an optional action bar at the bottom. */
export function Screen({ title, subtitle, leading, tools, footer, children, focusTitle = false }: ScreenProps) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (focusTitle) heading.current?.focus()
  }, [focusTitle])
  return (
    <>
      <header className="toolbar">
        {leading}
        <div className="toolbar-title">
          <h1 ref={heading} tabIndex={-1}>{title}</h1>
          {subtitle && <p>{subtitle}</p>}
        </div>
        {tools && <div className="toolbar-tools">{tools}</div>}
      </header>
      <div className="content">{children}</div>
      {footer && <footer className="action-bar">{footer}</footer>}
    </>
  )
}
