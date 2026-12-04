import {
  TERMINAL_NOTE_BYTE_LIMIT, TERMINAL_NOTE_ID, TERMINAL_NOTE_PAGE_SIZE, validTerminalNoteTitle
} from '../shared/account-terminal-notes'
import type {
  AccountTerminalNote, AccountTerminalNoteCursor, AccountTerminalNoteSummary, AccountTerminalNotesPage, AccountTerminalNotesResult
} from '../shared/account-terminal-notes'
import type { BackendConnectionCredentials } from './backend-auth'
import { terminalNoteContentError } from './terminal-notes'

const API = '/api/v1/terminal-notes'
const MAX_RESPONSE_BYTES = TERMINAL_NOTE_BYTE_LIMIT * 6 + 4096
const INVALID_RESPONSE = '后端返回的补充说明格式异常，请重试。'

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(INVALID_RESPONSE)
  return value as Record<string, unknown>
}

function validTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15
}

function summary(value: unknown): AccountTerminalNoteSummary {
  const { id, title, createdAt } = object(value)
  if (typeof id !== 'string' || !TERMINAL_NOTE_ID.test(id) ||
    typeof title !== 'string' || !validTerminalNoteTitle(title) || !validTimestamp(createdAt)) throw new Error(INVALID_RESPONSE)
  return { id, title, createdAt }
}

async function readResponse(response: Response): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error(INVALID_RESPONSE)
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel()
        throw new Error(INVALID_RESPONSE)
      }
      chunks.push(chunk.value)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } finally { reader.releaseLock() }
}

export class AccountTerminalNotesService {
  constructor(
    private readonly credentials: () => BackendConnectionCredentials | null,
    private readonly fetcher: typeof fetch,
    private readonly onAuthRejected?: (credentials: BackendConnectionCredentials) => void
  ) {}

