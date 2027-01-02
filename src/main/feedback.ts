import { FEEDBACK_CATEGORIES, FEEDBACK_MAX_CHARS, FEEDBACK_MAX_ATTACHMENTS, FEEDBACK_MAX_FILE_BYTES, feedbackAttachments, isFeedbackEmail } from '../shared/feedback'
import type { FeedbackCategory, FeedbackItem, FeedbackPage, FeedbackPageRequest, FeedbackResult } from '../shared/feedback'
import type { BackendAuthState } from '../shared/types'
import type { BackendConnectionCredentials } from './backend-auth'
import { buildMultipartBody } from './multipart-upload'
import type { softwareUploadWithProgress } from './software-network'

const attachmentId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{16,128}$/.test(value)
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const API = '/api/v1/feedback'
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024
const MIN_INTERVAL_MS = 5_000

class FeedbackError extends Error {
  constructor(message: string, readonly loginRequired = false, readonly attachmentsInvalid = false) { super(message) }
}

interface FeedbackContext {
  auth: BackendAuthState
  credentials: BackendConnectionCredentials | null
  machineId: string
  appVersion: string
  platform: string
}

const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const invalid = (): never => { throw new FeedbackError('反馈服务响应格式异常，请稍后重试。') }

function item(value: unknown): FeedbackItem {
  const row = object(value)
  const id = typeof row.id === 'number' && integer(row.id) && row.id > 0 ? String(row.id) : typeof row.id === 'string' && /^[1-9]\d{0,18}$/.test(row.id) ? row.id : invalid()
  if (typeof row.category !== 'string' || !(FEEDBACK_CATEGORIES as readonly string[]).includes(row.category) ||
    typeof row.content !== 'string' || [...row.content].length > FEEDBACK_MAX_CHARS || typeof row.email !== 'string' || row.email.length > 254 ||
    typeof row.appVersion !== 'string' || row.appVersion.length > 64 || typeof row.platform !== 'string' || row.platform.length > 128 ||
    !integer(row.status) || row.status > 9 || !integer(row.createdAt) || !integer(row.updatedAt)) return invalid()
  return { id, attachments: feedbackAttachments(row.attachments), category: row.category as FeedbackCategory, content: row.content, email: row.email, appVersion: row.appVersion,
    platform: row.platform, status: row.status, createdAt: row.createdAt, updatedAt: row.updatedAt }
}

/**
 * Signed-in feedback API. The access token stays in the main process.
 *   POST {backend}/api/v1/feedback/attachments → temporary attachment ID
 *   POST {backend}/api/v1/feedback → 201 item
 *   GET  {backend}/api/v1/feedback?limit&offset                                                  → 200 page
 */
export class FeedbackService {
  private readonly uploads = new Map<string, AbortController>()
  private sending = false
  private lastSentAt = 0
  constructor(private readonly context: () => FeedbackContext, private readonly request: typeof fetch = fetch,
    private readonly onAuthRejected?: (credentials: BackendConnectionCredentials) => void) {}

  private signedIn(): { state: FeedbackContext; credentials: BackendConnectionCredentials } {
    const state = this.context()
    if (!state.credentials) {
      throw new FeedbackError(state.auth.status === 'expired' ? '登录已过期，请重新登录。' : '请先登录后再使用反馈。', true)
    }
    return { state, credentials: state.credentials }
  }

