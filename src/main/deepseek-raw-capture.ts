import { appendFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WebContents } from 'electron'

const DEEPSEEK_ORIGIN = 'https://chat.deepseek.com'
const KNOWN_ENDPOINTS = new Set([
  'completion',
  'edit_message',
  'regenerate',
  'resume_stream',
  'continue',
  'history_messages'
])
const CHAT_ENDPOINT_RE = /^\/api\/v0\/chat\/(completion|edit_message|regenerate|resume_stream|continue|history_messages)$/
const CONTENT_PATH_RE = /^response\/(?:fragments\/(?:-1|\d+)\/content|content)$/
const MAX_RECORDS = 24
const MAX_TEXT_CHARS = 512_000
const MAX_SSE_BYTES = 2_000_000
const MAX_HISTORY_BYTES = 4_000_000
const BODY_TIMEOUT_MS = 5_000

export type DeepSeekRawEndpoint =
  | 'completion'
  | 'edit_message'
  | 'regenerate'
  | 'resume_stream'
  | 'continue'
  | 'history_messages'
  | 'stream'

export interface DeepSeekRawRecord {
  endpoint: DeepSeekRawEndpoint
  boundPath: string
  capturedAt: number
  messageId: number | null
  rawText: string
}

interface DeepSeekFragment {
  type: string
  content: string
  status: string
}

interface DeepSeekSseState {
  messageId: number | null
  status: string
  content: string
  fragments: DeepSeekFragment[]
  lastPath: string
  lastOp: string
  paths: string[]
  fragmentTypes: string[]
  eventCount: number
}

interface TrackedRequest {
  requestId: string
  endpoint: DeepSeekRawEndpoint
  boundPath: string
  startedAt: number
  mimeType: string
  status: number | null
  streaming: boolean
  active: boolean
}

function appendCapped(base: string, chunk: string): string {
  if (base.length >= MAX_TEXT_CHARS) return base
  return (base + chunk).slice(0, MAX_TEXT_CHARS)
}

function cloneFragment(item: Record<string, unknown>): DeepSeekFragment {
  return {
    type: typeof item.type === 'string' ? item.type : '',
    content: typeof item.content === 'string' ? item.content.slice(0, MAX_TEXT_CHARS) : '',
    status: typeof item.status === 'string' ? item.status : ''
  }
}

function normalizePatchPath(path: unknown, prefix = ''): string {
  const combined = [prefix, typeof path === 'string' ? path : '']
    .map(part => part.trim())
    .filter(Boolean)
    .join('/')
  const clean = combined.replace(/\/+/g, '/').replace(/^\/+|\/+$/g, '')
  if (!clean) return ''
  if (clean === 'response' || clean.startsWith('response/')) return clean
  if (
    clean === 'fragments' ||
    clean.startsWith('fragments/') ||
    clean === 'content' ||
    clean === 'status' ||
    clean === 'message_id'
  ) {
    return 'response/' + clean
  }
  return clean
}

function safePathToken(path: string): string {
  return path.replace(/[^a-zA-Z0-9_/-]/g, '').slice(0, 64)
}

function noteMeta(acc: DeepSeekSseState, path: string, fragments?: DeepSeekFragment[]): void {
  const safe = safePathToken(path)
  if (safe && acc.paths.length < 16 && !acc.paths.includes(safe)) acc.paths.push(safe)
  if (fragments) {
    for (const frag of fragments) {
      const type = frag.type.toUpperCase()
      if (/^[A-Z0-9_]{1,24}$/.test(type) && acc.fragmentTypes.length < 8 && !acc.fragmentTypes.includes(type)) {
        acc.fragmentTypes.push(type)
      }
    }
  }
}

function applyResponseSnapshot(acc: DeepSeekSseState, snap: Record<string, unknown>): void {
  if (Number.isSafeInteger(snap.message_id)) acc.messageId = Number(snap.message_id)
  if (typeof snap.status === 'string') acc.status = snap.status
  if (typeof snap.content === 'string') acc.content = snap.content.slice(0, MAX_TEXT_CHARS)
  if (Array.isArray(snap.fragments)) {
    acc.fragments = snap.fragments
      .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
      .map(cloneFragment)
    noteMeta(acc, 'response/fragments', acc.fragments)
  }
}

