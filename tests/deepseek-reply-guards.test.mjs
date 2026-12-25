// User-run offline regression tests: the actual injected script runs in a VM with
// synthetic DOM nodes and timers. No Electron, browser session, network or shell.
// Run from the repository root: node --test tests/deepseek-reply-guards.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import katex from 'katex'
import { fromHtmlIsomorphic } from 'hast-util-from-html-isomorphic'
import ts from 'typescript'

const interceptorSource = readFileSync(new URL('../src/main/injected/send-interceptor.js', import.meta.url), 'utf8')
// Test-only access to confirmed-send reporting. The shipped script has no test hook.
const fixtureHook = 'window[STATE_KEY] = {'
assert.equal(interceptorSource.split(fixtureHook).length, 2)
const instrumentedInterceptor = interceptorSource.replace(fixtureHook,
  'window.__replyGuardFixture = { report, setReplyWaiting, state, readReplyText, setFocusReviewToken: value => { focusReviewToken = value } };\n' + fixtureHook)
const platformSource = readFileSync(new URL('../src/shared/platforms.ts', import.meta.url), 'utf8')
const platformExports = {}
new Script(ts.transpileModule(platformSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText).runInNewContext({
  exports: platformExports,
  require(name) {
    assert.equal(name, './types')
    return { isConversationId() { throw new Error('Unexpected conversation validation') } }
  }
})
const { CHATGPT_PAGE, DEEPSEEK_PAGE } = platformExports
// Keep coverage of the generic resume fallback for adapters without native edit recovery.
const LEGACY_CONTINUE_PAGE = { ...DEEPSEEK_PAGE, nativeEdit: null }

class ElementFixture {
  nodeType = 1
  isConnected = true
  parentElement = null
  position = 0
  rendered = true
  clicks = 0

  constructor(tag, attributes = {}, content = []) {
    this.tagName = tag.toUpperCase()
    this.attributes = attributes
    this.childNodes = (Array.isArray(content) ? content : [content]).map((child) =>
      typeof child === 'string' ? { nodeType: 3, nodeValue: child } : child
    )
    for (const child of this.childNodes) child.parentElement = this
  }

  get children() { return this.childNodes.filter(child => child.nodeType === 1) }
  hasAttribute(name) { return Object.hasOwn(this.attributes, name) }
  get className() { return this.attributes.class || '' }
  get textContent() { return this.childNodes.map((child) => child.nodeType === 3 ? child.nodeValue : child.textContent).join('') }
  get innerText() { return this.textContent }
  getAttribute(name) { return this.attributes[name] ?? null }
  getClientRects() {
    for (let node = this; node; node = node.parentElement) if (!node.rendered) return []
    return [{}]
  }
  compareDocumentPosition(other) { return this.position < other.position ? 4 : this.position > other.position ? 2 : 0 }
  // One 10px row per document position, so a reported point names exactly one element.
  getBoundingClientRect() { return { left: 0, top: this.position * 10, width: 10, height: 10 } }
  scrollIntoView() {}

  matches(selector) {
    if (selector.includes(',')) return selector.split(',').some((part) => this.matches(part.trim()))
    const compound = [...selector.matchAll(/\[([\w-]+)(?:([*^$]?=)"([^"]*)")?\]/g)]
    if (compound.length > 1) {
      const base = selector.replace(/\[[^\]]+\]/g, '').trim()
      if (base && !this.matches(base)) return false
      return compound.every(([, name, operator, expected]) => {
        const value = this.getAttribute(name)
        if (value === null) return false
        if (!operator) return true
        if (operator === '*=') return value.includes(expected)
        if (operator === '^=') return value.startsWith(expected)
        if (operator === '$=') return value.endsWith(expected)
        return value === expected
      })
    }
    // Child combinator and tag.class: enough for the shipped chart selectors.
    const child = selector.lastIndexOf(' > ')
    if (child !== -1) return this.matches(selector.slice(child + 3)) && !!this.parentElement?.matches(selector.slice(0, child))
    const tagClass = /^(\w+)\.([\w-]+)$/.exec(selector)
    if (tagClass) return this.tagName.toLowerCase() === tagClass[1] && this.className.split(/\s+/).includes(tagClass[2])
    if (/^[a-z][a-z0-9]*$/i.test(selector)) return this.tagName.toLowerCase() === selector.toLowerCase()
    if (/^\.[\w-]+$/.test(selector)) return this.className.split(/\s+/).includes(selector.slice(1))
    const match = /^(\w+)?\[([\w-]+)(?:([*^$]?=)"([^"]*)")?\]$/.exec(selector)
    if (!match || (match[1] && this.tagName.toLowerCase() !== match[1])) return false
    const value = this.getAttribute(match[2])
    if (value === null) return false
    if (!match[3]) return true
    if (match[3] === '*=') return value.includes(match[4])
    if (match[3] === '^=') return value.startsWith(match[4])
    if (match[3] === '$=') return value.endsWith(match[4])
    return value === match[4]
  }

  descendants() {
    return this.childNodes.filter((child) => child.nodeType === 1).flatMap((child) => [child, ...child.descendants()])
  }

  querySelectorAll(selector) { return this.descendants().filter((node) => node.matches(selector)) }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null }
  closest(selector) {
    for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node
    return null
  }
  contains(other) { return this === other || this.descendants().includes(other) }
}

const element = (tag, attributes, content) => new ElementFixture(tag, attributes, content)
const continueButton = () => element('div', { role: 'button', class: 'ds-button' }, [element('span', {}, '继续生成')])
// A turn cut off while still thinking: reasoning only, no answer marker yet.
const cutOffTurn = (key, button) => element('div', { 'data-virtual-list-item-key': key }, [
  element('div', { class: 'ds-think-content' }, 'Now need to add CSS for the header.'),
  ...(button ? [button] : [])
])
const proseTurn = (key, text, button) => element('div', { 'data-virtual-list-item-key': key }, [
  element('div', { class: 'ds-assistant-message-main-content' }, text),
  ...(button ? [button] : [])
])
const userTurn = (key) => element('div', { 'data-virtual-list-item-key': key }, '【上一条命令执行结果】')

function fixture(nodes, page = DEEPSEEK_PAGE, options = {}) {
  const events = []
  const timers = new Map()
  const listeners = new Map()
  let timerSerial = 0
  let notifyMutation
  let now = 1_000_000
  const body = element('body', {}, nodes)
  const window = options.fetch ? { fetch: options.fetch } : {}
  const location = {
    pathname: options.pathname || '/a/chat/s/offline-fixture',
    ...(options.origin ? { origin: options.origin, href: options.origin + (options.pathname || '/a/chat/s/offline-fixture') } : {})
  }
  const refreshPositions = () => {
    ;[body, ...body.descendants()].forEach((node, index) => { node.position = index })
  }
  const document = {
    body,
    activeElement: null,
    addEventListener(type, listener) {
      const handlers = listeners.get(type) || []
      handlers.push(listener)
      listeners.set(type, handlers)
    },
    querySelectorAll(selector) { refreshPositions(); return body.querySelectorAll(selector) },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null },
    elementFromPoint(_x, y) {
      refreshPositions()
      return cover || [body, ...body.descendants()].find((node) => node.position * 10 + 5 === y) || null
    }
  }
  let cover = null
  class FakeDate extends Date {
    static now() { return now }
  }
  new Script(instrumentedInterceptor).runInNewContext({
    window, document, Date: FakeDate, URL, TextDecoder,
    location,
    Element: ElementFixture,
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_POSITION_FOLLOWING: 4, DOCUMENT_POSITION_PRECEDING: 2 },
    MutationObserver: class {
      constructor(callback) { notifyMutation = callback }
      observe() {}
    },
    getComputedStyle: () => ({ visibility: 'visible', display: 'block' }),
    setTimeout(callback, delay) { const id = ++timerSerial; timers.set(id, { callback, delay }); return id },
    clearTimeout(id) { timers.delete(id) },
    console: {
      log(line) {
        const event = JSON.parse(line.slice('[cmd-terminal] '.length))
        events.push(event)
        // Stand in for the main process: its trusted click lands on whatever is at the point.
        if (event.reason === 'continue-clicked') document.elementFromPoint(event.x, event.y).clicks += 1
      }
    }
  })
  const controller = window.__cmdTerminalInterceptor
  controller.configure({ enabled: true, page })
  return {
    controller, events, window,
    navigate(path) { location.pathname = path; if (location.origin) location.href = location.origin + path },
    confirmSend() {
      window.__replyGuardFixture.state.taskActive = true
      window.__replyGuardFixture.state.replyActionDetected = false
      window.__replyGuardFixture.setReplyWaiting(++now, 'user-sent')
      window.__replyGuardFixture.report({ event: 'user-message', text: '启动这个项目' })
      return events.filter(event => event.event === 'user-message').at(-1).submissionId
    },
    confirmResult() {
      window.__replyGuardFixture.state.replyActionDetected = false
      window.__replyGuardFixture.setReplyWaiting(++now, 'result-sent')
    },
    setFocusReviewToken(token) {
      window.__replyGuardFixture.setFocusReviewToken(token)
    },
    readReplyText(node) {
      return window.__replyGuardFixture.readReplyText(node)
    },
    continues: () => events.filter((event) => event.event === 'continue-generation'),
    commands: () => events.filter((event) => event.event === 'command'),
    cover(element) { cover = element },
    click(target, isTrusted = true) {
      const event = { type: 'click', target, isTrusted,
        preventDefault() { assert.fail('native Stop must reach the site without being intercepted') },
        stopImmediatePropagation() { assert.fail('native Stop must not submit a draft') } }
      for (const listener of listeners.get('click') || []) listener(event)
    },
    replaceNodes(next) {
      body.childNodes = next
      for (const node of next) node.parentElement = body
    },
    advance(ms) { now += ms },
    // Fire the timers of this delay that are pending now; ones they schedule wait for the next tick.
    tick(delay) {
      for (const [id, timer] of [...timers]) {
        if (timer.delay !== delay) continue
        timers.delete(id)
        timer.callback()
      }
    },
    scan() {
      notifyMutation()
      for (const [id, timer] of [...timers]) {
        if (timer.delay !== 800) continue
        timers.delete(id)
        timer.callback()
      }
    }
  }
}

test('an adapter without native edit recovery resumes a cut-off reply with its measured button', () => {
  const button = continueButton()
  const app = fixture([userTurn('1'), cutOffTurn('2', button)], LEGACY_CONTINUE_PAGE)
  app.controller.checkNow()
  assert.equal(button.clicks, 1)
  assert.deepEqual(app.continues().map((event) => [event.reason, event.attempt]), [['continue-clicked', 1]])
  assert.notEqual(app.controller.status().awaitingReplySince, 0, 'the reply wait stays owned')
})

test('partial prose next to 继续生成 is not saved as the final answer', () => {
  const button = continueButton()
  const app = fixture([proseTurn('2', 'Now need to add CSS for the header.', button)], LEGACY_CONTINUE_PAGE)
  app.controller.checkNow()
  app.tick(250)
  assert.equal(button.clicks, 1)
  assert.equal(app.events.some((event) => event.event === 'assistant-message' || event.event === 'task-finished'), false)
  assert.notEqual(app.controller.status().awaitingReplySince, 0)
})

test('presses are spaced by the cooldown and capped, then the partial reply settles normally', () => {
  const button = continueButton()
  const app = fixture([proseTurn('2', '部分回答', button)], LEGACY_CONTINUE_PAGE)
  app.controller.checkNow()
  app.scan()
  assert.equal(button.clicks, 1, 'a scan inside the cooldown must not press again')
  for (let attempt = 2; attempt <= 5; attempt += 1) {
    app.advance(5000)
    app.tick(5000)
    app.tick(800)
    assert.equal(button.clicks, attempt)
  }
  app.advance(5000)
  app.tick(5000)
  app.tick(800)
  assert.equal(button.clicks, 5)
  const last = app.continues().at(-1)
  assert.equal(last.reason, 'continue-limit')
  assert.equal(last.attempt, 5)
  app.tick(250)
  assert.equal(app.events.filter((event) => event.event === 'task-finished').length, 1)
})

test('history and older turns are never resumed', () => {
  const restored = continueButton()
  const app = fixture([cutOffTurn('2', restored)])
  app.controller.armBaseline()
  app.scan()
  assert.equal(restored.clicks, 0, 'not waiting for a reply of our own')

  const older = continueButton()
  const next = fixture([cutOffTurn('2', older), userTurn('3')])
  next.controller.checkNow()
  assert.equal(older.clicks, 0, 'the button belongs to a turn before the newest one')
  assert.equal(next.continues().length, 0)
})

