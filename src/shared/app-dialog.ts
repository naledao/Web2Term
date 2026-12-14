import type { MacWindowAppearance } from './mac-appearance'
import type { AppTheme } from './types'

export interface AppDialogOptions {
  message: string
  detail: string
  // The first action is always safe on dismissal, Escape, or failure to render.
  buttons: [cancel: string, accept?: string, alternate?: string]
  tone?: 'warning' | 'danger' | 'question'
  fingerprints?: { previous: string | null; current: string }
}

export interface DialogAppearance extends MacWindowAppearance {
  theme: AppTheme
}

export interface AppDialogApi {
  onShow(listener: (options: AppDialogOptions, appearance: DialogAppearance) => void): void
  onAppearance(listener: (appearance: DialogAppearance) => void): void
  choose(index: number): void
  fit(height: number): void
}