function resolveFragment(acc: DeepSeekSseState, segment: string): DeepSeekFragment | null {
  const index = segment === '-1' ? acc.fragments.length - 1 : Number(segment)
  if (!Number.isInteger(index) || index < 0 || index >= acc.fragments.length) return null
  return acc.fragments[index]
}

function applySseOp(acc: DeepSeekSseState, op: unknown, prefix = ''): void {
  if (!op || typeof op !== 'object') return
  const record = op as Record<string, unknown>
  acc.eventCount += 1
  if (Number.isSafeInteger(record.response_message_id)) acc.messageId = Number(record.response_message_id)
  if (record.o === 'BATCH' && Array.isArray(record.v)) {
    const nextPrefix = normalizePatchPath(record.p, prefix)
    for (const child of record.v) applySseOp(acc, child, nextPrefix)
    return
  }
  if (!record.p && !record.o) {
    const v = record.v
    if (v && typeof v === 'object' && 'response' in v) {
      const response = (v as Record<string, unknown>).response
      if (response && typeof response === 'object') {
        applyResponseSnapshot(acc, response as Record<string, unknown>)
        return
      }
    }
    if (record.response && typeof record.response === 'object') {
      applyResponseSnapshot(acc, record.response as Record<string, unknown>)
      return
    }
    if (typeof v === 'string' && CONTENT_PATH_RE.test(acc.lastPath) && (acc.lastOp || 'APPEND') === 'APPEND') {
      if (acc.lastPath === 'response/content') {
        acc.content = appendCapped(acc.content, v)
      } else {
        const match = /^response\/fragments\/(-1|\d+)\/content$/.exec(acc.lastPath)
        const frag = match ? resolveFragment(acc, match[1]) : null
        if (frag) frag.content = appendCapped(frag.content, v)
      }
    }
    return
  }
  const path = normalizePatchPath(record.p, prefix)
  if (!path) return
  const action = typeof record.o === 'string' ? record.o.toUpperCase() : (typeof record.v === 'string' ? 'APPEND' : 'SET')
  acc.lastPath = path
  acc.lastOp = action
  noteMeta(acc, path)

  if (path === 'response') {
    if (record.v && typeof record.v === 'object') applyResponseSnapshot(acc, record.v as Record<string, unknown>)
    return
  }
  if (path === 'response/fragments') {
    const incoming = Array.isArray(record.v)
      ? record.v.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object').map(cloneFragment)
      : (record.v && typeof record.v === 'object' ? [cloneFragment(record.v as Record<string, unknown>)] : [])
    if (action === 'APPEND') acc.fragments.push(...incoming)
    else if (action === 'SET' && Array.isArray(record.v)) acc.fragments = incoming
    noteMeta(acc, path, incoming)
    return
  }
  const fragContentMatch = /^response\/fragments\/(-1|\d+)\/content$/.exec(path)
  if (fragContentMatch && typeof record.v === 'string') {
    const frag = resolveFragment(acc, fragContentMatch[1])
    if (frag) frag.content = action === 'SET' ? record.v.slice(0, MAX_TEXT_CHARS) : appendCapped(frag.content, record.v)
    return
  }
  const fragStatusMatch = /^response\/fragments\/(-1|\d+)\/status$/.exec(path)
  if (fragStatusMatch && typeof record.v === 'string') {
    const frag = resolveFragment(acc, fragStatusMatch[1])
    if (frag) frag.status = record.v
    return
  }
  const fragObjMatch = /^response\/fragments\/(-1|\d+)$/.exec(path)
  if (fragObjMatch && record.v && typeof record.v === 'object' && action === 'SET') {
    const index = fragObjMatch[1] === '-1' ? acc.fragments.length - 1 : Number(fragObjMatch[1])
    if (Number.isInteger(index) && index >= 0 && index < acc.fragments.length) {
      acc.fragments[index] = cloneFragment(record.v as Record<string, unknown>)
      noteMeta(acc, path, [acc.fragments[index]])
    }
    return
  }
  if (path === 'response/content' && typeof record.v === 'string') {
    acc.content = action === 'SET' ? record.v.slice(0, MAX_TEXT_CHARS) : appendCapped(acc.content, record.v)
    return
  }
  if (path === 'response/status' && typeof record.v === 'string') {
    acc.status = record.v
    return
  }
  if (path === 'response/message_id' && Number.isSafeInteger(record.v)) {
    acc.messageId = Number(record.v)
  }
}

