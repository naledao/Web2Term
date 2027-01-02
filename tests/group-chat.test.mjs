// Isolated offline tests only: no Electron, user database, shell, or network.
// Run with Node.js 22.12+ using: node --experimental-sqlite --test tests/group-chat.test.mjs
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
const groupStoreMod = loadTs('../src/main/group-store.ts', { '../shared/group-chat': groupChat })
const groupManagerMod = loadTs('../src/main/group-manager.ts', {
  '../shared/group-chat': groupChat,
  '../shared/group-role-sync': groupRoleSync,
  '../shared/platform-accounts': platformAccounts,
  './group-store': groupStoreMod
})

const {
  GROUP_DEFAULT_AGENT_FIRST,
  GROUP_DISPATCH_BOUNDARY,
  GROUP_MAX_RELAY_DISPATCHES_PER_TURN,
  GROUP_USER_TEXT_MAX,
  clampMaxRelayTurns,
  diagnoseRelayMentions,
  extractRelayAction,
  extractRelayTargets,
  formatGroupDeltaPrompt,
  groupMentionQuery,
  neutralizeForeignCodeBlocks,
  nextRoundRobinAgent,
  parseGroupMentions,
  suggestDuplicateAgentName
} = groupChat
const { AccountSendCoordinator, ResourceLeaseCoordinator, normalizeResourceKey } = coordinators
const { GroupStore } = groupStoreMod
const { GroupManager } = groupManagerMod
const tick = () => new Promise(resolve => setImmediate(resolve))

function createTestDb() {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE managed_sessions (
      id TEXT PRIMARY KEY,
      group_id TEXT,
      archived_at INTEGER,
      updated_at INTEGER
    );
  `)
  return db
}

function createFakeRuntime({ id, title, platformId = 'chatgpt', accountId = 'default', groupId = null, cwd = 'C:\\repo', onSend, onStop, onReset, onSetCwd, onSwitchIdentity, onAnswerQuestion, onCancelQuestion }) {
  let currentGroupId = groupId
  let currentPlatformId = platformId
  let currentAccountId = accountId
  let loaded = false
  let running = false
  let currentCwd = cwd
  let pendingQuestion = null
  return {
    id,
    getGroupId: () => currentGroupId,
    setGroupId: next => { currentGroupId = next },
    getTitle: () => title,
    getPlatformId: () => currentPlatformId,
    getAccountId: () => currentAccountId,
    getConversationId: () => 'conv-' + id,
    getKind: () => 'local',
    getTarget: () => '本机',
    getCwd: () => currentCwd,
    getLocalCwd: () => currentCwd,
    getSshHostId: () => '',
    getProjectId: () => null,
    setWorkingDirectory: async next => {
      if (onSetCwd) await onSetCwd(next)
      currentCwd = next
      return currentCwd
    },
    switchIdentity: async (nextPlatformId, nextAccountId) => {
      if (onSwitchIdentity) await onSwitchIdentity(nextPlatformId, nextAccountId)
      currentPlatformId = nextPlatformId
      currentAccountId = nextAccountId
    },
    isLoaded: () => loaded,
    isBusy: () => running,
    isTaskRunning: () => running,
    isDisposed: () => false,
    listPendingExecutions: () => [],
    canApproveGroupExecution: () => false,
    getPendingQuestion: () => pendingQuestion,
    ensureLoadedForGroup: () => { loaded = true },
    sendGroupTurn: async req => {
      running = true
      if (onSend) {
        const outcome = await onSend(req)
        if (outcome !== 'ok' && outcome !== 'queued') running = false
        return outcome
      }
      return 'ok'
    },
    runExecutionFromGroup: async () => {},
    skipExecutionFromGroup: async () => {},
    answerQuestionFromGroup: async (messageId, answer, owner) => {
      if (onAnswerQuestion) await onAnswerQuestion(messageId, answer, owner)
      pendingQuestion = null
      return { pendingQuestion: null }
    },
    cancelQuestionFromGroup: async (messageId, owner) => {
      if (onCancelQuestion) await onCancelQuestion(messageId, owner)
      pendingQuestion = null
      return { pendingQuestion: null }
    },
    stopGroupGeneration: async (turnId, reason) => { running = false; return onStop?.(turnId, reason) ?? 'ok' },
    resetForGroup: async () => { running = false; await onReset?.() },
    unloadChatPages: async () => { loaded = false },
    __markIdle: () => { running = false },
    __setPendingQuestion: next => { pendingQuestion = next }
  }
}

test('parseGroupMentions handles prefix overlap, @全体, @all, and email addresses', () => {
  const agents = [
    { id: 'a1', name: '前端' },
    { id: 'a2', name: '前端开发' },
    { id: 'a3', name: 'Reviewer' }
  ]
  const res1 = parseGroupMentions('@前端开发 帮我看下这个页面，联系 foo@前端.com', agents)
  assert.equal(res1.mentionAll, false)
  assert.deepEqual([...res1.agentIds], ['a2'])

  const res2 = parseGroupMentions('@全体 讨论一下方案', agents)
  assert.equal(res2.mentionAll, true)
  assert.deepEqual([...res2.agentIds], [])

  const res3 = parseGroupMentions('@all and @Reviewer check this', agents)
  assert.equal(res3.mentionAll, true)
  assert.deepEqual([...res3.agentIds], ['a3'])

  const named = parseGroupMentions('@全体 负责人 请检查', [{ id: 'a4', name: '全体 负责人' }])
  assert.equal(named.mentionAll, false)
  assert.deepEqual([...named.agentIds], ['a4'])
})

test('groupMentionQuery detects active @ token at caret', () => {
  assert.deepEqual({ ...groupMentionQuery('@', 1) }, { start: 0, end: 1, query: '' })
  assert.deepEqual({ ...groupMentionQuery('请 @架', 4) }, { start: 2, end: 4, query: '架' })
  assert.equal(groupMentionQuery('mail@example.com', 16), null)
  assert.equal(groupMentionQuery('hello world', 11), null)
})

test('neutralizeForeignCodeBlocks folds executable JSON and DSML blocks without leaking raw JSON', () => {
  const input = [
    '我刚才执行了：',
    '```json',
    '{"command":"npm run build","description":"build"}',
    '```',
    '也看下普通代码：',
    '```ts',
    'const answer = 42',
    '```',
    '```xml',
    '<｜DSML｜invoke name="shell">',
    '```',
    '```xml',
    '< | | DSML | | calls>',
    '< | | DSML | | parameter name="command" string="true">Get-Date</ | | DSML | | parameter>',
    '</ | | DSML | | invoke>',
    '</ | | DSML | | calls>',
    '```'
  ].join('\n')
  const out = neutralizeForeignCodeBlocks(input)
  assert.match(out, /引用其他成员的指令已折叠（build/)
  assert.match(out, /const answer = 42/)
  assert.equal(out.includes('"command"'), false)
  assert.equal(out.includes('DSML｜invoke'), false)
  assert.equal(out.includes('Get-Date'), false)
})

test('extractRelayTargets only triggers on a trailing 【交接】 line and ignores prose, code, muted members, and self', () => {
  const agents = [
    { id: 'a1', name: '架构师', muted: false },
    { id: 'a2', name: '开发者', muted: false },
    { id: 'a3', name: '审查员', muted: true }
  ]
  const proseOnly = [
    '示例代码里写着 `@开发者` 不要触发。',
    '```md',
    '【交接】@开发者',
    '```',
    '审查点已吸收 @审查员 的建议，完成后我 @开发者 逐行过。'
  ].join('\n')
  assert.deepEqual([...extractRelayTargets(proseOnly, 'a1', agents)], [])
  const middleHandoff = ['【交接】@开发者', '后面还有补充说明，不是末尾行。'].join('\n')
  assert.deepEqual([...extractRelayTargets(middleHandoff, 'a1', agents)], [])
  const handoffBeforeCode = ['【交接】@开发者', '~~~md', '后面还有代码示例。', '~~~', '【任务完成】'].join('\n')
  assert.deepEqual([...extractRelayTargets(handoffBeforeCode, 'a1', agents)], [])
  assert.deepEqual([...diagnoseRelayMentions(handoffBeforeCode, 'a1', agents).targetIds], [])
  assert.deepEqual([...extractRelayTargets('    【交接】@开发者', 'a1', agents)], [])
  assert.deepEqual([...extractRelayTargets('~~~md\n示例\n~~~~\n【交接】@开发者', 'a1', agents)], ['a2'])
  const backtickHandoff = '请看示例 `【交接】@开发者`'
  assert.deepEqual([...extractRelayTargets(backtickHandoff, 'a1', agents)], [])
  const leadingNoAt = '【交接】完成后再 @开发者'
  assert.deepEqual([...extractRelayTargets(leadingNoAt, 'a1', agents)], [])

  assert.deepEqual([...extractRelayTargets('正文里提到 @审查员。\n【交接】@审查员 @架构师 @开发者', 'a1', agents)], ['a2'])
  assert.deepEqual([...extractRelayTargets('方案已定。\n**【交接】@开发者（chatgpt）**\n【任务完成】', 'a1', agents)], ['a2'])
  assert.deepEqual([...extractRelayTargets('已拆解。\n【交接】@开发者，完成后再 @审查员', 'a1', agents)], ['a2'])
})

test('formatGroupDeltaPrompt excludes self, applies budget keeping newest, and includes boundary', () => {
  const self = { id: 'a2', name: '开发者', rolePrompt: '负责编码', platformId: 'claude' }
  const agents = [
    { id: 'a1', name: '架构师', platformId: 'chatgpt', muted: false },
    { id: 'a2', name: '开发者', platformId: 'claude', muted: false }
  ]
  const mkMsg = (seq, senderAgentId, senderName, text) => ({
    id: 'm' + seq,
    groupId: 'g1',
    seq,
    senderKind: senderAgentId ? 'agent' : 'user',
    senderAgentId,
    senderName,
    senderColor: '#2f81f7',
    senderPlatformId: senderAgentId ? 'chatgpt' : null,
    targetAgentIds: [],
    targetAll: false,
    replyToSeq: null,
    text,
    status: 'done',
    error: '',
    syncCount: 0,
    executions: [],
    createdAt: seq,
    updatedAt: seq
  })
  const unread = [
    mkMsg(1, 'a1', '架构师', 'A'.repeat(400)),
    mkMsg(2, 'a2', '开发者', '我自己的发言'),
    mkMsg(3, 'a1', '架构师', 'B'.repeat(400))
  ]
  const result = formatGroupDeltaPrompt({
    group: { title: '测试群', dispatchMode: 'auto_relay' },
    self,
    agents,
    unreadMessages: unread,
    triggerText: '@开发者 开始实现',
    isAutoRelay: true,
    relayDepth: 1,
    maxRelayTurns: 3,
    budgetChars: 550
  })
  assert.equal(result.syncCount, 2)
  assert.equal(result.coveredUpToSeq, 3)
  assert.equal(result.truncatedCount, 1)
  assert.equal(result.historyFileName, 'group-context-3.md')
  assert.ok(result.historyMarkdown)
  assert.equal(result.prompt.includes('我自己的发言'), false)
  assert.equal(result.prompt.includes('B'.repeat(100)), false)
  assert.equal(result.prompt.includes('group-context-3.md'), true)
  assert.equal(result.historyMarkdown.includes('我自己的发言'), false)
  assert.equal(result.historyMarkdown.includes('B'.repeat(100)), true)
  assert.match(result.historyMarkdown, /此前有 1 条未读群消息因长度预算已省略/)
  assert.equal(result.prompt.includes(GROUP_DISPATCH_BOUNDARY + '@开发者 开始实现'), true)
  assert.match(result.prompt, /第 1\/3 棒/)
})

test('nextRoundRobinAgent skips muted members and wraps around', () => {
  const agents = [
    { id: 'a1', muted: false, sortOrder: 0, createdAt: 1 },
    { id: 'a2', muted: true, sortOrder: 1, createdAt: 2 },
    { id: 'a3', muted: false, sortOrder: 2, createdAt: 3 }
  ]
  assert.equal(nextRoundRobinAgent(agents, null)?.id, 'a1')
  assert.equal(nextRoundRobinAgent(agents, 'a1')?.id, 'a3')
  assert.equal(nextRoundRobinAgent(agents, 'a3')?.id, 'a1')
})

test('AccountSendCoordinator serializes same account and runs distinct accounts concurrently', async () => {
  const coord = new AccountSendCoordinator()
  const order = []
  const waitReasons = []

  const p1 = await coord.acquire('chatgpt:default', 's1', '群A')
  order.push('s1-start')
  const p2Promise = coord.acquire('chatgpt:default', 's2', '单聊', undefined, reason => waitReasons.push(reason))
    .then(permit => { order.push('s2-start'); return permit })
  const pOther = await coord.acquire('claude:default', 's3', '群B')
  order.push('s3-start')
  pOther.release()

  assert.deepEqual(order, ['s1-start', 's3-start'])
  assert.equal(waitReasons.length, 1)
  assert.match(waitReasons[0], /群A/)

  p1.release()
  const p2 = await p2Promise
  assert.deepEqual(order, ['s1-start', 's3-start', 's2-start'])
  p2.release()
})

test('ResourceLeaseCoordinator handles Windows path normalization and abort while waiting', async () => {
  const coord = new ResourceLeaseCoordinator()
  const winKey = normalizeResourceKey('local', 'm1', 'C:/Repo/App/')
  assert.equal(winKey, normalizeResourceKey('local', 'm1', 'c:\\repo\\app'))

  const p1 = await coord.acquire(winKey, 's1', '架构师')
  const controller = new AbortController()
  const cancelled = coord.acquire(winKey, 's2', '开发者', controller.signal)
  controller.abort()
  await assert.rejects(cancelled, /lease-cancelled/)
  assert.equal(coord.waitingCount(winKey), 0)
  p1.release()
})

test('GroupStore allows multiple agents per account in one group, preserves session/name uniqueness, and migrates legacy UNIQUE constraint', () => {
  const db = createTestDb()
  for (const id of ['s1', 's2', 's3', 's4']) {
    db.prepare('INSERT INTO managed_sessions (id, group_id, archived_at, updated_at) VALUES (?, NULL, NULL, 1)').run(id)
  }
  const store = new GroupStore(db)
  const g1 = store.createGroup({ title: '研发群' })
  const g2 = store.createGroup({ title: '评审群' })

  const a1 = store.addAgent({ groupId: g1.id, sessionId: 's1', name: '架构师', platformId: 'chatgpt', accountId: 'default' })
  const aDup = store.addAgent({ groupId: g1.id, sessionId: 's2', name: '分身', platformId: 'chatgpt', accountId: 'default' })
  assert.equal(aDup.accountId, 'default')
  assert.throws(
    () => store.addAgent({ groupId: g1.id, sessionId: 's1', name: '重复会话', platformId: 'claude', accountId: 'default' }),
    /该会话已在本群中|UNIQUE constraint failed/
  )
  assert.throws(
    () => store.addAgent({ groupId: g1.id, sessionId: 's3', name: '架构师', platformId: 'claude', accountId: 'default' }),
    /同名/
  )
  const a2 = store.addAgent({ groupId: g1.id, sessionId: 's3', name: '开发者', platformId: 'chatgpt', accountId: 'acc-2' })
  store.addAgent({ groupId: g2.id, sessionId: 's4', name: '评审官', platformId: 'chatgpt', accountId: 'default' })
  assert.deepEqual([...store.occupiedAccountsInGroup(g1.id, 'chatgpt', a1.id)].sort(), ['acc-2', 'default'])
  const switched = store.updateAgentIdentity(a2.id, 'chatgpt', 'default')
  assert.equal(switched.accountId, 'default')

  const removed = store.removeAgent(a1.id)
  assert.deepEqual({ ...removed }, { groupId: g1.id, sessionId: 's1' })
  assert.equal(db.prepare('SELECT group_id FROM managed_sessions WHERE id = ?').get('s1').group_id, null)
  assert.equal(store.getAgent(aDup.id)?.accountId, 'default')
  assert.equal(store.getAgent(a2.id)?.accountId, 'default')

  const m1 = store.appendMessage({ groupId: g1.id, senderKind: 'user', senderName: '我', text: '大家好' })
  store.appendMessage({ groupId: g1.id, senderKind: 'system', senderName: '系统', text: '提示' })
  store.appendMessage({ groupId: g1.id, senderKind: 'agent', senderAgentId: a2.id, senderName: '开发者', text: '', status: 'working' })
  const m4 = store.appendMessage({ groupId: g1.id, senderKind: 'agent', senderAgentId: a2.id, senderName: '开发者', text: '收到', status: 'done' })
  assert.equal(m1.seq, 1)
  assert.equal(m4.seq, 4)
  assert.deepEqual(store.listUnreadMessages(g1.id, 0, aDup.id).map(item => item.seq), [1, 4])
  assert.deepEqual(store.listUnreadMessages(g1.id, 0, a2.id).map(item => item.seq), [1])

  assert.deepEqual(store.archiveGroup(g1.id).sort(), ['s2', 's3'])
  assert.deepEqual(store.archivedAgentsForAccount('chatgpt', 'default').map(item => item.name), ['分身', '开发者'])
  assert.notEqual(db.prepare('SELECT archived_at FROM managed_sessions WHERE id = ?').get('s2').archived_at, null)
  store.unarchiveGroup(g1.id)
  assert.equal(db.prepare('SELECT archived_at FROM managed_sessions WHERE id = ?').get('s2').archived_at, null)
  db.close()

  // Verify migration drops legacy UNIQUE(group_id, platform_id, account_id) without losing rows or session_id uniqueness.
  const legacyDb = createTestDb()
  for (const id of ['ls1', 'ls2']) {
    legacyDb.prepare('INSERT INTO managed_sessions (id, group_id, archived_at, updated_at) VALUES (?, NULL, NULL, 1)').run(id)
  }
  legacyDb.exec(`
    CREATE TABLE agent_groups (
      id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', workspace_project_id TEXT, default_agent_id TEXT,
      dispatch_mode TEXT NOT NULL DEFAULT 'mention', all_order TEXT NOT NULL DEFAULT 'parallel',
      max_relay_turns INTEGER NOT NULL DEFAULT 3, paused INTEGER NOT NULL DEFAULT 0,
      local_cwd TEXT NOT NULL DEFAULT '', ssh_host_id TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, archived_at INTEGER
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
      updated_at INTEGER NOT NULL,
      UNIQUE(group_id, platform_id, account_id)
    );
    INSERT INTO agent_groups (id, title, created_at, updated_at) VALUES ('lg1', '旧群', 1, 1);
    INSERT INTO group_agents (id, group_id, session_id, name, role_prompt, platform_id, account_id, sort_order, created_at, updated_at)
      VALUES ('la1', 'lg1', 'ls1', '旧成员', '原提示词', 'chatgpt', 'default', 5, 1, 1);
  `)
  const migratedStore = new GroupStore(legacyDb)
  const migratedFirst = migratedStore.getAgent('la1')
  assert.equal(migratedFirst?.rolePrompt, '原提示词')
  assert.equal(migratedFirst?.sortOrder, 5)
  assert.equal(migratedFirst?.worktreePath, '')
  const migratedSecond = migratedStore.addAgent({
    groupId: 'lg1', sessionId: 'ls2', name: '新成员', platformId: 'chatgpt', accountId: 'default'
  })
  assert.equal(migratedSecond.accountId, 'default')
  assert.throws(
    () => legacyDb.prepare(
      "INSERT INTO group_agents (id, group_id, session_id, name, platform_id, account_id, created_at, updated_at) VALUES ('la3', 'lg1', 'ls1', '重会话', 'claude', 'default', 2, 2)"
    ).run(),
    /UNIQUE constraint failed/
  )
  legacyDb.close()
})

function createGroupFixture(onSend = () => 'ok', extraDeps = {}) {
  const { onStop, ...deps } = extraDeps
  const db = createTestDb()
  const store = new GroupStore(db)
  const runtimes = new Map()
  const sentPrompts = []
  let seqId = 0
  const stopped = []
  const stoppedReasons = new Map()

  const manager = new GroupManager({
    store,
    accountSendCoordinator: new AccountSendCoordinator(),
    resourceLeaseCoordinator: new ResourceLeaseCoordinator(),
    listAccounts: () => [{ id: 'default', label: '默认账号', hasQuota: true }],
    listProjectNames: () => new Map(),
    getRuntime: id => runtimes.get(id),
    createMemberRuntime: ({ platformId, accountId, name, localCwd }) => {
      const id = 's' + (++seqId)
      db.prepare('INSERT INTO managed_sessions (id, group_id, archived_at, updated_at) VALUES (?, NULL, NULL, 1)').run(id)
      const rt = createFakeRuntime({
        id,
        title: name,
        platformId,
        accountId,
        ...(localCwd ? { cwd: localCwd } : {}),
        onSend: async req => {
          const capturedAttachments = (req.attachments ?? []).map(file => ({
            ...file,
            content: readFileSync(file.path, 'utf8')
          }))
          sentPrompts.push({ id, text: req.text, turnId: req.groupTurnId, attachments: capturedAttachments })
          return onSend(req)
        },
        onCancelQuestion: messageId => manager.clearQuestionState(id, messageId),
        onStop: (turnId, reason) => {
          stopped.push(turnId)
          if (reason !== undefined) stoppedReasons.set(turnId, reason)
          return onStop?.(turnId, reason) ?? 'ok'
        }
      })
      runtimes.set(id, rt)
      return rt
    },
    getLastSlotBounds: () => ({ x: 0, y: 0, width: 1000, height: 700 }),
    archiveMemberSession: () => {},
    unarchiveMemberSession: () => {},
    purgeArchivedMemberSession: () => {},
    onGroupsChanged: () => {},
    onGroupSnapshotChanged: () => {},
    onSessionsChanged: () => {},
    ...deps
  })

  return { db, store, runtimes, sentPrompts, stopped, stoppedReasons, manager }
}