test('a covered button is not clicked through whatever covers it, but the reply stays unfinished', () => {
  const button = continueButton()
  const overlay = element('div', { class: 'overlay' })
  const app = fixture([proseTurn('2', '部分回答', button), overlay], LEGACY_CONTINUE_PAGE)
  app.cover(overlay)
  app.controller.checkNow()
  const reported = app.continues()
  assert.deepEqual(reported.map((event) => [event.reason, event.x]), [['continue-unreachable', undefined]])
  assert.equal(overlay.clicks, 0)
  assert.equal(button.clicks, 0)
  app.tick(250)
  assert.equal(app.events.some((event) => event.event === 'task-finished'), false)
})

test('a new reply wait gets a fresh press budget', () => {
  const button = continueButton()
  const app = fixture([proseTurn('2', '部分回答', button)], LEGACY_CONTINUE_PAGE)
  app.controller.checkNow()
  app.advance(1)
  app.controller.checkNow()
  assert.equal(button.clicks, 2)
  assert.deepEqual(app.continues().map((event) => event.attempt), [1, 1])
})

test('platforms without measured labels ignore look-alike buttons', () => {
  const button = continueButton()
  const reply = element('div', { 'data-chatgpt-selection-message-id': 'a1' }, [
    element('div', { 'data-markdown-text-style': 'assistant-message' }, '部分回答'), button
  ])
  const app = fixture([reply], CHATGPT_PAGE)
  app.controller.configure({ page: DEEPSEEK_PAGE })
  app.controller.configure({ page: CHATGPT_PAGE })
  app.controller.checkNow()
  assert.equal(button.clicks, 0)
})

const commandJson = (command) => JSON.stringify({ command, description: '替换头部图标', timeout_seconds: 30 })
const commandTurn = (key, text) => element('div', { 'data-virtual-list-item-key': key }, [
  element('div', { class: 'ds-assistant-message-main-content' }, text)
])
const commandCodeTurn = (key, text) => element('div', { 'data-virtual-list-item-key': key }, [
  element('div', { class: 'ds-assistant-message-main-content' }, [element('pre', {}, [element('code', {}, text)])])
])

test('ChatGPT does not consume a new reply wait when a previously completed turn becomes visible again', () => {
  const reply = (id, body) => element('div', { 'data-chatgpt-selection-message-id': id }, [
    element('div', { 'data-markdown-text-style': 'assistant-message' }, body)
  ])
  const complete = '【任务完成】\n已核对结果。'
  const previous = reply('previous-completion', complete)
  const app = fixture([previous], CHATGPT_PAGE)
  app.navigate('/c/active-chat')
  const finishes = () => app.events.filter(event => event.event === 'task-finished')

  app.confirmSend()
  app.scan(); app.tick(250)
  assert.equal(finishes()[0]?.completed, true)
  assert.equal(app.controller.status().taskPromptGeneration, 0)
  assert.equal(app.controller.status().programmatic, true)
  app.controller.configure({ taskPromptGeneration: 0 })
  assert.equal(app.controller.status().programmatic, true, 'an old configuration cannot release the send')
  app.controller.configure({ taskPromptGeneration: 1 })
  assert.equal(app.controller.status().programmatic, false)

  app.confirmSend()
  const command = reply('new-command', [element('pre', {}, [element('code', {}, commandJson('echo pending'))])])
  app.replaceNodes([previous, command])
  app.scan()
  assert.equal(app.commands().at(-1)?.messageId, 'new-command')
  const waitingSince = app.controller.status().awaitingReplySince
  command.rendered = false
  app.scan(); app.tick(250)
  assert.equal(app.events.some(event => event.event === 'scan' && event.reason === 'completed-reply-history' &&
    event.messageId === 'previous-completion'), true)
  assert.equal(finishes().length, 1)
  assert.equal(app.controller.status().awaitingReplySince, waitingSince)
  assert.equal(app.controller.status().taskActive, true)
  assert.equal(app.controller.status().taskPromptGeneration, 1)

  app.confirmResult()
  app.replaceNodes([previous, command, reply('new-completion', complete)])
  app.scan(); app.tick(250)
  assert.deepEqual(finishes().map(event => [event.messageId, event.completed, event.taskPromptGeneration]), [
    ['previous-completion', true, 0], ['new-completion', true, 1]
  ])
  app.tick(2000)
  assert.equal(app.controller.status().programmatic, false, 'a lost configuration cannot leave sends locked')
  assert.equal(app.controller.status().taskPromptGeneration, 1, 'the page cannot advance the generation when the wait expires')
})

test('a trusted native Stop prevents analysis recovery after generation becomes idle', () => {
  for (const trusted of [true, false]) {
    const composer = element('textarea', { placeholder: '发送消息' })
    composer.value = ''
    const stop = element('button', { 'aria-label': '停止' }, element('span', {}, '■'))
    const toolbar = element('div', {}, [composer, element('button', {}, '附件'), stop])
    const page = { ...DEEPSEEK_PAGE, stopButtonSelectors: ['button[aria-label="停止"]'],
      sendButtonSelectors: ['button[aria-label="停止"]'] }
    const user = userTurn('1'), reply = proseTurn('2', '<analysis> 用户选择停止的回复')
    const app = fixture([user, toolbar], page)
    app.confirmSend()
    app.replaceNodes([user, reply, toolbar])
    app.click(stop.childNodes[0], trusted)
    // The site handles Stop and removes the generating control.
    app.replaceNodes([user, reply])
    app.scan(); app.tick(250)
    assert.equal(app.events.some(event => event.reason === 'analysis-leak-detected'), !trusted)
    assert.equal(app.commands().length, 0)
  }
})

test('a trusted Stop sharing Send selectors preserves a native draft and reaches the site', () => {
  const composer = element('textarea', { placeholder: '发送消息' })
  composer.value = '用户尚未发送的草稿'
  const stop = element('button', { 'aria-label': '停止' })
  const toolbar = element('div', {}, [composer, element('button', {}, '附件'), stop])
  const app = fixture([userTurn('1'), toolbar], { ...DEEPSEEK_PAGE,
    stopButtonSelectors: ['button[aria-label="停止"]'], sendButtonSelectors: ['button[aria-label="停止"]'] })
  app.confirmSend()
  app.controller.configure({ prefix: 'SYSTEM\n\n' })
  app.click(stop)
  assert.equal(composer.value, '用户尚未发送的草稿')
  assert.equal(app.events.some(event => event.event === 'user-message' && event.text.includes('草稿')), false)
})

test('a raw analysis recap is intercepted before quoted commands or placeholders can execute', async () => {
  for (const command of ['...', 'echo old-command']) {
    const app = fixture([userTurn('1')])
    app.confirmSend()
    app.replaceNodes([userTurn('1'), proseTurn('2', '<analysis> 让我按时间顺序梳理整个对话：\n' + commandJson(command))])
    app.scan()
    assert.equal(app.commands().length, 0)
    app.tick(250)
    for (let i = 0; i < 6; i++) await Promise.resolve()
    assert.ok(app.events.some(event => event.reason === 'analysis-leak-detected'))
    assert.equal(app.commands().length, 0)
    assert.equal(app.events.some(event => event.event === 'parse-failed'), false)
  }
})

test('analysis tags in restored history, reasoning panels and explicit code examples do not resend', () => {
  const restored = fixture([userTurn('1'), proseTurn('2', '<analysis> 旧对话回顾')])
  restored.controller.armBaseline()
  restored.scan(); restored.tick(250)
  assert.equal(restored.events.some(event => event.reason === 'analysis-leak-detected'), false)

  const example = fixture([userTurn('1')])
  example.confirmSend()
  example.replaceNodes([userTurn('1'), commandCodeTurn('2', '<analysis>标签示例</analysis>')])
  example.scan(); example.tick(250)
  assert.equal(example.events.some(event => event.reason === 'analysis-leak-detected'), false)

  const thought = fixture([userTurn('1')])
  thought.confirmSend()
  thought.replaceNodes([userTurn('1'), element('div', { 'data-virtual-list-item-key': '2' }, [
    element('div', { class: 'ds-think-content' }, '<analysis> 正常思考内容'),
    element('div', { class: 'ds-assistant-message-main-content' }, '正常回答')
  ])])
  thought.scan(); thought.tick(250)
  assert.equal(thought.events.some(event => event.reason === 'analysis-leak-detected'), false)
})

test('analysis recovery waits for stable text and is cancelled by task or conversation changes', () => {
  for (const change of ['text', 'stop', 'route', 'generation']) {
    const app = fixture([userTurn('1')])
    app.confirmSend()
    app.replaceNodes([userTurn('1'), proseTurn('2', '<analysis> 尚未稳定的回复')])
    app.scan()
    if (change === 'text') app.replaceNodes([userTurn('1'), proseTurn('2', '已纠正的正常回答')])
    if (change === 'stop') app.controller.endTask()
    if (change === 'route') app.navigate('/a/chat/s/another-chat')
    if (change === 'generation') app.controller.configure({ taskPromptGeneration: 1 })
    app.tick(250)
    assert.equal(app.events.some(event => event.reason === 'analysis-leak-detected'), false, change)
  }
})

test('a streaming JSON fragment is rechecked before format feedback is sent', () => {
  const app = fixture([userTurn('1')])
  app.confirmSend()
  app.replaceNodes([userTurn('1'), commandCodeTurn('2', '{"command":"cat /etc/letsencrypt/')])
  app.scan()
  assert.equal(app.events.some(event => event.event === 'parse-failed'), false)
  assert.notEqual(app.controller.status().awaitingReplySince, 0)
  // Markdown finishes rendering before the delayed failure confirmation.
  app.replaceNodes([userTurn('1'), commandCodeTurn('2', commandJson('cat /etc/letsencrypt/renewal/example.conf'))])
  app.tick(1000)
  app.scan()
  assert.equal(app.commands().length, 1)
  assert.equal(app.commands()[0].live, true)
  assert.equal(app.events.some(event => event.event === 'parse-failed'), false)
  assert.equal(app.controller.status().commandRecoveryUsed, false)
})

test('a corrected reply that grows after a second format failure remains live and is reported once', async () => {
  const app = fixture([userTurn('1')])
  app.confirmSend()
  app.replaceNodes([userTurn('1'), commandCodeTurn('2', '{"command":"uname -a","background":"true"}')])
  app.scan()
  app.tick(1000)
  const original = app.controller.status().failedCommand
  const sent = stubSends(app)
  assert.equal(await app.controller.recoverCommand(original.token, original.generation, true), 'ok')
  app.confirmResult()
  app.replaceNodes([userTurn('1'), commandCodeTurn('3', '{"command":"cat /etc/letsencrypt/')])
  app.scan()
  app.tick(1000)
  const second = app.controller.status().failedCommand
  assert.equal(second.status, 'failed')
  assert.equal(app.controller.status().awaitingReplySince, 0)
  const json = commandJson('cat /etc/letsencrypt/renewal/example.conf')
  // A remounted row and a changed content hash still belong to this failed reply.
  app.replaceNodes([userTurn('1'), commandCodeTurn('3', json)])
  app.scan()
  assert.equal(app.commands().length, 1)
  assert.equal(app.commands()[0].live, true)
  assert.equal(app.controller.status().failedCommand, null)
  assert.equal(app.controller.status().commandRecoveryUsed, false)
  assert.ok(app.events.some(event => event.reason === 'command-format-resolved'))
  app.replaceNodes([userTurn('1'), commandCodeTurn('3', json + '\n等待结果')])
  app.scan()
  assert.equal(app.commands().length, 1)
  assert.equal(sent.length, 1, 'no additional correction is sent after the valid command')
})

test('failure ownership cannot promote history, another row, another route or a stopped task to live', () => {
  for (const change of ['history', 'row', 'route', 'stop', 'generation']) {
    const app = fixture([userTurn('1')])
    app.confirmSend()
    app.replaceNodes([userTurn('1'), commandCodeTurn('2', '{"command":"uname')])
    app.scan()
    app.tick(1000)
    assert.ok(app.controller.status().failedCommand)
    if (change === 'history') app.controller.armBaseline()
    if (change === 'route') app.navigate('/a/chat/s/another-chat')
    if (change === 'stop') app.controller.endTask()
    if (change === 'generation') app.controller.configure({ taskPromptGeneration: 1 })
    app.replaceNodes([userTurn('1'), commandCodeTurn(change === 'row' ? '3' : '2', commandJson('uname -a'))])
    app.scan()
    assert.equal(app.commands().some(event => event.live), false, change)
  }
})

