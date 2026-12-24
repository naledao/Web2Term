// User-run only: node --test tests/focus-chat.test.mjs
// Exercises the actual turn reducer with an in-memory store. No Electron or network.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import { randomUUID } from 'node:crypto'
import ts from 'typescript'

function load(relative, dependencies = {}) {
  const exports = {}
  const source = readFileSync(new URL(relative, import.meta.url), 'utf8')
  new Script(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText).runInNewContext({ exports, Date, require(name) {
    assert.ok(name in dependencies, 'Unexpected dependency: ' + name)
    return dependencies[name]
  } })
  return exports
}
const shared = load('../src/shared/focus-chat.ts')
const history = load('../src/shared/focus-history.ts', { './focus-chat': shared })
const { FocusChat } = load('../src/main/focus-chat.ts', {
  'node:crypto': { randomUUID }, '../shared/focus-chat': shared
})
const clone = value => JSON.parse(JSON.stringify(value))
function fixture(sessionId = 'workspace-1') {
  const rows = new Map()
  const store = {
    blocked: false,
    writes: [],
    listFocusTurns(session, platform, conversation) {
      return [...rows.values()].filter(row => row.owner === JSON.stringify([session, platform, conversation])).map(row => clone(row.turn))
    },
    saveFocusTurn(session, platform, conversation, turn) {
      if (this.blocked) throw new Error('conversation not inserted yet')
      this.writes.push(turn.id)
      rows.set(turn.id, { owner: JSON.stringify([session, platform, conversation]), turn: clone(turn) })
    }
  }
  return { chat: new FocusChat(sessionId, store), store, rows }
}

test('Dot preserves each native reply and its source ID within the same turn', () => {
  const { chat, store } = fixture()
  const conversation = 'dot:fixture'
  const files = [{ fileName: 'sample.txt', mimeType: 'text/plain', sizeBytes: 42 }]
  chat.begin('chatgpt', conversation, '请读取测试附件', files)
  chat.settled('chatgpt', 'dot-first', '我来读取附件。', { appendReply: true })

  const restored = new FocusChat('workspace-1', store)
  restored.context('chatgpt', conversation)
  assert.equal(restored.settled('chatgpt', 'unrelated', '别的会话', { appendReply: true, anchorMessageId: 'other' }), false)
  assert.equal(restored.settled('chatgpt', 'dot-second', '附件正文。', { appendReply: true, anchorMessageId: 'dot-first' }), true)
  restored.refreshAnswer('chatgpt', conversation, 'dot-first', '已读取附件。')
  const [turn] = restored.turns('chatgpt', conversation)
  assert.deepEqual(clone(turn.userAttachments), files)
  assert.deepEqual(clone(turn.segments.map(part => [part.cycle, part.sourceMessageId, part.answer])), [
    [0, 'dot-first', '已读取附件。'],
    [1, 'dot-second', '附件正文。']
  ])
})

test('a Dot command and its result preserve the preceding reply bubble', () => {
  const { chat } = fixture()
  const conversation = 'dot:fixture'
  chat.begin('chatgpt', conversation, '运行测试')
  chat.settled('chatgpt', 'dot-progress', '我来检查。', { appendReply: true })
  chat.command('chatgpt', 'dot-request', true, true)
  chat.rawSent('chatgpt')
  chat.settled('chatgpt', 'dot-final', '检查完成。', { appendReply: true })
  const [turn] = chat.turns('chatgpt', conversation)
  assert.equal(turn.executionCycles['dot-request'], 1)
  assert.deepEqual(clone(turn.segments.map(part => [part.cycle, part.sourceMessageId, part.answer])), [
    [0, 'dot-progress', '我来检查。'],
    [1, 'dot-request', ''],
    [2, 'dot-final', '检查完成。']
  ])
})

test('Dot restores the answer after a previously saved empty completion line', () => {
  const { chat, store } = fixture()
  const conversation = 'dot:fixture'
  const turnId = chat.begin('chatgpt', conversation, '请读文件')
  chat.observeTool('chatgpt', conversation, 'tool-instructions', 'read_tool_prompt',
    { title: '读取工具说明', request: 'read_files' }, turnId)
  chat.rawSent('chatgpt')
  chat.command('chatgpt', 'file-request', true, true)
  chat.rawSent('chatgpt')
  chat.settled('chatgpt', 'dot-marker', '【任务完成】', { appendReply: true })

  const restored = new FocusChat('workspace-1', store)
  const anchor = restored.dotReplyAnchor(conversation, () => null)
  assert.deepEqual(clone(anchor), { conversationId: conversation, messageId: 'dot-marker', includeAnchor: true })
  const answer = '```text\n附件正文。\n```'
  assert.equal(restored.settled('chatgpt', 'dot-body', answer, { appendReply: true, anchorMessageId: anchor.messageId }), true)
  const [turn] = restored.turns('chatgpt', conversation)
  assert.deepEqual(clone(turn.executionIds), ['file-request'])
  assert.equal(turn.toolCalls[0].sourceMessageId, 'tool-instructions')
  assert.equal(turn.segments.at(-1).answer, answer)
  assert.equal(restored.dotReplyAnchor(conversation, () => null).messageId, 'dot-body')
})

test('Dot recovers the reply to a delivered read_files request after restart', () => {
  const { chat, store } = fixture()
  const conversation = 'dot:fixture'
  chat.begin('chatgpt', conversation, '请读文件')
  chat.command('chatgpt', 'file-request', true, true)
  chat.rawSent('chatgpt')
  const restored = new FocusChat('workspace-1', store)
  const execution = { conversationId: conversation, kind: 'read_files', deliveryStatus: 'sent', output: '【read_files 结果】\n已附上文件' }
  assert.equal(restored.dotReplyAnchor(conversation, () => ({ ...execution, deliveryStatus: 'pending' })), undefined)
  const anchor = restored.dotReplyAnchor(conversation, messageId => messageId === 'file-request' ? execution : null)
  assert.deepEqual(clone(anchor), { conversationId: conversation, messageId: 'file-request', fileResult: '【read_files 结果】 已附上文件' })
  assert.equal(restored.settled('chatgpt', 'dot-body', '附件正文。', { appendReply: true, anchorMessageId: anchor.messageId }), true)
  assert.equal(restored.turns('chatgpt', conversation)[0].status, 'answered')
})

function dotPageSource(kind, name) {
  const path = '../src/main/injected/send-interceptor.js'
  const source = ts.createSourceFile(path, readFileSync(new URL(path, import.meta.url), 'utf8'), ts.ScriptTarget.ES2022, true)
  function find(node) {
    return node.kind === kind && node.name?.text === name ? node : ts.forEachChild(node, find)
  }
  return find(source).getText(source)
}

test('the Dot header avatar follows a loaded replacement even during the native crossfade', () => {
  const avatarSelector = '[class~="group/orbit-profile"] .reply-chain-room-avatar'
  const frame = { width: 56, height: 56 }
  const avatar = { currentSrc: 'blob:https://chatgpt.com/avatar-a', complete: true, naturalWidth: 512, naturalHeight: 512,
    checkVisibility: () => true, getBoundingClientRect: () => frame }
  const backdrop = { ...avatar, currentSrc: 'data:image/png;base64,backdrop', getBoundingClientRect: () => ({ width: 112, height: 112 }) }
  const draws = []
  let images = [backdrop, avatar], hasHeader = true
  const read = new Script(`${dotPageSource(ts.SyntaxKind.FunctionDeclaration, 'readDotAvatar')}\nreadDotAvatar`).runInNewContext({
    PAGE: { dotAvatarSelector: avatarSelector }, dotAvatarCache: null,
    document: {
      querySelector(selector) {
        assert.equal(selector, avatarSelector)
        return hasHeader ? { getBoundingClientRect: () => frame, querySelectorAll: () => images } : null
      },
      createElement(tag) {
        assert.equal(tag, 'canvas')
        return { getContext: () => ({ drawImage(image, x, y, width, height) { draws.push([image.currentSrc, x, y, width, height]) } }),
          toDataURL: () => 'data:image/png;base64,sample' + draws.length }
      }
    }
  })
  assert.equal(read().dotAvatar, 'data:image/png;base64,sample1')
  assert.equal(read().dotAvatar, 'data:image/png;base64,sample1')
  avatar.currentSrc = 'blob:https://chatgpt.com/avatar-b'
  avatar.complete = false
  assert.equal(read().dotAvatarStatus, 'image-unavailable')
  avatar.complete = true
  avatar.checkVisibility = () => false
  assert.equal(read().dotAvatar, 'data:image/png;base64,sample2')
  assert.deepEqual(draws, [['blob:https://chatgpt.com/avatar-a', 0, 0, 96, 96], ['blob:https://chatgpt.com/avatar-b', 0, 0, 96, 96]])
  images = [backdrop]
  assert.equal(read().dotAvatarStatus, 'image-unavailable')
  hasHeader = false
  assert.equal(read().dotAvatarStatus, 'header-missing')
})

function dotReplyObserver({ recovery = null, scheduled = false, reviewToken, computerUseEnabled = false } = {}) {
  const rows = [{ id: 'user', matches: selector => selector === '.self' }]
  const events = []
  const pending = { terminal: !recovery, userId: 'user', replies: new Map(), scheduled, reviewToken, ...recovery }
  const state = { enabled: true, computerUseEnabled, taskActive: true, awaitingReplySince: 1000 }
  let typing = false, now = 1000
  const observe = new Script(`${dotPageSource(ts.SyntaxKind.FunctionDeclaration, 'observeDotReply')}\nobserveDotReply`).runInNewContext({
    PAGE: { focus: { userTurnSelector: '.self' } }, dotReply: pending, dotSend: null, mailSourceSubmissionId: 'submission', state,
    userSubmissionScope: 'test', dotComputerSerial: 0, lastLiveComputer: null,
    Date: { now: () => now }, REPLY_SETTLE_MS: 800, scheduleCheck() {},
    dotDocumentCurrent: () => true, isVisibleElement: () => true, queryAllMessages: () => rows,
    dotUserRows: () => rows.filter(row => row.matches('.self')), messageIdOf: row => row?.id,
    isAssistantTurn: row => !row.matches('.self'), replyRootOf: row => row.root, readReplyMarkdown: row => row.markdown,
    dotTyping: () => typing, dotReplacingActivity: () => false, setReplyWaiting: since => { state.awaitingReplySince = since },
    dotUserRowConfirmed: row => !!row.id, userTextOf: value => value || '', collapse: value => value.replace(/\s+/g, ' ').trim(),
    dotToolRequest: (root, allowComputer) => root.request?.event === 'computer-request' && !allowComputer ? null : root.request,
    dotReport: (event, _, data) => events.push({ event, ...data })
  })
  return { events, pending, observe, state, advance: ms => { now += ms }, setTyping: value => { typing = value },
    appendUser: (id, innerText) => rows.push({ id, matches: selector => selector === '.self', querySelector: () => ({ innerText }) }),
    append: (id, markdown, request) => rows.push({ id, markdown, matches: () => false, root: { innerText: markdown, request } }) }
}

test('a resumed Dot choice scans only assistant replies after the selected card', () => {
  const f = dotReplyObserver({ recovery: { terminal: true, afterChoiceId: 'chosen-card' } })
  f.append('old-tool', '先前的邮件请求', { event: 'mail-notification', data: { rawJson: 'old' } })
  f.append('chosen-card', '')
  f.append('new-tool', '确认后的邮件请求', { event: 'mail-notification', data: { rawJson: 'new' } })
  f.observe()
  assert.deepEqual(f.events.map(event => [event.event, event.messageId]), [['mail-notification', 'new-tool']])
})

