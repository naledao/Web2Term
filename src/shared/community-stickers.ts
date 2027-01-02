import {
  COMMUNITY_CHAT_MAX_FILE_BYTES,
  type CommunityChatAttachment,
  type CommunityChatMessage
} from './community-chat'

export const CHINESE_BQB_BASE_URL = 'https://zhaoolee.com/ChineseBQB/'
export const CHINESE_BQB_MEDIA_PREFIX = `${CHINESE_BQB_BASE_URL}media/`
export const CHINESE_BQB_THUMBS_PREFIX = `${CHINESE_BQB_BASE_URL}thumbs/`
export const CHINESE_BQB_REPO_URL = 'https://github.com/zhaoolee/ChineseBQB'

export const COMMUNITY_STICKER_DEFAULT_LIMIT = 60
export const COMMUNITY_STICKER_MAX_LIMIT = 120
export const COMMUNITY_STICKER_RECENT_MAX = 24
export const COMMUNITY_STICKER_FAVORITE_MAX = 60

export interface CommunityStickerItem {
  id: string
  name: string
  label: string
  url: string
  thumbUrl: string
  mimeType: string
  bytes: number
  width: number
  height: number
  animated: boolean
  categorySlug?: string
  categoryTitle?: string
}

export interface CommunityStickerCategory {
  slug: string
  number: string
  title: string
  count: number
  coverUrl: string
  coverThumbUrl: string
  coverAnimated: boolean
}

export interface CommunityStickerCatalogSummary {
  total: number
  animated: number
  categories: CommunityStickerCategory[]
  stale?: boolean
}

export interface CommunityStickerListQuery {
  categorySlug?: string
  query?: string
  offset?: number
  limit?: number
}

export interface CommunityStickerPage {
  items: CommunityStickerItem[]
  total: number
  offset: number
  hasMore: boolean
  stale?: boolean
}

const MIME_BY_EXT: Record<string, string> = {
  gif: 'image/gif',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jfif: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp'
}

const SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/
const RELATIVE_SEGMENT_PATTERN = /^[a-zA-Z0-9._-]+$/

export function stickerMimeTypeFromPath(filePath: string): string | null {
  const trimmed = filePath.trim()
  const dot = trimmed.lastIndexOf('.')
  if (dot <= 0 || dot === trimmed.length - 1) return null
  const ext = trimmed.slice(dot + 1).toLowerCase()
  return MIME_BY_EXT[ext] ?? null
}

export function isValidStickerSlug(slug: string): boolean {
  return typeof slug === 'string' && SLUG_PATTERN.test(slug)
}

export function isValidStickerRelativePath(raw: string, prefix: 'media/' | 'thumbs/'): boolean {
  if (typeof raw !== 'string') return false
  const trimmed = raw.trim()
  if (!trimmed.startsWith(prefix) || trimmed.length <= prefix.length || trimmed.length > 256) return false
  const rest = trimmed.slice(prefix.length)
  if (rest.includes('/') || rest.includes('\\') || rest.includes('..')) return false
  if (!RELATIVE_SEGMENT_PATTERN.test(rest)) return false
  return stickerMimeTypeFromPath(rest) !== null
}

export function buildStickerAssetUrl(relativePath: string, prefix: 'media/' | 'thumbs/'): string | null {
  if (!isValidStickerRelativePath(relativePath, prefix)) return null
  return `${CHINESE_BQB_BASE_URL}${relativePath.trim()}`
}

export function isCommunityStickerUrl(url: string): boolean {
  if (typeof url !== 'string' || !url.startsWith(CHINESE_BQB_MEDIA_PREFIX)) return false
  const relative = `media/${url.slice(CHINESE_BQB_MEDIA_PREFIX.length)}`
  return isValidStickerRelativePath(relative, 'media/')
}

export function isCommunityStickerThumbUrl(url: string): boolean {
  if (typeof url !== 'string') return false
  if (url.startsWith(CHINESE_BQB_THUMBS_PREFIX)) {
    const relative = `thumbs/${url.slice(CHINESE_BQB_THUMBS_PREFIX.length)}`
    return isValidStickerRelativePath(relative, 'thumbs/')
  }
  return isCommunityStickerUrl(url)
}

export function deriveStickerThumbUrl(mediaUrl: string): string {
  if (!isCommunityStickerUrl(mediaUrl)) return mediaUrl
  const fileName = mediaUrl.slice(CHINESE_BQB_MEDIA_PREFIX.length)
  const dot = fileName.lastIndexOf('.')
  if (dot <= 0) return mediaUrl
  return `${CHINESE_BQB_THUMBS_PREFIX}${fileName.slice(0, dot)}.webp`
}

export function isStickerOnlyMessage(
  message: Pick<CommunityChatMessage, 'content' | 'attachments' | 'deleted'> | null | undefined
): boolean {
  if (!message || message.deleted) return false
  if (message.content.trim().length > 0) return false
  if (message.attachments.length !== 1) return false
  const [att] = message.attachments
  return att.kind === 'image' && isCommunityStickerUrl(att.url)
}

