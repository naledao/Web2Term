import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, statfsSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, parse } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { commitPortableImport } from './portable-import-state'

const FORMAT = 1
const METADATA = 'workspace.json'
const PENDING_METADATA = '.workspace.json.new'
const INITIALIZED = '.workspace-initialized'
const LOCK = '.workspace-lock'
const LOCK_JOURNAL = `${LOCK}-journal`
export const INSTALLED_WORKSPACE_LOCK = '.web2term-workspace-lock'

export interface PortableWorkspace {
  root: string
  data: string
  workspace: string
  profile: string
  hostDatabase: string
  launch?: { session: string; trial: boolean; notice: string }
  release(): void
}

function windowsHost(root: string): string {
  const volume = parse(root).root
  if (!/^[a-z]:[\\/]$/i.test(volume)) throw new Error('请将便携程序移到本地磁盘或移动盘。')
  const command = [
    "$ErrorActionPreference = 'Stop'",
    `$drive = [IO.DriveInfo]::new('${volume}')`,
    "if ($drive.DriveType -notin @('Fixed', 'Removable')) { exit 2 }",
    "$machine = (Get-ItemProperty -LiteralPath 'HKLM:\\SOFTWARE\\Microsoft\\Cryptography').MachineGuid",
    '$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
    "if (!$machine -or !$sid) { exit 3 }",
    '[Console]::WriteLine("$machine|$sid")'
  ].join('\n')
  try {
    const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const identity = execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(command, 'utf16le').toString('base64')], {
      encoding: 'utf8', timeout: 8000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
    if (/^[\da-f-]{36}\|S-\d+(?:-\d+)+$/i.test(identity)) return identity.toUpperCase()
  } catch (error) {
    if ((error as { status?: number }).status === 2) throw new Error('请将便携程序移到本地磁盘或移动盘。')
  }
  throw new Error('无法识别当前 Windows 安装和用户。请重新启动应用。')
}

function directory(path: string): void {
  try { mkdirSync(path) }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
  if (!lstatSync(path).isDirectory()) throw new Error(`目录损坏或指向其他位置：${path}`)
}

function ordinaryFile(path: string): boolean {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat && !stat.isFile()) throw new Error(`文件损坏或指向其他位置：${path}`)
  return !!stat
}

function readWorkspaceId(data: string): string | null {
  const path = join(data, METADATA)
  if (!ordinaryFile(path)) return null
  let metadata: { format?: unknown; id?: unknown } | null
  try { metadata = JSON.parse(readFileSync(path, 'utf8')) }
  catch { throw new Error('无法读取工作区信息。请从备份恢复完整的 Data 目录。') }
  if (typeof metadata?.format === 'number' && metadata.format > FORMAT) {
    throw new Error('此工作区由较新版 Web2Term 创建。请使用新版，或使用升级前的 Data 备份。')
  }
  if (metadata?.format !== FORMAT || typeof metadata.id !== 'string' ||
      !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(metadata.id)) {
    throw new Error('工作区信息损坏。请从备份恢复完整的 Data 目录。')
  }
  return metadata.id
}

function workspaceId(data: string): string {
  const existing = readWorkspaceId(data)
  if (existing) return existing
  const pending = join(data, PENDING_METADATA)
  // Opening an exclusive transaction on a new SQLite lock can create a rollback journal.
  if (readdirSync(data).some(name => name !== LOCK && name !== LOCK_JOURNAL && name !== PENDING_METADATA)) {
    throw new Error('缺少工作区信息。请从备份恢复完整的 Data 目录。')
  }
  if (ordinaryFile(pending)) rmSync(pending)
  const id = randomUUID()
  writeFileSync(pending, JSON.stringify({ format: FORMAT, id }) + '\n', { flag: 'wx', flush: true })
  renameSync(pending, join(data, METADATA))
  return id
}

/** A rollback-journal SQLite lock uses OS byte-range locking and is released on process exit. */
export function acquireWorkspaceLock(path: string): () => void {
  ordinaryFile(path)
  const lock = new DatabaseSync(path)
  try {
    lock.exec('BEGIN EXCLUSIVE')
  } catch (error) {
    lock.close()
    if ((error as { errcode?: number }).errcode === 5) throw new Error('工作区正在使用。请先退出已打开此目录的 Web2Term。')
    throw error
  }
  return () => lock.close()
}

