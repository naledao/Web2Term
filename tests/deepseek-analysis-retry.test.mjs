// User-run only: node --test tests/deepseek-analysis-retry.test.mjs tests/deepseek-reply-guards.test.mjs tests/deepseek-computer-requests.test.mjs
// Actual retry helpers and native click bridge, fake DOM/timers only. No Electron, session or network.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const compile = source => ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const pageSource = ts.createSourceFile('page.js', readFileSync(new URL('../src/main/injected/send-interceptor.js', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
function initializer(name) {
  const find = node => ts.isVariableDeclaration(node) && node.name.getText(pageSource) === name ? node.initializer : ts.forEachChild(node, find)
  const value = find(pageSource)
  assert.ok(value, name)
  return value.getText(pageSource)
}
const helpers = ['DSML_OPEN', 'DSML_COMPUTER_START', 'DSML_MARKUP', 'looksLikeJsonEnvelope', 'looksLikeDsmlComputerCall', 'dsmlInProse', 'dsmlLeaked',
  'nativeEditRows', 'latestUserRow', 'nativeEditor', 'nativeEditRejection', 'startNativeEditRetry',
  'nativeEditControl', 'nativeEditWait', 'nativeRetryPrefix', 'giveUpSafetyLeak', 'resendAfterSafetyLeak',
  'serverUnavailableError', 'scheduleServerUnavailableCheck', 'retryServerUnavailable',
  'replyLeakKind', 'retryReplyByEditing', 'handleSafetyLeak']
const code = helpers.map(name => `const ${name} = ${initializer(name)};`).join('\n')
const tick = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }
const ready = async f => { await tick(); f.advance(100); await tick() }

