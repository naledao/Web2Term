import { net, session } from 'electron'
import WebSocket from 'ws'
import type { ClientOptions } from 'ws'
import { HttpsProxyAgent } from 'https-proxy-agent'
import { normalizeSoftwareProxy } from '../shared/software-proxy'
import { createUploadReader, requestProgress } from './upload-response'
import type { SoftwareUploadResponse, UploadProgress } from './upload-response'

// In-memory session: never share browser cookies, cache or per-platform proxy settings.
const PARTITION = 'software-network'
let configuration: Promise<void> | null = null
let activeProxy: string | undefined

/** Serialize changes and make HTTP callers wait until the selected route is applied. */
export function applySoftwareProxy(value: string): Promise<void> {
  const proxy = normalizeSoftwareProxy(value)
  const pending = (configuration ?? Promise.resolve()).catch(() => {}).then(async () => {
    const softwareSession = session.fromPartition(PARTITION)
    await softwareSession.setProxy(proxy ? { mode: 'fixed_servers', proxyRules: proxy } : { mode: 'direct' })
    await softwareSession.closeAllConnections()
    activeProxy = proxy
  })
  configuration = pending
  return pending
}

/** Backend services retain their explicit Authorization headers, but never send cookies. */
export const softwareFetch: typeof fetch = async (input, init) => {
  if (!configuration) throw new Error('软件网络尚未初始化，请重试。')
  await configuration
  return session.fromPartition(PARTITION).fetch(input instanceof URL ? input.href : input, {
    ...init, credentials: 'omit', cache: 'no-store'
  })
}

/**
 * Stream a POST body through the software-network Electron session with real write progress.
 * Redirects are never followed so Authorization headers cannot leak across hosts.
 */
export async function softwareUploadWithProgress(
  url: string,
  headers: Record<string, string>,
  body: Buffer,
  onProgress: (progress: UploadProgress) => void,
  timeoutMs = 90_000,
  maxResponseBytes = 8 * 1024 * 1024,
  signal?: AbortSignal
): Promise<SoftwareUploadResponse> {
  if (!configuration) throw new Error('软件网络尚未初始化，请重试。')
  await configuration

  signal?.throwIfAborted()
  return await new Promise<SoftwareUploadResponse>((resolve, reject) => {
    let settled = false
    const req = net.request({
      method: 'POST',
      url,
      session: session.fromPartition(PARTITION),
      redirect: 'manual',
      credentials: 'omit',
      cache: 'no-store'
    })
    for (const [key, value] of Object.entries(headers)) {
      req.setHeader(key, value)
    }

    const finish = (fn: () => void): void => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', abort)
      clearTimeout(timer)
      clearInterval(progressTimer)
      fn()
    }

    const abort = (): void => finish(() => {
      req.abort()
      reject(new Error('Upload cancelled'))
    })
    signal?.addEventListener('abort', abort, { once: true })

    const timer = setTimeout(() => {
      finish(() => {
        req.abort()
        reject(new Error('upload timeout'))
      })
    }, timeoutMs)

    const total = body.byteLength
    let lastPercent = 0
    onProgress(requestProgress(0, total))

    // Poll Chromium's real network-layer upload progress while the request is in flight.
    const progressTimer = setInterval(() => {
      if (settled) return
      try {
        const progress = req.getUploadProgress()
        if (!progress.active || !progress.started) return
        const resolvedTotal = progress.total > 0 ? progress.total : total
        const resolvedCurrent = Math.min(resolvedTotal, Math.max(0, progress.current))
        const next = requestProgress(resolvedCurrent, resolvedTotal)
        if (next.percent > lastPercent) {
          lastPercent = next.percent
          onProgress(next)
        }
      } catch {
        // Ignore transient errors while the request is closing.
      }
    }, 80)

    req.on('redirect', statusCode => {
      finish(() => {
        req.abort()
        resolve({ status: statusCode, bodyText: '' })
      })
    })

    req.on('error', error => {
      finish(() => reject(error))
    })

    req.on('response', response => {
      if (settled) return
      clearInterval(progressTimer)
      if (lastPercent < 50 && response.statusCode === 200) onProgress(requestProgress(total, total))
      const reader = createUploadReader(
        response.statusCode, String(response.headers['content-type'] ?? ''), maxResponseBytes, onProgress
      )
      response.on('end', () => {
        if (settled) return
        try {
          const result = reader.end()
          finish(() => resolve(result))
        } catch (error) {
          finish(() => reject(error))
        }
      })
      response.on('aborted', () => finish(() => reject(new Error('Upload response aborted'))))
      response.on('error', error => finish(() => reject(error)))
      response.on('data', chunk => {
        if (settled) return
        try {
          reader.push(chunk)
        } catch (error) {
          finish(() => {
            req.abort()
            reject(error)
          })
        }
      })
    })

    req.end(body)
  })
}

/** Proxy changes affect the next handshake; established terminals keep their current socket. */
export function createSoftwareSocket(url: string, options: ClientOptions): WebSocket {
  if (activeProxy === undefined) throw new Error('软件网络尚未初始化，请重试。')
  return new WebSocket(url, { ...options, agent: activeProxy ? new HttpsProxyAgent(activeProxy) : undefined })
}
