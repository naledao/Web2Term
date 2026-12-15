import { normalizeBackendUrl } from '../shared/backend-url'
import {
  DEEPSEEK_MODEL_REFRESH_MS, isValidDeepSeekModelName, isValidDeepSeekThinkingEffort
} from '../shared/deepseek-model'
import type { DeepSeekModelConfig, DeepSeekModelResult } from '../shared/deepseek-model'

const API = '/api/v1/deepseek-model'
const MAX_BYTES = 64 * 1024
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const timestamp = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000
const invalid = (): never => { throw new Error('模型配置响应格式异常，请稍后重试。') }

function parseConfig(value: unknown): DeepSeekModelConfig {
  const row = object(value)
  if (!isValidDeepSeekModelName(row.modelName) || !isValidDeepSeekThinkingEffort(row.thinkingEffort) || !timestamp(row.updatedAt)) {
    return invalid()
  }
  return { modelName: row.modelName, thinkingEffort: row.thinkingEffort, updatedAt: row.updatedAt }
}

/** Public read-only API: no login token, admin token, or renderer-supplied URL. */
export class DeepSeekModelService {
  private revision = 0
  private active = new Set<AbortController>()
  private cached: { source: string; value: DeepSeekModelConfig; fetchedAt: number } | null = null
  private inFlight: { source: string; promise: Promise<DeepSeekModelResult> } | null = null

  constructor(
    private readonly context: () => { backendUrl: string },
    private readonly request: typeof fetch = fetch,
    private readonly now: () => number = Date.now
  ) {}

  invalidate(): void {
    this.revision++
    this.cached = null
    this.inFlight = null
    for (const controller of this.active) controller.abort()
  }

  private snapshot(): { backendUrl: string; source: string } {
    let backendUrl = ''
    try { backendUrl = normalizeBackendUrl(this.context().backendUrl) } catch { backendUrl = '' }
    return { backendUrl, source: `${this.revision}:${backendUrl}` }
  }

  get(force = false): Promise<DeepSeekModelResult> {
    const state = this.snapshot()
    if (!state.backendUrl) {
      return Promise.resolve({ ok: false, source: state.source, message: '请先在“设置 → 账号与同步”中填写服务器地址。' })
    }
    if (!force && this.cached && this.cached.source === state.source && this.now() - this.cached.fetchedAt < DEEPSEEK_MODEL_REFRESH_MS) {
      return Promise.resolve({ ok: true, source: state.source, value: this.cached.value })
    }
    if (this.inFlight && this.inFlight.source === state.source) {
      return this.inFlight.promise
    }
    const promise = this.fetch(state.backendUrl, state.source).finally(() => {
      if (this.inFlight?.promise === promise) this.inFlight = null
    })
    this.inFlight = { source: state.source, promise }
    return promise
  }

  private async fetch(backendUrl: string, source: string): Promise<DeepSeekModelResult> {
    const controller = new AbortController()
    const current = (): boolean => this.snapshot().source === source
    this.active.add(controller)
    try {
      let response: Response
      try {
        response = await this.request(backendUrl.replace(/\/$/u, '') + API, {
          method: 'GET', redirect: 'manual', credentials: 'omit', cache: 'no-store',
          headers: { Accept: 'application/json' },
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])
        })
      } catch {
        throw new Error(current() ? '无法连接后端或请求超时，请稍后重试。' : '后端地址或配置已变更，请重试。')
      }
      if (response.status !== 200) {
        await response.body?.cancel()
        throw new Error(
          response.status >= 300 && response.status < 400 ? '后端返回了重定向，请在设置中填写最终服务地址。' :
            response.status === 404 || response.status === 405 ? '后端尚未提供 DeepSeek 模型配置接口，请更新后端服务。' :
              response.status === 429 ? '请求过于频繁，请稍后重试。' : 'DeepSeek 模型配置暂时不可用，请稍后重试。'
        )
      }
      const reader = response.body?.getReader()
      if (!reader) return invalid()
      const chunks: Uint8Array[] = []
      let size = 0
      try {
        while (true) {
          const part = await reader.read()
          if (part.done) break
          size += part.value.byteLength
          if (size > MAX_BYTES) { await reader.cancel(); return invalid() }
          chunks.push(part.value)
        }
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('模型配置响应')) throw error
        throw new Error('模型配置响应读取失败，请重试。')
      } finally {
        reader.releaseLock()
      }
      if (!current()) throw new Error('后端地址或配置已变更，请重试。')
      let raw: unknown
      try { raw = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown } catch { return invalid() }
      const value = parseConfig(raw)
      if (!current()) throw new Error('后端地址或配置已变更，请重试。')
      this.cached = { source, value, fetchedAt: this.now() }
      return { ok: true, source, value }
    } catch (error) {
      return { ok: false, source, message: error instanceof Error ? error.message : '读取 DeepSeek 模型配置失败，请重试。' }
    } finally {
      this.active.delete(controller)
    }
  }
}