test('GroupManager serializes @全体, enforces auto-relay hop cap, and supports expand + remove', async () => {
  const { db, runtimes, sentPrompts, manager } = createGroupFixture()
  // Expand an existing standalone session into a group.
  db.prepare('INSERT INTO managed_sessions (id, group_id, archived_at, updated_at) VALUES (?, NULL, NULL, 1)').run('origin')
  const originRt = createFakeRuntime({
    id: 'origin',
    title: '架构师',
    platformId: 'claude',
    accountId: 'default',
    onSend: async req => { sentPrompts.push({ id: 'origin', text: req.text, turnId: req.groupTurnId }); return 'ok' }
  })
  runtimes.set('origin', originRt)
  const group = manager.expandSessionToGroup('origin', '协作群')
  manager.updateGroup(group.id, { dispatchMode: 'auto_relay', maxRelayTurns: 1, allOrder: 'serial' })

  const claudeTwin = manager.addAgent(group.id, { name: '同号助手', platformId: 'claude', accountId: 'default' })
  assert.equal(claudeTwin.accountId, 'default')
  assert.equal(await manager.removeAgent(claudeTwin.id), true)
  const dev = manager.addAgent(group.id, { name: '开发者', platformId: 'chatgpt', accountId: 'default' })
  assert.deepEqual([...manager.excludedAccountIdsForSession('origin', 'claude')], [])

  // Send @全体 in serial mode: only 架构师 starts first.
  manager.sendUserMessage(group.id, { text: '@全体 请评审方案', targetAll: true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(sentPrompts.length, 1)
  assert.equal(sentPrompts[0].id, 'origin')

  // Settling 架构师's reply with trailing 【交接】@开发者 interrupts 开发者's queued serial delivery
  // and dispatches relay #1 immediately (capped at 1) with the prior user message in context.
  originRt.__markIdle()
  manager.onAgentReplySettled('origin', '请落实方案。\n【交接】@开发者', sentPrompts[0].turnId)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(sentPrompts.length, 2)
  assert.equal(sentPrompts[1].id, dev.sessionId)
  assert.equal(sentPrompts[1].attachments.length, 1)
  assert.match(sentPrompts[1].text, /【交接】@开发者/)
  assert.match(sentPrompts[1].text, /见附件 `group-context-\d+\.md`/)
  assert.match(sentPrompts[1].attachments[0].content, /@全体 请评审方案/)

  // Settling 开发者 handing off to @架构师 must NOT trigger relay #2 (cap reached = 1).
  runtimes.get(dev.sessionId).__markIdle()
  manager.onAgentReplySettled(dev.sessionId, '已经落实。\n【交接】@架构师', sentPrompts[1].turnId)
  await new Promise(resolve => setImmediate(resolve))
  const snapshot = manager.getSnapshot(group.id)
  assert.equal(snapshot.messages.some(msg => msg.text.includes('达到自动接力上限')), true)

  // Removing 开发者 frees the slot and returns session to standalone.
  assert.equal(await manager.removeAgent(dev.id), true)
  assert.equal(runtimes.get(dev.sessionId).getGroupId(), null)
  const dev2 = manager.addAgent(group.id, { name: '开发者2', platformId: 'chatgpt', accountId: 'default' })
  assert.equal(dev2.accountId, 'default')
  db.close()
})


function addTestMembers(manager, groupId) {
  const a = manager.addAgent(groupId, { name: '架构师', platformId: 'chatgpt', accountId: 'default' })
  const b = manager.addAgent(groupId, { name: '开发者', platformId: 'claude', accountId: 'default' })
  return { a, b }
}

test('the next serial recipient starts after a terminal send refusal', async () => {
  const { db, manager, sentPrompts } = createGroupFixture(req => req.platformId === 'chatgpt' ? 'no-composer' : 'ok')
  const group = manager.createGroup({ title: '串行群', allOrder: 'serial' })
  const { a, b } = addTestMembers(manager, group.id)
  manager.sendUserMessage(group.id, { text: '开始', targetAll: true })
  await tick()
  assert.deepEqual(sentPrompts.map(item => item.id), [a.sessionId, b.sessionId])
  assert.equal(manager.getSnapshot(group.id).deliveries.find(item => item.agentId === a.id).status, 'failed')
  db.close()
})

test('an unmentioned follow-up waits for the same agent and accepts only its matching reply', async () => {
  const { db, manager, sentPrompts, runtimes } = createGroupFixture()
  const group = manager.createGroup({ title: '并行群', allOrder: 'parallel' })
  const { a } = addTestMembers(manager, group.id)
  const first = manager.sendUserMessage(group.id, { text: '第一轮', targetAll: true })
  const second = manager.sendUserMessage(group.id, { text: '第二轮' })
  await tick()
  assert.equal(sentPrompts.length, 2)
  const firstTurn = sentPrompts.find(item => item.id === a.sessionId)
  manager.onAgentReplySettled(a.sessionId, '早先单聊回复')
  manager.onAgentReplySettled(a.sessionId, '旧轮次回复', 'older-group-turn')
  assert.equal(manager.getSnapshot(group.id).messages.find(item => item.senderAgentId === a.id && item.replyToSeq === first.seq).status, 'working')
  runtimes.get(a.sessionId).__markIdle()
  manager.onAgentReplySettled(a.sessionId, '第一轮回复', firstTurn.turnId)
  await tick()
  assert.equal(sentPrompts.length, 3)
  const messages = manager.getSnapshot(group.id).messages
  assert.equal(messages.find(item => item.senderAgentId === a.id && item.replyToSeq === first.seq).text, '第一轮回复')
  assert.equal(messages.find(item => item.senderAgentId === a.id && item.replyToSeq === second.seq).status, 'working')
  db.close()
})

test('cancelling a sending delivery propagates the abort and stopping a confirmed round calls its runtime', async () => {
  let observedAbort = false
  const { db, manager, stopped } = createGroupFixture(req => req.platformId === 'chatgpt'
    ? new Promise(resolve => req.signal.addEventListener('abort', () => { observedAbort = true; resolve('cancelled') }, { once: true }))
    : 'ok')
  const group = manager.createGroup({ title: '取消派发', allOrder: 'serial' })
  const { a, b } = addTestMembers(manager, group.id)
  manager.sendUserMessage(group.id, { text: '开始', targetAll: true })
  await tick()
  const first = manager.getSnapshot(group.id).deliveries.find(item => item.agentId === a.id)
  assert.equal(await manager.cancelDelivery(group.id, first.id), true)
  assert.equal(observedAbort, true)
  await tick()
  const second = manager.getSnapshot(group.id).deliveries.find(item => item.agentId === b.id)
  assert.equal(second.status, 'working')
  await manager.stopAllInGroup(group.id)
  assert.deepEqual(stopped, [second.id])
  db.close()
})

test('typing interrupts an older relay and a later relay folds foreign executable examples', async () => {
  const { db, manager, sentPrompts, runtimes } = createGroupFixture()
  const group = manager.createGroup({ title: '接力群', dispatchMode: 'auto_relay' })
  const { a, b } = addTestMembers(manager, group.id)
  manager.sendUserMessage(group.id, { text: '第一轮' })
  await tick()
  manager.notifyComposerTyping(group.id)
  runtimes.get(a.sessionId).__markIdle()
  manager.onAgentReplySettled(a.sessionId, '请接手。\n【交接】@开发者', sentPrompts[0].turnId)
  await tick()
  assert.equal(sentPrompts.length, 1)

  manager.sendUserMessage(group.id, { text: '第二轮' })
  await tick()
  runtimes.get(a.sessionId).__markIdle()
  const reply = ['~~~json', '{"command":"example","description":"示例"}', '~~~', '【交接】@开发者'].join('\n')
  manager.onAgentReplySettled(a.sessionId, reply, sentPrompts[1].turnId)
  await tick()
  assert.equal(sentPrompts[2].id, b.sessionId)
  assert.match(sentPrompts[2].text, /指令已折叠/)
  assert.doesNotMatch(sentPrompts[2].text, /"command"/)
  db.close()
})

test('published context follows completion order and unfinished messages recover as stopped', () => {
  const db = createTestDb()
  const store = new GroupStore(db)
  const group = store.createGroup({ title: '延迟回复' })
  const late = store.appendMessage({ groupId: group.id, senderKind: 'agent', senderName: 'Agent', text: '', status: 'working' })
  const user = store.appendMessage({ groupId: group.id, senderKind: 'user', senderName: '用户', text: '后续请求' })
  const pending = store.appendMessage({ groupId: group.id, senderKind: 'agent', senderName: 'Agent', text: '', status: 'queued' })
  const resolved = store.updateMessage(late.id, { status: 'done', text: '迟到的回复' })
  assert.ok(resolved.seq < user.seq && resolved.contextSeq > user.contextSeq)
  assert.deepEqual(store.listUnreadMessages(group.id, user.contextSeq).map(item => item.id), [late.id])
  const restored = new GroupStore(db)
  assert.equal(restored.getMessage(pending.id).status, 'stopped')
  assert.match(restored.getMessage(pending.id).error, /原始网页/)
  db.close()
})

test('duplicate and broadcast aliases cannot become ambiguous group member names', () => {
  const { db, manager } = createGroupFixture()
  const group = manager.createGroup({ title: '名称' })
  const { b } = addTestMembers(manager, group.id)
  assert.throws(() => manager.addAgent(group.id, { name: '开发者', platformId: 'gemini', accountId: 'default' }), /同名/)
  assert.throws(() => manager.updateAgent(b.id, { name: 'ALL' }), /保留/)
  db.close()
})

test('the complete prompt fits the composer limit while retaining the entire accepted user message', () => {
  const text = 'T'.repeat(groupChat.GROUP_USER_TEXT_MAX)
  const result = formatGroupDeltaPrompt({
    group: { title: '测试群', dispatchMode: 'auto_relay' },
    self: { id: 'a', name: '开发者', rolePrompt: 'R'.repeat(4000), platformId: 'chatgpt' },
    agents: [], unreadMessages: [], triggerText: text
  })
  assert.ok(result.prompt.length <= groupChat.GROUP_PROMPT_TEXT_MAX)
  assert.ok(result.prompt.endsWith(GROUP_DISPATCH_BOUNDARY + text))
})

test('unlimited auto-relay (maxRelayTurns = 0) formats without cap and continues past finite limits', async () => {
  assert.equal(clampMaxRelayTurns(0), 0)
  assert.equal(clampMaxRelayTurns(-2), 1)
  assert.equal(clampMaxRelayTurns(99), 10)
  const delta = formatGroupDeltaPrompt({
    group: { title: '无限群', dispatchMode: 'auto_relay' },
    self: { id: 'a', name: '架构师', rolePrompt: '', platformId: 'chatgpt' },
    agents: [{ id: 'a', name: '架构师', platformId: 'chatgpt', muted: false }],
    unreadMessages: [],
    triggerText: '开始',
    isAutoRelay: true,
    relayDepth: 4,
    maxRelayTurns: 0
  })
  assert.match(delta.prompt, /第 4 棒，无上限/)

  const { db, manager, sentPrompts, runtimes } = createGroupFixture()
  const group = manager.createGroup({ title: '无限测试', dispatchMode: 'auto_relay', maxRelayTurns: 0 })
  const { a, b } = addTestMembers(manager, group.id)
  manager.sendUserMessage(group.id, { text: '@架构师 开始' })
  await tick()
  for (let hop = 1; hop <= 4; hop++) {
    const speaker = hop % 2 === 1 ? a : b
    const next = hop % 2 === 1 ? b : a
    const last = sentPrompts[sentPrompts.length - 1]
    runtimes.get(speaker.sessionId).__markIdle()
    manager.onAgentReplySettled(speaker.sessionId, `第 ${hop} 棒完成。\n【交接】@${next.name}`, last.turnId)
    await tick()
  }
  const snapshot = manager.getSnapshot(group.id)
  assert.equal(snapshot.relayCount, 4)
  assert.equal(snapshot.messages.some(msg => msg.text.includes('达到自动接力上限')), false)
  assert.equal(snapshot.messages.some(msg => msg.text.includes('第 4 棒，无上限')), true)
  db.close()
})

test('unread group history is uploaded as a temporary markdown attachment, cleaned up after send, and does not advance cursor on upload failure', async () => {
  let sendOutcome = 'ok'
  const { db, manager, sentPrompts, runtimes } = createGroupFixture(() => sendOutcome)
  const group = manager.createGroup({ title: '附件共享群', dispatchMode: 'auto_relay' })
  const { a, b } = addTestMembers(manager, group.id)

  // First turn has no unread history -> no attachment.
  manager.sendUserMessage(group.id, { text: '@架构师 开始' })
  await tick()
  assert.equal(sentPrompts.length, 1)
  assert.equal(sentPrompts[0].attachments.length, 0)

  // Agent A replies with executable code and hands off to Agent B -> unread history goes into .md attachment.
  runtimes.get(a.sessionId).__markIdle()
  const aReply = ['```json', '{"command":"echo hi","description":"测试命令"}', '```', '【交接】@开发者'].join('\n')
  manager.onAgentReplySettled(a.sessionId, aReply, sentPrompts[0].turnId)
  await tick()
  // Wait for async writeFile + sendGroupTurn + finally rm cleanup.
  for (let i = 0; i < 6; i++) await tick()
  assert.equal(sentPrompts.length, 2)
  const toB = sentPrompts[1]
  assert.equal(toB.id, b.sessionId)
  assert.equal(toB.attachments.length, 1)
  assert.equal(toB.attachments[0].mimeType, 'text/markdown')
  assert.match(toB.attachments[0].fileName, /^group-context-\d+\.md$/)
  assert.equal(toB.text.includes(toB.attachments[0].fileName), true)
  assert.equal(toB.text.includes('@架构师 开始'), false)
  assert.equal(toB.attachments[0].content.includes('@架构师 开始'), true)
  assert.equal(existsSync(toB.attachments[0].path), false, 'temporary attachment file must be removed after send finishes')

  // Settle B's reply first so the next delivery runs immediately.
  runtimes.get(b.sessionId).__markIdle()
  manager.onAgentReplySettled(b.sessionId, '已收到。', toB.turnId)
  await tick()

  // Upload failure must clean up temp file and NOT advance lastSeenGroupSeq.
  const beforeCursor = manager.getSnapshot(group.id).agents.find(agent => agent.id === b.id).lastSeenGroupSeq
  sendOutcome = 'upload-failed'
  manager.sendUserMessage(group.id, { text: '新的共享消息' })
  manager.sendUserMessage(group.id, { text: '@开发者 看看新消息' })
  await tick()
  const failedCall = sentPrompts[sentPrompts.length - 1]
  assert.equal(failedCall.attachments.length, 1)
  assert.equal(existsSync(failedCall.attachments[0].path), false)
  const afterAgent = manager.getSnapshot(group.id).agents.find(agent => agent.id === b.id)
  assert.equal(afterAgent.lastSeenGroupSeq, beforeCursor)
  const failedMsg = manager.getSnapshot(group.id).messages.find(msg => msg.senderAgentId === b.id && msg.status === 'failed')
  assert.ok(failedMsg)
  assert.match(failedMsg.error, /附件上传失败/)
  db.close()
})

test('upload-failed delivery errors explain the specific failure reason without blaming platform support', async () => {
  let failureReason = ''
  const { db, manager, sentPrompts, runtimes } = createGroupFixture(req => {
    req.onFailureReason?.(failureReason)
    return 'upload-failed'
  })
  const group = manager.createGroup({ title: '上传报错文案群', dispatchMode: 'mention' })
  const { b } = addTestMembers(manager, group.id)

  for (const [reason, expected] of [
    ['file-input-refresh-failed', /页面上传控件尚未就绪或发生刷新/],
    ['upload-network-error', /上传请求失败/],
    ['', /群聊记录附件上传失败，请切入完整视图核对后重试/]
  ]) {
    failureReason = reason
    manager.sendUserMessage(group.id, { text: '@开发者 检查 ' + (reason || 'fallback') })
    await tick()
    const failedMsg = manager.getSnapshot(group.id).messages
      .filter(msg => msg.senderAgentId === b.id && msg.status === 'failed')
      .at(-1)
    assert.ok(failedMsg, reason || 'fallback')
    assert.match(failedMsg.error, expected)
    assert.doesNotMatch(failedMsg.error, /是否支持附件/)
    runtimes.get(b.sessionId).__markIdle()
  }
  assert.equal(sentPrompts.length, 3)
  db.close()
})

test('unmentioned message respects defaultAgentId modes: latest speaker (default), pinned agent, and first unmuted', async () => {
  const { db, manager, sentPrompts, runtimes } = createGroupFixture()
  const group = manager.createGroup({ title: '默认续聊群', dispatchMode: 'mention' })
  assert.equal(group.defaultAgentId, null)
  const { a, b } = addTestMembers(manager, group.id)

  // No speaker yet in default (latest speaker) mode -> falls back to first unmuted member (a).
  manager.sendUserMessage(group.id, { text: '第一句' })
  await tick()
  assert.equal(sentPrompts[0].id, a.sessionId)
  runtimes.get(a.sessionId).__markIdle()
  manager.onAgentReplySettled(a.sessionId, 'A 回复。', sentPrompts[0].turnId)
  await tick()

  // Explicitly mention b and let b reply -> b becomes the latest speaking agent.
  manager.sendUserMessage(group.id, { text: '@开发者 请补充' })
  await tick()
  assert.equal(sentPrompts[1].id, b.sessionId)
  runtimes.get(b.sessionId).__markIdle()
  manager.onAgentReplySettled(b.sessionId, 'B 回复。', sentPrompts[1].turnId)
  await tick()

  // Default mode (null) follows the latest unmuted speaker (b).
  manager.sendUserMessage(group.id, { text: '继续说说' })
  await tick()
  assert.equal(sentPrompts[2].id, b.sessionId)
  runtimes.get(b.sessionId).__markIdle()
  manager.onAgentReplySettled(b.sessionId, 'B 继续。', sentPrompts[2].turnId)
  await tick()

  // Pinning defaultAgentId to a sends unmentioned messages to a even though b spoke last.
  manager.updateGroup(group.id, { defaultAgentId: a.id })
  manager.sendUserMessage(group.id, { text: '按固定默认发言' })
  await tick()
  assert.equal(sentPrompts[3].id, a.sessionId)
  runtimes.get(a.sessionId).__markIdle()
  manager.onAgentReplySettled(a.sessionId, 'A 回复。', sentPrompts[3].turnId)
  await tick()

  // Selecting GROUP_DEFAULT_AGENT_FIRST always picks the first unmuted member even if b spoke last.
  manager.sendUserMessage(group.id, { text: '@开发者 再补充' })
  await tick()
  runtimes.get(b.sessionId).__markIdle()
  manager.onAgentReplySettled(b.sessionId, 'B 最新。', sentPrompts[4].turnId)
  await tick()
  manager.updateGroup(group.id, { defaultAgentId: GROUP_DEFAULT_AGENT_FIRST })
  manager.sendUserMessage(group.id, { text: '选首个未静音' })
  await tick()
  assert.equal(sentPrompts[5].id, a.sessionId)
  runtimes.get(a.sessionId).__markIdle()
  manager.onAgentReplySettled(a.sessionId, 'A 首个。', sentPrompts[5].turnId)
  await tick()

  // Switching back to null (latest speaker) follows a (who just spoke at step 5), then b after b replies; muting b falls back to a.
  manager.updateGroup(group.id, { defaultAgentId: null })
  manager.sendUserMessage(group.id, { text: '切回最新发言' })
  await tick()
  assert.equal(sentPrompts[6].id, a.sessionId)
  runtimes.get(a.sessionId).__markIdle()
  manager.onAgentReplySettled(a.sessionId, 'A 收到。', sentPrompts[6].turnId)
  await tick()
  manager.sendUserMessage(group.id, { text: '@开发者 再次发言' })
  await tick()
  runtimes.get(b.sessionId).__markIdle()
  manager.onAgentReplySettled(b.sessionId, 'B 收到。', sentPrompts[7].turnId)
  await tick()
  manager.sendUserMessage(group.id, { text: '应跟随 B' })
  await tick()
  assert.equal(sentPrompts[8].id, b.sessionId)
  runtimes.get(b.sessionId).__markIdle()
  manager.onAgentReplySettled(b.sessionId, 'B 确认。', sentPrompts[8].turnId)
  await tick()
  manager.updateAgent(b.id, { muted: true })
  manager.sendUserMessage(group.id, { text: '换你来' })
  await tick()
  assert.equal(sentPrompts[9].id, a.sessionId)
  runtimes.get(a.sessionId).__markIdle()
  manager.onAgentReplySettled(a.sessionId, 'A 接手。', sentPrompts[9].turnId)
  await tick()

  // Removing a pinned default agent resets defaultAgentId back to null (latest speaker mode).
  manager.updateGroup(group.id, { defaultAgentId: a.id })
  await manager.removeAgent(a.id)
  assert.equal(manager.getSnapshot(group.id).group.defaultAgentId, null)
  db.close()
})

test('newer replies from muted members cannot hide the latest eligible speaker', async () => {
  const { db, manager, store, sentPrompts } = createGroupFixture()
  const group = manager.createGroup({ title: '默认续聊群' })
  const { b } = addTestMembers(manager, group.id)
  const muted = manager.addAgent(group.id, { name: '审查员', platformId: 'gemini' })
  store.appendMessage({ groupId: group.id, senderKind: 'agent', senderAgentId: b.id, senderName: b.name, text: '早先回复' })
  for (let index = 0; index < 50; index++) {
    store.appendMessage({ groupId: group.id, senderKind: 'agent', senderAgentId: muted.id, senderName: muted.name, text: '较新回复' })
  }
  manager.updateAgent(muted.id, { muted: true })
  manager.sendUserMessage(group.id, { text: '继续讨论' })
  await tick()
  assert.equal(sentPrompts[0].id, b.sessionId)
  db.close()
})

test('diagnoseRelayMentions reports no-handoff-line, boundary, muted, self, and code reasons without prefix false positives', () => {
  const agents = [
    { id: 'a1', name: '全栈开发', muted: false },
    { id: 'a2', name: '代码审查', muted: false },
    { id: 'a3', name: '静音审查', muted: true },
    { id: 'a4', name: '前端', muted: false },
    { id: 'a5', name: '前端开发', muted: false }
  ]
  const prose = diagnoseRelayMentions('@全栈开发 @代码审查请看 @静音审查 `@前端开发` @前端开发x', 'a1', agents)
  assert.deepEqual([...prose.targetIds], [])
  assert.deepEqual(JSON.parse(JSON.stringify(prose.skipped.map(item => [item.name, item.reason, item.nextChar ?? '']))), [
    ['全栈开发', 'no-handoff-line', ''],
    ['静音审查', 'no-handoff-line', ''],
    ['代码审查', 'boundary', '请'],
    ['前端开发', 'boundary', 'x']
  ])
  const handoff = diagnoseRelayMentions('【交接】@全栈开发 @静音审查 @代码审查请看', 'a1', agents)
  assert.deepEqual([...handoff.targetIds], [])
  assert.deepEqual(JSON.parse(JSON.stringify(handoff.skipped.map(item => [item.name, item.reason, item.nextChar ?? '']))), [
    ['全栈开发', 'self', ''],
    ['静音审查', 'muted', ''],
    ['代码审查', 'boundary', '请']
  ])
  const codeOnly = diagnoseRelayMentions('示例 `@代码审查`', 'a1', agents)
  assert.deepEqual(JSON.parse(JSON.stringify(codeOnly.skipped.map(item => [item.name, item.reason]))), [['代码审查', 'code']])
})

test('resetGroup clears messages, cursors, relay state, and starts new chats while keeping roles and config', async () => {
  const { db, manager, store, runtimes, sentPrompts, stopped } = createGroupFixture()
  const resetOrder = []
  let failResetFor = ''
  const group = manager.createGroup({ title: '协作群', dispatchMode: 'auto_relay', maxRelayTurns: 0 })
  const { a, b } = addTestMembers(manager, group.id)
  manager.updateAgent(a.id, { rolePrompt: '负责架构设计', muted: false })
  manager.updateAgent(b.id, { rolePrompt: '负责编码实现', muted: true })

  // Mark member a loaded (running after send), member b unloaded; hook resetForGroup.
  for (const agent of [a, b]) {
    const rt = runtimes.get(agent.sessionId)
    rt.resetForGroup = async () => {
      if (failResetFor === agent.id) throw new Error('页面正忙')
      resetOrder.push(`${agent.name}:${rt.isLoaded() ? 'loaded' : 'unloaded'}`)
      rt.__markIdle()
    }
  }

  manager.sendUserMessage(group.id, { text: '@架构师 第一轮' })
  await tick()
  manager.updateGroup(group.id, { paused: true })
  assert.ok(store.listMessages(group.id).length >= 2)

  // If a loaded member fails to reset, messages and cursors must NOT be wiped and unloaded member stays untouched.
  failResetFor = a.id
  await assert.rejects(() => manager.resetGroup(group.id), /架构师.*页面正忙/)
  assert.equal(resetOrder.length, 0)
  assert.ok(store.listMessages(group.id).some(msg => msg.text.includes('第一轮')))

  // Successful reset stops active delivery, resets loaded before unloaded, clears messages/cursors/paused, keeps roles.
  failResetFor = ''
  assert.equal(await manager.resetGroup(group.id), true)
  assert.equal(stopped.length, 1)
  assert.deepEqual(resetOrder, ['架构师:loaded', '开发者:unloaded'])

  const snap = manager.getSnapshot(group.id)
  assert.equal(snap.group.title, '协作群')
  assert.equal(snap.group.dispatchMode, 'auto_relay')
  assert.equal(snap.group.maxRelayTurns, 0)
  assert.equal(snap.group.paused, false)
  assert.equal(snap.relayCount, 0)
  assert.equal(snap.deliveries.length, 0)
  assert.equal(snap.agents.length, 2)
  assert.equal(snap.agents.find(item => item.id === a.id).rolePrompt, '负责架构设计')
  assert.equal(snap.agents.find(item => item.id === a.id).lastSeenGroupSeq, 0)
  assert.equal(snap.agents.find(item => item.id === b.id).rolePrompt, '负责编码实现')
  assert.equal(snap.agents.find(item => item.id === b.id).muted, true)
  assert.equal(snap.agents.find(item => item.id === b.id).lastSeenGroupSeq, 0)
  assert.equal(snap.messages.some(msg => msg.senderKind !== 'system'), false)
  assert.match(snap.messages[0].text, /已重置/)
  assert.equal(snap.messages[0].seq, 1)

  // Subsequent user message works cleanly and starts right after the reset notice.
  manager.sendUserMessage(group.id, { text: '@架构师 新一轮' })
  await tick()
  assert.equal(sentPrompts.length, 2)
  assert.match(sentPrompts[1].text, /新一轮/)
  assert.equal(store.listMessages(group.id).at(-2).seq, 2)
  db.close()
})

test('a partially reset group resends retained history to members that switched conversations', async () => {
  const { db, manager, store, runtimes, sentPrompts } = createGroupFixture()
  const group = manager.createGroup({ title: '协作群' })
  const { a, b } = addTestMembers(manager, group.id)
  manager.sendUserMessage(group.id, { text: '@全体 保留这段群历史' })
  await tick()
  for (const [index, agent] of [a, b].entries()) {
    runtimes.get(agent.sessionId).__markIdle()
    manager.onAgentReplySettled(agent.sessionId, agent.name + '已收到。', sentPrompts[index].turnId)
    await tick()
  }
  const previous = store.getAgent(b.id).lastSeenGroupSeq
  assert.ok(store.getAgent(a.id).lastSeenGroupSeq > 0 && previous > 0)
  runtimes.get(a.sessionId).resetForGroup = async () => {}
  runtimes.get(b.sessionId).resetForGroup = async () => { throw new Error('页面导航失败') }
  await assert.rejects(manager.resetGroup(group.id), /页面导航失败/)
  assert.equal(store.getAgent(a.id).lastSeenGroupSeq, 0)
  assert.equal(store.getAgent(b.id).lastSeenGroupSeq, previous)
  manager.sendUserMessage(group.id, { text: '@架构师 继续' })
  await tick()
  assert.match(sentPrompts[2].attachments[0].content, /保留这段群历史/)
  assert.match(sentPrompts[2].attachments[0].content, /架构师已收到/)
  db.close()
})

test('onWaitingReason surfaces draft-blocking retry reasons in snapshot and clears once sent', async () => {
  let resolveSend
  const { db, manager } = createGroupFixture(req => new Promise(resolve => {
    req.onWaitingReason?.('目标输入框有未发送草稿，请切入成员视图清空后自动继续…')
    resolveSend = () => {
      req.onWaitingReason?.('')
      resolve('ok')
    }
  }))
  const group = manager.createGroup({ title: '草稿阻塞' })
  addTestMembers(manager, group.id)
  manager.sendUserMessage(group.id, { text: '@架构师 你好' })
  await tick()
  assert.equal(manager.getSnapshot(group.id).deliveries[0].waitingReason, '目标输入框有未发送草稿，请切入成员视图清空后自动继续…')
  resolveSend()
  await tick()
  assert.equal(manager.getSnapshot(group.id).deliveries[0].status, 'working')
  assert.equal(manager.getSnapshot(group.id).deliveries[0].waitingReason, '')
  db.close()
})

test('onAgentTurnStopped preserves explicit DSML failure reason on the stopped message', async () => {
  const { db, manager, sentPrompts } = createGroupFixture()
  const group = manager.createGroup({ title: '停止原因' })
  const { a } = addTestMembers(manager, group.id)
  manager.sendUserMessage(group.id, { text: '@架构师 检查' })
  await tick()
  const reason = '模型输出了无法解析的 DSML 工具调用且未能自动重发，请切入原始网页点击「重新生成」后重试。'
  manager.onAgentTurnStopped(a.sessionId, sentPrompts[0].turnId, reason)
  const msg = manager.getSnapshot(group.id).messages.find(item => item.senderAgentId === a.id)
  assert.equal(msg.status, 'stopped')
  assert.equal(msg.error, reason)
  db.close()
})

test('parseGroupMentions and trailing handoff accept opening brackets while prose mentions stay inert', () => {
  const agents = [
    { id: 'self', name: '软件优化专家', muted: false },
    { id: 'short', name: '全栈', muted: false },
    { id: 'dev', name: '全栈开发', muted: false },
    { id: 'rev', name: '代码审查', muted: false }
  ]
  const reply = '完成后把 diff 和单测结果发出来，我 @代码审查（gemini）逐行过。\n【交接】@全栈开发（chatgpt）'
  assert.deepEqual([...extractRelayTargets(reply, 'self', agents)], ['dev'])
  assert.deepEqual([...extractRelayTargets('【交接】：@全栈开发（chatgpt）、@代码审查（gemini）', 'self', agents)], ['dev', 'rev'])
  assert.deepEqual([...extractRelayTargets('【交接】：@代码审查（gemini）、@全栈开发（chatgpt）', 'self', agents)], ['rev', 'dev'])
  assert.deepEqual([...parseGroupMentions('@全栈开发(chatgpt) @代码审查[gemini] @全栈开发【备注】', agents).agentIds], ['dev', 'rev'])
  assert.deepEqual([...parseGroupMentions('@代码审查(gemini) @全栈开发(chatgpt)', agents).agentIds], ['rev', 'dev'])
  assert.deepEqual(JSON.parse(JSON.stringify(extractRelayAction('**【汇总】@代码审查 @全栈开发**\n【任务完成】', 'self', agents))), {
    mode: 'join',
    targetIds: ['rev', 'dev']
  })
  assert.deepEqual(JSON.parse(JSON.stringify(diagnoseRelayMentions(reply, 'self', agents))), {
    targetIds: ['dev'],
    skipped: []
  })
})

test('explicit multi-@ defaults to parallel with peer awareness, supports per-message serial override in mention order, and never blocks unrelated agents', async () => {
  const { db, manager, sentPrompts, runtimes } = createGroupFixture()
  const group = manager.createGroup({ title: '真实并行群' })
  assert.equal(group.allOrder, 'parallel')
  const { a, b } = addTestMembers(manager, group.id)
  const c = manager.addAgent(group.id, { name: '审查员', platformId: 'gemini', accountId: 'default' })

  // Explicit @开发者 @架构师 starts both immediately in parallel with sibling & shared-cwd hints.
  manager.sendUserMessage(group.id, { text: '@开发者 @架构师 各自分析' })
  await tick()
  assert.deepEqual(sentPrompts.map(item => item.id), [b.sessionId, a.sessionId])
  assert.match(sentPrompts[0].text, /【并行协作】本轮同时并行派发给了：架构师/)
  assert.match(sentPrompts[0].text, /【目录提示】你与 架构师 共享同一工作目录/)
  assert.match(sentPrompts[1].text, /【并行协作】本轮同时并行派发给了：开发者/)

  // While a & b are working, an unrelated @审查员 starts immediately without waiting.
  manager.sendUserMessage(group.id, { text: '@审查员 顺便查下规范' })
  await tick()
  assert.equal(sentPrompts.length, 3)
  assert.equal(sentPrompts[2].id, c.sessionId)

  // Retry & forceAgentSpeak also run independently once their target agent is free.
  for (const agent of [a, b, c]) {
    runtimes.get(agent.sessionId).__markIdle()
    const turn = sentPrompts.find(item => item.id === agent.sessionId)
    manager.onAgentReplySettled(agent.sessionId, agent.name + ' 完成。', turn.turnId)
  }
  await tick()

  // Per-message serial override follows @ mention order (@开发者 before @架构师) and lets @审查员 run independently.
  sentPrompts.length = 0
  manager.sendUserMessage(group.id, { text: '@开发者 @架构师 先出实现再评审', dispatchOrder: 'serial' })
  await tick()
  assert.deepEqual(sentPrompts.map(item => item.id), [b.sessionId])

  manager.forceAgentSpeak(group.id, c.id, '独立补充')
  await tick()
  assert.deepEqual(sentPrompts.map(item => item.id), [b.sessionId, c.sessionId])

  // Failing c and retrying c while b is still busy must start c immediately too.
  runtimes.get(c.sessionId).__markIdle()
  manager.onAgentTurnStopped(c.sessionId, sentPrompts[1].turnId, '临时错误')
  const failedMsg = manager.getSnapshot(group.id).messages.find(msg => msg.senderAgentId === c.id && msg.status === 'stopped')
  manager.retryMessageDelivery(group.id, failedMsg.id)
  await tick()
  assert.deepEqual(sentPrompts.map(item => item.id), [b.sessionId, c.sessionId, c.sessionId])

  runtimes.get(b.sessionId).__markIdle()
  manager.onAgentReplySettled(b.sessionId, '开发者实现完毕。', sentPrompts[0].turnId)
  await tick()
  assert.deepEqual(sentPrompts.map(item => item.id), [b.sessionId, c.sessionId, c.sessionId, a.sessionId])
  assert.match(sentPrompts[3].attachments[0].content, /开发者实现完毕/)
  db.close()
})

test('auto-relay 【交接】 fans out in parallel, uses wave depth, and 【汇总】 waits for all siblings and coalesces into one turn', async () => {
  const { db, manager, sentPrompts, runtimes } = createGroupFixture()
  const group = manager.createGroup({ title: '菱形协作群', dispatchMode: 'auto_relay', maxRelayTurns: 2 })
  const arch = manager.addAgent(group.id, { name: '架构师', platformId: 'chatgpt', accountId: 'default' })
  const fe = manager.addAgent(group.id, { name: '前端', platformId: 'claude', accountId: 'default' })
  const be = manager.addAgent(group.id, { name: '后端', platformId: 'gemini', accountId: 'default' })
  const rev = manager.addAgent(group.id, { name: '审查员', platformId: 'deepseek', accountId: 'default' })

  manager.sendUserMessage(group.id, { text: '@架构师 拆解需求' })
  await tick()
  assert.equal(sentPrompts.length, 1)

  // Wave 1: 架构师 fans out to 前端 & 后端 in parallel!
  runtimes.get(arch.sessionId).__markIdle()
  manager.onAgentReplySettled(arch.sessionId, '分头开发。\n【交接】@前端 @后端', sentPrompts[0].turnId)
  await tick()
  assert.deepEqual(sentPrompts.slice(1).map(item => item.id), [fe.sessionId, be.sessionId])
  assert.equal(manager.getSnapshot(group.id).relayCount, 1)
  assert.match(sentPrompts[1].text, /【汇总】@成员名/)

  // 前端 finishes first and requests 【汇总】@审查员 -> MUST wait for 后端!
  runtimes.get(fe.sessionId).__markIdle()
  manager.onAgentReplySettled(fe.sessionId, '前端好了。\n【汇总】@审查员', sentPrompts[1].turnId)
  await tick()
  assert.equal(sentPrompts.length, 3, 'reviewer must wait for parallel sibling 后端')
  const waiting = manager.getSnapshot(group.id).deliveries.find(item => item.agentId === rev.id)
  assert.equal(waiting.status, 'waiting')
  assert.match(waiting.waitingReason, /后端/)

  // 后端 finishes and also requests 【汇总】@审查员 -> coalesces into ONE wave-2 delivery!
  runtimes.get(be.sessionId).__markIdle()
  manager.onAgentReplySettled(be.sessionId, '后端好了。\n【汇总】@审查员', sentPrompts[2].turnId)
  await tick()
  assert.equal(sentPrompts.length, 4, 'coalesced join must send exactly once')
  assert.equal(sentPrompts[3].id, rev.sessionId)
  assert.equal(manager.getSnapshot(group.id).relayCount, 2)
  assert.match(sentPrompts[3].text, /前端好了/)
  assert.match(sentPrompts[3].text, /后端好了/)

  // Wave 2 is at maxRelayTurns = 2, so handing off again is blocked cleanly.
  runtimes.get(rev.sessionId).__markIdle()
  manager.onAgentReplySettled(rev.sessionId, '需继续。\n【交接】@架构师', sentPrompts[3].turnId)
  await tick()
  assert.equal(sentPrompts.length, 4)
  assert.equal(manager.getSnapshot(group.id).messages.some(msg => msg.text.includes('达到自动接力上限')), true)
  db.close()
})

test('【汇总】 releases cleanly with an incomplete-sibling note when a peer fails', async () => {
  const { db, manager, sentPrompts, runtimes } = createGroupFixture()
  const group = manager.createGroup({ title: '失败不死锁', dispatchMode: 'auto_relay', maxRelayTurns: 3 })
  const a = manager.addAgent(group.id, { name: '前端', platformId: 'chatgpt', accountId: 'default' })
  const b = manager.addAgent(group.id, { name: '后端', platformId: 'claude', accountId: 'default' })
  const c = manager.addAgent(group.id, { name: '审查员', platformId: 'gemini', accountId: 'default' })

  manager.sendUserMessage(group.id, { text: '@前端 @后端 并行开发' })
  await tick()
  runtimes.get(a.sessionId).__markIdle()
  manager.onAgentReplySettled(a.sessionId, '前端完成。\n【汇总】@审查员', sentPrompts[0].turnId)
  await tick()
  assert.equal(sentPrompts.length, 2)

  // Peer b stops/fails -> barrier releases c with status note!
  runtimes.get(b.sessionId).__markIdle()
  manager.onAgentTurnStopped(b.sessionId, sentPrompts[1].turnId, '网络超时')
  await tick()
  assert.equal(sentPrompts.length, 3)
  assert.equal(sentPrompts[2].id, c.sessionId)
  assert.match(sentPrompts[2].text, /后端（失败）/)
  db.close()
})

test('a summary can target a sibling whose turn is still queued', async t => {
  let releaseStop
  const stopDeferred = new Promise(resolve => { releaseStop = resolve })
  const { db, manager, sentPrompts, runtimes } = createGroupFixture(undefined, {
    onStop: () => stopDeferred.then(() => 'ok')
  })
  t.after(() => db.close())
  const group = manager.createGroup({ title: '排队汇总', dispatchMode: 'auto_relay' })
  const { a, b } = addTestMembers(manager, group.id)
  manager.sendUserMessage(group.id, { text: `@${b.name} 先处理旧任务` })
  await tick()
  manager.sendUserMessage(group.id, { text: `@${a.name} @${b.name} 并行处理新任务` })
  await tick()
  assert.equal(sentPrompts.length, 2)
  assert.match(manager.getSnapshot(group.id).deliveries.find(item => item.agentId === b.id && item.status === 'queued').waitingReason, /正在打断上一轮/)
  runtimes.get(a.sessionId).__markIdle()
  manager.onAgentReplySettled(a.sessionId, `A 完成。\n【汇总】@${b.name}`, sentPrompts[1].turnId)
  await tick()
  assert.equal(sentPrompts.length, 2)
  releaseStop()
  await tick()
  assert.equal(sentPrompts[2].id, b.sessionId)
  assert.match(sentPrompts[2].text, /并行处理新任务/)
  runtimes.get(b.sessionId).__markIdle()
  manager.onAgentReplySettled(b.sessionId, 'B 的新任务完成。', sentPrompts[2].turnId)
  await tick()
  assert.equal(sentPrompts[3].id, b.sessionId)
  assert.match(sentPrompts[3].text, /A 完成/)
})

test('an immediate handoff runs separately from a pending summary and the summary includes earlier failures', async t => {
  const { db, manager, sentPrompts, runtimes } = createGroupFixture()
  t.after(() => db.close())
  const group = manager.createGroup({ title: '交接独立派发', dispatchMode: 'auto_relay' })
  const a = manager.addAgent(group.id, { name: 'A', platformId: 'chatgpt', accountId: 'default' })
  const b = manager.addAgent(group.id, { name: 'B', platformId: 'claude', accountId: 'default' })
  const c = manager.addAgent(group.id, { name: 'C', platformId: 'gemini', accountId: 'default' })
  const d = manager.addAgent(group.id, { name: 'D', platformId: 'deepseek', accountId: 'default' })
  manager.sendUserMessage(group.id, { text: '@A @B @D 并行执行' })
  await tick()
  runtimes.get(a.sessionId).__markIdle()
  manager.onAgentReplySettled(a.sessionId, 'A 完成。\n【汇总】@C', sentPrompts[0].turnId)
  runtimes.get(b.sessionId).__markIdle()
  manager.onAgentReplySettled(b.sessionId, '独立交接。\n【交接】@C', sentPrompts[1].turnId)
  await tick()
  assert.equal(sentPrompts[3].id, c.sessionId)
  assert.match(sentPrompts[3].text, /独立交接/)
  assert.equal(manager.getSnapshot(group.id).deliveries.find(item => item.agentId === c.id && item.status === 'waiting').waitingReason.includes('D'), true)
  runtimes.get(c.sessionId).__markIdle()
  manager.onAgentReplySettled(c.sessionId, '交接完成。', sentPrompts[3].turnId)
  runtimes.get(d.sessionId).__markIdle()
  manager.onAgentTurnStopped(d.sessionId, sentPrompts[2].turnId, '网络中断')
  await tick()
  assert.match(sentPrompts[4].text, /D（失败）/)

  manager.sendUserMessage(group.id, { text: '@A @B 再试一次' })
  await tick()
  runtimes.get(b.sessionId).__markIdle()
  manager.onAgentTurnStopped(b.sessionId, sentPrompts[6].turnId, '网络中断')
  runtimes.get(a.sessionId).__markIdle()
  manager.onAgentReplySettled(a.sessionId, 'A 最后完成。\n【汇总】@D', sentPrompts[5].turnId)
  await tick()
  assert.equal(sentPrompts[7].id, d.sessionId)
  assert.match(sentPrompts[7].text, /B（失败）/)
})

test('a long merged summary keeps every source in its attachment', async t => {
  const { db, manager, sentPrompts, runtimes } = createGroupFixture()
  t.after(() => db.close())
  const group = manager.createGroup({ title: '长汇总', dispatchMode: 'auto_relay' })
  const { a, b } = addTestMembers(manager, group.id)
  const c = manager.addAgent(group.id, { name: '审查员', platformId: 'gemini', accountId: 'default' })
  manager.sendUserMessage(group.id, { text: `@${a.name} @${b.name} 执行` })
  await tick()
  const longReply = '细节'.repeat(GROUP_USER_TEXT_MAX / 2) + '第一份结论'
  runtimes.get(a.sessionId).__markIdle()
  manager.onAgentReplySettled(a.sessionId, `${longReply}\n【汇总】@审查员`, sentPrompts[0].turnId)
  runtimes.get(b.sessionId).__markIdle()
  manager.onAgentReplySettled(b.sessionId, '第二份结论\n【汇总】@审查员', sentPrompts[1].turnId)
  await tick()
  const summary = sentPrompts[2]
  assert.equal(summary.id, c.sessionId)
  assert.match(summary.text, /随消息上传的附件/)
  assert.ok(summary.attachments[0].content.includes(longReply))
  assert.match(summary.attachments[0].content, /第二份结论/)
})

test('merging pending summaries does not consume a slot or stop at the dispatch cap', async t => {
  const cap = GROUP_MAX_RELAY_DISPATCHES_PER_TURN
  const accounts = Array.from({ length: cap + 4 }, (_, index) => ({ id: `account-${index}`, label: `账号 ${index}` }))
  const { db, manager, sentPrompts, runtimes } = createGroupFixture(() => 'ok', { listAccounts: () => accounts })
  t.after(() => db.close())
  const group = manager.createGroup({ title: '额度与合并', dispatchMode: 'auto_relay' })
  const agents = accounts.map((account, index) => manager.addAgent(group.id, { name: `M${index}`, platformId: 'chatgpt', accountId: account.id }))
  const firstTargets = agents.slice(3, cap + 2).map(agent => `@${agent.name}`).join(' ')
  const lastSlot = agents[cap + 2]
  const overCap = agents[cap + 3]
  manager.sendUserMessage(group.id, { text: '@M0 @M1 @M2 启动' })
  await tick()
  for (const [index, text] of [
    `第一份结果\n【汇总】${firstTargets}`,
    `第二份结果\n【汇总】@M3 @${lastSlot.name}`,
    `第三份结果\n【汇总】@M3 @${overCap.name}`
  ].entries()) {
    runtimes.get(agents[index].sessionId).__markIdle()
    manager.onAgentReplySettled(agents[index].sessionId, text, sentPrompts[index].turnId)
  }
  await tick()
  const merged = sentPrompts.find(item => item.id === agents[3].sessionId)
  assert.match(merged.text, /第二份结果/)
  assert.match(merged.text, /第三份结果/)
  assert.equal(sentPrompts.some(item => item.id === lastSlot.sessionId), true)
  assert.equal(sentPrompts.some(item => item.id === overCap.sessionId), false)
})

test('a stale explicit recipient cannot turn into a default recipient', async t => {
  const { db, manager, sentPrompts } = createGroupFixture()
  t.after(() => db.close())
  const group = manager.createGroup({ title: '过期点名' })
  const { b } = addTestMembers(manager, group.id)
  await manager.removeAgent(b.id)
  assert.throws(() => manager.sendUserMessage(group.id, { text: '发给原收件人', targetAgentIds: [b.id] }), /已移出群聊/)
  await tick()
  assert.equal(sentPrompts.length, 0)
  assert.equal(manager.getSnapshot(group.id).messages.some(message => message.text === '发给原收件人'), false)
})

test('normal parallel 【交接】 coalesces duplicate queued targets and safety cap stops runaway fan-out', async () => {
  const { db, manager, sentPrompts, runtimes } = createGroupFixture()
  const group = manager.createGroup({ title: '防爆与去重', dispatchMode: 'auto_relay', maxRelayTurns: 10 })
  const a = manager.addAgent(group.id, { name: 'A', platformId: 'chatgpt', accountId: 'default' })
  const b = manager.addAgent(group.id, { name: 'B', platformId: 'claude', accountId: 'default' })
  const c = manager.addAgent(group.id, { name: 'C', platformId: 'gemini', accountId: 'default' })

  // Keep C busy with an unrelated message while A and B both finish and hand off to C.
  manager.sendUserMessage(group.id, { text: '@C 先忙别的' })
  await tick()
  manager.sendUserMessage(group.id, { text: '@A @B 各自检查' })
  await tick()
  const turnA = sentPrompts.find(item => item.id === a.sessionId)
  const turnB = sentPrompts.find(item => item.id === b.sessionId)
  const turnC = sentPrompts.find(item => item.id === c.sessionId)
  runtimes.get(a.sessionId).__markIdle()
  manager.onAgentReplySettled(a.sessionId, 'A 结论。\n【交接】@C', turnA.turnId)
  runtimes.get(b.sessionId).__markIdle()
  manager.onAgentReplySettled(b.sessionId, 'B 结论。\n【交接】@C', turnB.turnId)
  await tick()
  const activeForC = manager.getSnapshot(group.id).deliveries.filter(item => item.agentId === c.id && item.status === 'working')
  assert.equal(activeForC.length, 1, 'duplicate handoffs from same batch should interrupt old work and coalesce into one active turn')
  const mergedTurn = sentPrompts.at(-1)
  assert.equal(mergedTurn.id, c.sessionId)
  assert.match(mergedTurn.text, /A 结论/)
  assert.match(mergedTurn.text, /B 结论/)

  // Verify runaway fan-out safety cap triggers before infinite explosion.
  const limitGroup = manager.createGroup({ title: '保护上限', dispatchMode: 'auto_relay', maxRelayTurns: 10 })
  const x = manager.addAgent(limitGroup.id, { name: 'X', platformId: 'chatgpt', accountId: 'default' })
  const y = manager.addAgent(limitGroup.id, { name: 'Y', platformId: 'claude', accountId: 'default' })
  const z = manager.addAgent(limitGroup.id, { name: 'Z', platformId: 'gemini', accountId: 'default' })
  const w = manager.addAgent(limitGroup.id, { name: 'W', platformId: 'deepseek', accountId: 'default' })
  const limitMembers = [x, y, z, w]
  manager.sendUserMessage(limitGroup.id, { text: '@X 启动' })
  await tick()
  const startLen = sentPrompts.length
  let cursor = startLen - 1
  for (let i = 0; i < GROUP_MAX_RELAY_DISPATCHES_PER_TURN + 12 && cursor < sentPrompts.length; cursor++) {
    const cur = sentPrompts[cursor]
    const active = manager.getSnapshot(limitGroup.id).deliveries.find(item => item.id === cur.turnId && item.status === 'working')
    if (!active) continue
    const speaker = limitMembers.find(item => item.sessionId === cur.id)
    const others = limitMembers.filter(item => item.id !== speaker.id).map(item => '@' + item.name).join(' ')
    runtimes.get(cur.id).__markIdle()
    manager.onAgentReplySettled(cur.id, `第 ${i} 次。\n【交接】${others}`, cur.turnId)
    i++
    await tick()
  }
  assert.equal(
    manager.getSnapshot(limitGroup.id).messages.some(msg => msg.text.includes('总接力派发保护上限')),
    true
  )
  db.close()
})

test('worktree isolation clears sharesCwdWith, injects worktree prompt, rolls back on create failure, and keeps files on removeAgent', async () => {
  let failCreate = false
  const removedCalls = []
  const worktreeService = {
    isDirectory: () => true,
    createWorktree: async opts => {
      if (failCreate) throw new Error('不是 Git 仓库')
      return {
        repoRoot: 'C:\\repo',
        worktreePath: `C:\\repo-worktrees\\${opts.agentId.slice(0, 6)}`,
        branch: opts.branchName || `group/${opts.groupId.slice(0, 6)}/${opts.agentId.slice(0, 6)}`
      }
    },
    removeWorktree: async opts => {
      removedCalls.push(opts)
      return { removed: true, branchDeleted: true }
    },
    getStatus: async () => ({ exists: true, dirty: false, changedCount: 0, branch: 'feat/a' })
  }
  const { db, manager, sentPrompts, runtimes } = createGroupFixture(() => 'ok', { worktreeService })
  const group = manager.createGroup({ title: '并行编码群', localCwd: 'C:\\repo' })
  const a = manager.addAgent(group.id, { name: '前端', platformId: 'chatgpt', accountId: 'default' })
  const b = manager.addAgent(group.id, { name: '后端', platformId: 'claude', accountId: 'default' })

  // Initially sharing C:\repo.
  let snap = manager.getSnapshot(group.id)
  assert.deepEqual(snap.agentStates.find(s => s.agentId === a.id).sharesCwdWith, ['后端'])

  // Rolling back addAgentAsync if worktree creation fails leaves no orphan agent.
  failCreate = true
  await assert.rejects(
    () => manager.addAgentAsync(group.id, { name: '测试', platformId: 'gemini', accountId: 'default', createWorktree: true }),
    /不是 Git 仓库/
  )
  assert.equal(manager.getSnapshot(group.id).agents.length, 2)
  failCreate = false

  // Creating a worktree isolates 前端, clears sharesCwdWith, and tells the prompt about its branch.
  const isolated = await manager.createAgentWorktree(a.id, { branchName: 'feat/frontend' })
  assert.equal(isolated.worktreeBranch, 'feat/frontend')
  snap = manager.getSnapshot(group.id)
  assert.deepEqual(snap.agentStates.find(s => s.agentId === a.id).sharesCwdWith, [])
  assert.deepEqual(snap.agentStates.find(s => s.agentId === b.id).sharesCwdWith, [])

  manager.sendUserMessage(group.id, { text: '@前端 @后端 开始写代码' })
  await tick()
  assert.match(sentPrompts.find(p => p.id === a.sessionId).text, /你的独立工作区：.*feat\/frontend/)
  assert.doesNotMatch(sentPrompts.find(p => p.id === a.sessionId).text, /【目录提示】/)

  // Removing cwd change while running is blocked.
  await assert.rejects(() => manager.removeAgentWorktree(a.id), /当前任务完成后/)

  // Mark idle, removeAgent keeps the worktree on disk (never auto-deletes) and notifies user.
  runtimes.get(a.sessionId).__markIdle()
  manager.onAgentReplySettled(a.sessionId, '前端好了。', sentPrompts.find(p => p.id === a.sessionId).turnId)
  await tick()
  await manager.removeAgent(a.id)
  assert.equal(removedCalls.length, 0)
  assert.equal(manager.getSnapshot(group.id).messages.some(msg => msg.text.includes('独立 worktree 已保留未删除')), true)
  db.close()
})

test('worktree operations hold only the affected member and restore the directory if deletion fails', async t => {
  let finishCreate
  let failRemove
  const worktreeService = {
    isDirectory: () => true,
    createWorktree: () => new Promise(resolve => { finishCreate = resolve }),
    removeWorktree: () => new Promise((_resolve, reject) => { failRemove = reject })
  }
  const { db, manager, sentPrompts, runtimes } = createGroupFixture(() => 'ok', { worktreeService })
  t.after(() => db.close())
  const group = manager.createGroup({ title: '工作目录操作与派发' })
  const { a, b } = addTestMembers(manager, group.id)
  assert.throws(() => manager.addAgent(group.id, {
    name: '测试', platformId: 'gemini', accountId: 'default', localCwd: '  '
  }), /请输入或选择本机工作目录/)

  const creating = manager.createAgentWorktree(a.id)
  manager.sendUserMessage(group.id, { text: `@${a.name} @${b.name} 开始` })
  await tick()
  assert.deepEqual(sentPrompts.map(item => item.id), [b.sessionId])
  await assert.rejects(() => manager.removeAgent(a.id), /工作目录操作完成/)
  finishCreate({ repoRoot: 'C:\\repo', worktreePath: 'C:\\repo-wt', branch: 'feat/worktree' })
  await creating
  await tick()
  assert.equal(sentPrompts[1].id, a.sessionId)
  assert.match(sentPrompts[1].text, /独立工作区/)
  runtimes.get(a.sessionId).__markIdle()
  manager.onAgentReplySettled(a.sessionId, '已完成。', sentPrompts[1].turnId)

  const removing = manager.removeAgentWorktree(a.id)
  await tick()
  assert.equal(runtimes.get(a.sessionId).getCwd(), 'C:\\repo')
  manager.sendUserMessage(group.id, { text: `@${a.name} 下一项` })
  await tick()
  assert.equal(sentPrompts.length, 2)
  failRemove(new Error('还有未提交改动'))
  await assert.rejects(removing, /还有未提交改动/)
  await tick()
  assert.equal(runtimes.get(a.sessionId).getCwd(), 'C:\\repo-wt')
  assert.equal(sentPrompts[2].id, a.sessionId)
  assert.match(sentPrompts[2].text, /独立工作区/)
})

test('a member outside its recorded worktree loses the isolation hint and stays in its current directory on removal', async t => {
  const worktreeService = {
    isDirectory: () => true,
    createWorktree: async () => ({ repoRoot: 'C:\\repo', worktreePath: 'C:\\repo-wt', branch: 'feat/worktree' }),
    removeWorktree: async () => ({ removed: true, branchDeleted: false })
  }
  const { db, manager, sentPrompts, runtimes } = createGroupFixture(() => 'ok', { worktreeService })
  t.after(() => db.close())
  const group = manager.createGroup({ title: '实时目录' })
  const { a } = addTestMembers(manager, group.id)
  const runtime = runtimes.get(a.sessionId)
  await manager.createAgentWorktree(a.id)
  await runtime.setWorkingDirectory('C:\\repo-wt\\src')
  assert.equal(manager.getSnapshot(group.id).agentStates[0].usingWorktree, true)
  await runtime.setWorkingDirectory('C:\\repo-wt-other')
  assert.equal(manager.getSnapshot(group.id).agentStates[0].usingWorktree, false)
  manager.sendUserMessage(group.id, { text: `@${a.name} 开始` })
  await tick()
  assert.doesNotMatch(sentPrompts[0].text, /独立工作区/)
  runtime.__markIdle()
  manager.onAgentReplySettled(a.sessionId, '完成。', sentPrompts[0].turnId)
  await manager.removeAgentWorktree(a.id)
  assert.equal(runtime.getCwd(), 'C:\\repo-wt-other')
})

test('suggestDuplicateAgentName generates unique bounded copy names', () => {
  assert.equal(suggestDuplicateAgentName('通用软件优化专家', [{ name: '通用软件优化专家' }]), '通用软件优化专家 2')
  assert.equal(
    suggestDuplicateAgentName('通用软件优化专家', [{ name: '通用软件优化专家' }, { name: '通用软件优化专家 2' }]),
    '通用软件优化专家 3'
  )
  assert.equal(
    suggestDuplicateAgentName('开发 2', [{ name: '开发' }, { name: '开发 2' }]),
    '开发 3'
  )
  const longName = '一'.repeat(32)
  const suggested = suggestDuplicateAgentName(longName, [{ name: longName }])
  assert.ok(suggested.length <= 32)
  assert.ok(suggested.endsWith(' 2'))
})

test('updateAgentAsync switches platform or account, enforces uniqueness/idle guards, and resets lastSeenGroupSeq', async t => {
  const accountsByPlatform = {
    chatgpt: [
      { id: 'default', label: '默认账号', hasQuota: true },
      { id: 'acc-2', label: '工作号 2', hasQuota: true },
      { id: 'acc-pending', label: '清理中', hasQuota: true, cleanupPending: true }
    ],
    claude: [
      { id: 'default', label: 'Claude 默认', hasQuota: true },
      { id: 'claude-2', label: 'Claude 备号', hasQuota: true }
    ]
  }
  const { db, manager, store, sentPrompts, runtimes } = createGroupFixture(() => 'ok', {
    listAccounts: platformId => accountsByPlatform[platformId] ?? [{ id: 'default', label: '默认账号', hasQuota: true }]
  })
  t.after(() => db.close())
  const group = manager.createGroup({ title: '切换身份' })
  const a = manager.addAgent(group.id, { name: '开发', platformId: 'chatgpt', accountId: 'default' })
  const b = manager.addAgent(group.id, { name: '审查', platformId: 'claude', accountId: 'default' })

  // Advance a's cursor so we can verify identity switch resets it to 0.
  manager.sendUserMessage(group.id, { text: `@${a.name} 首轮消息` })
  await tick()
  runtimes.get(a.sessionId).__markIdle()
  manager.onAgentReplySettled(a.sessionId, '已收到。', sentPrompts[0].turnId)
  assert.ok(store.getAgent(a.id).lastSeenGroupSeq > 0)

  // Synchronous updateAgent rejects identity changes.
  assert.throws(() => manager.updateAgent(a.id, { platformId: 'claude', accountId: 'claude-2' }), /异步更新/)
  // Non-identity sync edit preserves lastSeenGroupSeq.
  const kept = await manager.updateAgentAsync(a.id, { rolePrompt: '专注后端' })
  assert.ok(kept.lastSeenGroupSeq > 0)
  // Cleanup-pending account and duplicate name are rejected before touching runtime.
  await assert.rejects(() => manager.updateAgentAsync(a.id, { platformId: 'chatgpt', accountId: 'acc-pending' }), /不可用/)
  await assert.rejects(() => manager.updateAgentAsync(a.id, { name: '审查', platformId: 'chatgpt', accountId: 'acc-2' }), /同名/)
  assert.equal(runtimes.get(a.sessionId).getPlatformId(), 'chatgpt')
  assert.equal(runtimes.get(a.sessionId).getAccountId(), 'default')

  // Switching onto an account already used by another member in the same group is allowed.
  const sharedSwitched = await manager.updateAgentAsync(a.id, { platformId: 'claude', accountId: 'default' })
  assert.equal(sharedSwitched.platformId, 'claude')
  assert.equal(sharedSwitched.accountId, 'default')
  assert.equal(store.getAgent(b.id).accountId, 'default')

  // Same-platform switch to another account updates identity, name, prompt, resets cursor and logs system message.
  const sameSwitched = await manager.updateAgentAsync(a.id, {
    name: '后端开发',
    rolePrompt: '负责 API 与数据库',
    platformId: 'chatgpt',
    accountId: 'acc-2'
  })
  assert.equal(sameSwitched.name, '后端开发')
  assert.equal(sameSwitched.platformId, 'chatgpt')
  assert.equal(sameSwitched.accountId, 'acc-2')
  assert.equal(sameSwitched.lastSeenGroupSeq, 0)
  assert.equal(runtimes.get(a.sessionId).getAccountId(), 'acc-2')

  // Cross-platform switch while the other platform's default account is occupied by b.
  let finishSwitch
  const originalSwitch = runtimes.get(a.sessionId).switchIdentity
  runtimes.get(a.sessionId).switchIdentity = async (nextPlatformId, nextAccountId) => {
    await new Promise(resolve => { finishSwitch = resolve })
    await originalSwitch(nextPlatformId, nextAccountId)
  }
  const switching = manager.updateAgentAsync(a.id, { platformId: 'claude', accountId: 'claude-2' })
  await tick()
  // While switching, queued delivery and removeAgent must wait / be blocked.
  manager.sendUserMessage(group.id, { text: `@${sameSwitched.name} 切完再执行` })
  await tick()
  assert.equal(sentPrompts.length, 1)
  await assert.rejects(() => manager.removeAgent(a.id), /切换平台或账号/)
  finishSwitch()
  const crossSwitched = await switching
  await tick()
  assert.equal(crossSwitched.platformId, 'claude')
  assert.equal(crossSwitched.accountId, 'claude-2')
  assert.equal(crossSwitched.lastSeenGroupSeq, 0)
  assert.equal(runtimes.get(a.sessionId).getPlatformId(), 'claude')
  assert.equal(runtimes.get(a.sessionId).getAccountId(), 'claude-2')
  assert.equal(sentPrompts.length, 2)
  assert.ok(sentPrompts[1].attachments.length > 0, 'fresh identity receives unread group history delta attachment')
  assert.match(manager.getSnapshot(group.id).messages.filter(m => m.senderKind === 'system').map(m => m.text).join('\n'), /已切换为 claude（Claude 备号）/)
  assert.equal(store.getAgent(b.id).accountId, 'default')
})

test('a failed identity switch resumes an automatic relay on the original platform', async t => {
  const { db, manager, store, runtimes, sentPrompts } = createGroupFixture()
  t.after(() => db.close())
  const group = manager.createGroup({ title: '切换失败的接力', dispatchMode: 'auto_relay' })
  const sender = manager.addAgent(group.id, { name: '架构师', platformId: 'claude' })
  const recipient = manager.addAgent(group.id, { name: '开发', platformId: 'chatgpt' })
  let rejectSwitch
  runtimes.get(recipient.sessionId).switchIdentity = () => new Promise((_resolve, reject) => { rejectSwitch = reject })

  manager.sendUserMessage(group.id, { text: '@架构师 开始' })
  await tick()
  const switching = manager.updateAgentAsync(recipient.id, { name: '新开发', platformId: 'gemini' })
  runtimes.get(sender.sessionId).__markIdle()
  manager.onAgentReplySettled(sender.sessionId, '请接手。\n【交接】@开发', sentPrompts[0].turnId)
  assert.equal(manager.getSnapshot(group.id).deliveries.find(item => item.agentId === recipient.id).status, 'queued')

  const conflict = new Error('网页仍在回答')
  rejectSwitch(conflict)
  await assert.rejects(switching, /仍在回答/)
  await tick()
  assert.equal(store.getAgent(recipient.id).platformId, 'chatgpt')
  assert.equal(sentPrompts[1]?.id, recipient.sessionId)
  assert.equal(manager.getSnapshot(group.id).deliveries.find(item => item.agentId === recipient.id).status, 'working')
  assert.equal(manager.updateAgent(sender.id, { name: '新开发' }).name, '新开发', 'a rejected switch releases the pending name')
})

test('a pending identity edit reserves its name against concurrent rename and add operations', async t => {
  const { db, manager, store, runtimes } = createGroupFixture()
  t.after(() => db.close())
  const group = manager.createGroup({ title: '切换身份和名称' })
  const agent = manager.addAgent(group.id, { name: 'A', platformId: 'chatgpt' })
  const other = manager.addAgent(group.id, { name: 'B', platformId: 'claude' })
  const standalone = createFakeRuntime({ id: 'standalone', title: 'Reviewer', platformId: 'deepseek' })
  runtimes.set(standalone.id, standalone)
  const runtime = runtimes.get(agent.sessionId)
  const originalSwitch = runtime.switchIdentity
  let finishSwitch
  runtime.switchIdentity = async (platformId, accountId) => {
    await new Promise(resolve => { finishSwitch = resolve })
    await originalSwitch(platformId, accountId)
  }

  const switching = manager.updateAgentAsync(agent.id, { name: 'Reviewer', platformId: 'gemini' })
  assert.throws(() => manager.updateAgent(other.id, { name: 'reviewer' }), /同名/)
  assert.throws(() => manager.addAgent(group.id, { name: 'reviewer', platformId: 'deepseek' }), /同名/)
  assert.throws(() => manager.addExistingSessionToGroup(group.id, standalone.id), /同名/)
  finishSwitch()

  const updated = await switching
  assert.equal(updated.name, 'Reviewer')
  assert.equal(updated.platformId, 'gemini')
  assert.equal(runtime.getPlatformId(), 'gemini')
  assert.equal(store.getAgent(other.id).name, 'B')
})

function mountAgentDialog(props, api) {
  const slots = []
  let cursor = 0
  let accountEffect, portalEffect
  const useSlot = initialize => {
    const index = cursor++
    if (!(index in slots)) slots[index] = initialize()
    return index
  }
  const jsx = (type, props) => ({ type, props })
  const { GroupAgentDialog } = loadTs('../src/renderer/src/components/GroupDialogs.tsx', {
    react: {
      useState(initial) {
        const index = useSlot(() => typeof initial === 'function' ? initial() : initial)
        return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value }]
      },
      useId: () => 'agent-name',
      useRef(initial) { return slots[useSlot(() => ({ current: initial }))] },
      useMemo: calculate => calculate(),
      useEffect: effect => { accountEffect = effect },
      useLayoutEffect: effect => { portalEffect = effect }
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'fragment' },
    '@base-ui/react/dialog': { Dialog: { Root: 'root', Portal: 'portal', Popup: 'popup', Backdrop: 'backdrop', Title: 'title' } },
    '@shared/platforms': (() => {
      const platforms = [
        { id: 'chatgpt', label: 'ChatGPT' },
        { id: 'deepseek', label: 'DeepSeek' },
        { id: 'claude', label: 'Claude' },
        { id: 'gemini', label: 'Gemini' },
        { id: 'aistudio', label: 'AI Studio' }
      ]
      return { CHAT_PLATFORMS: platforms, platformById: id => platforms.find(item => item.id === id) }
    })(),
    '@shared/platform-accounts': platformAccounts,
    '@shared/group-chat': groupChat,
    '@shared/group-role-sync': groupRoleSync,
    './AppPopover': {},
    './GroupAgentAssistantPanel': { default: () => null },
    '../group-drafts': { clearGroupDraftAndCache() {} },
    './GroupDialogs.css': {}
  }, { window: { api } })

  const render = () => {
    cursor = 0
    const tree = GroupAgentDialog({ groupId: 'group', standaloneSessions: [], editingAgent: null, ...props })
    const elements = []
    const visit = node => {
      if (Array.isArray(node)) node.forEach(visit)
      else if (node?.props) { elements.push(node); visit(node.props.children) }
    }
    visit(tree)
    return elements
  }
  render().find(node => node.type === 'span' && node.props.hidden).props.ref.current = { closest: () => ({}) }
  portalEffect()
  render()
  return { render, loadAccounts: () => accountEffect() }
}