test('a file request that finishes rendering after a format failure also resolves the live wait', () => {
  const app = fixture([userTurn('1')])
  app.confirmSend()
  app.replaceNodes([userTurn('1'), proseTurn('2', '{"type":"read_files","files":[')])
  app.scan()
  app.tick(1000)
  assert.equal(app.controller.status().failedCommand.parseErrorCode, 'invalid-read-files')
  app.replaceNodes([userTurn('1'), proseTurn('2', JSON.stringify({ type: 'read_files',
    files: [{ path: '/var/log/example.log' }], description: '读取日志' }))])
  app.scan()
  const reads = app.events.filter(event => event.event === 'read-files')
  assert.equal(reads.length, 1)
  assert.equal(reads[0].live, true)
  assert.equal(app.controller.status().failedCommand, null)
})

test('delayed format errors are discarded after a task is stopped or its conversation changes', () => {
  for (const change of ['stop', 'route', 'generation']) {
    const app = fixture([userTurn('1')])
    app.confirmSend()
    app.replaceNodes([userTurn('1'), commandCodeTurn('2', '{"command":"uname')])
    app.scan()
    if (change === 'stop') app.controller.endTask()
    if (change === 'route') app.navigate('/a/chat/s/another-chat')
    if (change === 'generation') app.controller.configure({ taskPromptGeneration: 1 })
    app.tick(1000)
    assert.equal(app.events.some(event => event.event === 'parse-failed'), false, change)
  }
})

test('a reply that grows after its command was reported does not report the same command again', () => {
  const turn = commandTurn('2', commandJson('Get-Content a.txt'))
  const app = fixture([userTurn('1'), turn])
  app.controller.checkNow()
  assert.equal(app.commands().length, 1)
  // Same turn element, more text after the JSON: a new content hash, the same command.
  turn.childNodes[0].childNodes.push({ nodeType: 3, nodeValue: '\n命令已给出，等待结果。' })
  app.scan()
  assert.equal(app.commands().length, 1)
  assert.ok(app.events.some((event) => event.reason === 'duplicate-command'))
})

test('a remounted row at the same position is still the same turn', () => {
  const app = fixture([userTurn('1'), commandTurn('2', commandJson('Get-Content a.txt'))])
  app.controller.checkNow()
  app.replaceNodes([userTurn('1'), commandTurn('2', commandJson('Get-Content a.txt') + '\n补充说明')])
  app.scan()
  assert.equal(app.commands().length, 1)
})

test('a different command in the grown reply, or the same command after a new send, still runs', () => {
  const turn = commandTurn('2', commandJson('Get-Content a.txt'))
  const app = fixture([userTurn('1'), turn])
  app.controller.checkNow()
  app.replaceNodes([userTurn('1'), commandTurn('2', commandJson('Get-Content b.txt'))])
  app.scan()
  assert.deepEqual(app.commands().map((event) => event.command), ['Get-Content a.txt', 'Get-Content b.txt'])

  // A manual recheck is not a new user submission. Confirm a new send on the recycled row.
  app.confirmSend()
  app.controller.checkNow()
  assert.equal(app.commands().length, 3)
})

test('a ChatGPT chart is saved as its title, data points and caption, not as its SVG text', () => {
  const chart = element('div', { 'data-testid': 'chatgpt-chart-content-reference' }, [
    element('section', { 'aria-label': '每日数值' }, [
      element('div', { role: 'img' }, [element('svg', {}, ['周一周二周三', '0510152025'])]),
      element('ul', { class: 'sr-only' }, [element('li', {}, '周一: 12'), element('li', {}, '周二: 18'), element('li', {}, '周三: 9')]),
      element('p', { class: 'line-clamp-2 text-xs' }, '数据来自用户输入')
    ]),
    element('button', { 'aria-label': '分享' }, '分享')
  ])
  const answer = element('div', { 'data-markdown-text-style': 'assistant-message' }, [
    element('p', {}, '下面是折线图：'), chart, element('p', {}, '周四最高。')
  ])
  const turn = element('div', { 'data-chatgpt-selection-message-id': 'msg-chart' }, [answer])
  const app = fixture([turn], CHATGPT_PAGE)
  app.controller.checkNow()
  app.tick(250)
  const saved = app.events.find((event) => event.event === 'assistant-message')
  assert.ok(saved, 'the finished reply is saved')
  assert.match(saved.text, /> 📊 \*\*每日数值\*\*/)
  assert.match(saved.text, /> - 周一: 12\n> - 周二: 18\n> - 周三: 9/)
  assert.match(saved.text, /> 数据来自用户输入/)
  assert.match(saved.text, /下面是折线图：[\s\S]*周四最高。/)
  assert.equal(/0510152025|周一周二周三|分享/.test(saved.text), false, 'axis ticks and buttons are not spelled out')
  // The focus view draws from the machine-readable marker that precedes the quote.
  const marker = /<!--focus-chart (\{[\s\S]*?\}) -->\n> 📊/.exec(saved.text)
  assert.ok(marker, 'marker sits directly before its quoted fallback')
  assert.deepEqual(JSON.parse(marker[1]), {
    title: '每日数值', caption: '数据来自用户输入', kind: 'table', series: [{ name: '数值', unit: '' }],
    rows: [{ label: '周一', values: [12] }, { label: '周二', values: [18] }, { label: '周三', values: [9] }]
  })
})

test('chart data parses multi-series points, and any unparsable point leaves only the quoted list', () => {
  const chartTurn = (items) => element('div', { 'data-chatgpt-selection-message-id': 'msg-' + items.length }, [
    element('div', { 'data-markdown-text-style': 'assistant-message' }, [
      element('div', { 'data-testid': 'chatgpt-chart-content-reference' }, [
        element('h2', {}, 'CPU 与内存使用率'),
        element('section', { 'aria-label': '图表' }, [element('ul', { class: 'sr-only' }, items.map((item) => element('li', {}, item)))])
      ])
    ])
  ])
  const savedFor = (items) => {
    const app = fixture([chartTurn(items)], CHATGPT_PAGE)
    app.controller.checkNow()
    app.tick(250)
    return app.events.find((event) => event.event === 'assistant-message').text
  }
  const good = savedFor(['1: CPU 20%, 内存 50.9%', '2: CPU 25%, 内存 51.1%'])
  const data = JSON.parse(/<!--focus-chart (\{[\s\S]*?\}) -->/.exec(good)[1])
  assert.equal(data.title, 'CPU 与内存使用率', 'the card heading wins over the aria-label')
  assert.deepEqual(data.series, [{ name: 'CPU', unit: '%' }, { name: '内存', unit: '%' }])
  assert.deepEqual(data.rows[1], { label: '2', values: [25, 51.1] })
  for (const items of [['周一: 很高', '周二: 18'], ['1: CPU 20%', '2: GPU 25%'], ['1: CPU 20%', '2: CPU 25ms']]) {
    const text = savedFor(items)
    assert.equal(text.includes('focus-chart'), false, items.join(' | '))
    assert.match(text, /> 📊/)
  }
})

