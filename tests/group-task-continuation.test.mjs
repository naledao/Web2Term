// Isolated offline tests only: no Electron, user database, shell, or network.
// Exercises actual SessionRuntime group-task continuation methods wired to real GroupManager + GroupStore.
// Run with Node.js 22.12+ using: node --experimental-sqlite --test tests/group-task-continuation.test.mjs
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
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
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

const runtimeSourceText = readFileSync(new URL('../src/main/session-runtime.ts', import.meta.url), 'utf8')
const runtimeAst = ts.createSourceFile('session-runtime.ts', runtimeSourceText, ts.ScriptTarget.ES2022, true)
const runtimeClass = runtimeAst.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'SessionRuntime')
const wantedMethods = [
  'embedHandlers',
  'isCompletedGroupReplyText',
  'matchesActiveGroupTurn',
  'clearGroupTask',
  'continueGroupTaskFromUser',
  'wakeGroupTask',
  'finalizeDeferredGroupTurn',
  'reconcileDeferredGroupTurn',
  'reportGroupCommandProse',
  'reportGroupReply',
  'interruptGroupTurn',
  'pendingGroupContinuationReason'
]
const methodSources = wantedMethods.map(name => {
  const member = runtimeClass.members.find(node => node.name?.getText(runtimeAst) === name)
  assert.ok(member, `SessionRuntime.${name} not found`)
  return member.getText(runtimeAst)
}).join('\n')

const ActualRuntime = new Script(
  compile(`class Actual {\n${methodSources}\n}\nmodule.exports = Actual`),
  { filename: 'session-runtime-group-subset.ts' }
).runInNewContext({
  module: { exports: {} },
  exports: {},
  URL,
  Date,
  setTimeout,
  clearTimeout,
  console: { log() {}, info() {}, warn() {}, error() {}, debug() {} },
  IpcChannels: { embedState: 'embedState', interceptorEvent: 'interceptorEvent' },
  supportsPlatformAccounts: () => false,
  platformConversationLocation: () => null,
  isRestorableUrl: url => /^https:\/\//.test(url),
  supportsFocusView: () => false,
  normalizeGroupTurnToken: raw => typeof raw === 'string' && /^[0-9a-f-]{36}$/i.test(raw) ? raw : undefined,
  cleanFocusUserText: text => text.trim(),
  formatUsageLimitSummary: (limit, label) => `${label}: ${limit.message}`,
  CLAUDE_NEW_CHAT_BOUNCE_WINDOW_MS: 1000,
  CLAUDE_NEW_CHAT_BOUNCE_GRACE_MS: 500
})