export function findPrimaryStickerAttachment(
  message: Pick<CommunityChatMessage, 'attachments' | 'deleted'> | null | undefined
): CommunityChatAttachment | null {
  if (!message || message.deleted) return null
  for (const att of message.attachments) {
    if (att.kind === 'image' && isCommunityStickerUrl(att.url)) {
      return att
    }
  }
  return null
}

export function stickerToAttachment(sticker: CommunityStickerItem): CommunityChatAttachment {
  return {
    url: sticker.url,
    name: sticker.name.slice(0, 255) || 'sticker.gif',
    mimeType: sticker.mimeType || stickerMimeTypeFromPath(sticker.url) || 'image/gif',
    size: Math.min(Math.max(1, Math.trunc(sticker.bytes)), COMMUNITY_CHAT_MAX_FILE_BYTES),
    kind: 'image'
  }
}

export function attachmentToStickerItem(att: CommunityChatAttachment): CommunityStickerItem | null {
  if (att.kind !== 'image' || !isCommunityStickerUrl(att.url)) return null
  const mimeType = stickerMimeTypeFromPath(att.url) ?? (att.mimeType.startsWith('image/') && att.mimeType !== 'image/svg+xml' ? att.mimeType : null)
  if (!mimeType) return null
  const bytes = Number.isSafeInteger(att.size) && att.size > 0 && att.size <= COMMUNITY_CHAT_MAX_FILE_BYTES ? att.size : 1
  const fileName = att.url.slice(CHINESE_BQB_MEDIA_PREFIX.length)
  const dot = fileName.lastIndexOf('.')
  const stem = dot > 0 ? fileName.slice(0, dot) : fileName
  const displayName = att.name.trim() || fileName
  const labelDot = displayName.lastIndexOf('.')
  const label = labelDot > 0 ? displayName.slice(0, labelDot) : displayName
  return {
    id: stem.slice(0, 24),
    name: displayName.slice(0, 255),
    label: label.slice(0, 128) || displayName.slice(0, 128),
    url: att.url,
    thumbUrl: deriveStickerThumbUrl(att.url),
    mimeType,
    bytes,
    width: 0,
    height: 0,
    animated: mimeType === 'image/gif'
  }
}

export function sanitizeStoredStickers(raw: unknown, maxItems: number): CommunityStickerItem[] {
  if (!Array.isArray(raw) || maxItems <= 0) return []
  const seen = new Set<string>()
  const result: CommunityStickerItem[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const row = entry as Record<string, unknown>
    const url = typeof row.url === 'string' ? row.url.trim() : ''
    if (!isCommunityStickerUrl(url) || seen.has(url)) continue
    const thumbRaw = typeof row.thumbUrl === 'string' ? row.thumbUrl.trim() : ''
    const thumbUrl = isCommunityStickerThumbUrl(thumbRaw) ? thumbRaw : deriveStickerThumbUrl(url)
    const mimeType = stickerMimeTypeFromPath(url)
    if (!mimeType) continue
    const bytes = typeof row.bytes === 'number' && Number.isSafeInteger(row.bytes) && row.bytes > 0 && row.bytes <= COMMUNITY_CHAT_MAX_FILE_BYTES
      ? row.bytes
      : 1
    const name = typeof row.name === 'string' && row.name.trim() ? row.name.trim().slice(0, 255) : url.slice(CHINESE_BQB_MEDIA_PREFIX.length)
    const label = typeof row.label === 'string' && row.label.trim() ? row.label.trim().slice(0, 128) : name.slice(0, 128)
    const id = typeof row.id === 'string' && row.id.trim() ? row.id.trim().slice(0, 64) : url.slice(CHINESE_BQB_MEDIA_PREFIX.length, CHINESE_BQB_MEDIA_PREFIX.length + 24)
    const width = typeof row.width === 'number' && Number.isFinite(row.width) && row.width >= 0 ? Math.trunc(row.width) : 0
    const height = typeof row.height === 'number' && Number.isFinite(row.height) && row.height >= 0 ? Math.trunc(row.height) : 0
    const animated = typeof row.animated === 'boolean' ? row.animated : mimeType === 'image/gif'
    const categorySlug = typeof row.categorySlug === 'string' && isValidStickerSlug(row.categorySlug) ? row.categorySlug : undefined
    const categoryTitle = typeof row.categoryTitle === 'string' && row.categoryTitle.trim() ? row.categoryTitle.trim().slice(0, 64) : undefined
    seen.add(url)
    result.push({
      id,
      name,
      label,
      url,
      thumbUrl,
      mimeType,
      bytes,
      width,
      height,
      animated,
      ...(categorySlug ? { categorySlug } : {}),
      ...(categoryTitle ? { categoryTitle } : {})
    })
    if (result.length >= maxItems) break
  }
  return result
}