const defaultAccount = { id: 'default', label: '默认账号', hasQuota: true }
const originalAgent = { id: 'agent', name: '开发', platformId: 'chatgpt', accountId: 'default', color: '#ffffff' }
const freeAccount = { id: 'free', label: '空闲账号', hasQuota: true }

test('parallel dispatch for same-account agents serializes submit and clears waiting state once sending starts', async () => {
  const coordinator = new AccountSendCoordinator()
  const activeSends = []
  let maxConcurrentSends = 0
  const releaseSend = []
  const { db, manager } = createGroupFixture(async req => {
    const key = `${req.platformId}:${req.accountId}`
    const permit = await coordinator.acquire(key, req.groupTurnId, req.groupTurnId, req.signal, req.onWaitingReason)
    try {
      req.onWaitingReason?.('')
      activeSends.push(req.groupTurnId)
      maxConcurrentSends = Math.max(maxConcurrentSends, activeSends.length)
      await new Promise(resolve => releaseSend.push(resolve))
      const idx = activeSends.indexOf(req.groupTurnId)
      if (idx >= 0) activeSends.splice(idx, 1)
      return 'ok'
    } finally {
      permit.release()
    }
  }, { accountSendCoordinator: coordinator })

  const group = manager.createGroup({ title: '同号并行群', allOrder: 'parallel' })
  const a = manager.addAgent(group.id, { name: '开发A', platformId: 'chatgpt', accountId: 'default' })
  const b = manager.addAgent(group.id, { name: '开发B', platformId: 'chatgpt', accountId: 'default' })
  manager.sendUserMessage(group.id, { text: '@全体 并行检查', targetAll: true })
  await tick()

  assert.equal(maxConcurrentSends, 1)
  let deliveries = manager.getSnapshot(group.id).deliveries
  assert.equal(deliveries.find(item => item.agentId === a.id).status, 'sending')
  const bWaiting = deliveries.find(item => item.agentId === b.id)
  assert.equal(bWaiting.status, 'waiting')
  assert.match(bWaiting.waitingReason, /等待同账号/)

  // Once A finishes submitting, B clears waitingReason and moves into sending.
  releaseSend.shift()()
  await tick()
  deliveries = manager.getSnapshot(group.id).deliveries
  assert.equal(deliveries.find(item => item.agentId === a.id).status, 'working')
  assert.equal(deliveries.find(item => item.agentId === b.id).status, 'sending')
  assert.equal(deliveries.find(item => item.agentId === b.id).waitingReason, '')

  releaseSend.shift()()
  await tick()
  deliveries = manager.getSnapshot(group.id).deliveries
  assert.equal(deliveries.find(item => item.agentId === b.id).status, 'working')
  db.close()
})