function createFixture(t, options = {}) {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE managed_sessions (
      id TEXT PRIMARY KEY,
      group_id TEXT,
      archived_at INTEGER,
      updated_at INTEGER
    );
  `)
  t.after(() => db.close())

  const store = new groupStoreMod.GroupStore(db)
  const runtimes = new Map()
  const sent = []
  let seq = 0

  const manager = new groupManagerMod.GroupManager({
    store,
    accountSendCoordinator: new coordinators.AccountSendCoordinator(),
    resourceLeaseCoordinator: new coordinators.ResourceLeaseCoordinator(),
    listAccounts: () => [{ id: 'default', label: '默认账号', cleanupPending: false }],
    listProjectNames: () => new Map(),
    getRuntime: id => runtimes.get(id),
    createMemberRuntime: ({ platformId, accountId, name }) => {
      const id = `sess-${++seq}`
      db.prepare('INSERT INTO managed_sessions (id, group_id, archived_at, updated_at) VALUES (?, NULL, NULL, ?)').run(id, Date.now())
      const runtime = createRuntimeHarness(id, platformId, accountId, name, manager, sent)
      runtimes.set(id, runtime)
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

  const group = manager.createGroup({ title: '连续输出', dispatchMode: 'auto_relay', maxRelayTurns: 0 })
  const support = manager.addAgent(group.id, {
    name: '技术支持',
    platformId: 'chatgpt',
    accountId: 'default',
    syncDirectMessages: options.syncDirectMessages ?? false
  })
  const coord = manager.addAgent(group.id, { name: '任务协调员', platformId: 'claude', accountId: 'default' })
  return { group, support, coord, manager, runtimes, sent }
}

function createRuntimeHarness(id, platformId, accountId, name, manager, sent) {
  let groupId = null
  let pendingQuestion = null
  let inFlight = false
  let pendingExecs = []
  let pendingBg = false
  const platform = {
    id: platformId,
    label: platformId,
    homeUrl: 'https://chatgpt.com/',
    allowedOriginPattern: /^https:\/\/chatgpt\.com(\/|$)/i
  }
  const embedState = {
    url: 'https://chatgpt.com/c/conv-1',
    title: name,
    isLoading: false,
    canGoBack: false,
    canGoForward: false,
    conversationId: 'conv-1',
    botCheckSince: null
  }
  const embed = {
    getState: () => embedState,
    getInterceptorStatus: () => ({ pendingQuestion, enabled: true, installed: true }),
    isDotPage: () => false,
    refreshInjectionPlan() {},
    resetTaskPrompt() {},
    armCommandBaseline: async () => {},
    recordNavDiag() {}
  }
  const entry = {
    platform,
    embed,
    conversationId: 'conv-1',
    url: embedState.url,
    title: name,
    groupTimelineReply: undefined,
    groupHandoffReply: undefined
  }
  const rt = Object.assign(new ActualRuntime(), {
    id,
    disposed: false,
    active: true,
    taskEnded: false,
    stoppingTask: false,
    activePlatformId: platformId,
    embeds: new Map([[platformId, entry]]),
    _groupId: null,
    groupSend: null,
    groupTurn: null,
    groupTask: null,
    lastSubmissions: new Map(),
    focusRevision: null,
    conversationReview: null,
    taskRecoverySend: null,
    scheduledSubmission: null,
    taskCoordinator: {
      waitingForUser: () => false,
      context: () => ({ task: null }),
      submit: () => null,
      fail() {},
      current: () => null
    },
    aiOutboundQueue: { bindUnassigned() {} },
    conversationTools: { bind() {}, submitted() {} },
    focusChat: {
      begin: () => 'focus-turn',
      revise: () => 'focus-turn',
      settled() {},
      stop() {},
      rerunReply() {},
      context() {},
      turns: () => []
    },
    runner: {
      getAutomation: () => ({ mode: 'auto' }),
      hasInFlightWork: () => inFlight
    },
    backgroundTaskResults: { hasPending: () => pendingBg, cancel() {} },
    backgroundTasks: { hasPendingGroupContinuation: () => pendingBg, cancelNotifications() {} },
    deferredCommands: new Map(),
    send() {},
    decorateEmbedState: state => state,
    interruptTaskControl() {},
    syncAutonomousTask() {},
    refreshComputerUseCapabilities() {},
    captureConversationMessage() {},
    noteAutonomousReply() {},
    refreshRemoteRipgrep() {},
    syncActiveCommandBadge() {},
    reviewOwner: () => ({}),
    activeEmbed: () => entry,
    getComputerUseCapability: () => ({ scopeSupported: false, computerUseEnabled: false }),
    notifyTaskCompleted() {},
    listPendingExecutions: () => pendingExecs,
    options: {
      onSummaryChanged() {},
      desktopCoordinator: { canReleaseHumanControl: () => true, releaseHumanControl() {} },
      onGroupAssistantSettled: (text, groupTurnId, externalReplyId, conversationId, opts) =>
        groupId ? manager.onAgentReplySettled(id, text, groupTurnId, externalReplyId, conversationId, opts) : undefined,
      onGroupTurnResumed: groupTurnId => { if (groupId) manager.onAgentTurnResumed(id, groupTurnId) },
      onGroupTurnRerun: groupTurnId => groupId ? manager.onAgentTurnRerun(id, groupTurnId) : false,
      onGroupTaskContinued: (text, conversationId, reason) =>
        groupId ? manager.onAgentTaskContinued(id, text, conversationId, reason) : undefined,
      onGroupTaskConversationBound: conversationId => { if (groupId) manager.bindAgentTaskConversation(id, conversationId) },
      onGroupTaskCleared: () => { if (groupId) manager.clearAgentTask(id) },
      onGroupSendAnchored: (groupTurnId, conversationId, baselineReplyId) => {
        if (groupId) manager.onAgentSendAnchored(id, groupTurnId, conversationId, baselineReplyId)
      },
      onGroupTurnConversationBound: (groupTurnId, conversationId) => {
        if (groupId) manager.onAgentTurnConversationBound(id, groupTurnId, conversationId)
      },
      shouldEndGroupTaskOnReply: text => groupId ? manager.shouldEndTaskForHandoff(id, text) : false,
      willReleaseGroupJoinBarrier: groupTurnId => groupId ? manager.willReleaseJoinBarrier(id, groupTurnId) : false,
      onGroupTurnStopped: (groupTurnId, error) => { if (groupId) manager.onAgentTurnStopped(id, groupTurnId, error) },
      prepareGroupQuestionTurn: (questionMessageId, fromGroupModal) =>
        groupId ? manager.prepareQuestionTurn(id, questionMessageId, fromGroupModal) : undefined,
      onGroupQuestionAnswered: (groupTurnId, answerText, conversationId) =>
        groupId ? manager.onAgentQuestionAnswered(id, groupTurnId, answerText, conversationId) : false,
      onGroupDirectUserMessage: text => { if (groupId) manager.onAgentDirectUserMessage(id, text) }
    }
  })

  const handlers = rt.embedHandlers(entry)

  return Object.assign(rt, {
    __handlers: handlers,
    __entry: entry,
    __emitState: patch => {
      Object.assign(embedState, patch)
      handlers.onState({ ...embedState })
    },
    __setPendingQuestion: q => { pendingQuestion = q },
    __setInFlight: next => { inFlight = next },
    __setPendingBg: next => { pendingBg = next },
    getGroupId: () => groupId,
    setGroupId: next => {
      if (groupId !== next) rt.interruptGroupTurn(entry)
      groupId = next
      rt._groupId = next
    },
    getTitle: () => name,
    getPlatformId: () => platformId,
    getAccountId: () => accountId,
    getConversationId: () => entry.conversationId,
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
    listPendingExecutions: () => pendingExecs,
    canApproveGroupExecution: () => false,
    getPendingQuestion: () => pendingQuestion,
    ensureLoadedForGroup() {},
    sendGroupTurn: async req => {
      sent.push({ id, turnId: req.groupTurnId, text: req.text })
      rt.groupSend = { request: req, entry }
      handlers.onUserStarted(req.text, [], undefined, { id: 'user:group:' + req.groupTurnId, kind: 'goal' })
      rt.groupSend = null
      return 'ok'
    },
    runExecutionFromGroup: async () => {},
    skipExecutionFromGroup: async () => {},
    answerQuestionFromGroup: async () => ({}),
    cancelQuestionFromGroup: async () => ({}),
    stopGroupGeneration: async () => 'ok'
  })
}

const tick = () => new Promise(resolve => setImmediate(resolve))

test('plain-text confirmation reply keeps groupTask open so original-webpage follow-up and 【任务完成】 sync without duplicates', async t => {
  const { group, support, manager, runtimes } = createFixture(t, { syncDirectMessages: true })
  const rt = runtimes.get(support.sessionId)

  manager.sendUserMessage(group.id, { text: '@技术支持 验收数据库与接口' })
  await tick()
  const originTurnId = rt.groupTurn.id

  // Model asks a plain-text confirmation (no 【任务完成】, no 【交接】, no question JSON).
  rt.__handlers.onAssistantMessage(
    'msg-confirm',
    '已确认后端使用 Spring Boot，默认 MySQL 地址为 127.0.0.1:3306。\n请确认：接下来是要启动前后端服务并验证项目能否正常访问吗？',
    false,
    undefined,
    originTurnId,
    false
  )
  await tick()

  assert.equal(rt.groupTurn, null)
  assert.ok(rt.groupTask)
  let snap = manager.getSnapshot(group.id)
  assert.equal(snap.messages.find(msg => msg.externalReplyId === 'msg-confirm').status, 'done')
  assert.equal(snap.agentStates.find(s => s.agentId === support.id).taskRunning, false)

  // User replies directly in original webpage (no user:group: prefix).
  rt.__handlers.onUserStarted('是，启动并检查', [], undefined, { id: 'user:page:1', kind: 'goal' })
  assert.ok(rt.groupTurn)
  assert.equal(rt.groupTurn.acceptUnscopedReply, true)

  // Must NOT emit a duplicate （直聊） bubble even when syncDirectMessages is true.
  const userMessages = manager.getSnapshot(group.id).messages.filter(msg => msg.senderKind === 'user' && msg.text === '是，启动并检查')
  assert.equal(userMessages.length, 1)
  assert.equal(userMessages[0].senderName, '我 → 技术支持（继续任务）')

  // Execution records fired during the continuation attach to the NEW reply message.
  manager.onAgentExecutionChanged(support.sessionId, [{
    messageId: 'exec-mysql',
    conversationId: 'conv-1',
    kind: 'command',
    command: 'Test-NetConnection 127.0.0.1 -Port 3306',
    description: 'MySQL check',
    status: 'done',
    exitCode: 0,
    output: 'False\nMySQL connectivity check finished',
    createdAt: Date.now()
  }])

  // Final 【任务完成】 arrives without groupTurnId because the user replied on the original webpage.
  rt.__handlers.onAssistantMessage(
    'msg-done',
    '【任务完成】\n环境阻塞：MySQL 127.0.0.1:3306 无法连接。',
    false,
    undefined,
    undefined,
    true
  )
  rt.__handlers.onTaskCompleted('msg-done', null)
  await tick()

  assert.equal(rt.groupTurn, null)
  assert.equal(rt.groupTask, null)
  snap = manager.getSnapshot(group.id)
  const doneMsg = snap.messages.find(msg => msg.externalReplyId === 'msg-done')
  assert.ok(doneMsg)
  assert.equal(doneMsg.status, 'done')
  assert.equal(doneMsg.executions[0]?.messageId, 'exec-mysql')
  assert.equal(snap.messages.find(msg => msg.externalReplyId === 'msg-confirm').executions.length, 0)

  // After 【任务完成】, a new message on original webpage reverts to normal direct-chat handling.
  rt.__handlers.onUserStarted('另聊一个问题', [], undefined, { id: 'user:page:2', kind: 'goal' })
  assert.equal(rt.groupTurn, null)
  const afterDone = manager.getSnapshot(group.id).messages.find(msg => msg.text === '另聊一个问题')
  assert.equal(afterDone.senderName, '我 → 技术支持（直聊）')
})

test('wakeGroupTask accepts replies carrying stale originTurnId, and question double-emission deduplicates', async t => {
  const { group, support, manager, runtimes } = createFixture(t)
  const rt = runtimes.get(support.sessionId)

  manager.sendUserMessage(group.id, { text: '@技术支持 启动排查' })
  await tick()
  const originTurnId = rt.groupTurn.id

  rt.__handlers.onAssistantMessage('msg-1', '先暂停等待确认。', false, undefined, originTurnId, false)
  assert.equal(rt.groupTurn, null)
  assert.ok(rt.groupTask)

  // Simulate sendRaw waking the model with no new user-message.
  rt.wakeGroupTask(rt.__entry, 'conv-1')
  assert.ok(rt.groupTurn)
  assert.equal(rt.groupTurn.matchOriginTurnId, originTurnId)

  // Structured question emitted twice: unscoped from embed.ts, then scoped with originTurnId from send-interceptor.js.
  rt.__setPendingQuestion({ messageId: 'q-mid', questions: [{ question: '选哪个库？', placeholder: '', options: ['MySQL'] }] })
  rt.__handlers.onAssistantMessage('q-mid', '1. 选哪个库？', false, undefined, undefined, false)
  rt.__handlers.onAssistantMessage('q-mid', '1. 选哪个库？', false, undefined, originTurnId, false)
  assert.equal(manager.getSnapshot(group.id).messages.filter(msg => msg.externalReplyId === 'q-mid').length, 1)

  // User answers directly on the original webpage (clarification kind) and model finishes with 【任务完成】.
  rt.__setPendingQuestion(null)
  rt.__handlers.onUserStarted('MySQL', [], undefined, { id: 'user:page:q', kind: 'clarification' })
  const answerBubble = manager.getSnapshot(group.id).messages.find(msg => msg.senderKind === 'user' && msg.text === 'MySQL')
  assert.equal(answerBubble.senderName, '我 → 技术支持（回答提问）')

  // Simulated reply error with undefined groupTurnId must interrupt the acceptUnscopedReply turn instead of hanging.
  rt.__handlers.onReplyError(undefined, '生成中断')
  assert.equal(rt.groupTurn, null)
  assert.equal(rt.groupTask, null)
})

test('scheduled tasks, conversation switches, and onTaskCompleted clear open groupTask cleanly', async t => {
  const { group, support, manager, runtimes } = createFixture(t)
  const rt = runtimes.get(support.sessionId)

  const openIdleTask = async id => {
    manager.sendUserMessage(group.id, { text: `@技术支持 任务 ${id}` })
    await tick()
    rt.__handlers.onAssistantMessage(id, `中间输出 ${id}`, false, undefined, rt.groupTurn.id, false)
    assert.equal(rt.groupTurn, null)
    assert.ok(rt.groupTask)
  }

  await openIdleTask('m-sched')
  rt.__handlers.onUserStarted('定时消息', [], undefined, { id: 'user:scheduled:r1', kind: 'goal' }, 'r1')
  assert.equal(rt.groupTask, null)
  assert.equal(manager.onAgentTaskContinued(support.sessionId, 'x', 'conv-1', 'user'), undefined)

  await openIdleTask('m-conv')
  rt.__emitState({ url: 'https://chatgpt.com/c/conv-2', conversationId: 'conv-2' })
  assert.equal(rt.groupTask, null)
  assert.equal(manager.onAgentTaskContinued(support.sessionId, 'x', 'conv-2', 'user'), undefined)

  rt.__emitState({ url: 'https://chatgpt.com/c/conv-1', conversationId: 'conv-1' })
  await openIdleTask('m-done')
  rt.__handlers.onTaskCompleted('m-done', null)
  assert.equal(rt.groupTask, null)
  assert.equal(manager.onAgentTaskContinued(support.sessionId, 'x', 'conv-1', 'user'), undefined)
})

test('send-interceptor emits completed:true on assistant-message only for completed replies', () => {
  const interceptorSource = readFileSync(new URL('../src/main/injected/send-interceptor.js', import.meta.url), 'utf8')
  assert.match(interceptorSource, /event:\s*'assistant-message',\s*messageId,\s*text:\s*markdown,\s*\.\.\.\(fallback \? \{ fallback: true \} : \{\}\),\s*\.\.\.\(completed \? \{ completed: true \} : \{\}\)/)
})

test('mixed command prose posts to group chat without being overwritten by the subsequent 【任务完成】', async t => {
  const { group, support, manager, runtimes } = createFixture(t)
  const rt = runtimes.get(support.sessionId)

  manager.sendUserMessage(group.id, { text: '@技术支持 继续验收' })
  await tick()
  const originTurnId = rt.groupTurn.id

  const tableProse = '目前已完成第一轮真实 Chrome 验收。\n\n| 验收项 | 结果 |\n| --- | --- |\n| 首页静默刷新 | 通过 |'
  rt.reportGroupCommandProse(rt.__entry, 'msg-cmd-prose', tableProse)
  assert.equal(rt.groupTurn, null)
  assert.ok(rt.groupTask)

  // Command finishes and sends result back -> wakes a fresh message slot for 【任务完成】.
  rt.wakeGroupTask(rt.__entry, 'conv-1')
  assert.ok(rt.groupTurn)
  rt.__handlers.onAssistantMessage('msg-final', '【任务完成】\n全部验收完成。', false, undefined, originTurnId, true)
  await tick()

  const snap = manager.getSnapshot(group.id)
  const proseMsg = snap.messages.find(msg => msg.externalReplyId === 'msg-cmd-prose')
  const finalMsg = snap.messages.find(msg => msg.externalReplyId === 'msg-final')
  assert.ok(proseMsg)
  assert.ok(finalMsg)
  assert.notEqual(proseMsg.id, finalMsg.id)
  assert.equal(proseMsg.text, tableProse)
  assert.match(finalMsg.text, /【任务完成】/)
  assert.equal(rt.groupTask, null)
})

test('reply-rerun revives a failed group turn across repeated errors, updates it in place, and auto-hands off', async t => {
  const { group, support, coord, manager, runtimes } = createFixture(t)
  const rt = runtimes.get(support.sessionId)
  const coordRt = runtimes.get(coord.sessionId)
  manager.updateGroup(group.id, { dispatchMode: 'auto_relay' })

  manager.sendUserMessage(group.id, { text: '@技术支持 提交修复并交接' })
  await tick()
  const turnId = rt.groupTurn.id
  const failedMsgId = manager.getSnapshot(group.id).messages.find(msg => msg.senderAgentId === support.id).id

  // First transient rate-limit error -> rerun -> second rate-limit error -> rerun succeeds.
  rt.__handlers.onReplyError(turnId, "回复生成失败：You've reached your rate limit. Please try again later.")
  assert.equal(rt.groupTurn, null)
  assert.equal(manager.getSnapshot(group.id).messages.find(msg => msg.id === failedMsgId).status, 'stopped')

  rt.__handlers.onReplyRerun(turnId)
  assert.equal(rt.groupTurn?.id, turnId)
  assert.equal(manager.getSnapshot(group.id).messages.find(msg => msg.id === failedMsgId).status, 'working')
  assert.equal(manager.getSnapshot(group.id).messages.find(msg => msg.id === failedMsgId).error, '')

  rt.__handlers.onReplyError(turnId, "回复生成失败：You've reached your rate limit. Please try again later.")
  assert.equal(rt.groupTurn, null)
  assert.equal(manager.getSnapshot(group.id).messages.find(msg => msg.id === failedMsgId).status, 'stopped')

  rt.__handlers.onReplyRerun(turnId)
  assert.equal(rt.groupTurn?.id, turnId)
  assert.equal(manager.getSnapshot(group.id).messages.find(msg => msg.id === failedMsgId).status, 'working')

  // Subsequent completion arrives without groupTurnId after taskPromptGeneration bumped.
  rt.__handlers.onAssistantMessage('msg-final-after-rerun', '【任务完成】\n已提交 90a2c8b。\n\n【交接】@任务协调员', false, undefined, undefined, true)
  await tick()

  const snap = manager.getSnapshot(group.id)
  const updated = snap.messages.find(msg => msg.id === failedMsgId)
  assert.equal(updated.status, 'done')
  assert.equal(updated.error, '')
  assert.match(updated.text, /已提交 90a2c8b/)
  assert.equal(updated.externalReplyId, 'msg-final-after-rerun')
  assert.ok(coordRt.groupTurn, 'expected automatic handoff to @任务协调员 after rerun finished')
})

test('onAgentTurnRerun refuses to revive aborted turns or turns from an older typing epoch', async t => {
  const { group, support, manager, runtimes } = createFixture(t)
  const rt = runtimes.get(support.sessionId)

  manager.sendUserMessage(group.id, { text: '@技术支持 第一次任务' })
  await tick()
  const turnId = rt.groupTurn.id
  rt.__handlers.onReplyError(turnId, '回复生成失败：rate limit')
  assert.equal(rt.groupTurn, null)

  // New user message advances typingEpoch and starts a fresh turn; stale rerun must not revive the old failed turn.
  manager.sendUserMessage(group.id, { text: '@技术支持 第二次任务' })
  await tick()
  const newTurnId = rt.groupTurn.id
  assert.notEqual(newTurnId, turnId)
  assert.equal(manager.onAgentTurnRerun(support.sessionId, turnId), false)

  // An explicitly aborted delivery must never revive either.
  rt.__handlers.onReplyError(newTurnId, '回复生成失败：rate limit')
  const delivery = manager.deliveries.get(group.id).find(item => item.id === newTurnId)
  delivery.abort.abort()
  assert.equal(manager.onAgentTurnRerun(support.sessionId, newTurnId), false)

  const interceptorSource = readFileSync(new URL('../src/main/injected/send-interceptor.js', import.meta.url), 'utf8')
  assert.match(interceptorSource, /'reply-error',\s*'reply-rerun',\s*'task-finished'/)
})