function fixture() {
  const events = [], timers = [], sent = []
  let now = 1000, opened = false, generating = false, failOpen = false, covered = false, sendCovered = false, sendPresent = true
  const rules = { rowSelector: '[data-virtual-list-item-key]', buttonSelector: '.edit', editorSelector: '.editor', submitSelector: '.send',
    analysisLeakPattern: '^<analysis>\\s*\\S', safetyLeakPattern: '^<ds_safety>[\\s\\S]*</ds_safety>\\s*Safe$', retryStoppedByEditing: true, retryDsmlByEditing: true,
    serverUnavailableRetry: { messages: ['服务器暂时不可用', '服务器不可用', 'Server is temporarily unavailable', 'Server unavailable'], stepMs: 1000 } }
  const edit = { x: 10, y: 0 }, send = { x: 30, y: 0 }
  let sendButton = send
  for (const button of [edit, send]) Object.assign(button, {
    scrollIntoView() {}, getBoundingClientRect: () => ({ left: button.x, top: button.y, width: 10, height: 10 }),
    contains: node => node === button
  })
  const editor = { value: '【上一条命令执行结果】\n目录: /work/project\n原始完整输出，不得重写。', closest: () => row }
  const row = { key: '1', getAttribute: () => row.key, matches: () => false,
    querySelector: selector => selector === rules.buttonSelector ? edit : selector === rules.submitSelector && sendPresent ? sendButton : null,
    querySelectorAll: selector => selector === rules.editorSelector && opened ? [editor] : [],
    contains: node => [edit, sendButton, editor, row].includes(node) }
  const reply = { assistant: true, id: 'reply-2', markdown: '<analysis> 让我梳理整个对话' }
  const rows = [row, reply]
  const composer = { value: '' }
  const state = { enabled: true, computerUseEnabled: false, taskActive: true, awaitingReplySince: now,
    taskPromptGeneration: 4, pendingQuestion: null, programmatic: false, replyActionDetected: false }
  const context = {
    PAGE: { nativeEdit: rules, computerUseRequests: true, fileTurnPositionAttr: 'data-virtual-list-item-key' },
    state, location: { pathname: '/a/chat/s/one' }, Date: { now: () => now },
    safetyLeak: { count: 0, busy: false, failedKey: null },
    serverUnavailableRetry: { count: 0, pressedAt: 0, errorAt: 0, failedKey: null },
    serverUnavailableTimer: null,
    resetServerUnavailableRetry() {
      if (context.serverUnavailableTimer) { context.clearTimeout(context.serverUnavailableTimer); context.serverUnavailableTimer = null }
      context.serverUnavailableRetry = { count: 0, pressedAt: 0, errorAt: 0, failedKey: null }
    },
    nativeEditRetry: null, userStoppedAt: 0,
    computerSourceSubmissionId: null, focusEditing: null, fileSend: null,
    focusReplyBaseline: null, focusBaselinePosition: null, focusReplyPosition: null,
    focusRowPosition: node => node === reply ? '2' : node?.key || null,
    queryAll: selectors => selectors.includes(rules.rowSelector) ? rows : selectors.includes(rules.editorSelector) && opened ? [editor] : [],
    queryAllAssistant: () => rows, latestReplyNode: nodes => nodes.at(-1), turnKeyOf: node => node.id,
    isAssistantTurn: node => !!node.assistant, isVisibleElement: node => !!node && node.visible !== false,
    collapse: text => String(text || '').replace(/\s+/g, ' ').trim(),
    getComposer: () => composer, readComposer: node => node?.value || '',
    hasDraftImageAttachment: () => false, draftAttachmentEvidence: () => false, attachmentSnapshot: () => ({}),
    controlDisabled: button => button.disabled === true,
    computerBaselineOf: () => ({ ids: new Set([reply.id]) }), lastAssistantId: () => reply.id,
    findStopButton: () => generating ? {} : null,
    readReplyMarkdown: node => node.markdown,
    // The real normalizer leaves an unreadable invoke as it is, which is all these tests need.
    replyRootOf: node => node?.root || null, normalizeDsmlToolCalls: text => text,
    setReplyWaiting(since) { state.awaitingReplySince = since }, scheduleCheck() {}, checkForCommand() {},
    setTimeout(callback, delay) { const timer = { callback, at: now + delay }; timers.push(timer); return timer },
    clearTimeout(timer) { const index = timers.indexOf(timer); if (index >= 0) timers.splice(index, 1) },
    Node: { DOCUMENT_POSITION_FOLLOWING: 4, DOCUMENT_POSITION_PRECEDING: 2 },
    window: { innerWidth: 1000, innerHeight: 800 },
    document: { elementFromPoint: x => covered || (sendCovered && x !== 15) ? { contains: () => false } : x === 15 ? edit : sendButton },
    report(event) {
      events.push(event)
      if (['analysis-leak-edit-click', 'dsml-leak-edit-click', 'stopped-retry-edit-click', 'server-unavailable-retry-edit-click'].includes(event.reason) && !failOpen) opened = true
      if (['analysis-leak-send-click', 'dsml-leak-send-click', 'stopped-retry-send-click', 'server-unavailable-retry-send-click'].includes(event.reason)) { sent.push(editor.value); opened = false; generating = true }
    }
  }
  context.api = new Script(code + '\n({ handleSafetyLeak, resendAfterSafetyLeak, replyLeakKind, retryReplyByEditing, serverUnavailableError, retryServerUnavailable })').runInNewContext(context)
  return { context, state, row, reply, rows, composer, editor, edit, send, events, sent,
    recover() { return context.api.handleSafetyLeak(reply.id, reply.markdown, reply) },
    stopGenerating() { generating = false },
    startGenerating() { generating = true },
    failOpen() { failOpen = true }, cover() { covered = true },
    coverSend(value = true) { sendCovered = value },
    showSend(value) { sendPresent = value },
    replaceSend(button) { sendButton = button },
    closeEditor() { opened = false },
    pendingTimers: () => timers.length,
    advance(delay) {
      now += delay
      const due = timers.filter(timer => timer.at <= now)
      for (const timer of due) { timers.splice(timers.indexOf(timer), 1); timer.callback() }
    }
  }
}

test('terminal-mode analysis recovery clicks edit then send and preserves the complete original message', async () => {
  const f = fixture(), original = f.editor.value
  assert.equal(f.recover(), true)
  await ready(f)
  assert.deepEqual(f.events.filter(event => event.reason.endsWith('-click')).map(event => event.reason), ['analysis-leak-edit-click', 'analysis-leak-send-click'])
  assert.deepEqual(f.sent, [original])
  f.advance(200)
  assert.ok(f.events.some(event => event.reason === 'native-edit-retry'))
  assert.equal(f.state.replyActionDetected, false)
  assert.equal(f.state.lastCommandMessageId, null)
})

test('repeated abnormal replies share a two-attempt budget without requiring computer-use mode', async () => {
  const f = fixture()
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal(f.recover(), true)
    await ready(f)
    f.advance(200)
    f.stopGenerating()
  }
  assert.equal(f.recover(), false)
  assert.equal(f.sent.length, 2)
  assert.ok(f.events.some(event => event.reason === 'analysis-leak-limit'))
})

