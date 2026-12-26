import { normalizeGroupTurnToken } from '../src/shared/group-chat.ts'
import { progressVmModules } from './fixtures/progress-vm-modules.mjs'
// User-run only: node --test tests/deepseek-computer-requests.test.mjs
// Actual injected scanner and main bridge/coordinator with synthetic DOM, timers and storage.
// No Electron, real page/session, desktop input, network or child process is used.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const compile = source => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText
function load(path, dependencies = {}) {
  const exports = {}
  new Script(compile(readFileSync(new URL(path, import.meta.url), 'utf8'))).runInNewContext({
    exports, AbortController, structuredClone, require(name) { if (Object.hasOwn(progressVmModules, name)) return progressVmModules[name];
      if (name === '../shared/computer-actions') return load('../src/shared/computer-actions.ts')
      assert.ok(Object.hasOwn(dependencies, name), name)
      return dependencies[name]
    }
  })
  return exports
}
const platforms = load('../src/shared/platforms.ts', { './types': { isConversationId: id => typeof id === 'string' && !!id } })
const { parseAutonomousTask } = load('../src/shared/autonomous-task.ts')
const protocol = load('../src/shared/computer-use-protocol.ts')
const { OBSERVE_DEFINITION } = load('../src/shared/windows-observation.ts')
const { TaskCoordinator } = load('../src/main/task-coordinator.ts', { 'node:crypto': { createHash, randomUUID } })
const { TaskProgression } = load('../src/main/task-progression.ts', { 'node:crypto': { createHash, randomUUID } })
const source = readFileSync(new URL('../src/main/injected/send-interceptor.js', import.meta.url), 'utf8')
// Test-only access to the real confirmed-send reporting/baseline helpers. The shipped source
// has no testing hook. UI submit/acknowledgement itself is outside this offline scanner test.
const hook = 'window[STATE_KEY] = {'
assert.equal(source.split(hook).length, 2)
const instrumented = `window.__computerUseProtocol = (${protocol.createComputerUseProtocol.toString()})();\n` + source.replace(hook,
  'window.__computerFixture = { report, setReplyWaiting, computerBaselineOf, lastAssistantId, legacyTaskSource, state };\n' + hook)

class ElementFixture {
  nodeType = 1
  isConnected = true
  parentElement = null
  position = 0
  rendered = true
  constructor(tag, attributes = {}, content = []) {
    this.tagName = tag.toUpperCase()
    this.attributes = attributes
    this.childNodes = (Array.isArray(content) ? content : [content]).map(child => typeof child === 'string'
      ? { nodeType: 3, nodeValue: child } : child)
    for (const child of this.childNodes) child.parentElement = this
  }
  get className() { return this.attributes.class || '' }
  get children() { return this.childNodes.filter(child => child.nodeType === 1) }
  get textContent() { return this.childNodes.map(child => child.nodeType === 3 ? child.nodeValue : child.textContent).join('') }
  get innerText() { return this.textContent }
  getAttribute(name) { return this.attributes[name] ?? null }
  getClientRects() {
    for (let node = this; node; node = node.parentElement) if (!node.rendered) return []
    return [{}]
  }
  compareDocumentPosition(other) { return this.position < other.position ? 4 : this.position > other.position ? 2 : 0 }
  getBoundingClientRect() { return { left: 0, top: this.position * 10, width: 10, height: 10 } }
  scrollIntoView() {}
  matches(selector) {
    if (selector.includes(',')) return selector.split(',').some(part => this.matches(part.trim()))
    const has = /^([\w-]+)((?::has\([^()]+\))+)$/.exec(selector)
    if (has) return this.matches(has[1]) && [...has[2].matchAll(/:has\(([^()]+)\)/g)].every(([, child]) => this.querySelector(child))
    const child = selector.split(' > ')
    if (child.length === 2) return this.matches(child[1]) && !!this.parentElement?.matches(child[0])
    if (/^[a-z][\w-]*$/i.test(selector)) return this.tagName.toLowerCase() === selector.toLowerCase()
    if (/^\.[\w-]+$/.test(selector)) return this.className.split(/\s+/).includes(selector.slice(1))
    const match = /^(\w+)?\[([\w-]+)(?:([*^$]?=)"([^"]*)")?\]$/.exec(selector)
    if (!match || (match[1] && this.tagName.toLowerCase() !== match[1])) return false
    const value = this.getAttribute(match[2])
    if (value === null) return false
    if (!match[3]) return true
    if (match[3] === '*=') return value.includes(match[4])
    if (match[3] === '^=') return value.startsWith(match[4])
    return value === match[4]
  }
  descendants() { return this.childNodes.filter(child => child.nodeType === 1).flatMap(child => [child, ...child.descendants()]) }
  querySelectorAll(selector) { return this.descendants().filter(node => node.matches(selector)) }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null }
  closest(selector) {
    for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node
    return null
  }
  contains(other) { return this === other || this.descendants().includes(other) }
}
const element = (tag, attributes, content) => new ElementFixture(tag, attributes, content)
const code = raw => element('pre', {}, [element('code', {}, raw)])
const turn = (key, content, extra = []) => element('div', { 'data-virtual-list-item-key': key }, [
  ...extra, element('div', { class: 'ds-assistant-message-main-content' }, content)
])
const requestJson = JSON.stringify({ type: 'computer', version: 1, action: 'observe', step_token: 'token-from-future-validator' })
const dsmlToken = 'cu_' + 'a'.repeat(32)
const dsmlParameters = [
  ['action', 'true', 'observe'], ['target', 'true', 'window'],
  ['window_id', 'true', 'win_' + '1'.repeat(32)], ['max_dimension', 'false', '1600'],
  ['include_controls', 'false', 'true'], ['max_depth', 'false', '4'], ['max_elements', 'false', '80'],
  ['description', 'true', '观察新建演示文稿编辑界面，定位标题和正文占位符'], ['step_token', 'true', dsmlToken]
]
function dsmlComputer(parameters = dsmlParameters, tag = 'invocation', marker = ' | | DSML | | ', wrapper = '') {
  const call = '<' + marker + tag + ' name="computer">\n' + parameters.map(([name, string, value]) =>
    '<' + marker + 'parameter name="' + name + '" string="' + string + '">' + value + '</' + marker + 'parameter>').join('\n') +
    '\n</' + marker + tag + '>'
  return wrapper ? '<' + marker + wrapper + '>\n' + call + '\n</' + marker + wrapper + '>' : call
}
const dsmlBody = raw => raw.split('\n').map(line => element('p', {}, line))
function pageFixture(initial = [element('div', { 'data-virtual-list-item-key': '1' }, '先前的用户消息')], page = platforms.DEEPSEEK_PAGE) {
  const events = [], timers = new Map(), window = {}, body = element('body', {}, initial)
  const location = { pathname: '/a/chat/s/0123456789abcdef' }
  let mutation, timerSerial = 0, now = 100_000
  const document = {
    body, activeElement: null, addEventListener() {},
    querySelectorAll(selector) {
      ;[body, ...body.descendants()].forEach((node, index) => { node.position = index })
      return body.querySelectorAll(selector)
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null },
    elementFromPoint: () => null
  }
  class FakeDate extends Date { static now() { return now } }
  new Script(instrumented).runInNewContext({
    window, document, location, Date: FakeDate, Element: ElementFixture,
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_POSITION_FOLLOWING: 4, DOCUMENT_POSITION_PRECEDING: 2 },
    MutationObserver: class { constructor(callback) { mutation = callback } observe() {} },
    getComputedStyle: () => ({ visibility: 'visible' }),
    setTimeout(callback, delay) { const id = ++timerSerial; timers.set(id, { callback, delay }); return id },
    clearTimeout(id) { timers.delete(id) },
    console: { log(line) { events.push(JSON.parse(line.slice('[cmd-terminal] '.length))) } }
  })
  const controller = window.__cmdTerminalInterceptor, helpers = window.__computerFixture
  controller.configure({ enabled: true, computerUseEnabled: true, page, taskPromptGeneration: 3, computerPageEpoch: 'document-a' })
  const fixture = {
    events, controller, location, helpers,
    advance(ms) { now += ms },
    requests: () => events.filter(event => event.event === 'computer-request'),
    actions: () => events.filter(event => ['command', 'read-files', 'question'].includes(event.event)),
    replace(nodes) {
      body.childNodes = nodes
      for (const node of nodes) node.parentElement = body
    },
    tick(delay) {
      for (const [id, timer] of [...timers]) if (timer.delay === delay) { timers.delete(id); timer.callback() }
    },
    scan() { mutation(); fixture.tick(800) },
    settle() { fixture.scan(); fixture.tick(250) },
    confirm(kind = 'goal') {
      const baseline = helpers.computerBaselineOf()
      helpers.state.lastCommandMessageId = helpers.lastAssistantId()
      helpers.state.replyActionDetected = false
      helpers.setReplyWaiting(++now, 'user-sent', null, baseline)
      helpers.report({ event: 'user-message', submissionKind: kind, text: '整理并检查报表。' })
      return events.filter(event => event.event === 'user-message').at(-1).submissionId
    },
    result() {
      const baseline = helpers.computerBaselineOf()
      helpers.state.lastCommandMessageId = helpers.lastAssistantId()
      helpers.state.replyActionDetected = false
      helpers.setReplyWaiting(++now, 'result-sent', null, baseline)
    }
  }
  return fixture
}

