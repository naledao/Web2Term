import { randomBytes } from 'node:crypto'
import type WebSocket from 'ws'
import {
  COMMUNITY_CHAT_MAX_ATTACHMENTS,
  COMMUNITY_CHAT_MAX_CHARS,
  COMMUNITY_CHAT_MAX_DELETE_REASON,
  COMMUNITY_CHAT_MAX_FILE_BYTES,
  COMMUNITY_CHAT_MAX_MENTIONS,
  COMMUNITY_CHAT_ROOM_ID,
  messageMentionsUser
} from '../shared/community-chat'
import type {
  CommunityChatAttachment,
  CommunityChatBadgeState,
  CommunityChatConnectionStatus,
  CommunityChatDeleteRequest,
  CommunityChatDeleteResponse,
  CommunityChatMember,
  CommunityChatMembersQuery,
  CommunityChatMembersResponse,
  CommunityChatMention,
  CommunityChatMessage,
  CommunityChatMessagesPage,
  CommunityChatMessagesQuery,
  CommunityChatPushEvent,
  CommunityChatReplyPreview,
  CommunityChatResult,
  CommunityChatRoom,
  CommunityChatRoomOverview,
  CommunityChatSendDraft,
  CommunityChatSyncQuery,
  CommunityChatSyncResponse,
  CommunityChatUploadDraft
} from '../shared/community-chat'
import type { BackendAuthState } from '../shared/types'
import type { BackendConnectionCredentials } from './backend-auth'
import { createSoftwareSocket, softwareUploadWithProgress } from './software-network'

const CHAT_API = '/api/v1/chat'
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024
const INITIAL_RETRY_MS = 1_000
const MAX_RETRY_MS = 60_000
const SERVER_PING_TIMEOUT_MS = 45_000

class CommunityChatError extends Error {
  constructor(
    message: string,
    readonly loginRequired = false,
    readonly forbidden = false
  ) {
    super(message)
  }
}

export interface CommunityChatContext {
  auth: BackendAuthState
  credentials: BackendConnectionCredentials | null
  isChatWindowFocused(): boolean
}

const asObject = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const isNonNegInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const isPosInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const invalidResponse = (): never => {
  throw new CommunityChatError('群聊服务响应格式异常，请稍后重试。')
}

function parseAttachment(value: unknown): CommunityChatAttachment {
  const row = asObject(value)
  const kind = row.kind === 'image' ? 'image' : row.kind === 'file' ? 'file' : null
  if (
    typeof row.url !== 'string' || !/^https?:\/\//i.test(row.url) ||
    typeof row.name !== 'string' || !row.name ||
    typeof row.mimeType !== 'string' ||
    !isPosInt(row.size) || !kind
  ) {
    return invalidResponse()
  }
  return { url: row.url, name: row.name, mimeType: row.mimeType, size: row.size, kind }
}

function parseReply(value: unknown): CommunityChatReplyPreview | undefined {
  if (value === undefined || value === null) return undefined
  const row = asObject(value)
  if (
    !isPosInt(row.id) ||
    typeof row.senderNickname !== 'string' ||
    typeof row.content !== 'string' ||
    !isNonNegInt(row.attachmentCount) ||
    typeof row.deleted !== 'boolean'
  ) {
    return invalidResponse()
  }
  return {
    id: row.id,
    senderNickname: row.senderNickname,
    content: row.content,
    attachmentCount: row.attachmentCount,
    deleted: row.deleted
  }
}

function parseMention(value: unknown): CommunityChatMention {
  const row = asObject(value)
  if (typeof row.publicId !== 'string' || !row.publicId || typeof row.nickname !== 'string') {
    return invalidResponse()
  }
  return { publicId: row.publicId, nickname: row.nickname }
}

function parseMember(value: unknown): CommunityChatMember {
  const row = asObject(value)
  if (
    typeof row.publicId !== 'string' || !row.publicId ||
    typeof row.nickname !== 'string' ||
    (row.avatarUrl !== null && row.avatarUrl !== undefined && typeof row.avatarUrl !== 'string') ||
    typeof row.role !== 'string' ||
    typeof row.online !== 'boolean'
  ) {
    return invalidResponse()
  }
  return {
    publicId: row.publicId,
    nickname: row.nickname,
    avatarUrl: typeof row.avatarUrl === 'string' ? row.avatarUrl : null,
    role: row.role,
    online: row.online
  }
}