test('ending a Dot task retires its reply and pending clarification without guessing a native control', () => {
  const state = { enabled: true, taskActive: true, taskPromptGeneration: 3, awaitingReplySince: 1000,
    pendingQuestion: { messageId: 'question' }, answerDraft: { text: '草稿' }, programmatic: true }
  const globals = { state, onDotSurface: () => true, dotTyping: () => true, dotReplacingActivity: () => false,
    pendingCommandFailure: null, failedCommandReply: null, fileSend: {}, settleTimer: null, focusReviewToken: null,
    draftRejected: false, computerResultToken: 'pending-result', dotSend: {}, dotReply: { generation: 3 },
    findStopButton: () => null, clickPrimaryWhileWaiting() { assert.fail('an unmeasured Dot control must not be clicked') },
    setReplyWaiting: since => { state.awaitingReplySince = since }, resetTaskPrompt: generation => { state.taskPromptGeneration = generation },
    dotDocumentScope: () => ({ path: '/dots/chat-a', generation: state.taskPromptGeneration }) }
  const api = new Script(`({${dotPageSource(ts.SyntaxKind.MethodDeclaration, 'endTask')}})`).runInNewContext(globals)
  assert.equal(api.endTask(2), false)
  assert.equal(state.taskActive, true)
  assert.equal(api.endTask(4), true)
  assert.equal(state.taskPromptGeneration, 4)
  assert.equal(state.awaitingReplySince, 0)
  assert.equal(state.taskActive, false)
  assert.equal(state.pendingQuestion, null)
  assert.equal(state.answerDraft, null)
  assert.equal(globals.fileSend, null)
  assert.equal(globals.computerResultToken, null)
  assert.equal(globals.dotSend.cancelled, true)
  const f = dotReplyObserver({ recovery: { stopped: true } })
  f.append('late', '迟到的工具请求')
  f.observe()
  assert.deepEqual(f.events, [])
})

test('cancelling an undispatched Dot send restores only its unchanged native draft', async () => {
  const original = '用户的草稿'
  const prepared = '提示词\u2063\u2063' + original
  for (const edited of [false, true]) {
    let resume, generation = 3, draft = prepared
    const composer = {}
    const observe = new Script(`${dotPageSource(ts.SyntaxKind.FunctionDeclaration, 'observeDotSend')}\nobserveDotSend`).runInNewContext({
      dotSend: null, dotUnsentResult: null, dotTyping: () => false, dotReplacingActivity: () => false, dotThread: () => true, dotUserRows: () => [], messageIdOf: row => row.id,
      location: { pathname: '/dots/chat-a' }, computerPageEpoch: 'epoch', dotDocumentScope: () => ({ path: '/dots/chat-a', epoch: 'epoch', generation }),
      dotDocumentCurrent: operation => operation.generation === generation, SEND_TIMEOUT_MS: 8000, DOT_SEND_CONFIRM_TIMEOUT_MS: 20000, DOT_SEND_TYPING_WAIT_MS: 30000, DOT_HEADER_CONFIRM_GRACE_MS: 1500, SEND_CONFIRM_POLL_MS: 100,
      getComposer: () => composer, composerMatches: (_composer, text) => draft === text,
      insertText: (_composer, text) => { draft = text }, setTimeout: callback => { resume = callback }
    })
    const sending = observe(prepared, () => false, { nativeDraft: true, text: original })
    generation++
    if (edited) draft = '已编辑的草稿'
    resume()
    assert.equal(await sending, 'stale')
    assert.equal(draft, edited ? '已编辑的草稿' : original)
  }
})

test('Dot confirms a background result once when the composer escapes CLIXML and links its namespace', async () => {
  const url = 'http://schemas.microsoft.com/powershell/2004/04'
  const header = String.raw`【后台任务执行结果】
退出码: 0
日志: C:\logs\#run\stdout.log

标准输出:
W2T_DOT_BACKGROUND_OK

错误输出:
`
  const payload = header + `#< CLIXML
<Objs Version="1.1.0.1" xmlns="${url}"><Obj S="progress" RefId="0"><TN RefId="0"><T>System.Management.Automation.PSCustomObject</T><T>System.Object</T></TN><MS><I64 N="SourceId">1</I64><PR N="Record"><AV>Preparing modules for first use.</AV><AI>0</AI><Nil /><PI>-1</PI><PC>-1</PC><T>Completed</T><SR>-1</SR><SD> </SD></PR></MS></Obj></Objs>`
  const formatted = header + String.raw`\#< CLIXML
\<Objs Version="1.1.0.1" xmlns="[${url}](${url})">\<Obj S="progress" RefId="0">\<TN RefId="0">\<T>System.Management.Automation.PSCustomObject\</T>\<T>System.Object\</T>\</TN>\<MS>\<I64 N="SourceId">1\</I64>\<PR N="Record">\<AV>Preparing modules for first use.\</AV>\<AI>0\</AI>\<Nil />\<PI>-1\</PI>\<PC>-1\</PC>\<T>Completed\</T>\<SR>-1\</SR>\<SD> \</SD>\</PR>\</MS>\</Obj>\</Objs>`
  let composer = { text: payload }, sent = 0, confirmed = 0, resume
  const rows = []
  const observe = new Script(`${['dotResultTextMismatchAt', 'dotResultDraftMatches', 'dotIsTableSeparatorForHeader',
    'dotNormalizeTableSeparators', 'dotNormalizeStrongMarkdown', 'dotNormalizeAtxHeadings', 'dotRenderedMarkdownCandidates', 'dotCanonicalResultText', 'dotSendRowMatches', 'dotResultHeaderMatches', 'observeDotSend']
    .map(name => dotPageSource(ts.SyntaxKind.FunctionDeclaration, name)).join('\n')}\nobserveDotSend`).runInNewContext({
    dotSend: null, dotUnconfirmedSend: null, dotUnsentResult: null, dotTyping: () => false, dotReplacingActivity: () => false, dotThread: () => true, dotUserRows: () => rows, messageIdOf: row => row.id,
    dotDocumentScope: () => ({}), dotDocumentCurrent: () => true, SEND_TIMEOUT_MS: 8000, DOT_SEND_CONFIRM_TIMEOUT_MS: 20000, DOT_SEND_TYPING_WAIT_MS: 30000, DOT_HEADER_CONFIRM_GRACE_MS: 1500, SEND_CONFIRM_POLL_MS: 100,
    getComposer: () => composer, composerMatches: (element, text) => element.text === text,
    readComposer: element => element.text, collapse: text => (text || '').replace(/\s+/g, ' ').trim(),
    dotUserRowConfirmed: row => !row.pending, confirmDotUserMessage: () => { confirmed++ },
    setTimeout: callback => { resume = callback }
  })
  const advance = async () => { resume(); await Promise.resolve() }
  const sending = observe(payload, editor => {
    assert.equal(editor, composer)
    sent++
    return true
  }, { backgroundReplyAnchor: 'background-command' })
  composer = null
  await advance()
  composer = { text: formatted.replace(`(${url})`, `(${url}/changed)`) }
  await advance()
  await advance()
  assert.equal(sent, 0)
  composer = { text: formatted.replace('退出码: 0', '退出码: 1') }
  await advance()
  await advance()
  assert.equal(sent, 0)
  composer = { text: formatted.replace(String.raw`\#run`, '#run') }
  await advance()
  await advance()
  assert.equal(sent, 0)
  composer = { text: formatted }
  await advance()
  assert.equal(sent, 0)
  await advance()
  assert.equal(sent, 1)
  composer.text = ''
  const rendered = payload.replace(url, `\n\u200b${url}\u2060\n`)
  const row = { id: 'background-result', pending: true, querySelector: () => ({ innerText: rendered }) }
  rows.push(row)
  await advance()
  assert.equal(confirmed, 0)
  row.pending = false
  await advance()
  assert.equal(await sending, 'ok')
  assert.equal(sent, 1)
  assert.equal(confirmed, 1)
})

test('Dot confirms a formatted computer result only in a new, settled user row for that step', async () => {
  const stepId = 'd376594a-96df-4fa8-994e-3d077f167b11'
  const payload = JSON.stringify({ type: 'computer_result', action: 'list_windows', directories: [String.raw`C:\workspace\notes`], step_id: stepId })
  const rendered = payload.replaceAll('\\\\', '\\').replace('"step_id":', '"step_id":\n\u200b')
  const composer = { text: payload }
  const row = (id, text, pending = false) => ({ id, pending, querySelector: () => ({ innerText: text, textContent: text }) })
  const rows = [row('older-result', rendered)]
  let resume, dispatched = 0, confirmed = ''
  const source = ['dotResultTextMismatchAt', 'dotResultDraftMatches', 'dotComputerResultReceipt', 'dotComputerResultVisible',
    'dotComputerComposerCleared', 'dotIsTableSeparatorForHeader', 'dotNormalizeTableSeparators',
    'dotNormalizeStrongMarkdown', 'dotNormalizeAtxHeadings', 'dotRenderedMarkdownCandidates', 'dotCanonicalResultText', 'dotSendRowMatches', 'dotResultHeaderMatches', 'observeDotSend']
    .map(name => dotPageSource(ts.SyntaxKind.FunctionDeclaration, name)).join('\n')
  const observe = new Script(`${source}\nobserveDotSend`).runInNewContext({
    dotSend: null, dotUnconfirmedSend: null, dotUnsentResult: null, dotTyping: () => false, dotReplacingActivity: () => false, dotThread: () => true, dotUserRows: () => rows, messageIdOf: entry => entry.id,
    dotDocumentScope: () => ({}), dotDocumentCurrent: () => true, SEND_TIMEOUT_MS: 8000, DOT_SEND_CONFIRM_TIMEOUT_MS: 20000, DOT_SEND_TYPING_WAIT_MS: 30000, DOT_HEADER_CONFIRM_GRACE_MS: 1500, SEND_CONFIRM_POLL_MS: 100,
    getComposer: () => composer, composerMatches: (element, text) => element.text === text,
    readComposer: element => element.text, collapse: text => (text || '').replace(/\s+/g, ' ').trim(),
    dotUserRowConfirmed: entry => !entry.pending, readReplyMarkdown: body => body.innerText,
    confirmDotUserMessage: (_operation, entry) => { confirmed = entry.id },
    setTimeout: callback => { resume = callback }
  })
  const advance = async () => { resume(); await Promise.resolve() }
  const sending = observe(payload, () => { dispatched++; return true }, { text: payload, computerResult: true })
  await advance()
  assert.equal(dispatched, 1)

  composer.text = '\u200b'
  rows.push(row('wrong-step', rendered.replace(stepId, '597a800d-7f5e-467d-b1ad-13ea9d2491bd')))
  const delivered = row('new-result', rendered, true)
  rows.push(delivered)
  await advance()
  assert.equal(confirmed, '')

  delivered.pending = false
  await advance()
  assert.equal(await sending, 'ok')
  assert.equal(confirmed, 'new-result')
  assert.equal(dispatched, 1)
})

test('Dot can read the verified link from the draft structure when rendered text contains decoration', () => {
  const url = 'http://schemas.microsoft.com/powershell/2004/04'
  const payload = `<Objs xmlns="${url}">`
  const draft = { text: payload.replace(url, `🌐 ${url}`), querySelector: selector => selector === 'a[href]' ? {} : null }
  let markdown = payload.replace(url, `[${url}](${url})`)
  const matches = new Script(`${dotPageSource(ts.SyntaxKind.FunctionDeclaration, 'dotResultTextMismatchAt')}
${dotPageSource(ts.SyntaxKind.FunctionDeclaration, 'dotResultDraftMatches')}\ndotResultDraftMatches`).runInNewContext({
    readComposer: composer => composer.text,
    collapse: text => (text || '').replace(/\s+/g, ' ').trim(),
    readReplyMarkdown: (composer, useRoot) => {
      assert.equal(composer, draft)
      assert.equal(useRoot, true)
      return markdown
    }
  })
  assert.equal(matches(draft, payload), true)
  markdown = markdown.replace(`(${url})`, `(${url}/changed)`)
  assert.equal(matches(draft, payload), false)
})