test('legacy task provenance survives updates of a claimed reply without admitting old turns', () => {
  const f = pageFixture(), submission = f.confirm()
  assert.deepEqual(Object.keys(f.helpers.legacyTaskSource(turn('1', code('{"command":"history"}')))), [])
  const reply = turn('2', code('{"command":"prepare report","description":"prepare"}')); f.replace([reply])
  const source = f.helpers.legacyTaskSource(reply)
  assert.equal(source.sourceSubmissionId, submission); assert.equal(source.taskPromptGeneration, 3); assert.equal(source.pagePath, f.location.pathname)
  assert.equal(source.computerPageEpoch, 'document-a')
  assert.equal(f.helpers.legacyTaskSource(reply).sourceSubmissionId, submission)
  f.location.pathname = '/a/chat/s/other-chat'
  assert.deepEqual(Object.keys(f.helpers.legacyTaskSource(reply)), [])
  f.location.pathname = source.pagePath
  f.result(); const next = turn('3', code('{"type":"read_files","files":[{"path":"report.xlsx"}],"description":"inspect"}')); f.replace([next])
  assert.equal(f.helpers.legacyTaskSource(next).sourceSubmissionId, submission)
})

test('a configured new-chat route permits its first reply and generic ids only baseline their message elements', () => {
  const page = { ...platforms.DEEPSEEK_PAGE, newChatPathPattern: '^/app/?$', conversationPathPattern: '^/app/[0-9a-f]{16}$',
    messageIdAttr: 'id', messageSelectors: ['article'], assistantSelectors: ['article'], assistantReplySelectors: ['.answer'] }
  const chrome = element('div', { id: 'toolbar' }, '')
  const fresh = element('article', { id: 'reply-one' }, [element('span', { class: 'answer' }, '处理完成')])
  for (const start of ['/app', '/unrecognized']) {
    const f = pageFixture([chrome], page)
    f.location.pathname = start
    assert.equal(f.helpers.computerBaselineOf().ids.size, 0)
    const submission = f.confirm()
    f.location.pathname = '/app/0123456789abcdef'
    f.replace([chrome, fresh])
    assert.equal(f.helpers.legacyTaskSource(fresh).sourceSubmissionId, start === '/app' ? submission : undefined)
  }
})

test('a message id takes precedence over its virtual position, which otherwise comes from the outer row', () => {
  const page = { ...platforms.DEEPSEEK_PAGE, fileTurnPositionAttr: 'data-rs-index', fileTurnPositionSelector: '.row',
    assistantSelectors: ['.assistant'], assistantReplySelectors: ['.answer'], messageSelectors: ['.row'] }
  const row = (position, id) => {
    const reply = element('div', { id, class: 'assistant' }, [element('span', { class: 'answer' }, '回复')])
    return element('div', { 'data-rs-index': position, class: 'row' }, [reply])
  }
  for (const messageIdAttr of ['id', '']) {
    const before = row('3', 'old-id')
    const f = pageFixture([before], { ...page, messageIdAttr })
    const submission = f.confirm()
    const next = row(messageIdAttr ? '3' : '4', 'new-id')
    f.replace([before, next])
    assert.equal(f.helpers.legacyTaskSource(next.childNodes[0]).sourceSubmissionId, submission)
  }
})

test('Gemini recognizes a new reply from /app and a fresh response after the result', () => {
  const f = pageFixture([], platforms.GEMINI_PAGE)
  f.location.pathname = '/app'
  const submission = f.confirm()
  f.location.pathname = '/app/0123456789abcdef'
  const reply = (id, content) => element('model-response', {}, [element('message-content', { id }, content)])
  const first = reply('message-content-id-r_first', [element('button', {}, '复制代码'), code(requestJson)])
  f.replace([first])
  f.settle()
  assert.equal(f.requests().length, 1)
  assert.equal(f.requests()[0].sourceSubmissionId, submission)
  assert.equal(f.requests()[0].pagePath, f.location.pathname)
  assert.equal(f.requests()[0].rawJson, requestJson)

  f.result()
  f.settle()
  assert.equal(f.requests().length, 1)
  f.replace([first, reply('message-content-id-r_next', code(requestJson))])
  f.settle()
  assert.equal(f.requests().length, 2)
  assert.equal(f.requests()[1].sourceSubmissionId, submission)
  assert.notEqual(f.requests()[1].messageId, f.requests()[0].messageId)
})

test('Claude takes the last answer section only after the current user row', () => {
  const f = pageFixture([], platforms.CLAUDE_PAGE)
  const row = (position, message) => element('div', { 'data-testid': 'transcript-row', 'data-rs-index': position }, message)
  const user = (position, message) => row(position, element('div', { 'data-testid': 'user-message' }, message))
  const assistant = (position, content) => row(position, element('div', { 'data-testid': 'assistant-message' }, content))
  const section = content => element('div', { 'data-perf-reply-text': '' }, content)
  f.location.pathname = '/new'
  const submission = f.confirm()
  f.location.pathname = '/chat/01234567-89ab-cdef-0123-456789abcdef'
  const before = user('2', '当前请求')
  const old = assistant('1', code(requestJson))
  f.replace([old, before])
  f.settle()
  assert.equal(f.requests().length, 0)
  const first = assistant('3', [section('我先检查当前窗口。'), section(code(requestJson))])
  f.replace([old, before, first])
  f.settle()
  assert.equal(f.requests().length, 1)
  assert.equal(f.requests()[0].sourceSubmissionId, submission)
  assert.equal(f.requests()[0].rawJson, requestJson)

  f.result()
  f.replace([old, before, first, user('4', '检查结果'), assistant('5', [
    element('span', { class: 'sr-only' }, 'Claude responded:'), code(requestJson)
  ])])
  f.settle()
  assert.equal(f.requests().length, 2)
  assert.equal(f.requests()[1].rawJson, requestJson)

  f.result()
  f.replace([old, before, first, user('6', '检查结果'), assistant('7', [section(code(requestJson)), section(code(requestJson))])])
  f.settle()
  assert.equal(f.requests().length, 3)
  assert.equal(f.requests()[2].computerIssue, 'ambiguous-request')
})

