import { Client } from 'ssh2'
import type { ClientChannel, SFTPWrapper } from 'ssh2'
import { createHash, randomUUID } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'
import { stat, unlink } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import type { Socket } from 'node:net'
import { basename, posix } from 'node:path'
import type { ExtraTerminalPtySize, SshDownloadTask, SshFileEntry, SshState, SshUploadTask, TerminalLine } from '../shared/types'
import { REMOTE_SHELL_COMMAND, RemoteShell } from './remote-shell'
import { stopSshCommand } from './ssh-command-stop'
import type { GitBackend } from './git'
import { writeGitDiagnostic } from './git-diagnostic'
import { sshWorkingDirectory } from '../shared/ssh-directory'
import { SshPdfPreviewReader } from './ssh-pdf-preview'
import { SshMonitor } from './ssh-monitor'
import type { SshMonitorRequest, SshMonitorSample } from '../shared/ssh-monitor'
import { SshPtyTranscript } from './ssh-pty-transcript'
import { readSshTextFile, saveSshTextFile, withSshFileChannel } from './ssh-file-edit'
import type { SshTextFile, SshTextFileTarget, SshTextFileSaveRequest, SshTextFileSaveResult } from '../shared/ssh-file-edit'
import type { SshPdfPreviewRequest, SshPdfPreviewData } from '../shared/types'

const CONNECT_TIMEOUT_MS = 20_000
const PROXY_TIMEOUT_MS = 15_000

/** How many times a dying command channel is reopened before giving up. */
const MAX_EXEC_ATTEMPTS = 3

/** How long an established command channel must stay alive before a close resets retries. */
const EXEC_STABLE_MS = 30_000

/** Maximum consecutive attempts after an unexpected SSH disconnect. */
const MAX_SSH_RECONNECT_ATTEMPTS = 3
const SSH_RECONNECT_DELAY_MS = 2_000

/** Coalesce bursts of mirrored output into one push per tick. */
const MIRROR_PUSH_INTERVAL_MS = 150

interface HostKeys {
  getSetting(key: string): string | null
  setSetting(key: string, value: string): void
}

/** Verify the SSH host key before completing a connection, storing first-trust fingerprints and blocking silent changes on automatic or restore connections. */
export async function verifySshHost(
  store: HostKeys,
  host: string,
  port: number,
  key: Buffer,
  automatic: boolean,
  confirm: (message: string, fingerprints: { previous: string | null; current: string }) => Promise<boolean>,
  signal: AbortSignal
): Promise<void> {
  const destination = host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`
  const setting = `ssh.hostKey.${JSON.stringify([host.toLowerCase(), port])}`
  const previous = store.getSetting(setting)
  const fingerprint = 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '')
  if (previous === fingerprint) return
  const message = previous ? `SSH 主机 ${destination} 的身份已变化` : `首次核对 SSH 主机 ${destination}`
  if (automatic) throw new Error(`${message}。自动连接已暂停，请手动重连并核对指纹。`)
  const accepted = await confirm(message, { previous, current: fingerprint })
  if (!accepted || signal.aborted) throw new Error(`${message}。未确认主机身份，已取消连接。`)
  // Another session may have pinned a different key while this prompt was open.
  const latest = store.getSetting(setting)
  if (latest === fingerprint) return
  if (latest !== previous) throw new Error('已保存的 SSH 指纹发生变化，请重新连接并核对。')
  store.setSetting(setting, fingerprint)
}

/** Quote one path for the POSIX command used to reopen a killed exec channel. */
function posixQuote(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`
}

/** Everything needed to open one connection. */
export interface SshTarget {
  hostId: string
  name: string
  host: string
  port: number
  username: string
  /** Already resolved: the typed password, or the one decrypted from the database. */
  password: string
  /** Already resolved against the setting. Empty means connect directly. */
  proxy: string
}

/**
 * Dial `host:port` through an HTTP proxy and hand back the tunnel.
 *
 * The proxy in Settings cannot be reused here: it is installed on the embedded
 * page's Electron *session*, while ssh2 asks for a plain socket. So the tunnel is
 * established by hand with CONNECT.
 *
 * Only HTTP(S) proxies are handled. A SOCKS URL gets an explicit message rather
 * than a confusing connection failure — most local proxies (Clash's mixed port,
 * for one) also speak HTTP on the same port, so pointing at that works.
 */
function connectViaHttpProxy(proxyUrl: string, host: string, port: number): Promise<Socket> {
  return new Promise<Socket>((resolve, reject) => {
    let proxy: URL
    try {
      proxy = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(proxyUrl) ? proxyUrl : `http://${proxyUrl}`)
    } catch {
      reject(new Error(`代理地址无法解析：${proxyUrl}`))
      return
    }

    const scheme = proxy.protocol.replace(':', '').toLowerCase()
    if (scheme !== 'http' && scheme !== 'https') {
      reject(
        new Error(`SSH 目前只支持 http:// 代理（HTTP CONNECT），收到的是 ${scheme}://。若代理同时开了 HTTP 端口，请填那个。`)
      )
      return
    }

    const send = scheme === 'https' ? httpsRequest : httpRequest
    const request = send({
      host: proxy.hostname,
      port: Number(proxy.port) || (scheme === 'https' ? 443 : 80),
      method: 'CONNECT',
      path: `${host}:${port}`,
      headers: { Host: `${host}:${port}` },
      timeout: PROXY_TIMEOUT_MS
    })

    request.on('connect', (response, socket) => {
      if (response.statusCode !== 200) {
        socket.destroy()
        reject(
          new Error(`代理拒绝了到 ${host}:${port} 的连接（HTTP ${response.statusCode}）`)
        )
        return
      }
      // ssh2 drives the timing from here; the CONNECT timeout must not fire later.
      socket.setTimeout(0)
      resolve(socket as Socket)
    })
    request.on('timeout', () => {
      request.destroy()
      reject(new Error(`连接代理 ${proxyUrl} 超时`))
    })
    request.on('error', (error) =>
      reject(new Error(`无法连接代理 ${proxyUrl}：${error.message}`))
    )
    request.end()
  })
}

const EMPTY: SshState = {
  status: 'disconnected',
  attached: false,
  name: '',
  target: '',
  hostId: '',
  connectionId: '',
  message: '',
  remoteExec: false,
  modelCwd: '',
  ptyCwd: '',
  lines: []
}

