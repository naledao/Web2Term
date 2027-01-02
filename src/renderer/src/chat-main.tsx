import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { DEFAULT_APPEARANCE, PALETTES, defaultPalette, paletteTheme, readTransparency, type WindowAppearance } from '@shared/appearance'
import CommunityChatApp from './components/chat/CommunityChatApp'

const container = document.getElementById('root')
if (!container) throw new Error('Chat bootstrap failed: no element with id "root" was found.')

const query = new URLSearchParams(window.location.search)
const palette = PALETTES.find(id => id === query.get('palette'))
const root = createRoot(container)

function render(appearance: WindowAppearance): void {
  const theme = paletteTheme(appearance.palette)
  document.documentElement.dataset.theme = theme
  root.render(<StrictMode><CommunityChatApp theme={theme} appearance={appearance} /></StrictMode>)
}

window.api.onAppearanceChanged(render)
render({
  palette: palette ?? defaultPalette(query.get('theme') === 'dark' ? 'dark' : 'light'),
  largeText: query.get('largeText') === 'true',
  transparency: readTransparency(query.get('transparency')) ?? DEFAULT_APPEARANCE.transparency
})