test('AI Studio handles saved and temporary first replies and checks all visible answer chunks', () => {
  const home = '/prompts/new_chat'
  const reply = (id, ...content) => element('ms-chat-turn', { id }, [element('div', { 'data-turn-role': 'Model' },
    content.map(chunk => element('ms-prompt-chunk', {}, element('ms-text-chunk', {}, chunk))))])
  const header = element('mat-expansion-panel-header', { role: 'button' }, 'Download Copy Collapse')
  for (const path of [home, '/prompts/' + 'a'.repeat(33)]) {
    const f = pageFixture([], platforms.AISTUDIO_PAGE)
    f.location.pathname = home
    const submission = f.confirm()
    f.location.pathname = path
    f.replace([reply('turn-current', [header, code(requestJson)])])
    f.settle()
    assert.equal(f.requests().length, 1, path)
    assert.equal(f.requests()[0].pagePath, path)
    assert.equal(f.requests()[0].sourceSubmissionId, submission)
    assert.equal(f.requests()[0].rawJson, requestJson)
    const first = reply('turn-current', code(requestJson))
    f.replace([first])
    f.result()
    f.replace([first, reply('turn-next', '另一个可见正文块', code(requestJson))])
    f.settle()
    assert.equal(f.requests().length, 2)
    assert.equal(f.requests()[1].computerIssue, 'ambiguous-request')
  }
})

test('description completion and a remounted DeepSeek turn do not execute the same command twice', () => {
  const f = pageFixture(), submission = f.confirm()
  const command = 'Get-Content -LiteralPath C:\\work\\fixture.txt'
  f.replace([turn('2', code(JSON.stringify({ command, description: '' })))])
  f.settle()
  assert.equal(f.actions().length, 1)
  assert.equal(f.actions()[0].sourceSubmissionId, submission)
  f.replace([turn('2', code(JSON.stringify({ command, description: '查看完整代码' })))])
  f.settle()
  assert.equal(f.actions().length, 1)
  assert.ok(f.events.some(event => event.reason === 'duplicate-command'))
  // A late layout update of the old reply must not spend the new result wait.
  f.result()
  f.replace([turn('2', code(JSON.stringify({ command, description: '查看完整代码，说明补全' })))])
  f.settle()
  assert.equal(f.actions().length, 1)
  // The same command in the next model reply is still legitimate.
  f.replace([turn('3', code(JSON.stringify({ command, description: '再次核对' })))])
  f.settle()
  assert.equal(f.actions().length, 2)
  assert.equal(f.actions()[1].sourceSubmissionId, submission)
})

test('a changed command in a previously claimed reply keeps task ownership instead of bypassing its gate', () => {
  const f = pageFixture(), submission = f.confirm()
  f.replace([turn('2', code('{"command":"Write-Output first","description":"first"}'))])
  f.settle()
  f.replace([turn('2', code('{"command":"Write-Output corrected","description":"corrected"}'))])
  f.settle()
  assert.equal(f.actions().length, 2)
  assert.ok(f.actions().every(event => event.sourceSubmissionId === submission && event.taskPromptGeneration === 3))
})

test('a document epoch change cancels a pending settled recognition and cannot re-arm restored history', () => {
  const f = pageFixture(); f.confirm(); f.replace([turn('2', code(requestJson))]); f.scan()
  f.controller.configure({ computerPageEpoch: 'document-b' }); f.tick(250); f.settle()
  assert.equal(f.requests().length, 0)
  f.controller.checkNow(); f.tick(250); assert.equal(f.requests().length, 0)
  f.confirm(); f.replace([turn('4', code(requestJson))]); f.settle()
  assert.equal(f.requests().length, 1); assert.equal(f.requests()[0].computerPageEpoch, 'document-b')
})

test('recycled virtual row numbers do not become durable identities for separate confirmed replies', () => {
  const f = pageFixture(); f.confirm(); f.replace([turn('2', code(requestJson))]); f.settle()
  const first = f.requests()[0]
  // The virtual list is renumbered before the next confirmed result send.
  f.replace([turn('1', 'previous reply')]); f.result(); f.replace([turn('2', code(requestJson))]); f.settle()
  assert.equal(f.requests().length, 2); assert.notEqual(f.requests()[1].messageId, first.messageId)
  assert.equal(f.requests()[1].sourceSubmissionId, first.sourceSubmissionId)
})

test('a confirmed goal produces one computer event from the final answer, with untouched JSON bytes', () => {
  const raw = String.raw`{"type":"computer","version":1,"action":"type_text","step_token":"token","text":"C:\\报表\\a.xlsx\n{内容}"}`
  const f = pageFixture()
  const submission = f.confirm()
  f.replace([turn('2', code(raw))])
  f.scan()
  assert.equal(f.requests().length, 0, 'one further settled read is required')
  f.tick(250)
  assert.equal(f.requests().length, 1)
  const event = f.requests()[0]
  assert.equal(event.rawJson, raw)
  assert.equal(event.computerOutcome, 'candidate')
  assert.equal(event.sourceSubmissionId, submission)
  assert.equal(event.taskPromptGeneration, 3)
  assert.equal(event.pagePath, '/a/chat/s/0123456789abcdef')
  assert.match(event.messageId, /^computer:/)
  assert.equal(f.actions().length, 0)
  f.settle()
  f.replace([turn('2', [element('span', {}, 'JSON'), code(raw), element('button', {}, '复制代码')])])
  f.settle()
  assert.equal(f.requests().length, 1, 'remounting or rescanning one reply cannot emit it again')
})

test('the current code-block banner (json · 复制 · 下载) is not read as text around the request', () => {
  // Two renderings of the banner controls: div[role=button] with an icon, and bare labels.
  const control = label => element('div', { role: 'button', class: 'ds-button' }, [element('svg', {}, 'icon'), element('span', {}, label)])
  const banners = [
    element('div', { class: 'md-code-block-banner' }, [element('span', {}, 'json'), element('div', {}, [control('复制'), control('下载')])]),
    element('div', { class: 'md-code-block-banner' }, [element('span', {}, 'json'), element('span', {}, '复制'), element('span', {}, '下载')])
  ]
  for (const banner of banners) {
    const f = pageFixture()
    f.confirm()
    f.replace([turn('2', element('div', { class: 'md-code-block' }, [banner, code(requestJson)]))])
    f.settle()
    assert.equal(f.requests().length, 1)
    assert.equal(f.requests()[0].computerOutcome, 'candidate')
    assert.equal(f.requests()[0].computerIssue, null)
    assert.equal(f.requests()[0].rawJson, requestJson)
  }
})

test('native invoke/invocation computer calls become v1 requests with the screenshot parameter types', () => {
  for (const marker of [' | | DSML | | ', '｜DSML｜', '｜｜DSML｜｜']) {
    for (const tag of ['invoke', 'invocation']) {
      for (const wrapper of ['', 'function_calls', 'calls']) {
        const f = pageFixture()
        f.controller.configure({ computerProtocol: { definitions: [OBSERVE_DEFINITION], stepToken: dsmlToken } })
        const submission = f.confirm()
        f.replace([turn('2', dsmlBody(dsmlComputer(dsmlParameters, tag, marker, wrapper)))])
        f.settle()
        assert.equal(f.requests().length, 1, marker + tag + wrapper)
        const event = f.requests()[0], request = JSON.parse(event.rawJson)
        assert.equal(event.sourceSubmissionId, submission)
        assert.equal(event.computerOutcome, 'candidate')
        assert.equal(event.computerProtocolCode, null)
        assert.deepEqual(request, {
          type: 'computer', version: 1, action: 'observe', target: 'window', window_id: 'win_' + '1'.repeat(32),
          max_dimension: 1600, include_controls: true, max_depth: 4, max_elements: 80,
          description: dsmlParameters.find(([name]) => name === 'description')[2], step_token: dsmlToken
        })
        assert.equal(f.actions().length, 0)
        f.settle()
        assert.equal(f.requests().length, 1, 'a rerender cannot emit the same native request twice')
      }
    }
  }
})