export function markPortableWorkspaceInitialized(workspace: PortableWorkspace): void {
  const path = join(workspace.data, INITIALIZED)
  if (!ordinaryFile(path)) writeFileSync(path, '', { flag: 'wx', flush: true })
}

function checkWorkspaceDatabase(data: string, workspace: string, hosts: string): void {
  const path = join(workspace, 'conversations.db')
  const initialized = ordinaryFile(join(data, INITIALIZED))
  if (ordinaryFile(path) && lstatSync(path).size > 0) return
  // Older portable builds have no marker. A host database is written only
  // after the shared database was opened and identifies an existing workspace.
  const hasHostDatabase = readdirSync(hosts, { withFileTypes: true }).some(entry =>
    entry.isDirectory() && /^[\da-f]{64}$/i.test(entry.name) &&
    !!lstatSync(join(hosts, entry.name, 'host.db'), { throwIfNoEntry: false }))
  if (initialized || hasHostDatabase) throw new Error(`工作区数据库缺失或为空。请从备份恢复完整的 Data 目录。\n${path}`)
}

export function openPortableWorkspace(executable: string, identifyHost = windowsHost, managedVersion?: string): PortableWorkspace {
  let data = join(dirname(executable), 'Data')
  let release: (() => void) | undefined
  try {
    const executableDirectory = dirname(realpathSync.native(executable))
    let root = executableDirectory
    let launch: PortableWorkspace['launch']
    if (managedVersion !== undefined) {
      const apps = dirname(executableDirectory)
      root = dirname(apps)
      const session = process.env.WEB2TERM_PORTABLE_SESSION ?? ''
      if (basename(apps) !== 'App' || basename(executableDirectory) !== managedVersion ||
          !/^[a-f0-9]{32}$/.test(session) || !ordinaryFile(join(root, 'Web2Term.exe'))) {
        throw new Error('请从便携工作区根目录的 Web2Term.exe 启动。')
      }
      launch = { session, trial: process.env.WEB2TERM_PORTABLE_TRIAL === 'true', notice: process.env.WEB2TERM_PORTABLE_NOTICE ?? '' }
    }
    data = join(root, 'Data')
    const identity = identifyHost(root)
    directory(data)
    // A newer workspace can be rejected without creating or opening its lock for writes.
    readWorkspaceId(data)
    const { bavail, bsize } = statfsSync(data, { bigint: true })
    if (bavail * bsize < 32n * 1024n * 1024n) throw new Error('可用空间不足。请在此磁盘腾出至少 32 MB。')
    release = acquireWorkspaceLock(join(data, LOCK))
    const id = workspaceId(data)
    // Validate create and rename even when the workspace metadata already exists.
    const probe = mkdtempSync(join(data, '.write-check-'))
    try {
      writeFileSync(join(probe, 'check'), '', { flag: 'wx' })
      renameSync(join(probe, 'check'), join(probe, 'renamed'))
    } finally {
      rmSync(join(probe, 'check'), { force: true })
      rmSync(join(probe, 'renamed'), { force: true })
      // The probe contains only the two names above.
      rmdirSync(probe)
    }
    commitPortableImport(data)
    const key = createHash('sha256').update(id).update('\0').update(identity).digest('hex')
    const workspace = join(data, 'workspace')
    const hosts = join(data, 'hosts')
    const host = join(hosts, key)
    const profile = join(host, 'profile')
    for (const path of [workspace, hosts]) directory(path)
    checkWorkspaceDatabase(data, workspace, hosts)
    for (const path of [host, profile]) directory(path)
    for (const name of ['attachments', 'exports']) directory(join(workspace, name))
    const hostDatabase = join(host, 'host.db')
    for (const path of [join(workspace, 'conversations.db'), hostDatabase]) {
      for (const suffix of ['', '-wal', '-shm', '-journal']) ordinaryFile(path + suffix)
    }
    return { root, data, workspace, profile, hostDatabase, release, ...(launch ? { launch } : {}) }
  } catch (error) {
    release?.()
    throw new Error(`${data}\n\n${(error as Error).message}\n请检查该目录可写且可创建和重命名文件。`)
  }
}