test('Dot preserves a user-edited result draft even when normalized text still matches', async () => {
  const payload = '【后台任务执行结果】\n退出码: 0'
  const composer = { text: payload }
  const operation = {}, events = []
  let resume
  const observe = new Script(`${['dotResultTextMismatchAt', 'dotResultDraftMatches', 'dotIsTableSeparatorForHeader',
    'dotNormalizeTableSeparators', 'dotNormalizeStrongMarkdown', 'dotNormalizeAtxHeadings', 'dotRenderedMarkdownCandidates', 'dotCanonicalResultText', 'dotSendRowMatches', 'dotResultHeaderMatches', 'observeDotSend']
    .map(name => dotPageSource(ts.SyntaxKind.FunctionDeclaration, name)).join('\n')}\nobserveDotSend`).runInNewContext({
    dotSend: null, dotUnconfirmedSend: null, dotUnsentResult: null, dotTyping: () => false, dotReplacingActivity: () => false, dotThread: () => true, dotUserRows: () => [],
    messageIdOf: row => row?.id, dotDocumentScope: () => operation,
    dotDocumentCurrent: () => true, SEND_TIMEOUT_MS: 8000, DOT_SEND_CONFIRM_TIMEOUT_MS: 20000, DOT_SEND_TYPING_WAIT_MS: 30000, DOT_HEADER_CONFIRM_GRACE_MS: 1500, SEND_CONFIRM_POLL_MS: 100,
    getComposer: () => composer, composerMatches: (element, text) => element.text === text,
    dotReport: (_, _scope, data) => events.push(data.reason), setTimeout: callback => { resume = callback }
  })
  const sending = observe(payload, () => assert.fail('the edited draft must stay unsent'), { backgroundReplyAnchor: 'background-command' })
  composer.text = payload.replace(': ', ':  ')
  operation.edited = true
  resume()
  assert.equal(await sending, 'stuck')
  assert.equal(composer.text, '【后台任务执行结果】\n退出码:  0')
  assert.deepEqual(events, ['dot-draft-edited'])
})

test('a settled Dot answer without a completion marker clears the wait for the next scheduled turn', () => {
  const f = dotReplyObserver()
  f.setTyping(true)
  f.append('answer', 'W2T_DOT_SCHEDULE_OK')
  f.observe()
  f.setTyping(false)
  f.observe()
  assert.equal(f.state.awaitingReplySince, 1000)
  f.advance(800)
  f.observe()
  assert.equal(f.state.awaitingReplySince, 0)
  assert.equal(f.state.taskActive, true)
  assert.deepEqual(f.events.map(event => event.event), ['assistant-message'])
})

test('a plain Dot scheduled answer closes that run without claiming a successful goal', () => {
  const f = dotReplyObserver({ scheduled: true })
  f.append('answer', 'W2T_DOT_SCHEDULE_OK')
  f.observe()
  f.advance(800)
  f.observe()
  f.observe()
  assert.equal(f.state.awaitingReplySince, 0)
  assert.equal(f.state.taskActive, false)
  assert.deepEqual(f.events.map(event => [event.event, event.completed]), [['assistant-message', undefined], ['task-finished', false]])
})

test('Dot accepts project rules without a turn token and routes settled rules requests as live events', async () => {
  const path = '/dots/project', reviewToken = 'W2T_REVIEW_' + 'b'.repeat(32)
  const state = { enabled: true, promptInjectionEnabled: true }, sends = []
  const api = new Script(`${dotPageSource(ts.SyntaxKind.FunctionDeclaration, 'dotScopedSkillReady')}
    const ${dotPageSource(ts.SyntaxKind.VariableDeclaration, 'dotSkillsReady')};
    ({${dotPageSource(ts.SyntaxKind.MethodDeclaration, 'sendUser')}})`).runInNewContext({
    state, getComposer: () => ({}), lastUserSendBlock: null, onDotSurface: () => true, dotThread: () => true,
    location: { pathname: path }, normalizeLineEndings: text => text,
    submitDotText: (_composer, _text, options) => { sends.push(options.reviewToken ?? null); return 'ok' }
  })
  const send = (skills, token) => api.sendUser('整理项目约束', path, { fromFocus: true, userSkills: skills, reviewToken: token })
  assert.equal(await send(['project_rules']), 'ok')
  assert.equal(await send(['git_review']), 'unavailable')
  assert.equal(await send(['git_review'], reviewToken), 'ok')
  assert.equal(await send(['project_rules'], reviewToken), 'unavailable')
  state.promptInjectionEnabled = false
  assert.equal(await send(['project_rules']), 'unavailable')
  assert.deepEqual(sends, [null, reviewToken])

  const realDotToolRequest = new Script(`${dotPageSource(ts.SyntaxKind.FunctionDeclaration, 'dotToolRequest')}\ndotToolRequest`).runInNewContext({
    isVisibleElement: () => true,
    readVisibleReplyText: () => '',
    extractComputerRequest: () => null,
    questionPages: () => null,
    readFilesRequestOf: () => null,
    toCommand: () => null
  })
  const text = JSON.stringify({ type: 'rules_save', mode: 'replace', content: '# 项目约束\n- 保持简洁' })
  const request = realDotToolRequest({ closest: () => null, querySelectorAll: () => [], innerText: text })
  assert.equal(request.event, 'project-rules-request')
  assert.equal(request.data.rawJson, text)

  const f = dotReplyObserver()
  f.append('save-request', text, request)
  f.observe()
  assert.deepEqual(f.events.map(event => [event.event, event.messageId, JSON.parse(event.rawJson).type]),
    [['project-rules-request', 'save-request', 'rules_save']])
})

test('Dot routes settled Git requests only to the active review', () => {
  const token = 'W2T_REVIEW_' + 'a'.repeat(32)
  const f = dotReplyObserver({ reviewToken: token })
  f.append('progress', '正在查看本次提交。')
  f.append('query', '```json\n{"command":"git diff --stat"}\n```', {
    event: 'command', data: { command: 'git diff --stat' }
  })
  f.setTyping(true)
  f.observe()
  f.advance(900)
  f.setTyping(false)
  f.observe()
  assert.equal(f.events.length, 0)
  f.advance(800)
  f.observe()
  f.observe()
  assert.equal(f.pending.toolMessageId, 'query')
  assert.equal(f.state.awaitingReplySince, 0)
  assert.deepEqual(f.events.map(event => [event.event, event.reviewToken, event.messageId, event.command, event.sourceSubmissionId]),
    [['focus-review-reply', token, 'query', 'git diff --stat', 'submission']])
})

test('Dot delivers a desktop request once, after the current native reply settles', () => {
  const f = dotReplyObserver({ computerUseEnabled: true })
  const rawJson = '{"type":"computer","action":"observe"}'
  f.append('native-request', rawJson, { event: 'computer-request', data: { rawJson, computerOutcome: 'candidate', computerIssue: null } })
  f.setTyping(true)
  f.observe()
  f.advance(800)
  f.setTyping(false)
  f.observe()
  assert.equal(f.events.length, 0)
  f.advance(800)
  f.observe()
  f.observe()
  assert.equal(f.pending.toolMessageId, 'native-request')
  assert.deepEqual(f.events.map(event => [event.event, event.messageId, event.sourceSubmissionId]),
    [['computer-request', 'computer:test:dot:1', 'submission']])
})

test('Dot sends an explicit email request but leaves quoted examples as chat text', () => {
  const parse = new Script(`${dotPageSource(ts.SyntaxKind.FunctionDeclaration, 'dotToolRequest')}\ndotToolRequest`).runInNewContext({
    isVisibleElement: node => node.visible !== false, readVisibleReplyText: root => root.outsideCard || ''
  })
  const rawJson = JSON.stringify({ type: 'send_email', subject: 'Dot 测试', body: '仅测试一封。' })
  const card = { querySelector: () => ({ textContent: rawJson }) }
  const root = ({ quotedAncestor = false, quotes = [], cards = [], outsideCard } = {}) => ({
    innerText: rawJson, outsideCard, closest: selector => selector.includes('blockquote') && quotedAncestor,
    querySelectorAll: selector => selector === '[data-code-block]' ? cards : quotes
  })

  for (const reply of [root(), root({ cards: [card] }), root({ cards: [card], quotes: [{ textContent: rawJson, visible: false }] })]) {
    assert.deepEqual(clone(parse(reply)), { event: 'mail-notification', data: { rawJson } })
  }
  for (const reply of [root({ quotedAncestor: true }), root({ quotes: [{ textContent: rawJson }] }),
    root({ cards: [card], quotes: [{ textContent: rawJson }] }), root({ cards: [card], outsideCard: '下面是格式示例' })]) {
    assert.equal(parse(reply), null)
  }
})

test('Dot routes later background results without granting an unrelated or completed task tool authority', async () => {
  const path = '/dots/chat-a', sourceId = 'background-command', deliveries = []
  const state = { enabled: true, taskPromptGeneration: 3, awaitingReplySince: 1000 }
  const currentReply = { terminal: true, toolMessageId: sourceId, userId: 'user-a' }
  const context = { state, location: { pathname: path }, onDotSurface: () => true, dotThread: () => true,
    getComposer: () => ({}), dotReply: currentReply, dotDocumentCurrent: () => true,
    dotUserRows: () => [{ id: 'user-a' }], messageIdOf: row => row?.id, normalizeLineEndings: value => value,
    submitDotText: (_composer, _text, options) => { deliveries.push(clone(options)); return Promise.resolve('ok') } }
  const api = new Script(`({${dotPageSource(ts.SyntaxKind.MethodDeclaration, 'sendRaw')}})`).runInNewContext(context)
  const options = { dotToolMessageId: sourceId, dotBackgroundResult: true, path, generation: 3 }
  assert.equal(await api.sendRaw('created', null, options), 'ok')
  currentReply.toolMessageId = 'unrelated-tool'
  assert.equal(await api.sendRaw('finished', null, options), 'busy')
  context.dotReply = null
  state.awaitingReplySince = 0
  assert.equal(await api.sendRaw('finished', null, { ...options, dotBackgroundResult: false }), 'stale')
  assert.equal(await api.sendRaw('finished', null, { ...options, path: '/dots/other' }), 'stale')
  assert.equal(await api.sendRaw('finished', null, options), 'ok')
  assert.deepEqual(deliveries, [
    { result: true, dotToolMessageId: sourceId, backgroundMessageId: sourceId },
    { result: true, dotToolMessageId: sourceId, backgroundReplyAnchor: sourceId }
  ])

  const f = dotReplyObserver({ recovery: { backgroundReplyAnchor: sourceId } })
  f.append('marker', '【任务完成】')
  f.append('answer', '后台任务已退出。')
  f.observe()
  f.advance(800)
  f.observe()
  assert.equal(f.state.awaitingReplySince, 0)
  assert.deepEqual(f.events.map(event => [event.event, event.dotReplyAnchor]), [['assistant-message', sourceId]])
})

test('Dot only returns review results to the request and token that own the current review', async () => {
  const path = '/dots/chat-a', token = 'W2T_REVIEW_' + 'a'.repeat(32), deliveries = []
  const currentReply = { terminal: true, toolMessageId: 'git-request', userId: 'user-a', reviewToken: token }
  const context = { state: { enabled: true, taskPromptGeneration: 3, awaitingReplySince: 0 },
    location: { pathname: path }, onDotSurface: () => true, dotThread: () => true,
    getComposer: () => ({}), dotReply: currentReply, dotDocumentCurrent: () => true,
    dotUserRows: () => [{ id: 'user-a' }], messageIdOf: row => row?.id, normalizeLineEndings: value => value,
    submitDotText: (_composer, _text, options) => { deliveries.push(clone(options)); return Promise.resolve('ok') } }
  const api = new Script(`({${dotPageSource(ts.SyntaxKind.MethodDeclaration, 'sendRaw')}})`).runInNewContext(context)
  const options = { dotToolMessageId: 'git-request', path, generation: 3 }
  assert.equal(await api.sendRaw('Git 结果', null, options), 'stale')
  assert.equal(await api.sendRaw('Git 结果', null, { ...options, reviewToken: 'different-review' }), 'stale')
  assert.equal(await api.sendRaw('Git 结果', null, { ...options, dotToolMessageId: 'unrelated-request', reviewToken: token }), 'stale')
  assert.equal(await api.sendRaw('后台结果', null, { ...options, dotBackgroundResult: true }), 'busy')
  assert.equal(await api.sendRaw('Git 结果', null, { ...options, reviewToken: token }), 'ok')
  assert.deepEqual(deliveries, [{ result: true, dotToolMessageId: 'git-request', reviewToken: token }])
})