  private async request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    body: string | undefined,
    parse: (value: unknown, status: number) => T
  ): Promise<AccountTerminalNotesResult<T>> {
    const credentials = this.credentials()
    if (!credentials) return { ok: false, message: '请登录 Web2Term 账号后再上传或导入。' }
    let response: Response
    try {
      response = await this.fetcher(credentials.backendUrl.replace(/\/$/u, '') + API + path, {
        method,
        redirect: 'manual', credentials: 'omit', cache: 'no-store',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${credentials.accessToken}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
        },
        body,
        signal: AbortSignal.timeout(20_000)
      })
    } catch {
      return { ok: false, message: '无法连接补充说明服务，请重试。' }
    }
    if (!response.ok) {
      if (response.status === 401) this.onAuthRejected?.(credentials)
      if (response.status === 404) {
        try {
          if (object(await readResponse(response)).code === 'TERMINAL_NOTE_NOT_FOUND') {
            return { ok: false, code: 'not-found', message: '这条远程补充说明已不存在。' }
          }
        } catch { /* Generic error below for older servers and proxies. */ }
      } else {
        void response.body?.cancel().catch(() => {})
      }
      if (response.status === 409 && method === 'PUT') {
        return { ok: false, code: 'conflict', message: '远程补充说明已有更新。请查看远程版本。' }
      }
      const messages: Record<number, string> = {
        400: '补充说明或请求参数无效，请检查后重试。',
        401: '登录已失效，请重新登录。',
        403: '当前账号无法使用补充说明服务。',
        404: '当前后端暂不支持补充说明上传导入，或该条说明已不存在。',
        405: method === 'DELETE' ? '当前后端暂不支持删除补充说明。' : '当前后端暂不支持补充说明上传导入。',
        409: '该上传记录与已保存的内容不同，请重新发起上传。',
        410: '这次上传的补充说明已删除。请关闭窗口后重新发起上传。',
        413: '补充说明不能超过 64 KiB。'
      }
      return { ok: false, message: messages[response.status] ?? '补充说明服务暂时不可用，请重试。' }
    }
    try {
      const value = parse(response.status === 204 ? undefined : await readResponse(response), response.status)
      const current = this.credentials()
      if (current?.accessToken !== credentials.accessToken || current.backendUrl !== credentials.backendUrl) {
        return { ok: false, message: '登录账号或后端地址已变化，请重新操作。' }
      }
      return { ok: true, value }
    } catch {
      return { ok: false, message: INVALID_RESPONSE }
    }
  }

  upload(id: unknown, title: unknown, contentMd: string): Promise<AccountTerminalNotesResult<AccountTerminalNoteSummary>> {
    if (typeof id !== 'string' || !TERMINAL_NOTE_ID.test(id)) {
      return Promise.resolve({ ok: false, message: '上传记录 ID 无效。' })
    }
    if (typeof title !== 'string' || !validTerminalNoteTitle(title.trim())) {
      return Promise.resolve({ ok: false, message: '请输入 1–120 个字符的单行标题。' })
    }
    const problem = terminalNoteContentError(contentMd, true)
    if (problem) return Promise.resolve({ ok: false, message: problem })
    return this.request('POST', '', JSON.stringify({ id, title: title.trim(), contentMd }), value => {
      const item = summary(value)
      if (item.id !== id) throw new Error(INVALID_RESPONSE)
      return item
    })
  }

  update(id: string, revision: number, contentMd: string): Promise<AccountTerminalNotesResult<null>> {
    if (!TERMINAL_NOTE_ID.test(id) || !Number.isSafeInteger(revision) || revision < 1) {
      return Promise.resolve({ ok: false, message: '补充说明关联无效。' })
    }
    const problem = terminalNoteContentError(contentMd)
    if (problem) return Promise.resolve({ ok: false, message: problem })
    return this.request('PUT', `/${id}`, JSON.stringify({ revision, contentMd }), (_value, status) => {
      if (status !== 204) throw new Error(INVALID_RESPONSE)
      return null
    })
  }

  delete(id: unknown): Promise<AccountTerminalNotesResult<null>> {
    if (typeof id !== 'string' || !TERMINAL_NOTE_ID.test(id)) return Promise.resolve({ ok: false, message: '上传记录 ID 无效。' })
    return this.request('DELETE', `/${id}`, undefined, (_value, status) => {
      if (status !== 204) throw new Error(INVALID_RESPONSE)
      return null
    })
  }

  list(before?: AccountTerminalNoteCursor): Promise<AccountTerminalNotesResult<AccountTerminalNotesPage>> {
    const query = new URLSearchParams({ limit: String(TERMINAL_NOTE_PAGE_SIZE) })
    if (before !== undefined) {
      if (!before || typeof before.id !== 'string' || !TERMINAL_NOTE_ID.test(before.id) || !validTimestamp(before.createdAt)) {
        return Promise.resolve({ ok: false, message: '分页参数无效，请重新打开导入列表。' })
      }
      query.set('beforeId', before.id)
      query.set('beforeAt', String(before.createdAt))
    }
    return this.request('GET', `?${query}`, undefined, value => {
      const { items, hasMore } = object(value)
      if (!Array.isArray(items) || items.length > TERMINAL_NOTE_PAGE_SIZE || typeof hasMore !== 'boolean' ||
        (hasMore && items.length === 0)) throw new Error(INVALID_RESPONSE)
      return { items: items.map(summary), hasMore }
    })
  }

  get(id: unknown): Promise<AccountTerminalNotesResult<AccountTerminalNote>> {
    if (typeof id !== 'string' || !TERMINAL_NOTE_ID.test(id)) return Promise.resolve({ ok: false, message: '上传记录 ID 无效。' })
    return this.request('GET', `/${id}`, undefined, value => {
      const item = summary(value)
      const { contentMd, revision } = object(value)
      if (item.id !== id || typeof contentMd !== 'string' || terminalNoteContentError(contentMd) ||
        typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) throw new Error(INVALID_RESPONSE)
      return { ...item, contentMd, revision }
    })
  }
}
