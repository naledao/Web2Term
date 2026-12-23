// User-run offline checks: temporary files only, no Electron, browser, network or shell.
// Run: node --experimental-strip-types --test tests/reply-log.test.mjs
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ReplyDiagnosticLog, replyDiagnosticMetadata } from '../src/main/reply-log.ts'

const context = { viewId: 7, conversationId: 'dfc47d69-0249-4885-9370-5f5a00eb41a6', mainPendingQuestion: false }
const payload = { event: 'scan', reason: 'question-not-live', messageId: 'text:b4ffcd9a:597', awaitingReply: false, replyKind: 'questions' }
function directory(t) {
  const path = mkdtempSync(join(tmpdir(), 'reply-log-test-'))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  return path
}
const records = (path) => readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line.slice(line.indexOf(' ') + 1)))

test('command parsing and recovery retain only bounded diagnostic metadata', () => {
  const value = replyDiagnosticMetadata('deepseek', { event: 'parse-failed', live: true,
    commandSource: 'rendered', parseErrorCode: 'invalid-json', parseErrorField: 'command', parseErrorOffset: 14,
    parseFailureToken: 2, recoveryStatus: 'pending', text: 'private command', lastObject: 'private candidate' }, context)
  assert.equal(value.commandSource, 'rendered')
  assert.equal(value.parseErrorCode, 'invalid-json')
  assert.equal(value.parseErrorOffset, 14)
  assert.equal(value.parseFailureToken, 2)
  assert.equal(value.recoveryStatus, 'pending')
  assert.ok(!JSON.stringify(value).includes('private'))
  assert.equal(replyDiagnosticMetadata('deepseek', { event: 'command-recovery', recoveryStatus: 'sent' }, context).recoveryStatus, 'sent')
})

test('analysis resend diagnostics keep recovery reasons without message text or click coordinates', () => {
  for (const reason of ['analysis-leak-detected', 'analysis-leak-edit-click', 'analysis-leak-send-click', 'analysis-leak-limit', 'analysis-leak-failed',
    'stopped-retry-detected', 'stopped-retry-edit-click', 'stopped-retry-send-click', 'stopped-retry-limit', 'stopped-retry-failed', 'stopped-retry-abandoned',
    'server-unavailable-retry-detected', 'server-unavailable-retry-edit-click', 'server-unavailable-retry-send-click', 'server-unavailable-retry-failed']) {
    const value = replyDiagnosticMetadata('deepseek', { event: 'native-edit', reason, attempt: 1, delayMs: 2000,
      text: '<analysis>private recap', pagePath: '/private-conversation', x: 15, y: 5 }, context)
    assert.equal(value.reason, reason)
    assert.equal(value.attempt, 1)
    assert.equal(value.delayMs, 2000)
    assert.ok(!JSON.stringify(value).includes('private'))
    assert.equal(value.x, undefined)
    assert.equal(value.y, undefined)
  }
})

test('native resend diagnostics retain readiness failures and bounded wait duration without page content', () => {
  for (const nativeEditControlState of ['missing', 'outside-row', 'hidden', 'disabled', 'out-of-viewport', 'covered', 'unstable', 'ready']) {
    const value = replyDiagnosticMetadata('deepseek', {
      event: 'native-edit', reason: 'stopped-retry-failed', step: 'submit', nativeEditControlState, nativeEditWaitMs: 3000,
      text: 'private-editor-text', pagePath: '/private-conversation', x: 30, y: 80, selectors: ['private-selector']
    }, context)
    assert.equal(value.step, 'submit')
    assert.equal(value.nativeEditControlState, nativeEditControlState)
    assert.equal(value.nativeEditWaitMs, 3000)
    assert.ok(!JSON.stringify(value).includes('private'))
    assert.equal(value.x, undefined)
    assert.equal(value.y, undefined)
  }
  for (const nativeEditWaitMs of [-1, Infinity, '3000']) {
    const value = replyDiagnosticMetadata('deepseek', {
      event: 'native-edit', reason: 'stopped-retry-failed', nativeEditControlState: 'private-state', nativeEditWaitMs
    }, context)
    assert.equal(value.nativeEditControlState, undefined)
    assert.equal(value.nativeEditWaitMs, undefined)
  }
  for (const step of ['context', 'row-changed']) {
    assert.equal(replyDiagnosticMetadata('deepseek', { event: 'native-edit', reason: 'stopped-retry-failed', step }, context).step, step)
  }
  assert.equal(
    replyDiagnosticMetadata('deepseek', { event: 'native-edit', reason: 'stopped-retry-failed', nativeEditControlState: 'covered', coveredBy: 'div.ds-scroll-btn.floating' }, context).coveredBy,
    'div.ds-scroll-btn.floating'
  )
  assert.equal(
    replyDiagnosticMetadata('deepseek', { event: 'native-edit', reason: 'stopped-retry-failed', nativeEditControlState: 'covered', coveredBy: 'div private text' }, context).coveredBy,
    undefined
  )
})

