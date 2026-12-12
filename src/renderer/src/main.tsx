import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import WorkspaceApp from './WorkspaceApp'
import { initializeFocusDrafts } from './focus-drafts'
import '@svar-ui/react-filemanager/all.css'
import '@uiw/react-markdown-preview/markdown.css'
import './assets/main.css'
import './assets/workspace.css'
import './assets/appearance.css'

const container = document.getElementById('root')

if (!container) {
  throw new Error('Renderer bootstrap failed: no element with id "root" was found.')
}

const root = createRoot(container)
void initializeFocusDrafts().catch(error => console.error('[focus] draft initialization failed', error)).finally(() => {
  root.render(<StrictMode><WorkspaceApp /></StrictMode>)
})
