import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import {
  GROUP_AGENT_NAME_MAX,
  GROUP_MAX_FILE_BYTES,
  GROUP_MAX_RELAY_TURNS_DEFAULT,
  clampMaxRelayTurns,
  isGroupAllOrder,
  isGroupColor,
  isGroupDispatchMode,
  isGroupImageMimeType,
  isReservedGroupAgentName,
  normalizeGroupAgentName,
  normalizeGroupTitle,
  normalizeRolePrompt,
  pickNextAgentColor,
  validGroupFiles
} from '../shared/group-chat'
import type {
  AgentGroup,
  ApplyGroupRoleSyncItem,
  GroupAgent,
  GroupAllOrder,
  GroupAttachmentInput,
  GroupDispatchMode,
  GroupExecutionSummary,
  GroupMessage,
  GroupMessageAttachment,
  GroupMessageAttachmentKind,
  GroupMessageSenderKind,
  GroupMessageStatus,
  GroupRosterChange
} from '../shared/group-chat'

const GROUP_SCHEMA = `
CREATE TABLE IF NOT EXISTS agent_groups (
  id                TEXT PRIMARY KEY,
  title             TEXT NOT NULL DEFAULT '',
  workspace_project_id TEXT,
  default_agent_id  TEXT,
  dispatch_mode     TEXT NOT NULL DEFAULT 'mention' CHECK(dispatch_mode IN ('mention', 'round_robin', 'auto_relay')),
  all_order         TEXT NOT NULL DEFAULT 'parallel' CHECK(all_order IN ('serial', 'parallel')),
  max_relay_turns   INTEGER NOT NULL DEFAULT 3,
  paused            INTEGER NOT NULL DEFAULT 0,
  local_cwd         TEXT NOT NULL DEFAULT '',
  ssh_host_id       TEXT NOT NULL DEFAULT '',
  ssh_cwd           TEXT NOT NULL DEFAULT '',
  pending_roster_changes_json TEXT NOT NULL DEFAULT '[]',
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  archived_at       INTEGER
);
CREATE INDEX IF NOT EXISTS idx_agent_groups_archived
  ON agent_groups (archived_at, created_at ASC);

CREATE TABLE IF NOT EXISTS group_agents (
  id                    TEXT PRIMARY KEY,
  group_id              TEXT NOT NULL REFERENCES agent_groups(id) ON DELETE CASCADE,
  session_id            TEXT NOT NULL UNIQUE,
  name                  TEXT NOT NULL,
  color                 TEXT NOT NULL DEFAULT '#2f81f7',
  role_prompt           TEXT NOT NULL DEFAULT '',
  platform_id           TEXT NOT NULL,
  account_id            TEXT NOT NULL DEFAULT 'default',
  muted                 INTEGER NOT NULL DEFAULT 0,
  sync_direct_messages  INTEGER NOT NULL DEFAULT 0,
  sync_task_results     INTEGER NOT NULL DEFAULT 0,
  last_seen_group_seq   INTEGER NOT NULL DEFAULT 0,
  worktree_path         TEXT NOT NULL DEFAULT '',
  worktree_branch       TEXT NOT NULL DEFAULT '',
  worktree_repo_root    TEXT NOT NULL DEFAULT '',
  sort_order            INTEGER NOT NULL DEFAULT 0,
  created_at            INTEGER NOT NULL,
  updated_at            INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_group_agents_group
  ON group_agents (group_id, sort_order ASC, created_at ASC);

CREATE TABLE IF NOT EXISTS group_messages (
  id                  TEXT PRIMARY KEY,
  group_id            TEXT NOT NULL REFERENCES agent_groups(id) ON DELETE CASCADE,
  seq                 INTEGER NOT NULL,
  context_seq         INTEGER,
  sender_kind         TEXT NOT NULL CHECK(sender_kind IN ('user', 'agent', 'system', 'tool')),
  sender_agent_id     TEXT,
  sender_name         TEXT NOT NULL DEFAULT '',
  sender_color        TEXT NOT NULL DEFAULT '',
  sender_platform_id  TEXT,
  target_agent_ids    TEXT NOT NULL DEFAULT '[]',
  target_all          INTEGER NOT NULL DEFAULT 0,
  reply_to_seq        INTEGER,
  text                TEXT NOT NULL DEFAULT '',
  status              TEXT NOT NULL DEFAULT 'done' CHECK(status IN ('pending', 'queued', 'sending', 'working', 'done', 'failed', 'stopped', 'cancelled')),
  error               TEXT NOT NULL DEFAULT '',
  sync_count          INTEGER NOT NULL DEFAULT 0,
  executions_json     TEXT NOT NULL DEFAULT '[]',
  conversation_id     TEXT,
  baseline_reply_id   TEXT,
  external_reply_id   TEXT,
  expected_prompt_hint TEXT NOT NULL DEFAULT '',
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL,
  UNIQUE(group_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_group_messages_group_seq
  ON group_messages (group_id, seq ASC);

CREATE TABLE IF NOT EXISTS group_message_attachments (
  id           TEXT PRIMARY KEY,
  group_id     TEXT NOT NULL REFERENCES agent_groups(id) ON DELETE CASCADE,
  message_id   TEXT NOT NULL REFERENCES group_messages(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK(kind IN ('image', 'file')),
  mime_type    TEXT NOT NULL,
  file_name    TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  sha256       TEXT NOT NULL,
  width        INTEGER,
  height       INTEGER,
  size_bytes   INTEGER NOT NULL,
  ordinal      INTEGER NOT NULL,
  created_at   INTEGER NOT NULL,
  UNIQUE(message_id, ordinal)
);
CREATE INDEX IF NOT EXISTS idx_group_msg_attachments_message
  ON group_message_attachments (message_id, ordinal ASC);
CREATE INDEX IF NOT EXISTS idx_group_msg_attachments_group
  ON group_message_attachments (group_id);
CREATE INDEX IF NOT EXISTS idx_group_msg_attachments_sha256
  ON group_message_attachments (sha256);
`

interface GroupRow {
  id: string
  title: string
  workspace_project_id: string | null
  default_agent_id: string | null
  dispatch_mode: string
  all_order: string
  max_relay_turns: number
  paused: number
  local_cwd: string
  ssh_host_id: string
  ssh_cwd: string
  pending_roster_changes_json?: string
  created_at: number
  updated_at: number
  archived_at: number | null
}

interface GroupAgentRow {
  id: string
  group_id: string
  session_id: string
  name: string
  color: string
  role_prompt: string
  platform_id: string
  account_id: string
  muted: number
  sync_direct_messages: number
  sync_task_results: number
  last_seen_group_seq: number
  worktree_path: string
  worktree_branch: string
  worktree_repo_root: string
  sort_order: number
  created_at: number
  updated_at: number
}