function parseMessage(value: unknown): CommunityChatMessage {
  const row = asObject(value)
  const sender = asObject(row.sender)
  if (
    !isPosInt(row.id) ||
    typeof row.roomId !== 'string' || !row.roomId ||
    typeof sender.publicId !== 'string' || !sender.publicId ||
    typeof sender.nickname !== 'string' ||
    (sender.avatarUrl !== null && sender.avatarUrl !== undefined && typeof sender.avatarUrl !== 'string') ||
    typeof sender.role !== 'string' ||
    typeof row.content !== 'string' ||
    !Array.isArray(row.attachments) ||
    (row.mentions !== undefined && row.mentions !== null && !Array.isArray(row.mentions)) ||
    (row.mentionAll !== undefined && typeof row.mentionAll !== 'boolean') ||
    !isNonNegInt(row.createdAt) ||
    typeof row.deleted !== 'boolean' ||
    (row.deletedAt !== undefined && row.deletedAt !== null && !isNonNegInt(row.deletedAt))
  ) {
    return invalidResponse()
  }
  const mentions = Array.isArray(row.mentions) && row.mentions.length > 0 ? row.mentions.map(parseMention) : undefined
  return {
    id: row.id,
    roomId: row.roomId,
    sender: {
      publicId: sender.publicId,
      nickname: sender.nickname,
      avatarUrl: typeof sender.avatarUrl === 'string' ? sender.avatarUrl : null,
      role: sender.role
    },
    content: row.content,
    attachments: row.attachments.map(parseAttachment),
    ...(mentions ? { mentions } : {}),
    ...(row.mentionAll ? { mentionAll: true } : {}),
    ...(row.replyTo !== undefined && row.replyTo !== null ? { replyTo: parseReply(row.replyTo) } : {}),
    createdAt: row.createdAt,
    deleted: row.deleted,
    ...(typeof row.deletedAt === 'number' ? { deletedAt: row.deletedAt } : {})
  }
}

function buildMultipartBody(
  files: Array<{ name: string; mimeType: string; data: Uint8Array }>
): { contentType: string; body: Buffer } {
  const boundary = `----Web2TermUpload${randomBytes(12).toString('hex')}`
  const parts: Buffer[] = []
  for (const file of files) {
    const safeName = file.name.replace(/[\r\n]/g, '').replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    const safeMime = file.mimeType.replace(/[\r\n]/g, '') || 'application/octet-stream'
    parts.push(
      Buffer.from(
        `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="files"; filename="${safeName}"\r\n` +
        `Content-Type: ${safeMime}\r\n\r\n`,
        'utf8'
      )
    )
    parts.push(Buffer.from(file.data.buffer, file.data.byteOffset, file.data.byteLength))
    parts.push(Buffer.from('\r\n', 'utf8'))
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'))
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat(parts)
  }
}

function parseRoom(value: unknown): CommunityChatRoom {
  const row = asObject(value)
  if (
    typeof row.id !== 'string' || !row.id ||
    typeof row.name !== 'string' ||
    typeof row.description !== 'string' ||
    !isNonNegInt(row.createdAt)
  ) {
    return invalidResponse()
  }
  return { id: row.id, name: row.name, description: row.description, createdAt: row.createdAt }
}

/**
 * Main-process community chat client:
 * - Owns HTTP API calls (history pagination, send, upload, admin soft-delete, read cursor)
 * - Owns one persistent WebSocket (/ws/chat) using the app's proxy settings and JWT
 * - Tracks unread badge count even while the chat window is closed
 */
export class CommunityChatService {
  private socket: WebSocket | null = null
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private pingTimeout: ReturnType<typeof setTimeout> | undefined
  private retryDelay = INITIAL_RETRY_MS
  private disposed = false
  private hasConnectedOnce = false
  private connectedKey = ''
  private connectionStatus: CommunityChatConnectionStatus = 'disconnected'
  private onlineUsers = 0
  private unreadCount = 0
  private unreadMentionCount = 0
  private unreadMentionIds = new Set<number>()
  private lastReadMessageId = 0

  constructor(
    private readonly context: () => CommunityChatContext,
    private readonly onEvent: (event: CommunityChatPushEvent) => void,
    private readonly request: typeof fetch = fetch,
    private readonly onAuthRejected?: (credentials: BackendConnectionCredentials) => void
  ) {}

  getBadgeState(): CommunityChatBadgeState {
    return {
      unreadCount: this.unreadCount,
      unreadMentionCount: this.unreadMentionCount,
      onlineUsers: this.onlineUsers,
      connectionStatus: this.connectionStatus
    }
  }