/**
 * One SSH session driving the left terminal pane.
 *
 * Uses `ssh2`, which is pure JavaScript — its native accelerators are optional
 * and were never built here, so nothing needs an Electron ABI rebuild.
 *
 * A connection opens TWO channels, and the distinction matters:
 *
 *   - an interactive PTY shell, which is what the user sees and types into;
 *   - a plain `bash -s` exec channel, which is where the MODEL's commands run.
 *
 * They remain separate because the PTY echoes every byte and prints a prompt between
 * commands, while the exec channel has neither and can therefore be framed exactly
 * for the model. User input is sent to the PTY, so password prompts, `read`, Ctrl-C,
 * and other interactive programs work there. Their directories are tracked
 * independently; the workbench follows the live model execution directory.
 *
 * Worth stating explicitly: SSH traffic does NOT go through the ChatGPT proxy
 * setting. `ssh2` opens its own socket through Node's `net`, and the proxy is
 * applied to the embedded page's Electron *session*, which this never touches.
 * That separation is the whole reason the proxy was scoped that way.
 */
export class SshManager {
  private client: Client | null = null
  private connectionLifetime: AbortController | null = null
  /** Retained for manual retries until the pane is dismissed, including unsaved credentials. */
  private connectionTarget: SshTarget | null = null
  private stream: ClientChannel | null = null
  private readonly transcript = new SshPtyTranscript(
    () => this.homeDir,
    (cwd) => this.syncPtyCwd(cwd)
  )
  /** Working directory parsed from the interactive PTY prompt (best effort). */
  private ptyCwd = ''
  /** Remote $HOME, resolved once so a `~` in the prompt can be expanded. */
  private homeDir = ''
  private state: SshState = { ...EMPTY }

  /** The channel the model's commands run on, once it is up. */
  private exec: RemoteShell | null = null
  private execAttempts = 0
  private reconnectTimer: NodeJS.Timeout | null = null
  private reconnectAttempts = 0
  private reconnectEnabled = false
  private reconnectCwd = ''
  private reconnectPtyCwd = ''
  private mirrorTimer: NodeJS.Timeout | null = null
  private readonly downloads = new Map<string, SshDownloadTask>()
  private readonly downloadChannels = new Map<string, SFTPWrapper>()
  private readonly downloadEmitAt = new Map<string, number>()
  private readonly uploads = new Map<string, SshUploadTask>()
  private readonly uploadChannels = new Map<string, SFTPWrapper>()
  private readonly uploadEmitAt = new Map<string, number>()
  private readonly pdfPreview = new SshPdfPreviewReader(this)
  private readonly monitor = new SshMonitor()
  private readonly textFileSaves = new Set<string>()

  constructor(
    private readonly onChanged: (state: SshState) => void,
    private readonly onDownloadsChanged: (items: SshDownloadTask[]) => void,
    private readonly onUploadsChanged: (items: SshUploadTask[]) => void,
    private readonly verifyHost?: (target: SshTarget, key: Buffer, automatic: boolean, signal: AbortSignal) => Promise<void>
  ) {}

  getState(): SshState {
    return {
      ...this.state,
      // Derived rather than stored: the channel can die at any moment, and a stale
      // `true` here would tell the UI — and the prompt logic — that the model is
      // driving the remote host when it has already fallen back to local.
      remoteExec: this.exec !== null && this.exec.alive,
      modelCwd: this.exec?.cwd ?? '',
      ptyCwd: this.ptyCwd,
      lines: this.transcript.snapshot()
    }
  }

  /**
   * The backend the model's commands should use, or null when this connection
   * cannot offer one and execution has to stay local.
   */
  execShell(): RemoteShell | null {
    return this.exec !== null && this.exec.alive ? this.exec : null
  }

  /** Stable across command-channel reopenings, new after every SSH reconnect. */
  get connectionKey(): object | null { return this.client }

  get hasUnconfirmedPtyCommand(): boolean { return this.stream !== null && this.transcript.hasUnconfirmedCommand }

  get connectionEndpoint(): Pick<SshTarget, 'hostId' | 'host' | 'port' | 'username'> | null {
    const target = this.connectionTarget
    if (!target) return null
    return { hostId: target.hostId, host: target.host, port: target.port, username: target.username }
  }

  readMonitor({ hostId, connectionId, monitorId }: SshMonitorRequest): Promise<SshMonitorSample> {
    if (!this.client || this.state.status !== 'connected' || !hostId || !connectionId ||
        this.state.hostId !== hostId || this.state.connectionId !== connectionId) {
      return Promise.reject(new Error('SSH 主机已断开或切换，请重新打开任务管理器。'))
    }
    return this.monitor.read(this.client, monitorId)
  }

  stopMonitor({ hostId, connectionId, monitorId }: SshMonitorRequest): void {
    if (hostId && connectionId && this.state.hostId === hostId && this.state.connectionId === connectionId) {
      this.monitor.stop(monitorId)
    }
  }

  /**
   * Open a separate command shell on the live connection for background task monitoring.
   */
  openExtraShell(cwd: string, handlers: { onOutput: (chunk: string) => void; onClosed: (interrupted: boolean) => void }): Promise<RemoteShell> {
    const client = this.client
    if (!client || this.state.status !== 'connected') return Promise.reject(new Error('SSH 未连接，请重新连接主机。'))
    const command = cwd.trim() === '' ? REMOTE_SHELL_COMMAND : `cd ${posixQuote(cwd.trim())} && ${REMOTE_SHELL_COMMAND}`
    return new Promise((resolve, reject) => {
      client.exec(command, (error, stream) => {
        if (error) {
          reject(new Error(`无法在远端打开终端：${error.message}`))
          return
        }
        if (this.client !== client) {
          try { stream.close() } catch { /* already gone */ }
          reject(new Error('SSH 连接已断开。'))
          return
        }
        const shell = new RemoteShell(stream, {
          ...handlers,
          stopProcess: (identity, signal) => {
            if (this.client !== client) return Promise.reject(new Error('原 SSH 连接已断开，无法确认命令停止。'))
            return stopSshCommand(client, identity, signal)
          }
        })
        if (cwd.trim() !== '') shell.noteCwd(cwd.trim())
        resolve(shell)
      })
    })
  }