test('computer recognition retains outcome and acceptance without raw JSON or paths', () => {
  const value = replyDiagnosticMetadata('deepseek', { event: 'computer-request', messageId: 'computer:page:1',
    computerOutcome: 'invalid', computerIssue: 'ambiguous-request', computerProtocolCode: 'duplicate_field', live: true,
    rawJson: '{"type":"computer","text":"sensitive-sentinel"}', pagePath: '/private-route' },
  { ...context, computerAccepted: true })
  assert.equal(value.computerOutcome, 'invalid')
  assert.equal(value.computerIssue, 'ambiguous-request')
  assert.equal(value.computerAccepted, true)
  assert.equal(value.computerProtocolCode, 'duplicate_field')
  assert.ok(value.computerRequestLength > 0)
  assert.ok(!JSON.stringify(value).includes('sensitive-sentinel'))
  assert.ok(!JSON.stringify(value).includes('private-route'))
})

test('scan metadata preserves correlation and waiting/generation evidence', () => {
  const value = replyDiagnosticMetadata('claude', {
    ...payload, awaitingReplyBefore: true, replyStreamingState: 'true',
    stopButtonFound: false, stopButtonOnPage: true, answerMarkerFound: false, replyTextLength: 597
  }, context)
  assert.equal(value.conversationId, context.conversationId)
  assert.equal(value.viewId, 7)
  assert.equal(value.messageId, payload.messageId)
  assert.equal(value.reason, 'question-not-live')
  assert.equal(value.awaitingReplyBefore, true)
  assert.equal(value.replyStreamingState, 'true')
  assert.equal(value.stopButtonFound, false)
  assert.equal(value.stopButtonOnPage, true)
})

test('reply diagnostics retain both sides of the task generation boundary without request content', () => {
  const value = replyDiagnosticMetadata('deepseek', {
    event: 'computer-request', taskPromptGeneration: 7, computerOutcome: 'candidate',
    rawJson: '{"type":"computer","text":"private-generation-sentinel"}'
  }, { ...context, mainTaskPromptGeneration: 6, computerAccepted: false })
  assert.equal(value.taskPromptGeneration, 7)
  assert.equal(value.mainTaskPromptGeneration, 6)
  assert.equal(value.computerAccepted, false)
  assert.ok(!JSON.stringify(value).includes('private-generation-sentinel'))
  for (const invalid of [-1, Infinity, '6']) {
    assert.equal(replyDiagnosticMetadata('deepseek', payload, { ...context, mainTaskPromptGeneration: invalid }).mainTaskPromptGeneration, undefined)
  }
})

test('completion diagnostics distinguish task rejection from a synchronized prompt boundary without page content', () => {
  for (const completionDisposition of ['accepted', 'already-finished', 'missing-source', 'coordinator-rejected', 'invalid-event',
    'stale-generation', 'stale-document', 'stale-page', 'duplicate']) {
    const value = replyDiagnosticMetadata('chatgpt', {
      event: 'task-finished', taskPromptGeneration: 4, text: 'private-completion-text', pagePath: '/private-path'
    }, { ...context, mainTaskPromptGeneration: 5, completionDisposition, completionBoundarySynced: true })
    assert.equal(value.completionDisposition, completionDisposition)
    assert.equal(value.completionBoundarySynced, true)
    assert.equal(JSON.stringify(value).includes('private'), false)
  }
  const invalid = replyDiagnosticMetadata('chatgpt', { event: 'task-finished' }, {
    ...context, completionDisposition: 'private-reason', completionBoundarySynced: 'private-value'
  })
  assert.equal(invalid.completionDisposition, undefined)
  assert.equal(invalid.completionBoundarySynced, undefined)
  const other = replyDiagnosticMetadata('chatgpt', payload, {
    ...context, completionDisposition: 'accepted', completionBoundarySynced: true
  })
  assert.equal(other.completionDisposition, undefined)
})

