// Isolated offline tests only: no Electron, user database, shell, or network.
// Run with Node.js 22.12+ using: node --experimental-sqlite --test tests/group-chat.test.mjs
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const compile = source => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText

function loadTs(relativePath, deps = {}) {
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
    structuredClone,
    require(name) {
      if (Object.hasOwn(deps, name)) return deps[name]
      if (name === 'node:crypto') return { randomUUID }
      throw new Error('Unexpected test dependency: ' + name)
    }
  })
  return module.exports
}

const groupChat = loadTs('../src/shared/group-chat.ts')
const platformAccounts = loadTs('../src/shared/platform-accounts.ts')
const coordinators = loadTs('../src/main/group-coordinators.ts')
const groupStoreMod = loadTs('../src/main/group-store.ts', { '../shared/group-chat': groupChat })
const groupManagerMod = loadTs('../src/main/group-manager.ts', {
  '../shared/group-chat': groupChat,
  '../shared/platform-accounts': platformAccounts,
  './group-store': groupStoreMod
})

const {
  GROUP_DISPATCH_BOUNDARY,
  extractRelayTargets,
  formatGroupDeltaPrompt,
  groupMentionQuery,
  neutralizeForeignCodeBlocks,
  nextRoundRobinAgent,
  parseGroupMentions
} = groupChat
const { AccountSendCoordinator, ResourceLeaseCoordinator, normalizeResourceKey } = coordinators
const { GroupAccountConflictError, GroupStore } = groupStoreMod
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

function createFakeRuntime({ id, title, platformId = 'chatgpt', accountId = 'default', groupId = null, onSend, onStop }) {
  let currentGroupId = groupId
  let loaded = false
  let running = false
  return {
    id,
    getGroupId: () => currentGroupId,
    setGroupId: next => { currentGroupId = next },
    getTitle: () => title,
    getPlatformId: () => platformId,
    getAccountId: () => accountId,
    getConversationId: () => 'conv-' + id,
    getKind: () => 'local',
    getTarget: () => '本机',
    getCwd: () => 'C:\\repo',
    getLocalCwd: () => 'C:\\repo',
    getSshHostId: () => '',
    getProjectId: () => null,
    isLoaded: () => loaded,
    isBusy: () => running,
    isTaskRunning: () => running,
    isDisposed: () => false,
    listPendingExecutions: () => [],
    canApproveGroupExecution: () => false,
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
    stopGroupGeneration: async turnId => { running = false; return onStop?.(turnId) ?? 'ok' },
    unloadChatPages: async () => { loaded = false },
    __markIdle: () => { running = false }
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
  assert.deepEqual(res1.agentIds, ['a2'])

  const res2 = parseGroupMentions('@全体 讨论一下方案', agents)
  assert.equal(res2.mentionAll, true)
  assert.deepEqual(res2.agentIds, [])

  const res3 = parseGroupMentions('@all and @Reviewer check this', agents)
  assert.equal(res3.mentionAll, true)
  assert.deepEqual(res3.agentIds, ['a3'])

  const named = parseGroupMentions('@全体 负责人 请检查', [{ id: 'a4', name: '全体 负责人' }])
  assert.equal(named.mentionAll, false)
  assert.deepEqual(named.agentIds, ['a4'])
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
    '```'
  ].join('\n')
  const out = neutralizeForeignCodeBlocks(input)
  assert.match(out, /引用其他成员的指令已折叠（build/)
  assert.match(out, /const answer = 42/)
  assert.equal(out.includes('"command"'), false)
  assert.equal(out.includes('DSML｜invoke'), false)
})