test('native computer conversion retains explicit versions, duplicates, raw typed JSON and token validation', () => {
  const without = name => dsmlParameters.filter(([key]) => key !== name)
  const cases = [
    [[['type', 'true', 'computer'], ['version', 'false', '1'], ...dsmlParameters], null],
    [[...dsmlParameters, ['version', 'false', '2']], 'unsupported_version'],
    [[...dsmlParameters, ['action', 'true', 'click']], 'duplicate_field'],
    [[...dsmlParameters, ['metadata', 'false', '{"a":1,"a":2}']], 'duplicate_field'],
    [[...dsmlParameters, ['__proto__', 'false', '{}']], 'unsafe_field'],
    [[...dsmlParameters, ['command', 'true', 'must-not-run']], 'ambiguous_request'],
    [[...without('max_elements'), ['max_elements', 'true', '80']], 'invalid_parameters'],
    [[...without('max_elements'), ['max_elements', 'false', '[1,]']], 'invalid_json'],
    [without('step_token'), 'invalid_step_token'],
    [[...without('step_token'), ['step_token', 'true', 'cu_' + 'b'.repeat(32)]], 'stale_step_token']
  ]
  for (const [parameters, expected] of cases) {
    const f = pageFixture()
    f.controller.configure({ computerProtocol: { definitions: [OBSERVE_DEFINITION], stepToken: dsmlToken } })
    f.confirm(); f.replace([turn('2', dsmlBody(dsmlComputer(parameters)))]); f.settle()
    assert.equal(f.requests().length, 1)
    assert.equal(f.requests()[0].computerProtocolCode, expected)
    assert.equal(f.actions().length, 0)
  }
})

test('native computer strings keep whitespace, newlines and literal Windows paths', () => {
  const text = '  C:\\工作\\草稿 {标题}\n第二行  '
  const parameters = [['action', 'true', 'type_text'], ['description', 'true', '输入正文'],
    ['step_token', 'true', dsmlToken], ['text', 'true', text]]
  const f = pageFixture()
  f.controller.configure({ computerProtocol: { definitions: [
    { action: 'type_text', parameters: [{ name: 'text', type: 'string', required: true }] }
  ], stepToken: dsmlToken } })
  f.confirm(); f.replace([turn('2', dsmlComputer(parameters))]); f.settle()
  assert.equal(f.requests()[0].computerProtocolCode, null)
  assert.equal(JSON.parse(f.requests()[0].rawJson).text, text)
})

test('JSON text containing DSML examples keeps its original bytes and is not recursively normalized', () => {
  const raw = JSON.stringify({ type: 'computer', version: 1, action: 'type_text', step_token: dsmlToken,
    description: '输入调用格式示例', text: dsmlComputer() })
  for (const content of [code(raw), '```json\n' + raw + '\n```']) {
    const f = pageFixture()
    f.controller.configure({ computerProtocol: { definitions: [
      { action: 'type_text', parameters: [{ name: 'text', type: 'string', required: true }] }
    ], stepToken: dsmlToken } })
    f.confirm(); f.replace([turn('2', content)]); f.settle()
    assert.equal(f.requests().length, 1)
    assert.equal(f.requests()[0].rawJson, raw)
    assert.equal(f.requests()[0].computerProtocolCode, null)
    assert.equal(f.actions().length, 0)
  }
})

test('malformed native computer markup stays a rejected computer envelope without legacy fallback', () => {
  const raw = dsmlComputer()
  for (const malformed of [
    raw.replace(' name="action" string="true"', ' name="action"'),
    raw.replace('name="computer">', 'name="computer">unparsed-body'),
    raw.replace('</ | | DSML | | invocation>', '</ | | DSML | | invoke>'),
    raw.replace('</ | | DSML | | invocation>', ''),
    dsmlComputer([...dsmlParameters, ['type', 'true', 'command'], ['command', 'true', 'must-not-run']])
  ]) {
    const f = pageFixture()
    f.confirm(); f.replace([turn('2', malformed)]); f.settle()
    assert.equal(f.requests().length, 1)
    assert.equal(f.requests()[0].computerOutcome, 'invalid')
    assert.equal(f.requests()[0].computerIssue, 'invalid-json')
    assert.equal(f.actions().length, 0)
    assert.equal(f.events.some(event => event.event === 'task-finished'), false)
  }
})

test('multiple, mixed and oversized native desktop requests remain non-executable', () => {
  const raw = dsmlComputer()
  const cases = [
    [raw + '\n' + raw, 'ambiguous-request'],
    [raw + '\n{"command":"must-not-run","description":"混合请求"}', 'ambiguous-request'],
    ['这是一个调用示例：\n' + raw, 'ambiguous-request'],
    [dsmlComputer([...dsmlParameters, ['text', 'true', 'x'.repeat(64_000)]]), 'oversized-request']
  ]
  for (const [text, issue] of cases) {
    const f = pageFixture()
    f.confirm(); f.replace([turn('2', text)]); f.settle()
    assert.equal(f.requests().length, 1)
    assert.equal(f.requests()[0].computerOutcome, 'invalid')
    assert.equal(f.requests()[0].computerIssue, issue)
    assert.equal(f.actions().length, 0)
  }
})

test('native desktop markup in reasoning, quotations or restored history cannot authorize a request', () => {
  const raw = dsmlComputer()
  for (const body of [
    turn('2', '最终回答', [element('div', { class: 'ds-think-content' }, raw)]),
    turn('2', element('blockquote', {}, raw)),
    turn('2', element('q', {}, raw))
  ]) {
    const f = pageFixture()
    f.confirm(); f.replace([body]); f.settle()
    assert.equal(f.requests().length, 0)
    assert.equal(f.actions().length, 0)
  }
  const history = pageFixture([turn('2', raw)])
  history.controller.checkNow(); history.tick(250)
  assert.equal(history.requests().length, 0)
  assert.equal(history.actions().length, 0)
})

test('a streamed native call waits for a settled closing tag before recognition', () => {
  const f = pageFixture(undefined, { ...platforms.DEEPSEEK_PAGE, replyStreamingAttribute: 'data-streaming' })
  f.controller.configure({ computerProtocol: { definitions: [OBSERVE_DEFINITION], stepToken: dsmlToken } })
  f.confirm()
  const partial = turn('2', dsmlComputer().replace('</ | | DSML | | invocation>', ''))
  partial.attributes['data-streaming'] = 'true'
  f.replace([partial]); f.settle()
  assert.equal(f.requests().length, 0)
  const final = turn('2', dsmlBody(dsmlComputer()))
  final.attributes['data-streaming'] = 'false'
  f.replace([final]); f.settle()
  assert.equal(f.requests().length, 1)
  assert.equal(f.requests()[0].computerProtocolCode, null)
})

test('main refusing a live desktop request ends exactly that wait, so a resume or human send is not refused', () => {
  const f = pageFixture(); f.confirm(); f.replace([turn('2', code(requestJson))]); f.settle()
  const messageId = f.requests()[0].messageId
  assert.notEqual(f.controller.status().awaitingReplySince, 0)
  assert.equal(f.controller.releaseRejectedComputer('computer:other:1'), false, 'another request cannot end this wait')
  assert.equal(f.controller.releaseRejectedComputer(messageId), true)
  assert.equal(f.controller.status().awaitingReplySince, 0)
  assert.ok(f.events.some(event => event.event === 'reply-state' && event.reason === 'computer-rejected'))
  assert.equal(f.controller.releaseRejectedComputer(messageId), false, 'released once')

  const g = pageFixture(); g.confirm(); g.replace([turn('2', code(requestJson))]); g.settle()
  const old = g.requests()[0].messageId
  g.advance(1); g.result()
  assert.equal(g.controller.releaseRejectedComputer(old), false, 'a later wait belongs to a newer send')
  assert.notEqual(g.controller.status().awaitingReplySince, 0)
})

test('reasoning, quotations, examples and nested discriminator data never become desktop input', () => {
  const bodies = [
    [turn('2', '这是最终回答。', [element('div', { class: 'ds-think-content' }, code(requestJson))])],
    [element('div', { 'data-virtual-list-item-key': '2' }, [element('div', { class: 'ds-think-content' }, code(requestJson))])],
    [turn('2', element('blockquote', {}, code(requestJson)))],
    [turn('2', element('q', {}, requestJson))],
    [turn('2', element('cite', {}, requestJson))],
    [turn('2', code(JSON.stringify({ note: { type: 'computer', action: 'observe' } })))]
  ]
  for (const nodes of bodies) {
    const f = pageFixture()
    f.confirm()
    f.replace(nodes)
    f.settle()
    assert.equal(f.requests().length, 0)
    assert.equal(f.actions().length, 0)
  }
  const example = pageFixture()
  example.confirm()
  example.replace([turn('2', [element('p', {}, '下面是调用示例：'), code(requestJson)])])
  example.settle()
  assert.equal(example.requests()[0].computerOutcome, 'invalid')
  assert.equal(example.requests()[0].computerIssue, 'ambiguous-request')
})

