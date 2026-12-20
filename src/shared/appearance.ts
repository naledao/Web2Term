import type { AppTheme } from './types'

/** The picker uses declaration order. Each ID has one matching block in palette.css. */
export const PALETTE_INFO = {
  orbit: { name: 'Orbit', theme: 'dark' },
  mist: { name: 'Mist', theme: 'light' },
  forge: { name: 'Forge', theme: 'light' },
  pulse: { name: 'Pulse', theme: 'dark' }
} as const satisfies Record<string, { name: string; theme: AppTheme }>
export type Palette = keyof typeof PALETTE_INFO
export const PALETTES = Object.keys(PALETTE_INFO) as readonly Palette[]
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

export interface ThemeBackground {
  palette: Palette
  dataUrl: string | null
}

export interface ThemeBackgroundHistoryItem {
  id: string
  palette: Palette
  dataUrl: string
  lastUsedAt: number
}

export const MAX_THEME_BACKGROUND_LENGTH = 2 * 1024 * 1024
export const MAX_THEME_BACKGROUND_HISTORY = 20

export function isPalette(value: unknown): value is Palette {
  return PALETTES.some(id => id === value)
}

export function isThemeBackgroundDataUrl(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_THEME_BACKGROUND_LENGTH && value === value.trim() &&
    /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(value) && (value.length - 'data:image/jpeg;base64,'.length) % 4 === 0
}

export function isThemeBackground(value: unknown): value is ThemeBackground {
  if (!value || typeof value !== 'object') return false
  const { palette, dataUrl } = value as Partial<ThemeBackground>
  return isPalette(palette) && (dataUrl === null || isThemeBackgroundDataUrl(dataUrl))
}

export function themeBackgroundSettingKey(palette: Palette): string {
  return `appearance.background.${palette}`
}

export function readThemeBackground(store: { getSetting(key: string): string | null }, palette: Palette): ThemeBackground | undefined {
  const dataUrl = store.getSetting(themeBackgroundSettingKey(palette))
  return isThemeBackgroundDataUrl(dataUrl) ? { palette, dataUrl } : undefined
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
  return PALETTE_INFO[palette].theme
}

export function resolvedPalette(palette: Appearance['palette'], theme: AppTheme): Palette {
  return palette === 'system' ? defaultPalette(theme) : palette
}

export function readAppearance(store: { getSetting(key: string): string | null }, legacyTheme: AppTheme): Appearance {
  const saved = store.getSetting('appearance.palette')
  const palette = saved === 'system' ? saved : PALETTES.find(id => id === saved) ?? defaultPalette(legacyTheme)
  return { palette, reduceTransparency: store.getSetting('appearance.reduceTransparency') === '1', largeText: store.getSetting('appearance.largeText') === '1' }
}
