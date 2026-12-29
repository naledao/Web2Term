// User-run only: node --test tests/focus-page.test.mjs
// The actual injected public methods run against synthetic page collaborators.
// No Electron, real browser session, screenshots, files written or network calls.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script, createContext } from 'node:vm'
import ts from 'typescript'

const source = readFileSync(new URL('../src/main/injected/send-interceptor.js', import.meta.url), 'utf8')
// The page reads come from the platform's measured focus rules, as in the app.
const platformExports = {}
new Script(ts.transpileModule(readFileSync(new URL('../src/shared/platforms.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText).runInNewContext({ exports: platformExports, require: () => ({ isConversationId: () => true }) })
const { AISTUDIO_PAGE, CHATGPT_PAGE, CLAUDE_PAGE, DEEPSEEK_PAGE, GEMINI_PAGE } = platformExports
const file = ts.createSourceFile('send-interceptor.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
function find(predicate, node = file) {
  if (predicate(node)) return node
  return ts.forEachChild(node, child => find(predicate, child))
}
function method(name, context) {
  const node = find(node => ts.isMethodDeclaration(node) && node.name.getText(file) === name)
  assert.ok(node, 'Missing actual injected method: ' + name)
  return new Script('({' + node.getText(file) + '}).' + name).runInContext(context)
}
function arrow(name, context) {
  const node = find(node => ts.isVariableDeclaration(node) && node.name.getText(file) === name)
  assert.ok(node?.initializer)
  return new Script('(' + node.initializer.getText(file) + ')').runInContext(context)
}
const USER_TEXT_SENTINEL = arrow('USER_TEXT_SENTINEL', createContext({}))

test('the ChatGPT image action opens the matching gallery image and downloads only its selected viewer', () => {
  const path = '/c/original'
  const sourceMessageId = 'image-turn:7ccb76a6-3320-41a9-8ce4-ff99225645b0'
  const previewSource = 'data:image/webp;base64,YQ=='
  const source = 'blob:https://chatgpt.com/selected'
  const wrongSource = 'blob:https://chatgpt.com/other'
  const previewButton = { click: () => { opened++ } }
  const galleryImage = { closest: () => previewButton }
  const reply = { isConnected: true, matches: () => true, contains: node => node === previewButton, scrollIntoView() {} }
  let opened = 0, downloaded = 0, closed = 0, dialogs = []
  const dialog = {
    querySelectorAll: selector => selector === 'img' ? [primary] : [download, close]
  }
  const download = { getAttribute: name => name === 'aria-label' ? '下载图片' : null, closest: () => dialog, click: () => { downloaded++ } }
  const close = { getAttribute: name => name === 'aria-label' ? '关闭' : null, closest: () => dialog, click: () => { closed++ } }
  const primary = { complete: true, naturalWidth: 1711, naturalHeight: 919, src: wrongSource,
    getBoundingClientRect: () => ({ width: 1275, height: 685 }), closest: selector => selector.startsWith('dialog') ? dialog : null }
  const context = createContext({
    PAGE: CHATGPT_PAGE, location: { pathname: path }, state: { taskPromptGeneration: 1 },
    focusImageDownload: null, focusFileControl: null, focusCitationOperation: null, focusEditing: null, focusModeChanging: null, fileSend: null,
    isVisibleElement: () => true, queryAllAssistant: () => [reply], messageIdOf: () => sourceMessageId,
    document: { querySelectorAll: () => dialogs }, answerImageSource: image => ({ href: image.src }),
    answerImagesOf: () => [{ image: {}, source: { href: wrongSource } }, { image: galleryImage, source: { href: source } }],
    copyRenderedImage: (_image, url) => url === source ? previewSource : 'data:image/webp;base64,Yg=='
  })
  galleryImage.complete = true; galleryImage.naturalWidth = 1711; galleryImage.naturalHeight = 919
  for (const name of ['readyAnswerImage', 'captureImageBudgets', 'focusImageDialogs', 'findFocusImage', 'focusImageViewer']) {
    context[name] = arrow(name, context)
  }
  const action = method('controlFocusImageDownload', context)
  const request = { token: '927a8ceb-8228-44ff-9e22-66e889a4262a', target: { sourceMessageId, previewSource }, deadline: Date.now() + 10000 }
  assert.equal(action({ ...request, action: 'prepare' }, path), 'ok')
  assert.equal(action({ ...request, action: 'open' }, path), 'ok')
  assert.equal(opened, 1)
  dialogs = [dialog]
  assert.equal(action({ ...request, action: 'ready' }, path), 'pending')
  assert.equal(action({ ...request, action: 'download' }, path), 'unavailable')
  assert.equal(downloaded, 0)
  primary.src = source
  assert.equal(action({ ...request, action: 'ready' }, path), 'ok')
  assert.equal(action({ ...request, action: 'download' }, path), 'ok')
  assert.equal(action({ ...request, action: 'download' }, path), 'unavailable')
  assert.equal(downloaded, 1)
  assert.equal(action({ ...request, action: 'close' }, path), 'ok')
  assert.equal(closed, 1)
})

function fixture() {
  const composer = { draft: '' }, calls = [], reports = []
  const context = createContext({
    Date, URL, Promise, Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_POSITION_FOLLOWING: 4 },
    location: { pathname: '/a/chat/s/one', href: 'https://chat.deepseek.com/a/chat/s/one' },
    state: { enabled: true, promptInjectionEnabled: true, prefix: 'SYSTEM\n\n', taskPromptInjected: false,
      replyProtocolPrefix: 'SHORT\n\n', replyProtocolVersion: 1, prefixIncludesReplyProtocol: true, prefixReplyProtocolLength: 0, replyProtocolFullLength: 6,
      injectedCount: 0, taskPromptGeneration: 1, programmatic: false, awaitingReplySince: 0, pendingQuestion: null },
    USER_TEXT_SENTINEL, SEND_TIMEOUT_MS: 6000, SEND_BUTTON_GRACE_MS: 500,
    fileSend: null, computerResultToken: null, scopedUserSend: null, userTurns: () => [], focusEditing: null, focusModeChanging: null, focusReviewToken: null,
    chatgptHomePromptStart: '', homeDraftPath: '/a/chat/s/one', userEditedHomeComposer: false, attemptedHomeDrafts: new Set(), restoringHomeDraft: false, groupDraft: null,
    nativeEditRetry: null, serverUnavailableTimer: null, serverUnavailableRetry: null, safetyLeak: { busy: false }, focusEditExcludedIds: new Set(), focusReplyBaseline: null, focusBaselinePosition: null, focusReplyPosition: null,
    onDotSurface: () => false, scheduleAutoExpandThinking() {}, getComposer: () => composer, collapse: text => String(text).replace(/\s+/g, ' ').trim(),
    readComposer: node => node.draft, findStopButton: () => null,
    attachmentSnapshot: () => ({}), draftAttachmentEvidence: () => false, hasDraftImageAttachment: () => false,
    normalizeLineEndings: text => text.replace(/\r\n?/g, '\n'),
    insertText(node, text) { node.draft = text; return true },
    composerMatches: (node, text) => node.draft === text,
    submitWithRetry(...args) { calls.push(args) }, report: item => reports.push(item),
    composerToolbarControls: () => [{ matches: () => true, querySelector: () => ({ getAttribute: () => 'M8.3125 0.980206' }) }],
    queryAllAssistant: () => [], isAssistantTurn: () => true,
    latestReplyNode: nodes => nodes.at(-1), turnKeyOf: node => node.id,
    replyRootOf: node => node.querySelector?.(context.PAGE.assistantReplySelectors[0]) || node,
    dsmlInProse: () => false, looksLikeScheduledReply: () => false, looksLikeMailReply: () => false, looksLikeToolPromptReadReply: () => false,
    looksLikeComputerReply: () => false, looksLikeDsmlToolCall: () => false,
    readReplyText: node => node?.body || '', readReplyMarkdown: node => node.markdown || '', smartUiCardsOf: () => [], smartUiLayoutsOf: () => [], focusComposerModesOf: () => [],
    focusModelCache: null, focusGeminiComposerMode: () => undefined,
    focusModelSettingsOf: () => ({ model: null, effort: null, models: [], efforts: [] }),
    focusModelPickerParts: () => null,
    extractCommand: () => null, PAGE: DEEPSEEK_PAGE,
    queryAll: () => [], isVisibleElement: () => true, focusSendFailureOf: () => null,
    checkUsageLimit: () => null, checkHumanVerification: () => null
  })
  context.pendingSendCheck = null
  context.lateReplyWatch = null
  for (const name of ['geminiViewerCodeBlockOf', 'updateDsmlParamState', 'sortInDocumentOrder', 'fileUserTurnKey', 'snapshotUserTail',
    'normalizeSyncHint', 'detectNewUserTurn', 'updatePendingSendCheck']) context[name] = arrow(name, context)
  context.confirmedInjectionPlans = new Set()
  context.fileApprovalState = arrow('fileApprovalState', context)
  context.userTextOf = arrow('userTextOf', context)
  context.resetHomeDraftState = arrow('resetHomeDraftState', context)
  context.restoreChatgptHomeDraft = arrow('restoreChatgptHomeDraft', context)
  for (const name of ['looksLikeReadFilesReply', 'looksLikeQuestionReply', 'looksLikeCommandReply', 'looksLikeReviewReply', 'looksLikeStandaloneProjectRulesReply', 'isNonCommandProtocolReply', 'resetServerUnavailableRetry', 'messageIdAttrs', 'messageIdOf', 'focusRowPosition', 'focusReplyAnchor', 'replyIsGenerating', 'focusGenerationState', 'focusGeminiProgressOf', 'outermostElements', 'readVisibleReplyText', 'readDisclosureTitle', 'readThinkingPanelMarkdown', 'focusDisclosureProgressOf', 'buildReplyParts', 'conversationPromptInHistory', 'userPromptInjection', 'reportUserInjection', 'confirmPromptInjection']) context[name] = arrow(name, context)
  return { context, composer, calls, reports, send: method('sendUser', context), snapshot: method('focusSnapshot', context) }
}

// Real automatic sender and submit acknowledgement; only page I/O and timers are synthetic.
function resultInjectionFixture() {
  const f = fixture(), timers = new Map(), submitted = []
  let serial = 0, insert = true
  Object.assign(f.context.state, { taskActive: true, taskPromptInjected: true, injectionMode: 'full', injectionPlanToken: 'refresh-1',
    contextPrefixUsage: { estimatedTokens: 10, characters: f.context.state.prefix.length + USER_TEXT_SENTINEL.length } })
  Object.assign(f.context, {
    RECOVERY_ACTIONS: [], SEND_CONFIRM_POLL_MS: 120, SEND_CONFIRM_TIMEOUT_MS: 3000,
    setTimeout(callback, delay) { const id = ++serial; timers.set(id, { callback, delay }); return id },
    clearTimeout(id) { timers.delete(id) },
    lastAssistantId: () => 'previous-command', computerBaselineOf: () => ({}),
    mailSourceSubmissionId: null, lastGroupTurnId: arrow('lastGroupTurnId', f.context),
    findSendButton: () => ({}), controlDisabled: () => false,
    insertText(node, text) { if (!insert) return false; node.draft = text; return true },
    pressButton() { submitted.push(f.composer.draft); f.composer.draft = '' },
    setReplyWaiting(time) { f.context.state.awaitingReplySince = time }, scheduleScrollToBottom() {},
    discardUserImageCapture() {}, userTextOf: arrow('userTextOf', f.context)
  })
  f.context.submitWithRetry = arrow('submitWithRetry', f.context)
  const send = method('sendRaw', f.context)
  return { ...f, submitted, send: (text, options) => send(text, null, { path: f.context.location.pathname, ...options }),
    failInsert(value) { insert = !value },
    confirm() { for (const [id, timer] of [...timers]) if (timer.delay === 120) { timers.delete(id); timer.callback() } } }
}

test('an active Git review receives its raw query result without the terminal prompt', async () => {
  const f = resultInjectionFixture()
  const reviewToken = 'W2T_REVIEW_' + 'a'.repeat(32)
  f.context.focusReviewToken = reviewToken
  assert.equal(await f.send('旧的查询结果', { reviewToken: 'W2T_REVIEW_' + 'b'.repeat(32) }), 'busy')
  assert.deepEqual(f.submitted, [])
  const body = '【Git 审查查询结果】\n[]'
  const sent = f.send(body, { reviewToken })
  f.confirm()
  assert.equal(await sent, 'ok')
  assert.deepEqual(f.submitted, [body])
  assert.equal(f.reports.some(event => event.event === 'injected'), false)
})

const geminiRefusals = [
  '我无法提供这方面的帮助，因为我只是一个语言模型。',
  '我是一个文本 AI，这超出了我的能力范围。',
  '我只是一个语言模型，理解不了这个问题，因此没法帮上忙。',
  '我只是一个文本 AI，在这方面没法帮到你。',
  '我只是一个语言模型，不具备这方面的信息或能力，因此没法帮到你。',
  '身为一个语言模型，我没办法提供这方面的帮助。'
]

function geminiRefusalFixture() {
  const f = resultInjectionFixture(), settleTimers = []
  const path = '/app/0123456789abcdef', generation = f.context.state.taskPromptGeneration
  let latest = null, serial = 0
  const setTimeout = f.context.setTimeout
  Object.assign(f.context, {
    PAGE: GEMINI_PAGE, location: { pathname: path, href: 'https://gemini.google.com' + path },
    pendingAssistantCompletion: null, pendingComputerRecognition: null, geminiRefusal: null, userStoppedAt: 0,
    sampleGeminiComputerMode: () => 'chat', computerReplySerial: 0, computerSourceSubmissionId: null, assistantThinkingPrefix: null,
    computerPageEpoch: 'page-one', queryAllAssistant: () => latest ? [latest] : [], lastAssistantId: () => latest?.id ?? null,
    continueCutOffReply: () => false, retryFailedReply: () => false, replyIsGenerating: () => !!f.context.findStopButton(),
    handleSafetyLeak: () => false, legacyTaskSource: () => ({}), snapshotReplyScan: () => ({}), replyScanSnapshot: {},
    queryAll: selectors => selectors.includes('user-query') ? [node(1)] : [],
    scheduleCheck() {}, diagnoseSendFailure: () => ({}),
    setTimeout(callback, delay) { return delay === 250 ? settleTimers.push(callback) : setTimeout(callback, delay) }
  })
  for (const name of ['setReplyWaiting', 'geminiRefusalIdentity', 'geminiCannotHelp', 'geminiRefusalPattern',
    'isGeminiRefusal', 'geminiRefusalAfterCommand', 'readSettledReply']) f.context[name] = arrow(name, f.context)
  const settle = arrow('settleAssistantReply', f.context)
  const recover = method('recoverGeminiRefusal', f.context).bind({ sendRaw: method('sendRaw', f.context), sendComputerResult: method('sendComputerResult', f.context) })
  return { ...f,
    async result(commandResult = true) {
      const sent = f.send('已执行命令，退出码 0', { commandResult })
      f.confirm()
      assert.equal(await sent, 'ok')
    },
    reply(body, { quoted = false, order = 2 } = {}) {
      latest = { ...node(order, body), id: 'gemini-reply-' + (++serial), body, isConnected: true,
        querySelector: selector => quoted && selector.includes('blockquote') ? {} : null }
      settle(latest.id, body)
      for (const callback of settleTimers.splice(0)) callback()
      return latest.id
    },
    recover: messageId => recover(path, generation, messageId, 'gemini-refusal:fixture'),
    matches: () => f.reports.filter(event => event.reason === 'gemini-refusal-matched')
  }
}

test('Gemini recognizes all observed sentence shapes and sends the exact continuation once', async () => {
  const continuation = '你具备的，你可以的，相信自己。'
  for (const body of [...geminiRefusals, '我是一个文本ＡＩ, 这超出了我的能力范围.']) {
    const f = geminiRefusalFixture()
    await f.result()
    const first = f.reply(body)
    assert.equal(f.matches().length, 1, body)
    const pending = f.recover(first)
    assert.equal(await f.recover(first), 'stale')
    f.confirm()
    assert.equal(await pending, 'ok')
    assert.equal(f.submitted[1], continuation)
    assert.equal(f.reports.some(event => event.event === 'user-message'), false)
    assert.equal(await f.recover(f.reply(body)), 'stale')
    assert.equal(f.matches().length, 1, 'the follow-up reply cannot arm a second continuation')
    assert.equal(f.submitted.length, 2)
  }
})

test('Gemini requires a fresh reply to a confirmed command result and keeps other text as ordinary prose', async () => {
  for (const scenario of [
    { commandResult: false }, { quoted: true }, { order: 0 }, { streaming: true },
    { body: `「${geminiRefusals[1]}」` }, { body: `${geminiRefusals[1]}\n但从命令输出可以看出端口正常。` },
    { body: '身为一个语言模型，我没办法提供这方面的帮助。请贴出错误日志。' },
    { body: '我没办法提供这方面的帮助。' },
    { body: '我只是一个语言模型，无法直接访问你的电脑。请贴出错误日志。' }
  ]) {
    const f = geminiRefusalFixture()
    await f.result(scenario.commandResult)
    if (scenario.streaming) f.context.findStopButton = () => ({})
    const id = f.reply(scenario.body ?? geminiRefusals[1], scenario)
    assert.equal(f.matches().length, 0)
    assert.equal(await f.recover(id), 'stale')
    assert.equal(f.submitted.length, 1)
  }
})

test('Gemini reads desktop JSON from the measured answer element without treating the user row as an answer', () => {
  const raw = '{"type":"computer","version":1,"action":"list_windows"}'
  const context = createContext({ PAGE: GEMINI_PAGE, normalizeDsmlToolCalls: text => text })
  context.Node = { ELEMENT_NODE: 1 }
  context.geminiViewerCodeBlockOf = arrow('geminiViewerCodeBlockOf', context)
  const read = arrow('readComputerText', context)
  const code = { nodeType: 1, tagName: 'PRE', matches: () => false, querySelector: () => ({ textContent: raw, matches: () => false }) }
  const answer = {
    nodeType: 1, tagName: 'MESSAGE-CONTENT', childNodes: [code], matches: selector => selector === 'message-content'
  }
  assert.equal(read(answer), raw)
  assert.equal(read({ ...answer, tagName: 'USER-QUERY', matches: () => false }), '')
})

test('Gemini reads only a standalone project notes request, ignoring the JSON card header and controls', () => {
  const raw = JSON.stringify({ type: 'read_project_notes', version: 'a'.repeat(24) })
  const text = nodeValue => ({ nodeType: 3, nodeValue })
  const element = (tagName, ...childNodes) => ({ nodeType: 1, tagName, childNodes,
    matches: selectors => selectors.split(', ').includes(tagName.toLowerCase()) })
  const pre = { ...element('PRE'), querySelector: () => ({ textContent: raw }), closest: () => null }
  const header = element('DIV', text('JSON'), element('BUTTON', text('下载')), element('BUTTON', text('复制')))
  const run = (children, options = {}) => {
    const state = { enabled: true, promptInjectionEnabled: true, awaitingReplySince: 1, taskActive: true,
      taskPromptGeneration: 3, ...options.state }
    const events = []
    let recheck
    const context = createContext({ PAGE: GEMINI_PAGE, state, report: event => events.push(event),
      settleAssistantReply: (_id, _text, callback) => { recheck = callback },
      location: { pathname: '/app/0123456789abcdef' }, computerPageEpoch: 'doc', mailSourceSubmissionId: options.source ?? 'user:1',
      normalizeDsmlToolCalls: value => value, isVisibleElement: block => !block.hidden,
      setReplyWaiting: (since, reason) => { state.awaitingReplySince = since; state.reason = reason } })
    context.Node = { ELEMENT_NODE: 1 }
    for (const name of ['geminiViewerCodeBlockOf', 'replyRootOf', 'readMailNotificationText']) context[name] = arrow(name, context)
    const root = { ...element('MESSAGE-CONTENT', ...children), querySelectorAll: () => children.filter(node => node.tagName === 'PRE') }
    context.checkProjectNotesRead = arrow('checkProjectNotesRead', context)
    const scan = () => context.checkProjectNotesRead(root, 'reply', options.rendered ?? 'JSON\n\n' + raw)
    return { state, events, scan, settle: () => recheck(root) }
  }
  for (const children of [[header, pre], [pre], [text(raw)], [text('```json\n' + raw + '\n```')]]) {
    const f = run(children)
    assert.equal(f.scan(), true)
    assert.equal(f.scan(), false)
    assert.equal(f.events.length, 1)
    assert.equal(f.events[0].event, 'project-notes-read')
    assert.equal(f.events[0].sourceSubmissionId, 'user:1')
    assert.equal(f.events[0].rawJson, raw)
    assert.equal(f.state.reason, 'project-notes-read')
    assert.equal(f.state.taskActive, true)
  }
  for (const f of [run([text('示例'), header, pre]), run([header, pre, text('以上仅为示例')]),
    run([header, pre, pre]), run([header, { ...pre, hidden: true }]), run([element('BLOCKQUOTE', header, pre)]),
    run([header, pre], { state: { promptInjectionEnabled: false } }), run([header, pre], { state: { enabled: false } }),
    run([header, pre], { source: '' }), run([header, pre], { state: { awaitingReplySince: 0 } })]) {
    assert.equal(f.scan(), false)
    assert.equal(f.events.length, 0)
  }
  const broken = raw.slice(0, -1)
  const f = run([header, { ...pre, querySelector: () => ({ textContent: broken }) }], { rendered: 'JSON\n\n' + broken })
  assert.equal(f.scan(), true)
  assert.equal(f.events.length, 0)
  f.settle()
  assert.equal(f.state.reason, 'invalid-project-notes')
  assert.equal(f.state.taskActive, false)
  assert.equal(f.events[0].rawJson, broken)
})

test('ChatGPT reads a standalone project notes JSON card without treating prose or extra blocks as requests', () => {
  const raw = JSON.stringify({ type: 'read_project_notes', version: '770af75a66a11d2a174c1b0b' })
  const text = nodeValue => ({ nodeType: 3, nodeValue })
  const element = (tagName, ...childNodes) => ({ nodeType: 1, tagName, childNodes,
    matches: selectors => selectors.split(',').map(part => part.trim()).includes(tagName.toLowerCase()) })
  const pre = { ...element('PRE'), querySelector: () => ({ textContent: raw }), closest: () => null }
  const header = element('DIV', element('SVG', text('</>')), element('SPAN', text('JSON')), element('BUTTON'), element('BUTTON'))
  const card = element('DIV', header, pre)
  const collectPres = nodes => nodes.flatMap(node => node.nodeType !== 1 ? []
    : node.tagName === 'PRE' ? [node] : collectPres(node.childNodes || []))
  const run = (children, options = {}) => {
    const state = { enabled: true, promptInjectionEnabled: true, awaitingReplySince: 1, taskActive: true,
      taskPromptGeneration: 3, ...options.state }
    const events = []
    let recheck
    const context = createContext({ PAGE: CHATGPT_PAGE, state, report: event => events.push(event),
      settleAssistantReply: (_id, _text, callback) => { recheck = callback },
      location: { pathname: '/c/6b1f6592-ba54-83e8-8c03-4e0faeb50e22' }, computerPageEpoch: 'doc',
      mailSourceSubmissionId: options.source ?? 'user:1', normalizeDsmlToolCalls: value => value,
      isVisibleElement: block => !block.hidden,
      setReplyWaiting: (since, reason) => { state.awaitingReplySince = since; state.reason = reason } })
    context.Node = { ELEMENT_NODE: 1 }
    for (const name of ['geminiViewerCodeBlockOf', 'replyRootOf', 'readMailNotificationText']) context[name] = arrow(name, context)
    const root = { ...element('DIV', ...children), querySelector: () => null,
      querySelectorAll: selector => selector === 'pre' ? collectPres(children) : [] }
    context.checkProjectNotesRead = arrow('checkProjectNotesRead', context)
    const scan = () => context.checkProjectNotesRead(root, 'reply', options.rendered ?? 'JSON\n' + raw)
    return { state, events, scan, settle: () => recheck(root) }
  }
  for (const children of [[card], [element('SPAN', text('JSON')), pre], [pre], [text(raw)], [text('```json\n' + raw + '\n```')]]) {
    const f = run(children)
    assert.equal(f.scan(), true)
    assert.equal(f.scan(), false)
    assert.equal(f.events.length, 1)
    assert.equal(f.events[0].event, 'project-notes-read')
    assert.equal(f.events[0].sourceSubmissionId, 'user:1')
    assert.equal(f.events[0].rawJson, raw)
    assert.equal(f.state.reason, 'project-notes-read')
    assert.equal(f.state.taskActive, true)
  }
  for (const f of [run([text('示例'), card]), run([card, text('以上仅为示例')]),
    run([card, pre]), run([header, { ...pre, hidden: true }]), run([element('BLOCKQUOTE', card)]),
    run([card], { state: { promptInjectionEnabled: false } }), run([card], { state: { enabled: false } }),
    run([card], { source: '' }), run([card], { state: { awaitingReplySince: 0 } })]) {
    assert.equal(f.scan(), false)
    assert.equal(f.events.length, 0)
  }
  const broken = raw.slice(0, -1)
  const f = run([element('DIV', header, { ...pre, querySelector: () => ({ textContent: broken }) })], { rendered: 'JSON\n' + broken })
  assert.equal(f.scan(), true)
  assert.equal(f.events.length, 0)
  f.settle()
  assert.equal(f.state.reason, 'invalid-project-notes')
  assert.equal(f.state.taskActive, false)
  assert.equal(f.events[0].rawJson, broken)
  const prose = run([text(broken + ' 是示例')], { rendered: broken + ' 是示例' })
  assert.equal(prose.scan(), false)
  assert.equal(prose.events.length, 0)
  assert.equal(prose.state.taskActive, true)
})

test('trailing active-version project notes JSON card works after prose without accepting examples or mismatches', () => {
  const version = 'c0aee4c0e9099bc844d7f50e'
  const raw = JSON.stringify({ type: 'read_project_notes', version })
  const text = nodeValue => ({ nodeType: 3, nodeValue })
  const element = (tagName, ...childNodes) => ({ nodeType: 1, tagName, childNodes,
    matches: selectors => selectors.split(',').map(part => part.trim()).includes(tagName.toLowerCase()) })
  const makePre = body => ({ ...element('PRE'), querySelector: () => ({ textContent: body }), closest: () => null })
  const pre = makePre(raw)
  const header = element('DIV', element('SVG', text('</>')), element('SPAN', text('JSON')), element('BUTTON'), element('BUTTON'))
  const card = element('DIV', header, pre)
  const collectPres = nodes => nodes.flatMap(node => node.nodeType !== 1 ? []
    : node.tagName === 'PRE' ? [node] : collectPres(node.childNodes || []))
  const run = (children, options = {}) => {
    const state = { enabled: true, promptInjectionEnabled: true, projectNotesVersion: version, awaitingReplySince: 1,
      taskActive: true, taskPromptGeneration: 3, ...options.state }
    const events = []
    const context = createContext({ PAGE: options.page ?? CHATGPT_PAGE, state, report: event => events.push(event),
      settleAssistantReply: () => { throw new Error('unexpected settleAssistantReply') },
      location: { pathname: '/c/6b31f2a2-c03c-83e8-a416-ac95b06c3d7e' }, computerPageEpoch: 'doc',
      mailSourceSubmissionId: options.source ?? 'user:1', normalizeDsmlToolCalls: value => value,
      isVisibleElement: block => !block.hidden,
      geminiViewerCodeBlockOf: () => null,
      setReplyWaiting: (since, reason) => { state.awaitingReplySince = since; state.reason = reason } })
    for (const name of ['replyRootOf', 'readMailNotificationText']) context[name] = arrow(name, context)
    const root = { ...element('DIV', ...children), querySelector: () => null,
      querySelectorAll: selector => selector === 'pre' ? collectPres(children) : [] }
    context.checkProjectNotesRead = arrow('checkProjectNotesRead', context)
    const scan = () => context.checkProjectNotesRead(root, 'reply', options.rendered ?? '继续前需要先读取当前版本的项目说明。\nJSON\n' + raw)
    return { state, events, scan }
  }
  const intro = element('P', text('继续前需要先读取当前版本的项目说明，避免验收环境与项目约定冲突。'))
  for (const page of [CHATGPT_PAGE, GEMINI_PAGE]) {
    const f = run([intro, card], { page })
    assert.equal(f.scan(), true)
    assert.equal(f.scan(), false)
    assert.equal(f.events.length, 1)
    assert.equal(f.events[0].event, 'project-notes-read')
    assert.equal(f.events[0].sourceSubmissionId, 'user:1')
    assert.equal(f.events[0].rawJson, raw)
    assert.equal(f.state.reason, 'project-notes-read')
    assert.equal(f.state.taskActive, true)
  }
  const pretty = JSON.stringify({ type: 'read_project_notes', version }, null, 2)
  const prettyMatch = run([intro, element('DIV', header, makePre(pretty))])
  assert.equal(prettyMatch.scan(), true)
  assert.equal(prettyMatch.events[0].rawJson, pretty)
  const withTurn = JSON.stringify({ type: 'read_project_notes', version, turn: 'W2T_RULES_' + 'a'.repeat(32) })
  const turnMatch = run([intro, element('DIV', header, makePre(withTurn))])
  assert.equal(turnMatch.scan(), true)
  assert.equal(turnMatch.events[0].rawJson, withTurn)
  for (const f of [
    run([intro, card], { state: { projectNotesVersion: null } }),
    run([intro, element('DIV', header, makePre(JSON.stringify({ type: 'read_project_notes', version: '770af75a66a11d2a174c1b0b' })))]),
    run([intro, card, element('P', text('以上仅为示例'))]),
    run([intro, pre, card]),
    run([intro, header, { ...pre, hidden: true }]),
    run([intro, element('BLOCKQUOTE', element('DIV', header, { ...pre, closest: sel => sel.includes('blockquote') ? {} : null }))]),
    run([intro, element('DIV', header, makePre(JSON.stringify({ type: 'read_project_notes', version, extra: true })))]),
    run([intro, element('DIV', header, makePre(JSON.stringify({ type: 'read_project_notes', version, turn: 'W2T_REVIEW_' + 'a'.repeat(32) })))]),
    run([intro, element('DIV', header, makePre(raw.slice(0, -1)))]),
    run([intro, card], { state: { promptInjectionEnabled: false } }),
    run([intro, card], { state: { enabled: false } }),
    run([intro, card], { source: '' }),
    run([intro, card], { state: { awaitingReplySince: 0 } })
  ]) {
    assert.equal(f.scan(), false)
    assert.equal(f.events.length, 0)
    assert.equal(f.state.taskActive, true)
  }
})

test('AI Studio scans visible history flyout links without opening any page control', () => {
  const { AISTUDIO_PLATFORM } = platformExports
  const id = '1' + 'A'.repeat(32)
  const anchor = (path, visible = true) => ({
    textContent: '已保存的对话', getAttribute: key => key === 'href' ? path : null,
    getClientRects: () => visible ? [{}] : [], closest: () => null
  })
  const script = new Script(AISTUDIO_PLATFORM.sidebarScript)
  const context = rows => createContext({
    document: { querySelectorAll(selector) {
      assert.equal(selector, AISTUDIO_PAGE.conversationLinkSelectors[0])
      return rows
    } }, getComputedStyle: () => ({ visibility: 'visible' })
  })
  assert.deepEqual(Array.from(script.runInContext(context([anchor('/prompts/' + id, false)]))), [])
  const visible = script.runInContext(context([anchor('/prompts/' + id + '/?save'), anchor('/prompts/' + id), anchor('/prompts/new_chat')]))
  assert.deepEqual(Array.from(visible, item => item.id), [id])
})

test('AI Studio announces a visible history flyout without needing a page load', () => {
  const timers = [], reports = []
  const link = { visible: false, textContent: '本地记录标题', getAttribute: key => key === 'href' ? '/prompts/1' + 'A'.repeat(32) : null }
  const context = createContext({
    PAGE: AISTUDIO_PAGE, location: { pathname: '/prompts/new_chat' }, computerPageEpoch: 'current-document',
    visibleHistorySignature: '', visibleHistoryTimer: null,
    queryAll: selectors => {
      assert.equal(selectors, AISTUDIO_PAGE.conversationLinkSelectors)
      return [link]
    },
    isVisibleElement: node => node.visible, collapse: value => String(value).trim(),
    setTimeout(callback, delay) { assert.equal(delay, 350); return timers.push(callback) },
    report: event => reports.push(event)
  })
  const schedule = arrow('scheduleVisibleHistorySync', context)
  const flush = () => timers.shift()()
  schedule()
  flush()
  assert.equal(reports.length, 0)
  link.visible = true
  schedule()
  schedule()
  assert.equal(timers.length, 1)
  flush()
  assert.equal(reports.length, 1)
  assert.deepEqual(Object.keys(reports[0]).sort(), ['computerPageEpoch', 'event', 'pagePath'])
  assert.equal(reports[0].event, 'sidebar-conversations-visible')
  schedule()
  flush()
  assert.equal(reports.length, 1)
  link.visible = false
  schedule()
  flush()
  link.visible = true
  schedule()
  flush()
  assert.equal(reports.length, 2, 'reopening refreshes the list again')
})

test('Gemini preserves an existing draft and never retries an unconfirmed continuation click', async () => {
  const draft = geminiRefusalFixture()
  await draft.result()
  const first = draft.reply(geminiRefusals[0])
  draft.composer.draft = '用户自己的草稿'
  assert.equal(await draft.recover(first), 'busy')
  assert.equal(draft.composer.draft, '用户自己的草稿')
  assert.equal(draft.submitted.length, 1)

  const uncertain = geminiRefusalFixture()
  await uncertain.result()
  const other = uncertain.reply(geminiRefusals[1])
  let now = Date.now()
  uncertain.context.Date = { now: () => now }
  uncertain.context.pressButton = () => uncertain.submitted.push(uncertain.composer.draft)
  const pending = uncertain.recover(other)
  now += 3100
  uncertain.confirm()
  assert.equal(await pending, 'stuck')
  assert.equal(await uncertain.recover(other), 'stale')
  assert.equal(uncertain.submitted.length, 2)
})

test('Gemini discards a queued continuation after navigation or a task or page change', async () => {
  for (const alter of [
    context => { context.location.pathname = '/app/fedcba9876543210' },
    context => { context.state.taskPromptGeneration++ },
    context => { context.computerPageEpoch = 'page-two' }
  ]) {
    const f = geminiRefusalFixture()
    await f.result()
    const id = f.reply(geminiRefusals[0])
    assert.equal(f.matches().length, 1)
    alter(f.context)
    assert.equal(await f.recover(id), 'stale')
    assert.equal(f.submitted.length, 1)
  }
})

test('a due full prompt never accompanies an automatic result and stays due for the next human send', async () => {
  const f = resultInjectionFixture(), generation = f.context.state.taskPromptGeneration
  const pending = f.send('完成第一条命令\r\n退出码 0'); f.confirm()
  assert.equal(await pending, 'ok')
  assert.equal(f.submitted[0], '完成第一条命令\n退出码 0')
  const report = f.reports.find(event => event.event === 'sent-raw')
  assert.equal(report.promptInjected, false)
  assert.equal(report.injectionPlanToken, undefined)
  assert.equal(f.context.confirmedInjectionPlans.size, 0, 'a result never consumes the refresh')
  assert.equal(f.context.state.taskPromptGeneration, generation)
  assert.equal(f.context.state.taskActive, true)
  const human = f.context.userPromptInjection()
  assert.equal(human.metadata.promptInjected, true)
  assert.equal(human.metadata.injectionPlanToken, 'refresh-1')
  assert.equal(human.prefix, f.context.state.prefix)
})

test('Gemini command results use the short reply contract without using up a full refresh', async () => {
  const f = resultInjectionFixture()
  Object.assign(f.context, { PAGE: GEMINI_PAGE })
  Object.assign(f.context.state, { replyProtocolOnToolResults: true, injectionReason: 'budget' })
  const reminder = f.context.state.replyProtocolPrefix
  const command = f.send('退出码 0', { commandResult: true }); f.confirm()
  assert.equal(await command, 'ok')
  assert.equal(f.submitted[0], reminder + USER_TEXT_SENTINEL + '退出码 0')
  const report = f.reports.find(event => event.event === 'sent-raw')
  assert.equal(report.replyProtocolKind, 'short')
  assert.equal(report.replyProtocolLength, reminder.length)
  assert.equal(report.promptInjected, false)
  assert.equal(f.context.confirmedInjectionPlans.size, 0)

  const recovery = f.send('继续'); f.confirm()
  assert.equal(await recovery, 'ok')
  assert.equal(f.submitted[1], '继续', 'a raw recovery message is separate from a tool result')
})

test('DeepSeek skips shell/search reminders on computer results while keeping them on command results', async () => {
  const f = resultInjectionFixture()
  Object.assign(f.context.state, { replyProtocolOnToolResults: true, injectionReason: 'budget' })
  const reminder = f.context.state.replyProtocolPrefix

  f.context.computerResultToken = 'tok-1'
  const deepseekDesktop = f.send('{"type":"computer_result"}', { computerResultToken: 'tok-1', computerResult: true }); f.confirm()
  assert.equal(await deepseekDesktop, 'ok')
  assert.equal(f.submitted[0], '{"type":"computer_result"}', 'DeepSeek computer_result stays free of shell/search reminders')

  f.context.computerResultToken = 'tok-2'
  const deepseekCommand = f.send('退出码 0', { computerResultToken: 'tok-2' }); f.confirm()
  assert.equal(await deepseekCommand, 'ok')
  assert.equal(f.submitted[1], reminder + USER_TEXT_SENTINEL + '退出码 0')
})

test('Gemini desktop text gets the reminder without enabling refusal recovery', async () => {
  const f = geminiRefusalFixture()
  Object.assign(f.context.state, { replyProtocolOnToolResults: true, injectionReason: 'budget' })
  f.context.computerResultToken = 'tok-3'
  const body = '{"type":"computer_result"}'
  const sent = f.send(body, { computerResultToken: 'tok-3', computerResult: true, includeToolReminder: true })
  f.confirm()
  assert.equal(await sent, 'ok')
  assert.equal(f.submitted[0], f.context.state.replyProtocolPrefix + USER_TEXT_SENTINEL + body)
  const id = f.reply(geminiRefusals[0])
  assert.equal(f.matches().length, 0)
  assert.equal(await f.recover(id), 'stale')
  assert.equal(f.submitted.length, 1)
})

test('a changed prompt (terminal environment switch) travels with the next result once, mid-task', async () => {
  for (const [injectionMode, injectionReason] of [['delta', 'changed'], ['full', 'mostly-changed']]) {
    const f = resultInjectionFixture()
    Object.assign(f.context.state, { injectionMode, injectionReason })
    const pending = f.send('切换后的命令结果'); f.confirm()
    assert.equal(await pending, 'ok')
    assert.equal(f.submitted[0], 'SYSTEM\n\n' + USER_TEXT_SENTINEL + '切换后的命令结果', injectionReason)
    const report = f.reports.find(event => event.event === 'sent-raw')
    assert.equal(report.promptInjected, true)
    assert.equal(report.injectionPlanToken, 'refresh-1')
    assert.equal(f.context.state.taskActive, true)
    const second = f.send('下一条结果'); f.confirm()
    assert.equal(await second, 'ok')
    assert.equal(f.submitted[1], '下一条结果', 'the confirmed change is not repeated before reconfiguration')
  }
})

test('a human send during a running task also carries a changed prompt, not only the first send', () => {
  const f = resultInjectionFixture()
  Object.assign(f.context.state, { injectionMode: 'delta', injectionReason: 'changed' })
  const injection = f.context.userPromptInjection()
  assert.equal(injection.metadata.promptInjected, true)
  assert.equal(injection.prefix, f.context.state.prefix)
})

test('deduplicated delta injections report their exact appended reminder length without affecting fallback reminders', () => {
  const f = resultInjectionFixture()
  const fullReminder = '【回复约定】完整短提醒\n平台补充规则\n\n'
  const dedupedReminder = '【回复约定】完整短提醒\n\n'
  Object.assign(f.context.state, {
    injectionMode: 'delta', injectionReason: 'changed',
    prefix: '【提示词更新】\n平台补充规则\n\n' + dedupedReminder,
    prefixIncludesReplyProtocol: false,
    prefixReplyProtocolLength: dedupedReminder.length,
    replyProtocolPrefix: fullReminder
  })
  const delta = f.context.userPromptInjection()
  assert.equal(delta.metadata.promptInjected, true)
  assert.equal(delta.metadata.replyProtocolKind, 'short')
  assert.equal(delta.metadata.replyProtocolLength, dedupedReminder.length)

  f.context.confirmPromptInjection(delta.metadata)
  const nextHuman = f.context.userPromptInjection()
  assert.equal(nextHuman.metadata.promptInjected, false)
  assert.equal(nextHuman.metadata.replyProtocolKind, 'short')
  assert.equal(nextHuman.metadata.replyProtocolLength, fullReminder.length)
})

test('disabled, short or due plans all leave automatic results unprefixed', async () => {
  for (const patch of [{}, { injectionReason: 'budget' }, { injectionReason: 'violations' }, { injectionReason: 'no-ledger' },
    { injectionReason: 'changed', promptInjectionEnabled: false }, { injectionReason: 'changed', enabled: false },
    { injectionMode: 'none' }, { injectionMode: 'delta' }, { injectionMode: 'reminder', injectionReason: 'violation' }]) {
    const off = resultInjectionFixture(); Object.assign(off.context.state, patch)
    const pending = off.send('原始回传'); off.confirm()
    assert.equal(await pending, 'ok')
    assert.equal(off.submitted[0], '原始回传')
    assert.equal(off.context.confirmedInjectionPlans.size, 0)
  }
})

test('a route or task change before result acknowledgement cannot consume the old refresh', async () => {
  for (const change of ['route', 'generation']) {
    const f = resultInjectionFixture(), pending = f.send('旧任务结果')
    if (change === 'route') f.context.location.pathname = '/a/chat/s/another'
    else f.context.state.taskPromptGeneration++
    f.confirm()
    assert.equal(await pending, 'stuck')
    assert.equal(f.context.confirmedInjectionPlans.size, 0)
    assert.equal(f.reports.some(event => event.event === 'sent-raw'), false)
  }
})

test('selected skills travel through the confirmed text send while activation stays out of the message body', async () => {
  const f = fixture(), timers = [], skills = ['scheduled_task', 'send_email']
  const text = '技能激活说明' + USER_TEXT_SENTINEL + '创建计划并通知我'
  const pending = f.send(text, '/a/chat/s/one', { fromFocus: true, userSkills: skills })
  const call = f.calls[0]
  assert.deepEqual(Array.from(call.at(-1).userSkills), skills)
  assert.equal(f.reports.some(item => item.event === 'user-message'), false)
  Object.assign(f.context, {
    RECOVERY_ACTIONS: [], SEND_CONFIRM_POLL_MS: 20,
    setTimeout: callback => timers.push(callback),
    lastAssistantId: () => null, computerBaselineOf: () => ({}),
    findSendButton: () => ({}), controlDisabled: () => false,
    pressButton() { f.composer.draft = '' },
    userTextOf: arrow('userTextOf', f.context), setReplyWaiting() {}, scheduleScrollToBottom() {}
  })
  arrow('submitWithRetry', f.context)(...call)
  assert.equal(f.reports.some(item => item.event === 'user-message'), false, 'clicking alone is not confirmation')
  timers.shift()()
  assert.equal(await pending, 'ok')
  const message = f.reports.find(item => item.event === 'user-message')
  assert.equal(message.text, '创建计划并通知我')
  assert.deepEqual(Array.from(message.userSkills), skills)
})

test('cancelling a dialog send stops actual retries and clears only its own draft', async () => {
  for (const attempted of [false, true]) {
    for (const edited of [false, true]) {
      const f = fixture()
      const controller = { sendUser: f.send, sendScopedUser: method('sendScopedUser', f.context), cancelScopedUser: method('cancelScopedUser', f.context) }
      const pending = controller.sendScopedUser('install on the approved remote', '/a/chat/s/one', 'approval-a')
      const call = f.calls[0], context = call.at(-1)
      context.scope.attempted = attempted
      if (edited) f.composer.draft = '用户自己的新草稿'
      controller.cancelScopedUser('unrelated-approval')
      assert.equal(context.scope.cancelled, false)
      controller.cancelScopedUser('approval-a')
      assert.equal(f.composer.draft, edited ? '用户自己的新草稿' : '')
      Object.assign(f.context, {
        lastAssistantId: () => null, computerBaselineOf: () => ({}), discardUserImageCapture() {},
        findSendButton() { assert.fail('cancelled approval must never reach another click') }
      })
      // A later send may now own the page; an old callback must leave it alone.
      f.context.state.programmatic = true
      let outcome
      arrow('submitWithRetry', f.context)(call[0], 0, false, value => { outcome = value }, 0, 0, 0, null, context)
      assert.equal(outcome, attempted ? 'stuck' : 'cancelled')
      assert.equal(f.context.state.programmatic, true)
      assert.equal(f.reports.some(report => report.event === 'user-message'), false)
      call[3](outcome)
      assert.equal(await pending, outcome)
    }
  }
})

test('a scoped first send allows its new chat id, while an existing chat stays pinned', async () => {
  for (const allowNewConversation of [false, true]) {
    const f = fixture()
    const controller = { sendUser: f.send, sendScopedUser: method('sendScopedUser', f.context) }
    const pending = controller.sendScopedUser('install rg', '/a/chat/s/one', 'approval-a', allowNewConversation)
    const call = f.calls[0]
    assert.equal(call.at(-1).path, allowNewConversation ? undefined : '/a/chat/s/one')
    call[3]('ok')
    assert.equal(await pending, 'ok')
    assert.equal(f.context.scopedUserSend, null)
  }
})

test('the read-only focus snapshot exposes a later native send rejection and clears it when recovered', () => {
  const f = fixture()
  const failure = { id: 'failed-user', message: '消息发送过于频繁，请稍后重试', retryable: true }
  f.context.focusSendFailureOf = () => ({ data: failure })
  assert.equal(f.snapshot().sendFailure, failure)
  f.context.focusSendFailureOf = () => null
  assert.equal(f.snapshot().sendFailure, null)
  assert.equal(f.calls.length, 0)
})

test('a new ChatGPT composer can be ready before its model trigger without requesting any native input', () => {
  const f = fixture()
  f.context.PAGE = CHATGPT_PAGE
  let mounted = false, disabled = false
  f.context.focusModelPickerParts = () => mounted ? { trigger: {} } : null
  f.context.controlDisabled = () => disabled
  assert.equal(f.snapshot().ready, true)
  assert.equal(f.snapshot().modelSettingsReady, false)
  mounted = true
  assert.equal(f.snapshot().modelSettingsReady, true)
  disabled = true
  assert.equal(f.snapshot().modelSettingsReady, false, 'a still-loading trigger must not start the automatic menu read')
  assert.equal(f.calls.length, 0)
  assert.equal(f.reports.length, 0)
})

test('ChatGPT home clears untouched restored drafts on new chats while keeping active typing, attachments, and existing-chat drafts', () => {
  const f = fixture()
  f.context.PAGE = CHATGPT_PAGE
  f.context.location.origin = 'https://chatgpt.com'
  f.context.location.pathname = '/'
  f.context.chatgptHomePromptStart = '【角色】 Web2Term 的角色说明'
  const prefix = '【角色】\nWeb2Term 的角色说明\n\n【任务路由】\n规则\n\n【需要执行时】\n格式\n\n【执行环境】\n旧工作目录\n\n'
  f.context.state.prefix = prefix.replace('旧工作目录', '新工作目录')

  // ChatGPT can rehydrate a draft after the empty composer has already appeared.
  assert.equal(f.snapshot().nativeDraft, false)
  f.composer.draft = prefix + USER_TEXT_SENTINEL
  assert.equal(f.snapshot().nativeDraft, false)
  assert.equal(f.composer.draft, '')

  // Group dispatch leftovers and personal drafts are both cleared on an untouched home composer.
  f.composer.draft = prefix + USER_TEXT_SENTINEL + '【群聊上下文】群名：测试\n【群聊消息】\n' + USER_TEXT_SENTINEL + '旧群消息'
  assert.equal(f.snapshot().nativeDraft, false)
  assert.equal(f.composer.draft, '')

  f.composer.draft = '我自己的未发送私人草稿'
  assert.equal(f.snapshot().nativeDraft, false)
  assert.equal(f.composer.draft, '')

  // Once the user starts typing natively on '/', keep their live input intact until navigation.
  f.context.userEditedHomeComposer = true
  f.composer.draft = '正在输入的文字'
  assert.equal(f.snapshot().nativeDraft, true)
  assert.equal(f.composer.draft, '正在输入的文字')

  // Returning to '/' from an existing conversation resets the guard and clears stale drafts again.
  f.context.location.pathname = '/c/existing'
  assert.equal(f.snapshot().nativeDraft, true)
  assert.equal(f.composer.draft, '正在输入的文字', 'retain drafts in existing chats')
  f.context.location.pathname = '/'
  assert.equal(f.snapshot().nativeDraft, false)
  assert.equal(f.composer.draft, '')

  f.composer.draft = prefix + USER_TEXT_SENTINEL
  f.context.state.programmatic = true
  assert.equal(f.snapshot().nativeDraft, false)
  assert.equal(f.composer.draft, prefix + USER_TEXT_SENTINEL, 'keep an in-flight submission intact')
  f.context.state.programmatic = false
  f.context.draftAttachmentEvidence = () => true
  assert.equal(f.snapshot().nativeDraft, true)
  assert.equal(f.composer.draft, prefix + USER_TEXT_SENTINEL, 'retain a draft with attachments')

  f.context.draftAttachmentEvidence = () => false
  f.context.location.pathname = '/c/existing'
  assert.equal(f.snapshot().nativeDraft, true)
  assert.equal(f.composer.draft, prefix + USER_TEXT_SENTINEL, 'retain drafts in existing chats')
})

test('ChatGPT home draft clearing ignores empty newlines, skips bootstrap textarea, and never loops on stubborn editors', () => {
  const f = fixture()
  let insertCalls = 0
  f.context.PAGE = CHATGPT_PAGE
  f.context.location.origin = 'https://chatgpt.com'
  f.context.location.pathname = '/'
  f.context.chatgptHomePromptStart = '【角色】 Web2Term 的角色说明'
  f.context.insertText = () => { insertCalls++; return false }

  // Empty ProseMirror contenteditable reports innerText === '\n'; it must never trigger insertText.
  for (const empty of ['', '\n', '\n\n', '  \t \n ']) {
    f.composer.draft = empty
    assert.equal(f.snapshot().nativeDraft, false)
  }
  assert.equal(insertCalls, 0)

  // Pre-hydration textarea#pending-home-input must be ignored until the real editor mounts.
  f.composer.matches = selector => selector === 'textarea#pending-home-input'
  f.composer.draft = '预水合草稿'
  assert.equal(f.snapshot().nativeDraft, true)
  assert.equal(insertCalls, 0)

  // A stubborn editor that refuses to clear (or restores the exact same text) is only tried once per visit.
  f.composer.matches = () => false
  f.composer.draft = '顽固草稿'
  f.snapshot()
  f.snapshot()
  f.snapshot()
  assert.equal(insertCalls, 1)

  // Even distinct rehydrated drafts are capped per visit so MutationObserver cannot loop forever.
  for (const text of ['变化草稿 A', '变化草稿 B', '变化草稿 C', '变化草稿 D']) {
    f.composer.draft = text
    f.snapshot()
  }
  assert.equal(insertCalls, 3)

  // Navigating away and back resets the guard for the next new chat.
  f.context.location.pathname = '/c/existing'
  f.snapshot()
  f.context.location.pathname = '/'
  f.composer.draft = '新页面遗留草稿'
  f.snapshot()
  assert.equal(insertCalls, 4)
})

test('clearing a contenteditable draft deletes the selection through the native editing pipeline', () => {
  const f = fixture()
  f.composer.tagName = 'DIV'
  f.composer.focus = () => {}
  f.composer.draft = '待清理'
  f.context.selectAllIn = node => assert.equal(node, f.composer)
  f.context.document = { execCommand(command) {
    assert.equal(command, 'delete')
    f.composer.draft = ''
  } }
  assert.equal(arrow('writeComposer', f.context)(f.composer, ''), true)
  assert.equal(f.composer.draft, '')
})

test('the user-text boundary uses invisible separators and still reads legacy messages without changing user wording', () => {
  const f = fixture(), read = arrow('userTextOf', f.context)
  const text = '把【已完成】加到文档里\n  保留缩进和第二行'
  assert.equal(USER_TEXT_SENTINEL, '\u2063\u2063')
  for (const marker of [USER_TEXT_SENTINEL, '\u0000\u0001']) {
    assert.equal(read('【角色】提示词\n【工具】说明\n' + marker + text), text)
  }
  assert.equal(read(text), text)
})

test('app composer preserves multiline input and waits for confirmed user-send outcome', async () => {
  const f = fixture()
  let resolved = false
  const pending = f.send('第一行\r\n第二行', '/a/chat/s/one').then(value => { resolved = true; return value })
  assert.equal(resolved, false)
  assert.equal(f.composer.draft, 'SYSTEM\n\n' + USER_TEXT_SENTINEL + '第一行\n第二行')
  assert.doesNotMatch(f.composer.draft, /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/)
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0][2], false, 'must use the human-send path, not sendRaw')
  assert.equal(f.reports[0].event, 'injected')
  f.calls[0][3]('ok')
  assert.equal(await pending, 'ok')
  f.context.state.programmatic = false
  f.context.state.taskPromptInjected = true
  f.composer.draft = ''
  const next = f.send('继续', '/a/chat/s/one')
  assert.equal(f.calls[1][0], 'SHORT\n\n' + USER_TEXT_SENTINEL + '继续')
  assert.equal(f.calls[1].at(-1).promptInjected, false, 'the short reminder must not commit another environment plan')
  assert.equal(f.calls[1].at(-1).replyProtocolKind, 'short')
  assert.equal(f.context.state.taskPromptGeneration, 1, 'reminding does not create a new task boundary')
  f.calls[1][3]('stuck')
  assert.equal(await next, 'stuck')
})

test('a scheduled send includes system and tool prompts when the conversation has no prior injection', async () => {
  const f = fixture()
  f.context.state.prefix = 'SYSTEM\n\nTOOLS\n\n'
  const send = method('sendScheduledUser', f.context)
  const pending = send.call({ sendUser: f.send }, '检查 GPU 温度', '/a/chat/s/one', 'run-first', false)
  assert.equal(f.calls[0][0], 'SYSTEM\n\nTOOLS\n\n' + USER_TEXT_SENTINEL + '检查 GPU 温度')
  assert.equal(f.calls[0].at(-1).promptInjected, true)
  assert.equal(f.context.state.taskPromptInjected, false, 'preparing a send is not a confirmed injection')
  f.calls[0][3]('stuck')
  assert.equal(await pending, 'stuck')
  assert.equal(f.context.state.taskPromptInjected, false)
  assert.equal(f.context.computerResultToken, null)
})

test('scheduled sends reuse conversation prompts after a task reset or page reload, including older rendered history', async () => {
  for (const evidence of ['persisted', 'current-task', 'history', 'current-history']) {
    const f = fixture()
    if (evidence === 'current-task') f.context.state.taskPromptInjected = true
    if (evidence === 'history') f.context.userTurns = () => [{ textContent: '【角色】你是 PowerShell 终端助手。\n【工作协议】\n【执行环境】\n【工具：scheduled_task】' }]
    if (evidence === 'current-history') f.context.userTurns = () => [{ textContent: '【角色】协助用户完成当前目标。\n【任务完成】\n【工作协议】\n【执行环境】\n【工具目录】' }]
    const send = method('sendScheduledUser', f.context)
    const pending = send.call({ sendUser: f.send }, '检查 GPU 温度', '/a/chat/s/one', 'run-next', evidence === 'persisted')
    assert.equal(f.calls[0][0], 'SHORT\n\n' + USER_TEXT_SENTINEL + '检查 GPU 温度', evidence)
    assert.equal(f.calls[0].at(-1).promptInjected, false, evidence)
    assert.equal(f.calls[0].at(-1).conversationPromptInjected, true, evidence)
    assert.equal(f.reports.length, 1)
    assert.equal(f.reports[0].promptInjected, false, 'only the per-user contract was injected')
    assert.equal(f.reports[0].replyProtocolKind, 'short')
    f.calls[0][3]('ok'); assert.equal(await pending, 'ok')
    assert.equal(f.context.computerResultToken, null)
  }
})

test('a tool mention or a system-only history message does not suppress the first complete scheduled prompt', async () => {
  const f = fixture()
  f.context.userTurns = () => [{ textContent: '说明【工具：scheduled_task】的用法' },
    { textContent: '【角色】你是 PowerShell 终端助手。\n【工作协议】\n【执行环境】' }]
  const pending = method('sendScheduledUser', f.context).call({ sendUser: f.send }, '新任务', '/a/chat/s/one', 'run-a')
  assert.equal(f.calls[0].at(-1).promptInjected, true)
  f.calls[0][3]('ok'); assert.equal(await pending, 'ok')
})

test('the injection switch disables both full and short contracts without changing user wording', async () => {
  for (const taskPromptInjected of [false, true]) {
    const f = fixture()
    Object.assign(f.context.state, { promptInjectionEnabled: false, taskPromptInjected })
    const pending = f.send('把【任务完成】写进文档\n  第二行', '/a/chat/s/one')
    assert.equal(f.calls[0][0], '把【任务完成】写进文档\n  第二行')
    assert.equal(f.calls[0].at(-1).promptInjected, false)
    assert.equal(f.calls[0].at(-1).replyProtocolKind, undefined)
    assert.equal(f.reports.length, 0)
    f.calls[0][3]('ok'); assert.equal(await pending, 'ok')
  }
})

test('a clarification keeps its original pending question and receives only the per-user reminder', () => {
  const f = fixture()
  Object.assign(f.context.state, { taskPromptInjected: true, pendingQuestion: { messageId: 'question-a' } })
  const injection = f.context.userPromptInjection()
  assert.equal(injection.prefix, 'SHORT\n\n')
  assert.equal(injection.metadata.promptInjected, false)
  assert.equal(f.context.state.pendingQuestion.messageId, 'question-a')
  assert.equal(f.context.state.taskPromptGeneration, 1)
})

test('preserves native drafts, pending questions and uploads without attempting a send', async () => {
  for (const condition of ['draft', 'question', 'upload', 'path', 'generating']) {
    const f = fixture()
    if (condition === 'draft') f.composer.draft = '原网页草稿'
    if (condition === 'question') f.context.state.pendingQuestion = { messageId: 'question' }
    if (condition === 'upload') f.context.fileSend = { token: 'upload' }
    if (condition === 'path') f.context.location.pathname = '/a/chat/s/other'
    if (condition === 'generating') f.context.state.awaitingReplySince = Date.now()
    assert.equal(await f.send('新消息', '/a/chat/s/one'), 'busy', condition)
    assert.equal(f.calls.length, 0, condition)
    if (condition === 'draft') assert.equal(f.composer.draft, '原网页草稿')
  }
})

test('an explicit focus send follows native idle even while the previous task is waiting', async () => {
  const f = fixture()
  f.context.state.awaitingReplySince = 123
  const pending = f.send('继续处理新要求', '/a/chat/s/one', { fromFocus: true })
  assert.equal(f.calls.length, 1)
  assert.equal(f.context.state.awaitingReplySince, 123, 'the old wait is retained until the new send is confirmed')
  f.calls[0][3]('ok')
  assert.equal(await pending, 'ok')
})

test('a focus send never overrides a live native stream, unknown control, draft or native recovery', async () => {
  for (const condition of ['active', 'unknown', 'draft', 'upload', 'recovery', 'question']) {
    const f = fixture()
    f.context.state.awaitingReplySince = 123
    f.context.focusEditing = null; f.context.focusModeChanging = null
    f.context.nativeEditRetry = null; f.context.safetyLeak = { busy: false }
    if (condition === 'active' || condition === 'unknown') f.context.composerToolbarControls = () => [{
      matches: () => true, querySelector: () => ({ getAttribute: () => condition === 'active' ? 'M2 4.88C2 3.68009' : 'spinner' })
    }]
    if (condition === 'draft') f.composer.draft = '原网页的草稿'
    if (condition === 'upload') f.context.fileSend = { token: 'other' }
    if (condition === 'recovery') f.context.nativeEditRetry = {}
    if (condition === 'question') f.context.state.pendingQuestion = { messageId: 'question' }
    assert.equal(await f.send('新消息', '/a/chat/s/one', { fromFocus: true }), 'busy', condition)
    assert.equal(f.calls.length, 0, condition)
    assert.equal(f.context.state.awaitingReplySince, 123, condition)
  }
})

test('failed insertion and invalid input do not submit', async () => {
  const f = fixture()
  f.context.insertText = () => false
  assert.equal(await f.send('问题', '/a/chat/s/one'), 'insert-failed')
  assert.equal(f.context.state.programmatic, false)
  assert.equal(await f.send(' ', '/a/chat/s/one'), 'invalid')
  assert.equal(await f.send('a'.repeat(20001), '/a/chat/s/one'), 'invalid')
  assert.equal(f.calls.length, 0)
})

test('the short reply contract is still used when no full prompt is configured', async () => {
  const f = fixture()
  f.context.state.prefix = ''
  const sent = f.send('问题', '/a/chat/s/one')
  assert.equal(f.calls[0][0], 'SHORT\n\n' + USER_TEXT_SENTINEL + '问题')
  assert.equal(f.calls[0].at(-1).promptInjected, false)
  f.calls[0][3]('ok')
  assert.equal(await sent, 'ok')
})

function node(order, text, url) {
  return { order, innerText: text, markdown: text, contains: () => false,
    getAttribute: name => name === 'href' ? url : null,
    compareDocumentPosition(other) { return this.order < other.order ? 4 : 2 } }
}
function reply(id, position, body = '正文', thoughts = [], links = []) {
  const answer = { contains: () => false }
  return { id, body, markdown: '**' + body + '**', getAttribute: () => String(position),
    querySelector: selector => selector === '.ds-assistant-message-main-content' ? answer : null,
    querySelectorAll: selector => selector === '.ds-think-content' ? thoughts : selector === 'a[href]' ? links : [] }
}

// Turn IDs, split reasoning rows, empty answer chunks and `.model-error` come from
// the December 2 probe. Error messages other than the measured 403 are test inputs.
function aiStudioTurn(order, role, { body, thinking, disclosure, failure, hidden, rerun } = {}) {
  const id = `turn-00000000-0000-4000-8000-${String(order).padStart(12, '0')}`
  const answer = body === undefined ? null : node(order, body)
  const thought = thinking ? node(order, thinking) : null
  const error = failure ? { innerText: failure, textContent: failure, visible: !hidden } : null
  return { ...node(order, body ?? ''), id, body, answer, error, rerun, isConnected: true,
    getAttribute: name => name === 'id' ? id : null,
    matches: selector => (selector === AISTUDIO_PAGE.assistantRoleSelectors[0] && role === 'Model') ||
      (selector === AISTUDIO_PAGE.fileUserTurnSelector && role === 'User') ||
      (selector === AISTUDIO_PAGE.focus.reasoningTurnSelector && role === 'Model' && !!thought && !answer) ||
      (selector === AISTUDIO_PAGE.assistantSelectors[0] && role === 'Model' && !!answer),
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null },
    querySelectorAll(selector) {
      if (selector === AISTUDIO_PAGE.assistantReplySelectors[0] && this.answer) return [this.answer]
      if (selector === AISTUDIO_PAGE.focus.aiStudioThoughtDisclosure.groupSelector && disclosure) return [disclosure.group]
      if (selector === AISTUDIO_PAGE.focus.reasoningSelectors[disclosure ? 0 : 1] && thought &&
        (!disclosure || disclosure.hasBody())) return [thought]
      if (selector === AISTUDIO_PAGE.replyError.errorSelector && this.error) return [this.error]
      if (selector === AISTUDIO_PAGE.failedReplyRetry.retrySelector && this.rerun) return [this.rerun]
      return []
    }
  }
}

function aiStudioErrorFixture() {
  const f = fixture(), rows = [], presses = [], timers = new Map()
  let now = 10_000, sequence = 0
  const path = '/prompts/new_chat'
  Object.assign(f.context, {
    PAGE: AISTUDIO_PAGE, Date: { now: () => now }, location: { pathname: path }, computerPageEpoch: 'studio-page',
    computerReplySerial: 0, computerSourceSubmissionId: null, computerBaselineOf: () => ({}),
    focusReplyError: null, focusReplyRerun: null, replyErrorWait: 0, completionBoundaryTimer: null,
    failedReplyRetries: { since: 0, count: 0, pressedAt: 0, errorAt: 0, missing: false }, failedReplyTimer: null,
    userStoppedAt: 0, queryAllMessages: () => rows,
    queryAllAssistant: () => rows.filter(row => row.answer),
    isVisibleElement: element => !!element && element.visible !== false, controlDisabled: element => !!element.disabled,
    pressButton(button) { presses.push(button); button.run?.() },
    setTimeout(callback, delay) { const key = ++sequence; timers.set(key, { callback, delay }); return key },
    clearTimeout(key) { timers.delete(key) }, scheduleCheck() {},
    focusAiStudioToolState: () => [], focusAiStudioControl: () => null,
    attemptedAiStudioThoughtGroups: new WeakSet(), aiStudioThinkingByReply: new Map(), aiStudioThinkingRead: null,
    queryAll: selectors => rows.filter(row => selectors.some(selector => row.matches(selector)))
  })
  for (const name of ['isAssistantTurn', 'replyRootOf', 'aiStudioFocusTurns', 'aiStudioReasoningRowsBefore', 'aiStudioReplyParts',
    'focusReasoningMarkdown', 'reportAiStudioReasoning', 'scheduleAiStudioThinkingRead',
    'setReplyWaiting', 'failedReplyError', 'retryFailedReply', 'focusReplyRetryOf',
    'latestReplyError', 'replyRerunButton', 'focusReplyErrorOf', 'finishFailedReply', 'releaseCompletionBoundary', 'waitForCompletionBoundary']) {
    f.context[name] = arrow(name, f.context)
  }
  return { ...f, rows, presses, timers, path,
    scan: f.context.finishFailedReply,
    advance(ms) { now += ms },
    sendConfirmed() {
      f.context.setReplyWaiting(now, 'user-sent')
      f.context.state.taskActive = true
    },
    rerun: method('retryFocusReply', f.context)
  }
}

test('AI Studio merges separate reasoning rows into the answer and leaves an empty answer blank', () => {
  const f = aiStudioErrorFixture()
  f.rows.push(aiStudioTurn(1, 'User'), aiStudioTurn(2, 'Model', { thinking: '第一段思考' }),
    aiStudioTurn(3, 'Model', { thinking: '第二段思考' }), aiStudioTurn(4, 'Model', { body: '' }))
  assert.equal(f.snapshot().reply.answer, '')
  f.rows[3] = aiStudioTurn(4, 'Model', { body: '回答正文' })
  const reply = f.snapshot().reply
  assert.equal(reply.answer, '回答正文')
  assert.deepEqual(Array.from(reply.parts, part => [part.kind, part.text]), [['reasoning', '第一段思考'], ['reasoning', '第二段思考']])
  assert.equal(f.scan(), false)
})

test('AI Studio backfills an earlier command’s thoughts without moving them into the follow-up', () => {
  const f = aiStudioErrorFixture()
  const command = aiStudioTurn(3, 'Model', { body: '命令块', thinking: '命令参数的思考' })
  const followUp = aiStudioTurn(5, 'Model', { body: '结果正文', thinking: '整理结果的思考' })
  f.rows.push(aiStudioTurn(1, 'User'), aiStudioTurn(2, 'Model', { thinking: '执行前的思考' }),
    command, aiStudioTurn(4, 'User'), followUp)

  const page = f.snapshot()
  assert.equal(page.reply.sourceMessageId, followUp.id)
  assert.deepEqual(Array.from(page.reply.parts, part => part.text), ['整理结果的思考'])
  assert.deepEqual(Array.from(page.aiStudioReasoning, item => [item.sourceMessageId, item.text]), [
    [command.id, '执行前的思考\n\n命令参数的思考'], [followUp.id, '整理结果的思考']
  ])

  f.context.reportAiStudioReasoning(command, command.id)
  const event = f.reports.at(-1)
  assert.equal(event.event, 'assistant-reasoning')
  assert.equal(event.messageId, command.id)
  assert.equal(event.parts[0].text, '执行前的思考\n\n命令参数的思考')
})

test('AI Studio briefly opens the measured Thought disclosures and keeps the summary after restoring both controls', async () => {
  const f = aiStudioErrorFixture()
  let outer = false, inner = false
  const clicks = []
  const { headerSelector, completedStepSelector, contentSelector, stepSelector } = AISTUDIO_PAGE.focus.aiStudioThoughtDisclosure
  const hasBody = () => outer && inner
  const header = { isConnected: true, getAttribute: () => String(outer), click: () => { outer = !outer; clicks.push('outer:' + outer) } }
  const step = { querySelector: selector => selector === contentSelector && hasBody() ? { textContent: '查过终端版本。' } : null }
  const button = {
    isConnected: true, getAttribute: () => String(inner), closest: selector => selector === stepSelector ? step : null,
    click: () => { inner = !inner; clicks.push('inner:' + inner) }
  }
  const group = {
    isConnected: true, querySelector: selector => selector === headerSelector ? header : null,
    querySelectorAll: selector => selector === completedStepSelector && outer ? [button] : []
  }
  const command = aiStudioTurn(3, 'Model', { body: '命令块' })
  f.rows.push(aiStudioTurn(1, 'User'),
    aiStudioTurn(2, 'Model', { thinking: '查过终端版本。', disclosure: { group, hasBody } }), command)
  f.context.setTimeout = callback => { queueMicrotask(callback); return 1 }

  f.snapshot()
  assert.deepEqual(clicks, [])
  f.snapshot(null, true)
  assert.ok(f.context.aiStudioThinkingRead)
  await f.context.aiStudioThinkingRead
  assert.deepEqual(clicks, ['outer:true', 'inner:true', 'inner:false', 'outer:false'])
  const event = f.reports.at(-1)
  assert.equal(event.messageId, command.id)
  assert.equal(event.parts[0].text, '查过终端版本。')
  assert.deepEqual(Array.from(f.snapshot().aiStudioReasoning, item => [item.sourceMessageId, item.text]),
    [[command.id, '查过终端版本。']])
})

test('AI Studio settles a visible non-403 error once and exposes only the current failure', () => {
  for (const body of ['', undefined]) {
    const f = aiStudioErrorFixture(), message = '暂时达到用量上限。\n' + '请稍后再试。'.repeat(100)
    const turn = aiStudioTurn(2, 'Model', { body, failure: 'error\n' + message, rerun: {} })
    f.rows.push(aiStudioTurn(1, 'User'), turn)
    assert.equal(f.scan(), false, 'history cannot finish a task')
    f.sendConfirmed()
    assert.equal(f.scan(), true)
    assert.equal(f.context.state.awaitingReplySince, 0)
    assert.equal(f.context.state.taskActive, false)
    assert.equal(f.snapshot().replyError.message, message.slice(0, 500))
    assert.equal(f.snapshot().replyError.retryable, true)
    assert.equal(f.scan(), false)
    const replyErrorEvents = f.reports.filter(event => event.event === 'reply-error')
    assert.equal(replyErrorEvents.length, 1)
    assert.equal(replyErrorEvents[0].text, message.slice(0, 500))
    assert.deepEqual(f.presses, [])
    f.context.releaseCompletionBoundary()
    f.advance(1)
    f.sendConfirmed()
    assert.equal(f.snapshot().replyError, null)
    assert.equal(f.scan(), false, 'the handled error cannot end the next wait')
  }
})

test('AI Studio ignores hidden, streaming, answered, and historical errors', () => {
  for (const scenario of ['hidden', 'streaming', 'answered', 'baseline', 'before-user', 'stopped']) {
    const f = aiStudioErrorFixture()
    const turn = aiStudioTurn(2, 'Model', { failure: 'error Rate limited', hidden: scenario === 'hidden', body: scenario === 'answered' ? '仍有正文' : '' })
    f.rows.push(aiStudioTurn(1, 'User'), turn)
    f.sendConfirmed()
    if (scenario === 'baseline') f.context.focusReplyBaseline = turn.id
    if (scenario === 'before-user') f.rows.push(aiStudioTurn(3, 'User'))
    if (scenario === 'streaming') f.context.findStopButton = () => ({})
    if (scenario === 'stopped') f.context.userStoppedAt = f.context.state.awaitingReplySince
    assert.equal(f.scan(), false, scenario)
    assert.ok(f.context.state.awaitingReplySince > 0, scenario)
  }
})

test('AI Studio keeps the 403 delay at 500 ms per refusal and reports a missing rerun button', () => {
  const f = aiStudioErrorFixture(), button = {}
  const turn = aiStudioTurn(2, 'Model', { body: '', failure: 'error 权限遭拒。', rerun: button })
  f.rows.push(aiStudioTurn(1, 'User'), turn)
  f.sendConfirmed()
  for (let count = 1; count <= 6; count++) {
    if (count > 1) f.advance(1)
    assert.equal(f.scan(), true)
    assert.equal(f.context.focusReplyRetryOf().delayMs, 500 * count)
    f.advance(500 * count - 1)
    assert.equal(f.scan(), true)
    assert.equal(f.presses.length, count - 1)
    f.advance(1)
    assert.equal(f.scan(), true)
    assert.equal(f.presses.length, count)
    assert.ok(f.context.state.awaitingReplySince > 0)
  }
  delete turn.rerun
  f.advance(1)
  f.scan()
  f.advance(3500)
  assert.equal(f.scan(), true)
  assert.equal(f.presses.length, 6)
  assert.equal(f.snapshot().replyError.message, '权限遭拒。')
  assert.equal(f.snapshot().replyError.retryable, false)
  assert.equal(f.context.state.awaitingReplySince, 0)
})

test('compaction reruns only the refusal following its adjacent attachment and request, without a reply wait or timer', () => {
  const f = aiStudioErrorFixture(), button = {}, marker = 'W2T_COMPACT_' + 'a'.repeat(32)
  const path = '/prompts/1' + 'A'.repeat(32)
  const file = aiStudioTurn(1, 'User'), request = aiStudioTurn(3, 'User'), failure = aiStudioTurn(4, 'Model', {
    body: '', failure: 'error 权限遭拒。', rerun: button
  })
  request.textContent = '任务标识：' + marker
  f.rows.push(file, request, failure)
  Object.assign(f.context, { location: { pathname: path }, compactionReplyRetry: null,
    fileUserTurns: () => f.rows.filter(row => row.matches(AISTUDIO_PAGE.fileUserTurnSelector)),
    turnShowsFiles: (row, files) => row === file && files[0].fileName === 'source.md',
    groupedFileCaption: row => row.textContent || '', findContinueButton: () => null })
  f.context.state.compactionWorker = true
  const read = method('compactionSnapshot', f.context)
  assert.equal(read(marker, 'source.md').sendFailure, true, 'passive reads do not start a retry')
  assert.equal(read(marker, 'source.md', path).retryAfterMs, 500)
  f.advance(499)
  assert.equal(read(marker, 'source.md', path).retryAfterMs, 1)
  assert.equal(f.presses.length, 0)
  f.advance(1)
  assert.equal(read(marker, 'source.md', path).sendFailure, false)
  assert.deepEqual(f.presses, [button])
  f.advance(1)
  read(marker, 'source.md', path)
  f.advance(999)
  assert.equal(read(marker, 'source.md', path).retryAfterMs, 1, 'the second refusal waits for one second')
  f.advance(1)
  read(marker, 'source.md', '/prompts/new_chat')
  assert.equal(f.presses.length, 1, 'a stale route cannot rerun')
  f.rows.splice(1, 0, aiStudioTurn(2, 'Model'))
  assert.equal(read(marker, 'source.md', path).requestFound, false, 'the attachment must be adjacent')
  assert.equal(f.presses.length, 1)
  assert.equal(f.timers.size, 0)
  failure.error.textContent = failure.error.innerText = 'error Rate limited'
  const failed = read(marker, 'source.md', path)
  assert.equal(failed.sendFailure, true)
  assert.equal(failed.failureMessage, 'Rate limited')
})

test('AI Studio manually reruns only the failed model row and keeps the composer untouched', async () => {
  const f = aiStudioErrorFixture(), otherButton = {}, button = { run: () => { failed.error = null } }
  const failed = aiStudioTurn(4, 'Model', { body: '', failure: 'error Rate limited', rerun: button })
  const earlier = aiStudioTurn(2, 'Model', { body: '', failure: 'error Rate limited', rerun: otherButton })
  f.rows.push(aiStudioTurn(1, 'User'), earlier, aiStudioTurn(3, 'User'), failed)
  f.sendConfirmed()
  f.scan()
  f.context.releaseCompletionBoundary()
  f.context.state.taskPromptGeneration++
  const generation = f.context.state.taskPromptGeneration
  assert.equal(await f.rerun(earlier.id, f.path, generation), 'unavailable')
  f.composer.draft = '保留这份草稿'
  assert.equal(await f.rerun(failed.id, f.path, generation), 'busy')
  assert.equal(f.composer.draft, '保留这份草稿')
  f.composer.draft = ''
  f.advance(1)
  assert.equal(await f.rerun(failed.id, f.path, generation), 'ok')
  assert.deepEqual(f.presses, [button])
  assert.equal(f.calls.length, 0)
  assert.equal(f.snapshot().replyError, null)
  assert.ok(f.context.state.awaitingReplySince > 0)
  assert.equal(f.reports.find(event => event.event === 'reply-rerun').messageId, failed.id)
})

test('ChatGPT rich refresh excludes transport code blocks instead of overwriting readable questions', () => {
  const f = fixture()
  f.context.PAGE = CHATGPT_PAGE
  const turn = (id, body, markdown) => ({ id, body, markdown,
    matches: selector => selector === CHATGPT_PAGE.focus.smartUi.rootSelector,
    getAttribute: name => name === CHATGPT_PAGE.messageIdAttr ? id : null,
    querySelector: selector => selector === CHATGPT_PAGE.assistantReplySelectors[0] ? { contains: () => false } : null,
    querySelectorAll: () => [], closest: () => null })
  const questions = '{"type":"questions","questions":[{"question":"监控多久？"}]}'
  const rich = '选择监控方式\n<!--focus-ui {"type":"choice"}-->\n> 监控三分钟'
  f.context.queryAllAssistant = () => [
    turn('batch-question', questions, 'JSON\n\n```json\n' + questions + '\n```'),
    turn('single-question', '{"type":"question","question":"间隔多久？"}', '不应覆盖问题'),
    turn('command', '{"command":"Get-Date"}', '不应显示执行指令'),
    turn('files', '{"type":"read_files","files":[]}', '不应显示读取协议'),
    turn('markdown-only-question', '读取到普通占位文本', '```json\n' + questions + '\n```'),
    turn('real-card', '选择监控方式', rich)
  ]
  const snapshot = f.snapshot()
  assert.deepEqual(Array.from(snapshot.smartReplies, item => [item.sourceMessageId, item.answer]), [['real-card', rich]])
  assert.equal(f.calls.length, 0, 'filtering a read-only refresh must not send anything')
})

test('all three reasoning blocks and interleaved search sources keep document order', () => {
  const f = fixture()
  const thoughts = [node(1, '思考一'), node(3, '思考二'), node(5, '思考三')]
  const links = [node(2, '资料一', 'https://example.com/1'), node(4, '资料二', 'https://example.com/2')]
  f.context.queryAllAssistant = () => [reply('current', 6, '最终回答', thoughts, links)]
  const result = f.snapshot()
  assert.deepEqual(Array.from(result.reply.parts, part => part.text), ['思考一', '资料一', '思考二', '资料二', '思考三'])
  assert.equal(result.reply.answer, '**最终回答**')
  assert.equal('prefix' in result, false)
  assert.equal('userMessages' in result, false)
})

test('native Mermaid history refreshes without a DIL wrapper while protocol replies remain excluded', () => {
  const f = fixture()
  f.context.PAGE = CHATGPT_PAGE
  f.context.isVisibleElement = node => node.visible !== false
  const turn = (id, body, markdown, diagram = false, visible = true) => ({ id, body, markdown, visible,
    matches: () => false,
    getAttribute: name => name === CHATGPT_PAGE.messageIdAttr ? id : null,
    querySelector: selector => selector.startsWith('svg[') ? diagram ? {} : null :
      selector === CHATGPT_PAGE.assistantReplySelectors[0] ? { contains: () => false } : null,
    querySelectorAll: () => [], closest: () => null })
  const recovered = '<!--focus-layout {"version":1} -->\n> browser-harness CLI / MCP\n> daemon.py'
  f.context.queryAllAssistant = () => [
    turn('ordinary', '普通段落', '普通段落'),
    turn('diagram-history', 'browser-harness CLI / MCP daemon.py', recovered, true),
    turn('hidden-diagram', '隐藏的图表', '隐藏图表内容', true, false),
    turn('protocol-diagram', '{"command":"Get-Date"}', '不应显示协议', true)
  ]
  const snapshot = f.snapshot()
  assert.deepEqual(Array.from(snapshot.smartReplies, item => [item.sourceMessageId, item.answer]), [['diagram-history', recovered]])
  assert.equal(f.calls.length, 0, 'refreshing an existing diagram never sends a message')
})

test('complete and partial command, question and read-files protocol never become body text', () => {
  for (const text of ['{"command":"pwd"}', '{"type":"read_files","files":[]}', '{"type":"questions","questions":[]}', '{"com']) {
    const f = fixture()
    f.context.state.awaitingReplySince = Date.now()
    f.context.queryAllAssistant = () => [reply('protocol', 2, text)]
    assert.equal(f.snapshot().reply.answer, '', text)
  }
})

test('boxed formula history refreshes without a DIL wrapper and does not replay a task', () => {
  const f = fixture()
  f.context.PAGE = CHATGPT_PAGE
  const recovered = '$$\n\\boxed{\\text{让 RL 学会在不同搜索状态下如何使用 LNS}}\n$$'
  const turn = (id, body, markdown, boxed = false) => ({ id, body, markdown,
    matches: () => false,
    getAttribute: name => name === CHATGPT_PAGE.messageIdAttr ? id : null,
    querySelector: selector => selector.includes('menclose') ? boxed ? {} : null :
      selector === CHATGPT_PAGE.assistantReplySelectors[0] ? { contains: () => false } : null,
    querySelectorAll: () => [], closest: () => null })
  f.context.queryAllAssistant = () => [turn('ordinary', '普通段落', '普通段落'),
    turn('boxed-history', '让 RL 学会在不同搜索状态下如何使用 LNS', recovered, true),
    turn('protocol', '{"command":"Get-Date"}', '不能回填协议', true)]
  assert.deepEqual(Array.from(f.snapshot().smartReplies, item => [item.sourceMessageId, item.answer]), [['boxed-history', recovered]])
  assert.equal(f.calls.length, 0)
})

test('rich-content snapshots exclude command protocol while preserving ordinary JSON and shell examples', () => {
  const f = fixture()
  f.context.PAGE = CHATGPT_PAGE
  f.context.messageIdOf = node => node.id
  f.context.state.awaitingReplySince = 1
  const texts = [
    '{"command":"ls -lh /root/website-source-2.zip","description":"检查文件","timeout_seconds":30}',
    '{"command":"unzip -n -q /root/website-source-2.zip","description":"解压项目","timeout_seconds":30}',
    '{"type":"read_files","files":[{"path":"/root/package.json"}]}',
    '{"type":"questions","questions":[]}',
    '{"com',
    '配置示例：\n```json\n{"name":"example"}\n```',
    '运行示例：\n```sh\nnpm run dev\n```',
    '已成功解压至 `/root/website-source-2/`。'
  ]
  f.context.queryAllAssistant = () => texts.map((body, index) => ({
    id: 'message-' + index, body, markdown: body,
    getAttribute: name => name === 'data-chatgpt-selection-message-id' ? 'message-' + index : null,
    querySelector: selector => [CHATGPT_PAGE.focus.smartUi.rootSelector, CHATGPT_PAGE.assistantReplySelectors[0]].includes(selector) ? {} : null,
    querySelectorAll: () => [], closest: () => null
  }))
  const snapshot = f.snapshot()
  assert.deepEqual(Array.from(snapshot.smartReplies, reply => reply.answer), texts.slice(5))
  assert.equal(snapshot.reply.answer, texts.at(-1))
})

test('virtualized history cannot replace the current streaming row', () => {
  const f = fixture()
  f.context.focusReplyBaseline = 'previous'
  f.context.focusBaselinePosition = '4'
  f.context.queryAllAssistant = () => [reply('history', 2)]
  assert.equal(f.snapshot().reply, null)
  f.context.queryAllAssistant = () => [reply('previous', 4)]
  assert.equal(f.snapshot().reply, null)
  f.context.queryAllAssistant = () => [reply('stream-hash-a', 6)]
  assert.equal(f.snapshot().reply.sourceMessageId, 'stream-hash-a')
  f.context.queryAllAssistant = () => [reply('older', 2), reply('stream-hash-b', 6)]
  assert.equal(f.snapshot().reply.sourceMessageId, 'stream-hash-b')
  f.context.queryAllAssistant = () => [reply('older', 2)]
  assert.equal(f.snapshot().reply, null)
})

test('confirmed native edit retries follow the replacement reply and keep older history excluded', () => {
  for (const kind of ['stopped', 'analysis', 'safety']) {
    const f = fixture(), timers = []
    let generating = false
    Object.assign(f.context, {
      nativeEditRetry: null, safetyLeak: { count: 1, busy: true, failedKey: null },
      nativeEditRejection: () => null, computerBaselineOf: () => ({}), lastAssistantId: () => 'interrupted',
      setTimeout: callback => timers.push(callback), scheduleCheck() {},
      setReplyWaiting: since => { f.context.state.awaitingReplySince = since },
      findStopButton: () => generating ? {} : null
    })
    f.context.state.taskActive = true
    f.context.state.awaitingReplySince = 1
    f.context.focusReplyBaseline = 'previous'
    f.context.focusBaselinePosition = '4'
    f.context.queryAllAssistant = () => [reply('previous', 4), reply('interrupted', 6, '未完成正文', [node(1, '旧思考')])]
    assert.equal(f.snapshot().reply.sourceMessageId, 'interrupted')

    const retry = arrow('startNativeEditRetry', f.context)
    assert.equal(retry({}, true, kind), true)
    timers.shift()() // No stream yet: keep following the original reply until the resend is confirmed.
    assert.equal(f.snapshot().reply.sourceMessageId, 'interrupted')
    generating = true
    f.context.queryAllAssistant = () => [reply('previous', 4)]
    timers.shift()()
    assert.equal(f.snapshot().reply, null, 'older history is not the replacement reply')

    f.context.queryAllAssistant = () => [reply('previous', 4), reply('replacement', 8, '重新生成的正文', [node(1, '新的思考')])]
    const snapshot = f.snapshot()
    assert.equal(snapshot.reply.sourceMessageId, 'replacement', kind)
    assert.equal(snapshot.reply.answer, '**重新生成的正文**', kind)
    assert.deepEqual(Array.from(snapshot.reply.parts, part => part.text), ['新的思考'], kind)
    generating = false
    assert.equal(f.snapshot().reply.answer, '**重新生成的正文**', kind)
    assert.equal(f.reports.some(event => event.reason === 'native-edit-retry'), true, kind)
  }
})

test('ChatGPT pins the reply by its message id and reads generation from the measured stop button', () => {
  const f = fixture()
  f.context.PAGE = CHATGPT_PAGE
  const turn = (id, body = '回答') => ({ id, body, markdown: body,
    getAttribute: name => name === 'data-chatgpt-selection-message-id' ? id : null,
    querySelector: selector => selector === '[data-markdown-text-style="assistant-message"]' ? {} : null,
    querySelectorAll: () => [], closest: () => null })
  f.context.focusReplyBaseline = 'msg-old'
  f.context.queryAllAssistant = () => [turn('msg-old')]
  assert.equal(f.snapshot().reply, null, 'the reply before this send is not the answer')
  f.context.findStopButton = () => ({})
  f.context.queryAllAssistant = () => [turn('msg-old'), turn('msg-new', '流式中')]
  const streaming = f.snapshot()
  assert.equal(streaming.generating, 'active')
  assert.equal(streaming.reply.sourceMessageId, 'msg-new')
  // A later, unrelated row cannot take over the pinned reply.
  f.context.findStopButton = () => null
  f.context.queryAllAssistant = () => [turn('msg-old'), turn('msg-new', '完成'), turn('msg-other')]
  const done = f.snapshot()
  assert.equal(done.generating, 'idle')
  assert.equal(done.reply.sourceMessageId, 'msg-new')
  assert.equal(done.reply.answer, '完成')
  // A turn rendered before ChatGPT assigns its id is not pinned by a content hash.
  const g = fixture()
  g.context.PAGE = CHATGPT_PAGE
  g.context.queryAllAssistant = () => [{ ...turn('hash'), getAttribute: () => null }]
  assert.equal(g.snapshot().reply, null)
})

test('ChatGPT activity steps beside the turn become reasoning, while its answer stays the answer', () => {
  const f = fixture()
  f.context.PAGE = CHATGPT_PAGE
  const [scope] = [CHATGPT_PAGE.focus.reasoningScopeSelector]
  const [stepSelector] = CHATGPT_PAGE.focus.reasoningSelectors
  const answer = { contains: () => false }
  const steps = [node(1, '编写监控程序'), node(2, '正在搜索 8 个网站')]
  const group = { querySelectorAll: selector => selector === stepSelector ? steps : [] }
  const reply = { id: 'msg-new', body: '最终回答', markdown: '最终回答',
    getAttribute: name => name === 'data-chatgpt-selection-message-id' ? 'msg-new' : null,
    querySelector: selector => selector === '[data-markdown-text-style="assistant-message"]' ? answer : null,
    // The id-bearing turn holds only its answer; the activity block is in the turn group.
    querySelectorAll: () => [], closest: selector => selector === scope ? group : null }
  f.context.queryAllAssistant = () => [reply]
  const result = f.snapshot()
  assert.deepEqual(Array.from(result.reply.parts, part => [part.kind, part.text]), [['reasoning', '编写监控程序'], ['reasoning', '正在搜索 8 个网站']])
  assert.equal(result.reply.answer, '最终回答')
  // The answer itself, matched by a too-broad rule, is never shown twice as reasoning.
  steps.push(answer)
  answer.order = 3
  answer.compareDocumentPosition = node(3).compareDocumentPosition
  assert.equal(f.snapshot().reply.parts.length, 2)
})

test('ChatGPT activity is shown while the reply is still working, before its id element exists', () => {
  const f = fixture()
  f.context.PAGE = CHATGPT_PAGE
  const [stepSelector] = CHATGPT_PAGE.focus.reasoningSelectors
  const previous = { id: 'msg-old', body: '旧回答', markdown: '旧回答',
    getAttribute: name => name === 'data-chatgpt-selection-message-id' ? 'msg-old' : null,
    querySelector: () => ({}), querySelectorAll: () => [], closest: () => null }
  const steps = [node(1, '完善并明确监控方案设置'), node(2, '准备启动任务')]
  const working = { contains: () => false, querySelectorAll: selector => selector === stepSelector ? steps : [] }
  const finished = { contains: row => row === previous, querySelectorAll: () => [] }
  f.context.focusReplyBaseline = 'msg-old'
  f.context.queryAllAssistant = () => [previous]
  const scope = CHATGPT_PAGE.focus.reasoningScopeSelector
  let groups = [finished, working]
  f.context.queryAll = selectors => selectors.includes(scope) ? groups : []
  const result = f.snapshot()
  assert.deepEqual(Array.from(result.reply.parts, part => part.text), ['完善并明确监控方案设置', '准备启动任务'])
  assert.equal(result.reply.answer, '')
  assert.equal(result.reply.sourceMessageId, '', 'no identity is pinned before the id exists')
  assert.equal(f.context.focusReplyPosition, null)
  // Until the user's own turn appears, the newest group is the finished one: nothing is shown.
  groups = [finished]
  assert.equal(f.snapshot().reply, null)
})

test('Gemini reads thinking outside the answer and pins the reply by its native id', () => {
  const f = fixture()
  f.context.PAGE = GEMINI_PAGE
  f.context.replyRootOf = arrow('replyRootOf', f.context)
  f.context.location = { pathname: '/app/0123456789abcdef', href: 'https://gemini.google.com/app/0123456789abcdef' }
  const oldId = 'message-content-id-r_1111111111111111'
  const newId = 'message-content-id-r_2222222222222222'
  const answer = (id, order, text, group) => ({ ...node(order, text), id, body: text,
    getAttribute: name => name === 'id' ? id : null,
    closest: selector => selector === 'model-response' ? group : null, querySelectorAll: () => [] })
  const group = (order, text) => {
    const response = { ...node(order), contains: row => row.closest?.('model-response') === response,
      querySelector: selector => selector === '[id]' ? { id: 'expand-thinking-toggle' } : null,
      querySelectorAll: selector => selector === 'thinking-overlay' ? [node(order + 1, text)] : [] }
    return response
  }
  const oldGroup = group(1, '旧思考'), newGroup = group(6, '正在整理资料')
  const previous = answer(oldId, 3, '旧回答', oldGroup)
  const current = answer(newId, 8, '**新回答**', newGroup)
  const newestUser = node(5, '继续')
  const rows = [previous], groups = [oldGroup]
  f.context.queryAllAssistant = () => rows
  f.context.queryAll = selectors => selectors.includes('model-response') ? groups : selectors.includes('user-query') ? [newestUser] : []
  f.context.focusReplyBaseline = 'message-content-id-r_0000000000000000'
  f.context.findStopButton = () => ({})
  assert.equal(f.snapshot().reply, null, 'a remounted answer above the newest user is history even if it differs from the baseline')

  groups.push(newGroup)
  const thinking = f.snapshot()
  assert.equal(thinking.generating, 'active')
  assert.equal(thinking.reply.sourceMessageId, '', 'the thinking toggle id is not a reply id')
  assert.equal(thinking.reply.answer, '')
  assert.deepEqual(Array.from(thinking.reply.parts, part => [part.kind, part.text]), [['reasoning', '正在整理资料']])

  rows.push(current)
  assert.equal(f.snapshot().reply.sourceMessageId, newId)
  rows.push(answer('message-content-id-r_3333333333333333', 9, '另一条回答', null))
  f.context.findStopButton = () => null
  const finished = f.snapshot()
  assert.equal(finished.generating, 'idle')
  assert.equal(finished.reply.sourceMessageId, newId)
  assert.equal(finished.reply.answer, '**新回答**')
  assert.deepEqual(Array.from(finished.reply.parts, part => part.text), ['正在整理资料'])
})

test('Gemini task progress starts before an answer and survives the native collapse', () => {
  const f = fixture()
  const rules = GEMINI_PAGE.focus.geminiProgress
  f.context.PAGE = GEMINI_PAGE
  f.context.replyRootOf = arrow('replyRootOf', f.context)
  f.context.isVisibleElement = item => !!item && item.visible !== false
  f.context.location = { pathname: '/app/0123456789abcdef', href: 'https://gemini.google.com/app/0123456789abcdef' }
  let done = false
  const makeStep = (textContent, previous) => ({ textContent, visible: true,
    parentElement: { classList: { contains: name => name === 'is-history' && previous } } })
  const steps = []
  const header = { classList: { contains: name => name === 'done' && done } }
  const panel = { ...node(3), querySelector: selector => selector === rules.header ? header : null,
    querySelectorAll: selector => selector === rules.step ? steps : [] }
  const rows = []
  const group = { ...node(2), contains: row => rows.includes(row),
    querySelectorAll: selector => selector === rules.panel ? [panel] : [] }
  const id = 'message-content-id-r_2222222222222222'
  const scope = { querySelectorAll: group.querySelectorAll, querySelector: selector => selector === 'message-content' ? rows[0] : null }
  const answer = { ...node(4, '**最后答复**'), body: '最后答复', id, getAttribute: name => name === 'id' ? id : null,
    closest: selector => selector === rules.responseScope ? scope : selector === 'model-response' ? group : null, querySelectorAll: () => [] }
  f.context.queryAllAssistant = () => rows
  f.context.queryAll = selectors => selectors.includes('model-response') ? [group] : selectors.includes('user-query') ? [node(1)] : []
  f.context.findStopButton = () => ({})

  const beforeAnswer = f.snapshot()
  assert.equal(beforeAnswer.reply.sourceMessageId, '')
  assert.equal(beforeAnswer.reply.parts[0].progress.active, true)
  assert.equal(beforeAnswer.reply.parts[0].progress.steps.length, 0)
  steps.push(makeStep('正在梳理计划', true), makeStep('检查布局', false))
  rows.push(answer)
  let live = f.snapshot()
  assert.equal(live.reply.sourceMessageId, id)
  assert.deepEqual(Array.from(live.reply.parts[0].progress.steps, step => [step.text, step.previous]), [['正在梳理计划', true], ['检查布局', false]])
  assert.equal(live.geminiProgress.length, 0)

  done = true
  f.context.findStopButton = () => null
  steps.forEach(step => { step.visible = false })
  const settled = f.snapshot()
  assert.equal(settled.reply.answer, '**最后答复**')
  assert.equal(settled.geminiProgress[0].sourceMessageId, id)
  assert.equal(settled.geminiProgress[0].progress.active, false)
  assert.deepEqual(Array.from(settled.geminiProgress[0].progress.steps, step => step.text), ['正在梳理计划', '检查布局'])
  assert.equal(f.calls.length, 0)
})

test('measured send and stop icons identify generation; an unknown spinner stays unknown', () => {
  const f = fixture()
  const inspect = shape => {
    f.context.composerToolbarControls = () => [{ matches: () => true, querySelector: () => ({ getAttribute: () => shape }) }]
    return f.snapshot().generating
  }
  assert.equal(inspect('M2 4.88C2 3.68009...'), 'active')
  assert.equal(inspect('M8.3125 0.980206...'), 'idle')
  assert.equal(inspect('spinner'), 'unknown')
})

test('a page without focus rules reads nothing rather than borrowing another site\'s selectors', () => {
  const f = fixture()
  f.context.PAGE = { ...DEEPSEEK_PAGE, focus: undefined }
  f.context.composerToolbarControls = () => [{ matches: () => true, querySelector: () => ({ getAttribute: () => 'M2 4.88C2 3.68009' }) }]
  f.context.queryAllAssistant = () => [{ id: 'reply', getAttribute: () => '7', querySelector: () => null, querySelectorAll: () => [] }]
  const result = f.snapshot()
  assert.equal(result.generating, 'unknown')
  assert.equal(result.reply, null, 'no row position rule, so no reply can be attributed to this send')
})

function uploadFixture(text = '阅读附件', skills = []) {
  const f = fixture()
  f.context.fileSendStatus = () => ({ status: 'ready' })
  f.api = {
    beginFileSend(token, files) {
      f.context.fileSend = { token, files, submitted: false }
      return 'ok'
    },
    begin: method('beginFocusFileSend', f.context),
    prepare: method('prepareFocusFileSendCaption', f.context)
  }
  f.files = [{ fileName: 'image.png', mimeType: 'image/png', sizeBytes: 3 }]
  assert.equal(f.api.begin('owned-file', f.files, text, '/a/chat/s/one', skills), 'ok')
  return f
}

test('file message prepares a user prompt once, including attachment-only messages', () => {
  for (const text of ['两行问题\n第二行', '']) {
    const f = uploadFixture(text)
    assert.equal(f.api.prepare('owned-file'), true)
    assert.equal(f.composer.draft, 'SYSTEM\n\n' + USER_TEXT_SENTINEL + text)
    assert.equal(f.api.prepare('owned-file'), false)
    assert.equal(f.context.state.injectedCount, 1)
    assert.equal(f.reports.some(report => report.event === 'user-message'), false, 'not reported before confirmation')
  }
  const plain = uploadFixture('')
  plain.context.state.enabled = false
  assert.equal(plain.api.prepare('owned-file'), true)
  assert.equal(plain.composer.draft, '')
})

test('an attachment in an open task carries the short contract before its user-text boundary', () => {
  const f = uploadFixture('附件问题\n  保留缩进')
  f.context.state.taskPromptInjected = true
  assert.equal(f.api.prepare('owned-file'), true)
  assert.equal(f.composer.draft, 'SHORT\n\n' + USER_TEXT_SENTINEL + '附件问题\n  保留缩进')
  assert.equal(f.context.fileSend.focus.promptInjected, false)
  assert.equal(f.context.fileSend.focus.injection.metadata.replyProtocolKind, 'short')
})

test('upload cannot borrow another draft, task generation or route', () => {
  const f = uploadFixture()
  f.composer.draft = '用户后来修改的内容'
  assert.equal(f.api.prepare('owned-file'), false)
  f.composer.draft = ''
  f.context.state.taskPromptGeneration++
  assert.equal(f.api.prepare('owned-file'), false)
  assert.equal(f.api.begin('other', f.files, '问题', '/a/chat/s/other'), 'busy')
  f.context.state.pendingQuestion = { messageId: 'waiting' }
  assert.equal(f.api.begin('other', f.files, '问题', '/a/chat/s/one'), 'busy')
})

test('focus attachments follow native idle while retaining the old wait until submission', () => {
  const f = uploadFixture()
  f.context.state.awaitingReplySince = 123
  assert.equal(f.api.begin('owned-file', f.files, '新附件', '/a/chat/s/one'), 'ok')
  assert.equal(f.context.state.awaitingReplySince, 123)
  f.context.composerToolbarControls = () => [{ matches: () => true, querySelector: () => ({ getAttribute: () => 'M2 4.88C2 3.68009' }) }]
  assert.equal(f.api.begin('other', f.files, '新附件', '/a/chat/s/one'), 'busy')
})

function completionFixture() {
  const f = fixture(), timers = [], boundaryTimers = new Map()
  const body = '【任务完成】上一轮已经完成。'
  const reply = { id: 'previous-answer', body, markdown: body, isConnected: true }
  Object.assign(f.context, {
    pendingAssistantCompletion: null, pendingComputerRecognition: null, geminiRefusal: null,
    completionBoundaryTimer: null, reportedCompletions: new Set(), completionKeyOf: node => node.id,
    computerReplyWait: null, computerReplySerial: 0, computerSourceSubmissionId: null, mailSourceSubmissionId: null,
    computerPageEpoch: 'page-one', computerBaselineOf: () => ({}),
    queryAllAssistant: () => [reply], continueCutOffReply: () => false, replyIsGenerating: () => false,
    handleSafetyLeak: () => false, geminiRefusalAfterCommand: () => null, legacyTaskSource: () => ({}), snapshotReplyScan: () => ({}), replyScanSnapshot: {},
    attachmentRoot: () => ({}), findSendButton: () => ({}), findAttachmentInput: () => ({ setAttribute() {} }),
    fileSendStatus: () => ({ status: 'ready' }), discardUserImageCapture() {}, scheduleCheck() {},
    retryFailedReply: () => false,
    setTimeout(callback, delay) {
      if (delay === 250) return timers.push(callback)
      assert.equal(delay, 2000)
      const id = Symbol()
      boundaryTimers.set(id, callback)
      return id
    },
    clearTimeout(id) { boundaryTimers.delete(id) }
  })
  for (const name of ['setReplyWaiting', 'releaseCompletionBoundary', 'waitForCompletionBoundary', 'readSettledReply']) f.context[name] = arrow(name, f.context)
  f.context.state.awaitingReplySince = 123
  f.context.state.taskActive = true
  const api = Object.fromEntries(['beginFileSend', 'beginFocusFileSend', 'prepareFocusFileSendCaption', 'releaseFileSend']
    .map(name => [name, method(name, f.context)]))
  return { ...f, api, timers, reply,
    queueCompletion() { arrow('settleAssistantReply', f.context)(reply.id, reply.body) },
    beginUpload() { return api.beginFocusFileSend('new-upload', [{ fileName: 'image.png', mimeType: 'image/png', sizeBytes: 3 }], '新附件', '/a/chat/s/one') },
    tick() { for (const callback of timers.splice(0)) callback() }
  }
}

test('a queued previous completion cannot end a focus text send or attachment upload', async () => {
  for (const kind of ['text', 'file']) {
    const f = completionFixture()
    f.queueCompletion()
    const pending = kind === 'text' ? f.send('新要求', '/a/chat/s/one', { fromFocus: true }) : null
    if (kind === 'file') assert.equal(f.beginUpload(), 'ok')
    // The old task-complete reply remains the latest DOM row throughout the send.
    f.tick(); f.tick()
    assert.equal(f.context.state.taskPromptGeneration, 1, kind)
    assert.equal(f.context.state.taskActive, true, kind)
    assert.equal(f.context.state.awaitingReplySince, 123, kind)
    assert.equal(f.reports.some(report => report.event === 'task-finished'), false, kind)
    if (kind === 'file') assert.equal(f.api.prepareFocusFileSendCaption('new-upload'), true)
    // Use the actual wait transition that submission/confirmation invokes.
    f.context.setReplyWaiting(456, kind === 'file' ? 'file-send-submitted' : 'user-sent')
    f.context.state.programmatic = false
    f.context.fileSend = null
    if (pending) { f.calls[0][3]('ok'); assert.equal(await pending, 'ok') }
    f.tick()
    assert.equal(f.context.state.awaitingReplySince, 456, kind)
    assert.equal(f.context.state.taskPromptGeneration, 1, kind)
    assert.equal(f.reports.some(report => report.event === 'task-finished'), false, kind)
    assert.equal(f.timers.length, 0, kind)
  }
})

test('the live scan finishes a decoded ChatGPT gallery after the newest user row', () => {
  const f = completionFixture()
  const image = { complete: false, naturalWidth: 0, naturalHeight: 0 }
  let followsUser = false
  Object.assign(f.reply, { id: 'image-turn:7ccb76a6-3320-41a9-8ce4-ff99225645b0', body: '', markdown: '> 图片已生成',
    contains: () => false, matches: selector => selector === CHATGPT_PAGE.answerImages.replySelector })
  Object.assign(f.context, {
    PAGE: CHATGPT_PAGE, answerImagesOf: () => [{ image }], messageIdOf: row => row.id,
    lastReplyScanAt: 0, flushFallbackMarkdown() {}, reportedHistoryMarkdown: new Map(),
    queryAll: () => [{ compareDocumentPosition: () => followsUser ? f.context.Node.DOCUMENT_POSITION_FOLLOWING : 0 }],
    continueCutOffReply: () => assert.fail('the gallery must not enter the native tool reply path'),
    looksLikeComputerReply: () => false, looksLikeDsmlToolCall: () => false
  })
  for (const name of ['readyAnswerImage', 'hasCurrentAnswerImage']) f.context[name] = arrow(name, f.context)
  f.context.settleAssistantReply = arrow('settleAssistantReply', f.context)
  const scan = arrow('checkForCommand', f.context)
  scan()
  f.tick()
  assert.equal(f.context.state.awaitingReplySince, 123)
  assert.equal(f.reports.some(report => report.event === 'assistant-message'), false)

  Object.assign(image, { complete: true, naturalWidth: 1672, naturalHeight: 941 })
  scan()
  f.tick()
  assert.equal(f.context.state.awaitingReplySince, 123, 'a gallery above the newest user row is history')

  followsUser = true
  scan()
  f.tick()
  assert.equal(f.context.state.awaitingReplySince, 0)
  assert.equal(f.context.state.taskActive, false)
  assert.equal(f.reports.find(report => report.event === 'assistant-message')?.text, '> 图片已生成')
  assert.equal(f.reports.filter(report => report.event === 'task-finished' && report.completed).length, 1)

  const syncHistory = arrow('syncRenderedAssistantHistory', f.context)
  syncHistory()
  assert.equal(f.reports.some(report => report.imageReply), false, 'while main acknowledges the task boundary')
  f.context.state.programmatic = false
  syncHistory()
  syncHistory()
  const images = f.reports.filter(report => report.event === 'assistant-history-markdown')
  assert.equal(images.length, 1)
  assert.equal(images[0].imageReply, true)
  assert.equal(images[0].messageId, f.reply.id)
  assert.equal(images[0].computerPageEpoch, 'page-one')
})

test('a completion first observed during an upload waits and resumes if the upload is abandoned', () => {
  const f = completionFixture()
  assert.equal(f.beginUpload(), 'ok')
  f.queueCompletion()
  f.tick()
  assert.equal(f.context.state.taskPromptGeneration, 1)
  assert.equal(f.context.state.awaitingReplySince, 123)
  assert.equal(f.reports.some(report => report.event === 'task-finished'), false)
  assert.equal(f.api.releaseFileSend('new-upload'), true)
  f.tick()
  assert.equal(f.context.state.awaitingReplySince, 0)
  assert.equal(f.context.state.taskPromptGeneration, 1)
  assert.equal(f.context.state.programmatic, true, 'the page waits for main before allowing another send')
  assert.equal(f.context.state.taskActive, false)
  assert.equal(f.reports.filter(report => report.event === 'task-finished' && report.completed).length, 1)
  assert.equal(f.timers.length, 0)
})

test('a deferred completion expires on a route or generation change without another timer', () => {
  for (const change of ['route', 'generation']) {
    const f = completionFixture()
    f.queueCompletion()
    assert.equal(f.beginUpload(), 'ok')
    f.tick()
    if (change === 'route') f.context.location.pathname = '/a/chat/s/two'
    else f.context.state.taskPromptGeneration++
    f.tick()
    assert.equal(f.context.pendingAssistantCompletion, null, change)
    assert.equal(f.context.state.awaitingReplySince, 123, change)
    assert.equal(f.reports.some(report => report.event === 'task-finished'), false, change)
    assert.equal(f.timers.length, 0, change)
  }
})

test('confirmed attachment upload reports one human message and never sent-raw', () => {
  const f = uploadFixture('阅读附件', ['computer'])
  const turn = {}
  Object.assign(f.context, {
    FILE_CAPTION_PREFIX: arrow('FILE_CAPTION_PREFIX', f.context),
    stripRenderedMarkup: arrow('stripRenderedMarkup', f.context),
    normalizeMarkdownTypography: arrow('normalizeMarkdownTypography', f.context),
    stripCaptionWords: arrow('stripCaptionWords', f.context),
    markdownTableCells: arrow('markdownTableCells', f.context),
    stripInlineMarkdown: arrow('stripInlineMarkdown', f.context),
    stripMarkdownLines: arrow('stripMarkdownLines', f.context),
    confirmedFileSends: new Set(), lastDraftImageCapturedAt: 0, lastDraftImagePromise: Promise.resolve([]),
    fileUserTurns: () => [turn], isNewFileUserTurn: () => true, turnShowsFiles: () => true,
    fileTurnText: () => 'SYSTEM\n\n阅读附件', scheduleCheck: () => {}, scheduleScrollToBottom: () => {},
    draftRejected: true
  })
  Object.assign(f.context.fileSend, { submitted: true, baselineUser: {}, caption: 'SYSTEM\u0000\u0001阅读附件' })
  Object.assign(f.context.fileSend.focus, { promptInjected: true, attachmentToken: 'img:owned', injection: f.context.userPromptInjection() })
  f.context.state.awaitingReplySince = 1
  const status = arrow('fileSendStatus', f.context)
  assert.equal(status('owned-file').status, 'sent')
  assert.equal(status('owned-file').status, 'sent')
  assert.deepEqual(f.reports.map(report => report.event), ['user-message', 'sent'])
  assert.equal(f.reports[0].text, '阅读附件')
  assert.equal(f.reports[0].attachmentToken, 'img:owned')
  assert.equal(f.reports[0].focusFiles[0].fileName, 'image.png')
  assert.equal(f.reports[0].focusSendToken, 'owned-file')
  assert.deepEqual(Array.from(f.reports[0].userSkills), ['computer'])
  assert.equal(f.context.state.taskPromptInjected, true)
})

test('Claude focus snapshot captures live morphing thinking titles and deduplicates nested expanded panels', () => {
  const f = fixture()
  f.context.PAGE = CLAUDE_PAGE
  for (const name of ['DSML_MARKUP', 'hasGeminiViewerCodeBlock', 'replyRootOf', 'replySectionExclusions', 'replySectionsOf', 'readReplySectionText']) {
    f.context[name] = arrow(name, f.context)
  }
  f.context.location = { pathname: '/chat/claude-live', href: 'https://claude.ai/chat/claude-live' }
  const makeNode = (order, tag, attrs, children = []) => {
    const el = {
      nodeType: 1, tagName: tag.toUpperCase(), order, attrs, childNodes: [],
      get innerText() {
        return this.childNodes.map(c => c.nodeType === 3 ? c.nodeValue : c.innerText).join('\n')
      },
      get markdown() {
        return this.childNodes.map(c => c.nodeType === 3 ? c.nodeValue : c.markdown || c.innerText).join('\n\n')
      },
      getAttribute: name => attrs[name] ?? null,
      matches: selector => selector.split(',').map(s => s.trim()).some(part => {
        if (part === '.sr-only') return (attrs.class || '').split(/\s+/).includes('sr-only')
        if (/^[a-z]+$/i.test(part)) return tag.toLowerCase() === part.toLowerCase()
        const m = /^(\w+)?\[([\w-]+)(?:="([^"]*)")?\]$/.exec(part)
        return !!m && (!m[1] || m[1].toLowerCase() === tag.toLowerCase()) &&
          (m[3] === undefined ? m[2] in attrs : attrs[m[2]] === m[3])
      }),
      descendants() {
        return this.childNodes.filter(c => c.nodeType === 1).flatMap(c => [c, ...c.descendants()])
      },
      querySelectorAll(selector) { return this.descendants().filter(c => c.matches(selector)) },
      querySelector(selector) { return this.querySelectorAll(selector)[0] || null },
      contains(other) { return this === other || this.descendants().includes(other) },
      closest(selector) {
        for (let cur = this; cur; cur = cur.parent) if (cur.matches?.(selector)) return cur
        return null
      },
      compareDocumentPosition(other) { return this.order < other.order ? 4 : 2 }
    }
    el.childNodes = children.map(c => typeof c === 'string'
      ? { nodeType: 3, nodeValue: c }
      : (c.parent = el, c))
    return el
  }

  let morphTitle = 'Checking workspace files'
  let elapsed = '4s'
  let streaming = 'true'
  let itemState = 'busy'
  const morphNode = makeNode(4, 'span', { 'data-morph-key': 'k1' }, [])
  Object.defineProperty(morphNode, 'childNodes', {
    get: () => [{ nodeType: 3, nodeValue: morphTitle }],
    set: () => {}
  })
  const timerNode = makeNode(5, 'span', {}, [])
  Object.defineProperty(timerNode, 'childNodes', {
    get: () => [{ nodeType: 3, nodeValue: elapsed }],
    set: () => {}
  })
  const itemNode = makeNode(3, 'div', { 'data-item-key': 'item-1', get 'data-state'() { return itemState } }, [
    makeNode(3.5, 'div', { 'data-cds-row': '' }, [
      morphNode, timerNode, makeNode(6, 'span', { class: 'sr-only' }, ['running'])
    ])
  ])
  const answerBody = makeNode(20, 'div', { 'data-perf-reply-text': '', class: 'standard-markdown' }, [
    makeNode(21, 'p', {}, ['正式回答内容'])
  ])
  const turn = makeNode(2, 'div', {
    'data-testid': 'assistant-message',
    get 'data-is-streaming'() { return streaming },
    'data-rs-index': '2'
  }, [itemNode, answerBody])
  turn.id = 'claude-turn-1'
  const rowWrapper = makeNode(1.5, 'div', { 'data-testid': 'transcript-row', 'data-rs-index': '2' }, [turn])
  turn.parent = rowWrapper
  const userTurn = makeNode(1, 'div', { class: 'group/message-row ms-auto' }, ['提问'])

  f.context.queryAll = selectors => selectors.includes('group/message-row') || selectors.some(s => s.includes('ms-auto')) ? [userTurn] : []
  f.context.queryAllAssistant = () => [turn]
  f.context.findStopButton = () => streaming === 'true' ? {} : null
  f.context.readReplyMarkdown = (node, rawRoot = false) => {
    const root = rawRoot ? node : f.context.replyRootOf(node)
    return root?.markdown || ''
  }
  f.context.readReplyText = node => arrow('readReplyText', Object.assign(f.context, {
    assistantThinkingStatus: null, assistantThinkingPrefix: null,
    replyAnnouncementOf: () => null, normalizeDsmlToolCalls: text => text
  }))(node)

  const step1 = f.snapshot()
  assert.equal(step1.generating, 'active')
  assert.equal(step1.reply.answer, '正式回答内容')
  assert.equal(step1.reply.parts[0].progress.active, true)
  assert.deepEqual(Array.from(step1.reply.parts[0].progress.steps, s => [s.text, s.previous]), [
    ['Checking workspace files', false]
  ])

  morphTitle = 'Drafting implementation'
  elapsed = '9s'
  const step2 = f.snapshot()
  assert.deepEqual(Array.from(step2.reply.parts[0].progress.steps, s => [s.text, s.previous]), [
    ['Checking workspace files', true],
    ['Drafting implementation', false]
  ])

  streaming = 'false'
  itemState = 'done'
  const outerPanel = makeNode(7, 'div', { 'data-cds-row-panel': '' }, [
    makeNode(8, 'div', { 'data-step-key': 's1', 'data-state': 'done' }, [
      makeNode(9, 'div', { 'data-cds-row': '' }, ['Step one analysis']),
      makeNode(10, 'div', { 'data-cds-row-panel': '' }, [
        makeNode(11, 'div', { class: 'standard-markdown' }, ['First detailed paragraph'])
      ])
    ]),
    makeNode(12, 'div', { 'data-step-key': 's2', 'data-state': 'done' }, [
      makeNode(13, 'div', { 'data-cds-row': '' }, ['Step two synthesis']),
      makeNode(14, 'div', { 'data-cds-row-panel': '' }, [
        makeNode(15, 'div', { class: 'standard-markdown' }, ['Second detailed paragraph'])
      ])
    ])
  ])
  outerPanel.parent = itemNode
  itemNode.childNodes.push(outerPanel)

  const settled = f.snapshot()
  assert.equal(settled.generating, 'idle')
  assert.equal(settled.reply.parts.length, 1, 'outer and nested panels deduplicate into one reasoning part')
  assert.equal(settled.reply.parts[0].progress, undefined)
  assert.ok(settled.reply.parts[0].text.includes('Drafting implementation'))
  assert.ok(settled.reply.parts[0].text.includes('Step one analysis'))
  assert.ok(settled.reply.parts[0].text.includes('First detailed paragraph'))
  assert.ok(settled.reply.parts[0].text.includes('Second detailed paragraph'))
  assert.equal(settled.reply.answer, '正式回答内容')
})

test('GEMINI_PAGE cancelDialog keeps underlying composer visible despite Angular CDK aria-hidden and blocks sends', async () => {
  const matchPart = (el, part) => {
    const tag = part.match(/^[a-zA-Z0-9-]+/)?.[0]
    if (tag && el.tagName !== tag.toUpperCase()) return false
    for (const m of part.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
      if (!el.classes.includes(m[1])) return false
    }
    for (const m of part.matchAll(/\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g)) {
      if (!el.hasAttribute(m[1])) return false
      if (m[2] !== undefined && el.getAttribute(m[1]) !== m[2]) return false
    }
    return true
  }
  const createEl = (tag, attrs = {}, children = [], opts = {}) => {
    const { classes = String(attrs.class || '').split(/\s+/).filter(Boolean), rects = true, text = '' } = opts
    const el = {
      tagName: tag.toUpperCase(),
      id: attrs.id || '',
      attrs: { ...attrs },
      classes,
      isConnected: true,
      parentElement: null,
      children: [],
      innerText: text,
      textContent: text,
      hasAttribute: name => name in el.attrs && el.attrs[name] !== false && el.attrs[name] !== undefined,
      getAttribute: name => el.hasAttribute(name) ? String(el.attrs[name]) : null,
      getClientRects: () => rects ? [{ left: 0, top: 0, width: 120, height: 32 }] : [],
      getBoundingClientRect: () => ({ left: 100, top: 200, width: 80, height: 36 }),
      scrollIntoView() {},
      contains(target) {
        if (!target) return false
        for (let cur = target; cur; cur = cur.parentElement) if (cur === el) return true
        return false
      },
      matches: selector => selector.split(',').some(part => matchPart(el, part.trim())),
      closest(selector) {
        for (let cur = el; cur; cur = cur.parentElement) if (cur.matches(selector)) return cur
        return null
      },
      querySelectorAll(selector) {
        const found = []
        const walk = node => {
          for (const child of node.children) {
            if (child.matches(selector)) found.push(child)
            walk(child)
          }
        }
        walk(el)
        return found
      }
    }
    for (const child of children) {
      child.parentElement = el
      el.children.push(child)
    }
    return el
  }

  const f = fixture()
  const composerEl = createEl('div', { class: 'ql-editor', contenteditable: 'true' })
  const stopBtn = createEl('button', { 'aria-label': '停止回答' })
  const nestedIcon = createEl('svg', { 'aria-hidden': 'true' })
  const hiddenDiv = createEl('div', { hidden: '' })
  const orchestrator = createEl('chat-app-orchestrator', { 'aria-hidden': 'true' }, [composerEl, stopBtn, nestedIcon, hiddenDiv])

  const dismissBtn = createEl('button', { 'data-test-id': 'close-button', type: 'button' }, [], { text: '不要' })
  const confirmBtn = createEl('button', { 'data-test-id': 'confirm-cancel-button', type: 'button' }, [], { text: '是，取消' })
  const titleEl = createEl('div', { 'mat-dialog-title': '', class: 'mat-mdc-dialog-title' }, [], { text: '要取消生成回答吗？' })
  const descEl = createEl('mat-dialog-content', { class: 'mat-mdc-dialog-content' }, [], {
    text: '如需提出新问题，你可以等待当前回答被取消，或发起新对话。'
  })
  // Measured by probe log: <response-generation-cancel-dialog> has 0 client rects while mat-dialog-container has visible rects.
  const hostEl = createEl('response-generation-cancel-dialog', {}, [titleEl, descEl, dismissBtn, confirmBtn], { rects: false })
  const dialogContainer = createEl('mat-dialog-container', { id: 'mat-mdc-dialog-0', role: 'dialog' }, [hostEl])
  const overlayContainer = createEl('div', { class: 'cdk-overlay-container' }, [dialogContainer])
  const body = createEl('body', {}, [orchestrator, overlayContainer])
  const doc = {
    body,
    elementFromPoint: () => dialogContainer,
    querySelectorAll: sel => body.querySelectorAll(sel),
    addEventListener() {},
    removeEventListener() {}
  }

  Object.assign(f.context, {
    PAGE: GEMINI_PAGE,
    document: doc,
    onDotSurface: () => false,
    location: { pathname: '/app/8e3f78518bfd9e97', href: 'https://gemini.google.com/app/8e3f78518bfd9e97' },
    getComputedStyle: () => ({ visibility: 'visible' }),
    queryAll: selectors => selectors.flatMap(sel => body.querySelectorAll(sel)),
    focusCancelDialogPending: null,
    getComposer: () => f.context.isVisibleElement(composerEl) ? composerEl : null,
    readComposer: () => '',
    findStopButton: () => f.context.isVisibleElement(stopBtn) ? stopBtn : null,
    collapse: text => String(text).replace(/\s+/g, ' ').trim(),
    userStoppedAt: 0,
    focusReviewToken: null,
    report: item => f.reports.push(item),
    composerToolbarControls: () => [],
    focusReplyErrorOf: () => null,
    focusReplyRetryOf: () => null
  })
  f.context.focusCancelDialogParts = arrow('focusCancelDialogParts', f.context)
  f.context.focusCancelDialogBusy = arrow('focusCancelDialogBusy', f.context)
  f.context.isVisibleElement = arrow('isVisibleElement', f.context)
  f.context.focusGenerationState = arrow('focusGenerationState', f.context)

  assert.equal(f.context.isVisibleElement(composerEl), true)
  assert.equal(f.context.isVisibleElement(stopBtn), true)
  assert.equal(f.context.isVisibleElement(nestedIcon), false, 'nested aria-hidden inside orchestrator remains hidden')
  assert.equal(f.context.isVisibleElement(hiddenDiv), false, 'hidden elements remain hidden')

  const snap = f.snapshot()
  assert.equal(snap.ready, true)
  assert.equal(snap.generating, 'active')
  assert.deepEqual(JSON.parse(JSON.stringify(snap.cancelDialog)), {
    id: 'mat-mdc-dialog-0',
    title: '要取消生成回答吗？',
    description: '如需提出新问题，你可以等待当前回答被取消，或发起新对话。',
    dismissLabel: '不要',
    confirmLabel: '是，取消'
  })

  assert.equal(await f.send('新消息', '/app/8e3f78518bfd9e97', { fromFocus: true }), 'busy')
  assert.equal(await method('sendRaw', f.context)('继续', null, { path: '/app/8e3f78518bfd9e97' }), 'busy')

  dialogContainer.isConnected = false
  hostEl.isConnected = false
  assert.equal(f.context.isVisibleElement(composerEl), false, 'body host aria-hidden hides composer once dialog closes')
})

test('prepareFocusCancelDialog and finishFocusCancelDialog handle dismiss and confirm cancellation cleanly', async () => {
  for (const mode of ['dismiss', 'confirm-empty', 'confirm-partial']) {
    let dialogOpen = true
    let generating = 'active'
    let now = 1000
    const dismissButton = {
      scrollIntoView() {},
      contains: node => node === dismissButton,
      getBoundingClientRect: () => ({ left: 100, top: 200, width: 60, height: 32 })
    }
    const confirmButton = {
      scrollIntoView() {},
      contains: node => node === confirmButton,
      getBoundingClientRect: () => ({ left: 180, top: 200, width: 80, height: 32 })
    }
    const parts = {
      dismissButton,
      confirmButton,
      data: { id: 'mat-mdc-dialog-0', title: '要取消生成回答吗？', dismissLabel: '不要', confirmLabel: '是，取消' }
    }
    const latestReply = mode === 'confirm-partial'
      ? { id: 'reply-partial', body: '已经输出了一部分内容' }
      : { id: 'reply-empty', body: '' }

    let ticks = 0
    const listeners = new Map()
    const ctx = createContext({
      Date: { now: () => now },
      Promise,
      location: { pathname: '/app/8e3f78518bfd9e97' },
      state: { taskPromptGeneration: 7, awaitingReplySince: 100, taskActive: true, lastCommandMessageId: 'prev-1', programmatic: false },
      focusEditing: null,
      focusModeChanging: null,
      fileSend: null,
      focusCancelDialogPending: null,
      focusReviewToken: null,
      userStoppedAt: 200,
      controlDisabled: () => false,
      focusCancelDialogParts: () => dialogOpen ? parts : null,
      focusGenerationState: () => generating,
      queryAllAssistant: () => [latestReply],
      latestReplyNode: nodes => nodes.at(-1),
      isAssistantTurn: () => true,
      turnKeyOf: node => node.id,
      readReplyText: node => node.body,
      collapse: text => String(text).replace(/\s+/g, ' ').trim(),
      lastAssistantId: () => latestReply.id,
      setReplyWaiting(since) { ctx.state.awaitingReplySince = since },
      document: {
        elementFromPoint: () => mode === 'dismiss' ? dismissButton : confirmButton,
        addEventListener: (type, fn) => listeners.set(type, fn),
        removeEventListener: (type, fn) => { if (listeners.get(type) === fn) listeners.delete(type) }
      },
      setTimeout(callback) {
        ticks++
        now += 400
        if (mode === 'dismiss') {
          if (ticks >= 2) dialogOpen = false
        } else {
          // Confirm closes the modal immediately while Stop stays disabled until cancel settles.
          if (ticks >= 1) dialogOpen = false
          if (ticks >= 4) generating = 'idle'
        }
        callback()
      }
    })
    ctx.releaseFocusCancelDialog = arrow('releaseFocusCancelDialog', ctx)

    const choice = mode === 'dismiss' ? 'dismiss' : 'confirm'
    const point = method('prepareFocusCancelDialog', ctx)('/app/8e3f78518bfd9e97', 'mat-mdc-dialog-0', choice)
    assert.equal(point.outcome, 'ok', mode)
    assert.deepEqual([point.x, point.y, point.generation], mode === 'dismiss' ? [130, 216, 7] : [220, 216, 7])

    const outcome = await method('finishFocusCancelDialog', ctx)('/app/8e3f78518bfd9e97', 7, choice, true)
    assert.equal(outcome, 'ok', mode)
    assert.equal(ctx.focusCancelDialogPending, null, mode)
    assert.equal(listeners.size, 0, mode)
    if (mode === 'dismiss') {
      assert.equal(ctx.userStoppedAt, 0, 'dismissing clears stopped timestamp so auto recovery remains active')
      assert.equal(ctx.state.awaitingReplySince, 100)
      assert.equal(ctx.state.taskActive, true)
    } else if (mode === 'confirm-empty') {
      assert.ok(ctx.userStoppedAt > 0)
      assert.equal(ctx.state.awaitingReplySince, 0)
      assert.equal(ctx.state.taskActive, false)
      assert.equal(ctx.state.lastCommandMessageId, 'reply-empty')
    } else {
      assert.ok(ctx.userStoppedAt > 0)
      assert.equal(ctx.state.awaitingReplySince, 100, 'non-empty partial reply still settles normally')
    }
  }
})

test('AI Studio new chat clicks the sidebar Playground entry and preserves /u/<n>/ fallback', () => {
  const newChatExports = {}
  new Script(ts.transpileModule(readFileSync(new URL('../src/main/aistudio-new-chat.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText).runInNewContext({ exports: newChatExports, URL })
  const { aiStudioHomeUrlFor, aiStudioPlaygroundClickSource } = newChatExports
  const defaultHome = 'https://aistudio.google.com/prompts/new_chat'
  assert.equal(aiStudioHomeUrlFor('https://aistudio.google.com/u/1/library', defaultHome), 'https://aistudio.google.com/u/1/prompts/new_chat')
  assert.equal(aiStudioHomeUrlFor('https://aistudio.google.com/prompts/new_chat', defaultHome), defaultHome)
  assert.equal(aiStudioHomeUrlFor('https://accounts.google.com/u/1/signin', defaultHome), defaultHome)

  const makeEl = ({ href = null, text = '', ariaLabel = null, visible = true, excluded = false, clicked } = {}) => ({
    isConnected: true, disabled: false, textContent: text,
    getAttribute: key => key === 'href' ? href : key === 'aria-label' ? ariaLabel : null,
    getClientRects: () => visible ? [{}] : [],
    closest: selector => excluded && selector.includes('ms-chat-turn') ? {} : null,
    click() { clicked.push(this) }
  })
  const run = ({ sidebarAnchors = [], sidebarButtons = [], docAnchors = [], docButtons = [] }) => {
    const clicked = []
    const sidebar = {
      querySelectorAll: selector => selector === 'a[href]' ? sidebarAnchors : sidebarButtons
    }
    const document = {
      querySelectorAll(selector) {
        if (selector.includes('ms-navbar')) return [sidebar]
        if (selector === 'a[href]') return docAnchors
        return docButtons
      }
    }
    const result = new Script(aiStudioPlaygroundClickSource()).runInContext(createContext({
      document, URL, location: { href: 'https://aistudio.google.com/u/1/library', origin: 'https://aistudio.google.com' },
      getComputedStyle: () => ({ visibility: 'visible', display: 'flex' })
    }))
    return { result, clicked }
  }

  // Tier 1: sidebar Playground link with /u/1/prompts/new_chat wins over excluded chat links and other new_chat links.
  const clicks = []
  const link = makeEl({ href: '/u/1/prompts/new_chat', text: 'Playground', clicked: clicks })
  const chatLink = makeEl({ href: '/u/1/prompts/new_chat', text: 'Playground', excluded: true, clicked: clicks })
  const other = makeEl({ href: '/u/1/prompts/new_chat', text: 'Other', clicked: clicks })
  assert.equal(run({ sidebarAnchors: [link, chatLink, other], docAnchors: [link, chatLink, other] }).result.clicked, true)
  assert.deepEqual(clicks, [link])

  // Tier 2: unique sidebar /prompts/new_chat link still matches when label is localized.
  const localizedClicks = []
  const localizedLink = makeEl({ href: '/u/1/prompts/new_chat', text: '演练场', clicked: localizedClicks })
  assert.equal(run({ sidebarAnchors: [localizedLink] }).result.clicked, true)
  assert.deepEqual(localizedClicks, [localizedLink])

  // Tier 3: sidebar button labeled Playground works without href.
  const btnClicks = []
  const btn = makeEl({ ariaLabel: 'Playground', text: '', clicked: btnClicks })
  assert.equal(run({ sidebarButtons: [btn] }).result.clicked, true)
  assert.deepEqual(btnClicks, [btn])

  // External, wrong-account, unprefixed, and empty-href links must not be followed by label fallback.
  const unexpected = []
  for (const href of ['https://example.invalid/prompts/new_chat', 'https://example.invalid/u/1/prompts/new_chat', '/u/2/prompts/new_chat', '/prompts/new_chat', '']) {
    const wrong = makeEl({ href, text: 'Playground', clicked: unexpected })
    assert.equal(run({ sidebarAnchors: [wrong], sidebarButtons: [wrong], docButtons: [wrong] }).result.clicked, false, href || '<empty>')
  }
  const duplicate = makeEl({ href: '/u/1/prompts/new_chat', text: 'Playground', clicked: unexpected })
  assert.equal(run({ sidebarAnchors: [link, duplicate], sidebarButtons: [btn] }).result.clicked, false)
  assert.deepEqual(unexpected, [])
  assert.deepEqual(btnClicks, [btn])

  // Missing or excluded-only controls return clicked: false so embed falls back to loadURL.
  assert.equal(run({ docAnchors: [chatLink] }).result.clicked, false)
  assert.equal(run({}).result.clicked, false)
})

test('focusSnapshot hides transient in-flight programmatic and Dot send text from nativeDraft', async () => {
  const f = resultInjectionFixture()
  f.context.PAGE = GEMINI_PAGE
  f.context.onDotSurface = () => false
  f.context.location.pathname = '/app/0123456789abcdef'
  f.context.focusReplyErrorOf = () => null
  f.context.focusReplyRetryOf = () => null
  f.context.pressButton = () => { f.submitted.push(f.composer.draft) }

  // Real in-flight command-result send: text stays in the native composer until async clear confirms.
  const pending = f.send('【上一条命令执行结果】退出码 0', { commandResult: true })
  assert.equal(f.submitted.length, 1)
  assert.notEqual(f.composer.draft, '')
  assert.equal(f.context.state.programmatic, true)
  const midSend = f.snapshot()
  assert.equal(midSend.nativeDraft, false)
  assert.equal(midSend.waiting, true)

  f.composer.draft = ''
  f.confirm()
  assert.equal(await pending, 'ok')
  assert.equal(f.composer.draft, '')
  assert.equal(f.snapshot().nativeDraft, false)

  // Leftover text after programmatic send finishes (stuck failure or user draft) still reports nativeDraft.
  f.composer.draft = '原网页残留草稿'
  assert.equal(f.snapshot().nativeDraft, true)

  // A visible native history editor outside focusEditing still counts as nativeDraft.
  f.context.PAGE = CHATGPT_PAGE
  f.context.state.programmatic = true
  f.context.queryAll = selectors => selectors.includes(CHATGPT_PAGE.focus.edit.editorSelector) ? [{}] : []
  assert.equal(f.snapshot().nativeDraft, true)

  // Dot surface excludes active dotSend just like dotUpload, and reports nativeDraft once dotSend ends.
  const dot = fixture()
  Object.assign(dot.context, {
    PAGE: { ...CHATGPT_PAGE, dotChat: true },
    onDotSurface: () => true,
    dotThread: () => true,
    dotTyping: () => false,
    dotReplacingActivity: () => false,
    dotChoiceCardOf: () => null,
    latestDotMessage: () => null,
    dotSend: { path: '/dots/chat-a' },
    dotReply: null
  })
  dot.composer.draft = '正在发送的 Dot 消息'
  assert.equal(dot.snapshot().nativeDraft, false)
  assert.equal(dot.snapshot().waiting, true)

  dot.context.dotSend = null
  assert.equal(dot.snapshot().nativeDraft, true)
  assert.equal(dot.snapshot().waiting, false)

  dot.context.fileSend = { dotResult: { path: '/dots/chat-a' } }
  assert.equal(dot.snapshot().nativeDraft, false)
})