  remoteHome(hostId: string): string {
    return this.state.status === 'connected' && this.state.hostId === hostId ? this.homeDir : ''
  }

  /** Open an independent interactive channel for a user-created terminal. */
  openExtraPty(hostId: string, cwd: string, size: ExtraTerminalPtySize): Promise<ClientChannel> {
    const client = this.client
    if (!client || this.state.status !== 'connected' || this.state.hostId !== hostId) {
      return Promise.reject(new Error('原 SSH 主机未连接。请连接该主机后重新打开终端。'))
    }
    const pty = { term: 'xterm-256color', ...size }
    return new Promise((resolve, reject) => {
      let settled = false
      const timeout = setTimeout(() => {
        settled = true
        reject(new Error('等待远端分配 SSH 交互终端超时。'))
      }, CONNECT_TIMEOUT_MS)
      const opened = (error: Error | undefined, stream?: ClientChannel): void => {
        if (settled) {
          stream?.close()
          return
        }
        settled = true
        clearTimeout(timeout)
        if (error || !stream) {
          reject(new Error(`无法打开 SSH 交互终端：${error?.message || '远端未返回终端通道。'}`))
          return
        }
        if (this.client !== client || this.state.status !== 'connected') {
          stream.close()
          reject(new Error('原 SSH 连接已断开。'))
          return
        }
        resolve(stream)
      }
      try {
        if (cwd === '') {
          client.shell(pty, opened)
        } else {
          // Set the working directory before starting the interactive shell. A command
          // written to a live PTY could instead be consumed by a login or TUI prompt.
          client.exec(`cd ${posixQuote(cwd)} && exec "\${SHELL:-/bin/sh}" -i`, { pty }, opened)
        }
      } catch (error) {
        opened(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  /** Mirror a line produced by the model's own shell into this transcript. */
  pushModelLine(line: TerminalLine): void {
    this.transcript.appendModelLine(line)
    this.scheduleMirrorPush()
  }

  /** Mirror streamed remote output, appended to the trailing output line. */
  pushModelOutput(chunk: string): void {
    if (this.transcript.appendModelOutput(chunk)) this.scheduleMirrorPush()
  }

  /**
   * Start connecting.
   *
   * Returns immediately with `connecting`; the outcome arrives through
   * `onChanged`. A handshake can take twenty seconds, and blocking an IPC reply
   * on it would freeze the dialog that started it.
   */
  connect(target: SshTarget, resumeCwd = '', resumePtyCwd = resumeCwd, automatic = false, preserveTranscript = false, restoring = false): SshState {
    if (!automatic) {
      this.reconnectAttempts = 0
      this.reconnectEnabled = false
      this.reconnectCwd = resumeCwd
      this.reconnectPtyCwd = resumePtyCwd
    }
    this.teardown()
    this.connectionTarget = { ...target }

    if (!automatic && !preserveTranscript) this.transcript.resetStream(true)
    this.execAttempts = 0
    this.ptyCwd = ''
    this.homeDir = ''
    this.state = {
      status: 'connecting',
      attached: true,
      name: target.name,
      target: `${target.host}:${target.port}`,
      hostId: target.hostId,
      connectionId: randomUUID(),
      message: automatic
        ? `正在自动重连 ${target.username}@${target.host}:${target.port}（${this.reconnectAttempts}/${MAX_SSH_RECONNECT_ATTEMPTS}）…`
        : target.proxy
          ? `正在通过代理 ${target.proxy} ${preserveTranscript ? '重新连接' : '连接'} ${target.username}@${target.host}:${target.port}…`
          : `正在${preserveTranscript ? '重新连接' : '连接'} ${target.username}@${target.host}:${target.port}…`,
      // Both are derived in getState(); these are only the values for the window
      // before a command channel exists.
      remoteExec: false,
      modelCwd: '',
  ptyCwd: '',
      lines: []
    }
    this.pushLine('notice', this.state.message)
    this.emit()

    const client = new Client()
    this.client = client
    const lifetime = new AbortController()
    this.connectionLifetime = lifetime
    // ssh2's built-in deadline also counts time spent reading the fingerprint.
    // Bound network waits on both sides of the asynchronous user decision.
    let handshake: NodeJS.Timeout | undefined
    let ready = false
    const armDeadline = (): void => {
      handshake = setTimeout(() => {
        if (this.client === client) this.fail('等待 SSH 握手超时。')
      }, CONNECT_TIMEOUT_MS)
    }
    lifetime.signal.addEventListener('abort', () => clearTimeout(handshake), { once: true })

    client.on('ready', () => {
      if (this.client !== client) return
      ready = true
      clearTimeout(handshake)
      client.shell({ term: 'xterm-256color', cols: 120, rows: 32 }, (error, stream) => {
        if (this.client !== client) {
          try { stream?.close() } catch { /* already gone */ }
          return
        }
        if (error) {
          this.fail(`无法打开远程 shell：${error.message}`)
          return
        }
        this.stream = stream
        this.state = { ...this.state, status: 'connected', message: `已连接 ${this.state.target}` }
        this.reconnectEnabled = true
        this.reconnectAttempts = 0
        this.reconnectCwd = resumeCwd
        this.reconnectPtyCwd = resumePtyCwd
        this.pushLine('notice', `已连接 ${this.state.target}`)

        const output = new StringDecoder('utf8')
        const stderr = new StringDecoder('utf8')
        stream.on('data', (chunk: Buffer) => { if (this.client === client) this.consume(output.write(chunk)) })
        stream.stderr.on('data', (chunk: Buffer) => { if (this.client === client) this.consume(stderr.write(chunk)) })
        stream.on('close', () => {
          if (this.client !== client) return
          this.handleConnectionLost('远程会话已关闭')
        })
        this.emit()
        if (resumePtyCwd.trim() !== '') stream.write(`cd ${posixQuote(resumePtyCwd.trim())}\n`)

        // Opened after the pane is already usable: the model's channel is not
        // needed for the user to start typing, and waiting for it would delay
        // every connection by a round trip.
        this.openExecChannel(client, resumeCwd.trim())
      })
    })

    let verificationError = ''
    client.on('error', (error: Error) => { if (this.client === client) this.fail(verificationError || error.message) })

    client.on('close', () => {
      // A prior error already invalidates this client, preventing duplicate retries.
      if (this.client !== client) return
      if (this.state.status === 'connected') this.handleConnectionLost('连接已断开')
      else if (this.state.status === 'connecting') this.fail(verificationError || 'SSH 连接已关闭')
    })

    /*
     * With a proxy the handshake cannot start until the tunnel exists, so this
     * runs as its own async step. `this.client !== client` guards against the user
     * disconnecting while the proxy was still being dialled.
     */
    void (async () => {
      try {
        const sock = target.proxy
          ? await connectViaHttpProxy(target.proxy, target.host, target.port)
          : undefined
        if (this.client !== client) {
          sock?.destroy()
          return
        }

        armDeadline()
        client.connect({
          host: target.host,
          port: target.port,
          username: target.username,
          password: target.password,
          sock,
          readyTimeout: 0,
          hostVerifier: (key: Buffer, verify: (trusted: boolean) => void): void => {
            if (this.client !== client) { verify(false); return }
            clearTimeout(handshake)
            // ssh2 treats every non-undefined return as a synchronous answer.
            // In particular, never return a Promise from hostVerifier.
            void (async () => {
              try {
                if (!this.verifyHost) throw new Error('当前无法核对 SSH 主机身份。')
                await this.verifyHost(target, key, automatic || restoring, lifetime.signal)
              } catch (error) {
                if (this.client === client) {
                  this.reconnectEnabled = false
                  verificationError = error instanceof Error ? error.message : String(error)
                }
                verify(false)
                return
              }
              if (this.client !== client) { verify(false); return }
              if (!ready) armDeadline()
              verify(true)
            })()
          }
        })
      } catch (error) {
        if (this.client === client) this.fail((error as Error).message)
      }
    })()

    return this.getState()
  }

  /** Retry the attached host without clearing output or replaying commands. */
  reconnect(): SshState | null {
    if (!this.state.attached || !this.connectionTarget) return null
    if (this.state.status === 'connecting') return this.getState()
    // Disconnect clears exec, so its saved directory takes precedence over the independent PTY.
    const cwd = this.exec?.cwd || this.reconnectCwd || this.ptyCwd
    const ptyCwd = this.ptyCwd || this.reconnectPtyCwd || cwd
    this.exec?.dispose(true)
    return this.connect(this.connectionTarget, cwd, ptyCwd, false, true)
  }

  /** Clear the transcript and recreate the current host's shells at the same directory. */
  resetTerminal(): SshState {
    const target = this.connectionTarget
    if (target && this.state.status === 'connected') {
      const cwd = this.exec?.cwd || this.ptyCwd
      const ptyCwd = this.ptyCwd || cwd
      this.exec?.dispose(true)
      this.connect(target, cwd, ptyCwd)
      this.pushLine('notice', '终端已重置，正在重新建立 SSH 会话')
    } else {
      this.transcript.resetStream(true)
      this.pushLine('notice', '终端已重置')
    }
    this.emit()
    return this.getState()
  }

  /** Restore an attached-but-disconnected SSH pane without opening a network connection. */
  restoreAttachment(target: Pick<SshTarget, 'hostId' | 'name' | 'host' | 'port'>): SshState {
    this.teardown()
    this.connectionTarget = null
    this.transcript.resetStream(true)
    this.execAttempts = 0
    this.state = {
      ...EMPTY,
      status: 'disconnected',
      attached: true,
      name: target.name,
      target: target.host ? `${target.host}:${target.port}` : '',
      hostId: target.hostId,
      message: target.host ? '已断开' : '原 SSH 主机配置已移除，请重新选择主机。',
      lines: []
    }
    this.emit()
    return this.getState()
  }

  disconnect(): SshState {
    this.reconnectCwd = this.exec?.cwd || this.ptyCwd || this.reconnectCwd
    this.reconnectPtyCwd = this.ptyCwd || this.reconnectPtyCwd || this.reconnectCwd
    this.pushLine('notice', '正在断开…')
    this.teardown()
    this.state = { ...this.state, status: 'disconnected', message: '已断开' }
    this.emit()
    return this.getState()
  }

  /** Hide the SSH transcript and go back to the local terminal. */
  dismiss(): SshState {
    this.teardown()
    this.connectionTarget = null
    this.transcript.resetStream(true)
    this.state = { ...EMPTY, lines: [] }
    this.emit()
    return this.getState()
  }

  /** Run toolbox Git on a separate channel of the existing SSH connection. */
  gitBackend(): GitBackend {
    const client = this.client
    const hostId = this.state.hostId
    if (!client || this.state.status !== 'connected' || !hostId) {
      throw new Error('SSH 尚未连接，Git 不会回退到本机执行。')
    }
    const verify = (): void => {
      if (this.client !== client || this.state.status !== 'connected' || this.state.hostId !== hostId) {
        throw new Error('SSH 连接已经变化，远程 Git 操作已取消。')
      }
    }
    return {
      kind: 'ssh',
      runGit: (cwd, args, diagnostic) => {
        verify()
        if (!cwd.startsWith('/')) return Promise.reject(new Error('SSH Git 工作目录无效。'))
        const command = `GIT_OPTIONAL_LOCKS=0 GIT_PAGER=cat git -C ${posixQuote(cwd)} ${args.map(posixQuote).join(' ')}`
        return new Promise<string>((resolve, reject) => {
          const requestedAt = performance.now()
          let openedAt: number | null = null
          let channel: ClientChannel | null = null
          let finished = false
          let bytes = 0
          const chunks: Buffer[] = []
          const errors: Buffer[] = []
          const done = (error?: Error, exitCode?: number | null, failure?: 'timeout' | 'output-limit'): void => {
            if (finished) return
            finished = true
            clearTimeout(timer)
            let connectionChanged = false
            try { verify() } catch (connectionError) {
              connectionChanged = true
              error = connectionError instanceof Error ? connectionError : new Error('SSH 连接已经变化。')
            }
            const endedAt = performance.now()
            if (diagnostic) writeGitDiagnostic(diagnostic, {
              event: 'ssh-finish',
              status: connectionChanged ? 'connection-changed' : failure ?? (error ? 'error' : exitCode !== 0 ? 'exit-failed' : 'ok'),
              elapsedMs: endedAt - requestedAt,
              channelWaitMs: (openedAt ?? endedAt) - requestedAt,
              executionMs: openedAt === null ? undefined : endedAt - openedAt,
              bytes, exitCode: exitCode ?? null
            })
            if (error) { reject(error); return }
            if (exitCode !== 0) {
              reject(new Error(Buffer.concat(errors).toString('utf8').trim() || `远程 Git 退出码：${exitCode ?? '未知'}`))
              return
            }
            resolve(Buffer.concat(chunks).toString('utf8'))
          }
          const timer = setTimeout(() => {
            done(new Error('远程 Git 命令超过 60 秒。'), undefined, 'timeout')
            try { channel?.close() } catch { /* channel already gone */ }
          }, 60000)
          client.exec(command, (error, stream) => {
            if (finished) { try { stream?.close() } catch { /* already gone */ }; return }
            if (error || !stream) { done(error || new Error('无法打开远程 Git 通道。')); return }
            channel = stream
            openedAt = performance.now()
            if (diagnostic) writeGitDiagnostic(diagnostic, { event: 'ssh-open', channelWaitMs: openedAt - requestedAt })
            const collect = (chunk: Buffer, target: Buffer[]): void => {
              bytes += chunk.length
              if (bytes > 32 * 1024 * 1024) {
                done(new Error('远程 Git 输出超过 32 MiB。'), undefined, 'output-limit')
                try { stream.close() } catch { /* already gone */ }
              } else target.push(chunk)
            }
            stream.on('data', (chunk: Buffer) => collect(chunk, chunks))
            stream.stderr.on('data', (chunk: Buffer) => collect(chunk, errors))
            stream.once('error', (streamError: Error) => done(streamError))
            stream.once('close', (code: number | null) => done(undefined, code))
          })
        })
      },
      readWorkingFile: async (cwd, path) => {
        verify()
        if (!cwd.startsWith('/') || posix.isAbsolute(path) || path.split('/').includes('..')) {
          throw new Error('远程 Git 文件路径无效。')
        }
        const bytes = await this.readFileForModel(posix.join(cwd, path), hostId, 4 * 1024 * 1024, new AbortController().signal)
        verify()
        return bytes.toString('utf8')
      }
    }
  }
  /** Read a PDF for the app viewer, scoped to the original host and request. */
  previewPdf(request: SshPdfPreviewRequest): Promise<SshPdfPreviewData> {
    return this.pdfPreview.read(request)
  }

  cancelPdfPreview(requestId: string): void {
    this.pdfPreview.cancel(requestId)
  }

  private withTextFile<T>(target: SshTextFileTarget, action: (channel: SFTPWrapper, check: () => void) => Promise<T>): Promise<T> {
    const client = this.client
    const current = (): boolean => !!client && this.client === client && this.state.status === 'connected' && this.state.hostId === target.hostId
    return withSshFileChannel(() => new Promise<SFTPWrapper>((resolve, reject) => {
      if (!client || !current()) { reject(new Error('原 SSH 主机已断开或切换。')); return }
      client.sftp((error, channel) => error ? reject(error) : resolve(channel))
    }), current, action)
  }

  readTextFile(target: SshTextFileTarget): Promise<SshTextFile> {
    return this.withTextFile(target, (channel, check) => readSshTextFile(channel, target, check))
  }

  async saveTextFile(request: SshTextFileSaveRequest): Promise<SshTextFileSaveResult> {
    const key = request.hostId + ':' + posix.normalize(request.path)
    if (this.textFileSaves.has(key)) throw new Error('此文件正在保存，请等待本次保存完成。')
    this.textFileSaves.add(key)
    try { return await this.withTextFile(request, (channel, check) => saveSshTextFile(channel, request, check)) }
    finally { this.textFileSaves.delete(key) }
  }

  /** Read one remote file without modifying it or its parent shell. */
  async readFileForModel(remotePath: string, expectedHostId: string, maxBytes: number, signal: AbortSignal): Promise<Buffer> {
    signal.throwIfAborted()
    const client = this.client
    if (!client || this.state.status !== 'connected' || this.state.hostId !== expectedHostId) throw new Error('原 SSH 主机未连接，文件读取没有转到本机。')
    return new Promise<Buffer>((resolve, reject) => {
      let channel: SFTPWrapper | null = null
      let stream: ReturnType<SFTPWrapper['createReadStream']> | null = null
      let settled = false
      const finish = (error?: Error, bytes?: Buffer): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal.removeEventListener('abort', abort)
        stream?.destroy()
        channel?.end()
        if (error) reject(error)
        else resolve(bytes ?? Buffer.alloc(0))
      }
      const abort = (): void => finish(new Error('文件读取已取消。'))
      const timer = setTimeout(() => finish(new Error('SSH 文件读取超过 60 秒。')), 60000)
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) { abort(); return }
      client.sftp((error, sftp) => {
        if (settled) { sftp?.end(); return }
        if (error) { finish(error); return }
        channel = sftp
        sftp.stat(remotePath, (statError, info) => {
          if (settled) return
          if (statError) { finish(statError); return }
          if (!info.isFile()) {
            finish(new Error(info.isDirectory()
              ? '远端路径是目录，不是普通文件。请改用单个 command JSON（如 rg --files 或 rg -n）定位具体文件，勿改用网页搜索。'
              : '远端路径不是普通文件。'))
            return
          }
          if (info.size > maxBytes) { finish(new Error('远端文件超过本次读取大小上限。')); return }
          const chunks: Buffer[] = []
          let total = 0
          stream = sftp.createReadStream(remotePath, { end: maxBytes })
          stream.on('error', (readError: Error) => finish(readError))
          stream.on('data', (chunk: Buffer) => {
            total += chunk.length
            if (total > maxBytes) { finish(new Error('远端文件读取超过大小上限。')); return }
            chunks.push(chunk)
          })
          stream.on('end', () => {
            if (this.client !== client || this.state.hostId !== expectedHostId) finish(new Error('读取期间 SSH 连接发生变化。'))
            else finish(undefined, Buffer.concat(chunks))
          })
          stream.on('close', () => { if (!settled) finish(new Error('远端文件通道提前关闭。')) })
        })
      })
    })
  }

  async listFiles(remotePath: string): Promise<SshFileEntry[]> {
    const client = this.client
    if (!client || this.state.status !== 'connected') throw new Error('当前没有已连接的 SSH 会话。')
    const dir = remotePath.trim() || '/'
    const sftp = await new Promise<import('ssh2').SFTPWrapper>((resolve, reject) => {
      client.sftp((error, channel) => (error ? reject(error) : resolve(channel)))
    })
    try {
      const entries = await new Promise<import('ssh2').FileEntryWithStats[]>((resolve, reject) => {
        sftp.readdir(dir, (error, list) => (error ? reject(error) : resolve(list)))
      })
      return entries
        .filter((entry) => entry.filename !== '.' && entry.filename !== '..')
        .map((entry): SshFileEntry => ({
          id: dir === '/' ? '/' + entry.filename : posix.join(dir, entry.filename),
          name: entry.filename,
          type: entry.attrs.isDirectory() ? 'folder' : 'file',
          size: entry.attrs.size,
          modifiedAt: entry.attrs.mtime * 1000
        }))
        .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'folder' ? -1 : 1))
    } finally {
      sftp.end()
    }
  }

  /** Current and recently finished downloads, newest first. */
  getDownloads(): SshDownloadTask[] {
    return [...this.downloads.values()]
      .sort((a, b) => b.startedAt - a.startedAt)
      .map((item) => ({ ...item }))
  }

  /** Start one remote-file download without blocking its IPC caller until completion. */
  downloadFile(remotePath: string, localPath: string): void {
    if (!this.client || this.state.status !== 'connected') throw new Error('当前没有已连接的 SSH 会话。')
    const source = remotePath.trim()
    const destination = localPath.trim()
    if (source === '' || destination === '') throw new Error('下载路径不能为空。')

    const task: SshDownloadTask = {
      id: randomUUID(),
      name: basename(source) || source,
      remotePath: source,
      localPath: destination,
      status: 'downloading',
      transferred: 0,
      total: 0,
      startedAt: Date.now(),
      finishedAt: null,
      error: ''
    }
    this.downloads.set(task.id, task)
    this.emitDownloads()
    void this.runDownload(task.id)
  }

  /** Cancel one transfer by closing its dedicated SFTP channel. */
  cancelDownload(id: string): boolean {
    const task = this.downloads.get(id)
    if (!task || task.status !== 'downloading') return false
    task.status = 'cancelled'
    task.finishedAt = Date.now()
    this.emitDownloads()
    try {
      this.downloadChannels.get(id)?.destroy()
    } catch {
      /* the transfer may already be closing */
    }
    return true
  }

  private async runDownload(id: string): Promise<void> {
    const task = this.downloads.get(id)
    const client = this.client
    if (!task || !client) return

    let sftp: SFTPWrapper | null = null
    let transferStarted = false
    try {
      sftp = await new Promise<SFTPWrapper>((resolve, reject) => {
        client.sftp((error, channel) => (error ? reject(error) : resolve(channel)))
      })
      if (task.status !== 'downloading') return
      this.downloadChannels.set(id, sftp)

      await new Promise<void>((resolve, reject) => {
        transferStarted = true
        sftp!.fastGet(
          task.remotePath,
          task.localPath,
          {
            step: (transferred, _chunk, total) => {
              const active = this.downloads.get(id)
              if (!active || active.status !== 'downloading') return
              active.transferred = transferred
              active.total = total
              const now = Date.now()
              const last = this.downloadEmitAt.get(id) ?? 0
              if (now - last >= 100 || (total > 0 && transferred >= total)) {
                this.downloadEmitAt.set(id, now)
                this.emitDownloads()
              }
            }
          },
          (error) => (error ? reject(error) : resolve())
        )
      })

      const completed = this.downloads.get(id)
      if (completed?.status === 'downloading') {
        completed.status = 'completed'
        completed.finishedAt = Date.now()
        if (completed.total > 0) completed.transferred = completed.total
        this.emitDownloads()
      }
    } catch (error) {
      const failed = this.downloads.get(id)
      if (failed?.status === 'downloading') {
        failed.status = 'failed'
        failed.finishedAt = Date.now()
        failed.error = (error as Error).message
        this.emitDownloads()
      }
      if (transferStarted && failed?.status !== 'completed') {
        try {
          await unlink(task.localPath)
        } catch {
          /* partial file may already be gone */
        }
      }
    } finally {
      this.downloadChannels.delete(id)
      this.downloadEmitAt.delete(id)
      if (sftp) {
        try {
          sftp.end()
        } catch {
          /* already closed */
        }
      }
    }
  }

  private emitDownloads(): void {
    this.onDownloadsChanged(this.getDownloads())
  }
  /** Current and recently finished uploads, newest first. */
  getUploads(): SshUploadTask[] {
    return [...this.uploads.values()]
      .sort((a, b) => b.startedAt - a.startedAt)
      .map((item) => ({ ...item }))
  }

  /** Start one task per selected file and return immediately. */
  uploadFiles(localPaths: string[]): SshState {
    if (!this.client || this.state.status !== 'connected') {
      this.pushLine('error', '当前没有已连接的 SSH 会话，无法上传文件。')
      this.emit()
      return this.getState()
    }

    const files = localPaths.filter((path) => typeof path === 'string' && path !== '')
    if (files.length === 0) return this.getState()

    const remoteDir = sshWorkingDirectory(this.getState()) || '.'
    for (const localPath of files) {
      const name = basename(localPath)
      const task: SshUploadTask = {
        id: randomUUID(),
        name,
        localPath,
        remotePath: posix.join(remoteDir, name),
        status: 'uploading',
        transferred: 0,
        total: 0,
        startedAt: Date.now(),
        finishedAt: null,
        error: ''
      }
      this.uploads.set(task.id, task)
      void this.runUpload(task.id)
    }
    this.pushLine('notice', `正在上传 ${files.length} 个文件到 ${remoteDir}…`)
    this.emitUploads()
    this.emit()
    return this.getState()
  }

  /** Cancel one upload by closing its dedicated SFTP channel. */
  cancelUpload(id: string): boolean {
    const task = this.uploads.get(id)
    if (!task || task.status !== 'uploading') return false
    task.status = 'cancelled'
    task.finishedAt = Date.now()
    this.emitUploads()
    try {
      this.uploadChannels.get(id)?.destroy()
    } catch {
      /* the transfer may already be closing */
    }
    return true
  }

  private async runUpload(id: string): Promise<void> {
    const task = this.uploads.get(id)
    const client = this.client
    if (!task || !client) return

    let sftp: SFTPWrapper | null = null
    try {
      const info = await stat(task.localPath)
      if (task.status !== 'uploading') return
      task.total = info.size
      this.emitUploads()

      sftp = await new Promise<SFTPWrapper>((resolve, reject) => {
        client.sftp((error, channel) => (error ? reject(error) : resolve(channel)))
      })
      if (task.status !== 'uploading') return
      this.uploadChannels.set(id, sftp)

      await new Promise<void>((resolve, reject) => {
        sftp!.fastPut(
          task.localPath,
          task.remotePath,
          {
            fileSize: task.total,
            step: (transferred, _chunk, total) => {
              const active = this.uploads.get(id)
              if (!active || active.status !== 'uploading') return
              active.transferred = transferred
              active.total = total
              const now = Date.now()
              const last = this.uploadEmitAt.get(id) ?? 0
              if (now - last >= 100 || (total > 0 && transferred >= total)) {
                this.uploadEmitAt.set(id, now)
                this.emitUploads()
              }
            }
          },
          (error) => (error ? reject(error) : resolve())
        )
      })

      const completed = this.uploads.get(id)
      if (completed?.status === 'uploading') {
        completed.status = 'completed'
        completed.finishedAt = Date.now()
        if (completed.total > 0) completed.transferred = completed.total
        this.pushLine('notice', `已上传 ${completed.name} → ${completed.remotePath}`)
        this.emitUploads()
        this.emit()
      }
    } catch (error) {
      const failed = this.uploads.get(id)
      if (failed?.status === 'uploading') {
        failed.status = 'failed'
        failed.finishedAt = Date.now()
        failed.error = (error as Error).message
        this.pushLine('error', `上传失败：${failed.name}：${failed.error}`)
        this.emitUploads()
        this.emit()
      }
    } finally {
      this.uploadChannels.delete(id)
      this.uploadEmitAt.delete(id)
      if (sftp) {
        try {
          sftp.end()
        } catch {
          /* already closed */
        }
      }
    }
  }

  private emitUploads(): void {
    this.onUploadsChanged(this.getUploads())
  }
  /**
   * Send user input to the interactive SSH PTY.
   *
   * This deliberately does not use the model's exec channel. That channel redirects
   * stdin from `/dev/null` so a model command cannot swallow the protocol. The PTY
   * is the user-facing terminal and is the only channel that can answer a sudo
   * password prompt or drive another interactive program.
   */
  async write(text: string): Promise<void> {
    const stream = this.stream
    if (!stream || this.state.status !== 'connected') {
      this.pushLine('error', '交互式终端尚未连接，稍后再试。')
      this.emit()
      return
    }

    try {
      this.transcript.send(text, (payload) => stream.write(payload))
    } catch (error) {
      this.pushLine('error', `写入交互式终端失败：${(error as Error).message}`)
      this.emit()
    }
  }

  /** Cancel a manual PTY command or an unfinished here-document with Ctrl+C. */
  interrupt(): void {
    const stream = this.stream
    if (!stream || this.state.status !== 'connected') {
      this.pushLine('error', '交互式终端尚未连接，无法发送 Ctrl+C。')
      this.emit()
      return
    }

    try {
      this.transcript.interrupt((payload) => stream.write(payload))
      this.pushLine('notice', '已向远程交互终端发送 Ctrl+C')
    } catch (error) {
      this.pushLine('error', `发送 Ctrl+C 失败：${(error as Error).message}`)
    }
    this.emit()
  }

  /** Move the visible interactive PTY to the model execution directory. */
  async setPtyCwd(path: string): Promise<void> {
    const target = path.trim()
    if (target === '' || target === this.ptyCwd) return
    await this.write(`cd ${posixQuote(target)}`)
  }

  dispose(): void {
    this.teardown()
    this.connectionTarget = null
  }

  /* ---------------------------------------------------------------- */

  /**
   * Open the channel the model's commands run on.
   *
   * A failure here is reported loudly rather than silently: execution would fall
   * back to the LOCAL machine while the pane still shows a remote host, and
   * "delete the old build directory" landing on the user's own PC because the
   * remote channel never came up is not a failure mode worth being subtle about.
   */
  private openExecChannel(client: Client, resumeCwd = ''): void {
    this.execAttempts += 1
    if (this.execAttempts > MAX_EXEC_ATTEMPTS) {
      this.pushLine('error', '命令会话反复断开，已放弃重开。请重新连接主机后再执行模型命令。')
      this.emit()
      return
    }

    const command =
      resumeCwd === '' ? REMOTE_SHELL_COMMAND : `cd ${posixQuote(resumeCwd)} && ${REMOTE_SHELL_COMMAND}`

    client.exec(command, (error, stream) => {
      if (this.client !== client) {
        try { stream?.close() } catch { /* already gone */ }
        return
      }
      if (error) {
        this.pushLine('error', `无法在远端启动命令会话：${error.message}，请重新连接主机后再执行模型命令。`)
        this.emit()
        return
      }

      let establishedAt = 0
      const shell = new RemoteShell(stream, {
        stopProcess: (identity, signal) => {
          if (this.client !== client) return Promise.reject(new Error('原 SSH 连接已断开，无法确认命令停止。'))
          return stopSshCommand(client, identity, signal)
        },
        onOutput: (chunk) => { if (this.client === client) this.pushModelOutput(chunk) },
        onCwdChanged: () => {
          // Initial probing happens before this.exec is published. An older
          // channel must not update a reconnected host or resurrect a dead one.
          if (this.client === client && this.exec === shell && shell.alive) this.emit()
        },
        onClosed: (interrupted, timedOut = false) => {
          const wasActive = this.exec === shell
          // Deliberate interruption or a command timeout (killed by RemoteShell itself)
          // on an established channel is not a flaky-channel retry. If an established
          // channel stayed healthy long enough, treat a later close as a fresh incident.
          const stable = wasActive && establishedAt > 0 && Date.now() - establishedAt >= EXEC_STABLE_MS
          const expectedRecycle = interrupted || (timedOut && wasActive)
          if (stable) this.execAttempts = 0
          else if (expectedRecycle && this.execAttempts > 0) this.execAttempts -= 1
          if (wasActive) this.exec = null
          const willReopen = this.client === client && this.state.status === 'connected' && this.execAttempts < MAX_EXEC_ATTEMPTS
          if (this.client === client && this.state.status === 'connected') {
            if (this.execAttempts < MAX_EXEC_ATTEMPTS) {
              this.pushLine(
                'notice',
                !interrupted && timedOut && wasActive ? '命令超时，正在重开命令会话…' : '命令会话已断开，正在重开…'
              )
            }
            this.openExecChannel(client, interrupted ? shell.cwd : '')
          }
          // During a deliberate interrupt or command-timeout recycle do not publish the
          // transient null exec backend. Main would otherwise briefly route/probe against
          // LOCAL while the SSH execution channel is being reopened.
          if (!interrupted && !(expectedRecycle && willReopen) && this.execAttempts <= MAX_EXEC_ATTEMPTS) this.emit()
        }
      })

      if (resumeCwd !== '') shell.noteCwd(resumeCwd)
      // Resolve $HOME once so a `~` in the PTY prompt can be expanded to a real
      // path for the directory picker. Silent: plumbing, not user output.
      // The takeover notice is deferred until this probe releases the shell.
      // Publishing it earlier lets the environment probe that follows arrive
      // while `pending` is still set, and RemoteShell.run rejects that with
      // "远端终端正忙，忽略了这条命令" — a red banner on every fresh connect.
      void shell
        .run('printf "%s\\n" "$HOME"', undefined, true)
        .then((probeResult) => {
          if (this.client !== client) return
          const home = probeResult.output.trim()
          if (home !== '') {
            this.homeDir = home
            // The first prompt is nearly always `~`, which could not be expanded
            // before HOME was known. Adopt it now so the pane shows a real path.
            if (this.ptyCwd === '') this.ptyCwd = home
          }
        })
        .finally(() => {
          // A dropped connection or closed channel during the probe already tore
          // this session down or started reopening; do not resurrect a dead shell.
          if (this.client !== client || !shell.alive) return
          this.exec = shell
          establishedAt = Date.now()
          this.pushLine('notice', '已接管：模型命令将在这台主机上执行')
          this.emit()
        })
    })
  }

  private scheduleMirrorPush(): void {
    if (this.mirrorTimer) return
    this.mirrorTimer = setTimeout(() => {
      this.mirrorTimer = null
      this.emit()
    }, MIRROR_PUSH_INTERVAL_MS)
  }

  private fail(reason: string): void {
    this.handleConnectionLost(reason, true)
  }

  private handleConnectionLost(reason: string, error = false): void {
    const target = this.connectionTarget
    const cwd = this.exec?.cwd || this.ptyCwd || this.reconnectCwd
    const ptyCwd = this.ptyCwd || this.reconnectPtyCwd || cwd
    this.reconnectCwd = cwd
    this.reconnectPtyCwd = ptyCwd
    this.teardown()

    if (!this.reconnectEnabled || !target) {
      this.state = { ...this.state, status: error ? 'error' : 'disconnected', message: reason }
      this.pushLine(error ? 'error' : 'notice', reason)
      this.emit()
      return
    }

    if (this.reconnectAttempts >= MAX_SSH_RECONNECT_ATTEMPTS) {
      this.reconnectEnabled = false
      const message = `SSH 自动重连连续失败 ${MAX_SSH_RECONNECT_ATTEMPTS} 次，已停止重试：${reason}`
      this.state = { ...this.state, status: 'error', message }
      this.pushLine('error', message)
      this.emit()
      return
    }

    const attempt = ++this.reconnectAttempts
    const message = `${reason}，${SSH_RECONNECT_DELAY_MS / 1000} 秒后自动重连（${attempt}/${MAX_SSH_RECONNECT_ATTEMPTS}）`
    this.state = { ...this.state, status: 'connecting', message }
    this.pushLine('notice', message)
    this.emit()
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.connect(target, cwd, ptyCwd, true)
    }, SSH_RECONNECT_DELAY_MS)
  }

  private teardown(): void {
    this.monitor.stop()
    this.pdfPreview.cancel()
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    const client = this.client
    this.client = null
    this.connectionLifetime?.abort()
    this.connectionLifetime = null
    for (const task of this.downloads.values()) {
      if (task.status === 'downloading') this.cancelDownload(task.id)
    }
    for (const task of this.uploads.values()) {
      if (task.status === 'uploading') this.cancelUpload(task.id)
    }

    if (this.mirrorTimer) {
      clearTimeout(this.mirrorTimer)
      this.mirrorTimer = null
    }

    this.transcript.resetStream()

    // Disposed BEFORE the client goes away: `RemoteShell.dispose()` marks itself
    // disposed, so its close handler does not try to reopen a channel on a
    // connection that is being torn down.
    const exec = this.exec
    this.exec = null
    exec?.dispose()

    const stream = this.stream
    this.stream = null
    if (stream) {
      try {
        stream.close()
      } catch {
        /* already gone */
      }
    }

    if (client) {
      try {
        client.end()
      } catch {
        /* already gone */
      }
    }
  }

  private emit(): void {
    this.onChanged(this.getState())
  }

  private pushLine(kind: TerminalLine['kind'], text: string): void {
    this.transcript.append(kind, text)
  }

  private consume(text: string): void {
    if (text === '') return
    this.transcript.consume(text)
    this.emit()
  }

  private syncPtyCwd(dir: string): void {
    if (dir === '' || dir === this.ptyCwd) return
    this.ptyCwd = dir
    // The two shells started apart; a manual `cd` is the user saying "this is
    // where I am". Mirror it onto the model's channel so the display and the
    // executor never disagree, and the next model command lands here too.
    if (this.exec !== null && this.exec.alive && this.exec.cwd !== dir) {
      void this.exec.cd(dir).then((ok) => {
        if (ok) this.emit()
      })
    }
  }
}