test('a native user Stop suppresses every automatic resend until a newer reply wait', async () => {
  for (const kind of ['analysis', 'safety', 'stopped']) {
    const f = fixture()
    f.context.userStoppedAt = f.state.awaitingReplySince
    assert.equal(f.context.api.retryReplyByEditing(f.reply.id, kind), false, kind)
    await tick()
    assert.equal(f.sent.length, 0, kind)
    assert.equal(f.events.some(event => event.event === 'native-edit'), false, kind)
    assert.equal(f.context.safetyLeak.count, 0, 'a user Stop must not spend the retry budget')
    assert.equal(f.state.taskActive, true, 'native Stop does not end terminal automation')
    // The user's next confirmed message starts its own reply and may recover normally.
    f.state.awaitingReplySince++
    assert.equal(f.context.api.retryReplyByEditing(f.reply.id, 'analysis'), true)
    await ready(f)
    assert.equal(f.sent.length, 1)
  }
})

test('stopped replies edit and resend the original user message even with only a reasoning panel', async () => {
  const f = fixture(), original = f.editor.value
  const reasoning = { id: 'stopped-reply', matches: () => false,
    querySelector: selector => selector === '.reasoning' ? {} : null }
  f.context.PAGE.focus = { reasoningSelectors: ['.reasoning'] }
  f.rows.push(reasoning)
  assert.equal(f.context.api.retryReplyByEditing(reasoning.id, 'stopped'), true)
  await ready(f)
  assert.deepEqual(f.events.filter(event => event.reason.endsWith('-click')).map(event => event.reason), ['stopped-retry-edit-click', 'stopped-retry-send-click'])
  assert.deepEqual(f.sent, [original])
  f.advance(200)
  assert.equal(f.state.lastCommandMessageId, null)
  assert.ok(f.events.some(event => event.reason === 'native-edit-retry'))
})

test('stopped and analysis recovery share one resend limit for the same user message', async () => {
  const f = fixture()
  f.recover(); await ready(f); f.advance(200); f.stopGenerating()
  assert.equal(f.context.api.retryReplyByEditing(f.reply.id, 'stopped'), true)
  await ready(f); f.advance(200); f.stopGenerating()
  assert.equal(f.context.api.retryReplyByEditing(f.reply.id, 'stopped'), false)
  assert.equal(f.sent.length, 2)
  assert.ok(f.events.some(event => event.reason === 'stopped-retry-limit'))
})

test('drafts, disabled/covered buttons and open questions never submit a retry', async () => {
  for (const condition of ['draft', 'disabled', 'covered', 'question']) {
    const f = fixture()
    if (condition === 'draft') f.composer.value = '用户正在输入'
    if (condition === 'disabled') f.edit.disabled = true
    if (condition === 'covered') f.cover()
    if (condition === 'question') f.state.pendingQuestion = { id: 'pending' }
    f.recover(); await tick()
    assert.equal(f.sent.length, 0, condition)
    assert.equal(f.events.some(event => event.reason === 'analysis-leak-edit-click'), false, condition)
  }
})

test('covered edit button falls back to center scrollIntoView and waits briefly before recording coveredBy', async () => {
  const f = fixture()
  const scrollBlocks = []
  let uncovered = false
  f.edit.scrollIntoView = options => {
    scrollBlocks.push(options?.block)
    if (options?.block === 'center') uncovered = true
  }
  const origElementFromPoint = f.context.document.elementFromPoint
  f.context.document.elementFromPoint = x =>
    x === 15 && !uncovered ? { tagName: 'BUTTON', className: 'ds-scroll-bottom floating', contains: () => false } : origElementFromPoint(x)
  f.context.api.retryReplyByEditing(f.reply.id, 'stopped')
  await ready(f)
  assert.deepEqual(scrollBlocks, ['nearest', 'center'])
  assert.deepEqual(f.sent, [f.editor.value])

  const f2 = fixture()
  const blocks2 = []
  f2.edit.scrollIntoView = options => { blocks2.push(options?.block) }
  f2.context.document.elementFromPoint = () => ({ tagName: 'DIV', className: 'overlay-bar secret-ignored extra one two', contains: () => false })
  f2.context.api.retryReplyByEditing(f2.reply.id, 'stopped'); await tick()
  for (let i = 0; i < 6; i++) { f2.advance(100); await tick() }
  assert.equal(f2.sent.length, 0)
  assert.ok(blocks2.includes('center'))
  const failure = f2.events.find(event => event.reason === 'stopped-retry-failed')
  assert.equal(failure.step, 'edit-button')
  assert.equal(failure.nativeEditControlState, 'covered')
  assert.equal(failure.coveredBy, 'div.overlay-bar.secret-ignored.extra')
})

