import type { AppTheme } from './types'

export const PALETTES = ['orbit', 'mist', 'forge', 'pulse'] as const
export type Palette = typeof PALETTES[number]
export interface WindowAppearance {
  palette: Palette
  largeText: boolean
  reduceTransparency: boolean
}
export interface Appearance {
  palette: Palette | 'system'
  reduceTransparency: boolean
  largeText: boolean
}

export const DEFAULT_APPEARANCE: Appearance = { palette: 'mist', reduceTransparency: false, largeText: false }

export function isAppearance(value: unknown): value is Appearance {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<Appearance>
  return (candidate.palette === 'system' || PALETTES.some(id => id === candidate.palette)) &&
    typeof candidate.reduceTransparency === 'boolean' && typeof candidate.largeText === 'boolean'
}

export function defaultPalette(theme: AppTheme): Palette {
  return theme === 'dark' ? 'orbit' : 'mist'
}

export function paletteTheme(palette: Palette): AppTheme {
  return palette === 'orbit' || palette === 'pulse' ? 'dark' : 'light'
}

export function readAppearance(store: { getSetting(key: string): string | null }, legacyTheme: AppTheme): Appearance {
  const saved = store.getSetting('appearance.palette')
  const palette = saved === 'system' ? saved : PALETTES.find(id => id === saved) ?? defaultPalette(legacyTheme)
  return { palette, reduceTransparency: store.getSetting('appearance.reduceTransparency') === '1', largeText: store.getSetting('appearance.largeText') === '1' }
}
