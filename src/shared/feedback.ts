export const FEEDBACK_CATEGORIES = ['bug', 'feature', 'improvement', 'other'] as const
export type FeedbackCategory = typeof FEEDBACK_CATEGORIES[number]
export const FEEDBACK_CATEGORY_LABELS: Record<FeedbackCategory, string> = {
  bug: 'Bug / 问题',
  feature: '新功能建议',
  improvement: '体验优化',
  other: '其他'
}
/** Counted in Unicode code points, the same way the backend counts. */
export const FEEDBACK_MAX_CHARS = 5000
export const FEEDBACK_MAX_ATTACHMENTS = 6
export const FEEDBACK_MAX_FILE_BYTES = 20 * 1024 * 1024

export interface FeedbackUploadDraft {
  uploadId: string
  accountKey: string
  name: string
  mimeType: string
  data: Uint8Array
}

export interface FeedbackAttachment { name: string; size: number; url: string }

export function feedbackAttachments(value: unknown): FeedbackAttachment[] {
  if (!Array.isArray(value)) return []
  const files: FeedbackAttachment[] = []
  for (const file of value.slice(0, FEEDBACK_MAX_ATTACHMENTS)) {
    if (!file || typeof file.name !== 'string' || !file.name || file.name.length > 255 ||
      !Number.isSafeInteger(file.size) || file.size <= 0 || file.size > FEEDBACK_MAX_FILE_BYTES ||
      typeof file.url !== 'string' || !/^https?:\/\//i.test(file.url)) continue
    try {
      const url = new URL(file.url)
      if (!url.username && !url.password) files.push({ name: file.name, size: file.size, url: url.href })
    } catch { /* A bad link must not hide the rest of the feedback. */ }
  }
  return files
}

export const FEEDBACK_EMAIL_MAX_CHARS = 254
/** Deliberately loose: one @, no spaces, a dot in the domain. The backend applies the same rule. */
export const FEEDBACK_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
export const isFeedbackEmail = (value: string): boolean => value.length <= FEEDBACK_EMAIL_MAX_CHARS && FEEDBACK_EMAIL_PATTERN.test(value)

/** Backend status codes: 0 pending, 1 in progress, 2 resolved, 3 closed. */
export const FEEDBACK_STATUS_LABELS: Record<number, string> = { 0: '待处理', 1: '处理中', 2: '已解决', 3: '已关闭' }

/** `email` is optional; empty means "use my login email". */
export interface FeedbackDraft { category: FeedbackCategory; content: string; email?: string; attachmentIds?: string[] }
export interface FeedbackItem {
  attachments: FeedbackAttachment[]
  id: string
  category: FeedbackCategory
  content: string
  email: string
  appVersion: string
  platform: string
  status: number
  createdAt: number
  updatedAt: number
}
export interface FeedbackPageRequest { limit?: number; offset?: number }
export interface FeedbackPage { items: FeedbackItem[]; total: number; limit: number; offset: number }
/** `loginRequired` tells the panel to switch to the sign-in form instead of showing a plain error. */
export type FeedbackResult<T> = { ok: true; value: T } | { ok: false; message: string; loginRequired?: boolean; attachmentsInvalid?: boolean }