test('GroupAgentDialog allows reusing accounts already in the group and lists all sharing members', async () => {
  const peer = { id: 'peer', name: '评审', platformId: 'chatgpt', accountId: 'default', color: '#000000' }
  const dialog = mountAgentDialog({ existingAgents: [originalAgent, peer] }, {
    listPlatformAccounts: async () => [defaultAccount]
  })
  dialog.loadAccounts()
  await tick()
  const elements = dialog.render()
  const accountSelect = elements.filter(node => node.type === 'select')[1]
  assert.equal(accountSelect.props.value, 'default')
  const defaultOption = elements.find(node => node.type === 'option' && node.props.value === 'default')
  assert.equal(Boolean(defaultOption.props.disabled), false)
  assert.match(defaultOption.props.children.join(''), /同群已有：开发、评审/)
  assert.equal(elements.find(node => node.props.type === 'submit').props.disabled, false)
})

test('replaying the initial account effect still preselects an unused account for a role copy', async () => {
  const dialog = mountAgentDialog({ existingAgents: [originalAgent], cloneFromAgent: originalAgent }, {
    listPlatformAccounts: async () => [defaultAccount, freeAccount]
  })
  dialog.loadAccounts()()
  dialog.loadAccounts()
  await tick()
  const elements = dialog.render()
  assert.equal(elements.filter(node => node.type === 'select')[1].props.value, 'free')
  assert.equal(elements.find(node => node.props.type === 'submit').props.disabled, false)
})

