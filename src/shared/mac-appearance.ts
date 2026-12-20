import type { AppTheme } from './types'

export const MAC_PALETTE_INFO = {
  orbit: { name: 'Orbit', theme: 'dark' },
  mist: { name: 'Mist', theme: 'light' },
  forge: { name: 'Forge', theme: 'light' },
  pulse: { name: 'Pulse', theme: 'dark' }
} as const satisfies Record<string, { name: string; theme: AppTheme }>
export type MacPalette = keyof typeof MAC_PALETTE_INFO
export const MAC_PALETTES = Object.keys(MAC_PALETTE_INFO) as readonly MacPalette[]

export const THEME_BACKGROUND_SCHEME = 'theme-background'
export const MAX_THEME_BACKGROUND_BYTES = 25 * 1024 * 1024
export const MAX_THEME_BACKGROUND_HISTORY = 20
export const THEME_BACKGROUND_MIME = {
  png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp'
} as const

export interface ThemeBackground {
  palette: MacPalette
  fileName: string | null
}
export interface ThemeBackgroundHistoryItem {
  id: string
  palette: MacPalette
  fileName: string
  lastUsedAt: number
}

export interface MacWindowAppearance {
  palette: MacPalette
  largeText: boolean
  /** 0–100; 0 is fully reduced transparency. Optional for old query strings. */
  transparency?: number
  /** Kept for old callers and persisted data; equivalent to transparency === 0. */
  reduceTransparency: boolean
}
export interface MacAppearance {
  palette: MacPalette | 'system'
  largeText: boolean
  transparency?: number
  reduceTransparency: boolean
}

function validTransparency(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100
}

export function readTransparency(value: string | null): number | undefined {
  if (value === null || !/^\d{1,3}$/u.test(value)) return undefined
  const percent = Number(value)
  return validTransparency(percent) ? percent : undefined
}

export function isMacAppearance(value: unknown): value is MacAppearance {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<MacAppearance>
  return (candidate.palette === 'system' || MAC_PALETTES.some(id => id === candidate.palette)) &&
    typeof candidate.reduceTransparency === 'boolean' && typeof candidate.largeText === 'boolean' &&
    (candidate.transparency === undefined || validTransparency(candidate.transparency))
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

export function isPalette(value: unknown): value is MacPalette {
  return MAC_PALETTES.some(id => id === value)
}

export function isThemeBackgroundFileName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 69 && value === value.trim() &&
    /^[0-9a-f]{64}\.(?:png|jpg|webp|gif|avif|bmp)$/u.test(value)
}

export function themeBackgroundUrl(fileName: string): string {
  return `${THEME_BACKGROUND_SCHEME}://images/${fileName}`
}

export function isThemeBackground(value: unknown): value is ThemeBackground {
  if (!value || typeof value !== 'object') return false
  const { palette, fileName } = value as Partial<ThemeBackground>
  return isPalette(palette) && (fileName === null || isThemeBackgroundFileName(fileName))
}

export function themeBackgroundSettingKey(palette: MacPalette): string {
  return `mac.themeBackground.${palette}`
}

export function readThemeBackground(store: { getSetting(key: string): string | null }, palette: MacPalette): ThemeBackground | undefined {
  const fileName = store.getSetting(themeBackgroundSettingKey(palette))
  return isThemeBackgroundFileName(fileName) ? { palette, fileName } : undefined
}

export function readMacAppearance(store: { getSetting(key: string): string | null }, legacyTheme: AppTheme): MacAppearance {
  const saved = store.getSetting('mac.palette')
  const palette = saved === 'system' ? saved : MAC_PALETTES.find(id => id === saved) ?? defaultPalette(legacyTheme)
  const transparency = readTransparency(store.getSetting('mac.transparency'))
  const reduceTransparency = transparency !== undefined ? transparency === 0 : store.getSetting('mac.reduceTransparency') === '1'
  return { palette, reduceTransparency, largeText: store.getSetting('mac.largeText') === '1', ...(transparency === undefined ? {} : { transparency }) }
}
