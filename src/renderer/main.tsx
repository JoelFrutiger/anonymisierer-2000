import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { refuseFilesByDefault } from './lib/use-file-drop'
import './styles/tokens.css'
import './styles/base.css'
import './styles/controls.css'
import './styles/layout.css'
import './styles/screens.css'
import './styles/review.css'

if (import.meta.env.DEV && !window.anonymisierer) {
  const { createMockApi } = await import('./dev/mock-api')
  window.anonymisierer = createMockApi(new URLSearchParams(location.search))
}

if (navigator.userAgent.includes('Macintosh')) document.documentElement.dataset.platform = 'mac'
refuseFilesByDefault()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