test('editing an agent waits for account creation and never shows the old platform account list', async () => {
  const newAccount = { id: 'new', label: 'ChatGPT 新账号', hasQuota: true }
  let finishAdd
  const dialog = mountAgentDialog({ existingAgents: [originalAgent], editingAgent: originalAgent }, {
    listPlatformAccounts: async id => id === 'chatgpt' ? [defaultAccount, freeAccount] : [defaultAccount],
    addGroupPlatformAccount(id) {
      assert.equal(id, 'chatgpt')
      return new Promise(resolve => { finishAdd = resolve })
    }
  })
  const cleanup = dialog.loadAccounts()
  await tick()
  dialog.render().find(node => node.props.placeholder === '例如：工作号 2').props.onChange({ target: { value: newAccount.label } })
  dialog.render().find(node => node.props.children === '新增隔离账号').props.onClick()
  const elements = dialog.render()
  assert.equal(elements.filter(node => node.type === 'select')[0].props.disabled, true)
  assert.equal(elements.find(node => node.props.type === 'submit').props.disabled, true)

  finishAdd(newAccount)
  await tick()
  const [platform, account] = dialog.render().filter(node => node.type === 'select')
  assert.equal(account.props.value, 'new')
  platform.props.onChange({ target: { value: 'claude' } })
  cleanup()
  const loading = dialog.render()
  assert.equal(loading.some(node => node.type === 'option' && node.props.value === 'new'), false)
  assert.equal(loading.find(node => node.props.type === 'submit').props.disabled, true)
  dialog.loadAccounts()
  await tick()
  assert.equal(dialog.render().filter(node => node.type === 'select')[1].props.value, 'default')
})

test('group manager formats Gemini model switch failures clearly', async () => {
  const db = createTestDb()
  const store = new GroupStore(db)
  const runtimes = new Map()
  const manager = new GroupManager({
    store,
    accountSendCoordinator: new AccountSendCoordinator(),
    resourceLeaseCoordinator: new ResourceLeaseCoordinator(),
    listAccounts: () => [{ id: 'default', label: '默认账号', hasQuota: true }],
    listProjectNames: () => new Map(),
    getRuntime: id => runtimes.get(id),
    createMemberRuntime: ({ name }) => {
      const runtime = createFakeRuntime({
        id: 'sess-' + randomUUID().slice(0, 8),
        title: name,
        platformId: 'gemini',
        onSend: async () => 'model-switch-failed'
      })
      runtimes.set(runtime.id, runtime)
      return runtime
    },
    getLastSlotBounds: () => null,
    archiveMemberSession() {},
    unarchiveMemberSession() {},
    purgeArchivedMemberSession() {},
    onGroupsChanged() {},
    onGroupSnapshotChanged() {},
    onSessionsChanged() {}
  })
  const group = manager.createGroup({ title: '测试群' })
  manager.addAgent(group.id, { name: '任务协调员', platformId: 'gemini', accountId: 'default' })
  manager.sendUserMessage(group.id, { text: '@任务协调员 测试' })
  await tick()
  await tick()
  const reply = manager.getSnapshot(group.id).messages.filter(msg => msg.senderKind === 'agent').at(-1)
  assert.equal(reply.status, 'failed')
  assert.match(reply.error, /Gemini 自动切换模型失败/)
  assert.match(reply.error, /打开视图/)
  assert.doesNotMatch(reply.error, /已取消发送|model-switch-|后台视图/)
})

test('group manager exposes pending questions and delegates answers and cancellations', async () => {
  const db = createTestDb()
  const store = new GroupStore(db)
  const runtimes = new Map()
  const answered = []
  const cancelled = []
  let groupsChanged = 0
  let snapshotChanged = 0
  const manager = new GroupManager({
    store,
    accountSendCoordinator: new AccountSendCoordinator(),
    resourceLeaseCoordinator: new ResourceLeaseCoordinator(),
    listAccounts: () => [{ id: 'default', label: '默认账号', hasQuota: true }],
    listProjectNames: () => new Map(),
    getRuntime: id => runtimes.get(id),
    createMemberRuntime: ({ name }) => {
      const runtime = createFakeRuntime({
        id: 'sess-' + randomUUID().slice(0, 8),
        title: name,
        platformId: 'gemini',
        onAnswerQuestion: async (messageId, answer, owner) => { answered.push({ messageId, answer, owner }) },
        onCancelQuestion: async (messageId, owner) => { cancelled.push({ messageId, owner }) }
      })
      runtimes.set(runtime.id, runtime)
      return runtime
    },
    getLastSlotBounds: () => null,
    archiveMemberSession() {},
    unarchiveMemberSession() {},
    purgeArchivedMemberSession() {},
    onGroupsChanged() { groupsChanged++ },
    onGroupSnapshotChanged() { snapshotChanged++ },
    onSessionsChanged() {}
  })
  const group = manager.createGroup({ title: '问答群' })
  const agent = manager.addAgent(group.id, { name: '任务协调员', platformId: 'gemini', accountId: 'default' })
  const otherGroup = manager.createGroup({ title: '其他群' })
  const runtime = runtimes.get(agent.sessionId)
  const question = {
    messageId: 'q-1',
    questions: [{ question: '当前页面最不友好的地方是？', placeholder: '补充说明', options: ['布局混乱', '不够直观'] }],
    taskContext: { sessionId: agent.sessionId, platformId: 'gemini', conversationId: 'conv-1', taskId: 'task-1', generation: 1, questionId: 'qid-1' }
  }
  runtime.__setPendingQuestion(question)
  groupsChanged = 0
  snapshotChanged = 0
  manager.onAgentPendingQuestionChanged('missing-session')
  assert.equal(groupsChanged, 0)
  assert.equal(snapshotChanged, 0)
  manager.onAgentPendingQuestionChanged(agent.sessionId)
  assert.equal(groupsChanged, 1)
  assert.equal(snapshotChanged, 1)

  const summary = manager.listSummaries().find(item => item.id === group.id)
  assert.equal(summary.pendingQuestionCount, 1)
  const snapshot = manager.getSnapshot(group.id)
  assert.deepEqual(snapshot.agentStates[0].pendingQuestion, question)

  await assert.rejects(() => manager.answerQuestion(otherGroup.id, agent.sessionId, 'q-1', '布局混乱', question.taskContext), /已不可用/)
  await manager.answerQuestion(group.id, agent.sessionId, 'q-1', '布局混乱', question.taskContext)
  assert.deepEqual(answered, [{ messageId: 'q-1', answer: '布局混乱', owner: question.taskContext }])
  assert.equal(manager.listSummaries().find(item => item.id === group.id).pendingQuestionCount, 0)
  assert.equal(manager.getSnapshot(group.id).agentStates[0].pendingQuestion, null)

  runtime.__setPendingQuestion({ messageId: 'q-2', questions: [{ question: '是否继续？', placeholder: '', options: ['继续'] }] })
  await manager.cancelQuestion(group.id, agent.sessionId, 'q-2')
  assert.deepEqual(cancelled, [{ messageId: 'q-2', owner: undefined }])
  assert.equal(manager.listSummaries().find(item => item.id === group.id).pendingQuestionCount, 0)
})

test('shouldEndTaskForHandoff accepts valid trailing auto-relay markers and rejects non-handoff or non-auto-relay turns', () => {
  const db = createTestDb()
  const store = new GroupStore(db)
  const runtimes = new Map()
  const manager = new GroupManager({
    store,
    accountSendCoordinator: new AccountSendCoordinator(),
    resourceLeaseCoordinator: new ResourceLeaseCoordinator(),
    listAccounts: () => [
      { id: 'default', label: '默认账号', hasQuota: true },
      { id: 'acc-2', label: '账号2', hasQuota: true },
      { id: 'acc-3', label: '账号3', hasQuota: true }
    ],
    listProjectNames: () => new Map(),
    getRuntime: id => runtimes.get(id) ?? null,
    createMemberRuntime: ({ name, platformId, accountId }) => {
      const runtime = createFakeRuntime({ id: randomUUID(), title: name, platformId, accountId })
      runtimes.set(runtime.id, runtime)
      return runtime
    },
    getLastSlotBounds: () => null,
    archiveMemberSession() {},
    unarchiveMemberSession() {},
    purgeArchivedMemberSession() {},
    onGroupsChanged() {},
    onGroupSnapshotChanged() {},
    onSessionsChanged() {}
  })
  const group = manager.createGroup({ title: '开发', dispatchMode: 'auto_relay' })
  const coordinator = manager.addAgent(group.id, { name: '任务协调员', platformId: 'gemini', accountId: 'default' })
  const architect = manager.addAgent(group.id, { name: '架构师', platformId: 'gemini', accountId: 'acc-2' })
  const muted = manager.updateAgent(
    manager.addAgent(group.id, { name: '静音员', platformId: 'gemini', accountId: 'acc-3' }).id,
    { muted: true }
  )
  assert.equal(muted.muted, true)

  assert.equal(manager.shouldEndTaskForHandoff(coordinator.sessionId, '收到。\n【交接】@架构师'), true)
  assert.equal(manager.shouldEndTaskForHandoff(coordinator.sessionId, '已完成。\n【汇总】@架构师'), true)
  assert.equal(manager.shouldEndTaskForHandoff(coordinator.sessionId, '正文中提到 @架构师，尚未完成。'), false)
  assert.equal(manager.shouldEndTaskForHandoff(coordinator.sessionId, '```md\n【交接】@架构师\n```'), false)
  assert.equal(manager.shouldEndTaskForHandoff(coordinator.sessionId, '【交接】@任务协调员'), false)
  assert.equal(manager.shouldEndTaskForHandoff(coordinator.sessionId, `【交接】@${muted.name}`), false)
  assert.equal(manager.shouldEndTaskForHandoff('missing-session', '【交接】@架构师'), false)

  // Paused groups still let the already-finished sender exit "working".
  manager.updateGroup(group.id, { paused: true })
  assert.equal(manager.shouldEndTaskForHandoff(coordinator.sessionId, '收到。\n【交接】@架构师'), true)

  // Non-auto-relay groups do not treat 【交接】 as an end-of-turn protocol marker.
  manager.updateGroup(group.id, { dispatchMode: 'mention' })
  assert.equal(manager.shouldEndTaskForHandoff(coordinator.sessionId, '收到。\n【交接】@架构师'), false)

  // Direct replies in member tabs must still not trigger auto-relay.
  assert.equal(architect.muted, false)
  manager.updateGroup(group.id, { dispatchMode: 'auto_relay', paused: false })
  assert.equal(manager.onAgentReplySettled(coordinator.sessionId, '收到。\n【交接】@架构师'), undefined)
  assert.equal(manager.getSnapshot(group.id).deliveries.length, 0)
})

test('trailing 【交接】/【汇总】 falls back to unique case-insensitive contains matching without loosening prose mentions', async t => {
  const agents = [
    { id: 'coord', name: '任务协调员', muted: false },
    { id: 'rev', name: '代码评审', muted: false },
    { id: 'dev', name: '开发工程师', muted: false },
    { id: 'arch', name: '架构师', muted: false },
    { id: 'muted', name: '静音审查', muted: true }
  ]

  // Unique contains match for 【交接】 and 【汇总】, with annotations and mixed exact/contains targets.
  assert.deepEqual(JSON.parse(JSON.stringify(extractRelayAction('已完成开发。\n【交接】@协调员', 'dev', agents))), {
    mode: 'handoff',
    targetIds: ['coord']
  })
  assert.deepEqual(JSON.parse(JSON.stringify(extractRelayAction('并行已完成。\n【汇总】@协调员（gemini） @评审', 'dev', agents))), {
    mode: 'join',
    targetIds: ['coord', 'rev']
  })
  assert.deepEqual([...extractRelayTargets('【交接】@架构师 @协调员', 'dev', agents)], ['arch', 'coord'])

  // Case-insensitive English contains match; reserved tokens never contains-match members.
  const enAgents = [
    { id: 'self', name: 'Developer', muted: false },
    { id: 'tc', name: 'Task Coordinator', muted: false },
    { id: 'ar', name: 'all-rounder', muted: false }
  ]
  assert.deepEqual([...extractRelayTargets('【交接】@coordinator', 'self', enAgents)], ['tc'])
  assert.deepEqual([...extractRelayTargets('【交接】@all', 'self', enAgents)], [])
  assert.deepEqual([...extractRelayTargets('【交接】@全体', 'self', enAgents)], [])

  // Exact match wins over contains; prose mentions stay strict.
  const overlap = [
    { id: 'self', name: '架构师', muted: false },
    { id: 'short', name: '全栈', muted: false },
    { id: 'full', name: '全栈开发', muted: false }
  ]
  assert.deepEqual([...extractRelayTargets('【交接】@全栈', 'self', overlap)], ['short'])
  assert.deepEqual([...extractRelayTargets('【交接】@全栈开发', 'self', overlap)], ['full'])
  assert.deepEqual([...parseGroupMentions('@协调员 请看看', agents).agentIds], [])
  assert.deepEqual([...extractRelayTargets('正文中提到 @协调员', 'dev', agents)], [])
  assert.deepEqual([...extractRelayTargets('【交接】@协调员\n后面还有正文', 'dev', agents)], [])

  // Unique contains match still enforces self and muted checks and diagnoses accurately.
  assert.deepEqual(JSON.parse(JSON.stringify(diagnoseRelayMentions('【交接】@协调员', 'coord', agents))), {
    targetIds: [],
    skipped: [{ name: '任务协调员', reason: 'self' }]
  })
  assert.deepEqual(JSON.parse(JSON.stringify(diagnoseRelayMentions('【交接】@审查', 'dev', agents))), {
    targetIds: [],
    skipped: [{ name: '静音审查', reason: 'muted' }]
  })

  // Ambiguous contains match triggers no one and diagnoses every candidate.
  const ambiguousAgents = [
    { id: 'arch', name: '架构师', muted: false },
    { id: 'fe', name: '前端开发', muted: false },
    { id: 'be', name: '后端开发', muted: false }
  ]
  assert.deepEqual(JSON.parse(JSON.stringify(diagnoseRelayMentions('【交接】@开发', 'arch', ambiguousAgents))), {
    targetIds: [],
    skipped: [
      { name: '前端开发', reason: 'ambiguous' },
      { name: '后端开发', reason: 'ambiguous' }
    ]
  })

  // End-to-end auto-relay via GroupManager triggers 任务协调员 from 【交接】@协调员.
  const { db, manager, sentPrompts, runtimes } = createGroupFixture()
  t.after(() => db.close())
  const group = manager.createGroup({ title: '开发', dispatchMode: 'auto_relay' })
  const dev = manager.addAgent(group.id, { name: '开发工程师', platformId: 'claude', accountId: 'default' })
  const coord = manager.addAgent(group.id, { name: '任务协调员', platformId: 'gemini', accountId: 'default' })
  assert.equal(manager.shouldEndTaskForHandoff(dev.sessionId, '已完成。\n【交接】@协调员'), true)
  manager.sendUserMessage(group.id, { text: '@开发工程师 开始改造' })
  await tick()
  runtimes.get(dev.sessionId).__markIdle()
  manager.onAgentReplySettled(dev.sessionId, '已完成。\n【交接】@协调员', sentPrompts[0].turnId)
  await tick()
  assert.equal(sentPrompts.length, 2)
  assert.equal(sentPrompts[1].id, coord.sessionId)
  assert.equal(
    manager.getSnapshot(group.id).messages.some(msg => msg.text.includes('「开发工程师」已自动交接给 「任务协调员」')),
    true
  )
})

