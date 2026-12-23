// Isolated offline tests only: no Electron, user database, shell, or network.
// Run with Node.js 22.12+ using: node --experimental-sqlite --test tests/group-sync.test.mjs
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const compile = source => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX }
}).outputText

function loadTs(relativePath, deps = {}, globals = {}) {
  const exports = {}
  const module = { exports }
  const code = compile(readFileSync(new URL(relativePath, import.meta.url), 'utf8'))
  new Script(code, { filename: relativePath }).runInNewContext({
    exports,
    module,
    Date,
    Math,
    Map,
    Set,
    JSON,
    Number,
    String,
    Array,
    Object,
    Error,
    Promise,
    AbortController,
    AbortSignal,
    RegExp,
    Buffer,
    console: { log() {}, info() {}, warn() {}, error() {}, debug() {} },
    structuredClone,
    ...globals,
    require(name) {
      if (Object.hasOwn(deps, name)) return deps[name]
      if (name === 'node:crypto') return { createHash, randomUUID }
      if (name === 'node:fs') return { mkdirSync, rmSync, writeFileSync }
      if (name === 'node:os') return os
      if (name === 'node:path') return path
      throw new Error('Unexpected test dependency: ' + name)
    }
  })
  return module.exports
}

const groupChat = loadTs('../src/shared/group-chat.ts')
const groupRoleSync = loadTs('../src/shared/group-role-sync.ts')
const platformAccounts = loadTs('../src/shared/platform-accounts.ts')
const coordinators = loadTs('../src/main/group-coordinators.ts')
const replyLogMod = loadTs('../src/main/reply-log.ts', {}, {
  require(name) {
    if (name === 'node:fs') return { appendFileSync() {}, mkdirSync() {} }
    if (name === 'node:os') return os
    if (name === 'node:path') return path
    throw new Error('Unexpected dep: ' + name)
  }
})
const groupStoreMod = loadTs('../src/main/group-store.ts', { '../shared/group-chat': groupChat })
const groupManagerMod = loadTs('../src/main/group-manager.ts', {
  '../shared/group-chat': groupChat,
  '../shared/group-role-sync': groupRoleSync,
  '../shared/platform-accounts': platformAccounts,
  './group-store': groupStoreMod
})

const { AccountSendCoordinator, ResourceLeaseCoordinator } = coordinators
const { GroupStore } = groupStoreMod
const { GroupManager } = groupManagerMod
const { replyDiagnosticMetadata } = replyLogMod
const tick = () => new Promise(resolve => setImmediate(resolve))

