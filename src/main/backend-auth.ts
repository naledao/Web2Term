import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { DEFAULT_BACKEND_URL, normalizeBackendUrl } from '../shared/backend-url'
import { readBackendSettings, saveBackendSettings } from './backend-settings'
import type { BackendSettings, BackendSettingsPatch } from './backend-settings'
import type { BackendAuthResult, BackendAuthState, BackendAvatarUploadDraft, BackendAvatarUploadProgress, BackendLoginCodeDraft, BackendLoginDraft, BackendProfilePatch, BackendUser, Web2termDevice, Web2termDeviceDisconnectResult, Web2termDeviceRenameDraft } from '../shared/types'
import type { softwareUploadWithProgress } from './software-network'
import type { ConversationStore } from './db'

const URL_KEY = 'backendUrl'
const AUTH_KEY = 'backendAuth'
const REQUEST_TIMEOUT_MS = 20_000
const MAX_RESPONSE_BYTES = 64 * 1024
const MAX_DEVICE_RESPONSE_BYTES = 8 * 1024 * 1024

interface SavedLogin {
  backendUrl: string
  accessToken: string
  tokenType: 'Bearer'
  expiresAt: string
  user: BackendUser
}

/** Main-process credential access; never expose this through IPC. */
export interface BackendConnectionCredentials {
  backendUrl: string
  accessToken: string
  expiresAt: number
}

interface LoginLog {
  path: string | null
  write(record: Record<string, string | number>): void
}

interface AuthDependencies {
  encrypt(value: string): string
  decrypt(value: string): string
  onBackendUrlSaved(value: string): void
  onLoginChanged?(): void
  onAuthStateChanged?(state: BackendAuthState): void
  request?: typeof fetch
  uploadWithProgress?: typeof softwareUploadWithProgress
  now?: () => number
  log?: LoginLog
}

class AuthError extends Error {
  constructor(message: string, readonly category: string, readonly retryAfterSeconds?: number) {
    super(message)
  }
}

/** Metadata only: never log email, code, token, headers or response bodies. */
function createLoginLog(): LoginLog {
  const log: LoginLog = {
    path: null,
    write(record) {
      try {
        if (!log.path) {
          const directory = join(tmpdir(), 'gpt-login-diag')
          mkdirSync(directory, { recursive: true })
          const file = join(directory, `web2term-desktop-login-${Date.now()}-${randomUUID()}.log`)
          writeFileSync(file, '', { flag: 'wx', mode: 0o600 })
          log.path = file
        }
        appendFileSync(log.path, JSON.stringify({ time: new Date().toISOString(), ...record }) + '\n')
      } catch {
        // A diagnostic failure must not interrupt login.
      }
    }
  }
  return log
}

function emailAddress(value: unknown): string {
  if (typeof value !== 'string') throw new AuthError('请输入有效的邮箱地址。', 'invalid_email')
  const email = value.trim()
  if (email.length > 254 || !/^[^\s@<>]+@[^\s@<>]+$/u.test(email)) {
    throw new AuthError('请输入有效的邮箱地址。', 'invalid_email')
  }
  return email
}

function requiredUrl(value: unknown): string {
  let url: string
  try { url = normalizeBackendUrl(value) } catch {
    throw new AuthError('后端地址无效，请检查 HTTP/HTTPS 地址、端口和部署路径。', 'invalid_url')
  }
  if (!url) throw new AuthError('请先填写后端地址。', 'missing_url')
  return url
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function readUser(value: unknown): BackendUser {
  const user = object(value)
  for (const key of ['publicId', 'email', 'nickname', 'role']) {
    if (typeof user[key] !== 'string' || !(user[key] as string).trim() || (user[key] as string).length > 1024) {
      throw new AuthError('后端返回的用户信息不完整，请检查登录接口。', 'invalid_response')
    }
  }
  if (user.avatarUrl !== null && typeof user.avatarUrl !== 'string') {
    throw new AuthError('后端返回的用户信息格式不正确。', 'invalid_response')
  }
  return { publicId: user.publicId as string, email: user.email as string, nickname: user.nickname as string, avatarUrl: user.avatarUrl as string | null, role: user.role as string }
}

async function readBody(response: Response, maximumBytes = MAX_RESPONSE_BYTES): Promise<string> {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > maximumBytes) {
        await reader.cancel()
        throw new AuthError('后端响应过大，请检查接口。', 'invalid_response')
      }
      chunks.push(chunk.value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks).toString('utf8')
}

