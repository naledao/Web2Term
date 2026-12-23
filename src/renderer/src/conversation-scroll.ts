interface ScrollSnapshot {
  scrollTop: number
  stickToBottom: boolean
  anchorId?: string
  anchorOffset?: number
}

const STORAGE_PREFIX = 'conversation.scroll.v1.'
const snapshots = new Map<string, ScrollSnapshot>()
const BOTTOM_THRESHOLD = 24

/** A workspace, platform and actual conversation each own their reading position. */
export function conversationScrollKey(sessionId: string, platformId: string, conversationId: string | null): string {
  return JSON.stringify([sessionId, platformId, conversationId])
}

function loadSnapshot(key: string): ScrollSnapshot | null {
  const cached = snapshots.get(key)
  if (cached) return cached
  try {
    const raw = window.localStorage.getItem(STORAGE_PREFIX + key)
    if (!raw) return null
    const value = JSON.parse(raw) as Partial<ScrollSnapshot> | null
    if (!value || !Number.isFinite(value.scrollTop) || Number(value.scrollTop) < 0 || typeof value.stickToBottom !== 'boolean') return null
    const snapshot: ScrollSnapshot = {
      scrollTop: Number(value.scrollTop),
      stickToBottom: value.stickToBottom
    }
    if (typeof value.anchorId === 'string' && Number.isFinite(value.anchorOffset)) {
      snapshot.anchorId = value.anchorId
      snapshot.anchorOffset = value.anchorOffset
    }
    snapshots.set(key, snapshot)
    return snapshot
  } catch {
    return null
  }
}

function saveSnapshot(key: string, snapshot: ScrollSnapshot): void {
  snapshots.set(key, snapshot)
  try {
    // Only coordinates, a message ID and the bottom-follow flag; no message content.
    window.localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(snapshot))
  } catch {
    // The in-memory copy still survives view/session remounts when storage is unavailable.
  }
}

function distanceFromBottom(element: HTMLElement): number {
  return Math.max(0, element.scrollHeight - element.clientHeight - element.scrollTop)
}

function captureSnapshot(element: HTMLElement): ScrollSnapshot {
  const snapshot: ScrollSnapshot = {
    scrollTop: Math.max(0, element.scrollTop),
    stickToBottom: distanceFromBottom(element) <= BOTTOM_THRESHOLD
  }
  if (snapshot.stickToBottom) return snapshot
  const top = element.getBoundingClientRect().top
  const messages = element.querySelectorAll<HTMLElement>('[data-message-id]')
  // Locate the first visible message without measuring every message on each scroll.
  let low = 0, high = messages.length
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (messages[middle].getBoundingClientRect().bottom <= top) low = middle + 1
    else high = middle
  }
  const anchor = messages[low]
  if (anchor) {
    snapshot.anchorId = anchor.dataset.messageId
    snapshot.anchorOffset = anchor.getBoundingClientRect().top - top
  }
  return snapshot
}