function createLegacyDb() {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE managed_sessions (
      id TEXT PRIMARY KEY,
      group_id TEXT,
      archived_at INTEGER,
      updated_at INTEGER
    );
    CREATE TABLE agent_groups (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      workspace_project_id TEXT,
      default_agent_id TEXT,
      dispatch_mode TEXT NOT NULL DEFAULT 'mention',
      all_order TEXT NOT NULL DEFAULT 'parallel',
      max_relay_turns INTEGER NOT NULL DEFAULT 3,
      paused INTEGER NOT NULL DEFAULT 0,
      local_cwd TEXT NOT NULL DEFAULT '',
      ssh_host_id TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      archived_at INTEGER
    );
    CREATE TABLE group_agents (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL REFERENCES agent_groups(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      color TEXT NOT NULL DEFAULT '#2f81f7',
      role_prompt TEXT NOT NULL DEFAULT '',
      platform_id TEXT NOT NULL,
      account_id TEXT NOT NULL DEFAULT 'default',
      muted INTEGER NOT NULL DEFAULT 0,
      sync_direct_messages INTEGER NOT NULL DEFAULT 0,
      sync_task_results INTEGER NOT NULL DEFAULT 0,
      last_seen_group_seq INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE group_messages (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL REFERENCES agent_groups(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      sender_kind TEXT NOT NULL,
      sender_agent_id TEXT,
      sender_name TEXT NOT NULL DEFAULT '',
      sender_color TEXT NOT NULL DEFAULT '',
      sender_platform_id TEXT,
      target_agent_ids TEXT NOT NULL DEFAULT '[]',
      target_all INTEGER NOT NULL DEFAULT 0,
      reply_to_seq INTEGER,
      text TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'done',
      error TEXT NOT NULL DEFAULT '',
      sync_count INTEGER NOT NULL DEFAULT 0,
      executions_json TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE(group_id, seq)
    );
    INSERT INTO agent_groups (id, title, dispatch_mode, created_at, updated_at) VALUES ('g-legacy', '旧群', 'auto_relay', 1, 1);
    INSERT INTO group_messages (id, group_id, seq, sender_kind, sender_name, text, status, created_at, updated_at)
      VALUES ('m-legacy', 'g-legacy', 1, 'agent', 'A', '', 'working', 1, 1);
  `)
  return db
}

function createHarness() {
  const db = createLegacyDb()
  const store = new GroupStore(db)
  const runtimes = new Map()
  const snapshots = []
  let seq = 0

  const makeRuntime = ({ id, name, platformId = 'gemini', conversationId = 'conv-1', snapshot = null }) => {
    let groupId = null
    let currentConversationId = conversationId
    let currentSnapshot = snapshot
    const calls = { sent: [], detached: [], monitored: [], reloaded: 0, stopped: 0 }
    const runtime = {
      id,
      calls,
      setConversationId(next) { currentConversationId = next },
      setSnapshot(next) { currentSnapshot = next },
      getGroupId: () => groupId,
      setGroupId: next => { groupId = next },
      getTitle: () => name,
      getPlatformId: () => platformId,
      getAccountId: () => 'default',
      getConversationId: () => currentConversationId,
      getKind: () => 'local',
      getTarget: () => '本机',
      getCwd: () => 'C:\\repo',
      getLocalCwd: () => 'C:\\repo',
      getSshHostId: () => '',
      getProjectId: () => null,
      isLoaded: () => true,
      isBusy: () => false,
      isTaskRunning: () => false,
      isDisposed: () => false,
      listPendingExecutions: () => [],
      canApproveGroupExecution: () => false,
      getPendingQuestion: () => null,
      ensureLoadedForGroup: () => {},
      sendGroupTurn: async req => {
        calls.sent.push(req)
        return 'ok'
      },
      runExecutionFromGroup: async () => {},
      skipExecutionFromGroup: async () => {},
      answerQuestionFromGroup: async () => ({ installed: true, enabled: true, injectedCount: 0, lastSentText: null, pendingQuestion: null, taskStartedAt: null, taskFinishedAt: null }),
      cancelQuestionFromGroup: async () => ({ installed: true, enabled: true, injectedCount: 0, lastSentText: null, pendingQuestion: null, taskStartedAt: null, taskFinishedAt: null }),
      stopGroupGeneration: async () => { calls.stopped++; return 'ok' },
      detachGroupTurn: turnId => { calls.detached.push(turnId) },
      readGroupSyncSnapshot: async () => currentSnapshot,
      reloadGroupPageAndWait: async () => { calls.reloaded++; return true },
      attachGroupLateReplyMonitor: async (baseline, turnId) => { calls.monitored.push({ baseline, turnId }); return true },
      resetForGroup: async () => {},
      unloadChatPages: async () => {}
    }
    return runtime
  }

  const manager = new GroupManager({
    store,
    accountSendCoordinator: new AccountSendCoordinator(),
    resourceLeaseCoordinator: new ResourceLeaseCoordinator(),
    listAccounts: () => [{ id: 'default', label: '默认账号', cleanupPending: false }],
    listProjectNames: () => new Map(),
    getRuntime: id => runtimes.get(id),
    createMemberRuntime: ({ platformId, name }) => {
      const id = 'sess-' + (++seq)
      db.prepare('INSERT INTO managed_sessions (id, group_id, updated_at) VALUES (?, NULL, ?)').run(id, Date.now())
      const runtime = makeRuntime({ id, name, platformId, conversationId: 'conv-' + seq })
      runtimes.set(id, runtime)
      return runtime
    },
    getLastSlotBounds: () => null,
    archiveMemberSession: () => {},
    unarchiveMemberSession: () => {},
    purgeArchivedMemberSession: () => {},
    onGroupsChanged: () => {},
    onGroupSnapshotChanged: groupId => snapshots.push(groupId),
    onSessionsChanged: () => {}
  })

  return { db, store, runtimes, manager, snapshots }
}

test('legacy group_messages migrates sync anchor columns cleanly and marks stale active rows stopped', () => {
  const { store } = createHarness()
  const migrated = store.getMessage('m-legacy')
  assert.ok(migrated)
  assert.equal(migrated.status, 'stopped')
  assert.equal(migrated.conversationId, null)
  assert.equal(migrated.baselineReplyId, null)
  assert.equal(migrated.externalReplyId, null)
  assert.equal(migrated.expectedPromptHint, '')
})

test('reply-log whitelists reply-unconfirmed, late-reply-available, and send-check telemetry', () => {
  const unconfirmed = replyDiagnosticMetadata('gemini', {
    event: 'reply-unconfirmed',
    reason: 'send-unconfirmed',
    baselineReplyId: 'message-content-id-r_1234',
    sawStopButton: true,
    sawNewUserTurn: false,
    stopGoneAgeMs: 21500
  }, { viewId: 6, conversationId: '29c3650ea9ab698b', mainPendingQuestion: false, mainTaskPromptGeneration: 1 })
  assert.equal(unconfirmed?.event, 'reply-unconfirmed')
  assert.equal(unconfirmed?.reason, 'send-unconfirmed')
  assert.equal(unconfirmed?.baselineReplyId, 'message-content-id-r_1234')
  assert.equal(unconfirmed?.sawStopButton, true)
  assert.equal(unconfirmed?.sawNewUserTurn, false)
  assert.equal(unconfirmed?.stopGoneAgeMs, 21500)

  const late = replyDiagnosticMetadata('gemini', {
    event: 'late-reply-available',
    baselineReplyId: 'message-content-id-r_1234',
    messageId: 'message-content-id-r_5678'
  }, { viewId: 6, conversationId: '29c3650ea9ab698b', mainPendingQuestion: false })
  assert.equal(late?.event, 'late-reply-available')
  assert.equal(late?.messageId, 'message-content-id-r_5678')
})

test('syncMessageFromPage syncs single late reply in place without auto-handoff, and supports explicit handoff', async () => {
  const { manager, store, runtimes } = createHarness()
  const group = manager.createGroup({ title: '测试群', dispatchMode: 'auto_relay' })
  const coord = manager.addAgent(group.id, { name: '任务协调员', platformId: 'gemini' })
  const dev = manager.addAgent(group.id, { name: '开发工程师', platformId: 'claude' })
  const coordRuntime = runtimes.get(coord.sessionId)
  const devRuntime = runtimes.get(dev.sessionId)

  manager.sendUserMessage(group.id, { text: '@任务协调员 现在需要配置本地环境' })
  await tick()
  assert.equal(coordRuntime.calls.sent.length, 1)
  const sentTurnId = coordRuntime.calls.sent[0].groupTurnId
  manager.onAgentSendAnchored(coord.sessionId, sentTurnId, 'conv-1', 'r_prev')

  const pendingMsg = store.listMessages(group.id).find(m => m.senderAgentId === coord.id)
  assert.equal(pendingMsg.baselineReplyId, 'r_prev')
  assert.equal(pendingMsg.conversationId, 'conv-1')

  // Simulate late reply notice appearing after convergence/interruption
  manager.onAgentTurnStopped(coord.sessionId, sentTurnId, '发送未确认')
  manager.onAgentLateReplyAvailable(coord.sessionId, sentTurnId, 'conv-1', 'r_prev', 'r_new')
  assert.ok(manager.getSnapshot(group.id).syncNotices?.[pendingMsg.id])

  coordRuntime.setSnapshot({
    origin: 'https://gemini.google.com',
    path: '/app/conv-1',
    conversationId: 'conv-1',
    generating: 'idle',
    composerHasDraft: false,
    replyError: null,
    baselineFound: true,
    turnsAfterBaseline: [{
      assistantId: 'r_new',
      assistantText: '已完成分析。\n\n【交接】@开发工程师',
      userTextPreview: '现在需要配置本地环境',
      isGenerating: false,
      matchesPromptHint: true
    }],
    recentTurns: []
  })

  const res = await manager.syncMessageFromPage(group.id, pendingMsg.id)
  assert.equal(res.outcome, 'synced')
  assert.equal(res.syncedCount, 1)
  assert.equal(res.externalReplyId, 'r_new')
  assert.equal(res.canHandoff, true)
  // Must NOT auto-dispatch relay or auto-resend
  assert.equal(devRuntime.calls.sent.length, 0)
  const syncedMsg = store.getMessage(pendingMsg.id)
  assert.equal(syncedMsg.status, 'done')
  assert.equal(syncedMsg.externalReplyId, 'r_new')
  assert.equal(syncedMsg.error, '')
  assert.equal(manager.getSnapshot(group.id).syncNotices, undefined)

  // Idempotent repeat sync
  const again = await manager.syncMessageFromPage(group.id, pendingMsg.id)
  assert.equal(again.outcome, 'already-synced')

  // Explicit user-triggered handoff dispatches to @开发工程师
  const handoff = manager.triggerMessageHandoff(group.id, pendingMsg.id)
  await tick()
  assert.equal(handoff.outcome, 'dispatched')
  assert.deepEqual([...handoff.targets], ['开发工程师'])
  assert.equal(devRuntime.calls.sent.length, 1)
})

test('syncMessageFromPage handles working detach, multiple replies, missing baseline, still-generating, and mismatch', async () => {
  const { manager, store, runtimes } = createHarness()
  const group = manager.createGroup({ title: '测试群2', dispatchMode: 'mention' })
  const coord = manager.addAgent(group.id, { name: '任务协调员', platformId: 'gemini' })
  const runtime = runtimes.get(coord.sessionId)

  manager.sendUserMessage(group.id, { text: '@任务协调员 核对多轮与失锚' })
  await tick()
  const turnId = runtime.calls.sent[0].groupTurnId
  manager.onAgentSendAnchored(coord.sessionId, turnId, 'conv-1', 'r_base')
  const msg = store.listMessages(group.id).find(m => m.senderAgentId === coord.id)

  // 1) Conversation mismatch refuses sync
  runtime.setConversationId('conv-other')
  const mismatch = await manager.syncMessageFromPage(group.id, msg.id)
  assert.equal(mismatch.outcome, 'conversation-mismatch')
  runtime.setConversationId('conv-1')

  // 2) Still generating registers passive late-reply monitor
  runtime.setSnapshot({
    origin: 'https://gemini.google.com',
    path: '/app/conv-1',
    conversationId: 'conv-1',
    generating: 'active',
    composerHasDraft: false,
    replyError: null,
    baselineFound: true,
    turnsAfterBaseline: [],
    recentTurns: []
  })
  const generating = await manager.syncMessageFromPage(group.id, msg.id)
  assert.equal(generating.outcome, 'still-generating')
  assert.ok(runtime.calls.monitored.some(item => item.baseline === 'r_base'))

  // 3) Missing baseline (10-turn virtualization) never auto-syncs blindly
  runtime.setSnapshot({
    origin: 'https://gemini.google.com',
    path: '/app/conv-1',
    conversationId: 'conv-1',
    generating: 'idle',
    composerHasDraft: false,
    replyError: null,
    baselineFound: false,
    turnsAfterBaseline: [],
    recentTurns: [{
      assistantId: 'r_old_or_new',
      assistantText: '候选回复',
      userTextPreview: '核对多轮与失锚',
      isGenerating: false,
      matchesPromptHint: true
    }]
  })
  const missing = await manager.syncMessageFromPage(group.id, msg.id)
  assert.equal(missing.outcome, 'needs-selection')
  assert.equal(missing.reason, 'baseline-missing')

  // 4) Multiple turns after baseline asks user, then syncMode: 'all' syncs both and detaches working turn without calling stop
  runtime.setSnapshot({
    origin: 'https://gemini.google.com',
    path: '/app/conv-1',
    conversationId: 'conv-1',
    generating: 'idle',
    composerHasDraft: false,
    replyError: null,
    baselineFound: true,
    turnsAfterBaseline: [
      { assistantId: 'r_1', assistantText: '第一条', userTextPreview: '问1', isGenerating: false, matchesPromptHint: true },
      { assistantId: 'r_2', assistantText: '第二条', userTextPreview: '问2', isGenerating: false, matchesPromptHint: false }
    ],
    recentTurns: []
  })
  const multi = await manager.syncMessageFromPage(group.id, msg.id)
  assert.equal(multi.outcome, 'needs-selection')
  assert.equal(multi.reason, 'multiple')

  const all = await manager.syncMessageFromPage(group.id, msg.id, { syncMode: 'all' })
  assert.equal(all.outcome, 'synced')
  assert.equal(all.syncedCount, 2)
  assert.equal(runtime.calls.detached.includes(turnId), true)
  assert.equal(runtime.calls.stopped, 0)
  assert.equal(store.hasExternalReply(group.id, coord.id, 'conv-1', 'r_1'), true)
  assert.equal(store.hasExternalReply(group.id, coord.id, 'conv-1', 'r_2'), true)
})

test('onAgentPageReloaded passively sets sync notice when a finished turn appears after baseline', async () => {
  const { manager, store, runtimes } = createHarness()
  const group = manager.createGroup({ title: '重载群', dispatchMode: 'auto_relay' })
  const coord = manager.addAgent(group.id, { name: '任务协调员', platformId: 'gemini' })
  const runtime = runtimes.get(coord.sessionId)

  manager.sendUserMessage(group.id, { text: '@任务协调员 查一下状态' })
  await tick()
  const turnId = runtime.calls.sent[0].groupTurnId
  manager.onAgentSendAnchored(coord.sessionId, turnId, 'conv-1', 'r_prev')
  manager.onAgentTurnStopped(coord.sessionId, turnId, '发送未确认')
  const msg = store.listMessages(group.id).find(m => m.senderAgentId === coord.id)

  runtime.setSnapshot({
    origin: 'https://gemini.google.com',
    path: '/app/conv-1',
    conversationId: 'conv-1',
    generating: 'idle',
    composerHasDraft: false,
    replyError: null,
    baselineFound: true,
    turnsAfterBaseline: [{
      assistantId: 'r_after_reload',
      assistantText: '服务端其实已经生成好了。',
      userTextPreview: '查一下状态',
      isGenerating: false,
      matchesPromptHint: true
    }],
    recentTurns: []
  })

  await manager.onAgentPageReloaded(coord.sessionId, 'conv-1')
  assert.equal(store.getMessage(msg.id).status, 'stopped')
  assert.equal(manager.getSnapshot(group.id).syncNotices?.[msg.id]?.assistantId, 'r_after_reload')
})
