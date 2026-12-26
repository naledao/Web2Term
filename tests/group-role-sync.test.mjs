// Isolated offline tests only: no Electron, user database, shell, or network.
// Run with Node.js 22.12+ using: node --experimental-sqlite --test tests/group-role-sync.test.mjs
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
    Buffer,
    Int32Array,
    console: { log() {}, info() {}, warn() {}, error() {}, debug() {} },
    structuredClone,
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
const roleSync = loadTs('../src/shared/group-role-sync.ts')
const assistant = loadTs('../src/shared/group-agent-assistant.ts', {
  './group-chat': groupChat
})
const platformAccounts = loadTs('../src/shared/platform-accounts.ts')
const coordinators = loadTs('../src/main/group-coordinators.ts')
const groupStoreMod = loadTs('../src/main/group-store.ts', { '../shared/group-chat': groupChat })
const groupManagerMod = loadTs('../src/main/group-manager.ts', {
  '../shared/group-chat': groupChat,
  '../shared/group-role-sync': roleSync,
  '../shared/platform-accounts': platformAccounts,
  './group-store': groupStoreMod
})

function createFixture() {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE managed_sessions (
      id TEXT PRIMARY KEY,
      group_id TEXT,
      archived_at INTEGER,
      updated_at INTEGER
    );
  `)
  const store = new groupStoreMod.GroupStore(db)
  const runtimes = new Map()
  let seq = 0
  const makeRuntime = ({ platformId, accountId, name }) => {
    const id = 'sess-' + (++seq)
    db.prepare('INSERT INTO managed_sessions (id, group_id, archived_at, updated_at) VALUES (?, NULL, NULL, 1)').run(id)
    let groupId = null
    const rt = {
      id,
      getGroupId: () => groupId,
      setGroupId: next => { groupId = next },
      getTitle: () => name,
      getPlatformId: () => platformId,
      getAccountId: () => accountId,
      getConversationId: () => 'conv-' + id,
      getKind: () => 'local',
      getTarget: () => '本机',
      getCwd: () => 'C:\\repo',
      getLocalCwd: () => 'C:\\repo',
      getSshHostId: () => '',
      getProjectId: () => null,
      isLoaded: () => false,
      isBusy: () => false,
      isTaskRunning: () => false,
      isDisposed: () => false,
      listPendingExecutions: () => [],
      canApproveGroupExecution: () => false,
      getPendingQuestion: () => null,
      ensureLoadedForGroup() {},
      sendGroupTurn: async () => 'ok',
      runExecutionFromGroup: async () => {},
      skipExecutionFromGroup: async () => {},
      answerQuestionFromGroup: async () => ({ pendingQuestion: null }),
      cancelQuestionFromGroup: async () => ({ pendingQuestion: null }),
      stopGroupGeneration: async () => 'ok',
      resetForGroup: async () => {},
      unloadChatPages: async () => {}
    }
    runtimes.set(id, rt)
    return rt
  }
  const manager = new groupManagerMod.GroupManager({
    store,
    accountSendCoordinator: new coordinators.AccountSendCoordinator(),
    resourceLeaseCoordinator: new coordinators.ResourceLeaseCoordinator(),
    listAccounts: () => [{ id: 'default', label: '默认账号', hasQuota: true }],
    listProjectNames: () => new Map(),
    getRuntime: id => runtimes.get(id),
    createMemberRuntime: makeRuntime,
    getLastSlotBounds: () => null,
    archiveMemberSession() {},
    unarchiveMemberSession() {},
    purgeArchivedMemberSession() {},
    onGroupsChanged() {},
    onGroupSnapshotChanged() {},
    onSessionsChanged() {}
  })
  return { db, store, manager }
}

test('formatGroupDeltaPrompt includes concise peer role summaries without duplicating self or overflowing budget', () => {
  const result = groupChat.formatGroupDeltaPrompt({
    group: { title: '协作群', dispatchMode: 'auto_relay' },
    self: { id: 'a1', name: '前端', rolePrompt: '负责界面与交互实现', platformId: 'chatgpt' },
    agents: [
      { id: 'a1', name: '前端', platformId: 'chatgpt', muted: false, rolePrompt: '负责界面与交互实现' },
      { id: 'a2', name: '后端', platformId: 'claude', muted: false, rolePrompt: '负责接口设计\n和数据持久化。' },
      { id: 'a3', name: '审查', platformId: 'gemini', muted: true, rolePrompt: '' }
    ],
    unreadMessages: [],
    triggerText: '开始实现登录页'
  })
  assert.match(result.prompt, /你的职责：负责界面与交互实现/)
  assert.match(result.prompt, /后端（claude）：负责接口设计 和数据持久化。/)
  assert.match(result.prompt, /审查（gemini，静音）/)
  assert.equal((result.prompt.match(/负责界面与交互实现/g) ?? []).length, 1)

  const tight = groupChat.formatGroupDeltaPrompt({
    group: { title: '测试群', dispatchMode: 'mention' },
    self: { id: 'a1', name: '前端', rolePrompt: '自'.repeat(3500), platformId: 'chatgpt' },
    agents: [
      { id: 'a1', name: '前端', platformId: 'chatgpt', muted: false, rolePrompt: '自'.repeat(3500) },
      { id: 'a2', name: '后端', platformId: 'claude', muted: false, rolePrompt: '他'.repeat(500) }
    ],
    unreadMessages: [],
    triggerText: 'T'.repeat(groupChat.GROUP_USER_TEXT_MAX - 100)
  })
  assert.ok(tight.prompt.length <= groupChat.GROUP_PROMPT_TEXT_MAX)
})

test('find/replace/remove member references handle prefix overlap, emails, ASCII boundaries, and emptied handoffs', () => {
  const known = ['前端', '前端开发', '测试排错', 'Reviewer', 'Dev']

  assert.equal(roleSync.findMemberNameReferences('请 @前端开发 检查，不要找 @前端.com', '前端', known).count, 0)
  assert.equal(roleSync.findMemberNameReferences('请 @前端开发 和 @前端 检查', '前端', known).count, 1)

  const renamed = roleSync.replaceMemberNameReferences(
    '你是前端。界面完成后与 @前端开发 核对，并联系 @前端。',
    '前端',
    'UI开发',
    known
  )
  assert.equal(renamed.changed, true)
  assert.equal(renamed.count, 2)
  assert.equal(renamed.text, '你是UI开发。界面完成后与 @前端开发 核对，并联系 @UI开发。')

  assert.equal(
    roleSync.findMemberNameReferences('Use DevOps and development tools', 'Dev', known).count,
    0
  )
  assert.equal(
    roleSync.replaceMemberNameReferences('Hand off to @Dev or Dev.', 'Dev', 'Engineer', known).text,
    'Hand off to @Engineer or Engineer.'
  )

  const strippedSole = roleSync.removeMemberReferences(
    '负责后端接口实现。\n【交接】@测试排错\n',
    '测试排错',
    known
  )
  assert.equal(strippedSole.changed, true)
  assert.equal(strippedSole.text, '负责后端接口实现。')

  const strippedMulti = roleSync.removeMemberReferences(
    '审查后交接。\n【交接】@前端开发、@测试排错',
    '测试排错',
    known
  )
  assert.equal(strippedMulti.text, '审查后交接。\n【交接】@前端开发')
})

test('compactRosterChanges cancels add+remove and collapses chained renames', () => {
  let changes = []
  changes = roleSync.compactRosterChanges(changes, {
    id: '1', kind: 'added', agentId: 'a1', name: '新成员', platformId: 'claude', createdAt: 1
  })
  changes = roleSync.compactRosterChanges(changes, {
    id: '2', kind: 'renamed', agentId: 'a1', name: '安全审查', previousName: '新成员', platformId: 'claude', createdAt: 2
  })
  assert.equal(changes.length, 1)
  assert.equal(changes[0].kind, 'added')
  assert.equal(changes[0].name, '安全审查')

  changes = roleSync.compactRosterChanges(changes, {
    id: '3', kind: 'removed', agentId: 'a1', name: '安全审查', platformId: 'claude', createdAt: 3
  })
  assert.equal(changes.length, 0)

  changes = roleSync.compactRosterChanges(changes, {
    id: '4', kind: 'renamed', agentId: 'a2', name: 'V2', previousName: 'V1', platformId: 'chatgpt', createdAt: 4
  })
  changes = roleSync.compactRosterChanges(changes, {
    id: '5', kind: 'renamed', agentId: 'a2', name: 'V3', previousName: 'V2', platformId: 'chatgpt', createdAt: 5
  })
  assert.equal(changes.length, 1)
  assert.equal(changes[0].previousName, 'V1')
  assert.equal(changes[0].name, 'V3')

  changes = roleSync.compactRosterChanges(changes, {
    id: '6', kind: 'removed', agentId: 'a2', name: 'V3', platformId: 'chatgpt', createdAt: 6
  })
  assert.equal(changes.length, 1)
  assert.equal(changes[0].kind, 'removed')
  assert.equal(changes[0].name, 'V3')
  assert.equal(changes[0].previousName, 'V1')

  // Role updates preserve earliest previousRolePrompt and combine cleanly with renames.
  changes = roleSync.compactRosterChanges([], {
    id: '7', kind: 'role_updated', agentId: 'a3', name: '后端', platformId: 'claude', previousRolePrompt: '原职责v1', createdAt: 7
  })
  changes = roleSync.compactRosterChanges(changes, {
    id: '8', kind: 'role_updated', agentId: 'a3', name: '后端', platformId: 'claude', previousRolePrompt: '原职责v2', createdAt: 8
  })
  assert.equal(changes.length, 1)
  assert.equal(changes[0].kind, 'role_updated')
  assert.equal(changes[0].previousRolePrompt, '原职责v1')

  changes = roleSync.compactRosterChanges(changes, {
    id: '9', kind: 'renamed', agentId: 'a3', name: '服务端', previousName: '后端', platformId: 'claude', createdAt: 9
  })
  assert.equal(changes.length, 1)
  assert.equal(changes[0].kind, 'renamed')
  assert.equal(changes[0].previousName, '后端')
  assert.equal(changes[0].previousRolePrompt, '原职责v1')

  changes = roleSync.compactRosterChanges(changes, {
    id: '10', kind: 'renamed', agentId: 'a3', name: '后端', previousName: '服务端', platformId: 'claude', createdAt: 10
  })
  assert.equal(changes.length, 1)
  assert.equal(changes[0].kind, 'role_updated')
  assert.equal(changes[0].previousRolePrompt, '原职责v1')
})

test('analyzeMemberRoleImpacts flags broken refs first and skips noise when unaffected', () => {
  const agents = [
    { id: 'a1', name: '全栈开发', rolePrompt: '写完代码后【交接】@测试排错' },
    { id: 'a2', name: '架构师', rolePrompt: '只负责方案拆解' },
    { id: 'a3', name: '空白成员', rolePrompt: '' },
    { id: 'a4', name: '前端开发', rolePrompt: '负责界面实现' }
  ]
  const changes = [
    { id: 'c1', kind: 'removed', agentId: 'r1', name: '测试排错', platformId: 'gemini', createdAt: 1 },
    { id: 'c2', kind: 'added', agentId: 'a4', name: '前端开发', platformId: 'claude', createdAt: 2 }
  ]
  const impacts = roleSync.analyzeMemberRoleImpacts(agents, changes)
  const byId = Object.fromEntries(impacts.map(item => [item.agentId, item]))
  assert.equal(byId.a1.severity, 'broken')
  assert.deepEqual([...byId.a1.referencedRemovedNames], ['测试排错'])
  assert.equal(byId.a2.severity, 'possible')
  assert.equal(byId.a3.severity, 'none')
  assert.equal(byId.a4.severity, 'none')

  const roleUpdatedImpacts = roleSync.analyzeMemberRoleImpacts(agents, [
    { id: 'c3', kind: 'role_updated', agentId: 'a2', name: '架构师', platformId: 'claude', previousRolePrompt: '旧职责', createdAt: 3 }
  ])
  const byIdRole = Object.fromEntries(roleUpdatedImpacts.map(item => [item.agentId, item]))
  assert.equal(byIdRole.a1.severity, 'possible')
  assert.equal(byIdRole.a2.severity, 'none')
  assert.equal(byIdRole.a3.severity, 'none')
  assert.equal(roleSync.formatRosterChangeSummary([
    { id: 'c3', kind: 'role_updated', agentId: 'a2', name: '架构师', platformId: 'claude', createdAt: 3 }
  ]), '职责调整 架构师')

  const renamedImpacts = roleSync.analyzeMemberRoleImpacts(agents, [
    { id: 'c4', kind: 'renamed', agentId: 'a2', name: '系统架构师', previousName: '未被引用的旧名', platformId: 'claude', createdAt: 4 }
  ])
  const byIdRename = Object.fromEntries(renamedImpacts.map(item => [item.agentId, item]))
  assert.equal(byIdRename.a1.severity, 'possible')
  assert.equal(byIdRename.a2.severity, 'none')
})

test('computeLineDiff produces clean context, remove, and add lines', () => {
  const diff = roleSync.computeLineDiff('第一行\n旧第二行\n第三行', '第一行\n新第二行\n第三行\n第四行')
  assert.deepEqual(Array.from(diff, item => ({ ...item })), [
    { kind: 'context', text: '第一行' },
    { kind: 'remove', text: '旧第二行' },
    { kind: 'add', text: '新第二行' },
    { kind: 'context', text: '第三行' },
    { kind: 'add', text: '第四行' }
  ])
})

test('buildRoleSyncAssistantInitialPrompt and parseRoleUpdatesFromReply round-trip safely', () => {
  const activeAgents = [
    { id: 'a1', name: '全栈开发', platformId: 'chatgpt', rolePrompt: '完成代码后【交接】@测试排错' },
    { id: 'a2', name: '代码审查', platformId: 'claude', rolePrompt: '只做代码审查' }
  ]
  const prompt = assistant.buildRoleSyncAssistantInitialPrompt('把测试职责交给全栈开发', {
    groupId: 'g1',
    groupTitle: '开发群',
    dispatchMode: 'auto_relay',
    mode: 'sync_roles',
    existingAgents: activeAgents,
    rosterChanges: [
      {
        id: 'c1',
        kind: 'removed',
        agentId: 'a3',
        name: '测试排错',
        platformId: 'gemini',
        removedRolePrompt: '负责回归测试与问题复现',
        createdAt: 1
      }
    ],
    includeGroupContext: true
  })
  assert.match(prompt, /<role_updates>/)
  assert.match(prompt, /移出成员：测试排错/)
  assert.match(prompt, /负责回归测试与问题复现/)
  assert.match(prompt, /id=a1/)

  const reply = [
    '建议只更新全栈开发的职责。',
    '```xml',
    '<role_updates>',
    '<member id="a1" name="全栈开发">',
    '<reason>移除了失效交接并接手最小回归验证</reason>',
    '<role_prompt>',
    '你是全栈开发，完成代码后补充最小离线回归用例。',
    '</role_prompt>',
    '</member>',
    '<member id="a2" name="代码审查">',
    '<reason>未变化测试</reason>',
    '<role_prompt>只做代码审查</role_prompt>',
    '</member>',
    '<member id="ghost" name="不存在">',
    '<role_prompt>应被过滤</role_prompt>',
    '</member>',
    '</role_updates>',
    '```'
  ].join('\n')

  const parsed = assistant.parseRoleUpdatesFromReply(reply, activeAgents)
  assert.equal(parsed.displayText, '建议只更新全栈开发的职责。')
  assert.equal(parsed.roleUpdates.length, 1)
  assert.deepEqual({ ...parsed.roleUpdates[0] }, {
    agentId: 'a1',
    name: '全栈开发',
    rolePrompt: '你是全栈开发，完成代码后补充最小离线回归用例。',
    reason: '移除了失效交接并接手最小回归验证'
  })
})