test('Dot requires the desktop request ID and enabled desktop recognition for a text result', async () => {
  const path = '/dots/chat-a', id = 'computer:test:dot:1', results = []
  const state = { enabled: true, computerUseEnabled: true, taskPromptGeneration: 3, awaitingReplySince: 1000 }
  const context = { state, location: { pathname: path }, onDotSurface: () => true, dotThread: () => true,
    getComposer: () => ({}), dotReply: { terminal: true, userId: 'user-a', toolMessageId: 'native-request', computerRequestId: id },
    dotDocumentCurrent: () => true, dotUserRows: () => [{ id: 'user-a' }], messageIdOf: row => row?.id, normalizeLineEndings: value => value,
    submitDotText: (_composer, _text, options) => { results.push(clone(options)); return Promise.resolve('ok') } }
  const api = new Script(`({${dotPageSource(ts.SyntaxKind.MethodDeclaration, 'sendRaw')}})`).runInNewContext(context)
  const options = { dotToolMessageId: id, path, generation: 3 }
  assert.equal(await api.sendRaw('观察结果', null, { ...options, dotToolMessageId: 'native-request' }), 'stale')
  assert.equal(await api.sendRaw('观察结果', null, options), 'ok')
  state.computerUseEnabled = false
  assert.equal(await api.sendRaw('观察结果', null, options), 'stale')
  assert.deepEqual(results, [{ result: true, dotToolMessageId: id, computerResult: true }])
})

test('Dot history recovery crosses only the already delivered file caption', () => {
  const recovery = { anchorId: 'file-request', fileResult: '【read_files 结果】 已附上文件' }
  const f = dotReplyObserver({ recovery })
  f.append('file-request', '请求文件')
  f.appendUser('file-result', '【read_files 结果】\n已附上文件')
  f.append('marker', '【任务完成】')
  f.append('answer', '```text\n附件正文。\n```')
  f.appendUser('next-user', '新一轮')
  f.append('next-answer', '其他回复')
  f.observe()
  assert.deepEqual(f.events.map(event => [event.event, event.messageId]), [['assistant-message', 'answer']])

  const mismatch = dotReplyObserver({ recovery })
  mismatch.append('file-request', '请求文件')
  mismatch.appendUser('unrelated-user', '另一条消息')
  mismatch.append('unrelated-answer', '其他回复')
  mismatch.observe()
  assert.equal(mismatch.events.length, 0)
})

test('Dot waits for the body after a standalone completion line even if typing briefly stops', () => {
  const f = dotReplyObserver()
  f.append('marker', '【任务完成】')
  f.observe()
  assert.equal(f.events.length, 0)
  assert.equal(f.pending.waitingForCompletionBody, true)

  f.setTyping(true)
  f.append('answer', '```text\n附件正文。\n```')
  f.observe()
  assert.equal(f.events.length, 1)
  f.setTyping(false)
  f.observe()
  f.observe()
  assert.deepEqual(f.events.map(event => [event.event, event.messageId]), [
    ['assistant-message', 'answer'], ['task-finished', 'answer']
  ])
  assert.equal(f.pending.waitingForCompletionBody, false)
})

test('Dot handles a completion and its body in one scan, including a JSON example', () => {
  const f = dotReplyObserver()
  f.append('marker', '【任务完成】')
  f.append('answer', '```json\n{"type":"read_files"}\n```', { event: 'read-files', data: {} })
  f.observe()
  assert.deepEqual(f.events.map(event => [event.event, event.messageId]), [
    ['assistant-message', 'answer'], ['task-finished', 'answer']
  ])

  const combined = dotReplyObserver()
  combined.append('answer', '**【任务完成】**\n\n附件正文。')
  combined.observe()
  assert.deepEqual(combined.events.map(event => [event.event, event.messageId]), [
    ['assistant-message', 'answer'], ['task-finished', 'answer']
  ])
})

test('skill references belong to one confirmed message and survive storage, edits and conversation switches', () => {
  const { chat, store } = fixture(), skills = ['scheduled_task', 'send_email']
  const id = chat.begin('chatgpt', 'chat-1', '激活说明\u2063\u2063创建计划并通知我', [], skills)
  skills.length = 0
  const original = chat.turns('chatgpt', 'chat-1').find(turn => turn.id === id)
  assert.equal(original.userText, '创建计划并通知我')
  assert.deepEqual(clone(original.userSkills), ['scheduled_task', 'send_email'], 'draft changes cannot alter a sent reference')
  const ordinary = chat.begin('chatgpt', 'chat-1', '定时任务是什么意思')
  assert.deepEqual(clone(chat.turns('chatgpt', 'chat-1').find(turn => turn.id === ordinary).userSkills), [], 'body mentions do not imply references')
  chat.begin('chatgpt', 'chat-2', '另一段对话', [], ['computer'])
  const restored = new FocusChat('workspace-1', store)
  assert.deepEqual(clone(restored.turns('chatgpt', 'chat-1').find(turn => turn.id === id).userSkills), ['scheduled_task', 'send_email'])
  const revised = restored.revise('chatgpt', 'chat-1', '修改后的计划', [id, ordinary], ['old-user'], original.userSkills)
  assert.deepEqual(clone(restored.turns('chatgpt', 'chat-1').find(turn => turn.id === revised).userSkills), ['scheduled_task', 'send_email'])
  assert.deepEqual(clone(restored.turns('chatgpt', 'chat-2')[0].userSkills), ['computer'])
  assert.equal(restored.turns('deepseek', 'chat-1').length, 0)
})

test('progress in a long conversation writes only the changed turn, while confirmed edits persist archived turns', () => {
  const { chat, store } = fixture()
  const ids = []
  for (let index = 0; index < 80; index++) {
    ids.push(chat.begin('chatgpt', 'chat-1', '第 ' + index + ' 轮'))
    chat.settled('chatgpt', 'answer-' + index, '已完成')
  }
  store.writes.length = 0
  chat.delivery('chatgpt', 'chat-1', 'unknown-command', 'sent')
  assert.equal(store.writes.length, 0)
  const current = chat.begin('chatgpt', 'chat-1', '新的长任务')
  chat.command('chatgpt', 'command', true)
  chat.delivery('chatgpt', 'chat-1', 'command', 'sent')
  assert.deepEqual([...new Set(store.writes)], [current])
  const before = chat.version('chatgpt', 'chat-1')
  store.writes.length = 0
  const replacement = chat.revise('chatgpt', 'chat-1', '修改消息', [ids.at(-1), current], ['old-message'])
  assert.ok(chat.version('chatgpt', 'chat-1') > before)
  assert.ok(store.writes.includes(ids.at(-1)))
  assert.ok(store.writes.includes(current))
  assert.ok(store.writes.includes(replacement))
})

test('failed writes remain dirty until storage is available and clean history is not rewritten on retry', () => {
  const { chat, store, rows } = fixture()
  chat.begin('deepseek', 'chat-1', '已完成的历史')
  chat.settled('deepseek', 'old-answer', '旧回答')
  store.writes.length = 0
  store.blocked = true
  const id = chat.begin('deepseek', 'chat-1', '尚未能落盘的新任务')
  chat.command('deepseek', 'new-command', true)
  assert.equal(store.writes.length, 0)
  store.blocked = false
  chat.flush()
  assert.deepEqual(store.writes, [id])
  assert.deepEqual(rows.get(id).turn.executionIds, ['new-command'])
  chat.flush()
  assert.deepEqual(store.writes, [id])
})
const page = (id, answer, parts = []) => ({ path: '/a/chat/s/chat-1', ready: true, nativeDraft: false,
  waiting: true, generating: 'active', reply: { sourceMessageId: id, answer, parts } })
const onlyTurn = chat => chat.turns('deepseek', 'chat-1')[0]

test('AI Studio resumes the same focus turn after a confirmed rerun', () => {
  const { chat } = fixture()
  const id = chat.begin('aistudio', 'studio-chat', '原提示词')
  chat.stop('aistudio')
  assert.equal(chat.turns('aistudio', 'studio-chat')[0].status, 'stopped')
  chat.rerunReply('aistudio')
  assert.equal(chat.turns('aistudio', 'studio-chat')[0].status, 'working')
  chat.settled('aistudio', 'turn-answer', '重新运行成功')
  const turns = chat.turns('aistudio', 'studio-chat')
  assert.equal(turns.length, 1)
  assert.equal(turns[0].id, id)
  assert.equal(turns[0].status, 'answered')
  assert.equal(turns[0].segments[0].answer, '重新运行成功')
})

test('AI Studio retry notices accept consecutive refusals and a nonnegative delay', () => {
  assert.equal(shared.validFocusReplyRetry({ refusals: 1, delayMs: 0 }), true)
  assert.equal(shared.validFocusReplyRetry({ refusals: 6, delayMs: 3000 }), true)
  for (const [refusals, delayMs] of [[0, 500], [1.5, 500], [1, -1], [1, Infinity], [1, '500']]) {
    assert.equal(shared.validFocusReplyRetry({ refusals, delayMs }), false)
  }
})

test('AI Studio titles drop the product title, suffix and injected prompt', () => {
  assert.equal(shared.cleanAiStudioConversationTitle(' Google AI Studio '), '')
  assert.equal(shared.cleanAiStudioConversationTitle('排查构建 | Google AI Studio'), '排查构建')
  assert.equal(shared.cleanAiStudioConversationTitle('【角色】协助用户完成当前目标。 | Google AI Studio'), '')
  assert.equal(shared.cleanAiStudioConversationTitle('【角色】前缀\u2063\u2063排查\n 构建 | Google AI Studio'), '排查 构建')
  assert.equal(shared.cleanAiStudioConversationTitle('Google AI Studio 的附件 | Google AI Studio'), 'Google AI Studio 的附件')
  assert.equal(shared.cleanGeminiConversationTitle('排查构建 - Google Gemini'), '排查构建 - Google Gemini')
  assert.equal(shared.cleanGeminiConversationTitle('【角色】前缀\u2063\u2063排查构建 - Google Gemini'), '排查构建')
})

test('Gemini progress stays with its response when the native panel disappears and the tool advances the cycle', () => {
  const { chat, store } = fixture()
  const turnId = chat.begin('gemini', 'chat-1', '检查布局')
  const live = { active: true, steps: [{ text: '读取文件', previous: false }] }
  const completed = { active: false, steps: [{ text: '读取文件', previous: true }, { text: '完成', previous: true }] }
  const token = chat.token('gemini')
  chat.snapshot('gemini', token, page('response-1', '', [shared.geminiProgressPart(live)]))
  chat.snapshot('gemini', token, page('response-1', ''))
  assert.deepEqual(clone(chat.turns('gemini', 'chat-1')[0].segments[0].parts[0].progress), live)
  chat.command('gemini', 'response-1', true)
  chat.rawSent('gemini')
  chat.snapshot('gemini', chat.token('gemini'), page('response-2', '最终答复'))
  chat.refreshGeminiProgress('other-chat', [{ sourceMessageId: 'response-1', progress: completed }])
  assert.deepEqual(clone(chat.turns('gemini', 'chat-1')[0].segments[0].parts[0].progress), live)
  chat.refreshGeminiProgress('chat-1', [{ sourceMessageId: 'response-1', progress: completed }])
  const reopened = new FocusChat('workspace-1', store).turns('gemini', 'chat-1').find(turn => turn.id === turnId)
  assert.deepEqual(clone(reopened.segments[0].parts[0].progress), completed)
  assert.equal(reopened.segments[1].parts.length, 0)
})

test('unexecuted malformed requests are persisted outside the shell queue with actionable recovery state', () => {
  const { chat, store } = fixture()
  chat.begin('deepseek', 'chat-1', '登录 GitHub')
  const failure = { messageId: 'bad-1', text: '{"command":"gh auth login","background":"true"}', parseErrorCode: 'invalid-background' }
  chat.parseFailed('deepseek', failure)
  chat.parseFailed('deepseek', failure)
  assert.equal(onlyTurn(chat).status, 'blocked')
  assert.equal(onlyTurn(chat).executionIds.length, 0)
  assert.equal(onlyTurn(chat).parseFailures.length, 1)
  const recovery = { messageId: 'bad-1', token: 1, generation: 0, status: 'sent', message: 'Waiting for corrected request' }
  chat.commandRecovery('deepseek', recovery)
  assert.equal(onlyTurn(chat).status, 'working')
  assert.equal(onlyTurn(chat).commandRecovery.status, 'sent')
  const restored = new FocusChat('workspace-1', store)
  const turn = onlyTurn(restored)
  assert.equal(turn.parseFailures[0].text, failure.text)
  assert.equal(turn.commandRecovery.status, 'blocked')
  assert.equal(turn.executionIds.length, 0)
})