function responseTextOf(fragments: unknown, fallbackContent: unknown): string {
  if (Array.isArray(fragments) && fragments.length > 0) {
    return fragments
      .filter((item): item is Record<string, unknown> =>
        !!item && typeof item === 'object' && String((item as Record<string, unknown>).type ?? '').toUpperCase() === 'RESPONSE'
      )
      .map(item => typeof item.content === 'string' ? item.content : '')
      .join('')
      .slice(0, MAX_TEXT_CHARS)
  }
  return typeof fallbackContent === 'string' ? fallbackContent.slice(0, MAX_TEXT_CHARS) : ''
}

export interface ParsedDeepSeekRawBody {
  records: DeepSeekRawRecord[]
  paths: string[]
  fragmentTypes: string[]
  eventCount: number
}

/** Parse either a DeepSeek SSE completion stream or a `history_messages` JSON payload into unrendered RESPONSE texts. */
export function parseDeepSeekRawBody(
  body: string,
  mimeType: string,
  endpoint: DeepSeekRawEndpoint,
  boundPath: string,
  capturedAt = Date.now()
): ParsedDeepSeekRawBody {
  const isSse = /event-stream/i.test(mimeType) || (endpoint !== 'history_messages' && /^\s*(?:event:|data:)/.test(body))
  if (!isSse) {
    const parsed = JSON.parse(body) as { data?: { biz_data?: { chat_messages?: unknown } } }
    const messages = parsed?.data?.biz_data?.chat_messages
    if (!Array.isArray(messages)) return { records: [], paths: [], fragmentTypes: [], eventCount: 0 }
    const records: DeepSeekRawRecord[] = []
    const fragmentTypes: string[] = []
    for (const item of messages.slice(-20)) {
      if (!item || typeof item !== 'object') continue
      const msg = item as Record<string, unknown>
      if (String(msg.role ?? '').toUpperCase() !== 'ASSISTANT') continue
      if (Array.isArray(msg.fragments)) {
        for (const frag of msg.fragments) {
          const type = frag && typeof frag === 'object' ? String((frag as Record<string, unknown>).type ?? '').toUpperCase() : ''
          if (/^[A-Z0-9_]{1,24}$/.test(type) && fragmentTypes.length < 8 && !fragmentTypes.includes(type)) {
            fragmentTypes.push(type)
          }
        }
      }
      const rawText = responseTextOf(msg.fragments, msg.content)
      if (!rawText) continue
      records.push({
        endpoint: 'history_messages',
        boundPath,
        capturedAt,
        messageId: Number.isSafeInteger(msg.message_id) ? Number(msg.message_id) : null,
        rawText
      })
    }
    return { records, paths: ['data/biz_data/chat_messages'], fragmentTypes, eventCount: records.length }
  }

  const acc: DeepSeekSseState = {
    messageId: null,
    status: '',
    content: '',
    fragments: [],
    lastPath: '',
    lastOp: '',
    paths: [],
    fragmentTypes: [],
    eventCount: 0
  }
  for (const block of body.split(/\r?\n\r?\n/)) {
    const dataLines: string[] = []
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart())
    }
    if (dataLines.length === 0) continue
    const payload = dataLines.join('\n').trim()
    if (!payload || payload === '[DONE]') continue
    try {
      applySseOp(acc, JSON.parse(payload))
    } catch {
      /* ignore non-JSON keepalives */
    }
  }
  const rawText = responseTextOf(acc.fragments, acc.content)
  return {
    records: rawText
      ? [{ endpoint, boundPath, capturedAt, messageId: acc.messageId, rawText }]
      : [],
    paths: acc.paths,
    fragmentTypes: acc.fragmentTypes,
    eventCount: acc.eventCount
  }
}

function safeJsonLiteral(value: unknown): string {
  return JSON.stringify(value)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

function deepSeekPath(rawUrl: string): string {
  try {
    const url = new URL(rawUrl)
    return url.origin === DEEPSEEK_ORIGIN ? url.pathname : ''
  } catch {
    return ''
  }
}

function boundedTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null
  return Promise.race([
    promise,
    new Promise<T>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), ms)
    })
  ]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

