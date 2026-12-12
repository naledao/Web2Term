import type { AppTheme } from './types'

export const MAC_PALETTES = ['orbit', 'mist', 'forge', 'pulse'] as const
export type MacPalette = typeof MAC_PALETTES[number]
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
  return palette === 'orbit' || palette === 'pulse' ? 'dark' : 'light'
}

export function readMacAppearance(store: { getSetting(key: string): string | null }, legacyTheme: AppTheme): MacAppearance {
  const saved = store.getSetting('mac.palette')
  const palette = saved === 'system' ? saved : MAC_PALETTES.find(id => id === saved) ?? defaultPalette(legacyTheme)
  return { palette, reduceTransparency: store.getSetting('mac.reduceTransparency') === '1', largeText: store.getSetting('mac.largeText') === '1' }
}