test('conversation, task, native Stop, row or generation changes while opening the editor cancel resend', async () => {
  for (const condition of ['path', 'generation', 'stop', 'native-stop', 'row', 'new-send']) {
    const f = fixture()
    f.recover()
    if (condition === 'path') f.context.location.pathname = '/a/chat/s/two'
    if (condition === 'generation') f.state.taskPromptGeneration++
    if (condition === 'stop') f.state.taskActive = false
    if (condition === 'native-stop') f.context.userStoppedAt = f.state.awaitingReplySince
    if (condition === 'row') f.row.key = 'another-user'
    if (condition === 'new-send') f.context.safetyLeak = { count: 0, busy: false, failedKey: null }
    await tick()
    assert.equal(f.sent.length, 0, condition)
  }
})

test('stopped recovery waits for a late, hidden, disabled, covered or offscreen send control', async () => {
  for (const condition of ['missing', 'hidden', 'disabled', 'covered', 'out-of-viewport']) {
    const f = fixture(), original = f.editor.value
    if (condition === 'missing') f.showSend(false)
    if (condition === 'hidden') f.send.visible = false
    if (condition === 'disabled') f.send.disabled = true
    if (condition === 'covered') f.coverSend()
    if (condition === 'out-of-viewport') f.send.y = 900
    assert.equal(f.context.api.retryReplyByEditing(f.reply.id, 'stopped'), true)
    await ready(f)
    assert.equal(f.sent.length, 0, condition)
    assert.equal(f.events.some(event => event.reason === 'stopped-retry-failed'), false, 'temporary unavailability must keep waiting')

    f.showSend(true); f.send.visible = true; f.send.disabled = false; f.coverSend(false); f.send.y = 50
    f.advance(100); await tick()
    assert.equal(f.sent.length, 0, 'the first usable position still needs a second measurement')
    f.advance(100); await tick()
    assert.deepEqual(f.sent, [original], condition)
    const click = f.events.find(event => event.reason === 'stopped-retry-send-click')
    assert.equal(click.nativeEditControlState, 'ready')
    assert.equal(click.nativeEditWaitMs, 300)
    assert.equal(click.y, 55)
    f.advance(1000); await tick()
    assert.equal(f.sent.length, 1, 'waiting for generation must not request another click')
  }
})

test('send measurement waits for scrolling and expansion to settle before clicking the final position', async () => {
  const f = fixture()
  f.send.y = 900
  let scrolled = false
  f.send.scrollIntoView = options => {
    assert.equal(options.behavior, 'instant')
    if (scrolled) return
    scrolled = true
    f.context.setTimeout(() => { f.send.y = 100 }, 100)
  }
  f.recover(); await tick()
  f.advance(100); await tick()
  assert.equal(f.sent.length, 0)
  f.send.y = 140 // An expanded message moves the button after scrolling.
  f.advance(100); await tick()
  assert.equal(f.sent.length, 0, 'moving coordinates reset the stability check')
  f.advance(100); await tick()
  assert.equal(f.sent.length, 1)
  assert.equal(f.events.find(event => event.reason === 'analysis-leak-send-click').y, 145)
})

test('a replaced send button requires fresh measurements even at the same position', async () => {
  const f = fixture()
  f.recover(); await tick()
  const replacement = { ...f.send }
  replacement.contains = node => node === replacement
  f.replaceSend(replacement)
  f.advance(100); await tick()
  assert.equal(f.sent.length, 0)
  f.advance(100); await tick()
  assert.equal(f.sent.length, 1)
})

test('send readiness times out with a specific reason and never repeatedly submits the same stopped reply', async () => {
  for (const condition of ['missing', 'hidden', 'disabled', 'covered', 'out-of-viewport', 'unstable']) {
    const f = fixture()
    if (condition === 'missing') f.showSend(false)
    if (condition === 'hidden') f.send.visible = false
    if (condition === 'disabled') f.send.disabled = true
    if (condition === 'covered') f.coverSend()
    if (condition === 'out-of-viewport') f.send.y = 900
    f.context.api.retryReplyByEditing(f.reply.id, 'stopped'); await tick()
    for (let i = 0; i < 30; i++) {
      if (condition === 'unstable') f.send.y += 1
      f.advance(100); await tick()
    }
    assert.equal(f.sent.length, 0, condition)
    const failure = f.events.find(event => event.reason === 'stopped-retry-failed')
    assert.equal(failure.step, 'submit', condition)
    assert.equal(failure.nativeEditControlState, condition)
    assert.equal(failure.nativeEditWaitMs, 3000)
    assert.equal(f.context.nativeEditRetry, null)
    assert.equal(f.context.safetyLeak.busy, false)
    assert.equal(f.pendingTimers(), 0)
    assert.equal(f.context.api.retryReplyByEditing(f.reply.id, 'stopped'), false)
    assert.equal(f.events.filter(event => event.reason === 'stopped-retry-edit-click').length, 1)
  }
})