test('valid corrected commands clear recovery notices while retaining the unexecuted request history', () => {
  const { chat } = fixture()
  chat.begin('deepseek', 'chat-1', '登录 GitHub')
  chat.parseFailed('deepseek', { messageId: 'bad-1', text: 'bad request', parseErrorCode: 'invalid-json' })
  chat.commandRecovery('deepseek', { messageId: 'bad-1', token: 1, generation: 0, status: 'failed', message: 'Correction failed' })
  assert.equal(onlyTurn(chat).status, 'blocked')
  chat.command('deepseek', 'correct-1', true)
  assert.equal(onlyTurn(chat).notice, undefined)
  assert.equal(onlyTurn(chat).commandRecovery, undefined)
  assert.equal(onlyTurn(chat).parseFailures.length, 1)
  assert.deepEqual([...onlyTurn(chat).executionIds], ['correct-1'])
})

test('hides only an explicit injected prefix and preserves genuine user wording', () => {
  assert.equal(shared.cleanFocusUserText('SYSTEM\u2063\u2063真正的问题\n第二行'), '真正的问题\n第二行')
  assert.equal(shared.cleanFocusUserText('SYSTEM\u0000\u0001真正的问题\n第二行'), '真正的问题\n第二行')
  assert.equal(shared.cleanFocusUserText('上一条命令执行结果是什么意思？'), '上一条命令执行结果是什么意思？')
  assert.equal(shared.cleanFocusAnswer('【任务完成】\n**完成**'), '**完成**')
  assert.equal(shared.cleanFocusAnswer('文中引用【任务完成】'), '文中引用【任务完成】')
})

test('question transport JSON becomes readable clarification text across native code-block wrappers', () => {
  const payload = JSON.stringify({ type: 'questions', questions: [
    { question: '希望创建哪种 CPU 性能监控任务？', options: ['后台持续监控', '监控三分钟'] },
    { question: '采样间隔是多少？' }
  ] })
  const expected = '1. 希望创建哪种 CPU 性能监控任务？\n2. 采样间隔是多少？'
  for (const text of [payload, '```json\n' + payload + '\n```', 'JSON\n\n```\n' + payload + '\n```',
    'JSON\r\n\r\n```JSON\r\n  ' + payload + '\r\n```', '~~~~json\n' + payload + '\n~~~~']) {
    assert.equal(shared.cleanFocusAnswer(text), expected)
    assert.equal(shared.cleanFocusUserText(text), text, 'user messages must never be rewritten as protocol')
  }
  assert.equal(shared.cleanFocusAnswer('{"type":"question","question":"监控多久？"}'), '1. 监控多久？')
  assert.equal(shared.cleanFocusAnswer('{"type":"questions","questions":["问一",{"question":"问二"}]}'), '1. 问一\n2. 问二')
  assert.equal(shared.cleanFocusAnswer('{"type":"questions","questions":["   "]}'), '')
  assert.equal(shared.cleanFocusAnswer('{"type":"questions","questions":[123]}'), '')
})

test('execution and file-request protocols, including partial streamed blocks, stay out of focus answer text', () => {
  for (const payload of ['{"command":"Get-Date","description":"检查时间"}', '{"type":"read_files","files":[{"path":"sample.txt"}]}',
    '{"command":"Get-', '{"type":"questions","questions":[', '{"type":"questions","questions":[]}']) {
    assert.equal(shared.cleanFocusAnswer(payload), '')
    assert.equal(shared.cleanFocusAnswer('JSON\n\n```json\n' + payload + '\n```'), '')
  }
  assert.equal(shared.cleanFocusAnswer('```json\n{"type":"questions","questions":['), '')
})

test('computer requests and unfinished streamed blocks stay hidden even without a tool history record', () => {
  for (const action of ['observe', 'list_apps', 'list_windows']) {
    const payload = JSON.stringify({ type: 'computer', version: 1, action,
      step_token: 'cu_' + 'a'.repeat(32), description: '检查当前电脑状态' })
    for (const text of [payload, '```json\n' + payload + '\n```', 'JSON\n\n```\n' + payload + '\n```',
      'JSON\r\n\r\n```JSON\r\n' + payload + '\r\n```', '~~~~json\n' + payload + '\n~~~~']) {
      assert.equal(shared.cleanFocusAnswer(text), '')
      assert.equal(shared.cleanFocusUserText(text), text)
    }
  }
  assert.equal(shared.cleanFocusAnswer('{"version":1,"action":"observe","type":"computer"}'), '')
  for (const partial of ['{"type":"computer"', '{"type":"computer","version":1,"action":"list_',
    '{"type":"computer","version":1,"step_token":"cu_']) {
    for (const text of [partial, '```json\n' + partial, 'JSON\n\n```json\n' + partial + '\n```']) {
      assert.equal(shared.cleanFocusAnswer(text), '')
    }
  }
})

test('ordinary JSON, nested data and protocol examples inside prose retain their formatting', () => {
  for (const content of ['{"cpu":12.5,"memory":50}', '{"type":"report","questions":[]}',
    '{"example":{"type":"questions","questions":[]}}', '{"example":{"type":"computer","action":"observe"}}',
    '{"type":"computer_result","ok":true}']) {
    for (const text of [content, '```json\n' + content + '\n```']) assert.equal(shared.cleanFocusAnswer(text), text)
  }
  for (const text of ['下面是协议示例：\n\n```json\n{"type":"questions","questions":[]}\n```',
    '```json\n{"command":"Get-Date"}\n```\n\n以上只是格式说明。',
    '电脑操作协议示例：\n\n```json\n{"type":"computer","action":"observe"}\n```',
    '```json\n{"type":"computer","action":"observe"}\n```\n\n以上只是格式说明。']) assert.equal(shared.cleanFocusAnswer(text), text)
})

test('computer snapshots and settled replies are hidden on both focus platforms before a tool record arrives', () => {
  const payload = 'JSON\n\n```json\n{"type":"computer","version":1,"action":"list_windows"}\n```'
  for (const platform of ['chatgpt', 'deepseek']) {
    const { chat, store, rows } = fixture()
    const id = chat.begin(platform, 'chat-1', '检查窗口')
    chat.snapshot(platform, chat.token(platform), page('computer-reply', payload))
    assert.equal(chat.turns(platform, 'chat-1')[0].segments[0].answer, '')
    chat.settled(platform, 'computer-reply', payload)
    assert.equal(rows.get(id).turn.segments[0].answer, '')
    // Old versions may already have saved raw protocol text without a matching tool call.
    rows.get(id).turn.status = 'stopped'
    rows.get(id).turn.segments[0].answer = payload
    const restored = new FocusChat('workspace-1', store).turns(platform, 'chat-1')[0]
    assert.equal(shared.cleanFocusAnswer(restored.segments[0].answer), '')
    assert.equal(restored.status, 'stopped')
    assert.equal(restored.toolCalls, undefined)
  }
})

test('clarification snapshots and settled answers are normalized, including raw JSON kept by older versions', () => {
  const { chat, store, rows } = fixture()
  const payload = 'JSON\n\n```json\n{"type":"questions","questions":[{"question":"希望监控多久？"}]}\n```'
  const id = chat.begin('chatgpt', 'chat-1', '创建 CPU 监控任务')
  chat.snapshot('chatgpt', chat.token('chatgpt'), page('clarify', payload))
  assert.equal(chat.turns('chatgpt', 'chat-1')[0].segments[0].answer, '1. 希望监控多久？')
  chat.settled('chatgpt', 'clarify', payload)
  assert.equal(rows.get(id).turn.segments[0].answer, '1. 希望监控多久？')
  // Simulate the stopped historical turn in the reported screenshot.
  rows.get(id).turn.status = 'stopped'
  rows.get(id).turn.segments[0].answer = payload
  const restored = new FocusChat('workspace-1', store).turns('chatgpt', 'chat-1')[0]
  assert.equal(shared.cleanFocusAnswer(restored.segments[0].answer), '1. 希望监控多久？')
  assert.equal(restored.status, 'stopped', 'display normalization never restarts a task')
})

test('completion markers are hidden when formatted as a standalone heading or bold text', () => {
  for (const marker of ['【任务完成】', '**【任务完成】**', '__【任务完成】__', '## 【任务完成】', '### **【任务完成】**']) {
    assert.equal(shared.cleanFocusAnswer(marker + '\n\n已成功解压至 `/root/website-source-2/`。'),
      '已成功解压至 `/root/website-source-2/`。')
  }
  for (const text of ['文中引用【任务完成】', '> 【任务完成】\n引用说明', '`【任务完成】` 是协议标记',
    '```text\n【任务完成】\n```', '**【任务完成】是协议示例**']) {
    assert.equal(shared.cleanFocusAnswer(text), text)
  }
})

test('legacy Claude completion headings and their reply markers are hidden together', () => {
  const prefix = '### Claude responded: 【任务完成】\n\n【任务完成】\n\n'
  const body = '正文保留 **格式** 和引用的【任务完成】。'
  assert.equal(shared.cleanFocusAnswer(prefix + body, 'claude'), body)
  assert.equal(shared.cleanFocusAnswer(prefix, 'claude'), '')
  assert.equal(shared.cleanFocusAnswer(prefix + body, 'chatgpt'), prefix + body)
  for (const example of ['### Claude responded: An example', '> ### Claude responded: 【任务完成】',
    '### Claude responded: 【任务完成】\n\n这是一个例子。',
    '```markdown\n' + prefix + '```']) {
    assert.equal(shared.cleanFocusAnswer(example, 'claude'), example)
  }
})

test('Claude toolbar timestamps are removed from the end of a captured reply', () => {
  const body = '【任务完成】\n\n正文里引用 just now。\n\n```text\njust now\n```'
  for (const footer of ['just now', '2 minutes ago', 'about an hour ago', 'just nowjust now', '2 minutes ago 2 minutes ago']) {
    const captured = body + '\n\n' + footer
    assert.equal(shared.cleanFocusAnswer(captured, 'claude'), body.slice('【任务完成】\n\n'.length))
    assert.ok(shared.cleanFocusAnswer(captured, 'chatgpt').endsWith(footer))
    const listEnding = '- 改完后需要实际构建并部署验证一次。'
    assert.equal(shared.cleanFocusAnswer(`${listEnding}\n${footer}`, 'claude'), listEnding)
    assert.equal(shared.cleanFocusAnswer(`${listEnding}\n  ${footer}`, 'claude'), listEnding)
    assert.equal(shared.cleanFocusAnswer(`改完后需要实际构建并部署验证一次。 ${footer}`, 'claude'), '改完后需要实际构建并部署验证一次。')
  }
  for (const text of ['just now', '发生在 just now', '正文。\n\n> just now', '正文。\n> just now', '正文。\n\n`just now`',
    '正文。\n\n````text\n```\n\njust now', '正文。\n````text\njust now', '正文。\n\n> just nowjust now',
    '正文。\n\n```text\njust nowjust now\n```', '正文。\n\n```text\njust nowjust now']) {
    assert.equal(shared.cleanFocusAnswer(text, 'claude'), text)
  }
})

test('Claude promotion joined to a timestamp is removed as a reply footer', () => {
  const body = '保留 **回答正文**。'
  const promotion = 'Claude works directly with your codebase'
  for (const footer of [promotion + 'just now', promotion + 'just nowjust now', promotion + ' 4 minutes ago', promotion + '\r\nabout an hour ago']) {
    const captured = body + '\n\n' + footer
    assert.equal(shared.cleanFocusAnswer(captured, 'claude'), body)
    assert.equal(shared.cleanFocusAnswer(captured, 'chatgpt'), captured)
    const quoted = body + '\n\n> ' + footer.replace(/\r?\n/g, '$&> ')
    assert.equal(shared.cleanFocusAnswer(quoted, 'claude'), quoted)
    const streamingCode = '~~~text\n' + captured
    assert.equal(shared.cleanFocusAnswer(streamingCode, 'claude'), streamingCode)
  }
  assert.equal(shared.cleanFocusAnswer(body + '\n\n' + promotion, 'claude'), body + '\n\n' + promotion)
})

