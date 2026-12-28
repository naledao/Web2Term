// User-run only: node --test tests/task-prompt-lifecycle.test.mjs
// Actual main-process report/reset methods, synthetic page events and a fixed clock.
// No Electron, browser profile, desktop input, shell, network or application storage.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const source = ts.createSourceFile('embed.ts', readFileSync(new URL('../src/main/embed.ts', import.meta.url), 'utf8'), ts.ScriptTarget.ES2022, true)
const declaration = source.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'ChatGptEmbed')
const methods = ['handlePageReport', 'completeTask', 'resetTaskPrompt', 'clearPendingConversationReports', 'conversationIdAtUrl', 'conversationIdAtPath'].map(name => {
  const method = declaration.members.find(node => node.name?.getText(source) === name)
  assert.ok(method, name)
  return method.getText(source)
}).join('\n')
let now = 1000
const traces = []
class FixedDate extends Date { static now() { return now } }
const Embed = new Script(ts.transpileModule(`class Actual { ${methods} }; Actual`, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText).runInNewContext({
  URL, Date: FixedDate, INTERCEPTOR_LOG_TAG: '[cmd-terminal] ',
  console: { info() {}, warn() {} }, writeReplyDiagnostic(_platform, payload, context) { traces.push({ payload, context }) }, writePromptDiagnostic() {},
  conversationIdOf: (_platform, url) => new URL(url).pathname,
  normalizeGroupTurnToken: value => typeof value === 'string' ? /^([0-9a-f-]{36})(?::a[1-9]\d*)?$/i.exec(value)?.[1] : undefined
})
const runtimeSource = ts.createSourceFile('session-runtime.ts', readFileSync(new URL('../src/main/session-runtime.ts', import.meta.url), 'utf8'),
  ts.ScriptTarget.ES2022, true)
const runtimeClass = runtimeSource.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'SessionRuntime')
const runtimeMethods = [
  'embedHandlers',
  'continueGroupTaskFromUser',
  'isCompletedGroupReplyText',
  'matchesActiveGroupTurn',
  'pendingGroupContinuationReason',
  'resumeDeferredGroupTurn',
  'finalizeDeferredGroupTurn',
  'reconcileDeferredGroupTurn',
  'reportGroupReply'
].map(name => {
  const method = runtimeClass.members.find(node => node.name?.getText(runtimeSource) === name)
  assert.ok(method, name)
  return method.getText(runtimeSource)
}).join('\n')
const Runtime = new Script(ts.transpileModule(`class Actual { ${runtimeMethods} }; Actual`, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText).runInNewContext({
  AbortController,
  cleanFocusUserText: text => sharedFocus.cleanFocusUserText(text),
  pendingTaskQuestion: task => task?.question ?? null,
  supportsPlatformAccounts: () => true,
  console: { info() {}, warn() {} }
})

function fixture(platformId = 'chatgpt') {
  now = 1000
  const sends = [], configurations = []
  const traceStart = traces.length
  let notifications = 0
  const contents = { getURL: () => 'https://chat.example/c/chat-a' }
  const embed = Object.assign(new Embed(), {
    taskPromptGeneration: 3, computerPageEpoch: 'document-a', taskPromptInjected: true,
    computerUseRecognitionEnabled: false, userSubmissions: new Set(), focusSendImages: new Map(),
    platform: { id: platformId, page: { computerUseRequests: false }, allowedOriginPattern: /^https:\/\/chat\.example\//,
      homeUrl: 'https://chat.example/', conversationIdFromPath: path => path === '/c/chat-a' ? 'chat-a' : null },
    interceptor: { enabled: true, promptInjectionEnabled: true, injectedCount: 4,
      taskStartedAt: 100, taskFinishedAt: null, pendingQuestion: null, lastSentText: '帮我启动一下', prefix: 'SYSTEM' },
    liveContents: () => contents,
    getInterceptorStatus() { return { ...this.interceptor } },
    installInterceptor: async () => { configurations.push(embed.taskPromptGeneration) },
    taskActionSource: () => undefined, confirmInjection() { this.taskPromptInjected = true },
    deliverUserMessage: async () => {},
    handlers: { onInterceptor() {}, onTaskCompleted() { notifications++ }, onRawSent() {},
      onUserStarted(text, _files, _edit, submission) { sends.push({ text, submission }); return 'turn-' + sends.length } }
  })
  const report = payload => embed.handlePageReport('[cmd-terminal] ' + JSON.stringify({
    taskPromptGeneration: embed.taskPromptGeneration, computerPageEpoch: 'document-a', pagePath: '/c/chat-a', ...payload
  }))
  const complete = (messageId, patch = {}) => report({ event: 'task-finished', messageId, completed: true, live: true, ...patch })
  return { embed, sends, configurations, report, complete, notifications: () => notifications, diagnostics: () => traces.slice(traceStart) }
}

test('completion after a late background notification keeps the next human send and timer working', () => {
  for (const platform of ['chatgpt', 'deepseek', 'claude', 'gemini']) {
    const f = fixture(platform)
    f.complete('original-completion')
    assert.equal(f.embed.taskPromptGeneration, 4)
    assert.equal(f.embed.interceptor.taskFinishedAt, 1000)
    assert.equal(f.notifications(), 1)

    // The background result is sent after completion; sent-raw does not start a human task.
    now = 2000
    f.report({ event: 'sent-raw', textLength: 414, promptInjected: false })
    f.complete('background-stopped-completion')
    assert.equal(f.embed.taskPromptGeneration, 5, 'acknowledge the page advancing from 4 to 5')
    assert.equal(f.embed.interceptor.taskStartedAt, 100)
    assert.equal(f.embed.interceptor.taskFinishedAt, 1000, 'preserve the original duration')
    assert.equal(f.notifications(), 1, 'the background reply must not notify completion again')
    assert.deepEqual(f.configurations, [4, 5])

    now = 3000
    f.report({ event: 'injected', taskPromptGeneration: 5, promptInjected: true, prefixLength: 6 })
    f.report({ event: 'user-message', taskPromptGeneration: 5, submissionId: 'user:next:1', submissionKind: 'goal',
      text: '这个后台就不要通过软件了，直接使用指令吧' })
    f.report({ event: 'sent', taskPromptGeneration: 5, text: f.sends[0]?.text, promptInjected: true })
    assert.equal(f.sends.length, 1, 'the next human goal reaches task intake')
    assert.equal(f.sends[0].submission.id, 'user:next:1')
    assert.equal(f.embed.interceptor.injectedCount, 5)
    assert.equal(f.embed.interceptor.lastSentText, f.sends[0].text, 'replace the previous goal')
    assert.equal(f.embed.interceptor.taskStartedAt, 3000)
    assert.equal(f.embed.interceptor.taskFinishedAt, null, 'enable task controls for the new goal')

    // A delayed duplicate from either earlier reply cannot end this new task.
    f.complete('original-completion', { taskPromptGeneration: 3 })
    f.complete('background-stopped-completion', { taskPromptGeneration: 4 })
    assert.equal(f.embed.taskPromptGeneration, 5)
    assert.equal(f.embed.interceptor.taskFinishedAt, null)
    assert.equal(f.notifications(), 1)
    f.complete('next-goal-completion')
    assert.equal(f.embed.taskPromptGeneration, 6)
    assert.equal(f.embed.interceptor.taskFinishedAt, 3000)
    assert.equal(f.notifications(), 2)
  }
})

test('restored, stale, other-document and other-conversation completions cannot advance a boundary', () => {
  for (const finished of [false, true]) for (const patch of [
    { live: false }, { live: undefined }, { taskPromptGeneration: 2 }, { taskPromptGeneration: 4 },
    { taskPromptGeneration: undefined }, { computerPageEpoch: 'old-document' }, { computerPageEpoch: undefined },
    { pagePath: '/c/another-chat' }, { pagePath: undefined }, { messageId: '' }, { messageId: undefined }, { messageId: 'x'.repeat(513) }
  ]) {
    const f = fixture()
    if (finished) f.embed.interceptor.taskFinishedAt = 500
    f.complete('stale-completion', patch)
    assert.equal(f.embed.taskPromptGeneration, 3)
    assert.equal(f.embed.interceptor.taskFinishedAt, finished ? 500 : null)
    assert.equal(f.notifications(), 0)
    assert.deepEqual(f.configurations, [])
  }
  const f = fixture()
  f.embed.liveContents = () => ({ getURL: () => 'https://another.example/c/chat-a' })
  f.complete('wrong-origin')
  f.embed.liveContents = () => null
  f.complete('closed-page')
  assert.equal(f.embed.taskPromptGeneration, 3)
  assert.equal(f.notifications(), 0)
})

test('a malformed live project notes request stops the timer without sending an attachment or reporting success', () => {
  const f = fixture('gemini'), updates = [], stopped = []
  const entry = { platform: f.embed.platform, embed: f.embed, conversationId: 'chat-a' }
  const runtime = Object.assign(new Runtime(), {
    options: {}, activePlatformId: 'gemini', embeds: new Map([['gemini', entry]]), embed: f.embed, promptInjectionEnabled: true,
    conversationReview: { protected: () => false }, reviewOwner: () => ({ conversationId: 'chat-a' }),
    toolPromptReadCurrent: () => true, observeFocusTool: () => update => updates.push(update),
    focusChat: { stop: platform => stopped.push(platform) }, replyProjectNotes: () => assert.fail('no attachment or automatic send')
  })
  f.embed.userSubmissions.add('user:1')
  f.embed.handlers.onProjectNotesRead = runtime.embedHandlers(entry).onProjectNotesRead
  const payload = { event: 'project-notes-read', live: true, messageId: 'reply', sourceSubmissionId: 'user:1',
    taskPromptGeneration: 3, rawJson: '{"type":"read_project_notes","version":' }
  f.report({ ...payload, sourceSubmissionId: 'stale' })
  assert.equal(f.embed.interceptor.taskFinishedAt, null)
  f.report(payload)
  assert.equal(f.embed.interceptor.taskFinishedAt, 1000)
  assert.match(f.embed.interceptor.taskError, /未发送附件/)
  assert.equal(updates[0].status, 'failed')
  assert.equal(updates[0].delivery, 'failed')
  assert.deepEqual(stopped, ['gemini'])
  assert.equal(f.notifications(), 0)
  f.report({ event: 'sent', text: 'next' })
  f.report(payload)
  assert.equal(f.embed.interceptor.taskError, undefined)
  assert.equal(f.embed.interceptor.taskFinishedAt, null)
  assert.equal(updates.length, 1)
  f.embed.completeTask('临时错误')
  assert.equal(f.embed.interceptor.taskError, '临时错误')
  f.embed.resetTaskPrompt()
  assert.equal(f.embed.interceptor.taskError, undefined)
})

test('auxiliary replies before any human task only synchronize the prompt boundary', () => {
  const f = fixture()
  Object.assign(f.embed.interceptor, { taskStartedAt: null, taskFinishedAt: null })
  f.complete('auxiliary-completion')
  assert.equal(f.embed.taskPromptGeneration, 4)
  assert.equal(f.embed.interceptor.taskStartedAt, null)
  assert.equal(f.embed.interceptor.taskFinishedAt, null)
  assert.equal(f.notifications(), 0)
})

test('a malformed live project notes request stops the timer without sending an attachment or reporting success', () => {
  const f = fixture('gemini'), updates = [], stopped = []
  const entry = { platform: f.embed.platform, embed: f.embed, conversationId: 'chat-a' }
  const runtime = Object.assign(new Runtime(), {
    options: {}, activePlatformId: 'gemini', embeds: new Map([['gemini', entry]]), embed: f.embed, promptInjectionEnabled: true,
    conversationReview: { protected: () => false }, reviewOwner: () => ({ conversationId: 'chat-a' }),
    toolPromptReadCurrent: () => true, observeFocusTool: () => update => updates.push(update),
    focusChat: { stop: platform => stopped.push(platform) }, replyProjectNotes: () => assert.fail('no attachment or automatic send')
  })
  f.embed.userSubmissions.add('user:1')
  f.embed.handlers.onProjectNotesRead = runtime.embedHandlers(entry).onProjectNotesRead
  const payload = { event: 'project-notes-read', live: true, messageId: 'reply', sourceSubmissionId: 'user:1',
    taskPromptGeneration: 3, rawJson: '{"type":"read_project_notes","version":' }
  f.report({ ...payload, sourceSubmissionId: 'stale' })
  assert.equal(f.embed.interceptor.taskFinishedAt, null)
  f.report(payload)
  assert.equal(f.embed.interceptor.taskFinishedAt, 1000)
  assert.match(f.embed.interceptor.taskError, /未发送附件/)
  assert.equal(updates[0].status, 'failed')
  assert.equal(updates[0].delivery, 'failed')
  assert.deepEqual(stopped, ['gemini'])
  assert.equal(f.notifications(), 0)
  f.report({ event: 'sent', text: 'next' })
  f.report(payload)
  assert.equal(f.embed.interceptor.taskError, undefined)
  assert.equal(f.embed.interceptor.taskFinishedAt, null)
  assert.equal(updates.length, 1)
  f.embed.completeTask('临时错误')
  assert.equal(f.embed.interceptor.taskError, '临时错误')
  f.embed.resetTaskPrompt()
  assert.equal(f.embed.interceptor.taskError, undefined)
})

test('a review report with zero findings finishes the task and a late report cannot finish the next turn', () => {
  const f = fixture('gemini'), persisted = [], settled = [], commands = []
  const owner = { sessionId: 'workspace', platformId: 'gemini', conversationId: 'chat-a' }
  const entry = { platform: f.embed.platform, embed: f.embed, conversationId: owner.conversationId }
  const turn = { turnId: 'focus-review-turn' }
  let activeToken, finishReview
  const runtime = Object.assign(new Runtime(), {
    options: {}, active: true, activePlatformId: owner.platformId, embeds: new Map([[owner.platformId, entry]]), reviewOwner: () => owner,
    conversationReview: {
      turn: (_owner, token) => token === activeToken ? turn : null,
      reply(_turn, _messageId, text, handlers, command) {
        if (command) commands.push(command.command)
        if (JSON.parse(text).type === 'review_report') finishReview = () => handlers.finish('未发现需要修复的问题。')
      }
    },
    captureConversationMessage: (...args) => persisted.push(args),
    focusChat: { settled: (...args) => settled.push(args) }
  })
  f.embed.handlers.onReviewReply = runtime.embedHandlers(entry).onReviewReply
  const { embed } = f
  const submit = (text, reviewToken) => {
    f.report({ event: 'user-message', text, reviewToken })
    f.report({ event: 'sent', text })
  }
  const reply = (type, patch = {}) => f.report({ event: 'focus-review-reply', messageId: type, reviewToken: activeToken,
    text: JSON.stringify({ type, findings: [] }), ...patch })

  activeToken = 'W2T_REVIEW_' + 'a'.repeat(32)
  submit('b779b2c', activeToken)
  reply('command', { command: 'git show --stat b779b2c', live: true })
  reply('command', { command: 'git show --stat b779b2c', live: true, taskPromptGeneration: 2 })
  assert.deepEqual(commands, ['git show --stat b779b2c'])
  assert.equal(embed.interceptor.taskFinishedAt, null)
  assert.equal(embed.taskPromptGeneration, 3)
  reply('review_report', { computerPageEpoch: 'different-page' })
  assert.equal(finishReview, undefined)
  reply('review_report')
  now = 5000
  finishReview()
  assert.equal(embed.interceptor.taskFinishedAt, 5000)
  assert.equal(embed.taskPromptGeneration, 4)
  assert.deepEqual(persisted, [['gemini', 'assistant', '未发现需要修复的问题。', 'review_report']])
  assert.deepEqual(settled, [['gemini', 'review_report', '未发现需要修复的问题。']])

  now = 6000
  activeToken = 'W2T_REVIEW_' + 'b'.repeat(32)
  submit('请说明覆盖范围', activeToken)
  assert.equal(embed.interceptor.taskStartedAt, 6000)
  reply('review_report')
  submit('新的消息')
  finishReview()
  assert.equal(embed.interceptor.taskFinishedAt, null)
  assert.equal(embed.taskPromptGeneration, 4)
  assert.equal(settled.length, 1)

  // Switching to another workspace hides this session (`active = false`),
  // but must not drop a review command or final report from the active platform.
  now = 7000
  runtime.active = false
  activeToken = 'W2T_REVIEW_' + 'c'.repeat(32)
  submit('继续检查', activeToken)
  reply('command', { command: 'git diff --stat HEAD~1 HEAD', live: true })
  assert.deepEqual(commands, ['git show --stat b779b2c', 'git diff --stat HEAD~1 HEAD'])
  reply('review_report')
  now = 8000
  finishReview()
  assert.equal(embed.interceptor.taskFinishedAt, 8000)
  assert.equal(settled.length, 2)
  runtime.activePlatformId = 'chatgpt'
  commands.length = 0
  activeToken = 'W2T_REVIEW_' + 'd'.repeat(32)
  submit('切换平台后忽略', activeToken)
  reply('command', { command: 'git status', live: true })
  assert.deepEqual(commands, [])
})

test('coordinator completion that already resets the embed advances the boundary once', () => {
  const f = fixture()
  f.embed.handlers.onTaskCompleted = () => { f.embed.completeTask(); return true }
  f.complete('coordinator-completion')
  assert.equal(f.embed.taskPromptGeneration, 4)
  assert.deepEqual(f.configurations, [4])
  assert.equal(f.embed.interceptor.taskFinishedAt, 1000)
})

test('refused task completions synchronize the prompt once without completing or granting task authority', () => {
  for (const rejection of ['missing-source', 'coordinator-rejected']) {
    const f = fixture()
    let completionCalls = 0
    f.embed.computerUseRecognitionEnabled = true
    f.embed.platform.page.computerUseRequests = true
    f.embed.taskActionSource = () => rejection === 'missing-source' ? undefined : { sourceSubmissionId: 'user:old:1' }
    f.embed.handlers.onTaskCompleted = () => { completionCalls++; return false }
    f.complete('refused-completion')
    assert.equal(f.embed.taskPromptGeneration, 4, 'the renderer has already advanced from 3 to 4')
    assert.equal(f.embed.interceptor.taskFinishedAt, null, 'a refused completion cannot finish the underlying task')
    assert.equal(completionCalls, rejection === 'missing-source' ? 0 : 1)
    assert.deepEqual(f.configurations, [4])
    const diagnostic = f.diagnostics().at(-1).context
    assert.equal(diagnostic.completionDisposition, rejection)
    assert.equal(diagnostic.completionBoundarySynced, true)

    f.report({ event: 'user-message', taskPromptGeneration: 3, submissionId: 'user:late:1', submissionKind: 'goal', text: '迟到的旧消息' })
    assert.equal(f.sends.length, 0, 'stale human events remain rejected')
    f.report({ event: 'user-message', taskPromptGeneration: 4, submissionId: 'user:new:1', submissionKind: 'goal', text: '我不想使用Android Studio呢' })
    assert.equal(f.sends.length, 1, 'the next real human send reaches focus/task intake')
    assert.equal(f.sends[0].submission.id, 'user:new:1')

    // A repeat with even the current generation must not advance the boundary again.
    f.complete('refused-completion')
    assert.equal(f.embed.taskPromptGeneration, 4)
    assert.equal(f.embed.interceptor.taskFinishedAt, null)
    assert.equal(f.diagnostics().at(-1).context.completionDisposition, 'duplicate')
    assert.equal(completionCalls, rejection === 'missing-source' ? 0 : 1)
  }
})

function focusModule(relative, dependencies = {}) {
  const exports = {}
  new Script(ts.transpileModule(readFileSync(new URL(relative, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText).runInNewContext({ exports, Date: FixedDate, require(name) {
    assert.ok(Object.hasOwn(dependencies, name), name)
    return dependencies[name]
  } })
  return exports
}
const sharedFocus = focusModule('../src/shared/focus-chat.ts')
let turnSerial = 0
const { FocusChat } = focusModule('../src/main/focus-chat.ts', {
  'node:crypto': { randomUUID: () => 'turn-' + ++turnSerial }, '../shared/focus-chat': sharedFocus
})

test('a human send after refused completion creates its own focus turn and cannot overwrite the preceding answer', () => {
  const f = fixture(), saved = new Map()
  const chat = new FocusChat('session-a', {
    listFocusTurns: () => [], saveFocusTurn(_session, _platform, _conversation, turn) { saved.set(turn.id, JSON.parse(JSON.stringify(turn))) }
  })
  const first = chat.begin('chatgpt', 'chat-a', '可以用安卓模拟器吗')
  chat.settled('chatgpt', 'first-answer', '推荐使用 Android Studio 模拟器。')
  f.embed.handlers.onTaskCompleted = () => false
  f.complete('first-answer')
  f.embed.handlers.onUserStarted = text => chat.begin('chatgpt', 'chat-a', text)
  f.embed.handlers.onAssistantMessage = (messageId, text) => chat.settled('chatgpt', messageId, text)
  now = 2000
  f.report({ event: 'user-message', taskPromptGeneration: 4, submissionId: 'user:next:1', submissionKind: 'goal', text: '我不想使用Android Studio呢' })
  f.report({ event: 'sent', taskPromptGeneration: 4, text: '我不想使用Android Studio呢' })
  f.report({ event: 'assistant-message', messageId: 'second-answer', text: '完全可以不安装 Android Studio。' })
  const turns = chat.turns('chatgpt', 'chat-a')
  assert.equal(turns.length, 2)
  assert.equal(turns[0].id, first)
  assert.equal(turns[0].segments[0].sourceMessageId, 'first-answer')
  assert.equal(turns[0].segments[0].answer, '推荐使用 Android Studio 模拟器。')
  assert.equal(turns[1].userText, '我不想使用Android Studio呢')
  assert.equal(turns[1].segments[0].sourceMessageId, 'second-answer')
  assert.equal(turns[1].segments[0].answer, '完全可以不安装 Android Studio。')
  assert.equal(saved.size, 2)
})

test('group handoff replies finish the sender task cleanly without completion notifications, while plain replies stay open', () => {
  const f = fixture('gemini')
  const pageScripts = []
  let handoffEnded = 0
  f.embed.liveContents = () => ({
    getURL: () => 'https://chat.example/c/chat-a',
    executeJavaScript: async script => { pageScripts.push(script); return true }
  })
  let handoffId = null
  f.embed.handlers.shouldEndGroupHandoffTask = messageId => {
    if (messageId !== handoffId) return false
    handoffId = null
    return true
  }
  f.embed.handlers.onGroupHandoffTaskEnded = () => { handoffEnded++ }

  // Plain non-completion reply keeps task running and boundary unchanged.
  f.report({ event: 'task-finished', messageId: 'plain-reply', completed: false, live: true })
  assert.equal(f.embed.interceptor.taskFinishedAt, null)
  assert.equal(f.embed.taskPromptGeneration, 3)
  assert.equal(f.notifications(), 0)
  assert.equal(pageScripts.length, 0)
  assert.equal(handoffEnded, 0)

  // Stale generation handoff must be ignored without consuming the pending handoff marker.
  handoffId = 'handoff-reply'
  f.report({ event: 'task-finished', messageId: 'handoff-reply', completed: false, live: true, taskPromptGeneration: 2 })
  assert.equal(f.embed.interceptor.taskFinishedAt, null)
  assert.equal(f.embed.taskPromptGeneration, 3)
  assert.equal(handoffId, 'handoff-reply')
  assert.equal(handoffEnded, 0)

  // Live handoff reply closes idle task state, clears page taskActive for the old generation,
  // sets taskFinishedAt, advances the prompt boundary once, and does not notify task completed.
  now = 2500
  f.report({ event: 'task-finished', messageId: 'handoff-reply', completed: false, live: true })
  assert.equal(f.embed.interceptor.taskFinishedAt, 2500)
  assert.equal(f.embed.taskPromptGeneration, 4)
  assert.deepEqual(f.configurations, [4])
  assert.deepEqual(pageScripts, ['window.__cmdTerminalInterceptor?.finishIdleTask?.(3) ?? false'])
  assert.equal(handoffEnded, 1)
  assert.equal(f.notifications(), 0)
  const diagnostic = f.diagnostics().at(-1).context
  assert.equal(diagnostic.completionDisposition, 'accepted')
  assert.equal(diagnostic.completionBoundarySynced, true)

  // Replaying the same message is ignored cleanly.
  f.report({ event: 'task-finished', messageId: 'handoff-reply', completed: false, live: true })
  assert.equal(f.embed.taskPromptGeneration, 4)
  assert.equal(pageScripts.length, 1)
  assert.equal(handoffEnded, 1)
})

test('group handoff replies with completed=true finish via handoff without consuming marker on wrong-path or duplicate events', () => {
  const f = fixture('aistudio')
  const pageScripts = []
  let handoffEnded = 0
  let completedCalls = 0
  f.embed.liveContents = () => ({
    getURL: () => 'https://chat.example/c/chat-a',
    executeJavaScript: async script => { pageScripts.push(script); return true }
  })
  f.embed.handlers.onTaskCompleted = () => { completedCalls++; return true }
  let handoffId = 'handoff-done'
  f.embed.handlers.shouldEndGroupHandoffTask = messageId => {
    if (messageId !== handoffId) return false
    handoffId = null
    return true
  }
  f.embed.handlers.onGroupHandoffTaskEnded = () => { handoffEnded++ }

  // Wrong page path must not consume the handoff marker.
  f.report({ event: 'task-finished', messageId: 'handoff-done', completed: true, live: true, pagePath: '/c/other' })
  assert.equal(handoffId, 'handoff-done')
  assert.equal(f.embed.interceptor.taskFinishedAt, null)
  assert.equal(f.embed.taskPromptGeneration, 3)
  assert.equal(completedCalls, 0)
  assert.equal(handoffEnded, 0)

  // Matching live handoff with completed=true finishes cleanly without task-completed notification.
  now = 2600
  f.report({ event: 'task-finished', messageId: 'handoff-done', completed: true, live: true })
  assert.equal(f.embed.interceptor.taskFinishedAt, 2600)
  assert.equal(f.embed.taskPromptGeneration, 4)
  assert.deepEqual(pageScripts, ['window.__cmdTerminalInterceptor?.finishIdleTask?.(3) ?? false'])
  assert.equal(handoffEnded, 1)
  assert.equal(completedCalls, 0)
  assert.equal(f.notifications(), 0)
  assert.equal(f.diagnostics().at(-1).context.completionDisposition, 'accepted')

  // When shouldEndGroupHandoffTask refuses (e.g. active work), completed=true still runs onTaskCompleted.
  f.embed.interceptor.taskStartedAt = 3000
  f.embed.interceptor.taskFinishedAt = null
  f.report({ event: 'task-finished', messageId: 'normal-done', completed: true, live: true })
  assert.equal(completedCalls, 1)
  assert.equal(handoffEnded, 1)
  assert.equal(f.embed.interceptor.taskFinishedAt, 2600)
})

test('shouldEndGroupHandoffTask allows an idle recorded task and closes it on handoff, while blocking active steps', () => {
  const stopped = []
  let currentTask = { progress: { currentStep: null }, backgroundDependencies: [] }
  const entry = {
    platform: { id: 'gemini' },
    groupHandoffReply: 'msg-1',
    embed: { getInterceptorStatus: () => ({ pendingQuestion: null }) }
  }
  const host = Object.assign(new Runtime(), {
    disposed: false,
    options: {},
    embeds: new Map([['gemini', entry]]),
    _groupId: 'group-1',
    activePlatformId: 'gemini',
    runner: { hasInFlightWork: () => false },
    listPendingExecutions: () => [],
    pendingTaskComputer: null,
    pendingTaskCommand: null,
    pendingTaskReply: null,
    taskCoordinator: { current: () => currentTask },
    stopAutonomousTask: (platformId, status) => { stopped.push({ platformId, status }); currentTask = null }
  })
  const handlers = host.embedHandlers(entry)

  // Active step blocks handoff completion without consuming groupHandoffReply.
  currentTask = { progress: { currentStep: { status: 'executing' } }, backgroundDependencies: [] }
  assert.equal(handlers.shouldEndGroupHandoffTask('msg-1'), false)
  assert.equal(entry.groupHandoffReply, 'msg-1')

  // Waiting background dependency blocks handoff completion.
  currentTask = { progress: { currentStep: null }, backgroundDependencies: [{ state: 'waiting' }] }
  assert.equal(handlers.shouldEndGroupHandoffTask('msg-1'), false)

  // Pending task tool blocks handoff completion.
  currentTask = { progress: { currentStep: null }, backgroundDependencies: [] }
  host.pendingTaskComputer = { platformId: 'gemini' }
  assert.equal(handlers.shouldEndGroupHandoffTask('msg-1'), false)
  host.pendingTaskComputer = null

  // Passively recorded task (no active step/tool/question/wait) allows handoff end and is stopped.
  assert.equal(handlers.shouldEndGroupHandoffTask('msg-1'), true)
  assert.equal(entry.groupHandoffReply, undefined)
  handlers.onGroupHandoffTaskEnded()
  assert.deepEqual(stopped, [{ platformId: 'gemini', status: 'stopped' }])
})

test('finishIdleTask only clears taskActive for an idle matching generation', () => {
  const source = readFileSync(new URL('../src/main/injected/send-interceptor.js', import.meta.url), 'utf8')
  const match = /finishIdleTask\(expectedGeneration\) \{[\s\S]*?\n    \},/.exec(source)
  assert.ok(match, 'finishIdleTask method exists')
  const state = { taskPromptGeneration: 3, awaitingReplySince: 0, programmatic: false, pendingQuestion: null, taskActive: true }
  const api = new Script(`({ ${match[0]} })`).runInNewContext({ state })

  assert.equal(api.finishIdleTask(2), false)
  assert.equal(state.taskActive, true)
  state.awaitingReplySince = 123
  assert.equal(api.finishIdleTask(3), false)
  assert.equal(state.taskActive, true)
  state.awaitingReplySince = 0
  state.programmatic = true
  assert.equal(api.finishIdleTask(3), false)
  state.programmatic = false
  state.pendingQuestion = { id: 'q1' }
  assert.equal(api.finishIdleTask(3), false)
  state.pendingQuestion = null
  assert.equal(api.finishIdleTask(3), true)
  assert.equal(state.taskActive, false)
})

test('reportGroupReply holds groupTurn open during pending background continuation and finalizes on completion, handoff, or idle', () => {
  const settled = []
  const resumed = []
  const entry = {
    platform: { id: 'chatgpt' },
    conversationId: 'conv-1',
    embed: { isDotPage: () => false, getInterceptorStatus: () => ({ pendingQuestion: null }) }
  }
  let bgPending = true
  let resultPending = false
  let inFlight = false
  let isHandoff = false
  const host = Object.assign(new Runtime(), {
    disposed: false,
    taskEnded: false,
    _groupId: 'g-1',
    activePlatformId: 'chatgpt',
    embeds: new Map([['chatgpt', entry]]),
    activeEmbed: () => entry,
    accountIdFor: () => 'default',
    groupTurn: { id: 'turn-1', entry, conversationId: 'conv-1' },
    runner: { hasInFlightWork: () => inFlight },
    listPendingExecutions: () => [],
    backgroundTaskResults: { hasPending: () => resultPending },
    backgroundTasks: { hasPendingGroupContinuation: () => bgPending },
    options: {
      onGroupAssistantSettled: (text, groupTurnId, externalReplyId, conversationId, options) => {
        settled.push({ text, groupTurnId, externalReplyId, conversationId, options })
        return 'g-1'
      },
      shouldEndGroupTaskOnReply: () => isHandoff,
      onGroupTurnResumed: turnId => resumed.push(turnId)
    }
  })

  // Interim reply while background task is pending keeps groupTurn active.
  host.reportGroupReply(entry, 'msg-1', '等待第二个独立实例就绪', 'turn-1')
  assert.equal(host.groupTurn?.id, 'turn-1')
  assert.equal(settled.length, 1)
  assert.deepEqual({ ...settled[0].options }, { interim: true, waitingReason: '等待后台任务完成，继续处理中…' })
  assert.equal(entry.groupHandoffReply, undefined)

  // Background notification sent: clears deferredReply so onChanged after sent does not finalize early.
  host.resumeDeferredGroupTurn(entry)
  assert.equal(host.groupTurn?.deferredReply, null)
  assert.deepEqual(resumed, ['turn-1'])
  bgPending = false
  host.reconcileDeferredGroupTurn()
  assert.equal(host.groupTurn?.id, 'turn-1', 'must stay open while model is answering resumed notification')

  // Implicit task timeout after a deferred reply finalizes cleanly when nothing else is pending.
  bgPending = true
  host.reportGroupReply(entry, 'msg-2', '仍在等待', 'turn-1')
  assert.equal(host.groupTurn?.deferredReply?.messageId, 'msg-2')
  bgPending = false
  host.reconcileDeferredGroupTurn()
  assert.equal(host.groupTurn, null)
  assert.deepEqual({ ...settled.at(-1).options }, { interim: false, keepTaskOpen: true, endTask: false, taskCompleted: false })
  assert.equal(settled.at(-1).externalReplyId, 'msg-2')

  // The completion marker ends the turn without waiting for another background notification.
  bgPending = true
  host.groupTurn = { id: 'turn-2', entry, conversationId: 'conv-1' }
  host.reportGroupReply(entry, 'msg-3', '【任务完成】\n已完成。', 'turn-2')
  assert.equal(host.groupTurn, null)
  assert.deepEqual({ ...settled.at(-1).options }, { keepTaskOpen: false, endTask: true, taskCompleted: true })
  assert.equal(settled.at(-1).externalReplyId, 'msg-3')

  // finalizeDeferredGroupTurn(entry, messageId) ignores mismatched message IDs and finalizes the matching deferred reply.
  bgPending = true
  host.groupTurn = { id: 'turn-2b', entry, conversationId: 'conv-1' }
  host.reportGroupReply(entry, 'msg-3b', '稍候核对中', 'turn-2b')
  assert.equal(host.groupTurn?.deferredReply?.messageId, 'msg-3b')
  host.finalizeDeferredGroupTurn(entry, 'msg-other')
  assert.equal(host.groupTurn?.id, 'turn-2b')
  host.finalizeDeferredGroupTurn(entry, 'msg-3b')
  assert.equal(host.groupTurn, null)
  assert.deepEqual({ ...settled.at(-1).options }, { interim: false, keepTaskOpen: true, endTask: false, taskCompleted: false })
  assert.equal(settled.at(-1).externalReplyId, 'msg-3b')

  // Explicit 【交接】 bypasses background hold immediately.
  bgPending = true
  isHandoff = true
  host.groupTurn = { id: 'turn-3', entry, conversationId: 'conv-1' }
  host.reportGroupReply(entry, 'msg-4', '先交接。\n【交接】@任务协调员', 'turn-3')
  assert.equal(host.groupTurn, null)
  assert.deepEqual({ ...settled.at(-1).options }, { keepTaskOpen: false, endTask: true, taskCompleted: false })
  assert.equal(entry.groupHandoffReply, 'msg-4')

  // Plain text releasing a waiting join barrier waits for pending background work, then marks groupHandoffReply on finalize.
  isHandoff = false
  let releasesBarrier = true
  host.options.willReleaseGroupJoinBarrier = turnId => releasesBarrier && turnId === 'turn-4'
  host.groupTurn = { id: 'turn-4', entry, conversationId: 'conv-1' }
  host.reportGroupReply(entry, 'msg-5', '仍在等待后台任务', 'turn-4')
  assert.equal(host.groupTurn?.id, 'turn-4', 'barrier-release fallback must not bypass pending continuation')
  assert.equal(entry.groupHandoffReply, undefined)
  bgPending = false
  host.reconcileDeferredGroupTurn()
  assert.equal(host.groupTurn, null)
  assert.equal(entry.groupHandoffReply, 'msg-5')

  // When nothing is pending, a plain-text reply releasing a barrier marks groupHandoffReply immediately.
  host.options.willReleaseGroupJoinBarrier = turnId => releasesBarrier && turnId === 'turn-5'
  host.groupTurn = { id: 'turn-5', entry, conversationId: 'conv-1' }
  host.reportGroupReply(entry, 'msg-6', '纯文本汇总结果', 'turn-5')
  assert.equal(host.groupTurn, null)
  assert.equal(entry.groupHandoffReply, 'msg-6')
  releasesBarrier = false
})

test('project notes upload failure stops waiting and interrupts group turn while stale failures do not clobber newer turns', async () => {
  const f = fixture('chatgpt'), updates = [], stopped = [], refreshed = [], interrupted = []
  const entry = { platform: f.embed.platform, embed: f.embed, conversationId: 'chat-a' }
  let stillCurrent = true
  let resolveReply
  const runtime = Object.assign(new Runtime(), {
    _groupId: 'group-1',
    activePlatformId: 'chatgpt',
    embeds: new Map([['chatgpt', entry]]),
    embed: f.embed,
    promptInjectionEnabled: true,
    conversationReview: { protected: () => false },
    reviewOwner: () => ({ conversationId: 'chat-a' }),
    toolPromptReadCurrent: () => stillCurrent,
    observeFocusTool: () => update => updates.push(update),
    focusChat: { stop: platform => stopped.push(platform) },
    runner: { refreshTerminal: msg => refreshed.push(msg) },
    interruptGroupTurn: (targetEntry, error) => interrupted.push({ targetEntry, error }),
    replyProjectNotes: () => new Promise(resolve => { resolveReply = resolve })
  })
  f.embed.userSubmissions.add('user:1')
  f.embed.handlers.onProjectNotesRead = runtime.embedHandlers(entry).onProjectNotesRead

  const failureMsg = '项目说明附件未确认送达（附件上传请求失败（连接中断或服务端报错），尚未发送。请检查网络或代理并确认网页未残留失败附件后再重试），请核对原始对话及附件状态。'
  f.report({
    event: 'project-notes-read',
    live: true,
    messageId: 'notes-1',
    sourceSubmissionId: 'user:1',
    taskPromptGeneration: 3,
    rawJson: JSON.stringify({ type: 'read_project_notes', version: 'v1' })
  })
  resolveReply({ ok: false, delivery: 'failed', message: failureMsg })
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.deepEqual(stopped, ['chatgpt'])
  assert.equal(f.embed.interceptor.taskError, failureMsg)
  assert.deepEqual(refreshed, [failureMsg])
  assert.equal(interrupted.length, 1)
  assert.equal(interrupted[0].targetEntry, entry)
  assert.equal(interrupted[0].error, failureMsg)

  // Stale failure after user already moved on must not stop or interrupt the replacement turn.
  f.embed.resetTaskPrompt()
  f.report({
    event: 'project-notes-read',
    live: true,
    messageId: 'notes-2',
    sourceSubmissionId: 'user:1',
    taskPromptGeneration: 3,
    rawJson: JSON.stringify({ type: 'read_project_notes', version: 'v1' })
  })
  stillCurrent = false
  resolveReply({ ok: false, delivery: 'failed', message: '旧轮次失败' })
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(stopped.length, 1)
  assert.equal(interrupted.length, 1)
  assert.equal(f.embed.interceptor.taskError, undefined)
})

test('onUserStarted reports explicit interruption reasons for manual and scheduled non-group sends', () => {
  const f = fixture('chatgpt'), interrupted = []
  const entry = { platform: f.embed.platform, embed: f.embed, conversationId: 'chat-a' }
  const runtime = Object.assign(new Runtime(), {
    disposed: false,
    active: true,
    taskEnded: true,
    activePlatformId: 'chatgpt',
    embeds: new Map([['chatgpt', entry]]),
    embed: f.embed,
    groupSend: null,
    lastSubmissions: new Map(),
    mailNotifications: { cancel() {} },
    toolPromptReads: { cancel() {} },
    scheduledTaskTools: { cancel() {} },
    focusRevision: null,
    conversationReview: { protected: () => false },
    reviewOwner: () => ({ conversationId: 'chat-a' }),
    taskCoordinator: { waitingForUser: () => false },
    options: { desktopCoordinator: { canReleaseHumanControl: () => false } },
    focusChat: { begin: () => 'turn-x' },
    interruptGroupTurn: (targetEntry, error) => interrupted.push({ targetEntry, error })
  })
  const onUserStarted = runtime.embedHandlers(entry).onUserStarted

  onUserStarted('继续', [], undefined, { id: 'user:1', kind: 'goal' })
  assert.equal(interrupted.length, 1)
  assert.equal(interrupted[0].targetEntry, entry)
  assert.match(interrupted[0].error, /手动发送了新消息/)

  onUserStarted('定时消息', [], undefined, { id: 'user:scheduled:r1', kind: 'goal' }, 'r1')
  assert.equal(interrupted.length, 2)
  assert.match(interrupted[1].error, /定时任务触发了新消息/)

  onUserStarted('群消息', [], undefined, { id: 'user:group:00000000-0000-0000-0000-000000000001', kind: 'goal' })
  assert.equal(interrupted.length, 2)
})