test('extractRelayTargets ignores code fences, inline code, muted members, and self', () => {
  const agents = [
    { id: 'a1', name: '架构师', muted: false },
    { id: 'a2', name: '开发者', muted: false },
    { id: 'a3', name: '审查员', muted: true }
  ]
  const reply = [
    '示例代码里写着 `@开发者` 不要触发。',
    '```md',
    '@开发者 这里也只是示例',
    '```',
    '请 @开发者 和 @审查员 以及 @架构师 看一下。'
  ].join('\n')
  assert.deepEqual(extractRelayTargets(reply, 'a1', agents), ['a2'])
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
  assert.equal(result.prompt.includes('我自己的发言'), false)
  assert.equal(result.prompt.includes('B'.repeat(100)), true)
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

test('GroupStore enforces UNIQUE(group_id, platform_id, account_id) and releases slot on removal', () => {
  const db = createTestDb()
  for (const id of ['s1', 's2', 's3', 's4']) {
    db.prepare('INSERT INTO managed_sessions (id, group_id, archived_at, updated_at) VALUES (?, NULL, NULL, 1)').run(id)
  }
  const store = new GroupStore(db)
  const g1 = store.createGroup({ title: '研发群' })
  const g2 = store.createGroup({ title: '评审群' })

  const a1 = store.addAgent({ groupId: g1.id, sessionId: 's1', name: '架构师', platformId: 'chatgpt', accountId: 'default' })
  assert.throws(
    () => store.addAgent({ groupId: g1.id, sessionId: 's2', name: '分身', platformId: 'chatgpt', accountId: 'default' }),
    GroupAccountConflictError
  )
  const a2 = store.addAgent({ groupId: g1.id, sessionId: 's2', name: '开发者', platformId: 'chatgpt', accountId: 'acc-2' })
  store.addAgent({ groupId: g2.id, sessionId: 's3', name: '评审官', platformId: 'chatgpt', accountId: 'default' })
  assert.deepEqual([...store.occupiedAccountsInGroup(g1.id, 'chatgpt', a1.id)], ['acc-2'])
  assert.throws(() => store.updateAgentIdentity(a2.id, 'chatgpt', 'default'), GroupAccountConflictError)

  store.updateAgent(a1.id, { muted: true })
  assert.throws(
    () => store.addAgent({ groupId: g1.id, sessionId: 's4', name: '替补', platformId: 'chatgpt', accountId: 'default' }),
    GroupAccountConflictError
  )

  const removed = store.removeAgent(a1.id)
  assert.deepEqual({ ...removed }, { groupId: g1.id, sessionId: 's1' })
  assert.equal(db.prepare('SELECT group_id FROM managed_sessions WHERE id = ?').get('s1').group_id, null)
  const replacement = store.addAgent({ groupId: g1.id, sessionId: 's4', name: '新架构师', platformId: 'chatgpt', accountId: 'default' })
  assert.equal(replacement.accountId, 'default')

  const m1 = store.appendMessage({ groupId: g1.id, senderKind: 'user', senderName: '我', text: '大家好' })
  store.appendMessage({ groupId: g1.id, senderKind: 'system', senderName: '系统', text: '提示' })
  store.appendMessage({ groupId: g1.id, senderKind: 'agent', senderAgentId: a2.id, senderName: '开发者', text: '', status: 'working' })
  const m4 = store.appendMessage({ groupId: g1.id, senderKind: 'agent', senderAgentId: a2.id, senderName: '开发者', text: '收到', status: 'done' })
  assert.equal(m1.seq, 1)
  assert.equal(m4.seq, 4)
  assert.deepEqual(store.listUnreadMessages(g1.id, 0, replacement.id).map(item => item.seq), [1, 4])
  assert.deepEqual(store.listUnreadMessages(g1.id, 0, a2.id).map(item => item.seq), [1])

  assert.deepEqual(store.archiveGroup(g1.id).sort(), ['s2', 's4'])
  assert.notEqual(db.prepare('SELECT archived_at FROM managed_sessions WHERE id = ?').get('s2').archived_at, null)
  store.unarchiveGroup(g1.id)
  assert.equal(db.prepare('SELECT archived_at FROM managed_sessions WHERE id = ?').get('s2').archived_at, null)
  db.close()
})

function createGroupFixture(onSend = () => 'ok') {
  const db = createTestDb()
  const store = new GroupStore(db)
  const runtimes = new Map()
  const sentPrompts = []
  let seqId = 0
  const stopped = []

  const manager = new GroupManager({
    store,
    accountSendCoordinator: new AccountSendCoordinator(),
    resourceLeaseCoordinator: new ResourceLeaseCoordinator(),
    listAccounts: () => [{ id: 'default', label: '默认账号', hasQuota: true }],
    listProjectNames: () => new Map(),
    getRuntime: id => runtimes.get(id),
    createMemberRuntime: ({ platformId, accountId, name }) => {
      const id = 's' + (++seqId)
      db.prepare('INSERT INTO managed_sessions (id, group_id, archived_at, updated_at) VALUES (?, NULL, NULL, 1)').run(id)
      const rt = createFakeRuntime({
        id,
        title: name,
        platformId,
        accountId,
        onSend: async req => {
          sentPrompts.push({ id, text: req.text, turnId: req.groupTurnId })
          return onSend(req)
        },
        onStop: turnId => { stopped.push(turnId) }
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
    onSessionsChanged: () => {}
  })

  return { db, store, runtimes, sentPrompts, stopped, manager }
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

  assert.throws(() => manager.addAgent(group.id, { name: '冲突号', platformId: 'claude', accountId: 'default' }), GroupAccountConflictError)
  const dev = manager.addAgent(group.id, { name: '开发者', platformId: 'chatgpt', accountId: 'default' })
  assert.deepEqual([...manager.excludedAccountIdsForSession('origin', 'claude')], [])
  assert.throws(() => manager.assertCanSwitchSessionPlatform(dev.sessionId, 'claude'), GroupAccountConflictError)

  // Send @全体 in serial mode: only 架构师 starts first.
  manager.sendUserMessage(group.id, { text: '@全体 请评审方案', targetAll: true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(sentPrompts.length, 1)
  assert.equal(sentPrompts[0].id, 'origin')

  // Settling 架构师's reply with @开发者 triggers relay #1 (capped at 1) AND wakes next serial delivery.
  originRt.__markIdle()
  manager.onAgentReplySettled('origin', '请 @开发者 继续落实方案。', sentPrompts[0].turnId)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(sentPrompts.length, 2)
  assert.equal(sentPrompts[1].id, dev.sessionId)
  assert.match(sentPrompts[1].text, /请 @开发者 继续落实方案/)

  // Settling 开发者 mentioning @架构师 must NOT trigger relay #2 (cap reached = 1).
  runtimes.get(dev.sessionId).__markIdle()
  manager.onAgentReplySettled(dev.sessionId, '@架构师 已经落实。', sentPrompts[1].turnId)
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
  const group = manager.createGroup({ title: '串行群' })
  const { a, b } = addTestMembers(manager, group.id)
  manager.sendUserMessage(group.id, { text: '开始', targetAll: true })
  await tick()
  assert.deepEqual(sentPrompts.map(item => item.id), [a.sessionId, b.sessionId])
  assert.equal(manager.getSnapshot(group.id).deliveries.find(item => item.agentId === a.id).status, 'failed')
  db.close()
})

test('a parallel broadcast waits for the same agent and accepts only its matching reply', async () => {
  const { db, manager, sentPrompts, runtimes } = createGroupFixture()
  const group = manager.createGroup({ title: '并行群', allOrder: 'parallel' })
  const { a } = addTestMembers(manager, group.id)
  const first = manager.sendUserMessage(group.id, { text: '第一轮', targetAll: true })
  const second = manager.sendUserMessage(group.id, { text: '第二轮', targetAll: true })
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
  const group = manager.createGroup({ title: '取消派发' })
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
  manager.onAgentReplySettled(a.sessionId, '请 @开发者 接手。', sentPrompts[0].turnId)
  await tick()
  assert.equal(sentPrompts.length, 1)

  manager.sendUserMessage(group.id, { text: '第二轮' })
  await tick()
  runtimes.get(a.sessionId).__markIdle()
  const reply = ['请 @开发者 接手。', '~~~json', '{"command":"example","description":"示例"}', '~~~'].join('\n')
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
