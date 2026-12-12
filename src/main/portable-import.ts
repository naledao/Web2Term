import { createHash } from 'node:crypto'
import { createReadStream, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { copyFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import { ConversationStore } from './db'
import { createImportStage, discardImportStage, IMPORT_READY, IMPORT_RESULT } from './portable-import-state'
import { stagePortableConnectionDeletions } from './portable-credentials'
import { acquireWorkspaceLock, INSTALLED_WORKSPACE_LOCK } from './portable-workspace'
import { portableNacosPublicUrl } from './portable-settings'
import { questionContextFileName, supportsSelectionQuestion } from '../shared/deepseek-question'
import type { PortableWorkspace } from './portable-workspace'
import type { PortableImportPreview, PortableImportReport } from '../shared/portable-workspace'

const BUSINESS_TABLES = [
  'projects', 'conversations', 'conversation_messages', 'autonomous_tasks', 'computer_action_claims',
  'computer_actions', 'computer_observations', 'focus_turns', 'background_tasks', 'message_attachments',
  'executions', 'recent_command_json', 'workspace_projects', 'managed_sessions', 'focus_drafts',
  'ssh_hosts', 'terminal_directory_notes', 'terminal_note_account_links', 'platform_accounts',
  'mysql_connections', 'nacos_connections', 'redis_connections', 'scheduled_tasks', 'scheduled_task_runs',
  'scheduled_task_tool_results', 'context_usage'
] as const
const SAFE_SETTINGS = new Set([
  'theme', 'appearance.palette', 'appearance.largeText', 'appearance.reduceTransparency',
  'userAvatarDataUrl', 'userAvatarSourceDataUrl', 'userAvatarPositionX', 'userAvatarPositionY',
  'userAvatarScale', 'defaultPlatformId', 'defaultChatView', 'workspaceSessionId', 'focusDraftsMigrated',
  'platformAccountsMigrated'
])
const SAFE_PREFIXES = ['conversationCompaction:', 'conversationContinuation:', 'web2termSession:', 'compactionView:', 'geminiComposerMode:']
const CONVERSATION_TOOL_FLAGS = ['fileReadingEnabled', 'backgroundTasksEnabled', 'scheduledTasksEnabled',
  'mailNotificationsEnabled', 'computerUseEnabled'] as const
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i
export const INSTALLED_IMPORT_SNAPSHOT = '.web2term-portable-snapshot'
const SNAPSHOT_OWNER = '.owner'
const DATABASE_SIDECARS = ['-wal', '-shm', '-journal']
const SNAPSHOT_FILES = new Set(['conversations.db', ...DATABASE_SIDECARS.map(suffix => `conversations.db${suffix}`)])

const hasTable = (db: DatabaseSync, table: string): boolean =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)
const count = (db: DatabaseSync, table: typeof BUSINESS_TABLES[number], where = ''): number => hasTable(db, table)
  ? Number(db.prepare(`SELECT count(*) AS count FROM ${table} ${where}`).get()?.count ?? 0) : 0
const within = (root: string, path: string): boolean => {
  const child = relative(root, path)
  return child !== '..' && !child.startsWith('..' + sep) && !isAbsolute(child)
}

function openInstalledSource(path: string, portable: PortableWorkspace): { source: string; db: DatabaseSync; close(): void } {
  let source: string
  try { source = realpathSync.native(path) }
  catch { throw new Error(`未找到本机安装版数据。\n${path}`) }
  if (within(source, portable.root) || within(portable.root, source)) throw new Error('安装版与便携版目录必须分开。')
  const filename = join(source, 'conversations.db')
  try {
    if (!lstatSync(filename).isFile() || !lstatSync(join(source, INSTALLED_WORKSPACE_LOCK)).isFile()) throw new Error()
  } catch {
    throw new Error(`请先升级并打开支持离线快照的 Windows 安装版，然后从托盘完整退出。\n${source}`)
  }
  const release = acquireWorkspaceLock(join(source, INSTALLED_WORKSPACE_LOCK))
  let writerGuard: DatabaseSync | undefined
  let reader: DatabaseSync | undefined
  try {
    for (const suffix of DATABASE_SIDECARS) {
      const sidecarPath = filename + suffix
      const sidecar = lstatSync(sidecarPath, { throwIfNoEntry: false })
      if (sidecar && !sidecar.isFile()) throw new Error(`安装版数据库的辅助文件无效。\n${sidecarPath}`)
    }
    const guard = writerGuard = new DatabaseSync(filename)
    guard.exec('BEGIN IMMEDIATE')
    const db = reader = new DatabaseSync(filename, { readOnly: true })
    // Keep a read transaction open across guard.close() so it cannot checkpoint the source WAL.
    db.exec('BEGIN')
    db.prepare('SELECT name FROM sqlite_master LIMIT 1').get()
    return { source, db, close() {
      try { guard.close() }
      finally { try { db.close() } finally { release() } }
    } }
  } catch (error) {
    try { writerGuard?.close() }
    finally { try { reader?.close() } finally { release() } }
    if ((error as { errcode?: number }).errcode === 5) throw new Error(`安装版数据库仍在使用。请从托盘完整退出后重试。\n${source}`)
    throw error
  }
}

/** Only called while the installed workspace lock is held. */
function discardInstalledSnapshot(source: string): void {
  const directory = join(source, INSTALLED_IMPORT_SNAPSHOT)
  const stat = lstatSync(directory, { throwIfNoEntry: false })
  if (!stat) return
  const unowned = () => new Error(`无法确认安装版导入快照的归属，已保留目录。\n${directory}`)
  if (!stat.isDirectory() || dirname(realpathSync.native(directory)) !== source) throw unowned()
  const entries = readdirSync(directory)
  if (!entries.length) { rmdirSync(directory); return }

  const marker = join(directory, SNAPSHOT_OWNER)
  if (!lstatSync(marker, { throwIfNoEntry: false })?.isDirectory() || readdirSync(marker).length) throw unowned()
  const files: string[] = []
  let attachments: string | undefined
  for (const entry of entries) {
    if (entry === SNAPSHOT_OWNER) continue
    const path = join(directory, entry)
    const stat = lstatSync(path)
    if (SNAPSHOT_FILES.has(entry) && stat.isFile()) files.push(path)
    else if (entry === 'attachments' && stat.isDirectory() && !readdirSync(path).length) attachments = path
    else throw unowned()
  }
  for (const path of files) rmSync(path)
  if (attachments) rmdirSync(attachments)
  rmdirSync(marker)
  rmdirSync(directory)
}

function createInstalledSnapshot(source: string): string {
  discardInstalledSnapshot(source)
  const directory = join(source, INSTALLED_IMPORT_SNAPSHOT)
  mkdirSync(directory)
  mkdirSync(join(directory, SNAPSHOT_OWNER))
  return join(directory, 'conversations.db')
}

function preview(db: DatabaseSync, source: string): PortableImportPreview {
  return { source, projects: count(db, 'workspace_projects'), sessions: count(db, 'managed_sessions'),
    attachmentBytes: hasTable(db, 'message_attachments')
      ? Number(db.prepare('SELECT coalesce(sum(size_bytes),0) AS bytes FROM (SELECT max(size_bytes) AS size_bytes FROM message_attachments GROUP BY storage_path)').get()?.bytes ?? 0) : 0,
    draftsMigrated: hasTable(db, 'settings') && db.prepare("SELECT value FROM settings WHERE key='focusDraftsMigrated'").get()?.value === '1' }
}

export function previewInstalledImport(path: string, portable: PortableWorkspace): PortableImportPreview {
  const installed = openInstalledSource(path, portable)
  try { return preview(installed.db, installed.source) }
  finally { installed.close() }
}

export function importedWorkspaceReport(portable: PortableWorkspace): PortableImportReport | null {
  const path = join(portable.data, IMPORT_RESULT)
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return null
  return JSON.parse(readFileSync(path, 'utf8')) as PortableImportReport
}

function copyBusinessRows(db: DatabaseSync, snapshot: string): void {
  db.function('public_nacos_url', { deterministic: true }, value => portableNacosPublicUrl(String(value)))
  db.prepare('ATTACH DATABASE ? AS source').run(snapshot)
  db.exec('PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE')
  try {
    for (const table of BUSINESS_TABLES) {
      const columns = db.prepare(`PRAGMA main.table_info(${table})`).all().map(row => String(row.name))
      const fields = columns.map(name => `"${name}"`).join(', ')
      const values = columns.map(name => {
        if (name === 'secret' || (table === 'ssh_hosts' && name === 'proxy')) return "''"
        if (table === 'nacos_connections' && name === 'url') return 'public_nacos_url(url)'
        if (table === 'managed_sessions' && name === 'ssh_reconnect') return '0'
        return `"${name}"`
      }).join(', ')
      db.exec(`INSERT OR REPLACE INTO main.${table} (${fields}) SELECT ${values} FROM source.${table}`)
    }
    const save = db.prepare('INSERT OR REPLACE INTO main.settings (key, value) VALUES (?, ?)')
    for (const row of db.prepare('SELECT key, value FROM source.settings').all()) {
      const key = String(row.key)
      if (key.startsWith('conversationTools:') && key.endsWith(']')) {
        // Carry explicit restrictions across the import without copying prompt state or grants.
        let preferences: Record<string, unknown> | null
        try { preferences = JSON.parse(String(row.value)) }
        catch { continue }
        const disabled = CONVERSATION_TOOL_FLAGS.filter(flag => preferences?.[flag] === false)
        if (disabled.length) save.run(key, JSON.stringify(Object.fromEntries(disabled.map(flag => [flag, false]))))
        continue
      }
      if (!SAFE_SETTINGS.has(key) && !SAFE_PREFIXES.some(prefix => key.startsWith(prefix))) continue
      let value = String(row.value)
      if (key.startsWith('web2termSession:') && value) value = JSON.stringify({ ...JSON.parse(value), reconnect: false })
      save.run(key, value)
    }
    for (const kind of ['mysql', 'redis']) {
      db.prepare(`INSERT INTO main.settings (key, value) SELECT ? || id, '1' FROM source.${kind}_connections WHERE secret <> ''`)
        .run(`credentialRequired:${kind}:`)
    }
    for (const [platform, column] of [['chatgpt', 'chatgpt_workspace'], ['claude', 'claude_workspace'],
      ['gemini', 'gemini_workspace'], ['deepseek', 'deepseek_workspace'], ['aistudio', 'aistudio_workspace']]) {
      db.exec(`UPDATE managed_sessions SET ${column}=NULL WHERE ${column} IS NOT NULL AND NOT json_valid(${column})`)
      db.prepare(`UPDATE managed_sessions SET ${column}=json_set(${column},'$.accountId','default')
        WHERE json_valid(${column}) AND json_extract(${column},'$.accountId') IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM platform_accounts a
          WHERE a.platform_id=? AND a.id=json_extract(${column},'$.accountId'))`).run(platform)
    }
    if (db.prepare('PRAGMA main.foreign_key_check').get() ||
        db.prepare('PRAGMA main.integrity_check').get()?.integrity_check !== 'ok') {
      throw new Error('导入数据库完整性校验失败。')
    }
    if (db.prepare(`SELECT 1 FROM message_attachments a LEFT JOIN conversation_messages m ON m.id=a.message_id
        WHERE m.id IS NULL LIMIT 1`).get()) throw new Error('安装版有附件缺少原消息，导入未提交。')
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  } finally {
    db.exec('DETACH DATABASE source; PRAGMA foreign_keys=ON')
  }
}

function checkedSourceFile(root: string, parts: string[]): string {
  let path = root
  for (const part of parts) {
    if (basename(part) !== part || part === '.' || part === '..' || !part || /[:\\/]/.test(part)) throw new Error('导入文件路径无效。')
    path = join(path, part)
    if (lstatSync(path).isSymbolicLink()) throw new Error(`导入文件指向源目录外：${path}`)
  }
  if (!within(root, realpathSync.native(path)) || !lstatSync(path).isFile()) throw new Error(`导入文件不可用：${path}`)
  return path
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

async function copyAttachments(db: DatabaseSync, source: string, target: string): Promise<void> {
  const rows = db.prepare('SELECT DISTINCT storage_path, sha256, size_bytes FROM message_attachments').all()
  for (const row of rows) {
    const name = String(row.storage_path)
    const original = checkedSourceFile(source, ['attachments', name])
    const file = join(target, 'attachments', name)
    await copyFile(original, file)
    if (lstatSync(file).size !== Number(row.size_bytes) || await hashFile(file) !== row.sha256) {
      throw new Error(`附件校验失败：${name}`)
    }
  }
}

function exportDirectoryNames(root: string, ...parts: string[]): string[] {
  let path = root
  for (const part of parts) {
    path = join(path, part)
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat) return []
    if (!stat.isDirectory() || !within(root, realpathSync.native(path))) throw new Error(`导出目录不可用：${path}`)
  }
  return readdirSync(path)
}

/** Include the application's older Markdown exports as well as files referenced by active jobs. */
async function copyExports(db: DatabaseSync, source: string, target: string): Promise<number> {
  const files = new Map<string, { parts: string[]; sha256?: string }>()
  const remember = (parts: string[], hash?: unknown): void => {
    const key = parts.join('/')
    const sha256 = typeof hash === 'string' && hash ? hash : undefined
    if (sha256 || !files.has(key)) files.set(key, { parts, sha256 })
  }

  for (const { value } of db.prepare("SELECT value FROM settings WHERE key LIKE 'conversationCompaction:%' AND value <> ''").all()) {
    const job = JSON.parse(String(value))
    const state = job?.state
    if (!state || typeof state.id !== 'string' || !UUID.test(state.id)) throw new Error('交接文档引用无效。')
    if (state.hasSource) remember(['exports', 'compactions', state.id, 'source.md'], job.sourceHash)
    if (state.hasSummary) remember(['exports', 'compactions', state.id, 'summary.md'], job.summaryHash)
  }
  for (const id of exportDirectoryNames(source, 'exports', 'compactions')) {
    if (!UUID.test(id)) continue
    const folder = ['exports', 'compactions', id]
    for (const name of exportDirectoryNames(source, ...folder)) {
      if (name === 'source.md' || name === 'summary.md') remember([...folder, name])
    }
  }
  for (const platform of exportDirectoryNames(source, 'exports')) {
    if (!supportsSelectionQuestion(platform)) continue
    const name = questionContextFileName(platform)
    for (const id of exportDirectoryNames(source, 'exports', platform)) {
      if (!id.startsWith('context-') || !UUID.test(id.slice('context-'.length))) continue
      const folder = ['exports', platform, id]
      if (exportDirectoryNames(source, ...folder).includes(name)) remember([...folder, name])
    }
  }
  for (const { parts, sha256 } of files.values()) {
    const original = checkedSourceFile(source, parts)
    const copied = join(target, ...parts)
    mkdirSync(dirname(copied), { recursive: true })
    await copyFile(original, copied)
    if (lstatSync(original).size !== lstatSync(copied).size || (sha256 ?? await hashFile(original)) !== await hashFile(copied)) {
      throw new Error(`导出文档校验失败：${parts.join('/')}`)
    }
  }
  return files.size
}

async function buildImportedWorkspace(path: string, portable: PortableWorkspace, stage: string): Promise<PortableImportReport> {
  const installed = openInstalledSource(path, portable)
  let snapshot: string | undefined
  let db: DatabaseSync | undefined
  try {
    const target = join(stage, 'workspace')
    mkdirSync(target)
    snapshot = createInstalledSnapshot(installed.source)
    await backup(installed.db, snapshot)
    new ConversationStore(snapshot, undefined, true).close()
    const destination = join(target, 'conversations.db')
    new ConversationStore(destination, undefined, true).close()
    db = new DatabaseSync(destination)
    copyBusinessRows(db, snapshot)
    discardInstalledSnapshot(installed.source)
    snapshot = undefined
    await copyAttachments(db, installed.source, target)
    const exportFiles = await copyExports(db, installed.source, target)
    const report: PortableImportReport = { ...preview(db, installed.source), format: 1,
      accounts: count(db, 'platform_accounts'), attachments: count(db, 'message_attachments'),
      drafts: count(db, 'focus_drafts', "WHERE value <> '' AND (value <> '[]' OR key NOT GLOB 'focus-chat.skills.*')"),
      tasks: count(db, 'scheduled_tasks', 'WHERE deleted=0'), exportFiles }
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    return report
  } finally {
    try { db?.close() }
    finally {
      try { if (snapshot) discardInstalledSnapshot(installed.source) }
      finally { installed.close() }
    }
  }
}

function stageTargetConnectionDeletions(portable: PortableWorkspace, stage: string): void {
  const current = join(portable.workspace, 'conversations.db')
  const staged = join(stage, 'workspace', 'conversations.db')
  const currentStat = lstatSync(current, { throwIfNoEntry: false })
  if ((currentStat && !currentStat.isFile()) || !lstatSync(staged).isFile()) throw new Error('无法保留连接凭据的清理记录。')
  const previous = currentStat ? new DatabaseSync(current, { readOnly: true }) : undefined
  let destination: DatabaseSync | undefined
  try {
    destination = new DatabaseSync(staged)
    destination.exec('PRAGMA synchronous=FULL')
    stagePortableConnectionDeletions(previous, destination)
    if (destination.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()?.busy !== 0) {
      throw new Error('无法保存连接凭据的清理记录。')
    }
  } finally {
    try { destination?.close() } finally { previous?.close() }
  }
}

/** Build a sanitized workspace on the target volume. The running application keeps its empty database until restart. */
export async function stageInstalledImport(path: string, portable: PortableWorkspace, stillEmpty: () => boolean): Promise<PortableImportReport> {
  if (!stillEmpty()) throw new Error('当前工作区已有内容，请使用新解压的空便携目录。')
  if (importedWorkspaceReport(portable)) throw new Error('此便携目录已经导入过工作区。')
  const stage = createImportStage(portable.data)
  try {
    const report = await buildImportedWorkspace(path, portable, stage)
    if (!stillEmpty()) throw new Error('导入期间工作区新增了内容，请使用新解压的空便携目录。')
    stageTargetConnectionDeletions(portable, stage)
    const manifest = join(stage, IMPORT_READY)
    writeFileSync(manifest + '.new', JSON.stringify(report), { flag: 'wx', flush: true })
    renameSync(manifest + '.new', manifest)
    return report
  } catch (error) {
    discardImportStage(portable.data)
    throw error
  }
}