  credentialsChanged(): void {
    if (this.disposed) return
    const { credentials, auth } = this.context()
    const key = credentials ? `${credentials.backendUrl}|${auth.user?.publicId ?? ''}|${credentials.accessToken}` : ''
    if (!credentials) {
      this.connectedKey = ''
      this.hasConnectedOnce = false
      this.onlineUsers = 0
      this.unreadCount = 0
      this.unreadMentionCount = 0
      this.unreadMentionIds.clear()
      this.lastReadMessageId = 0
      this.disconnectSocket()
      this.setConnectionStatus('disconnected')
      this.emitBadge()
      return
    }
    if (key === this.connectedKey && this.socket) return
    this.connectedKey = key
    this.hasConnectedOnce = false
    this.onlineUsers = 0
    this.unreadCount = 0
    this.unreadMentionCount = 0
    this.unreadMentionIds.clear()
    this.lastReadMessageId = 0
    this.reconnect()
    void this.refreshInitialBadge()
  }

  reconnect(): void {
    if (this.disposed) return
    this.disconnectSocket()
    this.retryDelay = INITIAL_RETRY_MS
    this.connectSocket()
  }

  dispose(): void {
    this.disposed = true
    this.disconnectSocket()
  }

  private emitBadge(): void {
    this.onEvent({ type: 'badge.updated', badge: this.getBadgeState() })
  }

  private setConnectionStatus(status: CommunityChatConnectionStatus): void {
    if (this.connectionStatus === status) return
    this.connectionStatus = status
    this.onEvent({ type: 'connection.status', status })
    this.emitBadge()
  }

  private async refreshInitialBadge(): Promise<void> {
    const result = await this.getRoomOverview()
    if (!result.ok || this.disposed) return
    this.onlineUsers = result.value.onlineUsers
    this.lastReadMessageId = Math.max(this.lastReadMessageId, result.value.lastReadMessageId)
    const focused = this.context().isChatWindowFocused()
    this.unreadCount = focused ? 0 : result.value.unreadCount
    this.unreadMentionIds = new Set(focused ? [] : result.value.unreadMentionMessageIds)
    this.unreadMentionCount = focused ? 0 : result.value.unreadMentionCount
    this.emitBadge()
  }

  private connectSocket(): void {
    if (this.disposed) return
    const { credentials } = this.context()
    if (!credentials) {
      this.setConnectionStatus('disconnected')
      return
    }
    const wsUrl = new URL(credentials.backendUrl)
    wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:'
    wsUrl.pathname = wsUrl.pathname.replace(/\/+$/u, '') + '/ws/chat'
    wsUrl.searchParams.set('roomId', COMMUNITY_CHAT_ROOM_ID)

    this.setConnectionStatus('connecting')
    try {
      const socket = createSoftwareSocket(wsUrl.href, {
        headers: { Authorization: `Bearer ${credentials.accessToken}` },
        followRedirects: false,
        handshakeTimeout: 10_000,
        maxPayload: 256 * 1024,
        perMessageDeflate: false
      })
      this.socket = socket

      const failed = (authInvalid = false): void => {
        if (this.socket !== socket) return
        this.disconnectSocket()
        if (authInvalid) {
          this.onAuthRejected?.(credentials)
          this.setConnectionStatus('auth-required')
          return
        }
        this.setConnectionStatus('disconnected')
        this.scheduleRetry()
      }

      const watchPing = (): void => {
        if (this.socket !== socket) return
        clearTimeout(this.pingTimeout)
        this.pingTimeout = setTimeout(() => failed(false), SERVER_PING_TIMEOUT_MS).unref()
      }

      socket.once('open', () => {
        if (this.socket !== socket) return
        this.retryDelay = INITIAL_RETRY_MS
        watchPing()
        const reconnected = this.hasConnectedOnce
        this.hasConnectedOnce = true
        this.setConnectionStatus('connected')
        if (reconnected) {
          this.onEvent({ type: 'resync.needed', reason: 'reconnected' })
        }
      })

      socket.on('ping', () => {
        if (this.socket !== socket) return
        this.retryDelay = INITIAL_RETRY_MS
        watchPing()
      })

      socket.on('message', raw => {
        if (this.socket !== socket) return
        watchPing()
        this.handleSocketMessage(typeof raw === 'string' ? raw : raw.toString('utf8'))
      })

      socket.once('unexpected-response', (_req, res) => {
        failed(res.statusCode === 401 || res.statusCode === 403)
      })

      socket.on('error', () => failed(false))
      socket.once('close', code => failed(code === 1008))
    } catch {
      this.setConnectionStatus('disconnected')
      this.scheduleRetry()
    }
  }

