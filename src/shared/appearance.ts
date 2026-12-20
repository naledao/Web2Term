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
  transparency: number
}
export interface Appearance {
  palette: Palette | 'system'
  transparency: number
  largeText: boolean
}

export interface ThemeBackground {
  palette: Palette
  fileName: string | null
}

export interface ThemeBackgroundHistoryItem {
  id: string
  palette: Palette
  fileName: string
  lastUsedAt: number
}

export const THEME_BACKGROUND_SCHEME = 'theme-background'
export const MAX_THEME_BACKGROUND_BYTES = 25 * 1024 * 1024
export const MAX_THEME_BACKGROUND_HISTORY = 20
export const THEME_BACKGROUND_MIME = {
  png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp'
} as const

export function isPalette(value: unknown): value is Palette {
  return PALETTES.some(id => id === value)
}

export function isThemeBackgroundFileName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 69 && value === value.trim() &&
    /^[0-9a-f]{64}\.(?:png|jpg|webp|gif|avif|bmp)$/.test(value)
}

export function themeBackgroundUrl(fileName: string): string {
  return `${THEME_BACKGROUND_SCHEME}://images/${fileName}`
}

export function isThemeBackground(value: unknown): value is ThemeBackground {
  if (!value || typeof value !== 'object') return false
  const { palette, fileName } = value as Partial<ThemeBackground>
  return isPalette(palette) && (fileName === null || isThemeBackgroundFileName(fileName))
}

export function themeBackgroundSettingKey(palette: Palette): string {
  return `appearance.background.${palette}`
}

export function readThemeBackground(store: { getSetting(key: string): string | null }, palette: Palette): ThemeBackground | undefined {
  const fileName = store.getSetting(themeBackgroundSettingKey(palette))
  return isThemeBackgroundFileName(fileName) ? { palette, fileName } : undefined
}

export const DEFAULT_APPEARANCE: Appearance = { palette: 'mist', transparency: 100, largeText: false }

function isTransparency(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100
}

export function readTransparency(value: string | null): number | undefined {
  if (value === null || !/^\d{1,3}$/.test(value)) return undefined
  const percent = Number(value)
  return isTransparency(percent) ? percent : undefined
}

export function isAppearance(value: unknown): value is Appearance {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<Appearance>
  return (candidate.palette === 'system' || PALETTES.some(id => id === candidate.palette)) &&
    isTransparency(candidate.transparency) && typeof candidate.largeText === 'boolean'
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
  const transparency = readTransparency(store.getSetting('appearance.transparency')) ??
    (store.getSetting('appearance.reduceTransparency') === '1' ? 0 : DEFAULT_APPEARANCE.transparency)
  return { palette, transparency, largeText: store.getSetting('appearance.largeText') === '1' }
}
