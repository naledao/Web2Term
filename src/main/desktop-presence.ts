import type WebSocket from 'ws'
import { readBackendUrl } from '../shared/backend-url'
import { createSoftwareSocket } from './software-network'

const INITIAL_RETRY_MS = 1_000
const MAX_RETRY_MS = 60_000
const SERVER_PING_TIMEOUT_MS = 45_000

export type DesktopPresenceOs = 'windows' | 'macos' | 'unknown'

export function desktopPresenceOs(platform: string = process.platform): DesktopPresenceOs {
  if (platform === 'win32') return 'windows'
  if (platform === 'darwin') return 'macos'
  return 'unknown'
}

/** Keep the desktop installation visible to its configured backend while the app runs. */
export class DesktopPresence {
  private backendUrl = ''
  private socket: WebSocket | null = null
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private pingTimeout: ReturnType<typeof setTimeout> | undefined
  private retryDelay = INITIAL_RETRY_MS

  constructor(private readonly machineId: string, private readonly platform: string = process.platform) {}

  setBackendUrl(value: string): void {
    const url = readBackendUrl(value)
    if (this.backendUrl === url) return
    this.backendUrl = url
    this.reconnect()
  }

  reconnect(): void {
    this.disconnect()
    this.retryDelay = INITIAL_RETRY_MS
    this.connect()
  }

  dispose(): void {
    this.backendUrl = ''
    this.disconnect()
  }

  private connect(): void {
    if (!this.backendUrl) return
    const url = new URL(this.backendUrl)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    url.pathname = url.pathname.replace(/\/+$/u, '') + '/ws/client-presence'
    try {
      const socket = createSoftwareSocket(url.href, {
        headers: { 'X-Device-Id': this.machineId, 'X-Device-Os': desktopPresenceOs(this.platform) }, followRedirects: false,
        handshakeTimeout: 10_000, maxPayload: 1024, perMessageDeflate: false
      })
      this.socket = socket
      const failed = (): void => {
        if (this.socket !== socket) return
        this.disconnect()
        this.scheduleRetry()
      }
      const watch = (): void => {
        if (this.socket !== socket) return
        clearTimeout(this.pingTimeout)
        this.pingTimeout = setTimeout(failed, SERVER_PING_TIMEOUT_MS).unref()
      }
      socket.once('open', watch)
      // ws automatically answers the backend's Ping frames with Pong.
      socket.on('ping', () => {
        if (this.socket !== socket) return
        this.retryDelay = INITIAL_RETRY_MS
        watch()
      })
      socket.on('error', failed)
      socket.once('close', failed)
    } catch {
      this.scheduleRetry()
    }
  }

  private scheduleRetry(): void {
    const delay = this.retryDelay * (0.8 + Math.random() * 0.2)
    this.retryDelay = Math.min(MAX_RETRY_MS, this.retryDelay * 2)
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined
      this.connect()
    }, delay).unref()
  }

  private disconnect(): void {
    clearTimeout(this.retryTimer)
    clearTimeout(this.pingTimeout)
    this.retryTimer = this.pingTimeout = undefined
    const socket = this.socket
    this.socket = null
    socket?.terminate()
  }
}