/**
 * Passively reads unrendered DeepSeek chat responses through Chromium's CDP Network domain.
 * Works identically for fetch, cached fetch, XMLHttpRequest, EventSource, and initial history_messages,
 * without patching page globals, reading credentials/tokens, or touching the clipboard.
 */
export class DeepSeekRawCapture {
  private contents: WebContents | null = null
  private attached = false
  private lastSeenEndpoint = ''
  private lastError = ''
  private logFile: string | null = null
  private logBytes = 0
  private readonly requests = new Map<string, TrackedRequest>()
  private readonly records: DeepSeekRawRecord[] = []
  private readonly onDetachBound = (): void => {
    this.attached = false
    this.requests.clear()
    this.lastError = 'detached'
    this.pushState()
  }
  private readonly onMessageBound = (_event: Electron.Event, method: string, params: Record<string, unknown>): void => {
    this.handleCdpMessage(method, params)
  }

  isAttached(contents?: WebContents | null): boolean {
    if (!this.attached || !this.contents || this.contents.isDestroyed()) return false
    if (contents && contents !== this.contents) return false
    try {
      return this.contents.debugger.isAttached()
    } catch {
      return false
    }
  }

  attach(contents: WebContents): boolean {
    if (contents.isDestroyed()) return false
    if (this.contents === contents && this.isAttached(contents)) return true
    this.detach()
    const debuggerApi = contents.debugger
    if (debuggerApi.isAttached()) {
      this.lastError = 'debugger-busy'
      this.writeLog({ event: 'attach-failed', reason: 'debugger-busy' })
      return false
    }
    try {
      debuggerApi.attach('1.3')
    } catch {
      this.lastError = 'attach-failed'
      this.writeLog({ event: 'attach-failed', reason: 'attach-error' })
      return false
    }
    this.contents = contents
    this.attached = true
    this.lastError = ''
    this.writeLog({ event: 'attached' })
    debuggerApi.on('detach', this.onDetachBound)
    debuggerApi.on('message', this.onMessageBound)
    void debuggerApi.sendCommand('Network.enable', {
      maxResourceBufferSize: MAX_HISTORY_BYTES,
      maxTotalBufferSize: 4 * MAX_HISTORY_BYTES
    }).catch(() => {
      this.lastError = 'enable-failed'
      this.writeLog({ event: 'enable-failed' })
      this.pushState()
    })
    return true
  }

  detach(): void {
    const contents = this.contents
    this.contents = null
    const wasAttached = this.attached
    this.attached = false
    this.requests.clear()
    this.records.length = 0
    if (!contents || contents.isDestroyed()) return
    try {
      contents.debugger.removeListener('message', this.onMessageBound)
      contents.debugger.removeListener('detach', this.onDetachBound)
      if (wasAttached && contents.debugger.isAttached()) contents.debugger.detach()
    } catch {
      /* contents may already be closing */
    }
  }

  /** Replay buffered raw replies after the interceptor is (re)injected on did-finish-load. */
  syncToPage(): void {
    this.pushState()
    if (this.records.length > 0) this.pushRecords(this.records)
  }

  /** Record metadata-only fingerprint mismatch diagnostics without any reply text. */
  logMismatch(payload: Record<string, unknown>): void {
    const safe: Record<string, unknown> = { event: 'mismatch' }
    for (const key of ['domLen', 'domKeyLen', 'rawLen', 'rawKeyLen', 'diffAt', 'domCode', 'rawCode', 'recordCount', 'ageMs', 'awaitingAgeMs'] as const) {
      if (typeof payload[key] === 'number' && Number.isFinite(payload[key])) safe[key] = payload[key]
    }
    if (typeof payload.endpoint === 'string' && /^[a-z_]{1,24}$/.test(payload.endpoint)) safe.endpoint = payload.endpoint
    if (typeof payload.lastReplyWaitReason === 'string' && /^[a-z-]{1,32}$/.test(payload.lastReplyWaitReason)) {
      safe.waitReason = payload.lastReplyWaitReason
    }
    this.writeLog(safe)
  }

