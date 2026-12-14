import type { AppTheme } from './types'

export const MAC_PALETTE_INFO = {
  orbit: { name: 'Orbit', theme: 'dark' },
  mist: { name: 'Mist', theme: 'light' },
  forge: { name: 'Forge', theme: 'light' },
  pulse: { name: 'Pulse', theme: 'dark' }
} as const satisfies Record<string, { name: string; theme: AppTheme }>
export type MacPalette = keyof typeof MAC_PALETTE_INFO
export const MAC_PALETTES = Object.keys(MAC_PALETTE_INFO) as readonly MacPalette[]
export interface MacWindowAppearance {
  palette: MacPalette
  largeText: boolean
  reduceTransparency: boolean
}
export interface MacAppearance {
  palette: MacPalette | 'system'
  reduceTransparency: boolean
  largeText: boolean
}

export function isMacAppearance(value: unknown): value is MacAppearance {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<MacAppearance>
  return (candidate.palette === 'system' || MAC_PALETTES.some(id => id === candidate.palette)) &&
    typeof candidate.reduceTransparency === 'boolean' && typeof candidate.largeText === 'boolean'
}

export function defaultPalette(theme: AppTheme): MacPalette {
  return theme === 'dark' ? 'orbit' : 'mist'
}

export function paletteTheme(palette: MacPalette): AppTheme {
  return MAC_PALETTE_INFO[palette].theme
}

export function resolvedPalette(palette: MacAppearance['palette'], theme: AppTheme): MacPalette {
  return palette === 'system' ? defaultPalette(theme) : palette
}

export function readMacAppearance(store: { getSetting(key: string): string | null }, legacyTheme: AppTheme): MacAppearance {
  const saved = store.getSetting('mac.palette')
  const palette = saved === 'system' ? saved : MAC_PALETTES.find(id => id === saved) ?? defaultPalette(legacyTheme)
  return { palette, reduceTransparency: store.getSetting('mac.reduceTransparency') === '1', largeText: store.getSetting('mac.largeText') === '1' }
}