test('Claude keeps the caption before the completion marker in the thinking process', () => {
  const caption = '比较数据库表与 Redis 有序集合两种方案'
  const repeatedCaption = caption + '\n\uF003\n' + caption
  const body = '建议使用 **数据库表**。'
  const completion = '\n\n【任务完成】\n\n' + body
  const captured = repeatedCaption + completion
  for (const prefix of [caption, repeatedCaption, caption + ' \uF003 ' + caption]) {
    const text = prefix + completion
    assert.equal(shared.cleanFocusAnswer(text, 'claude'), body)
    assert.equal(shared.cleanFocusAnswer(text, 'deepseek'), text)
    assert.deepEqual(clone(shared.focusReplyParts(text, 'claude')), [{ kind: 'reasoning', text: caption }])
  }
  for (const example of ['> ' + captured, '### ' + captured, '    ' + captured, '~~~text\n' + captured,
    '正文。\n\n' + captured, caption + '\n\n' + body, caption + '\n\uF003\n另一个标题' + completion]) {
    assert.equal(shared.cleanFocusAnswer(example, 'claude'), example)
    assert.equal(shared.focusReplyParts(example, 'claude').length, 0)
  }

  const { chat, store } = fixture()
  chat.begin('claude', 'chat-1', '热门搜索词应该保存在哪里？')
  const token = chat.token('claude')
  chat.settled('claude', 'answer', captured)
  chat.snapshot('claude', token, page('answer', body))
  const restarted = new FocusChat('workspace-1', store)
  const [segment] = restarted.turns('claude', 'chat-1')[0].segments
  assert.equal(segment.answer, body)
  assert.deepEqual(clone(segment.parts), [{ kind: 'reasoning', text: caption }])
})

test('multiple commands, internal deliveries and final prose belong to one human turn', () => {
  const { chat, rows } = fixture()
  const id = chat.begin('deepseek', 'chat-1', '修改聊天视图')
  chat.linkUser('deepseek', id, 'human-row')
  chat.snapshot('deepseek', chat.token('deepseek'), page('command-1', '', [{ kind: 'reasoning', text: '检查结构' }]))
  chat.command('deepseek', 'command-1', true)
  chat.delivery('deepseek', 'chat-1', 'command-1', 'sent')
  chat.rawSent('deepseek')
  chat.command('deepseek', 'command-2', true)
  chat.delivery('deepseek', 'chat-1', 'command-2', 'blocked')
  chat.delivery('deepseek', 'chat-1', 'command-2', 'sent')
  chat.rawSent('deepseek')
  chat.settled('deepseek', 'final', '【任务完成】\n新的视图已完成。')
  const turn = onlyTurn(chat)
  assert.equal(chat.turns('deepseek', 'chat-1').length, 1)
  assert.equal(turn.userMessageId, 'human-row')
  assert.deepEqual(Array.from(turn.executionIds), ['command-1', 'command-2'])
  assert.deepEqual(clone(turn.executionCycles), { 'command-1': 0, 'command-2': 1 })
  assert.equal(turn.segments.at(-1).answer, '新的视图已完成。')
  assert.equal(turn.status, 'answered')
  assert.equal(rows.get(id).owner, JSON.stringify(['workspace-1', 'deepseek', 'chat-1']))
  assert.equal(rows.get(id).turn.deliveries['command-2'], 'sent')
})

test('confirmed editing archives the replaced branch and preserves its execution records across restart', () => {
  const { chat, store, rows } = fixture()
  const first = chat.begin('chatgpt', 'chat-1', '第一轮')
  chat.linkUser('chatgpt', first, 'user-1')
  chat.settled('chatgpt', 'answer-1', '第一轮回复')
  const second = chat.begin('chatgpt', 'chat-1', '第二轮')
  chat.linkUser('chatgpt', second, 'user-2')
  chat.command('chatgpt', 'command-2', true)
  chat.rawSent('chatgpt')
  chat.settled('chatgpt', 'answer-2', '第二轮回复')
  const third = chat.begin('chatgpt', 'chat-1', '第三轮')
  chat.linkUser('chatgpt', third, 'user-3')
  chat.settled('chatgpt', 'answer-3', '第三轮回复')
  const oldToken = chat.token('chatgpt')
  const revision = chat.revise('chatgpt', 'chat-1', '改后的第二轮', [second, third], ['user-2', 'row-2', 'user-3', 'row-3'])
  chat.linkUser('chatgpt', revision, 'user-new')
  chat.snapshot('chatgpt', oldToken, page('answer-3', '旧快照不能成为新回复'))
  assert.deepEqual(Array.from(chat.turns('chatgpt', 'chat-1'), turn => turn.id), [first, revision])
  assert.equal(chat.ownsTurn('chatgpt', second), false, 'late attachment captures cannot resurrect the old turn')
  assert.equal(chat.turns('chatgpt', 'chat-1').at(-1).segments.length, 0)
  assert.ok(chat.supersededExecutionIds('chatgpt', 'chat-1').has('command-2'))
  assert.equal(rows.get(second).turn.executionIds[0], 'command-2', 'archived execution linkage is retained')
  const restarted = new FocusChat('workspace-1', store)
  assert.deepEqual(Array.from(restarted.turns('chatgpt', 'chat-1'), turn => turn.userText), ['第一轮', '改后的第二轮'])
  assert.deepEqual(Array.from(restarted.hiddenMessageIds('chatgpt', 'chat-1')).sort(), ['row-2', 'row-3', 'user-2', 'user-3'])
  assert.deepEqual(Array.from(restarted.hiddenMessageIds('chatgpt', 'chat-2')), [], 'another conversation stays independent')
})

test('a second edit inherits hidden rows from previous branches and allows a normal next turn', () => {
  const { chat, store } = fixture()
  const original = chat.begin('chatgpt', 'chat-1', '原消息')
  chat.settled('chatgpt', 'answer-old', '原回复')
  const first = chat.revise('chatgpt', 'chat-1', '第一次修改', [original], ['row-old'])
  chat.settled('chatgpt', 'answer-first', '第一次回复')
  const second = chat.revise('chatgpt', 'chat-1', '第二次修改', [first], ['row-first'])
  chat.settled('chatgpt', 'answer-second', '第二次回复')
  chat.begin('chatgpt', 'chat-1', '正常追问')
  const restarted = new FocusChat('workspace-1', store)
  assert.deepEqual(Array.from(restarted.turns('chatgpt', 'chat-1'), turn => turn.id), [second, chat.currentTurnId('chatgpt')])
  assert.deepEqual(Array.from(restarted.hiddenMessageIds('chatgpt', 'chat-1')).sort(), ['row-first', 'row-old'])
})

test('settled Markdown wins over a late stream while final reasoning can finish', () => {
  const { chat } = fixture()
  chat.begin('deepseek', 'chat-1', '说明结果')
  const token = chat.token('deepseek')
  chat.settled('deepseek', 'answer', '**最终正文**')
  chat.snapshot('deepseek', token, page('answer', '旧的片段', [{ kind: 'reasoning', text: '最后的思考' }]))
  assert.equal(onlyTurn(chat).segments[0].answer, '**最终正文**')
  assert.equal(onlyTurn(chat).segments[0].parts[0].text, '最后的思考')
  chat.snapshot('deepseek', token, page('older-history', '错误正文', [{ kind: 'reasoning', text: '错误的思考' }]))
  assert.equal(onlyTurn(chat).segments[0].parts[0].text, '最后的思考')
})

test('stale poll tokens and history commands cannot attach to another cycle or chat', () => {
  const { chat } = fixture()
  chat.begin('deepseek', 'chat-1', '第一轮')
  const token = chat.token('deepseek')
  chat.command('deepseek', 'old-history', false)
  assert.equal(onlyTurn(chat).executionIds.length, 0)
  chat.rawSent('deepseek')
  chat.snapshot('deepseek', token, page('stale', '不应出现'))
  assert.equal(onlyTurn(chat).segments.length, 0)
  chat.context('deepseek', 'chat-2')
  chat.snapshot('deepseek', token, page('stale', '不应串会话'))
  assert.equal(chat.turns('deepseek', 'chat-2').length, 0)
  chat.delivery('deepseek', 'chat-1', 'old-history', 'sent')
  assert.equal(typeof chat.begin('chatgpt', 'chat-1', '另一平台'), 'string')
})

test('home-to-conversation binding survives the conversation insert race', () => {
  const { chat, store, rows } = fixture()
  store.blocked = true
  const id = chat.begin('deepseek', null, '从首页开始')
  chat.linkUser('deepseek', id, 'human')
  chat.context('deepseek', 'chat-1')
  chat.flush()
  assert.equal(rows.size, 0)
  store.blocked = false
  chat.flush()
  assert.equal(rows.get(id).turn.userMessageId, 'human')
  assert.equal(rows.get(id).turn.userText, '从首页开始')
  assert.equal(chat.ownsTurn('deepseek', id), true)
  chat.context('deepseek', 'chat-2')
  assert.equal(chat.ownsTurn('deepseek', id), false)
})

test('end-task and restored history cannot be resurrected by late events', () => {
  const { chat, store } = fixture()
  chat.begin('deepseek', 'chat-1', '进行中的任务')
  chat.parseFailed('deepseek')
  assert.equal(onlyTurn(chat).notice, 'parse-failed')
  const token = chat.token('deepseek')
  chat.stop('deepseek')
  chat.rawSent('deepseek')
  chat.command('deepseek', 'late-command', true)
  chat.settled('deepseek', 'late-answer', '已结束后到达')
  chat.snapshot('deepseek', token, page('late', '旧片段'))
  assert.equal(onlyTurn(chat).status, 'stopped')
  assert.equal(onlyTurn(chat).segments.length, 0)
  chat.begin('deepseek', 'chat-1', '另一个任务')
  const restored = new FocusChat('workspace-1', store)
  assert.equal(restored.turns('deepseek', 'chat-1').at(-1).status, 'stopped')
  const anotherWorkspace = new FocusChat('workspace-2', store)
  assert.equal(anotherWorkspace.turns('deepseek', 'chat-1').length, 0)
})

test('one platform switch enables the focus view for all five platforms', () => {
  for (const id of ['deepseek', 'chatgpt', 'gemini', 'claude', 'aistudio']) assert.equal(shared.supportsFocusView(id), true, id)
  for (const id of ['toString', '']) assert.equal(shared.supportsFocusView(id), false, id)
  assert.equal(shared.focusPlatformLabel('chatgpt'), 'ChatGPT')
  assert.equal(shared.focusPlatformLabel('gemini'), 'Gemini')
  assert.equal(shared.focusPlatformLabel('claude'), 'Claude')
  assert.equal(shared.focusPlatformLabels(), 'DeepSeek、ChatGPT、Gemini、Claude、AI Studio')
  const { chat } = fixture()
  assert.equal(chat.begin('toString', 'chat-1', '不应建立专注轮次'), undefined)
  assert.equal(chat.turns('toString', 'chat-1').length, 0)
  assert.equal(typeof chat.begin('claude', 'chat-1', 'Claude 专注轮次'), 'string')
})

test('after a restart the interrupted turn resumes once the task shows it is still running', () => {
  const { chat, store } = fixture()
  chat.begin('deepseek', 'chat-1', '进行中的任务')
  chat.command('deepseek', 'cmd-1', true)
  const restarted = new FocusChat('workspace-1', store)
  assert.equal(restarted.turns('deepseek', 'chat-1').at(-1).status, 'stopped', 'restored work is history until proven live')
  // A restored, non-live command is history and does not resume anything.
  restarted.command('deepseek', 'old-command', false)
  assert.equal(restarted.turns('deepseek', 'chat-1').at(-1).status, 'stopped')
  restarted.rawSent('deepseek')
  restarted.command('deepseek', 'cmd-2', true)
  const turn = restarted.turns('deepseek', 'chat-1').at(-1)
  assert.equal(turn.status, 'working')
  assert.deepEqual(turn.executionIds, ['cmd-1', 'cmd-2'])
  assert.ok(turn.executionCycles['cmd-2'] > turn.executionCycles['cmd-1'], 'resumed steps never share the old cycle')
  restarted.settled('deepseek', 'answer-1', '任务完成')
  assert.equal(restarted.turns('deepseek', 'chat-1').at(-1).status, 'answered')
})