const ERROR_MESSAGES: Record<string, string> = {
  INVALID_REQUEST: '请求参数不正确，请检查邮箱和验证码。',
  INVALID_EMAIL: '邮箱格式不正确，请检查后重试。',
  INVALID_LOGIN_CODE: '验证码必须是 6 位数字。',
  LOGIN_CODE_TOO_FREQUENT: '验证码发送过于频繁，请稍后重新获取。',
  LOGIN_CODE_SEND_FAILED: '验证码邮件发送失败，请稍后重试。',
  LOGIN_CODE_INCORRECT: '验证码错误或已过期，请重新输入或获取新验证码。',
  USER_NOT_AVAILABLE: '用户不存在或当前不可用，请联系管理员。',
  USER_DISABLED: '账号已被禁用，请联系管理员。'
}

function networkFailure(error: unknown): AuthError {
  if (error instanceof AuthError) return error
  const outer = object(error)
  const cause = object(outer.cause)
  const code = typeof cause.code === 'string' ? cause.code : outer.code
  if (outer.name === 'TimeoutError' || outer.name === 'AbortError') {
    return new AuthError('请求超时，请检查后端地址和网络后重试。', 'timeout')
  }
  if (code === 'ECONNREFUSED') return new AuthError('后端拒绝连接，请检查服务是否启动及端口是否正确。', 'connection_refused')
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return new AuthError('无法解析后端域名，请检查地址和 DNS。', 'dns')
  if (typeof code === 'string' && /CERT|SSL|TLS/u.test(code)) {
    return new AuthError('HTTPS 证书校验失败，请检查后端证书和系统时间。', 'tls')
  }
  return new AuthError('无法连接后端，请检查地址、网络和 TLS 证书后重试。', 'network')
}

/** Requests run in the main process; the renderer receives no access token. */
export class BackendAuthService {
  private readonly request: typeof fetch
  private readonly now: () => number
  private readonly log: LoginLog
  private busy = false
  private generation = 0

  constructor(private readonly store: Pick<ConversationStore, 'getSetting' | 'setSettings'>, private readonly dependencies: AuthDependencies) {
    this.request = dependencies.request ?? fetch
    this.now = dependencies.now ?? Date.now
    this.log = dependencies.log ?? createLoginLog()
  }

  getState(): BackendAuthState {
    const { backendUrl } = readBackendSettings(this.store)
    const signedOut: BackendAuthState = { backendUrl, status: 'signed-out', user: null, expiresAt: null }
    const secret = this.store.getSetting(AUTH_KEY)
    if (!secret) return signedOut
    try {
      const saved = object(JSON.parse(this.dependencies.decrypt(secret)))
      if (saved.backendUrl !== backendUrl || typeof saved.accessToken !== 'string' || !saved.accessToken || saved.tokenType !== 'Bearer') return signedOut
      const expiry = typeof saved.expiresAt === 'string' ? Date.parse(saved.expiresAt) : NaN
      if (!Number.isFinite(expiry)) return signedOut
      return { backendUrl, status: expiry > this.now() ? 'signed-in' : 'expired', user: readUser(saved.user), expiresAt: saved.expiresAt as string }
    } catch {
      return signedOut
    }
  }

  getConnectionCredentials(): BackendConnectionCredentials | null {
    if (this.getState().status !== 'signed-in') return null
    try {
      const saved = object(JSON.parse(this.dependencies.decrypt(this.store.getSetting(AUTH_KEY) ?? '')))
      if (typeof saved.accessToken !== 'string' || saved.accessToken.length > 16384 || /\s/u.test(saved.accessToken)) return null
      return { backendUrl: saved.backendUrl as string, accessToken: saved.accessToken, expiresAt: Date.parse(saved.expiresAt as string) }
    } catch { return null }
  }