test('a chart whose only label is a type word ("图表 图表") gets no title of its own', () => {
  const turn = element('div', { 'data-chatgpt-selection-message-id': 'msg-generic' }, [
    element('div', { 'data-markdown-text-style': 'assistant-message' }, [
      element('h2', {}, '周一至周五数据折线图'),
      element('div', { 'data-testid': 'chatgpt-chart-content-reference' }, [
        element('section', { 'aria-label': '图表 图表' }, [element('ul', { class: 'sr-only' }, [element('li', {}, '周一: 12'), element('li', {}, '周二: 18')])])
      ])
    ])
  ])
  const app = fixture([turn], CHATGPT_PAGE)
  app.controller.checkNow()
  app.tick(250)
  const text = app.events.find((event) => event.event === 'assistant-message').text
  assert.equal(JSON.parse(/<!--focus-chart (\{[\s\S]*?\}) -->/.exec(text)[1]).title, '')
  assert.match(text, /## 周一至周五数据折线图/)
  assert.match(text, /> 📊 图表（可在原始视图中交互查看）/)
  assert.equal(text.includes('图表 图表'), false)
})

test('ChatGPT DIL writing blocks become clean focus Markdown with the new message id', () => {
  const copied = '请帮我配置并连接一个 MCP Server。\n\n- 地址：`http://127.0.0.1:8080/mcp`\n\n```powershell\nGet-Date\n```'
  const writing = element('div', {
    'data-markdown-copy': 'rich-block',
    'data-markdown-copy-text': copied,
    'data-testid': 'chatgpt-writing-block'
  }, [element('div', { class: 'writing-block-editor' }, [element('div', { contenteditable: 'true' }, '编辑器内部文本')])])
  const reply = element('div', {
    'data-dil-response': '',
    'data-dil-message-id': 'dil-message-1'
  }, [element('p', { 'data-d-component': 'text' }, '【任务完成】'), writing])
  const user = element('div', { 'data-content-search-unit-key': 'turn-1:user' }, '用户问题')
  const app = fixture([user])
  app.controller.configure({ page: CHATGPT_PAGE })
  app.confirmSend()
  app.replaceNodes([user, reply])
  app.controller.checkNow()
  app.tick(250)
  const saved = app.events.find(event => event.event === 'assistant-message')
  assert.ok(saved, 'the DIL response is recognized as the assistant reply')
  assert.equal(saved.messageId, 'dil-message-1')
  assert.match(saved.text, /【任务完成】/)
  assert.match(saved.text, /请帮我配置并连接一个 MCP Server。/)
  assert.match(saved.text, /> ```powershell\n> Get-Date\n> ```/)
  assert.equal(saved.text.includes('编辑器内部文本'), false)
  assert.equal(saved.text.includes('data-markdown-copy'), false)
  assert.match(app.controller.focusSnapshot().reply.answer, /请帮我配置并连接一个 MCP Server。/)
})

test('ChatGPT categorical bars retain their kind, DIL title, caption and exact values', () => {
  const values = [.9684, .965, .966, 1.7572]
  const labels = ['零差分', '全局均值', '细胞均值', '同药同条件跨板均值']
  const native = element('g', { class: 'recharts-bar' }, values.map((value, index) =>
    element('path', { class: 'recharts-rectangle', x: String(index * 100), y: String(200 - value * 100), height: String(value * 100) })))
  const chart = element('div', { 'data-testid': 'chatgpt-chart-content-reference' }, [
    element('span', { 'data-d-component': 'Text', 'data-d-default-strong': '' }, '跨实验板已知药物条件评价'),
    element('section', { 'aria-label': '图表 图表' }, [element('svg', {}, [native]),
      element('ul', { class: 'sr-only' }, labels.map((label, index) => element('li', {}, `${label}: ${values[index]}`))),
      element('p', { class: 'line-clamp-2' }, '原尺度 MSE，越低越好；并非 drug-blind 测试。')])
  ])
  const turn = element('div', { 'data-chatgpt-selection-message-id': 'bars' }, [
    element('div', { 'data-markdown-text-style': 'assistant-message' }, [chart])])
  const read = () => {
    const app = fixture([turn], CHATGPT_PAGE)
    app.controller.checkNow(); app.tick(250)
    return JSON.parse(/<!--focus-chart (\{[^\n]*\}) -->/.exec(app.events.find(event => event.event === 'assistant-message').text)[1])
  }
  const data = read()
  assert.equal(data.kind, 'bar')
  assert.equal(data.title, '跨实验板已知药物条件评价')
  assert.match(data.caption, /drug-blind/)
  assert.deepEqual(data.rows, labels.map((label, index) => ({ label, values: [values[index]] })))
  // Mixed charts and horizontal bars cannot be relabelled as vertical bars or lines.
  native.childNodes.push(element('g', { class: 'recharts-line' }))
  assert.equal(read().kind, 'table')
  native.childNodes.pop()
  for (const node of native.childNodes) node.attributes.x = '0'
  assert.equal(read().kind, 'table')
  native.attributes.class = 'recharts-line'
  assert.equal(read().kind, 'line')
})

// DeepSeek's native tool-call markup, as its page renders it: the bars come out as `| |`
// with spaces, the wrapper loses its `function_` prefix, and Windows paths are unescaped.
const dsmlTurn = (key, lines) => element('div', { 'data-virtual-list-item-key': key }, [
  element('div', { class: 'ds-assistant-message-main-content' }, lines.map((line) => element('p', {}, line)))
])

const stubSends = (app) => {
  const sent = []
  app.controller.sendRaw = async (text) => { sent.push(text); return 'ok' }
  return sent
}
const dsmlCall = (tool, parameters, marker = ' | | DSML | | ', tag = 'invoke', wrapper = 'calls') => [
  '<' + marker + wrapper + '>',
  '<' + marker + tag + ' name="' + tool + '">',
  ...parameters.map(([name, string, value]) => '<' + marker + 'parameter name="' + name + '" string="' + string + '">' + value + '</' + marker + 'parameter>'),
  '</' + marker + tag + '>',
  '</' + marker + wrapper + '>'
]
const dsmlPromptRead = (...args) => dsmlCall('read_tool_prompt', ...args)

test('a live DSML tool-prompt read reaches the existing definition reader once and stays out of focus prose', () => {
  for (const marker of [' | | DSML | | ', '｜DSML｜', '｜｜DSML｜｜']) {
    for (const tag of ['invoke', 'invocation']) {
      for (const wrapper of ['calls', 'function_calls']) {
        const app = fixture([userTurn('1')])
        const sourceSubmissionId = app.confirmSend()
        app.replaceNodes([userTurn('1'), dsmlTurn('2', [
          '服务已启动。验证一下首页响应。',
          ...dsmlPromptRead([['tools', 'false', '["background_task","read_files"]']], marker, tag, wrapper)
        ])])
        app.scan()
        app.tick(250)
        app.scan()
        const reads = app.events.filter(event => event.event === 'tool-prompt-read')
        assert.equal(reads.length, 1, `${marker} ${tag} ${wrapper}`)
        assert.deepEqual(JSON.parse(reads[0].rawJson), { type: 'read_tool_prompt', tools: ['background_task', 'read_files'] })
        assert.equal(reads[0].sourceSubmissionId, sourceSubmissionId)
        assert.equal(reads[0].pagePath, '/a/chat/s/offline-fixture')
        assert.equal(reads[0].live, true)
        assert.equal(app.controller.status().awaitingReplySince, 0)
        assert.equal(app.controller.focusSnapshot().reply.answer, '')
        assert.equal(app.events.some(event => ['command', 'read-files', 'question', 'assistant-message', 'task-finished', 'parse-failed'].includes(event.event)), false)
      }
    }
  }
})

test('malformed DSML tool-prompt parameters still reach the reader for its format correction', () => {
  for (const [parameters, expected] of [
    [[], { type: 'read_tool_prompt' }],
    [[['tools', 'false', '[]']], { type: 'read_tool_prompt', tools: [] }],
    [[['tools', 'false', '["unknown_tool"]']], { type: 'read_tool_prompt', tools: ['unknown_tool'] }],
    [[['tools', 'true', '["background_task"]']], { type: 'read_tool_prompt', tools: '["background_task"]' }]
  ]) {
    const app = fixture([userTurn('1')])
    app.confirmSend()
    app.replaceNodes([userTurn('1'), dsmlTurn('2', dsmlPromptRead(parameters))])
    app.scan()
    app.tick(250)
    const reads = app.events.filter(event => event.event === 'tool-prompt-read')
    assert.equal(reads.length, 1)
    assert.deepEqual(JSON.parse(reads[0].rawJson), expected)
    assert.equal(app.events.some(event => ['command', 'read-files', 'assistant-message', 'task-finished'].includes(event.event)), false)
  }
})

test('DSML tool-prompt reads in history or with automatic execution disabled do not request definitions', () => {
  const reply = () => dsmlTurn('2', dsmlPromptRead([['tools', 'false', '["background_task"]']]))
  const history = fixture([userTurn('1'), reply()])
  history.scan()
  history.tick(250)
  assert.equal(history.events.some(event => event.event === 'tool-prompt-read'), false)
  assert.equal(history.controller.focusSnapshot().reply.answer, '')

  const disabled = fixture([userTurn('1')])
  disabled.confirmSend()
  disabled.controller.configure({ enabled: false })
  disabled.replaceNodes([userTurn('1'), reply()])
  disabled.scan()
  disabled.tick(250)
  assert.equal(disabled.events.some(event => event.event === 'tool-prompt-read'), false)
})

test('a DSML read_files call from the DeepSeek page becomes a read_files request', () => {
  const app = fixture([userTurn('1'), dsmlTurn('2', [
    '< | | DSML | | calls>',
    '< | | DSML | | invoke name="read_files">',
    '< | | DSML | | parameter name="files" string="false">[{"path": "C:\Users\ksdy\qq_typed3.png"}]</ | | DSML | | parameter>',
    '< | | DSML | | parameter name="description" string="true">查看第三次粘贴后的QQ窗口截图</ | | DSML | | parameter>',
    '</ | | DSML | | invoke>',
    '</ | | DSML | | calls>'
  ])])
  app.controller.checkNow()
  const reads = app.events.filter((event) => event.event === 'read-files')
  assert.equal(reads.length, 1)
  assert.deepEqual(reads[0].files, [{ path: 'C:\Users\ksdy\qq_typed3.png' }])
  assert.equal(reads[0].description, '查看第三次粘贴后的QQ窗口截图')
  assert.equal(app.events.some((event) => event.event === 'parse-failed'), false)
})

const backgroundLogPaths = [
  String.raw`C:\Users\24196\AppData\Local\Temp\w2t-background-job\stdout.log`,
  String.raw`C:\Users\24196\AppData\Local\Temp\w2t-background-job\stderr.log`
]

test('DSML read_files accepts the native paths list and a missing description without changing Windows paths', () => {
  for (const marker of [' | | DSML | | ', '｜DSML｜']) {
    for (const field of ['paths', 'files']) {
      const app = fixture([userTurn('1')])
      app.confirmSend()
      // Match the screenshot's unescaped Windows path strings, including the JSON-looking array.
      const raw = field === 'paths' ? '[' + backgroundLogPaths.map(path => '"' + path + '"').join(',') + ']'
        : JSON.stringify(backgroundLogPaths.map(path => ({ path })))
      app.replaceNodes([userTurn('1'), dsmlTurn('2', dsmlCall('read_files', [[field, 'false', raw]], marker))])
      app.scan()
      app.scan()
      const reads = app.events.filter(event => event.event === 'read-files')
      assert.equal(reads.length, 1, marker + field)
      assert.deepEqual(reads[0].files, backgroundLogPaths.map(path => ({ path })))
      assert.equal(reads[0].description, '读取指定文件')
      assert.equal(reads[0].live, true)
      assert.equal(app.controller.focusSnapshot().reply.answer, '')
      assert.equal(app.events.some(event => ['command', 'parse-failed', 'assistant-message', 'task-finished'].includes(event.event)), false)
    }
  }
})

test('invalid or ambiguous DSML file lists retain file validation and produce one recoverable failure', () => {
  const invalid = [
    [['paths', 'false', '[]']],
    [['paths', 'false', JSON.stringify(['a.log', 'b.log', 'c.log', 'd.log'])]],
    [['paths', 'false', JSON.stringify([null])]],
    [['paths', 'false', JSON.stringify(['   '])]],
    [['paths', 'false', JSON.stringify(['a\u0000.log'])]],
    [['paths', 'false', JSON.stringify(['a'.repeat(4097)])]],
    [['paths', 'false', '["a.log"]'], ['files', 'false', '[{"path":"b.log"}]']],
    [['files', 'false', '[{"path":"a.log"}]'], ['description', 'true', '']]
  ]
  for (const parameters of invalid) {
    const app = fixture([userTurn('1')])
    app.confirmSend()
    app.replaceNodes([userTurn('1'), dsmlTurn('2', dsmlCall('read_files', parameters))])
    app.scan()
    app.scan()
    app.tick(1000)
    const failures = app.events.filter(event => event.event === 'parse-failed')
    assert.equal(failures.length, 1)
    assert.equal(failures[0].reason, 'invalid-read-files')
    assert.equal(failures[0].parseErrorCode, 'invalid-read-files')
    assert.equal(failures[0].live, true)
    assert.equal(failures[0].parseFailureToken, app.controller.status().failedCommand.token)
    assert.equal(app.controller.status().awaitingReplySince, 0)
    assert.equal(app.events.some(event => ['read-files', 'command', 'assistant-message', 'task-finished'].includes(event.event)), false)
  }
})

test('invalid file requests get a file-specific correction and a corrected reply can continue normally', async () => {
  const app = fixture([userTurn('1')])
  app.confirmSend()
  app.replaceNodes([userTurn('1'), proseTurn('2', '{"type":"read_files","paths":["stdout.log"]}')])
  app.scan()
  app.tick(1000)
  const failure = app.controller.status().failedCommand
  const sent = stubSends(app)
  assert.equal(await app.controller.recoverCommand(failure.token, failure.generation, true), 'ok')
  assert.equal(sent.length, 1)
  assert.match(sent[0], /^【文件读取请求格式错误：未执行】/)
  assert.match(sent[0], /"files":\[\{"path":/)
  assert.match(sent[0], /"description":/)
  assert.match(sent[0], /不要重新执行已完成的命令/)
  assert.equal(await app.controller.recoverCommand(failure.token, failure.generation, true), 'stale')
  app.confirmResult()
  app.replaceNodes([userTurn('1'), proseTurn('3', JSON.stringify({ type: 'read_files', files: [{ path: 'stdout.log' }], description: '检查后台任务输出' }))])
  app.scan()
  assert.equal(app.events.filter(event => event.event === 'read-files').length, 1)
  assert.equal(app.controller.status().failedCommand, null)
  assert.equal(app.controller.status().commandRecoveryUsed, false)
})

test('invalid questions report recoverable failure, clear wait, and accept a question-specific correction', async () => {
  const app = fixture([userTurn('1')])
  app.confirmSend()
  app.replaceNodes([userTurn('1'), proseTurn('2', '{"type":"questions","questions":[]}')])
  app.scan()
  assert.equal(app.events.some(event => event.event === 'parse-failed'), false, 'waits to settle before reporting')
  app.tick(1000)
  const failures = app.events.filter(event => event.event === 'parse-failed')
  assert.equal(failures.length, 1)
  assert.equal(failures[0].reason, 'invalid-question')
  assert.equal(failures[0].parseErrorCode, 'invalid-question')
  assert.equal(failures[0].live, true)
  assert.ok(failures[0].messageId)
  assert.equal(failures[0].messageId, app.controller.status().failedCommand.messageId)
  assert.equal(failures[0].parseFailureToken, app.controller.status().failedCommand.token)
  assert.equal(app.controller.status().awaitingReplySince, 0)
  const failure = app.controller.status().failedCommand
  const sent = stubSends(app)
  assert.equal(await app.controller.recoverCommand(failure.token, failure.generation, true), 'ok')
  assert.equal(sent.length, 1)
  assert.match(sent[0], /^【提问格式错误：未展示】/)
  assert.match(sent[0], /"type":"questions"/)
  app.confirmResult()
  app.replaceNodes([userTurn('1'), proseTurn('3', JSON.stringify({ type: 'questions', questions: ['确认继续吗？'] }))])
  app.scan()
  const detected = app.events.filter(event => event.event === 'question')
  assert.equal(detected.length, 1)
  assert.equal(detected[0].live, true)
  assert.deepEqual(detected[0].questions, [{ question: '确认继续吗？', placeholder: '', options: [] }])
  assert.equal(app.controller.status().failedCommand, null)
  assert.equal(app.controller.status().commandRecoveryUsed, false)
})

test('a question that finishes rendering after a format failure restores wait instead of becoming history', () => {
  const app = fixture([userTurn('1')])
  app.confirmSend()
  app.replaceNodes([userTurn('1'), proseTurn('2', '{"type":"questions","questions":[')])
  app.scan()
  app.tick(1000)
  assert.equal(app.controller.status().failedCommand.parseErrorCode, 'invalid-question')
  assert.equal(app.controller.status().awaitingReplySince, 0)
  app.replaceNodes([userTurn('1'), proseTurn('2', JSON.stringify({ type: 'questions', questions: ['是否授权继续？'] }))])
  app.scan()
  const detected = app.events.filter(event => event.event === 'question')
  assert.equal(detected.length, 1)
  assert.equal(detected[0].live, true)
  assert.equal(app.events.some(event => event.event === 'question-history'), false)
  assert.equal(app.controller.status().failedCommand, null)
})

test('an invalid question with terminal mode off still releases the waiting state without starting recovery', () => {
  const app = fixture([userTurn('1')])
  app.controller.configure({ enabled: false })
  app.confirmSend()
  app.replaceNodes([userTurn('1'), proseTurn('2', '{"type":"questions","questions":["   "]}')])
  app.scan()
  app.tick(1000)
  const failures = app.events.filter(event => event.event === 'parse-failed')
  assert.equal(failures.length, 1)
  assert.equal(failures[0].reason, 'invalid-question')
  assert.equal(failures[0].live, false)
  assert.equal(app.controller.status().failedCommand, null)
  assert.equal(app.controller.status().awaitingReplySince, 0)
})

test('file format recovery respects the automatic retry budget and inactive history', async () => {
  const app = fixture([userTurn('1')])
  app.confirmSend()
  app.replaceNodes([userTurn('1'), dsmlTurn('2', dsmlCall('read_files', [['paths', 'false', '[]']]))])
  app.scan()
  app.tick(1000)
  const sent = stubSends(app)
  let failure = app.controller.status().failedCommand
  assert.equal(await app.controller.recoverCommand(failure.token, failure.generation, false), 'busy')
  assert.deepEqual(sent, [])
  assert.equal(await app.controller.recoverCommand(failure.token, failure.generation, true), 'ok')
  app.confirmResult()
  app.replaceNodes([userTurn('1'), dsmlTurn('3', dsmlCall('read_files', [['files', 'false', '[]']]))])
  app.scan()
  app.tick(1000)
  failure = app.controller.status().failedCommand
  assert.equal(await app.controller.recoverCommand(failure.token, failure.generation, true), 'limit')
  assert.equal(sent.length, 1)

  const history = fixture([userTurn('1'), dsmlTurn('2', dsmlCall('read_files', [['paths', 'false', '[]']]))])
  history.scan()
  history.tick(1000)
  assert.equal(history.controller.status().failedCommand, null)
  assert.equal(history.events.find(event => event.event === 'parse-failed').live, false)
})

test('a canonical DSML command call runs as a command with its typed parameters', () => {
  const app = fixture([userTurn('1'), dsmlTurn('2', [
    '<｜DSML｜function_calls>',
    '<｜DSML｜invoke name="command">',
    '<｜DSML｜parameter name="command" string="true">Get-ChildItem "C:\Users\ksdy"</｜DSML｜parameter>',
    '<｜DSML｜parameter name="description" string="true">列出目录</｜DSML｜parameter>',
    '<｜DSML｜parameter name="timeout_seconds" string="false">30</｜DSML｜parameter>',
    '</｜DSML｜invoke>',
    '</｜DSML｜function_calls>'
  ])])
  app.controller.checkNow()
  assert.deepEqual(app.commands().map((event) => [event.command, event.description, event.timeoutSeconds]),
    [['Get-ChildItem "C:\Users\ksdy"', '列出目录', 30]])
})

test('a DSML call to an unknown tool is not turned into a request', () => {
  const app = fixture([userTurn('1'), dsmlTurn('2', [
    '<｜DSML｜function_calls>',
    '<｜DSML｜invoke name="web_search">',
    '<｜DSML｜parameter name="query" string="true">天气</｜DSML｜parameter>',
    '</｜DSML｜invoke>',
    '</｜DSML｜function_calls>'
  ])])
  app.controller.checkNow()
  assert.equal(app.events.some((event) => ['command', 'read-files', 'question'].includes(event.event)), false)
})

test('a live malformed DSML command call starts an edit-and-resend instead of running or settling', () => {
  const app = fixture([userTurn('1')])
  app.confirmSend()
  app.replaceNodes([userTurn('1'), dsmlTurn('2', [
    '< | | DSML | | calls>',
    '< | | DSML | | invoke name="command">rg -n "^###? " README.md</ | | DSML | | parameter>',
    '< | | DSML | | parameter name="description" string="true">列出 README 所有标题</ | | DSML | | parameter>',
    '</ | | DSML | | invoke>',
    '</ | | DSML | | calls>'
  ])])
  app.scan()
  app.tick(250)
  assert.ok(app.events.some(event => event.event === 'native-edit' && event.reason === 'dsml-leak-detected'))
  assert.equal(app.events.some(event => ['command', 'read-files', 'question'].includes(event.event)), false)
})

test('unreadable DSML never shows as a focus answer or enters the transcript, even when no resend is made', () => {
  const page = { ...DEEPSEEK_PAGE, nativeEdit: { ...DEEPSEEK_PAGE.nativeEdit, retryDsmlByEditing: false } }
  const app = fixture([userTurn('1')], page)
  app.confirmSend()
  app.replaceNodes([userTurn('1'), dsmlTurn('2', [
    '< | | DSML | | calls>',
    '< | | DSML | | invoke name="command">rg -n "^###? " README.md</ | | DSML | | parameter>',
    '</ | | DSML | | invoke>',
    '</ | | DSML | | calls>'
  ])])
  app.scan()
  app.tick(250)
  assert.equal(app.controller.focusSnapshot().reply.answer, '')
  assert.equal(app.events.some(event => event.event === 'assistant-message'), false)
  assert.ok(app.events.some(event => event.event === 'task-finished' && event.dsmlSuppressed === true &&
    event.dsmlSuppressedReason === 'disabled' && event.dsmlRetryCount === 0))
  assert.equal(app.controller.status().taskActive, false)
})

// DeepSeek ended a reply by itself mid-thinking: the reasoning header reads 已停止, no answer, no 继续生成.
const stoppedTurn = (key) => element('div', { 'data-virtual-list-item-key': key }, [
  element('div', { class: 'ds-think-header' }, [element('span', {}, '已停止')]),
  element('div', { class: 'ds-think-content' }, `Reasoning for turn ${key}`)
])
// The first scan only marks the turn; the settle timer rescans it.
const settleStopped = (app) => { app.advance(4000); app.tick(4000); app.tick(800) }

test('DeepSeek automatically presses a usable Continue button instead of editing the previous message', () => {
  for (const kind of ['stopped-reasoning', 'prose']) {
    const button = continueButton()
    const reply = kind === 'stopped-reasoning'
      ? element('div', { 'data-virtual-list-item-key': '2' }, [
        element('div', { class: 'ds-think-header' }, [element('span', {}, '已停止')]),
        element('div', { class: 'ds-think-content' }, '用户想了解当前项目，需要先读取项目说明。'),
        button
      ])
      : proseTurn('2', '未完成的回顾：' + commandJson('echo should-not-run'), button)
    const app = fixture([userTurn('1'), reply])
    const sent = stubSends(app)
    app.controller.checkNow()
    app.tick(250)
    assert.equal(button.clicks, 1, kind)
    assert.deepEqual(app.continues().map((event) => [event.reason, event.attempt, event.pagePath]),
      [['continue-clicked', 1, '/a/chat/s/offline-fixture']])
    assert.equal(app.events.some((event) => event.reason === 'stopped-retry-detected'), false, kind)
    assert.equal(app.events.some((event) => event.event === 'assistant-message' || event.event === 'task-finished'), false, kind)
    assert.equal(app.commands().length, 0, kind)
    assert.deepEqual(sent, [], kind)
    assert.notEqual(app.controller.status().awaitingReplySince, 0, kind)
  }
})

test('DeepSeek stopped reasoning without a usable Continue button still falls back to edit recovery', () => {
  const app = fixture([userTurn('1'), stoppedTurn('2')])
  const sent = stubSends(app)
  app.controller.checkNow()
  assert.equal(app.events.some(event => event.reason === 'stopped-retry-detected'), false, 'wait until the stopped reply is stable')
  settleStopped(app)
  assert.ok(app.events.some(event => event.reason === 'stopped-retry-detected'))
  assert.ok(app.events.some(event => event.reason === 'stopped-retry-failed' && event.step === 'edit-button'), 'the user row is selected even before an assistant answer marker exists')
  assert.deepEqual(sent, [])
  assert.equal(app.commands().length, 0)
  app.scan() // Missing edit control gives up; it never falls back to sending 继续.
  assert.equal(app.controller.status().awaitingReplySince, 0)
  assert.equal(app.commands().length, 0)
  assert.deepEqual(sent, [])
  assert.equal(app.continues().some(event => event.reason === 'continue-clicked'), false)
})

test('DeepSeek falls back to edit recovery only after Continue hits its press limit on reasoning-only turns', () => {
  const button = continueButton()
  const reply = element('div', { 'data-virtual-list-item-key': '2' }, [
    element('div', { class: 'ds-think-header' }, [element('span', {}, '已停止')]),
    element('div', { class: 'ds-think-content' }, '用户想了解当前项目，需要先读取项目说明。'),
    button
  ])
  const app = fixture([userTurn('1'), reply])
  app.controller.checkNow()
  for (let attempt = 2; attempt <= 5; attempt += 1) {
    app.advance(5000); app.tick(5000); app.tick(800)
    assert.equal(button.clicks, attempt)
  }
  assert.equal(app.events.some(event => event.reason === 'stopped-retry-detected'), false)
  app.advance(5000); app.tick(5000); app.tick(800)
  assert.equal(button.clicks, 5)
  assert.ok(app.continues().some(event => event.reason === 'continue-limit' && event.attempt === 5))
  assert.equal(app.events.some(event => event.reason === 'stopped-retry-detected'), false, 'wait until the stopped turn settles before edit fallback')
  settleStopped(app)
  assert.ok(app.events.some(event => event.reason === 'stopped-retry-detected'))
})

test('a trusted Stop prevents automatic Continue clicks and edit recovery', () => {
  const composer = element('textarea', { placeholder: '发送消息' })
  composer.value = ''
  const stop = element('button', { 'aria-label': '停止' }, element('span', {}, '■'))
  const toolbar = element('div', {}, [composer, element('button', {}, '附件'), stop])
  const button = continueButton()
  const reply = element('div', { 'data-virtual-list-item-key': '2' }, [
    element('div', { class: 'ds-think-header' }, [element('span', {}, '已停止')]),
    element('div', { class: 'ds-think-content' }, '部分思考'),
    button
  ])
  const page = { ...DEEPSEEK_PAGE, stopButtonSelectors: ['button[aria-label="停止"]'], sendButtonSelectors: ['button[aria-label="停止"]'] }
  const user = userTurn('1')
  const app = fixture([user, reply, toolbar], page)
  app.confirmSend()
  app.click(stop.childNodes[0], true)
  app.replaceNodes([user, reply])
  app.scan(); settleStopped(app)
  assert.equal(button.clicks, 0)
  assert.equal(app.continues().length, 0)
  assert.equal(app.events.some(event => event.reason === 'stopped-retry-detected'), false)
})

test('restored or explicitly ended DeepSeek tasks neither press Continue nor edit to recover a stopped reply', () => {
  for (const ended of [false, true]) {
    const button = continueButton()
    const reply = proseTurn('2', '部分回复', button)
    const app = fixture([userTurn('1')])
    if (ended) { app.confirmSend(); app.controller.endTask() }
    else app.controller.armBaseline()
    app.replaceNodes([userTurn('1'), reply])
    settleStopped(app); app.scan()
    assert.equal(app.events.some(event => event.reason === 'stopped-retry-detected'), false)
    assert.equal(button.clicks, 0)
  }
})

test('a disabled DeepSeek Continue control is not clicked and falls back to edit recovery when reasoning stopped', () => {
  const button = continueButton()
  button.attributes['aria-disabled'] = 'true'
  const reply = element('div', { 'data-virtual-list-item-key': '2' }, [
    element('div', { class: 'ds-think-header' }, [element('span', {}, '已停止')]),
    element('div', { class: 'ds-think-content' }, '部分思考'),
    button
  ])
  const app = fixture([userTurn('1'), reply])
  app.controller.checkNow(); settleStopped(app)
  assert.ok(app.events.some(event => event.reason === 'stopped-retry-detected'))
  assert.equal(button.clicks, 0)
  assert.equal(app.continues().some(event => event.reason === 'continue-clicked'), false)

  // Becoming enabled before edit recovery settles cancels the edit fallback and clicks Continue.
  const recovering = continueButton()
  recovering.attributes['aria-disabled'] = 'true'
  const delayed = element('div', { 'data-virtual-list-item-key': '2' }, [
    element('div', { class: 'ds-think-header' }, [element('span', {}, '已停止')]),
    element('div', { class: 'ds-think-content' }, '部分思考'),
    recovering
  ])
  const app2 = fixture([userTurn('1'), delayed])
  app2.controller.checkNow()
  app2.advance(3000)
  delete recovering.attributes['aria-disabled']
  app2.scan()
  assert.equal(recovering.clicks, 1)
  assert.equal(app2.events.some(event => event.reason === 'stopped-retry-detected'), false)
  recovering.attributes['aria-disabled'] = 'true'
  app2.advance(1000); app2.tick(4000); app2.tick(800)
  assert.equal(app2.events.some(event => event.reason === 'stopped-retry-detected'), false, 'Continue cleared the earlier settle timer')
})

test('changed interrupted content starts a fresh stability wait before edit recovery', () => {
  const stoppedWithText = (key, text) => element('div', { 'data-virtual-list-item-key': key }, [
    element('div', { class: 'ds-think-header' }, [element('span', {}, '已停止')]),
    element('div', { class: 'ds-think-content' }, text)
  ])
  const app = fixture([userTurn('1'), stoppedWithText('2', '第一段')])
  app.controller.checkNow()
  app.advance(3000)
  app.replaceNodes([userTurn('1'), stoppedWithText('2', '后续仍在变化的内容')])
  app.scan()
  app.advance(1000); app.tick(800)
  assert.equal(app.events.some(event => event.reason === 'stopped-retry-detected'), false)
  settleStopped(app)
  assert.ok(app.events.some(event => event.reason === 'stopped-retry-detected'))
})

test('a reply the site stopped mid-thinking gets one automatic 继续 after it stays stopped', async () => {
  const app = fixture([userTurn('1'), stoppedTurn('2')], LEGACY_CONTINUE_PAGE)
  const sent = stubSends(app)
  app.controller.checkNow()
  assert.deepEqual(sent, [], 'never on the first sight of a stopped turn')
  settleStopped(app)
  assert.deepEqual(sent, ['继续'])
  await new Promise((resolve) => setImmediate(resolve))
  assert.ok(app.events.some((event) => event.event === 'continue-generation' && event.reason === 'stopped-continue-sent'))
  settleStopped(app)
  assert.deepEqual(sent, ['继续'], 'the same stopped turn is answered once')
})

test('automatic 继续 stops after three stopped replies in a row, and never fires outside a live wait or with an answer', () => {
  const app = fixture([userTurn('1'), stoppedTurn('2')], LEGACY_CONTINUE_PAGE)
  const sent = stubSends(app)
  app.controller.checkNow()
  for (const key of ['2', '4', '6', '8']) {
    app.replaceNodes([userTurn('1'), stoppedTurn(key)])
    app.scan(); settleStopped(app)
  }
  assert.equal(sent.length, 3)
  assert.ok(app.events.some((event) => event.reason === 'stopped-continue-limit'))

  const history = fixture([userTurn('1'), stoppedTurn('2')], LEGACY_CONTINUE_PAGE)
  const none = stubSends(history)
  history.controller.armBaseline()
  history.scan(); settleStopped(history)
  assert.deepEqual(none, [], 'a restored stopped turn is history')

  const answered = fixture([proseTurn('2', '这是最终回答。', element('span', {}, '已停止'))])
  const nothing = stubSends(answered)
  answered.controller.checkNow(); settleStopped(answered)
  assert.deepEqual(nothing, [], 'a turn with an answer is read normally')
})

test('DeepSeek server-unavailable retries through the full interceptor with +1s backoff and resets after a settled reply', () => {
  const enableDomExtras = (node) => {
    if (!node || node.nodeType !== 1) return node
    Object.defineProperty(node, 'children', { get: () => node.childNodes.filter(child => child.nodeType === 1), configurable: true })
    const baseMatches = node.matches.bind(node)
    node.matches = selector => selector === '*' ? true : baseMatches(selector)
    for (const child of node.childNodes) enableDomExtras(child)
    return node
  }
  const errorRow = (key, text = '服务器暂时不可用') => enableDomExtras(element('div', { 'data-virtual-list-item-key': key }, [
    element('div', { class: 'ds-message' }, [element('div', { class: 'ds-collapsible-text' }, '【文件读取请求格式错误：未执行】')]),
    element('div', {}, [element('span', {}, text)])
  ]))
  const app = fixture([proseTurn('1', '上一条回答'), errorRow('2')])
  app.confirmSend()
  app.controller.checkNow()
  assert.equal(app.events.some(event => event.reason === 'server-unavailable-retry-detected'), false, 'first failure waits 1 s before retrying')
  app.advance(999); app.tick(1000)
  assert.equal(app.events.some(event => event.reason === 'server-unavailable-retry-detected'), false)
  app.advance(1); app.tick(1)
  const first = app.events.filter(event => event.reason === 'server-unavailable-retry-detected')
  assert.deepEqual(first.map(event => [event.attempt, event.delayMs]), [[1, 1000]])

  // Simulate the edit resend returning a settled assistant reply; the retry counter must reset to 0.
  app.replaceNodes([proseTurn('1', '上一条回答'), errorRow('2'), proseTurn('3', '已恢复正常回答。')])
  app.scan()
  app.tick(250)
  assert.ok(app.events.some(event => event.event === 'assistant-message' && event.text.includes('已恢复正常回答')))

  // A later server-unavailable error starts from 1 s again (attempt 1, delayMs 1000).
  app.replaceNodes([proseTurn('1', '上一条回答'), proseTurn('3', '已恢复正常回答。'), errorRow('4')])
  app.confirmSend()
  app.controller.checkNow()
  app.advance(1000); app.tick(1000)
  const retries = app.events.filter(event => event.reason === 'server-unavailable-retry-detected')
  assert.deepEqual(retries.map(event => [event.attempt, event.delayMs]), [[1, 1000], [1, 1000]])

  // A user row with the phrase only inside its own collapsible message text is not treated as a server error.
  const quoted = fixture([enableDomExtras(element('div', { 'data-virtual-list-item-key': '5' }, [
    element('div', { class: 'ds-message' }, [element('div', { class: 'ds-collapsible-text' }, [element('span', {}, '服务器暂时不可用')])])
  ]))])
  quoted.confirmSend()
  quoted.controller.checkNow()
  quoted.advance(5000); quoted.tick(1000)
  assert.equal(quoted.events.some(event => event.reason === 'server-unavailable-retry-detected'), false)
})

const katexNode = (tex, display = false) => {
  const tree = fromHtmlIsomorphic(katex.renderToString(tex, { displayMode: display, throwOnError: false, strict: 'ignore' }), { fragment: true })
  const convert = node => node.type === 'text' ? node.value : element(
    node.tagName,
    Object.fromEntries(Object.entries(node.properties || {}).map(([key, value]) => [
      key === 'className' ? 'class' : key,
      Array.isArray(value) ? value.join(' ') : String(value)
    ])),
    (node.children || []).map(convert)
  )
  return convert(tree.children[0])
}

test('DSML read_project_notes and rules_* calls normalize to JSON during a focus review turn', () => {
  const token = 'W2T_RULES_' + '8'.repeat(32)
  const cases = [
    ['read_project_notes', [['version', 'true', '5d6ce81288fb01602f98aa6b'], ['turn', 'true', token]],
      { type: 'read_project_notes', version: '5d6ce81288fb01602f98aa6b', turn: token }],
    ['rules_list', [['turn', 'true', token], ['path', 'true', '.'], ['start', 'false', '1']],
      { type: 'rules_list', turn: token, path: '.', start: 1 }],
    ['rules_read', [['turn', 'true', token], ['path', 'true', 'AGENTS.md'], ['start', 'false', '1']],
      { type: 'rules_read', turn: token, path: 'AGENTS.md', start: 1 }],
    ['rules_save', [['turn', 'true', token], ['rules', 'false', '[{"path":"AGENTS.md","from":1,"to":2}]'], ['note', 'true', '已完成核对']],
      { type: 'rules_save', turn: token, rules: [{ path: 'AGENTS.md', from: 1, to: 2 }], note: '已完成核对' }]
  ]
  for (const [tool, params, expected] of cases) {
    const app = fixture([userTurn('1')])
    app.confirmSend()
    app.setFocusReviewToken(token)
    app.replaceNodes([userTurn('1'), dsmlTurn('2', dsmlCall(tool, params, '| | DSML | | '))])
    app.scan()
    app.tick(250)
    const replies = app.events.filter(event => event.event === 'focus-review-reply')
    assert.equal(replies.length, 1, tool)
    assert.equal(replies[0].reviewToken, token, tool)
    assert.deepEqual(JSON.parse(replies[0].text), expected, tool)
  }

  // Quoted/code examples inside a review prose reply are preserved verbatim.
  const app = fixture([userTurn('1')])
  app.confirmSend()
  app.setFocusReviewToken(token)
  const example = dsmlCall('read_project_notes', [['version', 'true', 'v1'], ['turn', 'true', token]], '| | DSML | | ').join('\n')
  const withChildren = node => {
    if (!node || node.nodeType !== 1) return node
    Object.defineProperty(node, 'children', { get: () => node.childNodes.filter(child => child.nodeType === 1), configurable: true })
    for (const child of node.childNodes) withChildren(child)
    return node
  }
  app.replaceNodes([userTurn('1'), withChildren(element('div', { 'data-virtual-list-item-key': '2' }, [
    element('div', { class: 'ds-assistant-message-main-content' }, [
      element('p', {}, '示例如下：'),
      element('pre', {}, [element('code', {}, example)])
    ])
  ]))])
  app.scan()
  app.tick(250)
  const replies = app.events.filter(event => event.event === 'focus-review-reply')
  assert.equal(replies.length, 1)
  assert.ok(replies[0].text.includes('invoke name="read_project_notes"'))
})

test('DSML PowerShell commands with KaTeX-rendered $ pairs restore verbatim TeX without duplication', () => {
  const cases = [
    [
      '$x=1; Write-Output $x; Write-Output "v=$x"',
      [katexNode('x=1; Write-Output '), 'x; Write-Output "v=$x"']
    ],
    [
      "Set-Location 'C:\\codes\\knowledge-interview'; rg -l -F -- 'test' . 2>$null; Get-ChildItem -Force -Path $env:APPDATA, $_.Name",
      ["Set-Location 'C:\\codes\\knowledge-interview'; rg -l -F -- 'test' . 2>", katexNode('null; Get-ChildItem -Force -Path '), 'env:APPDATA, $_.Name']
    ],
    [
      "$p='backend\\src\\main.java'; $bytes=[IO.File]::ReadAllBytes($p)",
      [katexNode("p='backend\\src\\main.java'; "), 'bytes=[IO.File]::ReadAllBytes($p)']
    ]
  ]
  for (const [expected, parts] of cases) {
    const app = fixture([userTurn('1')])
    app.confirmSend()
    app.replaceNodes([userTurn('1'), element('div', { 'data-virtual-list-item-key': '2' }, [
      element('div', { class: 'ds-assistant-message-main-content' }, [
        element('p', {}, '< | | DSML | | calls>'),
        element('p', {}, '< | | DSML | | invoke name="command">'),
        element('p', {}, ['< | | DSML | | parameter name="command" string="true">', ...parts, '</ | | DSML | | parameter>']),
        element('p', {}, '< | | DSML | | parameter name="description" string="true">执行命令</ | | DSML | | parameter>'),
        element('p', {}, '</ | | DSML | | invoke>'),
        element('p', {}, '</ | | DSML | | calls>')
      ])
    ])])
    app.scan()
    const commands = app.commands()
    assert.equal(commands.length, 1, expected)
    assert.equal(commands[0].command, expected)
    assert.equal(commands[0].description, '执行命令')
    assert.equal(app.events.some(event => event.event === 'parse-failed'), false)
  }

  // Missing TeX annotation falls back to the single visual copy, never MathML + HTML.
  const turn = element('div', { 'data-virtual-list-item-key': '2' }, [
    element('div', { class: 'ds-assistant-message-main-content' }, [
      element('p', {}, ['结果 ', element('span', { class: 'katex' }, [
        element('span', { class: 'katex-mathml' }, 'duplicate-mathml'),
        element('span', { class: 'katex-html' }, '20mm')
      ]), '。'])
    ])
  ])
  const app = fixture([userTurn('1'), turn])
  assert.equal(app.readReplyText(turn), '结果 20mm。')
})

test('DSML parameters containing a malformed closing tag or inter-parameter garbage never execute', () => {
  const cases = [
    [
      '< | | DSML | | calls>',
      '< | | DSML | | invoke name="command">',
      `< | | DSML | | parameter name="command" string="true">Get-ChildItem -Path C:\\Users\\ksdy -Recurse -Force -Filter 'project-notes.md' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName</｜｜DSML｜｜ parameter name="description" string="true">查找 Web2Term 项目说明文件是否保存在本机</ | | DSML | | parameter>`,
      '</ | | DSML | | invoke>',
      '</ | | DSML | | calls>'
    ],
    [
      '< | | DSML | | calls>',
      '< | | DSML | | invoke name="command">',
      'unexpected text',
      '< | | DSML | | parameter name="command" string="true">Get-Date</ | | DSML | | parameter>',
      '</ | | DSML | | invoke>',
      '</ | | DSML | | calls>'
    ]
  ]
  for (const lines of cases) {
    const app = fixture([userTurn('1')])
    app.confirmSend()
    app.replaceNodes([userTurn('1'), dsmlTurn('2', lines)])
    app.scan()
    app.tick(250)
    assert.equal(app.commands().length, 0, lines.join('\n'))
    assert.ok(app.events.some(event => event.event === 'native-edit' && event.reason === 'dsml-leak-detected'), lines.join('\n'))
  }
})

test('orphan DSML command calls missing the opening and/or closing invoke tag normalize cleanly when unambiguous', () => {
  for (const marker of [' | | DSML | | ', '｜DSML｜', '｜｜DSML｜｜']) {
    for (const wrapper of ['calls', 'function_calls']) {
      for (const shape of ['missing-open', 'missing-close', 'missing-both']) {
        const app = fixture([userTurn('1')])
        app.confirmSend()
        app.replaceNodes([userTurn('1'), dsmlTurn('2', [
          '<' + marker + wrapper + '>',
          ...(shape === 'missing-close' ? ['<' + marker + 'invoke name="command">'] : []),
          '<' + marker + 'parameter name="command" string="true">Write-Output \'ok\'\ncurl.exe --noproxy \'127.0.0.1\' -s -m 10 http://127.0.0.1:11501/api/tags</' + marker + 'parameter>',
          '<' + marker + 'parameter name="description" string="true">用 curl --noproxy 验证 Ollama /api/tags</' + marker + 'parameter>',
          '<' + marker + 'parameter name="timeout_seconds" string="false">30</' + marker + 'parameter>',
          ...(shape === 'missing-open' ? ['</' + marker + 'invoke>'] : []),
          '</' + marker + wrapper + '>'
        ])])
        app.scan()
        app.tick(250)
        assert.deepEqual(app.commands().map(event => [event.command, event.description, event.timeoutSeconds]), [[
          "Write-Output 'ok'\ncurl.exe --noproxy '127.0.0.1' -s -m 10 http://127.0.0.1:11501/api/tags",
          '用 curl --noproxy 验证 Ollama /api/tags',
          30
        ]], `${marker} ${wrapper} ${shape}`)
        assert.equal(app.events.some(event => ['parse-failed', 'assistant-message', 'task-finished'].includes(event.event)), false)
        assert.equal(app.controller.focusSnapshot().reply.answer, '')
      }
    }
  }
})

test('DSML parameter close tag missing its leading </ normalizes at a real parameter boundary without loosening malformed guards', () => {
  const app = fixture([userTurn('1')])
  app.confirmSend()
  app.replaceNodes([userTurn('1'), dsmlTurn('2', [
    '< | | DSML | | calls>',
    '< | | DSML | | invoke name="command">',
    '< | | DSML | | parameter name="command" string="true">node -v\nRemove-Item x -Force</ | | DSML | | parameter>',
    '< | | DSML | | parameter name="description" string="true">用 node 实测 /api/embed| | DSML | | parameter>',
    '< | | DSML | | parameter name="timeout_seconds" string="false">180</ | | DSML | | parameter>',
    '</ | | DSML | | invoke>',
    '</ | | DSML | | calls>'
  ])])
  app.scan()
  app.tick(250)
  assert.deepEqual(app.commands().map(event => [event.command, event.description, event.timeoutSeconds]), [[
    'node -v\nRemove-Item x -Force',
    '用 node 实测 /api/embed',
    180
  ]])
})

test('rawMatchKey handles typographic ligature arrows and dashes while executing exact raw ASCII', () => {
  const rawDsml = [
    '<｜DSML｜calls>',
    '<｜DSML｜invoke name="command">',
    '<｜DSML｜parameter name="command" string="true">node -e "const fn = x => x * 2; console.log(fn(3))"</｜DSML｜parameter>',
    '<｜DSML｜parameter name="description" string="true">用 node 测试</｜DSML｜parameter>',
    '<｜DSML｜parameter name="timeout_seconds" string="false">180</｜DSML｜parameter>',
    '</｜DSML｜calls>'
  ].join('\n')
  const app = fixture([userTurn('1')], DEEPSEEK_PAGE, { origin: 'https://chat.deepseek.com' })
  app.confirmSend()
  app.controller.updateDeepSeekRawState({ attached: true, pending: 0, lastSeenEndpoint: 'edit_message', lastError: '' })
  app.controller.ingestDeepSeekRawReplies([{
    endpoint: 'edit_message', boundPath: '/a/chat/s/offline-fixture', capturedAt: 1_000_005, messageId: 15, rawText: rawDsml
  }])
  app.replaceNodes([userTurn('1'), dsmlTurn('2', [
    '< | | DSML | | calls>',
    '< | | DSML | | invoke name="command">',
    '< | | DSML | | parameter name="command" string="true">node -e “const fn = x ⇒ x × 2; console.log(fn(3))”</ | | DSML | | parameter>',
    '< | | DSML | | parameter name="description" string="true">用 node 测试</ | | DSML | | parameter>',
    '< | | DSML | | parameter name="timeout_seconds" string="false">180</ | | DSML | | parameter>',
    '</ | | DSML | | calls>'
  ])])
  app.scan()
  app.tick(250)
  assert.deepEqual(app.commands().map(event => [event.command, event.description, event.timeoutSeconds]), [[
    'node -e "const fn = x => x * 2; console.log(fn(3))"',
    '用 node 测试',
    180
  ]])
})

test('orphan DSML blocks with unknown fields, duplicates, or stray text stay rejected and retry', () => {
  const cases = [
    // Duplicate command parameter.
    [
      '< | | DSML | | calls>',
      '< | | DSML | | parameter name="command" string="true">Get-Date</ | | DSML | | parameter>',
      '< | | DSML | | parameter name="command" string="true">Get-Location</ | | DSML | | parameter>',
      '</ | | DSML | | invoke>',
      '</ | | DSML | | calls>'
    ],
    // Extra non-command field (`type` / `action` / `query`).
    [
      '< | | DSML | | calls>',
      '< | | DSML | | parameter name="command" string="true">Get-Date</ | | DSML | | parameter>',
      '< | | DSML | | parameter name="action" string="true">screenshot</ | | DSML | | parameter>',
      '</ | | DSML | | invoke>',
      '</ | | DSML | | calls>'
    ],
    [
      '< | | DSML | | calls>',
      '< | | DSML | | parameter name="query" string="true">天气</ | | DSML | | parameter>',
      '</ | | DSML | | invoke>',
      '</ | | DSML | | calls>'
    ],
    // Stray text before parameters.
    [
      '< | | DSML | | calls>',
      'unexpected text',
      '< | | DSML | | parameter name="command" string="true">Get-Date</ | | DSML | | parameter>',
      '</ | | DSML | | invoke>',
      '</ | | DSML | | calls>'
    ],
    // Nested malformed DSML tag inside command body.
    [
      '< | | DSML | | calls>',
      '< | | DSML | | parameter name="command" string="true">Get-Date</｜｜DSML｜｜ parameter name="description" string="true">x</ | | DSML | | parameter>',
      '</ | | DSML | | invoke>',
      '</ | | DSML | | calls>'
    ]
  ]
  for (const lines of cases) {
    const app = fixture([userTurn('1')])
    app.confirmSend()
    app.replaceNodes([userTurn('1'), dsmlTurn('2', lines)])
    app.scan()
    app.tick(250)
    assert.equal(app.commands().length, 0, lines.join('\n'))
    assert.ok(app.events.some(event => event.event === 'native-edit' && event.reason === 'dsml-leak-detected'), lines.join('\n'))
  }
})

test('DSML restores provably unambiguous inline Markdown delimiters and ignores prose formatting outside parameters', () => {
  const cases = [
    // Intraword `*` (`<em>` cannot come from `_` per CommonMark §6.2).
    {
      label: 'intraword em',
      intro: [element('p', {}, ['先检查 ', element('em', {}, '关键'), ' 与 ', element('code', {}, 'config'), '：'])],
      paramParts: ['Get-Item a', element('em', {}, 'b.txt; Get-Item c'), 'd.txt'],
      expected: 'Get-Item a*b.txt; Get-Item c*d.txt'
    },
    // Intraword `**` (`<strong>` cannot come from `__`).
    {
      label: 'intraword strong',
      intro: [],
      paramParts: ['python -c "print(2', element('strong', {}, '3 + 4'), '5)"'],
      expected: 'python -c "print(2**3 + 4**5)"'
    },
    // Nested intraword `***`.
    {
      label: 'nested intraword em+strong',
      intro: [],
      paramParts: ['Write-Output a', element('em', {}, [element('strong', {}, 'b')]), 'c'],
      expected: 'Write-Output a***b***c'
    },
    // Unambiguous inline code (no nested backticks or outer whitespace).
    {
      label: 'unambiguous inline code',
      intro: [],
      paramParts: ['Write-Output "', element('code', {}, 'n'), 't"'],
      expected: 'Write-Output "`n`t"'
    }
  ]
  for (const { label, intro, paramParts, expected } of cases) {
    const app = fixture([userTurn('1')])
    app.confirmSend()
    app.replaceNodes([userTurn('1'), element('div', { 'data-virtual-list-item-key': '2' }, [
      element('div', { class: 'ds-assistant-message-main-content' }, [
        ...intro,
        element('p', {}, '< | | DSML | | calls>'),
        element('p', {}, ['< | | DSML | | parameter name="command" string="true">', ...paramParts, '</ | | DSML | | parameter>']),
        element('p', {}, '< | | DSML | | parameter name="description" string="true">执行命令</ | | DSML | | parameter>'),
        element('p', {}, '</ | | DSML | | invoke>'),
        element('p', {}, '</ | | DSML | | calls>')
      ])
    ])])
    app.scan()
    app.tick(250)
    assert.deepEqual(app.commands().map(event => event.command), [expected], label)
    assert.equal(app.events.some(event => event.reason === 'dsml-leak-detected'), false, label)
  }
})

test('DSML parameters with ambiguous rendered Markdown never execute silently altered commands', () => {
  const cases = [
    // Exact screenshot pattern: `curl.exe --noproxy '*' ... curl.exe --noproxy '*'` rendered across `<em>`.
    [
      "Write-Output '=== curl /api/tags with noproxy ==='\ncurl.exe --noproxy '",
      element('em', {}, [
        "' -s -m 10 ",
        element('a', { href: 'http://127.0.0.1:11501/api/tags' }, 'http://127.0.0.1:11501/api/tags'),
        element('br', {}),
        "Write-Output ''",
        element('br', {}),
        "curl.exe --noproxy '"
      ]),
      "' -s -m 10 http://127.0.0.1:11501/api/version"
    ],
    // `_build_` vs `*build*` is indistinguishable from `<em>` at punctuation/EOL boundaries.
    ['rm -rf /tmp/', element('em', {}, 'build')],
    // `__init__.py` vs `**init**.py` is indistinguishable from `<strong>`.
    ["python -c \"print('", element('strong', {}, 'init'), ".py')\""],
    // `<del>` cannot distinguish `~` vs `~~`.
    ['echo ', element('del', {}, 'old')],
    // Inline code with outer whitespace or inner backtick is ambiguous (` `` ` vs `` ` ``).
    ['echo ', element('code', {}, ' spaced ')],
    // Empty `<em>` must never be silently dropped.
    ["curl.exe --noproxy '", element('em', {}, ''), "'"]
  ]
  for (const paramParts of cases) {
    // With retry enabled: triggers dsml-leak-detected instead of executing.
    const app = fixture([userTurn('1')])
    app.confirmSend()
    app.replaceNodes([userTurn('1'), element('div', { 'data-virtual-list-item-key': '2' }, [
      element('div', { class: 'ds-assistant-message-main-content' }, [
        element('p', {}, '< | | DSML | | calls>'),
        element('p', {}, '< | | DSML | | invoke name="command">'),
        element('p', {}, ['< | | DSML | | parameter name="command" string="true">', ...paramParts, '</ | | DSML | | parameter>']),
        element('p', {}, '< | | DSML | | parameter name="description" string="true">执行命令</ | | DSML | | parameter>'),
        element('p', {}, '</ | | DSML | | invoke>'),
        element('p', {}, '</ | | DSML | | calls>')
      ])
    ])])
    app.scan()
    app.tick(250)
    assert.equal(app.commands().length, 0)
    assert.ok(app.events.some(event => event.event === 'native-edit' && event.reason === 'dsml-leak-detected'))

    // With retry disabled: suppressed with `dsmlCorruptedMarkdown: true` and `dsmlSuppressedReason: 'disabled'`.
    const disabledPage = { ...DEEPSEEK_PAGE, nativeEdit: { ...DEEPSEEK_PAGE.nativeEdit, retryDsmlByEditing: false } }
    const suppressed = fixture([userTurn('1')], disabledPage)
    suppressed.confirmSend()
    suppressed.replaceNodes([userTurn('1'), element('div', { 'data-virtual-list-item-key': '2' }, [
      element('div', { class: 'ds-assistant-message-main-content' }, [
        element('p', {}, '< | | DSML | | calls>'),
        element('p', {}, ['< | | DSML | | parameter name="command" string="true">', ...paramParts, '</ | | DSML | | parameter>']),
        element('p', {}, '</ | | DSML | | invoke>'),
        element('p', {}, '</ | | DSML | | calls>')
      ])
    ])])
    suppressed.scan()
    suppressed.tick(250)
    assert.equal(suppressed.commands().length, 0)
    assert.ok(suppressed.events.some(event => event.event === 'task-finished' &&
      event.dsmlSuppressed === true && event.dsmlSuppressedReason === 'disabled' && event.dsmlCorruptedMarkdown === true))
    assert.equal(suppressed.events.some(event => event.event === 'assistant-message'), false)
  }
})

test('ingested DeepSeek raw replies restore exact unrendered DSML command text including paired * delimiters', () => {
  const rawCommand = [
    "Write-Output '=== curl /api/tags (noproxy) ==='",
    "curl.exe --noproxy '*' -s -m 10 http://127.0.0.1:11501/api/tags",
    "Write-Output ''",
    "Write-Output '=== curl /api/version ==='",
    "curl.exe --noproxy '*' -s -m 10 http://127.0.0.1:11501/api/version",
    "Write-Output ''",
    "Write-Output '=== ollama processes ==='",
    'tasklist /FI "IMAGENAME eq ollama.exe" 2>&1',
    "Write-Output '=== port 11501 listen ==='",
    'netstat -ano | findstr 11501'
  ].join('\n')

  for (const variant of ['invoke', 'orphan']) {
    const rawDsml = [
      '<｜DSML｜calls>',
      ...(variant === 'invoke' ? ['<｜DSML｜invoke name="command">'] : []),
      `<｜DSML｜parameter name="command" string="true">${rawCommand}</｜DSML｜parameter>`,
      '<｜DSML｜parameter name="description" string="true">验证 11501 端口 Ollama /api/tags 与 /api/version</｜DSML｜parameter>',
      '<｜DSML｜parameter name="timeout_seconds" string="false">40</｜DSML｜parameter>',
      '</｜DSML｜invoke>',
      '</｜DSML｜calls>'
    ].join('\n')
    const app = fixture([userTurn('1')], DEEPSEEK_PAGE, { origin: 'https://chat.deepseek.com' })
    app.confirmSend()
    app.controller.updateDeepSeekRawState({ attached: true, pending: 0, lastSeenEndpoint: 'completion', lastError: '' })
    assert.equal(app.controller.ingestDeepSeekRawReplies([{
      endpoint: 'completion',
      boundPath: '/a/chat/s/offline-fixture',
      capturedAt: 1_000_005,
      messageId: 12,
      rawText: rawDsml
    }]), 1)

    // Rendered DOM mimics the exact user screenshot: `*` stripped and lines 3-5 wrapped in `<em>`.
    app.replaceNodes([userTurn('1'), element('div', { 'data-virtual-list-item-key': '2' }, [
      element('div', { class: 'ds-assistant-message-main-content' }, [
        element('p', {}, '< | | DSML | | calls>'),
        ...(variant === 'invoke' ? [element('p', {}, '< | | DSML | | invoke name="command">')] : []),
        element('p', {}, [
          "< | | DSML | | parameter name=\"command\" string=\"true\">Write-Output '=== curl /api/tags (noproxy) ==='",
          element('br', {}),
          "curl.exe --noproxy '' -s -m 10 ",
          element('a', { href: 'http://127.0.0.1:11501/api/tags' }, 'http://127.0.0.1:11501/api/tags'),
          element('br', {}),
          element('em', {}, [
            "Write-Output ''",
            element('br', {}),
            "Write-Output '=== curl /api/version ==='",
            element('br', {}),
            "curl.exe --noproxy '' -s -m 10 ",
            element('a', { href: 'http://127.0.0.1:11501/api/version' }, 'http://127.0.0.1:11501/api/version')
          ]),
          element('br', {}),
          "Write-Output ''",
          element('br', {}),
          "Write-Output '=== ollama processes ==='",
          element('br', {}),
          'tasklist /FI "IMAGENAME eq ollama.exe" 2>&1',
          element('br', {}),
          "Write-Output '=== port 11501 listen ==='",
          element('br', {}),
          'netstat -ano | findstr 11501</ | | DSML | | parameter>'
        ]),
        element('p', {}, '< | | DSML | | parameter name="description" string="true">验证 11501 端口 Ollama /api/tags 与 /api/version</ | | DSML | | parameter>'),
        element('p', {}, '< | | DSML | | parameter name="timeout_seconds" string="false">40</ | | DSML | | parameter>'),
        element('p', {}, '</ | | DSML | | invoke>'),
        element('p', {}, '</ | | DSML | | calls>')
      ])
    ])])
    app.scan()
    app.tick(250)
    assert.deepEqual(app.commands().map(event => [event.command, event.description, event.timeoutSeconds]), [[
      rawCommand,
      '验证 11501 端口 Ollama /api/tags 与 /api/version',
      40
    ]], variant)
    assert.equal(app.events.some(event => event.reason === 'dsml-leak-detected'), false, variant)
    assert.equal(app.events.some(event => event.event === 'task-finished'), false, variant)
  }
})

test('ingested DeepSeek raw state defers while raw response capture is pending and ignores stale history on live turns', () => {
  const rawDsml = [
    '<｜DSML｜calls>',
    '<｜DSML｜invoke name="command">',
    "<｜DSML｜parameter name=\"command\" string=\"true\">curl.exe --noproxy '*' http://127.0.0.1:11501/api/tags</｜DSML｜parameter>",
    '<｜DSML｜parameter name="description" string="true">检查</｜DSML｜parameter>',
    '</｜DSML｜invoke>',
    '</｜DSML｜calls>'
  ].join('\n')
  const domTurn = () => element('div', { 'data-virtual-list-item-key': '2' }, [
    element('div', { class: 'ds-assistant-message-main-content' }, [
      element('p', {}, '< | | DSML | | calls>'),
      element('p', {}, '< | | DSML | | invoke name="command">'),
      element('p', {}, ["< | | DSML | | parameter name=\"command\" string=\"true\">curl.exe --noproxy '", element('em', {}, ''), "' http://127.0.0.1:11501/api/tags</ | | DSML | | parameter>"]),
      element('p', {}, '< | | DSML | | parameter name="description" string="true">检查</ | | DSML | | parameter>'),
      element('p', {}, '</ | | DSML | | invoke>'),
      element('p', {}, '</ | | DSML | | calls>')
    ])
  ])

  // History record works on manual re-check of a loaded turn.
  const histApp = fixture([userTurn('1')], DEEPSEEK_PAGE, { origin: 'https://chat.deepseek.com' })
  histApp.controller.ingestDeepSeekRawReplies([{
    endpoint: 'history_messages', boundPath: '/a/chat/s/offline-fixture', capturedAt: 999_000, messageId: 2, rawText: rawDsml
  }])
  histApp.replaceNodes([userTurn('1'), domTurn()])
  histApp.controller.checkNow()
  assert.deepEqual(histApp.commands().map(event => event.command), ["curl.exe --noproxy '*' http://127.0.0.1:11501/api/tags"])

  // A stale history record must NOT substitute for a live send wait.
  const staleLiveApp = fixture([userTurn('1')], DEEPSEEK_PAGE, { origin: 'https://chat.deepseek.com' })
  staleLiveApp.controller.ingestDeepSeekRawReplies([{
    endpoint: 'history_messages', boundPath: '/a/chat/s/offline-fixture', capturedAt: 1_000_005, messageId: 2, rawText: rawDsml
  }])
  staleLiveApp.confirmSend()
  staleLiveApp.replaceNodes([userTurn('1'), domTurn()])
  staleLiveApp.scan()
  staleLiveApp.tick(250)
  assert.equal(staleLiveApp.commands().length, 0, 'stale history ignored on live wait')

  // Pending injected response read defers leak handling until the raw record arrives.
  const pendingApp = fixture([userTurn('1')], DEEPSEEK_PAGE, { origin: 'https://chat.deepseek.com' })
  pendingApp.confirmSend()
  pendingApp.controller.updateDeepSeekRawState({ attached: true, pending: 1, lastSeenEndpoint: 'completion', lastError: '' })
  pendingApp.replaceNodes([userTurn('1'), domTurn()])
  pendingApp.scan()
  assert.equal(pendingApp.events.some(event => event.reason === 'dsml-leak-detected'), false, 'waits while raw response capture is pending')
  pendingApp.controller.updateDeepSeekRawState({ attached: true, pending: 0, lastSeenEndpoint: 'completion', lastError: '' })
  pendingApp.controller.ingestDeepSeekRawReplies([{
    endpoint: 'completion', boundPath: '/a/chat/s/offline-fixture', capturedAt: 1_000_005, messageId: 3, rawText: rawDsml
  }])
  pendingApp.tick(800)
  assert.deepEqual(pendingApp.commands().map(event => event.command), ["curl.exe --noproxy '*' http://127.0.0.1:11501/api/tags"])
})

test('matched raw source that is still malformed DSML retries without blaming Markdown rewriting', () => {
  const malformedRaw = [
    '<｜DSML｜calls>',
    '<｜DSML｜invoke name="command">rg -n "x" README.md</｜DSML｜parameter>',
    '</｜DSML｜invoke>',
    '</｜DSML｜calls>'
  ].join('\n')
  const page = { ...DEEPSEEK_PAGE, nativeEdit: { ...DEEPSEEK_PAGE.nativeEdit, retryDsmlByEditing: false } }
  const app = fixture([userTurn('1')], page, { origin: 'https://chat.deepseek.com' })
  app.confirmSend()
  app.controller.updateDeepSeekRawState({ attached: true, pending: 0, lastSeenEndpoint: 'completion', lastError: '' })
  app.controller.ingestDeepSeekRawReplies([{
    endpoint: 'completion', boundPath: '/a/chat/s/offline-fixture', capturedAt: 1_000_005, messageId: 4, rawText: malformedRaw
  }])
  app.replaceNodes([userTurn('1'), dsmlTurn('2', malformedRaw.split('\n'))])
  app.scan()
  app.tick(250)
  assert.equal(app.commands().length, 0)
  const finished = app.events.find(event => event.event === 'task-finished')
  assert.equal(finished.dsmlSuppressed, true)
  assert.equal(finished.dsmlSuppressedReason, 'disabled')
  assert.equal(finished.dsmlRawStatus, 'matched')
  assert.equal(finished.dsmlRawEndpoint, 'completion')
  assert.equal(finished.dsmlCorruptedMarkdown, undefined)
})
