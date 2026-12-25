import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { safeStorage } from 'electron'
import { posixQuote, summariseResult } from './commands'
import type { ConversationStore } from './db'
import {
  nodeFallback,
  parseLocalPosixEnvironment,
  parseRemoteEnvironment,
  parseRemoteWindowsEnvironment,
  parseWindowsEnvironment
} from './environment'
import { normalizeResourceKey } from './group-coordinators'
import { portableSshEndpointKey } from './portable-settings'
import { ConversationShell, resolvePowerShell } from './shell'
import type { ExecutionShell, ShellResult } from './shell'
import { SshManager } from './ssh'
import type { SshTarget } from './ssh'
import type { RemoteShell } from './remote-shell'
import { TerminalTranscriptBuffer } from './terminal-transcript-buffer'
import { parseWeb2termBinding, Web2termShell } from './web2term-shell'
import type { Web2termSessionBinding } from './web2term-shell'
import type { Web2termConnection } from './web2term-connection'
import type { FileReadContext } from '../shared/file-requests'
import {
  MAX_EXTRA_MOUNTED_TERMINALS,
  nextMountedTerminalId,
  normalizeTerminalRole,
  promptInfoFromEnvironment
} from '../shared/mounted-terminals'
import type {
  MountedTerminalKind,
  MountedTerminalPromptInfo,
  MountedTerminalRecord,
  MountedTerminalSummary
} from '../shared/mounted-terminals'
import { FALLBACK_ENVIRONMENT } from '../shared/types'
import type { EnvironmentInfo, SshHostDraft, SshState, TerminalLine } from '../shared/types'

const PUSH_INTERVAL_MS = 150

const EMPTY_SSH_STATE: SshState = {
  status: 'disconnected',
  attached: false,
  hostId: '',
  connectionId: '',
  name: '',
  target: '',
  message: '',
  remoteExec: false,
  modelCwd: '',
  ptyCwd: '',
  lines: []
}

export interface MountedTerminalsOptions {
  sessionId: string
  store: ConversationStore
  localMachineId: string
  portable?: boolean
  web2termConnection: Web2termConnection | null
  defaultSendDelaySeconds?: () => number
  defaultSshProxy: () => string
  normalizeProxy: (raw: string) => string
  encryptSecret: (plain: string) => string
  decryptSecret: (cipher: string) => string
  verifySshHost: (target: SshTarget, key: Buffer, automatic: boolean, signal: AbortSignal) => Promise<void>
  checkWeb2termSlot: (binding: Web2termSessionBinding) => void
  onWeb2termClosed?: (binding: Web2termSessionBinding, unconfirmed: boolean) => void
  /** Called whenever a mounted terminal's transcript/status/cwd changes (debounced for high-frequency output). */
  onChanged: () => void
  /** Called when prompt-visible terminal metadata changes (mount, unmount, role, cwd, ready, dialect, ripgrep). */
  onPromptChanged: () => void
}

interface MountedEntry {
  id: string
  role: string
  kind: MountedTerminalKind
  sortOrder: number
  createdAt: number
  localShell: ConversationShell | null
  localCwd: string
  ssh: SshManager | null
  remoteShell: RemoteShell | null
  sshHostId: string
  sshReconnect: boolean
  sshCwd: string
  sshTerminalResetting: boolean
  web2term: Web2termShell | null
  transcript: TerminalTranscriptBuffer
  environment: EnvironmentInfo
  sendDelaySeconds: number
  sendDelayCustomized: boolean
  probing: Promise<void> | null
}

/**
 * Additional AI-controlled terminals (`t2`, `t3`, ...) mounted alongside a
 * session's primary terminal (`t1`).
 *
 * Unlike `ExtraTerminals` (manual-only shells), these terminals are persisted,
 * probed independently, exposed to the model via `【已挂载终端】`, and routed
 * through `CommandRunner` when the AI specifies `"terminal": "tN"`.
 */
export class MountedTerminals {
  private readonly entries = new Map<string, MountedEntry>()
  private pushTimer: NodeJS.Timeout | null = null
  private disposed = false

  constructor(private readonly options: MountedTerminalsOptions) {}