  /** Authenticated GET; return only device display fields, never credentials or raw bodies. */
  async listDevices(): Promise<BackendAuthResult<Web2termDevice[]>> {
    const endpoint = '/api/user/devices'
    const started = this.now()
    try {
      const credentials = this.getConnectionCredentials()
      const auth = this.getState()
      if (!credentials) throw new AuthError(auth.status === 'expired' ? '登录已过期，请重新登录后查看设备。' : '请先登录后查看当前账号的设备。', 'login_required')
      this.log.write({ event: 'devices_request_start', endpoint })
      const response = await this.request(credentials.backendUrl.replace(/\/$/u, '') + endpoint, {
        method: 'GET', headers: { Accept: 'application/json', Authorization: `Bearer ${credentials.accessToken}` },
        redirect: 'manual', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      })
      this.log.write({ event: 'devices_response', endpoint, status: response.status, elapsedMs: this.now() - started })
      if (response.status !== 200) {
        await response.body?.cancel()
        if (response.status === 401) this.rejectCredentials(credentials)
        const message = response.status === 401 ? '登录凭据被后端拒绝，请重新登录后刷新设备。' :
          response.status === 403 ? '当前账号没有查询设备的权限，请检查账号状态。' :
          response.status === 404 ? '设备列表接口不存在，请检查后端地址和部署路径。' :
          response.status >= 300 && response.status < 400 ? '后端返回了重定向，请配置最终服务地址后重新登录。' :
          response.status === 429 ? '设备查询过于频繁，请稍后刷新。' :
          response.status >= 500 ? '后端设备服务暂时异常，请稍后刷新。' : '后端未接受设备查询，请稍后刷新。'
        throw new AuthError(message, `devices_http_${response.status}`)
      }
      const body = await readBody(response, MAX_DEVICE_RESPONSE_BYTES)
      let data: unknown
      try { data = JSON.parse(body) } catch { throw new AuthError('设备列表响应格式不正确，请检查后端接口。', 'devices_invalid_response') }
      if (!Array.isArray(data)) throw new AuthError('设备列表应为数组，请检查后端接口。', 'devices_invalid_response')
      const ids = new Set<string>()
      const devices: Web2termDevice[] = data.map((value) => {
        const device = object(value)
        const id = typeof device.deviceId === 'string' ? device.deviceId.toLowerCase() : ''
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(id) || ids.has(id) ||
            typeof device.deviceName !== 'string' || !device.deviceName.trim() || device.deviceName.length > 100 ||
            (device.enabled !== 0 && device.enabled !== 1) || (device.onlineStatus !== 0 && device.onlineStatus !== 1) ||
            (device.clientConnected !== undefined && typeof device.clientConnected !== 'boolean')) {
          throw new AuthError('设备列表包含无效信息，请检查后端接口后刷新。', 'devices_invalid_response')
        }
        ids.add(id)
        return {
          deviceId: id,
          deviceName: device.deviceName,
          enabled: device.enabled,
          onlineStatus: device.onlineStatus,
          ...(typeof device.clientConnected === 'boolean' ? { clientConnected: device.clientConnected } : {})
        }
      })
      const current = this.getConnectionCredentials()
      if (!current || current.backendUrl !== credentials.backendUrl || current.accessToken !== credentials.accessToken || this.getState().user?.publicId !== auth.user?.publicId) {
        throw new AuthError('后端地址或登录状态已变化，请重新加载设备列表。', 'devices_identity_changed')
      }
      this.log.write({ event: 'devices_success', count: devices.length, elapsedMs: this.now() - started })
      return { ok: true, value: devices, logPath: this.log.path }
    } catch (error) {
      const failure = networkFailure(error)
      this.log.write({ event: 'devices_failed', category: failure.category, elapsedMs: this.now() - started })
      return { ok: false, message: failure.message, logPath: this.log.path }
    }
  }

  async renameDevice(draft: Web2termDeviceRenameDraft): Promise<BackendAuthResult<Web2termDeviceRenameDraft>> {
    const started = this.now()
    try {
      const deviceId = typeof draft?.deviceId === 'string' ? draft.deviceId.toLowerCase() : ''
      const deviceName = typeof draft?.deviceName === 'string' ? draft.deviceName.trim() : ''
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(deviceId)) {
        throw new AuthError('设备 ID 无效，请刷新设备后重试。', 'device_invalid_id')
      }
      if (!deviceName || deviceName.length > 100 || /\p{Cc}/u.test(deviceName)) {
        throw new AuthError('设备名称需为 1–100 个字符，不能包含换行或控制字符。', 'device_invalid_name')
      }
      const credentials = this.getConnectionCredentials()
      const auth = this.getState()
      if (!credentials) throw new AuthError('请先登录 Web2Term，再修改设备名称。', 'login_required')
      const endpoint = `/api/user/devices/${deviceId}`
      this.log.write({ event: 'device_rename_request_start', endpoint })
      const response = await this.request(credentials.backendUrl.replace(/\/$/u, '') + endpoint, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${credentials.accessToken}` },
        body: JSON.stringify({ deviceName }), redirect: 'manual', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      })
      this.log.write({ event: 'device_rename_response', status: response.status, elapsedMs: this.now() - started })
      await response.body?.cancel()
      if (response.status !== 204) {
        if (response.status === 401) this.rejectCredentials(credentials)
        const message = response.status === 401 ? '登录已失效，请重新登录后修改设备名称。' :
          response.status === 403 ? '当前账号没有修改此设备的权限。' :
          response.status === 404 ? '设备不存在或后端尚未提供改名接口，请刷新列表并确认后端已更新。' :
          response.status === 405 ? '后端尚未支持设备改名，请更新后端服务。' :
          response.status === 400 ? '设备名称不符合要求，请修改后重试。' :
          response.status === 429 ? '操作过于频繁，请稍后重试。' :
          response.status >= 300 && response.status < 400 ? '后端返回了重定向，请检查后端服务地址。' :
          response.status >= 500 ? '后端设备服务暂时异常，请稍后重试。' : '设备名称未保存，请重试。'
        throw new AuthError(message, `device_rename_http_${response.status}`)
      }
      const current = this.getConnectionCredentials()
      if (!current || current.backendUrl !== credentials.backendUrl || current.accessToken !== credentials.accessToken || this.getState().user?.publicId !== auth.user?.publicId) {
        throw new AuthError('后端地址或登录状态已变化，请刷新当前账号的设备列表。', 'devices_identity_changed')
      }
      this.log.write({ event: 'device_rename_success', elapsedMs: this.now() - started })
      return { ok: true, value: { deviceId, deviceName }, logPath: this.log.path }
    } catch (error) {
      const failure = networkFailure(error)
      this.log.write({ event: 'device_rename_failed', category: failure.category, elapsedMs: this.now() - started })
      return { ok: false, message: failure.message, logPath: this.log.path }
    }
  }

  async disconnectDevice(rawDeviceId: string): Promise<BackendAuthResult<Web2termDeviceDisconnectResult>> {
    const started = this.now()
    try {
      const deviceId = typeof rawDeviceId === 'string' ? rawDeviceId.toLowerCase() : ''
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(deviceId)) {
        throw new AuthError('设备 ID 无效，请刷新设备后重试。', 'device_invalid_id')
      }
      const credentials = this.getConnectionCredentials()
      const auth = this.getState()
      if (!credentials) throw new AuthError('请先登录 Web2Term，再断开设备连接。', 'login_required')
      const endpoint = `/api/user/devices/${deviceId}/disconnect`
      this.log.write({ event: 'device_disconnect_request_start', endpoint })
      const response = await this.request(credentials.backendUrl.replace(/\/$/u, '') + endpoint, {
        method: 'POST', headers: { Accept: 'application/json', Authorization: `Bearer ${credentials.accessToken}` },
        redirect: 'manual', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      })
      this.log.write({ event: 'device_disconnect_response', status: response.status, elapsedMs: this.now() - started })
      if (response.status !== 200) {
        await response.body?.cancel()
        if (response.status === 401) this.rejectCredentials(credentials)
        const message = response.status === 401 ? '登录已失效，请重新登录后断开设备连接。' :
          response.status === 403 ? '当前账号没有操作此设备的权限。' :
          response.status === 404 ? '设备不存在或后端尚未提供断开连接接口，请刷新列表并确认后端已更新。' :
          response.status === 405 ? '后端尚未支持断开设备连接，请更新后端服务。' :
          response.status === 400 ? '设备 ID 无效，请刷新设备后重试。' :
          response.status === 429 ? '操作过于频繁，请稍后重试。' :
          response.status >= 300 && response.status < 400 ? '后端返回了重定向，请检查后端服务地址。' :
          response.status >= 500 ? '后端设备服务暂时异常，请稍后重试。' : '未能断开设备连接，请重试。'
        throw new AuthError(message, `device_disconnect_http_${response.status}`)
      }
      const body = await readBody(response, MAX_DEVICE_RESPONSE_BYTES)
      let data: Record<string, unknown>
      try { data = object(JSON.parse(body)) } catch { throw new AuthError('断开连接响应格式不正确，请检查后端接口。', 'device_disconnect_invalid_response') }
      if (typeof data.disconnected !== 'boolean') {
        throw new AuthError('断开连接响应格式不正确，请检查后端接口。', 'device_disconnect_invalid_response')
      }
      const current = this.getConnectionCredentials()
      if (!current || current.backendUrl !== credentials.backendUrl || current.accessToken !== credentials.accessToken || this.getState().user?.publicId !== auth.user?.publicId) {
        throw new AuthError('后端地址或登录状态已变化，请刷新当前账号的设备列表。', 'devices_identity_changed')
      }
      this.log.write({ event: 'device_disconnect_success', disconnected: data.disconnected ? 1 : 0, elapsedMs: this.now() - started })
      return { ok: true, value: { deviceId, disconnected: data.disconnected }, logPath: this.log.path }
    } catch (error) {
      const failure = networkFailure(error)
      this.log.write({ event: 'device_disconnect_failed', category: failure.category, elapsedMs: this.now() - started })
      return { ok: false, message: failure.message, logPath: this.log.path }
    }
  }

  private applyUpdatedUser(credentials: BackendConnectionCredentials, expectedPublicId: string, user: BackendUser): BackendAuthState {
    const saved = object(JSON.parse(this.dependencies.decrypt(this.store.getSetting(AUTH_KEY) ?? '')))
    if (saved.accessToken !== credentials.accessToken || saved.backendUrl !== credentials.backendUrl || user.publicId !== expectedPublicId) {
      return this.getState()
    }
    const secret = this.dependencies.encrypt(JSON.stringify({ ...saved, user }))
    if (secret) {
      this.store.setSettings({ [AUTH_KEY]: secret })
      this.dependencies.onAuthStateChanged?.(this.getState())
    }
    return this.getState()
  }

  async updateProfile(patch: BackendProfilePatch): Promise<BackendAuthResult<BackendAuthState>> {
    const started = this.now()
    try {
      const credentials = this.getConnectionCredentials()
      const before = this.getState()
      if (!credentials || !before.user) throw new AuthError('请先登录 Web2Term 账号。', 'login_required')

      const payload: Record<string, unknown> = {}
      if (patch?.nickname !== undefined) {
        if (typeof patch.nickname !== 'string') throw new AuthError('昵称格式无效。', 'profile_invalid_nickname')
        const nickname = patch.nickname.trim()
        if (!nickname || [...nickname].length > 32 || /\p{Cc}/u.test(nickname)) {
          throw new AuthError('昵称需为 1–32 个字符，不能包含换行或控制字符。', 'profile_invalid_nickname')
        }
        payload.nickname = nickname
      }
      if (patch?.clearAvatar === true) {
        payload.clearAvatar = true
      }
      if (Object.keys(payload).length === 0) {
        throw new AuthError('没有需要保存的修改。', 'profile_empty_update')
      }

      const response = await this.request(credentials.backendUrl.replace(/\/$/u, '') + '/api/user/me', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${credentials.accessToken}`
        },
        body: JSON.stringify(payload),
        redirect: 'manual',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      })
      const raw = await readBody(response)
      if (response.status !== 200) {
        if (response.status === 401) this.rejectCredentials(credentials)
        let serverMessage = ''
        try {
          const body = object(JSON.parse(raw))
          if (typeof body.message === 'string' && body.message.length <= 200) serverMessage = body.message
        } catch { /* ignore */ }
        const message = response.status === 401 ? '登录已失效，请重新登录。' :
          response.status === 404 || response.status === 405 ? '当前后端尚未支持修改资料，请更新后端服务。' :
          (serverMessage || '保存资料失败，请稍后重试。')
        throw new AuthError(message, `profile_update_http_${response.status}`)
      }
      const user = readUser(JSON.parse(raw))
      const state = this.applyUpdatedUser(credentials, before.user.publicId, user)
      this.log.write({ event: 'profile_update_success', elapsedMs: this.now() - started })
      return { ok: true, value: state, logPath: this.log.path }
    } catch (error) {
      const failure = networkFailure(error)
      this.log.write({ event: 'profile_update_failed', category: failure.category, elapsedMs: this.now() - started })
      return { ok: false, message: failure.message, logPath: this.log.path }
    }
  }

  async uploadAvatar(
    draft: BackendAvatarUploadDraft,
    onProgress?: (progress: BackendAvatarUploadProgress) => void
  ): Promise<BackendAuthResult<BackendAuthState>> {
    const started = this.now()
    try {
      const credentials = this.getConnectionCredentials()
      const before = this.getState()
      if (!credentials || !before.user) throw new AuthError('请先登录 Web2Term 账号。', 'login_required')

      const bytes = draft?.data instanceof Uint8Array ? draft.data : null
      if (!bytes || bytes.byteLength === 0) throw new AuthError('请选择一张头像图片。', 'avatar_empty')
      if (bytes.byteLength > 5 * 1024 * 1024) throw new AuthError('头像图片不能超过 5MB。', 'avatar_too_large')
      const name = typeof draft.name === 'string' && draft.name.trim() ? draft.name.trim() : 'avatar.png'
      const mimeType = typeof draft.mimeType === 'string' && draft.mimeType.trim() ? draft.mimeType.trim() : 'application/octet-stream'

      const url = credentials.backendUrl.replace(/\/$/u, '') + '/api/user/me/avatar'
      let status: number
      let raw: string

      if (this.dependencies.uploadWithProgress) {
        const boundary = `----Web2TermAvatar${randomBytes(12).toString('hex')}`
        const safeName = name.replace(/[\r\n]/g, '').replace(/\\/g, '\\\\').replace(/"/g, '\\"')
        const safeMime = mimeType.replace(/[\r\n]/g, '') || 'application/octet-stream'
        const body = Buffer.concat([
          Buffer.from(
            `--${boundary}\r\n` +
            `Content-Disposition: form-data; name="file"; filename="${safeName}"\r\n` +
            `Content-Type: ${safeMime}\r\n\r\n`,
            'utf8'
          ),
          Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
          Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8')
        ])
        const uploaded = await this.dependencies.uploadWithProgress(
          url + '?stream=1',
          {
            Accept: 'application/x-ndjson, application/json',
            Authorization: `Bearer ${credentials.accessToken}`,
            'Content-Type': `multipart/form-data; boundary=${boundary}`
          },
          body,
          ({ percent, phase }) => onProgress?.({ percent, phase }),
          60_000,
          MAX_RESPONSE_BYTES
        )
        status = uploaded.status
        raw = uploaded.bodyText
      } else {
        const copy = new Uint8Array(bytes.byteLength)
        copy.set(bytes)
        const form = new FormData()
        form.append('file', new Blob([copy.buffer], { type: mimeType }), name)
        const response = await this.request(url, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${credentials.accessToken}`
          },
          body: form,
          redirect: 'manual',
          signal: AbortSignal.timeout(60_000)
        })
        status = response.status
        raw = await readBody(response)
      }

      if (status !== 200) {
        if (status === 401) this.rejectCredentials(credentials)
        let serverMessage = ''
        try {
          const body = object(JSON.parse(raw))
          if (typeof body.message === 'string' && body.message.length <= 200) serverMessage = body.message
        } catch { /* ignore */ }
        const message = status === 401 ? '登录已失效，请重新登录。' :
          status === 404 || status === 405 ? '当前后端尚未支持上传头像，请更新后端服务。' :
          status === 413 ? '头像图片不能超过 5MB。' :
          status === 503 ? (serverMessage || '后端尚未配置文件上传服务。') :
          (serverMessage || '头像上传失败，请稍后重试。')
        throw new AuthError(message, `avatar_upload_http_${status}`)
      }
      const user = readUser(JSON.parse(raw))
      const state = this.applyUpdatedUser(credentials, before.user.publicId, user)
      onProgress?.({ percent: 100, phase: 'processing' })
      this.log.write({ event: 'avatar_upload_success', elapsedMs: this.now() - started })
      return { ok: true, value: state, logPath: this.log.path }
    } catch (error) {
      const failure = networkFailure(error)
      this.log.write({ event: 'avatar_upload_failed', category: failure.category, elapsedMs: this.now() - started })
      return { ok: false, message: failure.message, logPath: this.log.path }
    }
  }

  /**
   * Re-read the signed-in account from GET /api/user/me so role changes (e.g. promotion to
   * ADMIN) apply without a new login. Failures keep the saved state; the token is never exposed.
   */
  async refreshProfile(): Promise<BackendAuthState> {
    const credentials = this.getConnectionCredentials()
    const before = this.getState()
    if (!credentials || !before.user) return before
    try {
      const response = await this.request(credentials.backendUrl.replace(/\/$/u, '') + '/api/user/me', {
        method: 'GET', headers: { Accept: 'application/json', Authorization: `Bearer ${credentials.accessToken}` },
        redirect: 'manual', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      })
      if (response.status === 401) {
        // Revoked, disabled or otherwise rejected: forget the login so the app asks for a new one.
        await response.body?.cancel()
        this.rejectCredentials(credentials)
        return this.getState()
      }
      if (response.status !== 200) { await response.body?.cancel(); return this.getState() }
      const user = readUser(JSON.parse(await readBody(response)))
      const saved = object(JSON.parse(this.dependencies.decrypt(this.store.getSetting(AUTH_KEY) ?? '')))
      // Ignore the answer if the login changed while the request was in flight.
      if (saved.accessToken !== credentials.accessToken || saved.backendUrl !== credentials.backendUrl || user.publicId !== before.user.publicId) return this.getState()
      const previous = readUser(saved.user)
      if (previous.email === user.email && previous.nickname === user.nickname && previous.avatarUrl === user.avatarUrl && previous.role === user.role) return this.getState()
      const secret = this.dependencies.encrypt(JSON.stringify({ ...saved, user }))
      if (secret) {
        this.store.setSettings({ [AUTH_KEY]: secret })
        this.dependencies.onAuthStateChanged?.(this.getState())
      }
      return this.getState()
    } catch { return this.getState() }
  }

  /** Remove the saved login only if it is still the one the backend rejected. */
  rejectCredentials(rejected: BackendConnectionCredentials): void {
    try {
      const saved = object(JSON.parse(this.dependencies.decrypt(this.store.getSetting(AUTH_KEY) ?? '')))
      if (saved.accessToken !== rejected.accessToken || saved.backendUrl !== rejected.backendUrl) return
    } catch { return }
    this.logout()
    this.log.write({ event: 'login_rejected_by_backend' })
  }

  logout(): BackendAuthState {
    this.generation++
    this.store.setSettings({ [AUTH_KEY]: '' })
    this.dependencies.onLoginChanged?.()
    const state = this.getState()
    this.dependencies.onAuthStateChanged?.(state)
    return state
  }

  /** A login for one server must never be reused after changing servers. */
  setBackendUrl(backendUrl: string): void {
    this.updateBackendSettings({ backendUrl })
  }

  updateBackendSettings(patch: BackendSettingsPatch): BackendSettings {
    const previous = readBackendSettings(this.store)
    const next = saveBackendSettings(this.store, patch)
    if (previous.backendUrl !== next.backendUrl || previous.forceDefaultBackendUrl !== next.forceDefaultBackendUrl) {
      this.generation++
      this.dependencies.onBackendUrlSaved(next.backendUrl)
      if (previous.backendUrl !== next.backendUrl) this.dependencies.onLoginChanged?.()
      this.dependencies.onAuthStateChanged?.(this.getState())
    }
    return next
  }

  private allowedBackendUrl(value: unknown): string {
    const backendUrl = requiredUrl(value)
    if (readBackendSettings(this.store).forceDefaultBackendUrl && backendUrl !== DEFAULT_BACKEND_URL) {
      throw new AuthError('当前使用 Web2Term 官方服务器。请在「账号与同步」中保存自定义服务器地址后再登录。', 'forced_backend')
    }
    return backendUrl
  }

  private async post(backendUrl: string, endpoint: string, body: Record<string, string>, expectedStatus: number): Promise<unknown> {
    const started = this.now()
    this.log.write({ event: 'request_start', endpoint })
    try {
      const response = await this.request(backendUrl.replace(/\/$/u, '') + endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      })
      this.log.write({ event: 'response', endpoint, status: response.status, elapsedMs: this.now() - started })
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel()
        throw new AuthError('后端返回了重定向，请直接填写最终服务地址。', 'redirect')
      }
      const text = await readBody(response)
      let data: unknown
      try { data = text ? JSON.parse(text) : null } catch { data = null }
      if (response.status !== expectedStatus) {
        const errorCode = object(data).code
        const message = typeof errorCode === 'string' && Object.hasOwn(ERROR_MESSAGES, errorCode) ? ERROR_MESSAGES[errorCode] :
          response.status === 429 ? ERROR_MESSAGES.LOGIN_CODE_TOO_FREQUENT :
          response.status === 404 ? '登录接口不存在，请检查后端地址及部署路径。' :
          response.status >= 500 ? '后端服务暂时异常，请稍后重试。' :
          response.status === 401 ? '登录被拒绝，请检查验证码后重试。' :
          response.status === 403 ? '后端拒绝了登录请求，请联系管理员。' :
          '后端响应不符合登录接口约定，请检查后端地址。'
        const retryHeader = Number(response.headers.get('retry-after'))
        throw new AuthError(message, `http_${response.status}`, response.status === 429 ? (Number.isFinite(retryHeader) && retryHeader > 0 ? Math.min(3600, Math.ceil(retryHeader)) : 60) : undefined)
      }
      return data
    } catch (error) {
      const failure = networkFailure(error)
      this.log.write({ event: 'request_failed', endpoint, category: failure.category, elapsedMs: this.now() - started })
      throw failure
    }
  }

  private async operation<T>(name: string, action: () => Promise<T>): Promise<BackendAuthResult<T>> {
    if (this.busy) return { ok: false, message: '已有登录请求正在处理，请稍候。', logPath: this.log.path }
    this.busy = true
    try {
      const value = await action()
      this.log.write({ event: `${name}_success` })
      return { ok: true, value, logPath: this.log.path }
    } catch (error) {
      const failure = error instanceof AuthError ? error : new AuthError('登录信息保存失败，请检查本地存储后重试。', 'storage')
      this.log.write({ event: `${name}_failed`, category: failure.category })
      return {
        ok: false, message: failure.message, logPath: this.log.path, retryAfterSeconds: failure.retryAfterSeconds,
        ...(['network', 'timeout', 'connection_refused', 'dns', 'tls'].includes(failure.category) ? { networkIssue: true } : {})
      }
    } finally { this.busy = false }
  }

  sendCode(draft: BackendLoginCodeDraft): Promise<BackendAuthResult<{ resendAfterSeconds: number }>> {
    return this.operation('send_code', async () => {
      const backendUrl = this.allowedBackendUrl(draft?.backendUrl)
      const email = emailAddress(draft?.email)
      await this.post(backendUrl, '/api/user/login/code', { email }, 204)
      return { resendAfterSeconds: 60 }
    })
  }

  login(draft: BackendLoginDraft): Promise<BackendAuthResult<BackendAuthState>> {
    return this.operation('login', async () => {
      const backendUrl = this.allowedBackendUrl(draft?.backendUrl)
      const email = emailAddress(draft?.email)
      const code = typeof draft?.code === 'string' ? draft.code.trim() : ''
      if (!/^\d{6}$/u.test(code)) throw new AuthError('验证码必须是 6 位数字。', 'invalid_code')
      const generation = this.generation
      const previousUrl = this.store.getSetting(URL_KEY) ?? ''
      const data = object(await this.post(backendUrl, '/api/user/login', { email, code }, 200))
      if (typeof data.accessToken !== 'string' || !data.accessToken || data.accessToken.length > 16384 || /\s/u.test(data.accessToken) || data.tokenType !== 'Bearer') {
        throw new AuthError('后端返回的登录凭据格式不正确。', 'invalid_response')
      }
      if (typeof data.expiresInSeconds !== 'number' || !Number.isSafeInteger(data.expiresInSeconds) || data.expiresInSeconds <= 0) {
        throw new AuthError('后端返回的登录有效期不正确。', 'invalid_response')
      }
      const expiresAt = this.now() + data.expiresInSeconds * 1000
      if (!Number.isFinite(expiresAt) || expiresAt > 8.64e15) throw new AuthError('后端返回的登录有效期超出范围。', 'invalid_response')
      const saved: SavedLogin = { backendUrl, accessToken: data.accessToken, tokenType: 'Bearer', expiresAt: new Date(expiresAt).toISOString(), user: readUser(data.user) }
      if (saved.user.email.toLowerCase() !== email.toLowerCase()) throw new AuthError('后端返回的登录邮箱与请求不一致。', 'invalid_response')
      if (previousUrl !== (this.store.getSetting(URL_KEY) ?? '')) {
        throw new AuthError('后端地址已变更，请重新打开登录。', 'server_changed')
      }
      if (generation !== this.generation) throw new AuthError('登录状态已变化，请重新打开登录。', 'login_changed')
      this.allowedBackendUrl(backendUrl)
      let secret: string
      try { secret = this.dependencies.encrypt(JSON.stringify(saved)) } catch {
        throw new AuthError('无法加密保存登录信息，请检查系统凭据存储后重试。', 'encryption')
      }
      if (!secret) throw new AuthError('无法加密保存登录信息，请重试。', 'encryption')
      this.store.setSettings({ [URL_KEY]: backendUrl, [AUTH_KEY]: secret })
      this.dependencies.onBackendUrlSaved(backendUrl)
      this.dependencies.onLoginChanged?.()
      const state = this.getState()
      this.dependencies.onAuthStateChanged?.(state)
      return state
    })
  }
}
