export const RELEASE_NOTE_PLATFORMS = ['macos', 'windows', 'all'] as const
export type ReleaseNotePlatform = typeof RELEASE_NOTE_PLATFORMS[number]
export const RELEASE_NOTE_PLATFORM_LABELS: Record<ReleaseNotePlatform, string> = { macos: 'macOS', windows: 'Windows', all: '全平台' }
export const isReleaseNotePlatform = (value: unknown): value is ReleaseNotePlatform =>
  RELEASE_NOTE_PLATFORMS.some(platform => platform === value)

/** Only responses from older backends omit the platform. Never default a write. */
export function readReleaseNotePlatform(value: unknown): ReleaseNotePlatform | null {
  if (value === undefined) return 'all'
  return isReleaseNotePlatform(value) ? value : null
}

export interface ReleaseNoteSummary {
  id: string
  platform: ReleaseNotePlatform
  version: string
  title: string
  publishedAt: number
  isRead: boolean
  readAt: number | null
}

export interface ReleaseNoteDetail extends ReleaseNoteSummary { contentHtml: string }
export interface ReleaseNotesPage {
  items: ReleaseNoteSummary[]
  total: number
  unreadCount: number
  limit: number
  offset: number
}
export interface ReleaseNotesPageRequest { limit?: number; offset?: number }
export interface ReleaseNoteRequest { id: string; source: string }
export interface ReleaseNoteRead { id: string; readAt: number }
export interface ReleaseNotesReadAllRequest { source: string }
/** All notes visible on this platform at `readAt` (server time) are read for this machine. */
export interface ReleaseNotesReadAll { markedCount: number; readAt: number }
export type ReleaseNotesResult<T> = { ok: true; source: string; value: T } | { ok: false; source: string; message: string }