test('changes during the send wait cancel recovery without clicking or overwriting the editor', async () => {
  for (const condition of ['path', 'generation', 'stop', 'native-stop', 'row', 'new-send', 'editor-text', 'cancel-edit', 'draft', 'generating', 'question']) {
    const f = fixture()
    f.send.disabled = true
    f.recover(); await tick()
    if (condition === 'path') f.context.location.pathname = '/a/chat/s/two'
    if (condition === 'generation') f.state.taskPromptGeneration++
    if (condition === 'stop') f.state.taskActive = false
    if (condition === 'native-stop') f.context.userStoppedAt = f.state.awaitingReplySince
    if (condition === 'row') f.row.key = 'another-user'
    if (condition === 'new-send') f.context.safetyLeak = { count: 0, busy: false, failedKey: null }
    if (condition === 'editor-text') f.editor.value += '\n用户补充的内容'
    if (condition === 'cancel-edit') f.closeEditor()
    if (condition === 'draft') f.composer.value = '用户的新草稿'
    if (condition === 'generating') f.startGenerating()
    if (condition === 'question') f.state.pendingQuestion = { id: 'pending' }
    const text = f.editor.value
    f.send.disabled = false
    await ready(f)
    assert.equal(f.sent.length, 0, condition)
    assert.equal(f.editor.value, text, condition)
    assert.equal(f.pendingTimers(), 0, condition)
    assert.equal(f.context.nativeEditRetry, null, condition)
  }
})

test('code examples and other platforms have no analysis recovery rule', () => {
  const f = fixture()
  f.reply.markdown = '```xml\n<analysis>示例</analysis>\n```'
  assert.equal(f.context.api.replyLeakKind('<analysis>示例</analysis>', f.reply), null)
  f.context.PAGE.nativeEdit = null
  assert.equal(f.context.api.replyLeakKind('<analysis>正文', f.reply), null)
})

// User screenshot 2026-11-03: the command sits inside the invoke tag, closed by a parameter tag that was never opened.
const malformedDsml = [
  '< | | DSML | | calls>',
  '< | | DSML | | invoke name="command">rg -n "^###? " README.md</ | | DSML | | parameter>',
  '< | | DSML | | parameter name="description" string="true">列出 README 所有标题</ | | DSML | | parameter>',
  '</ | | DSML | | invoke>',
  '</ | | DSML | | calls>'
].join('\n')

test('unreadable DSML in the answer clicks edit then send and resends the original message unchanged', async () => {
  const f = fixture(), original = f.editor.value
  f.reply.markdown = malformedDsml
  assert.equal(f.context.api.replyLeakKind(malformedDsml, f.reply), 'dsml')
  assert.equal(f.recover(), true)
  await ready(f)
  assert.deepEqual(f.events.filter(event => event.reason.endsWith('-click')).map(event => event.reason), ['dsml-leak-edit-click', 'dsml-leak-send-click'])
  assert.deepEqual(f.sent, [original])
  f.advance(200)
  assert.ok(f.events.some(event => event.reason === 'native-edit-retry'))
  assert.equal(f.state.lastCommandMessageId, null)
})

test('DSML in code or quotations, computer calls, and adapters without the rule are not retried', () => {
  const f = fixture()
  const quoted = { textContent: malformedDsml, parentElement: { closest: () => null } }
  f.reply.root = { textContent: '示例如下：\n' + malformedDsml, querySelectorAll: () => [quoted] }
  assert.equal(f.context.api.replyLeakKind(malformedDsml, f.reply), null)
  f.reply.root = null
  const computer = '<｜DSML｜invoke name="computer"><｜DSML｜parameter name="action" string="true">screenshot'
  assert.equal(f.context.api.replyLeakKind(computer, f.reply), null)
  f.context.PAGE.nativeEdit = { ...f.context.PAGE.nativeEdit, retryDsmlByEditing: false }
  assert.equal(f.context.api.replyLeakKind(malformedDsml, f.reply), null)
})

