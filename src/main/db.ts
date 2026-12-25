import { DatabaseSync } from 'node:sqlite'
import { ScheduledTaskStore } from './scheduled-task-store'
import { ContextUsageStore } from './context-usage-store'
import { GroupStore } from './group-store'
import { parseAutonomousTask, parseTaskToolContext } from '../shared/autonomous-task'
import type { AutonomousTask, TaskToolContext, TaskLease } from '../shared/autonomous-task'
import { validComputerActionClaim } from '../shared/computer-actions'
import type { ComputerActionClaim } from '../shared/computer-actions'
import type { ComputerActionUpdate, ComputerActionRecord } from '../shared/computer-actions'
import { insertComputerAction, writeComputerAction } from './computer-action-storage'
import { recoverInterruptedComputerActions } from './computer-recovery'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, resolve } from 'node:path'
import { nativeImage, safeStorage } from 'electron'
import { PortableConnectionCredentials } from './portable-credentials'
import { isPortableDirectoryReference, portableDirectoryReference, resolvePortableDirectory } from './portable-paths'
import { focusDraftSessionId } from '../shared/focus-drafts'
import type { FocusDraftSnapshot } from '../shared/focus-drafts'
import { isPortableHostSetting, isPortableProxySetting, portableCredentialTargetKey, portableNacosPublicUrl, portableSshEndpointKey } from './portable-settings'
import type { PortableConnectionKind } from './portable-settings'
import type { PortableWorkspace } from './portable-workspace'
import type { PortableImportBlocker, PortableLocalConfiguration } from '../shared/portable-workspace'
import { parseReadFilesRequest } from '../shared/file-requests'
import { parseBackgroundOptions } from '../shared/background-tasks'
import type { BackgroundCommandOptions } from '../shared/background-tasks'
import { normalizeTerminalNotesDirectory, terminalNoteContentError } from './terminal-notes'
import type { TerminalNoteAccount, TerminalNoteLink } from './terminal-notes'
import type { AccountTerminalNote } from '../shared/account-terminal-notes'
import { interruptRunningCommands, recoverInterruptedExecutions } from './execution-recovery'
import type { StoredFileReadRequest, FileDeliveryStatus } from '../shared/file-requests'
import { isRecentCommandPayload, recentToolKind, terminalNotesOwnerKey } from '../shared/types'
import type { TerminalNotesOwner } from '../shared/types'
import { normalizeTerminalRole } from '../shared/mounted-terminals'
import type { MountedTerminalKind, MountedTerminalRecord } from '../shared/mounted-terminals'
import { isProjectRuleReceipt, standaloneReviewReportMarkdown } from '../shared/focus-chat'
import type { FocusTurn } from '../shared/focus-chat'
import { cleanAiStudioConversationTitle, cleanGeminiConversationTitle, validGeminiFocusProgress } from '../shared/focus-chat'
import { validReviewReport } from '../shared/focus-review'
import { selectionQuestionConversation } from '../shared/deepseek-question'
import { ACCOUNT_PLATFORMS, canRemovePlatformAccount } from '../shared/platform-accounts'
import type { AccountPlatformId, PlatformAccount } from '../shared/platform-accounts'
import type {
  Conversation,
  ConversationImageAttachmentInput,
  ExecutionRecord,
  ExecutionStatus,
  RecentCommandJson,
  ScrapedConversation,
  SshHost,
  WorkspaceProject,
  WorkspaceProjectDraft
} from '../shared/types'

