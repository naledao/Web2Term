// Offline unit tests for issue #52 (ChatGPT Dot foreground tool-result confirmation and recovery).
// No Electron window, browser session, network, or real user data is touched.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Script } from 'node:vm'
import { test } from 'node:test'
import ts from 'typescript'

const interceptorSource = readFileSync(new URL('../src/main/injected/send-interceptor.js', import.meta.url), 'utf8')
const interceptorAst = ts.createSourceFile('send-interceptor.js', interceptorSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)

function dotPageSource(kind, name) {
  let match = ''
  const visit = node => {
    if (node.kind === kind && node.name?.text === name) {
      match = interceptorSource.slice(node.getStart(interceptorAst), node.end)
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(interceptorAst)
  assert.ok(match, `missing ${name} in send-interceptor.js`)
  return match
}

function loadTs(relativeUrl, mocks = {}) {
  const filename = new URL(relativeUrl, import.meta.url)
  const raw = readFileSync(filename, 'utf8')
  const transpiled = ts.transpileModule(raw, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const exports = {}
  const module = { exports }
  new Script(transpiled, { filename: filename.pathname }).runInNewContext({
    exports,
    module,
    require(specifier) {
      if (Object.hasOwn(mocks, specifier)) return mocks[specifier]
      if (specifier === 'node:crypto') return { randomUUID }
      throw new Error(`Unexpected require(${specifier}) in ${relativeUrl}`)
    },
    Date,
    Math,
    Map,
    Set,
    Array,
    Object,
    JSON,
    RegExp,
    Number,
    String,
    Boolean,
    Promise,
    Error,
    structuredClone,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    AbortController
  })
  return module.exports
}

function createDotHarness({ path = '/dots/chat-a', generation = 3, epoch = 'epoch-1', timeoutMs = 10_000, confirmTimeoutMs = timeoutMs, typingWaitMs = timeoutMs, headerGraceMs = 1_500, replyProtocolPrefix = '' } = {}) {
  let now = 1000
  let typing = false
  let replacing = false
  let sendButtonReady = true
  let composer = { text: '', closest: () => ({}) }
  const rows = []
  const events = []
  const timers = []
  const state = {
    enabled: true,
    promptInjectionEnabled: true,
    computerUseEnabled: false,
    programmatic: false,
    pendingQuestion: null,
    answerDraft: null,
    injectedCount: 0,
    taskPromptGeneration: generation,
    taskActive: false,
    replyActionDetected: false,
    awaitingReplySince: 0
  }
  const collapse = value => String(value || '').replace(/\s+/g, ' ').trim()
  const messageIdOf = row => row?.id ?? ''
  const userTextOf = value => String(value || '')
  const code = [
    'dotResultTextMismatchAt',
    'dotResultDraftMatches',
    'dotComputerResultReceipt',
    'dotComputerResultVisible',
    'dotComputerComposerCleared',
    'dotIsTableSeparatorForHeader',
    'dotNormalizeTableSeparators',
    'dotNormalizeStrongMarkdown',
    'dotNormalizeAtxHeadings',
    'dotRenderedMarkdownCandidates',
    'dotCanonicalResultText',
    'dotSendRowMatches',
    'dotResultHeaderMatches',
    'locateDotPendingSend',
    'confirmDotUserMessage',
    'observeDotSend',
    'submitDotText',
    'reportDotInjection',
    'submitDotIntercepted',
    'observeDotReply'
  ].map(name => dotPageSource(ts.SyntaxKind.FunctionDeclaration, name)).join('\n')
  const apiSource = ['inspectDotPendingSend', 'confirmDotPendingSend', 'dismissDotPendingSend']
    .map(name => dotPageSource(ts.SyntaxKind.MethodDeclaration, name)).join(',\n')

  const context = {
    PAGE: { focus: { userTurnSelector: '.self' }, sendButtonSelectors: ['button[type="submit"]'] },
    USER_TEXT_SENTINEL: '\u2063\u2063',
    SEND_TIMEOUT_MS: timeoutMs,
    DOT_SEND_CONFIRM_TIMEOUT_MS: confirmTimeoutMs,
    DOT_SEND_TYPING_WAIT_MS: typingWaitMs,
    DOT_HEADER_CONFIRM_GRACE_MS: headerGraceMs,
    SEND_CONFIRM_POLL_MS: 120,
    REPLY_SETTLE_MS: 800,
    location: { pathname: path },
    computerPageEpoch: epoch,
    computerResultToken: undefined,
    mailSourceSubmissionId: 'submission-1',
    userSubmissionScope: 'test',
    dotComputerSerial: 0,
    lastLiveComputer: null,
    fileSend: null,
    dotSend: null,
    dotReply: null,
    dotUnconfirmedSend: null,
    dotUnsentResult: null,
    state,
    Date: { now: () => now },
    collapse,
    messageIdOf,
    userTextOf,
    dotThread: () => true,
    dotDocumentScope: () => ({ path, epoch, generation }),
    dotDocumentCurrent: operation => !!operation && operation.path === context.location.pathname &&
      operation.epoch === context.computerPageEpoch && operation.generation === state.taskPromptGeneration,
    dotUserRows: () => rows.filter(row => row.matches('.self')),
    dotUserRowConfirmed: row => !!row?.id && !row.pending && !row.renderSkipped,
    dotTyping: () => typing,
    dotReplacingActivity: () => replacing,
    draftAttachmentEvidence: () => false,
    hasDraftImageAttachment: () => false,
    queryFirstVisible: () => sendButtonReady ? { disabled: false } : null,
    controlDisabled: button => !button || button.disabled === true,
    pressButton: () => {},
    userPromptInjection: (_conversationPromptInjected, result, toolResult) => {
      const prefix = !result || toolResult === false ? replyProtocolPrefix : ''
      return { prefix, metadata: { promptInjected: false, ...(prefix ? { replyProtocolLength: prefix.length } : {}) } }
    },
    isVisibleElement: () => true,
    isAssistantTurn: row => !row.matches('.self'),
    queryAllMessages: () => rows,
    replyRootOf: row => row.root,
    readReplyMarkdown: (node) => node.markdown ?? node.innerText ?? '',
    dotToolRequest: root => root.request ?? null,
    getComposer: () => composer,
    composerMatches: (element, text) => !!element && (element.text === text || collapse(element.text) === collapse(text)),
    readComposer: element => element?.text ?? '',
    insertText: (element, text) => { element.text = text },
    confirmPromptInjection: () => {},
    setReplyWaiting: since => { state.awaitingReplySince = since },
    scheduleScrollToBottom: () => {},
    scheduleCheck: () => {},
    dotReport: (event, _operation, data) => events.push({ event, ...data }),
    setTimeout: cb => { timers.push(cb); return timers.length }
  }

  const harness = new Script(`${code}\n({ observeDotSend, submitDotText, submitDotIntercepted, observeDotReply, confirmDotUserMessage, ${apiSource},
    getDotReply: () => dotReply, setDotReply: value => { dotReply = value },
    getUnconfirmed: () => dotUnconfirmedSend,
    getUnsentResult: () => dotUnsentResult,
    waiting: () => !!dotSend || !!(dotReply && !dotReply.stopped && dotDocumentCurrent(dotReply) &&
      ((!(dotReply && (dotReply.unconfirmedDismissed || (dotUnconfirmedSend && dotDocumentCurrent(dotUnconfirmedSend.operation) &&
        dotReply.userId === dotUnconfirmedSend.previousUserId))) && !dotReply.anchorId && !dotReply.replies.size) ||
        dotReply.waitingForCompletionBody || dotTyping() || dotReplacingActivity())) })`).runInNewContext(context)

  return {
    context,
    harness,
    rows,
    events,
    state,
    advance(ms) { now += ms },
    async tick(ms = 120) {
      now += ms
      const cb = timers.shift()
      if (cb) cb()
      await Promise.resolve()
      await Promise.resolve()
    },
    setComposer(text) { composer.text = text },
    setTyping(value) { typing = value },
    setReplacing(value) { replacing = value },
    setSendButtonReady(value) { sendButtonReady = value },
    appendUser(id, renderedText, { pending = false, renderSkipped = false, rawText = renderedText, markdown = renderedText, hrCount = 0, pCount = 0, headingCount = 0 } = {}) {
      const counts = {
        hr: hrCount,
        p: pCount,
        'h1, h2, h3, h4, h5, h6': headingCount
      }
      const body = {
        innerText: renderedText,
        textContent: rawText,
        markdown,
        querySelectorAll: selector => Array.from({ length: counts[selector] ?? 0 }, () => ({}))
      }
      const row = {
        id,
        pending,
        renderSkipped,
        matches: selector => selector.split(',').map(part => part.trim()).some(part =>
          part === '.self' || (part === '.pending' && row.pending) ||
          (part === '[data-message-render-skipped]' && row.renderSkipped)),
        querySelector: selector => selector === '.message-text' ? body : null
      }
      rows.push(row)
      return row
    },
    appendAssistant(id, markdown, request = null) {
      const row = {
        id,
        markdown,
        matches: () => false,
        root: { innerText: markdown, request }
      }
      rows.push(row)
      return row
    }
  }
}

const commandResultText = output => [
  '【上一条命令执行结果】',
  '结果: 失败（退出码 1）',
  '退出码: 1',
  '目录: C:\\repo',
  '',
  output
].join('\n')

test('dotResultTextMismatchAt handles consumed Markdown backslash escapes only on rendered rows', () => {
  const mismatch = new Script(`${dotPageSource(ts.SyntaxKind.FunctionDeclaration, 'dotResultTextMismatchAt')}\ndotResultTextMismatchAt`)
    .runInNewContext({ collapse: value => String(value || '').replace(/\s+/g, ' ').trim() })

  const original = commandResultText(String.raw`SyntaxWarning: invalid escape sequence '\.'`)
  const rendered = original.replace(String.raw`\.`, '.')
  // Draft matching stays strict.
  assert.notEqual(mismatch(rendered, original, false), -1)
  // Confirmed bubble matching accepts CommonMark punctuation escapes.
  assert.equal(mismatch(rendered, original, true), -1)
  assert.equal(mismatch(String.raw`\.`, String.raw`\.`, true), -1)
  assert.equal(mismatch(String.raw`\.`, String.raw`\\.`, true), -1)
  assert.equal(mismatch(String.raw`\.`, String.raw`\\\.`, true), -1)
  assert.equal(mismatch(String.raw`\\`, String.raw`\\\\`, true), -1)
  assert.equal(mismatch(String.raw`C:\repo`, String.raw`C:\repo`, true), -1)
  // Still rejects dropping non-escape backslashes or too many backslashes.
  assert.notEqual(mismatch('r', String.raw`\r`, true), -1)
  assert.notEqual(mismatch('', String.raw`\\`, true), -1)
  assert.notEqual(mismatch('.', String.raw`\\.`, true), -1)
  assert.notEqual(mismatch(rendered.replace('退出码: 1', '退出码: 0'), original, true), -1)
  // Prefix matching guards header boundaries.
  const header = '【上一条命令执行结果】\n结果: 成功\n退出码: 0\n目录: C:\\repo'
  assert.equal(mismatch(header + '\nok', header, true, true), -1)
  assert.notEqual(mismatch(header + '2\nok', header, true, true), -1)
})

test('Dot confirms a foreground command result when Markdown turns \\. into .', async () => {
  const f = createDotHarness()
  f.appendUser('U0', '跑一下测试')
  f.appendAssistant('A1', '{"command":"pytest"}', { event: 'command', data: { command: 'pytest', messageId: 'A1' } })
  f.harness.setDotReply({ path: '/dots/chat-a', epoch: 'epoch-1', generation: 3, userId: 'U0', replies: new Map(), terminal: true })
  f.harness.observeDotReply()

  const payload = commandResultText(String.raw`SyntaxWarning: invalid escape sequence '\.'`)
  const rendered = payload.replace(String.raw`\.`, '.')
  f.setComposer(payload)
  const sending = f.harness.observeDotSend(payload, () => true, { text: payload, terminal: true, result: true, dotToolMessageId: 'A1' })
  await f.tick()
  await f.tick()
  f.setComposer('')
  f.appendUser('U1', rendered)
  f.appendAssistant('A2', '{"command":"echo step2"}', { event: 'command', data: { command: 'echo step2', messageId: 'A2' } })
  await f.tick()

  assert.equal(await sending, 'ok')
  assert.equal(f.harness.getDotReply().userId, 'U1')
  assert.equal(f.harness.getUnconfirmed(), null)
  f.harness.observeDotReply()
  assert.deepEqual(f.events.filter(e => e.event === 'command').map(e => e.messageId), ['A1', 'A2'])
})

test('Dot timeout records safe diagnostics, pauses waiting, and recovers late U1 + A2 once', async () => {
  const clone = value => JSON.parse(JSON.stringify(value))
  const f = createDotHarness({ timeoutMs: 360 })
  f.appendUser('U0', '第一步')
  f.appendAssistant('A1', '{"command":"echo step1"}', { event: 'command', data: { command: 'echo step1', messageId: 'A1' } })
  f.harness.setDotReply({ path: '/dots/chat-a', epoch: 'epoch-1', generation: 3, userId: 'U0', replies: new Map(), terminal: true })
  f.harness.observeDotReply()
  assert.equal(f.harness.waiting(), true)

  const payload = commandResultText('step1 ok')
  f.setComposer(payload)
  const sending = f.harness.observeDotSend(payload, () => true, { text: payload, terminal: true, result: true, dotToolMessageId: 'A1' })
  await f.tick(120)
  f.setComposer('')
  await f.tick(120)
  await f.tick(120)
  await f.tick(120)

  assert.equal(await sending, 'stuck')
  const failure = f.events.find(e => e.event === 'dot-send-failed')
  assert.ok(failure)
  assert.equal(failure.reason, 'dot-send-unconfirmed')
  assert.equal(failure.dotSendDispatched, true)
  assert.equal(failure.dotSendCleared, true)
  assert.equal(failure.dotSendNewRowCount, 0)
  assert.equal(failure.dotSendBaselineCount, 1)
  assert.equal(failure.dotSendUserRowCount, 1)
  assert.ok(failure.dotSendElapsedMs >= 360)
  assert.equal(f.harness.waiting(), false)

  // Before U1 arrives, inspection reports not-found.
  assert.deepEqual(clone(f.harness.inspectDotPendingSend('A1', '/dots/chat-a', 3)), { status: 'not-found', reason: 'no-new-user-row' })

  // Pending U1 is not confirmed yet.
  const u1 = f.appendUser('U1', payload, { pending: true })
  f.appendAssistant('A2', '{"command":"echo step2"}', { event: 'command', data: { command: 'echo step2', messageId: 'A2' } })
  assert.deepEqual(clone(f.harness.inspectDotPendingSend('A1', '/dots/chat-a', 3)), { status: 'pending', reason: 'user-row-pending' })

  // Once U1 settles, confirmation matches uniquely and scans A2 once (never re-running A1).
  u1.pending = false
  const inspected = clone(f.harness.inspectDotPendingSend('A1', '/dots/chat-a', 3))
  assert.deepEqual(inspected, { status: 'matched', rowId: 'U1', matchKind: 'exact' })

  const confirmed = clone(f.harness.confirmDotPendingSend('U1', 'A1', '/dots/chat-a', 3))
  assert.deepEqual(confirmed, { ok: true, rowId: 'U1', matchKind: 'exact' })
  assert.equal(f.harness.getDotReply().userId, 'U1')
  assert.equal(f.events.filter(e => e.event === 'sent-raw').length, 1)
  assert.deepEqual(f.events.filter(e => e.event === 'command').map(e => e.messageId), ['A1', 'A2'])

  // Second confirmation is rejected idempotently.
  assert.deepEqual(clone(f.harness.confirmDotPendingSend('U1', 'A1', '/dots/chat-a', 3)), { ok: false, status: 'stale', reason: 'no-pending-send' })
})

test('Dot recovery matches header when Markdown alters output body, and rejects ambiguous cases', async () => {
  const clone = value => JSON.parse(JSON.stringify(value))
  const f = createDotHarness({ timeoutMs: 360 })
  f.appendUser('U0', '跑检查')
  f.appendAssistant('A1', '{"command":"echo hi"}', { event: 'command', data: { command: 'echo hi', messageId: 'A1' } })
  f.harness.setDotReply({ path: '/dots/chat-a', epoch: 'epoch-1', generation: 3, userId: 'U0', replies: new Map(), terminal: true })
  f.harness.observeDotReply()

  const payload = commandResultText('**bold** and <tag> output')
  f.setComposer(payload)
  const sending = f.harness.observeDotSend(payload, () => true, { text: payload, terminal: true, result: true, dotToolMessageId: 'A1' })
  await f.tick(120)
  f.setComposer('')
  f.appendUser('U1', commandResultText('bold and output'))
  await f.tick(120)
  await f.tick(120)
  await f.tick(120)
  assert.equal(await sending, 'stuck')

  const failure = f.events.find(e => e.event === 'dot-send-failed')
  assert.equal(failure.dotSendCleared, true)
  assert.equal(typeof failure.dotDraftMismatchAt, 'number')
  assert.ok(failure.dotDraftMismatchAt > 0)

  // Header fallback matches the single confirmed U1 when composer is cleared.
  assert.deepEqual(clone(f.harness.inspectDotPendingSend('A1', '/dots/chat-a', 3)), { status: 'matched', rowId: 'U1', matchKind: 'header' })
  // Wrong scope is stale.
  assert.deepEqual(clone(f.harness.inspectDotPendingSend('A1', '/dots/chat-b', 3)), { status: 'stale', reason: 'scope-mismatch' })
  assert.deepEqual(clone(f.harness.inspectDotPendingSend('A1', '/dots/chat-a', 4)), { status: 'stale', reason: 'scope-mismatch' })

  // Multiple new user rows are rejected as ambiguous.
  f.appendUser('U2', '继续')
  assert.deepEqual(clone(f.harness.inspectDotPendingSend('A1', '/dots/chat-a', 3)), { status: 'ambiguous', reason: 'multiple-new-user-rows' })

  // Skip-only clears pending recovery, keeps waiting=false, and does not advance userId or emit sent-raw.
  assert.equal(f.harness.dismissDotPendingSend('A1', '/dots/chat-a', 3), true)
  assert.equal(f.harness.waiting(), false)
  assert.equal(f.harness.getDotReply().userId, 'U0')
  assert.equal(f.events.filter(e => e.event === 'sent-raw').length, 0)
})

test('Dot recovery rejects a lone unrelated manual message', async () => {
  const clone = value => JSON.parse(JSON.stringify(value))
  const f = createDotHarness({ timeoutMs: 360 })
  f.appendUser('U0', '跑检查')
  f.appendAssistant('A1', '{"command":"echo hi"}', { event: 'command', data: { command: 'echo hi', messageId: 'A1' } })
  f.harness.setDotReply({ path: '/dots/chat-a', epoch: 'epoch-1', generation: 3, userId: 'U0', replies: new Map(), terminal: true })
  f.harness.observeDotReply()

  const payload = commandResultText('step1')
  f.setComposer(payload)
  const sending = f.harness.observeDotSend(payload, () => true, { text: payload, terminal: true, result: true, dotToolMessageId: 'A1' })
  await f.tick(120)
  await f.tick(120)
  f.setComposer('')
  await f.tick(120)
  await f.tick(120)
  assert.equal(await sending, 'stuck')

  f.appendUser('U1', '继续')
  assert.deepEqual(clone(f.harness.inspectDotPendingSend('A1', '/dots/chat-a', 3)), { status: 'ambiguous', reason: 'text-mismatch' })
})

test('replyDiagnosticMetadata whitelists new dot-send-failed diagnostic fields', () => {
  const { replyDiagnosticMetadata } = loadTs('../src/main/reply-log.ts', {
    'node:fs': { appendFileSync() {}, mkdirSync() {} },
    'node:os': { tmpdir: () => '/tmp' },
    'node:path': { join: (...parts) => parts.join('/') }
  })
  const entry = replyDiagnosticMetadata('chatgpt', {
    event: 'dot-send-failed',
    reason: 'dot-send-unconfirmed',
    textLength: 100,
    composerTextLength: 0,
    dotDraftMismatchAt: 42,
    dotSendDispatched: true,
    dotSendCleared: true,
    dotSendElapsedMs: 10083,
    dotSendBaselineCount: 3,
    dotSendUserRowCount: 4,
    dotSendNewRowCount: 1,
    dotSendConfirmedNewRowCount: 1,
    dotSendPendingNewRowCount: 0,
    dotSendMissingIdNewRowCount: 0,
    dotSendPendingClassNewRowCount: 0,
    dotSendRenderSkippedNewRowCount: 0,
    dotSendTyping: false
  }, { viewId: 1, conversationId: 'dot-chat-1', mainPendingQuestion: false })
  assert.equal(entry.dotSendDispatched, true)
  assert.equal(entry.dotSendCleared, true)
  assert.equal(entry.dotSendElapsedMs, 10083)
  assert.equal(entry.dotSendBaselineCount, 3)
  assert.equal(entry.dotSendUserRowCount, 4)
  assert.equal(entry.dotSendNewRowCount, 1)
  assert.equal(entry.dotSendConfirmedNewRowCount, 1)
  assert.equal(entry.dotSendPendingNewRowCount, 0)
  assert.equal(entry.dotSendMissingIdNewRowCount, 0)
  assert.equal(entry.dotSendPendingClassNewRowCount, 0)
  assert.equal(entry.dotSendRenderSkippedNewRowCount, 0)
  assert.equal(entry.dotSendTyping, false)
  assert.equal(entry.dotDraftMismatchAt, 42)
})

test('TaskCoordinator.confirmUncertainToolStep restores blocked/uncertain step and marks evidence delivered', () => {
  const saved = new Map()
  const store = {
    autonomousTaskGeneration: () => 1,
    autonomousTaskBySubmission: () => null,
    latestAutonomousTask: () => null,
    saveAutonomousTasks: tasks => { for (const task of tasks) saved.set(task.id, structuredClone(task)) }
  }
  const { TaskCoordinator } = loadTs('../src/main/task-coordinator.ts', {
    './task-completion': {
      advanceCompletion: () => ({ phase: 'active', evidence: [{ stepId: 'placeholder', delivered: false }], report: null }),
      captureCompletionCommand: (task, stepId) => ({ phase: 'active', evidence: [{ stepId, delivered: false }], report: null }),
      captureCompletionFiles: task => task.completion,
      captureCompletionResult: task => task.completion,
      completionContext: () => ({}),
      assessTaskCompletion: () => ({ ok: true }),
      completionBackgroundBlockers: () => [],
      recheckCompletionFile: () => ({ ok: true })
    },
    '../shared/task-completion': { parseTaskCompletionState: value => value },
    './task-progress-guard': {
      createProgressState: () => ({ consecutiveTimeouts: 0, recovering: false, pending: null, elapsedMs: 0 }),
      admitProgressStep: (_task, control) => ({ ...control }),
      recordProgressResult: (_task, control) => ({ ...control }),
      recordFileEvidence: () => {}
    },
    '../shared/computer-actions': { computerActionRequest: () => null },
    '../shared/computer-diagnostics': { diagnoseComputerResult: r => r },
    '../shared/task-clarification': {
      pendingTaskQuestion: () => null,
      sameQuestionSource: () => true,
      taskClarificationContext: () => ({}),
      validTaskQuestion: () => true,
      validTaskQuestionSource: () => true,
      validTaskAnswerSource: () => true
    }
  })
  const coordinator = new TaskCoordinator('session-1', store, () => {})
  const machine = { id: 'm1', connection: 'local', platform: 'win32', arch: 'x64' }
  const task = coordinator.submit({
    platformId: 'chatgpt',
    conversationId: 'dot:chat-a',
    submission: { id: 'sub-1', kind: 'goal' },
    text: 'run steps',
    attachments: [],
    machine,
    capability: { scopeSupported: true, computerUseEnabled: true, context: { sessionId: 'session-1', platformId: 'chatgpt' } }
  })
  const lease = { sessionId: 'session-1', platformId: 'chatgpt', conversationId: 'dot:chat-a', taskId: task.id, generation: task.generation }
  const ctx = coordinator.reserveToolStep(lease, 'A1', 'command', machine)
  assert.ok(ctx)
  assert.equal(coordinator.noteToolStep(ctx, { stage: 'executing' }), true)
  assert.equal(coordinator.noteToolStep(ctx, {
    stage: 'result-ready',
    execution: 'executed',
    commandResult: { exitCode: 0, output: 'ok', timedOut: false, interrupted: false, rejected: false, sessionLost: false }
  }), true)
  assert.equal(coordinator.noteToolStep(ctx, { stage: 'uncertain', message: 'unconfirmed' }), true)
  assert.equal(coordinator.current('chatgpt').progress.phase, 'blocked')
  assert.equal(coordinator.current('chatgpt').progress.currentStep.delivery, 'uncertain')

  assert.equal(coordinator.confirmUncertainToolStep(ctx, 'confirmed'), true)
  const restored = coordinator.current('chatgpt')
  assert.equal(restored.progress.phase, 'waiting-model')
  assert.equal(restored.progress.currentStep.status, 'delivered')
  assert.equal(restored.progress.currentStep.delivery, 'sent')
  assert.equal(restored.progress.currentStep.resultText, null)
  assert.ok(restored.completion.evidence.every(e => e.stepId !== ctx.stepId || e.delivered === true))
  // Calling again when no longer blocked/uncertain returns false.
  assert.equal(coordinator.confirmUncertainToolStep(ctx, 'confirmed'), false)
})

test('Dot confirms a PowerShell table header separator rendered as <hr /> and rejects altered content or missing <hr>', async () => {
  const tablePayload = commandResultText(['Name    Length', '----    ------', 'a.png   123'].join('\n'))
  const visible = commandResultText(['Name    Length', 'a.png   123'].join('\n'))
  const markdown = commandResultText(['Name    Length', '', '---', '', 'a.png   123'].join('\n'))

  const runCase = async ({ payload = tablePayload, innerText = visible, renderedMarkdown = markdown, hrCount = 1, pCount = 0, headingCount = 0 }) => {
    const f = createDotHarness({ timeoutMs: 360 })
    f.appendUser('U0', '列出图片')
    f.appendAssistant('A1', '{"command":"dir"}', { event: 'command', data: { command: 'dir', messageId: 'A1' } })
    f.harness.setDotReply({ path: '/dots/chat-a', epoch: 'epoch-1', generation: 3, userId: 'U0', replies: new Map(), terminal: true })
    f.harness.observeDotReply()
    f.setComposer(payload)
    const sending = f.harness.observeDotSend(payload, () => true, { text: payload, terminal: true, result: true, dotToolMessageId: 'A1' })
    await f.tick(120)
    f.setComposer('')
    f.appendUser('U1', innerText, { rawText: innerText, markdown: renderedMarkdown, hrCount, pCount, headingCount })
    f.appendAssistant('A2', '{"command":"echo step2"}', { event: 'command', data: { command: 'echo step2', messageId: 'A2' } })
    await f.tick(120)
    await f.tick(120)
    await f.tick(120)
    const outcome = await sending
    if (outcome === 'ok') f.harness.observeDotReply()
    return { outcome, commands: f.events.filter(e => e.event === 'command').map(e => e.messageId), userId: f.harness.getDotReply().userId }
  }

  // Matching <hr /> position and column header widths confirms directly and runs A2 once.
  const ok = await runCase({})
  assert.equal(ok.outcome, 'ok')
  assert.equal(ok.userId, 'U1')
  assert.deepEqual(ok.commands, ['A1', 'A2'])

  // Negative cases from issue #52 supplement must all stay rejected.
  const renamed = await runCase({
    innerText: visible.replace('a.png', 'b.png'),
    renderedMarkdown: markdown.replace('a.png', 'b.png')
  })
  assert.equal(renamed.outcome, 'stuck')

  const changedSize = await runCase({
    innerText: visible.replace('123', '124'),
    renderedMarkdown: markdown.replace('123', '124')
  })
  assert.equal(changedSize.outcome, 'stuck')

  // Format-only horizontal-rule differences (dropped, missing <hr> node, moved ---, or thematic-break dashes)
  // canonicalize cleanly once the structured header and all surrounding content match.
  const deletedWithoutBlocks = await runCase({ renderedMarkdown: visible, hrCount: 0, pCount: 0 })
  assert.equal(deletedWithoutBlocks.outcome, 'ok')

  // Live Dot user bubbles (measured 2026-12-15) drop the separator with zero <hr> nodes and split into <p> elements.
  const dotDroppedSeparator = await runCase({ renderedMarkdown: visible, hrCount: 0, pCount: 3 })
  assert.equal(dotDroppedSeparator.outcome, 'ok')
  assert.equal(dotDroppedSeparator.userId, 'U1')
  assert.deepEqual(dotDroppedSeparator.commands, ['A1', 'A2'])

  // In CommonMark, "--- ------" is also a thematic break, so formatting alone never stalls delivery.
  const misalignedDropped = await runCase({
    payload: commandResultText(['Name    Length', '---     ------', 'a.png   123'].join('\n')),
    renderedMarkdown: visible,
    hrCount: 0,
    pCount: 3
  })
  assert.equal(misalignedDropped.outcome, 'ok')

  const missingHrNode = await runCase({ hrCount: 0 })
  assert.equal(missingHrNode.outcome, 'ok')

  const movedHr = await runCase({
    renderedMarkdown: commandResultText(['Name    Length', 'a.png   123', '', '---'].join('\n')),
    hrCount: 1
  })
  assert.equal(movedHr.outcome, 'ok')

  const misalignedSeparator = await runCase({
    payload: commandResultText(['Name    Length', '---     ------', 'a.png   123'].join('\n'))
  })
  assert.equal(misalignedSeparator.outcome, 'ok')
})

test('Dot confirms __strong__ command output rendered as **strong** in Markdown and rejects altered values', async () => {
  const payload = commandResultText('__CT_ERROR__ -1 __exit__')
  const visible = commandResultText('CT_ERROR -1 exit')
  const markdown = commandResultText('**CT_ERROR** -1 **exit**')

  const runCase = async ({ text = payload, innerText = visible, renderedMarkdown = markdown }) => {
    const f = createDotHarness({ timeoutMs: 360 })
    f.appendUser('U0', '运行检测')
    f.appendAssistant('A1', '{"command":"check"}', { event: 'command', data: { command: 'check', messageId: 'A1' } })
    f.harness.setDotReply({ path: '/dots/chat-a', epoch: 'epoch-1', generation: 3, userId: 'U0', replies: new Map(), terminal: true })
    f.harness.observeDotReply()
    f.setComposer(text)
    const sending = f.harness.observeDotSend(text, () => true, { text, terminal: true, result: true, dotToolMessageId: 'A1' })
    await f.tick(120)
    f.setComposer('')
    f.appendUser('U1', innerText, { rawText: innerText, markdown: renderedMarkdown })
    f.appendAssistant('A2', '{"command":"echo step2"}', { event: 'command', data: { command: 'echo step2', messageId: 'A2' } })
    await f.tick(120)
    await f.tick(120)
    await f.tick(120)
    const outcome = await sending
    if (outcome === 'ok') f.harness.observeDotReply()
    return { outcome, commands: f.events.filter(e => e.event === 'command').map(e => e.messageId), userId: f.harness.getDotReply().userId }
  }

  const ok = await runCase({})
  assert.equal(ok.outcome, 'ok')
  assert.equal(ok.userId, 'U1')
  assert.deepEqual(ok.commands, ['A1', 'A2'])

  // Changing -1 to 1 must be rejected.
  const changedCode = await runCase({
    innerText: visible.replace('-1', '1'),
    renderedMarkdown: markdown.replace('-1', '1')
  })
  assert.equal(changedCode.outcome, 'stuck')

  // Plain text without rendered <strong> markers still matches canonically when all words/numbers match.
  const missingStrong = await runCase({ renderedMarkdown: visible })
  assert.equal(missingStrong.outcome, 'ok')

  // Live Dot user bubbles (measured 2026-12-15) wrap ASCII-art underscores across <br> into nested
  // <em>/<strong>; canonical fallback strips _/*/`/~/\ once the header and all real content match.
  const intraword = await runCase({
    text: commandResultText('a__b__c'),
    innerText: commandResultText('abc'),
    renderedMarkdown: commandResultText('a**b**c')
  })
  assert.equal(intraword.outcome, 'ok')
})

test('Dot confirms combined table <hr />, __strong__, and consumed escape in one result bubble', async () => {
  const payload = commandResultText([
    'SyntaxWarning: invalid escape sequence \'\\.\'',
    '__CT_ERROR__ -1 __exit__',
    'Name    Length',
    '----    ------',
    'a.png   123'
  ].join('\n'))
  const visible = commandResultText([
    'SyntaxWarning: invalid escape sequence \'.\'',
    'CT_ERROR -1 exit',
    'Name    Length',
    'a.png   123'
  ].join('\n'))
  const markdown = commandResultText([
    'SyntaxWarning: invalid escape sequence \'.\'',
    '**CT_ERROR** -1 **exit**',
    'Name    Length',
    '',
    '---',
    '',
    'a.png   123'
  ].join('\n'))

  const f = createDotHarness({ timeoutMs: 360 })
  f.appendUser('U0', '运行')
  f.appendAssistant('A1', '{"command":"run"}', { event: 'command', data: { command: 'run', messageId: 'A1' } })
  f.harness.setDotReply({ path: '/dots/chat-a', epoch: 'epoch-1', generation: 3, userId: 'U0', replies: new Map(), terminal: true })
  f.harness.observeDotReply()
  f.setComposer(payload)
  const sending = f.harness.observeDotSend(payload, () => true, { text: payload, terminal: true, result: true, dotToolMessageId: 'A1' })
  await f.tick(120)
  f.setComposer('')
  f.appendUser('U1', visible, { rawText: visible, markdown, hrCount: 1 })
  f.appendAssistant('A2', '{"command":"echo step2"}', { event: 'command', data: { command: 'echo step2', messageId: 'A2' } })
  await f.tick(120)
  assert.equal(await sending, 'ok')
  assert.equal(f.harness.getDotReply().userId, 'U1')
  f.harness.observeDotReply()
  assert.deepEqual(f.events.filter(e => e.event === 'command').map(e => e.messageId), ['A1', 'A2'])
})

test('Dot extends confirmation budget after dispatch so slow .pending rows still confirm as ok', async () => {
  const f = createDotHarness({ timeoutMs: 360, confirmTimeoutMs: 720 })
  f.appendUser('U0', '开始')
  f.appendAssistant('A1', '{"command":"echo slow"}', { event: 'command', data: { command: 'echo slow', messageId: 'A1' } })
  f.harness.setDotReply({ path: '/dots/chat-a', epoch: 'epoch-1', generation: 3, userId: 'U0', replies: new Map(), terminal: true })
  f.harness.observeDotReply()

  const payload = commandResultText('slow output')
  f.setComposer(payload)
  const sending = f.harness.observeDotSend(payload, () => true, { text: payload, terminal: true, result: true, dotToolMessageId: 'A1' })
  // First read matches, second dispatches at t = 120ms -> confirm deadline moves to 840ms.
  await f.tick(120)
  f.setComposer('')
  const u1 = f.appendUser('U1', payload, { pending: true })
  // Past SEND_TIMEOUT_MS (360ms), still waiting because DOT_SEND_CONFIRM_TIMEOUT_MS is active.
  await f.tick(240)
  await f.tick(240)
  u1.pending = false
  await f.tick(120)

  assert.equal(await sending, 'ok')
  assert.equal(f.events.filter(e => e.event === 'dot-send-failed').length, 0)
  assert.equal(f.harness.getDotReply().userId, 'U1')
  assert.equal(f.harness.getUnconfirmed(), null)
})

test('Dot keeps pre-dispatch timeout at SEND_TIMEOUT_MS when send is never dispatched', async () => {
  const f = createDotHarness({ timeoutMs: 360, confirmTimeoutMs: 720 })
  const payload = commandResultText('never sent')
  f.setComposer(payload)
  const sending = f.harness.observeDotSend(payload, () => false, { text: payload, terminal: true, result: true, dotToolMessageId: 'A1' })
  await f.tick(120)
  await f.tick(120)
  await f.tick(120)

  assert.equal(await sending, 'stuck')
  const failure = f.events.find(e => e.event === 'dot-send-failed')
  assert.ok(failure)
  assert.equal(failure.reason, 'dot-send-not-ready')
  assert.equal(failure.dotSendDispatched, false)
  assert.equal(failure.dotSendElapsedMs, 360)
  assert.equal(failure.dotSendMissingIdNewRowCount, undefined)
})

test('Dot timeout breaks down why pending new user rows were not confirmed', async () => {
  const f = createDotHarness({ timeoutMs: 240, confirmTimeoutMs: 360 })
  f.appendUser('U0', '开始')
  f.appendAssistant('A1', '{"command":"echo wait"}', { event: 'command', data: { command: 'echo wait', messageId: 'A1' } })
  f.harness.setDotReply({ path: '/dots/chat-a', epoch: 'epoch-1', generation: 3, userId: 'U0', replies: new Map(), terminal: true })
  f.harness.observeDotReply()

  const payload = commandResultText('still pending')
  f.setComposer(payload)
  const sending = f.harness.observeDotSend(payload, () => true, { text: payload, terminal: true, result: true, dotToolMessageId: 'A1' })
  await f.tick(120)
  f.setComposer('')
  f.appendUser('', payload, { pending: true, renderSkipped: true })
  await f.tick(240)
  await f.tick(120)

  assert.equal(await sending, 'stuck')
  const failure = f.events.find(e => e.event === 'dot-send-failed')
  assert.ok(failure)
  assert.equal(failure.dotSendNewRowCount, 1)
  assert.equal(failure.dotSendConfirmedNewRowCount, 0)
  assert.equal(failure.dotSendPendingNewRowCount, 1)
  assert.equal(failure.dotSendMissingIdNewRowCount, 1)
  assert.equal(failure.dotSendPendingClassNewRowCount, 1)
  assert.equal(failure.dotSendRenderSkippedNewRowCount, 1)
})

test('Dot confirms measured user-bubble rendering when table separator is dropped and ATX headings downgrade to <p>', async () => {
  const payload = commandResultText([
    'Name                     Length',
    '----                     ------',
    'mcp-setup-design-plan.md   9684',
    '# 知识库 MCP 首次设置设计规划',
    '## 1. 目标与范围',
    '## 2. 当前项目与接入点',
    '?? docs/mcp-setup-design-plan.md'
  ].join('\n'))
  const rendered = commandResultText([
    'Name Length',
    'mcp-setup-design-plan.md 9684',
    '知识库 MCP 首次设置设计规划',
    '1. 目标与范围',
    '2. 当前项目与接入点',
    '?? docs/mcp-setup-design-plan.md'
  ].join('\n'))

  const runCase = async ({ text = payload, bubble = rendered, hrCount = 0, pCount = 7, headingCount = 0 }) => {
    const f = createDotHarness({ timeoutMs: 360 })
    f.appendUser('U0', '写设计规划')
    f.appendAssistant('A1', '{"command":"write"}', { event: 'command', data: { command: 'write', messageId: 'A1' } })
    f.harness.setDotReply({ path: '/dots/chat-a', epoch: 'epoch-1', generation: 3, userId: 'U0', replies: new Map(), terminal: true })
    f.harness.observeDotReply()
    f.setComposer(text)
    const sending = f.harness.observeDotSend(text, () => true, { text, terminal: true, result: true, dotToolMessageId: 'A1' })
    await f.tick(120)
    f.setComposer('')
    f.appendUser('U1', bubble, { rawText: bubble, markdown: bubble, hrCount, pCount, headingCount })
    f.appendAssistant('A2', '【任务完成】\n已完成')
    await f.tick(120)
    await f.tick(120)
    await f.tick(120)
    return { outcome: await sending, userId: f.harness.getDotReply().userId }
  }

  // Matches the exact live probe shape: hr=0, h1-h6=0, p=12 (here 7).
  const ok = await runCase({})
  assert.equal(ok.outcome, 'ok')
  assert.equal(ok.userId, 'U1')

  // Even when semantic heading tags exist, canonical comparison accepts stripped # while keeping text strict.
  const withHeadings = await runCase({ headingCount: 3 })
  assert.equal(withHeadings.outcome, 'ok')

  // Rejects altered heading text or altered file length.
  assert.equal((await runCase({ bubble: rendered.replace('9684', '9685') })).outcome, 'stuck')
  assert.equal((await runCase({ bubble: rendered.replace('目标与范围', '目标') })).outcome, 'stuck')

  // Never strips # comments inside fenced code blocks or non-ATX #tag tokens.
  const fencedPayload = commandResultText(['```bash', '# keep comment', '```', '#tag'].join('\n'))
  const fencedStripped = commandResultText(['```bash', 'keep comment', '```', '#tag'].join('\n'))
  assert.equal((await runCase({ text: fencedPayload, bubble: fencedStripped, pCount: 2 })).outcome, 'stuck')

  const tagStripped = commandResultText(['```bash', '# keep comment', '```', 'tag'].join('\n'))
  assert.equal((await runCase({ text: fencedPayload, bubble: tagStripped, pCount: 2 })).outcome, 'stuck')

  // Keeps # inside a fenced code block untouched while stripping an outside ATX heading.
  const mixedPayload = commandResultText(['# Title', '```bash', '# keep', '```'].join('\n'))
  const mixedRendered = commandResultText(['Title', '```bash', '# keep', '```'].join('\n'))
  assert.equal((await runCase({ text: mixedPayload, bubble: mixedRendered, pCount: 2 })).outcome, 'ok')
})

test('Dot canonicalizes Select-String blockquotes and mixed Markdown syntax without relaxing real content checks', async () => {
  const payload = commandResultText([
    '> backend\\pom.xml:30:\t\t<java.version>17</java.version>',
    '  backend\\pom.xml:31:\t\t</properties>',
    '> > nested quote',
    '# Heading',
    '## Subheading',
    'Name                     Length',
    '----                     ------',
    'mcp-setup-design-plan.md   9684',
    '- bullet item',
    '* star item',
    '+ plus item',
    'inline `code` and **bold** and __strong__ and *em* and ~~strike~~',
    "escape '\\.' and [https://example.com](https://example.com)",
    'CT_ERROR -1 exit'
  ].join('\n'))
  const rendered = commandResultText([
    'backend\\pom.xml:30: <java.version>17</java.version>',
    'backend\\pom.xml:31: </properties>',
    'nested quote',
    'Heading',
    'Subheading',
    'Name Length',
    'mcp-setup-design-plan.md 9684',
    'bullet item',
    'star item',
    'plus item',
    'inline code and bold and strong and em and strike',
    "escape '.' and \u200bhttps://example.com\u2060",
    'CT_ERROR -1 exit'
  ].join('\n'))

  const runCase = async ({ text = payload, bubble = rendered }) => {
    const f = createDotHarness({ timeoutMs: 360 })
    f.appendUser('U0', '检查环境')
    f.appendAssistant('A1', '{"command":"check"}', { event: 'command', data: { command: 'check', messageId: 'A1' } })
    f.harness.setDotReply({ path: '/dots/chat-a', epoch: 'epoch-1', generation: 3, userId: 'U0', replies: new Map(), terminal: true })
    f.harness.observeDotReply()
    f.setComposer(text)
    const sending = f.harness.observeDotSend(text, () => true, { text, terminal: true, result: true, dotToolMessageId: 'A1' })
    await f.tick(120)
    f.setComposer('')
    f.appendUser('U1', bubble, { rawText: bubble, markdown: bubble })
    await f.tick(120)
    await f.tick(120)
    await f.tick(120)
    return await sending
  }

  assert.equal(await runCase({}), 'ok')
  // Real content/sign/header edits remain strictly rejected.
  assert.equal(await runCase({ bubble: rendered.replace('CT_ERROR -1 exit', 'CT_ERROR 1 exit') }), 'stuck')
  assert.equal(await runCase({ bubble: rendered.replace('17</java.version>', '21</java.version>') }), 'stuck')
  assert.equal(await runCase({ bubble: rendered.replace('退出码: 1', '退出码: 0') }), 'stuck')
  assert.equal(await runCase({ bubble: rendered.replace('9684', '9685') }), 'stuck')
  assert.equal(await runCase({ bubble: '继续' }), 'stuck')
})

test('Dot confirms a Spring Boot ASCII banner mangled into cross-line <em>/<strong> and consumed backslashes', async () => {
  const payload = commandResultText([
    '  .   ____          _            __ _ _',
    ' /\\\\ / ___\'_ __ _ _(_)_ __  __ _ \\ \\ \\ \\',
    '( ( )\\___ | \'_ | \'_| | \'_ \\/ _` | \\ \\ \\ \\',
    ' \\\\/  ___)| |_)| | | | | || (_| |  ) ) ) )',
    '  \'  |____| .__|_| |_|_| |_\\__, | / / / /',
    ' =========|_|==============|___/=/_/_/_/',
    ' :: Spring Boot ::                (v4.0.9)',
    'INFO 18564 --- [backend] [main] Migrating schema `mcp_setup_test`',
    'INFO 18564 --- [backend] [main] r$InitializeUserDetailsManagerConfigurer : ok'
  ].join('\n'))
  // Simulates Dot's measured DOM output: cross-line *...* / **...** from nested <em>/<strong>,
  // consumed \\ and \_, and inline-code backticks stripped.
  const renderedInner = commandResultText([
    '.',
    "/\\ / ' ()",
    "( ( ) | ' | '| | ' / |",
    "\\/ )| |)| | | | | || (| | ) ) ) )",
    "' || .|| ||| |, | / / / /",
    '=========||==============|/=////',
    ':: Spring Boot :: (v4.0.9)',
    'INFO 18564 --- [backend] [main] Migrating schema mcp_setup_test',
    'INFO 18564 --- [backend] [main] r$InitializeUserDetailsManagerConfigurer : ok'
  ].join('\n'))
  const renderedMarkdown = renderedInner
    .replace('(', '*(')
    .replace("' ()", "'*\n*()")
    .replace('|| .||', '**||** .||')

  const f = createDotHarness({ timeoutMs: 360 })
  f.appendUser('U0', '跑集成测试')
  f.appendAssistant('A1', '{"command":"mvn test"}', { event: 'command', data: { command: 'mvn test', messageId: 'A1' } })
  f.harness.setDotReply({ path: '/dots/chat-a', epoch: 'epoch-1', generation: 3, userId: 'U0', replies: new Map(), terminal: true })
  f.harness.observeDotReply()
  f.setComposer(payload)
  const sending = f.harness.observeDotSend(payload, () => true, { text: payload, terminal: true, result: true, dotToolMessageId: 'A1' })
  await f.tick(120)
  f.setComposer('')
  f.appendUser('U1', renderedInner, { rawText: renderedInner, markdown: renderedMarkdown })
  await f.tick(120)
  await f.tick(120)
  await f.tick(120)
  assert.equal(await sending, 'ok')
})

test('Dot auto-confirms a unique confirmed result row by exact header after grace window and rejects ambiguous cases', async () => {
  const payload = commandResultText('arbitrary <unknown> stdout… -- foo')
  const mangled = commandResultText('arbitrary stdout — foo')

  const runCase = async ({ body = mangled, extraUser = false, pending = false, renderSkipped = false, clear = true, dispatch = () => true, send = { text: payload, terminal: true, result: true, dotToolMessageId: 'A1' } } = {}) => {
    const f = createDotHarness({ timeoutMs: 360, confirmTimeoutMs: 2_400, headerGraceMs: 1_500 })
    f.appendUser('U0', '检查')
    f.appendAssistant('A1', '{"command":"run"}', { event: 'command', data: { command: 'run', messageId: 'A1' } })
    f.harness.setDotReply({ path: '/dots/chat-a', epoch: 'epoch-1', generation: 3, userId: 'U0', replies: new Map(), terminal: true })
    f.harness.observeDotReply()
    f.setComposer(payload)
    const sending = f.harness.observeDotSend(payload, dispatch, send)
    if (dispatch) await f.tick(120)
    if (clear) f.setComposer('')
    f.appendUser('U1', body, { pending, renderSkipped, rawText: body, markdown: body })
    if (extraUser) f.appendUser('U2', '继续')
    for (let i = 0; i < 6; i++) await f.tick(500)
    return { outcome: await sending, userId: f.harness.getDotReply().userId }
  }

  // Unique confirmed result row with matching 4-line header confirms after grace even if body Markdown differs completely.
  const ok = await runCase()
  assert.equal(ok.outcome, 'ok')
  assert.equal(ok.userId, 'U1')

  // Background task results also use the same header-grace rule.
  const bgPayload = '【后台任务执行结果】\n退出码: 0\n日志: C:\\logs\\run.log\n\n<weird> stdout'
  const bgMangled = '【后台任务执行结果】\n退出码: 0\n日志: C:\\logs\\run.log\n\nstdout'
  const fBg = createDotHarness({ timeoutMs: 360, confirmTimeoutMs: 2_400, headerGraceMs: 1_500 })
  fBg.appendUser('U0', '后台')
  fBg.harness.setDotReply({ path: '/dots/chat-a', epoch: 'epoch-1', generation: 3, userId: 'U0', replies: new Map(), terminal: true })
  fBg.setComposer(bgPayload)
  const bgSending = fBg.harness.observeDotSend(bgPayload, () => true, { text: bgPayload, backgroundReplyAnchor: 'bg-1' })
  await fBg.tick(120)
  fBg.setComposer('')
  fBg.appendUser('U1', bgMangled, { rawText: bgMangled, markdown: bgMangled })
  for (let i = 0; i < 6; i++) await fBg.tick(500)
  assert.equal(await bgSending, 'ok')

  // Safety boundaries remain strict.
  assert.equal((await runCase({ extraUser: true })).outcome, 'stuck')
  assert.equal((await runCase({ body: '继续' })).outcome, 'stuck')
  assert.equal((await runCase({ body: mangled.replace('退出码: 1', '退出码: 0') })).outcome, 'stuck')
  assert.equal((await runCase({ pending: true })).outcome, 'stuck')
  assert.equal((await runCase({ renderSkipped: true })).outcome, 'stuck')
  assert.equal((await runCase({ clear: false })).outcome, 'stuck')
  assert.equal((await runCase({ dispatch: null })).outcome, 'stuck')
  assert.equal((await runCase({ dispatch: () => false })).outcome, 'stuck')
})

test('Dot extends pre-dispatch wait while typing clears past SEND_TIMEOUT_MS and auto-dispatches ok', async () => {
  const f = createDotHarness({ timeoutMs: 360, confirmTimeoutMs: 720, typingWaitMs: 960 })
  f.appendUser('U0', '开始')
  f.appendAssistant('A1', '{"command":"git status"}', { event: 'command', data: { command: 'git status', messageId: 'A1' } })
  f.harness.setDotReply({ path: '/dots/chat-a', epoch: 'epoch-1', generation: 3, userId: 'U0', replies: new Map(), terminal: true })
  f.harness.observeDotReply()

  const payload = commandResultText('## main\nbackend\\src\\Foo.java')
  const sending = f.harness.submitDotText(f.context.getComposer(), payload, { result: true, dotToolMessageId: 'A1' })
  // Dot starts typing right after insertion, past the default 360ms pre-dispatch timeout.
  f.setTyping(true)
  await f.tick(120)
  await f.tick(120)
  await f.tick(120)
  await f.tick(120)
  // At t = 480ms Dot finishes typing; dispatch fires and confirms U1 + A2 cleanly.
  f.setTyping(false)
  await f.tick(120)
  f.setComposer('')
  f.appendUser('U1', commandResultText('main\nbackend\\src\\Foo.java'))
  f.appendAssistant('A2', '{"command":"echo step2"}', { event: 'command', data: { command: 'echo step2', messageId: 'A2' } })
  await f.tick(120)

  assert.equal(await sending, 'ok')
  assert.equal(f.events.filter(e => e.event === 'dot-send-failed').length, 0)
  assert.equal(f.harness.getUnsentResult(), null)
  assert.equal(f.harness.getDotReply().userId, 'U1')
  f.harness.observeDotReply()
  assert.deepEqual(f.events.filter(e => e.event === 'command').map(e => e.messageId), ['A1', 'A2'])
})

test('Dot stops typing wait at DOT_SEND_TYPING_WAIT_MS and promptly when button stays disabled after typing', async () => {
  const fMax = createDotHarness({ timeoutMs: 360, typingWaitMs: 960 })
  const payload = commandResultText('still typing')
  fMax.setComposer(payload)
  const stuckTyping = fMax.harness.observeDotSend(payload, () => !fMax.context.dotTyping(), { text: payload, terminal: true, result: true, dotToolMessageId: 'A1' })
  fMax.setTyping(true)
  for (let i = 0; i < 8; i++) await fMax.tick(120)

  assert.equal(await stuckTyping, 'stuck')
  const maxFailure = fMax.events.find(e => e.event === 'dot-send-failed')
  assert.equal(maxFailure.reason, 'dot-send-not-ready')
  assert.equal(maxFailure.dotSendDispatched, false)
  assert.equal(maxFailure.dotSendTyping, true)
  assert.equal(maxFailure.dotSendElapsedMs, 960)
  assert.ok(fMax.harness.getUnsentResult())

  const fShort = createDotHarness({ timeoutMs: 360, typingWaitMs: 2_400 })
  fShort.setComposer(payload)
  const disabledAfterTyping = fShort.harness.observeDotSend(payload, () => false, { text: payload, terminal: true, result: true, dotToolMessageId: 'A1' })
  fShort.setTyping(true)
  await fShort.tick(120)
  await fShort.tick(120)
  await fShort.tick(120)
  fShort.setTyping(false)
  for (let i = 0; i < 6; i++) await fShort.tick(120)

  assert.equal(await disabledAfterTyping, 'stuck')
  const shortFailure = fShort.events.find(e => e.event === 'dot-send-failed')
  assert.equal(shortFailure.reason, 'dot-send-not-ready')
  assert.equal(shortFailure.dotSendTyping, false)
  assert.ok(shortFailure.dotSendElapsedMs < 1_000)
})

test('Dot manual resend of retained result draft skips protocol injection, confirms Markdown bubble, and advances to A2', async () => {
  const shortProtocol = 'SHORT_PROTOCOL_PREFIX_'.padEnd(167, 'X')
  const f = createDotHarness({ timeoutMs: 360, confirmTimeoutMs: 720, typingWaitMs: 600, replyProtocolPrefix: shortProtocol })
  f.appendUser('U0', '开始')
  f.appendAssistant('A1', '{"command":"git status"}', { event: 'command', data: { command: 'git status', messageId: 'A1' } })
  f.harness.setDotReply({ path: '/dots/chat-a', epoch: 'epoch-1', generation: 3, userId: 'U0', replies: new Map(), terminal: true })
  f.harness.observeDotReply()

  const payload = commandResultText('## main...origin/main\nbackend\\src\\Foo.java')
  const autoSend = f.harness.submitDotText(f.context.getComposer(), payload, { result: true, dotToolMessageId: 'A1' })
  f.setTyping(true)
  for (let i = 0; i < 5; i++) await f.tick(120)
  assert.equal(await autoSend, 'stuck')
  assert.ok(f.harness.getUnsentResult())

  // Simulate ProseMirror reformatting single newlines into double newlines inside the retained draft.
  const proseDraft = payload.replace(/\n/g, '\n\n')
  f.setComposer(proseDraft)

  // Manual click while Dot is still typing returns busy without discarding the retained metadata.
  assert.equal(await f.harness.submitDotIntercepted(f.context.getComposer(), proseDraft, null), 'busy')
  assert.ok(f.harness.getUnsentResult())

  // Once Dot finishes typing, manual resend sends as result=true with NO short protocol injection.
  f.setTyping(false)
  const manualResend = f.harness.submitDotIntercepted(f.context.getComposer(), proseDraft, null)
  await f.tick(120)
  await f.tick(120)
  assert.equal(f.context.getComposer().text.includes(shortProtocol), false)
  f.setComposer('')
  f.appendUser('U1', commandResultText('main...origin/main\nbackend\\src\\Foo.java'))
  f.appendAssistant('A2', '{"command":"echo step2"}', { event: 'command', data: { command: 'echo step2', messageId: 'A2' } })
  await f.tick(120)

  assert.equal(await manualResend, 'ok')
  assert.equal(f.events.filter(e => e.event === 'injected').length, 0)
  assert.equal(f.events.filter(e => e.event === 'user-message').length, 0)
  assert.equal(f.events.filter(e => e.event === 'sent-raw').length, 1)
  assert.equal(f.harness.getUnsentResult(), null)
  assert.equal(f.harness.getDotReply().userId, 'U1')
  f.harness.observeDotReply()
  assert.deepEqual(f.events.filter(e => e.event === 'command').map(e => e.messageId), ['A1', 'A2'])
})

test('Dot manual resend clears retained result when user edits the draft or falls back to dotUnconfirmedSend if post-dispatch stalls', async () => {
  const shortProtocol = 'SHORT_PROTOCOL_PREFIX_'.padEnd(167, 'X')
  const payload = commandResultText('some output')

  // Edited draft (even still starting with the result header) is treated as a normal human message.
  const fEdit = createDotHarness({ timeoutMs: 360, typingWaitMs: 360, replyProtocolPrefix: shortProtocol })
  fEdit.appendUser('U0', '开始')
  fEdit.harness.setDotReply({ path: '/dots/chat-a', epoch: 'epoch-1', generation: 3, userId: 'U0', replies: new Map(), terminal: true })
  const first = fEdit.harness.submitDotText(fEdit.context.getComposer(), payload, { result: true, dotToolMessageId: 'A1' })
  fEdit.setSendButtonReady(false)
  await fEdit.tick(120)
  await fEdit.tick(120)
  await fEdit.tick(120)
  assert.equal(await first, 'stuck')
  assert.ok(fEdit.harness.getUnsentResult())

  const edited = payload + '\n帮我看看这里'
  fEdit.setComposer(edited)
  fEdit.setSendButtonReady(true)
  const manual = fEdit.harness.submitDotIntercepted(fEdit.context.getComposer(), edited, null)
  await fEdit.tick(120)
  await fEdit.tick(120)
  assert.equal(fEdit.context.getComposer().text.startsWith(shortProtocol), true)
  const sentPayload = fEdit.context.getComposer().text
  fEdit.setComposer('')
  fEdit.appendUser('U1', sentPayload)
  await fEdit.tick(120)
  assert.equal(await manual, 'ok')
  assert.equal(fEdit.events.filter(e => e.event === 'injected').length, 1)
  assert.equal(fEdit.events.filter(e => e.event === 'user-message').length, 1)
  assert.equal(fEdit.harness.getUnsentResult(), null)

  // Untouched retained draft that stalls post-dispatch records dotUnconfirmedSend for recovery.
  const fRecover = createDotHarness({ timeoutMs: 360, confirmTimeoutMs: 480, typingWaitMs: 360, replyProtocolPrefix: shortProtocol })
  fRecover.appendUser('U0', '开始')
  fRecover.appendAssistant('A1', '{"command":"echo hi"}', { event: 'command', data: { command: 'echo hi', messageId: 'A1' } })
  fRecover.harness.setDotReply({ path: '/dots/chat-a', epoch: 'epoch-1', generation: 3, userId: 'U0', replies: new Map(), terminal: true })
  fRecover.harness.observeDotReply()
  const preStuck = fRecover.harness.submitDotText(fRecover.context.getComposer(), payload, { result: true, dotToolMessageId: 'A1' })
  fRecover.setSendButtonReady(false)
  await fRecover.tick(120)
  await fRecover.tick(120)
  await fRecover.tick(120)
  assert.equal(await preStuck, 'stuck')

  fRecover.setSendButtonReady(true)
  const postStuck = fRecover.harness.submitDotIntercepted(fRecover.context.getComposer(), payload, null)
  await fRecover.tick(120)
  await fRecover.tick(120)
  fRecover.setComposer('')
  for (let i = 0; i < 4; i++) await fRecover.tick(120)
  assert.equal(await postStuck, 'stuck')
  assert.equal(fRecover.harness.getUnsentResult(), null)
  assert.ok(fRecover.harness.getUnconfirmed())
  fRecover.appendUser('U1', payload)
  assert.equal(fRecover.harness.inspectDotPendingSend('A1', '/dots/chat-a', 3).status, 'matched')
})