  restore(records: ReadonlyArray<MountedTerminalRecord>): void {
    const sorted = [...records].sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt)
    for (const record of sorted.slice(0, MAX_EXTRA_MOUNTED_TERMINALS)) {
      if (this.entries.has(record.terminalId)) continue
      const delayCustomized = record.sendDelayCustomized ?? record.sendDelaySeconds > 0
      const resolvedDelay = delayCustomized ? clampDelay(record.sendDelaySeconds) : this.defaultSendDelay()
      if (record.kind === 'local') {
        const entry = this.createEntry(record.terminalId, 'local', record.role, record.sortOrder, record.createdAt)
        entry.localCwd = record.localCwd
        entry.sendDelayCustomized = delayCustomized
        entry.sendDelaySeconds = resolvedDelay
        entry.environment = { ...nodeFallback(), workingDirectory: record.localCwd || homedir() }
        this.attachLocalShell(entry)
        this.entries.set(entry.id, entry)
      } else if (record.kind === 'ssh') {
        const entry = this.createEntry(record.terminalId, 'ssh', record.role, record.sortOrder, record.createdAt)
        entry.sshHostId = record.sshHostId
        entry.sshReconnect = record.sshReconnect
        entry.sshCwd = record.sshCwd
        entry.sendDelayCustomized = delayCustomized
        entry.sendDelaySeconds = resolvedDelay
        entry.environment = { ...FALLBACK_ENVIRONMENT, kind: 'posix', osCaption: 'Linux', powerShellExe: '', shellPath: '/bin/sh', workingDirectory: record.sshCwd }
        this.attachSshManager(entry)
        this.entries.set(entry.id, entry)
        if (record.sshAttached && record.sshHostId) {
          const host = this.options.store.listSshHosts().find(item => item.id === record.sshHostId)
          if (host) {
            const hasPassword = this.options.decryptSecret(this.options.store.getSshSecret(host.id)) !== ''
            if (record.sshReconnect && hasPassword) {
              this.connectSsh(entry.id, { ...host, password: '' }, record.sshCwd, true)
            } else {
              entry.ssh?.restoreAttachment({
                hostId: host.id,
                name: host.name,
                host: host.host,
                port: host.port
              })
            }
          }
        }
      } else if (record.kind === 'web2term') {
        const binding = parseWeb2termBinding(record.web2termBinding)
        if (!binding || !this.options.web2termConnection) continue
        const entry = this.createEntry(record.terminalId, 'web2term', record.role, record.sortOrder, record.createdAt)
        entry.sendDelayCustomized = delayCustomized
        entry.sendDelaySeconds = resolvedDelay
        entry.environment = {
          ...FALLBACK_ENVIRONMENT,
          kind: binding.shellKind ?? 'posix',
          osCaption: binding.shellKind === 'windows' ? 'Windows' : 'Linux',
          powerShellExe: binding.shellKind === 'windows' ? 'powershell.exe' : '',
          shellPath: binding.shellKind === 'windows' ? '' : '/bin/sh',
          workingDirectory: binding.cwd ?? '',
          detected: false
        }
        this.attachWeb2termShell(entry, binding)
        this.entries.set(entry.id, entry)
      }
    }
  }

  hasAny(): boolean {
    return this.entries.size > 0
  }

  hasId(id: string): boolean {
    return this.entries.has(id)
  }

  ids(): string[] {
    return [...this.entries.keys()]
  }

  web2termShells(): Web2termShell[] {
    const shells: Web2termShell[] = []
    for (const entry of this.entries.values()) {
      if (entry.web2term) shells.push(entry.web2term)
    }
    return shells
  }

  listSummaries(): MountedTerminalSummary[] {
    return [...this.entries.values()].map(entry => this.summaryOf(entry))
  }

  listPromptInfos(): MountedTerminalPromptInfo[] {
    return [...this.entries.values()].map(entry => this.promptInfoOf(entry))
  }

  getSummary(id: string): MountedTerminalSummary | null {
    const entry = this.entries.get(id)
    return entry ? this.summaryOf(entry) : null
  }

  getPromptInfo(id: string): MountedTerminalPromptInfo | null {
    const entry = this.entries.get(id)
    return entry ? this.promptInfoOf(entry) : null
  }

  getRole(id: string): string {
    return this.entries.get(id)?.role ?? ''
  }

  getSendDelay(id: string): number {
    const entry = this.entries.get(id)
    return entry ? this.effectiveSendDelay(entry) : this.defaultSendDelay()
  }

  notifyDefaultSendDelayChanged(): void {
    if (this.entries.size === 0) return
    this.emitChanged(false)
  }

  getKind(id: string): MountedTerminalKind | null {
    return this.entries.get(id)?.kind ?? null
  }

  getEnvironment(id: string): EnvironmentInfo | null {
    const entry = this.entries.get(id)
    return entry ? { ...entry.environment } : null
  }

  getDisplayLabel(id: string): string {
    const entry = this.entries.get(id)
    if (!entry) return id
    return this.labelOf(entry)
  }

  getCwd(id: string): string {
    const entry = this.entries.get(id)
    return entry ? this.cwdOf(entry) : ''
  }

  getShell(id: string): ExecutionShell | null {
    const entry = this.entries.get(id)
    if (!entry) return null
    if (entry.kind === 'local') return entry.localShell
    if (entry.kind === 'ssh') return entry.remoteShell
    return entry.web2term
  }

  getConnectionKey(id: string): unknown {
    const entry = this.entries.get(id)
    if (!entry) return null
    if (entry.kind === 'local') return entry.localShell
    if (entry.kind === 'ssh') return entry.ssh?.connectionKey ?? null
    return entry.web2term?.connectionKey ?? null
  }

  isReady(id: string): boolean {
    const entry = this.entries.get(id)
    if (!entry) return false
    if (entry.kind === 'local') return true
    if (entry.kind === 'ssh') return Boolean(entry.remoteShell?.alive)
    return Boolean(entry.web2term?.alive)
  }

  canReadFiles(id: string): boolean {
    const entry = this.entries.get(id)
    return Boolean(entry && (entry.kind === 'local' || entry.kind === 'ssh'))
  }

  sshReconnectEndpoint(id: string): string {
    const endpoint = this.entries.get(id)?.ssh?.connectionEndpoint
    return endpoint ? portableSshEndpointKey(endpoint.hostId, endpoint) : ''
  }

  getFileContext(id: string): FileReadContext {
    const entry = this.entries.get(id)
    if (!entry) throw new Error(`未找到终端 ${id}。`)
    if (entry.kind === 'web2term') throw new Error(`终端 ${id} 使用 web2term，暂不支持 read_files。`)
    if (entry.kind === 'ssh') {
      const state = entry.ssh?.getState()
      if (!state?.attached || !state.hostId) throw new Error(`终端 ${id} 尚未连接 SSH 主机。`)
      const endpoint = this.sshReconnectEndpoint(id)
      if (this.options.portable && !endpoint) throw new Error(`未能确认终端 ${id} 的原 SSH 连接，请重新连接后读取。`)
      return {
        scope: 'ssh',
        hostId: state.hostId,
        cwd: entry.remoteShell?.cwd || entry.sshCwd || '/',
        ...(endpoint ? { endpoint } : {}),
        terminalId: entry.id,
        terminalRole: entry.role || undefined,
        multiTerminal: true
      }
    }
    return {
      scope: 'local',
      hostId: '',
      cwd: entry.localShell?.cwd || entry.localCwd || homedir(),
      terminalId: entry.id,
      terminalRole: entry.role || undefined,
      multiTerminal: true
    }
  }

  async readFileForModel(id: string, remotePath: string, limit: number, signal: AbortSignal): Promise<Buffer> {
    const entry = this.entries.get(id)
    if (!entry || entry.kind !== 'ssh' || !entry.ssh) {
      throw new Error(`终端 ${id} 的 SSH 文件通道不可用。`)
    }
    const hostId = entry.ssh.getState().hostId
    if (!hostId) throw new Error(`终端 ${id} 尚未绑定 SSH 主机。`)
    return entry.ssh.readFileForModel(remotePath, hostId, limit, signal)
  }

  resourceKeyFor(id: string): string | null {
    const entry = this.entries.get(id)
    if (!entry) return null
    if (entry.kind === 'web2term' && entry.web2term) {
      return normalizeResourceKey('web2term', entry.web2term.binding.agentId, entry.web2term.cwd)
    }
    if (entry.kind === 'ssh' && entry.ssh) {
      const state = entry.ssh.getState()
      const identity = (state.hostId || state.target).trim()
      if (!identity) return null
      return normalizeResourceKey('ssh', identity, entry.remoteShell?.cwd || entry.sshCwd || '/')
    }
    return normalizeResourceKey('local', this.options.localMachineId, entry.localShell?.cwd || entry.localCwd || homedir())
  }

  allResourceKeys(): string[] {
    const keys: string[] = []
    for (const id of this.entries.keys()) {
      const key = this.resourceKeyFor(id)
      if (key) keys.push(key)
    }
    return keys
  }

  matchesSshTarget(hostId: string, address: string, expectedEndpoint?: string): { available: () => boolean; open: () => Promise<ExecutionShell> } | null {
    for (const entry of this.entries.values()) {
      if (entry.kind !== 'ssh' || !entry.ssh) continue
      const state = entry.ssh.getState()
      const matchesEndpoint = (): boolean => {
        if (!expectedEndpoint) return !this.options.portable
        const current = entry.ssh?.connectionEndpoint
        return Boolean(current && portableSshEndpointKey(current.hostId, current) === expectedEndpoint)
      }
      if (state.status === 'connected' && state.hostId === hostId && state.target === address && matchesEndpoint()) {
        const ssh = entry.ssh
        const available = (): boolean => !this.disposed && this.entries.get(entry.id)?.ssh === ssh &&
          ssh.getState().status === 'connected' && ssh.getState().hostId === hostId && ssh.getState().target === address && matchesEndpoint()
        return {
          available,
          open: async () => {
            if (!available()) throw new Error(`任务所属的 SSH 终端（${entry.id}）已断开。`)
            return ssh.openExtraShell('', { onOutput: () => {}, onClosed: () => {} })
          }
        }
      }
    }
    return null
  }

  hasLiveTarget(transport: 'local' | 'ssh' | 'web2term', key: string, ssh?: { hostId: string; address: string }, web2termAgentId?: string): boolean {
    for (const entry of this.entries.values()) {
      if (entry.kind !== transport) continue
      if (transport === 'local' && entry.localShell?.alive) return true
      if (transport === 'web2term' && entry.web2term?.alive && (!web2termAgentId || entry.web2term.binding.agentId === web2termAgentId)) {
        return true
      }
      if (transport === 'ssh' && entry.ssh && entry.remoteShell?.alive && ssh) {
        const state = entry.ssh.getState()
        if (state.status === 'connected' && state.hostId === ssh.hostId && state.target === ssh.address) return true
      }
      if (transport === 'ssh' && entry.ssh && entry.remoteShell?.alive && !ssh && key === `ssh:${entry.ssh.getState().hostId}:${entry.ssh.getState().target}`) {
        return true
      }
    }
    return false
  }

  addLocal(cwd: string, role = ''): MountedTerminalSummary {
    this.assertCapacity()
    const id = nextMountedTerminalId(this.entries.keys())
    const entry = this.createEntry(id, 'local', role, this.nextSortOrder(), Date.now())
    entry.localCwd = cwd.trim() || homedir()
    entry.environment = { ...nodeFallback(), workingDirectory: entry.localCwd }
    this.attachLocalShell(entry)
    this.entries.set(id, entry)
    this.persistEntry(entry)
    void this.probeEnvironment(id)
    this.emitChanged(true)
    return this.summaryOf(entry)
  }

  addSsh(draft: SshHostDraft, role = ''): MountedTerminalSummary {
    this.assertCapacity()
    const id = nextMountedTerminalId(this.entries.keys())
    const entry = this.createEntry(id, 'ssh', role, this.nextSortOrder(), Date.now())
    entry.environment = { ...FALLBACK_ENVIRONMENT, kind: 'posix', osCaption: 'Linux', powerShellExe: '', shellPath: '/bin/sh', workingDirectory: '' }
    this.attachSshManager(entry)
    this.entries.set(id, entry)
    const state = this.connectSsh(id, draft, '', false, true)
    if (state.status === 'error') {
      this.entries.delete(id)
      entry.ssh?.dispose()
      throw new Error(state.message || 'SSH 连接参数无效。')
    }
    this.persistEntry(entry)
    this.emitChanged(true)
    return this.summaryOf(entry)
  }

  addWeb2term(binding: Web2termSessionBinding, role = ''): MountedTerminalSummary {
    this.assertCapacity()
    if (!this.options.web2termConnection) throw new Error('设备连接通道尚未初始化。')
    const normalizedBinding: Web2termSessionBinding = {
      ...binding,
      agentId: binding.agentId.toLowerCase()
    }
    this.options.checkWeb2termSlot(normalizedBinding)
    const id = nextMountedTerminalId(this.entries.keys())
    const entry = this.createEntry(id, 'web2term', role, this.nextSortOrder(), Date.now())
    entry.environment = {
      ...FALLBACK_ENVIRONMENT,
      kind: normalizedBinding.shellKind ?? 'posix',
      osCaption: normalizedBinding.shellKind === 'windows' ? 'Windows' : 'Linux',
      powerShellExe: normalizedBinding.shellKind === 'windows' ? 'powershell.exe' : '',
      shellPath: normalizedBinding.shellKind === 'windows' ? '' : '/bin/sh',
      workingDirectory: normalizedBinding.cwd ?? '',
      detected: false
    }
    this.attachWeb2termShell(entry, normalizedBinding)
    this.entries.set(id, entry)
    this.persistEntry(entry)
    entry.web2term?.reconnect()
    this.emitChanged(true)
    return this.summaryOf(entry)
  }

  connectSsh(id: string, draft: SshHostDraft, resumeCwd = '', restoring = false, skipPersistOnError = false): SshState {
    const entry = this.entries.get(id)
    if (!entry || entry.kind !== 'ssh' || !entry.ssh) throw new Error(`终端 ${id} 不是 SSH 终端。`)
    const host = String(draft?.host ?? '').trim()
    const username = String(draft?.username ?? '').trim()
    const name = String(draft?.name ?? '').trim() || host
    const rawPort = Number(draft?.port)
    const port = Number.isFinite(rawPort) && rawPort > 0 && rawPort < 65536 ? rawPort : 22
    const typed = typeof draft?.password === 'string' ? draft.password : ''
    const proxy = this.options.normalizeProxy(String(draft?.proxy ?? '') || this.options.defaultSshProxy())
    if (!host || !username) {
      return {
        ...EMPTY_SSH_STATE,
        status: 'error',
        attached: true,
        message: '需要填写主机地址和用户名',
        lines: [{ kind: 'error', text: '需要填写主机地址和用户名' }]
      }
    }
    const hostId = typeof draft?.id === 'string' && draft.id !== '' ? draft.id : randomUUID()
    const previousState = entry.ssh.getState()
    const existingSecret = typed === '' ? this.options.decryptSecret(this.options.store.getSshSecret(hostId)) : ''
    const password = typed !== '' ? typed : existingSecret
    if (password === '') {
      const message = safeStorage.isEncryptionAvailable()
        ? '请输入密码（这台主机还没有保存过密码）'
        : '请输入密码（当前系统不支持安全保存密码，每次连接都需要重新输入）'
      return {
        ...EMPTY_SSH_STATE,
        status: 'error',
        attached: true,
        hostId,
        name,
        target: `${host}:${port}`,
        message,
        lines: [{ kind: 'error', text: message }]
      }
    }
    this.options.store.upsertSshHost({
      id: hostId,
      name,
      host,
      port,
      username,
      proxy: String(draft?.proxy ?? ''),
      secret: this.options.encryptSecret(typed)
    })
    entry.sshHostId = hostId
    entry.sshReconnect = true
    const requestedCwd = resumeCwd.trim()
    const reconnectCwd = requestedCwd !== '' ? requestedCwd : previousState.hostId === hostId ? entry.sshCwd : ''
    const next = entry.ssh.connect({ hostId, name, host, port, username, password, proxy }, reconnectCwd, reconnectCwd, false, false, restoring)
    if (!skipPersistOnError || next.status !== 'error') {
      this.persistEntry(entry)
      this.emitChanged(true)
    }
    return next
  }

  disconnectSsh(id: string): void {
    const entry = this.entries.get(id)
    if (!entry || entry.kind !== 'ssh' || !entry.ssh) return
    entry.sshReconnect = false
    entry.sshTerminalResetting = false
    entry.remoteShell = null
    entry.ssh.disconnect()
    this.persistEntry(entry)
    this.emitChanged(true)
  }

  reconnect(id: string): void {
    const entry = this.entries.get(id)
    if (!entry) return
    if (entry.kind === 'web2term') {
      entry.web2term?.reconnect()
      this.persistEntry(entry)
      this.emitChanged(true)
      return
    }
    if (entry.kind === 'local') {
      void this.probeEnvironment(id)
      return
    }
    if (!entry.ssh) return
    const state = entry.ssh.getState()
    if (!state.attached || state.status === 'connecting') return
    entry.sshTerminalResetting = state.status === 'connected'
    const resumed = entry.ssh.reconnect()
    if (resumed) {
      this.persistEntry(entry)
      this.emitChanged(false)
      return
    }
    const host = this.options.store.listSshHosts().find(item => item.id === (state.hostId || entry.sshHostId))
    if (!host) throw new Error(`终端 ${id} 的 SSH 主机配置已不存在，请移除后重新挂载。`)
    const next = this.connectSsh(id, { ...host, password: '' }, entry.sshCwd)
    if (next.status === 'error') throw new Error(next.message)
  }

  reset(id: string): void {
    const entry = this.entries.get(id)
    if (!entry) return
    if (entry.kind === 'web2term') {
      entry.web2term?.reset()
      this.emitChanged(true)
      return
    }
    if (entry.kind === 'ssh' && entry.ssh) {
      entry.sshTerminalResetting = entry.ssh.getState().status === 'connected'
      entry.ssh.resetTerminal()
      this.emitChanged(false)
      return
    }
    if (entry.localShell) {
      entry.localShell.dispose()
      entry.localShell = null
    }
    this.attachLocalShell(entry)
    this.appendLine(entry, { kind: 'notice', text: '本地终端已重置' })
    void this.probeEnvironment(id)
    this.emitChanged(true)
  }

  closeWeb2term(id: string): void {
    const entry = this.entries.get(id)
    if (!entry || entry.kind !== 'web2term' || !entry.web2term) return
    entry.web2term.close()
    this.persistEntry(entry)
    this.emitChanged(true)
  }

  setRole(id: string, role: string): MountedTerminalSummary | null {
    const entry = this.entries.get(id)
    if (!entry) return null
    const normalized = normalizeTerminalRole(role)
    if (entry.role !== normalized) {
      entry.role = normalized
      this.persistEntry(entry)
      this.emitChanged(true)
    }
    return this.summaryOf(entry)
  }

  setSendDelay(id: string, seconds: number): MountedTerminalSummary | null {
    const entry = this.entries.get(id)
    if (!entry) return null
    entry.sendDelaySeconds = clampDelay(seconds)
    entry.sendDelayCustomized = true
    this.persistEntry(entry)
    this.emitChanged(false)
    return this.summaryOf(entry)
  }

  async setCwd(id: string, path: string): Promise<void> {
    const entry = this.entries.get(id)
    const target = path.trim()
    if (!entry || !target) return
    while (entry.probing) await entry.probing.catch(() => {})
    if (this.entries.get(id) !== entry) return
    if (entry.kind === 'ssh' && entry.ssh) {
      const shell = entry.remoteShell
      if (!shell) {
        this.appendLine(entry, { kind: 'error', text: 'SSH 终端尚未连接，无法切换目录。' })
        return
      }
      if (shell.running) {
        this.appendLine(entry, { kind: 'notice', text: '终端正在执行命令，请稍候或先中断后再切换目录。' })
        this.emitChanged(false)
        return
      }
      const command = shell.kind === 'posix'
        ? `cd ${posixQuote(target)}`
        : `Set-Location -LiteralPath '${target.replace(/'/g, "''")}'`
      const result = await shell.run(command)
      this.appendLine(entry, result.exitCode === 0 && !result.rejected && !result.sessionLost
        ? { kind: 'notice', text: `目录已切换到 ${result.cwd || target}` }
        : summariseResult(result))
      if (result.exitCode === 0 && !result.rejected && !result.sessionLost) {
        entry.sshCwd = result.cwd || target
        void entry.ssh.setPtyCwd(entry.sshCwd).catch(() => {})
        entry.environment = { ...entry.environment, workingDirectory: entry.sshCwd }
        this.persistEntry(entry)
        this.emitChanged(true)
      }
      return
    }
    const shell = this.getShell(id)
    if (!shell) {
      this.appendLine(entry, { kind: 'error', text: '终端尚未连接，无法切换目录。' })
      return
    }
    if (shell.running) {
      this.appendLine(entry, { kind: 'notice', text: '终端正在执行命令，请稍候或先中断后再切换目录。' })
      this.emitChanged(false)
      return
    }
    const command = shell.kind === 'posix'
      ? `cd ${posixQuote(target)}`
      : `Set-Location -LiteralPath '${target.replace(/'/g, "''")}'`
    const result = await shell.run(command)
    if (result.exitCode === 0 && !result.rejected && !result.sessionLost) {
      const resolved = result.cwd || target
      if (entry.kind === 'local') entry.localCwd = resolved
      entry.environment = { ...entry.environment, workingDirectory: resolved }
      this.persistEntry(entry)
      this.appendLine(entry, { kind: 'notice', text: `目录已切换到 ${resolved}` })
      this.emitChanged(true)
    } else {
      this.appendLine(entry, summariseResult(result))
      this.emitChanged(false)
    }
  }

  async sendInput(id: string, text: string): Promise<void> {
    const entry = this.entries.get(id)
    if (!entry) return
    if (entry.kind === 'ssh' && entry.ssh) {
      void entry.ssh.write(text)
      return
    }
    const command = text.trim()
    if (!command) return
    while (entry.probing) await entry.probing.catch(() => {})
    if (this.entries.get(id) !== entry) return
    const shell = this.getShell(id)
    if (!shell) {
      this.appendLine(entry, { kind: 'error', text: '终端尚未就绪。' })
      return
    }
    if (shell.running) {
      this.appendLine(entry, { kind: 'notice', text: '终端正在执行命令，请稍候或先中断。' })
      this.emitChanged(false)
      return
    }
    this.appendLine(entry, { kind: 'command', text: command })
    this.emitChanged(false)
    const result = await shell.run(command)
    this.appendLine(entry, summariseResult(result))
    if (result.cwd) {
      if (entry.kind === 'local') entry.localCwd = result.cwd
      const prevCwd = entry.environment.workingDirectory
      entry.environment = { ...entry.environment, workingDirectory: result.cwd }
      this.persistEntry(entry)
      this.emitChanged(prevCwd !== result.cwd)
    } else {
      this.emitChanged(false)
    }
  }

  async interrupt(id: string): Promise<void> {
    const entry = this.entries.get(id)
    if (!entry) return
    if (entry.kind === 'ssh' && entry.ssh) {
      if (entry.remoteShell?.running) {
        this.appendLine(entry, { kind: 'notice', text: '正在中断当前命令…' })
        await entry.remoteShell.interrupt()
      } else if (entry.ssh.getState().status === 'connected') {
        entry.ssh.interrupt()
      }
      this.emitChanged(false)
      return
    }
    const shell = this.getShell(id)
    if (!shell?.running) {
      this.appendLine(entry, { kind: 'notice', text: '当前没有正在执行的命令' })
      return
    }
    this.appendLine(entry, { kind: 'notice', text: '正在中断当前命令…' })
    try { await shell.interrupt() }
    catch (error) {
      this.appendLine(entry, { kind: 'error', text: error instanceof Error ? error.message : String(error) })
    }
    this.emitChanged(false)
  }

  pushModelLine(id: string, line: TerminalLine): void {
    const entry = this.entries.get(id)
    if (!entry) return
    this.appendLine(entry, line)
    this.scheduleChanged()
  }

  pushModelOutput(id: string, chunk: string): void {
    const entry = this.entries.get(id)
    if (!entry) return
    if (entry.kind === 'ssh' && entry.ssh) entry.ssh.pushModelOutput(chunk)
    else entry.transcript.appendOutput(chunk)
    this.scheduleChanged()
  }

  updateCwdFromResult(id: string, cwd: string): void {
    const entry = this.entries.get(id)
    const next = cwd.trim()
    if (!entry || !next) return
    const prev = entry.environment.workingDirectory
    if (entry.kind === 'local') entry.localCwd = next
    else if (entry.kind === 'ssh') entry.sshCwd = next
    entry.environment = { ...entry.environment, workingDirectory: next }
    if (prev !== next) {
      this.persistEntry(entry)
      this.emitChanged(true)
    }
  }

  remove(id: string): boolean {
    const entry = this.entries.get(id)
    if (!entry) return false
    this.entries.delete(id)
    this.disposeEntry(entry, true)
    this.options.store.removeMountedTerminal(this.options.sessionId, id)
    this.emitChanged(true)
    return true
  }

  syncWeb2termDeviceName(agentId: string, deviceName: string, backendUrl?: string, userId?: string): void {
    let changed = false
    for (const entry of this.entries.values()) {
      const binding = entry.web2term?.binding
      if (!binding || binding.agentId !== agentId) continue
      if (backendUrl !== undefined && binding.backendUrl !== backendUrl) continue
      if (userId !== undefined && binding.userId !== userId) continue
      binding.deviceName = deviceName
      this.persistEntry(entry)
      changed = true
    }
    if (changed) this.emitChanged(false)
  }

  async probeEnvironment(id: string): Promise<void> {
    const entry = this.entries.get(id)
    if (!entry || this.disposed) return
    if (entry.probing) return entry.probing
    const run = async (): Promise<void> => {
      const shell = this.getShell(id)
      if (!shell || (entry.kind !== 'local' && !shell.alive)) return
      if (shell.running) return
      const result: ShellResult = await shell.run(shell.probeCommand, 20_000)
      if (this.disposed || this.entries.get(id) !== entry || result.rejected || result.interrupted || result.timedOut || result.sessionLost) return
      const sshState = entry.ssh?.getState()
      const info = entry.kind === 'local'
        ? shell.kind === 'posix' ? parseLocalPosixEnvironment(result.output) : parseWindowsEnvironment(result.output, resolvePowerShell())
        : (shell.kind === 'windows' ? parseRemoteWindowsEnvironment : parseRemoteEnvironment)(
            result.output,
            entry.web2term?.binding.deviceName ?? sshState?.name ?? '',
            entry.web2term?.binding.agentId ?? sshState?.target ?? ''
          )
      entry.environment = info
      if (info.workingDirectory) {
        if (entry.kind === 'local') entry.localCwd = info.workingDirectory
        else if (entry.kind === 'ssh') entry.sshCwd = info.workingDirectory
      }
      this.persistEntry(entry)
      this.emitChanged(true)
    }
    entry.probing = run().catch(() => {}).finally(() => {
      if (entry.probing) entry.probing = null
    })
    return entry.probing
  }

  persistAll(): void {
    for (const entry of this.entries.values()) this.persistEntry(entry)
  }

  disposeAll(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.pushTimer) {
      clearTimeout(this.pushTimer)
      this.pushTimer = null
    }
    for (const entry of this.entries.values()) {
      this.disposeEntry(entry, false)
    }
    this.entries.clear()
  }

  private assertCapacity(): void {
    if (this.entries.size >= MAX_EXTRA_MOUNTED_TERMINALS) {
      throw new Error(`最多可额外挂载 ${MAX_EXTRA_MOUNTED_TERMINALS} 个 AI 终端。`)
    }
  }

  private nextSortOrder(): number {
    let max = 0
    for (const entry of this.entries.values()) {
      if (entry.sortOrder > max) max = entry.sortOrder
    }
    return max + 1
  }

  private createEntry(id: string, kind: MountedTerminalKind, role: string, sortOrder: number, createdAt: number): MountedEntry {
    return {
      id,
      role: normalizeTerminalRole(role),
      kind,
      sortOrder,
      createdAt,
      localShell: null,
      localCwd: '',
      ssh: null,
      remoteShell: null,
      sshHostId: '',
      sshReconnect: false,
      sshCwd: '',
      sshTerminalResetting: false,
      web2term: null,
      transcript: new TerminalTranscriptBuffer(),
      environment: { ...FALLBACK_ENVIRONMENT },
      sendDelaySeconds: this.defaultSendDelay(),
      sendDelayCustomized: false,
      probing: null
    }
  }

  private defaultSendDelay(): number {
    return clampDelay(this.options.defaultSendDelaySeconds?.() ?? 0)
  }

  private effectiveSendDelay(entry: MountedEntry): number {
    return entry.sendDelayCustomized ? entry.sendDelaySeconds : this.defaultSendDelay()
  }

  private attachLocalShell(entry: MountedEntry): void {
    const shell = new ConversationShell({
      initialCwd: entry.localCwd,
      onOutput: (chunk) => {
        if (this.entries.get(entry.id)?.localShell !== shell) return
        entry.transcript.appendOutput(chunk)
        this.scheduleChanged()
      },
      onExit: () => {
        if (this.entries.get(entry.id)?.localShell !== shell) return
        this.appendLine(entry, { kind: 'notice', text: `${shell.label} 会话已结束，下一条命令会自动重开` })
        this.emitChanged(true)
      }
    })
    entry.localShell = shell
  }

  private attachSshManager(entry: MountedEntry): void {
    const ssh = new SshManager(
      (state) => {
        if (this.disposed || this.entries.get(entry.id) !== entry) return
        const nextExec = ssh.execShell()
        const holdForReset = entry.sshTerminalResetting && nextExec === null && state.attached && state.status !== 'error' && state.status !== 'disconnected'
        let promptChanged = false
        if (state.status === 'error' || state.status === 'disconnected') {
          entry.sshTerminalResetting = false
        }
        if (!holdForReset && nextExec !== entry.remoteShell) {
          entry.remoteShell = nextExec
          promptChanged = true
          if (nextExec) {
            entry.sshTerminalResetting = false
            void this.probeEnvironment(entry.id)
          }
        }
        if (state.status !== 'connected' && entry.remoteShell === null) {
          promptChanged = true
        }
        if (state.hostId && state.hostId !== entry.sshHostId) {
          entry.sshHostId = state.hostId
          this.persistEntry(entry)
        }
        if (promptChanged) this.emitChanged(true)
        else this.scheduleChanged()
      },
      () => {},
      () => {},
      this.options.verifySshHost
    )
    entry.ssh = ssh
  }

  private attachWeb2termShell(entry: MountedEntry, binding: Web2termSessionBinding): void {
    const connection = this.options.web2termConnection
    if (!connection) return
    const shell = new Web2termShell(binding, connection, !!this.options.portable)
    shell.onOutput = (chunk) => {
      if (this.entries.get(entry.id)?.web2term !== shell) return
      entry.transcript.appendOutput(chunk)
      this.scheduleChanged()
    }
    shell.onChanged = () => {
      if (this.entries.get(entry.id)?.web2term !== shell) return
      this.persistEntry(entry)
      this.emitChanged(true)
    }
    shell.onReady = () => {
      if (this.entries.get(entry.id)?.web2term !== shell) return
      entry.environment = { ...entry.environment, ripgrep: 'unknown', kind: shell.kind }
      this.persistEntry(entry)
      void this.probeEnvironment(entry.id)
      this.emitChanged(true)
    }
    shell.onClosed = (unconfirmed) => {
      this.options.onWeb2termClosed?.(shell.binding, unconfirmed)
    }
    entry.web2term = shell
  }

  private appendLine(entry: MountedEntry, line: TerminalLine): void {
    if (entry.kind === 'ssh' && entry.ssh) entry.ssh.pushModelLine(line)
    else entry.transcript.append(line)
  }

  private labelOf(entry: MountedEntry): string {
    if (entry.kind === 'ssh' && entry.ssh) {
      const state = entry.ssh.getState()
      return state.name || state.target || 'SSH'
    }
    if (entry.kind === 'web2term' && entry.web2term) {
      return entry.web2term.binding.deviceName || entry.web2term.binding.agentId
    }
    return `本机 · ${entry.localShell?.label ?? (process.platform === 'win32' ? 'PowerShell' : process.platform === 'darwin' ? 'zsh' : 'sh')}`
  }

  private cwdOf(entry: MountedEntry): string {
    if (entry.kind === 'ssh') return entry.remoteShell?.cwd || entry.sshCwd || entry.environment.workingDirectory
    if (entry.kind === 'web2term') return entry.web2term?.cwd || entry.environment.workingDirectory
    return entry.localShell?.cwd || entry.localCwd || entry.environment.workingDirectory
  }

  private promptInfoOf(entry: MountedEntry): MountedTerminalPromptInfo {
    const cwd = this.cwdOf(entry)
    const env: EnvironmentInfo = cwd ? { ...entry.environment, workingDirectory: cwd } : entry.environment
    const alive = entry.kind === 'local' ? true : entry.kind === 'ssh' ? Boolean(entry.remoteShell?.alive) : Boolean(entry.web2term?.alive)
    return promptInfoFromEnvironment(entry.id, env, {
      role: entry.role,
      isPrimary: false,
      canReadFiles: entry.kind !== 'web2term',
      alive
    })
  }

  private summaryOf(entry: MountedEntry): MountedTerminalSummary {
    const ssh = entry.ssh?.getState()
    const transport = entry.web2term?.transport
    const alive = entry.kind === 'local'
      ? Boolean(entry.localShell?.alive)
      : entry.kind === 'ssh'
        ? Boolean(entry.remoteShell?.alive)
        : Boolean(entry.web2term?.alive)
    const running = Boolean(this.getShell(entry.id)?.running)
    const status: MountedTerminalSummary['status'] = entry.kind === 'ssh'
      ? (ssh?.status ?? 'disconnected')
      : entry.kind === 'web2term'
        ? (transport?.status ?? 'disconnected')
        : 'connected'
    const message = entry.kind === 'ssh'
      ? (ssh?.message ?? '')
      : entry.kind === 'web2term'
        ? (transport?.message ?? '')
        : ''
    const target = entry.kind === 'ssh'
      ? (ssh?.target || ssh?.name || 'SSH')
      : entry.kind === 'web2term'
        ? (entry.web2term?.binding.deviceName || entry.web2term?.binding.agentId || 'web2term')
        : (entry.localShell?.label ?? '本机')
    return {
      id: entry.id,
      isPrimary: false,
      role: entry.role,
      kind: entry.kind,
      label: this.labelOf(entry),
      target,
      cwd: this.cwdOf(entry),
      shellKind: this.getShell(entry.id)?.kind ?? entry.environment.kind,
      shellLabel: entry.kind === 'local' ? (entry.localShell?.label ?? (process.platform === 'win32' ? 'PowerShell' : 'Shell')) : 'Shell',
      alive,
      running,
      status,
      message,
      ripgrep: entry.environment.ripgrep ?? 'unknown',
      canReadFiles: entry.kind !== 'web2term',
      sendDelaySeconds: this.effectiveSendDelay(entry),
      lines: entry.kind === 'ssh' && ssh ? ssh.lines : entry.transcript.snapshot(),
      ...(ssh ? { ssh } : {}),
      ...(transport ? { transport } : {})
    }
  }

  private persistEntry(entry: MountedEntry): void {
    const sshState = entry.ssh?.getState()
    const binding = entry.web2term
      ? JSON.stringify({
          ...entry.web2term.binding,
          reconnect: entry.web2term.reconnectOnStartup,
          cwd: entry.web2term.cwd || entry.web2term.binding.cwd || '',
          shellKind: entry.web2term.kind
        })
      : ''
    this.options.store.upsertMountedTerminal({
      sessionId: this.options.sessionId,
      terminalId: entry.id,
      role: entry.role,
      kind: entry.kind,
      localCwd: entry.kind === 'local' ? (entry.localShell?.cwd || entry.localCwd) : '',
      sshHostId: entry.kind === 'ssh' ? (sshState?.hostId || entry.sshHostId) : '',
      sshAttached: entry.kind === 'ssh' ? Boolean(sshState?.attached) : false,
      sshReconnect: entry.kind === 'ssh' ? entry.sshReconnect : false,
      sshCwd: entry.kind === 'ssh' ? (entry.remoteShell?.cwd || entry.sshCwd) : '',
      web2termBinding: binding,
      sendDelaySeconds: this.effectiveSendDelay(entry),
      sendDelayCustomized: entry.sendDelayCustomized,
      sortOrder: entry.sortOrder,
      createdAt: entry.createdAt
    })
  }

  private disposeEntry(entry: MountedEntry, closeWeb2term: boolean): void {
    entry.localShell?.dispose()
    entry.localShell = null
    if (entry.web2term) {
      const shell = entry.web2term
      entry.web2term = null
      shell.onOutput = () => {}
      shell.onChanged = () => {}
      shell.onReady = () => {}
      if (closeWeb2term) {
        // Keep the subscription alive briefly until close ack fires so
        // onMountedWeb2termClosed can release the shared relay cleanly.
        let finished = false
        const finish = (unconfirmed: boolean): void => {
          if (finished) return
          finished = true
          clearTimeout(timer)
          shell.dispose()
          this.options.onWeb2termClosed?.(shell.binding, unconfirmed)
        }
        const timer = setTimeout(() => finish(true), 15_000)
        timer.unref?.()
        shell.onClosed = (unconfirmed) => finish(unconfirmed)
        shell.close()
      } else {
        shell.dispose()
      }
    }
    entry.remoteShell = null
    entry.ssh?.dispose()
    entry.ssh = null
  }

  private scheduleChanged(): void {
    if (this.disposed || this.pushTimer) return
    this.pushTimer = setTimeout(() => {
      this.pushTimer = null
      if (!this.disposed) this.options.onChanged()
    }, PUSH_INTERVAL_MS)
  }

  private emitChanged(promptChanged: boolean): void {
    if (this.disposed) return
    if (this.pushTimer) {
      clearTimeout(this.pushTimer)
      this.pushTimer = null
    }
    if (promptChanged) this.options.onPromptChanged()
    this.options.onChanged()
  }
}

function clampDelay(seconds: number): number {
  const n = Number(seconds)
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(600, Math.round(n)))
}