test('a turn the user ended stays stopped across a restart, whatever the page does', () => {
  const { chat, store } = fixture()
  chat.begin('deepseek', 'chat-1', '进行中的任务')
  chat.stop('deepseek')
  const restarted = new FocusChat('workspace-1', store)
  restarted.turns('deepseek', 'chat-1')
  restarted.rawSent('deepseek')
  restarted.command('deepseek', 'cmd-1', true)
  assert.equal(restarted.turns('deepseek', 'chat-1').at(-1).status, 'stopped')
  assert.deepEqual(restarted.turns('deepseek', 'chat-1').at(-1).executionIds, [])
})

test('a re-rendered history answer replaces only the saved prose of that same answer', () => {
  const { chat, store } = fixture()
  chat.begin('chatgpt', 'chat-1', '画一张图')
  chat.settled('chatgpt', 'msg-chart', 'CPU内存0%25%50%1234')
  chat.begin('chatgpt', 'chat-1', '执行命令')
  chat.command('chatgpt', 'msg-command', true)
  const restarted = new FocusChat('workspace-1', store)
  restarted.refreshAnswer('chatgpt', 'chat-1', 'msg-chart', '> 📊 **图表**\n> - 1: 20%')
  restarted.refreshAnswer('chatgpt', 'chat-1', 'msg-command', '不应写入命令段')
  restarted.refreshAnswer('chatgpt', 'chat-1', 'msg-unknown', '无关回答')
  const turns = new FocusChat('workspace-1', store).turns('chatgpt', 'chat-1')
  assert.equal(turns[0].segments[0].answer, '> 📊 **图表**\n> - 1: 20%', 'saved, so it survives another restart')
  assert.equal(turns[1].segments[0].answer, '', 'a command segment stays a command')
  assert.equal(turns.length, 2)
})

test('a completion-only empty answer can be backfilled with a generated image gallery, while protocol segments stay empty', () => {
  const { chat, store } = fixture()
  const imageLayout = '<!--focus-layout {"version":1,"sourceMessageId":"image-turn:6b279c95-7358-83e8-aa04-7d1370e9d8b2","label":"生成的图片","width":960,"kind":"gallery","root":{"tag":"figure","children":[{"tag":"img","attrs":{"src":"data:image/webp;base64,YQ==","alt":"雪山湖泊"}}]}} -->\n> 图片已生成，可在原始网页查看。'
  chat.begin('chatgpt', 'chat-1', '生成一张风景图')
  chat.settled('chatgpt', 'msg-image-done', '【任务完成】')
  chat.begin('chatgpt', 'chat-1', '普通完成')
  chat.settled('chatgpt', 'msg-plain-done', '【任务完成】')
  chat.begin('chatgpt', 'chat-1', '执行命令')
  chat.command('chatgpt', 'msg-command', true)
  const restarted = new FocusChat('workspace-1', store)
  restarted.refreshAnswer('chatgpt', 'chat-1', 'msg-image-done', '【任务完成】\n\n' + imageLayout)
  restarted.refreshAnswer('chatgpt', 'chat-1', 'msg-plain-done', '不应写入普通文本')
  restarted.refreshAnswer('chatgpt', 'chat-1', 'msg-command', imageLayout)
  const turns = new FocusChat('workspace-1', store).turns('chatgpt', 'chat-1')
  assert.equal(turns[0].segments[0].answer, imageLayout)
  assert.equal(turns[1].segments[0].answer, '')
  assert.equal(turns[2].segments[0].answer, '')
})

test('a Claude search card is removed from saved prose even when the rendered text key changed', () => {
  const { chat, store } = fixture()
  const title = 'Searched the web, read 3 pages'
  const answer = '结论见[引用](https://example.com/citation)。'
  const legacy = `${title}Results[搜索结果](https://example.com/result)\n\n${answer}`
  chat.begin('claude', 'chat-1', '联网查资料')
  chat.settled('claude', 'text:before:100', legacy)
  chat.begin('claude', 'chat-1', '另一轮')
  chat.settled('claude', 'text:other:72', `普通回答。\n\n${answer}`)

  const restarted = new FocusChat('workspace-1', store)
  assert.equal(restarted.claudeHistoryAnswerId('chat-1', 'text:after:101', '截断的正文', title), 'text:after:101')
  const savedId = restarted.claudeHistoryAnswerId('chat-1', 'text:after:101', answer, title)
  assert.equal(savedId, 'text:before:100')
  restarted.refreshAnswer('claude', 'chat-1', savedId, answer)
  const turns = new FocusChat('workspace-1', store).turns('claude', 'chat-1')
  assert.equal(turns[0].segments[0].answer, answer)
  assert.equal(turns[0].segments[0].sourceMessageId, 'text:before:100')
  assert.equal(turns[1].segments[0].answer, `普通回答。\n\n${answer}`)
})

test('persisted file-upload status takes precedence over shell delivery state', () => {
  assert.equal(shared.focusDelivery({ kind: 'read_files', deliveryStatus: 'sent' }, 'pending'), 'sent')
  assert.equal(shared.focusDelivery({ kind: 'read_files', deliveryStatus: 'unknown' }, 'pending'), 'failed')
  assert.equal(shared.focusDelivery({ kind: 'read_files', deliveryStatus: 'cancelled' }, 'pending'), undefined)
  assert.equal(shared.focusDelivery({ kind: 'command' }, 'blocked'), 'blocked')
})

test('successful background startups release legacy pending delivery without inventing a sent result', () => {
  const record = { kind: 'command', background: true, status: 'done' }
  assert.equal(shared.focusDelivery(record, 'pending'), 'background')
  assert.equal(shared.focusDelivery(record), 'background')
  for (const delivery of ['sent', 'blocked', 'failed', 'superseded', 'background']) {
    assert.equal(shared.focusDelivery(record, delivery), delivery)
  }
  for (const status of ['pending', 'running', 'failed', 'interrupted', 'timeout', 'skipped']) {
    assert.equal(shared.focusDelivery({ ...record, status }, 'pending'), 'pending')
  }
  assert.equal(shared.focusDelivery({ ...record, background: false }, 'pending'), 'pending')
})

test('background handoff and its eventual final reply persist as one answered human turn', () => {
  const { chat, store } = fixture()
  chat.begin('deepseek', 'chat-1', '创建页面并启动服务')
  chat.command('deepseek', 'startup', true)
  chat.delivery('deepseek', 'chat-1', 'startup', 'background')
  chat.rawSent('deepseek')
  chat.settled('deepseek', 'created', '正在等待后台构建。')
  chat.rawSent('deepseek')
  chat.settled('deepseek', 'final', '【任务完成】\n页面已托管，访问验证通过。')
  const turn = onlyTurn(new FocusChat('workspace-1', store))
  assert.equal(turn.status, 'answered')
  assert.equal(turn.deliveries.startup, 'background')
  assert.deepEqual(Array.from(turn.segments, segment => segment.answer), ['', '正在等待后台构建。', '页面已托管，访问验证通过。'])
})

test('attachment payloads are bounded and cannot request arbitrary local file paths', () => {
  const file = { fileName: '截图.png', mimeType: 'image/png', sizeBytes: 3, dataBase64: 'YWJj' }
  assert.equal(shared.validFocusFiles([file]), true)
  assert.equal(shared.validFocusFiles([]), true)
  for (const fileName of ['../secret.txt', 'C:\\secret.txt', 'nested/file.txt', '\u0000image.png']) {
    assert.equal(shared.validFocusFiles([{ ...file, fileName }]), false)
  }
  assert.equal(shared.validFocusFiles(Array(4).fill(file)), false)
  assert.equal(shared.validFocusFiles([{ ...file, sizeBytes: shared.FOCUS_MAX_FILE_BYTES + 1 }]), false)
  assert.equal(shared.validFocusFiles([{ ...file, dataBase64: 'not base64' }]), false)
  assert.equal(shared.validFocusFiles([{ ...file, sizeBytes: 0, dataBase64: '' }]), false)
})

test('a file-only human turn persists attachment metadata without an internal result bubble', () => {
  const { chat, rows } = fixture()
  const files = [{ fileName: '资料.pdf', mimeType: 'application/pdf', sizeBytes: 1234 }]
  const id = chat.begin('deepseek', 'chat-1', '', files)
  chat.settled('deepseek', 'answer', '已阅读附件。')
  assert.equal(onlyTurn(chat).userText, '')
  assert.deepEqual(clone(onlyTurn(chat).userAttachments), files)
  assert.deepEqual(rows.get(id).turn.userAttachments, files)
  assert.equal(chat.turns('deepseek', 'chat-1').length, 1)
})

test('Claude Thinking status indicators are stripped from focus answers without hiding normal prose', () => {
  for (const status of ['Thinking', 'Thinking...', 'Thinking…', 'Thinkingrunning', 'Thinking running', '\n\n  Thinkingrunning\n\n']) {
    assert.equal(shared.cleanFocusAnswer(status, 'claude'), '')
    assert.equal(shared.focusReplyParts(status, 'claude').length, 0)
  }
  const withCompletion = 'Thinkingrunning\n\n【任务完成】\n\n建议保留 **现有架构**。'
  assert.equal(shared.cleanFocusAnswer(withCompletion, 'claude'), '建议保留 **现有架构**。')
  assert.equal(shared.focusReplyParts(withCompletion, 'claude').length, 0)

  const withCaptionAndCompletion = 'Thinking\n\n比较数据库表与缓存方案\n\n【任务完成】\n\n建议使用数据库表。'
  assert.equal(shared.cleanFocusAnswer(withCaptionAndCompletion, 'claude'), '建议使用数据库表。')
  assert.deepEqual(clone(shared.focusReplyParts(withCaptionAndCompletion, 'claude')), [{ kind: 'reasoning', text: '比较数据库表与缓存方案' }])

  assert.equal(shared.cleanFocusAnswer('Thinkingrunning\n\n这是当前项目的介绍。', 'claude'), '这是当前项目的介绍。')
  assert.equal(shared.cleanFocusAnswer('Thinkingrunning', 'chatgpt'), 'Thinkingrunning')

  for (const text of ['Thinking about the architecture first.', '> Thinkingrunning', '    Thinking', '```text\nThinking\n```', '第一段。\n\nThinking']) {
    assert.equal(shared.cleanFocusAnswer(text, 'claude'), text)
  }
})

test('Claude thinking captions ending with a single icon glyph strip cleanly without hiding non-completion prose', () => {
  const raw = 'Checking how the search joins and sorts rows\uF003\n\n【任务完成】\n\n**优化点**：示例。'
  assert.equal(shared.cleanFocusAnswer(raw, 'claude'), '**优化点**：示例。')
  assert.deepEqual(clone(shared.focusReplyParts(raw, 'claude')), [{ kind: 'reasoning', text: 'Checking how the search joins and sorts rows' }])

  const duplicated = 'Checking how the search joins and sorts rows\n\uF003\nChecking how the search joins and sorts rows\n\n【任务完成】\n\n正文。'
  assert.equal(shared.cleanFocusAnswer(duplicated, 'claude'), '正文。')
  assert.deepEqual(clone(shared.focusReplyParts(duplicated, 'claude')), [{ kind: 'reasoning', text: 'Checking how the search joins and sorts rows' }])

  const normalProse = 'Checking how the search joins and sorts rows\uF003\n\n正文内容。'
  assert.equal(shared.cleanFocusAnswer(normalProse, 'claude'), normalProse)
  assert.equal(shared.focusReplyParts(normalProse, 'claude').length, 0)
})