test('GroupManager tracks pending roster changes, supports atomic rename sync, applyRoleSync, conflict guard, and undo', async () => {
  const { db, store, manager } = createFixture()
  const group = manager.createGroup({ title: '测试群', dispatchMode: 'auto_relay' })
  // First member should not trigger a pending banner because there are no peers yet.
  const dev = manager.addAgent(group.id, {
    name: '开发',
    platformId: 'chatgpt',
    accountId: 'default',
    rolePrompt: '写完后【交接】@测试'
  })
  assert.equal(store.getGroup(group.id).pendingRosterChanges.length, 0)

  const qa = manager.addAgent(group.id, {
    name: '测试',
    platformId: 'claude',
    accountId: 'default',
    rolePrompt: '你是测试。验证通过后回复。'
  })
  assert.equal(store.getGroup(group.id).pendingRosterChanges.length, 1)
  assert.equal(store.getGroup(group.id).pendingRosterChanges[0].kind, 'added')

  // Atomic rename with syncRenamedReferences replaces both peer and self references.
  manager.updateAgent(qa.id, { name: 'QA', syncRenamedReferences: true })
  assert.equal(store.getAgent(dev.id).rolePrompt, '写完后【交接】@QA')
  assert.equal(store.getAgent(qa.id).rolePrompt, '你是QA。验证通过后回复。')
  // The pending 'added' entry keeps its name updated to QA.
  assert.equal(store.getGroup(group.id).pendingRosterChanges[0].name, 'QA')

  // Removing QA cancels out its un-synced 'added' entry cleanly.
  await manager.removeAgent(qa.id)
  assert.equal(store.getGroup(group.id).pendingRosterChanges.length, 0)

  // Add a fresh member, clear pending, then remove -> should now record 'removed'.
  const reviewer = manager.addAgent(group.id, {
    name: '审查',
    platformId: 'gemini',
    accountId: 'default',
    rolePrompt: '负责代码审查'
  })
  manager.updateAgent(dev.id, { rolePrompt: '完成代码后【交接】@审查' })
  manager.dismissRosterChanges(group.id)
  assert.equal(store.getGroup(group.id).pendingRosterChanges.length, 0)

  // Updating rolePrompt or renaming (even without literal references) triggers pending changes when peers exist.
  manager.updateAgent(dev.id, { rolePrompt: '负责实现并写单测，完成后【交接】@审查' })
  const pendingAfterRole = store.getGroup(group.id).pendingRosterChanges
  assert.equal(pendingAfterRole.length, 1)
  assert.equal(pendingAfterRole[0].kind, 'role_updated')
  assert.equal(pendingAfterRole[0].agentId, dev.id)
  assert.equal(pendingAfterRole[0].previousRolePrompt, '完成代码后【交接】@审查')
  const roleSummary = manager.listSummaries().find(item => item.id === group.id)
  assert.equal(roleSummary.pendingRosterChangeCount, 1)
  assert.equal(roleSummary.brokenRoleCount, 0)
  manager.dismissRosterChanges(group.id)

  manager.updateAgent(reviewer.id, { name: '代码评审' })
  const pendingAfterRenameNoRef = store.getGroup(group.id).pendingRosterChanges
  // dev literally referenced 审查 -> broken/renamed recorded
  assert.equal(pendingAfterRenameNoRef.length, 1)
  assert.equal(pendingAfterRenameNoRef[0].kind, 'renamed')
  const brokenSummary = manager.listSummaries().find(item => item.id === group.id)
  assert.equal(brokenSummary.pendingRosterChangeCount, 1)
  // Both dev ("@审查") and reviewer itself ("负责代码审查") contain the old name "审查".
  assert.equal(brokenSummary.brokenRoleCount, 2)
  manager.dismissRosterChanges(group.id)

  // Rename with zero literal references in peer prompts still triggers pending banner (both with and without syncRenamedReferences).
  manager.updateAgent(reviewer.id, { name: '复核员', syncRenamedReferences: true })
  const pendingAfterSyncNoRef = store.getGroup(group.id).pendingRosterChanges
  assert.equal(pendingAfterSyncNoRef.length, 1)
  assert.equal(pendingAfterSyncNoRef[0].kind, 'renamed')
  assert.equal(pendingAfterSyncNoRef[0].previousName, '代码评审')
  assert.equal(pendingAfterSyncNoRef[0].name, '复核员')
  manager.dismissRosterChanges(group.id)

  manager.updateAgent(reviewer.id, { name: '审查' })
  manager.dismissRosterChanges(group.id)

  await manager.removeAgent(reviewer.id)
  const pendingAfterRemove = store.getGroup(group.id).pendingRosterChanges
  assert.equal(pendingAfterRemove.length, 1)
  assert.equal(pendingAfterRemove[0].kind, 'removed')
  assert.equal(pendingAfterRemove[0].name, '审查')

  // Optimistic concurrency guard rejects stale expectedUpdatedAt.
  const staleAgent = store.getAgent(dev.id)
  assert.throws(() => manager.applyRoleSync(group.id, {
    updates: [{ agentId: dev.id, rolePrompt: '新职责', expectedUpdatedAt: staleAgent.updatedAt - 1 }]
  }), /别处被修改/)

  // Valid apply clears pending banner and records undo.
  const applied = manager.applyRoleSync(group.id, {
    updates: [{ agentId: dev.id, rolePrompt: '完成代码后自查并总结。', expectedUpdatedAt: staleAgent.updatedAt }],
    clearPendingChanges: true
  })
  assert.equal(applied.updatedCount, 1)
  assert.equal(store.getAgent(dev.id).rolePrompt, '完成代码后自查并总结。')
  assert.equal(store.getGroup(group.id).pendingRosterChanges.length, 0)
  assert.equal(manager.listSummaries().find(item => item.id === group.id).pendingRosterChangeCount, 0)
  assert.equal(manager.listSummaries().find(item => item.id === group.id).brokenRoleCount, 0)
  assert.equal(manager.getSnapshot(group.id).roleSyncUndo.updatedCount, 1)

  // Undo restores both previous role prompt and cleared pending changes.
  const undone = manager.undoLastRoleSync(group.id)
  assert.equal(undone.restoredCount, 1)
  assert.equal(store.getAgent(dev.id).rolePrompt, '负责实现并写单测，完成后【交接】@审查')
  assert.equal(store.getGroup(group.id).pendingRosterChanges.length, 1)
  assert.equal(manager.getSnapshot(group.id).roleSyncUndo, null)

  // Dismissing the undo banner clears it in GroupManager (not just local UI state) and honors expectedAt.
  const appliedAgain = manager.applyRoleSync(group.id, {
    updates: [{ agentId: dev.id, rolePrompt: '再次更新职责。' }],
    clearPendingChanges: true
  })
  assert.ok(appliedAgain.undo)
  assert.equal(manager.dismissRoleSyncUndo(group.id, appliedAgain.undo.at - 1), false)
  assert.ok(manager.getSnapshot(group.id).roleSyncUndo)
  assert.equal(manager.dismissRoleSyncUndo(group.id, appliedAgain.undo.at), true)
  assert.equal(manager.getSnapshot(group.id).roleSyncUndo, null)

  db.close()
})