/** Bind only after this conversation's messages have loaded. Returns a complete teardown. */
export function attachConversationScroll(
  element: HTMLElement,
  content: HTMLElement,
  key: string,
  onAwayFromBottom: (away: boolean) => void
): { toBottom: () => void; scrollToMessage: (messageId: string) => boolean; dispose: () => void } {
  let snapshot = loadSnapshot(key) ?? { scrollTop: 0, stickToBottom: true }
  let expectedTop: number | null = null
  let programmaticTarget: number | null = null
  let programmaticTimer: number | null = null
  let pendingResize = false
  let layoutFrame: number | null = null
  let saveFrame: number | null = null
  let disposed = false

  const applyPosition = (): void => {
    if (disposed) return
    let target = snapshot.stickToBottom ? element.scrollHeight : snapshot.scrollTop
    if (!snapshot.stickToBottom && snapshot.anchorId !== undefined && snapshot.anchorOffset !== undefined) {
      const anchor = Array.from(element.querySelectorAll<HTMLElement>('[data-message-id]'))
        .find(message => message.dataset.messageId === snapshot.anchorId)
      if (anchor) target = element.scrollTop + anchor.getBoundingClientRect().top - element.getBoundingClientRect().top - snapshot.anchorOffset
    }
    element.scrollTop = Math.max(0, target)
    expectedTop = element.scrollTop
    onAwayFromBottom(distanceFromBottom(element) > BOTTOM_THRESHOLD)
  }
  const onProgrammaticInterrupt = (): void => {
    stopProgrammatic(false)
  }
  const onProgrammaticEnd = (): void => {
    stopProgrammatic(true)
  }
  const stopProgrammatic = (settle: boolean): void => {
    if (programmaticTarget === null && programmaticTimer === null) return
    programmaticTarget = null
    if (programmaticTimer !== null) {
      window.clearTimeout(programmaticTimer)
      programmaticTimer = null
    }
    element.removeEventListener('wheel', onProgrammaticInterrupt)
    element.removeEventListener('touchstart', onProgrammaticInterrupt)
    element.removeEventListener('pointerdown', onProgrammaticInterrupt)
    element.removeEventListener('keydown', onProgrammaticInterrupt)
    element.removeEventListener('scrollend', onProgrammaticEnd)
    const shouldSettle = settle && pendingResize
    pendingResize = false
    if (shouldSettle && !disposed) {
      applyPosition()
      saveSnapshot(key, snapshot)
    }
  }
  const onScroll = (): void => {
    if (disposed) return
    onAwayFromBottom(distanceFromBottom(element) > BOTTOM_THRESHOLD)
    if (programmaticTarget !== null) {
      // Keep the intended destination locked while smooth-scrolling past intermediate frames.
      if (Math.abs(element.scrollTop - programmaticTarget) < 1) {
        expectedTop = element.scrollTop
        stopProgrammatic(true)
      }
      return
    }
    // A restore/resize must not replace the desired anchor with a temporarily clamped one.
    if (expectedTop !== null && Math.abs(element.scrollTop - expectedTop) < 1) return
    expectedTop = null
    snapshot = captureSnapshot(element)
    if (saveFrame === null) saveFrame = window.requestAnimationFrame(() => {
      saveFrame = null
      saveSnapshot(key, snapshot)
    })
  }
  const observer = new ResizeObserver(() => {
    if (disposed) return
    if (programmaticTarget !== null) {
      pendingResize = true
      return
    }
    if (layoutFrame !== null) return
    layoutFrame = window.requestAnimationFrame(() => {
      layoutFrame = null
      applyPosition()
    })
  })

  applyPosition()
  element.addEventListener('scroll', onScroll, { passive: true })
  observer.observe(element)
  // One content wrapper also covers appended messages, markdown and late image loads.
  observer.observe(content)

  return {
    toBottom: () => {
      stopProgrammatic(false)
      if (layoutFrame !== null) {
        window.cancelAnimationFrame(layoutFrame)
        layoutFrame = null
      }
      snapshot = { scrollTop: element.scrollHeight, stickToBottom: true }
      applyPosition()
      saveSnapshot(key, snapshot)
    },
    scrollToMessage: (messageId: string): boolean => {
      if (disposed) return false
      const target = Array.from(element.querySelectorAll<HTMLElement>('[data-message-id]'))
        .find(message => message.dataset.messageId === messageId)
      if (!target) return false
      stopProgrammatic(false)
      if (layoutFrame !== null) {
        window.cancelAnimationFrame(layoutFrame)
        layoutFrame = null
      }
      const viewportRect = element.getBoundingClientRect()
      const targetRect = target.getBoundingClientRect()
      const preferredOffset = Math.min(96, Math.max(24, (element.clientHeight - targetRect.height) / 3))
      const rawTop = element.scrollTop + targetRect.top - viewportRect.top - preferredOffset
      const maxTop = Math.max(0, element.scrollHeight - element.clientHeight)
      const nextTop = Math.min(Math.max(0, rawTop), maxTop)
      const actualAnchorOffset = targetRect.top - viewportRect.top - (nextTop - element.scrollTop)
      const stickToBottom = maxTop - nextTop <= BOTTOM_THRESHOLD
      snapshot = stickToBottom
        ? { scrollTop: nextTop, stickToBottom: true }
        : { scrollTop: nextTop, stickToBottom: false, anchorId: messageId, anchorOffset: actualAnchorOffset }
      saveSnapshot(key, snapshot)
      const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
      if (reducedMotion || Math.abs(element.scrollTop - nextTop) < 1 || typeof element.scrollTo !== 'function') {
        element.scrollTop = nextTop
        expectedTop = element.scrollTop
        onAwayFromBottom(distanceFromBottom(element) > BOTTOM_THRESHOLD)
        return true
      }
      expectedTop = null
      programmaticTarget = nextTop
      element.addEventListener('wheel', onProgrammaticInterrupt, { passive: true })
      element.addEventListener('touchstart', onProgrammaticInterrupt, { passive: true })
      element.addEventListener('pointerdown', onProgrammaticInterrupt, { passive: true })
      element.addEventListener('keydown', onProgrammaticInterrupt)
      element.addEventListener('scrollend', onProgrammaticEnd, { once: true })
      programmaticTimer = window.setTimeout(() => stopProgrammatic(false), 1500)
      element.scrollTo({ top: nextTop, behavior: 'smooth' })
      return true
    },
    dispose: () => {
      disposed = true
      stopProgrammatic(false)
      element.removeEventListener('scroll', onScroll)
      observer.disconnect()
      if (layoutFrame !== null) window.cancelAnimationFrame(layoutFrame)
      if (saveFrame !== null) window.cancelAnimationFrame(saveFrame)
      saveSnapshot(key, snapshot)
    }
  }
}
