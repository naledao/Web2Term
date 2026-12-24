import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const KNOWN_ENDPOINTS = new Set([
  'completion',
  'edit_message',
  'regenerate',
  'resume_stream',
  'continue',
  'history_messages',
  'stream'
])

/**
 * Metadata-only logger for DeepSeek raw responses captured by the injected main-world script
 * (`src/main/injected/deepseek-raw-capture.js`). Never stores reply text, URLs, headers, or tokens.
 */
export class DeepSeekRawLog {
  readonly reportTag = `[deepseek-raw:${randomUUID()}] `
  private logFile: string | null = null
  private logBytes = 0

  /** Returns true when `message` belonged to this view's injected raw-capture log channel. */
  consumeConsoleMessage(message: string): boolean {
    if (typeof message !== 'string' || !message.startsWith(this.reportTag)) return false
    let payload: unknown
    try {
      payload = JSON.parse(message.slice(this.reportTag.length))
    } catch {
      return true
    }
    if (!payload || typeof payload !== 'object') return true
    const record = payload as Record<string, unknown>
    if (record.event === 'captured') this.logCaptured(record)
    else if (record.event === 'read-failed') this.logReadFailed(record)
    return true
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

  private logCaptured(payload: Record<string, unknown>): void {
    const endpoint = typeof payload.endpoint === 'string' && KNOWN_ENDPOINTS.has(payload.endpoint) ? payload.endpoint : 'stream'
    const mime = typeof payload.mime === 'string' && /^[\w.+/-]{1,80}$/.test(payload.mime) ? payload.mime : 'other'
    const num = (key: string): number => (typeof payload[key] === 'number' && Number.isFinite(payload[key]) ? payload[key] : 0)
    const fragments = Array.isArray(payload.fragments)
      ? payload.fragments.filter((item): item is string => typeof item === 'string' && /^[A-Z0-9_]{1,24}$/.test(item)).slice(0, 8)
      : []
    const paths = Array.isArray(payload.paths)
      ? payload.paths.filter((item): item is string => typeof item === 'string' && /^[a-zA-Z0-9_/-]{1,64}$/.test(item)).slice(0, 12)
      : []
    const meta = {
      event: 'captured',
      endpoint,
      mime,
      bytes: num('bytes'),
      events: num('events'),
      extracted: num('extracted'),
      chars: num('chars'),
      fragments,
      paths
    }
    this.writeLog(meta)
    console.info(
      `[deepseek-raw] endpoint=${meta.endpoint} mime=${mime} bytes=${meta.bytes} ` +
      `events=${meta.events} extracted=${meta.extracted} chars=${meta.chars} ` +
      `fragments=${fragments.join(',') || '-'} paths=${paths.join(',') || '-'}`
    )
  }

  private logReadFailed(payload: Record<string, unknown>): void {
    const endpoint = typeof payload.endpoint === 'string' && KNOWN_ENDPOINTS.has(payload.endpoint) ? payload.endpoint : 'stream'
    const reason = typeof payload.reason === 'string' && /^[a-z-]{1,32}$/.test(payload.reason) ? payload.reason : 'body-unavailable'
    this.writeLog({ event: 'read-failed', endpoint, reason })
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
}
