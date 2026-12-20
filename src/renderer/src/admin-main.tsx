import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { MAC_PALETTES, paletteTheme, type MacWindowAppearance } from '@shared/mac-appearance'
import AdminApp from './components/admin/AdminApp'

const container = document.getElementById('root')
if (!container) throw new Error('Admin bootstrap failed: no element with id "root" was found.')

const query = new URLSearchParams(window.location.search)
const palette = MAC_PALETTES.find(id => id === query.get('palette'))
const root = createRoot(container)

function render(appearance?: MacWindowAppearance): void {
  const theme = appearance ? paletteTheme(appearance.palette) : query.get('theme') === 'dark' ? 'dark' : 'light'
  document.documentElement.dataset.theme = theme
  root.render(<StrictMode><AdminApp theme={theme} appearance={appearance} /></StrictMode>)
}

if (palette) window.api.onMacAppearanceChanged(render)
render(palette ? {
  palette, largeText: query.get('largeText') === 'true', reduceTransparency: query.get('reduceTransparency') === 'true', transparency: Number(query.get('transparency') ?? (query.get('reduceTransparency') === 'true' ? 0 : 100))
} : undefined)
