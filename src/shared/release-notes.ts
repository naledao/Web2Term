export const RELEASE_NOTE_PLATFORMS = ['windows', 'macos', 'all'] as const
export type ReleaseNotePlatform = typeof RELEASE_NOTE_PLATFORMS[number]
export const RELEASE_NOTE_PLATFORM_LABELS: Record<ReleaseNotePlatform, string> = {
  windows: 'Windows', macos: 'macOS', all: '全平台'
}
export const isReleaseNotePlatform = (value: unknown): value is ReleaseNotePlatform =>
  typeof value === 'string' && (RELEASE_NOTE_PLATFORMS as readonly string[]).includes(value)

export interface ReleaseNoteSummary {
  platform: ReleaseNotePlatform
  id: string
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
/** Every note visible to the platform and published at or before `readAt` (server time) is read for this machine. */
export interface ReleaseNotesReadAll { markedCount: number; readAt: number }
export type ReleaseNotesResult<T> = { ok: true; source: string; value: T } | { ok: false; source: string; message: string }