  private handleCdpMessage(method: string, params: Record<string, unknown>): void {
    const contents = this.contents
    if (!contents || contents.isDestroyed()) return
    const requestId = typeof params.requestId === 'string' ? params.requestId : ''
    if (!requestId) return

    if (method === 'Network.requestWillBeSent') {
      // CDP reuses the request ID across redirects. Re-check the new URL independently.
      this.requests.delete(requestId)
      const type = String(params.type ?? '')
      if (type !== 'XHR' && type !== 'Fetch') return
      const request = params.request as { url?: unknown } | undefined
      const rawUrl = typeof request?.url === 'string' ? request.url : ''
      if (!rawUrl) return
      let url: URL
      try { url = new URL(rawUrl) } catch { return }
      if (url.origin !== DEEPSEEK_ORIGIN || !url.pathname.startsWith('/api/')) return
      const match = CHAT_ENDPOINT_RE.exec(url.pathname)
      let endpoint: DeepSeekRawEndpoint = 'stream'
      let boundPath = deepSeekPath(contents.getURL())
      if (!boundPath) return
      if (match) {
        const candidate = match[1]
        if (KNOWN_ENDPOINTS.has(candidate)) endpoint = candidate as DeepSeekRawEndpoint
        if (endpoint === 'history_messages') {
          const sessionId = url.searchParams.get('chat_session_id') ?? ''
          if (/^[a-zA-Z0-9_-]{1,128}$/.test(sessionId)) boundPath = `/a/chat/s/${sessionId}`
        }
      }
      this.requests.set(requestId, {
        requestId,
        endpoint,
        boundPath,
        startedAt: Date.now(),
        mimeType: '',
        status: null,
        streaming: false,
        active: !!match
      })
      return
    }

    if (method === 'Network.responseReceived') {
      const tracked = this.requests.get(requestId)
      if (!tracked) return
      const response = params.response as { status?: unknown; mimeType?: unknown } | undefined
      const status = typeof response?.status === 'number' ? response.status : null
      const mimeType = typeof response?.mimeType === 'string' ? response.mimeType : ''
      tracked.status = status
      tracked.mimeType = mimeType
      const isStream = /event-stream/i.test(mimeType)
      if (status !== null && status >= 400) {
        this.requests.delete(requestId)
        return
      }
      if (!tracked.active && !isStream) {
        this.requests.delete(requestId)
        return
      }
      tracked.active = true
      tracked.streaming = isStream || tracked.endpoint !== 'history_messages'
      this.lastSeenEndpoint = tracked.endpoint
      this.pushState()
      return
    }

    if (method === 'Network.loadingFailed') {
      if (this.requests.delete(requestId)) {
        this.lastError = 'loading-failed'
        this.pushState()
      }
      return
    }

    if (method === 'Network.loadingFinished') {
      const tracked = this.requests.get(requestId)
      if (!tracked) return
      this.requests.delete(requestId)
      if (!tracked.active) return
      const encodedBytes = typeof params.encodedDataLength === 'number' ? params.encodedDataLength : 0
      const limit = tracked.endpoint === 'history_messages' ? MAX_HISTORY_BYTES : MAX_SSE_BYTES
      if (encodedBytes > limit) {
        this.lastError = 'size-limit'
        this.pushState()
        return
      }
      if (tracked.boundPath === '/') {
        const currentPath = deepSeekPath(contents.getURL())
        if (currentPath.startsWith('/a/chat/s/')) tracked.boundPath = currentPath
      }
      void this.readFinishedResponse(contents, tracked)
    }
  }

