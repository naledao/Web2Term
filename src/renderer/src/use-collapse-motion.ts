import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'

export type CollapseMotionPhase = 'collapsing' | 'expanding' | null

export interface CollapseMotionOptions {
  collapsed: boolean
  /** Resets any in-flight animation immediately when switching session or layout preset. */
  resetKey: string
  containerRef: RefObject<HTMLElement | null>
  axis: 'width' | 'height'
  /** Grid track index inside computed `grid-template-columns` or `grid-template-rows`. */
  trackIndex: number
  sizeVar: string
  expandedVar: string
  dataAttr: string
  collapsedSize: number
  measureExpanded: (container: HTMLElement) => number
  durationMs?: number
}

function readTrackSize(element: HTMLElement, axis: 'width' | 'height', index: number): number | null {
  const value = axis === 'width'
    ? getComputedStyle(element).gridTemplateColumns
    : getComputedStyle(element).gridTemplateRows
  const token = value.trim().split(/\s+/)[index]
  const size = token ? Number.parseFloat(token) : Number.NaN
  return Number.isFinite(size) ? size : null
}

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

/**
 * Animates a CSS grid sidebar track only during explicit expand/collapse toggles,
 * leaving window resizes, layout preset switches, and pointer drags immediate.
 */
export function useCollapseMotion(options: CollapseMotionOptions): {
  phase: CollapseMotionPhase
  cancel(): void
} {
  const { collapsed, resetKey, containerRef, axis, trackIndex, sizeVar, expandedVar, dataAttr, collapsedSize, durationMs = 240 } = options
  const [prevResetKey, setPrevResetKey] = useState(resetKey)
  const [prevCollapsed, setPrevCollapsed] = useState(collapsed)
  const [phase, setPhase] = useState<CollapseMotionPhase>(null)

  const frameRef = useRef<number | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cleanupRef = useRef<(() => void) | null>(null)
  const animatingAttrRef = useRef<CollapseMotionPhase>(null)
  const measureExpandedRef = useRef(options.measureExpanded)
  measureExpandedRef.current = options.measureExpanded

  // Derive the transition phase synchronously on the toggle render so collapsing
  // content never unmounts for a blank frame before layout effects run.
  if (prevResetKey !== resetKey) {
    setPrevResetKey(resetKey)
    setPrevCollapsed(collapsed)
    if (phase !== null) setPhase(null)
  } else if (prevCollapsed !== collapsed) {
    setPrevCollapsed(collapsed)
    setPhase(prefersReducedMotion() ? null : collapsed ? 'collapsing' : 'expanding')
  }

  const clearScheduled = useCallback((): void => {
    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current)
      frameRef.current = null
    }
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    cleanupRef.current?.()
    cleanupRef.current = null
  }, [])

  const clearStyles = useCallback((container: HTMLElement | null): void => {
    animatingAttrRef.current = null
    if (!container) return
    container.removeAttribute(dataAttr)
    container.style.transition = ''
    container.style.removeProperty(sizeVar)
    container.style.removeProperty(expandedVar)
  }, [dataAttr, sizeVar, expandedVar])

  const cancel = useCallback((): void => {
    clearScheduled()
    clearStyles(containerRef.current)
    setPhase(null)
  }, [clearScheduled, clearStyles, containerRef])

  useLayoutEffect(() => {
    const container = containerRef.current
    if (!phase || !container || prefersReducedMotion()) {
      clearScheduled()
      clearStyles(container)
      if (phase !== null) setPhase(null)
      return
    }

    // Read the live interpolated track size before resetting styles so rapid toggles reverse seamlessly.
    const expandedSize = Math.max(collapsedSize, Math.round(measureExpandedRef.current(container)))
    const liveSize = animatingAttrRef.current ? readTrackSize(container, axis, trackIndex) : null
    const startSize = liveSize ?? (phase === 'collapsing' ? expandedSize : collapsedSize)
    const endSize = phase === 'collapsing' ? collapsedSize : expandedSize

    clearScheduled()
    if (Math.abs(endSize - startSize) < 0.5) {
      clearStyles(container)
      setPhase(null)
      return
    }

    const prop = axis === 'width' ? 'grid-template-columns' : 'grid-template-rows'
    animatingAttrRef.current = phase
    container.style.transition = 'none'
    container.setAttribute(dataAttr, phase)
    container.style.setProperty(expandedVar, `${expandedSize}px`)
    container.style.setProperty(sizeVar, `${startSize}px`)
    // Commit the start track size before enabling the transition on the next frame.
    void container.getBoundingClientRect()
    container.style.transition = ''

    const finish = (): void => {
      clearScheduled()
      clearStyles(container)
      setPhase(null)
    }

    const onEnd = (event: TransitionEvent): void => {
      if (event.target === container && event.propertyName === prop) finish()
    }
    container.addEventListener('transitionend', onEnd)
    cleanupRef.current = () => container.removeEventListener('transitionend', onEnd)

    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null
      container.style.setProperty(sizeVar, `${endSize}px`)
      timerRef.current = setTimeout(finish, durationMs + 100)
    })

    return clearScheduled
  }, [phase, resetKey, collapsed, axis, trackIndex, sizeVar, expandedVar, dataAttr, collapsedSize, durationMs, containerRef, clearScheduled, clearStyles])

  useLayoutEffect(() => () => {
    clearScheduled()
    clearStyles(containerRef.current)
  }, [clearScheduled, clearStyles, containerRef])

  return { phase, cancel }
}
