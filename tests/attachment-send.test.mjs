// User-run offline regression tests for the actual injected script. No Electron,
// browser session or network. Run: node --test tests/attachment-send.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const interceptorSource = readFileSync(new URL('../src/main/injected/send-interceptor.js', import.meta.url), 'utf8')
const platformExports = {}
const skillExports = {}
new Script(ts.transpileModule(readFileSync(new URL('../src/shared/focus-skills.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText).runInNewContext({ exports: skillExports })
new Script(ts.transpileModule(readFileSync(new URL('../src/shared/platforms.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText).runInNewContext({
  exports: platformExports,
  require(name) {
    assert.equal(name, './types')
    return { isConversationId() { throw new Error('Unexpected conversation validation') } }
  }
})

class ElementFixture {
  nodeType = 1
  isConnected = true
  parentElement = null
  disabled = false
  clicks = 0
  files = []

  constructor(tag, attributes = {}, content = []) {
    this.tagName = tag.toUpperCase()
    this.attributes = { ...attributes }
    this.replaceChildren(...(Array.isArray(content) ? content : [content]))
  }
  get textContent() { return this.childNodes.map((child) => child.nodeType === 3 ? child.nodeValue : child.textContent).join('') }
  get innerText() { return this.textContent }
  get value() { return this.textContent }
  set value(value) { this.replaceChildren(value) }
  get type() { return this.getAttribute('type') || '' }
  get id() { return this.getAttribute('id') || '' }
  get accept() { return this.getAttribute('accept') || '' }
  get multiple() { return this.getAttribute('multiple') !== null }
  getAttribute(name) { return this.attributes[name] ?? null }
  setAttribute(name, value) { this.attributes[name] = String(value) }
  removeAttribute(name) { delete this.attributes[name] }
  getClientRects() { return [{}] }
  focus() {}
  dispatchEvent() { return true }
  click() { this.clicks++; this.onClick?.() }

  replaceChildren(...children) {
    for (const child of this.childNodes || []) child.parentElement = null
    this.childNodes = children.map((child) => typeof child === 'string' ? { nodeType: 3, nodeValue: child } : child)
    for (const child of this.childNodes) child.parentElement = this
  }
  cloneNode(deep) {
    return new ElementFixture(this.tagName, this.attributes, deep ? this.childNodes.map((child) =>
      child.nodeType === 3 ? child.nodeValue : child.cloneNode(true)) : [])
  }
  remove() {
    if (!this.parentElement) return
    this.parentElement.childNodes = this.parentElement.childNodes.filter((child) => child !== this)
    this.parentElement = null
  }
  descendants() {
    return this.childNodes.filter((child) => child.nodeType === 1).flatMap((child) => [child, ...child.descendants()])
  }
  matches(selector) {
    if (selector.includes(',')) return selector.split(',').some((part) => this.matches(part.trim()))
    const required = [...selector.matchAll(/:has\(([^()]*)\)/g)].map(match => match[1])
    if (required.some(part => !this.querySelector(part))) return false
    selector = selector.replace(/:has\([^()]*\)/g, '')
    const excluded = [...selector.matchAll(/:not\(([^()]*)\)/g)].map((match) => match[1])
    if (excluded.some((part) => this.matches(part))) return false
    selector = selector.replace(/:not\([^()]*\)/g, '')
    selector = selector.replace(/(\[[^\]]*\])|#([a-zA-Z_][\w-]*)|\.([a-zA-Z_][\w-]*)/g, (all, attribute, id, name) => attribute || (id ? '[id="' + id + '"]' : '[class~="' + name + '"]'))
    if (selector === '*') return true
    const tag = /^[a-z][\w-]*/i.exec(selector)?.[0] || ''
    if (tag && this.tagName.toLowerCase() !== tag.toLowerCase()) return false
    const attributes = [...selector.matchAll(/\[([\w-]+)(?:([*^$~]?=)"([^"]*)")?\]/g)]
    // Unsupported selectors intentionally fall through to the adapter's simpler selectors.
    if (selector.slice(tag.length).replace(/\[([^\]]*)\]/g, '') !== '') return false
    return attributes.every(([, name, operator, expected]) => {
      const value = this.getAttribute(name)
      if (value === null) return false
      if (!operator) return true
      if (operator === '*=') return value.includes(expected)
      if (operator === '^=') return value.startsWith(expected)
      if (operator === '$=') return value.endsWith(expected)
      if (operator === '~=') return value.split(/\s+/).includes(expected)
      return value === expected
    })
  }
  querySelectorAll(selector) { return this.descendants().filter((node) => node.matches(selector)) }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null }
  closest(selector) {
    for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node
    return null
  }
  contains(node) { return this === node || this.descendants().includes(node) }
  compareDocumentPosition(other) {
    if (this === other) return 0
    let root = this
    while (root.parentElement) root = root.parentElement
    const nodes = [root, ...root.descendants()]
    return nodes.indexOf(this) < nodes.indexOf(other) ? 4 : 2
  }
}

const element = (tag, attributes, content) => new ElementFixture(tag, attributes, content)
const requestedFiles = [
  { fileName: 'api-user-auth-introspect.md', mimeType: 'text/markdown', sizeBytes: 2957 },
  { fileName: 'user_login_api.md', mimeType: 'text/markdown', sizeBytes: 3216 },
  { fileName: 'user_service_login_api_documentation.md', mimeType: 'text/markdown', sizeBytes: 5498 }
]
const shortenedNames = ['api-user-auth-intro...', 'user_login_api.md', 'user_service_login_…']
const token = 'files-offline-regression'

function fixture(files = requestedFiles, pageOverrides = {}, composerTag = 'div', inputAccept = '', startPath = '/c/offline-fixture') {
  const location = { pathname: startPath }
  let now = Date.now()
  class Clock extends Date { static now() { return now } }
  const composer = element(composerTag, composerTag === 'textarea' ? { placeholder: '发送消息' } : { contenteditable: 'true', role: 'textbox' })
  const cards = element('div')
  const add = element('button', { 'aria-label': '添加文件等内容' })
  const send = element('button', { 'aria-label': '发送' })
  const input = element('input', { type: 'file', multiple: '', accept: inputAccept })
  const geminiFieldset = pageOverrides.fileComposerRootSelector === 'fieldset.input-area-fieldset'
  const rootTag = geminiFieldset ? 'fieldset' : pageOverrides.fileComposerRootSelector === 'ms-prompt-box' ? 'ms-prompt-box' : 'form'
  const root = element(rootTag, geminiFieldset ? { class: 'input-area-fieldset' } : {}, [cards, composer, add, send, input])
  if (rootTag === 'ms-prompt-box') composer.setAttribute('aria-label', 'Enter a prompt')
  const body = element('body', {}, [root])
  const listeners = new Map(), reports = []
  const document = {
    body, activeElement: composer,
    createRange: () => ({ selectNodeContents() {} }),
    execCommand: (_command, _ui, text) => { if (text) composer.replaceChildren(text); else composer.replaceChildren(); return true },
    addEventListener(type, callback) {
      listeners.set(type, [...(listeners.get(type) || []), callback])
    },
    querySelectorAll: (selector) => body.querySelectorAll(selector),
    querySelector: (selector) => body.querySelector(selector),
    getElementById: (id) => body.descendants().find((node) => node.getAttribute('id') === id) || null
  }
  const window = { getSelection: () => ({ removeAllRanges() {}, addRange() {} }) }
  new Script(interceptorSource).runInNewContext({
    window, document, location, Date: Clock,
    Element: ElementFixture, HTMLInputElement: ElementFixture, HTMLTextAreaElement: ElementFixture,
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_POSITION_FOLLOWING: 4, DOCUMENT_POSITION_PRECEDING: 2 },
    MouseEvent: class { constructor(type) { this.type = type } },
    Event: class { constructor(type) { this.type = type } },
    MutationObserver: class { observe() {} },
    getComputedStyle: () => ({ visibility: 'visible' }),
    setTimeout: () => 1, clearTimeout() {}, console: { log(line) {
      if (line.startsWith('[cmd-terminal] ')) reports.push(JSON.parse(line.slice('[cmd-terminal] '.length)))
    } }
  })
  const controller = window.__cmdTerminalInterceptor
  controller.configure({ enabled: true, page: { ...platformExports.CHATGPT_PAGE, ...pageOverrides } })
  assert.equal(controller.beginFileSend(token, files), 'ok')
  controller.fileSelectionApplied(token)
  return {
    controller, composer, cards, send, root, body, document, reports, input,
    advanceTime(ms) { now += ms },
    navigate(path) { location.pathname = path },
    render(names, attributes = []) {
      cards.replaceChildren(...names.map((name, index) => element('div', { 'data-fixture-card': '' }, [
        element('span', attributes[index] || {}, name)
      ])))
    },
    status: () => controller.fileSendStatus(token),
    submit: () => controller.submitFileSend(token),
    confirmOnSend({ includeCaption = true } = {}) {
      send.onClick = () => {
        const caption = composer.textContent
        composer.replaceChildren()
        const selectedCards = [...cards.childNodes]
        cards.replaceChildren()
        const sentCards = element('div', {}, selectedCards)
        const turnAttributes = pageOverrides.fileTurnPositionAttr ? { [pageOverrides.fileTurnPositionAttr]: '0' }
          : { class: 'group/user-message', 'data-chatgpt-search-unit-key': 'new-user' }
        const userTurn = element('div', turnAttributes,
          [sentCards, ...(includeCaption && caption ? [element('p', {}, caption)] : [])])
        body.replaceChildren(userTurn, root)
      }
    },
    editAttachments() {
      for (const callback of listeners.get('change') || []) callback({ target: input, isTrusted: true })
    }
  }
}

const studioFiles = [
  { fileName: 'example.jpg', mimeType: 'image/jpeg', sizeBytes: 100 },
  { fileName: 'example.md', mimeType: 'text/markdown', sizeBytes: 100 },
  { fileName: 'example.ts', mimeType: 'text/typescript', sizeBytes: 100 }
]
const studioFixture = () => fixture(studioFiles, { ...platformExports.AISTUDIO_PAGE, sendButtonSelectors: ['button[aria-label="发送"]'] },
  'textarea', 'image/jpeg,.md,.ts', '/prompts/new_chat')
const studioChunk = (id, tag, content = '') => element('ms-prompt-chunk', { id }, [element(tag, {}, content)])
const studioTurn = (id, role, chunks) => element('ms-chat-turn', { id }, [element('div', { 'data-turn-role': role }, chunks)])

test('desktop screenshot acknowledgements on Gemini, Claude and AI Studio require both the result and the image', () => {
  const file = { fileName: 'observation.png', mimeType: 'image/png', sizeBytes: 2048 }
  const computerToken = 'computer-image:img_observation'
  const caption = '{"type":"computer_result","action":"observe","next_step_token":"next"}'
  const prefix = '【工作协议】\n```text\n工具结果回传\n```\n'
  const makeGeminiRow = (attrs, content) => element('div', { class: 'conversation-container', ...attrs }, element('user-query', {}, content))
  const makeClaudeRow = (position, content) => element('div', { 'data-testid': 'transcript-row', 'data-rs-index': position },
    element('div', { class: 'group/message-row ms-auto' }, content))
  const scenarios = [
    {
      page: platformExports.GEMINI_PAGE, path: '/app/0123456789abcdef', draft: element('uploader-file-preview', {}, file.fileName),
      previous: makeGeminiRow({ id: 'previous-turn' }, '打开记事本'),
      sent: (text, hasImage) => [makeGeminiRow({}, [element('p', {}, text), ...(hasImage ? [element('user-query-file-preview', {},
        Object.assign(element('img', { 'data-test-id': 'uploaded-img' }), { src: 'blob:observation' }))] : [])])]
    },
    {
      page: platformExports.CLAUDE_PAGE, path: '/chat/01234567-89ab-cdef-0123-456789abcdef',
      draft: element('div', { 'data-testid': 'file-thumbnail' }, file.fileName),
      previous: makeClaudeRow('0', element('div', { 'data-testid': 'user-message' }, '打开记事本')),
      sent: (text, hasImage) => [makeClaudeRow('1', [element('div', { 'data-testid': 'user-message' }, text),
        ...(hasImage ? [element('div', { 'data-testid': 'file-thumbnail' }, file.fileName)] : [])])]
    },
    {
      page: platformExports.AISTUDIO_PAGE, path: '/prompts/new_chat', composerTag: 'textarea', draft: element('ms-prompt-media', {}, file.fileName),
      previous: studioTurn('turn-old', 'User', [studioChunk('old-caption', 'ms-text-chunk', '打开记事本')]),
      sent: (text, hasImage) => [
        ...(hasImage ? [studioTurn('turn-image', 'User', [studioChunk('observation-image', 'ms-image-chunk')])] : []),
        studioTurn('turn-caption', 'User', [studioChunk('observation-caption', 'ms-text-chunk', text)])
      ]
    }
  ]
  for (const { page, path, draft, previous, sent, composerTag } of scenarios) {
    const app = fixture([file], { ...page, sendButtonSelectors: ['button[aria-label="发送"]'] }, composerTag, 'image/png', path)
    app.controller.releaseFileSend(token)
    app.controller.configure({ computerUseEnabled: true, taskPromptGeneration: 3, prefix,
      promptInjectionEnabled: true, injectionMode: 'delta', injectionReason: 'changed', injectionPlanToken: 'task-3' })
    app.body.replaceChildren(previous, app.root)
    assert.equal(app.controller.beginComputerFileSend(computerToken, [file], { path, generation: 3 }), 'ok', path)
    app.controller.fileSelectionApplied(computerToken)
    app.cards.replaceChildren(draft)
    assert.equal(app.controller.prepareFileSendCaption(computerToken, caption), true, path)
    assert.ok(app.composer.textContent.includes('```text'), path)
    const rendered = app.composer.textContent.replace(/```(?:text)?/g, '')
    app.send.onClick = () => {
      app.composer.replaceChildren()
      app.cards.replaceChildren()
      app.body.replaceChildren(previous, ...sent(rendered, false), app.root)
    }
    assert.equal(app.controller.submitFileSend(computerToken), true, path)
    assert.equal(app.controller.fileSendStatus(computerToken).status, 'confirming', path)
    app.advanceTime(5000)
    assert.equal(app.controller.fileSendStatus(computerToken).status, 'confirming', path)
    app.body.replaceChildren(previous, ...sent(rendered.replace(caption, '不同的结果'), true), app.root)
    assert.equal(app.controller.fileSendStatus(computerToken).status, 'confirming', path)
    app.body.replaceChildren(previous, ...sent(rendered, true), app.root)
    assert.equal(app.controller.fileSendStatus(computerToken).status, 'sent', path)
    assert.equal(app.controller.fileSendStatus(computerToken).status, 'sent', path)
    assert.equal(app.send.clicks, 1, path)
    assert.equal(app.reports.filter(event => event.event === 'sent-raw' && event.attachmentKind === 'computer').length, 1, path)
  }
})

test('AI Studio confirms split attachment rows and their next caption once', () => {
  const app = studioFixture()
  app.cards.replaceChildren(...studioFiles.map(({ fileName }) => element('ms-prompt-media', {}, fileName)))
  assert.equal(app.controller.prepareFileSendCaption(token, '请读附件'), true)
  const sentRows = [
    studioTurn('turn-image', 'User', [studioChunk('image-one', 'ms-image-chunk')]),
    studioTurn('turn-markdown', 'User', [studioChunk('file-one', 'ms-file-chunk')]),
    studioTurn('turn-code', 'User', [studioChunk('file-two', 'ms-file-chunk')]),
    studioTurn('turn-caption', 'User', [studioChunk('caption-one', 'ms-text-chunk', '请读附件')])
  ]
  app.send.onClick = () => {
    app.composer.replaceChildren()
    app.cards.replaceChildren()
    app.body.replaceChildren(...sentRows.slice(0, 3), app.root)
  }
  assert.equal(app.submit(), true)
  assert.equal(app.status().status, 'confirming', 'attachment rows alone cannot acknowledge a captioned send')
  app.body.replaceChildren(...sentRows, studioTurn('turn-403', 'Model', [studioChunk('reply-403', 'ms-text-chunk')]), app.root)
  assert.equal(app.status().status, 'sent')
  assert.equal(app.submit(), false)
  assert.equal(app.send.clicks, 1)
})

test('AI Studio can confirm a reused user row only with fresh attachment chunks and the added caption', () => {
  for (const fresh of [true, false]) {
    const app = studioFixture(), oldCaption = '原提示词', newCaption = '请读附件'
    const fileChunks = [studioChunk('image-one', 'ms-image-chunk'), studioChunk('file-one', 'ms-file-chunk'), studioChunk('file-two', 'ms-file-chunk')]
    app.body.replaceChildren(studioTurn('turn-user', 'User', [studioChunk('caption-old', 'ms-text-chunk', oldCaption), ...(fresh ? [] : fileChunks)]), app.root)
    app.cards.replaceChildren(...studioFiles.map(({ fileName }) => element('ms-prompt-media', {}, fileName)))
    assert.equal(app.controller.prepareFileSendCaption(token, newCaption), true)
    app.send.onClick = () => {
      app.composer.replaceChildren()
      app.cards.replaceChildren()
      app.body.replaceChildren(studioTurn('turn-user', 'User', [...fileChunks,
        studioChunk('caption-old', 'ms-text-chunk', `${oldCaption}\n${newCaption}`)]), app.root)
    }
    assert.equal(app.submit(), true)
    assert.equal(app.status().status, fresh ? 'sent' : 'confirming')
    if (!fresh) {
      app.advanceTime(5000)
      assert.equal(app.status().status, 'confirming', 'an old attachment row cannot qualify for the preview grace period')
    }
    assert.equal(app.submit(), false)
    assert.equal(app.send.clicks, 1)
  }
})

test('AI Studio reports the upload approval dialog and rejects types outside the native accept list', () => {
  const app = studioFixture()
  app.body.replaceChildren(element('ms-copyright-acknowledgement-dialog'), app.root)
  assert.equal(app.status().status, 'attachment-approval-required')
  assert.equal(app.submit(), false)
  assert.equal(app.send.clicks, 0)
  app.controller.releaseFileSend(token)
  app.body.replaceChildren(app.root)
  assert.equal(app.controller.beginFileSend('unsupported', [{ fileName: 'example.exe', mimeType: 'application/octet-stream', sizeBytes: 100 }]), 'unsupported-file-type')
})

test('AI Studio auto-clicks Acknowledge on copyright notice once and never clicks Drive auth dialogs', () => {
  const app = studioFixture()
  const cancel = element('button', {}, 'Cancel')
  const acknowledge = element('button', {}, 'Acknowledge')
  const dialog = element('ms-copyright-acknowledgement-dialog', {}, [cancel, acknowledge])
  acknowledge.onClick = () => { app.body.replaceChildren(app.root) }
  app.body.replaceChildren(dialog, app.root)
  assert.equal(app.status().status, 'uploading')
  assert.equal(acknowledge.clicks, 1)
  assert.equal(cancel.clicks, 0)
  assert.equal(app.status().status, 'uploading')

  // A dialog that remains open after clicking Acknowledge times out safely without re-clicking.
  const stuckAck = element('button', {}, 'Acknowledge')
  const stuckDialog = element('ms-copyright-acknowledgement-dialog', {}, [element('button', {}, 'Cancel'), stuckAck])
  app.body.replaceChildren(stuckDialog, app.root)
  assert.equal(app.status().status, 'uploading')
  assert.equal(stuckAck.clicks, 1)
  app.advanceTime(2500)
  assert.equal(app.status().status, 'attachment-approval-required')
  assert.equal(stuckAck.clicks, 1)

  // beginFileSend reports attachment-approval-pending once while Acknowledge closes the dialog.
  app.controller.releaseFileSend(token)
  const retryAck = element('button', {}, 'Acknowledge')
  const retryDialog = element('ms-copyright-acknowledgement-dialog', {}, [retryAck])
  retryAck.onClick = () => { app.body.replaceChildren(app.root) }
  app.body.replaceChildren(retryDialog, app.root)
  assert.equal(app.controller.beginFileSend('retry-after-ack', studioFiles), 'attachment-approval-pending')
  assert.equal(retryAck.clicks, 1)
  assert.equal(app.controller.beginFileSend('retry-after-ack', studioFiles), 'ok')
  app.controller.releaseFileSend('retry-after-ack')

  // Google Drive auth dialogs must never be auto-clicked.
  const authButton = element('button', {}, 'Acknowledge')
  app.body.replaceChildren(element('ms-auth-request-dialog', {}, [authButton]), app.root)
  assert.equal(app.controller.beginFileSend('auth-blocked', studioFiles), 'attachment-approval-required')
  assert.equal(authButton.clicks, 0)
})

test('Markdown and its question are acknowledged only when both appear in the same user turn', () => {
  for (const includeCaption of [true, false]) {
    const app = fixture([{ fileName: 'deepseek-context.md', mimeType: 'text/markdown', sizeBytes: 100 }])
    app.render(['deepseek-context.md'])
    const caption = '请读取附件。\n我的问题：Compose 是什么？'
    assert.equal(app.controller.prepareFileSendCaption(token, caption), true)
    assert.equal(app.composer.textContent, caption)
    assert.equal(app.controller.prepareFileSendCaption(token, caption), false, 'never insert twice')
    assert.equal(app.status().status, 'ready')
    app.confirmOnSend({ includeCaption })
    assert.equal(app.submit(), true)
    assert.equal(app.status().status, includeCaption ? 'sent' : 'confirming')
    if (!includeCaption) {
      assert.equal(app.status().turnFilesSeen, true)
      assert.equal(app.status().captionSeen, false)
    }
    assert.equal(app.submit(), false)
    assert.equal(app.send.clicks, 1)
  }
})

test('a user-edited caption stops automatic submission without replacing the edit', () => {
  const app = fixture()
  app.render(requestedFiles.map(file => file.fileName))
  assert.equal(app.controller.prepareFileSendCaption(token, '原问题'), true)
  app.composer.replaceChildren('用户修改后的问题')
  assert.equal(app.status().status, 'busy')
  assert.equal(app.submit(), false)
  assert.equal(app.composer.textContent, '用户修改后的问题')
  assert.equal(app.send.clicks, 0)
})

test('a due full prompt never accompanies an attachment result caption', () => {
  const files = [{ fileName: 'result.md', mimeType: 'text/markdown', sizeBytes: 100 }]
  const app = fixture(files), prefix = '【角色】\n完整的终端约定。\n\n'
  app.controller.configure({ enabled: true, promptInjectionEnabled: true, prefix,
    injectionMode: 'full', injectionPlanToken: 'attachment-refresh', taskPromptGeneration: 0,
    prefixIncludesReplyProtocol: true, replyProtocolVersion: 1, replyProtocolFullLength: 8,
    contextPrefixUsage: { estimatedTokens: 10, characters: prefix.length + 2 } })
  app.render(['result.md'])
  assert.equal(app.controller.prepareFileSendCaption(token, '文件结果'), true)
  assert.equal(app.composer.textContent, '文件结果', 'the refresh waits for the next human send')
})

test('Gemini file results carry the short reply contract only with prompt injection enabled', () => {
  const file = { fileName: 'result.md', mimeType: 'text/markdown', sizeBytes: 100 }
  const reminder = '【回复约定】Web2Term 执行协议\n\n'
  for (const enabled of [true, false]) {
    const app = fixture([file], { ...platformExports.GEMINI_PAGE, fileComposerRootSelector: 'form' })
    app.controller.configure({ enabled, promptInjectionEnabled: enabled, replyProtocolPrefix: reminder,
      replyProtocolOnToolResults: true, replyProtocolVersion: 1 })
    app.cards.replaceChildren(element('uploader-file-preview', {}, file.fileName))
    assert.equal(app.controller.prepareFileSendCaption(token, '文件结果'), true)
    assert.equal(app.composer.textContent, enabled ? reminder + '\u2063\u2063文件结果' : '文件结果')
  }
})

test('DeepSeek screenshot observations skip shell/search reminders while Gemini desktop screenshots retain them', () => {
  const image = { fileName: 'obs.png', mimeType: 'image/png', sizeBytes: 100 }
  const reminder = '【回复约定】DeepSeek 终端提醒\n\n'
  const computerToken = 'computer-image:img_obs'
  for (const [commandResult, expectedPrefix] of [[false, ''], [true, reminder + '\u2063\u2063']]) {
    const app = fixture([image], { ...platformExports.GEMINI_PAGE, fileComposerRootSelector: 'form' })
    app.controller.releaseFileSend(token)
    app.controller.configure({ enabled: true, promptInjectionEnabled: true, computerUseEnabled: true,
      replyProtocolPrefix: reminder, replyProtocolOnToolResults: true, replyProtocolVersion: 1 })
    assert.equal(app.controller.beginComputerFileSend(computerToken, [image], {
      path: '/c/offline-fixture', generation: 0, ...(commandResult ? { commandResult: true } : {})
    }), 'ok')
    app.controller.fileSelectionApplied(computerToken)
    app.cards.replaceChildren(element('uploader-file-preview', {}, image.fileName))
    assert.equal(app.controller.prepareFileSendCaption(computerToken, '{"type":"computer_result"}'), true)
    assert.equal(app.composer.textContent, expectedPrefix + '{"type":"computer_result"}')
  }
})

test('attachment result captions cannot confirm an injection after the task changes', () => {
  const app = fixture()
  app.render(requestedFiles.map(file => file.fileName))
  app.controller.configure({ injectionMode: 'full', injectionPlanToken: 'old-task', prefix: 'SYSTEM\n\n', taskPromptGeneration: 0 })
  assert.equal(app.controller.prepareFileSendCaption(token, '结果'), true)
  app.controller.configure({ taskPromptGeneration: 1 })
  assert.equal(app.status().status, 'busy')
  assert.equal(app.submit(), false)
  assert.equal(app.reports.some(event => event.event === 'sent-raw'), false)
})

// 2026-11-03 compaction logs: a send from the new-chat page stayed busy once the site moved to the conversation it created.
const newConversation = '/c/6ae9a301-5d94-83e8-953a-c604b6fafcdc'
test('a caption sent from the new-chat page confirms after the site moves to the conversation it creates', () => {
  const files = [{ fileName: 'source.md', mimeType: 'text/markdown', sizeBytes: 100 }]
  const app = fixture(files, {}, 'div', '', '/')
  app.render(['source.md'])
  assert.equal(app.controller.prepareFileSendCaption(token, '请压缩附件中的对话'), true)
  app.confirmOnSend()
  assert.equal(app.submit(), true)
  app.navigate(newConversation)
  assert.equal(app.status().status, 'sent')
})

test('only that one move is followed: an existing conversation, a non-conversation route or a second move stay busy', () => {
  const files = [{ fileName: 'source.md', mimeType: 'text/markdown', sizeBytes: 100 }]
  for (const [start, moves] of [[newConversation, ['/c/0123456789abcdef']], ['/', ['/library']], ['/', [newConversation, '/c/0123456789abcdef']]]) {
    const app = fixture(files, {}, 'div', '', start)
    app.render(['source.md'])
    assert.equal(app.controller.prepareFileSendCaption(token, '结果'), true)
    // Without the caption in the turn it stays confirming, so an intermediate check cannot finish the send.
    app.confirmOnSend({ includeCaption: false })
    assert.equal(app.submit(), true)
    for (const move of moves) { app.navigate(move); app.status() }
    assert.equal(app.status().status, 'busy', `${start} -> ${moves.join(' -> ')}`)
  }
})

test('the new-chat route is not followed before the message is submitted', () => {
  const files = [{ fileName: 'source.md', mimeType: 'text/markdown', sizeBytes: 100 }]
  const app = fixture(files, {}, 'div', '', '/')
  app.render(['source.md'])
  assert.equal(app.controller.prepareFileSendCaption(token, '结果'), true)
  app.navigate(newConversation)
  assert.equal(app.status().status, 'busy')
  assert.equal(app.submit(), false)
})

test('DeepSeek textarea uploads Markdown before inserting its caption and acknowledges both in the new virtual row', () => {
  const app = fixture([{ fileName: 'deepseek-context.md', mimeType: 'text/markdown', sizeBytes: 100 }], {
    ...platformExports.DEEPSEEK_PAGE, sendButtonSelectors: ['button[aria-label="发送"]']
  }, 'textarea')
  app.render(['deepseek-context.md'])
  assert.equal(app.composer.value, '')
  assert.equal(app.controller.prepareFileSendCaption(token, '附件上下文\r\n问题：Compose 是什么？'), true)
  assert.equal(app.composer.value, '附件上下文\n问题：Compose 是什么？')
  assert.equal(app.status().status, 'ready')
  app.confirmOnSend()
  assert.equal(app.submit(), true)
  assert.equal(app.status().status, 'sent')
  assert.equal(app.send.clicks, 1)
})

function focusImageSend(text, selectedSkills = ['computer']) {
  const file = { fileName: 'image.png', mimeType: 'image/png', sizeBytes: 882009 }
  const app = fixture([file])
  app.controller.releaseFileSend(token)
  app.controller.configure({ prefix: 'SYSTEM\n\n' })
  const payload = skillExports.focusSkillMessage(text, selectedSkills)
  assert.equal(app.controller.beginFocusFileSend(token, [file], payload, '/c/offline-fixture', selectedSkills), 'ok')
  app.controller.fileSelectionApplied(token)
  app.render([file.fileName])
  assert.equal(app.controller.prepareFocusFileSendCaption(token), true)
  assert.ok(app.composer.textContent.includes(payload), 'send the complete skill instructions and original task')
  assert.equal(app.status().status, 'ready')
  const sentImage = () => {
    const image = element('img', { alt: file.fileName })
    Object.assign(image, { src: 'https://example.test/sent-image.png', naturalWidth: 2047, naturalHeight: 1103 })
    return image
  }
  return { ...app, payload, file, sentImage }
}

test('ChatGPT confirms skills, image and human text after native Markdown rendering removes fences', () => {
  const text = '还是不行'
  for (const selectedSkills of [['computer']]) {
    const app = focusImageSend(text, selectedSkills)
    app.send.onClick = () => {
      const rendered = app.composer.textContent.replace(/```json\n/g, '').replace(/```/g, '')
      assert.equal(rendered.includes(app.payload), false, 'the raw skill prefix no longer occurs in the rendered turn')
      app.composer.replaceChildren(); app.cards.replaceChildren()
      app.body.replaceChildren(element('div', { class: 'group/user-message', 'data-chatgpt-search-unit-key': 'new-user' },
        [app.sentImage(), element('p', {}, rendered)]), app.root)
    }
    assert.equal(app.submit(), true)
    assert.equal(app.status().status, 'sent')
    assert.equal(app.status().status, 'sent', 'acknowledgement remains idempotent')
    assert.equal(app.send.clicks, 1)
    const confirmed = app.reports.filter(report => report.event === 'user-message')
    assert.equal(confirmed.length, 1)
    assert.equal(confirmed[0].text, text, 'the recorded goal excludes skill instructions')
    assert.deepEqual(confirmed[0].userSkills, selectedSkills)
    assert.equal(confirmed[0].focusFiles[0].fileName, 'image.png')
    assert.equal(app.reports.findLast(report => report.event === 'sent').text, text)
  }
})

test('a new image turn containing only skill instructions cannot confirm missing or different human text', () => {
  for (const renderedTask of ['', '另外一个问题']) {
    const app = focusImageSend('还是不行')
    const prefix = skillExports.focusSkillPrefix(['computer']).replace(/```json\n/g, '').replace(/```/g, '')
    // Even an exact old user message cannot stand in for the newly submitted task.
    const oldTurn = element('div', { class: 'group/user-message', 'data-chatgpt-search-unit-key': 'old-user' },
      [app.sentImage(), element('p', {}, '还是不行')])
    app.body.replaceChildren(oldTurn, app.root)
    app.send.onClick = () => {
      app.composer.replaceChildren(); app.cards.replaceChildren()
      app.body.replaceChildren(oldTurn, element('div', { class: 'group/user-message', 'data-chatgpt-search-unit-key': 'new-user' },
        [app.sentImage(), element('p', {}, prefix + renderedTask)]), app.root)
    }
    assert.equal(app.submit(), true)
    const status = app.status()
    assert.equal(status.status, 'confirming')
    assert.equal(status.newTurnSeen, true)
    assert.equal(status.turnFilesSeen, true)
    assert.equal(status.captionSeen, false)
    assert.equal(app.reports.some(report => report.event === 'user-message'), false)
    assert.equal(app.send.clicks, 1)
  }
})

test('skills with an image and no text keep attachment-only confirmation and skill references', () => {
  const app = focusImageSend('')
  app.send.onClick = () => {
    app.composer.replaceChildren(); app.cards.replaceChildren()
    app.body.replaceChildren(element('div', { class: 'group/user-message', 'data-chatgpt-search-unit-key': 'new-user' },
      [app.sentImage()]), app.root)
  }
  assert.equal(app.submit(), true)
  assert.equal(app.status().status, 'sent')
  const confirmed = app.reports.find(report => report.event === 'user-message')
  assert.equal(confirmed.text, '')
  assert.deepEqual(confirmed.userSkills, ['computer'])
  assert.equal(app.send.clicks, 1)
})

test('DeepSeek confirms a focus upload when user and assistant messages share a virtual row', () => {
  const file = { fileName: 'screen.png', mimeType: 'image/png', sizeBytes: 40991 }
  for (const key of ['0', '-2', 'message-pair']) {
    const app = fixture([file], { ...platformExports.DEEPSEEK_PAGE, sendButtonSelectors: ['button[aria-label="发送"]'] }, 'textarea')
    // Start the actual focus path so confirmation must report the original user text and owned token.
    app.controller.releaseFileSend(token)
    // The focus sender also reads the native primary control's idle icon.
    app.send.setAttribute('class', 'ds-button--primary ds-button--circle')
    app.send.replaceChildren('发送', element('svg', {}, [element('path', { d: 'M8.3125 0.980206' })]))
    app.controller.configure({ prefix: 'SYSTEM\n\n' })
    const text = '请帮我检查图片中的配置管理用途。'
    assert.equal(app.controller.beginFocusFileSend(token, [file], text, '/c/offline-fixture'), 'ok')
    app.controller.fileSelectionApplied(token)
    app.render([file.fileName])
    assert.equal(app.controller.prepareFocusFileSendCaption(token), true)
    app.send.onClick = () => {
      const caption = app.composer.value
      app.composer.replaceChildren()
      const cards = [...app.cards.childNodes]
      app.cards.replaceChildren()
      const user = element('div', { class: 'ds-message' }, [...cards, element('p', {}, caption)])
      const assistant = element('div', { class: 'ds-message' }, [element('div', { class: 'ds-think-content' }, '正在思考…')])
      app.body.replaceChildren(element('div', { 'data-virtual-list-item-key': key }, [user, assistant]), app.root)
    }
    assert.equal(app.submit(), true)
    assert.equal(app.status().status, 'sent', key)
    assert.equal(app.status().status, 'sent', 'polling the same acknowledgement is idempotent')
    assert.equal(app.send.clicks, 1)
    const confirmed = app.reports.filter(report => report.event === 'user-message')
    assert.equal(confirmed.length, 1)
    assert.equal(confirmed[0].text, text)
    assert.equal(confirmed[0].focusSendToken, token)
    assert.equal(confirmed[0].focusFiles[0].fileName, file.fileName)
  }
})

test('DeepSeek ignores old user messages and a new assistant quoting the caption and filename', () => {
  const file = { fileName: 'screen.png', mimeType: 'image/png', sizeBytes: 40991 }
  const app = fixture([file], { ...platformExports.DEEPSEEK_PAGE, sendButtonSelectors: ['button[aria-label="发送"]'] }, 'textarea')
  app.render([file.fileName])
  const caption = '请分析这张配置图片。'
  assert.equal(app.controller.prepareFileSendCaption(token, caption), true)
  const oldUser = element('div', { class: 'ds-message' }, [file.fileName, caption])
  const oldAnswer = element('div', { class: 'ds-message' }, [element('div', { class: 'ds-assistant-message-main-content' }, '之前的回复')])
  app.body.replaceChildren(element('div', { 'data-virtual-list-item-key': '4' }, [oldUser, oldAnswer]), app.root)
  app.send.onClick = () => {
    app.composer.replaceChildren(); app.cards.replaceChildren()
    const answer = element('div', { class: 'ds-message' }, [
      element('div', { class: 'ds-assistant-message-main-content' }, [file.fileName, caption])])
    app.body.replaceChildren(element('div', { 'data-virtual-list-item-key': '4' }, [oldUser, oldAnswer]),
      element('div', { 'data-virtual-list-item-key': '6' }, [answer]), app.root)
  }
  assert.equal(app.submit(), true)
  const status = app.status()
  assert.equal(status.status, 'confirming')
  assert.equal(status.userTurnCount, 1)
  assert.equal(status.newTurnSeen, false)
})

test('DeepSeek accepts and acknowledges a JSONC text alias through an extension-restricted input', () => {
  const file = { fileName: 'opencode.jsonc.txt', mimeType: 'text/plain', sizeBytes: 5020 }
  const app = fixture([file], {
    ...platformExports.DEEPSEEK_PAGE, sendButtonSelectors: ['button[aria-label="发送"]']
  }, 'textarea', '.json,.txt')
  app.render([file.fileName])
  assert.equal(app.status().status, 'ready')
  app.confirmOnSend()
  assert.equal(app.submit(), true)
  assert.equal(app.status().status, 'sent')
  assert.equal(app.send.clicks, 1)
})

test('Gemini preserves the native answer identity and confirms its document and question in the same user query', () => {
  for (const includeCaption of [true, false]) {
    const file = { fileName: 'gemini-context.md', mimeType: 'text/markdown', sizeBytes: 100 }
    const app = fixture([file], {
      ...platformExports.GEMINI_PAGE,
      // The synthetic fixture uses a form for the composer scope; native card,
      // answer, user-query and row selectors use the measured Gemini adapter.
      fileComposerRootSelector: 'form'
    })
    const answer = element('message-content', { id: 'message-content-id-r_0123456789abcdef' }, '已保存的原回答')
    app.body.replaceChildren(answer, app.root)
    assert.equal(app.controller.questionSourceMessageId(answer), 'message-content-id-r_0123456789abcdef')
    app.cards.replaceChildren(element('uploader-file-preview', {}, file.fileName))
    assert.equal(app.status().status, 'ready')
    const question = '请读取附件 gemini-context.md。\n我的问题：这段是什么意思？'
    assert.equal(app.controller.prepareFileSendCaption(token, question), true)
    app.send.onClick = () => {
      app.composer.replaceChildren()
      app.cards.replaceChildren()
      const query = element('user-query', {}, [element('user-query-file-preview', {}, file.fileName),
        ...(includeCaption ? [element('p', {}, question)] : [])])
      app.body.replaceChildren(element('div', { class: 'conversation-container', id: '0' }, [query]), app.root)
    }
    assert.equal(app.submit(), true)
    assert.equal(app.status().status, includeCaption ? 'sent' : 'confirming')
    if (!includeCaption) {
      assert.equal(app.status().turnFilesSeen, true)
      assert.equal(app.status().captionSeen, false)
    }
    assert.equal(app.submit(), false)
    assert.equal(app.send.clicks, 1)
  }
})

test('Gemini confirms the first unkeyed attachment message on home and after the new chat route', () => {
  const file = { fileName: 'source.md', mimeType: 'text/markdown', sizeBytes: 100 }
  const caption = '请压缩 source.md 中的对话'
  for (const [path, expected] of [
    ['/app', 'sent'],
    ['/app/0123456789abcdef', 'sent'],
    ['/app/invalid', 'busy']
  ]) {
    const app = fixture([file], { ...platformExports.GEMINI_PAGE, fileComposerRootSelector: 'form' }, 'div', '', '/app')
    app.cards.replaceChildren(element('uploader-file-preview', {}, file.fileName))
    assert.equal(app.controller.prepareFileSendCaption(token, caption), true)
    app.send.onClick = () => {
      app.composer.replaceChildren()
      app.cards.replaceChildren()
      const query = element('user-query', {}, [element('user-query-file-preview', {}, file.fileName), element('p', {}, caption)])
      app.body.replaceChildren(element('div', { class: 'conversation-container' }, [query]), app.root)
    }
    assert.equal(app.submit(), true)
    app.navigate(path)
    assert.equal(app.status().status, expected, path)
    assert.equal(app.submit(), false)
    assert.equal(app.send.clicks, 1)
  }
})

test('Gemini confirms a keyless Focus image follow-up only after the previous tail and with matching send evidence', () => {
  const file = { fileName: 'image.png', mimeType: 'image/png', sizeBytes: 2048 }
  const text = '请检查这张图中的设置'
  const path = '/app/0123456789abcdef'
  const image = (attrs) => Object.assign(element('img', attrs),
    { src: 'https://example.test/picture.png', naturalWidth: 400, naturalHeight: 300 })
  for (const scenario of ['appended', 'old-row', 'before-tail', 'draft-retained', 'missing-image', 'other-caption']) {
    const app = fixture([file], { ...platformExports.GEMINI_PAGE, fileComposerRootSelector: 'form' }, 'div', '', path)
    app.controller.releaseFileSend(token)
    app.controller.configure({ prefix: 'SYSTEM\n\n' })
    const row = (attrs, query) => element('div', { class: 'conversation-container', ...attrs }, [query])
    const query = (caption, hasImage = true) => element('user-query', {}, [
      ...(hasImage ? [element('user-query-file-preview', {}, [image({ 'data-test-id': 'uploaded-img' })])] : []),
      element('p', {}, caption)
    ])
    const previous = row({ id: 'existing-tail' }, query(text))
    app.body.replaceChildren(previous, app.root)
    assert.equal(app.controller.beginFocusFileSend(token, [file], text, path), 'ok')
    app.controller.fileSelectionApplied(token)
    app.cards.replaceChildren(element('uploader-file-preview', {}, [
      image({ class: 'gem-attachment-style-img', alt: file.fileName }), element('span', {}, file.fileName)
    ]))
    assert.equal(app.controller.prepareFocusFileSendCaption(token), true)
    app.send.onClick = () => {
      if (scenario !== 'draft-retained') app.composer.replaceChildren()
      app.cards.replaceChildren()
      const next = row({}, query(scenario === 'other-caption' ? '另一条消息' : text, scenario !== 'missing-image'))
      if (scenario === 'before-tail') app.body.replaceChildren(next, previous, app.root)
      else if (scenario !== 'old-row') app.body.replaceChildren(previous, next, app.root)
    }
    assert.equal(app.submit(), true, scenario)
    const expected = scenario === 'appended' ? 'sent' : 'confirming'
    assert.equal(app.status().status, expected, scenario)
    assert.equal(app.status().status, expected, scenario)
    const messages = app.reports.filter(report => report.event === 'user-message')
    assert.equal(messages.length, scenario === 'appended' ? 1 : 0, scenario)
    if (messages.length) {
      assert.equal(messages[0].text, text)
      assert.equal(messages[0].focusFiles[0].fileName, file.fileName)
    }
    assert.equal(app.send.clicks, 1, scenario)
  }
})

test('Claude identifies prose and code-only answers and confirms the file and question in the same native user row', () => {
  for (const mode of ['sent', 'missing-caption', 'split-turns']) {
    const file = { fileName: 'claude-context.md', mimeType: 'text/markdown', sizeBytes: 100 }
    const app = fixture([file], {
      ...platformExports.CLAUDE_PAGE, sendButtonSelectors: ['button[aria-label="发送"]']
    })
    const prose = element('div', { class: 'font-claude-response' }, '已保存的原回答')
    const answer = element('div', { 'data-testid': 'assistant-message' }, [
      element('span', { class: 'sr-only' }, 'Claude responded: '), prose
    ])
    const codeOnly = element('div', { 'data-testid': 'assistant-message' }, [element('pre', {}, 'console.log("hello")')])
    app.body.replaceChildren(answer, codeOnly, app.root)
    const sourceKey = app.controller.questionSourceMessageId(prose)
    assert.ok(sourceKey.startsWith('text:'), 'Claude uses the exact capture hash of its owning assistant turn')
    assert.equal(app.controller.questionSourceMessageId(answer), null, 'prose uses the narrower stored answer root')
    assert.ok(app.controller.questionSourceMessageId(codeOnly).startsWith('text:'), 'code-only capture falls back to the explicit assistant turn')
    app.cards.replaceChildren(element('div', { 'data-testid': 'file-thumbnail' }, file.fileName))
    assert.equal(app.status().status, 'ready')
    const question = '请读取附件 claude-context.md。\n我的问题：这段是什么意思？'
    assert.equal(app.controller.prepareFileSendCaption(token, question), true)
    app.send.onClick = () => {
      app.composer.replaceChildren()
      app.cards.replaceChildren()
      const row = element('div', { class: 'group/message-row ms-auto' }, [
        element('div', { 'data-testid': 'file-thumbnail' }, file.fileName),
        ...(mode === 'sent' ? [element('div', { 'data-testid': 'user-message' }, question)] : [])
      ])
      const rows = [element('div', { 'data-testid': 'transcript-row', 'data-rs-index': '0' }, [row])]
      if (mode === 'split-turns') rows.push(element('div', { 'data-testid': 'transcript-row', 'data-rs-index': '1' }, [
        element('div', { class: 'group/message-row ms-auto' }, [element('div', { 'data-testid': 'user-message' }, question)])
      ]))
      app.body.replaceChildren(...rows, app.root)
    }
    assert.equal(app.submit(), true)
    assert.equal(app.status().status, mode === 'sent' ? 'sent' : 'confirming')
    if (mode !== 'sent') {
      assert.equal(app.status().turnFilesSeen, true)
      assert.equal(app.status().captionSeen, false)
    }
    assert.equal(app.submit(), false)
    assert.equal(app.send.clicks, 1)
  }
})

test('Claude file sends from /new follow the created /chat/<uuid> conversation route', () => {
  const file = { fileName: 'source.md', mimeType: 'text/markdown', sizeBytes: 1024 }
  const app = fixture([file], {
    ...platformExports.CLAUDE_PAGE, sendButtonSelectors: ['button[aria-label="发送"]']
  })
  app.navigate('/new')
  app.cards.replaceChildren(element('div', { 'data-testid': 'file-thumbnail' }, file.fileName))
  assert.equal(app.status().status, 'ready')
  const caption = '请读取 source.md 并整理任务交接摘要。'
  assert.equal(app.controller.prepareFileSendCaption(token, caption), true)
  app.send.onClick = () => {
    app.navigate('/chat/fa4e73a6-92b9-4b7b-832c-2de7b09e48bd')
    app.composer.replaceChildren()
    app.cards.replaceChildren()
    app.body.replaceChildren(
      element('div', { 'data-testid': 'transcript-row', 'data-rs-index': '0' }, [
        element('div', { class: 'group/message-row ms-auto' }, [
          element('div', { 'data-testid': 'file-thumbnail' }, file.fileName),
          element('div', { 'data-testid': 'user-message' }, caption)
        ])
      ]),
      app.root
    )
  }
  assert.equal(app.submit(), true)
  assert.equal(app.status().status, 'sent')
})

test('DeepSeek hidden remote decorations do not block Markdown upload or sent confirmation', () => {
  for (const mode of ['no-layout', 'zero-area', 'aria-hidden']) {
    const files = [{ fileName: 'deepseek-context.md', mimeType: 'text/markdown', sizeBytes: 1582 }]
    const app = fixture(files, {
      ...platformExports.DEEPSEEK_PAGE, sendButtonSelectors: ['button[aria-label="发送"]']
    }, 'textarea')
    app.controller.releaseFileSend(token)
    const image = element('img', mode === 'aria-hidden' ? { 'aria-hidden': 'true' } : {})
    Object.assign(image, { src: 'https://static.deepseek.com/offline-decoration.png', naturalWidth: 132, naturalHeight: 132 })
    if (mode === 'no-layout') image.getClientRects = () => []
    image.getBoundingClientRect = () => ({ width: mode === 'aria-hidden' ? 132 : 0, height: mode === 'aria-hidden' ? 132 : 0 })
    app.root.replaceChildren(...app.root.childNodes, image)

    const nextToken = `${token}-${mode}`
    assert.equal(app.controller.beginFileSend(nextToken, files), 'ok', mode)
    app.controller.fileSelectionApplied(nextToken)
    app.render(['deepseek-context.md'])
    assert.equal(app.controller.prepareFileSendCaption(nextToken, '附件上下文\n问题：KVM 是什么？'), true)
    app.confirmOnSend()
    assert.equal(app.controller.submitFileSend(nextToken), true)
    assert.equal(app.controller.fileSendStatus(nextToken).status, 'sent', mode)
    assert.equal(app.send.clicks, 1)
  }
})

test('a collapsed sidebar without conversation links cannot supply draft images', () => {
  for (const [tag, attributes] of [['nav', {}], ['aside', {}], ['div', { role: 'navigation' }]]) {
    for (const source of ['https://example.test/avatar.png', 'blob:offline-avatar']) {
      const app = fixture()
      app.controller.releaseFileSend(token)
      const avatar = element('img')
      Object.assign(avatar, { src: source, naturalWidth: 96, naturalHeight: 96 })
      avatar.getBoundingClientRect = () => ({ width: 32, height: 32 })
      const sidebar = element(tag, attributes, [element('button', {}, [avatar])])
      const shell = element('div', {}, [sidebar, element('div', {}, [app.root])])
      app.body.replaceChildren(shell)

      const snapshot = app.controller.attachmentDiagnostics([])
      assert.equal(snapshot.rootIsForm, true)
      assert.equal(snapshot.images, 0)
      assert.equal(snapshot.inputFiles, 0)
      assert.equal(app.controller.beginFileSend(`${token}-${tag}-${source}`, requestedFiles), 'ok')
      assert.equal(app.send.clicks, 0)
      assert.equal(sidebar.contains(avatar), true, 'navigation must remain untouched')
    }
  }
})

test('the ignored model picker cannot supply draft images even inside the composer root', () => {
  const app = fixture()
  app.controller.releaseFileSend(token)
  const icon = element('img')
  Object.assign(icon, { src: 'data:image/png;base64,AA==', naturalWidth: 128, naturalHeight: 128 })
  icon.getBoundingClientRect = () => ({ width: 24, height: 24 })
  const model = element('button', { 'aria-label': '选择 ChatGPT 模型' }, [icon])
  app.root.replaceChildren(...app.root.childNodes, model)

  assert.equal(app.controller.attachmentDiagnostics([]).images, 0)
  assert.equal(app.controller.beginFileSend(`${token}-model-icon`, requestedFiles), 'ok')
  assert.equal(model.contains(icon), true)
  assert.equal(app.send.clicks, 0)
})

test('the model picker on an English page is ignored by its language-neutral attributes', () => {
  const app = fixture()
  app.controller.releaseFileSend(token)
  const icon = element('img')
  Object.assign(icon, { src: 'data:image/png;base64,AA==', naturalWidth: 128, naturalHeight: 128 })
  icon.getBoundingClientRect = () => ({ width: 24, height: 24 })
  const model = element('button', { 'aria-label': 'Choose ChatGPT model', 'aria-haspopup': 'menu', 'data-selected-reasoning-effort': 'high' }, [icon])
  app.root.replaceChildren(...app.root.childNodes, model)

  assert.equal(app.controller.attachmentDiagnostics([]).images, 0)
  assert.equal(app.controller.beginFileSend(`${token}-english-model-icon`, requestedFiles), 'ok')
  assert.equal(app.send.clicks, 0)
})

test('adapter assistant and fallback user wrappers bound attachment discovery before history', () => {
  for (const marker of ['assistant', 'user-fallback']) {
    const page = {
      messageSelectors: [], assistantSelectors: marker === 'assistant' ? ['[data-fixture-history]'] : [],
      assistantReplySelectors: [], fileUserTurnSelector: '',
      fileUserTurnFallbackSelector: marker === 'user-fallback' ? '[data-fixture-history]' : ''
    }
    const app = fixture(requestedFiles, page)
    app.controller.releaseFileSend(token)
    const image = element('img')
    Object.assign(image, { src: 'https://example.test/sent.png', naturalWidth: 640, naturalHeight: 480 })
    image.getBoundingClientRect = () => ({ width: 320, height: 240 })
    app.body.replaceChildren(element('div', {}, [element('div', { 'data-fixture-history': '' }, [image]), app.root]))

    assert.equal(app.controller.attachmentDiagnostics([]).images, 0)
    assert.equal(app.controller.beginFileSend(`${token}-${marker}`, requestedFiles), 'ok')
    assert.equal(app.send.clicks, 0)
  }
})

test('an actual image preview button still blocks raw result delivery without touching the draft', async () => {
  const app = fixture()
  app.controller.releaseFileSend(token)
  const image = element('img')
  Object.assign(image, { src: 'blob:offline-user-preview', naturalWidth: 0, naturalHeight: 0 })
  image.getClientRects = () => []
  app.cards.replaceChildren(element('button', {}, [image]))

  assert.equal(app.controller.attachmentDiagnostics([]).images, 1)
  assert.equal(await app.controller.sendRaw('command result'), 'busy')
  assert.equal(app.composer.textContent, '')
  assert.equal(app.cards.contains(image), true)
  assert.equal(app.send.clicks, 0)
})

test('visible remote images, hidden local previews and native draft cards still block a new file send', () => {
  for (const mode of ['visible-remote', 'hidden-blob', 'hidden-data', 'hidden-card']) {
    const app = fixture(requestedFiles, mode === 'hidden-card' ? { fileDraftCardSelector: '[data-fixture-card]' } : {})
    app.controller.releaseFileSend(token)
    const image = element('img')
    Object.assign(image, {
      src: mode === 'hidden-blob' ? 'blob:offline-preview' : mode === 'hidden-data' ? 'data:image/png;base64,AA==' : 'https://example.test/upload.png',
      naturalWidth: mode === 'hidden-blob' || mode === 'hidden-data' ? 0 : 132,
      naturalHeight: mode === 'hidden-blob' || mode === 'hidden-data' ? 0 : 132
    })
    image.getBoundingClientRect = () => ({ width: 132, height: 132 })
    if (mode !== 'visible-remote') image.getClientRects = () => []
    const draft = mode === 'hidden-card' ? element('div', { 'data-fixture-card': '' }, [image]) : image
    app.root.replaceChildren(...app.root.childNodes, draft)

    assert.equal(app.controller.beginFileSend(`${token}-${mode}`, requestedFiles), 'busy', mode)
    assert.equal(app.send.clicks, 0)
    assert.equal(app.root.contains(image), true)
  }
})

test('the three docs can transition from full upload labels to shortened labels and be sent once', () => {
  const app = fixture()
  app.render(requestedFiles.map((file) => file.fileName))
  const progress = element('div', { role: 'progressbar' })
  app.root.replaceChildren(...app.root.childNodes, progress)
  app.send.disabled = true
  assert.deepEqual(Array.from(app.status().nameEvidence, (name) => name.method), ['exact', 'exact', 'exact'])
  assert.equal(app.status().status, 'uploading')

  app.render(shortenedNames)
  progress.remove()
  app.send.disabled = false
  assert.equal(app.status().status, 'ready')
  assert.deepEqual(Array.from(app.status().nameEvidence, (name) => name.method), ['truncated', 'exact', 'truncated'])
  assert.equal(app.status().missingNameCount, 0)
  app.confirmOnSend()
  assert.equal(app.submit(), true)
  assert.equal(app.status().status, 'sent', 'sent-card confirmation must handle the same shortened names')
  assert.equal(app.submit(), false)
  assert.equal(app.send.clicks, 1)
})

test('names on adjacent nodes remain independent even when parent textContent has no separators', () => {
  const app = fixture()
  app.render(shortenedNames)
  assert.equal(app.cards.textContent, shortenedNames.join(''))
  assert.equal(app.status().status, 'ready')
})

test('full title and aria-label hints take precedence over shortened display text', () => {
  const app = fixture()
  app.render(['api…', 'user_login_api.md', 'user…'], [
    { title: requestedFiles[0].fileName }, {}, { 'aria-label': `附件 ${requestedFiles[2].fileName}` }
  ])
  assert.equal(app.status().status, 'ready')
  assert.deepEqual(Array.from(app.status().nameEvidence, (name) => name.method), ['exact', 'exact', 'exact'])
})

test('ChatGPT duplicate counters on all three docs allow submission and sent-card confirmation', () => {
  const app = fixture()
  app.render(requestedFiles.map((file) => file.fileName))
  assert.equal(app.status().status, 'ready')
  app.render([
    'api-user-auth-introspect(1).md', 'user_login_api(1).md', 'user_service_login_api_documentation(1).md'
  ])
  assert.equal(app.status().status, 'ready')
  assert.equal(app.status().missingNameCount, 0)
  assert.deepEqual(Array.from(app.status().nameEvidence, (name) => name.method), ['renamed', 'renamed', 'renamed'])
  app.confirmOnSend()
  assert.equal(app.submit(), true)
  assert.equal(app.status().status, 'sent')
  assert.equal(app.send.clicks, 1)
})

test('duplicate counters work with shortened names, suffixes, and a space before the counter', () => {
  const app = fixture()
  app.render(['api-user-auth-intro…(1).md', 'user_login_api (2).md', 'user_service_login_…documentation(3).md'])
  assert.equal(app.status().status, 'ready')
  assert.deepEqual(Array.from(app.status().nameEvidence, (name) => name.method), ['truncated', 'renamed', 'truncated'])
})

test('a duplicate alias cannot also acknowledge an explicitly requested numbered file', () => {
  const files = ['user_login_api.md', 'user_login_api(1).md']
    .map((fileName) => ({ fileName, mimeType: 'text/markdown', sizeBytes: 1 }))
  const app = fixture(files)
  app.render(['user_login_api(1).md'])
  assert.deepEqual(Array.from(app.status().nameEvidence, (name) => name.method), ['missing', 'exact'])
  assert.equal(app.submit(), false)
  app.render(['user_login_api(2).md', 'user_login_api(1)(1).md'])
  assert.equal(app.status().status, 'ready')
})

// 2026-11-03: after upload, ChatGPT's card for source.md showed "source" as text and "md" only in labels.
const splitCard = (stem, extensionLabel, remove = true) => element('div', { 'data-fixture-card': '' }, [
  element('span', {}, stem), element('span', { 'aria-label': extensionLabel }, '文件'),
  ...(remove ? [element('button', { 'aria-label': '移除文件' })] : [])
])

test('ChatGPT split stem and extension on one draft card allow submission and sent confirmation', () => {
  const app = fixture([{ fileName: 'source.md', mimeType: 'text/markdown', sizeBytes: 100 }])
  app.render(['source.md'])
  assert.deepEqual(Array.from(app.status().nameEvidence, (name) => name.method), ['exact'])
  app.cards.replaceChildren(splitCard('source', 'MD'))
  assert.equal(app.status().status, 'ready')
  assert.deepEqual(Array.from(app.status().nameEvidence, (name) => name.method), ['split'])
  app.confirmOnSend()
  assert.equal(app.submit(), true)
  assert.equal(app.status().status, 'sent')
  assert.equal(app.send.clicks, 1)
})

test('a split card needs the stem, the extension, a remove control and exactly one matching file', () => {
  const file = { fileName: 'source.md', mimeType: 'text/markdown', sizeBytes: 100 }
  for (const card of [splitCard('source', ''), splitCard('resource', 'md'), splitCard('source', 'txt'), splitCard('source', 'md', false)]) {
    const app = fixture([file])
    app.cards.replaceChildren(card)
    assert.equal(app.status().namesSeen, false)
    assert.equal(app.submit(), false)
  }
  const both = fixture([file, { fileName: 'source.txt', mimeType: 'text/plain', sizeBytes: 100 }])
  both.cards.replaceChildren(splitCard('source', 'md'))
  assert.deepEqual(Array.from(both.status().nameEvidence, (name) => name.method), ['split', 'missing'])
  const disabled = fixture([file], { fileSplitNameCards: false })
  disabled.cards.replaceChildren(splitCard('source', 'md'))
  assert.equal(disabled.status().namesSeen, false)
})

test('duplicate-name compatibility is opt-in and does not carry across page reconfiguration', () => {
  const file = requestedFiles[1]
  const disabled = fixture([file], { fileDuplicateNameSuffix: false })
  disabled.render(['user_login_api(1).md'])
  assert.equal(disabled.status().namesSeen, false)
  const app = fixture([file])
  app.render(['user_login_api(1).md'])
  assert.equal(app.status().status, 'ready')
  const { fileDuplicateNameSuffix, ...page } = platformExports.CHATGPT_PAGE
  assert.equal(fileDuplicateNameSuffix, true)
  app.controller.configure({ page })
  assert.equal(app.status().namesSeen, false)
})

test('Claude underscore duplicate counters and 6-hex suffixes match safely and stay opt-in', () => {
  const file = { fileName: 'group-context-10-20.md', mimeType: 'text/markdown', sizeBytes: 7912 }
  assert.equal(platformExports.CLAUDE_PAGE.fileDuplicateNameSuffix, true)

  for (const renamed of ['group-context-10-20_1.md', 'group-context-10-20_71a8c6.md', 'group-context-1…_71a8c6.md']) {
    const app = fixture([file], { fileDuplicateNameSuffix: true })
    app.render([renamed])
    assert.equal(app.status().status, 'ready', renamed)
    assert.equal(app.status().missingNameCount, 0, renamed)
    assert.deepEqual(Array.from(app.status().nameEvidence, (name) => name.method), [renamed.includes('…') ? 'truncated' : 'renamed'], renamed)
    app.confirmOnSend()
    assert.equal(app.submit(), true, renamed)
    assert.equal(app.status().status, 'sent', renamed)
  }

  for (const renamed of ['group-context-10-20_1.md', 'group-context-10-20_71a8c6.md']) {
    const disabled = fixture([file], { fileDuplicateNameSuffix: false })
    disabled.render([renamed])
    assert.equal(disabled.status().namesSeen, false, renamed)
  }

  for (const bad of [
    'group-context-10-20_0.md', 'group-context-10-20_01.md', 'group-context-10-20_copy.md',
    'group-context-10-20_1.txt', 'group-context-10-20_71a8c67.md', 'group-context-10-20_71a8cg.md',
    'group-context-10-20_71A8C6.md', 'group-context-10-20_71a8c6.txt'
  ]) {
    const check = fixture([file], { fileDuplicateNameSuffix: true })
    check.render([bad])
    assert.equal(check.status().namesSeen, false, bad)
  }

  for (const suffixed of ['group-context-10-20_1.md', 'group-context-10-20_71a8c6.md']) {
    const pair = [file, { fileName: suffixed, mimeType: 'text/markdown', sizeBytes: 1 }]
    const ambiguous = fixture(pair, { fileDuplicateNameSuffix: true })
    ambiguous.render([suffixed])
    assert.deepEqual(Array.from(ambiguous.status().nameEvidence, (name) => name.method), ['missing', 'exact'], suffixed)
  }
})

test('unrelated names, invalid counters, and changed extensions are not duplicate aliases', () => {
  const file = requestedFiles[1]
  for (const name of [
    'user_login_api(0).md', 'user_login_api(01).md', 'user_login_api(copy).md',
    'user_login_api(1).txt', 'user_login_api(1).md.bak', 'other-user_login_api(1).md',
    'user_login_api…(1).txt', 'user_login_api…(copy).md'
  ]) {
    const app = fixture([file])
    app.render([name])
    assert.equal(app.status().namesSeen, false, name)
    assert.equal(app.submit(), false, name)
  }
})

test('inline fragments of a complete name still match as one name', () => {
  const app = fixture()
  app.render(requestedFiles.map((file) => [
    element('span', {}, file.fileName.slice(0, -3)), element('span', {}, '.md')
  ]))
  assert.equal(app.status().status, 'ready')
})

test('normalized Unicode names and image-alt filename hints still match', () => {
  const fileName = 'café.md'
  const normalized = fixture([{ fileName, mimeType: 'text/markdown', sizeBytes: 1 }])
  normalized.render(['cafe\u0301.md'])
  assert.equal(normalized.status().status, 'ready')
  assert.equal(normalized.status().nameEvidence[0].method, 'normalized')

  const pdf = fixture([{ fileName: 'design-document.pdf', mimeType: 'application/pdf', sizeBytes: 1 }], {
    fileDraftCardSelector: '[data-fixture-card]'
  })
  pdf.render([[element('img', { alt: 'design-document.pdf' })]])
  assert.equal(pdf.status().status, 'ready')
  assert.equal(pdf.status().nameEvidence[0].method, 'exact')
})

test('shared shortened prefixes cannot acknowledge two different files', () => {
  const files = ['user_service_login_api_documentation.md', 'user_service_login_api_reference.md']
    .map((fileName) => ({ fileName, mimeType: 'text/markdown', sizeBytes: 1 }))
  const app = fixture(files)
  app.render(['user_service_login_…', 'user_service_login_…'])
  assert.equal(app.status().namesSeen, false)
  assert.equal(app.status().missingNameCount, 2)
  assert.equal(app.status().readyBlockReason, 'attachment-names-missing')
  assert.equal(app.submit(), false)
  assert.equal(app.send.clicks, 0)
})

test('a shortened prefix and suffix can distinguish files with a shared prefix', () => {
  const files = ['user_service_login_api_documentation.md', 'user_service_login_api_reference.md']
    .map((fileName) => ({ fileName, mimeType: 'text/markdown', sizeBytes: 1 }))
  const app = fixture(files)
  app.render(['user_service_login_…documentation.md', 'user_service_login_…reference.md'])
  assert.equal(app.status().status, 'ready')
})

test('one longer filename cannot also acknowledge its shorter filename substring', () => {
  const files = ['report.md', 'annual-report.md'].map((fileName) => ({ fileName, mimeType: 'text/markdown', sizeBytes: 1 }))
  const app = fixture(files)
  app.render(['annual-report.md'])
  assert.deepEqual(Array.from(app.status().nameEvidence, (name) => name.method), ['missing', 'exact'])
  assert.equal(app.submit(), false)
})

test('too-short prefixes, missing cards and mismatched suffixes do not permit sending', () => {
  for (const names of [
    ['api…', 'user_login_api.md', 'user…'],
    shortenedNames.slice(0, 2),
    ['api-user-auth-intro…wrong.md', 'user_login_api.md', 'user_service_login_…']
  ]) {
    const app = fixture()
    app.render(names)
    assert.equal(app.status().status, 'uploading')
    assert.equal(app.status().namesSeen, false)
    assert.equal(app.submit(), false)
  }
})

test('composer text, history and the model selector cannot supply missing attachment names', () => {
  const app = fixture()
  app.render(shortenedNames.slice(1))
  const model = element('button', { 'aria-label': '选择 ChatGPT 模型', title: requestedFiles[0].fileName }, requestedFiles[0].fileName)
  app.root.replaceChildren(...app.root.childNodes, model)
  const history = element('div', { 'data-content-search-unit-key': 'old:user' }, requestedFiles[0].fileName)
  const tooltip = element('div', { role: 'tooltip' }, requestedFiles[0].fileName)
  app.body.replaceChildren(history, app.root, tooltip)
  assert.equal(app.status().namesSeen, false)
  app.composer.replaceChildren(requestedFiles[0].fileName)
  assert.equal(app.status().status, 'busy')
  assert.equal(app.submit(), false)
  assert.equal(app.send.clicks, 0)
})

test('upload progress, disabled send controls and generation still block a matched batch', () => {
  const app = fixture()
  app.render(shortenedNames)
  const progress = element('div', { role: 'progressbar' })
  app.root.replaceChildren(...app.root.childNodes, progress)
  assert.equal(app.status().readyBlockReason, 'upload-in-progress')
  assert.equal(app.submit(), false)
  progress.remove()
  app.send.disabled = true
  assert.equal(app.status().readyBlockReason, 'send-button-disabled')
  assert.equal(app.submit(), false)
  app.send.disabled = false
  const stop = element('button', { 'aria-label': '停止' })
  app.root.replaceChildren(...app.root.childNodes, stop)
  assert.equal(app.status().readyBlockReason, 'still-generating')
  assert.equal(app.submit(), false)
  stop.remove()
  assert.equal(app.status().status, 'ready')
  assert.equal(app.send.clicks, 0)
})

test('user attachment edits are preserved and block programmatic submission', () => {
  const app = fixture()
  app.render(shortenedNames)
  app.editAttachments()
  assert.equal(app.status().status, 'busy')
  assert.equal(app.submit(), false)
  assert.equal(app.cards.childNodes.length, 3)
  assert.equal(app.send.clicks, 0)
})

test('native draft-card scope and card-linked filename tooltips remain supported', () => {
  const app = fixture(requestedFiles, {
    fileDraftCardSelector: '[data-fixture-card]', fileDraftNameReferenceAttribute: 'aria-describedby'
  })
  app.render(['api…', 'user_login_api.md', 'user…'], [
    { 'aria-describedby': 'filename-0' }, {}, { 'aria-describedby': 'filename-2' }
  ])
  const tooltips = [0, 2].map((index) => element('div', { id: `filename-${index}`, role: 'tooltip' }, requestedFiles[index].fileName))
  app.body.replaceChildren(app.root, ...tooltips)
  assert.equal(app.status().status, 'ready')
  app.cards.childNodes[0].remove()
  assert.equal(app.status().namesSeen, false, 'an unreferenced tooltip must not stand in for a removed card')
})

test('Gemini targets the closed upload menu for current and legacy button labels', () => {
  for (const label of ['Upload & tools', '上传和工具', 'Upload files']) {
    const app = fixture(requestedFiles, platformExports.GEMINI_PAGE, 'div', '', '/app')
    app.controller.releaseFileSend(token)
    const trigger = element('button', { 'aria-label': label, 'aria-haspopup': 'menu', 'aria-expanded': 'false' })
    trigger.getBoundingClientRect = () => ({ left: 36, top: 1036, width: 40, height: 40 })
    app.document.elementFromPoint = (x, y) => x === 56 && y === 1056 ? trigger : null
    app.root.replaceChildren(app.composer, trigger, app.send)
    assert.equal(app.controller.beginFileSend(token, requestedFiles), 'ok')
    const click = app.controller.openFileChooser(token)
    assert.equal(click.kind, 'menu', label)
    assert.equal(click.status, 'waiting')
    assert.equal(click.x, 56)
    assert.equal(click.y, 1056)
    assert.equal(click.target.ariaExpanded, 'false')
    assert.equal(trigger.clicks, 0, 'the main process performs the trusted click')
    assert.equal(app.controller.openFileChooser(token), 'waiting', 'the trigger is only targeted once')
  }
})

test('Gemini targets the visible Upload files item when the legacy button is hidden and redacts diagnostic text', () => {
  const secretFiles = [{ fileName: 'secret-notes.md', mimeType: 'text/markdown', sizeBytes: 120 }]
  const app = fixture(secretFiles, platformExports.GEMINI_PAGE, 'div', '', '/app')
  app.controller.releaseFileSend(token)
  const trigger = element('button', { 'aria-label': '上传和工具', 'aria-haspopup': 'menu', 'aria-expanded': 'true' })
  app.root.replaceChildren(app.composer, trigger, app.send)
  const label = element('span', { class: 'label' }, '上传文件')
  const local = element('gem-menu-item', { role: 'menuitem', 'aria-haspopup': 'false', 'aria-label': '上传文件. 文档、数据、代码文件' }, [
    element('mat-icon', { fonticon: 'attach_file', 'aria-hidden': 'true' }, 'attach_file'), label
  ])
  local.getBoundingClientRect = () => ({ left: 344, top: 547, width: 224, height: 37 })
  app.document.elementFromPoint = (x, y) => x === 456 && y === 565.5 ? label : null
  const unsafeItem = element('gem-menu-item', { role: 'menuitem' }, [
    element('span', { class: 'label' }, 'secret-notes.md'),
    element('span', {}, 'https://example.test/private')
  ])
  const legacy = element('button', { role: 'menuitem', 'data-test-id': 'local-images-files-uploader-button', 'aria-hidden': 'true' }, '上传文件')
  const drive = element('gem-menu-item', { role: 'menuitem' }, '从云端硬盘添加')
  const more = element('gem-menu-item', { role: 'menuitem', 'aria-haspopup': 'menu' }, '更多上传选项')
  const gemMenu = element('gem-menu', { role: 'menu', 'data-test-id': 'upload-menu' }, [local, unsafeItem, drive, more, legacy])
  const overlay = element('div', { class: 'cdk-overlay-pane' }, [gemMenu])
  app.body.replaceChildren(app.root, overlay)
  const uploadToken = `${token}-gemini-diag`
  assert.equal(app.controller.beginFileSend(uploadToken, secretFiles), 'ok')
  const diag = app.controller.fileChooserDiagnostics()
  assert.equal(diag.rootFound, true)
  assert.equal(diag.menuCount, 1)
  assert.equal(diag.localSelectorAllCount, 1)
  assert.equal(diag.localEntryCount, 0)
  assert.equal(diag.captionEntryCount, 1)
  assert.equal(diag.menuButtons.length, 1)
  assert.equal(diag.menuButtons[0].ariaExpanded, 'true')
  assert.equal(diag.chooserMenus.length, 1)
  assert.equal(diag.chooserMenus[0].tag, 'gem-menu')
  assert.equal(diag.chooserMenus[0].items[0].tag, 'gem-menu-item')
  assert.equal(diag.chooserMenus[0].items[0].hitMatched, true)
  assert.deepEqual(Array.from(diag.chooserMenus[0].items[0].icons), ['attach_file'])
  assert.equal(diag.chooserMenus[0].items[0].primaryLabel, '上传文件')
  assert.equal(diag.chooserMenus[0].items[1].primaryLabel.startsWith('[file:'), true)
  assert.equal(diag.chooserMenus[0].items[1].text.startsWith('[len:'), true)
  assert.equal(app.controller.openFileChooser(uploadToken), 'waiting', 'first observation waits for menu geometry to stabilize')
  app.advanceTime(100)
  const click = app.controller.openFileChooser(uploadToken)
  assert.equal(click.kind, 'caption')
  assert.equal(click.target.tag, 'gem-menu-item')
  assert.equal(click.status, 'waiting', 'the main process still waits for the native chooser event')
  assert.equal(local.clicks, 0, 'the page returns a click target rather than simulating a click')
  assert.equal(app.controller.openFileChooser(uploadToken), 'waiting', 'the same entry is only targeted once')
})

test('Gemini retry with a leftover failed draft card reports busy instead of local-upload-entry-blocked', () => {
  const mdFiles = [{ fileName: 'README.md', mimeType: 'text/markdown', sizeBytes: 12127 }]
  const app = fixture(mdFiles, platformExports.GEMINI_PAGE, 'div', '', '/app')
  app.controller.releaseFileSend(token)
  const trigger = element('button', { 'aria-label': '上传和工具', 'aria-haspopup': 'menu', 'aria-expanded': 'false' })
  trigger.getBoundingClientRect = () => ({ left: 364, top: 806, width: 32, height: 32 })
  app.document.elementFromPoint = (x, y) => x === 380 && y === 822 ? trigger : null
  const failedCard = element('uploader-file-preview', { 'aria-describedby': 'failed-tip' })
  const failedTip = element('div', { id: 'failed-tip', role: 'tooltip' }, '无法上传')
  app.root.replaceChildren(app.composer, trigger, app.send)
  app.body.replaceChildren(app.root)

  const retryToken = `${token}-gemini-leftover`
  assert.equal(app.controller.beginFileSend(retryToken, mdFiles), 'ok')
  app.controller.fileSelectionApplied(retryToken)
  // Simulate the first upload failing after leaving a card whose tooltip lost the filename.
  app.root.replaceChildren(app.composer, failedCard, trigger, app.send)
  app.body.replaceChildren(app.root, failedTip)
  app.controller.releaseFileSend(retryToken)

  assert.equal(app.controller.beginFileSend(retryToken, mdFiles), 'busy')
  const diag = app.controller.fileChooserDiagnostics(retryToken)
  assert.equal(diag.draftCardCount, 1)
  assert.equal(diag.draftImageCount, 0)
  assert.equal(diag.draftInputFileCount, 0)
  assert.equal(diag.draftUploading, false)
  assert.equal(diag.draftEvidence, true)
  assert.equal(diag.hasFileSend, true)
  assert.equal(diag.fileSendMatches, true)
  assert.equal(diag.fileSendSelected, true)
  assert.equal(diag.programmatic, false)

  // Once the user deletes the leftover failed card, the same token retries cleanly.
  failedCard.remove()
  failedTip.remove()
  assert.equal(app.controller.beginFileSend(retryToken, mdFiles), 'ok')
  const click = app.controller.openFileChooser(retryToken)
  assert.equal(click.kind, 'menu')
  assert.equal(click.status, 'waiting')

  // A draft card appearing between beginFileSend and openFileChooser returns busy instead of false.
  app.root.replaceChildren(app.composer, failedCard, trigger, app.send)
  assert.equal(app.controller.openFileChooser(retryToken), 'busy')
  assert.equal(app.controller.fileChooserDiagnostics(retryToken).draftCardCount, 1)
  assert.equal(app.controller.fileChooserDiagnostics(retryToken).draftEvidence, true)
})

test('Gemini retry still resumes when the uploaded draft card still exposes the requested filename', () => {
  const mdFiles = [{ fileName: 'README.md', mimeType: 'text/markdown', sizeBytes: 12127 }]
  const app = fixture(mdFiles, platformExports.GEMINI_PAGE, 'div', '', '/app')
  app.controller.releaseFileSend(token)
  const card = element('uploader-file-preview', { 'aria-describedby': 'readme-tip' })
  const tip = element('div', { id: 'readme-tip', role: 'tooltip' }, 'README.md')
  app.root.replaceChildren(app.composer, card, app.send)
  app.body.replaceChildren(app.root, tip)

  const resumeToken = `${token}-gemini-resume`
  card.remove()
  tip.remove()
  assert.equal(app.controller.beginFileSend(resumeToken, mdFiles), 'ok')
  app.controller.fileSelectionApplied(resumeToken)
  app.root.replaceChildren(app.composer, card, app.send)
  app.body.replaceChildren(app.root, tip)
  app.controller.releaseFileSend(resumeToken)

  assert.equal(app.controller.beginFileSend(resumeToken, mdFiles), 'resume')
})

test('Gemini unselected same-token retry stays busy without setting programmatic when a draft card exists', () => {
  const mdFiles = [{ fileName: 'README.md', mimeType: 'text/markdown', sizeBytes: 12127 }]
  const app = fixture(mdFiles, platformExports.GEMINI_PAGE, 'div', '', '/app')
  app.controller.releaseFileSend(token)
  const card = element('uploader-file-preview', { 'aria-describedby': 'tip' })
  const tip = element('div', { id: 'tip', role: 'tooltip' }, '无法上传')
  app.root.replaceChildren(app.composer, app.send)
  app.body.replaceChildren(app.root)

  const retryToken = `${token}-gemini-unselected`
  assert.equal(app.controller.beginFileSend(retryToken, mdFiles), 'ok')
  app.controller.releaseFileSend(retryToken)
  app.root.replaceChildren(app.composer, card, app.send)
  app.body.replaceChildren(app.root, tip)

  assert.equal(app.controller.beginFileSend(retryToken, mdFiles), 'busy')
  assert.equal(app.controller.fileChooserDiagnostics(retryToken).programmatic, false)
  assert.equal(app.controller.fileChooserDiagnostics(retryToken).fileSendSelected, false)
})

test('focus file send confirms when ChatGPT strips inline code backticks in the rendered user bubble', () => {
  const mdFiles = [{ fileName: 'group-context-1-3.md', mimeType: 'text/markdown', sizeBytes: 4585 }]
  const reply = '1. 检查 `KnowledgeSearchService.java:226-230` 中 `raw` 与 `bodyLength` 的关系。\n' +
    '2. 运行 `KnowledgeSearchServiceTests` 与 `MarkdownTextTests`。\n' +
    '**验收要求**\n- 不要执行 `git push`。\n' +
    '说明：' + '保留中文注释并确认边界行为。'.repeat(30)
  const focusText = '【群聊上下文】\n【群聊消息】\n\u2063\u2063' + reply
  for (const mode of ['full', 'prefix', 'wrong']) {
    const app = fixture(mdFiles)
    app.controller.releaseFileSend(token)
    app.controller.configure({ prefix: 'SYSTEM\n\n' })
    assert.equal(app.controller.beginFocusFileSend('relay-md', mdFiles, focusText, '/c/offline-fixture', [], true), 'ok')
    app.controller.fileSelectionApplied('relay-md')
    app.render(['group-context-1-3.md'])
    assert.equal(app.controller.prepareFocusFileSendCaption('relay-md'), true)
    app.send.onClick = () => {
      app.composer.replaceChildren()
      const selectedCards = [...app.cards.childNodes]
      app.cards.replaceChildren()
      const stripped = reply.replace(/`/g, '')
      const rendered = mode === 'full' ? stripped : mode === 'prefix' ? stripped.slice(0, 320) : '完全不同的另一条消息'
      const userTurn = element('div', { class: 'group/user-message', 'data-chatgpt-search-unit-key': 'new-user' },
        [element('div', {}, selectedCards), element('p', {}, rendered)])
      app.body.replaceChildren(userTurn, app.root)
    }
    assert.equal(app.controller.submitFileSend('relay-md'), true)
    const status = app.controller.fileSendStatus('relay-md')
    if (mode === 'wrong') {
      assert.equal(status.status, 'confirming')
      assert.equal(status.captionSeen, false)
    } else {
      assert.equal(status.status, 'sent')
    }
  }
})

test('file confirmation preserves literal table delimiters within rendered fenced code', () => {
  const app = fixture()
  const code = '| A | B |\n| --- | --- |\n| C | D |'
  app.render(requestedFiles.map(file => file.fileName))
  assert.equal(app.controller.prepareFileSendCaption(token, ['# Example', '', '```markdown', code, '```'].join('\n')), true)
  app.send.onClick = () => {
    const cards = [...app.cards.childNodes]
    app.composer.replaceChildren()
    app.cards.replaceChildren()
    app.body.replaceChildren(element('div', { class: 'group/user-message', 'data-chatgpt-search-unit-key': 'new-user' }, [
      element('h1', {}, 'Example'), element('pre', {}, element('code', {}, code)), ...cards
    ]), app.root)
  }
  assert.equal(app.submit(), true)
  assert.equal(app.status().status, 'sent')
})

test('clearGroupDraft unconditionally clears idle drafts while protecting live uploads, and releaseFileSend clears unsubmitted group captions', () => {
  const app = fixture()
  app.controller.releaseFileSend(token)

  const personalDraft = 'SYSTEM\n\n\u2063\u2063我自己的私人草稿，提到【群聊消息】'
  app.composer.replaceChildren(personalDraft)
  assert.equal(app.controller.clearGroupDraft(), true)
  assert.equal(app.composer.textContent, '')

  app.composer.replaceChildren()
  app.controller.configure({ prefix: 'SYSTEM\n\n' })
  const caption = '【群聊消息】\n\u2063\u2063开始开发'
  assert.equal(app.controller.beginFocusFileSend('group-draft', requestedFiles, caption, '/c/offline-fixture', [], true), 'ok')
  app.controller.fileSelectionApplied('group-draft')
  app.render(requestedFiles.map(file => file.fileName))
  assert.equal(app.controller.prepareFocusFileSendCaption('group-draft'), true)
  assert.equal(app.controller.clearGroupDraft(), false, 'a live upload owns its draft')
  app.controller.releaseFileSend('group-draft')
  assert.equal(app.composer.textContent, '', 'unsubmitted group upload caption must be cleared on release')

  app.composer.replaceChildren('用户修改过或重启后遗留的草稿')
  assert.equal(app.controller.clearGroupDraft(), true)
  assert.equal(app.composer.textContent, '')
  assert.equal(app.controller.clearGroupDraft(), true, 'already empty composer succeeds')
})

test('Claude confirms focus file send when user bubble renders Markdown lists, bold, and inline code', () => {
  const mdFiles = [{ fileName: 'group-context-10-20.md', mimeType: 'text/markdown', sizeBytes: 7912 }]
  const reply = '条目详情页优化已完成实现、问题修复及代码审查复核，现交由通用软件优化专家查看是否符合预期方案：\n' +
    '- **改动范围**：仅修改 `frontend/src/views/QuestionDetailView.vue`（未提交、未推送、未动后端接口）。\n' +
    '- **已核对的实现要点**：\n' +
    '  - `loadQuestion` 在拿到 `getQuestion` 结果并通过 `requestVersion` 校验后立即展示正文并撤掉骨架屏。\n' +
    '  - 关联请求通过 `Promise.allSettled` 隔离异常，失败仅记录日志，不影响正文阅读。\n' +
    '- **验证状态**：`npm --prefix frontend run build`（`vue-tsc -b && vite build`）实测通过。' +
    '补充说明：'.repeat(30) + '\n【交接】@通用软件优化专家'
  const focusText = '【群聊上下文】群名：知识库优化\n【群聊消息】\n\u2063\u2063' + reply
  const renderedNodes = () => [
    element('p', {}, '条目详情页优化已完成实现、问题修复及代码审查复核，现交由通用软件优化专家查看是否符合预期方案：'),
    element('ul', {}, [
      element('li', {}, [element('strong', {}, '改动范围'), '：仅修改 ', element('code', {}, 'frontend/src/views/QuestionDetailView.vue'), '（未提交、未推送、未动后端接口）。']),
      element('li', {}, [
        element('strong', {}, '已核对的实现要点'), '：',
        element('ul', {}, [
          element('li', {}, [element('code', {}, 'loadQuestion'), ' 在拿到 ', element('code', {}, 'getQuestion'), ' 结果并通过 ', element('code', {}, 'requestVersion'), ' 校验后立即展示正文并撤掉骨架屏。']),
          element('li', {}, ['关联请求通过 ', element('code', {}, 'Promise.allSettled'), ' 隔离异常，失败仅记录日志，不影响正文阅读。'])
        ])
      ]),
      element('li', {}, [
        element('strong', {}, '验证状态'), '：', element('code', {}, 'npm --prefix frontend run build'), '（', element('code', {}, 'vue-tsc -b && vite build'), '）实测通过。' + '补充说明：'.repeat(30)
      ])
    ]),
    element('p', {}, '【交接】@通用软件优化专家')
  ]
  for (const mode of ['full', 'prefix', 'wrong']) {
    const app = fixture(mdFiles, platformExports.CLAUDE_PAGE, 'div', '', '/chat/50588b1c-1023-3a84-bef3-00fd57e46c1a')
    app.send.setAttribute('aria-label', 'Send message')
    app.controller.releaseFileSend(token)
    app.controller.configure({ prefix: '【终端助手】\n\n' })
    assert.equal(app.controller.beginFocusFileSend('claude-md-confirm', mdFiles, focusText, '/chat/50588b1c-1023-3a84-bef3-00fd57e46c1a', [], true), 'ok')
    app.controller.fileSelectionApplied('claude-md-confirm')
    app.cards.replaceChildren(element('div', { 'data-testid': 'file-thumbnail', 'aria-label': 'group-context-10-20_71a8c6.md' }, 'group-context-10-20_71a8c6.md'))
    assert.equal(app.controller.prepareFocusFileSendCaption('claude-md-confirm'), true)
    app.send.onClick = () => {
      app.composer.replaceChildren()
      app.cards.replaceChildren()
      const fileCard = element('div', { 'data-testid': 'file-thumbnail', 'aria-label': 'group-context-10-20_71a8c6.md' }, 'group-context-10-20_71a8c6.md')
      const body = mode === 'full'
        ? renderedNodes()
        : mode === 'prefix'
          ? [element('p', {}, '条目详情页优化已完成实现、问题修复及代码审查复核，现交由通用软件优化专家查看是否符合预期方案：'),
             element('ul', {}, [
               element('li', {}, [element('strong', {}, '改动范围'), '：仅修改 ', element('code', {}, 'frontend/src/views/QuestionDetailView.vue'), '（未提交、未推送、未动后端接口）。']),
               element('li', {}, [element('strong', {}, '已核对的实现要点'), '：']),
               element('li', {}, [element('code', {}, 'loadQuestion'), ' 在拿到 ', element('code', {}, 'getQuestion'), ' 结果并通过 ', element('code', {}, 'requestVersion'), ' 校验后立即展示正文并撤掉骨架屏。']),
               element('li', {}, ['关联请求通过 ', element('code', {}, 'Promise.allSettled'), ' 隔离异常，失败仅记录日志，不影响正文阅读。']),
               element('li', {}, [element('strong', {}, '验证状态'), '：', element('code', {}, 'npm --prefix frontend run build'), '（', element('code', {}, 'vue-tsc -b && vite build'), '）实测通过。' + '补充说明：'.repeat(12)])
             ])]
          : [element('p', {}, '完全不同的另一条消息')]
      const userMessage = element('div', { 'data-testid': 'user-message' }, body)
      const row = element('div', { 'data-testid': 'transcript-row', 'data-rs-index': '48' }, [
        element('div', { class: 'group/message-row ms-auto' }, [fileCard, userMessage, element('button', {}, 'Show more')])
      ])
      app.body.replaceChildren(row, app.root)
    }
    assert.equal(app.controller.submitFileSend('claude-md-confirm'), true, mode)
    const status = app.controller.fileSendStatus('claude-md-confirm')
    if (mode === 'wrong') {
      assert.equal(status.status, 'confirming')
      assert.equal(status.captionSeen, false)
    } else {
      assert.equal(status.status, 'sent', mode)
    }
  }
})

test('Claude confirming mismatch reports metadata-only captionDiag and page-files whitelists it safely', () => {
  const mdFiles = [{ fileName: 'group-context-10-20.md', mimeType: 'text/markdown', sizeBytes: 7912 }]
  const reply = '条目详情页优化已完成审查：\n- **改动范围**：仅修改 `QuestionDetailView.vue`。\n- **验证状态**：构建通过，可以交给专家复核。'
  const focusText = '【群聊上下文】群名：知识库优化\n【群聊消息】\n\u2063\u2063' + reply
  const app = fixture(mdFiles, platformExports.CLAUDE_PAGE, 'div', '', '/chat/50588b1c-1023-3a84-bef3-00fd57e46c1a')
  app.send.setAttribute('aria-label', 'Send message')
  app.controller.releaseFileSend(token)
  app.controller.configure({ prefix: '【终端助手】\n\n' })
  assert.equal(app.controller.beginFocusFileSend('claude-caption-diag', mdFiles, focusText, '/chat/50588b1c-1023-3a84-bef3-00fd57e46c1a', [], true), 'ok')
  app.controller.fileSelectionApplied('claude-caption-diag')
  app.cards.replaceChildren(element('div', { 'data-testid': 'file-thumbnail', 'aria-label': 'group-context-10-20_1.md' }, 'group-context-10-20_1.md'))
  assert.equal(app.controller.prepareFocusFileSendCaption('claude-caption-diag'), true)
  app.send.onClick = () => {
    app.composer.replaceChildren()
    app.cards.replaceChildren()
    const fileCard = element('div', { 'data-testid': 'file-thumbnail', 'aria-label': 'group-context-10-20_1.md' }, 'group-context-10-20_1.md')
    // Render with an altered token so confirmation stays pending and emits captionDiag.
    const userMessage = element('div', { 'data-testid': 'user-message' }, [
      element('p', {}, '条目详情页优化已完成审查：'),
      element('ul', {}, [
        element('li', {}, [element('strong', {}, '改动范围'), '：仅修改 ', element('code', {}, 'OtherView.vue'), '。']),
        element('li', {}, [element('strong', {}, '验证状态'), '：构建通过，可以交给专家复核。'])
      ])
    ])
    const row = element('div', { 'data-testid': 'transcript-row', 'data-rs-index': '46' }, [
      element('div', { class: 'group/message-row ms-auto' }, [
        fileCard,
        userMessage,
        element('button', {}, 'Show more')
      ])
    ])
    app.body.replaceChildren(row, app.root)
  }
  assert.equal(app.controller.submitFileSend('claude-caption-diag'), true)
  const status = app.controller.fileSendStatus('claude-caption-diag')
  assert.equal(status.status, 'confirming')
  assert.equal(status.newTurnSeen, true)
  assert.equal(status.turnFilesSeen, true)
  assert.equal(status.captionSeen, false)
  assert.equal(status.captionDiag.userMessageFound, true)
  assert.equal(status.captionDiag.plainMatchedPrefixLength, '条目详情页优化已完成审查：'.length)
  assert.equal(status.captionDiag.expectedCharKind, 'dash')
  assert.equal(status.captionDiag.actualCharKind, 'han')
  assert.equal(status.captionDiag.mdFullSeen, false)
  assert.equal(status.captionDiag.wordFullSeen, false)
  assert.equal(status.captionDiag.ulCount, 1)
  assert.equal(status.captionDiag.liCount, 2)
  assert.equal(status.captionDiag.strongCount, 2)
  assert.equal(status.captionDiag.codeCount, 1)
  assert.equal(status.captionDiag.collapseToggleSeen, true)
  assert.equal(status.captionDiag.expectedHasListMarker, true)
  assert.equal(status.captionDiag.expectedHasAsterisk, true)
  assert.equal(status.captionDiag.expectedHasBacktick, true)
  assert.equal(JSON.stringify(status.captionDiag).includes('改动范围'), false)

  const pageFilesSource = readFileSync(new URL('../src/main/page-files.ts', import.meta.url), 'utf8')
  const start = pageFilesSource.indexOf('function diagnosticSnapshot(')
  const end = pageFilesSource.indexOf('\n/** Upload through', start)
  assert.ok(start > 0 && end > start)
  const fnCode = ts.transpileModule(pageFilesSource.slice(start, end), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const sanitize = new Script(`${fnCode}\ndiagnosticSnapshot`).runInNewContext({
    sanitizeChooserDiagnostics() {}
  })
  const sanitized = sanitize({
    ...status,
    captionDiag: { ...status.captionDiag, rawTextLeak: 'secret', expectedCharKind: 'dash', actualCharKind: 'secret' }
  })
  assert.equal(sanitized.captionDiag.expectedCharKind, 'dash')
  assert.equal('actualCharKind' in sanitized.captionDiag, false)
  assert.equal('rawTextLeak' in sanitized.captionDiag, false)
  assert.equal(sanitized.captionDiag.mdFullSeen, false)
  assert.equal(sanitized.captionDiag.ulCount, 1)
})

test('ChatGPT pre-hydration shell returns page-loading instead of false busy, then accepts uploads once hydrated', () => {
  const mdFiles = [{ fileName: 'group-context-1-2.md', mimeType: 'text/markdown', sizeBytes: 414 }]
  const app = fixture(mdFiles, platformExports.CHATGPT_PAGE, 'div', '', '/')
  app.controller.releaseFileSend(token)
  const placeholder = element('textarea', { id: 'pending-home-input' })
  const shell = element('div', {}, [
    placeholder,
    element('div', {}, 'window.bootstrap = "file.js ..."; '.repeat(400)),
    element('button', {}, 'a'),
    element('button', {}, 'b')
  ])
  app.body.replaceChildren(shell)
  app.document.activeElement = placeholder
  assert.equal(app.controller.beginFileSend('chatgpt-shell-1', mdFiles), 'page-loading')

  // Even without #pending-home-input, an unhydrated composer shell with no form, send button, or file input reports page-loading.
  const unhydratedComposer = element('div', { contenteditable: 'true', role: 'textbox' })
  shell.replaceChildren(unhydratedComposer, element('div', {}, 'window.bootstrap = "file.js ..."; '.repeat(400)), element('button', {}, 'a'), element('button', {}, 'b'))
  app.document.activeElement = unhydratedComposer
  assert.equal(app.controller.beginFileSend('chatgpt-shell-2', mdFiles), 'page-loading')

  // Once the real composer, form, send button, and file input hydrate, beginFileSend succeeds.
  const composer = element('div', { contenteditable: 'true', role: 'textbox' })
  const send = element('button', { 'aria-label': '发送' })
  const input = element('input', { type: 'file', multiple: '' })
  app.body.replaceChildren(element('form', {}, [composer, send, input]))
  app.document.activeElement = composer
  assert.equal(app.controller.beginFileSend('chatgpt-hydrated', mdFiles), 'ok')
  app.controller.releaseFileSend('chatgpt-hydrated')

  // A real text draft on the hydrated composer still blocks as busy.
  composer.replaceChildren('草稿')
  assert.equal(app.controller.beginFileSend('chatgpt-real-draft', mdFiles), 'busy')
})

test('sendPageFiles bounds hung executeJavaScript calls, honors abort, and maps page-loading to retryable busy', async () => {
  const pageFilesSource = readFileSync(new URL('../src/main/page-files.ts', import.meta.url), 'utf8')
  const code = ts.transpileModule(pageFilesSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const loadPageFiles = () => {
    const exports = {}
    const timers = []
    const fakeSetTimeout = (fn, ms) => {
      const entry = { fn, ms, cleared: false }
      timers.push(entry)
      // Trigger timeouts synchronously on microtask queue for call timeouts only, keeping the test instant.
      if (ms >= 3000) queueMicrotask(() => { if (!entry.cleared) fn() })
      return entry
    }
    const fakeClearTimeout = (entry) => { if (entry) entry.cleared = true }
    new Script(code).runInNewContext({
      exports,
      module: { exports },
      require(id) {
        if (id === 'electron') return { BrowserWindow: { fromWebContents: () => null } }
        if (id === 'node:fs') return { appendFileSync() {}, mkdirSync() {} }
        if (id === 'node:os') return { tmpdir: () => 'C:\\tmp' }
        if (id === 'node:path') return { join: (...parts) => parts.join('\\') }
        if (id === '../shared/deepseek-question') return {
          isQuestionChatHome: () => true,
          selectionQuestionConversation: () => null
        }
        if (id === '../shared/platforms') return {
          isEphemeralConversation: () => false,
          platformById: (pid) => pid === 'chatgpt' ? platformExports.CHATGPT_PLATFORM : undefined
        }
        throw new Error('Unexpected require: ' + id)
      },
      setTimeout: fakeSetTimeout,
      clearTimeout: fakeClearTimeout,
      Date, URL, JSON, Error, Promise, Set, Map, Number, String, Array, Object, Boolean, Math, RegExp, console: { warn() {} }
    })
    return { sendPageFiles: exports.sendPageFiles, timers }
  }
  const makeContents = (handler) => ({
    isDestroyed: () => false,
    getURL: () => 'https://chatgpt.com/',
    executeJavaScript: handler,
    debugger: { isAttached: () => false, attach() {}, detach() {}, on() {}, removeListener() {}, sendCommand: async () => ({}) }
  })
  const files = [{ path: 'C:\\tmp\\ctx.md', fileName: 'ctx.md', mimeType: 'text/markdown', sizeBytes: 100, sha256: 'abc' }]

  // 1) Hung executeJavaScript during begin times out cleanly as busy/page-unresponsive (and release times out cleanly too).
  {
    const { sendPageFiles } = loadPageFiles()
    const reasons = []
    const controller = new AbortController()
    const outcome = await sendPageFiles(
      makeContents(() => new Promise(() => {})),
      'chatgpt', files, 'tok-timeout', () => true, controller.signal,
      { userText: 'hi', group: true, onFailureReason: reason => reasons.push(reason) }
    )
    assert.equal(outcome, 'busy')
    assert.deepEqual(reasons, ['page-unresponsive'])
  }

  // 2) Aborting while executeJavaScript hangs during begin cancels cleanly.
  {
    const { sendPageFiles } = loadPageFiles()
    const controller = new AbortController()
    const promise = sendPageFiles(
      makeContents(script => {
        if (script.includes('beginFocusFileSend')) {
          queueMicrotask(() => controller.abort())
          return new Promise(() => {})
        }
        return Promise.resolve(true)
      }),
      'chatgpt', files, 'tok-abort', () => true, controller.signal,
      { userText: 'hi', group: true }
    )
    assert.equal(await promise, 'cancelled')
  }

  // 3) begin returning page-loading maps to retryable busy with reason page-loading.
  {
    const { sendPageFiles } = loadPageFiles()
    const reasons = []
    const controller = new AbortController()
    const outcome = await sendPageFiles(
      makeContents(script => script.includes('beginFocusFileSend') ? Promise.resolve('page-loading') : Promise.resolve({})),
      'chatgpt', files, 'tok-loading', () => true, controller.signal,
      { userText: 'hi', group: true, onFailureReason: reason => reasons.push(reason) }
    )
    assert.equal(outcome, 'busy')
    assert.deepEqual(reasons, ['page-loading'])
  }
})

test('AI Studio grouped file confirmation matches rendered Markdown tables/inline code, emits captionDiag on mismatch, and respects filesPending grace safely', () => {
  const mdFiles = [{ fileName: 'group-context-1-2.md', mimeType: 'text/markdown', sizeBytes: 6415 }]
  const reply = [
    '| 指标 | 结果 |',
    '| --- | --- |',
    '| - | - |',
    '| A \\| B | 已核对 |',
    '| 浏览器实际跳转耗时 | 尚未实测 |',
    '',
    '提交号：`61f5460`',
    '提交说明：`perf(router): 首屏绘制后空闲预加载常用路由`',
    '【交接】@代码评审'
  ].join('\n')
  const focusText = '【群聊上下文】群名：开发\n【近期群消息增量】见附件 `group-context-1-2.md`。\n【群聊消息】\n\u2063\u2063' + reply
  const renderedReply = [
    element('table', {}, [
      element('thead', {}, element('tr', {}, [element('th', {}, '指标'), element('th', {}, '结果')])),
      element('tbody', {}, [
        element('tr', {}, [element('td', {}, '-'), element('td', {}, '-')]),
        element('tr', {}, [element('td', {}, 'A | B'), element('td', {}, '已核对')]),
        element('tr', {}, [element('td', {}, '浏览器实际跳转耗时'), element('td', {}, '尚未实测')])
      ])
    ]),
    element('p', {}, ['提交号：', element('code', {}, '61f5460')]),
    element('p', {}, ['提交说明：', element('code', {}, 'perf(router): 首屏绘制后空闲预加载常用路由')]),
    element('p', {}, '【交接】@代码评审')
  ]

  // 1) Rendered Markdown table + inline code matches immediately when attachment row is present.
  {
    const app = fixture(mdFiles, { ...platformExports.AISTUDIO_PAGE, sendButtonSelectors: ['button[aria-label="发送"]'] },
      'textarea', '.md,text/*', '/prompts/new_chat')
    app.controller.releaseFileSend(token)
    app.controller.configure({ prefix: '【终端助手】\n\n' })
    assert.equal(app.controller.beginFocusFileSend('aistudio-md-table', mdFiles, focusText, '/prompts/new_chat', [], true), 'ok')
    app.controller.fileSelectionApplied('aistudio-md-table')
    app.cards.replaceChildren(element('ms-prompt-media', {}, 'group-context-1-2.md'))
    assert.equal(app.controller.prepareFocusFileSendCaption('aistudio-md-table'), true)
    app.send.onClick = () => {
      app.composer.replaceChildren()
      app.cards.replaceChildren()
      app.body.replaceChildren(
        studioTurn('turn-file', 'User', [studioChunk('file-1', 'ms-file-chunk')]),
        studioTurn('turn-caption', 'User', [studioChunk('cap-1', 'ms-text-chunk', renderedReply)]),
        app.root
      )
    }
    assert.equal(app.controller.submitFileSend('aistudio-md-table'), true)
    const status = app.controller.fileSendStatus('aistudio-md-table')
    assert.equal(status.status, 'sent')
    assert.equal(status.filesPending, undefined)
    assert.equal(app.reports.filter(event => event.event === 'user-message' && event.submissionId === 'user:group:aistudio-md-table').length, 1)
  }

  // 2) Altered text stays confirming and emits metadata-only captionDiag + groupedDiag (including when table is absent).
  {
    const app = fixture(mdFiles, { ...platformExports.AISTUDIO_PAGE, sendButtonSelectors: ['button[aria-label="发送"]'] },
      'textarea', '.md,text/*', '/prompts/new_chat')
    app.controller.releaseFileSend(token)
    app.controller.configure({ prefix: '【终端助手】\n\n' })
    assert.equal(app.controller.beginFocusFileSend('aistudio-md-mismatch', mdFiles, focusText, '/prompts/new_chat', [], true), 'ok')
    app.controller.fileSelectionApplied('aistudio-md-mismatch')
    app.cards.replaceChildren(element('ms-prompt-media', {}, 'group-context-1-2.md'))
    assert.equal(app.controller.prepareFocusFileSendCaption('aistudio-md-mismatch'), true)
    app.send.onClick = () => {
      app.composer.replaceChildren()
      app.cards.replaceChildren()
      app.body.replaceChildren(
        studioTurn('turn-file', 'User', [element('ms-prompt-chunk', {}, [element('ms-file-chunk', {})])]),
        studioTurn('turn-caption', 'User', [studioChunk('cap-1', 'ms-text-chunk', [
          element('table', {}, element('tbody', {}, element('tr', {}, element('td', {}, '其他内容'))))
        ])]),
        app.root
      )
    }
    assert.equal(app.controller.submitFileSend('aistudio-md-mismatch'), true)
    const status = app.controller.fileSendStatus('aistudio-md-mismatch')
    assert.equal(status.status, 'confirming')
    assert.equal(status.captionSeen, false)
    assert.equal(status.turnFilesSeen, false)
    assert.equal(status.captionDiag.tableCount, 1)
    assert.equal(JSON.stringify(status.captionDiag).includes('61f5460'), false)
    assert.deepEqual(JSON.parse(JSON.stringify(status.groupedDiag)), {
      priorRowsWalked: 1,
      breakReason: 'start',
      cardsFound: 0,
      imagesFound: 0,
      previewCardsFound: 1,
      previewImagesFound: 0,
      expectedFiles: 1,
      expectedImages: 0,
      priorRole: 'user',
      priorCaptionLength: 0,
      priorChunkCount: 1,
      priorChunkWithIdCount: 0,
      priorNewChunkCount: 0,
      priorCardCount: 1
    })
    assert.equal(app.controller.releaseFileSend('aistudio-md-mismatch'), true)
  }

  // 3) Reused AI Studio row where baseline had raw Markdown and post-submit renders it still confirms only the added caption.
  {
    const oldRaw = '旧消息 `old`'
    const newRaw = '新消息 `new`'
    const app = fixture(mdFiles, { ...platformExports.AISTUDIO_PAGE, sendButtonSelectors: ['button[aria-label="发送"]'] },
      'textarea', '.md,text/*', '/prompts/new_chat')
    app.controller.releaseFileSend(token)
    app.controller.configure({ prefix: '【终端助手】\n\n' })
    app.body.replaceChildren(
      studioTurn('turn-user', 'User', [studioChunk('cap-old', 'ms-text-chunk', oldRaw)]),
      app.root
    )
    assert.equal(app.controller.beginFocusFileSend('aistudio-reused-md', mdFiles, newRaw, '/prompts/new_chat', [], true), 'ok')
    app.controller.fileSelectionApplied('aistudio-reused-md')
    app.cards.replaceChildren(element('ms-prompt-media', {}, 'group-context-1-2.md'))
    assert.equal(app.controller.prepareFocusFileSendCaption('aistudio-reused-md'), true)
    app.send.onClick = () => {
      app.composer.replaceChildren()
      app.cards.replaceChildren()
      app.body.replaceChildren(
        studioTurn('turn-user', 'User', [
          studioChunk('file-new', 'ms-file-chunk'),
          studioChunk('cap-old', 'ms-text-chunk', [
            element('p', {}, ['旧消息 ', element('code', {}, 'old')]),
            element('p', {}, ['新消息 ', element('code', {}, 'new')])
          ])
        ]),
        app.root
      )
    }
    assert.equal(app.controller.submitFileSend('aistudio-reused-md'), true)
    assert.equal(app.controller.fileSendStatus('aistudio-reused-md').status, 'sent')
  }

  // 4) Non-computer / non-projectNotes AI Studio captioned send waits for FILE_RENDER_GRACE_MS before confirming filesPending.
  {
    const app = fixture(mdFiles, { ...platformExports.AISTUDIO_PAGE, sendButtonSelectors: ['button[aria-label="发送"]'] },
      'textarea', '.md,text/*', '/prompts/new_chat')
    app.controller.releaseFileSend(token)
    app.controller.configure({ prefix: '【终端助手】\n\n' })
    assert.equal(app.controller.beginFocusFileSend('aistudio-files-pending', mdFiles, focusText, '/prompts/new_chat', [], true), 'ok')
    app.controller.fileSelectionApplied('aistudio-files-pending')
    app.cards.replaceChildren(element('ms-prompt-media', {}, 'group-context-1-2.md'))
    assert.equal(app.controller.prepareFocusFileSendCaption('aistudio-files-pending'), true)
    app.send.onClick = () => {
      app.composer.replaceChildren()
      app.cards.replaceChildren()
      app.body.replaceChildren(
        studioTurn('turn-file', 'User', [element('ms-prompt-chunk', {}, [element('ms-file-chunk', {})])]),
        studioTurn('turn-caption', 'User', [studioChunk('cap-1', 'ms-text-chunk', renderedReply)]),
        app.root
      )
    }
    assert.equal(app.controller.submitFileSend('aistudio-files-pending'), true)
    const initial = app.controller.fileSendStatus('aistudio-files-pending')
    assert.equal(initial.status, 'confirming')
    assert.equal(initial.captionSeen, true)
    assert.equal(initial.turnFilesSeen, false)
    app.advanceTime(3999)
    assert.equal(app.controller.fileSendStatus('aistudio-files-pending').status, 'confirming')
    app.advanceTime(1)
    const confirmed = app.controller.fileSendStatus('aistudio-files-pending')
    assert.equal(confirmed.status, 'sent')
    assert.equal(confirmed.filesPending, true)
    assert.equal(app.reports.filter(event => event.event === 'user-message' && event.submissionId === 'user:group:aistudio-files-pending').length, 1)
  }

  // 5) projectNotes on AI Studio still strictly requires turnFilesSeen even after FILE_RENDER_GRACE_MS.
  {
    const notesFiles = [{ fileName: 'project-notes.md', mimeType: 'text/markdown', sizeBytes: 512 }]
    const app = fixture(notesFiles, { ...platformExports.AISTUDIO_PAGE, sendButtonSelectors: ['button[aria-label="发送"]'] },
      'textarea', '.md,text/*', '/prompts/new_chat')
    app.controller.releaseFileSend(token)
    app.controller.configure({ enabled: true, promptInjectionEnabled: true, taskPromptGeneration: 1, computerPageEpoch: 'epoch-1', prefix: '【终端助手】\n\n' })
    assert.equal(app.controller.beginProjectNotesSend('notes-strict', notesFiles, {
      path: '/prompts/new_chat', epoch: 'epoch-1', generation: 1
    }), 'ok')
    app.controller.fileSelectionApplied('notes-strict')
    app.cards.replaceChildren(element('ms-prompt-media', {}, 'project-notes.md'))
    assert.equal(app.controller.prepareFileSendCaption('notes-strict', '【项目补充说明附件】请读取 project-notes.md'), true)
    app.send.onClick = () => {
      app.composer.replaceChildren()
      app.cards.replaceChildren()
      app.body.replaceChildren(
        studioTurn('turn-caption', 'User', [studioChunk('cap-1', 'ms-text-chunk', '【项目补充说明附件】请读取 project-notes.md')]),
        app.root
      )
    }
    assert.equal(app.controller.submitFileSend('notes-strict'), true)
    assert.equal(app.controller.fileSendStatus('notes-strict').status, 'confirming')
    app.advanceTime(5000)
    assert.equal(app.controller.fileSendStatus('notes-strict').status, 'confirming')
    app.controller.releaseFileSend('notes-strict')
  }

  // 6) Non-table pipe text (e.g. shell pipe) is NOT stripped by stripMarkdownLines.
  {
    const pipeText = '执行 ls | grep foo'
    const app = fixture(mdFiles, { ...platformExports.AISTUDIO_PAGE, sendButtonSelectors: ['button[aria-label="发送"]'] },
      'textarea', '.md,text/*', '/prompts/new_chat')
    app.controller.releaseFileSend(token)
    app.controller.configure({ prefix: '【终端助手】\n\n' })
    assert.equal(app.controller.beginFocusFileSend('aistudio-pipe-strict', mdFiles, pipeText, '/prompts/new_chat', [], true), 'ok')
    app.controller.fileSelectionApplied('aistudio-pipe-strict')
    app.cards.replaceChildren(element('ms-prompt-media', {}, 'group-context-1-2.md'))
    assert.equal(app.controller.prepareFocusFileSendCaption('aistudio-pipe-strict'), true)
    app.send.onClick = () => {
      app.composer.replaceChildren()
      app.cards.replaceChildren()
      app.body.replaceChildren(
        studioTurn('turn-file', 'User', [studioChunk('file-1', 'ms-file-chunk')]),
        studioTurn('turn-caption', 'User', [studioChunk('cap-1', 'ms-text-chunk', '执行 ls grep foo')]),
        app.root
      )
    }
    assert.equal(app.controller.submitFileSend('aistudio-pipe-strict'), true)
    assert.equal(app.controller.fileSendStatus('aistudio-pipe-strict').status, 'confirming')
    assert.equal(app.controller.fileSendStatus('aistudio-pipe-strict').captionSeen, false)
    app.controller.releaseFileSend('aistudio-pipe-strict')
  }
})

test('AI Studio does not count a reused row rendering its previous caption as a new caption', () => {
  const app = studioFixture()
  const caption = '# Review attachments'
  const cards = [studioChunk('image-new', 'ms-image-chunk'), studioChunk('file-new-1', 'ms-file-chunk'), studioChunk('file-new-2', 'ms-file-chunk')]
  const renderedCaption = () => element('h1', {}, 'Review attachments')
  app.body.replaceChildren(studioTurn('turn-user', 'User', [studioChunk('caption-old', 'ms-text-chunk', caption)]), app.root)
  app.cards.replaceChildren(...studioFiles.map(({ fileName }) => element('ms-prompt-media', {}, fileName)))
  assert.equal(app.controller.prepareFileSendCaption(token, caption), true)
  app.send.onClick = () => {
    app.composer.replaceChildren()
    app.cards.replaceChildren()
    app.body.replaceChildren(studioTurn('turn-user', 'User', [...cards, studioChunk('caption-old', 'ms-text-chunk', renderedCaption())]), app.root)
  }
  assert.equal(app.submit(), true)
  const renderedOnly = app.status()
  assert.equal(renderedOnly.status, 'confirming')
  assert.equal(renderedOnly.turnFilesSeen, true)
  assert.equal(renderedOnly.captionSeen, false)
  app.body.replaceChildren(studioTurn('turn-user', 'User', [...cards,
    studioChunk('caption-old', 'ms-text-chunk', renderedCaption()), studioChunk('caption-new', 'ms-text-chunk', renderedCaption())
  ]), app.root)
  assert.equal(app.status().status, 'sent')
})

test('AI Studio allows preview grace only for the expected number and types of fresh cards', () => {
  const image = () => studioTurn('turn-image', 'User', [studioChunk('image-new', 'ms-image-chunk')])
  const file = (id) => studioTurn('turn-' + id, 'User', [element('ms-prompt-chunk', {}, element('ms-file-chunk'))])
  for (const [name, makeTurns, complete] of [
    ['matching previews', () => [image(), file('first'), file('second')], true],
    ['missing file', () => [image(), file('first')], false],
    ['wrong type', () => [file('first'), file('second'), file('third')], false],
    ['extra file', () => [image(), file('first'), file('second'), file('third')], false]
  ]) {
    const app = studioFixture()
    app.cards.replaceChildren(...studioFiles.map(({ fileName }) => element('ms-prompt-media', {}, fileName)))
    assert.equal(app.controller.prepareFileSendCaption(token, 'Read attachments'), true)
    app.send.onClick = () => {
      app.composer.replaceChildren()
      app.cards.replaceChildren()
      app.body.replaceChildren(...makeTurns(), studioTurn('turn-caption', 'User', [studioChunk('caption-new', 'ms-text-chunk', 'Read attachments')]), app.root)
    }
    assert.equal(app.submit(), true, name)
    const initial = app.status()
    assert.equal(initial.status, 'confirming', name)
    assert.equal(initial.captionSeen, true, name)
    assert.equal(initial.turnFilesSeen, false, name)
    app.advanceTime(5000)
    const confirmed = app.status()
    assert.equal(confirmed.status, complete ? 'sent' : 'confirming', name)
    assert.equal(confirmed.filesPending, complete ? true : undefined, name)
  }
})

test('AI Studio allows preview grace for exact brand-new cardless attachment rows when caption row is new', () => {
  const mdFile = [{ fileName: 'group-context-1-2.md', mimeType: 'text/markdown', sizeBytes: 1200 }]
  const cardlessRow = id => studioTurn(id, 'User', [])
  const oldRow = cardlessRow('turn-old-file')
  const captionRow = (id = 'turn-caption') => studioTurn(id, 'User', [studioChunk('caption-new', 'ms-text-chunk', 'Read attachments')])
  const cases = [
    ['1 file with 1 new cardless row', mdFile, () => [], () => [cardlessRow('turn-file-1'), captionRow()], true],
    ['1 file with no new attachment row', mdFile, () => [], () => [captionRow()], false],
    ['1 file with old cardless row only', mdFile, () => [oldRow], () => [oldRow, captionRow()], false],
    ['2 files with only 1 new cardless row', mdFile.concat([{ fileName: 'other.md', mimeType: 'text/markdown', sizeBytes: 200 }]), () => [], () => [cardlessRow('turn-file-1'), captionRow()], false],
    ['1 file with 2 new cardless rows', mdFile, () => [], () => [cardlessRow('turn-file-1'), cardlessRow('turn-file-2'), captionRow()], false],
    ['1 file with reused caption row', mdFile, () => [studioTurn('turn-caption', 'User', [studioChunk('caption-old', 'ms-text-chunk', 'Old')])], () => [cardlessRow('turn-file-1'), studioTurn('turn-caption', 'User', [studioChunk('caption-old', 'ms-text-chunk', 'Old\nRead attachments')])], false]
  ]
  for (const [name, files, makeBefore, makeAfter, expectSent] of cases) {
    const app = fixture(files, { ...platformExports.AISTUDIO_PAGE, sendButtonSelectors: ['button[aria-label="发送"]'] },
      'textarea', '.md,text/*', '/prompts/new_chat')
    app.body.replaceChildren(...makeBefore(), app.root)
    app.cards.replaceChildren(...files.map(({ fileName }) => element('ms-prompt-media', {}, fileName)))
    assert.equal(app.controller.prepareFileSendCaption(token, 'Read attachments'), true, name)
    app.send.onClick = () => {
      app.composer.replaceChildren()
      app.cards.replaceChildren()
      app.body.replaceChildren(...makeAfter(), app.root)
    }
    assert.equal(app.submit(), true, name)
    const initial = app.status()
    assert.equal(initial.status, 'confirming', name)
    assert.equal(initial.turnFilesSeen, false, name)
    app.advanceTime(5000)
    const after = app.status()
    assert.equal(after.status, expectSent ? 'sent' : 'confirming', name)
    assert.equal(after.filesPending, expectSent ? true : undefined, name)
  }

  // Real attachment chunk arriving before grace expires confirms immediately without filesPending.
  {
    const app = fixture(mdFile, { ...platformExports.AISTUDIO_PAGE, sendButtonSelectors: ['button[aria-label="发送"]'] },
      'textarea', '.md,text/*', '/prompts/new_chat')
    app.cards.replaceChildren(element('ms-prompt-media', {}, mdFile[0].fileName))
    assert.equal(app.controller.prepareFileSendCaption(token, 'Read attachments'), true)
    app.send.onClick = () => {
      app.composer.replaceChildren()
      app.cards.replaceChildren()
      app.body.replaceChildren(cardlessRow('turn-file-1'), captionRow(), app.root)
    }
    assert.equal(app.submit(), true)
    assert.equal(app.status().status, 'confirming')
    app.body.replaceChildren(studioTurn('turn-file-1', 'User', [studioChunk('file-1', 'ms-file-chunk')]), captionRow(), app.root)
    const settled = app.status()
    assert.equal(settled.status, 'sent')
    assert.equal(settled.filesPending, undefined)
  }
})

async function runAiStudioConfirmationDiagnostics({ slow = false } = {}) {
  const pageFilesSource = readFileSync(new URL('../src/main/page-files.ts', import.meta.url), 'utf8')
  const code = ts.transpileModule(pageFilesSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const logs = []
  let fakeNow = Date.parse('2026-12-22T13:25:30.000Z')
  let diagnosticPending = false
  const FakeDate = class extends Date {
    constructor(...args) { super(...(args.length ? args : [fakeNow])) }
    static now() { return fakeNow }
  }
  const exports = {}
  new Script(code).runInNewContext({
    exports,
    module: { exports },
    require(id) {
      if (id === 'electron') return { BrowserWindow: { fromWebContents: () => null } }
      if (id === 'node:fs') return { appendFileSync: (_p, line) => logs.push(line), mkdirSync() {} }
      if (id === 'node:os') return { tmpdir: () => 'C:\\tmp' }
      if (id === 'node:path') return { join: (...parts) => parts.join('\\') }
      if (id === '../shared/deepseek-question') return {
        isQuestionChatHome: () => false,
        selectionQuestionConversation: () => null
      }
      if (id === '../shared/platforms') return {
        isEphemeralConversation: (_platform, id) => /^[0-9a-f-]{36}$/.test(id),
        platformById: (pid) => pid === 'aistudio' ? platformExports.AISTUDIO_PLATFORM : undefined
      }
      throw new Error('Unexpected require: ' + id)
    },
    setTimeout: (fn, ms = 0) => {
      if (ms < 1000) {
        fakeNow += ms
        queueMicrotask(fn)
      } else if (diagnosticPending) {
        return setImmediate(() => { fakeNow += ms; fn() })
      }
      return undefined
    },
    clearTimeout: clearImmediate,
    Date: FakeDate, process: { pid: 1234 }, URL, JSON, Error, Promise, Set, Map, Number, String, Array, Object, Boolean, Math, RegExp, console: { warn() {} }
  })

  let submitted = false
  let ownerCurrent = true
  let statusCalls = 0
  let diagCalls = 0
  const contents = {
    isDestroyed: () => false,
    getURL: () => 'https://aistudio.google.com/prompts/new_chat',
    executeJavaScript: async (script) => {
      if (script.includes('beginFocusFileSend')) return 'ok'
      if (script.includes('refreshFileInput')) return true
      if (script.includes('fileSelectionApplied')) return true
      if (script.includes('prepareFocusFileSendCaption')) return true
      if (script.includes('submitFileSend')) { submitted = true; return true }
      if (script.includes('releaseFileSend')) return true
      if (script.includes('fileSendStatus')) {
        if (!submitted) return { status: 'ready', namesSeen: true }
        statusCalls += 1
        // Simulate temporary chat binding conversationId null -> uuid right after submit:
        // isCurrent() flips false while confirmationCurrent() stays true.
        ownerCurrent = false
        if (statusCalls === 1) {
          if (slow) fakeNow += 17500
          return {
            status: 'confirming', newTurnSeen: true, turnFilesSeen: false, captionSeen: true,
            groupedDiag: {
              priorRowsWalked: 0, breakReason: 'has-caption', cardsFound: 0, imagesFound: 0,
              expectedFiles: 1, expectedImages: 0, previewCardsFound: 1, priorRole: 'user',
              priorCaptionLength: 12, priorChunkCount: 1, priorChunkWithIdCount: 1,
              priorNewChunkCount: 1, priorCardCount: 1, secretText: 'drop-me', badEnum: 'drop-me'
            }
          }
        }
        return { status: 'sent', filesPending: true }
      }
      if (script.includes('attachmentDiagnostics')) {
        diagCalls += 1
        if (slow && submitted) {
          diagnosticPending = true
          return new Promise(() => {})
        }
        return { rootFound: true, cards: 0, namesSeen: false }
      }
      return {}
    },
    debugger: {
      isAttached: () => false, attach() {}, detach() {}, on() {}, removeListener() {},
      sendCommand: async (method) => {
        if (method === 'DOM.getDocument') return { root: { nodeId: 1 } }
        if (method === 'DOM.querySelector') return { nodeId: 2 }
        return {}
      }
    }
  }
  const files = [{ path: 'C:\\tmp\\ctx.md', fileName: 'ctx.md', mimeType: 'text/markdown', sizeBytes: 100, sha256: 'abc' }]
  const outcome = await exports.sendPageFiles(
    contents, 'aistudio', files, 'tok-aistudio-confirm', () => ownerCurrent, new AbortController().signal,
    {
      userText: 'hi', group: true, allowNewConversation: true,
      confirmationCurrent: () => true,
      conversationIdAtPath: () => submitted ? 'e16f8c4a-9edf-4828-bed3-ade458241f9a' : null
    }
  )
  return { outcome, statusCalls, diagCalls, joined: logs.join('\n') }
}

test('page-files whitelists groupedDiag and captures confirmation-diagnostics under confirmationCurrent', async () => {
  const { outcome, diagCalls, joined } = await runAiStudioConfirmationDiagnostics()
  assert.equal(outcome, 'ok')
  // Once for upload-wait page-diagnostics-ready, once for confirmation-diagnostics after submit.
  assert.equal(diagCalls, 2)
  assert.equal(joined.includes('"confirmation-diagnostics"'), true)
  assert.equal(joined.includes('"confirmation-diagnostics-unavailable"'), false)
  assert.equal(joined.includes('"breakReason":"has-caption"'), true)
  assert.equal(joined.includes('"previewCardsFound":1'), true)
  assert.equal(joined.includes('secretText'), false)
  assert.equal(joined.includes('badEnum'), false)
  assert.equal(joined.includes('message-confirmed-attachment-preview-pending'), true)
})

test('page-files reads the acknowledgement within its deadline while confirmation diagnostics are pending', async () => {
  const { outcome, statusCalls, diagCalls, joined } = await runAiStudioConfirmationDiagnostics({ slow: true })
  assert.equal(outcome, 'ok')
  assert.equal(statusCalls, 2)
  assert.equal(diagCalls, 2)
  assert.equal(joined.includes('message-confirm-timeout'), false)
})

test('Gemini openFileChooser reports measured rect, hitTag and menuClasses while attachmentDiagnostics captures no-composer visibility blockers', () => {
  const mdFiles = [{ fileName: 'group-context.md', mimeType: 'text/markdown', sizeBytes: 512 }]
  const app = fixture(mdFiles, platformExports.GEMINI_PAGE, 'div', '', '/app')
  app.controller.releaseFileSend(token)
  const label = element('span', { class: 'label' }, '上传文件')
  const local = element('gem-menu-item', { role: 'menuitem', 'aria-haspopup': 'false', 'aria-label': '上传文件' }, [label])
  local.getBoundingClientRect = () => ({ left: 356, top: 735, width: 112, height: 19 })
  app.document.elementFromPoint = (x, y) => x === 412 && y === 744.5 ? label : null
  const gemMenu = element('gem-menu', { role: 'menu', class: 'gem-menu ng-star-inserted opening-upward' }, [local])
  const overlay = element('div', { class: 'cdk-overlay-pane' }, [gemMenu])
  const orchestrator = element('chat-app-orchestrator')
  app.root.replaceChildren(app.composer, app.send)
  app.body.replaceChildren(orchestrator, overlay)
  orchestrator.replaceChildren(app.root)

  const diagToken = `${token}-gemini-vis-diag`
  assert.equal(app.controller.beginFileSend(diagToken, mdFiles), 'ok')
  assert.equal(app.controller.openFileChooser(diagToken), 'waiting')
  app.advanceTime(100)
  const click = app.controller.openFileChooser(diagToken)
  assert.equal(click.kind, 'caption')
  assert.deepEqual(JSON.parse(JSON.stringify(click.measured)), {
    rect: { x: 356, y: 735, width: 112, height: 19 },
    hitTag: 'span',
    menuClasses: ['gem-menu', 'ng-star-inserted', 'opening-upward']
  })

  // Simulate CDK hiding the app container while a non-cancel dialog is open.
  orchestrator.setAttribute('aria-hidden', 'true')
  const dialogHost = element('custom-upload-dialog', {}, ['private dialog text'])
  const dialog = element('mat-dialog-container', { role: 'dialog', 'aria-modal': 'true', class: 'mat-mdc-dialog-container' }, [dialogHost])
  dialog.getBoundingClientRect = () => ({ left: 200, top: 180, width: 420, height: 240 })
  const backdrop = element('div', { class: 'cdk-overlay-backdrop' })
  backdrop.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1280, height: 912 })
  overlay.replaceChildren(dialog)
  app.body.replaceChildren(orchestrator, backdrop, overlay)

  assert.equal(app.controller.fileSendStatus(diagToken).status, 'no-composer')
  const diag = app.controller.attachmentDiagnostics(mdFiles)
  assert.equal(diag.composerFound, false)
  assert.ok(diag.composerVisibility)
  assert.equal(diag.composerVisibility.selectorMatches, 1)
  assert.equal(diag.composerVisibility.candidates[0].ariaHiddenAncestor, true)
  assert.equal(diag.composerVisibility.candidates[0].blockedBy[0].tag, 'chat-app-orchestrator')
  assert.equal(diag.composerVisibility.candidates[0].blockedBy[0].ariaHidden, true)
  assert.equal(diag.composerVisibility.overlayBackdropCount, 1)
  assert.equal(diag.composerVisibility.dialogs.length, 1)
  assert.equal(diag.composerVisibility.dialogs[0].tag, 'mat-dialog-container')
  assert.equal(diag.composerVisibility.dialogs[0].childTags.includes('custom-upload-dialog'), true)
  assert.equal(JSON.stringify(diag.composerVisibility).includes('private dialog text'), false)
})

test('page-files logs measured chooser clicks, flattened input lineage and page-diagnostics-no-composer without changing outcome', async () => {
  const pageFilesSource = readFileSync(new URL('../src/main/page-files.ts', import.meta.url), 'utf8')
  const code = ts.transpileModule(pageFilesSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const logs = []
  let fakeNow = Date.parse('2026-12-23T13:19:29.934Z')
  const FakeDate = class extends Date {
    constructor(...args) { super(...(args.length ? args : [fakeNow])) }
    static now() { return fakeNow }
  }
  const exports = {}
  new Script(code).runInNewContext({
    exports,
    module: { exports },
    require(id) {
      if (id === 'electron') return { BrowserWindow: { fromWebContents: () => null } }
      if (id === 'node:fs') return { appendFileSync: (_p, line) => logs.push(line), mkdirSync() {} }
      if (id === 'node:os') return { tmpdir: () => 'C:\\tmp' }
      if (id === 'node:path') return { join: (...parts) => parts.join('\\') }
      if (id === '../shared/deepseek-question') return {
        isQuestionChatHome: () => false,
        selectionQuestionConversation: () => null
      }
      if (id === '../shared/platforms') return {
        isEphemeralConversation: () => false,
        platformById: (pid) => pid === 'gemini' ? platformExports.GEMINI_PAGE : undefined
      }
      throw new Error('Unexpected require: ' + id)
    },
    setTimeout: (fn, ms = 0) => {
      if (ms < 1000) {
        fakeNow += ms
        queueMicrotask(fn)
      }
      return undefined
    },
    clearTimeout() {},
    Date: FakeDate, process: { pid: 4321 }, URL, JSON, Error, Promise, Set, Map, Number, String, Array, Object, Boolean, Math, RegExp, console: { warn() {} }
  })

  const flattenedNodes = [
    { nodeId: 1, nodeName: 'DIV', attributes: [] },
    { nodeId: 2, parentId: 1, nodeName: 'UPLOADER', attributes: [] },
    { nodeId: 3, parentId: 2, nodeName: 'IMAGES-FILES-UPLOADER', attributes: ['data-test-id', 'uploader-images'] },
    { nodeId: 4, parentId: 3, nodeName: 'INPUT', backendNodeId: 40, attributes: ['type', 'file', 'multiple', '', 'accept', '.txt,.md'] },
    { nodeId: 5, parentId: 2, nodeName: 'INPUT', backendNodeId: 50, attributes: ['type', 'file', 'multiple', '', 'accept', '.txt,.md'] }
  ]
  const contents = {
    isDestroyed: () => false,
    getURL: () => 'https://gemini.google.com/app/f164ff3ea276d91b',
    executeJavaScript: async (script) => {
      if (script.includes('beginFocusFileSend')) return 'ok'
      if (script.includes('openFileChooser')) {
        return {
          status: 'waiting', kind: 'caption', x: 426, y: 732,
          target: { tag: 'gem-menu-item', ariaHaspopup: 'false' },
          measured: { rect: { x: 356, y: 735, width: 112, height: 19 }, hitTag: 'span', menuClasses: ['gem-menu', 'opening-upward'] }
        }
      }
      if (script.includes('verifyChooserClickTarget')) return { ok: true }
      if (script.includes('fileSelectionApplied')) return true
      if (script.includes('fileSendStatus')) return { status: 'no-composer' }
      if (script.includes('attachmentDiagnostics')) {
        return {
          composerFound: false,
          composerVisibility: {
            visibilityState: 'visible', hasFocus: true, activeTag: 'body', selectorMatches: 1, overlayBackdropCount: 1,
            candidates: [{
              tag: 'div', connected: true, rectCount: 1, visibility: 'visible', inEditTurn: false,
              hiddenAncestor: false, inertAncestor: false, ariaHiddenAncestor: true,
              blockedBy: [{ depth: 5, tag: 'chat-app-orchestrator', ariaHidden: true, visibility: 'visible', secret: 'drop-me' }]
            }],
            dialogs: [{ tag: 'mat-dialog-container', role: 'dialog', ariaModal: 'true', visible: true, textLength: 24, childTags: ['custom-upload-dialog'], leak: 'drop-me' }],
            overlays: [{ tag: 'div', classes: ['cdk-overlay-pane'], visible: true, textLength: 24, childTags: ['mat-dialog-container'] }]
          }
        }
      }
      if (script.includes('releaseFileSend')) return true
      return {}
    },
    debugger: {
      isAttached: () => false, attach() {}, detach() {}, on() {}, removeListener() {},
      sendCommand: async (method) => {
        if (method === 'DOM.getFlattenedDocument') return { nodes: flattenedNodes }
        return {}
      }
    }
  }
  const files = [{ path: 'C:\\tmp\\group-context.md', fileName: 'group-context.md', mimeType: 'text/markdown', sizeBytes: 15115, sha256: 'abc' }]
  const outcome = await exports.sendPageFiles(
    contents, 'gemini', files, 'tok-gemini-no-composer', () => true, new AbortController().signal,
    { userText: 'hi', group: true, background: true }
  )
  assert.equal(outcome, 'upload-failed')
  const events = logs.map((line) => JSON.parse(line.slice(line.indexOf('{'))))
  const clickEvent = events.find((event) => event.event === 'chooser-native-click')
  assert.deepEqual(clickEvent.measured, {
    rect: { x: 356, y: 735, width: 112, height: 19 },
    hitTag: 'span',
    menuClasses: ['gem-menu', 'opening-upward']
  })
  const probeEvent = events.find((event) => event.event === 'flattened-input-probe')
  assert.equal(probeEvent.selectedIndex, 1)
  assert.equal(probeEvent.inputs[0].parentTag, 'images-files-uploader')
  assert.equal(probeEvent.inputs[0].parentDataTestId, 'uploader-images')
  assert.deepEqual(probeEvent.inputs[0].ancestors, ['images-files-uploader', 'uploader', 'div'])
  const fallbackEvent = events.find((event) => event.event === 'file-chooser-dom-fallback')
  assert.equal(fallbackEvent.selectedIndex, 1)
  assert.equal(fallbackEvent.parentTag, 'uploader')
  assert.deepEqual(fallbackEvent.ancestors, ['uploader', 'div'])
  const noComposerEvent = events.find((event) => event.event === 'page-diagnostics-no-composer')
  assert.ok(noComposerEvent)
  assert.equal(noComposerEvent.composerVisibility.candidates[0].blockedBy[0].tag, 'chat-app-orchestrator')
  assert.equal(noComposerEvent.composerVisibility.candidates[0].blockedBy[0].ariaHidden, true)
  assert.equal(noComposerEvent.composerVisibility.dialogs[0].childTags[0], 'custom-upload-dialog')
  assert.equal(JSON.stringify(noComposerEvent).includes('drop-me'), false)
  assert.equal(noComposerEvent.pendingRequests, 0)
  assert.equal(noComposerEvent.pageContext.route, 'owner')
  const finishEvent = events.find((event) => event.event === 'finish')
  assert.equal(finishEvent.outcome, 'upload-failed')
  assert.equal(finishEvent.reason, 'no-composer')
})

test('page-files falls back to CDP click without stealing focus when window or page is unfocused, and keeps sendInputEvent when focused', async () => {
  const pageFilesSource = readFileSync(new URL('../src/main/page-files.ts', import.meta.url), 'utf8')
  const code = ts.transpileModule(pageFilesSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const files = [{ path: 'C:\\tmp\\a.java', fileName: 'a.java', mimeType: 'text/plain', sizeBytes: 120, sha256: 'abc' }]

  const runCase = async ({ ownerFocused, pageFocused, hasOwnerWindow = true }) => {
    const logs = []
    const cdpCalls = []
    const sendInputCalls = []
    let ownerFocusCalls = 0
    let pageFocusCalls = 0
    let submitted = false
    let fakeNow = Date.parse('2026-12-23T14:09:55.252Z')
    const FakeDate = class extends Date {
      constructor(...args) { super(...(args.length ? args : [fakeNow])) }
      static now() { return fakeNow }
    }
    const ownerWindow = hasOwnerWindow ? {
      isFocused: () => ownerFocused,
      focus: () => { ownerFocusCalls++ }
    } : null
    const listeners = new Map()
    const exports = {}
    new Script(code).runInNewContext({
      exports,
      module: { exports },
      require(id) {
        if (id === 'electron') return { BrowserWindow: { fromWebContents: () => ownerWindow } }
        if (id === 'node:fs') return { appendFileSync: (_p, line) => logs.push(line), mkdirSync() {} }
        if (id === 'node:os') return { tmpdir: () => 'C:\\tmp' }
        if (id === 'node:path') return { join: (...parts) => parts.join('\\') }
        if (id === '../shared/deepseek-question') return {
          isQuestionChatHome: () => false,
          selectionQuestionConversation: () => null
        }
        if (id === '../shared/platforms') return {
          isEphemeralConversation: () => false,
          platformById: (pid) => pid === 'gemini' ? platformExports.GEMINI_PAGE : undefined
        }
        throw new Error('Unexpected require: ' + id)
      },
      setTimeout: (fn, ms = 0) => {
        const entry = { cleared: false }
        if (ms < 1000) {
          queueMicrotask(() => {
            if (!entry.cleared) {
              fakeNow += ms
              fn()
            }
          })
        }
        return entry
      },
      clearTimeout: (entry) => { if (entry) entry.cleared = true },
      Date: FakeDate, process: { pid: 99 }, URL, JSON, Error, Promise, Set, Map, Number, String, Array, Object, Boolean, Math, RegExp, console: { warn() {} }
    })
    const emitChooser = () => {
      for (const listener of listeners.get('message') ?? []) {
        listener({}, 'Page.fileChooserOpened', { backendNodeId: 40, mode: 'selectMultiple' })
      }
    }
    const contents = {
      isDestroyed: () => false,
      getURL: () => 'https://gemini.google.com/app/f164ff3ea276d91b',
      getZoomFactor: () => 1.25,
      isFocused: () => pageFocused,
      focus: () => { pageFocusCalls++ },
      sendInputEvent: (event) => {
        sendInputCalls.push(event)
        if (event.type === 'mouseUp') emitChooser()
      },
      executeJavaScript: async (script) => {
        if (script.includes('beginFileSend')) return 'ok'
        if (script.includes('openFileChooser')) return { status: 'activated', kind: 'menu', x: 400, y: 760 }
        if (script.includes('verifyChooserClickTarget')) return { ok: true }
        if (script.includes('fileSelectionApplied')) return true
        if (script.includes('prepareFileSendCaption')) return true
        if (script.includes('submitFileSend')) { submitted = true; return true }
        if (script.includes('fileSendStatus')) return { status: submitted ? 'sent' : 'ready' }
        if (script.includes('releaseFileSend')) return true
        return {}
      },
      debugger: {
        isAttached: () => false,
        attach() {},
        detach() {},
        on: (event, fn) => {
          const list = listeners.get(event) ?? []
          list.push(fn)
          listeners.set(event, list)
        },
        removeListener: (event, fn) => {
          listeners.set(event, (listeners.get(event) ?? []).filter((item) => item !== fn))
        },
        sendCommand: async (method, params) => {
          if (method === 'Input.dispatchMouseEvent') {
            cdpCalls.push(params)
            if (params.type === 'mouseReleased') emitChooser()
          }
          return {}
        }
      }
    }
    const outcome = await exports.sendPageFiles(
      contents, 'gemini', files, 'tok-focus-' + ownerFocused + '-' + pageFocused, () => true, new AbortController().signal,
      { background: false }
    )
    const events = logs.map((line) => JSON.parse(line.slice(line.indexOf('{'))))
    return {
      outcome,
      ownerFocusCalls,
      pageFocusCalls,
      cdpCalls,
      sendInputCalls,
      clickEvent: events.find((event) => event.event === 'chooser-native-click'),
      blockedEvent: events.find((event) => event.event === 'chooser-native-click-blocked')
    }
  }

  // 1) Unfocused OS window and page: CDP fallback with unscaled CSS pixels, no focus stealing.
  const unfocusedWindow = await runCase({ ownerFocused: false, pageFocused: false })
  assert.equal(unfocusedWindow.outcome, 'ok')
  assert.equal(unfocusedWindow.ownerFocusCalls, 0)
  assert.equal(unfocusedWindow.pageFocusCalls, 0)
  assert.equal(unfocusedWindow.sendInputCalls.length, 0)
  assert.equal(unfocusedWindow.blockedEvent, undefined)
  assert.deepEqual(unfocusedWindow.cdpCalls.map((call) => [call.type, call.x, call.y]), [
    ['mouseMoved', 400, 760],
    ['mousePressed', 400, 760],
    ['mouseReleased', 400, 760]
  ])
  assert.equal(unfocusedWindow.clickEvent.method, 'cdp')
  assert.equal(unfocusedWindow.clickEvent.ownerFocused, false)
  assert.equal(unfocusedWindow.clickEvent.fallback, 'cdp-unfocused')

  // 2) Focused window, unfocused embedded page: CDP fallback without stealing focus from terminal/UI.
  const unfocusedPage = await runCase({ ownerFocused: true, pageFocused: false })
  assert.equal(unfocusedPage.outcome, 'ok')
  assert.equal(unfocusedPage.ownerFocusCalls, 0)
  assert.equal(unfocusedPage.pageFocusCalls, 0)
  assert.equal(unfocusedPage.sendInputCalls.length, 0)
  assert.equal(unfocusedPage.cdpCalls.length, 3)
  assert.equal(unfocusedPage.clickEvent.method, 'cdp')
  assert.equal(unfocusedPage.clickEvent.ownerFocused, true)
  assert.equal(unfocusedPage.clickEvent.fallback, 'cdp-unfocused')

  // 3) Focused window and page: preserve sendInputEvent with zoom-scaled coordinates.
  const focused = await runCase({ ownerFocused: true, pageFocused: true })
  assert.equal(focused.outcome, 'ok')
  assert.equal(focused.ownerFocusCalls, 0)
  assert.equal(focused.pageFocusCalls, 0)
  assert.equal(focused.cdpCalls.length, 0)
  assert.deepEqual(focused.sendInputCalls.map((call) => [call.type, call.x, call.y]), [
    ['mouseMove', 500, 950],
    ['mouseDown', 500, 950],
    ['mouseUp', 500, 950]
  ])
  assert.equal(focused.clickEvent.method, 'send-input')
  assert.equal(focused.clickEvent.ownerFocused, true)
  assert.equal(focused.clickEvent.fallback, undefined)

  // 4) Missing owner window and unfocused page: CDP fallback still works cleanly.
  const noOwnerUnfocused = await runCase({ ownerFocused: false, pageFocused: false, hasOwnerWindow: false })
  assert.equal(noOwnerUnfocused.outcome, 'ok')
  assert.equal(noOwnerUnfocused.sendInputCalls.length, 0)
  assert.equal(noOwnerUnfocused.cdpCalls.length, 3)
  assert.equal(noOwnerUnfocused.clickEvent.ownerFocused, null)
  assert.equal(noOwnerUnfocused.clickEvent.fallback, 'cdp-unfocused')
})

test('Gemini openFileChooser waits for opening-upward menu animation to stabilize before returning caption coordinates', () => {
  const mdFiles = [{ fileName: 'a.java', mimeType: 'text/plain', sizeBytes: 120 }]
  const app = fixture(mdFiles, platformExports.GEMINI_PAGE, 'div', '', '/app')
  app.controller.releaseFileSend(token)
  let menuRect = { left: 392, top: 681, width: 120, height: 64 }
  let itemRect = { left: 396, top: 685, width: 112, height: 19 }
  let runningAnimations = []
  const label = element('span', { class: 'label' }, '上传文件')
  const local = element('gem-menu-item', { role: 'menuitem', 'aria-haspopup': 'false', 'aria-label': '上传文件' }, [label])
  local.getBoundingClientRect = () => itemRect
  app.document.elementFromPoint = (x, y) => (
    x >= itemRect.left && x <= itemRect.left + itemRect.width &&
    y >= itemRect.top && y <= itemRect.top + itemRect.height
  ) ? label : null
  const gemMenu = element('gem-menu', { role: 'menu', class: 'gem-menu ng-star-inserted opening-upward' }, [local])
  gemMenu.getBoundingClientRect = () => menuRect
  gemMenu.getAnimations = () => runningAnimations
  const overlay = element('div', { class: 'cdk-overlay-pane' }, [gemMenu])
  app.root.replaceChildren(app.composer, app.send)
  app.body.replaceChildren(app.root, overlay)

  const animToken = `${token}-gemini-menu-anim`
  assert.equal(app.controller.beginFileSend(animToken, mdFiles), 'ok')

  // Poll 1: scaled down to ~0.5x -> wait.
  assert.equal(app.controller.openFileChooser(animToken), 'waiting')
  app.advanceTime(50)
  // Poll 2: scaled up to ~0.75x -> rect changed, keep waiting.
  menuRect = { left: 392, top: 649, width: 180, height: 96 }
  itemRect = { left: 398, top: 655, width: 168, height: 28 }
  assert.equal(app.controller.openFileChooser(animToken), 'waiting')
  app.advanceTime(50)
  // Poll 3: final ~1.0x geometry, finite animation still running -> keep waiting.
  menuRect = { left: 392, top: 617, width: 240, height: 128 }
  itemRect = { left: 400, top: 625, width: 224, height: 38 }
  runningAnimations = [{ playState: 'running', effect: { getTiming: () => ({ iterations: 1 }) } }]
  assert.equal(app.controller.openFileChooser(animToken), 'waiting')

  app.advanceTime(100)
  // Still blocked while finite animation is running.
  assert.equal(app.controller.openFileChooser(animToken), 'waiting')

  // Infinite animations do not block once geometry has been stable for >= 100 ms.
  runningAnimations = [{ playState: 'running', effect: { getTiming: () => ({ iterations: Infinity }) } }]
  const click = app.controller.openFileChooser(animToken)
  assert.equal(click.kind, 'caption')
  assert.equal(click.x, 512)
  assert.equal(click.y, 644)
  assert.deepEqual(JSON.parse(JSON.stringify(click.measured.rect)), { x: 400, y: 625, width: 224, height: 38 })

  // A stuck finite animation still releases after the 800 ms cap so the chooser cannot hang.
  assert.equal(app.controller.resetFileChooserAttempt(animToken), true)
  runningAnimations = [{ playState: 'running', effect: { getTiming: () => ({ iterations: 1 }) } }]
  assert.equal(app.controller.openFileChooser(animToken), 'waiting')
  app.advanceTime(799)
  assert.equal(app.controller.openFileChooser(animToken), 'waiting')
  app.advanceTime(1)
  assert.equal(app.controller.openFileChooser(animToken).kind, 'caption')

  // hasExternalPicker stays false without a Google Picker dialog and flips true once visible.
  assert.equal(app.controller.hasExternalPicker(), false)
  const picker = element('div', { role: 'dialog', class: 'google-picker modal-dialog' })
  app.body.replaceChildren(app.root, picker)
  assert.equal(app.controller.hasExternalPicker(), true)
})

test('page-files skips DOM fallback after menu click and aborts cleanly as external-picker-open when Google Picker is open', async () => {
  const pageFilesSource = readFileSync(new URL('../src/main/page-files.ts', import.meta.url), 'utf8')
  const code = ts.transpileModule(pageFilesSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const files = [{ path: 'C:\\tmp\\a.java', fileName: 'a.java', mimeType: 'text/plain', sizeBytes: 120, sha256: 'abc' }]

  const runScenario = async ({ pickerOpen }) => {
    const logs = []
    let flattenedCalls = 0
    let setFilesCalls = 0
    let openCalls = 0
    let fakeNow = Date.parse('2026-12-23T14:27:57.977Z')
    const FakeDate = class extends Date {
      constructor(...args) { super(...(args.length ? args : [fakeNow])) }
      static now() { return fakeNow }
    }
    const exports = {}
    new Script(code).runInNewContext({
      exports,
      module: { exports },
      require(id) {
        if (id === 'electron') return { BrowserWindow: { fromWebContents: () => ({ isFocused: () => false, focus() {} }) } }
        if (id === 'node:fs') return { appendFileSync: (_p, line) => logs.push(line), mkdirSync() {} }
        if (id === 'node:os') return { tmpdir: () => 'C:\\tmp' }
        if (id === 'node:path') return { join: (...parts) => parts.join('\\') }
        if (id === '../shared/deepseek-question') return { isQuestionChatHome: () => false, selectionQuestionConversation: () => null }
        if (id === '../shared/platforms') return { isEphemeralConversation: () => false, platformById: (pid) => pid === 'gemini' ? platformExports.GEMINI_PAGE : undefined }
        throw new Error('Unexpected require: ' + id)
      },
      setTimeout: (fn, ms = 0) => {
        const entry = { cleared: false }
        if (ms < 1000) queueMicrotask(() => { if (!entry.cleared) { fakeNow += ms; fn() } })
        return entry
      },
      clearTimeout: (entry) => { if (entry) entry.cleared = true },
      Date: FakeDate, process: { pid: 100 }, URL, JSON, Error, Promise, Set, Map, Number, String, Array, Object, Boolean, Math, RegExp, console: { warn() {} }
    })
    const reasons = []
    const contents = {
      isDestroyed: () => false,
      getURL: () => 'https://gemini.google.com/app/f164ff3ea276d91b',
      getZoomFactor: () => 1,
      isFocused: () => false,
      executeJavaScript: async (script) => {
        if (script.includes('beginFileSend')) return 'ok'
        if (script.includes('openFileChooser')) {
          openCalls += 1
          if (openCalls === 1) return { status: 'waiting', kind: 'menu', x: 408, y: 776 }
          // Simulate waiting 350 ms for the menu animation before returning the caption click.
          if (openCalls < 8) return 'waiting'
          if (openCalls === 8) return { status: 'waiting', kind: 'caption', x: 512, y: 644 }
          return 'waiting'
        }
        if (script.includes('verifyChooserClickTarget')) return { ok: true }
        if (script.includes('hasExternalPicker')) return pickerOpen
        if (script.includes('fileChooserDiagnostics')) return { menuCount: 0 }
        if (script.includes('resetFileChooserAttempt')) return true
        if (script.includes('releaseFileSend')) return true
        return {}
      },
      debugger: {
        isAttached: () => false, attach() {}, detach() {}, on() {}, removeListener() {},
        sendCommand: async (method) => {
          if (method === 'DOM.getFlattenedDocument') {
            flattenedCalls += 1
            return { nodes: [{ nodeId: 1, nodeName: 'INPUT', backendNodeId: 40, attributes: ['type', 'file', 'multiple', ''] }] }
          }
          if (method === 'DOM.setFileInputFiles') setFilesCalls += 1
          return {}
        }
      }
    }
    const outcome = await exports.sendPageFiles(
      contents, 'gemini', files, 'tok-picker-' + pickerOpen, () => true, new AbortController().signal,
      { background: false, onFailureReason: (reason) => reasons.push(reason) }
    )
    return { outcome, reasons, flattenedCalls, setFilesCalls, openCalls }
  }

  // With Google Picker open after caption click: abort immediately without touching DOM file inputs.
  const blocked = await runScenario({ pickerOpen: true })
  assert.equal(blocked.outcome, 'upload-failed')
  assert.deepEqual(blocked.reasons, ['external-picker-open'])
  assert.equal(blocked.openCalls >= 8, true, 'must keep waiting through menu click stabilization without falling back early')
  assert.equal(blocked.flattenedCalls, 0)
  assert.equal(blocked.setFilesCalls, 0)
})

function freshDeepSeekController(shellBuilder, startPath = '/') {
  const location = { pathname: startPath }
  const composer = element('textarea', { placeholder: '给 DeepSeek 发送消息' })
  const input = element('input', { type: 'file', multiple: '' })
  const idlePath = element('path', { d: 'M8.3125 0.980206' })
  const sendBtn = element('button', { 'aria-label': '发送', class: 'ds-button--primary ds-button--circle' }, [
    element('svg', { 'aria-label': 'send.svg' }, [idlePath])
  ])
  // ElementFixture.matches() only handles single-element selectors, not descendant combinators like 'svg path'.
  const origQuerySelector = sendBtn.querySelector.bind(sendBtn)
  sendBtn.querySelector = (selector) => selector === 'svg path' ? idlePath : origQuerySelector(selector)
  const toggle = element('button', { 'aria-label': '深度思考' }, '深度思考')
  const body = element('body', {}, [shellBuilder({ composer, input, sendBtn, toggle })])
  const reports = []
  const document = {
    body, activeElement: composer,
    createRange: () => ({ selectNodeContents() {} }),
    execCommand: (_command, _ui, text) => { if (text) composer.replaceChildren(text); else composer.replaceChildren(); return true },
    addEventListener() {},
    querySelectorAll: (selector) => body.querySelectorAll(selector),
    querySelector: (selector) => body.querySelector(selector),
    getElementById: (id) => body.descendants().find((node) => node.getAttribute('id') === id) || null
  }
  const window = { getSelection: () => ({ removeAllRanges() {}, addRange() {} }) }
  new Script(interceptorSource).runInNewContext({
    window, document, location, Date,
    Element: ElementFixture, HTMLInputElement: ElementFixture, HTMLTextAreaElement: ElementFixture,
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_POSITION_FOLLOWING: 4, DOCUMENT_POSITION_PRECEDING: 2 },
    MouseEvent: class { constructor(type) { this.type = type } },
    Event: class { constructor(type) { this.type = type } },
    MutationObserver: class { observe() {} },
    getComputedStyle: () => ({ visibility: 'visible' }),
    setTimeout: () => 1, clearTimeout() {},
    console: { log(line) { if (line.startsWith('[cmd-terminal] ')) reports.push(JSON.parse(line.slice('[cmd-terminal] '.length))) } }
  })
  const controller = window.__cmdTerminalInterceptor
  controller.configure({
    enabled: true,
    prefix: 'SYSTEM\n\n',
    page: { ...platformExports.DEEPSEEK_PAGE, sendButtonSelectors: ['button[aria-label="发送"]'] }
  })
  return { controller, composer, input, sendBtn, toggle, body, reports }
}

test('DeepSeek empty home ignores non-content tags and outer page chrome in draft attachment checks', () => {
  const file = { fileName: 'deepseek-context.md', mimeType: 'text/markdown', sizeBytes: 100 }
  const app = freshDeepSeekController(({ composer, input, sendBtn, toggle }) => {
    const composerBox = element('div', {}, [composer, toggle, sendBtn, input])
    return element('div', {}, [
      element('header', {}, [element('span', {}, 'chat.deepseek.com')]),
      element('div', { role: 'banner' }, [element('span', { title: 'banner.png' }, 'DeepSeek V4.1')]),
      element('script', {}, 'window.boot = true'),
      element('style', {}, '.ds-box { font-size: 1.5rem }'),
      element('noscript', {}, 'fallback.html'),
      element('template', {}, [element('span', {}, 'template.md')]),
      element('svg', {}, [element('title', {}, 'logo.svg')]),
      composerBox,
      element('footer', {}, [element('span', {}, 'deepseek.com')]),
      element('div', { role: 'contentinfo' }, [element('span', {}, 'longdisclaimertext...')])
    ])
  })

  assert.equal(app.controller.beginFileSend(`${token}-empty-home`, [file]), 'ok')
  app.controller.releaseFileSend(`${token}-empty-home`)
  // Fresh instance with no active fileSend for sendUser guard verification.
  const sendApp = freshDeepSeekController(({ composer, input, sendBtn, toggle }) => {
    const composerBox = element('div', {}, [composer, toggle, sendBtn, input])
    return element('div', {}, [
      element('header', {}, [element('span', {}, 'chat.deepseek.com')]),
      element('div', { role: 'banner' }, [element('span', { title: 'banner.png' }, 'DeepSeek V4.1')]),
      element('script', {}, 'window.boot = true'),
      element('style', {}, '.ds-box { font-size: 1.5rem }'),
      element('noscript', {}, 'fallback.html'),
      element('template', {}, [element('span', {}, 'template.md')]),
      element('svg', {}, [element('title', {}, 'logo.svg')]),
      composerBox,
      element('footer', {}, [element('span', {}, 'deepseek.com')]),
      element('div', { role: 'contentinfo' }, [element('span', {}, 'longdisclaimertext...')])
    ])
  })
  void sendApp.controller.sendUser('你好', '/', { fromFocus: true })
  const rawBusy = sendApp.reports.filter(report => report.event === 'raw-busy')
  assert.deepEqual(rawBusy, [], 'non-content tags and page chrome must not trigger attachment-draft')
})

test('a footer landmark that wraps the composer still preserves draft attachment evidence', () => {
  const file = { fileName: 'report.md', mimeType: 'text/markdown', sizeBytes: 100 }
  const app = freshDeepSeekController(({ composer, input, sendBtn, toggle }) =>
    element('footer', {}, [element('span', {}, 'report.md'), composer, toggle, sendBtn, input])
  )

  assert.equal(app.controller.beginFileSend(`${token}-footer-composer`, [file]), 'busy')
})

test('DeepSeek empty home ignores invisible app-shell divs while keeping visible draft checks', async () => {
  const file = { fileName: 'group-context-266.md', mimeType: 'text/markdown', sizeBytes: 269 }
  for (const mode of ['no-layout', 'visibility-hidden', 'aria-hidden', 'hidden-attr']) {
    const hiddenDiv = element('div', mode === 'aria-hidden' ? { 'aria-hidden': 'true' } : mode === 'hidden-attr' ? { hidden: '' } : {},
      'a'.repeat(27) + '.md')
    if (mode === 'no-layout') hiddenDiv.getClientRects = () => []
    if (mode === 'visibility-hidden') hiddenDiv.setAttribute('data-vis', 'hidden')
    const app = freshDeepSeekController(({ composer, input, sendBtn, toggle }) => {
      const composerBox = element('div', {}, [composer, toggle, sendBtn, input])
      return element('div', {}, [hiddenDiv, composerBox])
    })
    if (mode === 'visibility-hidden') {
      // Re-run with computed visibility hidden for this node.
      const location = { pathname: '/' }
      const composer = element('textarea', { placeholder: '给 DeepSeek 发送消息' })
      const input = element('input', { type: 'file', multiple: '' })
      const idlePath = element('path', { d: 'M8.3125 0.980206' })
      const sendBtn = element('button', { 'aria-label': '发送', class: 'ds-button--primary ds-button--circle' }, [
        element('svg', {}, [idlePath])
      ])
      const origQs = sendBtn.querySelector.bind(sendBtn)
      sendBtn.querySelector = (selector) => selector === 'svg path' ? idlePath : origQs(selector)
      const toggle = element('button', { 'aria-label': '深度思考' }, '深度思考')
      const body = element('body', {}, [element('div', {}, [hiddenDiv, element('div', {}, [composer, toggle, sendBtn, input])])])
      const reports = []
      const document = {
        body, activeElement: composer, createRange: () => ({ selectNodeContents() {} }),
        execCommand: (_c, _u, text) => { composer.replaceChildren(text || ''); return true },
        addEventListener() {},
        querySelectorAll: (selector) => body.querySelectorAll(selector),
        querySelector: (selector) => body.querySelector(selector),
        getElementById: () => null
      }
      const window = { getSelection: () => ({ removeAllRanges() {}, addRange() {} }) }
      new Script(interceptorSource).runInNewContext({
        window, document, location, Date,
        Element: ElementFixture, HTMLInputElement: ElementFixture, HTMLTextAreaElement: ElementFixture,
        Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_POSITION_FOLLOWING: 4, DOCUMENT_POSITION_PRECEDING: 2 },
        MouseEvent: class { constructor(type) { this.type = type } },
        Event: class { constructor(type) { this.type = type } },
        MutationObserver: class { observe() {} },
        getComputedStyle: (el) => ({ visibility: el === hiddenDiv ? 'hidden' : 'visible' }),
        setTimeout: () => 1, clearTimeout() {},
        console: { log(line) { if (line.startsWith('[cmd-terminal] ')) reports.push(JSON.parse(line.slice('[cmd-terminal] '.length))) } }
      })
      const controller = window.__cmdTerminalInterceptor
      controller.configure({
        enabled: true, prefix: 'SYSTEM\n\n',
        page: { ...platformExports.DEEPSEEK_PAGE, sendButtonSelectors: ['button[aria-label="发送"]'] }
      })
      assert.equal(controller.beginFileSend(`${token}-${mode}`, [file]), 'ok', mode)
      controller.releaseFileSend(`${token}-${mode}`)
      continue
    }
    assert.equal(app.controller.beginFileSend(`${token}-${mode}`, [file]), 'ok', mode)
    const sendApp = freshDeepSeekController(({ composer, input, sendBtn, toggle }) => {
      const node = element('div', mode === 'aria-hidden' ? { 'aria-hidden': 'true' } : mode === 'hidden-attr' ? { hidden: '' } : {},
        'a'.repeat(27) + '.md')
      if (mode === 'no-layout') node.getClientRects = () => []
      const composerBox = element('div', {}, [composer, toggle, sendBtn, input])
      return element('div', {}, [node, composerBox])
    })
    void sendApp.controller.sendUser('你好', '/', { fromFocus: true })
    assert.deepEqual(sendApp.reports.filter(report => report.event === 'raw-busy'), [], mode)
  }
})

test('visibility-hidden parent still preserves a visibility-visible draft filename child', () => {
  const file = { fileName: 'report.md', mimeType: 'text/markdown', sizeBytes: 100 }
  const visibleChild = element('span', {}, 'report.md')
  const hiddenParent = element('div', {}, [visibleChild])
  const composer = element('textarea', { placeholder: '给 DeepSeek 发送消息' })
  const input = element('input', { type: 'file', multiple: '' })
  const sendBtn = element('button', { 'aria-label': '发送' })
  const toggle = element('button', { 'aria-label': '深度思考' }, '深度思考')
  const body = element('body', {}, [element('div', {}, [hiddenParent, element('div', {}, [composer, toggle, sendBtn, input])])])
  const document = {
    body, activeElement: composer, createRange: () => ({ selectNodeContents() {} }),
    execCommand: () => true, addEventListener() {},
    querySelectorAll: (selector) => body.querySelectorAll(selector),
    querySelector: (selector) => body.querySelector(selector),
    getElementById: () => null
  }
  const window = { getSelection: () => ({ removeAllRanges() {}, addRange() {} }) }
  new Script(interceptorSource).runInNewContext({
    window, document, location: { pathname: '/' }, Date,
    Element: ElementFixture, HTMLInputElement: ElementFixture, HTMLTextAreaElement: ElementFixture,
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_POSITION_FOLLOWING: 4, DOCUMENT_POSITION_PRECEDING: 2 },
    MouseEvent: class { constructor(type) { this.type = type } },
    Event: class { constructor(type) { this.type = type } },
    MutationObserver: class { observe() {} },
    getComputedStyle: (el) => ({ visibility: el === hiddenParent ? 'hidden' : 'visible' }),
    setTimeout: () => 1, clearTimeout() {}, console: { log() {} }
  })
  const controller = window.__cmdTerminalInterceptor
  controller.configure({
    enabled: true, prefix: 'SYSTEM\n\n',
    page: { ...platformExports.DEEPSEEK_PAGE, sendButtonSelectors: ['button[aria-label="发送"]'] }
  })
  assert.equal(controller.beginFileSend(`${token}-vis-child`, [file]), 'busy')
})

test('raw-busy attachment-draft reports safe match metadata without leaking text or filenames', async () => {
  const secretName = 'private-roadmap.md'
  const matchSpan = element('span', {}, secretName)
  const app = freshDeepSeekController(({ composer, input, sendBtn, toggle }) => {
    const composerBox = element('div', {}, [composer, toggle, sendBtn, input])
    return element('div', {}, [element('div', {}, [matchSpan]), composerBox])
  })

  const outcome = await app.controller.sendUser('你好', '/', { fromFocus: true })
  assert.equal(outcome, 'busy')
  const rawBusy = app.reports.find(report => report.event === 'raw-busy')
  assert.ok(rawBusy)
  assert.equal(rawBusy.reason, 'attachment-draft')
  assert.equal(rawBusy.attachmentRootFound, true)
  assert.equal(rawBusy.attachmentRootTag, 'div')
  assert.equal(rawBusy.attachmentRootDepth, 1)
  assert.equal(rawBusy.attachmentRootControls, 2)
  assert.equal(rawBusy.attachmentRootIsForm, false)
  assert.equal(rawBusy.attachmentRootHasNavigation, false)
  assert.equal(rawBusy.attachmentRootHasLinks, false)
  assert.equal(rawBusy.attachmentMatchKind, 'extension')
  assert.equal(rawBusy.attachmentMatchSource, 'text')
  assert.equal(rawBusy.attachmentMatchTag, 'span')
  assert.equal(rawBusy.attachmentMatchVisible, true)
  assert.equal(rawBusy.attachmentMatchAriaHidden, false)
  assert.equal(rawBusy.attachmentMatchHiddenAttr, false)
  assert.equal(rawBusy.attachmentMatchTextLength, secretName.length)
  assert.equal(rawBusy.attachmentMatchTokenLength, secretName.length)
  assert.equal(rawBusy.attachmentMatchHasExtensionLetters, true)
  assert.equal(JSON.stringify(rawBusy).includes('private-roadmap'), false, 'diagnostic payload must never contain text')

  // Verify numeric-only extensions (such as version labels) are distinguished via attachmentMatchHasExtensionLetters=false.
  matchSpan.replaceChildren('V4.1')
  app.reports.length = 0
  assert.equal(await app.controller.sendUser('你好', '/', { fromFocus: true }), 'busy')
  const versionBusy = app.reports.find(report => report.event === 'raw-busy')
  assert.equal(versionBusy.attachmentMatchKind, 'extension')
  assert.equal(versionBusy.attachmentMatchHasExtensionLetters, false)
  assert.equal(versionBusy.attachmentMatchVisible, true)
})

test('writeRawSendDiagnostic allowlists attachment-draft metadata and drops unsafe fields', () => {
  const source = readFileSync(new URL('../src/main/raw-send-log.ts', import.meta.url), 'utf8')
  const written = []
  const modExports = {}
  new Script(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText).runInNewContext({
    exports: modExports,
    process: { pid: 42 },
    Date, Number, JSON, Map,
    require(id) {
      if (id === 'node:fs') return {
        mkdirSync() {},
        appendFileSync(_path, line) { written.push(line) }
      }
      if (id === 'node:os') return { tmpdir: () => '/tmp' }
      if (id === 'node:path') return { join: (...parts) => parts.join('/') }
      throw new Error('Unexpected require: ' + id)
    }
  })

  modExports.writeRawSendDiagnostic('deepseek', {
    event: 'raw-busy',
    reason: 'attachment-draft',
    composerTextLength: 0,
    attachmentRootFound: true,
    attachmentCards: 0,
    attachmentInputFiles: 0,
    attachmentImages: 0,
    attachmentUploading: false,
    attachmentRootDepth: 4,
    attachmentRootTag: 'div',
    attachmentRootControls: 2,
    attachmentRootIsForm: false,
    attachmentRootHasNavigation: false,
    attachmentRootHasLinks: false,
    attachmentMatchKind: 'extension',
    attachmentMatchSource: 'text',
    attachmentMatchTag: 'span<bad>',
    attachmentMatchVisible: true,
    attachmentMatchAriaHidden: false,
    attachmentMatchHiddenAttr: false,
    attachmentMatchTextLength: 18,
    attachmentMatchTokenLength: 18,
    attachmentMatchHasExtensionLetters: false,
    text: 'secret-never-logged'
  })

  assert.equal(written.length, 1)
  const record = JSON.parse(written[0].slice(written[0].indexOf('{')))
  assert.equal(record.reason, 'attachment-draft')
  assert.equal(record.attachmentRootDepth, 4)
  assert.equal(record.attachmentRootTag, 'div')
  assert.equal(record.attachmentRootControls, 2)
  assert.equal(record.attachmentMatchKind, 'extension')
  assert.equal(record.attachmentMatchSource, 'text')
  assert.equal(record.attachmentMatchHasExtensionLetters, false)
  assert.equal(record.attachmentMatchTag, undefined, 'invalid tag name must be dropped')
  assert.equal(record.text, undefined, 'raw text must never be persisted')
})

test('refreshFileInput refuses unmounted composer and fileInputRefreshDiagnostics reports exact reasons', () => {
  const file = [{ fileName: 'group-context.md', mimeType: 'text/markdown', sizeBytes: 120 }]
  const app = fixture(file, { ...platformExports.CLAUDE_PAGE, sendButtonSelectors: ['button[aria-label="发送"]'] }, 'div', '', '/chat/01234567-89ab-cdef-0123-456789abcdef')
  app.controller.endTask()
  assert.equal(app.controller.fileInputRefreshDiagnostics(token).reason, 'missing-file-send')
  assert.equal(app.controller.beginFileSend(token, file), 'ok')
  assert.equal(app.controller.fileInputRefreshDiagnostics('other-token').reason, 'token-mismatch')
  assert.equal(app.controller.fileInputRefreshDiagnostics(token).reason, 'ok')

  // Temporarily unmounting the composer must fail refresh rather than borrowing a stray global input.
  app.composer.remove()
  app.document.activeElement = app.body
  const strayInput = element('input', { type: 'file', multiple: '' })
  app.body.replaceChildren(strayInput)
  assert.equal(app.controller.refreshFileInput(token), false)
  const missingComposerDiag = app.controller.fileInputRefreshDiagnostics(token)
  assert.equal(missingComposerDiag.reason, 'composer-missing')
  assert.equal(missingComposerDiag.composerFound, false)

  // Remounting composer + empty input recovers cleanly.
  app.body.replaceChildren(app.root)
  app.root.replaceChildren(app.cards, app.composer, app.send, app.input)
  assert.equal(app.controller.refreshFileInput(token), true)
  assert.equal(app.input.getAttribute('data-codex-file-input'), token)

  // Non-empty composer blocks refresh immediately.
  app.composer.replaceChildren('用户草稿')
  assert.equal(app.controller.refreshFileInput(token), false)
  assert.equal(app.controller.fileInputRefreshDiagnostics(token).reason, 'composer-not-empty')
  app.composer.replaceChildren()

  // Missing, ambiguous, and incompatible inputs are distinguished cleanly.
  app.input.remove()
  assert.equal(app.controller.refreshFileInput(token), false)
  const missingInputDiag = app.controller.fileInputRefreshDiagnostics(token)
  assert.equal(missingInputDiag.reason, 'input-missing')
  assert.equal(missingInputDiag.inputCount, 0)

  const inputA = element('input', { type: 'file', multiple: '' })
  const inputB = element('input', { type: 'file', multiple: '' })
  app.root.replaceChildren(app.cards, app.composer, app.send, inputA, inputB)
  assert.equal(app.controller.refreshFileInput(token), false)
  const ambiguousDiag = app.controller.fileInputRefreshDiagnostics(token)
  assert.equal(ambiguousDiag.reason, 'input-ambiguous')
  assert.equal(ambiguousDiag.eligibleInputCount, 2)

  const imageOnlyInput = element('input', { type: 'file', multiple: '', accept: 'image/*' })
  app.root.replaceChildren(app.cards, app.composer, app.send, imageOnlyInput)
  assert.equal(app.controller.refreshFileInput(token), false)
  const incompatibleDiag = app.controller.fileInputRefreshDiagnostics(token)
  assert.equal(incompatibleDiag.reason, 'input-incompatible')
  assert.equal(incompatibleDiag.inputCount, 1)

  // Restoring the general input succeeds, and once selected it reports already-selected.
  app.root.replaceChildren(app.cards, app.composer, app.send, app.input)
  assert.equal(app.controller.refreshFileInput(token), true)
  app.controller.fileSelectionApplied(token)
  assert.equal(app.controller.refreshFileInput(token), false)
  assert.equal(app.controller.fileInputRefreshDiagnostics(token).reason, 'already-selected')
})

test('sendPageFiles retries transient begin/file-input misses, fails fast on non-transient reasons, and logs diagnostics', async () => {
  const pageFilesSource = readFileSync(new URL('../src/main/page-files.ts', import.meta.url), 'utf8')
  const code = ts.transpileModule(pageFilesSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const loadPageFiles = () => {
    const exports = {}
    const logs = []
    let now = 1_000
    class FakeDate extends Date {
      constructor(...args) { super(...(args.length ? args : [now])) }
      static now() { return now }
    }
    const fakeSetTimeout = (fn, ms) => {
      const entry = { cleared: false }
      queueMicrotask(() => {
        if (entry.cleared) return
        if (ms > 0 && ms < 3000) now += ms
        fn()
      })
      return entry
    }
    const fakeClearTimeout = (entry) => { if (entry) entry.cleared = true }
    new Script(code).runInNewContext({
      exports,
      module: { exports },
      require(id) {
        if (id === 'electron') return { BrowserWindow: { fromWebContents: () => null } }
        if (id === 'node:fs') return {
          appendFileSync(_path, line) { logs.push(JSON.parse(line.slice(line.indexOf('{')))) },
          mkdirSync() {}
        }
        if (id === 'node:os') return { tmpdir: () => 'C:\\tmp' }
        if (id === 'node:path') return { join: (...parts) => parts.join('\\') }
        if (id === '../shared/deepseek-question') return { isQuestionChatHome: () => false, selectionQuestionConversation: () => null }
        if (id === '../shared/platforms') return { isEphemeralConversation: () => false, platformById: (pid) => pid === 'claude' ? platformExports.CLAUDE_PLATFORM : undefined }
        throw new Error('Unexpected require: ' + id)
      },
      setTimeout: fakeSetTimeout,
      clearTimeout: fakeClearTimeout,
      process: { pid: 1234 },
      Date: FakeDate, URL, JSON, Error, Promise, Set, Map, Number, String, Array, Object, Boolean, Math, RegExp, console: { warn() {} }
    })
    return { sendPageFiles: exports.sendPageFiles, logs }
  }
  const files = [{ path: 'C:\\tmp\\ctx.md', fileName: 'ctx.md', mimeType: 'text/markdown', sizeBytes: 120, sha256: 'abc' }]
  const makeContents = (scriptHandler, commandHandler) => ({
    isDestroyed: () => false,
    getURL: () => 'https://claude.ai/chat/01234567-89ab-cdef-0123-456789abcdef',
    executeJavaScript: scriptHandler,
    debugger: {
      isAttached: () => false, attach() {}, detach() {}, on() {}, removeListener() {},
      sendCommand: commandHandler
    }
  })

  // 1) Transient begin no-file-input + refreshFileInput false + DOM.querySelector 0 all recover before setFileInputFiles.
  {
    const { sendPageFiles, logs } = loadPageFiles()
    let beginCalls = 0, refreshCalls = 0, queryCalls = 0, setFilesCalls = 0, submitted = false
    const contents = makeContents(
      async script => {
        if (script.includes('beginFocusFileSend')) { beginCalls++; return beginCalls < 3 ? 'no-file-input' : 'ok' }
        if (script.includes('refreshFileInput')) { refreshCalls++; return refreshCalls >= 3 }
        if (script.includes('fileInputRefreshDiagnostics')) return { reason: refreshCalls === 1 ? 'input-missing' : 'input-ambiguous', inputCount: refreshCalls === 1 ? 0 : 2, composerFound: true, rootFound: true }
        if (script.includes('attachmentDiagnostics')) return { composerFound: true, rootFound: true, fileInputs: [] }
        if (script.includes('fileSelectionApplied')) return true
        if (script.includes('fileSendStatus')) return { status: submitted ? 'sent' : 'ready' }
        if (script.includes('prepareFocusFileSendCaption')) return true
        if (script.includes('submitFileSend')) { submitted = true; return true }
        if (script.includes('releaseFileSend')) return true
        return null
      },
      async method => {
        if (method === 'DOM.getDocument') return { root: { nodeId: 1 } }
        if (method === 'DOM.querySelector') { queryCalls++; return { nodeId: queryCalls === 1 ? 0 : 42 } }
        if (method === 'DOM.setFileInputFiles') { setFilesCalls++; return {} }
        return {}
      }
    )
    const outcome = await sendPageFiles(contents, 'claude', files, 'tok-recover', () => true, new AbortController().signal, { userText: 'hi', group: true })
    assert.equal(outcome, 'ok')
    assert.equal(beginCalls, 3)
    assert.equal(refreshCalls, 4)
    assert.equal(queryCalls, 2)
    assert.equal(setFilesCalls, 1)
    assert.ok(logs.some(entry => entry.event === 'begin-recovered'))
    assert.ok(logs.some(entry => entry.event === 'file-input-retry' && entry.refreshReason === 'input-missing'))
    assert.ok(logs.some(entry => entry.event === 'file-input-retry' && entry.refreshReason === 'input-ambiguous'))
    assert.ok(logs.some(entry => entry.event === 'file-input-retry' && entry.reason === 'file-input-node-missing'))
    assert.ok(logs.some(entry => entry.event === 'file-input-recovered'))
  }

  // 2) composer-not-empty stops immediately with busy/text-draft and logs page-diagnostics-file-input.
  {
    const { sendPageFiles, logs } = loadPageFiles()
    const reasons = []
    let refreshCalls = 0
    const contents = makeContents(
      async script => {
        if (script.includes('beginFocusFileSend')) return 'ok'
        if (script.includes('refreshFileInput')) { refreshCalls++; return false }
        if (script.includes('fileInputRefreshDiagnostics')) return { reason: 'composer-not-empty', composerFound: true, composerEmpty: false }
        if (script.includes('attachmentDiagnostics')) return { composerFound: true, rootFound: true, draftEmpty: false, fileInputs: [] }
        if (script.includes('releaseFileSend')) return true
        return null
      },
      async () => ({})
    )
    const outcome = await sendPageFiles(contents, 'claude', files, 'tok-draft', () => true, new AbortController().signal, { userText: 'hi', group: true, onFailureReason: r => reasons.push(r) })
    assert.equal(outcome, 'busy')
    assert.deepEqual(reasons, ['text-draft'])
    assert.equal(refreshCalls, 1)
    assert.equal(logs.find(entry => entry.event === 'page-diagnostics-file-input')?.refresh?.reason, 'composer-not-empty')
  }

  // 3) token-mismatch stops immediately with upload-failed/file-input-refresh-failed.
  {
    const { sendPageFiles, logs } = loadPageFiles()
    const reasons = []
    let refreshCalls = 0
    const contents = makeContents(
      async script => {
        if (script.includes('beginFocusFileSend')) return 'ok'
        if (script.includes('refreshFileInput')) { refreshCalls++; return false }
        if (script.includes('fileInputRefreshDiagnostics')) return { reason: 'token-mismatch', hasFileSend: true, fileSendMatches: false }
        if (script.includes('attachmentDiagnostics')) return { composerFound: true, rootFound: true, fileInputs: [] }
        if (script.includes('releaseFileSend')) return true
        return null
      },
      async () => ({})
    )
    const outcome = await sendPageFiles(contents, 'claude', files, 'tok-mismatch', () => true, new AbortController().signal, { userText: 'hi', group: true, onFailureReason: r => reasons.push(r) })
    assert.equal(outcome, 'upload-failed')
    assert.deepEqual(reasons, ['file-input-refresh-failed'])
    assert.equal(refreshCalls, 1)
    assert.equal(logs.find(entry => entry.event === 'page-diagnostics-file-input')?.refresh?.reason, 'token-mismatch')
  }

  // 4) Persistent input-incompatible retries until deadline then returns unsupported-file-type with diagnostics.
  {
    const { sendPageFiles, logs } = loadPageFiles()
    const reasons = []
    let refreshCalls = 0
    const contents = makeContents(
      async script => {
        if (script.includes('beginFocusFileSend')) return 'ok'
        if (script.includes('refreshFileInput')) { refreshCalls++; return false }
        if (script.includes('fileInputRefreshDiagnostics')) return { reason: 'input-incompatible', inputCount: 1, nearbyInputCount: 1, eligibleInputCount: 0, composerFound: true, rootFound: true }
        if (script.includes('attachmentDiagnostics')) return { composerFound: true, rootFound: true, fileInputs: [{ accept: 'image/*', multiple: true, disabled: false, nearComposer: true, compatible: false }] }
        if (script.includes('releaseFileSend')) return true
        return null
      },
      async () => ({})
    )
    const outcome = await sendPageFiles(contents, 'claude', files, 'tok-incompat', () => true, new AbortController().signal, { userText: 'hi', group: true, onFailureReason: r => reasons.push(r) })
    assert.equal(outcome, 'unsupported-file-type')
    assert.deepEqual(reasons, ['unsupported-file-type'])
    assert.ok(refreshCalls > 1)
    const diag = logs.find(entry => entry.event === 'page-diagnostics-file-input')
    assert.equal(diag?.refresh?.reason, 'input-incompatible')
    assert.equal(diag?.refreshAttempts, refreshCalls)
  }

  // 5) Persistent input-missing retries until deadline then returns upload-failed/file-input-refresh-failed with diagnostics.
  {
    const { sendPageFiles, logs } = loadPageFiles()
    const reasons = []
    let refreshCalls = 0
    const contents = makeContents(
      async script => {
        if (script.includes('beginFocusFileSend')) return 'ok'
        if (script.includes('refreshFileInput')) { refreshCalls++; return false }
        if (script.includes('fileInputRefreshDiagnostics')) return { reason: 'input-missing', inputCount: 0, nearbyInputCount: 0, eligibleInputCount: 0, composerFound: true, rootFound: true }
        if (script.includes('attachmentDiagnostics')) return { composerFound: true, rootFound: true, fileInputs: [] }
        if (script.includes('releaseFileSend')) return true
        return null
      },
      async () => ({})
    )
    const outcome = await sendPageFiles(contents, 'claude', files, 'tok-missing', () => true, new AbortController().signal, { userText: 'hi', group: true, onFailureReason: r => reasons.push(r) })
    assert.equal(outcome, 'upload-failed')
    assert.deepEqual(reasons, ['file-input-refresh-failed'])
    assert.ok(refreshCalls > 1)
    const diag = logs.find(entry => entry.event === 'page-diagnostics-file-input')
    assert.equal(diag?.refresh?.reason, 'input-missing')
    assert.equal(diag?.refreshAttempts, refreshCalls)
  }
})

test('Claude group attachment confirms rich Markdown with bold, lists, smart quotes, links, and long punctuation rewrites safely', () => {
  const mdFiles = [{ fileName: 'group-context-10-20.md', mimeType: 'text/markdown', sizeBytes: 17376 }]
  const makeClaudeApp = (tok, reply) => {
    const focusText = '【群聊上下文】群名：开发\n【群聊消息】\n\u2063\u2063' + reply
    const app = fixture(mdFiles, platformExports.CLAUDE_PAGE, 'div', '', '/chat/36a13601-53fa-3a4d-a150-e0bfe31817cb')
    app.send.setAttribute('aria-label', 'Send message')
    app.controller.releaseFileSend(token)
    app.controller.configure({ prefix: '【终端助手】\n\n' })
    assert.equal(app.controller.beginFocusFileSend(tok, mdFiles, focusText, '/chat/36a13601-53fa-3a4d-a150-e0bfe31817cb', [], true), 'ok')
    app.controller.fileSelectionApplied(tok)
    app.cards.replaceChildren(element('div', { 'data-testid': 'file-thumbnail', 'aria-label': 'group-context-10-20.md' }, 'group-context-10-20.md'))
    assert.equal(app.controller.prepareFocusFileSendCaption(tok), true)
    return app
  }
  const renderClaudeRow = (app, children, includeFile = true) => {
    app.composer.replaceChildren()
    app.cards.replaceChildren()
    const rowChildren = [
      ...(includeFile ? [element('div', { 'data-testid': 'file-thumbnail', 'aria-label': 'group-context-10-20.md' }, 'group-context-10-20.md')] : []),
      element('div', { 'data-testid': 'user-message' }, children),
      element('button', {}, 'Show more')
    ]
    app.body.replaceChildren(
      element('div', { 'data-testid': 'transcript-row', 'data-rs-index': '68' }, [
        element('div', { class: 'group/message-row ms-auto' }, rowChildren)
      ]),
      app.root
    )
  }

  // 1) Short Markdown caption with curly quotes and link target stripped by Claude confirms via md match.
  {
    const reply = '请设计 **导入进度** 功能，用户点击"导入历史题目"后可查看 [文档](https://example.test/doc) 进度…'
    const app = makeClaudeApp('claude-rich-short', reply)
    app.send.onClick = () => renderClaudeRow(app, [
      element('p', {}, ['请设计 ', element('strong', {}, '导入进度'), ' 功能，用户点击“导入历史题目”后可查看 ', element('a', { href: 'https://example.test/doc' }, '文档'), ' 进度...'])
    ])
    assert.equal(app.controller.submitFileSend('claude-rich-short'), true)
    assert.equal(app.controller.fileSendStatus('claude-rich-short').status, 'sent')
    assert.equal(app.reports.filter(event => event.event === 'user-message').length, 1)
  }

  // 2) Long Markdown caption with <ol>/<ul>, **bold**, and minor punctuation rewrite (e.g. "->" rendered as "→")
  // confirms once the attachment card is present on the new turn.
  const longReply = [
    '请基于当前代码（5466705），设计 **一套最小、可靠的前后端实时进度展示方案**，使用户在前端点击"导入历史题目"后（及刷新页面后）能够直观看到导入的总体进度与最终结果。',
    '状态流转：idle -> queued -> running -> done，并说明服务重启与重复点击提交时的边界处理。',
    '1. **后端进度状态与接口设计**：',
    '   - 核查现有 POST /api/search/import-history、HybridIndexSyncService 与串行队列执行逻辑。',
    '   - 定义进度查询接口与返回字段（状态、总数、已处理、成功/失败数、排队数、起止时间、简要错误提示等）。',
    '2. **前端交互与轮询设计**：',
    '   - 设计页面加载拉取现状、进行中轮询及按钮禁用和防重复提交策略。',
    '完成后请交回 @任务协调员。'
  ].join('\n')
  const renderedLongNodes = (statusWord = 'done') => [
    element('p', {}, ['请基于当前代码（5466705），设计 ', element('strong', {}, '一套最小、可靠的前后端实时进度展示方案'), '，使用户在前端点击“导入历史题目”后（及刷新页面后）能够直观看到导入的总体进度与最终结果。']),
    element('p', {}, `状态流转：idle → queued → running → ${statusWord}，并说明服务重启与重复点击提交时的边界处理。`),
    element('ol', {}, [
      element('li', {}, [
        element('p', {}, [element('strong', {}, '后端进度状态与接口设计'), '：']),
        element('ul', {}, [
          element('li', {}, '核查现有 POST /api/search/import-history、HybridIndexSyncService 与串行队列执行逻辑。'),
          element('li', {}, '定义进度查询接口与返回字段（状态、总数、已处理、成功/失败数、排队数、起止时间、简要错误提示等）。')
        ])
      ]),
      element('li', {}, [
        element('p', {}, [element('strong', {}, '前端交互与轮询设计'), '：']),
        element('ul', {}, [
          element('li', {}, '设计页面加载拉取现状、进行中轮询及按钮禁用和防重复提交策略。')
        ])
      ])
    ]),
    element('p', {}, '完成后请交回 @任务协调员。')
  ]
  {
    const app = makeClaudeApp('claude-rich-long-ok', longReply)
    app.send.onClick = () => renderClaudeRow(app, renderedLongNodes('done'), false)
    assert.equal(app.controller.submitFileSend('claude-rich-long-ok'), true)
    // Without the attachment card on the new turn, mdWord fallback stays strict and does not confirm yet.
    const pending = app.controller.fileSendStatus('claude-rich-long-ok')
    assert.equal(pending.status, 'confirming')
    assert.equal(pending.turnFilesSeen, false)
    assert.equal(pending.captionSeen, false)
    // Once the attachment card renders on the new turn, confirmation succeeds immediately.
    renderClaudeRow(app, renderedLongNodes('done'), true)
    assert.equal(app.controller.fileSendStatus('claude-rich-long-ok').status, 'sent')
    assert.equal(app.reports.filter(event => event.event === 'user-message').length, 1)
  }

  // 3) Altered word/token on a long caption stays confirming and emits md + mdWord diagnostics safely allowlisted.
  {
    const app = makeClaudeApp('claude-rich-long-mismatch', longReply)
    app.send.onClick = () => renderClaudeRow(app, renderedLongNodes('failed'), true)
    assert.equal(app.controller.submitFileSend('claude-rich-long-mismatch'), true)
    const status = app.controller.fileSendStatus('claude-rich-long-mismatch')
    assert.equal(status.status, 'confirming')
    assert.equal(status.captionSeen, false)
    assert.equal(status.captionDiag.mdFullSeen, false)
    assert.equal(status.captionDiag.mdWordFullSeen, false)
    assert.equal(status.captionDiag.mdExpectedCharKind, 'dash')
    assert.equal(status.captionDiag.mdActualCharKind, 'other')
    assert.ok(status.captionDiag.mdWordMatchedPrefixLength > status.captionDiag.mdMatchedPrefixLength)
    assert.equal(JSON.stringify(status.captionDiag).includes('导入历史题目'), false)

    const pageFilesSource = readFileSync(new URL('../src/main/page-files.ts', import.meta.url), 'utf8')
    const start = pageFilesSource.indexOf('function diagnosticSnapshot(')
    const end = pageFilesSource.indexOf('\n/** Upload through', start)
    const fnCode = ts.transpileModule(pageFilesSource.slice(start, end), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
    }).outputText
    const sanitize = new Script(`${fnCode}\ndiagnosticSnapshot`).runInNewContext({
      sanitizeChooserDiagnostics() {}
    })
    const sanitized = sanitize({
      ...status,
      captionDiag: { ...status.captionDiag, mdActualCharKind: 'invalid-secret', rawLeak: 'secret' }
    })
    assert.equal(sanitized.captionDiag.mdExpectedCharKind, 'dash')
    assert.equal('mdActualCharKind' in sanitized.captionDiag, false)
    assert.equal(sanitized.captionDiag.mdWordFullSeen, false)
    assert.equal(sanitized.captionDiag.mdWordMatchedPrefixLength, status.captionDiag.mdWordMatchedPrefixLength)
    assert.equal('rawLeak' in sanitized.captionDiag, false)
  }
})

test('Gemini openFileChooser finishes finite menu animations to 1.0x, refuses scaled menus past 800ms, and verifyChooserClickTarget catches shifts', () => {
  const mdFiles = [{ fileName: 'ctx.md', mimeType: 'text/markdown', sizeBytes: 120 }]
  const makeScaledApp = ({ initialTransform = 'matrix(0.5, 0, 0, 0.5, 0, 0)', initialScale = 'none', finishMode = 'expand', offsetWidth = 224, offsetHeight = 37 } = {}) => {
    const location = { pathname: '/app/0123456789abcdef' }
    let now = 1_000_000
    class Clock extends Date { static now() { return now } }
    let transform = initialTransform
    let cssScale = initialScale
    let finished = false
    let finishCalls = 0
    let menuRect = { left: 352, top: 731, width: 120, height: 64 }
    let itemRect = { left: 356, top: 735, width: 112, height: 19 }
    let driveRect = { left: 356, top: 753, width: 112, height: 19 }
    const label = element('span', { class: 'label' }, '上传文件')
    const local = element('gem-menu-item', { role: 'menuitem', 'aria-haspopup': 'false', 'aria-label': '上传文件' }, [label])
    const drive = element('gem-menu-item', { role: 'menuitem', 'aria-haspopup': 'false', 'aria-label': '从云端硬盘添加' }, '从云端硬盘添加')
    local.offsetWidth = offsetWidth
    local.offsetHeight = offsetHeight
    local.getBoundingClientRect = () => itemRect
    drive.getBoundingClientRect = () => driveRect
    let visible = true
    local.getClientRects = () => visible ? [itemRect] : []
    const gemMenu = element('gem-menu', { role: 'menu', class: 'gem-menu ng-star-inserted opening-upward' }, [local, drive])
    gemMenu.offsetWidth = 240
    gemMenu.offsetHeight = 128
    gemMenu.getBoundingClientRect = () => menuRect
    const anim = {
      playState: 'running',
      pending: true,
      playbackRate: 1,
      effect: {
        getTiming: () => ({ iterations: 1, duration: 200 }),
        getComputedTiming: () => ({ endTime: 200 })
      },
      finish() {
        finishCalls += 1
        this.playState = 'finished'
        this.pending = false
        finished = true
        if (finishMode === 'expand') {
          transform = 'matrix(1, 0, 0, 1, 0, 0)'
          cssScale = 'none'
          menuRect = { left: 352, top: 667, width: 240, height: 128 }
          itemRect = { left: 360, top: 675, width: 224, height: 37 }
          driveRect = { left: 360, top: 712, width: 224, height: 37 }
        } else if (finishMode === 'hide') {
          visible = false
          itemRect = { left: 0, top: 0, width: 0, height: 0 }
        }
      }
    }
    gemMenu.getAnimations = () => finishMode === 'none' ? [] : [anim]
    const overlay = element('div', { class: 'cdk-overlay-pane' }, [gemMenu])
    const composer = element('div', { contenteditable: 'true', role: 'textbox' })
    const send = element('button', { 'aria-label': '发送' })
    const root = element('fieldset', { class: 'input-area-fieldset' }, [composer, send])
    const body = element('body', {}, [root, overlay])
    let hitOverride = null
    const document = {
      body, activeElement: composer,
      createRange: () => ({ selectNodeContents() {} }),
      execCommand: () => true,
      addEventListener() {},
      querySelectorAll: (selector) => body.querySelectorAll(selector),
      querySelector: (selector) => body.querySelector(selector),
      getElementById: (id) => body.descendants().find((node) => node.getAttribute('id') === id) || null,
      elementFromPoint: (x, y) => {
        if (hitOverride) return hitOverride(x, y)
        if (x >= itemRect.left && x <= itemRect.left + itemRect.width && y >= itemRect.top && y <= itemRect.top + itemRect.height) return label
        if (x >= driveRect.left && x <= driveRect.left + driveRect.width && y >= driveRect.top && y <= driveRect.top + driveRect.height) return drive
        return null
      }
    }
    const window = { getSelection: () => ({ removeAllRanges() {}, addRange() {} }) }
    new Script(interceptorSource).runInNewContext({
      window, document, location, Date: Clock,
      Element: ElementFixture, HTMLInputElement: ElementFixture, HTMLTextAreaElement: ElementFixture,
      Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_POSITION_FOLLOWING: 4, DOCUMENT_POSITION_PRECEDING: 2 },
      MouseEvent: class { constructor(type) { this.type = type } },
      Event: class { constructor(type) { this.type = type } },
      MutationObserver: class { observe() {} },
      getComputedStyle: (el) => el === gemMenu
        ? { visibility: 'visible', transform, scale: cssScale }
        : { visibility: 'visible', transform: 'none', scale: 'none' },
      setTimeout: () => 1, clearTimeout() {}, console: { log() {} }
    })
    const controller = window.__cmdTerminalInterceptor
    controller.configure({ enabled: true, page: platformExports.GEMINI_PAGE })
    const tok = 'gemini-scale-guard'
    assert.equal(controller.beginFileSend(tok, mdFiles), 'ok')
    return {
      controller, tok, drive, label, gemMenu, overlay,
      advance: (ms) => { now += ms },
      getFinishCalls: () => finishCalls,
      isFinished: () => finished,
      setTransform: (value) => { transform = value },
      setScale: (value) => { cssScale = value },
      setHitOverride: (fn) => { hitOverride = fn },
      expandManually: () => {
        transform = 'matrix(1, 0, 0, 1, 0, 0)'
        cssScale = 'none'
        menuRect = { left: 352, top: 667, width: 240, height: 128 }
        itemRect = { left: 360, top: 675, width: 224, height: 37 }
        driveRect = { left: 360, top: 712, width: 224, height: 37 }
      }
    }
  }

  // 1) Finite opening-upward animation at 0.5x is finished immediately, returning the 1.0x coordinate (never 412,744).
  {
    const app = makeScaledApp({ finishMode: 'expand' })
    assert.equal(app.controller.openFileChooser(app.tok), 'waiting')
    assert.equal(app.getFinishCalls(), 1)
    assert.equal(app.isFinished(), true)
    app.advance(100)
    const click = app.controller.openFileChooser(app.tok)
    assert.equal(click.kind, 'caption')
    assert.equal(click.x, 472)
    assert.equal(click.y, 693.5)
    assert.deepEqual(JSON.parse(JSON.stringify(click.measured.rect)), { x: 360, y: 675, width: 224, height: 37 })
    assert.deepEqual(JSON.parse(JSON.stringify(app.controller.verifyChooserClickTarget(app.tok, 472, 693.5))), { ok: true })
    // Coordinates inside Google Drive item (old 0.5x center 412,744) must fail verification!
    const badHit = JSON.parse(JSON.stringify(app.controller.verifyChooserClickTarget(app.tok, 412, 744)))
    assert.equal(badHit.ok, false)
    assert.equal(badHit.reason, 'hit-mismatch')
    assert.equal(badHit.hitTag, 'gem-menu-item')
  }

  // 2) Finishing a closing animation that hides the menu item aborts cleanly without returning coordinates.
  {
    const app = makeScaledApp({ finishMode: 'hide' })
    assert.equal(app.controller.openFileChooser(app.tok), 'waiting')
    app.advance(1000)
    assert.equal(app.controller.openFileChooser(app.tok), 'waiting')
    assert.equal(app.getFinishCalls(), 1)
  }

  // 3) Menu stuck at 0.5x (transform matrix, standalone CSS scale, or layout mismatch) NEVER releases even past 800ms.
  for (const config of [
    { name: 'matrix-scale', initialTransform: 'matrix(0.5, 0, 0, 0.5, 0, 0)', initialScale: 'none', finishMode: 'none' },
    { name: 'css-scale', initialTransform: 'none', initialScale: '0.5', finishMode: 'none' },
    { name: 'layout-mismatch', initialTransform: 'none', initialScale: 'none', finishMode: 'none' }
  ]) {
    const app = makeScaledApp(config)
    assert.equal(app.controller.openFileChooser(app.tok), 'waiting', config.name)
    app.advance(1500)
    assert.equal(app.controller.openFileChooser(app.tok), 'waiting', `${config.name} must never click while scaled`)
    const diag = app.controller.fileChooserDiagnostics(app.tok)
    assert.equal(diag.chooserMenus[0].items[0].menuScaled, true, config.name)
    assert.equal(diag.chooserMenus[0].items[0].scaleReason, config.name === 'layout-mismatch' ? 'layout-scale-mismatch' : 'transform-scale', config.name)

    // Once the menu actually expands to 1.0x and stabilizes, clicking succeeds at the 1.0x coordinate.
    app.expandManually()
    assert.equal(app.controller.openFileChooser(app.tok), 'waiting', config.name)
    app.advance(100)
    const click = app.controller.openFileChooser(app.tok)
    assert.equal(click.kind, 'caption', config.name)
    assert.equal(click.y, 693.5, config.name)

    // If scale drops back to 0.5x before mousePressed, verifyChooserClickTarget rejects with target-scaled.
    app.setTransform('matrix(0.5, 0, 0, 0.5, 0, 0)')
    const scaledVerify = JSON.parse(JSON.stringify(app.controller.verifyChooserClickTarget(app.tok, click.x, click.y)))
    assert.equal(scaledVerify.ok, false, config.name)
    assert.equal(scaledVerify.reason, 'target-scaled', config.name)
    assert.equal(scaledVerify.scaleX, 0.5, config.name)

    // If menu disappears before mousePressed, verifyChooserClickTarget rejects with target-detached.
    app.gemMenu.remove()
    const detachedVerify = JSON.parse(JSON.stringify(app.controller.verifyChooserClickTarget(app.tok, click.x, click.y)))
    assert.equal(detachedVerify.ok, false, config.name)
    assert.equal(detachedVerify.reason, 'target-detached', config.name)
  }
})

test('page-files aborts click before mousePressed/mouseDown on verifyChooserClickTarget failure, retries, and sanitizes scale diagnostics', async () => {
  const pageFilesSource = readFileSync(new URL('../src/main/page-files.ts', import.meta.url), 'utf8')
  const code = ts.transpileModule(pageFilesSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const files = [{ path: 'C:\\tmp\\ctx.md', fileName: 'ctx.md', mimeType: 'text/markdown', sizeBytes: 120, sha256: 'abc' }]

  const runShiftScenario = async ({ focused }) => {
    const logs = []
    const mouseEvents = []
    let openCount = 0
    let verifyCount = 0
    let resetCount = 0
    let submitted = false
    let fakeNow = Date.parse('2026-12-25T03:44:54.728Z')
    const FakeDate = class extends Date {
      constructor(...args) { super(...(args.length ? args : [fakeNow])) }
      static now() { return fakeNow }
    }
    const listeners = new Map()
    const exports = {}
    new Script(code).runInNewContext({
      exports,
      module: { exports },
      require(id) {
        if (id === 'electron') return { BrowserWindow: { fromWebContents: () => ({ isFocused: () => focused, focus() {} }) } }
        if (id === 'node:fs') return { appendFileSync: (_p, line) => logs.push(line), mkdirSync() {} }
        if (id === 'node:os') return { tmpdir: () => 'C:\\tmp' }
        if (id === 'node:path') return { join: (...parts) => parts.join('\\') }
        if (id === '../shared/deepseek-question') return { isQuestionChatHome: () => false, selectionQuestionConversation: () => null }
        if (id === '../shared/platforms') return { isEphemeralConversation: () => false, platformById: (pid) => pid === 'gemini' ? platformExports.GEMINI_PAGE : undefined }
        throw new Error('Unexpected require: ' + id)
      },
      setTimeout: (fn, ms = 0) => {
        const entry = { cleared: false }
        if (ms < 1000) queueMicrotask(() => { if (!entry.cleared) { fakeNow += ms; fn() } })
        return entry
      },
      clearTimeout: (entry) => { if (entry) entry.cleared = true },
      Date: FakeDate, process: { pid: 202 }, URL, JSON, Error, Promise, Set, Map, Number, String, Array, Object, Boolean, Math, RegExp, console: { warn() {} }
    })
    const emitChooser = () => {
      for (const listener of listeners.get('message') ?? []) {
        listener({}, 'Page.fileChooserOpened', { backendNodeId: 77, mode: 'selectMultiple' })
      }
    }
    const contents = {
      isDestroyed: () => false,
      getURL: () => 'https://gemini.google.com/app/f164ff3ea276d91b',
      getZoomFactor: () => 1,
      isFocused: () => focused,
      sendInputEvent: (event) => {
        mouseEvents.push([event.type, event.x, event.y])
        if (event.type === 'mouseUp' && event.y === 694) emitChooser()
      },
      executeJavaScript: async (script) => {
        if (script.includes('beginFileSend')) return 'ok'
        if (script.includes('openFileChooser')) {
          openCount += 1
          return openCount === 1
            ? { status: 'waiting', kind: 'caption', x: 412, y: 744 }
            : { status: 'waiting', kind: 'caption', x: 472, y: 694 }
        }
        if (script.includes('verifyChooserClickTarget')) {
          verifyCount += 1
          return verifyCount === 1
            ? { ok: false, reason: 'hit-mismatch', hitTag: 'gem-menu-item', scaleX: 0.5, scaleY: 0.5 }
            : { ok: true }
        }
        if (script.includes('resetFileChooserAttempt')) { resetCount += 1; return true }
        if (script.includes('fileSelectionApplied')) return true
        if (script.includes('prepareFileSendCaption')) return true
        if (script.includes('submitFileSend')) { submitted = true; return true }
        if (script.includes('fileSendStatus')) return { status: submitted ? 'sent' : 'ready' }
        if (script.includes('releaseFileSend')) return true
        return {}
      },
      debugger: {
        isAttached: () => false, attach() {}, detach() {},
        on: (event, fn) => listeners.set(event, [...(listeners.get(event) ?? []), fn]),
        removeListener: (event, fn) => listeners.set(event, (listeners.get(event) ?? []).filter((item) => item !== fn)),
        sendCommand: async (method, params) => {
          if (method === 'Input.dispatchMouseEvent') {
            mouseEvents.push([params.type, params.x, params.y])
            if (params.type === 'mouseReleased' && params.y === 694) emitChooser()
          }
          return {}
        }
      }
    }
    const outcome = await exports.sendPageFiles(
      contents, 'gemini', files, `tok-shift-${focused}`, () => true, new AbortController().signal, { background: !focused }
    )
    const events = logs.map((line) => JSON.parse(line.slice(line.indexOf('{'))))
    return { outcome, mouseEvents, resetCount, aborted: events.find((e) => e.event === 'chooser-click-aborted') }
  }

  for (const focused of [false, true]) {
    const res = await runShiftScenario({ focused })
    assert.equal(res.outcome, 'ok', `focused=${focused}`)
    assert.equal(res.resetCount, 1, `focused=${focused}`)
    assert.deepEqual(res.aborted?.verification, { reason: 'hit-mismatch', hitTag: 'gem-menu-item', scaleX: 0.5, scaleY: 0.5 })
    assert.equal(res.aborted?.method, focused ? 'send-input' : 'cdp')
    assert.deepEqual(res.mouseEvents, focused
      ? [['mouseMove', 412, 744], ['mouseMove', 472, 694], ['mouseDown', 472, 694], ['mouseUp', 472, 694]]
      : [['mouseMoved', 412, 744], ['mouseMoved', 472, 694], ['mousePressed', 472, 694], ['mouseReleased', 472, 694]])
  }

  // Diagnostic sanitizer allows scale telemetry and drops unknown scaleReason values.
  const start = pageFilesSource.indexOf('function sanitizeChooserDiagnostics(')
  const end = pageFilesSource.indexOf('\n/** Append only upload diagnostics', start)
  const helperCode = ts.transpileModule(
    pageFilesSource.slice(pageFilesSource.indexOf('const safeDiagToken ='), pageFilesSource.indexOf('const safeClickTarget =')) +
    '\nconst CHOOSER_KEYWORDS = [];\n' +
    pageFilesSource.slice(start, end),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
  ).outputText
  const sanitizeChooser = new Script(`${helperCode}\nsanitizeChooserDiagnostics`).runInNewContext({})
  const out = {}
  sanitizeChooser({
    chooserMenus: [{
      tag: 'gem-menu', runningAnimationCount: 1,
      items: [{ tag: 'gem-menu-item', menuScaled: true, scaleX: 0.5004, scaleY: 0.5, scaleReason: 'transform-scale' },
        { tag: 'gem-menu-item', menuScaled: false, scaleReason: 'drop-secret' }]
    }]
  }, out)
  assert.equal(out.chooserMenus[0].runningAnimationCount, 1)
  assert.equal(out.chooserMenus[0].items[0].menuScaled, true)
  assert.equal(out.chooserMenus[0].items[0].scaleX, 0.5)
  assert.equal(out.chooserMenus[0].items[0].scaleReason, 'transform-scale')
  assert.equal('scaleReason' in out.chooserMenus[0].items[1], false)
})

test('read_files attachment result resets replyActionDetected so a following malformed command stays live', () => {
  const mdFiles = [{ fileName: 'Demo.java', mimeType: 'text/x-java', sizeBytes: 128 }]
  const timers = new Map()
  let timerSerial = 0
  let now = 1_000_000
  class Clock extends Date { static now() { return now } }
  const reports = []
  const composer = element('div', { contenteditable: 'true', role: 'textbox' })
  const cards = element('div')
  const send = element('button', { 'aria-label': '发送' })
  const input = element('input', { type: 'file', multiple: '' })
  const root = element('form', {}, [cards, composer, send, input])
  const readFilesTurn = element('div', { 'data-testid': 'assistant-message', id: 'turn-rf-1' }, [
    element('pre', {}, [element('code', {}, JSON.stringify({
      type: 'read_files',
      files: [{ path: 'C:\\codes\\demo\\Demo.java' }],
      description: '读取示例文件'
    }))])
  ])
  const body = element('body', {}, [readFilesTurn, root])
  const document = {
    body, activeElement: composer,
    createRange: () => ({ selectNodeContents() {} }),
    execCommand: (_command, _ui, text) => { if (text) composer.replaceChildren(text); else composer.replaceChildren(); return true },
    addEventListener() {},
    querySelectorAll: (selector) => body.querySelectorAll(selector),
    querySelector: (selector) => body.querySelector(selector),
    getElementById: (id) => body.descendants().find((node) => node.getAttribute('id') === id) || null
  }
  const window = { getSelection: () => ({ removeAllRanges() {}, addRange() {} }) }
  const instrumented = interceptorSource.replace('window[STATE_KEY] = {',
    'window.__rfFixture = { setReplyWaiting, state };\nwindow[STATE_KEY] = {')
  new Script(instrumented).runInNewContext({
    window, document, location: { pathname: '/app/60848b04e4dc1e6b' }, Date: Clock,
    Element: ElementFixture, HTMLInputElement: ElementFixture, HTMLTextAreaElement: ElementFixture,
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_POSITION_FOLLOWING: 4, DOCUMENT_POSITION_PRECEDING: 2 },
    MouseEvent: class { constructor(type) { this.type = type } },
    Event: class { constructor(type) { this.type = type } },
    MutationObserver: class { observe() {} },
    getComputedStyle: () => ({ visibility: 'visible' }),
    setTimeout(callback, delay) { const id = ++timerSerial; timers.set(id, { callback, delay }); return id },
    clearTimeout(id) { timers.delete(id) },
    console: { log(line) { if (line.startsWith('[cmd-terminal] ')) reports.push(JSON.parse(line.slice('[cmd-terminal] '.length))) } }
  })
  const controller = window.__cmdTerminalInterceptor
  controller.configure({ enabled: true, page: {
    composerKind: 'contenteditable',
    composerSelectors: ['div[contenteditable="true"]'],
    sendButtonSelectors: ['button[aria-label="发送"]'],
    stopButtonSelectors: [],
    assistantSelectors: ['[data-testid="assistant-message"]'],
    assistantReplySelectors: [],
    messageSelectors: ['[data-testid="assistant-message"]'],
    messageIdAttr: 'id',
    fileUserTurnSelector: '[data-user-turn]',
    fileAttachmentCardSelector: '[data-fixture-card]'
  } })
  window.__rfFixture.state.taskActive = true
  window.__rfFixture.setReplyWaiting(++now, 'user-sent')
  controller.checkNow()
  assert.equal(reports.some(event => event.event === 'read-files'), true)
  assert.equal(controller.focusSnapshot().replyActionDetected, true)

  const rfToken = 'rf-send-token'
  assert.equal(controller.beginFileSend(rfToken, mdFiles), 'ok')
  controller.fileSelectionApplied(rfToken)
  cards.replaceChildren(element('div', { 'data-fixture-card': '' }, [element('span', {}, 'Demo.java')]))
  assert.equal(controller.fileSendStatus(rfToken).status, 'ready')
  const caption = '已读取 Demo.java。'
  assert.equal(controller.prepareFileSendCaption(rfToken, caption), true)
  send.onClick = () => {
    composer.replaceChildren()
    const selectedCards = [...cards.childNodes]
    cards.replaceChildren()
    const userTurn = element('div', { 'data-user-turn': '' }, [element('div', {}, selectedCards), element('p', {}, caption)])
    body.replaceChildren(readFilesTurn, userTurn, root)
  }
  assert.equal(controller.submitFileSend(rfToken), true)
  assert.equal(controller.fileSendStatus(rfToken).status, 'sent')
  assert.equal(controller.focusSnapshot().replyActionDetected, undefined)

  const badCmdTurn = element('div', { 'data-testid': 'assistant-message', id: 'turn-bad-cmd-2' }, [
    element('pre', {}, [element('code', {}, '{"command":"Write-Output \'a\'","description":invalid}')])
  ])
  body.replaceChildren(readFilesTurn, badCmdTurn, root)
  controller.checkNow()
  const entry = [...timers.entries()].find(([, timer]) => timer.delay === 1000)
  assert.ok(entry, 'expected 1000ms parse-failed confirmation timer')
  timers.delete(entry[0])
  entry[1].callback()
  const parseFailed = reports.find(event => event.event === 'parse-failed')
  assert.ok(parseFailed, 'expected parse-failed event')
  assert.equal(parseFailed.live, true)
  assert.equal(controller.status().awaitingReplySince, 0)
})