test('history and the legacy manual-resume button cannot arm a computer request', () => {
  const f = pageFixture([turn('2', code(requestJson))])
  f.settle()
  f.controller.checkNow()
  f.tick(250)
  f.controller.configure({ armBaseline: true })
  f.settle()
  assert.equal(f.requests().length, 0)
  assert.equal(f.actions().length, 0)
})

test('the pre-send virtual-row baseline rejects an old row even when its DOM node was recreated', () => {
  const f = pageFixture([turn('4', code(requestJson))])
  f.confirm()
  f.replace([turn('4', code(requestJson))])
  f.settle()
  f.replace([turn('2', code(requestJson))])
  f.settle()
  assert.equal(f.requests().length, 0)
  f.replace([turn('6', code(requestJson))])
  f.settle()
  assert.equal(f.requests().length, 1)
})

test('an unrendered existing conversation cannot treat an unknown restored row as a new reply', () => {
  const f = pageFixture([])
  f.confirm()
  f.replace([turn('2', code(requestJson))])
  f.settle()
  assert.equal(f.requests().length, 0)
})

test('identical JSON in a genuinely new result round gets a new identity and stays under the original goal', () => {
  const f = pageFixture()
  const goal = f.confirm()
  f.replace([turn('2', code(requestJson))])
  f.settle()
  f.result()
  f.replace([turn('2', code(requestJson)), turn('4', code(requestJson))])
  f.settle()
  assert.equal(f.requests().length, 2)
  assert.notEqual(f.requests()[0].messageId, f.requests()[1].messageId)
  assert.equal(f.requests()[1].sourceSubmissionId, goal)
})

test('generation guards and a second stable read reject streamed or changing JSON', () => {
  const page = { ...platforms.DEEPSEEK_PAGE, replyStreamingAttribute: 'data-streaming' }
  const f = pageFixture(undefined, page)
  f.confirm()
  const partial = turn('2', code(requestJson))
  partial.attributes['data-streaming'] = 'true'
  f.replace([partial])
  f.settle()
  assert.equal(f.requests().length, 0)
  partial.attributes['data-streaming'] = 'false'
  f.scan()
  const final = requestJson.replace('observe', 'list_windows')
  f.replace([turn('2', code(final))])
  f.tick(250)
  assert.equal(f.requests().length, 0)
  f.settle()
  assert.equal(f.requests()[0].rawJson, final)
})

test('path changes, ending a task and disabling the tool invalidate a pending recognition', () => {
  for (const change of [f => { f.location.pathname = '/a/chat/s/chat-B' },
    f => f.controller.configure({ taskPromptGeneration: 4 }),
    f => f.controller.configure({ computerUseEnabled: false }),
    f => f.controller.endTask()]) {
    const f = pageFixture()
    f.confirm()
    f.replace([turn('2', code(requestJson))])
    f.scan()
    change(f)
    f.tick(250)
    assert.equal(f.requests().length, 0)
    assert.equal(f.actions().length, 0)
  }
})

test('the first confirmed message may bind the root route once, and clarification keeps its original source', () => {
  const f = pageFixture()
  f.location.pathname = '/'
  f.replace([])
  const goal = f.confirm()
  f.location.pathname = '/a/chat/s/abcdef0123456789'
  f.replace([turn('2', code(requestJson))])
  f.settle()
  assert.equal(f.requests()[0].pagePath, '/a/chat/s/abcdef0123456789')
  f.confirm('clarification')
  f.replace([turn('2', code(requestJson)), turn('4', code(requestJson))])
  f.settle()
  assert.equal(f.requests()[1].sourceSubmissionId, goal)
})

test('malformed, mixed and multiple computer envelopes cannot fall through to legacy tools', () => {
  const cases = [
    ['{"type":"computer","command":"must-not-run",}', 'invalid-json'],
    [requestJson + '\n' + JSON.stringify({ command: 'must-not-run', description: 'x' }), 'ambiguous-request'],
    [requestJson + '\n' + requestJson, 'ambiguous-request'],
    [JSON.stringify({ type: 'computer', version: 1, action: 'observe', command: 'must-not-run', questions: ['x'], files: [] }), null]
  ]
  for (const [raw, issue] of cases) {
    const f = pageFixture()
    f.confirm()
    f.replace([turn('2', code(raw))])
    f.settle()
    assert.equal(f.requests().length, 1)
    assert.equal(f.requests()[0].rawJson, raw)
    assert.equal(f.requests()[0].computerIssue, issue)
    assert.equal(f.actions().length, 0)
    assert.equal(f.events.some(event => event.event === 'parse-failed'), false, 'never starts legacy command recovery')
  }
})

test('duplicate fields and escaped discriminators remain unchanged for strict protocol validation', () => {
  for (const raw of ['{"type":"computer","action":"observe","action":"click"}',
    String.raw`{"ty\u0070e":"comp\u0075ter","action":"observe"}`]) {
    const f = pageFixture()
    f.confirm()
    f.replace([turn('2', code(raw))])
    f.settle()
    assert.equal(f.requests()[0].rawJson, raw)
    assert.equal(f.actions().length, 0)
  }
})

test('the page runs the shared strict validator and reports its diagnostic without altering raw bytes', () => {
  const currentToken = 'cu_' + 'a'.repeat(32)
  const definition = { action: 'observe', description: 'Synthetic', parameters: [], example: {} }
  const base = { type: 'computer', version: 1, action: 'observe', step_token: currentToken, description: '观察当前桌面' }
  const cases = [
    [JSON.stringify(base), null],
    [JSON.stringify({ ...base, version: 2 }), 'unsupported_version'],
    [JSON.stringify({ ...base, step_token: 'cu_' + 'b'.repeat(32) }), 'stale_step_token'],
    [JSON.stringify(base).replace(/}$/, ',"action":"observe"}'), 'duplicate_field'],
    [JSON.stringify({ ...base, x: 1 }), 'invalid_parameters']
  ]
  for (const [raw, expected] of cases) {
    const f = pageFixture()
    f.controller.configure({ computerProtocol: { definitions: [definition], stepToken: currentToken } })
    f.confirm(); f.replace([turn('2', code(raw))]); f.settle()
    assert.equal(f.requests()[0].computerProtocolCode, expected)
    assert.equal(f.requests()[0].rawJson, raw)
    assert.equal(f.actions().length, 0)
  }
})

test('a cut-off answer is never accepted after the existing continue retry limit', () => {
  const f = pageFixture()
  f.confirm()
  // Exhaustion lets legacy prose settle, but the persistent Continue control is still
  // evidence that computer JSON is unfinished.
  const button = element('div', { role: 'button' }, '继续生成')
  f.replace([turn('2', [code(requestJson), button])])
  for (let index = 0; index < 7; index++) { f.scan(); f.advance(5000); f.tick(5000); f.tick(250) }
  assert.equal(f.requests().length, 0)
})

test('a disabled computer tool still claims its envelopes, while legacy command handling stays available', () => {
  const f = pageFixture()
  f.confirm()
  f.controller.configure({ computerUseEnabled: false })
  f.replace([turn('2', code('{"type":"computer","command":"must-not-run"}'))])
  f.settle()
  assert.equal(f.requests().length, 0)
  assert.equal(f.actions().length, 0)
  f.replace([turn('4', code('{"command":"echo synthetic","description":"legacy","timeout_seconds":3}'))])
  f.controller.checkNow()
  assert.equal(f.actions()[0].event, 'command')
  assert.equal(f.actions()[0].command, 'echo synthetic')
})