  private async readFinishedResponse(contents: WebContents, tracked: TrackedRequest): Promise<void> {
    try {
      const result = await boundedTimeout(
        contents.debugger.sendCommand('Network.getResponseBody', { requestId: tracked.requestId }) as Promise<{ body?: unknown; base64Encoded?: unknown }>,
        BODY_TIMEOUT_MS
      )
      if (this.contents !== contents || contents.isDestroyed()) return
      const rawBody = typeof result?.body === 'string' ? result.body : ''
      const body = result?.base64Encoded === true ? Buffer.from(rawBody, 'base64').toString('utf8') : rawBody
      const limit = tracked.endpoint === 'history_messages' ? MAX_HISTORY_BYTES : MAX_SSE_BYTES
      if (!body || Buffer.byteLength(body, 'utf8') > limit) {
        this.lastError = !body ? 'empty-body' : 'size-limit'
        return
      }
      const parsed = parseDeepSeekRawBody(body, tracked.mimeType, tracked.endpoint, tracked.boundPath, Date.now())
      if (parsed.records.length > 0) {
        this.records.push(...parsed.records)
        if (this.records.length > MAX_RECORDS) {
          this.records.splice(0, this.records.length - MAX_RECORDS)
        }
        this.pushRecords(parsed.records)
      }
      const safeMime = /^[\w.+/-]{1,80}$/.test(tracked.mimeType) ? tracked.mimeType : 'other'
      const rawChars = parsed.records.reduce((sum, item) => sum + item.rawText.length, 0)
      const meta = {
        event: 'captured',
        endpoint: tracked.endpoint,
        mime: safeMime,
        bytes: Buffer.byteLength(body, 'utf8'),
        events: parsed.eventCount,
        extracted: parsed.records.length,
        chars: rawChars,
        fragments: parsed.fragmentTypes,
        paths: parsed.paths.slice(0, 12)
      }
      this.writeLog(meta)
      console.info(
        `[deepseek-raw] endpoint=${meta.endpoint} mime=${safeMime} bytes=${meta.bytes} ` +
        `events=${meta.events} extracted=${meta.extracted} chars=${rawChars} ` +
        `fragments=${parsed.fragmentTypes.join(',') || '-'} paths=${meta.paths.join(',') || '-'}`
      )
    } catch {
      this.lastError = 'body-unavailable'
      this.writeLog({ event: 'read-failed', endpoint: tracked.endpoint, reason: 'body-unavailable' })
    } finally {
      this.pushState()
    }
  }

  private writeLog(metadata: Record<string, unknown>): void {
    try {
      if (this.logBytes > 2 * 1024 * 1024) return
      const now = new Date().toISOString()
      if (!this.logFile) {
        const dir = join(tmpdir(), 'gpt-login-diag')
        mkdirSync(dir, { recursive: true })
        this.logFile = join(dir, `deepseek-raw-${now.replace(/[:.]/g, '-')}-${process.pid}.log`)
      }
      const line = `${now} ${JSON.stringify(metadata)}\n`
      appendFileSync(this.logFile, line, 'utf8')
      this.logBytes += Buffer.byteLength(line)
    } catch {
      /* diagnostic logging must never interrupt capture */
    }
  }

  private pendingForCurrentPage(): number {
    const contents = this.contents
    if (!contents || contents.isDestroyed()) return 0
    const path = deepSeekPath(contents.getURL())
    const now = Date.now()
    let count = 0
    for (const req of this.requests.values()) {
      if (!req.active || now - req.startedAt > 15_000) continue
      if (req.boundPath === path || (req.boundPath === '/' && path.startsWith('/a/chat/s/'))) count += 1
    }
    return count
  }

  private pushState(): void {
    const contents = this.contents
    if (!contents || contents.isDestroyed() || !deepSeekPath(contents.getURL())) return
    const payload = {
      attached: this.attached,
      pending: this.pendingForCurrentPage(),
      lastSeenEndpoint: this.lastSeenEndpoint,
      lastError: this.lastError
    }
    void contents.executeJavaScript(
      `window.__cmdTerminalInterceptor?.updateDeepSeekRawState?.(${safeJsonLiteral(payload)})`
    ).catch(() => { /* page may still be loading */ })
  }

  private pushRecords(records: DeepSeekRawRecord[]): void {
    const contents = this.contents
    if (!contents || contents.isDestroyed() || records.length === 0 || !deepSeekPath(contents.getURL())) return
    // A navigation can commit between queuing the script and running it in the document.
    void contents.executeJavaScript(
      `location.origin === ${safeJsonLiteral(DEEPSEEK_ORIGIN)} && window.__cmdTerminalInterceptor?.ingestDeepSeekRawReplies?.(${safeJsonLiteral(records)})`
    ).catch(() => { /* interceptor may not be injected yet; syncToPage replays after did-finish-load */ })
  }
}
