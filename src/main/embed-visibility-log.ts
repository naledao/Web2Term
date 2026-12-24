import { appendFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const MAX_LOG_BYTES = 2 * 1024 * 1024
let currentLog: { path: string; bytes: number } | null = null
let sequence = 0

export interface VisibilityBoundsLike {
  x: number
  y: number
  width: number
  height: number
}

export function roundBounds(bounds: VisibilityBoundsLike | null | undefined): VisibilityBoundsLike | null {
  if (!bounds) return null
  return {
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: Math.round(bounds.width),
    height: Math.round(bounds.height)
  }
}

export function sameBounds(a: VisibilityBoundsLike | null | undefined, b: VisibilityBoundsLike | null | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

/**
 * Metadata-only trace for native embed visibility/bounds and `.stage__hint` regressions.
 * Never logs URLs, page text, titles, conversation content, or file paths.
 */
export function writeEmbedVisibilityDiagnostic(event: string, details: Record<string, unknown> = {}): string | null {
  try {
    const now = new Date().toISOString()
    const line = `${now} ${JSON.stringify({ seq: ++sequence, event, ...details })}\n`
    const bytes = Buffer.byteLength(line, 'utf8')
    if (!currentLog || currentLog.bytes + bytes > MAX_LOG_BYTES) {
      const directory = join(tmpdir(), 'gpt-login-diag')
      mkdirSync(directory, { recursive: true })
      const fileName = `embed-visibility-${now.replace(/[:.]/g, '-')}-${process.pid}.log`
      currentLog = { path: join(directory, fileName), bytes: 0 }
    }
    appendFileSync(currentLog.path, line, 'utf8')
    currentLog.bytes += bytes
    return currentLog.path
  } catch {
    // Diagnostic logging must never interfere with view visibility or rendering.
    return null
  }
}

const RENDERER_EVENTS = new Set([
  'renderer-app-mount',
  'renderer-app-unmount',
  'renderer-bounds-report',
  'renderer-bounds-cleanup',
  'renderer-set-embed-visible',
  'renderer-stage-state'
])

const BOOL_FIELDS = [
  'stageHintVisible',
  'hasSnapshot',
  'isLoading',
  'showGoogleSignInNotice',
  'showFocusView',
  'showLocalView',
  'isFocusView',
  'placeholderToggle',
  'chatSurfaceVisible',
  'nativeEmbedVisible',
  'sshDialogOpen',
  'hasSlot'
] as const

const NUM_FIELDS = ['x', 'y', 'width', 'height'] as const

function safeToken(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null
  return value.length <= maxLength && /^[a-zA-Z0-9_:,.-]*$/.test(value) ? value : null
}

export function visibilitySessionId(value: unknown): string | null {
  return safeToken(value, 128)
}

/** Strict whitelist for renderer-originated embed visibility diagnostics. */
export function sanitizeRendererEmbedVisibilityDiag(payload: unknown): { event: string; details: Record<string, unknown> } | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  const input = payload as Record<string, unknown>
  if (typeof input.event !== 'string' || !RENDERER_EVENTS.has(input.event)) return null
  const details: Record<string, unknown> = {}
  const sessionId = visibilitySessionId(input.sessionId)
  if (sessionId !== null) details.sessionId = sessionId
  const platformId = safeToken(input.platformId, 40)
  if (platformId !== null) details.platformId = platformId
  const layout = safeToken(input.layout, 40)
  if (layout !== null) details.layout = layout
  const leavingView = safeToken(input.leavingView, 40)
  if (leavingView !== null) details.leavingView = leavingView
  const blockers = safeToken(input.blockers, 320)
  if (blockers !== null) details.blockers = blockers
  for (const key of BOOL_FIELDS) {
    if (typeof input[key] === 'boolean') details[key] = input[key]
  }
  for (const key of NUM_FIELDS) {
    const value = input[key]
    if (typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 100000) {
      details[key] = Math.round(value)
    }
  }
  return { event: input.event, details }
}