function actualClass(path, className, names, globals = {}) {
  const ast = ts.createSourceFile(path, readFileSync(new URL(path, import.meta.url), 'utf8'), ts.ScriptTarget.ES2022, true)
  const declaration = ast.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === className)
  const methods = names.map(name => {
    const node = declaration.members.find(member => member.name?.getText(ast) === name)
    assert.ok(node, name)
    return node.getText(ast)
  }).join('\n')
  return new Script(compile(`class Actual { ${methods} }; Actual`)).runInNewContext({ structuredClone, URL, ...globals })
}
const Runtime = actualClass('../src/main/session-runtime.ts', 'SessionRuntime', ['receiveComputerUseRequest', 'syncAutonomousTask', 'advanceComputerUse', 'completeComputerTaskFromModel'], {
  computerUseProtocol: protocol.computerUseProtocol,
  supportsComputerUsePlatform: load('../src/shared/computer-use.ts', {
    './computer-progress': progressVmModules['../shared/computer-progress'], './computer-use-protocol': protocol
  }).supportsComputerUsePlatform,
  taskPresentationLease: load('../src/shared/task-presentation.ts').taskPresentationLease
})
const Embed = actualClass('../src/main/embed.ts', 'ChatGptEmbed', ['handlePageReport', 'allowedPagePath', 'confirmInjection', 'taskActionSource', 'invalidateComputerDocument', 'getComputerUsePageEpoch',
  'endTask', 'completeTask', 'resetTaskPrompt', 'clearPendingConversationReports', 'conversationIdAtPath', 'conversationIdAtUrl'], {
  randomUUID,
  setTimeout, clearTimeout,
  normalizeGroupTurnToken, INTERCEPTOR_LOG_TAG: '[cmd-terminal] ', console: { info() {}, warn() {} }, writeReplyDiagnostic() {}, writePromptDiagnostic() {},
  conversationIdOf: (platform, url) => platform.conversationIdFromPath(new URL(url).pathname)
})
function mainFixture(conversationId = '0123456789abcdef') {
  const records = new Map(), writes = [], receipts = []
  const store = {
    autonomousTaskGeneration: () => Math.max(0, ...[...records.values()].map(task => task.generation)),
    autonomousTaskBySubmission: (_session, _platform, id) => [...records.values()].find(task => task.sourceSubmissionId === id) ?? null,
    latestAutonomousTask: (_session, _platform, id) => [...records.values()].filter(task => task.conversationId === id).sort((a, b) => b.generation - a.generation)[0] ?? null,
    saveAutonomousTasks(tasks) {
      for (const task of tasks) {
        const parsed = parseAutonomousTask(JSON.stringify(task))
        assert.ok(parsed)
        writes.push(parsed)
        records.set(task.id, parsed)
      }
    }
  }
  let progression
  const coordinator = new TaskCoordinator('session-A', store, () => progression?.reconcile())
  const capability = { scopeSupported: true, computerUseEnabled: true, available: false, desktopControlEnabled: false,
    actionDefinitions: [], actions: [], message: '桌面执行器尚未接入。', context: { sessionId: 'session-A', platformId: 'deepseek' } }
  const submit = (id = 'user:page:1') => coordinator.submit({
    platformId: 'deepseek', conversationId, submission: { id, kind: 'goal' }, text: '处理报表。', attachments: [], capability,
    machine: { id: 'machine-A', label: '本机', platform: 'win32', arch: 'x64', connection: 'local', workingDirectory: 'C:\\reports' }
  })
  const goal = submit()
  const entry = { platform: platforms.DEEPSEEK_PLATFORM, conversationId, embed: { getState: () => ({ conversationId: '0123456789abcdef' }),
    conversationIdAtPath: platforms.DEEPSEEK_PLATFORM.conversationIdFromPath, getComputerUsePageEpoch: () => 'document-a' } }
  const runtime = Object.assign(new Runtime(), { id: 'session-A', active: true, disposed: false, activePlatformId: 'deepseek',
    options: {}, runner: { refreshTerminal() {} },
    embeds: new Map([['deepseek', entry]]), taskCoordinator: coordinator, backgroundTaskResults: { isSending: false }, getComputerUseCapability: () => capability,
    invokeComputerUseTool() { assert.fail('raw wire JSON must not invoke a desktop action') } })
  progression = new TaskProgression({ coordinator, isCurrent: lease => runtime.active && coordinator.owns(lease), canRun: () => true,
    invoke: async () => assert.fail('an unavailable backend must never receive a desktop call'),
    send: async () => 'busy', schedule: () => () => {}, onError: lease => coordinator.fail(lease.platformId, lease.conversationId) })
  runtime.taskProgression = progression
  let url = 'https://chat.deepseek.com/a/chat/s/0123456789abcdef'
  const embed = Object.assign(new Embed(), { platform: platforms.DEEPSEEK_PLATFORM, computerUseRecognitionEnabled: true,
    taskPromptGeneration: 3, computerPageEpoch: 'document-a', liveContents: () => ({ getURL: () => url, isDestroyed: () => false,
      executeJavaScript: async () => false }), interceptor: { pendingQuestion: null },
    getInterceptorStatus: () => ({}), handlers: {
      onComputerRequest(request) { receipts.push(request); return runtime.receiveComputerUseRequest('deepseek', request) }, onInterceptor() {}
    } })
  const event = { event: 'computer-request', messageId: 'computer:page:1', sourceSubmissionId: 'user:page:1',
    taskPromptGeneration: 3, computerPageEpoch: 'document-a', pagePath: '/a/chat/s/0123456789abcdef', rawJson: requestJson, computerOutcome: 'candidate', computerIssue: null, live: true }
  return { runtime, embed, coordinator, records, writes, receipts, event, goal, entry, submit,
    report(patch = {}) { embed.handlePageReport('[cmd-terminal] ' + JSON.stringify({ ...event, ...patch })) },
    setURL(value) { url = value }
  }
}

test('a settled model completion reaches main with the current generation and finishes without complete_task', () => {
  for (const text of ['【任务完成】\n演示文稿尚未保存，内容已列在回复中。', '任务完成。', '**【任务完成】**']) {
    const page = pageFixture(), main = mainFixture(), submission = page.confirm()
    main.submit(submission)
    let cancelled = 0
    Object.assign(main.runtime, {
      options: {}, deferredCommands: new Map(), backgroundTasks: { cancelNotifications() {} },
      backgroundTaskResults: { isSending: false, cancel() { cancelled++ } }
    })
    main.embed.installInterceptor = async () => page.controller.configure({
      taskPromptGeneration: main.embed.taskPromptGeneration, taskPromptInjected: false
    })
    main.embed.interceptor.taskStartedAt = 100000
    main.embed.interceptor.taskFinishedAt = null
    main.embed.handlers.onTaskCompleted = (id, source) => main.runtime.completeComputerTaskFromModel('deepseek', id, source)
    page.replace([turn('2', text)]); page.settle()
    const event = page.events.find(e => e.event === 'task-finished')
    assert.ok(event)
    assert.equal(event.completed, true)
    assert.equal(event.sourceSubmissionId, submission)
    assert.equal(event.taskPromptGeneration, 3, 'the ending event belongs to the current generation')
    assert.equal(page.controller.status().taskPromptGeneration, 3, 'the page waits for main to publish the new generation')
    main.embed.handlePageReport('[cmd-terminal] ' + JSON.stringify(event))
    const done = main.records.get(main.writes.at(-1).id)
    assert.equal(done.status, 'completed')
    assert.equal(done.modelCompletion.messageId, event.messageId)
    assert.equal(main.coordinator.current('deepseek'), null)
    assert.equal(main.embed.taskPromptGeneration, 4)
    assert.equal(page.controller.status().taskPromptGeneration, 4)
    assert.equal(cancelled, 1)
    main.embed.handlePageReport('[cmd-terminal] ' + JSON.stringify(event))
    assert.equal(cancelled, 1, 'duplicate ending events do not finish or notify twice')

    main.submit('user:new-goal:1')
    main.runtime.taskEnded = false
    main.embed.interceptor.taskFinishedAt = null
    // A delayed old completion cannot close the fresh task, even with the current page generation.
    main.embed.handlePageReport('[cmd-terminal] ' + JSON.stringify({ ...event, taskPromptGeneration: 4 }))
    assert.equal(main.coordinator.current('deepseek').status, 'recorded')
    assert.equal(main.embed.interceptor.taskFinishedAt, null)
    main.coordinator.dispose()
  }
})