const embedSource = ts.createSourceFile('embed.ts', readFileSync(new URL('../src/main/embed.ts', import.meta.url), 'utf8'), ts.ScriptTarget.ES2022, true)
const embed = embedSource.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'ChatGptEmbed')
const scopedClickMembers = ['isScopedNativeClick', 'clickContinueGeneration', 'clickNativeEdit']
  .map(name => embed.members.find(node => node.name?.getText(embedSource) === name).getText(embedSource))
  .join('\n')
const Bridge = new Script(compile(`class Bridge { ${scopedClickMembers} }; Bridge`)).runInNewContext({ URL })

test('native clicks are scoped to an active DeepSeek task, current generation and current URL', () => {
  for (const condition of ['valid', 'stopped-retry', 'stopped-disabled', 'dsml-retry', 'dsml-disabled', 'server-unavailable-retry', 'server-unavailable-disabled', 'platform', 'generation', 'route', 'stopped', 'question', 'safety-disabled']) {
    const clicks = [], bridge = Object.assign(new Bridge(), {
      platform: { id: 'deepseek', page: { nativeEdit: { retryStoppedByEditing: true, retryDsmlByEditing: true, serverUnavailableRetry: { messages: ['服务器暂时不可用'], stepMs: 1000 } } }, allowedOriginPattern: /^https:\/\/chat\.deepseek\.com\// },
      interceptor: { enabled: true, taskFinishedAt: null, pendingQuestion: null }, taskPromptGeneration: 4,
      computerUseRecognitionEnabled: false,
      liveContents: () => ({ getURL: () => 'https://chat.deepseek.com/a/chat/s/one' }),
      clickAt: (...point) => clicks.push(point)
    })
    const event = { reason: 'analysis-leak-edit-click', taskPromptGeneration: 4, taskActive: true, awaitingReply: true,
      pagePath: '/a/chat/s/one', x: 15, y: 5 }
    if (condition === 'platform') bridge.platform.id = 'chatgpt'
    if (condition === 'generation') event.taskPromptGeneration++
    if (condition === 'route') event.pagePath = '/a/chat/s/two'
    if (condition === 'stopped') bridge.interceptor.taskFinishedAt = 1
    if (condition === 'question') bridge.interceptor.pendingQuestion = {}
    if (condition === 'safety-disabled') event.reason = 'safety-leak-edit-click'
    if (condition === 'stopped-retry' || condition === 'stopped-disabled') event.reason = 'stopped-retry-send-click'
    if (condition === 'stopped-disabled') bridge.platform.page.nativeEdit.retryStoppedByEditing = false
    if (condition === 'dsml-retry' || condition === 'dsml-disabled') event.reason = 'dsml-leak-send-click'
    if (condition === 'dsml-disabled') bridge.platform.page.nativeEdit.retryDsmlByEditing = false
    if (condition === 'server-unavailable-retry' || condition === 'server-unavailable-disabled') event.reason = 'server-unavailable-retry-send-click'
    if (condition === 'server-unavailable-disabled') bridge.platform.page.nativeEdit.serverUnavailableRetry = null
    bridge.clickNativeEdit(event)
    assert.equal(clicks.length, ['valid', 'stopped-retry', 'dsml-retry', 'server-unavailable-retry'].includes(condition) ? 1 : 0, condition)
  }

  for (const condition of ['valid', 'wrong-reason', 'disabled', 'generation', 'route', 'stopped', 'not-active', 'not-awaiting', 'question', 'wrong-origin']) {
    const clicks = [], bridge = Object.assign(new Bridge(), {
      platform: { id: 'deepseek', allowedOriginPattern: /^https:\/\/chat\.deepseek\.com\// },
      interceptor: { enabled: true, taskFinishedAt: null, pendingQuestion: null }, taskPromptGeneration: 4,
      liveContents: () => ({ getURL: () => condition === 'wrong-origin' ? 'https://example.com/a/chat/s/one' : 'https://chat.deepseek.com/a/chat/s/one' }),
      clickAt: (...point) => clicks.push(point)
    })
    const event = { reason: 'continue-clicked', taskPromptGeneration: 4, taskActive: true, awaitingReply: true,
      pagePath: '/a/chat/s/one', x: 15, y: 5 }
    if (condition === 'wrong-reason') event.reason = 'continue-unreachable'
    if (condition === 'disabled') bridge.interceptor.enabled = false
    if (condition === 'generation') event.taskPromptGeneration++
    if (condition === 'route') event.pagePath = '/a/chat/s/two'
    if (condition === 'stopped') bridge.interceptor.taskFinishedAt = 1
    if (condition === 'not-active') event.taskActive = false
    if (condition === 'not-awaiting') event.awaitingReply = false
    if (condition === 'question') bridge.interceptor.pendingQuestion = {}
    bridge.clickContinueGeneration(event)
    assert.equal(clicks.length, condition === 'valid' ? 1 : 0, `continue:${condition}`)
  }
})

test('DeepSeek edit button selector supports both legacy SVG and current icon-span user action rows without hashed classes', () => {
  const platformExports = {}
  new Script(compile(readFileSync(new URL('../src/shared/platforms.ts', import.meta.url), 'utf8'))).runInNewContext({
    exports: platformExports,
    require(name) {
      assert.equal(name, './types')
      return { isConversationId() { throw new Error('Unexpected conversation validation') } }
    }
  })
  const selector = platformExports.DEEPSEEK_PAGE.nativeEdit.buttonSelector
  const branches = selector.split(',').map(part => part.trim())
  assert.ok(branches.includes('.ds-button--icon:has(svg path[d^="M9.94076 1.34942"])'))
  assert.ok(branches.includes('.ds-button--icon:has(.ds-cross-fade) + .ds-button--icon[aria-disabled]:not(:has(.ds-cross-fade))'))
  assert.equal(/db183363|d4910adc|_78e0558|_3ec07d9|_008032c/.test(selector), false)
  assert.deepEqual(platformExports.DEEPSEEK_PAGE.nativeEdit.serverUnavailableRetry.stepMs, 1000)
  assert.ok(platformExports.DEEPSEEK_PAGE.nativeEdit.serverUnavailableRetry.messages.includes('服务器暂时不可用'))
})

function serverUnavailableFixture(errorText = '服务器暂时不可用', quotedSelector = null) {
  const f = fixture()
  const prevAssistant = { assistant: true, id: 'assistant-prev', markdown: '上一条回答' }
  const errorNode = { innerText: errorText, visible: true, children: [],
    closest: selector => quotedSelector && selector.split(',').map(part => part.trim()).includes(quotedSelector) ? errorNode : null }
  f.row.id = 'user-hash-53'
  f.row.key = '53'
  f.row.querySelectorAll = selector => selector === '*' ? [errorNode]
    : selector === f.context.PAGE.nativeEdit.editorSelector && f.context.findStopButton() === null && errorNode.editorOpen ? [f.editor] : []
  // Re-wire editor visibility cleanly with the base fixture's opened flag.
  const baseQueryAll = f.row.querySelectorAll
  const openedRef = { value: false }
  f.rows.length = 0
  f.rows.push(prevAssistant, f.row)
  f.context.lastAssistantId = () => prevAssistant.id
  f.context.queryAll = selectors => selectors.includes(f.context.PAGE.nativeEdit.rowSelector) ? f.rows
    : selectors.includes(f.context.PAGE.nativeEdit.editorSelector) && openedRef.value ? [f.editor] : []
  f.row.querySelectorAll = selector => selector === '*' ? [errorNode]
    : selector === f.context.PAGE.nativeEdit.editorSelector && openedRef.value ? [f.editor] : []
  let immediateReject = false
  const originalReport = f.context.report
  f.context.report = event => {
    if (event.reason === 'server-unavailable-retry-edit-click') openedRef.value = true
    if (event.reason === 'server-unavailable-retry-send-click') {
      openedRef.value = false
      f.sent.push(f.editor.value)
      f.events.push(event)
      if (!immediateReject) f.startGenerating()
      return
    }
    originalReport(event)
  }
  f.context.checkForCommand = () => f.context.api.retryServerUnavailable(f.row)
  f.setImmediateReject = value => { immediateReject = value }
  f.setError = text => { errorNode.innerText = text; errorNode.visible = !!text }
  f.errorNode = errorNode
  f.prevAssistant = prevAssistant
  f.baseQueryAll = baseQueryAll
  return f
}

test('server-unavailable retry edits and resends with +1s linear backoff across more than two attempts and resets on success', async () => {
  const f = serverUnavailableFixture()
  const expectedDelays = [1000, 2000, 3000, 4000]
  for (let i = 0; i < expectedDelays.length; i++) {
    const delay = expectedDelays[i]
    assert.equal(f.context.api.retryServerUnavailable(f.row), true)
    assert.equal(f.sent.length, i, `must wait ${delay} ms before attempt ${i + 1}`)
    f.advance(delay - 1); await tick()
    assert.equal(f.sent.length, i, `must not fire early on attempt ${i + 1}`)
    f.advance(1); await tick()
    await ready(f)
    assert.equal(f.sent.length, i + 1)
    assert.equal(f.events.filter(event => event.reason === 'server-unavailable-retry-detected').at(-1).delayMs, delay)
    assert.equal(f.events.filter(event => event.reason === 'server-unavailable-retry-detected').at(-1).attempt, i + 1)
    f.advance(200); await tick()
    assert.equal(f.context.focusReplyBaseline, f.prevAssistant.id, 'must preserve previous assistant turn as baseline')
    assert.equal(f.context.safetyLeak.count, 0, 'must not spend the safety/analysis retry budget')
    f.stopGenerating()
    f.advance(100)
  }
  assert.deepEqual(f.events.filter(event => event.reason.endsWith('-click')).slice(0, 2).map(event => event.reason),
    ['server-unavailable-retry-edit-click', 'server-unavailable-retry-send-click'])

  // Success resets backoff so a later server-unavailable notice starts at 1 s again.
  f.context.resetServerUnavailableRetry()
  assert.equal(f.context.api.retryServerUnavailable(f.row), true)
  f.advance(999); await tick()
  assert.equal(f.sent.length, 4)
  f.advance(1); await ready(f)
  assert.equal(f.sent.length, 5)
  assert.equal(f.events.filter(event => event.reason === 'server-unavailable-retry-detected').at(-1).delayMs, 1000)
  assert.equal(f.events.filter(event => event.reason === 'server-unavailable-retry-detected').at(-1).attempt, 1)
})

test('server-unavailable retry keeps backing off even when the server rejects before a Stop poll sees generation', async () => {
  const f = serverUnavailableFixture()
  f.setImmediateReject(true)
  assert.equal(f.context.api.retryServerUnavailable(f.row), true)
  f.advance(1000); await ready(f)
  assert.equal(f.sent.length, 1)
  // No Stop icon appeared; after 2 s the closed editor + notice resumes linear backoff at 2 s.
  for (let i = 0; i < 10; i++) { f.advance(200); await tick() }
  assert.equal(f.context.nativeEditRetry, null)
  assert.equal(f.context.safetyLeak.busy, false)
  assert.equal(f.events.some(event => event.reason === 'server-unavailable-retry-failed'), false)
  assert.equal(f.events.filter(event => event.reason === 'native-edit-unconfirmed').at(-1).delayMs, 2000)
  f.advance(1999); await tick()
  assert.equal(f.sent.length, 1)
  f.advance(1); await ready(f)
  assert.equal(f.sent.length, 2)
  assert.equal(f.events.filter(event => event.reason === 'server-unavailable-retry-detected').at(-1).delayMs, 2000)
})

test('server-unavailable ignores quoted/markdown/collapsible text, user Stop, drafts and assistant rows', async () => {
  for (const selector of ['pre', 'code', 'a', '.ds-markdown', '.ds-collapsible-text']) {
    const f = serverUnavailableFixture('服务器暂时不可用', selector)
    assert.equal(f.context.api.serverUnavailableError(f.row), '', selector)
    assert.equal(f.context.api.retryServerUnavailable(f.row), false, selector)
  }
  const f = serverUnavailableFixture('提示：如果遇到服务器暂时不可用请重试')
  assert.equal(f.context.api.serverUnavailableError(f.row), '')
  assert.equal(f.context.api.retryServerUnavailable(f.row), false)

  const stopped = serverUnavailableFixture()
  stopped.context.userStoppedAt = stopped.state.awaitingReplySince
  assert.equal(stopped.context.api.retryServerUnavailable(stopped.row), false)
  assert.equal(stopped.pendingTimers(), 0)

  const draft = serverUnavailableFixture()
  draft.composer.value = '正在输入'
  assert.equal(draft.context.api.retryServerUnavailable(draft.row), false)
  assert.equal(draft.context.serverUnavailableRetry.count, 0)
  assert.equal(draft.context.serverUnavailableRetry.failedKey, null)

  const assistant = serverUnavailableFixture()
  assert.equal(assistant.context.api.serverUnavailableError(assistant.prevAssistant), '')
  assert.equal(assistant.context.api.retryServerUnavailable(assistant.prevAssistant), false)
})
