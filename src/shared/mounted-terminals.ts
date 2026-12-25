import type { EnvironmentInfo, EnvironmentKind, SshState, TerminalLine, TerminalState } from './types'

export const PRIMARY_TERMINAL_ID = 't1'
/** Maximum number of additional AI-controlled terminals mounted alongside `t1`. */
export const MAX_EXTRA_MOUNTED_TERMINALS = 8
export const MAX_MOUNTED_TERMINAL_ROLE_LENGTH = 64

/** Canonical short terminal IDs exposed to the AI (`t1`, `t2`, ...). */
export const MOUNTED_TERMINAL_ID_RE = /^t[1-9]\d{0,2}$/

export type MountedTerminalKind = 'local' | 'ssh' | 'web2term'

/** Public, privacy-safe descriptor handed to the prompt builder for one AI terminal. */
export interface MountedTerminalPromptInfo {
  id: string
  /** Optional user-written role explicitly intended for the AI (never SSH remoteName/remoteTarget). */
  role: string
  isPrimary: boolean
  /** OS/shell dialect only — never expose transport names (`ssh`/`web2term`) to third-party chats. */
  shellKind: EnvironmentKind
  osCaption: string
  osVersion: string
  architecture: string
  shellLabel: string
  powerShellEdition?: string
  powerShellVersion?: string
  shellPath?: string
  workingDirectory: string
  ripgrep: 'available' | 'missing' | 'unknown'
  canReadFiles: boolean
  alive: boolean
  detected: boolean
}

/** Renderer snapshot of a single AI-controlled terminal (primary `t1` or mounted `t2+`). */
export interface MountedTerminalSummary {
  id: string
  isPrimary: boolean
  role: string
  kind: MountedTerminalKind
  /** Display label for the UI only (may include host nickname or device name). */
  label: string
  /** UI-only target summary (`user@host:port`, device name, or local shell name). */
  target: string
  cwd: string
  shellKind: EnvironmentKind
  shellLabel: string
  alive: boolean
  running: boolean
  status: 'connecting' | 'connected' | 'ready' | 'closing' | 'disconnected' | 'error'
  message: string
  ripgrep: 'available' | 'missing' | 'unknown'
  canReadFiles: boolean
  sendDelaySeconds: number
  lines: TerminalLine[]
  ssh?: SshState
  transport?: TerminalState['transport']
}

/** Persistence payload for one non-primary mounted terminal (`t2`, `t3`, ...). */
export interface MountedTerminalRecord {
  sessionId: string
  terminalId: string
  role: string
  kind: MountedTerminalKind
  localCwd: string
  sshHostId: string
  sshAttached: boolean
  sshReconnect: boolean
  sshCwd: string
  web2termBinding: string
  sendDelaySeconds: number
  sendDelayCustomized?: boolean
  sortOrder: number
  createdAt: number
  updatedAt: number
}

export interface MountedTerminalsState {
  /** Primary terminal `t1` followed by all additional mounted AI terminals (`t2`, `t3`, ...). */
  terminals: MountedTerminalSummary[]
  /** True when 2+ AI terminals are mounted and explicit `terminal` targeting is active. */
  multiTerminal: boolean
}

export function normalizeTerminalId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 32 || /[\u0000-\u001f]/.test(trimmed)) return null
  return trimmed
}

export function isValidMountedTerminalId(value: unknown): value is string {
  return typeof value === 'string' && MOUNTED_TERMINAL_ID_RE.test(value)
}

export function normalizeTerminalRole(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, MAX_MOUNTED_TERMINAL_ROLE_LENGTH)
}

export function nextMountedTerminalId(existingIds: Iterable<string>): string {
  let max = 1
  for (const id of existingIds) {
    const match = /^t([1-9]\d{0,2})$/.exec(id)
    if (!match) continue
    const num = Number.parseInt(match[1], 10)
    if (Number.isFinite(num) && num > max) max = num
  }
  return `t${max + 1}`
}

export function isPowerShell51Info(info: Pick<MountedTerminalPromptInfo, 'shellKind' | 'shellLabel' | 'powerShellEdition' | 'powerShellVersion'>): boolean {
  if (info.shellKind !== 'windows') return false
  const major = Number.parseInt((info.powerShellVersion ?? '').split('.')[0] ?? '', 10)
  if (Number.isFinite(major)) return major === 5
  if ((info.powerShellEdition ?? '').trim().toLowerCase() === 'desktop') return true
  return !/^pwsh/i.test(info.shellLabel.trim())
}

export function promptInfoFromEnvironment(
  id: string,
  env: EnvironmentInfo,
  options: {
    role?: string
    isPrimary?: boolean
    canReadFiles: boolean
    alive: boolean
  }
): MountedTerminalPromptInfo {
  const executable = env.powerShellExe.trim() || 'powershell.exe'
  const shellLabel = env.kind === 'posix'
    ? [env.shellPath.trim() || '/bin/sh', env.shellVersion.trim()].filter(Boolean).join(' ')
    : [executable, env.powerShellVersion.trim()].filter(Boolean).join(' ')
  return {
    id,
    role: normalizeTerminalRole(options.role),
    isPrimary: options.isPrimary === true,
    shellKind: env.kind,
    osCaption: env.osCaption.trim() || (env.kind === 'posix' ? 'Linux' : 'Windows'),
    osVersion: env.osVersion.trim(),
    architecture: env.architecture.trim(),
    shellLabel,
    powerShellEdition: env.powerShellEdition.trim(),
    powerShellVersion: env.powerShellVersion.trim(),
    shellPath: env.shellPath.trim(),
    workingDirectory: env.workingDirectory.trim(),
    ripgrep: env.ripgrep ?? 'unknown',
    canReadFiles: options.canReadFiles,
    alive: options.alive,
    detected: env.detected
  }
}

export function formatTerminalDialectLabel(info: Pick<MountedTerminalPromptInfo, 'shellKind' | 'osCaption' | 'shellLabel'>): string {
  const os = info.osCaption.trim() || (info.shellKind === 'posix' ? 'Linux' : 'Windows')
  const shell = info.shellLabel.trim() || (info.shellKind === 'posix' ? 'POSIX shell' : 'PowerShell')
  return `${os} / ${shell}`
}

export function formatResultTerminalHeader(options: {
  terminalId?: string
  role?: string
  shellKind?: EnvironmentKind
  osCaption?: string
  multiTerminal?: boolean
}): string {
  const id = normalizeTerminalId(options.terminalId)
  if (!id) return ''
  if (!options.multiTerminal && id === PRIMARY_TERMINAL_ID) return ''
  const parts: string[] = []
  const role = normalizeTerminalRole(options.role)
  if (role) parts.push(role)
  const os = (options.osCaption ?? '').trim() || (options.shellKind === 'posix' ? 'POSIX' : options.shellKind === 'windows' ? 'Windows' : '')
  if (os) parts.push(os)
  return parts.length > 0 ? `终端: ${id}（${parts.join(' · ')}）` : `终端: ${id}`
}
