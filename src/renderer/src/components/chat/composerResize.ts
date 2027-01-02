export const COMPOSER_MIN_HEIGHT = 42
export const COMPOSER_AUTO_MAX_HEIGHT = 200
export const COMPOSER_MIN_LIST_HEIGHT = 120
export const COMPOSER_MAX_RATIO = 0.6
export const COMPOSER_RESET_SNAP_PX = 4

export interface ComposerMaxHeightInput {
  chatHeight: number
  headerHeight: number
  composerChromeHeight: number
}

export interface ResolveComposerHeightInput {
  contentHeight: number
  manualHeight: number | null
  maxHeight: number
}

export interface ResolvedComposerHeight {
  height: number
  scrollable: boolean
}

export function computeComposerMaxHeight({
  chatHeight,
  headerHeight,
  composerChromeHeight
}: ComposerMaxHeightInput): number {
  if (!Number.isFinite(chatHeight) || chatHeight <= 0) {
    return COMPOSER_AUTO_MAX_HEIGHT
  }
  const safeHeader = Number.isFinite(headerHeight) && headerHeight > 0 ? headerHeight : 0
  const safeChrome = Number.isFinite(composerChromeHeight) && composerChromeHeight > 0 ? composerChromeHeight : 0
  const available = Math.floor(chatHeight - safeHeader - safeChrome - COMPOSER_MIN_LIST_HEIGHT)
  const ratioCap = Math.floor(chatHeight * COMPOSER_MAX_RATIO)
  return Math.max(COMPOSER_MIN_HEIGHT, Math.min(available, ratioCap))
}

export function clampManualComposerHeight(height: number, maxHeight: number): number {
  const effectiveMax = Math.max(COMPOSER_MIN_HEIGHT, Math.floor(maxHeight))
  if (!Number.isFinite(height)) return COMPOSER_MIN_HEIGHT
  return Math.round(Math.min(effectiveMax, Math.max(COMPOSER_MIN_HEIGHT, height)))
}

export function shouldResetManualComposerHeight(manualHeight: number | null, contentHeight: number): boolean {
  if (manualHeight === null) return false
  return (
    manualHeight <= COMPOSER_MIN_HEIGHT + COMPOSER_RESET_SNAP_PX &&
    contentHeight <= COMPOSER_MIN_HEIGHT + COMPOSER_RESET_SNAP_PX
  )
}

export function resolveComposerHeight({
  contentHeight,
  manualHeight,
  maxHeight
}: ResolveComposerHeightInput): ResolvedComposerHeight {
  const effectiveMax = Math.max(COMPOSER_MIN_HEIGHT, Math.floor(maxHeight))
  const safeContent = Number.isFinite(contentHeight) ? Math.ceil(contentHeight) : COMPOSER_MIN_HEIGHT

  if (manualHeight !== null) {
    const height = clampManualComposerHeight(manualHeight, effectiveMax)
    return {
      height,
      scrollable: safeContent > height
    }
  }

  const autoCap = Math.min(COMPOSER_AUTO_MAX_HEIGHT, effectiveMax)
  const natural = Math.max(COMPOSER_MIN_HEIGHT, safeContent)
  const height = Math.min(autoCap, natural)
  return {
    height,
    scrollable: safeContent > height
  }
}