test('refused completion keeps page/main generations aligned for the next confirmed human send in either configure order', () => {
  for (const rejection of ['missing-source', 'coordinator-rejected']) for (const configureFirst of [true, false]) {
    const page = pageFixture(), main = mainFixture(), submission = page.confirm()
    main.submit(submission)
    const original = main.coordinator.current('deepseek')
    let pendingConfig, completedCalls = 0, started = 0
    main.embed.userSubmissions = new Set()
    main.embed.interceptor.taskStartedAt = 100000
    main.embed.interceptor.taskFinishedAt = null
    main.embed.installInterceptor = async () => {
      const config = { taskPromptGeneration: main.embed.taskPromptGeneration, taskPromptInjected: false }
      if (configureFirst) page.controller.configure(config)
      else pendingConfig = config
    }
    main.embed.handlers.onTaskCompleted = () => { completedCalls++; return false }
    page.replace([turn('2', '【任务完成】\n可以使用安卓模拟器。')]); page.settle()
    const completion = page.events.find(e => e.event === 'task-finished')
    assert.equal(page.controller.status().taskPromptGeneration, 3)
    const event = { ...completion, ...(rejection === 'missing-source' ? { sourceSubmissionId: undefined } : {}) }
    main.embed.handlePageReport('[cmd-terminal] ' + JSON.stringify(event))
    assert.equal(main.embed.taskPromptGeneration, 4)
    assert.equal(main.coordinator.current('deepseek').id, original.id, 'synchronizing a prompt cannot complete the task')
    assert.equal(main.coordinator.current('deepseek').status, 'recorded')
    assert.equal(main.embed.interceptor.taskFinishedAt, null)
    assert.equal(completedCalls, rejection === 'missing-source' ? 0 : 1)

    main.embed.handlers.onUserStarted = (_text, _files, _edit, next) => {
      started++
      main.submit(next.id)
      return 'focus-turn-after-completion'
    }
    main.embed.deliverUserMessage = async () => {}
    if (pendingConfig) {
      assert.equal(page.controller.status().programmatic, true, 'new sends are held until main publishes the boundary')
      assert.equal(page.controller.status().taskPromptGeneration, 3)
    }
    if (pendingConfig) page.controller.configure(pendingConfig)
    assert.equal(page.controller.status().programmatic, false)
    const nextSubmission = page.confirm()
    page.controller.configure({ taskPromptGeneration: 4, taskPromptInjected: false })
    assert.notEqual(page.controller.status().awaitingReplySince, 0, 'a repeated same-generation configure preserves the next reply wait')
    const next = page.events.filter(e => e.event === 'user-message').at(-1)
    main.embed.handlePageReport('[cmd-terminal] ' + JSON.stringify(next))
    assert.equal(started, 1)
    assert.equal(main.coordinator.current('deepseek').sourceSubmissionId, nextSubmission)

    // Even a duplicate with a rewritten generation cannot reset the next task's boundary.
    main.embed.handlePageReport('[cmd-terminal] ' + JSON.stringify({ ...event, taskPromptGeneration: 4 }))
    assert.equal(main.embed.taskPromptGeneration, 4)
    assert.equal(main.coordinator.current('deepseek').sourceSubmissionId, nextSubmission)
    main.coordinator.dispose()
  }
})

test('discussion, negation and restored history do not declare completion', () => {
  for (const text of ['任务完成后再保存文件。', '任务尚未完成。', '还没有任务完成的证据。']) {
    const page = pageFixture()
    page.confirm(); page.helpers.state.taskActive = true; page.replace([turn('2', text)]); page.settle()
    assert.equal(page.events.some(e => e.event === 'task-finished' && e.completed === true), false)
    const event = page.events.find(e => e.event === 'task-finished')
    assert.ok(event)
    assert.equal(event.completed, false)
    assert.equal(event.taskPromptGeneration, 3, 'a missing marker retains its live owner for diagnostics')
    assert.equal(event.pagePath, '/a/chat/s/0123456789abcdef')
    assert.equal(page.controller.status().taskPromptGeneration, 3, 'settled prose does not advance the task')
    assert.equal(page.controller.status().taskActive, true)
  }
  const page = pageFixture([turn('2', '【任务完成】历史任务')])
  page.settle()
  assert.equal(page.events.some(e => e.event === 'task-finished' && e.completed === true), false)
})

test('ending a task preserves the next human goal and desktop request in either configure/stop order', async () => {
  for (const configureFirst of [true, false]) {
    const page = pageFixture(), main = mainFixture()
    page.confirm(); page.replace([turn('2', code(requestJson))]); page.scan()
    let pendingConfig
    main.embed.userSubmissions = new Set()
    main.embed.computerUseProtocolContext = { definitions: [], stepToken: null }
    main.embed.interceptor.taskStartedAt = Date.now()
    main.embed.interceptor.taskFinishedAt = null
    main.embed.installInterceptor = async () => {
      const config = { taskPromptGeneration: main.embed.taskPromptGeneration, taskPromptInjected: main.embed.taskPromptInjected }
      if (configureFirst) page.controller.configure(config)
      else pendingConfig = config
    }
    const pageWindow = { __cmdTerminalInterceptor: page.controller }
    main.embed.liveContents = () => ({
      getURL: () => 'https://chat.deepseek.com/a/chat/s/0123456789abcdef',
      executeJavaScript: async script => new Script(script).runInNewContext({ window: pageWindow })
    })
    main.coordinator.stop('deepseek')
    const stopped = await main.embed.endTask()
    assert.equal(stopped.stopRequestAcknowledged, true)
    assert.equal(main.embed.taskPromptGeneration, 4)
    assert.equal(page.controller.status().taskPromptGeneration, 4)
    page.tick(250)
    assert.equal(page.requests().length, 0, 'the stopped task cannot emit a late desktop request')

    const submissionId = page.confirm()
    if (pendingConfig) page.controller.configure(pendingConfig)
    assert.notEqual(page.controller.status().awaitingReplySince, 0, 'a delayed same-generation config cannot discard the new send')
    main.embed.handlers.onUserStarted = (_text, _files, _edit, submission) => {
      main.submit(submission.id)
      return 'turn-after-stop'
    }
    main.embed.deliverUserMessage = async () => {}
    const send = page.events.filter(event => event.event === 'user-message').at(-1)
    main.embed.handlePageReport('[cmd-terminal] ' + JSON.stringify(send))
    assert.equal(main.coordinator.current('deepseek').sourceSubmissionId, submissionId)
    assert.equal(main.coordinator.current('deepseek').status, 'recorded')
    page.replace([turn('2', code(requestJson)), turn('4', code(requestJson))]); page.settle()
    assert.equal(page.requests().length, 1)
    const request = page.requests()[0]
    assert.equal(request.taskPromptGeneration, main.embed.taskPromptGeneration)
    main.embed.handlePageReport('[cmd-terminal] ' + JSON.stringify(request))
    assert.equal(main.receipts.length, 1, 'the current request reaches the main-process desktop bridge')
    assert.equal(main.coordinator.current('deepseek').progress.stepCount, 1)
    assert.equal(main.coordinator.current('deepseek').progress.currentStep.execution, 'not_executed', 'the offline fixture has no desktop backend')
    main.coordinator.dispose()
  }
})

