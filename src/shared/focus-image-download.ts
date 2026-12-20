export interface FocusImageTarget {
  sourceMessageId: string
  previewSource: string
}

export const MAX_FOCUS_IMAGE_BYTES = 25 * 1024 * 1024

export type FocusImageDownloadFailure = 'invalid' | 'busy' | 'cancelled' | 'unavailable' | 'timeout' | 'too-large'
export type FocusImageDownloadResult = { outcome: 'ok'; mime: string; bytes: Uint8Array } | { outcome: FocusImageDownloadFailure }

export function isGeneratedImageTurn(value: unknown): value is string {
  return typeof value === 'string' && /^image-turn:[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value)
}

export function validFocusImageTarget(value: unknown): value is FocusImageTarget {
  if (!value || typeof value !== 'object') return false
  const { sourceMessageId, previewSource } = value as Partial<FocusImageTarget>
  if (!isGeneratedImageTurn(sourceMessageId) || typeof previewSource !== 'string' || previewSource.length > 125000) return false
  if (/^data:image\/(?:png|webp);base64,[a-z\d+/]+={0,2}$/i.test(previewSource)) return true
  try {
    const url = new URL(previewSource)
    return url.href === previewSource && url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      (url.hostname === 'chatgpt.com' && url.pathname.startsWith('/backend-api/') || /(?:^|\.)oaiusercontent\.com$/.test(url.hostname))
  } catch { return false }
}