function normalizeConversationTitle(url: string, title: string): string {
  if (/^https:\/\/aistudio\.google\.com\/(?:u\/\d+\/)?prompts\/[^/?#]+(?:[/?#]|$)/i.test(url)) return cleanAiStudioConversationTitle(title)
  return /^https:\/\/gemini\.google\.com\/(?:u\/\d+\/)?app\//i.test(url) ? cleanGeminiConversationTitle(title) : title
}

const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024

const MYSQL_CONNECTIONS_TABLE = `-- Saved MySQL connections for one machine -- a LIST, not a single row.
--
-- One row per machine could not describe the ordinary case of a local database next
-- to a staging one, and it made the connection form overwrite itself every time a
-- second connection was entered. Its id is the row own identity and is what the
-- dialog tabs are keyed by.
--
-- The password is never stored in the clear: secret holds base64 of Electron safeStorage
-- ciphertext (DPAPI-backed on Windows), or empty when none is set.
CREATE TABLE IF NOT EXISTS mysql_connections (
  id            TEXT NOT NULL,
  machine_scope TEXT NOT NULL,
  host_id       TEXT NOT NULL DEFAULT '',
  name          TEXT NOT NULL DEFAULT '',
  host          TEXT NOT NULL DEFAULT '',
  port          INTEGER NOT NULL DEFAULT 3306,
  username      TEXT NOT NULL DEFAULT '',
  secret        TEXT NOT NULL DEFAULT '',
  database      TEXT NOT NULL DEFAULT '',
  updated_at    INTEGER NOT NULL,
  PRIMARY KEY (id)
);

CREATE INDEX IF NOT EXISTS idx_mysql_connections_machine ON mysql_connections (machine_scope, host_id, updated_at);`

const NACOS_CONNECTIONS_TABLE = `-- Saved Nacos consoles for one machine -- a LIST, like mysql_connections.
--
-- Same reasoning: one server per machine is the exception, not the rule (dev, test,
-- and production consoles are all reachable from one desk). The id is the row own
-- identity and is what the dialog tabs are keyed by.
--
-- There is no password column. A Nacos console authenticates in its OWN page, with its
-- own login form and its own cookies, kept in the view partition. The app never sees
-- those credentials, so there is nothing here to encrypt.
CREATE TABLE IF NOT EXISTS nacos_connections (
  id            TEXT NOT NULL,
  machine_scope TEXT NOT NULL,
  host_id       TEXT NOT NULL DEFAULT '',
  name          TEXT NOT NULL DEFAULT '',
  url           TEXT NOT NULL DEFAULT '',
  namespace     TEXT NOT NULL DEFAULT '',
  updated_at    INTEGER NOT NULL,
  PRIMARY KEY (id)
);

CREATE INDEX IF NOT EXISTS idx_nacos_connections_machine ON nacos_connections (machine_scope, host_id, updated_at);`

const REDIS_CONNECTIONS_TABLE = `
CREATE TABLE IF NOT EXISTS redis_connections (
  id TEXT PRIMARY KEY,
  machine_scope TEXT NOT NULL,
  host_id TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  host TEXT NOT NULL,
  port INTEGER NOT NULL DEFAULT 6379,
  username TEXT NOT NULL DEFAULT '',
  secret TEXT NOT NULL DEFAULT '',
  database_index INTEGER NOT NULL DEFAULT 0,
  tls INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_redis_connections_machine ON redis_connections (machine_scope, host_id, updated_at);`

interface StoredRedisConnection {
  id: string
  name: string
  host: string
  port: number
  username: string
  secret: string
  database: number
  tls: boolean
  updatedAt: number
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (
  id            TEXT PRIMARY KEY,
  machine_scope TEXT NOT NULL,
  host_id       TEXT NOT NULL DEFAULT '',
  machine_label TEXT NOT NULL DEFAULT '',
  name          TEXT NOT NULL,
  path          TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  UNIQUE(machine_scope, host_id, path)
);

CREATE TABLE IF NOT EXISTS conversations (
  id         TEXT PRIMARY KEY,
  url        TEXT NOT NULL,
  title      TEXT NOT NULL DEFAULT '',
  goal       TEXT NOT NULL DEFAULT '',
  project_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_conversations_updated_at
  ON conversations (updated_at DESC);

-- Clean user/assistant transcript. Internal system prompts, terminal command output, and
-- assistant command instructions never enter this table; those stay in the automation pipeline.
CREATE TABLE IF NOT EXISTS conversation_messages (
  id                TEXT PRIMARY KEY,
  conversation_id   TEXT NOT NULL,
  role              TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
  source_message_id TEXT,
  content           TEXT NOT NULL,
  created_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_conversation_messages_conversation
  ON conversation_messages (conversation_id, created_at ASC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_conversation_messages_source
  ON conversation_messages (conversation_id, role, source_message_id)
  WHERE source_message_id IS NOT NULL;

-- Goals submitted in autonomous mode; deliberately separate from executable commands.
CREATE TABLE IF NOT EXISTS autonomous_tasks (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  platform_id TEXT NOT NULL,
  conversation_id TEXT,
  source_submission_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  payload TEXT NOT NULL,
  UNIQUE(session_id, generation),
  UNIQUE(session_id, platform_id, source_submission_id)
);
CREATE INDEX IF NOT EXISTS idx_autonomous_tasks_owner
  ON autonomous_tasks(session_id, platform_id, conversation_id, generation DESC);

-- Append-only admission journal, not an execution queue or restored authorization.
CREATE TABLE IF NOT EXISTS computer_action_claims (
  execution_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  platform_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  task_id TEXT NOT NULL REFERENCES autonomous_tasks(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL,
  machine_id TEXT NOT NULL,
  source_message_id TEXT NOT NULL,
  grant_token TEXT NOT NULL,
  received_token TEXT,
  action TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('action', 'feedback')),
  request_json TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(session_id, platform_id, conversation_id, task_id, generation, source_message_id),
  UNIQUE(session_id, platform_id, conversation_id, task_id, generation, grant_token)
);

CREATE TABLE IF NOT EXISTS computer_actions (
  execution_id TEXT PRIMARY KEY REFERENCES computer_action_claims(execution_id) ON DELETE CASCADE,
  execution_state TEXT NOT NULL CHECK(execution_state IN ('queued','dispatching','completed','failed','cancelled','unknown')),
  execution_fact TEXT NOT NULL CHECK(execution_fact IN ('not_executed','executed','unknown')),
  delivery_state TEXT NOT NULL CHECK(delivery_state IN ('pending','uploading','sending','sent','failed','unknown','cancelled')),
  result_json TEXT,
  delivery_text TEXT,
  delivery_attempts INTEGER NOT NULL DEFAULT 0,
  active_attempt_id TEXT,
  dispatched_at INTEGER,
  finished_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS computer_observations (
  execution_id TEXT NOT NULL REFERENCES computer_actions(execution_id) ON DELETE CASCADE,
  image_id TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  mime_type TEXT NOT NULL CHECK(mime_type = 'image/png'),
  delivery_state TEXT NOT NULL CHECK(delivery_state IN ('pending','uploading','sending','sent','failed','unknown','cancelled')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(execution_id, image_id)
);
-- Upgrade admission-only history conservatively; never reconstruct execution permission.
INSERT OR IGNORE INTO computer_actions (execution_id, execution_state, execution_fact, delivery_state, created_at, updated_at)
  SELECT execution_id, CASE WHEN kind = 'feedback' THEN 'failed' ELSE 'unknown' END,
    CASE WHEN kind = 'feedback' THEN 'not_executed' ELSE 'unknown' END, 'unknown', created_at, created_at FROM computer_action_claims;

CREATE TABLE IF NOT EXISTS focus_turns (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  platform_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_focus_turns_owner
  ON focus_turns(session_id, platform_id, conversation_id, created_at);

-- Background tasks of one workspace session, restored after a restart (see docs/background-tasks.md).
CREATE TABLE IF NOT EXISTS background_tasks (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  -- 1 while the task runs or a notification is still owed; such rows are never pruned.
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_background_tasks_session
  ON background_tasks(session_id, created_at);

CREATE TABLE IF NOT EXISTS message_attachments (
  id           TEXT PRIMARY KEY,
  message_id   TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK(kind IN ('image')),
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
CREATE INDEX IF NOT EXISTS idx_message_attachments_message
  ON message_attachments (message_id, ordinal ASC);
CREATE INDEX IF NOT EXISTS idx_message_attachments_sha256
  ON message_attachments (sha256);

-- One row per command the model asked for. The primary key is ChatGPT's own
-- assistant message id, which is what makes "运行过的命令不能运行了" survive a
-- restart: a message that already has a row is never executed again.
CREATE TABLE IF NOT EXISTS executions (
  message_id      TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  command         TEXT NOT NULL,
  kind            TEXT NOT NULL DEFAULT 'command',
  background      INTEGER NOT NULL DEFAULT 0,
  background_options TEXT,
  file_request    TEXT,
  task_context    TEXT,
  delivery_status TEXT,
  description     TEXT NOT NULL DEFAULT '',
  timeout_seconds INTEGER NOT NULL DEFAULT 120,
  status          TEXT NOT NULL,
  exit_code       INTEGER,
  output          TEXT NOT NULL DEFAULT '',
  terminal_id     TEXT NOT NULL DEFAULT '',
  target_label    TEXT NOT NULL DEFAULT '',
  target_transport TEXT NOT NULL DEFAULT '',
  target_cwd      TEXT NOT NULL DEFAULT '',
  created_at      INTEGER NOT NULL,
  started_at     INTEGER,
  finished_at     INTEGER
);
CREATE INDEX IF NOT EXISTS idx_executions_conversation
  ON executions (conversation_id, created_at);

-- Keep the three newest complete command JSON objects per conversation.
-- Execution history remains intact for duplicate-execution protection.
CREATE TABLE IF NOT EXISTS recent_command_json (
  conversation_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (conversation_id, message_id)
);
CREATE INDEX IF NOT EXISTS idx_recent_command_json_conversation
  ON recent_command_json (conversation_id, created_at DESC);
-- User-created sidebar projects. These never follow the terminal's current directory.
CREATE TABLE IF NOT EXISTS workspace_projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  directory TEXT NOT NULL DEFAULT '',
  terminal_notes TEXT,
  created_at INTEGER NOT NULL
);
-- App-level chats and their terminal/connection state, restored after restart.
CREATE TABLE IF NOT EXISTS managed_sessions (
  id              TEXT PRIMARY KEY,
  title           TEXT NOT NULL DEFAULT '',
  url             TEXT NOT NULL DEFAULT '',
  conversation_id TEXT,
  platform_id     TEXT NOT NULL DEFAULT 'chatgpt',
  claude_workspace TEXT,
  gemini_workspace TEXT,
  deepseek_workspace TEXT,
  chatgpt_workspace TEXT,
  aistudio_workspace TEXT,
  workspace_project_id TEXT,
  group_id        TEXT,
  paused          INTEGER NOT NULL DEFAULT 0,
  prompt_injection_enabled INTEGER NOT NULL DEFAULT 1,
  local_cwd       TEXT NOT NULL DEFAULT '',
  ssh_host_id     TEXT NOT NULL DEFAULT '',
  ssh_attached    INTEGER NOT NULL DEFAULT 0,
  ssh_reconnect   INTEGER NOT NULL DEFAULT 0,
  ssh_cwd         TEXT NOT NULL DEFAULT '',
  send_delay_seconds INTEGER NOT NULL DEFAULT 0,
  send_delay_customized INTEGER,
  primary_terminal_role TEXT NOT NULL DEFAULT '',
  archived_at     INTEGER,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_managed_sessions_created_at
  ON managed_sessions (created_at ASC);
-- References previously followed by this session help recognize host bindings from older builds.
CREATE TABLE IF NOT EXISTS portable_session_directory_history (
  session_id TEXT NOT NULL REFERENCES managed_sessions(id) ON DELETE CASCADE,
  reference TEXT NOT NULL,
  PRIMARY KEY (session_id, reference)
);
CREATE TRIGGER IF NOT EXISTS remember_portable_session_directory
  AFTER UPDATE OF local_cwd ON managed_sessions
  WHEN old.local_cwd != new.local_cwd AND old.local_cwd GLOB 'portable:*' AND new.local_cwd GLOB 'portable:*'
BEGIN
  INSERT OR IGNORE INTO portable_session_directory_history (session_id, reference) VALUES (old.id, old.local_cwd);
END;

CREATE TABLE IF NOT EXISTS session_mounted_terminals (
  session_id         TEXT NOT NULL,
  terminal_id        TEXT NOT NULL,
  role               TEXT NOT NULL DEFAULT '',
  kind               TEXT NOT NULL,
  local_cwd          TEXT NOT NULL DEFAULT '',
  ssh_host_id        TEXT NOT NULL DEFAULT '',
  ssh_attached       INTEGER NOT NULL DEFAULT 0,
  ssh_reconnect      INTEGER NOT NULL DEFAULT 0,
  ssh_cwd            TEXT NOT NULL DEFAULT '',
  web2term_binding   TEXT NOT NULL DEFAULT '',
  send_delay_seconds INTEGER NOT NULL DEFAULT 0,
  send_delay_customized INTEGER,
  sort_order         INTEGER NOT NULL DEFAULT 0,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL,
  PRIMARY KEY (session_id, terminal_id)
);
CREATE INDEX IF NOT EXISTS idx_session_mounted_terminals_session
  ON session_mounted_terminals (session_id, sort_order ASC, created_at ASC);
-- Small key/value store for app settings that must survive a restart
-- (currently just the execution mode).
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS focus_drafts (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS deleted_platform_accounts (
  platform_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  PRIMARY KEY (platform_id, account_id)
);

CREATE TABLE IF NOT EXISTS theme_background_history (
  id           TEXT PRIMARY KEY,
  palette      TEXT NOT NULL,
  sha256       TEXT NOT NULL,
  file_name    TEXT NOT NULL,
  last_used_at INTEGER NOT NULL,
  UNIQUE(palette, sha256)
);
CREATE INDEX IF NOT EXISTS idx_theme_background_history_palette
  ON theme_background_history (palette, last_used_at DESC);

-- SSH targets. The password never lands here in the clear: the secret column
-- holds base64 of Electron's safeStorage ciphertext (DPAPI-backed on Windows),
-- or an empty string when no password is stored.
--
-- 'note' retains the legacy machine-level description for explicit directory import.
CREATE TABLE IF NOT EXISTS ssh_hosts (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  host       TEXT NOT NULL,
  port       INTEGER NOT NULL,
  username   TEXT NOT NULL,
  proxy      TEXT NOT NULL DEFAULT '',
  secret     TEXT NOT NULL DEFAULT '',
  note       TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Directory conventions are shared by sessions using the same machine and exact cwd.
CREATE TABLE IF NOT EXISTS terminal_directory_notes (
  machine_scope TEXT NOT NULL CHECK(machine_scope IN ('local', 'ssh')),
  host_id       TEXT NOT NULL,
  directory_key TEXT NOT NULL,
  note          TEXT NOT NULL DEFAULT '',
  updated_at    INTEGER NOT NULL,
  PRIMARY KEY (machine_scope, host_id, directory_key)
);

CREATE TABLE IF NOT EXISTS terminal_note_account_links (
  owner_key       TEXT NOT NULL,
  backend_url     TEXT NOT NULL,
  account_id      TEXT NOT NULL,
  note_id         TEXT NOT NULL,
  revision        INTEGER NOT NULL DEFAULT 0,
  remote_revision INTEGER,
  pending_content TEXT,
  sending_content TEXT,
  PRIMARY KEY (owner_key, backend_url, account_id)
);

CREATE TABLE IF NOT EXISTS platform_accounts (
  platform_id TEXT NOT NULL,
  id          TEXT NOT NULL,
  label       TEXT NOT NULL,
  has_quota   INTEGER NOT NULL DEFAULT 1,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (platform_id, id)
);
CREATE INDEX IF NOT EXISTS idx_platform_accounts_order
  ON platform_accounts (platform_id, sort_order ASC, created_at ASC);

${MYSQL_CONNECTIONS_TABLE}
${NACOS_CONNECTIONS_TABLE}
${REDIS_CONNECTIONS_TABLE}
`

interface ConversationRow {
  id: string
  url: string
  title: string
  goal: string
  project_id: string | null
  project_machine_scope: string | null
  project_host_id: string | null
  project_machine_label: string | null
  project_name: string | null
  project_path: string | null
  updated_at: number
}

interface ConversationMessageRow {
  id: string
  conversation_id: string
  role: 'user' | 'assistant'
  source_message_id: string | null
  content: string
  created_at: number
}
interface MessageAttachmentRow {
  id: string
  message_id: string
  kind: 'image'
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

/**
 * Command replies belong to the execution pipeline, not to the clean chat transcript.
 * DeepSeek does not keep the same message identity between the streamed command event and
 * the later rendered Markdown, so matching only `executions.message_id` is not sufficient.
 * The command protocol is deliberately narrow: a JSON object with a string `command` field.
 * DeepSeek's native DSML tool-call markup (`<｜DSML｜invoke name="…">`) is the same request.
 */
const PROJECT_RULES_TYPES = new Set(['rules_list', 'rules_read', 'rules_save'])

/**
 * True only when `text` starts with a JSON object that is either completely consumed
 * (with only whitespace trailing) or genuinely truncated mid-stream.
 */
function isStandaloneJsonObjectPrefix(text: string): boolean {
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') { inString = true; continue }
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return text.slice(i + 1).trim() === ''
    }
  }
  return depth > 0
}

function isStandaloneProjectRulesReply(content: string): boolean {
  let body = String(content || '').trim().replace(/^JSON[ \t]*(?:\r?\n)+/i, '')
  const opening = /^(`{3,}|~{3,})(?:json)?(?:[ \t]*\r?\n|[ \t]+(?=\{))/i.exec(body)
  if (opening) {
    body = body.slice(opening[0].length)
    const closing = opening[0].endsWith('\n')
      ? new RegExp('(?:^|\\r?\\n)' + opening[1] + '[ \\t]*(?:\\r?\\n|$)').exec(body)
      : new RegExp(opening[1] + '[ \\t]*$').exec(body)
    if (closing) {
      if (body.slice(closing.index + closing[0].length).trim()) return false
      body = body.slice(0, closing.index)
    }
  }
  body = body.trim()
  if (!body.startsWith('{')) return false
  try {
    const parsed = JSON.parse(body) as { type?: unknown } | null
    return Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed) &&
      typeof parsed.type === 'string' && PROJECT_RULES_TYPES.has(parsed.type))
  } catch {
    if (!isStandaloneJsonObjectPrefix(body)) return false
    if (/^\{\s*"type"\s*:\s*"rules_(?:list|read|save)"(?:\s*[,}]|\s*$)/.test(body)) return true
    return /"type"\s*:\s*"rules_(?:list|read|save)"/.test(body) && /"turn"\s*:\s*"W2T_RULES_[a-f0-9]{32}"/.test(body)
  }
}

function isAssistantCommandReply(content: string): boolean {
  if (isStandaloneProjectRulesReply(content)) return true
  return /\{\s*["']command["']\s*:\s*["']/s.test(String(content || '')) || /"type"\s*:\s*"(?:read_files|scheduled_task|send_email|read_tool_prompt|read_project_notes)"/.test(content) ||
    /<\s*[\s|｜]*DSML[\s|｜]*(?:invoke\s+name\s*=|\w*calls\s*>\s*<\s*[\s|｜]*DSML[\s|｜]*parameter\s+name\s*=)/.test(content)
}

interface ExecutionRow {
  message_id: string
  conversation_id: string
  command: string
  background: number
  background_options: string | null
  kind: string
  file_request: string | null
  task_context?: string | null
  delivery_status: string | null
  description: string
  timeout_seconds: number
  status: string
  exit_code: number | null
  output: string
  output_deferred?: number
  terminal_id?: string
  target_label?: string
  target_transport?: string
  target_cwd?: string
  created_at: number
  started_at: number | null
  finished_at: number | null
}
export interface ManagedSessionRecord {
  id: string
  projectId?: string | null
  groupId?: string | null
  title: string
  url: string
  conversationId: string | null
  /** Which chat site this session drives. See `ManagedSessionSummary.platformId`. */
  platformId: string
  claudeWorkspace?: string
  geminiWorkspace?: string
  deepseekWorkspace?: string
  chatgptWorkspace?: string
  aistudioWorkspace?: string
  paused: boolean
  promptInjectionEnabled: boolean
  localCwd: string
  sshHostId: string
  sshAttached: boolean
  sshReconnect: boolean
  sshCwd: string
  sendDelaySeconds: number
  /** Undefined for legacy sessions whose saved wait predates this distinction. */
  sendDelayCustomized?: boolean
  /** Optional user-written role for primary terminal `t1`, explicitly visible to the AI. */
  primaryTerminalRole?: string
  archivedAt?: number | null
  createdAt: number
  updatedAt: number
}

interface ManagedSessionRow {
  id: string
  title: string
  url: string
  conversation_id: string | null
  platform_id: string
  claude_workspace: string | null
  gemini_workspace: string | null
  deepseek_workspace: string | null
  chatgpt_workspace: string | null
  aistudio_workspace: string | null
  workspace_project_id: string | null
  group_id: string | null
  paused: number
  prompt_injection_enabled: number
  local_cwd: string
  ssh_host_id: string
  ssh_attached: number
  ssh_reconnect: number
  ssh_cwd: string
  send_delay_seconds: number
  send_delay_customized: number | null
  primary_terminal_role: string
  archived_at: number | null
  created_at: number
  updated_at: number
}

const MANAGED_SESSION_COLUMNS = 'id, title, url, conversation_id, platform_id, claude_workspace, gemini_workspace, deepseek_workspace, chatgpt_workspace, aistudio_workspace, workspace_project_id, group_id, paused, prompt_injection_enabled, local_cwd, ssh_host_id, ssh_attached, ssh_reconnect, ssh_cwd, send_delay_seconds, send_delay_customized, primary_terminal_role, archived_at, created_at, updated_at'

function mapManagedSessionRow(row: ManagedSessionRow): ManagedSessionRecord {
  return {
    id: row.id,
    title: row.title,
    url: row.url,
    conversationId: row.conversation_id,
    platformId: row.platform_id,
    claudeWorkspace: row.claude_workspace ?? undefined,
    geminiWorkspace: row.gemini_workspace ?? undefined,
    deepseekWorkspace: row.deepseek_workspace ?? undefined,
    chatgptWorkspace: row.chatgpt_workspace ?? undefined,
    aistudioWorkspace: row.aistudio_workspace ?? undefined,
    projectId: row.workspace_project_id,
    groupId: row.group_id ?? null,
    paused: row.paused !== 0,
    promptInjectionEnabled: row.prompt_injection_enabled !== 0,
    localCwd: row.local_cwd,
    sshHostId: row.ssh_host_id,
    sshAttached: row.ssh_attached !== 0,
    sshReconnect: row.ssh_reconnect !== 0,
    sshCwd: row.ssh_cwd,
    sendDelaySeconds: row.send_delay_seconds,
    sendDelayCustomized: row.send_delay_customized === null ? undefined : row.send_delay_customized !== 0,
    primaryTerminalRole: row.primary_terminal_role ?? '',
    archivedAt: row.archived_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

function parseJsonValue(raw: string | null | undefined): unknown {
  if (!raw) return null
  try { return JSON.parse(raw) } catch { return null }
}

function collectWorkspaceConversationIds(
  row: Pick<ManagedSessionRow, 'conversation_id' | 'claude_workspace' | 'gemini_workspace' | 'deepseek_workspace' | 'chatgpt_workspace' | 'aistudio_workspace'>,
  out: Set<string>
): void {
  if (row.conversation_id) out.add(row.conversation_id)
  const workspaces: ReadonlyArray<[string, string | null]> = [
    ['claude', row.claude_workspace],
    ['gemini', row.gemini_workspace],
    ['deepseek', row.deepseek_workspace],
    ['chatgpt', row.chatgpt_workspace],
    ['aistudio', row.aistudio_workspace]
  ]
  for (const [platformId, raw] of workspaces) {
    const parsed = parseJsonValue(raw) as { locations?: Record<string, unknown> } | null
    if (!parsed?.locations || typeof parsed.locations !== 'object') continue
    for (const url of Object.values(parsed.locations)) {
      if (typeof url !== 'string') continue
      const match = selectionQuestionConversation(platformId, url)
      if (match?.id) out.add(match.id)
    }
  }
}

/** Map a raw SQLite row onto the shared shape. */
function toExecutionRecord(row: ExecutionRow): ExecutionRecord {
  let taskContext: TaskToolContext | null = null
  try { taskContext = row.task_context ? parseTaskToolContext(JSON.parse(row.task_context)) : null } catch { /* Corrupt provenance blocks task-associated execution. */ }
  if (taskContext && (taskContext.conversationId !== row.conversation_id || taskContext.tool !== (row.kind === 'read_files' ? 'read_files' : 'command'))) taskContext = null
  let backgroundOptions: BackgroundCommandOptions | undefined
  try { backgroundOptions = row.background_options ? parseBackgroundOptions(JSON.parse(row.background_options)) ?? undefined : undefined } catch { /* Invalid metadata never becomes a readiness check. */ }
  let fileRequest: StoredFileReadRequest | null = null
  try {
    const raw = row.file_request ? JSON.parse(row.file_request) : null
    const parsed = parseReadFilesRequest(raw)
    if (parsed && raw.context && (raw.context.scope === 'local' || raw.context.scope === 'ssh') && typeof raw.context.cwd === 'string' && typeof raw.context.hostId === 'string') {
      fileRequest = { ...parsed, context: raw.context }
    }
  } catch { /* A malformed stored request must never become a shell command. */ }
  return {
    messageId: row.message_id,
    conversationId: row.conversation_id,
    command: row.command,
    background: row.background === 1,
    ...(backgroundOptions ? { backgroundOptions } : {}),
    kind: row.kind === 'read_files' || row.kind === 'command' ? row.kind : 'invalid',
    fileRequest,
    deliveryStatus: row.delivery_status as FileDeliveryStatus | null,
    description: row.description,
    timeoutSeconds: row.timeout_seconds,
    status: row.status as ExecutionStatus,
    exitCode: row.exit_code,
    output: row.output,
    ...(row.output_deferred ? { outputDeferred: true } : {}),
    ...(row.terminal_id ? { terminalId: row.terminal_id } : {}),
    ...(row.target_label ? { targetLabel: row.target_label } : {}),
    ...(row.target_transport === 'local' || row.target_transport === 'ssh' || row.target_transport === 'web2term' ? { targetTransport: row.target_transport } : {}),
    ...(row.target_cwd ? { targetCwd: row.target_cwd } : {}),
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    ...(row.task_context !== undefined && row.task_context !== null ? { taskContext } : {})
  }
}

/**
 * SQLite-backed store for ChatGPT conversations.
 *
 * Uses Node's built-in `node:sqlite` (available in Electron's main process),
 * so the project needs no native module and no Electron ABI rebuild.
 */
export class ConversationStore {
  private readonly db: DatabaseSync
  private executionsRevision = 0
  private executionsBaseline = 0
  private readonly executionRevisions = new Map<string, number>()
  readonly contextUsage: ContextUsageStore
  readonly scheduledTasks: ScheduledTaskStore
  readonly groups: GroupStore
  private readonly attachmentsDir: string
  private readonly portableCredentials?: PortableConnectionCredentials

  constructor(filePath: string, private readonly portable?: Pick<PortableWorkspace, 'root' | 'hostDatabase'>, migrationOnly = false) {
    // userData exists once Electron is ready, but be defensive on first run.
    mkdirSync(dirname(filePath), { recursive: true })
    this.attachmentsDir = join(dirname(filePath), 'attachments')
    mkdirSync(this.attachmentsDir, { recursive: true })
    this.db = new DatabaseSync(filePath)
    try {
      this.db.function('focus_draft_session_id', { deterministic: true }, focusDraftSessionId)
      if (portable) {
        this.db.prepare('ATTACH DATABASE ? AS host').run(portable.hostDatabase)
        this.db.exec('CREATE TABLE IF NOT EXISTS host.settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
      }
      this.db.exec('PRAGMA journal_mode = WAL;')
      this.db.exec(SCHEMA)
      this.contextUsage = new ContextUsageStore(this.db)
      this.scheduledTasks = new ScheduledTaskStore(this.db)
      this.migrate()
      this.groups = new GroupStore(this.db, {
        attachmentsDir: this.attachmentsDir,
        onAttachmentsRemoved: (paths) => this.removeOrphanedAttachmentFiles(paths)
      })
      if (migrationOnly) return
      if (portable) {
        this.portableCredentials = new PortableConnectionCredentials(this.db)
        this.portableCredentials.initialize()
      }
      const computerInterrupted = recoverInterruptedComputerActions(this.db)
      if (computerInterrupted > 0) console.info(`[db] recovered ${computerInterrupted} interrupted computer action(s) from the previous run`)
      const interrupted = recoverInterruptedExecutions(this.db)
      if (interrupted > 0) console.info(`[db] recovered ${interrupted} interrupted execution(s) from the previous run`)
      this.removeDuplicateMessageAttachments()
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  /**
   * Add columns that were introduced after a database was first created.
   *
   * `CREATE TABLE IF NOT EXISTS` does nothing at all to an existing table, so a
   * column added to SCHEMA reaches new databases only. Without this, an upgraded
   * install would be missing it and every query touching it would throw.
   */
  private migrate(): void {
    const themeBackgroundColumns = this.db.prepare('PRAGMA table_info(theme_background_history)').all()
    if (themeBackgroundColumns.some(column => column.name === 'data_url')) {
      this.db.exec('ALTER TABLE theme_background_history RENAME COLUMN data_url TO file_name')
    }
    const sshColumns = this.db.prepare('PRAGMA table_info(ssh_hosts)').all() as unknown as Array<{
      name: string
    }>
    if (!sshColumns.some((column) => column.name === 'note')) {
      this.db.exec("ALTER TABLE ssh_hosts ADD COLUMN note TEXT NOT NULL DEFAULT ''")
    }
    /*
     * mysql_connections gained an `id` column, so the table is a LIST now rather than one
     * row per machine. CREATE TABLE IF NOT EXISTS leaves the old shape alone, and a primary
     * key cannot be altered in place, so the legacy rows are carried into the new table and
     * the old one is dropped. Those rows were one-connection-per-machine, which maps onto
     * exactly one row each; the connection gets an empty name and is labelled by its host.
     */
    const mysqlColumns = this.db
      .prepare('PRAGMA table_info(mysql_connections)')
      .all() as unknown as Array<{ name: string }>
    if (!mysqlColumns.some((column) => column.name === 'id')) {
      this.db.exec('ALTER TABLE mysql_connections RENAME TO mysql_connections_legacy')
      this.db.exec(MYSQL_CONNECTIONS_TABLE)
      const legacyRows = this.db
        .prepare('SELECT machine_scope, host_id, host, port, username, secret, database, updated_at FROM mysql_connections_legacy')
        .all() as unknown as Array<{
        machine_scope: string
        host_id: string
        host: string
        port: number
        username: string
        secret: string
        database: string
        updated_at: number
      }>
      const insertLegacy = this.db.prepare(
        'INSERT INTO mysql_connections (id, machine_scope, host_id, name, host, port, username, secret, database, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      for (const row of legacyRows) {
        insertLegacy.run(randomUUID(), row.machine_scope, row.host_id, '', row.host, row.port, row.username, row.secret, row.database, row.updated_at)
      }
      this.db.exec('DROP TABLE mysql_connections_legacy')
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_mysql_connections_machine ON mysql_connections (machine_scope, host_id, updated_at)')
    }
    const workspaceProjectColumns = this.db.prepare('PRAGMA table_info(workspace_projects)').all() as unknown as Array<{ name: string }>
    if (!workspaceProjectColumns.some(column => column.name === 'terminal_notes')) {
      this.db.exec('ALTER TABLE workspace_projects ADD COLUMN terminal_notes TEXT')
    }
    const linkColumns = this.db.prepare('PRAGMA table_info(terminal_note_account_links)').all()
    if (!linkColumns.some(column => column.name === 'remote_revision')) {
      this.db.exec(`ALTER TABLE terminal_note_account_links ADD COLUMN remote_revision INTEGER;
        UPDATE terminal_note_account_links SET remote_revision = revision WHERE pending_content IS NULL;`)
    }
    if (!linkColumns.some(column => column.name === 'sending_content')) {
      this.db.exec('ALTER TABLE terminal_note_account_links ADD COLUMN sending_content TEXT')
    }
    const managedSessionColumns = this.db
      .prepare('PRAGMA table_info(managed_sessions)')
      .all() as unknown as Array<{ name: string }>
    const managedSessionMigrations: Array<[string, string]> = [
      ['workspace_project_id', 'TEXT'],
      ['group_id', 'TEXT'],
      ['paused', 'INTEGER NOT NULL DEFAULT 0'],
      ['prompt_injection_enabled', 'INTEGER NOT NULL DEFAULT 1'],
      ['local_cwd', "TEXT NOT NULL DEFAULT ''"],
      ['ssh_host_id', "TEXT NOT NULL DEFAULT ''"],
      ['ssh_attached', 'INTEGER NOT NULL DEFAULT 0'],
      ['ssh_reconnect', 'INTEGER NOT NULL DEFAULT 0'],
      ['ssh_cwd', "TEXT NOT NULL DEFAULT ''"],
      ['send_delay_seconds', 'INTEGER NOT NULL DEFAULT 0'],
      ['send_delay_customized', 'INTEGER'],
      ['primary_terminal_role', "TEXT NOT NULL DEFAULT ''"],
      ['claude_workspace', 'TEXT'],
      ['gemini_workspace', 'TEXT'],
      ['deepseek_workspace', 'TEXT'],
      ['chatgpt_workspace', 'TEXT'],
      ['aistudio_workspace', 'TEXT'],
      ['archived_at', 'INTEGER']
    ]
    for (const [name, definition] of managedSessionMigrations) {
      if (!managedSessionColumns.some((column) => column.name === name)) {
        this.db.exec(`ALTER TABLE managed_sessions ADD COLUMN ${name} ${definition}`)
      }
    }
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_managed_sessions_archived_at ON managed_sessions (archived_at DESC)')
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_managed_sessions_group_id ON managed_sessions (group_id)')

    const mountedTerminalColumns = this.db
      .prepare('PRAGMA table_info(session_mounted_terminals)')
      .all() as unknown as Array<{ name: string }>
    if (!mountedTerminalColumns.some((column) => column.name === 'send_delay_customized')) {
      this.db.exec('ALTER TABLE session_mounted_terminals ADD COLUMN send_delay_customized INTEGER')
    }

    const executionColumns = this.db
      .prepare('PRAGMA table_info(executions)')
      .all() as unknown as Array<{ name: string }>
    if (!executionColumns.some((column) => column.name === 'started_at')) {
      this.db.exec('ALTER TABLE executions ADD COLUMN started_at INTEGER')
    }
    if (!executionColumns.some((column) => column.name === 'timeout_seconds')) {
      this.db.exec('ALTER TABLE executions ADD COLUMN timeout_seconds INTEGER NOT NULL DEFAULT 120')
    }
    for (const [name, definition] of [['kind', "TEXT NOT NULL DEFAULT 'command'"], ['file_request', 'TEXT'], ['delivery_status', 'TEXT'], ['background', 'INTEGER NOT NULL DEFAULT 0'], ['background_options', 'TEXT'], ['task_context', 'TEXT'], ['terminal_id', "TEXT NOT NULL DEFAULT ''"], ['target_label', "TEXT NOT NULL DEFAULT ''"], ['target_transport', "TEXT NOT NULL DEFAULT ''"], ['target_cwd', "TEXT NOT NULL DEFAULT ''"]]) {
      if (!executionColumns.some((column) => column.name === name)) this.db.exec(`ALTER TABLE executions ADD COLUMN ${name} ${definition}`)
    }
    const conversationColumns = this.db
      .prepare('PRAGMA table_info(conversations)')
      .all() as unknown as Array<{ name: string }>
    if (!conversationColumns.some((column) => column.name === 'project_id')) {
      this.db.exec('ALTER TABLE conversations ADD COLUMN project_id TEXT')
    }
    if (!conversationColumns.some((column) => column.name === 'goal')) {
      this.db.exec("ALTER TABLE conversations ADD COLUMN goal TEXT NOT NULL DEFAULT ''")
    }
    /*
     * `managed_sessions.platform_id` — which chat site a session drives.
     *
     * Existing rows were all ChatGPT, so the default is not just a placeholder: it is the
     * correct value for every row written before this column existed.
     */
    const managedColumns = this.db
      .prepare('PRAGMA table_info(managed_sessions)')
      .all() as unknown as Array<{ name: string }>
    if (!managedColumns.some((column) => column.name === 'platform_id')) {
      this.db.exec("ALTER TABLE managed_sessions ADD COLUMN platform_id TEXT NOT NULL DEFAULT 'chatgpt'")
    }
    this.db.exec(
      'CREATE INDEX IF NOT EXISTS idx_conversations_project ON conversations (project_id, updated_at DESC)'
    )
    // Older builds briefly stored assistant command JSON as chat. Remove both rows whose
    // source id matches an execution and DeepSeek rows whose streamed/rendered ids differ.
    this.db.exec(
      "DELETE FROM conversation_messages WHERE role = 'assistant' AND source_message_id IN (SELECT message_id FROM executions)"
    )
    const commandRows = this.db
      .prepare("SELECT id, content FROM conversation_messages WHERE role = 'assistant'")
      .all() as unknown as Array<{ id: string; content: string }>
    const removeCommandReply = this.db.prepare('DELETE FROM conversation_messages WHERE id = ?')
    let removedCommandReplies = 0
    for (const row of commandRows) {
      if (!isAssistantCommandReply(row.content)) continue
      removeCommandReply.run(row.id)
      removedCommandReplies += 1
    }
    if (removedCommandReplies > 0) {
      console.info(`[db] removed ${removedCommandReplies} assistant command reply record(s)`)
    }
    this.migratePlatformAccounts()
    this.db.exec(`DELETE FROM focus_drafts WHERE NOT EXISTS
      (SELECT 1 FROM managed_sessions WHERE id = focus_draft_session_id(focus_drafts.key))`)
  }

  private migratePlatformAccounts(): void {
    const platforms: ReadonlyArray<{ id: AccountPlatformId; key: string }> = [
      { id: 'claude', key: 'claudeAccounts' },
      { id: 'gemini', key: 'geminiAccounts' },
      { id: 'deepseek', key: 'deepseekAccounts' },
      { id: 'chatgpt', key: 'chatgptAccounts' },
      { id: 'aistudio', key: 'aistudioAccounts' }
    ]
    const now = Date.now()
    const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
    const ensureDefault = this.db.prepare(
      `INSERT OR IGNORE INTO platform_accounts (platform_id, id, label, has_quota, sort_order, created_at, updated_at)
       VALUES (?, 'default', '默认账号', 1, 0, ?, ?)`
    )
    const migrated = this.getSetting('platformAccountsMigrated') === '1'
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (!migrated) {
        for (const platform of platforms) ensureDefault.run(platform.id, now, now)
        const insert = this.db.prepare(
          `INSERT OR IGNORE INTO platform_accounts (platform_id, id, label, has_quota, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        for (const platform of platforms) {
          let order = 1
          try {
            const raw = this.getSetting(platform.key)
            const saved: unknown = raw ? JSON.parse(raw) : []
            if (Array.isArray(saved)) {
              for (const item of saved) {
                const record = item as { id?: unknown; label?: unknown; hasQuota?: unknown }
                if (typeof record?.id === 'string' && uuidPattern.test(record.id) &&
                    typeof record.label === 'string' && record.label.trim() && record.label.length <= 40) {
                  insert.run(platform.id, record.id, record.label, record.hasQuota === false ? 0 : 1, order++, now, now)
                }
              }
            }
          } catch { /* Ignore malformed legacy account entries; default remains available. */ }
        }
        this.setSetting('platformAccountsMigrated', '1')
      } else {
        for (const platform of platforms) this.ensurePlatformAccountSeeded(platform.id)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * Return a stable identity for the decoded image pixels. Raw PNG/JPEG bytes can
   * differ after the browser's canvas fallback while displaying the same picture.
   */
  private attachmentContentHash(bytes: Buffer, rawHash = createHash('sha256').update(bytes).digest('hex')): string {
    try {
      const image = nativeImage.createFromBuffer(bytes)
      if (!image.isEmpty()) return createHash('sha256').update(image.toPNG()).digest('hex')
    } catch (_) {
      /* malformed or unsupported image: retain the raw-byte identity */
    }
    return rawHash
  }

  private removeOrphanedAttachmentFiles(storagePaths: Iterable<string>): void {
    const unique = [...new Set(storagePaths)].filter(Boolean)
    if (!unique.length) return
    const checkMessage = this.db.prepare('SELECT 1 AS ok FROM message_attachments WHERE storage_path = ? LIMIT 1')
    const root = resolve(this.attachmentsDir)
    for (const storagePath of unique) {
      if (/[\\/\u0000-\u001f]/.test(storagePath) || storagePath === '.' || storagePath === '..') continue
      if (checkMessage.get(storagePath) || this.groups.isStoragePathReferenced(storagePath)) continue
      const absolutePath = resolve(join(root, storagePath))
      if (dirname(absolutePath) !== root) continue
      try {
        if (existsSync(absolutePath)) unlinkSync(absolutePath)
      } catch (error) {
        console.warn('[db] failed to remove orphaned attachment:', (error as Error).message)
      }
    }
  }

  /** Remove duplicate decoded images left by older capture builds. */
  private removeDuplicateMessageAttachments(): void {
    const rows = this.db
      .prepare(
        `SELECT id, message_id, storage_path, sha256
           FROM message_attachments
          ORDER BY message_id ASC, ordinal ASC, rowid ASC`
      )
      .all() as unknown as Array<{ id: string; message_id: string; storage_path: string; sha256: string }>
    if (rows.length < 2) return

    const seen = new Set<string>()
    const duplicates: Array<{ id: string; storagePath: string }> = []
    for (const row of rows) {
      const absolutePath = join(this.attachmentsDir, row.storage_path)
      let contentHash = row.sha256
      try {
        if (existsSync(absolutePath)) contentHash = this.attachmentContentHash(readFileSync(absolutePath), row.sha256)
      } catch (_) {
        /* leave an unreadable attachment identifiable by its stored raw hash */
      }
      const key = `${row.message_id}:${contentHash}`
      if (seen.has(key)) duplicates.push({ id: row.id, storagePath: row.storage_path })
      else seen.add(key)
    }
    if (duplicates.length === 0) return

    const remove = this.db.prepare('DELETE FROM message_attachments WHERE id = ?')
    for (const duplicate of duplicates) remove.run(duplicate.id)
    this.removeOrphanedAttachmentFiles(duplicates.map(duplicate => duplicate.storagePath))
    console.info(`[db] removed ${duplicates.length} duplicate image attachment(s)`)
  }

  /**
   * Insert a conversation, or refresh it if already known.
   *
   * A blank title never overwrites a known one: navigation events fire before
   * the page has a real title, and the sidebar occasionally renders an empty
   * label for a moment.
   */
  private ensureProject(
    project: {
      machineScope: 'local' | 'ssh'
      hostId: string
      machineLabel: string
      name: string
      path: string
    },
    now: number
  ): string {
    const existing = this.db
      .prepare('SELECT id FROM projects WHERE machine_scope = ? AND host_id = ? AND path = ?')
      .get(project.machineScope, project.hostId, project.path) as { id: string } | undefined

    if (existing) {
      this.db
        .prepare('UPDATE projects SET machine_label = ?, name = ?, updated_at = ? WHERE id = ?')
        .run(project.machineLabel, project.name, now, existing.id)
      return existing.id
    }

    const id = randomUUID()
    this.db
      .prepare(
        'INSERT INTO projects (id, machine_scope, host_id, machine_label, name, path, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(id, project.machineScope, project.hostId, project.machineLabel, project.name, project.path, now, now)
    return id
  }

  upsert(
    conversation: ScrapedConversation,
    project?: {
      machineScope: 'local' | 'ssh'
      hostId: string
      machineLabel: string
      name: string
      path: string
    } | null,
    now = Date.now()
  ): boolean {
    const incomingTitle = normalizeConversationTitle(conversation.url, conversation.title)
    const existing = this.db
      .prepare('SELECT title, project_id FROM conversations WHERE id = ?')
      .get(conversation.id) as { title: string; project_id: string | null } | undefined

    if (!existing) {
      const projectId = project ? this.ensureProject(project, now) : null
      this.db
        .prepare(
          'INSERT INTO conversations (id, url, title, project_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run(conversation.id, conversation.url, incomingTitle, projectId, now, now)
      return true
    }

    const title = incomingTitle.trim() === '' ? normalizeConversationTitle(conversation.url, existing.title) : incomingTitle
    const projectId = existing.project_id ?? (project ? this.ensureProject(project, now) : null)
    this.db
      .prepare('UPDATE conversations SET url = ?, title = ?, project_id = ?, updated_at = ? WHERE id = ?')
      .run(conversation.url, title, projectId, now, conversation.id)
    return true
  }

  /**
   * Record what the user asked for in this conversation.
   *
   * A blank goal never overwrites a known one, for the same reason a blank title does
   * not: the capture happens on send, and a miss must not erase what is already known.
   * It does NOT touch `updated_at` — that orders the sidebar, and the goal arrives from
   * a send rather than from activity in the page.
   */
  setGoal(conversationId: string, goal: string): boolean {
    const text = goal.trim()
    if (text === '') return false
    const result = this.db
      .prepare('UPDATE conversations SET goal = ? WHERE id = ?')
      .run(text, conversationId)
    return result.changes > 0
  }

  /** Merge a batch scraped from the sidebar. Returns how many were new. */
  upsertMany(conversations: ScrapedConversation[]): number {
    let inserted = 0
    for (const conversation of conversations) {
      const existed = this.db
        .prepare('SELECT 1 AS ok FROM conversations WHERE id = ?')
        .get(conversation.id)
      if (!existed) inserted += 1
      this.upsert(conversation)
    }
    return inserted
  }

  list(machineScope?: 'local' | 'ssh', hostId?: string): Conversation[] {
    const rows = this.db
      .prepare(
        `SELECT c.id, c.url, c.title, c.goal, c.project_id, c.updated_at,
                p.machine_scope AS project_machine_scope,
                p.host_id AS project_host_id,
                p.machine_label AS project_machine_label,
                p.name AS project_name,
                p.path AS project_path
           FROM conversations c
           LEFT JOIN projects p ON p.id = c.project_id
          WHERE (? IS NULL OR (p.machine_scope = ? AND (? IS NULL OR p.host_id = ?))
            OR (? = 1 AND c.project_id IS NULL))
          ORDER BY c.updated_at DESC`
      )
      .all(machineScope ?? null, machineScope ?? null, this.portable ? hostId ?? null : hostId ?? '', hostId ?? '',
        Number(!!this.portable && machineScope === 'local' && hostId === undefined)) as unknown as ConversationRow[]

    return rows.map((row) => ({
      id: row.id,
      url: row.url,
      title: normalizeConversationTitle(row.url, row.title),
      goal: row.goal ?? '',
      project:
        row.project_id && row.project_machine_scope && row.project_name && row.project_path
          ? {
              id: row.project_id,
              machineScope: row.project_machine_scope as 'local' | 'ssh',
              hostId: row.project_host_id ?? '',
              machineLabel: row.project_machine_label ?? '',
              name: row.project_name,
              path: row.project_path
            }
          : null,
      updatedAt: row.updated_at
    }))
  }

  moveToProject(
    conversationId: string,
    projectId: string,
    machineScope: 'local' | 'ssh',
    hostId: string,
    now = Date.now()
  ): boolean {
    const result = this.db
      .prepare(
        `UPDATE conversations
            SET project_id = ?, updated_at = ?
          WHERE id = ?
            AND EXISTS (
              SELECT 1 FROM projects source
               WHERE source.id = conversations.project_id
                 AND source.machine_scope = ?
                 AND source.host_id = ?
            )
            AND EXISTS (
              SELECT 1 FROM projects target
               WHERE target.id = ?
                 AND target.machine_scope = ?
                 AND target.host_id = ?
            )`
      )
      .run(projectId, now, conversationId, machineScope, hostId, projectId, machineScope, hostId)
    return Number(result.changes) > 0
  }
  remove(id: string): void {
    const paths = this.db
      .prepare(
        `SELECT DISTINCT storage_path
           FROM message_attachments
          WHERE message_id IN (
            SELECT id FROM conversation_messages WHERE conversation_id = ?
          )`
      )
      .all(id) as unknown as Array<{ storage_path: string }>

    this.db
      .prepare(
        `DELETE FROM message_attachments
          WHERE message_id IN (
            SELECT id FROM conversation_messages WHERE conversation_id = ?
          )`
      )
      .run(id)
    this.db.prepare('DELETE FROM conversation_messages WHERE conversation_id = ?').run(id)
    this.db.prepare('DELETE FROM focus_turns WHERE conversation_id = ?').run(id)
    this.db.prepare('DELETE FROM context_usage WHERE conversation_id = ?').run(id)
    this.db.prepare('DELETE FROM conversations WHERE id = ?').run(id)
    this.touchExecutions(id)
    this.contextUsage.invalidate(id)

    this.removeOrphanedAttachmentFiles(paths.map(row => row.storage_path))
  }

  /**
   * Drop rows whose id is not a real conversation id.
   *
   * Guards against rows written before the id-shape check existed, and against
   * placeholder routes like `/c/WEB`. Returns how many rows were removed.
   */
  purgeInvalidIds(isValid: (id: string) => boolean): number {
    const rows = this.db.prepare('SELECT id FROM conversations').all() as unknown as { id: string }[]
    const invalid = rows.filter((row) => !isValid(row.id))
    if (invalid.length === 0) return 0

    for (const row of invalid) this.remove(row.id)
    return invalid.length
  }

  count(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM conversations').get() as { n: number }
    return row.n
  }

  /* ---------------- executions ---------------- */

  /** Persist shutdown synchronously, before shell callbacks or the database are gone. */
  interruptRunningCommands(messageIds: Iterable<string>): void {
    interruptRunningCommands(this.db, messageIds)
    this.touchExecutions()
  }

  /**
   * Record a command the model asked for.
   *
   * Returns false when this message id is already known — that is the guard
   * behind "运行过的命令不能运行了", and it is durable across restarts.
   */
  createExecution(record: {
    messageId: string
    conversationId: string
    command: string
    kind?: 'command' | 'read_files'
    background?: boolean
    backgroundOptions?: BackgroundCommandOptions
    fileRequest?: StoredFileReadRequest
    taskContext?: TaskToolContext | null
    description: string
    timeoutSeconds: number
    status: ExecutionStatus
    createdAt: number
    terminalId?: string
    targetLabel?: string
    targetTransport?: MountedTerminalKind
    targetCwd?: string
  }): boolean {
    const discriminator = record as unknown as { kind?: unknown; type?: unknown }
    const effectiveKind = record.kind ?? (record.fileRequest ? 'read_files' : 'command')
    if (effectiveKind !== 'command' && effectiveKind !== 'read_files') throw new Error('invalid-execution-kind')
    if (record.fileRequest && effectiveKind !== 'read_files') throw new Error('invalid-execution-kind')
    if (discriminator.type !== undefined && (discriminator.type !== 'read_files' || !record.fileRequest)) throw new Error('invalid-execution-kind')
    if (record.taskContext && (!parseTaskToolContext(record.taskContext) || record.taskContext.conversationId !== record.conversationId || record.taskContext.tool !== effectiveKind)) throw new Error('Invalid task execution context')
    const existing = this.db
      .prepare('SELECT 1 AS ok FROM executions WHERE message_id = ?')
      .get(record.messageId)
    if (existing) return false

    this.db
      .prepare(
        `INSERT INTO executions
           (message_id, conversation_id, command, description, timeout_seconds, status, output, created_at, kind, file_request, delivery_status, background, background_options, task_context, terminal_id, target_label, target_transport, target_cwd)
         VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        record.messageId,
        record.conversationId,
        record.command,
        record.description,
        record.timeoutSeconds,
        record.status,
        record.createdAt,
        effectiveKind,
        record.fileRequest ? JSON.stringify(record.fileRequest) : null,
        record.fileRequest ? 'pending' : (effectiveKind === 'read_files' ? 'cancelled' : null),
        record.background === true ? 1 : 0,
        record.backgroundOptions ? JSON.stringify(record.backgroundOptions) : null,
        record.taskContext === undefined ? null : JSON.stringify(record.taskContext),
        record.terminalId ?? '',
        record.targetLabel ?? '',
        record.targetTransport ?? '',
        record.targetCwd ?? ''
      )
    if (this.portable) this.setSetting(`executionHost:${record.messageId}`, this.getSetting('localMachineId') ?? '')
    this.touchExecutions(record.conversationId)
    return true
  }

  /** Persist request JSON that is not already stored with a file execution. */
  saveRecentCommandJson(conversationId: string, messageId: string, payloadJson: string): void {
    if (!isRecentCommandPayload(JSON.parse(payloadJson))) throw new Error('Invalid command JSON payload')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('INSERT OR IGNORE INTO recent_command_json (conversation_id, message_id, payload_json, created_at) VALUES (?, ?, ?, ?)')
        .run(conversationId, messageId, payloadJson, Date.now())
      this.db.prepare(`DELETE FROM recent_command_json WHERE conversation_id = ? AND message_id NOT IN (
        SELECT message_id FROM recent_command_json WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 3
      )`).run(conversationId, conversationId)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  /** Merge request JSON with durable file executions, including files read by older versions. */
  listRecentCommandJson(conversationId: string): RecentCommandJson[] {
    const rows = this.db.prepare(`SELECT message_id, payload_json, created_at FROM recent_command_json
      WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 3`)
      .all(conversationId) as unknown as Array<{ message_id: string; payload_json: string; created_at: number }>
    const entries: RecentCommandJson[] = rows.map(row => {
      const entry: RecentCommandJson = { messageId: row.message_id, payloadJson: row.payload_json, createdAt: row.created_at }
      try {
        const tool = recentToolKind(JSON.parse(row.payload_json))
        if (tool) entry.tool = tool
      } catch { /* Preserve an older entry for inspection if its payload is damaged. */ }
      return entry
    })
    const files = this.db.prepare(`SELECT message_id, file_request, created_at FROM executions
      WHERE conversation_id = ? AND kind = 'read_files' AND file_request IS NOT NULL AND message_id NOT LIKE 'rerun:%'
      ORDER BY created_at DESC, rowid DESC`).iterate(conversationId) as Iterable<{ message_id: string; file_request: string; created_at: number }>
    let fileCount = 0
    for (const row of files) {
      try {
        const request = parseReadFilesRequest(JSON.parse(row.file_request))
        if (!request || entries.some(entry => entry.messageId === row.message_id)) continue
        entries.push({ messageId: row.message_id, payloadJson: JSON.stringify(request, null, 2), createdAt: row.created_at, tool: 'read_files' })
        if (++fileCount === 3) break
      } catch { /* Invalid legacy requests cannot appear as runnable tool instructions. */ }
    }
    return entries.sort((left, right) => right.createdAt - left.createdAt).slice(0, 3)
  }
  autonomousTaskGeneration(sessionId: string): number {
    const row = this.db.prepare('SELECT COALESCE(MAX(generation), 0) AS generation FROM autonomous_tasks WHERE session_id = ?')
      .get(sessionId) as { generation: number }
    return row.generation
  }

  latestAutonomousTask(sessionId: string, platformId: string, conversationId: string): AutonomousTask | null {
    const row = this.db.prepare('SELECT payload FROM autonomous_tasks WHERE session_id = ? AND platform_id = ? AND conversation_id = ? ORDER BY generation DESC LIMIT 1')
      .get(sessionId, platformId, conversationId) as { payload: string } | undefined
    const task = row ? parseAutonomousTask(row.payload) : null
    return task?.sessionId === sessionId && task.platformId === platformId && task.conversationId === conversationId ? task : null
  }

  autonomousTaskBySubmission(sessionId: string, platformId: string, submissionId: string): AutonomousTask | null {
    const row = this.db.prepare('SELECT payload FROM autonomous_tasks WHERE session_id = ? AND platform_id = ? AND source_submission_id = ?')
      .get(sessionId, platformId, submissionId) as { payload: string } | undefined
    const task = row ? parseAutonomousTask(row.payload) : null
    return task?.sessionId === sessionId && task.platformId === platformId && task.sourceSubmissionId === submissionId ? task : null
  }

  /** Superseding the previous goal and creating its replacement must commit together. */
  saveAutonomousTasks(tasks: AutonomousTask[], claim?: ComputerActionClaim, update?: ComputerActionUpdate): void {
    const rows = tasks.map(task => {
      const encoded = JSON.stringify(task)
      if (encoded.length > 4_000_000) throw new Error('invalid-autonomous-task')
      const normalized = parseAutonomousTask(encoded)
      if (!normalized) throw new Error('invalid-autonomous-task')
      return { task: normalized, payload: JSON.stringify(normalized) }
    })
    if (claim) {
      const task = rows.find(row => row.task.id === claim.taskId)?.task, step = task?.progress?.currentStep
      if (!validComputerActionClaim(claim) || createHash('sha256').update(claim.requestJson).digest('hex') !== claim.requestHash ||
        !task || task.status !== 'recorded' || task.sessionId !== claim.sessionId || task.platformId !== claim.platformId || task.conversationId !== claim.conversationId ||
        task.generation !== claim.generation || task.machine.id !== claim.machineId || step?.machine?.id !== claim.machineId ||
        step?.id !== claim.executionId || step.sourceMessageId !== claim.sourceMessageId || step.action !== claim.action || step.tool !== 'computer' ||
        step.status !== 'queued' || step.execution !== 'not_executed' || step.delivery !== 'pending' || step.stepToken !== claim.receivedToken)
        throw new Error('invalid-computer-action-claim')
    }
    if (update && rows.length && !rows.some(({ task }) => task.id === update.taskId && task.sessionId === update.sessionId &&
      task.platformId === update.platformId && task.conversationId === update.conversationId && task.generation === update.generation &&
      task.progress?.currentStep?.id === update.executionId)) throw new Error('computer-action-progress-mismatch')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const statement = this.db.prepare(
        'INSERT INTO autonomous_tasks (id, session_id, platform_id, conversation_id, source_submission_id, generation, payload) VALUES (?, ?, ?, ?, ?, ?, ?) ' +
        'ON CONFLICT(id) DO UPDATE SET conversation_id = excluded.conversation_id, payload = excluded.payload ' +
        'WHERE autonomous_tasks.session_id = excluded.session_id AND autonomous_tasks.platform_id = excluded.platform_id ' +
        'AND autonomous_tasks.source_submission_id = excluded.source_submission_id AND autonomous_tasks.generation = excluded.generation ' +
        'AND (autonomous_tasks.conversation_id IS NULL OR autonomous_tasks.conversation_id = excluded.conversation_id)'
      )
      for (const { task, payload } of rows) {
        const result = statement.run(task.id, task.sessionId, task.platformId, task.conversationId, task.sourceSubmissionId, task.generation, payload)
        if (!result.changes) throw new Error('autonomous-task-owner-mismatch')
      }
      if (claim) {
        const inserted = this.db.prepare(`INSERT INTO computer_action_claims
          (execution_id, session_id, platform_id, conversation_id, task_id, generation, machine_id, source_message_id,
           grant_token, received_token, action, kind, request_json, request_hash, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`)
          .run(claim.executionId, claim.sessionId, claim.platformId, claim.conversationId, claim.taskId, claim.generation, claim.machineId,
            claim.sourceMessageId, claim.grantToken, claim.receivedToken, claim.action, claim.kind, claim.requestJson, claim.requestHash, claim.createdAt)
        if (!inserted.changes) throw new Error('computer-action-already-claimed')
        insertComputerAction(this.db, claim)
      }
      if (update) writeComputerAction(this.db, update)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  hasComputerAction(lease: TaskLease, sourceMessageId: string, receivedToken: string | null): boolean {
    const scope = [lease.sessionId, lease.platformId, lease.conversationId, lease.taskId, lease.generation]
    // Separate indexed queries keep an old replay cheap even after many steps.
    return !!this.db.prepare(`SELECT 1 FROM computer_action_claims WHERE session_id = ? AND platform_id = ? AND conversation_id = ?
      AND task_id = ? AND generation = ? AND source_message_id = ? LIMIT 1`).get(...scope, sourceMessageId) ||
      !!receivedToken && !!this.db.prepare(`SELECT 1 FROM computer_action_claims WHERE session_id = ? AND platform_id = ? AND conversation_id = ?
      AND task_id = ? AND generation = ? AND grant_token = ? LIMIT 1`).get(...scope, receivedToken)
  }

  /** History only: reading these rows never recreates an executor or a step grant. */
  listComputerActions(lease: TaskLease, limit = 50): ComputerActionRecord[] {
    const rows = this.db.prepare(`SELECT a.*, c.session_id, c.platform_id, c.conversation_id, c.task_id, c.generation,
      c.action, c.kind, c.machine_id, c.source_message_id FROM computer_actions a JOIN computer_action_claims c ON c.execution_id = a.execution_id
      WHERE c.session_id = ? AND c.platform_id = ? AND c.conversation_id = ? AND c.task_id = ? AND c.generation = ?
      ORDER BY a.created_at DESC, a.rowid DESC LIMIT ?`)
      .all(lease.sessionId, lease.platformId, lease.conversationId, lease.taskId, lease.generation,
        Number.isSafeInteger(limit) ? Math.max(1, Math.min(limit, 200)) : 50) as unknown as Array<Record<string, unknown>>
    return rows.map(row => ({ sessionId: row.session_id, platformId: row.platform_id, conversationId: row.conversation_id,
      taskId: row.task_id, generation: row.generation, executionId: row.execution_id, action: row.action, kind: row.kind, machineId: row.machine_id,
      sourceMessageId: row.source_message_id, executionState: row.execution_state, execution: row.execution_fact, deliveryState: row.delivery_state,
      resultJson: row.result_json, deliveryText: row.delivery_text, deliveryAttempts: row.delivery_attempts, createdAt: row.created_at, updatedAt: row.updated_at })) as ComputerActionRecord[]
  }

  listFocusTurns(sessionId: string, platformId: string, conversationId: string): FocusTurn[] {
    const rows = this.db.prepare(
      'SELECT payload FROM focus_turns WHERE session_id = ? AND platform_id = ? AND conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 80'
    ).all(sessionId, platformId, conversationId) as unknown as Array<{ payload: string }>
    return rows.reverse().flatMap(row => {
      try {
        if (row.payload.length > 20_000_000) return []
        const turn = JSON.parse(row.payload) as FocusTurn
        if (!turn || typeof turn.id !== 'string' || typeof turn.userText !== 'string' ||
          !Number.isFinite(turn.createdAt) || !Array.isArray(turn.segments) || !Array.isArray(turn.executionIds) ||
          !turn.deliveries || !['working', 'answered', 'stopped', 'blocked'].includes(turn.status)) return []
        if (turn.userMessageId !== null && typeof turn.userMessageId !== 'string') return []
        if (turn.supersededBy !== undefined && (typeof turn.supersededBy !== 'string' || turn.supersededBy.length > 512)) return []
        if (turn.hiddenMessageIds !== undefined && (!Array.isArray(turn.hiddenMessageIds) || turn.hiddenMessageIds.length > 100000 ||
          turn.hiddenMessageIds.some(id => typeof id !== 'string' || id.length > 512))) return []
        if (turn.parseFailures !== undefined && (!Array.isArray(turn.parseFailures) || turn.parseFailures.length > 10 ||
          turn.parseFailures.some(item => !item || typeof item.messageId !== 'string' || typeof item.text !== 'string' ||
            item.text.length > 20000 || typeof item.code !== 'string' || !Number.isFinite(item.createdAt) ||
            (item.cycle !== undefined && (!Number.isInteger(item.cycle) || item.cycle < 0))))) return []
        if (turn.commandRecovery && (typeof turn.commandRecovery.messageId !== 'string' || typeof turn.commandRecovery.message !== 'string' ||
          !Number.isSafeInteger(turn.commandRecovery.token) || !Number.isSafeInteger(turn.commandRecovery.generation) ||
          !['pending', 'sent', 'blocked', 'failed', 'uncertain'].includes(turn.commandRecovery.status))) return []
        if (turn.userAttachments !== undefined && (!Array.isArray(turn.userAttachments) || turn.userAttachments.length > 3 ||
          turn.userAttachments.some(file => !file || typeof file.fileName !== 'string' || typeof file.mimeType !== 'string' ||
            !Number.isSafeInteger(file.sizeBytes) || file.sizeBytes < 1))) return []
        if (turn.executionIds.some(id => typeof id !== 'string') ||
          turn.segments.some(segment => !segment || !Number.isInteger(segment.cycle) || segment.cycle < 0 ||
            (segment.sourceMessageId !== null && typeof segment.sourceMessageId !== 'string') ||
            typeof segment.answer !== 'string' || typeof segment.settled !== 'boolean' || !Array.isArray(segment.parts) ||
            (segment.fallback !== undefined && typeof segment.fallback !== 'boolean') ||
            segment.parts.some(part => !part || !['reasoning', 'search'].includes(part.kind) || typeof part.text !== 'string' ||
              (part.progress !== undefined && (part.kind !== 'reasoning' || !validGeminiFocusProgress(part.progress))) ||
              (part.url !== undefined && (typeof part.url !== 'string' || !/^https?:\/\//.test(part.url)))))) return []
        turn.executionCycles ??= {}
        for (const segment of turn.segments) {
          if (segment.reviewReport && !validReviewReport(segment.reviewReport)) delete segment.reviewReport
          if (segment.settled && !segment.answer && !segment.reviewReport && !isProjectRuleReceipt(turn, segment) &&
            turn.status === 'answered' && segment.sourceMessageId &&
            !turn.executionIds.includes(segment.sourceMessageId) &&
            !turn.toolCalls?.some(call => call.sourceMessageId === segment.sourceMessageId) &&
            !turn.parseFailures?.some(failure => failure.messageId === segment.sourceMessageId)) {
            const message = this.db.prepare(
              "SELECT content FROM conversation_messages WHERE conversation_id = ? AND role = 'assistant' AND source_message_id = ?"
            ).get(conversationId, segment.sourceMessageId) as { content: string } | undefined
            const report = message ? standaloneReviewReportMarkdown(message.content, platformId) : ''
            if (report) segment.answer = report
          }
        }
        return [turn]
      } catch { return [] }
    })
  }

  saveFocusTurn(sessionId: string, platformId: string, conversationId: string, turn: FocusTurn): void {
    const payload = JSON.stringify(turn)
    if (payload.length > 20_000_000) throw new Error('focus-turn-too-large')
    if (!this.db.prepare('SELECT 1 FROM conversations WHERE id = ?').get(conversationId)) throw new Error('focus-conversation-pending')
    this.db.prepare(
      'INSERT INTO focus_turns (id, session_id, platform_id, conversation_id, payload, created_at) VALUES (?, ?, ?, ?, ?, ?) ' +
      'ON CONFLICT(id) DO UPDATE SET payload = excluded.payload WHERE focus_turns.session_id = excluded.session_id AND focus_turns.platform_id = excluded.platform_id AND focus_turns.conversation_id = excluded.conversation_id'
    ).run(turn.id, sessionId, platformId, conversationId, payload, turn.createdAt)
    // Statistics exclude superseded turns; ordinary streaming saves leave them unchanged.
    if (turn.supersededBy) this.contextUsage.invalidate(conversationId)
  }

  /** Raw payloads, oldest first; the runtime parses and validates them. */
  listBackgroundTaskPayloads(sessionId: string): string[] {
    const rows = this.db.prepare(
      'SELECT payload FROM background_tasks WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 100'
    ).all(sessionId) as unknown as Array<{ payload: string }>
    return rows.reverse().map(row => row.payload)
  }

  /**
   * Upsert one task, then keep the newest 50 per session. An older row goes only when it is
   * no longer `active`: the task has ended and no notification for it is still pending.
   */
  saveBackgroundTask(sessionId: string, id: string, createdAt: number, payload: string, active: boolean): void {
    if (payload.length > 1_000_000) throw new Error('background-task-too-large')
    this.db.prepare(
      'INSERT INTO background_tasks (id, session_id, payload, active, created_at) VALUES (?, ?, ?, ?, ?) ' +
      'ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, active = excluded.active WHERE background_tasks.session_id = excluded.session_id'
    ).run(id, sessionId, payload, active ? 1 : 0, createdAt)
    this.db.prepare(
      `DELETE FROM background_tasks WHERE session_id = ? AND active = 0 AND id IN (
        SELECT id FROM background_tasks WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET 50)`
    ).run(sessionId, sessionId)
  }

  deleteBackgroundTask(sessionId: string, id: string): boolean {
    return this.db.prepare('DELETE FROM background_tasks WHERE session_id = ? AND id = ?').run(sessionId, id).changes > 0
  }

  /** Persist one clean chat turn plus any user image attachments. */
  appendConversationMessage(
    conversationId: string,
    role: 'user' | 'assistant',
    content: string,
    sourceMessageId: string | null = null,
    now = Date.now(),
    attachments: ConversationImageAttachmentInput[] = []
  ): string | null {
    if (content.trim() === '' && attachments.length === 0) return null
    // A command is already represented by an execution record. Keep it out of the
    // user-facing transcript even if a page adapter reports it as a normal assistant turn.
    if (role === 'assistant' && isAssistantCommandReply(content)) return null
    const id = randomUUID()
    const result = this.db
      .prepare(
        `INSERT OR IGNORE INTO conversation_messages
           (id, conversation_id, role, source_message_id, content, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(id, conversationId, role, sourceMessageId, content, now)
    if (Number(result.changes) === 0) return null
    if (role === 'user' && attachments.length > 0) this.persistMessageAttachments(id, attachments, now)
    return id
  }

  countMessageAttachments(messageId: string): number {
    const row = this.db.prepare('SELECT COUNT(*) AS count FROM message_attachments WHERE message_id = ?').get(messageId) as { count: number }
    return Number(row.count)
  }

  /** Restore Markdown for a message already captured from this exact page turn. */
  refreshAssistantMessageMarkdown(conversationId: string, sourceMessageId: string, content: string): boolean {
    if (!sourceMessageId || !content.trim() || isAssistantCommandReply(content)) return false
    const result = this.db.prepare(
      `UPDATE conversation_messages
          SET content = ?
        WHERE conversation_id = ? AND role = 'assistant' AND source_message_id = ?
          AND content <> ?
          AND NOT EXISTS (SELECT 1 FROM executions WHERE message_id = ?)`
    ).run(content, conversationId, sourceMessageId, content, sourceMessageId)
    return Number(result.changes) > 0
  }

  private persistMessageAttachments(
    messageId: string,
    attachments: ConversationImageAttachmentInput[],
    now: number
  ): void {
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO message_attachments
         (id, message_id, kind, mime_type, file_name, storage_path, sha256, width, height, size_bytes, ordinal, created_at)
       VALUES (?, ?, 'image', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    const seenContent = new Set<string>()
    let ordinal = 0
    for (const attachment of attachments) {
      if (!attachment.mimeType.startsWith('image/') || attachment.dataBase64 === '') continue
      const bytes = Buffer.from(attachment.dataBase64, 'base64')
      if (bytes.length === 0 || bytes.length > MAX_ATTACHMENT_BYTES) continue
      const sha256 = createHash('sha256').update(bytes).digest('hex')
      const contentHash = this.attachmentContentHash(bytes, sha256)
      if (seenContent.has(contentHash)) continue
      seenContent.add(contentHash)
      const sourceExt = extname(attachment.fileName).toLowerCase()
      const mimeExt: Record<string, string> = {
        'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif',
        'image/avif': '.avif', 'image/bmp': '.bmp', 'image/svg+xml': '.svg'
      }
      const extension = /^\.[a-z0-9]{1,8}$/.test(sourceExt) ? sourceExt : (mimeExt[attachment.mimeType] ?? '.img')
      const storagePath = `${sha256}${extension}`
      const absolutePath = join(this.attachmentsDir, storagePath)
      if (!existsSync(absolutePath)) writeFileSync(absolutePath, bytes)
      insert.run(randomUUID(), messageId, attachment.mimeType, attachment.fileName || storagePath, storagePath, sha256, attachment.width, attachment.height, bytes.length, ordinal, now)
      ordinal += 1
    }
  }
  listConversationMessages(conversationId: string): Array<{
    id: string
    conversationId: string
    role: 'user' | 'assistant'
    sourceMessageId: string | null
    content: string
    attachments: Array<{
      id: string
      messageId: string
      kind: 'image'
      mimeType: string
      fileName: string
      sha256: string
      width: number | null
      height: number | null
      sizeBytes: number
      ordinal: number
    }>
    createdAt: number
  }> {
    const rows = this.db
      .prepare(
        `SELECT id, conversation_id, role, source_message_id, content, created_at
           FROM conversation_messages
          WHERE conversation_id = ?
            AND NOT EXISTS (
              SELECT 1 FROM executions
               WHERE executions.message_id = conversation_messages.source_message_id
            )
          ORDER BY created_at ASC, rowid ASC`
      )
      .all(conversationId) as unknown as ConversationMessageRow[]
    // Also filter at read time so a long-lived process cannot expose a legacy command row
    // that was written before the startup migration (or by an older running session).
    const visibleRows = rows.filter(
      (row) => row.role !== 'assistant' || !isAssistantCommandReply(row.content)
    )
    const attachmentsForMessage = this.db.prepare(
      `SELECT id, message_id, kind, mime_type, file_name, storage_path, sha256, width, height, size_bytes, ordinal, created_at
         FROM message_attachments
        WHERE message_id = ?
        ORDER BY ordinal ASC`
    )
    return visibleRows.map((row) => {
      const attachmentRows = attachmentsForMessage.all(row.id) as unknown as MessageAttachmentRow[]
      return {
        id: row.id,
        conversationId: row.conversation_id,
        role: row.role,
        sourceMessageId: row.source_message_id,
        content: row.content,
        attachments: attachmentRows.map((attachment) => ({
          id: attachment.id,
          messageId: attachment.message_id,
          kind: attachment.kind,
          mimeType: attachment.mime_type,
          fileName: attachment.file_name,
          sha256: attachment.sha256,
          width: attachment.width,
          height: attachment.height,
          sizeBytes: attachment.size_bytes,
          ordinal: attachment.ordinal
        })),
        createdAt: row.created_at
      }
    })
  }

  readConversationAttachment(attachmentId: string): string | null {
    const row = this.db
      .prepare('SELECT * FROM message_attachments WHERE id = ?')
      .get(attachmentId) as unknown as MessageAttachmentRow | undefined
    if (!row || row.kind !== 'image') return null
    const absolutePath = join(this.attachmentsDir, row.storage_path)
    if (!existsSync(absolutePath)) return null
    const data = readFileSync(absolutePath).toString('base64')
    return `data:${row.mime_type};base64,${data}`
  }
  /** Mark a stored command as finished (or as skipped/blocked). */
  finishExecution(
    messageId: string,
    update: {
      status: ExecutionStatus
      exitCode: number | null
      output: string
      finishedAt: number
    }
  ): void {
    const row = this.db
      .prepare(
        `UPDATE executions
            SET status = ?, exit_code = ?, output = ?, finished_at = ?
          WHERE message_id = ? RETURNING conversation_id`
      )
      .get(update.status, update.exitCode, update.output, update.finishedAt, messageId) as { conversation_id: string } | undefined
    if (row) this.touchExecutions(row.conversation_id)
  }

  setExecutionStatus(messageId: string, status: ExecutionStatus): void {
    const row = (status === 'running'
      ? this.db
        .prepare('UPDATE executions SET status = ?, started_at = COALESCE(started_at, ?) WHERE message_id = ? RETURNING conversation_id')
        .get(status, Date.now(), messageId)
      : this.db.prepare('UPDATE executions SET status = ? WHERE message_id = ? RETURNING conversation_id').get(status, messageId)
    ) as { conversation_id: string } | undefined
    if (row) this.touchExecutions(row.conversation_id)
  }

  setFileDeliveryStatus(messageId: string, status: FileDeliveryStatus): void {
    const row = this.db.prepare('UPDATE executions SET delivery_status = ? WHERE message_id = ? AND kind = ? RETURNING conversation_id')
      .get(status, messageId, 'read_files') as { conversation_id: string } | undefined
    if (row) this.touchExecutions(row.conversation_id)
  }

  getExecution(messageId: string): ExecutionRecord | null {
    const row = this.db
      .prepare('SELECT * FROM executions WHERE message_id = ?')
      .get(messageId) as unknown as ExecutionRow | undefined
    return row ? toExecutionRecord(row) : null
  }

  /** Changes only with this conversation's execution writes, so focus polling need not reload old output. */
  getExecutionRevision(conversationId: string): number {
    return this.executionRevisions.get(conversationId) ?? this.executionsBaseline
  }

  /** Without a conversation, the write may touch any of them: invalidate every cursor. */
  private touchExecutions(conversationId?: string): void {
    const revision = ++this.executionsRevision
    if (conversationId) {
      this.executionRevisions.set(conversationId, revision)
      return
    }
    this.executionsBaseline = revision
    this.executionRevisions.clear()
  }

  listExecutions(conversationId: string, includeOutput = true): ExecutionRecord[] {
    // A UI snapshot needs lifecycle metadata, not every historical command's output.
    const columns = includeOutput ? '*' : `message_id, conversation_id, command, background, background_options,
      kind, file_request, task_context, delivery_status, description, timeout_seconds, status, exit_code,
      terminal_id, target_label, target_transport, target_cwd,
      '' AS output, 1 AS output_deferred, created_at, started_at, finished_at`
    const rows = this.db
      .prepare(`SELECT ${columns} FROM executions WHERE conversation_id = ? ORDER BY created_at ASC`)
      .all(conversationId) as unknown as ExecutionRow[]
    return rows.map(toExecutionRecord)
  }

  /** Every conversation id that has at least one execution row. */
  countExecutions(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM executions').get() as { n: number }
    return row.n
  }

  /* ---------------- ssh hosts ---------------- */

  private writeConnection(kind: PortableConnectionKind, id: string, endpoint: string | null, write: () => void): void {
    if (this.portableCredentials && endpoint) this.portableCredentials.save(kind, id, endpoint, write)
    else write()
  }

  private deleteConnection(kind: PortableConnectionKind, id: string, remove: () => boolean): void {
    if (this.portableCredentials) this.portableCredentials.remove(kind, id, remove)
    else remove()
  }

  /** The stored ciphertext, or '' when none. Never sent to the renderer. */
  getSshSecret(id: string, endpoint?: Pick<SshHost, 'host' | 'port' | 'username'>): string {
    const row = this.db.prepare('SELECT host, port, username, secret FROM ssh_hosts WHERE id = ?').get(id) as
      | (Pick<SshHost, 'host' | 'port' | 'username'> & { secret: string }) | undefined
    if (!row) return ''
    return this.portable ? this.getSetting(`credential:ssh:${portableSshEndpointKey(id, endpoint ?? row)}`) ?? '' : row.secret
  }

  upsertSshHost(host: {
    id: string
    name: string
    host: string
    port: number
    username: string
    proxy: string
    secret: string
  }): void {
    const endpoint = this.portable ? portableSshEndpointKey(host.id, host) : null
    this.writeConnection('ssh', host.id, endpoint, () => {
      if (endpoint) {
        this.setSetting(`credential:ssh-proxy:${endpoint}`, host.proxy)
        if (host.secret) this.setSetting(`credential:ssh:${endpoint}`, host.secret)
      }
      const now = Date.now()
      this.db.prepare(
        `INSERT INTO ssh_hosts (id, name, host, port, username, proxy, secret, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           host = excluded.host,
           port = excluded.port,
           username = excluded.username,
           proxy = excluded.proxy,
           -- An empty incoming secret means "keep what is already stored", so
           -- reconnecting without retyping the password does not erase it.
           secret = CASE WHEN excluded.secret = '' THEN ssh_hosts.secret ELSE excluded.secret END,
           updated_at = excluded.updated_at`
      ).run(
        host.id,
        host.name,
        host.host,
        host.port,
        host.username,
        this.portable ? '' : host.proxy,
        this.portable ? '' : host.secret,
        now,
        now
      )
    })
  }

  listSshHosts(): SshHost[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, host, port, username, proxy, secret, updated_at
           FROM ssh_hosts ORDER BY updated_at DESC`
      )
      .all() as unknown as Array<{
      id: string
      name: string
      host: string
      port: number
      username: string
      proxy: string
      secret: string
      updated_at: number
    }>

    return rows.map((row) => {
      const endpoint = this.portable ? portableSshEndpointKey(row.id, row) : null
      return {
        id: row.id,
        name: row.name,
        host: row.host,
        port: row.port,
        username: row.username,
        proxy: endpoint ? this.getSetting(`credential:ssh-proxy:${endpoint}`) ?? '' : row.proxy,
        hasPassword: endpoint ? !!this.getSetting(`credential:ssh:${endpoint}`) : row.secret !== '',
        updatedAt: row.updated_at
      }
    })
  }

  removeSshHost(id: string): void {
    this.deleteConnection('ssh', id, () => {
      this.db.prepare(`DELETE FROM terminal_note_account_links
        WHERE json_extract(owner_key, '$[0]') = 'ssh' AND json_extract(owner_key, '$[1]') = ?`).run(id)
      this.db.prepare("DELETE FROM terminal_directory_notes WHERE machine_scope = 'ssh' AND host_id = ?").run(id)
      return Number(this.db.prepare('DELETE FROM ssh_hosts WHERE id = ?').run(id).changes) > 0
    })
  }

  /** Null identifies an unset directory; an explicitly cleared note remains an empty row. */
  getDirectoryNote(scope: 'local' | 'ssh', hostId: string, directory: string): string | null {
    const key = this.directoryNoteKey(scope, directory)
    if (!hostId || !key) return null
    const row = this.db.prepare('SELECT note FROM terminal_directory_notes WHERE machine_scope = ? AND host_id = ? AND directory_key = ?')
      .get(scope, hostId, key) as { note: string } | undefined
    return row?.note ?? null
  }

  setDirectoryNote(scope: 'local' | 'ssh', hostId: string, directory: string, note: string): void {
    const key = this.directoryNoteKey(scope, directory)
    if (!hostId || !key) throw new Error('当前机器或工作目录尚未确定，无法保存说明。')
    this.db.prepare(`INSERT INTO terminal_directory_notes (machine_scope, host_id, directory_key, note, updated_at)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(machine_scope, host_id, directory_key)
      DO UPDATE SET note = excluded.note, updated_at = excluded.updated_at`)
      .run(scope, hostId, key, note, Date.now())
  }

  directoryNoteKey(scope: 'local' | 'ssh', path: string): string {
    if (scope !== 'local' || !this.portable) return normalizeTerminalNotesDirectory(scope, path)
    const reference = path.startsWith('portable:') ? path : this.localDirectoryReference(path)
    return reference.startsWith('portable:') ? reference.toLowerCase() : normalizeTerminalNotesDirectory(scope, reference)
  }

  localNoteOrigin(hostId: string, directory: string): { hostId: string; directoryKey: string } {
    const directoryKey = this.directoryNoteKey('local', directory)
    const raw = this.portable && directoryKey && this.getSetting(`portableHost:noteOrigin:${directoryKey}`)
    return raw ? JSON.parse(raw) as { hostId: string; directoryKey: string } : { hostId, directoryKey }
  }

  portableLocalConfigurations(machineId: string): PortableLocalConfiguration[] {
    if (!this.portable) return []
    const notes = this.db.prepare(`SELECT directory_key AS id, host_id AS hostId, directory_key AS label
      FROM terminal_directory_notes WHERE machine_scope='local' AND host_id<>? ORDER BY updated_at DESC`).all(machineId)
      .map(row => ({ kind: 'notes' as const, id: String(row.id), hostId: String(row.hostId), label: String(row.label) }))
    const connections = (['mysql', 'redis', 'nacos'] as const).flatMap(kind => this.db.prepare(`SELECT id, host_id AS hostId,
      coalesce(nullif(name,''), ${kind === 'nacos' ? 'url' : 'host'}) AS label
      FROM ${kind}_connections WHERE machine_scope='local' AND host_id<>? ORDER BY updated_at DESC`).all(machineId)
      .map(row => ({ kind, id: String(row.id), hostId: String(row.hostId), label: String(row.label) }))
      .filter(row => !this.getSetting(`portableHost:localConfig:${kind}:${row.id}`)))
    return [...notes, ...connections]
  }

  linkPortableLocalConfiguration(machineId: string, directory: string, value: PortableLocalConfiguration): void {
    const source = this.portableLocalConfigurations(machineId).find(item =>
      item.kind === value.kind && item.id === value.id && item.hostId === value.hostId)
    if (!source) throw new Error('原配置已变化，请重新选择。')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (source.kind === 'notes') {
        const directoryKey = this.directoryNoteKey('local', directory)
        if (!directoryKey || this.getDirectoryNote('local', machineId, directoryKey) !== null ||
            this.getSetting(`portableHost:noteOrigin:${directoryKey}`)) {
          throw new Error('此目录已有说明，请在补充说明面板中查看。')
        }
        this.setSetting(`portableHost:noteOrigin:${directoryKey}`, JSON.stringify({ hostId: source.hostId, directoryKey: source.id }))
      } else {
        const id = randomUUID()
        const table = `${source.kind}_connections`
        const columns = this.db.prepare(`PRAGMA table_info(${table})`).all().map(row => String(row.name))
        const values = columns.map(name => {
          if (name === 'id' || name === 'host_id') return '?'
          return name === 'secret' ? "''" : `"${name}"`
        })
        const orderedValues = columns.filter(name => name === 'id' || name === 'host_id')
          .map(name => name === 'id' ? id : machineId)
        this.db.prepare(`INSERT INTO ${table} (${columns.join(',')}) SELECT ${values.join(',')} FROM ${table} WHERE id=?`)
          .run(...orderedValues, source.id)
        if (this.getSetting(`credentialRequired:${source.kind}:${source.id}`) === '1') {
          this.setSetting(`credentialRequired:${source.kind}:${id}`, '1')
        }
        this.setSetting(`portableHost:localConfig:${source.kind}:${source.id}`, id)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  getSavedTerminalNote(owner: TerminalNotesOwner): string | null {
    return owner.projectId ? this.getWorkspaceProjectNote(owner.projectId)
      : this.getDirectoryNote(owner.scope, owner.hostId, owner.directoryKey)
  }

  terminalNoteLink(ownerKey: string, account: TerminalNoteAccount): TerminalNoteLink | undefined {
    return this.db.prepare(`SELECT owner_key AS ownerKey, note_id AS noteId, revision, remote_revision AS remoteRevision,
      pending_content AS pendingContent, sending_content AS sendingContent
      FROM terminal_note_account_links WHERE owner_key = ? AND backend_url = ? AND account_id = ?`)
      .get(ownerKey, account.backendUrl, account.accountId) as TerminalNoteLink | undefined
  }

  pendingTerminalNoteOwners(account: TerminalNoteAccount): string[] {
    const rows = this.db.prepare(`SELECT owner_key FROM terminal_note_account_links
      WHERE backend_url = ? AND account_id = ? AND pending_content IS NOT NULL`).all(account.backendUrl, account.accountId)
    return rows.map(row => String(row.owner_key))
  }

  linkTerminalNote(owner: TerminalNotesOwner, account: TerminalNoteAccount, noteId: string, uploadedContent: string): boolean {
    const current = this.getSavedTerminalNote(owner)
    if (current === null) return false
    const pending = current === uploadedContent ? null : current
    const result = this.db.prepare(`INSERT INTO terminal_note_account_links
      (owner_key, backend_url, account_id, note_id, revision, remote_revision, pending_content)
      VALUES (?, ?, ?, ?, ?, 0, ?) ON CONFLICT(owner_key, backend_url, account_id) DO NOTHING`)
      .run(terminalNotesOwnerKey(owner), account.backendUrl, account.accountId, noteId, pending === null ? 0 : 1, pending)
    return Number(result.changes) === 1
  }

  unlinkTerminalNote(ownerKey: string, account: TerminalNoteAccount): boolean {
    const deleted = this.db.prepare(`DELETE FROM terminal_note_account_links
      WHERE owner_key = ? AND backend_url = ? AND account_id = ?`).run(ownerKey, account.backendUrl, account.accountId)
    return Number(deleted.changes) === 1
  }

  unlinkDeletedTerminalNotes(noteId: string, account: TerminalNoteAccount): string[] {
    const rows = this.db.prepare(`DELETE FROM terminal_note_account_links
      WHERE note_id = ? AND backend_url = ? AND account_id = ? RETURNING owner_key`)
      .all(noteId, account.backendUrl, account.accountId)
    return rows.map(row => String(row.owner_key))
  }

  saveTerminalNote(owner: TerminalNotesOwner, text: string, account: TerminalNoteAccount | null, remote?: AccountTerminalNote): void {
    const ownerKey = terminalNotesOwnerKey(owner)
    const link = account && this.terminalNoteLink(ownerKey, account)
    const save = (): void => {
      if (owner.projectId) this.setWorkspaceProjectNote(owner.projectId, text)
      else this.setDirectoryNote(owner.scope, owner.hostId, owner.directoryKey, text)
    }
    if (remote && !account) throw new Error('登录账号已变化，请重新导入补充说明。')
    if (!account || (!link && !remote)) {
      save()
      return
    }
    const problem = terminalNoteContentError(text)
    if (problem) throw new Error(problem)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      save()
      if (remote) {
        this.db.prepare(`INSERT INTO terminal_note_account_links
          (owner_key, backend_url, account_id, note_id, revision, remote_revision, pending_content)
          VALUES (?, ?, ?, ?, 0, ?, ?)
          ON CONFLICT(owner_key, backend_url, account_id) DO UPDATE SET
            note_id = excluded.note_id, revision = terminal_note_account_links.revision + 1,
            remote_revision = excluded.remote_revision, pending_content = excluded.pending_content, sending_content = NULL`)
          .run(ownerKey, account.backendUrl, account.accountId, remote.id, remote.revision, text === remote.contentMd ? null : text)
      } else {
        this.db.prepare(`UPDATE terminal_note_account_links SET revision = revision + 1, pending_content = ?
          WHERE owner_key = ? AND backend_url = ? AND account_id = ?`)
          .run(text, ownerKey, account.backendUrl, account.accountId)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  beginTerminalNoteSync(ownerKey: string, account: TerminalNoteAccount): TerminalNoteLink | undefined {
    return this.db.prepare(`UPDATE terminal_note_account_links SET sending_content = COALESCE(sending_content, pending_content)
      WHERE owner_key = ? AND backend_url = ? AND account_id = ? AND pending_content IS NOT NULL AND remote_revision IS NOT NULL
      RETURNING owner_key AS ownerKey, note_id AS noteId, revision, remote_revision AS remoteRevision,
        pending_content AS pendingContent, sending_content AS sendingContent`)
      .get(ownerKey, account.backendUrl, account.accountId) as TerminalNoteLink | undefined
  }

  confirmTerminalNoteSync(link: TerminalNoteLink, account: TerminalNoteAccount): boolean {
    // Clear the sent payload without dropping edits saved while it was in flight.
    const result = this.db.prepare(`UPDATE terminal_note_account_links
      SET remote_revision = remote_revision + 1,
        pending_content = CASE WHEN pending_content = sending_content THEN NULL ELSE pending_content END,
        sending_content = NULL
      WHERE owner_key = ? AND backend_url = ? AND account_id = ? AND note_id = ?
      AND remote_revision = ? AND sending_content = ?`)
      .run(link.ownerKey, account.backendUrl, account.accountId, link.noteId, link.remoteRevision, link.sendingContent)
    return Number(result.changes) === 1
  }

  /**
   * The user's note for one host, or '' when there is none.
   *
   * Read and written on its own rather than through `upsertSshHost`: reconnecting
   * must never disturb it, and the connect path has no business touching text the
   * user wrote.
   */
  getSshNote(id: string): string {
    const row = this.db.prepare('SELECT note FROM ssh_hosts WHERE id = ?').get(id) as
      | { note: string }
      | undefined
    return row ? row.note : ''
  }

  setSshNote(id: string, note: string): void {
    this.db.prepare('UPDATE ssh_hosts SET note = ? WHERE id = ?').run(note, id)
  }

  /* ---------------- mysql connections ---------------- */

  /**
   * Every stored connection for one machine, oldest first.
   *
   * `secret` is the ciphertext only. It is decrypted in the session runtime, so the
   * raw value never travels further than it has to.
   */
  listMysqlConnections(scope: string, hostId: string): Array<{
    id: string
    name: string
    host: string
    port: number
    username: string
    secret: string
    database: string
    updatedAt: number
  }> {
    const rows = this.db
      .prepare(
        'SELECT id, name, host, port, username, secret, database, updated_at FROM mysql_connections WHERE machine_scope = ? AND host_id = ? ORDER BY updated_at ASC, id ASC'
      )
      .all(scope, hostId) as unknown as Array<{
      id: string
      name: string
      host: string
      port: number
      username: string
      secret: string
      database: string
      updated_at: number
    }>
    return rows.map(({ updated_at, secret, ...row }) => {
      const endpoint = this.portable && portableCredentialTargetKey(row.id, scope, hostId, row.host, row.port, row.username)
      return { ...row, secret: endpoint ? this.getSetting(`credential:mysql:${endpoint}`) ?? '' : secret, updatedAt: updated_at }
    })
  }

  /**
   * Insert or update one connection.
   *
   * An empty incoming secret means: keep what is already stored, exactly like
   * ssh_hosts. Reopening the form without retyping the password must not erase it.
   * The incoming id is always honoured, so a new row is one the caller already knows
   * the id of and can therefore open a tab on.
   */
  upsertMysqlConnection(record: {
    id: string
    scope: string
    hostId: string
    name: string
    host: string
    port: number
    username: string
    secret: string
    database: string
  }): void {
    const endpoint = this.portable
      ? portableCredentialTargetKey(record.id, record.scope, record.hostId, record.host, record.port, record.username) : null
    this.writeConnection('mysql', record.id, endpoint, () => {
      if (endpoint && record.secret) {
        this.setSetting(`credential:mysql:${endpoint}`, record.secret)
        this.setSetting(`credentialRequired:mysql:${record.id}`, '1')
      }
      this.db.prepare(
        `INSERT INTO mysql_connections (id, machine_scope, host_id, name, host, port, username, secret, database, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           host = excluded.host,
           port = excluded.port,
           username = excluded.username,
           secret = CASE WHEN excluded.secret = '' THEN mysql_connections.secret ELSE excluded.secret END,
           database = excluded.database,
           updated_at = excluded.updated_at`
      ).run(record.id, record.scope, record.hostId, record.name, record.host, record.port, record.username,
        this.portable ? '' : record.secret, record.database, Date.now())
    })
  }

  removeMysqlConnection(id: string): void {
    this.deleteConnection('mysql', id, () => Number(this.db.prepare('DELETE FROM mysql_connections WHERE id = ?').run(id).changes) > 0)
  }

  listRedisConnections(scope: string, hostId: string): StoredRedisConnection[] {
    const rows = this.db.prepare(
      'SELECT id, name, host, port, username, secret, database_index, tls, updated_at FROM redis_connections WHERE machine_scope = ? AND host_id = ? ORDER BY updated_at ASC, id ASC'
    ).all(scope, hostId) as unknown as Array<Omit<StoredRedisConnection, 'database' | 'tls' | 'updatedAt'> & {
      database_index: number
      tls: number
      updated_at: number
    }>
    return rows.map(({ database_index, tls, updated_at, secret, ...row }) => {
      const endpoint = this.portable && portableCredentialTargetKey(row.id, scope, hostId, row.host, row.port, row.username, Boolean(tls))
      return { ...row, secret: endpoint ? this.getSetting(`credential:redis:${endpoint}`) ?? '' : secret,
        database: database_index, tls: Boolean(tls), updatedAt: updated_at }
    })
  }

  upsertRedisConnection(record: Omit<StoredRedisConnection, 'updatedAt'> & { scope: string; hostId: string }): void {
    const endpoint = this.portable
      ? portableCredentialTargetKey(record.id, record.scope, record.hostId, record.host, record.port, record.username, record.tls) : null
    this.writeConnection('redis', record.id, endpoint, () => {
      if (endpoint) {
        this.setSetting(`credential:redis:${endpoint}`, record.secret)
        if (record.secret) this.setSetting(`credentialRequired:redis:${record.id}`, '1')
      }
      this.db.prepare(
        `INSERT INTO redis_connections (id, machine_scope, host_id, name, host, port, username, secret, database_index, tls, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, host = excluded.host, port = excluded.port,
           username = excluded.username, secret = excluded.secret, database_index = excluded.database_index,
           tls = excluded.tls, updated_at = excluded.updated_at`
      ).run(record.id, record.scope, record.hostId, record.name, record.host, record.port, record.username,
        this.portable ? '' : record.secret, record.database, record.tls ? 1 : 0, Date.now())
    })
  }

  removeRedisConnection(id: string, scope: string, hostId: string): void {
    this.deleteConnection('redis', id, () => Number(this.db.prepare(
      'DELETE FROM redis_connections WHERE id = ? AND machine_scope = ? AND host_id = ?'
    ).run(id, scope, hostId).changes) > 0)
  }

  /* ---------------- nacos connections ---------------- */

  /** Every stored Nacos console for one machine, oldest first. */
  listNacosConnections(scope: string, hostId: string): Array<{
    id: string
    name: string
    url: string
    namespace: string
    updatedAt: number
  }> {
    const rows = this.db
      .prepare(
        'SELECT id, name, url, namespace, updated_at FROM nacos_connections WHERE machine_scope = ? AND host_id = ? ORDER BY updated_at ASC, id ASC'
      )
      .all(scope, hostId) as unknown as Array<{
      id: string
      name: string
      url: string
      namespace: string
      updated_at: number
    }>
    return rows.map(({ updated_at, ...row }) => {
      const endpoint = this.portable && portableCredentialTargetKey(row.id, scope, hostId, row.url)
      return { ...row, url: (endpoint && this.getSetting(`credential:nacos-url:${endpoint}`)) || row.url, updatedAt: updated_at }
    })
  }

  /** Insert or update one Nacos console. The caller always supplies the id. */
  upsertNacosConnection(record: {
    id: string
    scope: string
    hostId: string
    name: string
    url: string
    namespace: string
  }): void {
    const url = this.portable ? portableNacosPublicUrl(record.url) : record.url
    const endpoint = this.portable ? portableCredentialTargetKey(record.id, record.scope, record.hostId, url) : null
    this.writeConnection('nacos', record.id, endpoint, () => {
      if (endpoint) this.setSetting(`credential:nacos-url:${endpoint}`, url === record.url ? '' : record.url)
      this.db.prepare(
        `INSERT INTO nacos_connections (id, machine_scope, host_id, name, url, namespace, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           url = excluded.url,
           namespace = excluded.namespace,
           updated_at = excluded.updated_at`
      ).run(record.id, record.scope, record.hostId, record.name, url, record.namespace, Date.now())
    })
  }

  removeNacosConnection(id: string): void {
    this.deleteConnection('nacos', id, () => Number(this.db.prepare('DELETE FROM nacos_connections WHERE id = ?').run(id).changes) > 0)
  }

  listWorkspaceProjects(): WorkspaceProject[] {
    return (this.db.prepare('SELECT id, name, directory, created_at FROM workspace_projects ORDER BY created_at ASC, rowid ASC').all() as unknown as Array<{
      id: string; name: string; directory: string; created_at: number
    }>).map(row => {
      const directory = this.resolveLocalDirectory('project', row.id, row.directory)
      return { id: row.id, name: row.name, directory: directory ?? '', createdAt: row.created_at,
        ...(directory === null ? { needsDirectory: true } : {}) }
    })
  }

  resolveLocalDirectory(kind: 'project' | 'session', id: string, reference: string): string | null {
    if (!this.portable) return reference
    const mapping = kind === 'session' ? this.portableSessionDirectoryMapping(id, reference)
      : this.getSetting(`portableHost:directory:project:${id}`)
    return resolvePortableDirectory(this.portable.root, reference, mapping)
  }

  localDirectoryReference(path: string): string {
    return this.portable ? portableDirectoryReference(this.portable.root, path) : path
  }

  projectDirectoryReference(id: string): string {
    return (this.db.prepare('SELECT directory FROM workspace_projects WHERE id = ?').get(id) as { directory: string } | undefined)?.directory ?? ''
  }

  private portableSessionDirectoryMapping(id: string, reference: string): string | null {
    const overrideKey = `portableHost:directoryOverride:session:${id}`
    const override = this.getSetting(overrideKey)
    if (override !== null) return override
    const legacyKey = `portableHost:directory:session:${id}`
    const mapping = this.getSetting(legacyKey)
    if (mapping === null) return null
    // Older builds wrote a host binding even when authorization followed the shared reference.
    const followsShared = isPortableDirectoryReference(mapping) && (mapping === reference || !!this.db.prepare(
      'SELECT 1 FROM portable_session_directory_history WHERE session_id = ? AND reference = ?').get(id, mapping))
    if (!followsShared) this.setSetting(overrideKey, mapping)
    this.db.prepare('DELETE FROM host.settings WHERE key = ?').run(legacyKey)
    return followsShared ? null : mapping
  }

  bindPortableSessionDirectory(id: string, reference: string, directory: string): void {
    if (!this.portable) return
    const overrideKey = `portableHost:directoryOverride:session:${id}`
    const selected = this.localDirectoryReference(directory)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const remove = this.db.prepare('DELETE FROM host.settings WHERE key = ?')
      remove.run(`portableHost:directory:session:${id}`)
      if (isPortableDirectoryReference(reference) && selected === reference) remove.run(overrideKey)
      else this.setSetting(overrideKey, selected)
      this.setSetting(`portableHost:localEnabled:${id}`, '1')
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  portableSessionDirectoryReference(id: string, reference: string, directory: string | null): string {
    if (!this.portable || !directory) return reference
    const mapping = this.portableSessionDirectoryMapping(id, reference)
    const next = this.localDirectoryReference(directory)
    if (next === (mapping ?? reference)) return reference
    // Share navigation within the portable tree when the host follows the saved directory.
    // A directory explicitly relocated on this host remains a host-scoped choice.
    if (mapping === null && isPortableDirectoryReference(reference) && isPortableDirectoryReference(next)) {
      return next
    }
    this.setSetting(`portableHost:directoryOverride:session:${id}`, next)
    return reference
  }

  saveWorkspaceProject(draft: WorkspaceProjectDraft): WorkspaceProject {
    const name = draft.name.trim()
    if (!name || name.length > 120) throw new Error('请输入 1–120 个字符的项目名称。')
    const previous = draft.id ? this.listWorkspaceProjects().find(item => item.id === draft.id) : null
    if (draft.id && !previous) throw new Error('项目不存在，请重新选择。')
    const project: WorkspaceProject = {
      id: previous?.id ?? randomUUID(), name, directory: draft.directory.trim(), createdAt: previous?.createdAt ?? Date.now()
    }
    const directory = this.localDirectoryReference(project.directory)
    const previousReference = previous ? this.projectDirectoryReference(project.id) : ''
    const changedDirectory = !previous || project.directory !== previous.directory
    const updateReference = !this.portable || !previous || (changedDirectory && !previous.needsDirectory &&
      (!directory || isPortableDirectoryReference(directory)))
    const reference = updateReference ? directory : previousReference
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (this.portable && changedDirectory) {
        const key = `portableHost:directory:project:${project.id}`
        if (directory !== reference || (directory && !isPortableDirectoryReference(directory))) this.setSetting(key, directory)
        else this.db.prepare('DELETE FROM host.settings WHERE key = ?').run(key)
      }
      this.db.prepare(`INSERT INTO workspace_projects (id, name, directory, created_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, directory = excluded.directory`)
        .run(project.id, project.name, reference, project.createdAt)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return this.listWorkspaceProjects().find(item => item.id === project.id)!
  }

  /** Null means never saved; an explicitly cleared project note stays empty. */
  getWorkspaceProjectNote(id: string): string | null {
    const row = this.db.prepare('SELECT terminal_notes FROM workspace_projects WHERE id = ?').get(id) as
      { terminal_notes: string | null } | undefined
    return row?.terminal_notes ?? null
  }

  setWorkspaceProjectNote(id: string, text: string): void {
    const result = this.db.prepare('UPDATE workspace_projects SET terminal_notes = ? WHERE id = ?').run(text, id)
    if (Number(result.changes) === 0) throw new Error('项目不存在，请重新选择。')
  }

  /** Seed an old project from its most recently saved directory note, retaining the originals. */
  inheritWorkspaceProjectNote(id: string, targets: Array<{ scope: 'local' | 'ssh'; hostId: string; directory: string }>): boolean {
    if (this.getWorkspaceProjectNote(id) !== null) return false
    let latest: { note: string; updated_at: number } | undefined
    const lookup = this.db.prepare('SELECT note, updated_at FROM terminal_directory_notes WHERE machine_scope = ? AND host_id = ? AND directory_key = ?')
    for (const target of targets) {
      const key = this.directoryNoteKey(target.scope, target.directory)
      if (!target.hostId || !key) continue
      const row = lookup.get(target.scope, target.hostId, key) as { note: string; updated_at: number } | undefined
      if (row && (!latest || row.updated_at > latest.updated_at)) latest = row
    }
    if (!latest) return false
    this.setWorkspaceProjectNote(id, latest.note)
    return true
  }

  projectNoteLinkCount(id: string): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM terminal_note_account_links WHERE owner_key = ?')
      .get(JSON.stringify(['project', id]))
    return Number(row!.n)
  }

  removeWorkspaceProject(id: string): boolean {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('UPDATE managed_sessions SET workspace_project_id = NULL WHERE workspace_project_id = ?').run(id)
      this.db.prepare('DELETE FROM terminal_note_account_links WHERE owner_key = ?').run(JSON.stringify(['project', id]))
      const result = this.db.prepare('DELETE FROM workspace_projects WHERE id = ?').run(id)
      this.db.exec('COMMIT')
      return Number(result.changes) > 0
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  conversationTitle(id: string): string {
    const row = this.db.prepare('SELECT url, title FROM conversations WHERE id = ?').get(id) as { url: string; title: string } | undefined
    return row ? normalizeConversationTitle(row.url, row.title) : ''
  }

  listManagedSessions(): ManagedSessionRecord[] {
    const rows = this.db
      .prepare(`SELECT ${MANAGED_SESSION_COLUMNS} FROM managed_sessions WHERE archived_at IS NULL ORDER BY created_at ASC`)
      .all() as unknown as ManagedSessionRow[]
    return rows.map(mapManagedSessionRow)
  }

  listArchivedManagedSessions(): ManagedSessionRecord[] {
    const rows = this.db
      .prepare(`SELECT ${MANAGED_SESSION_COLUMNS} FROM managed_sessions WHERE archived_at IS NOT NULL ORDER BY archived_at DESC, updated_at DESC`)
      .all() as unknown as ManagedSessionRow[]
    return rows.map(mapManagedSessionRow)
  }

  getManagedSession(id: string): ManagedSessionRecord | null {
    const row = this.db
      .prepare(`SELECT ${MANAGED_SESSION_COLUMNS} FROM managed_sessions WHERE id = ?`)
      .get(id) as unknown as ManagedSessionRow | undefined
    return row ? mapManagedSessionRow(row) : null
  }

  setManagedSessionGroupId(id: string, groupId: string | null): void {
    this.db.prepare('UPDATE managed_sessions SET group_id = ?, updated_at = ? WHERE id = ?').run(groupId, Date.now(), id)
  }

  upsertManagedSession(record: Omit<ManagedSessionRecord, 'updatedAt'>): void {
    const now = Date.now()
    this.db
      .prepare(
        `INSERT INTO managed_sessions (id, title, url, conversation_id, platform_id, claude_workspace, gemini_workspace, deepseek_workspace, chatgpt_workspace, aistudio_workspace, workspace_project_id, group_id, paused, prompt_injection_enabled, local_cwd, ssh_host_id, ssh_attached, ssh_reconnect, ssh_cwd, send_delay_seconds, send_delay_customized, primary_terminal_role, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title,
           url = excluded.url,
           conversation_id = excluded.conversation_id,
           platform_id = excluded.platform_id,
           claude_workspace = excluded.claude_workspace,
           gemini_workspace = excluded.gemini_workspace,
           deepseek_workspace = excluded.deepseek_workspace,
           chatgpt_workspace = excluded.chatgpt_workspace,
           aistudio_workspace = excluded.aistudio_workspace,
           workspace_project_id = excluded.workspace_project_id,
           group_id = COALESCE(excluded.group_id, managed_sessions.group_id),
           paused = excluded.paused,
           prompt_injection_enabled = excluded.prompt_injection_enabled,
           local_cwd = excluded.local_cwd,
           ssh_host_id = excluded.ssh_host_id,
           ssh_attached = excluded.ssh_attached,
           ssh_reconnect = excluded.ssh_reconnect,
           ssh_cwd = excluded.ssh_cwd,
           send_delay_seconds = excluded.send_delay_seconds,
           send_delay_customized = excluded.send_delay_customized,
           primary_terminal_role = excluded.primary_terminal_role,
           updated_at = excluded.updated_at`
      )
      .run(
        record.id,
        record.title,
        record.url,
        record.conversationId,
        record.platformId,
        record.claudeWorkspace ?? null,
        record.geminiWorkspace ?? null,
        record.deepseekWorkspace ?? null,
        record.chatgptWorkspace ?? null,
        record.aistudioWorkspace ?? null,
        record.projectId ?? null,
        record.groupId ?? null,
        record.paused ? 1 : 0,
        record.promptInjectionEnabled ? 1 : 0,
        record.localCwd,
        record.sshHostId,
        record.sshAttached ? 1 : 0,
        record.sshReconnect ? 1 : 0,
        record.sshCwd,
        record.sendDelaySeconds,
        record.sendDelayCustomized === undefined ? null : record.sendDelayCustomized ? 1 : 0,
        normalizeTerminalRole(record.primaryTerminalRole),
        record.createdAt,
        now
      )
  }

  listMountedTerminals(sessionId: string): MountedTerminalRecord[] {
    const rows = this.db.prepare(
      `SELECT session_id, terminal_id, role, kind, local_cwd, ssh_host_id, ssh_attached, ssh_reconnect, ssh_cwd, web2term_binding, send_delay_seconds, send_delay_customized, sort_order, created_at, updated_at
         FROM session_mounted_terminals
        WHERE session_id = ?
        ORDER BY sort_order ASC, created_at ASC`
    ).all(sessionId) as unknown as Array<{
      session_id: string
      terminal_id: string
      role: string
      kind: string
      local_cwd: string
      ssh_host_id: string
      ssh_attached: number
      ssh_reconnect: number
      ssh_cwd: string
      web2term_binding: string
      send_delay_seconds: number
      send_delay_customized: number | null
      sort_order: number
      created_at: number
      updated_at: number
    }>
    return rows
      .filter((row): row is typeof row & { kind: MountedTerminalKind } => row.kind === 'local' || row.kind === 'ssh' || row.kind === 'web2term')
      .map(row => ({
        sessionId: row.session_id,
        terminalId: row.terminal_id,
        role: normalizeTerminalRole(row.role),
        kind: row.kind,
        localCwd: row.local_cwd,
        sshHostId: row.ssh_host_id,
        sshAttached: row.ssh_attached !== 0,
        sshReconnect: row.ssh_reconnect !== 0,
        sshCwd: row.ssh_cwd,
        web2termBinding: row.web2term_binding,
        sendDelaySeconds: row.send_delay_seconds,
        sendDelayCustomized: row.send_delay_customized === null ? undefined : row.send_delay_customized !== 0,
        sortOrder: row.sort_order,
        createdAt: row.created_at,
        updatedAt: row.updated_at
      }))
  }

  upsertMountedTerminal(record: Omit<MountedTerminalRecord, 'updatedAt'>): void {
    const now = Date.now()
    this.db.prepare(
      `INSERT INTO session_mounted_terminals
         (session_id, terminal_id, role, kind, local_cwd, ssh_host_id, ssh_attached, ssh_reconnect, ssh_cwd, web2term_binding, send_delay_seconds, send_delay_customized, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(session_id, terminal_id) DO UPDATE SET
         role = excluded.role,
         kind = excluded.kind,
         local_cwd = excluded.local_cwd,
         ssh_host_id = excluded.ssh_host_id,
         ssh_attached = excluded.ssh_attached,
         ssh_reconnect = excluded.ssh_reconnect,
         ssh_cwd = excluded.ssh_cwd,
         web2term_binding = excluded.web2term_binding,
         send_delay_seconds = excluded.send_delay_seconds,
         send_delay_customized = excluded.send_delay_customized,
         sort_order = excluded.sort_order,
         updated_at = excluded.updated_at`
    ).run(
      record.sessionId,
      record.terminalId,
      normalizeTerminalRole(record.role),
      record.kind,
      record.localCwd,
      record.sshHostId,
      record.sshAttached ? 1 : 0,
      record.sshReconnect ? 1 : 0,
      record.sshCwd,
      record.web2termBinding,
      Math.max(0, Math.min(600, Math.round(record.sendDelaySeconds || 0))),
      record.sendDelayCustomized === undefined ? null : record.sendDelayCustomized ? 1 : 0,
      record.sortOrder,
      record.createdAt,
      now
    )
  }

  removeMountedTerminal(sessionId: string, terminalId: string): void {
    this.db.prepare('DELETE FROM session_mounted_terminals WHERE session_id = ? AND terminal_id = ?').run(sessionId, terminalId)
  }

  removeAllMountedTerminals(sessionId: string): void {
    this.db.prepare('DELETE FROM session_mounted_terminals WHERE session_id = ?').run(sessionId)
  }

  archiveManagedSession(id: string, archivedAt = Date.now()): boolean {
    const result = this.db
      .prepare('UPDATE managed_sessions SET archived_at = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL')
      .run(archivedAt, archivedAt, id)
    return Number(result.changes) > 0
  }

  unarchiveManagedSession(id: string, now = Date.now()): boolean {
    const result = this.db
      .prepare('UPDATE managed_sessions SET archived_at = NULL, updated_at = ? WHERE id = ? AND archived_at IS NOT NULL')
      .run(now, id)
    return Number(result.changes) > 0
  }

  removeManagedSession(id: string): void {
    this.scheduledTasks.removeSession(id)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('DELETE FROM focus_turns WHERE session_id = ?').run(id)
      this.db.prepare('DELETE FROM focus_drafts WHERE focus_draft_session_id(key) = ?').run(id)
      this.db.prepare('DELETE FROM background_tasks WHERE session_id = ?').run(id)
      this.db.prepare('DELETE FROM session_mounted_terminals WHERE session_id = ?').run(id)
      this.db.prepare('DELETE FROM managed_sessions WHERE id = ?').run(id)
      this.db.prepare('DELETE FROM settings WHERE key = ?').run(`unseenCompletedCount:${id}`)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    // Removing superseded turns re-includes their statistics in any conversation.
    this.contextUsage.invalidate()
  }

  /** Permanently delete an archived session and every local record owned solely by it. */
  purgeArchivedManagedSession(id: string): boolean {
    const attachmentPaths = new Set<string>()
    const purgedConversations: string[] = []
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const target = this.db
        .prepare(
          `SELECT id, conversation_id, claude_workspace, gemini_workspace, deepseek_workspace, chatgpt_workspace, aistudio_workspace, archived_at
             FROM managed_sessions WHERE id = ?`
        )
        .get(id) as unknown as (Pick<ManagedSessionRow, 'id' | 'conversation_id' | 'claude_workspace' | 'gemini_workspace' | 'deepseek_workspace' | 'chatgpt_workspace' | 'aistudio_workspace' | 'archived_at'> | undefined)
      if (!target || target.archived_at === null) {
        this.db.exec('ROLLBACK')
        return false
      }

      const candidateConversations = new Set<string>()
      collectWorkspaceConversationIds(target, candidateConversations)
      for (const row of this.db.prepare('SELECT DISTINCT conversation_id FROM focus_turns WHERE session_id = ?').all(id) as unknown as Array<{ conversation_id: string }>) {
        if (row.conversation_id) candidateConversations.add(row.conversation_id)
      }
      for (const row of this.db.prepare('SELECT DISTINCT conversation_id FROM autonomous_tasks WHERE session_id = ? AND conversation_id IS NOT NULL').all(id) as unknown as Array<{ conversation_id: string }>) {
        if (row.conversation_id) candidateConversations.add(row.conversation_id)
      }
      for (const row of this.db.prepare('SELECT DISTINCT conversation_id FROM computer_action_claims WHERE session_id = ?').all(id) as unknown as Array<{ conversation_id: string }>) {
        if (row.conversation_id) candidateConversations.add(row.conversation_id)
      }
      for (const row of this.db.prepare('SELECT payload FROM scheduled_tasks WHERE session_id = ?').all(id) as unknown as Array<{ payload: string }>) {
        const parsed = parseJsonValue(row.payload) as { owner?: { conversationId?: unknown } } | null
        if (typeof parsed?.owner?.conversationId === 'string' && parsed.owner.conversationId) {
          candidateConversations.add(parsed.owner.conversationId)
        }
      }

      const sessionSettingKeys = new Set<string>([
        `unseenCompletedCount:${id}`,
        `web2termSession:${id}`,
        `focusConversationReview:${id}`,
        `conversationCompaction:${id}`
      ])
      const reviewRow = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(`focusConversationReview:${id}`) as { value: string } | undefined
      const reviewItems = parseJsonValue(reviewRow?.value)
      if (Array.isArray(reviewItems)) {
        for (const item of reviewItems) {
          const cid = (item as { owner?: { conversationId?: unknown } } | null)?.owner?.conversationId
          if (typeof cid === 'string' && cid) candidateConversations.add(cid)
        }
      }

      const compactionJobIds = new Set<string>()
      const compactionPrefix = `conversationCompaction:${id}:`
      const compactionRows = this.db
        .prepare('SELECT key, value FROM settings WHERE key = ? OR substr(key, 1, length(?)) = ?')
        .all(`conversationCompaction:${id}`, compactionPrefix, compactionPrefix) as unknown as Array<{ key: string; value: string }>
      for (const row of compactionRows) {
        sessionSettingKeys.add(row.key)
        const job = parseJsonValue(row.value) as { state?: { id?: unknown; owner?: { platformId?: unknown; conversationId?: unknown } }; handoffUrl?: unknown } | null
        if (typeof job?.state?.id === 'string' && job.state.id) compactionJobIds.add(job.state.id)
        if (typeof job?.state?.owner?.conversationId === 'string' && job.state.owner.conversationId) {
          candidateConversations.add(job.state.owner.conversationId)
        }
        if (typeof job?.state?.owner?.platformId === 'string' && typeof job?.handoffUrl === 'string') {
          const handoff = selectionQuestionConversation(job.state.owner.platformId, job.handoffUrl)
          if (handoff?.id) candidateConversations.add(handoff.id)
        }
      }

      const dotPrefix = `dotActiveConversation:[${JSON.stringify(id)},`
      for (const row of this.db.prepare('SELECT key, value FROM settings WHERE substr(key, 1, length(?)) = ?').all(dotPrefix, dotPrefix) as unknown as Array<{ key: string; value: string }>) {
        sessionSettingKeys.add(row.key)
        const parsedKey = parseJsonValue(row.key.slice('dotActiveConversation:'.length))
        if (Array.isArray(parsedKey) && typeof parsedKey[2] === 'string' && parsedKey[2]) candidateConversations.add(parsedKey[2])
        if (row.value) candidateConversations.add(row.value)
      }

      const draftBase = `conversationTools:["draft",${JSON.stringify(id)}`
      for (const row of this.db.prepare('SELECT key FROM settings WHERE substr(key, 1, length(?)) = ?').all(draftBase, draftBase) as unknown as Array<{ key: string }>) {
        const nextChar = row.key[draftBase.length]
        if (nextChar === ',' || nextChar === ']') sessionSettingKeys.add(row.key)
      }

      const sharedConversations = new Set<string>()
      const otherSessions = this.db
        .prepare(
          `SELECT conversation_id, claude_workspace, gemini_workspace, deepseek_workspace, chatgpt_workspace, aistudio_workspace
             FROM managed_sessions WHERE id != ?`
        )
        .all(id) as unknown as Array<Pick<ManagedSessionRow, 'conversation_id' | 'claude_workspace' | 'gemini_workspace' | 'deepseek_workspace' | 'chatgpt_workspace' | 'aistudio_workspace'>>
      for (const other of otherSessions) collectWorkspaceConversationIds(other, sharedConversations)
      for (const row of this.db.prepare('SELECT payload FROM scheduled_tasks WHERE session_id != ?').all(id) as unknown as Array<{ payload: string }>) {
        const parsed = parseJsonValue(row.payload) as { owner?: { conversationId?: unknown } } | null
        if (typeof parsed?.owner?.conversationId === 'string' && parsed.owner.conversationId) {
          sharedConversations.add(parsed.owner.conversationId)
        }
      }
      const sharedInFocus = this.db.prepare('SELECT 1 FROM focus_turns WHERE session_id != ? AND conversation_id = ? LIMIT 1')
      const sharedInTasks = this.db.prepare('SELECT 1 FROM autonomous_tasks WHERE session_id != ? AND conversation_id = ? LIMIT 1')
      const sharedInClaims = this.db.prepare('SELECT 1 FROM computer_action_claims WHERE session_id != ? AND conversation_id = ? LIMIT 1')
      for (const cid of candidateConversations) {
        if (sharedConversations.has(cid)) continue
        if (sharedInFocus.get(id, cid) || sharedInTasks.get(id, cid) || sharedInClaims.get(id, cid)) {
          sharedConversations.add(cid)
        }
      }

      const exclusiveConversations = new Set<string>(
        [...candidateConversations].filter(cid => !sharedConversations.has(cid))
      )

      const continuationPrefix = 'conversationContinuation:'
      const continuationRows = this.db
        .prepare('SELECT key, value FROM settings WHERE substr(key, 1, length(?)) = ?')
        .all(continuationPrefix, continuationPrefix) as unknown as Array<{ key: string; value: string }>
      const parsedContinuations = continuationRows.flatMap(row => {
        const parsedKey = parseJsonValue(row.key.slice(continuationPrefix.length))
        const targetCid = Array.isArray(parsedKey) && typeof parsedKey[1] === 'string' ? parsedKey[1] : null
        if (!targetCid) return []
        const value = parseJsonValue(row.value) as { jobId?: unknown; source?: { conversationId?: unknown } } | null
        return [{
          key: row.key,
          targetCid,
          sourceCid: typeof value?.source?.conversationId === 'string' ? value.source.conversationId : null,
          jobId: typeof value?.jobId === 'string' ? value.jobId : null
        }]
      })

      // Keep any ancestor conversation or snapshot still referenced by another session's continuation lineage.
      let changed = true
      while (changed) {
        changed = false
        for (const entry of parsedContinuations) {
          if (exclusiveConversations.has(entry.targetCid)) continue
          if (entry.sourceCid && exclusiveConversations.delete(entry.sourceCid)) changed = true
        }
      }
      const protectedJobIds = new Set<string>()
      for (const entry of parsedContinuations) {
        if (exclusiveConversations.has(entry.targetCid)) {
          if (entry.jobId) compactionJobIds.add(entry.jobId)
          sessionSettingKeys.add(entry.key)
        } else if (entry.jobId) {
          protectedJobIds.add(entry.jobId)
        }
      }

      // Delete session-owned rows inside the outer transaction.
      this.scheduledTasks.deleteSessionRows(id)
      this.db.prepare('DELETE FROM focus_turns WHERE session_id = ?').run(id)
      this.db.prepare('DELETE FROM focus_drafts WHERE focus_draft_session_id(key) = ?').run(id)
      this.db.prepare('DELETE FROM portable_session_directory_history WHERE session_id = ?').run(id)
      this.db.prepare('DELETE FROM background_tasks WHERE session_id = ?').run(id)
      this.db.prepare('DELETE FROM computer_observations WHERE execution_id IN (SELECT execution_id FROM computer_action_claims WHERE session_id = ?)').run(id)
      this.db.prepare('DELETE FROM computer_actions WHERE execution_id IN (SELECT execution_id FROM computer_action_claims WHERE session_id = ?)').run(id)
      this.db.prepare('DELETE FROM computer_action_claims WHERE session_id = ?').run(id)
      this.db.prepare('DELETE FROM autonomous_tasks WHERE session_id = ?').run(id)
      this.db.prepare('DELETE FROM session_mounted_terminals WHERE session_id = ?').run(id)
      this.db.prepare('DELETE FROM managed_sessions WHERE id = ?').run(id)

      const deleteSetting = this.db.prepare('DELETE FROM settings WHERE key = ?')
      for (const key of sessionSettingKeys) deleteSetting.run(key)
      for (const jobId of compactionJobIds) {
        if (!protectedJobIds.has(jobId)) deleteSetting.run(`compactionView:${jobId}`)
      }
      if (this.portable) {
        const deleteHostSetting = this.db.prepare('DELETE FROM host.settings WHERE key = ?')
        for (const key of [
          `portableHost:directoryOverride:session:${id}`,
          `portableHost:directory:session:${id}`,
          `portableHost:localEnabled:${id}`,
          `portableHost:paused:${id}`,
          `portableHost:sshReconnect:${id}`,
          `portableHost:deviceReconnect:${id}`
        ]) deleteHostSetting.run(key)
      }

      if (exclusiveConversations.size > 0) {
        const findAttachments = this.db.prepare(
          `SELECT DISTINCT storage_path FROM message_attachments
            WHERE message_id IN (SELECT id FROM conversation_messages WHERE conversation_id = ?)`
        )
        const deleteAttachments = this.db.prepare(
          `DELETE FROM message_attachments
            WHERE message_id IN (SELECT id FROM conversation_messages WHERE conversation_id = ?)`
        )
        const deleteMessages = this.db.prepare('DELETE FROM conversation_messages WHERE conversation_id = ?')
        const deleteTurns = this.db.prepare('DELETE FROM focus_turns WHERE conversation_id = ?')
        const deleteUsage = this.db.prepare('DELETE FROM context_usage WHERE conversation_id = ?')
        const deleteRecent = this.db.prepare('DELETE FROM recent_command_json WHERE conversation_id = ?')
        const deleteExecutions = this.db.prepare('DELETE FROM executions WHERE conversation_id = ?')
        const deleteConversation = this.db.prepare('DELETE FROM conversations WHERE id = ?')
        for (const cid of exclusiveConversations) {
          for (const row of findAttachments.all(cid) as unknown as Array<{ storage_path: string }>) {
            attachmentPaths.add(row.storage_path)
          }
          deleteAttachments.run(cid)
          deleteMessages.run(cid)
          deleteTurns.run(cid)
          deleteUsage.run(cid)
          deleteRecent.run(cid)
          deleteExecutions.run(cid)
          deleteConversation.run(cid)
          purgedConversations.push(cid)
        }

        const convToolsPrefix = 'conversationTools:["conversation",'
        for (const row of this.db.prepare('SELECT key FROM settings WHERE substr(key, 1, length(?)) = ?').all(convToolsPrefix, convToolsPrefix) as unknown as Array<{ key: string }>) {
          const rest = row.key.slice('conversationTools:'.length)
          const endBracket = rest.indexOf(']')
          if (endBracket < 0) continue
          const parsedKey = parseJsonValue(rest.slice(0, endBracket + 1))
          if (Array.isArray(parsedKey) && typeof parsedKey[2] === 'string' && exclusiveConversations.has(parsedKey[2])) {
            deleteSetting.run(row.key)
          }
        }
      }

      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }

    this.contextUsage.invalidate()
    for (const cid of purgedConversations) this.touchExecutions(cid)
    this.removeOrphanedAttachmentFiles(attachmentPaths)
    return true
  }
  /* ---------------- platform accounts ---------------- */

  private platformAccountLabel(platformId: AccountPlatformId): string {
    return ACCOUNT_PLATFORMS[platformId].label
  }

  private ensurePlatformAccountSeeded(platformId: AccountPlatformId): void {
    const exists = this.db.prepare('SELECT 1 AS ok FROM platform_accounts WHERE platform_id = ? LIMIT 1').get(platformId)
    if (exists) return
    const now = Date.now()
    this.db.prepare(
      `INSERT OR IGNORE INTO platform_accounts (platform_id, id, label, has_quota, sort_order, created_at, updated_at)
       VALUES (?, 'default', '默认账号', 1, 0, ?, ?)`
    ).run(platformId, now, now)
  }

  listPlatformAccountRecords(platformId: AccountPlatformId): PlatformAccount[] {
    this.ensurePlatformAccountSeeded(platformId)
    const rows = this.db.prepare(
      `SELECT a.id, a.label, a.has_quota, s.value AS cleanup_pending FROM platform_accounts a
       LEFT JOIN settings s ON s.key = 'cleanup.platformAccount.' || a.platform_id || '.' || a.id
       WHERE a.platform_id = ? ORDER BY a.sort_order ASC, a.created_at ASC`
    ).all(platformId)
    return rows.map(row => ({
      id: String(row.id),
      label: String(row.label),
      hasQuota: row.has_quota !== 0,
      ...(row.cleanup_pending === '1' && { cleanupPending: true })
    }))
  }

  savePlatformAccountRecord(platformId: AccountPlatformId, account: PlatformAccount): void {
    this.ensurePlatformAccountSeeded(platformId)
    const now = Date.now()
    const nextOrder = (this.db.prepare(
      'SELECT COALESCE(MAX(sort_order), 0) + 1 AS next_order FROM platform_accounts WHERE platform_id = ?'
    ).get(platformId) as { next_order: number }).next_order
    this.db.prepare(
      `INSERT INTO platform_accounts (platform_id, id, label, has_quota, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(platform_id, id) DO UPDATE SET
         label = excluded.label,
         has_quota = excluded.has_quota,
         updated_at = excluded.updated_at`
    ).run(platformId, account.id, account.label, account.hasQuota === false ? 0 : 1, nextOrder, now, now)
  }

  removePlatformAccountRecord(platformId: AccountPlatformId, accountId: string): PlatformAccount[] {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const accounts = this.listPlatformAccountRecords(platformId)
      if (!accounts.some(account => account.id === accountId)) {
        throw new Error(`${this.platformAccountLabel(platformId)} 账号不可用。`)
      }
      if (!canRemovePlatformAccount(accounts, accountId)) {
        throw new Error('至少保留一个可用账号，请先添加其他账号后再删除。')
      }
      this.db.prepare('DELETE FROM platform_accounts WHERE platform_id = ? AND id = ?').run(platformId, accountId)
      this.db.prepare('DELETE FROM settings WHERE key = ?').run(`cleanup.platformAccount.${platformId}.${accountId}`)
      if (this.portable) this.db.prepare('INSERT OR IGNORE INTO deleted_platform_accounts VALUES (?, ?)').run(platformId, accountId)
      const remaining = this.listPlatformAccountRecords(platformId)
      this.db.exec('COMMIT')
      return remaining
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  deletedPlatformAccounts(): Array<{ platformId: AccountPlatformId; accountId: string }> {
    if (!this.portable) return []
    const rows = this.db.prepare('SELECT platform_id AS platformId, account_id AS accountId FROM deleted_platform_accounts')
      .all() as Array<{ platformId: AccountPlatformId; accountId: string }>
    return rows.filter(({ platformId, accountId }) => this.getSetting(`portableHost:accountCleared:${platformId}:${accountId}`) !== '1')
  }

  setPlatformAccountQuotaRecord(platformId: AccountPlatformId, accountId: string, hasQuota: boolean): PlatformAccount[] {
    this.ensurePlatformAccountSeeded(platformId)
    const result = this.db.prepare(
      'UPDATE platform_accounts SET has_quota = ?, updated_at = ? WHERE platform_id = ? AND id = ?'
    ).run(hasQuota ? 1 : 0, Date.now(), platformId, accountId)
    if (Number(result.changes) === 0) throw new Error(`${this.platformAccountLabel(platformId)} 账号不可用。`)
    return this.listPlatformAccountRecords(platformId)
  }

  /* ---------------- settings ---------------- */

  initializeFocusDrafts(entries: Array<[string, string]>, scanned = true): FocusDraftSnapshot {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const sessionIds = (this.db.prepare('SELECT id FROM managed_sessions').all() as Array<{ id: string }>).map(row => row.id)
      const sessions = new Set(sessionIds)
      const insert = this.db.prepare('INSERT OR IGNORE INTO focus_drafts (key, value) VALUES (?, ?)')
      for (const [key, value] of entries) {
        const sessionId = focusDraftSessionId(key)
        if (sessionId && sessions.has(sessionId)) insert.run(key, value)
      }
      if (scanned) this.setSetting('focusDraftsMigrated', '1')
      const saved = this.db.prepare('SELECT key, value FROM focus_drafts').all() as Array<{ key: string; value: string }>
      this.db.exec('COMMIT')
      return { entries: saved.map(({ key, value }) => [key, value]), sessionIds }
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  portableImportBlocker(): PortableImportBlocker | null {
    if (!this.portable || this.db.prepare(`SELECT 1 FROM workspace_projects
      UNION ALL SELECT 1 FROM managed_sessions UNION ALL SELECT 1 FROM conversations
      UNION ALL SELECT 1 FROM focus_drafts WHERE value <> '' AND (value <> '[]' OR key NOT GLOB 'focus-chat.skills.*')
      UNION ALL SELECT 1 FROM platform_accounts WHERE id != 'default'
      UNION ALL SELECT 1 FROM ssh_hosts UNION ALL SELECT 1 FROM mysql_connections
      UNION ALL SELECT 1 FROM redis_connections UNION ALL SELECT 1 FROM nacos_connections
      UNION ALL SELECT 1 FROM terminal_directory_notes UNION ALL SELECT 1 FROM scheduled_tasks
      UNION ALL SELECT 1 FROM background_tasks UNION ALL SELECT 1 FROM deleted_platform_accounts LIMIT 1`).get() ||
        readdirSync(this.attachmentsDir).length || readdirSync(join(dirname(this.attachmentsDir), 'exports')).length) return 'content'
    // Startup creates migration markers and default accounts. Explicit preferences live in main.settings.
    if (this.db.prepare(`SELECT 1 FROM main.settings
      WHERE key NOT IN ('platformAccountsMigrated', 'focusDraftsMigrated', 'workspaceSessionId')
        AND NOT (value = '' AND (key GLOB 'web2termSession:*' OR key GLOB 'conversationCompaction:*'))
      UNION ALL SELECT 1 FROM platform_accounts WHERE id = 'default' AND (label <> '默认账号' OR has_quota <> 1) LIMIT 1`).get()) return 'settings'
    return null
  }

  canImportPortableWorkspace(): boolean {
    return this.portableImportBlocker() === null
  }

  writeFocusDraft(key: string, value: string): boolean {
    return Number(this.db.prepare(`INSERT INTO focus_drafts (key, value)
      SELECT ?, ? FROM managed_sessions WHERE id = focus_draft_session_id(?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, value, key).changes) !== 0
  }

  getSetting(key: string): string | null {
    const table = this.portable && isPortableHostSetting(key) ? 'host.settings' : 'main.settings'
    const row = this.db.prepare(`SELECT value FROM ${table} WHERE key = ?`).get(key) as
      | { value: string }
      | undefined
    const value = row?.value ?? null
    if (this.portable && (isPortableProxySetting(key) || key.startsWith('credential:nacos-url:')) && value?.startsWith('dpapi:')) {
      try { return safeStorage.decryptString(Buffer.from(value.slice(6), 'base64')) }
      catch {
        console.warn('[portable] a connection needs reauthorization')
        return null
      }
    }
    return value
  }

  setSetting(key: string, value: string): void {
    const table = this.portable && isPortableHostSetting(key) ? 'host.settings' : 'main.settings'
    let stored = value
    if (this.portable && ((isPortableProxySetting(key) && value.includes('@')) || (value && key.startsWith('credential:nacos-url:')))) {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('系统加密不可用，无法保存带凭据的地址。')
      stored = 'dpapi:' + safeStorage.encryptString(value).toString('base64')
    }
    this.db
      .prepare(
        `INSERT INTO ${table} (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE value IS NOT excluded.value`
      )
      .run(key, stored)
  }

  /** Keep a backend address and its encrypted login in the same commit. */
  setSettings(values: Record<string, string>): void {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const [key, value] of Object.entries(values)) this.setSetting(key, value)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  migrateThemeBackgroundFiles(keys: readonly string[], writeFile: (dataUrl: string) => string): void {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const key of keys) {
        const value = this.getSetting(key)
        if (value?.startsWith('data:')) this.setSetting(key, writeFile(value))
      }
      const legacy = this.db.prepare("SELECT id, palette, file_name, last_used_at FROM theme_background_history WHERE file_name LIKE 'data:%' LIMIT 8")
      const find = this.db.prepare('SELECT id FROM theme_background_history WHERE palette = ? AND sha256 = ? AND id != ?')
      const reuse = this.db.prepare('UPDATE theme_background_history SET last_used_at = MAX(last_used_at, ?) WHERE id = ?')
      const update = this.db.prepare('UPDATE theme_background_history SET file_name = ?, sha256 = ? WHERE id = ?')
      const remove = this.db.prepare('DELETE FROM theme_background_history WHERE id = ?')
      for (;;) {
        const rows = legacy.all() as Array<{ id: string; palette: string; file_name: string; last_used_at: number }>
        if (!rows.length) break
        for (const row of rows) {
          const fileName = writeFile(row.file_name)
          const sha256 = fileName.slice(0, 64)
          const existing = find.get(row.palette, sha256, row.id) as { id: string } | undefined
          if (existing) {
            reuse.run(row.last_used_at, existing.id)
            remove.run(row.id)
          } else {
            update.run(fileName, sha256, row.id)
          }
        }
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private upsertThemeBackgroundHistory(palette: string, fileName: string, now: number, maxItems: number): void {
    const limit = Math.max(1, Math.floor(maxItems))
    const sha256 = fileName.slice(0, 64)
    const maxRow = this.db.prepare(
      'SELECT MAX(last_used_at) AS max_used FROM theme_background_history WHERE palette = ?'
    ).get(palette) as { max_used: number | null } | undefined
    const usedAt = Math.max(now, (maxRow?.max_used ?? 0) + 1)
    const existing = this.db.prepare(
      'SELECT id FROM theme_background_history WHERE palette = ? AND sha256 = ?'
    ).get(palette, sha256) as { id: string } | undefined
    if (existing) {
      this.db.prepare(
        'UPDATE theme_background_history SET file_name = ?, last_used_at = ? WHERE id = ?'
      ).run(fileName, usedAt, existing.id)
    } else {
      this.db.prepare(
        'INSERT INTO theme_background_history (id, palette, sha256, file_name, last_used_at) VALUES (?, ?, ?, ?, ?)'
      ).run(randomUUID(), palette, sha256, fileName, usedAt)
    }
    this.db.prepare(
      `DELETE FROM theme_background_history
       WHERE palette = ? AND id NOT IN (
         SELECT id FROM theme_background_history
         WHERE palette = ?
         ORDER BY last_used_at DESC
         LIMIT ?
       )`
    ).run(palette, palette, limit)
  }

  /** Record a background in a theme's history without changing the active setting. */
  recordThemeBackgroundHistory(palette: string, fileName: string, now: number, maxItems: number): void {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.upsertThemeBackgroundHistory(palette, fileName, now, maxItems)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  /** Atomically save a theme's active background and promote it to the front of that theme's history. */
  setThemeBackground(settingKey: string, palette: string, fileName: string, now: number, maxItems: number): void {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.setSetting(settingKey, fileName)
      this.upsertThemeBackgroundHistory(palette, fileName, now, maxItems)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  listThemeBackgroundHistory(palette: string, limit: number): Array<{ id: string; palette: string; fileName: string; lastUsedAt: number }> {
    const capped = Math.floor(limit)
    if (capped <= 0) return []
    const rows = this.db.prepare(
      `SELECT id, palette, file_name, last_used_at
       FROM theme_background_history
       WHERE palette = ?
       ORDER BY last_used_at DESC
       LIMIT ?`
    ).all(palette, capped) as unknown as Array<{ id: string; palette: string; file_name: string; last_used_at: number }>
    return rows.map(row => ({ id: row.id, palette: row.palette, fileName: row.file_name, lastUsedAt: row.last_used_at }))
  }

  removeThemeBackgroundHistory(palette: string, id: string): void {
    this.db.prepare('DELETE FROM theme_background_history WHERE palette = ? AND id = ?').run(palette, id)
  }

  close(): void {
    this.db.close()
  }
}