test('default traces omit commands, question content, page text and unrecognized values', () => {
  const secret = 'sensitive-sentinel'
  const value = replyDiagnosticMetadata('claude', {
    ...payload, reason: secret, messageId: `https://example.test/${secret}`,
    command: secret, text: secret, textHead: secret, lastObject: secret, cls: secret,
    selectors: [secret], questions: [{ question: secret, placeholder: secret }],
    replyKind: secret, replyStreamingState: secret
  }, context)
  assert.equal(value.reason, 'unknown')
  assert.equal(value.messageId, null)
  assert.equal(value.commandLength, secret.length)
  assert.equal(value.textLength, secret.length)
  assert.equal(value.questionCount, 1)
  assert.ok(!JSON.stringify(value).includes(secret))
})

test('main-process acceptance is retained without question text', () => {
  const value = replyDiagnosticMetadata('claude', {
    event: 'question', messageId: 'text:a123:200', live: true,
    questions: [{ question: 'private question' }], pendingQuestionFound: true
  }, { ...context, questionAccepted: true, mainPendingQuestion: true })
  assert.equal(value.questionAccepted, true)
  assert.equal(value.mainPendingQuestion, true)
  assert.equal(value.questionCount, 1)
  assert.ok(!JSON.stringify(value).includes('private question'))
})

test('reply tracing writes synchronously with the optional app log disabled', (t) => {
  const previous = process.env.DSH_APP_LOG
  process.env.DSH_APP_LOG = '0'
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_APP_LOG
    else process.env.DSH_APP_LOG = previous
  })
  const log = new ReplyDiagnosticLog(directory(t))
  const path = log.write('claude', payload, context)
  assert.ok(path)
  assert.equal(records(path)[0].reason, 'question-not-live')
  assert.equal(records(path)[0].sequence, 1)
})

test('rotation preserves earlier records and monotonic event sequence', (t) => {
  const path = directory(t)
  const log = new ReplyDiagnosticLog(path, 1)
  const first = log.write('claude', payload, context)
  const second = log.write('claude', { event: 'reply-state', reason: 'non-command-reply', awaitingReplyBefore: true, awaitingReply: false }, context)
  assert.notEqual(first, second)
  assert.equal(readdirSync(path).length, 2)
  assert.equal(records(first)[0].sequence, 1)
  assert.equal(records(second)[0].sequence, 2)
})

test('unrelated reports do not create logs and filesystem failures do not escape', (t) => {
  const parent = directory(t)
  const unused = join(parent, 'unused')
  assert.equal(new ReplyDiagnosticLog(unused).write('claude', { event: 'theme' }, context), null)
  assert.equal(existsSync(unused), false)
  const blocked = join(parent, 'not-a-directory')
  writeFileSync(blocked, 'fixture')
  const log = new ReplyDiagnosticLog(blocked)
  assert.doesNotThrow(() => assert.equal(log.write('claude', payload, context), null))
})

test('watchdog logs retain hidden-message and debounce evidence without answer content', (t) => {
  const log = new ReplyDiagnosticLog(directory(t))
  const path = log.write('chatgpt', {
    event: 'reply-watchdog', messageId: 'old-message', lastVisibleMessageId: 'new-message',
    visibleAnswerOwnerMessageId: 'new-message', selectedNodeVisible: false, selectedReplyVisible: false,
    selectedMatchesLastVisible: false, visibleAssistantTurnCount: 1, visibleAnswerMarkerCount: 1,
    lastVisibleReplyKind: 'command', visibleAnswerKind: 'command', lastVisibleReplyTextLength: 900,
    visibleAnswerTextLength: 900, visibleCodeBlockCount: 1, replySettlePending: true,
    fileSendPending: false, lastScanAgeMs: 12000, lastMutationAgeMs: 50,
    textHead: 'private-answer-sentinel', visibleAnswerText: 'private-answer-sentinel'
  }, context)
  const value = records(path)[0]
  assert.equal(value.event, 'reply-watchdog')
  assert.equal(value.lastVisibleMessageId, 'new-message')
  assert.equal(value.visibleAnswerOwnerMessageId, 'new-message')
  assert.equal(value.selectedNodeVisible, false)
  assert.equal(value.visibleAnswerKind, 'command')
  assert.equal(value.replySettlePending, true)
  assert.equal(value.lastScanAgeMs, 12000)
  assert.equal(value.lastMutationAgeMs, 50)
  assert.ok(!readFileSync(path, 'utf8').includes('private-answer-sentinel'))
})