test('fallback plain-text settle upgrades to formatted Markdown once snapshot or history refresh recovers it', () => {
  const { chat } = fixture()
  const turn = () => chat.turns('claude', 'chat-1')[0]
  chat.begin('claude', 'chat-1', '分析搜索性能')
  const token = chat.token('claude')
  chat.settled('claude', 'text:plain:100', '【任务完成】\n\n纯文本正文。', { fallback: true })
  assert.equal(turn().segments[0].answer, '纯文本正文。')
  assert.equal(turn().segments[0].fallback, true)

  const upgradedId = chat.snapshot('claude', token, { ...page('text:markdown:108', '**优化点**：示例。\n\n- 第一条 `searchCategories`', [
    { kind: 'reasoning', text: 'Checking how the search joins and sorts rows' }
  ]), generating: 'idle' })
  assert.equal(upgradedId, 'text:plain:100', 'keeps the original sourceMessageId bound to stored history')
  assert.equal(turn().segments[0].sourceMessageId, 'text:plain:100')
  assert.equal(turn().segments[0].answer, '**优化点**：示例。\n\n- 第一条 `searchCategories`')
  assert.equal(turn().segments[0].fallback, undefined)
  assert.equal(turn().segments[0].parts[0].text, 'Checking how the search joins and sorts rows')

  const second = chat.snapshot('claude', token, { ...page('text:markdown:108', '不应覆盖已升级正文'), generating: 'idle' })
  assert.equal(second, undefined)
  assert.equal(turn().segments[0].answer, '**优化点**：示例。\n\n- 第一条 `searchCategories`')

  const { chat: restartedChat, store: secondStore } = fixture()
  restartedChat.begin('claude', 'chat-2', '再次检查')
  restartedChat.settled('claude', 'text:msg:50', '【任务完成】\n\n普通文本', { fallback: true })
  const reloaded = new FocusChat('workspace-1', secondStore)
  reloaded.refreshAnswer('claude', 'chat-2', 'text:msg:50', '**恢复后的 Markdown**')
  const reloadedTurn = reloaded.turns('claude', 'chat-2')[0]
  assert.equal(reloadedTurn.segments[0].answer, '**恢复后的 Markdown**')
  assert.equal(reloadedTurn.segments[0].fallback, undefined)
})

test('rawSent settles the leaving segment, records parse-failure cycles, and rejects stale segment ids across cycles', () => {
  const { chat } = fixture()
  const turn = () => chat.turns('gemini', 'chat-1')[0]
  chat.begin('gemini', 'chat-1', '查看项目结构')
  const firstToken = chat.token('gemini')
  chat.snapshot('gemini', firstToken, page('refusal-msg', '我只是一个语言模型'))
  assert.equal(turn().segments[0].settled, false)

  chat.rawSent('gemini')
  assert.equal(turn().segments[0].settled, true)
  assert.equal(turn().status, 'working')

  const nextToken = chat.token('gemini')
  chat.snapshot('gemini', nextToken, page('refusal-msg', '旧节点不应回流到下一轮'))
  assert.equal(turn().segments.length, 1)

  chat.parseFailed('gemini', { messageId: 'bad-cycle-1', text: '{"command":', parseErrorCode: 'invalid-json' })
  assert.equal(turn().parseFailures[0].cycle, 1)
})

test('Claude settled progress upgrades to full expanded reasoning across snapshots and advanced cycles without downgrading', () => {
  const { chat, store } = fixture()
  const turnId = chat.begin('claude', 'chat-1', '分析并修改配置')
  const liveProgress = { active: true, steps: [{ text: 'Checking config', previous: false }] }
  const token = chat.token('claude')

  chat.snapshot('claude', token, page('text:turn:1', '', [shared.geminiProgressPart(liveProgress)]))
  assert.equal(chat.turns('claude', 'chat-1')[0].segments[0].parts[0].progress.active, true)

  chat.command('claude', 'text:turn:1', true)
  chat.rawSent('claude')
  chat.settled('claude', 'text:turn:2', '已完成最终修改。')

  const expanded = [{ kind: 'reasoning', text: 'Thought for 12s\n\nInspected the full config graph.' }]
  chat.refreshReasoning('claude', 'chat-1', 'text:turn:1', expanded)
  chat.snapshot('claude', chat.token('claude'), page('text:turn:2', '已完成最终修改。', [
    { kind: 'reasoning', text: 'Thought for 4s\n\nVerified final answer.' }
  ]))
  // A subsequent collapsed snapshot on a settled segment never downgrades full reasoning back to progress-only.
  chat.snapshot('claude', chat.token('claude'), page('text:turn:2', '已完成最终修改。', [
    shared.geminiProgressPart({ active: false, steps: [{ text: 'Thinking', previous: true }] })
  ]))

  chat.flush()
  const reloaded = new FocusChat('workspace-1', store).turns('claude', 'chat-1').find(turn => turn.id === turnId)
  assert.deepEqual(clone(reloaded.segments[0].parts), expanded)
  assert.deepEqual(clone(reloaded.segments[1].parts), [{ kind: 'reasoning', text: 'Thought for 4s\n\nVerified final answer.' }])
})

test('AI Studio keeps backfilled thoughts with their command after the final reply replaces it on the page', () => {
  const { chat, store } = fixture()
  const id = chat.begin('aistudio', 'chat-1', '查看系统配置')
  const reasoning = { kind: 'reasoning', text: '先读取系统配置，再整理结果。' }
  const source = { kind: 'search', text: '已有来源', url: 'https://example.com/' }
  chat.snapshot('aistudio', chat.token('aistudio'), page('command-1', '', [source]))
  chat.command('aistudio', 'command-1', true)
  chat.rawSent('aistudio')
  chat.settled('aistudio', 'answer-1', '配置如下。')
  chat.refreshReasoning('aistudio', 'chat-1', 'command-1', [reasoning])
  chat.refreshReasoning('aistudio', 'chat-1', 'answer-1', [{ kind: 'reasoning', text: '按部件列出结果。' }])
  chat.snapshot('aistudio', chat.token('aistudio'), page('answer-1', '配置如下。'))

  const restored = new FocusChat('workspace-1', store).turns('aistudio', 'chat-1').find(turn => turn.id === id)
  assert.deepEqual(restored.segments[0].parts, [reasoning, source])
  assert.equal(restored.segments[0].answer, '')
  assert.deepEqual(restored.segments[1].parts, [{ kind: 'reasoning', text: '按部件列出结果。' }])
  assert.equal(restored.segments[1].answer, '配置如下。')
})

test('validFocusCancelDialog and validFocusCancelDialogChoice validate modal payloads strictly', () => {
  assert.equal(shared.validFocusCancelDialogChoice('dismiss'), true)
  assert.equal(shared.validFocusCancelDialogChoice('confirm'), true)
  assert.equal(shared.validFocusCancelDialogChoice('cancel'), false)
  assert.equal(shared.validFocusCancelDialog({
    id: 'mat-mdc-dialog-0',
    title: '要取消生成回答吗？',
    description: '如需提出新问题，你可以等待当前回答被取消，或发起新对话。',
    dismissLabel: '不要',
    confirmLabel: '是，取消'
  }), true)
  assert.equal(shared.validFocusCancelDialog({
    id: 'mat-mdc-dialog-0',
    title: '要取消生成回答吗？',
    dismissLabel: '不要',
    confirmLabel: '是，取消'
  }), true)
  for (const invalid of [
    null,
    { id: '', title: 'a', dismissLabel: '不要', confirmLabel: '是，取消' },
    { id: 'd1', title: '   ', dismissLabel: '不要', confirmLabel: '是，取消' },
    { id: 'd1', title: 'a', dismissLabel: '', confirmLabel: '是，取消' },
    { id: 'd1', title: 'a', dismissLabel: '不要', confirmLabel: 'x'.repeat(81) }
  ]) {
    assert.equal(shared.validFocusCancelDialog(invalid), false)
  }
})

test('FocusChat.stop settles active Gemini progress and mergeFocusChatUpdate clears closed cancelDialog', () => {
  const { chat, store } = fixture()
  chat.begin('gemini', 'chat-1', '查询信息')
  const token = chat.token('gemini')
  chat.snapshot('gemini', token, page('r-1', '', [
    shared.geminiProgressPart({ active: true, steps: [{ text: '正在深入思考...', previous: false }] })
  ]))
  assert.equal(chat.turns('gemini', 'chat-1')[0].segments[0].parts[0].progress.active, true)

  chat.stop('gemini')
  const stopped = new FocusChat('workspace-1', store).turns('gemini', 'chat-1')[0]
  assert.equal(stopped.status, 'stopped')
  assert.equal(stopped.segments[0].settled, true)
  assert.equal(stopped.segments[0].parts[0].progress.active, false)

  const base = {
    sessionId: 'workspace-1', platformId: 'gemini', conversationId: 'chat-1',
    historyCursor: { ownerKey: '["workspace-1","gemini","chat-1"]', presentation: '', turns: 1, executions: '[]' },
    ready: true, nativeDraft: false, generating: 'active', waiting: true,
    turns: [stopped], executions: []
  }
  const dialog = { id: 'mat-mdc-dialog-0', title: '要取消生成回答吗？', dismissLabel: '不要', confirmLabel: '是，取消' }
  const opened = history.mergeFocusChatUpdate(base, { ...base, cancelDialog: dialog })
  assert.deepEqual(opened.cancelDialog, dialog)
  const closed = history.mergeFocusChatUpdate(opened, { ...base, cancelDialog: null, generating: 'idle', waiting: false })
  assert.equal(closed.cancelDialog, null)
})

test('standalone review_report JSON is formatted as readable Markdown instead of being hidden', () => {
  const report = {
    type: 'review_report',
    turn: 'W2T_REVIEW_' + 'a'.repeat(32),
    summary: '发现 1 个 P1 问题',
    notes: ['本次为纯静态审查。'],
    findings: [{
      priority: 'P1',
      title: 'application.yaml 误删工具调用指引',
      trigger: 'MCP 客户端读取 instructions',
      impact: '模型可能跳过 prepare_quiz_question',
      suggestion: '恢复原出题场景指引',
      location: { comparison: 'C1', side: 'new', path: 'backend/src/main/resources/application.yaml', from: 12, to: 20 },
      related: [{ comparison: 'C1', side: 'old', path: 'backend/src/test/GuidanceTest.java', from: 5, to: 5 }],
      resolved: false
    }]
  }
  const json = JSON.stringify(report, null, 2)
  const wrapped = '【任务完成】\n\n```json\n' + json + '\n```'
  const expected = [
    '审查发现',
    '发现 1 个 P1 问题',
    '**[P1] F01 application.yaml 误删工具调用指引**\n`C1 · backend/src/main/resources/application.yaml:12–20`\n- 触发条件 MCP 客户端读取 instructions\n- 影响 模型可能跳过 prepare_quiz_question\n- 建议 恢复原出题场景指引\n- 相关位置 `C1 · backend/src/test/GuidanceTest.java:5（旧侧）`',
    '- 本次为纯静态审查。'
  ].join('\n\n')
  for (const input of [json, 'JSON\n\n' + json, '```json\n' + json + '\n```', wrapped]) {
    assert.equal(shared.cleanFocusAnswer(input, 'gemini'), expected)
    assert.equal(shared.standaloneReviewReportMarkdown(input, 'gemini'), expected)
  }
  assert.equal(shared.cleanFocusAnswer('{"type":"review_report","summary":"","findings":[],"notes":[]}'), '审查发现\n\n未列出具体发现。')
  assert.equal(shared.cleanFocusAnswer('{"type":"review_report"}'), '{"type":"review_report"}')
  assert.equal(shared.cleanFocusAnswer('```json\n{"type":"review_report","summary":"生成中'), '')
  assert.equal(shared.cleanFocusAnswer('{"type":"review_tools","turn":"W2T_REVIEW_' + 'a'.repeat(32) + '"}'), '')
  assert.equal(shared.cleanFocusAnswer('{"type":"repair_patch","turn":"W2T_REVIEW_' + 'a'.repeat(32) + '","patch":""}'), '')
  const example = '下面是示例：\n\n```json\n' + json + '\n```'
  assert.equal(shared.cleanFocusAnswer(example, 'gemini'), example)
  assert.equal(shared.standaloneReviewReportMarkdown(example, 'gemini'), '')

  const { chat, store, rows } = fixture()
  const turnId = chat.begin('gemini', 'chat-review', '继续')
  chat.command('gemini', 'cmd-1', true)
  chat.rawSent('gemini')
  chat.settled('gemini', 'report-1', wrapped)
  assert.equal(chat.turns('gemini', 'chat-review')[0].segments[1].answer, expected)

  // Simulate an older run where cleanFocusAnswer hid the settled report as ''.
  rows.get(turnId).turn.segments[1].answer = ''
  const restored = new FocusChat('workspace-1', store)
  restored.refreshAnswer('gemini', 'chat-review', 'report-1', wrapped)
  restored.refreshAnswer('gemini', 'chat-review', 'cmd-1', wrapped)
  const reloaded = restored.turns('gemini', 'chat-review')[0]
  assert.equal(reloaded.segments[0].answer, '', 'command segment stays empty')
  assert.equal(reloaded.segments[1].answer, expected, 'blanked review_report segment is restored')
})