  private async send(credentials: BackendConnectionCredentials, path: string, init: { method: 'GET' | 'POST'; body?: string }, expected: number): Promise<unknown> {
    let response: Response
    try {
      response = await this.request(credentials.backendUrl.replace(/\/$/u, '') + API + path, {
        method: init.method, redirect: 'manual', credentials: 'omit', cache: 'no-store',
        headers: { Accept: 'application/json', Authorization: `Bearer ${credentials.accessToken}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
        ...(init.body ? { body: init.body } : {}),
        signal: AbortSignal.timeout(20_000)
      })
    } catch { throw new FeedbackError('无法连接反馈服务或请求超时，请稍后重试。') }
    return this.parse(credentials, response.status, await this.read(response), expected)
  }

  private parse(credentials: BackendConnectionCredentials, status: number, text: string, expected: number, uploading = false): unknown {
    if (status !== expected) {
      let body: Record<string, unknown> = {}
      try { body = object(JSON.parse(text)) } catch { /* status text below */ }
      const message = typeof body.message === 'string' && body.message.length <= 200 ? body.message : ''
      if (status === 400 && body.code === 'INVALID_FEEDBACK_ATTACHMENT') {
        throw new FeedbackError('附件无效或已过期，请重新上传。', false, true)
      }
      if (status === 401) {
        this.onAuthRejected?.(credentials)
        throw new FeedbackError('登录已失效，请重新登录。', true)
      }
      if (uploading) {
        if (status === 404 || status === 405) throw new FeedbackError('后端暂不支持反馈附件，请更新后端。')
        if (status === 413) throw new FeedbackError('附件超过上传大小限制。')
        throw new FeedbackError(message || '上传附件失败，请重试。')
      }
      throw new FeedbackError(
        status >= 300 && status < 400 ? '后端返回了重定向，请在设置中填写最终服务地址。' :
          status === 404 || status === 405 ? '后端尚未提供反馈接口，请更新后端服务。' :
            status === 403 ? (message || '当前账号无法提交反馈。') :
              status === 413 ? '反馈内容过长，请精简后重试。' :
                status === 429 ? (message || '提交太频繁了，请稍后再试。') :
                  status === 400 ? (message || '反馈内容未通过校验，请检查后重试。') : '反馈服务暂时不可用，请稍后重试。')
    }
    try { return JSON.parse(text) as unknown } catch { return invalid() }
  }

  private async read(response: Response): Promise<string> {
    const reader = response.body?.getReader()
    if (!reader) return ''
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      for (;;) {
        const part = await reader.read()
        if (part.done) break
        size += part.value.byteLength
        if (size > MAX_RESPONSE_BYTES) { await reader.cancel(); return invalid() }
        chunks.push(part.value)
      }
    } catch (error) {
      if (error instanceof FeedbackError) throw error
      throw new FeedbackError('反馈服务响应读取失败，请重试。')
    } finally { reader.releaseLock() }
    return Buffer.concat(chunks).toString('utf8')
  }

  private fail(error: unknown, fallback: string): { ok: false; message: string; loginRequired?: boolean; attachmentsInvalid?: boolean } {
    if (error instanceof FeedbackError) return { ok: false, message: error.message, ...(error.loginRequired ? { loginRequired: true } : {}),
      ...(error.attachmentsInvalid ? { attachmentsInvalid: true } : {}) }
    return { ok: false, message: fallback }
  }

  cancelUpload(uploadId: string): void {
    this.uploads.get(uploadId)?.abort()
  }

  async upload(input: unknown, upload: typeof softwareUploadWithProgress,
    onProgress: (progress: { uploadId: string; percent: number }) => void): Promise<FeedbackResult<string>> {
    const { name, mimeType, data, uploadId, accountKey } = object(input)
    const controller = new AbortController()
    try {
      const { state, credentials } = this.signedIn()
      if (accountKey !== `${state.auth.backendUrl}|${state.auth.user?.publicId ?? ''}`) throw new FeedbackError('账号已切换，请重新选择附件。')
      if (typeof uploadId !== 'string' || !UUID.test(uploadId) || typeof name !== 'string' || !name.trim() ||
        Buffer.byteLength(name) > 255 || /[\\/\x00-\x1f\x7f]/.test(name)) throw new FeedbackError('文件名无效或过长。')
      if (!(data instanceof Uint8Array) || !data.byteLength) throw new FeedbackError('不能上传空文件。')
      if (data.byteLength > FEEDBACK_MAX_FILE_BYTES) throw new FeedbackError('单个文件不能超过 20 MB。')
      const type = typeof mimeType === 'string' && mimeType.length <= 128 ? mimeType : ''
      const { body, contentType } = buildMultipartBody([{ name, data, mimeType: type }])
      if (this.uploads.has(uploadId)) throw new FeedbackError('附件正在上传。')
      this.uploads.set(uploadId, controller)
      const response = await upload(credentials.backendUrl.replace(/\/$/u, '') + API + '/attachments?stream=1', {
        Accept: 'application/x-ndjson, application/json',
        Authorization: `Bearer ${credentials.accessToken}`,
        'Content-Type': contentType
      }, body, ({ percent }) => onProgress({ uploadId, percent }), 120_000, MAX_RESPONSE_BYTES, controller.signal)
      const { attachments } = object(this.parse(credentials, response.status, response.bodyText, 200, true))
      if (!Array.isArray(attachments) || attachments.length !== 1 || !attachmentId(attachments[0]?.id)) return invalid()
      return { ok: true, value: attachments[0].id }
    } catch (error) { return this.fail(error, '上传失败，请检查网络后重试。') }
    finally {
      if (typeof uploadId === 'string' && this.uploads.get(uploadId) === controller) this.uploads.delete(uploadId)
    }
  }

  async submit(input: unknown): Promise<FeedbackResult<FeedbackItem>> {
    try {
      const draft = object(input)
      const category = draft.category
      if (typeof category !== 'string' || !(FEEDBACK_CATEGORIES as readonly string[]).includes(category)) throw new FeedbackError('请选择反馈类型。')
      if (typeof draft.content !== 'string') throw new FeedbackError('请填写反馈内容。')
      const content = draft.content.replace(/\r\n?/g, '\n').trim()
      if (!content) throw new FeedbackError('请填写反馈内容。')
      if ([...content].length > FEEDBACK_MAX_CHARS) throw new FeedbackError(`反馈内容不能超过 ${FEEDBACK_MAX_CHARS} 字。`)
      if (draft.email !== undefined && typeof draft.email !== 'string') throw new FeedbackError('邮箱格式不正确。')
      const email = ((draft.email as string | undefined) ?? '').trim()
      if (email && !isFeedbackEmail(email)) throw new FeedbackError('邮箱格式不正确。')

      const ids = draft.attachmentIds ?? []
      if (!Array.isArray(ids) || ids.length > FEEDBACK_MAX_ATTACHMENTS || !ids.every(attachmentId) || new Set(ids).size !== ids.length) {
        throw new FeedbackError('附件无效，请重新上传。', false, true)
      }
      const { state, credentials } = this.signedIn()
      if (this.sending) throw new FeedbackError('反馈正在提交，请稍候。')
      if (Date.now() - this.lastSentAt < MIN_INTERVAL_MS) throw new FeedbackError('提交太频繁了，请稍后再试。')
      const machineId = UUID.test(state.machineId) ? state.machineId.toLowerCase() : ''
      this.sending = true
      try {
        const body = JSON.stringify({ machineId, category, content, email, appVersion: state.appVersion, platform: state.platform,
          ...(ids.length ? { attachmentIds: ids } : {}) })
        const created = item(await this.send(credentials, '', { method: 'POST', body }, 201))
        this.lastSentAt = Date.now()
        return { ok: true, value: created }
      } finally { this.sending = false }
    } catch (error) { return this.fail(error, '提交反馈失败，请重试。') }
  }

  async list(input: FeedbackPageRequest = {}): Promise<FeedbackResult<FeedbackPage>> {
    try {
      const limit = input?.limit ?? 20, offset = input?.offset ?? 0
      if (!integer(limit) || limit < 1 || limit > 100 || !integer(offset) || offset > 1_000_000) throw new FeedbackError('分页参数无效。')
      const { credentials } = this.signedIn()
      const page = object(await this.send(credentials, `?limit=${limit}&offset=${offset}`, { method: 'GET' }, 200))
      if (!Array.isArray(page.items) || page.items.length > limit || !integer(page.total) || page.limit !== limit || page.offset !== offset) return invalid()
      return { ok: true, value: { items: page.items.map(item), total: page.total, limit, offset } }
    } catch (error) { return this.fail(error, '读取反馈记录失败，请重试。') }
  }
}