test('watchdog identifiers and age values are validated and missing scan ages remain explicit', () => {
  const value = replyDiagnosticMetadata('chatgpt', {
    event: 'reply-watchdog', lastVisibleMessageId: 'https://private.test/secret',
    visibleAnswerOwnerMessageId: 'valid-message', lastScanAgeMs: null, lastMutationAgeMs: -1,
    visibleAnswerTextLength: Infinity, lastVisibleReplyKind: 'invalid'
  }, context)
  assert.equal(value.lastVisibleMessageId, null)
  assert.equal(value.visibleAnswerOwnerMessageId, 'valid-message')
  assert.equal(value.lastScanAgeMs, null)
  assert.equal(value.lastMutationAgeMs, undefined)
  assert.equal(value.visibleAnswerTextLength, undefined)
  assert.equal(value.lastVisibleReplyKind, undefined)
})

test('rendered-turn selection and hidden-turn skips are retained without page content', (t) => {
  const log = new ReplyDiagnosticLog(directory(t))
  const path = log.write('chatgpt', {
    event: 'scan', reason: 'no-visible-turns', assistantTurnCount: 2, hiddenTurnCount: 2,
    selectedFromRenderedTurns: true, lastMatchedMessageId: 'hidden-message',
    text: 'private-answer-sentinel'
  }, context)
  const value = records(path)[0]
  assert.equal(value.reason, 'no-visible-turns')
  assert.equal(value.assistantTurnCount, 2)
  assert.equal(value.hiddenTurnCount, 2)
  assert.equal(value.selectedFromRenderedTurns, true)
  assert.equal(value.lastMatchedMessageId, 'hidden-message')
  assert.ok(!readFileSync(path, 'utf8').includes('private-answer-sentinel'))
})

test('selection diagnostics reject invalid counts, flags and identifiers', () => {
  const value = replyDiagnosticMetadata('chatgpt', {
    event: 'scan', hiddenTurnCount: -1, selectedFromRenderedTurns: 'private-flag',
    lastMatchedMessageId: 'https://private.test/secret'
  }, context)
  assert.equal(value.hiddenTurnCount, undefined)
  assert.equal(value.selectedFromRenderedTurns, undefined)
  assert.equal(value.lastMatchedMessageId, null)
})

test('project notes diagnostics retain read and invalid format reasons', () => {
  for (const reason of ['project-notes-read', 'invalid-project-notes']) {
    const value = replyDiagnosticMetadata('gemini', { event: 'reply-state', reason, messageId: 'reply' }, context)
    assert.equal(value.reason, reason)
  }
  const event = replyDiagnosticMetadata('gemini', { event: 'project-notes-read', live: true, messageId: 'reply' }, context)
  assert.equal(event.event, 'project-notes-read')
  assert.equal(event.live, true)
})

test('DSML suppression metadata retains retry outcome without leaking reply content', () => {
  for (const dsmlSuppressedReason of ['limit', 'failed', 'disabled']) {
    const value = replyDiagnosticMetadata('deepseek', {
      event: 'task-finished', live: true, completed: false,
      dsmlSuppressed: true, dsmlSuppressedReason, dsmlRetryCount: 2, dsmlCorruptedMarkdown: true,
      dsmlRawStatus: 'matched', dsmlRawEndpoint: 'completion',
      text: 'private-dsml-command'
    }, { ...context, completionDisposition: 'accepted' })
    assert.equal(value.dsmlSuppressed, true)
    assert.equal(value.dsmlSuppressedReason, dsmlSuppressedReason)
    assert.equal(value.dsmlRetryCount, 2)
    assert.equal(value.dsmlCorruptedMarkdown, true)
    assert.equal(value.dsmlRawStatus, 'matched')
    assert.equal(value.dsmlRawEndpoint, 'completion')
    assert.equal(value.completionDisposition, 'accepted')
    assert.equal(JSON.stringify(value).includes('private-dsml-command'), false)
  }
  const invalid = replyDiagnosticMetadata('deepseek', {
    event: 'task-finished', dsmlSuppressedReason: 'private-reason', dsmlRetryCount: -1, dsmlCorruptedMarkdown: 'yes',
    dsmlRawStatus: 'private-status', dsmlRawEndpoint: 'https://private.test'
  }, context)
  assert.equal(invalid.dsmlSuppressedReason, undefined)
  assert.equal(invalid.dsmlRetryCount, undefined)
  assert.equal(invalid.dsmlCorruptedMarkdown, undefined)
  assert.equal(invalid.dsmlRawStatus, undefined)
  assert.equal(invalid.dsmlRawEndpoint, undefined)
})