test('explicit @, @全体, forceAgentSpeak, and 【交接】@ interrupt active deliveries immediately instead of queuing', async t => {
  const { db, manager, sentPrompts, stopped, runtimes } = createGroupFixture()
  t.after(() => db.close())
  const group = manager.createGroup({ title: '默认打断', dispatchMode: 'auto_relay', maxRelayTurns: 0 })
  const coord = manager.addAgent(group.id, { name: '任务协调员', platformId: 'claude', accountId: 'default' })
  const researcher = manager.addAgent(group.id, { name: '调研员', platformId: 'deepseek', accountId: 'default' })

  // 1. User @调研员 interrupts working turn and ignores late reply from the interrupted turn.
  const firstUser = manager.sendUserMessage(group.id, { text: '@调研员 第一轮调研' })
  await tick()
  const firstTurn = sentPrompts[0]
  const secondUser = manager.sendUserMessage(group.id, { text: '@调研员 改为调研 Redis' })
  await tick()
  assert.deepEqual(stopped, [firstTurn.turnId])
  assert.equal(sentPrompts.length, 2)
  assert.equal(sentPrompts[1].id, researcher.sessionId)
  assert.match(sentPrompts[1].text, /改为调研 Redis/)
  const firstReply = manager.getSnapshot(group.id).messages.find(msg => msg.senderAgentId === researcher.id && msg.replyToSeq === firstUser.seq)
  assert.equal(firstReply.status, 'stopped')
  assert.equal(firstReply.error, '已被新的 @ 消息打断。')
  manager.onAgentReplySettled(researcher.sessionId, '过期的第一轮回复。\n【交接】@任务协调员', firstTurn.turnId)
  await tick()
  assert.equal(sentPrompts.length, 2)

  // 2. Auto-relay 【交接】@调研员 interrupts 调研员's active turn instead of leaving it queued.
  manager.sendUserMessage(group.id, { text: '@任务协调员 安排部署' })
  await tick()
  const coordTurn = sentPrompts[2]
  runtimes.get(coord.sessionId).__markIdle()
  manager.onAgentReplySettled(coord.sessionId, '请部署 ES。\n【交接】@调研员', coordTurn.turnId)
  await tick()
  assert.equal(sentPrompts.length, 4)
  assert.equal(sentPrompts[3].id, researcher.sessionId)
  assert.match(sentPrompts[3].text, /请部署 ES/)
  const secondReply = manager.getSnapshot(group.id).messages.find(msg => msg.senderAgentId === researcher.id && msg.replyToSeq === secondUser.seq)
  assert.equal(secondReply.status, 'stopped')
  assert.equal(secondReply.error, '已被新的 @ 交接打断。')
  const activeResearcher = manager.getSnapshot(group.id).deliveries.filter(item => item.agentId === researcher.id && ['queued', 'waiting', 'sending', 'working'].includes(item.status))
  assert.equal(activeResearcher.length, 1)
  assert.equal(activeResearcher[0].status, 'working')

  // 3. @全体 interrupts all currently working unmuted members immediately.
  manager.sendUserMessage(group.id, { text: '@任务协调员 另一项任务' })
  await tick()
  manager.sendUserMessage(group.id, { text: '@全体 切换新目标', targetAll: true })
  await tick()
  assert.equal(sentPrompts.slice(-2).map(item => item.id).sort().join(','), [coord.sessionId, researcher.sessionId].sort().join(','))
  assert.equal(manager.getSnapshot(group.id).deliveries.filter(item => ['queued', 'waiting', 'sending', 'working'].includes(item.status)).length, 2)

  // 4. forceAgentSpeak interrupts a working member immediately.
  const beforeForceTurn = sentPrompts.findLast(item => item.id === researcher.sessionId).turnId
  manager.forceAgentSpeak(group.id, researcher.id, '立即汇报进展')
  await tick()
  assert.equal(stopped.includes(beforeForceTurn), true)
  assert.equal(sentPrompts.at(-1).id, researcher.sessionId)
  assert.match(sentPrompts.at(-1).text, /立即汇报进展/)
})

test('same-batch parallel 【交接】 arriving after target already started interrupts and merges both sources', async t => {
  const { db, manager, sentPrompts, stopped, runtimes } = createGroupFixture()
  t.after(() => db.close())
  const group = manager.createGroup({ title: '同波合并打断', dispatchMode: 'auto_relay', maxRelayTurns: 3 })
  const a = manager.addAgent(group.id, { name: 'A', platformId: 'chatgpt', accountId: 'default' })
  const b = manager.addAgent(group.id, { name: 'B', platformId: 'claude', accountId: 'default' })
  const c = manager.addAgent(group.id, { name: 'C', platformId: 'gemini', accountId: 'default' })

  manager.sendUserMessage(group.id, { text: '@A @B 并行分析' })
  await tick()
  runtimes.get(a.sessionId).__markIdle()
  manager.onAgentReplySettled(a.sessionId, 'A 的结论。\n【交接】@C', sentPrompts[0].turnId)
  await tick()
  const cFirstTurn = sentPrompts[2]
  assert.equal(cFirstTurn.id, c.sessionId)

  // B finishes after C is already working on A's handoff -> interrupts C and restarts with both A and B.
  runtimes.get(b.sessionId).__markIdle()
  manager.onAgentReplySettled(b.sessionId, 'B 的结论。\n【交接】@C', sentPrompts[1].turnId)
  await tick()
  assert.equal(stopped.includes(cFirstTurn.turnId), true)
  assert.equal(sentPrompts.length, 4)
  assert.equal(sentPrompts[3].id, c.sessionId)
  assert.match(sentPrompts[3].text, /A 的结论/)
  assert.match(sentPrompts[3].text, /B 的结论/)
  assert.equal(manager.getSnapshot(group.id).deliveries.filter(item => item.agentId === c.id && ['queued', 'waiting', 'sending', 'working'].includes(item.status)).length, 1)
})

test('explicit @ proceeds even when stopping the previous turn cannot be confirmed, and cancels queued work cleanly', async t => {
  const { db, manager, sentPrompts } = createGroupFixture(undefined, {
    onStop: () => 'unavailable'
  })
  t.after(() => db.close())
  const group = manager.createGroup({ title: '打断容错', allOrder: 'parallel' })
  const { a, b } = addTestMembers(manager, group.id)

  const first = manager.sendUserMessage(group.id, { text: '@架构师 旧任务' })
  await tick()
  manager.sendUserMessage(group.id, { text: '未点名排队' })
  await tick()
  assert.equal(sentPrompts.length, 1)
  manager.sendUserMessage(group.id, { text: '@开发者 别受影响' })
  await tick()
  assert.equal(sentPrompts.length, 2)

  // Interrupting 架构师 cancels its queued message, attempts stop on the working turn, and still dispatches the new @ turn.
  manager.sendUserMessage(group.id, { text: '@架构师 全新任务' })
  await tick()
  const aMessages = manager.getSnapshot(group.id).messages.filter(msg => msg.senderAgentId === a.id)
  assert.equal(aMessages.find(msg => msg.replyToSeq === first.seq).status, 'stopped')
  assert.equal(aMessages.find(msg => msg.text === '' && msg.status === 'cancelled').error, '已被新的 @ 消息打断。')
  assert.equal(sentPrompts.at(-1).id, a.sessionId)
  assert.match(sentPrompts.at(-1).text, /全新任务/)
  assert.equal(manager.getSnapshot(group.id).deliveries.find(item => item.agentId === b.id).status, 'working')
})

test('interrupting a sending delivery aborts it and waits for stop before starting the replacement @ turn', async t => {
  let resolveSend
  const { db, manager, sentPrompts } = createGroupFixture(req => {
    if (sentPrompts.length === 1) {
      return new Promise(resolve => {
        resolveSend = resolve
        req.signal.addEventListener('abort', () => resolve('cancelled'), { once: true })
      })
    }
    return 'ok'
  })
  t.after(() => db.close())
  const group = manager.createGroup({ title: '发送中打断' })
  const { a } = addTestMembers(manager, group.id)

  const first = manager.sendUserMessage(group.id, { text: '@架构师 正在发送' })
  await tick()
  manager.sendUserMessage(group.id, { text: '@架构师 立刻替换' })
  await tick()
  assert.equal(typeof resolveSend, 'function')
  assert.equal(sentPrompts.length, 2)
  assert.equal(sentPrompts[1].id, a.sessionId)
  assert.match(sentPrompts[1].text, /立刻替换/)
  assert.equal(manager.getSnapshot(group.id).messages.find(msg => msg.senderAgentId === a.id && msg.replyToSeq === first.seq).status, 'cancelled')
})

test('interim group reply keeps message working, blocks premature relay/join barrier, updates executions, and finalizes cleanly', async t => {
  const { db, manager, sentPrompts } = createGroupFixture()
  t.after(() => db.close())
  const group = manager.createGroup({ title: '后台续接群', dispatchMode: 'auto_relay', maxRelayTurns: 3 })
  const dev = manager.addAgent(group.id, { name: '开发工程师', platformId: 'chatgpt', accountId: 'default' })
  const peer = manager.addAgent(group.id, { name: '测试工程师', platformId: 'claude', accountId: 'default' })
  const coord = manager.addAgent(group.id, { name: '任务协调员', platformId: 'gemini', accountId: 'default' })

  manager.sendUserMessage(group.id, { text: '@开发工程师 @测试工程师 并行联调' })
  await tick()
  const devTurn = sentPrompts.find(item => item.id === dev.sessionId)
  const peerTurn = sentPrompts.find(item => item.id === peer.sessionId)
  assert.ok(devTurn && peerTurn)

  // Peer finishes first and asks to join at 任务协调员 -> must wait for dev.
  manager.onAgentReplySettled(peer.sessionId, '测试端已就绪。\n【汇总】@任务协调员', peerTurn.turnId, 'peer-final', 'conv-' + peer.sessionId)
  await tick()
  assert.equal(sentPrompts.some(item => item.id === coord.sessionId), false)

  // Dev emits an interim status reply while waiting for a background service.
  manager.onAgentReplySettled(
    dev.sessionId,
    '等待第二个独立实例就绪后，继续验证 ES 故障降级。\n【交接】@任务协调员',
    devTurn.turnId,
    'dev-interim',
    'conv-' + dev.sessionId,
    { interim: true, waitingReason: '等待后台任务完成，继续处理中…' }
  )
  await tick()

  let snap = manager.getSnapshot(group.id)
  let devMsg = snap.messages.find(msg => msg.senderAgentId === dev.id)
  assert.equal(devMsg.status, 'working')
  assert.match(devMsg.text, /等待第二个独立实例就绪/)
  assert.equal(devMsg.externalReplyId, null)
  assert.equal(snap.deliveries.find(item => item.agentId === dev.id).waitingReason, '等待后台任务完成，继续处理中…')
  assert.equal(sentPrompts.some(item => item.id === coord.sessionId), false, 'interim reply must not trigger handoff or release join barrier')

  // When the background notification wakes dev, waitingReason clears and new executions keep updating.
  manager.onAgentTurnResumed(dev.sessionId, devTurn.turnId)
  snap = manager.getSnapshot(group.id)
  assert.equal(snap.deliveries.find(item => item.agentId === dev.id).waitingReason, '')

  manager.onAgentExecutionChanged(dev.sessionId, [
    {
      messageId: 'exec-13',
      conversationId: 'conv-' + dev.sessionId,
      kind: 'command',
      command: 'echo cleanup',
      description: '清理故障注入实例',
      status: 'done',
      exitCode: 0,
      output: 'ok',
      createdAt: Date.now()
    }
  ])
  snap = manager.getSnapshot(group.id)
  devMsg = snap.messages.find(msg => msg.senderAgentId === dev.id)
  assert.equal(devMsg.executions.length, 1)
  assert.equal(devMsg.executions[0].description, '清理故障注入实例')

  // Final reply replaces interim text, stores externalReplyId, releases the join barrier, and hands off.
  manager.onAgentReplySettled(
    dev.sessionId,
    '全部联调通过。\n【汇总】@任务协调员',
    devTurn.turnId,
    'dev-final',
    'conv-' + dev.sessionId
  )
  await tick()

  snap = manager.getSnapshot(group.id)
  devMsg = snap.messages.find(msg => msg.senderAgentId === dev.id)
  assert.equal(devMsg.status, 'done')
  assert.match(devMsg.text, /全部联调通过/)
  assert.equal(devMsg.externalReplyId, 'dev-final')
  const coordPrompts = sentPrompts.filter(item => item.id === coord.sessionId)
  assert.equal(coordPrompts.length, 1)
  assert.match(coordPrompts[0].text, /全部联调通过/)
  assert.match(coordPrompts[0].text, /测试端已就绪/)
})

test('explicit @ interrupts stale working auto-relay turns from earlier epochs while keeping other direct user turns intact', async t => {
  const { db, manager, sentPrompts, stopped, runtimes } = createGroupFixture()
  t.after(() => db.close())
  const group = manager.createGroup({ title: '打断旧接力', dispatchMode: 'auto_relay', maxRelayTurns: 0 })
  const dev = manager.addAgent(group.id, { name: '开发工程师', platformId: 'chatgpt', accountId: 'default' })
  const researcher = manager.addAgent(group.id, { name: '调研员', platformId: 'deepseek', accountId: 'default' })
  const coord = manager.addAgent(group.id, { name: '任务协调员', platformId: 'gemini', accountId: 'default' })
  const architect = manager.addAgent(group.id, { name: '架构师', platformId: 'claude', accountId: 'default' })

  // Start an auto-relay to 调研员 (epoch 0) and a separate direct user turn to 架构师.
  manager.sendUserMessage(group.id, { text: '@开发工程师 开始排查' })
  await tick()
  const devFirstTurn = sentPrompts.find(item => item.id === dev.sessionId)
  runtimes.get(dev.sessionId).__markIdle()
  manager.onAgentReplySettled(dev.sessionId, '先让调研员查文档。\n【交接】@调研员', devFirstTurn.turnId)
  await tick()
  const researcherOldTurn = sentPrompts.find(item => item.id === researcher.sessionId)
  assert.ok(researcherOldTurn)

  // Typing alone does not stop an already-working relay.
  manager.notifyComposerTyping(group.id)
  await tick()
  assert.equal(stopped.includes(researcherOldTurn.turnId), false)

  // Sending a fresh direct @架构师 (bumping epoch even after typing) stops the stale working relay 调研员.
  manager.sendUserMessage(group.id, { text: '@架构师 保持独立任务' })
  await tick()
  const archTurn = sentPrompts.find(item => item.id === architect.sessionId)
  assert.equal(stopped.includes(researcherOldTurn.turnId), true)
  const researcherOldMsg = manager.getSnapshot(group.id).messages.find(msg => msg.senderAgentId === researcher.id)
  assert.equal(researcherOldMsg.status, 'stopped')
  assert.equal(researcherOldMsg.error, '已被新的 @ 消息打断。')

  // Late reply from the interrupted stale relay is ignored.
  manager.onAgentReplySettled(researcher.sessionId, '旧调研结果。\n【交接】@任务协调员', researcherOldTurn.turnId)
  await tick()
  assert.equal(sentPrompts.some(item => item.id === coord.sessionId), false)

  // A new @开发工程师 does not interrupt the unrelated direct user turn on 架构师, and its 【交接】@任务协调员 runs cleanly.
  manager.sendUserMessage(group.id, { text: '@开发工程师 暂时不需要浏览器' })
  await tick()
  assert.equal(stopped.includes(archTurn.turnId), false)
  assert.equal(manager.getSnapshot(group.id).deliveries.find(item => item.agentId === architect.id).status, 'working')
  const devSecondTurn = sentPrompts.findLast(item => item.id === dev.sessionId)
  runtimes.get(dev.sessionId).__markIdle()
  manager.onAgentReplySettled(dev.sessionId, '无需修改代码。\n【交接】@任务协调员', devSecondTurn.turnId)
  await tick()
  assert.equal(sentPrompts.some(item => item.id === coord.sessionId), true)
  assert.equal(manager.getSnapshot(group.id).deliveries.filter(item => item.agentId === researcher.id && ['queued', 'waiting', 'sending', 'working'].includes(item.status)).length, 0)
})

test('【交接】@ interrupts stale earlier-epoch working relays while keeping current-epoch parallel siblings running', async t => {
  const { db, manager, sentPrompts, stopped, runtimes } = createGroupFixture()
  t.after(() => db.close())
  const group = manager.createGroup({ title: '交接打断旧轮次', dispatchMode: 'auto_relay', maxRelayTurns: 0 })
  const dev = manager.addAgent(group.id, { name: '开发工程师', platformId: 'chatgpt', accountId: 'default' })
  const peer = manager.addAgent(group.id, { name: '测试工程师', platformId: 'claude', accountId: 'default' })
  const researcher = manager.addAgent(group.id, { name: '调研员', platformId: 'deepseek', accountId: 'default' })
  const coord = manager.addAgent(group.id, { name: '任务协调员', platformId: 'gemini', accountId: 'default' })

  // Round 1 (epoch 0): dev hands off to 调研员, then user pauses and resumes (epoch bumped, 调研员 still working).
  manager.sendUserMessage(group.id, { text: '@开发工程师 启动第一轮' })
  await tick()
  const devRound1 = sentPrompts.find(item => item.id === dev.sessionId)
  runtimes.get(dev.sessionId).__markIdle()
  manager.onAgentReplySettled(dev.sessionId, '交接调研。\n【交接】@调研员', devRound1.turnId)
  await tick()
  const staleResearcherTurn = sentPrompts.find(item => item.id === researcher.sessionId)
  manager.updateGroup(group.id, { paused: true })
  assert.equal(stopped.includes(staleResearcherTurn.turnId), false)

  // Unmentioned message resumes without interrupting 调研员; then a new parallel relay wave starts in the new epoch.
  manager.updateGroup(group.id, { paused: false })
  const unmentioned = manager.sendUserMessage(group.id, { text: '继续' })
  assert.ok(unmentioned)
  await tick()
  assert.equal(stopped.includes(staleResearcherTurn.turnId), false)

  const latestDev = sentPrompts.findLast(item => item.id === dev.sessionId)
  runtimes.get(dev.sessionId).__markIdle()
  manager.onAgentReplySettled(dev.sessionId, '并行推进。\n【交接】@测试工程师 @任务协调员', latestDev.turnId)
  await tick()
  assert.equal(stopped.includes(staleResearcherTurn.turnId), true)
  const peerTurn = sentPrompts.find(item => item.id === peer.sessionId)
  const coordTurn = sentPrompts.find(item => item.id === coord.sessionId)
  assert.ok(peerTurn && coordTurn)

  // Current-epoch parallel sibling (任务协调员) stays running when 测试工程师 hands off to 开发工程师.
  runtimes.get(peer.sessionId).__markIdle()
  manager.onAgentReplySettled(peer.sessionId, '测试已完成。\n【交接】@开发工程师', peerTurn.turnId)
  await tick()
  assert.equal(stopped.includes(coordTurn.turnId), false)
  assert.equal(manager.getSnapshot(group.id).deliveries.find(item => item.agentId === coord.id).status, 'working')
})

test('explicit @all leaves stale working relay running when unmuted targets are absent', async t => {
  const { db, manager, sentPrompts, stopped, runtimes } = createGroupFixture()
  t.after(() => db.close())
  const group = manager.createGroup({ title: '全体静音不误停', dispatchMode: 'auto_relay', maxRelayTurns: 0 })
  const dev = manager.addAgent(group.id, { name: '开发工程师', platformId: 'chatgpt', accountId: 'default' })
  const researcher = manager.addAgent(group.id, { name: '调研员', platformId: 'deepseek', accountId: 'default' })

  manager.sendUserMessage(group.id, { text: '@开发工程师 启动' })
  await tick()
  runtimes.get(dev.sessionId).__markIdle()
  manager.onAgentReplySettled(dev.sessionId, '交接。\n【交接】@调研员', sentPrompts[0].turnId)
  await tick()
  const researcherTurn = sentPrompts[1]

  manager.updateAgent(dev.id, { muted: true })
  manager.updateAgent(researcher.id, { muted: true })
  manager.sendUserMessage(group.id, { text: '@全体 通知', targetAll: true })
  await tick()
  assert.equal(stopped.includes(researcherTurn.turnId), false)
})

test('group summary counts confirmations separately and a blocked send points to the original page', async t => {
  const { db, manager, runtimes } = createGroupFixture(req => {
    req.onFailureReason?.('human-confirmation')
    return 'busy'
  })
  t.after(() => db.close())
  const group = manager.createGroup({ title: '弹窗提示' })
  const a = manager.addAgent(group.id, { name: '设计师', platformId: 'aistudio', accountId: 'default' })
  const b = manager.addAgent(group.id, { name: '开发', platformId: 'deepseek', accountId: 'default' })
  runtimes.get(a.sessionId).getHumanVerification = () => ({ kind: 'confirmation', message: 'Welcome to AI Studio' })
  runtimes.get(b.sessionId).getHumanVerification = () => ({ message: '请完成真人验证' })
  const summary = manager.listSummaries().find(item => item.id === group.id)
  assert.equal(summary.humanVerificationCount, 2)
  assert.equal(summary.humanConfirmationCount, 1)
  manager.sendUserMessage(group.id, { text: '@设计师 开始' })
  await tick()
  const reply = manager.getSnapshot(group.id).messages.find(msg => msg.senderAgentId === a.id)
  assert.match(reply.error, /手动确认弹窗.*原始网页/)
  assert.doesNotMatch(reply.error, /真人验证/)
})

test('group human-verification blocked send keeps the verification error label', async t => {
  const { db, manager } = createGroupFixture(req => {
    req.onFailureReason?.('human-verification')
    return 'busy'
  })
  t.after(() => db.close())
  const group = manager.createGroup({ title: '验证提示' })
  const b = manager.addAgent(group.id, { name: '开发', platformId: 'deepseek', accountId: 'default' })
  manager.sendUserMessage(group.id, { text: '@开发 开始' })
  await tick()
  const reply = manager.getSnapshot(group.id).messages.find(msg => msg.senderAgentId === b.id)
  assert.match(reply.error, /真人验证.*原始网页/)
})

test('group summary counts usage limits and blocked sends include reset window', async t => {
  const { db, manager, runtimes } = createGroupFixture(req => {
    req.onFailureReason?.('usage-limit')
    return 'unavailable'
  })
  t.after(() => db.close())
  const group = manager.createGroup({ title: '额度提示' })
  const architect = manager.addAgent(group.id, { name: '架构师', platformId: 'claude', accountId: 'default' })
  runtimes.get(architect.sessionId).getUsageLimit = () => ({
    message: 'You are out of free messages until tomorrow at 12:20 AM',
    resetLabel: 'tomorrow at 12:20 AM',
    path: '/chat/1',
    detectedAt: 1
  })
  const summary = manager.listSummaries().find(item => item.id === group.id)
  assert.equal(summary.usageLimitCount, 1)
  manager.sendUserMessage(group.id, { text: '@架构师 检查接口' })
  await tick()
  const reply = manager.getSnapshot(group.id).messages.find(msg => msg.senderAgentId === architect.id)
  assert.match(reply.error, /消息额度已用完/)
  assert.match(reply.error, /tomorrow at 12:20 AM/)
})

test('unavailable group delivery formats page load and interceptor timeout reasons accurately', async t => {
  const cases = [
    { reason: 'page-load-timeout', expected: '目标页面加载超时（可能受网络或代理影响），请切入完整视图停止加载并刷新，或稍后重试。' },
    { reason: 'interceptor-not-ready', expected: '目标页面已停止加载，但交互脚本尚未就绪，请切入完整视图刷新或检查登录状态。' },
    { reason: '', expected: '当前 Agent 网页不可用，请打开其完整视图检查。' }
  ]
  for (const item of cases) {
    const { db, manager } = createGroupFixture(req => {
      if (item.reason) req.onFailureReason?.(item.reason)
      return 'unavailable'
    })
    t.after(() => db.close())
    const group = manager.createGroup({ title: '超时文案' })
    const { a } = addTestMembers(manager, group.id)
    manager.sendUserMessage(group.id, { text: '@架构师 测试超时' })
    await tick()
    const reply = manager.getSnapshot(group.id).messages.find(msg => msg.senderAgentId === a.id)
    assert.equal(reply.status, 'failed')
    assert.equal(reply.error, item.expected, item.reason || 'generic')
  }
})