  private handleSocketMessage(raw: string): void {
    let parsed: Record<string, unknown>
    try {
      parsed = asObject(JSON.parse(raw))
    } catch {
      return
    }
    const type = parsed.type
    const payload = asObject(parsed.payload)

    if (type === 'presence.update') {
      if (typeof payload.roomId === 'string' && isNonNegInt(payload.onlineUsers)) {
        this.onlineUsers = payload.onlineUsers
        this.onEvent({ type: 'presence.update', roomId: payload.roomId, onlineUsers: payload.onlineUsers })
        this.emitBadge()
      }
      return
    }

    if (type === 'message.created' || type === 'message.restored') {
      try {
        const message = parseMessage(payload)
        if (type === 'message.restored') {
          if (message.deleted || message.roomId !== COMMUNITY_CHAT_ROOM_ID) return
          this.onEvent({ type, message })
          if (message.id > this.lastReadMessageId) void this.refreshInitialBadge()
          return
        }
        const ctx = this.context()
        const fromSelf = ctx.auth.user?.publicId === message.sender.publicId
        if (!fromSelf && !ctx.isChatWindowFocused() && message.id > this.lastReadMessageId) {
          this.unreadCount += 1
          if (messageMentionsUser(message, ctx.auth.user?.publicId) && !this.unreadMentionIds.has(message.id)) {
            this.unreadMentionIds.add(message.id)
            this.unreadMentionCount += 1
          }
          this.emitBadge()
        }
        this.onEvent({ type: 'message.created', message })
      } catch {
        // Ignore malformed push frames; next sync reconciles state.
      }
      return
    }

    if (type === 'message.deleted') {
      if (typeof payload.roomId === 'string' && isPosInt(payload.messageId) && isNonNegInt(payload.deletedAt)) {
        let badgeChanged = false
        if (payload.messageId > this.lastReadMessageId && this.unreadCount > 0) {
          this.unreadCount -= 1
          badgeChanged = true
        }
        if (this.unreadMentionIds.delete(payload.messageId) && this.unreadMentionCount > 0) {
          this.unreadMentionCount -= 1
          badgeChanged = true
        }
        if (badgeChanged) this.emitBadge()
        this.onEvent({
          type: 'message.deleted',
          roomId: payload.roomId,
          messageId: payload.messageId,
          deletedAt: payload.deletedAt
        })
      }
      return
    }

    if (type === 'profile.updated') {
      if (
        typeof payload.publicId === 'string' && payload.publicId &&
        typeof payload.nickname === 'string' && payload.nickname &&
        (payload.avatarUrl === null || payload.avatarUrl === undefined || typeof payload.avatarUrl === 'string')
      ) {
        this.onEvent({
          type: 'profile.updated',
          publicId: payload.publicId,
          nickname: payload.nickname,
          avatarUrl: typeof payload.avatarUrl === 'string' ? payload.avatarUrl : null
        })
      }
    }
  }