test('an older stop boundary cannot clear a newer confirmed reply', () => {
  const page = pageFixture()
  page.controller.configure({ taskPromptGeneration: 5 })
  page.confirm(); page.replace([turn('2', code(requestJson))]); page.scan()
  for (const generation of [4, -1, 4.5, '5']) assert.equal(page.controller.endTask(generation), false)
  assert.equal(page.controller.status().taskPromptGeneration, 5)
  assert.notEqual(page.controller.status().awaitingReplySince, 0)
  page.tick(250)
  assert.equal(page.requests().length, 1)
  assert.equal(page.requests()[0].taskPromptGeneration, 5)
})

test('the actual bridge preserves recognition and returns a protocol result without running an unavailable desktop', () => {
  const f = mainFixture()
  f.report()
  const current = f.coordinator.current('deepseek')
  assert.equal(current.id, f.goal.id)
  assert.equal(current.generation, f.goal.generation)
  assert.equal(current.progress.computerRequest.rawJson, requestJson)
  assert.equal(current.progress.phase, 'waiting-delivery')
  assert.equal(current.progress.stepCount, 1)
  assert.equal(current.progress.currentStep.execution, 'not_executed')
  const count = f.writes.length
  f.report()
  assert.equal(f.writes.length, count, 'duplicate events cannot record another step')
})

test('a normalized native observe request reaches the owned bridge and stale generations remain rejected', () => {
  const page = pageFixture(), main = mainFixture()
  const submissionId = page.confirm()
  main.submit(submissionId)
  const token = main.coordinator.computerStepToken('deepseek')
  const capability = main.runtime.getComputerUseCapability()
  main.runtime.getComputerUseCapability = () => ({ ...capability, actionDefinitions: [OBSERVE_DEFINITION], actions: ['observe'] })
  page.controller.configure({ computerProtocol: { definitions: [OBSERVE_DEFINITION], stepToken: token } })
  const parameters = dsmlParameters.map(field => field[0] === 'step_token' ? ['step_token', 'true', token] : field)
  page.replace([turn('2', dsmlBody(dsmlComputer(parameters)))]); page.settle()
  const event = page.requests()[0]
  assert.equal(event.computerProtocolCode, null)
  main.report({ ...event, taskPromptGeneration: 2 })
  assert.equal(main.receipts.length, 0)
  main.report(event)
  assert.equal(main.receipts.length, 1)
  const task = main.coordinator.current('deepseek')
  assert.equal(task.sourceSubmissionId, submissionId)
  assert.equal(task.progress.currentStep.action, 'observe')
  assert.equal(task.progress.currentStep.execution, 'not_executed', 'the offline bridge has no desktop backend')
  assert.equal(task.progress.stepCount, 1)
})

test('a full document change rejects late events from the previous document on the same route', () => {
  const f = mainFixture(); let interrupted = 0
  f.embed.handlers.onComputerDocumentChanged = () => { interrupted++; f.coordinator.stop('deepseek', 'interrupted') }
  f.embed.invalidateComputerDocument(); assert.notEqual(f.embed.getComputerUsePageEpoch(), 'document-a')
  f.report(); assert.equal(f.receipts.length, 0); assert.equal(interrupted, 1)
  assert.equal(f.coordinator.current('deepseek'), null)
})

test('the first AI Studio desktop reply can precede the temporary chat identity poll', async () => {
  for (const navigate of [false, true]) {
    const f = mainFixture()
    const path = '/prompts/new_chat'
    f.setURL('https://aistudio.google.com' + path)
    f.embed.platform = platforms.AISTUDIO_PLATFORM
    const accepted = []
    f.embed.handlers.onComputerRequest = request => { accepted.push(request); return true }
    let resolveSample
    f.embed.sampleEphemeralChat = () => new Promise(resolve => { resolveSample = resolve })
    f.report({ pagePath: path })
    assert.equal(accepted.length, 0)
    if (navigate) f.embed.computerPageEpoch = 'document-b'
    f.embed.ephemeralConversationId = '01234567-89ab-cdef-0123-456789abcdef'
    resolveSample()
    await Promise.resolve()
    assert.equal(accepted.length, navigate ? 0 : 1)
  }
})

test('AI Studio waits for the temporary chat identity before routing a first terminal command', async () => {
  for (const boundary of ['current', 'new-generation', 'different-page']) {
    const f = mainFixture()
    const path = '/prompts/new_chat'
    f.embed.platform = platforms.AISTUDIO_PLATFORM
    f.setURL('https://aistudio.google.com' + path)
    const accepted = []
    f.embed.handlers.onCommand = command => accepted.push(command)
    let resolveSample
    f.embed.sampleEphemeralChat = () => new Promise(resolve => { resolveSample = resolve })
    f.report({ event: 'command', messageId: 'reply-1', pagePath: path, command: 'Get-Location' })
    assert.equal(accepted.length, 0)
    if (boundary === 'new-generation') f.embed.taskPromptGeneration = 4
    if (boundary === 'different-page') f.setURL('https://aistudio.google.com/prompts/' + 'a'.repeat(33))
    f.embed.ephemeralConversationId = '01234567-89ab-cdef-0123-456789abcdef'
    resolveSample()
    await Promise.resolve()
    assert.equal(accepted.length, boundary === 'current' ? 1 : 0)
    if (boundary === 'current') assert.equal(accepted[0].taskSource.sourceSubmissionId, f.event.sourceSubmissionId)
  }
})

test('the bridge rejects stale generations, routes, origins, history events and oversized data', () => {
  const f = mainFixture()
  for (const patch of [{ live: false }, { taskPromptGeneration: 2 }, { computerPageEpoch: 'older-document' }, { computerPageEpoch: undefined }, { pagePath: '/a/chat/s/chat-B' },
    { rawJson: 'x'.repeat(64_001) }, { computerOutcome: 'unknown' }, { computerIssue: 'unrecognized' }]) f.report(patch)
  f.setURL('https://other.example/a/chat/s/0123456789abcdef')
  f.report()
  assert.equal(f.receipts.length, 0)
  assert.equal(f.writes.length, 1)
})

test('task ownership rejects a superseded source, stopped goal or unsupported environment', () => {
  const f = mainFixture()
  f.submit('user:page:2')
  f.report()
  assert.equal(f.coordinator.current('deepseek').progress.computerRequest, undefined)
  f.coordinator.stop('deepseek')
  f.report({ sourceSubmissionId: 'user:page:2' })
  assert.equal(f.records.get(f.goal.id).status, 'superseded')
  assert.equal([...f.records.values()].some(task => task.progress.computerRequest), false)
  const g = mainFixture()
  g.runtime.getComputerUseCapability = () => ({ scopeSupported: false, computerUseEnabled: true })
  g.report()
  assert.equal(g.coordinator.current('deepseek').progress.computerRequest, undefined)
})

test('a valid first desktop request in a hidden conversation is retained without admitting execution', () => {
  const f = mainFixture()
  f.runtime.active = false
  f.report()
  assert.equal(f.coordinator.current('deepseek').status, 'recorded')
  assert.equal(f.coordinator.current('deepseek').progress.computerRequest, undefined)
  assert.equal(f.runtime.pendingTaskComputer.sourceMessageId, f.event.messageId)
  assert.equal(f.runtime.pendingTaskComputer.taskId, f.goal.id)
})

test('a first SPA reply binds the existing goal once, without restoring a different conversation', () => {
  const f = mainFixture(null)
  f.report()
  const task = f.coordinator.current('deepseek')
  assert.equal(task.id, f.goal.id)
  assert.equal(task.generation, f.goal.generation)
  assert.equal(task.conversationId, '0123456789abcdef')
  assert.equal(task.progress.computerRequest.messageId, f.event.messageId)
})

test('restoring a recognition receipt retains history but never authorizes automatic execution', () => {
  const f = mainFixture()
  f.report()
  f.coordinator.stop('deepseek', 'interrupted')
  const saved = parseAutonomousTask(JSON.stringify(f.records.get(f.goal.id)))
  assert.equal(saved.status, 'interrupted')
  assert.equal(saved.progress.computerRequest.rawJson, requestJson)
  assert.equal(saved.progress.stepCount, 1)
  f.report()
  assert.equal(f.coordinator.current('deepseek'), null)
})