interface GroupMessageRow {
  id: string
  group_id: string
  seq: number
  context_seq: number | null
  sender_kind: GroupMessageSenderKind
  sender_agent_id: string | null
  sender_name: string
  sender_color: string
  sender_platform_id: string | null
  target_agent_ids: string
  target_all: number
  reply_to_seq: number | null
  text: string
  status: GroupMessageStatus
  error: string
  sync_count: number
  executions_json: string
  conversation_id?: string | null
  baseline_reply_id?: string | null
  external_reply_id?: string | null
  expected_prompt_hint?: string
  created_at: number
  updated_at: number
}

interface GroupMessageAttachmentRow {
  id: string
  group_id: string
  message_id: string
  kind: GroupMessageAttachmentKind
  mime_type: string
  file_name: string
  storage_path: string
  sha256: string
  width: number | null
  height: number | null
  size_bytes: number
  ordinal: number
  created_at: number
}

export interface GroupStoreOptions {
  attachmentsDir?: string
  onAttachmentsRemoved?: (storagePaths: string[]) => void
}

export interface StoredGroupAttachmentRecord extends GroupMessageAttachment {
  groupId: string
  storagePath: string
}

const ATTACHMENT_MIME_EXT: Readonly<Record<string, string>> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
  'image/bmp': '.bmp',
  'image/svg+xml': '.svg',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'text/markdown': '.md',
  'text/csv': '.csv',
  'application/json': '.json',
  'text/html': '.html',
  'application/xml': '.xml'
}

function mapAttachment(row: GroupMessageAttachmentRow): GroupMessageAttachment {
  return {
    id: row.id,
    messageId: row.message_id,
    kind: row.kind === 'image' ? 'image' : 'file',
    mimeType: row.mime_type,
    fileName: row.file_name,
    sha256: row.sha256,
    width: row.width ?? null,
    height: row.height ?? null,
    sizeBytes: row.size_bytes,
    ordinal: row.ordinal
  }
}

function parseArray<T>(raw: string | null | undefined): T[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed as T[] : []
  } catch {
    return []
  }
}

function mapGroup(row: GroupRow): AgentGroup {
  return {
    id: row.id,
    title: row.title,
    projectId: row.workspace_project_id,
    defaultAgentId: row.default_agent_id,
    dispatchMode: isGroupDispatchMode(row.dispatch_mode) ? row.dispatch_mode : 'mention',
    allOrder: isGroupAllOrder(row.all_order) ? row.all_order : 'parallel',
    maxRelayTurns: clampMaxRelayTurns(row.max_relay_turns),
    paused: row.paused !== 0,
    localCwd: row.local_cwd,
    sshHostId: row.ssh_host_id,
    sshCwd: row.ssh_cwd,
    pendingRosterChanges: parseArray<GroupRosterChange>(row.pending_roster_changes_json).filter(item =>
      item && typeof item === 'object' && typeof item.id === 'string' && typeof item.agentId === 'string' && typeof item.name === 'string'
    ),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archivedAt: row.archived_at ?? null
  }
}