  private scheduleRetry(): void {
    if (this.disposed || !this.context().credentials) return
    clearTimeout(this.retryTimer)
    const delay = this.retryDelay * (0.8 + Math.random() * 0.2)
    this.retryDelay = Math.min(MAX_RETRY_MS, this.retryDelay * 2)
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined
      this.connectSocket()
    }, delay).unref()
  }

  private disconnectSocket(): void {
    clearTimeout(this.retryTimer)
    clearTimeout(this.pingTimeout)
    this.retryTimer = undefined
    this.pingTimeout = undefined
    const socket = this.socket
    this.socket = null
    socket?.terminate()
  }

  private requireCredentials(): BackendConnectionCredentials {
    const { auth, credentials } = this.context()
    if (!credentials) {
      throw new CommunityChatError(
        auth.status === 'expired' ? '登录已过期，请重新登录。' : '请先登录 Web2Term 账号后再使用交流群。',
        true
      )
    }
    return credentials
  }

  private async readBody(response: Response): Promise<string> {
    const reader = response.body?.getReader()
    if (!reader) return ''
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      for (;;) {
        const part = await reader.read()
        if (part.done) break
        total += part.value.byteLength
        if (total > MAX_RESPONSE_BYTES) {
          await reader.cancel()
          return invalidResponse()
        }
        chunks.push(part.value)
      }
    } catch (error) {
      if (error instanceof CommunityChatError) throw error
      throw new CommunityChatError('群聊服务响应读取失败，请重试。')
    } finally {
      reader.releaseLock()
    }
    return Buffer.concat(chunks).toString('utf8')
  }

  private async sendJSON(
    credentials: BackendConnectionCredentials,
    path: string,
    init: { method: 'GET' | 'POST' | 'DELETE'; body?: string },
    expected: number
  ): Promise<unknown> {
    let response: Response
    try {
      response = await this.request(credentials.backendUrl.replace(/\/$/u, '') + CHAT_API + path, {
        method: init.method,
        redirect: 'manual',
        credentials: 'omit',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${credentials.accessToken}`,
          ...(init.body ? { 'Content-Type': 'application/json' } : {})
        },
        ...(init.body ? { body: init.body } : {}),
        signal: AbortSignal.timeout(20_000)
      })
    } catch {
      throw new CommunityChatError('无法连接群聊服务或请求超时，请稍后重试。')
    }
    return this.handleResponse(credentials, response, expected)
  }

  private handleRawResponse(
    credentials: BackendConnectionCredentials,
    status: number,
    text: string,
    expected: number
  ): unknown {
    if (status !== expected) {
      let message = ''
      try {
        const body = asObject(JSON.parse(text))
        if (typeof body.message === 'string' && body.message.length <= 200) message = body.message
      } catch { /* fallback below */ }
      if (status === 401) {
        this.onAuthRejected?.(credentials)
        throw new CommunityChatError('登录已失效，请重新登录。', true)
      }
      if (status === 403) {
        throw new CommunityChatError(message || '当前账号无权执行此操作。', false, true)
      }
      throw new CommunityChatError(
        status >= 300 && status < 400
          ? '后端返回了重定向，请检查设置中的后端地址。'
          : status === 404 || status === 405
            ? '当前后端尚未升级群聊功能，请更新后端服务。'
            : status === 413
              ? (message || '文件或消息内容超出大小限制。')
              : status === 429
                ? (message || '操作过于频繁，请稍后再试。')
                : status === 503
                  ? (message || '群聊相关服务暂不可用。')
                  : status === 400
                    ? (message || '请求参数无效，请检查后重试。')
                    : (message || '群聊服务暂时不可用，请稍后重试。')
      )
    }
    try {
      return JSON.parse(text) as unknown
    } catch {
      return invalidResponse()
    }
  }

  private async handleResponse(
    credentials: BackendConnectionCredentials,
    response: Response,
    expected: number
  ): Promise<unknown> {
    const text = await this.readBody(response)
    return this.handleRawResponse(credentials, response.status, text, expected)
  }

  private fail(error: unknown, fallback: string): CommunityChatResult<never> {
    if (error instanceof CommunityChatError) {
      return {
        ok: false,
        message: error.message,
        ...(error.loginRequired ? { loginRequired: true } : {}),
        ...(error.forbidden ? { forbidden: true } : {})
      }
    }
    return { ok: false, message: fallback }
  }

  async getRoomOverview(): Promise<CommunityChatResult<CommunityChatRoomOverview>> {
    try {
      const credentials = this.requireCredentials()
      const data = asObject(await this.sendJSON(credentials, `/rooms/${COMMUNITY_CHAT_ROOM_ID}`, { method: 'GET' }, 200))
      const room = parseRoom(data.room)
      if (
        !isNonNegInt(data.onlineUsers) ||
        !isNonNegInt(data.lastReadMessageId) ||
        !isNonNegInt(data.unreadCount) ||
        typeof data.uploadsEnabled !== 'boolean' ||
        !isNonNegInt(data.serverTime)
      ) {
        return invalidResponse()
      }
      const unreadMentionCount = isNonNegInt(data.unreadMentionCount) ? data.unreadMentionCount : 0
      const unreadMentionMessageIds =
        Array.isArray(data.unreadMentionMessageIds) && data.unreadMentionMessageIds.every(isPosInt)
          ? data.unreadMentionMessageIds
          : []
      this.onlineUsers = data.onlineUsers
      this.lastReadMessageId = Math.max(this.lastReadMessageId, data.lastReadMessageId)
      return {
        ok: true,
        value: {
          room,
          onlineUsers: data.onlineUsers,
          lastReadMessageId: data.lastReadMessageId,
          unreadCount: data.unreadCount,
          unreadMentionCount,
          unreadMentionMessageIds,
          uploadsEnabled: data.uploadsEnabled,
          serverTime: data.serverTime
        }
      }
    } catch (error) {
      return this.fail(error, '读取群聊信息失败，请重试。')
    }
  }

  async listMembers(query: CommunityChatMembersQuery = {}): Promise<CommunityChatResult<CommunityChatMembersResponse>> {
    try {
      const limit = query.limit ?? 20
      if (!isPosInt(limit) || limit > 50) throw new CommunityChatError('成员分页条数无效。')
      const params = new URLSearchParams({ limit: String(limit) })
      const trimmed = typeof query.query === 'string' ? query.query.trim() : ''
      if (trimmed) params.set('q', trimmed)
      const credentials = this.requireCredentials()
      let response: Response
      try {
        response = await this.request(
          `${credentials.backendUrl.replace(/\/$/u, '')}${CHAT_API}/rooms/${COMMUNITY_CHAT_ROOM_ID}/members?${params}`,
          {
            method: 'GET',
            redirect: 'manual',
            credentials: 'omit',
            cache: 'no-store',
            headers: {
              Accept: 'application/json',
              Authorization: `Bearer ${credentials.accessToken}`
            },
            signal: AbortSignal.timeout(10_000)
          }
        )
      } catch {
        throw new CommunityChatError('无法连接群聊服务或请求超时，请稍后重试。')
      }
      // Gracefully degrade when connected to an older backend that predates /members.
      if (response.status === 404 || response.status === 405) {
        return {
          ok: true,
          value: { items: [], onlineUsers: this.onlineUsers, serverTime: Date.now() }
        }
      }
      const data = asObject(await this.handleResponse(credentials, response, 200))
      if (!Array.isArray(data.items) || !isNonNegInt(data.onlineUsers) || !isNonNegInt(data.serverTime)) {
        return invalidResponse()
      }
      this.onlineUsers = data.onlineUsers
      return {
        ok: true,
        value: {
          items: data.items.map(parseMember),
          onlineUsers: data.onlineUsers,
          serverTime: data.serverTime
        }
      }
    } catch (error) {
      return this.fail(error, '读取群成员失败，请重试。')
    }
  }

  async listMessages(query: CommunityChatMessagesQuery = {}): Promise<CommunityChatResult<CommunityChatMessagesPage>> {
    try {
      const limit = query.limit ?? 50
      if (!isPosInt(limit) || limit > 100) throw new CommunityChatError('分页条数无效。')
      const params = new URLSearchParams({ limit: String(limit) })
      if (query.beforeId !== undefined) {
        if (!isPosInt(query.beforeId)) throw new CommunityChatError('消息游标无效。')
        params.set('beforeId', String(query.beforeId))
      }
      const credentials = this.requireCredentials()
      const data = asObject(
        await this.sendJSON(credentials, `/rooms/${COMMUNITY_CHAT_ROOM_ID}/messages?${params}`, { method: 'GET' }, 200)
      )
      if (
        !Array.isArray(data.items) ||
        typeof data.hasMore !== 'boolean' ||
        (data.nextBeforeId !== null && data.nextBeforeId !== undefined && !isPosInt(data.nextBeforeId)) ||
        !isNonNegInt(data.onlineUsers) ||
        !isNonNegInt(data.serverTime)
      ) {
        return invalidResponse()
      }
      this.onlineUsers = data.onlineUsers
      return {
        ok: true,
        value: {
          items: data.items.map(parseMessage),
          hasMore: data.hasMore,
          nextBeforeId: typeof data.nextBeforeId === 'number' ? data.nextBeforeId : null,
          onlineUsers: data.onlineUsers,
          serverTime: data.serverTime
        }
      }
    } catch (error) {
      return this.fail(error, '读取历史消息失败，请重试。')
    }
  }

  async syncMessages(query: CommunityChatSyncQuery): Promise<CommunityChatResult<CommunityChatSyncResponse>> {
    try {
      const limit = query.limit ?? 100
      if (!isNonNegInt(query.afterId) || !isNonNegInt(query.deletedSince) || !isPosInt(limit) || limit > 100) {
        throw new CommunityChatError('同步参数无效。')
      }
      const params = new URLSearchParams({
        afterId: String(query.afterId),
        deletedSince: String(query.deletedSince),
        limit: String(limit)
      })
      const credentials = this.requireCredentials()
      const data = asObject(
        await this.sendJSON(credentials, `/rooms/${COMMUNITY_CHAT_ROOM_ID}/sync?${params}`, { method: 'GET' }, 200)
      )
      if (
        !Array.isArray(data.items) ||
        !Array.isArray(data.deletedIds) ||
        !data.deletedIds.every(isPosInt) ||
        (data.restored !== undefined && !Array.isArray(data.restored)) ||
        typeof data.hasMore !== 'boolean' ||
        !isNonNegInt(data.onlineUsers) ||
        !isNonNegInt(data.serverTime)
      ) {
        return invalidResponse()
      }
      this.onlineUsers = data.onlineUsers
      return {
        ok: true,
        value: {
          items: data.items.map(parseMessage),
          deletedIds: data.deletedIds,
          restored: Array.isArray(data.restored) ? data.restored.map(parseMessage) : [],
          hasMore: data.hasMore,
          onlineUsers: data.onlineUsers,
          serverTime: data.serverTime
        }
      }
    } catch (error) {
      return this.fail(error, '同步群聊消息失败，请重试。')
    }
  }

  async uploadAttachments(files: CommunityChatUploadDraft[]): Promise<CommunityChatResult<CommunityChatAttachment[]>> {
    try {
      if (!Array.isArray(files) || files.length < 1 || files.length > COMMUNITY_CHAT_MAX_ATTACHMENTS) {
        throw new CommunityChatError(`单次可上传 1～${COMMUNITY_CHAT_MAX_ATTACHMENTS} 个文件。`)
      }
      const uploadIds: string[] = []
      const normalized: Array<{ name: string; mimeType: string; data: Uint8Array }> = []
      for (const file of files) {
        const name = typeof file?.name === 'string' ? file.name.trim() : ''
        const bytes = file?.data instanceof Uint8Array ? file.data : null
        if (!name || !bytes || bytes.byteLength === 0) {
          throw new CommunityChatError('不能上传空文件。')
        }
        if (bytes.byteLength > COMMUNITY_CHAT_MAX_FILE_BYTES) {
          throw new CommunityChatError('单个文件不能超过 20MB。')
        }
        const mimeType = typeof file.mimeType === 'string' && file.mimeType.trim()
          ? file.mimeType.trim()
          : 'application/octet-stream'
        if (typeof file.uploadId === 'string' && file.uploadId) {
          uploadIds.push(file.uploadId)
        }
        normalized.push({ name, mimeType, data: bytes })
      }

      const credentials = this.requireCredentials()
      const { contentType, body } = buildMultipartBody(normalized)
      let response: { status: number; bodyText: string }
      try {
        response = await softwareUploadWithProgress(
          `${credentials.backendUrl.replace(/\/$/u, '')}${CHAT_API}/rooms/${COMMUNITY_CHAT_ROOM_ID}/attachments?stream=1`,
          {
            Accept: 'application/x-ndjson, application/json',
            Authorization: `Bearer ${credentials.accessToken}`,
            'Content-Type': contentType
          },
          body,
          progress => {
            if (uploadIds.length) this.onEvent({ type: 'upload.progress', uploadIds, ...progress })
          },
          90_000,
          MAX_RESPONSE_BYTES
        )
      } catch {
        throw new CommunityChatError('上传文件超时或无法连接服务器，请稍后重试。')
      }
      const data = asObject(this.handleRawResponse(credentials, response.status, response.bodyText, 200))
      if (!Array.isArray(data.attachments) || data.attachments.length !== files.length) return invalidResponse()
      return { ok: true, value: data.attachments.map(parseAttachment) }
    } catch (error) {
      return this.fail(error, '上传附件失败，请重试。')
    }
  }

  async sendMessage(draft: CommunityChatSendDraft): Promise<CommunityChatResult<CommunityChatMessage>> {
    try {
      const content = typeof draft?.content === 'string' ? draft.content.replace(/\r\n?/g, '\n').trim() : ''
      const attachments = Array.isArray(draft?.attachments) ? draft.attachments : []
      if (!content && attachments.length === 0) {
        throw new CommunityChatError('请输入消息内容或添加附件。')
      }
      if ([...content].length > COMMUNITY_CHAT_MAX_CHARS) {
        throw new CommunityChatError(`消息内容不能超过 ${COMMUNITY_CHAT_MAX_CHARS} 字。`)
      }
      if (attachments.length > COMMUNITY_CHAT_MAX_ATTACHMENTS) {
        throw new CommunityChatError(`单条消息最多包含 ${COMMUNITY_CHAT_MAX_ATTACHMENTS} 个附件。`)
      }
      const replyToId = draft?.replyToId ?? null
      if (replyToId !== null && !isPosInt(replyToId)) {
        throw new CommunityChatError('引用的消息无效。')
      }
      const rawMentions = Array.isArray(draft?.mentionPublicIds) ? draft.mentionPublicIds : []
      const mentionPublicIds = [...new Set(
        rawMentions
          .filter((item): item is string => typeof item === 'string')
          .map(item => item.trim())
          .filter(Boolean)
      )]
      if (mentionPublicIds.length > COMMUNITY_CHAT_MAX_MENTIONS) {
        throw new CommunityChatError(`单条消息最多 @ ${COMMUNITY_CHAT_MAX_MENTIONS} 人。`)
      }
      const mentionAll = Boolean(draft?.mentionAll)
      const credentials = this.requireCredentials()
      const body = JSON.stringify({
        content,
        attachments,
        ...(replyToId !== null ? { replyToId } : {}),
        ...(mentionPublicIds.length > 0 ? { mentionPublicIds } : {}),
        ...(mentionAll ? { mentionAll: true } : {})
      })
      const created = parseMessage(
        await this.sendJSON(credentials, `/rooms/${COMMUNITY_CHAT_ROOM_ID}/messages`, { method: 'POST', body }, 201)
      )
      this.lastReadMessageId = Math.max(this.lastReadMessageId, created.id)
      return { ok: true, value: created }
    } catch (error) {
      return this.fail(error, '发送消息失败，请重试。')
    }
  }

  async deleteMessage(request: CommunityChatDeleteRequest): Promise<CommunityChatResult<CommunityChatDeleteResponse>> {
    try {
      if (!isPosInt(request?.messageId)) {
        throw new CommunityChatError('消息编号无效。')
      }
      const reason = typeof request.reason === 'string' ? request.reason.trim() : ''
      if ([...reason].length > COMMUNITY_CHAT_MAX_DELETE_REASON) {
        throw new CommunityChatError(`删除原因不能超过 ${COMMUNITY_CHAT_MAX_DELETE_REASON} 字。`)
      }
      const credentials = this.requireCredentials()
      const body = reason ? JSON.stringify({ reason }) : undefined
      const data = asObject(
        await this.sendJSON(credentials, `/messages/${request.messageId}`, { method: 'DELETE', body }, 200)
      )
      if (
        !isPosInt(data.messageId) ||
        typeof data.roomId !== 'string' ||
        !isNonNegInt(data.deletedAt) ||
        typeof data.alreadyDeleted !== 'boolean'
      ) {
        return invalidResponse()
      }
      return {
        ok: true,
        value: {
          messageId: data.messageId,
          roomId: data.roomId,
          deletedAt: data.deletedAt,
          alreadyDeleted: data.alreadyDeleted
        }
      }
    } catch (error) {
      return this.fail(error, '删除消息失败，请重试。')
    }
  }

  async restoreMessage(messageId: number): Promise<CommunityChatResult<CommunityChatMessage>> {
    try {
      if (!isPosInt(messageId)) throw new CommunityChatError('消息编号无效。')
      const message = parseMessage(
        await this.sendJSON(this.requireCredentials(), `/messages/${messageId}/restore`, { method: 'POST' }, 200)
      )
      if (message.id !== messageId || message.roomId !== COMMUNITY_CHAT_ROOM_ID || message.deleted) {
        return invalidResponse()
      }
      return { ok: true, value: message }
    } catch (error) {
      return this.fail(error, '恢复消息失败，请重试。')
    }
  }

  async markRead(lastReadMessageId: number): Promise<CommunityChatResult<number>> {
    try {
      if (!isNonNegInt(lastReadMessageId)) {
        throw new CommunityChatError('已读消息编号无效。')
      }
      this.lastReadMessageId = Math.max(this.lastReadMessageId, lastReadMessageId)
      for (const id of [...this.unreadMentionIds]) {
        if (id <= this.lastReadMessageId) this.unreadMentionIds.delete(id)
      }
      const prevUnread = this.unreadCount
      const prevMentions = this.unreadMentionCount
      this.unreadCount = 0
      this.unreadMentionCount = 0
      this.unreadMentionIds.clear()
      if (prevUnread !== 0 || prevMentions !== 0) {
        this.emitBadge()
      }
      const credentials = this.requireCredentials()
      const data = asObject(
        await this.sendJSON(
          credentials,
          `/rooms/${COMMUNITY_CHAT_ROOM_ID}/read`,
          { method: 'POST', body: JSON.stringify({ lastReadMessageId }) },
          200
        )
      )
      if (!isNonNegInt(data.lastReadMessageId)) return invalidResponse()
      this.lastReadMessageId = Math.max(this.lastReadMessageId, data.lastReadMessageId)
      return { ok: true, value: this.lastReadMessageId }
    } catch (error) {
      return this.fail(error, '更新已读状态失败。')
    }
  }
}