test('extractRelayAction accepts a standalone leading 【汇总】 line while keeping 【交接】 trailing-only', () => {
  const agents = [
    { id: 'a1', name: '技术支持', muted: false },
    { id: 'a2', name: '任务协调员', muted: false },
    { id: 'a3', name: '架构师', muted: false }
  ]

  assert.deepEqual(JSON.parse(JSON.stringify(extractRelayAction('【汇总】@任务协调员\n\nhy 本机 Redis 只读核查已完成。', 'a1', agents))), {
    mode: 'join',
    targetIds: ['a2']
  })
  assert.deepEqual(JSON.parse(JSON.stringify(extractRelayAction('【任务完成】\n**【汇总】@任务协调员**\n正文结果。', 'a1', agents))), {
    mode: 'join',
    targetIds: ['a2']
  })
  assert.deepEqual([...diagnoseRelayMentions('【汇总】@任务协调员\n正文。', 'a1', agents).targetIds], ['a2'])

  // Trailing explicit handoff/join overrides a leading 【汇总】 line.
  assert.deepEqual(JSON.parse(JSON.stringify(extractRelayAction('【汇总】@任务协调员\n正文。\n【交接】@架构师', 'a1', agents))), {
    mode: 'handoff',
    targetIds: ['a3']
  })

  // Leading 【交接】 and code/indented/quoted/mid-body 【汇总】 stay rejected.
  assert.deepEqual(JSON.parse(JSON.stringify(extractRelayAction('【交接】@任务协调员\n补充说明。', 'a1', agents))), {
    mode: 'handoff',
    targetIds: []
  })
  for (const rejected of [
    '```md\n【汇总】@任务协调员\n```\n正文。',
    '    【汇总】@任务协调员\n正文。',
    '> 【汇总】@任务协调员\n正文。',
    '前文说明。\n【汇总】@任务协调员\n后文说明。',
    '【汇总】@任务协调员（含 `code`）\n正文。'
  ]) {
    assert.deepEqual([...extractRelayTargets(rejected, 'a1', agents)], [], rejected)
  }
})

test('leading 【汇总】 merges into the waiting summary and willReleaseJoinBarrier detects the last plain-text peer', async t => {
  const { db, manager, sentPrompts, runtimes } = createGroupFixture()
  t.after(() => db.close())
  const group = manager.createGroup({ title: '并行汇总兜底', dispatchMode: 'auto_relay', maxRelayTurns: 3 })
  const coord = manager.addAgent(group.id, { name: '任务协调员', platformId: 'aistudio', accountId: 'default' })
  const arch = manager.addAgent(group.id, { name: '架构师', platformId: 'claude', accountId: 'default' })
  const support = manager.addAgent(group.id, { name: '技术支持', platformId: 'deepseek', accountId: 'default' })

  // Case 1: peer puts 【汇总】@任务协调员 on line 1 -> still coalesces BOTH replies and marks handoff end.
  manager.sendUserMessage(group.id, { text: '@架构师 @技术支持 并行核查' })
  await tick()
  assert.match(sentPrompts[0].text, /请勿把「【汇总】」或「【交接】」写在首行/)
  runtimes.get(arch.sessionId).__markIdle()
  manager.onAgentReplySettled(arch.sessionId, '【任务完成】\n架构方案已完成。\n【汇总】@任务协调员', sentPrompts[0].turnId)
  await tick()
  assert.equal(sentPrompts.length, 2)
  assert.equal(manager.shouldEndTaskForHandoff(support.sessionId, '【汇总】@任务协调员\nRedis 只读核查已完成。'), true)
  runtimes.get(support.sessionId).__markIdle()
  manager.onAgentReplySettled(support.sessionId, '【汇总】@任务协调员\nRedis 只读核查已完成。', sentPrompts[1].turnId)
  await tick()
  assert.equal(sentPrompts.length, 3)
  assert.equal(sentPrompts[2].id, coord.sessionId)
  assert.match(sentPrompts[2].text, /架构方案已完成/)
  assert.match(sentPrompts[2].text, /Redis 只读核查已完成/)

  // Case 2: last active peer finishes with plain text -> willReleaseJoinBarrier is true only for the last sibling and matching turn.
  runtimes.get(coord.sessionId).__markIdle()
  manager.onAgentReplySettled(coord.sessionId, '【任务完成】\n收尾完成。', sentPrompts[2].turnId)
  await tick()
  manager.sendUserMessage(group.id, { text: '@架构师 @技术支持 第二轮核查' })
  await tick()
  const archTurn = sentPrompts[3].turnId
  const supportTurn = sentPrompts[4].turnId
  assert.equal(manager.willReleaseJoinBarrier(arch.sessionId, archTurn), false)
  runtimes.get(arch.sessionId).__markIdle()
  manager.onAgentReplySettled(arch.sessionId, '【任务完成】\n第二轮架构完成。\n【汇总】@任务协调员', archTurn)
  await tick()
  assert.equal(manager.willReleaseJoinBarrier(support.sessionId, 'wrong-turn'), false)
  assert.equal(manager.willReleaseJoinBarrier(support.sessionId, supportTurn), true)
  runtimes.get(support.sessionId).__markIdle()
  manager.onAgentReplySettled(support.sessionId, '纯文本核查结果，没有标记。', supportTurn)
  await tick()
  assert.equal(sentPrompts.length, 6)
  assert.equal(sentPrompts[5].id, coord.sessionId)
  assert.equal(manager.willReleaseJoinBarrier(support.sessionId, supportTurn), false)
})

test('GROUP_ROLE_PRESETS exposes the five default roles with valid platforms and handoff references', () => {
  assert.deepEqual(
    JSON.parse(JSON.stringify(groupChat.GROUP_ROLE_PRESETS.map(preset => ({
      id: preset.id,
      name: preset.name,
      color: preset.color,
      platformId: preset.platformId
    })))),
    [
      { id: 'developer', name: '开发工程师', color: '#10a37f', platformId: 'chatgpt' },
      { id: 'coordinator', name: '任务协调员', color: '#d97706', platformId: 'aistudio' },
      { id: 'architect', name: '架构师', color: '#e11d48', platformId: 'claude' },
      { id: 'support', name: '技术支持', color: '#9333ea', platformId: 'deepseek' },
      { id: 'reviewer', name: '代码评审', color: '#0891b2', platformId: 'gemini' }
    ]
  )
  const names = new Set(groupChat.GROUP_ROLE_PRESETS.map(preset => preset.name))
  for (const preset of groupChat.GROUP_ROLE_PRESETS) {
    assert.ok(preset.summary.trim().length > 0)
    assert.ok(preset.rolePrompt.trim().length > 0)
    assert.equal(groupChat.GROUP_AGENT_COLORS.includes(preset.color), true)
    assert.equal(preset.rolePrompt.includes('调研员'), false)
    for (const match of preset.rolePrompt.matchAll(/@(?!成员名)([^\s；。，、」]+)/g)) {
      assert.equal(names.has(match[1]), true, `${preset.name} references unknown role @${match[1]}`)
    }
  }
})

test('GroupAgentDialog preset clicks apply role details and platform without clearing same-platform accounts', async () => {
  const requestedPlatforms = []
  const dialog = mountAgentDialog({ existingAgents: [] }, {
    listPlatformAccounts: async id => {
      requestedPlatforms.push(id)
      return [defaultAccount]
    }
  })
  dialog.loadAccounts()
  await tick()
  let elements = dialog.render()
  // Clicking 开发工程师 while already on chatgpt keeps the loaded account selection and submit enabled.
  elements.find(node => node.props.className === 'group-dialog__preset' && node.props.children === '开发工程师').props.onClick()
  elements = dialog.render()
  assert.equal(elements.find(node => node.props.placeholder === '例如：架构师、后端开发、代码审查').props.value, '开发工程师')
  assert.equal(elements.filter(node => node.type === 'select')[0].props.value, 'chatgpt')
  assert.equal(elements.filter(node => node.type === 'select')[1].props.value, 'default')
  assert.equal(elements.find(node => node.props.type === 'submit').props.disabled, false)
  assert.equal(elements.find(node => node.type === 'textarea').props.value, groupChat.GROUP_ROLE_PRESETS[0].rolePrompt)

  // Clicking 任务协调员 switches platform to aistudio, disables submit until accounts load, then selects default account.
  elements.find(node => node.props.className === 'group-dialog__preset' && node.props.children === '任务协调员').props.onClick()
  elements = dialog.render()
  assert.equal(elements.find(node => node.props.placeholder === '例如：架构师、后端开发、代码审查').props.value, '任务协调员')
  assert.equal(elements.filter(node => node.type === 'select')[0].props.value, 'aistudio')
  assert.equal(elements.find(node => node.props.type === 'submit').props.disabled, true)
  dialog.loadAccounts()
  await tick()
  elements = dialog.render()
  assert.equal(elements.filter(node => node.type === 'select')[1].props.value, 'default')
  assert.equal(elements.find(node => node.props.type === 'submit').props.disabled, false)
  assert.equal(elements.find(node => node.type === 'textarea').props.value, groupChat.GROUP_ROLE_PRESETS[1].rolePrompt)
  assert.deepEqual(requestedPlatforms, ['chatgpt', 'aistudio'])
})

test('notifyComposerTyping blocks old-turn relays without marking working relays stale for later handoffs, and forwards interrupt reasons', async t => {
  const { db, store, manager, sentPrompts, stopped, stoppedReasons, runtimes } = createGroupFixture()
  t.after(() => db.close())
  const group = manager.createGroup({ title: '输入不误杀旧接力', dispatchMode: 'auto_relay', maxRelayTurns: 0 })
  const dev = manager.addAgent(group.id, { name: '开发工程师', platformId: 'chatgpt', accountId: 'default' })
  const researcher = manager.addAgent(group.id, { name: '调研员', platformId: 'deepseek', accountId: 'default' })
  const architect = manager.addAgent(group.id, { name: '架构师', platformId: 'claude', accountId: 'default' })

  manager.sendUserMessage(group.id, { text: '@开发工程师 启动排查' })
  await tick()
  const devFirstTurn = sentPrompts.find(item => item.id === dev.sessionId)
  runtimes.get(dev.sessionId).__markIdle()
  manager.onAgentReplySettled(dev.sessionId, '交给调研员。\n【交接】@调研员', devFirstTurn.turnId)
  await tick()
  const researcherTurn = sentPrompts.find(item => item.id === researcher.sessionId)
  assert.ok(researcherTurn)

  // Typing bumps typingEpoch only: it does not stop researcher or poison researcher's relayEpoch.
  manager.notifyComposerTyping(group.id)
  await tick()
  assert.equal(stopped.includes(researcherTurn.turnId), false)

  // A manual handoff within the same relayEpoch leaves the still-working researcher untouched.
  const manualSource = store.appendMessage({
    groupId: group.id,
    senderKind: 'agent',
    senderAgentId: dev.id,
    senderName: dev.name,
    senderColor: dev.color,
    senderPlatformId: dev.platformId,
    text: '补充交给架构师。\n【交接】@架构师',
    status: 'done'
  })
  const manualResult = manager.triggerMessageHandoff(group.id, manualSource.id)
  assert.equal(manualResult.outcome, 'dispatched')
  await tick()
  assert.equal(stopped.includes(researcherTurn.turnId), false)

  // A real relayEpoch bump (user message) followed by @ interruption forwards the explicit reason to stopGroupGeneration.
  manager.sendUserMessage(group.id, { text: '@架构师 改为直接处理' })
  await tick()
  assert.equal(stopped.includes(researcherTurn.turnId), true)
  assert.equal(stoppedReasons.get(researcherTurn.turnId), '已被新的 @ 消息打断。')
})

test('stale-relay handoff forwards its interruption reason to stopGroupGeneration', async t => {
  const { db, manager, sentPrompts, stopped, stoppedReasons, runtimes } = createGroupFixture()
  t.after(() => db.close())
  const group = manager.createGroup({ title: '交接打断原因透传', dispatchMode: 'auto_relay', maxRelayTurns: 0 })
  const dev = manager.addAgent(group.id, { name: '开发工程师', platformId: 'chatgpt', accountId: 'default' })
  const researcher = manager.addAgent(group.id, { name: '调研员', platformId: 'deepseek', accountId: 'default' })
  const coord = manager.addAgent(group.id, { name: '任务协调员', platformId: 'gemini', accountId: 'default' })

  manager.sendUserMessage(group.id, { text: '@开发工程师 第一轮' })
  await tick()
  runtimes.get(dev.sessionId).__markIdle()
  manager.onAgentReplySettled(dev.sessionId, '先排查。\n【交接】@调研员', sentPrompts[0].turnId)
  await tick()
  const staleTurn = sentPrompts.find(item => item.id === researcher.sessionId)
  assert.ok(staleTurn)

  manager.updateGroup(group.id, { paused: true })
  manager.updateGroup(group.id, { paused: false })
  manager.sendUserMessage(group.id, { text: '继续' })
  await tick()
  const nextDevTurn = sentPrompts.findLast(item => item.id === dev.sessionId)
  runtimes.get(dev.sessionId).__markIdle()
  manager.onAgentReplySettled(dev.sessionId, '转交协调员。\n【交接】@任务协调员', nextDevTurn.turnId)
  await tick()
  assert.equal(sentPrompts.some(item => item.id === coord.sessionId), true)
  assert.equal(stopped.includes(staleTurn.turnId), true)
  assert.equal(stoppedReasons.get(staleTurn.turnId), '已被新的 @ 交接打断。')
})

test('auto-relay system handoff notice is recorded before the target placeholder reply message', async t => {
  const { db, manager, sentPrompts, runtimes } = createGroupFixture()
  t.after(() => db.close())
  const group = manager.createGroup({ title: '交接提示顺序', dispatchMode: 'auto_relay', maxRelayTurns: 0 })
  const coord = manager.addAgent(group.id, { name: '任务协调员', platformId: 'claude', accountId: 'default' })
  const dev = manager.addAgent(group.id, { name: '开发工程师', platformId: 'gemini', accountId: 'default' })

  manager.sendUserMessage(group.id, { text: '@任务协调员 排查问题' })
  await tick()
  runtimes.get(coord.sessionId).__markIdle()
  manager.onAgentReplySettled(coord.sessionId, '请定位。\n【交接】@开发工程师', sentPrompts[0].turnId)
  await tick()

  const messages = manager.getSnapshot(group.id).messages
  const handoffNotice = messages.find(msg => msg.senderKind === 'system' && msg.text.includes('「任务协调员」已自动交接给 「开发工程师」'))
  const devReply = messages.find(msg => msg.senderAgentId === dev.id)
  assert.ok(handoffNotice)
  assert.ok(devReply)
  assert.ok(handoffNotice.seq < devReply.seq, `expected handoff notice seq (${handoffNotice.seq}) < dev reply seq (${devReply.seq})`)
})

test('answering a group clarification question records answer, continues group turn, and auto-hands off', async t => {
  const { db, manager, sentPrompts, runtimes } = createGroupFixture()
  t.after(() => db.close())
  const group = manager.createGroup({ title: '提问续接', dispatchMode: 'auto_relay', maxRelayTurns: 0 })
  const dev = manager.addAgent(group.id, { name: '开发工程师', platformId: 'claude', accountId: 'default' })
  const coord = manager.addAgent(group.id, { name: '任务协调员', platformId: 'gemini', accountId: 'default', syncDirectMessages: false })

  // Direct-chat question without a group origin should not hijack into the group timeline.
  assert.equal(manager.prepareQuestionTurn(coord.sessionId, 'direct-q-1', false), undefined)

  // Step 1: dev hands off to coord (relay depth 1).
  manager.sendUserMessage(group.id, { text: '@开发工程师 排查刷新问题' })
  await tick()
  runtimes.get(dev.sessionId).__markIdle()
  manager.onAgentReplySettled(dev.sessionId, '发现根因，请确认方案。\n【交接】@任务协调员', sentPrompts[0].turnId)
  await tick()
  const coordTurnId = sentPrompts[1].turnId
  const coordRuntime = runtimes.get(coord.sessionId)

  // Step 2: coord raises a clarification question and emits its readable assistant message.
  coordRuntime.__setPendingQuestion({
    messageId: 'q-plan',
    questions: [{ question: '请选择刷新行为', placeholder: '', options: ['方案 A', '方案 B'] }]
  })
  manager.onAgentPendingQuestionChanged(coord.sessionId)
  manager.onAgentReplySettled(coord.sessionId, '1. 请选择刷新行为', coordTurnId, 'q-plan', 'conv-coord')
  await tick()

  // Step 3: user answers from either modal; prepareQuestionTurn allocates a continuation turn.
  const cancelledToken = manager.prepareQuestionTurn(coord.sessionId, 'q-plan', false)
  assert.ok(cancelledToken)
  manager.onAgentQuestionTurnCancelled(coord.sessionId, cancelledToken)
  assert.equal(manager.onAgentQuestionAnswered(coord.sessionId, cancelledToken, '方案 A', 'conv-coord'), false)

  const continuationTurnId = manager.prepareQuestionTurn(coord.sessionId, 'q-plan', false)
  assert.ok(continuationTurnId)
  assert.equal(manager.onAgentQuestionAnswered(coord.sessionId, continuationTurnId, '方案 A（推荐）', 'conv-coord'), true)
  manager.onAgentSendAnchored(coord.sessionId, continuationTurnId, 'conv-coord', 'q-plan')
  coordRuntime.__setPendingQuestion(null)

  // Step 4: coord replies and hands off to dev (relay depth 2 -> notice before dev reply).
  manager.onAgentReplySettled(coord.sessionId, '已确认方案 A。\n【交接】@开发工程师', continuationTurnId, 'reply-after-q', 'conv-coord')
  await tick()

  const messages = manager.getSnapshot(group.id).messages
  const answerMsg = messages.find(msg => msg.senderKind === 'user' && msg.text === '方案 A（推荐）')
  assert.ok(answerMsg)
  assert.equal(answerMsg.senderName, '我 → 任务协调员（回答提问）')

  const afterReply = messages.find(msg => msg.senderAgentId === coord.id && msg.externalReplyId === 'reply-after-q')
  assert.ok(afterReply)
  assert.equal(afterReply.status, 'done')
  assert.equal(afterReply.baselineReplyId, 'q-plan')
  assert.ok(answerMsg.seq < afterReply.seq)

  assert.equal(sentPrompts.length, 3)
  assert.equal(sentPrompts[2].id, dev.sessionId)
  const handoffToDev = messages.find(msg => msg.senderKind === 'system' && msg.text.includes('「任务协调员」已自动交接给 「开发工程师」（第 2 棒，无上限）'))
  const nextDevReply = messages.filter(msg => msg.senderAgentId === dev.id).at(-1)
  assert.ok(handoffToDev)
  assert.ok(nextDevReply)
  assert.ok(handoffToDev.seq < nextDevReply.seq)

  // Answering a cancelled question origin from direct chat no longer creates a group turn.
  coordRuntime.__setPendingQuestion({
    messageId: 'q-cancelled',
    questions: [{ question: '要继续吗？', placeholder: '', options: ['继续'] }]
  })
  manager.onAgentPendingQuestionChanged(coord.sessionId)
  await manager.cancelQuestion(group.id, coord.sessionId, 'q-cancelled')
  assert.equal(manager.prepareQuestionTurn(coord.sessionId, 'q-cancelled', false), undefined)
})

test('answering a dot-style still-active question turn finalizes the question message before continuing', async t => {
  const { db, manager, sentPrompts, runtimes } = createGroupFixture()
  t.after(() => db.close())
  const group = manager.createGroup({ title: 'Dot提问续接', dispatchMode: 'auto_relay', maxRelayTurns: 0 })
  const coord = manager.addAgent(group.id, { name: '任务协调员', platformId: 'chatgpt', accountId: 'default' })
  const dev = manager.addAgent(group.id, { name: '开发工程师', platformId: 'gemini', accountId: 'default' })

  manager.sendUserMessage(group.id, { text: '@任务协调员 检查方案' })
  await tick()
  const coordRuntime = runtimes.get(coord.sessionId)
  coordRuntime.__setPendingQuestion({
    messageId: 'q-dot-1',
    questions: [{ question: '是否采用方案 A？', placeholder: '', options: ['是', '否'] }]
  })
  manager.onAgentPendingQuestionChanged(coord.sessionId)

  const continuationTurnId = manager.prepareQuestionTurn(coord.sessionId, 'q-dot-1', false)
  assert.ok(continuationTurnId)
  assert.equal(manager.onAgentQuestionAnswered(coord.sessionId, continuationTurnId, '是', 'conv-dot'), true)
  coordRuntime.__setPendingQuestion(null)

  const messagesBeforeReply = manager.getSnapshot(group.id).messages
  const firstCoordMsg = messagesBeforeReply.find(msg => msg.senderAgentId === coord.id)
  assert.equal(firstCoordMsg.status, 'done')
  assert.equal(firstCoordMsg.text, '1. 是否采用方案 A？')

  manager.onAgentReplySettled(coord.sessionId, '收到，转开发。\n【交接】@开发工程师', continuationTurnId, 'dot-reply-2', 'conv-dot')
  await tick()
  assert.equal(sentPrompts.length, 2)
  assert.equal(sentPrompts[1].id, dev.sessionId)
})