test('addAgentsBatch validates atomically with zero side effects, rolls back on runtime/setGroupId errors, and keeps roster changes symmetric', () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE managed_sessions (
      id TEXT PRIMARY KEY,
      group_id TEXT,
      archived_at INTEGER,
      updated_at INTEGER
    );
  `)
  const store = new groupStoreMod.GroupStore(db)
  const runtimes = new Map()
  let seq = 0
  let createCalls = 0
  let archiveCalls = 0
  let failCreateOnCall = 0
  let failSetGroupIdOnCall = 0
  const accountsByPlatform = {
    claude: [{ id: 'default', label: '默认账号', hasQuota: true }],
    chatgpt: [{ id: 'default', label: '默认账号', hasQuota: true }],
    gemini: [
      { id: 'default', label: '默认账号', hasQuota: true },
      { id: 'dead', label: '清理中', hasQuota: true, cleanupPending: true }
    ]
  }
  const manager = new groupManagerMod.GroupManager({
    store,
    accountSendCoordinator: new coordinators.AccountSendCoordinator(),
    resourceLeaseCoordinator: new coordinators.ResourceLeaseCoordinator(),
    listAccounts: platformId => accountsByPlatform[platformId] ?? [],
    listProjectNames: () => new Map(),
    getRuntime: id => runtimes.get(id),
    createMemberRuntime: ({ platformId, accountId, name }) => {
      createCalls++
      if (failCreateOnCall > 0 && createCalls === failCreateOnCall) {
        throw new Error('模拟 runtime 创建失败')
      }
      const id = 'sess-' + (++seq)
      db.prepare('INSERT INTO managed_sessions (id, group_id, archived_at, updated_at) VALUES (?, NULL, NULL, 1)').run(id)
      let groupId = null
      let setGroupCount = 0
      const rt = {
        id,
        getGroupId: () => groupId,
        setGroupId: next => {
          setGroupCount++
          if (next !== null && failSetGroupIdOnCall > 0 && seq === failSetGroupIdOnCall && setGroupCount === 1) {
            throw new Error('模拟 setGroupId 失败')
          }
          groupId = next
        },
        getTitle: () => name,
        getPlatformId: () => platformId,
        getAccountId: () => accountId,
        getConversationId: () => 'conv-' + id,
        getKind: () => 'local',
        getTarget: () => '本机',
        getCwd: () => 'C:\\repo',
        getLocalCwd: () => 'C:\\repo',
        getSshHostId: () => '',
        getProjectId: () => null,
        isLoaded: () => false,
        isBusy: () => false,
        isTaskRunning: () => false,
        isDisposed: () => false,
        listPendingExecutions: () => [],
        canApproveGroupExecution: () => false,
        getPendingQuestion: () => null,
        ensureLoadedForGroup() {},
        sendGroupTurn: async () => 'ok',
        runExecutionFromGroup: async () => {},
        skipExecutionFromGroup: async () => {},
        answerQuestionFromGroup: async () => ({ pendingQuestion: null }),
        cancelQuestionFromGroup: async () => ({ pendingQuestion: null }),
        stopGroupGeneration: async () => 'ok',
        resetForGroup: async () => {},
        unloadChatPages: async () => {}
      }
      runtimes.set(id, rt)
      return rt
    },
    getLastSlotBounds: () => null,
    archiveMemberSession() { archiveCalls++ },
    unarchiveMemberSession() {},
    purgeArchivedMemberSession() {},
    onGroupsChanged() {},
    onGroupSnapshotChanged() {},
    onSessionsChanged() {}
  })

  const group = manager.createGroup({ title: 'AI 组队测试群', dispatchMode: 'auto_relay' })
  const sshGroup = manager.createGroup({ title: 'SSH 群', sshHostId: 'host-1' })

  // All validation failures must happen BEFORE creating any runtime or archiving any session.
  assert.throws(() => manager.addAgentsBatch(group.id, []), /至少添加/)
  assert.throws(() => manager.addAgentsBatch(group.id, Array.from({ length: 13 }, (_, i) => ({
    name: `成员${i}`, rolePrompt: '', platformId: 'claude', accountId: 'default'
  }))), /最多批量创建 12/)
  assert.throws(() => manager.addAgentsBatch(group.id, [
    { name: '架构师', rolePrompt: '设计方案', platformId: 'claude', accountId: 'default' },
    { name: '架构师', rolePrompt: '重复名', platformId: 'chatgpt', accountId: 'default' }
  ]), /重名/)
  assert.throws(() => manager.addAgentsBatch(group.id, [
    { name: '开发', rolePrompt: '写代码', platformId: 'chatgpt', accountId: 'default' },
    { name: '全体', rolePrompt: '保留词', platformId: 'claude', accountId: 'default' }
  ]), /保留/)
  assert.throws(() => manager.addAgentsBatch(group.id, [
    { name: '开发', rolePrompt: '写代码', platformId: 'chatgpt', accountId: 'default', createWorktree: true }
  ]), /worktree/)
  assert.throws(() => manager.addAgentsBatch(group.id, [
    { name: '开发', rolePrompt: '写代码', platformId: 'unknown', accountId: 'default' }
  ]), /平台不支持/)
  assert.throws(() => manager.addAgentsBatch(group.id, [
    { name: '开发', rolePrompt: '写代码', platformId: 'gemini', accountId: 'dead' }
  ]), /不可用/)
  assert.throws(() => manager.addAgentsBatch(group.id, [
    { name: '开发', rolePrompt: '写代码', platformId: 'claude', accountId: 'default', localCwd: 123 }
  ]), /工作目录参数无效/)
  assert.throws(() => manager.addAgentsBatch(sshGroup.id, [
    { name: '开发', rolePrompt: '写代码', platformId: 'claude', accountId: 'default', localCwd: 'C:\\repo' }
  ]), /SSH/)
  assert.equal(createCalls, 0)
  assert.equal(archiveCalls, 0)
  assert.equal(store.listAgents(group.id).length, 0)

  // Empty-group batch add skips pendingRosterChanges, falls back on invalid color, and writes one summary message.
  const msgCountBefore = store.listMessages(group.id).length
  const created = manager.addAgentsBatch(group.id, [
    { name: '架构师', color: 'not-a-color', rolePrompt: '负责设计，完成后「【交接】@开发」', platformId: 'claude', accountId: 'default' },
    { name: '开发', rolePrompt: '负责实现，完成后「【交接】@评审」', platformId: 'chatgpt', accountId: 'default' },
    { name: '评审', rolePrompt: '负责审查', platformId: 'gemini', accountId: 'default' }
  ])
  assert.equal(created.length, 3)
  assert.match(created[0].color, /^#[0-9a-f]{6}$/i)
  assert.equal(new Set(created.map(agent => agent.color)).size, 3)
  assert.deepEqual(store.getGroup(group.id).pendingRosterChanges ?? [], [])
  const addedMsgs = store.listMessages(group.id).slice(msgCountBefore)
  assert.equal(addedMsgs.length, 1)
  assert.match(addedMsgs[0].text, /已通过 AI 组队添加 3 位成员/)
  assert.match(addedMsgs[0].text, /架构师·Claude/)

  // Non-empty group where existing member has empty rolePrompt skips roster changes symmetrically for the whole batch.
  const emptyPeerGroup = manager.createGroup({ title: '空职责旧成员群' })
  manager.addAgent(emptyPeerGroup.id, { name: '老成员', rolePrompt: '', platformId: 'claude', accountId: 'default' })
  manager.addAgentsBatch(emptyPeerGroup.id, [
    { name: '新甲', rolePrompt: '职责甲', platformId: 'claude', accountId: 'default' },
    { name: '新乙', rolePrompt: '职责乙', platformId: 'chatgpt', accountId: 'default' }
  ])
  assert.deepEqual(store.getGroup(emptyPeerGroup.id).pendingRosterChanges ?? [], [])

  // Non-empty group with rolePrompt records all batch members in pendingRosterChanges.
  manager.addAgentsBatch(group.id, [
    { name: '测试', rolePrompt: '负责测试', platformId: 'claude', accountId: 'default' },
    { name: '运维', rolePrompt: '负责运维', platformId: 'chatgpt', accountId: 'default' }
  ])
  assert.deepEqual(
    (store.getGroup(group.id).pendingRosterChanges ?? []).map(item => item.name),
    ['测试', '运维']
  )

  // Mid-batch persistence failure rolls back previously created members.
  const group2 = manager.createGroup({ title: '回滚测试群' })
  const originalAdd = store.addAgent.bind(store)
  let calls = 0
  store.addAgent = input => {
    calls++
    if (calls === 2) throw new Error('模拟写入失败')
    return originalAdd(input)
  }
  assert.throws(() => manager.addAgentsBatch(group2.id, [
    { name: '甲', rolePrompt: '职责甲', platformId: 'claude', accountId: 'default' },
    { name: '乙', rolePrompt: '职责乙', platformId: 'chatgpt', accountId: 'default' }
  ]), /模拟写入失败/)
  store.addAgent = originalAdd
  assert.equal(store.listAgents(group2.id).length, 0)

  // Mid-batch createMemberRuntime error rolls back previously created members.
  const group3 = manager.createGroup({ title: 'runtime 回滚测试群' })
  failCreateOnCall = createCalls + 2
  assert.throws(() => manager.addAgentsBatch(group3.id, [
    { name: '丙', rolePrompt: '', platformId: 'claude', accountId: 'default' },
    { name: '丁', rolePrompt: '', platformId: 'chatgpt', accountId: 'default' }
  ]), /模拟 runtime 创建失败/)
  failCreateOnCall = 0
  assert.equal(store.listAgents(group3.id).length, 0)

  // runtime.setGroupId error on the last member also rolls back that member.
  const group4 = manager.createGroup({ title: 'setGroupId 回滚测试群' })
  failSetGroupIdOnCall = seq + 2
  assert.throws(() => manager.addAgentsBatch(group4.id, [
    { name: '戊', rolePrompt: '', platformId: 'claude', accountId: 'default' },
    { name: '己', rolePrompt: '', platformId: 'chatgpt', accountId: 'default' }
  ]), /模拟 setGroupId 失败/)
  failSetGroupIdOnCall = 0
  assert.equal(store.listAgents(group4.id).length, 0)

  db.close()
})