function mapAgent(row: GroupAgentRow): GroupAgent {
  return {
    id: row.id,
    groupId: row.group_id,
    sessionId: row.session_id,
    name: row.name,
    color: isGroupColor(row.color) ? row.color : '#2f81f7',
    rolePrompt: row.role_prompt,
    platformId: row.platform_id,
    accountId: row.account_id || 'default',
    muted: row.muted !== 0,
    syncDirectMessages: row.sync_direct_messages !== 0,
    syncTaskResults: row.sync_task_results !== 0,
    lastSeenGroupSeq: row.last_seen_group_seq,
    worktreePath: row.worktree_path || '',
    worktreeBranch: row.worktree_branch || '',
    worktreeRepoRoot: row.worktree_repo_root || '',
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

function mapMessage(row: GroupMessageRow): GroupMessage {
  return {
    id: row.id,
    groupId: row.group_id,
    seq: row.seq,
    contextSeq: row.context_seq ?? 0,
    senderKind: row.sender_kind,
    senderAgentId: row.sender_agent_id,
    senderName: row.sender_name,
    senderColor: row.sender_color,
    senderPlatformId: row.sender_platform_id,
    targetAgentIds: parseArray<string>(row.target_agent_ids).filter(item => typeof item === 'string'),
    targetAll: row.target_all !== 0,
    replyToSeq: row.reply_to_seq ?? null,
    text: row.text,
    status: row.status,
    error: row.error,
    syncCount: row.sync_count,
    executions: parseArray<GroupExecutionSummary>(row.executions_json),
    conversationId: row.conversation_id ?? null,
    baselineReplyId: row.baseline_reply_id ?? null,
    externalReplyId: row.external_reply_id ?? null,
    expectedPromptHint: row.expected_prompt_hint ?? '',
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

export interface CreateGroupInput {
  id?: string
  title: string
  projectId?: string | null
  dispatchMode?: GroupDispatchMode
  allOrder?: GroupAllOrder
  maxRelayTurns?: number
  localCwd?: string
  sshHostId?: string
  sshCwd?: string
}

export interface UpdateGroupInput {
  title?: string
  projectId?: string | null
  defaultAgentId?: string | null
  dispatchMode?: GroupDispatchMode
  allOrder?: GroupAllOrder
  maxRelayTurns?: number
  paused?: boolean
}

export interface AddGroupAgentInput {
  id?: string
  groupId: string
  sessionId: string
  name: string
  color?: string
  rolePrompt?: string
  platformId: string
  accountId: string
  muted?: boolean
  syncDirectMessages?: boolean
  syncTaskResults?: boolean
  lastSeenGroupSeq?: number
  sortOrder?: number
}

export interface UpdateGroupAgentInput {
  name?: string
  color?: string
  rolePrompt?: string
  muted?: boolean
  syncDirectMessages?: boolean
  syncTaskResults?: boolean
  sortOrder?: number
}

export interface AppendGroupMessageInput {
  id?: string
  groupId: string
  senderKind: GroupMessageSenderKind
  senderAgentId?: string | null
  senderName: string
  senderColor?: string
  senderPlatformId?: string | null
  targetAgentIds?: string[]
  targetAll?: boolean
  replyToSeq?: number | null
  text: string
  status?: GroupMessageStatus
  error?: string
  syncCount?: number
  executions?: GroupExecutionSummary[]
  attachments?: GroupAttachmentInput[]
  conversationId?: string | null
  baselineReplyId?: string | null
  externalReplyId?: string | null
  expectedPromptHint?: string
  createdAt?: number
}

export interface UpdateGroupMessageInput {
  text?: string
  status?: GroupMessageStatus
  error?: string
  syncCount?: number
  executions?: GroupExecutionSummary[]
  conversationId?: string | null
  baselineReplyId?: string | null
  externalReplyId?: string | null
  expectedPromptHint?: string
}

/** SQLite persistence for multi-agent group chats. */
export class GroupStore {
  private readonly db: DatabaseSync
  private readonly attachmentsDir: string | null
  private readonly onAttachmentsRemoved?: (storagePaths: string[]) => void

  constructor(db: DatabaseSync, options: GroupStoreOptions = {}) {
    this.db = db
    this.attachmentsDir = options.attachmentsDir ? resolve(options.attachmentsDir) : null
    this.onAttachmentsRemoved = options.onAttachmentsRemoved
    if (this.attachmentsDir) mkdirSync(this.attachmentsDir, { recursive: true })
    this.db.exec('PRAGMA foreign_keys = ON;')
    this.db.exec(GROUP_SCHEMA)
    const hasColumn = (table: string, column: string): boolean =>
      (this.db.prepare('PRAGMA table_info(' + table + ')').all() as Array<{ name: string }>).some(item => item.name === column)
    const hasGroupAccountUniqueConstraint = (): boolean => {
      const indexes = this.db.prepare("PRAGMA index_list('group_agents')").all() as Array<{ name: string; unique: number }>
      for (const index of indexes) {
        if (!index.unique) continue
        const escapedName = index.name.replace(/"/g, '""')
        const cols = (this.db.prepare(`PRAGMA index_info("${escapedName}")`).all() as Array<{ name: string }>).map(item => item.name)
        if (cols.length === 3 && cols.includes('group_id') && cols.includes('platform_id') && cols.includes('account_id')) {
          return true
        }
      }
      return false
    }
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (!hasColumn('agent_groups', 'ssh_cwd')) {
        this.db.exec("ALTER TABLE agent_groups ADD COLUMN ssh_cwd TEXT NOT NULL DEFAULT ''")
        this.db.exec("UPDATE agent_groups SET ssh_cwd = COALESCE((SELECT ssh_cwd FROM managed_sessions WHERE group_id = agent_groups.id AND ssh_host_id = agent_groups.ssh_host_id LIMIT 1), '') WHERE ssh_host_id != ''")
      }
      if (!hasColumn('agent_groups', 'pending_roster_changes_json')) {
        this.db.exec("ALTER TABLE agent_groups ADD COLUMN pending_roster_changes_json TEXT NOT NULL DEFAULT '[]'")
      }
      if (!hasColumn('group_agents', 'worktree_path')) {
        this.db.exec("ALTER TABLE group_agents ADD COLUMN worktree_path TEXT NOT NULL DEFAULT ''")
      }
      if (!hasColumn('group_agents', 'worktree_branch')) {
        this.db.exec("ALTER TABLE group_agents ADD COLUMN worktree_branch TEXT NOT NULL DEFAULT ''")
      }
      if (!hasColumn('group_agents', 'worktree_repo_root')) {
        this.db.exec("ALTER TABLE group_agents ADD COLUMN worktree_repo_root TEXT NOT NULL DEFAULT ''")
      }
      if (hasGroupAccountUniqueConstraint()) {
        this.db.exec(`
          CREATE TABLE group_agents_new (
            id                    TEXT PRIMARY KEY,
            group_id              TEXT NOT NULL REFERENCES agent_groups(id) ON DELETE CASCADE,
            session_id            TEXT NOT NULL UNIQUE,
            name                  TEXT NOT NULL,
            color                 TEXT NOT NULL DEFAULT '#2f81f7',
            role_prompt           TEXT NOT NULL DEFAULT '',
            platform_id           TEXT NOT NULL,
            account_id            TEXT NOT NULL DEFAULT 'default',
            muted                 INTEGER NOT NULL DEFAULT 0,
            sync_direct_messages  INTEGER NOT NULL DEFAULT 0,
            sync_task_results     INTEGER NOT NULL DEFAULT 0,
            last_seen_group_seq   INTEGER NOT NULL DEFAULT 0,
            worktree_path         TEXT NOT NULL DEFAULT '',
            worktree_branch       TEXT NOT NULL DEFAULT '',
            worktree_repo_root    TEXT NOT NULL DEFAULT '',
            sort_order            INTEGER NOT NULL DEFAULT 0,
            created_at            INTEGER NOT NULL,
            updated_at            INTEGER NOT NULL
          );
          INSERT INTO group_agents_new (
            id, group_id, session_id, name, color, role_prompt, platform_id, account_id,
            muted, sync_direct_messages, sync_task_results, last_seen_group_seq,
            worktree_path, worktree_branch, worktree_repo_root, sort_order, created_at, updated_at
          )
          SELECT
            id, group_id, session_id, name, color, role_prompt, platform_id, account_id,
            muted, sync_direct_messages, sync_task_results, last_seen_group_seq,
            worktree_path, worktree_branch, worktree_repo_root, sort_order, created_at, updated_at
          FROM group_agents;
          DROP TABLE group_agents;
          ALTER TABLE group_agents_new RENAME TO group_agents;
          CREATE INDEX IF NOT EXISTS idx_group_agents_group
            ON group_agents (group_id, sort_order ASC, created_at ASC);
        `)
      }
      if (!hasColumn('group_messages', 'context_seq')) {
        this.db.exec('ALTER TABLE group_messages ADD COLUMN context_seq INTEGER')
        this.db.exec("UPDATE group_messages SET context_seq = seq WHERE sender_kind != 'system' AND status = 'done' AND trim(text) != ''")
      }
      if (!hasColumn('group_messages', 'conversation_id')) {
        this.db.exec('ALTER TABLE group_messages ADD COLUMN conversation_id TEXT')
      }
      if (!hasColumn('group_messages', 'baseline_reply_id')) {
        this.db.exec('ALTER TABLE group_messages ADD COLUMN baseline_reply_id TEXT')
      }
      if (!hasColumn('group_messages', 'external_reply_id')) {
        this.db.exec('ALTER TABLE group_messages ADD COLUMN external_reply_id TEXT')
      }
      if (!hasColumn('group_messages', 'expected_prompt_hint')) {
        this.db.exec("ALTER TABLE group_messages ADD COLUMN expected_prompt_hint TEXT NOT NULL DEFAULT ''")
      }
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_group_messages_context_seq ON group_messages (group_id, context_seq)')
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_group_messages_external_reply ON group_messages (group_id, sender_agent_id, conversation_id, external_reply_id)')
      this.db.exec("UPDATE group_messages SET status = 'stopped', error = '应用退出时派发尚未结束。请先核对原始网页，再决定是否重试。' WHERE status IN ('pending', 'queued', 'sending', 'working')")
      for (const group of [...this.listGroups(), ...this.listArchivedGroups()]) {
        const taken = new Set<string>()
        for (const agent of this.listAgents(group.id)) {
          let name = agent.name
          for (let suffix = 2; taken.has(name.toLowerCase()) || isReservedGroupAgentName(name); suffix++) {
            const label = ' ' + suffix
            name = agent.name.slice(0, GROUP_AGENT_NAME_MAX - label.length) + label
          }
          taken.add(name.toLowerCase())
          if (name !== agent.name) this.db.prepare('UPDATE group_agents SET name = ? WHERE id = ?').run(name, agent.id)
        }
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  createGroup(input: CreateGroupInput): AgentGroup {
    const id = input.id || randomUUID()
    const now = Date.now()
    const title = normalizeGroupTitle(input.title) || '新群聊'
    const dispatchMode: GroupDispatchMode = isGroupDispatchMode(input.dispatchMode) ? input.dispatchMode : 'mention'
    const allOrder: GroupAllOrder = isGroupAllOrder(input.allOrder) ? input.allOrder : 'parallel'
    const maxRelayTurns = clampMaxRelayTurns(input.maxRelayTurns ?? GROUP_MAX_RELAY_TURNS_DEFAULT)
    this.db
      .prepare(
        `INSERT INTO agent_groups (id, title, workspace_project_id, default_agent_id, dispatch_mode, all_order, max_relay_turns, paused, local_cwd, ssh_host_id, ssh_cwd, created_at, updated_at, archived_at)
         VALUES (?, ?, ?, NULL, ?, ?, ?, 0, ?, ?, ?, ?, ?, NULL)`
      )
      .run(id, title, input.projectId ?? null, dispatchMode, allOrder, maxRelayTurns, input.localCwd ?? '', input.sshHostId ?? '', input.sshCwd ?? '', now, now)
    return this.getGroup(id)!
  }

  getGroup(id: string): AgentGroup | null {
    const row = this.db.prepare('SELECT * FROM agent_groups WHERE id = ?').get(id) as unknown as GroupRow | undefined
    return row ? mapGroup(row) : null
  }

  listGroups(): AgentGroup[] {
    const rows = this.db
      .prepare('SELECT * FROM agent_groups WHERE archived_at IS NULL ORDER BY created_at ASC')
      .all() as unknown as GroupRow[]
    return rows.map(mapGroup)
  }

  listArchivedGroups(): AgentGroup[] {
    const rows = this.db
      .prepare('SELECT * FROM agent_groups WHERE archived_at IS NOT NULL ORDER BY archived_at DESC, updated_at DESC')
      .all() as unknown as GroupRow[]
    return rows.map(mapGroup)
  }

  updateGroup(id: string, patch: UpdateGroupInput): AgentGroup | null {
    const current = this.getGroup(id)
    if (!current) return null
    const now = Date.now()
    const title = patch.title !== undefined ? normalizeGroupTitle(patch.title) || current.title : current.title
    const projectId = patch.projectId !== undefined ? patch.projectId : current.projectId
    const defaultAgentId = patch.defaultAgentId !== undefined ? patch.defaultAgentId : current.defaultAgentId
    const dispatchMode = patch.dispatchMode !== undefined && isGroupDispatchMode(patch.dispatchMode)
      ? patch.dispatchMode : current.dispatchMode
    const allOrder = patch.allOrder !== undefined && isGroupAllOrder(patch.allOrder)
      ? patch.allOrder : current.allOrder
    const maxRelayTurns = patch.maxRelayTurns !== undefined ? clampMaxRelayTurns(patch.maxRelayTurns) : current.maxRelayTurns
    const paused = patch.paused !== undefined ? patch.paused : current.paused
    this.db
      .prepare(
        `UPDATE agent_groups
            SET title = ?, workspace_project_id = ?, default_agent_id = ?, dispatch_mode = ?, all_order = ?, max_relay_turns = ?, paused = ?, updated_at = ?
          WHERE id = ?`
      )
      .run(title, projectId ?? null, defaultAgentId ?? null, dispatchMode, allOrder, maxRelayTurns, paused ? 1 : 0, now, id)
    return this.getGroup(id)
  }

  clearProject(projectId: string): void {
    this.db
      .prepare('UPDATE agent_groups SET workspace_project_id = NULL, updated_at = ? WHERE workspace_project_id = ?')
      .run(Date.now(), projectId)
  }

  /** Clears group messages, read cursors, and paused state while keeping group settings and all members. */
  resetGroup(id: string, now = Date.now()): AgentGroup | null {
    let removedPaths: string[] = []
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const group = this.getGroup(id)
      if (!group || group.archivedAt !== null) {
        this.db.exec('ROLLBACK')
        return null
      }
      removedPaths = (
        this.db.prepare('SELECT DISTINCT storage_path FROM group_message_attachments WHERE group_id = ?').all(id) as unknown as Array<{ storage_path: string }>
      ).map(row => row.storage_path)
      this.db.prepare('DELETE FROM group_message_attachments WHERE group_id = ?').run(id)
      this.db.prepare('DELETE FROM group_messages WHERE group_id = ?').run(id)
      this.db.prepare('UPDATE group_agents SET last_seen_group_seq = 0, updated_at = ? WHERE group_id = ?').run(now, id)
      this.db.prepare("UPDATE agent_groups SET paused = 0, pending_roster_changes_json = '[]', updated_at = ? WHERE id = ?").run(now, id)
      this.db.exec('COMMIT')
      this.cleanupRemovedStoragePaths(removedPaths)
      return this.getGroup(id)
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  archiveGroup(id: string, archivedAt = Date.now()): string[] {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const group = this.getGroup(id)
      if (!group || group.archivedAt !== null) {
        this.db.exec('ROLLBACK')
        return []
      }
      const memberSessionIds = (
        this.db.prepare('SELECT session_id FROM group_agents WHERE group_id = ?').all(id) as unknown as Array<{ session_id: string }>
      ).map(row => row.session_id)
      this.db
        .prepare('UPDATE agent_groups SET archived_at = ?, paused = 1, updated_at = ? WHERE id = ?')
        .run(archivedAt, archivedAt, id)
      const archiveSession = this.db.prepare(
        'UPDATE managed_sessions SET archived_at = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL'
      )
      for (const sessionId of memberSessionIds) archiveSession.run(archivedAt, archivedAt, sessionId)
      this.db.exec('COMMIT')
      return memberSessionIds
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  unarchiveGroup(id: string, now = Date.now()): string[] {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const group = this.getGroup(id)
      if (!group || group.archivedAt === null) {
        this.db.exec('ROLLBACK')
        return []
      }
      const memberSessionIds = (
        this.db.prepare('SELECT session_id FROM group_agents WHERE group_id = ?').all(id) as unknown as Array<{ session_id: string }>
      ).map(row => row.session_id)
      this.db
        .prepare('UPDATE agent_groups SET archived_at = NULL, updated_at = ? WHERE id = ?')
        .run(now, id)
      const unarchiveSession = this.db.prepare(
        'UPDATE managed_sessions SET archived_at = NULL, updated_at = ? WHERE id = ? AND archived_at IS NOT NULL'
      )
      for (const sessionId of memberSessionIds) unarchiveSession.run(now, sessionId)
      this.db.exec('COMMIT')
      return memberSessionIds
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  /** Dissolves an active group, unlinking all member sessions back to standalone chats and deleting the group shell. */
  dissolveGroup(id: string, now = Date.now()): { memberSessionIds: string[] } | null {
    let memberSessionIds: string[] = []
    let removedPaths: string[] = []
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const group = this.getGroup(id)
      if (!group || group.archivedAt !== null) {
        this.db.exec('ROLLBACK')
        return null
      }
      memberSessionIds = (
        this.db
          .prepare('SELECT session_id FROM group_agents WHERE group_id = ? ORDER BY sort_order ASC, created_at ASC')
          .all(id) as unknown as Array<{ session_id: string }>
      ).map(row => row.session_id)
      removedPaths = (
        this.db
          .prepare('SELECT DISTINCT storage_path FROM group_message_attachments WHERE group_id = ?')
          .all(id) as unknown as Array<{ storage_path: string }>
      ).map(row => row.storage_path)
      const releaseSession = this.db.prepare('UPDATE managed_sessions SET group_id = NULL, updated_at = ? WHERE id = ?')
      for (const sessionId of memberSessionIds) releaseSession.run(now, sessionId)
      this.db.prepare('DELETE FROM group_message_attachments WHERE group_id = ?').run(id)
      this.db.prepare('DELETE FROM agent_groups WHERE id = ?').run(id)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    this.cleanupRemovedStoragePaths(removedPaths)
    return { memberSessionIds }
  }

  /** Returns member session IDs that must be purged via ConversationStore.purgeArchivedManagedSession. */
  deleteArchivedGroup(id: string): string[] {
    let memberSessionIds: string[] = []
    let removedPaths: string[] = []
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const group = this.getGroup(id)
      if (!group || group.archivedAt === null) {
        this.db.exec('ROLLBACK')
        return []
      }
      memberSessionIds = (
        this.db.prepare('SELECT session_id FROM group_agents WHERE group_id = ?').all(id) as unknown as Array<{ session_id: string }>
      ).map(row => row.session_id)
      removedPaths = (
        this.db.prepare('SELECT DISTINCT storage_path FROM group_message_attachments WHERE group_id = ?').all(id) as unknown as Array<{ storage_path: string }>
      ).map(row => row.storage_path)
      this.db.prepare('DELETE FROM group_message_attachments WHERE group_id = ?').run(id)
      this.db.prepare('DELETE FROM agent_groups WHERE id = ?').run(id)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    this.cleanupRemovedStoragePaths(removedPaths)
    return memberSessionIds
  }

  listAgents(groupId: string): GroupAgent[] {
    const rows = this.db
      .prepare('SELECT * FROM group_agents WHERE group_id = ? ORDER BY sort_order ASC, created_at ASC')
      .all(groupId) as unknown as GroupAgentRow[]
    return rows.map(mapAgent)
  }

  getAgent(agentId: string): GroupAgent | null {
    const row = this.db.prepare('SELECT * FROM group_agents WHERE id = ?').get(agentId) as unknown as GroupAgentRow | undefined
    return row ? mapAgent(row) : null
  }

  getAgentBySessionId(sessionId: string): GroupAgent | null {
    const row = this.db.prepare('SELECT * FROM group_agents WHERE session_id = ?').get(sessionId) as unknown as GroupAgentRow | undefined
    return row ? mapAgent(row) : null
  }

  archivedAgentsForAccount(platformId: string, accountId: string): GroupAgent[] {
    const rows = this.db.prepare(
      'SELECT group_agents.* FROM group_agents JOIN agent_groups ON agent_groups.id = group_agents.group_id ' +
      'WHERE agent_groups.archived_at IS NOT NULL AND group_agents.platform_id = ? AND group_agents.account_id = ? ' +
      'ORDER BY group_agents.created_at ASC'
    ).all(platformId, accountId) as unknown as GroupAgentRow[]
    return rows.map(mapAgent)
  }

  occupiedAccountsInGroup(groupId: string, platformId?: string, excludeAgentId?: string): Set<string> {
    const rows = this.db
      .prepare('SELECT id, platform_id, account_id FROM group_agents WHERE group_id = ?')
      .all(groupId) as unknown as Array<{ id: string; platform_id: string; account_id: string }>
    const occupied = new Set<string>()
    for (const row of rows) {
      if (excludeAgentId && row.id === excludeAgentId) continue
      if (platformId && row.platform_id !== platformId) continue
      occupied.add(platformId ? (row.account_id || 'default') : `${row.platform_id}:${row.account_id || 'default'}`)
    }
    return occupied
  }

  addAgent(input: AddGroupAgentInput): GroupAgent {
    const name = normalizeGroupAgentName(input.name)
    if (!name) throw new Error('Agent 名称不能为空。')
    const accountId = input.accountId || 'default'
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const existing = this.listAgents(input.groupId)
      this.assertAgentName(name, existing)
      const sessionConflict = existing.find(agent => agent.sessionId === input.sessionId)
      if (sessionConflict) throw new Error('该会话已在本群中。')
      const id = input.id || randomUUID()
      const now = Date.now()
      const color = isGroupColor(input.color) ? input.color : pickNextAgentColor(existing.map(agent => agent.color))
      const sortOrder = input.sortOrder ?? (existing.length ? Math.max(...existing.map(agent => agent.sortOrder)) + 1 : 0)
      const lastSeenGroupSeq = input.lastSeenGroupSeq ?? this.getLatestContextSeq(input.groupId)
      this.db
        .prepare(
          `INSERT INTO group_agents
           (id, group_id, session_id, name, color, role_prompt, platform_id, account_id, muted, sync_direct_messages, sync_task_results, last_seen_group_seq, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          input.groupId,
          input.sessionId,
          name,
          color,
          normalizeRolePrompt(input.rolePrompt ?? ''),
          input.platformId,
          accountId,
          input.muted ? 1 : 0,
          input.syncDirectMessages ? 1 : 0,
          input.syncTaskResults ? 1 : 0,
          lastSeenGroupSeq,
          sortOrder,
          now,
          now
        )
      this.db
        .prepare('UPDATE managed_sessions SET group_id = ?, updated_at = ? WHERE id = ?')
        .run(input.groupId, now, input.sessionId)
      this.db.exec('COMMIT')
      return this.getAgent(id)!
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  updateAgent(agentId: string, patch: UpdateGroupAgentInput): GroupAgent | null {
    const current = this.getAgent(agentId)
    if (!current) return null
    const now = Date.now()
    const name = patch.name !== undefined ? normalizeGroupAgentName(patch.name) : current.name
    if (!name) throw new Error('Agent 名称不能为空。')
    if (patch.name !== undefined) this.assertAgentName(name, this.listAgents(current.groupId).filter(agent => agent.id !== agentId))
    const color = patch.color !== undefined && isGroupColor(patch.color) ? patch.color : current.color
    const rolePrompt = patch.rolePrompt !== undefined ? normalizeRolePrompt(patch.rolePrompt) : current.rolePrompt
    const muted = patch.muted !== undefined ? patch.muted : current.muted
    const syncDirectMessages = patch.syncDirectMessages !== undefined ? patch.syncDirectMessages : current.syncDirectMessages
    const syncTaskResults = patch.syncTaskResults !== undefined ? patch.syncTaskResults : current.syncTaskResults
    const sortOrder = patch.sortOrder !== undefined && Number.isFinite(patch.sortOrder) ? Math.round(patch.sortOrder) : current.sortOrder
    this.db
      .prepare(
        `UPDATE group_agents
            SET name = ?, color = ?, role_prompt = ?, muted = ?, sync_direct_messages = ?, sync_task_results = ?, sort_order = ?, updated_at = ?
          WHERE id = ?`
      )
      .run(name, color, rolePrompt, muted ? 1 : 0, syncDirectMessages ? 1 : 0, syncTaskResults ? 1 : 0, sortOrder, now, agentId)
    return this.getAgent(agentId)
  }

  setPendingRosterChanges(groupId: string, changes: readonly GroupRosterChange[]): AgentGroup | null {
    const current = this.getGroup(groupId)
    if (!current) return null
    this.db
      .prepare('UPDATE agent_groups SET pending_roster_changes_json = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(changes), Date.now(), groupId)
    return this.getGroup(groupId)
  }

  /** Atomically update multiple members' role prompts with optional optimistic timestamp checks. */
  batchUpdateAgentRoles(
    groupId: string,
    updates: readonly ApplyGroupRoleSyncItem[]
  ): {
    updated: GroupAgent[]
    previous: Array<{ agentId: string; name: string; previousPrompt: string; appliedPrompt: string }>
  } {
    const seen = new Set<string>()
    const deduped: ApplyGroupRoleSyncItem[] = []
    for (let i = updates.length - 1; i >= 0; i--) {
      const item = updates[i]
      if (!item?.agentId || seen.has(item.agentId)) continue
      seen.add(item.agentId)
      deduped.unshift(item)
    }
    if (!deduped.length) return { updated: [], previous: [] }

    this.db.exec('BEGIN IMMEDIATE')
    try {
      const now = Date.now()
      const updated: GroupAgent[] = []
      const previous: Array<{ agentId: string; name: string; previousPrompt: string; appliedPrompt: string }> = []
      const updateStmt = this.db.prepare('UPDATE group_agents SET role_prompt = ?, updated_at = ? WHERE id = ?')
      for (const item of deduped) {
        const current = this.getAgent(item.agentId)
        if (!current || current.groupId !== groupId) {
          throw new Error('部分成员已不在当前群聊中，请重新打开同步面板后再试。')
        }
        if (item.expectedUpdatedAt !== undefined && current.updatedAt !== item.expectedUpdatedAt) {
          throw new Error(`成员「${current.name}」的设定已在别处被修改，请刷新后再应用。`)
        }
        const nextPrompt = normalizeRolePrompt(item.rolePrompt)
        if (nextPrompt === current.rolePrompt) continue
        updateStmt.run(nextPrompt, now, current.id)
        updated.push(this.getAgent(current.id)!)
        previous.push({
          agentId: current.id,
          name: current.name,
          previousPrompt: current.rolePrompt,
          appliedPrompt: nextPrompt
        })
      }
      if (updated.length > 0) {
        this.db.prepare('UPDATE agent_groups SET updated_at = ? WHERE id = ?').run(now, groupId)
      }
      this.db.exec('COMMIT')
      return { updated, previous }
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  assertAgentName(name: string, existing: GroupAgent[]): void {
    if (isReservedGroupAgentName(name)) throw new Error('此名称保留用于 @全体，请使用其他名称。')
    if (existing.some(agent => agent.name.toLowerCase() === name.toLowerCase())) {
      throw new Error('本群已有同名 Agent，请使用不同的名称以便点名。')
    }
  }

  /** Atomically sync an agent's bound `(platformId, accountId)` after its underlying session switches platform/account. */
  updateAgentIdentity(agentId: string, platformId: string, accountId: string): GroupAgent {
    const normalizedAccount = accountId || 'default'
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const current = this.getAgent(agentId)
      if (!current) throw new Error('Agent 已不在群聊中。')
      if (current.platformId === platformId && current.accountId === normalizedAccount) {
        this.db.exec('COMMIT')
        return current
      }
      this.db
        .prepare('UPDATE group_agents SET platform_id = ?, account_id = ?, updated_at = ? WHERE id = ?')
        .run(platformId, normalizedAccount, Date.now(), agentId)
      this.db.exec('COMMIT')
      return this.getAgent(agentId)!
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  updateAgentLastSeen(agentId: string, seq: number): void {
    if (!Number.isSafeInteger(seq) || seq < 0) return
    this.db
      .prepare('UPDATE group_agents SET last_seen_group_seq = MAX(last_seen_group_seq, ?), updated_at = ? WHERE id = ?')
      .run(seq, Date.now(), agentId)
  }

  resetAgentLastSeen(agentId: string): void {
    this.db.prepare('UPDATE group_agents SET last_seen_group_seq = 0, updated_at = ? WHERE id = ?').run(Date.now(), agentId)
  }

  updateAgentWorktree(agentId: string, worktree: { path: string; branch: string; repoRoot: string }): GroupAgent | null {
    const current = this.getAgent(agentId)
    if (!current) return null
    this.db
      .prepare('UPDATE group_agents SET worktree_path = ?, worktree_branch = ?, worktree_repo_root = ?, updated_at = ? WHERE id = ?')
      .run(worktree.path, worktree.branch, worktree.repoRoot, Date.now(), agentId)
    return this.getAgent(agentId)
  }

  /** Removes the agent row and returns its unlinked sessionId. */
  removeAgent(agentId: string): { groupId: string; sessionId: string } | null {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const current = this.getAgent(agentId)
      if (!current) {
        this.db.exec('ROLLBACK')
        return null
      }
      const now = Date.now()
      this.db.prepare('DELETE FROM group_agents WHERE id = ?').run(agentId)
      this.db.prepare('UPDATE managed_sessions SET group_id = NULL, updated_at = ? WHERE id = ?').run(now, current.sessionId)
      const group = this.getGroup(current.groupId)
      if (group && group.defaultAgentId === agentId) {
        this.db.prepare('UPDATE agent_groups SET default_agent_id = NULL, updated_at = ? WHERE id = ?').run(now, current.groupId)
      }
      this.db.exec('COMMIT')
      return { groupId: current.groupId, sessionId: current.sessionId }
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  getLatestSeq(groupId: string): number {
    const row = this.db
      .prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM group_messages WHERE group_id = ?')
      .get(groupId) as unknown as { max_seq: number } | undefined
    return Number(row?.max_seq ?? 0)
  }

  private getLatestContextSeq(groupId: string): number {
    const row = this.db.prepare('SELECT COALESCE(MAX(context_seq), 0) AS seq FROM group_messages WHERE group_id = ?')
      .get(groupId) as { seq: number }
    return Math.max(row.seq, this.getLatestSeq(groupId))
  }

  private resolveAttachmentPath(storagePath: string): string | null {
    if (!this.attachmentsDir || !storagePath || /[\\/\u0000-\u001f]/.test(storagePath) || storagePath === '.' || storagePath === '..') {
      return null
    }
    const absolutePath = resolve(join(this.attachmentsDir, storagePath))
    return dirname(absolutePath) === this.attachmentsDir ? absolutePath : null
  }

  private storageExtension(fileName: string, mimeType: string): string {
    const sourceExt = extname(fileName).toLowerCase()
    if (/^\.[a-z0-9]{1,8}$/.test(sourceExt)) return sourceExt
    return ATTACHMENT_MIME_EXT[mimeType.toLowerCase()] ?? '.bin'
  }

  private cleanupRemovedStoragePaths(storagePaths: readonly string[]): void {
    const unique = [...new Set(storagePaths.filter(Boolean))]
    if (!unique.length) return
    if (this.onAttachmentsRemoved) {
      this.onAttachmentsRemoved(unique)
      return
    }
    if (!this.attachmentsDir) return
    for (const storagePath of unique) {
      if (this.isStoragePathReferenced(storagePath)) continue
      const absolutePath = this.resolveAttachmentPath(storagePath)
      if (!absolutePath) continue
      try {
        if (existsSync(absolutePath)) unlinkSync(absolutePath)
      } catch (error) {
        console.warn('[group-store] failed to remove orphaned attachment:', (error as Error).message)
      }
    }
  }

  isStoragePathReferenced(storagePath: string): boolean {
    const row = this.db
      .prepare('SELECT 1 AS ok FROM group_message_attachments WHERE storage_path = ? LIMIT 1')
      .get(storagePath)
    return Boolean(row)
  }

  private hydrateMessages(rows: GroupMessageRow[]): GroupMessage[] {
    if (!rows.length) return []
    const ids = rows.map(row => row.id)
    const placeholders = ids.map(() => '?').join(', ')
    const attachmentRows = this.db
      .prepare(`SELECT * FROM group_message_attachments WHERE message_id IN (${placeholders}) ORDER BY message_id ASC, ordinal ASC`)
      .all(...ids) as unknown as GroupMessageAttachmentRow[]
    const byMessage = new Map<string, GroupMessageAttachment[]>()
    for (const row of attachmentRows) {
      const list = byMessage.get(row.message_id) ?? []
      list.push(mapAttachment(row))
      byMessage.set(row.message_id, list)
    }
    return rows.map(row => {
      const message = mapMessage(row)
      const attachments = byMessage.get(row.id)
      if (attachments?.length) message.attachments = attachments
      return message
    })
  }

  getMessageBySeq(groupId: string, seq: number): GroupMessage | null {
    const row = this.db.prepare('SELECT * FROM group_messages WHERE group_id = ? AND seq = ?').get(groupId, seq) as unknown as GroupMessageRow | undefined
    return row ? this.hydrateMessages([row])[0] : null
  }

  getAttachmentRecord(attachmentId: string): StoredGroupAttachmentRecord | null {
    if (!attachmentId) return null
    const row = this.db
      .prepare('SELECT * FROM group_message_attachments WHERE id = ?')
      .get(attachmentId) as unknown as GroupMessageAttachmentRow | undefined
    if (!row) return null
    return {
      ...mapAttachment(row),
      groupId: row.group_id,
      storagePath: row.storage_path
    }
  }

  resolveExistingAttachmentFile(attachmentId: string): { meta: StoredGroupAttachmentRecord; absolutePath: string } | null {
    const meta = this.getAttachmentRecord(attachmentId)
    if (!meta || meta.sizeBytes > GROUP_MAX_FILE_BYTES) return null
    const absolutePath = this.resolveAttachmentPath(meta.storagePath)
    if (!absolutePath || !existsSync(absolutePath)) return null
    return { meta, absolutePath }
  }

  readAttachmentBytes(attachmentId: string): { meta: StoredGroupAttachmentRecord; bytes: Buffer } | null {
    const resolved = this.resolveExistingAttachmentFile(attachmentId)
    if (!resolved) return null
    try {
      const bytes = readFileSync(resolved.absolutePath)
      if (bytes.length > GROUP_MAX_FILE_BYTES) return null
      return { meta: resolved.meta, bytes }
    } catch {
      return null
    }
  }

  readAttachmentDataUrl(attachmentId: string): string | null {
    const meta = this.getAttachmentRecord(attachmentId)
    if (!meta || meta.kind !== 'image' || meta.sizeBytes > GROUP_MAX_FILE_BYTES) return null
    const absolutePath = this.resolveAttachmentPath(meta.storagePath)
    if (!absolutePath || !existsSync(absolutePath)) return null
    try {
      const bytes = readFileSync(absolutePath)
      if (bytes.length > GROUP_MAX_FILE_BYTES) return null
      return `data:${meta.mimeType};base64,${bytes.toString('base64')}`
    } catch {
      return null
    }
  }

  appendMessage(input: AppendGroupMessageInput): GroupMessage {
    const rawAttachments = input.attachments ?? []
    const decodedAttachments: Array<{
      kind: GroupMessageAttachmentKind
      mimeType: string
      fileName: string
      storagePath: string
      sha256: string
      width: number | null
      height: number | null
      bytes: Buffer
    }> = []
    if (rawAttachments.length > 0) {
      if (!this.attachmentsDir) throw new Error('群聊附件存储目录未初始化。')
      if (!validGroupFiles(rawAttachments)) throw new Error('附件格式无效或超出数量/大小限制。')
      for (const file of rawAttachments) {
        const bytes = Buffer.from(file.dataBase64, 'base64')
        if (bytes.length !== file.sizeBytes || bytes.toString('base64') !== file.dataBase64) {
          throw new Error(`附件「${file.fileName}」内容损坏，请重新添加。`)
        }
        const sha256 = createHash('sha256').update(bytes).digest('hex')
        const storagePath = `${sha256}${this.storageExtension(file.fileName, file.mimeType)}`
        decodedAttachments.push({
          kind: isGroupImageMimeType(file.mimeType) ? 'image' : 'file',
          mimeType: file.mimeType,
          fileName: file.fileName,
          storagePath,
          sha256,
          width: file.width ?? null,
          height: file.height ?? null,
          bytes
        })
      }
    }

    const newlyWrittenPaths: string[] = []
    try {
      for (const attachment of decodedAttachments) {
        const absolutePath = this.resolveAttachmentPath(attachment.storagePath)
        if (!absolutePath) throw new Error('附件存储路径无效。')
        if (!existsSync(absolutePath)) {
          writeFileSync(absolutePath, attachment.bytes, { flag: 'wx' })
          newlyWrittenPaths.push(attachment.storagePath)
        }
      }
    } catch (error) {
      this.cleanupRemovedStoragePaths(newlyWrittenPaths)
      throw error
    }

    this.db.exec('BEGIN IMMEDIATE')
    try {
      const id = input.id || randomUUID()
      const now = input.createdAt ?? Date.now()
      const seq = this.getLatestSeq(input.groupId) + 1
      const status = input.status ?? 'done'
      const contextSeq = status === 'done' && input.senderKind !== 'system' && (input.text.trim() || decodedAttachments.length > 0)
        ? this.getLatestContextSeq(input.groupId) + 1 : null
      this.db
        .prepare(
          `INSERT INTO group_messages
           (id, group_id, seq, context_seq, sender_kind, sender_agent_id, sender_name, sender_color, sender_platform_id, target_agent_ids, target_all, reply_to_seq, text, status, error, sync_count, executions_json, conversation_id, baseline_reply_id, external_reply_id, expected_prompt_hint, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          input.groupId,
          seq,
          contextSeq,
          input.senderKind,
          input.senderAgentId ?? null,
          input.senderName,
          input.senderColor ?? '',
          input.senderPlatformId ?? null,
          JSON.stringify(input.targetAgentIds ?? []),
          input.targetAll ? 1 : 0,
          input.replyToSeq ?? null,
          input.text,
          status,
          input.error ?? '',
          input.syncCount ?? 0,
          JSON.stringify(input.executions ?? []),
          input.conversationId ?? null,
          input.baselineReplyId ?? null,
          input.externalReplyId ?? null,
          input.expectedPromptHint ?? '',
          now,
          now
        )
      if (decodedAttachments.length > 0) {
        const insertAttachment = this.db.prepare(
          `INSERT INTO group_message_attachments
           (id, group_id, message_id, kind, mime_type, file_name, storage_path, sha256, width, height, size_bytes, ordinal, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        decodedAttachments.forEach((attachment, ordinal) => {
          insertAttachment.run(
            randomUUID(),
            input.groupId,
            id,
            attachment.kind,
            attachment.mimeType,
            attachment.fileName,
            attachment.storagePath,
            attachment.sha256,
            attachment.width,
            attachment.height,
            attachment.bytes.length,
            ordinal,
            now
          )
        })
      }
      this.db.prepare('UPDATE agent_groups SET updated_at = ? WHERE id = ?').run(now, input.groupId)
      this.db.exec('COMMIT')
      return this.getMessage(id)!
    } catch (error) {
      this.db.exec('ROLLBACK')
      this.cleanupRemovedStoragePaths(newlyWrittenPaths)
      throw error
    }
  }

  getMessage(id: string): GroupMessage | null {
    const row = this.db.prepare('SELECT * FROM group_messages WHERE id = ?').get(id) as unknown as GroupMessageRow | undefined
    return row ? this.hydrateMessages([row])[0] : null
  }

  updateMessage(id: string, patch: UpdateGroupMessageInput): GroupMessage | null {
    const current = this.getMessage(id)
    if (!current) return null
    const now = Date.now()
    const text = patch.text ?? current.text
    const status = patch.status ?? current.status
    const hasAttachments = Boolean(current.attachments?.length)
    const contextSeq = current.contextSeq || (status === 'done' && current.senderKind !== 'system' && (text.trim() || hasAttachments)
      ? this.getLatestContextSeq(current.groupId) + 1 : null)
    this.db
      .prepare(
        `UPDATE group_messages
            SET text = ?, status = ?, context_seq = ?, error = ?, sync_count = ?, executions_json = ?,
                conversation_id = ?, baseline_reply_id = ?, external_reply_id = ?, expected_prompt_hint = ?, updated_at = ?
          WHERE id = ?`
      )
      .run(
        text,
        status,
        contextSeq,
        patch.error ?? current.error,
        patch.syncCount ?? current.syncCount,
        JSON.stringify(patch.executions ?? current.executions),
        patch.conversationId !== undefined ? patch.conversationId : (current.conversationId ?? null),
        patch.baselineReplyId !== undefined ? patch.baselineReplyId : (current.baselineReplyId ?? null),
        patch.externalReplyId !== undefined ? patch.externalReplyId : (current.externalReplyId ?? null),
        patch.expectedPromptHint !== undefined ? patch.expectedPromptHint : (current.expectedPromptHint ?? ''),
        now,
        id
      )
    return this.getMessage(id)
  }

  hasExternalReply(groupId: string, agentId: string, conversationId: string, externalReplyId: string): boolean {
    if (!conversationId || !externalReplyId) return false
    const row = this.db
      .prepare(
        `SELECT 1 FROM group_messages
          WHERE group_id = ? AND sender_agent_id = ? AND conversation_id = ? AND external_reply_id = ?
          LIMIT 1`
      )
      .get(groupId, agentId, conversationId, externalReplyId)
    return Boolean(row)
  }

  listPendingSyncMessages(groupId: string, agentId: string, conversationId: string): GroupMessage[] {
    if (!conversationId) return []
    const rows = this.db
      .prepare(
        `SELECT * FROM group_messages
          WHERE group_id = ? AND sender_agent_id = ? AND sender_kind = 'agent'
            AND conversation_id = ? AND status != 'done' AND external_reply_id IS NULL
          ORDER BY seq DESC
          LIMIT 5`
      )
      .all(groupId, agentId, conversationId) as unknown as GroupMessageRow[]
    return this.hydrateMessages(rows)
  }

  listMessages(groupId: string, limit = 200): GroupMessage[] {
    const safeLimit = Math.max(1, Math.min(1000, Math.round(limit)))
    const rows = this.db
      .prepare(
        `SELECT * FROM (
           SELECT * FROM group_messages WHERE group_id = ? ORDER BY seq DESC LIMIT ?
         ) ORDER BY seq ASC`
      )
      .all(groupId, safeLimit) as unknown as GroupMessageRow[]
    return this.hydrateMessages(rows)
  }

  latestUnmutedAgentSpeakerId(groupId: string): string | null {
    const row = this.db
      .prepare(
        `SELECT message.sender_agent_id FROM group_messages AS message
          JOIN group_agents AS agent ON agent.id = message.sender_agent_id AND agent.group_id = message.group_id
          WHERE message.group_id = ? AND message.sender_kind = 'agent' AND message.status = 'done' AND agent.muted = 0
          ORDER BY message.context_seq DESC, message.seq DESC
          LIMIT 1`
      )
      .get(groupId) as { sender_agent_id: string } | undefined
    return row?.sender_agent_id ?? null
  }

  listUnreadMessages(groupId: string, afterSeq: number, excludeAgentId?: string): GroupMessage[] {
    const rows = excludeAgentId
      ? this.db
        .prepare(
          `SELECT * FROM group_messages
            WHERE group_id = ? AND context_seq > ? AND (sender_agent_id IS NULL OR sender_agent_id != ?)
              AND sender_kind != 'system'
              AND (sender_kind = 'user' OR status = 'done')
              AND (trim(text) != '' OR EXISTS (SELECT 1 FROM group_message_attachments a WHERE a.message_id = group_messages.id))
            ORDER BY context_seq ASC`
        )
        .all(groupId, afterSeq, excludeAgentId) as unknown as GroupMessageRow[]
      : this.db
        .prepare(
          `SELECT * FROM group_messages
            WHERE group_id = ? AND context_seq > ?
              AND sender_kind != 'system'
              AND (sender_kind = 'user' OR status = 'done')
              AND (trim(text) != '' OR EXISTS (SELECT 1 FROM group_message_attachments a WHERE a.message_id = group_messages.id))
            ORDER BY context_seq ASC`
        )
        .all(groupId, afterSeq) as unknown as GroupMessageRow[]
    return this.hydrateMessages(rows)
  }
}