test('cancelling a question clears all pending turns for that question without affecting other questions or sessions', async t => {
  const { db, manager, sentPrompts, runtimes } = createGroupFixture()
  t.after(() => db.close())
  const group = manager.createGroup({ title: '取消提问拦截迟到回答', dispatchMode: 'auto_relay', maxRelayTurns: 0 })
  const coord = manager.addAgent(group.id, { name: '任务协调员', platformId: 'claude', accountId: 'default' })
  const dev = manager.addAgent(group.id, { name: '开发工程师', platformId: 'gemini', accountId: 'default' })
  const coordRt = runtimes.get(coord.sessionId)
  const devRt = runtimes.get(dev.sessionId)

  manager.sendUserMessage(group.id, { text: '@任务协调员 排查问题' })
  manager.sendUserMessage(group.id, { text: '@开发工程师 协助排查' })
  await tick()
  const coordTurnId = sentPrompts.find(item => item.id === coord.sessionId).turnId
  coordRt.__setPendingQuestion({
    messageId: 'q-cancel-me',
    questions: [{ question: '要执行方案 A 吗？', placeholder: '', options: ['是', '否'] }]
  })
  manager.onAgentPendingQuestionChanged(coord.sessionId)
  // Register a second question on the same session while its delivery is still active,
  // and a question on another session.
  coordRt.__setPendingQuestion({
    messageId: 'q-other-same-session',
    questions: [{ question: '保留这个同会话问题吗？', placeholder: '', options: ['保留'] }]
  })
  manager.onAgentPendingQuestionChanged(coord.sessionId)
  manager.onAgentReplySettled(coord.sessionId, '1. 要执行方案 A 吗？', coordTurnId, 'q-cancel-me', 'conv-coord')
  await tick()
  devRt.__setPendingQuestion({
    messageId: 'q-other-session',
    questions: [{ question: '保留另一个会话的问题吗？', placeholder: '', options: ['保留'] }]
  })
  manager.onAgentPendingQuestionChanged(dev.sessionId)

  const staleCancelToken1 = manager.prepareQuestionTurn(coord.sessionId, 'q-cancel-me', false)
  const staleCancelToken2 = manager.prepareQuestionTurn(coord.sessionId, 'q-cancel-me', false)
  const keptSameSessionToken1 = manager.prepareQuestionTurn(coord.sessionId, 'q-other-same-session', false)
  const keptSameSessionToken2 = manager.prepareQuestionTurn(coord.sessionId, 'q-other-same-session', false)
  const failedDevToken = manager.prepareQuestionTurn(dev.sessionId, 'q-other-session', false)
  assert.ok(staleCancelToken1 && staleCancelToken2 && keptSameSessionToken1 && keptSameSessionToken2 && failedDevToken)

  // Cancel q-cancel-me (simulating confirmed group or member-view cancellation).
  const beforeMessages = manager.getSnapshot(group.id).messages.length
  const beforeSends = sentPrompts.length
  await manager.cancelQuestion(group.id, coord.sessionId, 'q-cancel-me')

  assert.equal(manager.onAgentQuestionAnswered(coord.sessionId, staleCancelToken1, '是', 'conv-coord'), false)
  assert.equal(manager.onAgentQuestionAnswered(coord.sessionId, staleCancelToken2, '是', 'conv-coord'), false)
  assert.equal(manager.prepareQuestionTurn(coord.sessionId, 'q-cancel-me', false), undefined)
  assert.equal(manager.getSnapshot(group.id).messages.length, beforeMessages)
  assert.equal(sentPrompts.length, beforeSends)

  // Another question on the same session remains answerable once; claiming it invalidates its duplicate token.
  assert.equal(manager.onAgentQuestionAnswered(coord.sessionId, keptSameSessionToken1, '保留', 'conv-coord'), true)
  assert.equal(manager.onAgentQuestionAnswered(coord.sessionId, keptSameSessionToken2, '重复回答', 'conv-coord'), false)

  // Releasing one failed token on another session leaves its question origin intact for retry.
  manager.onAgentQuestionTurnCancelled(dev.sessionId, failedDevToken)
  assert.equal(manager.onAgentQuestionAnswered(dev.sessionId, failedDevToken, '旧重试', 'conv-dev'), false)
  const retryDevToken = manager.prepareQuestionTurn(dev.sessionId, 'q-other-session', false)
  assert.ok(retryDevToken)
  assert.equal(manager.onAgentQuestionAnswered(dev.sessionId, retryDevToken, '保留', 'conv-dev'), true)
})

test('group task continuation keeps unfinished tasks synced without staying taskRunning and isolates direct chat', async t => {
  const { db, manager, sentPrompts, runtimes } = createGroupFixture()
  t.after(() => db.close())
  const group = manager.createGroup({ title: '跨轮任务续接', dispatchMode: 'auto_relay', maxRelayTurns: 0 })
  const support = manager.addAgent(group.id, { name: '技术支持', platformId: 'chatgpt', accountId: 'default', syncDirectMessages: false })
  const coord = manager.addAgent(group.id, { name: '任务协调员', platformId: 'claude', accountId: 'default' })

  // Step 1: initial group turn settles with plain-text confirmation request (keepTaskOpen: true).
  manager.sendUserMessage(group.id, { text: '@技术支持 验证环境' })
  await tick()
  const firstTurnId = sentPrompts[0].turnId
  const supportRt = runtimes.get(support.sessionId)
  supportRt.__markIdle()
  manager.onAgentReplySettled(
    support.sessionId,
    '已确认后端使用 Spring Boot。\n请确认：接下来是要启动前后端服务并验证项目能否正常访问吗？',
    firstTurnId,
    'reply-1',
    `conv-${support.sessionId}`,
    { keepTaskOpen: true, endTask: false, taskCompleted: false }
  )
  await tick()

  let snap = manager.getSnapshot(group.id)
  const firstMsg = snap.messages.find(msg => msg.externalReplyId === 'reply-1')
  assert.ok(firstMsg)
  assert.equal(firstMsg.status, 'done')
  assert.equal(snap.agentStates.find(s => s.agentId === support.id).taskRunning, false)
  assert.equal(manager.listSummaries().find(s => s.id === group.id).taskRunning, false)

  // Unflagged direct reply still obeys syncDirectMessages: false.
  manager.onAgentReplySettled(support.sessionId, '不应同步的直聊')
  assert.equal(manager.getSnapshot(group.id).messages.some(msg => msg.text === '不应同步的直聊'), false)

  // Step 2: user continues inside the same unfinished task on original webpage.
  const userContTurnId = manager.onAgentTaskContinued(support.sessionId, '是，启动并检查', `conv-${support.sessionId}`, 'user')
  assert.ok(userContTurnId)
  assert.equal(manager.onAgentTaskContinued(support.sessionId, '', `conv-${support.sessionId}`, 'auto'), undefined)

  // Command executions during the continuation attach to the NEW reply message only.
  manager.onAgentExecutionChanged(support.sessionId, [{
    messageId: 'exec-t2',
    conversationId: `conv-${support.sessionId}`,
    kind: 'command',
    command: 'Test-NetConnection 127.0.0.1 -Port 3306',
    description: 'MySQL connectivity check',
    status: 'done',
    exitCode: 0,
    output: 'False\nMySQL connectivity check finished',
    createdAt: Date.now()
  }])
  manager.onAgentReplySettled(
    support.sessionId,
    '【任务完成】\n环境阻塞：MySQL 127.0.0.1:3306 无法连接。\n【交接】@任务协调员',
    userContTurnId,
    'reply-2',
    `conv-${support.sessionId}`,
    { keepTaskOpen: false, endTask: true, taskCompleted: true }
  )
  await tick()

  snap = manager.getSnapshot(group.id)
  const contUserMsg = snap.messages.find(msg => msg.senderKind === 'user' && msg.text === '是，启动并检查')
  const secondMsg = snap.messages.find(msg => msg.externalReplyId === 'reply-2')
  assert.ok(contUserMsg)
  assert.equal(contUserMsg.senderName, '我 → 技术支持（继续任务）')
  assert.ok(secondMsg)
  assert.equal(secondMsg.status, 'done')
  assert.equal(secondMsg.executions.length, 1)
  assert.equal(secondMsg.executions[0].messageId, 'exec-t2')
  assert.equal(snap.messages.find(msg => msg.externalReplyId === 'reply-1').executions.length, 0)
  // Auto-relay still fired to @任务协调员 because relayEpoch stayed intact.
  assert.equal(sentPrompts.length, 2)
  assert.equal(sentPrompts[1].id, coord.sessionId)
  // Once completed, further continuations are ignored.
  assert.equal(manager.onAgentTaskContinued(support.sessionId, '结束后再发', `conv-${support.sessionId}`, 'user'), undefined)

  // Step 3: auto continuation without a user bubble + fallback dedup + stale relayEpoch safety.
  manager.sendUserMessage(group.id, { text: '@技术支持 再查一次' })
  await tick()
  const thirdTurnId = sentPrompts[2].turnId
  supportRt.__markIdle()
  manager.onAgentReplySettled(
    support.sessionId,
    '正在等待后台结果。',
    thirdTurnId,
    'reply-3',
    `conv-${support.sessionId}`,
    { keepTaskOpen: true, endTask: false, taskCompleted: false }
  )
  await tick()

  // Another group message to a different agent bumps relayEpoch without killing support's task.
  manager.sendUserMessage(group.id, { text: '@任务协调员 另开一件事' })
  await tick()

  const autoTurnId = manager.onAgentTaskContinued(support.sessionId, '', `conv-${support.sessionId}`, 'auto')
  assert.ok(autoTurnId)
  const beforeAutoCount = manager.getSnapshot(group.id).messages.filter(msg => msg.senderKind === 'user').length
  manager.onAgentReplySettled(
    support.sessionId,
    '中间补充结果。',
    autoTurnId,
    'reply-4',
    `conv-${support.sessionId}`,
    { keepTaskOpen: true, endTask: false, taskCompleted: false }
  )
  // Fallback continueTask deduplicates an already-recorded externalReplyId.
  manager.onAgentReplySettled(
    support.sessionId,
    '中间补充结果。',
    undefined,
    'reply-4',
    `conv-${support.sessionId}`,
    { continueTask: true, keepTaskOpen: true, endTask: false, taskCompleted: false }
  )
  // New reply via fallback appends and completes, but stale relayEpoch prevents auto-relay hijack.
  const sendsBeforeStale = sentPrompts.length
  manager.onAgentReplySettled(
    support.sessionId,
    '【任务完成】\n收尾完成。\n【交接】@任务协调员',
    undefined,
    'reply-5',
    `conv-${support.sessionId}`,
    { continueTask: true, keepTaskOpen: false, endTask: true, taskCompleted: true }
  )
  await tick()

  snap = manager.getSnapshot(group.id)
  assert.equal(snap.messages.filter(msg => msg.senderKind === 'user').length, beforeAutoCount)
  assert.equal(snap.messages.filter(msg => msg.externalReplyId === 'reply-4').length, 1)
  assert.equal(snap.messages.filter(msg => msg.externalReplyId === 'reply-5').length, 1)
  assert.equal(sentPrompts.length, sendsBeforeStale)
})

test('group task continuation clears on targeting agent, force, remove, reset, archive, and clearAgentTask', async t => {
  const { db, manager, sentPrompts, runtimes } = createGroupFixture()
  t.after(() => db.close())
  const group = manager.createGroup({ title: '任务归属清理', dispatchMode: 'auto_relay', maxRelayTurns: 0 })
  const a = manager.addAgent(group.id, { name: '技术支持', platformId: 'chatgpt', accountId: 'default' })
  const b = manager.addAgent(group.id, { name: '开发工程师', platformId: 'claude', accountId: 'default' })

  const openTask = async agent => {
    manager.sendUserMessage(group.id, { text: `@${agent.name} 开始` })
    await tick()
    const turn = sentPrompts.findLast(item => item.id === agent.sessionId)
    runtimes.get(agent.sessionId).__markIdle()
    manager.onAgentReplySettled(agent.sessionId, '等待确认', turn.turnId, 'r-' + randomUUID(), `conv-${agent.sessionId}`, { keepTaskOpen: true })
    await tick()
  }

  await openTask(a)
  manager.clearAgentTask(a.sessionId)
  assert.equal(manager.onAgentTaskContinued(a.sessionId, 'x', `conv-${a.sessionId}`, 'user'), undefined)

  await openTask(a)
  manager.sendUserMessage(group.id, { text: '@技术支持 换个任务' })
  await tick()
  assert.equal(manager.onAgentTaskContinued(a.sessionId, 'x', `conv-${a.sessionId}`, 'auto'), undefined)
  runtimes.get(a.sessionId).__markIdle()
  manager.onAgentReplySettled(a.sessionId, '等待确认 2', sentPrompts.at(-1).turnId, 'r2', `conv-${a.sessionId}`, { keepTaskOpen: true })

  manager.forceAgentSpeak(group.id, a.id, '强制发言')
  await tick()
  assert.equal(manager.onAgentTaskContinued(a.sessionId, 'x', `conv-${a.sessionId}`, 'auto'), undefined)

  await openTask(b)
  await manager.removeAgent(b.id)
  assert.equal(manager.onAgentTaskContinued(b.sessionId, 'x', `conv-${b.sessionId}`, 'user'), undefined)

  await openTask(a)
  await manager.resetGroup(group.id)
  assert.equal(manager.onAgentTaskContinued(a.sessionId, 'x', `conv-${a.sessionId}`, 'user'), undefined)

  await openTask(a)
  await manager.archiveGroup(group.id)
  assert.equal(manager.onAgentTaskContinued(a.sessionId, 'x', `conv-${a.sessionId}`, 'user'), undefined)
})

test('user continuing in original webpage cleanly closes an active interim group reply before appending new turn', async t => {
  const { db, manager, sentPrompts } = createGroupFixture()
  t.after(() => db.close())
  const group = manager.createGroup({ title: '进行中转原网页确认', dispatchMode: 'auto_relay', maxRelayTurns: 0 })
  const a = manager.addAgent(group.id, { name: '技术支持', platformId: 'chatgpt', accountId: 'default' })

  manager.sendUserMessage(group.id, { text: '@技术支持 开始排查' })
  await tick()
  const turn1 = sentPrompts[0].turnId
  manager.onAgentReplySettled(a.sessionId, '已确认配置，等待后台任务…', turn1, 'interim-1', `conv-${a.sessionId}`, {
    interim: true,
    waitingReason: '等待后台任务完成，继续处理中…'
  })
  // Simulate groupTask already open from an earlier turn, then refreshed via continuation.
  manager.onAgentReplySettled(a.sessionId, '已确认配置，请确认下一步。', turn1, 'plain-1', `conv-${a.sessionId}`, { keepTaskOpen: true })
  const turn2 = manager.onAgentTaskContinued(a.sessionId, '先继续检查', `conv-${a.sessionId}`, 'user')
  assert.ok(turn2)
  manager.onAgentReplySettled(a.sessionId, '正在执行…', turn2, 'interim-2', `conv-${a.sessionId}`, {
    interim: true,
    waitingReason: '等待终端命令执行完成，继续处理中…'
  })
  const turn3 = manager.onAgentTaskContinued(a.sessionId, '跳过直接总结', `conv-${a.sessionId}`, 'user')
  assert.ok(turn3)
  assert.notEqual(turn3, turn2)
  const msgs = manager.getSnapshot(group.id).messages
  assert.equal(msgs.find(msg => msg.text === '正在执行…').status, 'done')
  manager.onAgentReplySettled(a.sessionId, '【任务完成】\n已完成。', turn3, 'done-3', `conv-${a.sessionId}`, { endTask: true, taskCompleted: true })
  assert.equal(manager.getSnapshot(group.id).messages.find(msg => msg.externalReplyId === 'done-3').status, 'done')
})

test('removeAgent clears residual waiting/round-robin/reply state and allows safely rejoining the group', async t => {
  const { db, store, manager, runtimes } = createGroupFixture()
  t.after(() => db.close())
  const standaloneSends = []
  const standalone = createFakeRuntime({
    id: 'sess-standalone-rejoin',
    title: '独立会话',
    platformId: 'chatgpt',
    onSend: async req => { standaloneSends.push(req); return 'ok' }
  })
  runtimes.set(standalone.id, standalone)
  db.prepare('INSERT INTO managed_sessions (id, group_id, archived_at, updated_at) VALUES (?, NULL, NULL, ?)').run(standalone.id, Date.now())

  const group = manager.createGroup({ title: '移出与重加测试', dispatchMode: 'round_robin' })
  const a = manager.addExistingSessionToGroup(group.id, standalone.id, { name: '成员A' })
  const b = manager.addAgent(group.id, { name: '成员B', platformId: 'gemini', accountId: 'default' })
  assert.equal(standalone.getGroupId(), group.id)

  // Trigger a round-robin send to A and simulate waiting reason on A.
  manager.sendUserMessage(group.id, { text: '先让成员A处理' })
  await tick()
  manager.setCommandWaitingReason(a.sessionId, '等待共享目录命令排队')
  assert.equal(manager.getSnapshot(group.id).agentStates.find(item => item.agentId === a.id).waitingReason, '等待共享目录命令排队')

  const removed = await manager.removeAgent(a.id)
  assert.equal(removed, true)
  assert.equal(standalone.getGroupId(), null)
  assert.equal(db.prepare('SELECT group_id, archived_at FROM managed_sessions WHERE id = ?').get(standalone.id).group_id, null)
  assert.equal(db.prepare('SELECT group_id, archived_at FROM managed_sessions WHERE id = ?').get(standalone.id).archived_at, null)
  assert.equal(manager.onAgentTaskContinued(a.sessionId, '不应再路由到群', 'conv-1', 'user'), undefined)

  // Re-adding the same session to the same group must start with clean state and no residual waiting reason.
  const rejoined = manager.addExistingSessionToGroup(group.id, standalone.id, { name: '成员A' })
  assert.equal(standalone.getGroupId(), group.id)
  const rejoinedState = manager.getSnapshot(group.id).agentStates.find(item => item.agentId === rejoined.id)
  assert.equal(rejoinedState.waitingReason, '')
  assert.equal(rejoinedState.taskRunning, false)
  assert.equal(store.listAgents(group.id).length, 2)
  assert.ok(b.id)
  assert.equal(standaloneSends.length, 1)
})

test('dissolveGroup stops deliveries, releases all member sessions back to standalone without archiving, and deletes the group shell', async t => {
  const archivedSessions = []
  const { db, store, manager, runtimes } = createGroupFixture(() => 'ok', {
    archiveMemberSession: id => { archivedSessions.push(id) }
  })
  t.after(() => db.close())
  const original = createFakeRuntime({ id: 'sess-expand-origin', title: '原单聊', platformId: 'claude' })
  runtimes.set(original.id, original)
  db.prepare('INSERT INTO managed_sessions (id, group_id, archived_at, updated_at) VALUES (?, NULL, NULL, ?)').run(original.id, Date.now())

  const group = manager.expandSessionToGroup(original.id, '误点扩展的群聊')
  const second = manager.addAgent(group.id, { name: '助手二', platformId: 'gemini', accountId: 'default' })
  assert.equal(original.getGroupId(), group.id)

  manager.sendUserMessage(group.id, { text: '@原单聊 开始检查' })
  await tick()
  manager.setCommandWaitingReason(original.id, '等待命令')

  const result = await manager.dissolveGroup(group.id)
  assert.equal(result.ok, true)
  assert.deepEqual(result.releasedSessionIds, [original.id, second.sessionId])

  // Group shell is deleted (not archived), member sessions are released back to standalone and NOT archived.
  assert.equal(store.getGroup(group.id), null)
  assert.equal(manager.listSummaries().length, 0)
  assert.equal(manager.listArchivedSummaries().length, 0)
  assert.equal(archivedSessions.length, 0)
  assert.equal(original.getGroupId(), null)
  assert.equal(runtimes.get(second.sessionId).getGroupId(), null)
  for (const sid of [original.id, second.sessionId]) {
    const row = db.prepare('SELECT group_id, archived_at FROM managed_sessions WHERE id = ?').get(sid)
    assert.equal(row.group_id, null)
    assert.equal(row.archived_at, null)
  }

  // Released sessions can be expanded or added into a new group cleanly without UNIQUE or residual errors.
  const group2 = manager.expandSessionToGroup(original.id, '重新建群')
  assert.equal(original.getGroupId(), group2.id)
  const rejoinedSecond = manager.addExistingSessionToGroup(group2.id, second.sessionId, { name: '助手二' })
  assert.equal(runtimes.get(second.sessionId).getGroupId(), group2.id)
  assert.equal(manager.getSnapshot(group2.id).agentStates.find(item => item.agentId === rejoinedSecond.id).waitingReason, '')
})

test('SessionRuntime.setGroupId clears group routing state across all platform embeds', () => {
  const runtimeSource = readFileSync(new URL('../src/main/session-runtime.ts', import.meta.url), 'utf8')
  const ast = ts.createSourceFile('session-runtime.ts', runtimeSource, ts.ScriptTarget.ES2022, true)
  const cls = ast.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'SessionRuntime')
  const members = ['setGroupId', 'interruptGroupTurn', 'clearGroupTask'].map(name =>
    cls.members.find(node => node.name?.getText(ast) === name).getText(ast)
  ).join('\n')
  const Runtime = new Script(compile(`class Actual { ${members} }; Actual`)).runInNewContext({})
  const entryA = { platform: { id: 'chatgpt' }, groupTimelineReply: { messageId: 'm1', groupId: 'g1' }, groupHandoffReply: 'm2', embed: null }
  const entryB = { platform: { id: 'gemini' }, groupTimelineReply: { messageId: 'm3', groupId: 'g1' }, groupHandoffReply: 'm4', embed: null }
  let summaryChanges = 0
  let stoppedTurns = []
  let taskClears = 0
  const runtime = Object.assign(new Runtime(), {
    _groupId: 'g1',
    embeds: new Map([['chatgpt', entryA], ['gemini', entryB]]),
    groupSend: { request: { groupTurnId: 't1' }, entry: entryB },
    groupTurn: { id: 't1', entry: entryB, conversationId: 'c1' },
    groupTask: { entry: entryB, conversationId: 'c1', originTurnId: 't1', lastExternalReplyId: null },
    groupExecutionOwners: new Map([['exec-1', 'owner-1']]),
    lastGroupPendingQuestionKey: 'q1',
    activeEmbed: () => entryA,
    groupPendingQuestionKey: () => '',
    options: {
      onSummaryChanged: () => { summaryChanges += 1 },
      onGroupTurnStopped: id => stoppedTurns.push(id),
      onGroupTaskCleared: () => { taskClears += 1 }
    }
  })

  runtime.setGroupId(null)
  assert.equal(runtime._groupId, null)
  assert.equal(runtime.groupSend, null)
  assert.equal(runtime.groupTurn, null)
  assert.equal(runtime.groupTask, null)
  assert.equal(runtime.groupExecutionOwners.size, 0)
  assert.equal(runtime.lastGroupPendingQuestionKey, '')
  assert.equal(entryA.groupTimelineReply, undefined)
  assert.equal(entryA.groupHandoffReply, undefined)
  assert.equal(entryB.groupTimelineReply, undefined)
  assert.equal(entryB.groupHandoffReply, undefined)
  assert.deepEqual(stoppedTurns, ['t1'])
  assert.equal(taskClears, 1)
  assert.equal(summaryChanges, 1)
})
