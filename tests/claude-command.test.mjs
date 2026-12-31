// User-run offline regression tests: the actual injected script runs in a VM with
// synthetic DOM nodes and timers. No Electron, browser session, network or shell.
// Run from the repository root: node --test tests/claude-command.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const interceptorSource = readFileSync(new URL('../src/main/injected/send-interceptor.js', import.meta.url), 'utf8')
const platformSource = readFileSync(new URL('../src/shared/platforms.ts', import.meta.url), 'utf8')
const platformExports = {}
new Script(ts.transpileModule(platformSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText).runInNewContext({
  exports: platformExports,
  require(name) {
    assert.equal(name, './types')
    // Conversation URL validation is outside these page-adapter tests.
    return { isConversationId() { throw new Error('Unexpected conversation validation') } }
  }
})
const { CHATGPT_PAGE, CLAUDE_PAGE, DEEPSEEK_PAGE } = platformExports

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

  get className() { return this.attributes.class || '' }
  get children() { return this.childNodes.filter(child => child.nodeType === 1) }
  get textContent() { return this.childNodes.map((child) => child.nodeType === 3 ? child.nodeValue : child.textContent).join('') }
  get innerText() { return this.textContent }
  getAttribute(name) { return this.attributes[name] ?? null }
  getClientRects() {
    for (let node = this; node; node = node.parentElement) if (!node.rendered) return []
    return [{}]
  }
  compareDocumentPosition(other) { return this.position < other.position ? 4 : this.position > other.position ? 2 : 0 }

  matches(selector) {
    if (selector.includes(',')) return selector.split(',').some((part) => this.matches(part.trim()))
    if (/^[a-z]+$/i.test(selector)) return this.tagName.toLowerCase() === selector.toLowerCase()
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
  click() { this.clicks += 1 }
}

const element = (tag, attributes, content) => new ElementFixture(tag, attributes, content)
const commandJson = (command = 'uname -a') => JSON.stringify({ command, description: '查看系统信息', timeout_seconds: 30 })
const codeReply = (command = 'uname -a') => element('div', { 'data-testid': 'assistant-message', class: 'group/message-row' }, [
  element('span', { class: 'sr-only' }, 'Claude responded: '),
  element('pre', {}, [element('code', {}, commandJson(command))])
])
const chatgptAnswer = (command) => element('div', { 'data-markdown-text-style': 'assistant-message' }, [
  element('pre', {}, [element('code', {}, commandJson(command))])
])
const chatgptReply = (id, command) => element('div', { 'data-chatgpt-selection-message-id': id }, [chatgptAnswer(command)])

function fixture(nodes, page = CLAUDE_PAGE) {
  const events = []
  const timers = new Map()
  let timerSerial = 0
  let notifyMutation
  let observationOptions
  const body = element('body', {}, nodes)
  const window = {}
  const location = { pathname: '/chat/offline-fixture' }
  const refreshPositions = () => {
    ;[body, ...body.descendants()].forEach((node, index) => { node.position = index })
  }
  const document = {
    body,
    activeElement: null,
    addEventListener() {},
    querySelectorAll(selector) { refreshPositions(); return body.querySelectorAll(selector) },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null }
  }
  const instrumented = interceptorSource.replace('window[STATE_KEY] = {',
    'window.__readComputer = { readComputerText, computerBaselineOf, computerTurnIsNew, extractComputerRequest, readMailNotificationText, hasUnrenderedProtocolCodeBlock, report };\nwindow[STATE_KEY] = {')
  new Script(instrumented).runInNewContext({
    window, document,
    location,
    Element: ElementFixture,
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_POSITION_FOLLOWING: 4, DOCUMENT_POSITION_PRECEDING: 2 },
    MutationObserver: class {
      constructor(callback) { notifyMutation = callback }
      observe(_target, options) { observationOptions = options }
    },
    getComputedStyle: () => ({ visibility: 'visible' }),
    setTimeout(callback, delay) { const id = ++timerSerial; timers.set(id, { callback, delay }); return id },
    clearTimeout(id) { timers.delete(id) },
    console: { log(line) { events.push(JSON.parse(line.slice('[cmd-terminal] '.length))) } }
  })
  const controller = window.__cmdTerminalInterceptor
  controller.configure({ enabled: true, page })
  return {
    controller, events, computer: window.__readComputer,
    navigate(path) { location.pathname = path },
    observation: () => observationOptions,
    commands: () => events.filter((event) => event.event === 'command'),
    replaceNodes(next) {
      body.childNodes = next
      for (const node of next) node.parentElement = body
    },
    mutate() { notifyMutation() },
    tick(delay) {
      for (const [id, timer] of [...timers]) {
        if (timer.delay !== delay) continue
        timers.delete(id)
        timer.callback()
      }
    },
    scan() {
      notifyMutation()
      // Run just the reply-settle timers; never use wall-clock waits or send handlers.
      for (const [id, timer] of [...timers]) {
        if (timer.delay !== 800) continue
        timers.delete(id)
        timer.callback()
      }
    }
  }
}

test('Claude separates preceding narration from the final desktop request and rejects multiple requests', () => {
  const request = actions => JSON.stringify({ type: 'computer', version: 1, action: actions })
  const code = raw => element('pre', {}, [element('code', {}, raw)])
  const section = content => element('div', { 'data-perf-reply-text': '' }, content)
  const reply = content => element('div', { 'data-testid': 'assistant-message' }, content)
  const raw = request('list_windows')
  const f = fixture([])
  const input = f.computer.readComputerText(reply([section('查看桌面窗口'), section([code(raw)])]))
  assert.equal(input, raw)
  const multiple = f.computer.readComputerText(reply([section([code(raw)]), section([code(request('capture_screen'))])]))
  assert.equal(f.computer.extractComputerRequest(multiple).issue, 'ambiguous-request')
  const noSection = reply([element('span', { class: 'sr-only' }, 'Claude responded:'), code(raw)])
  assert.equal(f.computer.readComputerText(noSection), raw)
  const hidden = section([code(raw)])
  hidden.rendered = false
  assert.equal(f.computer.readComputerText(reply([hidden])), '')
})

test('Claude desktop requests require the newest assistant row after a user row created by this send', () => {
  const row = (position, node) => element('div', { 'data-testid': 'transcript-row', 'data-rs-index': String(position) }, [node])
  const oldUser = row(7, element('div', { 'data-testid': 'user-message' }, '先前问题'))
  const previous = row(8, codeReply())
  const f = fixture([oldUser, previous], { ...CLAUDE_PAGE, computerUseRequests: true })
  const wait = { baseline: f.computer.computerBaselineOf() }
  const reply = codeReply(), next = row(10, reply)
  f.replaceNodes([previous, next])
  assert.equal(f.computer.computerTurnIsNew(reply, wait), false, 'a recycled position alone is insufficient')
  const newUser = row(9, element('div', { 'data-testid': 'user-message' }, '新问题'))
  f.replaceNodes([previous, newUser, next])
  assert.equal(f.computer.computerTurnIsNew(reply, wait), true)
  f.replaceNodes([previous, newUser, next, row(11, codeReply())])
  assert.equal(f.computer.computerTurnIsNew(reply, wait), false)
})

test('Claude code-only JSON is detected without its usual answer font class', () => {
  const command = "printf '%s\\n' 'hello'; uname -a"
  const app = fixture([codeReply(command)])
  app.controller.checkNow()
  assert.equal(app.commands().length, 1)
  assert.equal(app.commands()[0].command, command)
  assert.equal(app.commands()[0].description, '查看系统信息')
  assert.equal(app.commands()[0].timeoutSeconds, 30)
  assert.equal(app.commands()[0].live, true)
  app.scan()
  assert.equal(app.commands().length, 1, 'repeated DOM scans must not report the command again')
})

test('Claude reports a command in the final answer section after the turn stops streaming', () => {
  const command = String.raw`rg -n -F -- '搜索知识库' 'C:\codes\example'`
  const payload = commandJson(command)
  const reply = element('div', { 'data-testid': 'assistant-message', 'data-is-streaming': 'true' }, [
    element('div', { 'data-perf-reply-text': '' }, '我先在项目里找到这个搜索页。'),
    element('div', { 'data-cds-row-panel': '' }, 'No matches found'),
    element('div', { 'data-perf-reply-text': '' }, [element('pre', {}, [element('code', {}, payload)])])
  ])
  const app = fixture([reply])
  app.controller.checkNow()
  assert.equal(app.commands().length, 0)
  assert.ok(app.events.some(event => event.reason === 'still-generating'))

  reply.attributes['data-is-streaming'] = 'false'
  app.scan()
  assert.equal(app.commands().length, 1)
  assert.equal(app.commands()[0].command, command)
  assert.equal(app.commands()[0].commandSource, 'code')
  assert.equal(app.commands()[0].live, true)
  app.scan()
  assert.equal(app.commands().length, 1)
})

test('Claude excludes hidden, reasoning and quoted sections from trailing command detection', () => {
  const code = command => element('pre', {}, [element('code', {}, commandJson(command))])
  const section = (...children) => element('div', { 'data-perf-reply-text': '' }, children)
  const excludedSections = () => [
    element('div', { hidden: '' }, [section(code('hidden-command'))]),
    element('div', { 'data-cds-row-panel': '' }, [section(code('reasoning-command'))]),
    element('blockquote', {}, [section(code('quoted-command'))])
  ]
  const reply = (...children) => element('div', { 'data-testid': 'assistant-message' }, [
    section('这是一段普通答复。'), ...children, ...excludedSections()
  ])

  const app = fixture([reply()])
  app.controller.checkNow()
  assert.equal(app.commands().length, 0)

  const withCommand = fixture([reply(section(code('Get-Location'), element('blockquote', {}, [code('nested-quote')])))])
  withCommand.controller.checkNow()
  assert.deepEqual(withCommand.commands().map(event => event.command), ['Get-Location'])
})

test('Claude reports an invalid trailing command without running the earlier command', () => {
  const section = payload => element('div', { 'data-perf-reply-text': '' }, [
    element('pre', {}, [element('code', {}, payload)])
  ])
  const app = fixture([element('div', { 'data-testid': 'assistant-message' }, [
    section(commandJson('old-command')),
    section('{"command":"Get-Location","background":"true"}')
  ])])
  app.controller.checkNow()
  app.tick(1000)
  assert.equal(app.commands().length, 0)
  const failure = app.events.find(event => event.event === 'parse-failed')
  assert.equal(failure?.parseErrorCode, 'invalid-background')
  assert.equal(failure?.live, true)
})

test('background commands retain their execution mode through the actual page parser', () => {
  const payload = JSON.stringify({ command: 'gh auth login --hostname github.com --web', description: '登录', background: true, timeout_seconds: 30 })
  const reply = element('div', { 'data-testid': 'assistant-message', class: 'group/message-row' }, [element('pre', {}, [element('code', {}, payload)])])
  const app = fixture([reply])
  app.controller.checkNow()
  assert.equal(app.commands().length, 1)
  assert.equal(app.commands()[0].background, true)
})

test('invalid background flags never fall through to a foreground command', () => {
  for (const background of ['true', 1, null]) {
    const payload = JSON.stringify({ command: 'gh auth login --web', description: '登录', background })
    const reply = element('div', { 'data-testid': 'assistant-message' }, [element('pre', {}, [element('code', {}, payload)])])
    const app = fixture([reply])
    app.controller.checkNow()
    assert.equal(app.commands().length, 0)
  }
})

const slash = String.fromCharCode(92)
const rawPathReply = (command, background = true) => JSON.stringify({ command, description: '登录', background, timeout_seconds: 30 })
  .split(slash + slash).join(slash)
const protocolReply = payload => element('div', { 'data-testid': 'assistant-message' }, payload)

test('the screenshot Windows login request recovers its entire path and stays in background mode exactly once', () => {
  const path = ['C:', 'Users', '24196', 'AppData', 'Local', 'Programs', 'GitHub CLI', 'bin', 'gh.exe'].join(slash)
  const command = "& '" + path + "' auth login --hostname github.com --web --skip-ssh-key"
  const app = fixture([protocolReply(rawPathReply(command))])
  app.controller.checkNow()
  assert.equal(app.commands().length, 1)
  assert.equal(app.commands()[0].command, command)
  assert.equal(app.commands()[0].background, true)
  assert.equal(app.commands()[0].parseRepair, 'windows-path')
  assert.equal(JSON.parse(app.commands()[0].rawJson).command, command)
  app.scan()
  assert.equal(app.commands().length, 1)
})

test('path recovery preserves bin, temp, new and UNC separators without decoding them as controls', () => {
  for (const path of [
    ['C:', 'Users', 'runner', 'bin', 'temp', 'new', 'gh.exe'].join(slash),
    slash + slash + ['server', 'share', 'bin', 'temp', 'new', 'gh.exe'].join(slash)
  ]) {
    const command = "& '" + path + "' auth login --web"
    const app = fixture([protocolReply(rawPathReply(command))])
    app.controller.checkNow()
    assert.equal(app.commands()[0].command, command)
    assert.equal(app.commands()[0].background, true)
    assert.equal(app.commands()[0].command.includes(String.fromCharCode(9)), false)
    assert.equal(app.commands()[0].command.includes(String.fromCharCode(10)), false)
  }
})

test('strict JSON and multiline commands retain their original contents', () => {
  const command = "& '" + ['C:', 'Users', 'temp', 'gh.exe'].join(slash) + "' --version\nWrite-Output ',}'"
  const app = fixture([protocolReply(JSON.stringify({ command, background: true }))])
  app.controller.checkNow()
  assert.equal(app.commands()[0].command, command)
  assert.equal(app.commands()[0].parseRepair, undefined)
})

test('foreground requests share the same literal-path preservation and reject decoded path controls', () => {
  const path = ['C:', 'Users', 'runner', 'bin', 'temp', 'new', 'tool.exe'].join(slash)
  const command = "& '" + path + "' --version"
  const app = fixture([protocolReply(rawPathReply(command, false))])
  app.controller.checkNow()
  assert.equal(app.commands()[0].command, command)
  assert.equal(app.commands()[0].background, false)
  const controls = fixture([protocolReply(rawPathReply("& 'C:" + slash + 'temp' + slash + "new.exe'", false))])
  controls.controller.checkNow()
  assert.equal(controls.commands().length, 0)
})

test('code text takes priority over Markdown display text without including reasoning', () => {
  const command = "& '" + ['C:', 'Users', 'runner', 'gh.exe'].join(slash) + "' auth login --web"
  const payload = JSON.stringify({ command, background: true })
  const pre = element('pre', {}, [element('code', {}, payload)])
  const reply = element('div', { 'data-testid': 'assistant-message' }, [pre])
  const displayed = rawPathReply(command)
  Object.defineProperty(pre, 'innerText', { get: () => displayed })
  Object.defineProperty(reply, 'innerText', { get: () => displayed })
  const app = fixture([reply])
  app.controller.checkNow()
  assert.equal(app.commands()[0].command, command)
  assert.equal(app.commands()[0].commandSource, 'code')
  assert.equal(app.commands()[0].parseRepair, undefined)
})

test('duplicate flags, mixed path escaping and an invalid final request never run an older command', () => {
  const mixed = "& 'C:" + slash + "Users" + slash + slash + "runner" + slash + "gh.exe' auth login"
  for (const payload of [
    '{"command":"gh auth login","background":true,"background":false}',
    JSON.stringify({ command: mixed, background: true }).split(slash + slash + 'Users').join(slash + 'Users'),
    commandJson('old-command') + '\n{"command":"gh auth login","background":"true"}',
    commandJson('old-command') + '\n{"command":"gh auth login","background":true',
    '{"command":"Write-Host "oops"","back' + slash + 'u0067round":true}'
  ]) {
    const app = fixture([protocolReply(payload)])
    app.controller.checkNow()
    app.tick(1000)
    assert.equal(app.commands().length, 0)
    assert.equal(app.controller.status().awaitingReplySince, 0)
    assert.ok(app.events.some(event => event.event === 'parse-failed' && event.live))
  }
})

test('a malformed later prose request cannot be hidden by a valid earlier code block', () => {
  for (const tail of ['{"command":"gh auth login","background":"true"}', '{"background":true,"command"']) {
    const reply = element('div', { 'data-testid': 'assistant-message' }, [
      element('pre', {}, [element('code', {}, commandJson('old-command'))]), tail
    ])
    const app = fixture([reply])
    app.controller.checkNow()
    assert.equal(app.commands().length, 0)
  }
})

test('format recovery is bound to one unexecuted reply and automatically sends at most once per error chain', async () => {
  const app = fixture([protocolReply('{"command":"gh auth login","background":"true"}')])
  const sent = []
  app.controller.sendRaw = async (text, draft, options) => {
    assert.equal(draft, null)
    assert.equal(options.requireIdle, true)
    assert.equal(options.path, '/chat/offline-fixture')
    sent.push(text)
    return 'ok'
  }
  app.controller.checkNow()
  app.tick(1000)
  const failure = app.controller.status().failedCommand
  assert.equal(await app.controller.recoverCommand(failure.token, failure.generation, true), 'ok')
  assert.equal(await app.controller.recoverCommand(failure.token, failure.generation, true), 'stale')
  assert.equal(sent.length, 1)
  assert.match(sent[0], /未执行/)
  assert.match(sent[0], /保留原命令意图和 background/)
  app.replaceNodes([protocolReply('{"command":"gh auth login --web","background":1}')])
  app.controller.checkNow()
  app.tick(1000)
  const second = app.controller.status().failedCommand
  assert.equal(await app.controller.recoverCommand(second.token, second.generation, true), 'limit')
  assert.equal(sent.length, 1)
  assert.equal(await app.controller.recoverCommand(second.token, second.generation, true, true), 'ok')
  assert.equal(sent.length, 2, 'only an explicit manual retry can start another correction')
})

test('paused or draft-blocked recovery stays retryable while uncertain submission is never resubmitted', async () => {
  const app = fixture([protocolReply('{"command":"gh auth login","background":null}')])
  let calls = 0
  app.controller.sendRaw = async () => { calls++; return 'busy' }
  app.controller.checkNow()
  app.tick(1000)
  const failure = app.controller.status().failedCommand
  assert.equal(await app.controller.recoverCommand(failure.token, failure.generation, false), 'busy')
  assert.equal(calls, 0)
  assert.equal(await app.controller.recoverCommand(failure.token, failure.generation, true, true), 'busy')
  assert.equal(app.controller.status().failedCommand.status, 'blocked')
  app.controller.sendRaw = async () => { calls++; throw new Error('channel lost') }
  assert.equal(await app.controller.recoverCommand(failure.token, failure.generation, true, true), 'stuck')
  assert.equal(await app.controller.recoverCommand(failure.token, failure.generation, true, true), 'stale')
  assert.equal(calls, 2)
})

test('history, changed route, changed generation and stopped tasks cannot send format feedback', async () => {
  for (const change of ['history', 'route', 'generation', 'stop']) {
    const app = fixture([protocolReply('{"command":"gh auth login","background":"true"}')])
    let calls = 0
    app.controller.sendRaw = async () => { calls++; return 'ok' }
    if (change === 'history') { app.controller.armBaseline(); app.scan() }
    else app.controller.checkNow()
    app.tick(1000)
    const failure = app.controller.status().failedCommand
    if (change === 'route') app.navigate('/chat/another')
    if (change === 'stop') app.controller.endTask()
    const result = await app.controller.recoverCommand(failure?.token ?? 1,
      (failure?.generation ?? 0) + (change === 'generation' ? 1 : 0), true)
    assert.equal(result, 'stale')
    assert.equal(calls, 0)
  }
})

test('the preferred answer container still excludes surrounding command-shaped text', () => {
  const answer = element('div', { class: 'font-claude-response' }, commandJson('pwd'))
  const reply = element('div', { 'data-testid': 'assistant-message' }, [
    commandJson('unrelated-before'), answer, commandJson('unrelated-after')
  ])
  const app = fixture([reply])
  app.controller.checkNow()
  assert.equal(app.commands()[0].command, 'pwd')
})

test('an answer marker on the turn itself also works', () => {
  const reply = element('div', { 'data-testid': 'assistant-message', class: 'font-claude-response' }, commandJson('pwd'))
  const app = fixture([reply])
  app.controller.checkNow()
  assert.equal(app.commands()[0].command, 'pwd')
})

test('explicit assistant roles exclude user turns even with answer-like descendants', () => {
  const user = element('div', { 'data-testid': 'user-message' }, [
    element('div', { class: 'font-claude-response' }, commandJson('user-input'))
  ])
  // Broaden discovery deliberately to exercise the role check independently.
  const app = fixture([user], { ...CLAUDE_PAGE, assistantSelectors: CLAUDE_PAGE.messageSelectors })
  app.controller.checkNow()
  assert.equal(app.commands().length, 0)
  assert.ok(app.events.some((event) => event.reason === 'not-assistant-turn'))
})

test('a code-only reply waits for generation to stop before being reported', () => {
  const reply = codeReply()
  const stop = element('button', { 'aria-label': 'Stop response' })
  const app = fixture([reply, stop])
  app.controller.checkNow()
  assert.equal(app.commands().length, 0)
  assert.ok(app.events.some((event) => event.reason === 'still-generating'))
  app.replaceNodes([reply])
  app.scan()
  assert.equal(app.commands().length, 1)
  assert.equal(app.commands()[0].live, true)
})

test('restored Claude replies remain history rather than live commands', () => {
  const app = fixture([codeReply()])
  app.controller.armBaseline()
  app.scan()
  assert.equal(app.commands().length, 1)
  assert.equal(app.commands()[0].live, false)
})

test('terminal mode off suppresses a recognized code-only command', () => {
  const app = fixture([codeReply()])
  app.controller.configure({ enabled: false })
  app.controller.checkNow()
  assert.equal(app.commands().length, 0)
  assert.ok(app.events.some((event) => event.reason === 'terminal-mode-off'))
})

test('reconfiguration clears Claude roles and retains DeepSeek answer-based recognition', () => {
  const user = element('div', { 'data-virtual-list-item-key': 'user' }, commandJson('user-input'))
  const app = fixture([user])
  app.controller.configure({ page: DEEPSEEK_PAGE })
  app.controller.checkNow()
  assert.equal(app.commands().length, 0)
  const reply = element('div', { 'data-virtual-list-item-key': 'assistant' }, [
    element('div', { class: 'ds-assistant-message-main-content' }, commandJson('pwd'))
  ])
  app.replaceNodes([reply])
  app.scan()
  assert.equal(app.commands().length, 1)
  assert.equal(app.commands()[0].command, 'pwd')
})

test('Claude thinking keeps the reply waiting without a stop button, so a later question is still live', () => {
  const thinking = element('div', { 'data-testid': 'assistant-message', 'data-is-streaming': 'true' }, '权衡中 Claude 正在思考')
  const app = fixture([thinking])
  app.controller.checkNow()
  const waiting = app.events.find((event) => event.reason === 'still-generating')
  assert.equal(waiting.awaitingReply, true)
  assert.equal(waiting.replyStreamingState, 'true')
  assert.equal(waiting.stopButtonFound, false)
  assert.equal(waiting.stopButtonOnPage, false)
  assert.equal(app.events.some(event => event.event === 'assistant-message' || event.event === 'task-finished'), false)
  assert.equal(app.controller.status().lastCommandMessageId, null)
  const question = JSON.stringify({ type: 'questions', questions: [{ question: '选择哪个安装方式？' }] })
  app.replaceNodes([element('div', { 'data-testid': 'assistant-message', 'data-is-streaming': 'false' }, question)])
  app.scan()
  const detected = app.events.find((event) => event.event === 'question')
  assert.equal(detected.live, true)
  assert.equal(detected.replyKind, 'questions')
  assert.equal(detected.replyStreamingState, 'false')
  assert.equal(detected.replyTextLength, question.length)
  assert.equal(app.events.some(event => event.reason === 'question-not-live'), false)
})

test('Claude saves only the completed full answer after thinking and web search fragments', () => {
  const thinking = element('div', { 'data-testid': 'assistant-message', 'data-is-streaming': 'true' }, '确定问题具体指什么内容。运行中')
  const app = fixture([thinking])
  app.controller.checkNow()
  app.tick(250)
  for (const text of ['继续确定问题的具体内容', '搜索网页中', '搜索到了相关资料']) {
    app.replaceNodes([element('div', { 'data-testid': 'assistant-message', 'data-is-streaming': 'true' }, text)])
    app.scan(); app.tick(250)
    assert.equal(app.events.some(event => event.event === 'assistant-message' || event.event === 'task-finished'), false)
    assert.notEqual(app.controller.status().awaitingReplySince, 0)
  }
  const fullAnswer = '没有找到 Day 16 的具体内容。以下是背景和已知信息，不能当作 Day 16 的改进清单。'
  const final = element('div', { 'data-testid': 'assistant-message', 'data-is-streaming': 'false' }, [element('p', {}, fullAnswer)])
  app.replaceNodes([final]); app.scan()
  assert.equal(app.events.some(event => event.event === 'assistant-message'), false, 'the final Markdown rendering pass has not completed yet')
  app.tick(250)
  const saved = app.events.filter(event => event.event === 'assistant-message')
  assert.equal(saved.length, 1)
  assert.equal(saved[0].text, fullAnswer)
  assert.equal(saved[0].messageId, app.controller.questionSourceMessageId(final))
  assert.equal(saved[0].replyStreamingState, 'false')
  assert.equal(app.controller.status().awaitingReplySince, 0)
  app.scan(); app.tick(250)
  assert.equal(app.events.filter(event => event.event === 'assistant-message').length, 1)
  assert.equal(app.events.filter(event => event.event === 'task-finished').length, 1)
})

test('Claude recognizes completion from the settled Markdown when the page flattens the thinking caption', () => {
  const focusExports = {}
  new Script(ts.transpileModule(readFileSync(new URL('../src/shared/focus-chat.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText).runInNewContext({ exports: focusExports })
  const caption = '比较数据库表与Redis有序集合两种方案'
  const final = '【任务完成】\n建议使用数据库表。'
  for (const { paragraphs, separator, completed } of [
    { paragraphs: [caption, final], separator: '\n\n', completed: true },
    { paragraphs: [caption + '\n\uF003\n' + caption, final], separator: '\n\n', completed: true },
    { paragraphs: [caption, final], separator: '', completed: true },
    { paragraphs: [caption, '正文提到【任务完成】几个字。'], separator: '', completed: false },
    { paragraphs: [caption, '仍在核对结果。', final], separator: '', completed: false }
  ]) {
    const content = paragraphs.flatMap((paragraph, index) => [
      ...(index && separator ? [separator] : []), element('p', {}, paragraph)
    ])
    const response = element('div', { 'data-testid': 'assistant-message', 'data-is-streaming': 'false' }, [
      element('div', { class: 'font-claude-response' }, content)
    ])
    const app = fixture([response], { ...CLAUDE_PAGE, assistantThinkingPrefixPattern: focusExports.CLAUDE_THINKING_PREFIX.source })
    app.controller.checkNow()
    app.tick(250)
    assert.equal(app.events.find(event => event.event === 'task-finished')?.completed, completed)
    assert.equal(app.events.find(event => event.event === 'assistant-message')?.text, paragraphs.join('\n\n'))
  }
})

test('Claude focus follows a virtual reply row through thinking, streaming and completion', async () => {
  const row = (index, message) => element('div', { 'data-testid': 'transcript-row', 'data-rs-index': String(index) }, [message])
  const assistant = (streaming, content) => element('div', { 'data-testid': 'assistant-message', 'data-is-streaming': String(streaming) }, content)
  const composer = element('div', { 'data-testid': 'chat-input', contenteditable: 'true' })
  const history = row(0, assistant(false, '以前的回答'))
  const user = row(1, element('div', { 'data-testid': 'user-message' }, '给一个代码示例'))
  const app = fixture([history, user, composer])
  const snapshot = () => app.controller.focusSnapshot()
  assert.equal(snapshot().reply, null)

  app.replaceNodes([history, user, row(2, assistant(true, '搜索网页中')), composer])
  assert.equal(snapshot().generating, 'active')
  assert.equal(snapshot().reply.answer, '')
  assert.equal(await app.controller.sendUser('下一条', '/chat/offline-fixture', { fromFocus: true }), 'busy')

  const prose = element('div', { class: 'font-claude-response' }, '代码示例正在生成')
  app.replaceNodes([user, row(2, assistant(true, [prose])), composer])
  assert.equal(snapshot().reply.answer, '代码示例正在生成')

  const completed = assistant(false, [
    element('span', { class: 'sr-only', role: 'status', 'aria-live': 'polite' }, 'Claude responded: '),
    element('pre', {}, [element('code', { class: 'language-javascript' }, 'console.log("hello")')])
  ])
  app.replaceNodes([user, row(2, completed), row(4, assistant(false, '之后挂载的回答')), composer])
  const finished = snapshot()
  assert.equal(finished.generating, 'idle')
  assert.equal(finished.reply.answer, '```javascript\nconsole.log("hello")\n```')
  assert.equal(finished.reply.sourceMessageId, app.controller.questionSourceMessageId(completed))
  assert.match(finished.reply.sourceMessageId, /^text:/)
})

test('Claude streaming-state changes are observed after configuring the adapter, even with no text change', () => {
  const reply = element('div', { 'data-testid': 'assistant-message', 'data-is-streaming': 'true' }, '最终回答内容')
  const app = fixture([reply])
  assert.ok(app.observation().attributeFilter.includes('data-is-streaming'))
  app.controller.checkNow()
  app.tick(250)
  assert.equal(app.events.some(event => event.event === 'assistant-message'), false)
  reply.attributes['data-is-streaming'] = 'false'
  app.scan(); app.tick(250)
  assert.equal(app.events.filter(event => event.event === 'assistant-message').length, 1)
  app.controller.configure({ page: CHATGPT_PAGE })
  assert.equal(app.observation().attributeFilter.includes('data-is-streaming'), false)
  assert.ok(app.observation().attributeFilter.includes(CHATGPT_PAGE.messageIdAttr))
})

test('Claude reads the reply-words body separately from the native search card', () => {
  const title = 'Searched the web, read 3 pages'
  const searchPanel = element('div', { 'data-cds-row-panel': '', 'data-open': '' }, [
    element('a', { 'data-testid': 'search-result-row', href: 'https://example.com/result' }, 'Search result')
  ])
  const status = element('div', { 'data-testid': 'TurnStatus', 'data-item-key': 'search' }, [
    element('div', { 'data-cds-row': '' }, title)
  ])
  const body = element('div', { 'data-reply-words': '' }, [
    element('div', { class: 'standard-markdown' }, [
      element('p', {}, ['结论见', element('a', { href: 'https://example.com/citation' }, '引用')]),
      element('pre', {}, [element('code', { class: 'language-text' }, 'sample')])
    ])
  ])
  const reply = element('div', { 'data-testid': 'assistant-message', 'data-is-streaming': 'false' }, [status, body])
  const row = element('div', { 'data-testid': 'transcript-row', 'data-rs-index': '1' }, [reply])
  const app = fixture([row, element('div', { 'data-testid': 'chat-input', contenteditable: 'true' })])
  const answer = '结论见[引用](https://example.com/citation)\n\n```text\nsample\n```'
  assert.equal(app.controller.focusSnapshot().reply.answer, answer)

  status.childNodes.push(searchPanel)
  searchPanel.parentElement = status
  const expanded = app.controller.focusSnapshot().reply
  assert.equal(expanded.answer, answer)
  assert.match(expanded.parts.find(part => part.kind === 'reasoning')?.text ?? '', /Search result/)
  app.tick(800)
  const refresh = app.events.find(event => event.event === 'assistant-history-markdown')
  assert.equal(refresh?.text, answer)
  assert.equal(refresh?.replyStatusTitle, title)

  delete body.attributes['data-reply-words']
  assert.equal(app.controller.focusSnapshot().reply.answer, answer, 'fallback also skips the search card')
})

test('a reply that resumes streaming during the delayed Markdown read never saves a partial turn', () => {
  const reply = element('div', { 'data-testid': 'assistant-message', 'data-is-streaming': 'false' }, '刚刚生成的片段')
  const app = fixture([reply])
  app.controller.checkNow()
  assert.notEqual(app.controller.status().awaitingReplySince, 0)
  reply.attributes['data-is-streaming'] = 'true'
  app.tick(250)
  assert.equal(app.events.some(event => event.event === 'assistant-message' || event.event === 'task-finished'), false)
  assert.notEqual(app.controller.status().awaitingReplySince, 0)
  app.replaceNodes([element('div', { 'data-testid': 'assistant-message', 'data-is-streaming': 'false' }, '完整的最终回答')])
  app.scan(); app.tick(250)
  assert.equal(app.events.filter(event => event.event === 'assistant-message').length, 1)
  assert.equal(app.events.find(event => event.event === 'assistant-message').text, '完整的最终回答')
})

test('a delayed answer keeps its Markdown formatting and is cancelled when the source wait is reset', () => {
  for (const cancelled of [false, true]) {
    const initial = element('div', { 'data-testid': 'assistant-message', 'data-is-streaming': 'false' }, '【任务完成】最终回答')
    const app = fixture([initial])
    app.controller.checkNow()
    const formatted = element('div', { 'data-testid': 'assistant-message', 'data-is-streaming': 'false' }, [
      element('p', {}, ['【任务完成】', element('strong', {}, '最终回答')])
    ])
    app.replaceNodes([formatted])
    if (cancelled) app.controller.armBaseline()
    app.tick(250)
    const saved = app.events.filter(event => event.event === 'assistant-message')
    assert.equal(saved.length, cancelled ? 0 : 1)
    if (!cancelled) {
      assert.equal(saved[0].text, '【任务完成】**最终回答**')
      assert.equal(app.events.find(event => event.event === 'task-finished').completed, true)
    }
  }
})

test('Claude accessibility headings stay out of the captured answer and do not mask completion', () => {
  for (const heading of [
    element('h3', {}, 'Claude responded: 【任务完成】'),
    element('span', { class: 'sr-only' }, 'Claude responded: ')
  ]) {
    const reply = element('div', { 'data-testid': 'assistant-message', 'data-is-streaming': 'false' }, [
      heading, element('p', {}, '【任务完成】'),
      element('p', {}, ['这是', element('strong', {}, '最终回答'), '。'])
    ])
    const app = fixture([reply])
    app.controller.checkNow()
    app.tick(250)
    const saved = app.events.find(event => event.event === 'assistant-message')
    assert.equal(saved?.text, '【任务完成】\n\n这是**最终回答**。')
    assert.equal(app.events.find(event => event.event === 'task-finished')?.completed, true)
  }
})

test('Claude does not accept streamed commands, questions or file requests before the turn is complete', () => {
  for (const [event, text] of [
    ['command', commandJson('pwd')],
    ['question', JSON.stringify({ type: 'questions', questions: [{ question: '选哪个？' }] })],
    ['read-files', JSON.stringify({ type: 'read_files', files: [{ path: '/tmp/example.md' }], description: '读取文件' })]
  ]) {
    const reply = element('div', { 'data-testid': 'assistant-message', 'data-is-streaming': 'true' }, text)
    const app = fixture([reply])
    app.controller.checkNow(); app.tick(250)
    assert.equal(app.events.some(item => item.event === event), false)
    assert.notEqual(app.controller.status().awaitingReplySince, 0)
    reply.attributes['data-is-streaming'] = 'false'
    app.scan()
    assert.equal(app.events.filter(item => item.event === event).length, 1)
    assert.equal(app.events.find(item => item.event === event).live, true)
  }
})

test('question detection records its live-state transition and pending status', () => {
  const question = JSON.stringify({ type: 'questions', questions: [{ question: '选择哪个安装方式？' }] })
  const app = fixture([element('div', { 'data-testid': 'assistant-message' }, question)])
  app.controller.checkNow()
  const transition = app.events.find((event) => event.event === 'reply-state' && event.reason === 'question-detected')
  assert.equal(transition.awaitingReplyBefore, true)
  assert.equal(transition.awaitingReply, false)
  const detected = app.events.find((event) => event.event === 'question')
  assert.equal(detected.live, true)
  assert.equal(detected.pendingQuestionFound, true)
  assert.equal(detected.replyKind, 'questions')
})

test('question options written as {label, description} objects become one line each and keep the raw JSON', () => {
  const question = JSON.stringify({ type: 'questions', questions: [{
    question: '下一步怎么做？',
    options: [{ label: 'A: 寻找新增信息', description: '先证明信息增量' }, { label: 'B: 结束本轮' }, '自定义']
  }] })
  const app = fixture([element('div', { 'data-testid': 'assistant-message' }, question)])
  app.controller.checkNow()
  const detected = app.events.find((event) => event.event === 'question')
  assert.deepEqual(detected.questions[0].options, ['A: 寻找新增信息：先证明信息增量', 'B: 结束本轮', '自定义'])
  assert.equal(detected.rawJson, question)
})

test('string items in questions are normalized to question objects while empty strings stay invalid', () => {
  const question = JSON.stringify({ type: 'questions', questions: ['  是否授权初始化知识库？  ', { question: '下一步？', options: ['继续'] }] })
  const app = fixture([element('div', { 'data-testid': 'assistant-message' }, question)])
  app.controller.checkNow()
  const detected = app.events.find((event) => event.event === 'question')
  assert.equal(detected.live, true)
  assert.deepEqual(detected.questions, [
    { question: '是否授权初始化知识库？', placeholder: '', options: [] },
    { question: '下一步？', placeholder: '', options: ['继续'] }
  ])
  assert.equal(detected.rawJson, question)
  assert.equal(app.controller.replayQuestion('q-empty', '{"type":"questions","questions":["   "]}'), 'invalid')
  app.controller.clearPendingQuestion?.()
  assert.equal(app.controller.replayQuestion('q-str', '{"type":"questions","questions":["单条字符串问题"]}'), 'ok')
  assert.deepEqual(JSON.parse(JSON.stringify(app.controller.status().pendingQuestion.questions)), [
    { question: '单条字符串问题', placeholder: '', options: [] }
  ])
})

test('a restored question is reported for history only and can be replayed as a live question', () => {
  const question = JSON.stringify({ type: 'questions', questions: [{ question: '选择哪个安装方式？', options: ['A', 'B'] }] })
  const app = fixture([element('div', { 'data-testid': 'assistant-message' }, question)])
  app.controller.armBaseline()
  app.scan()
  assert.equal(app.events.some((event) => event.event === 'question'), false)
  const history = app.events.find((event) => event.event === 'question-history')
  assert.equal(history.rawJson, question)
  assert.equal(app.controller.status().pendingQuestion, null)

  assert.equal(app.controller.replayQuestion(history.messageId, '{"type":"questions","questions":[]}'), 'invalid')
  assert.equal(app.controller.replayQuestion(history.messageId, question), 'ok')
  assert.equal(app.controller.status().pendingQuestion.messageId, history.messageId)
  const replayed = app.events.find((event) => event.event === 'question')
  assert.equal(replayed.live, true)
  assert.deepEqual(replayed.questions[0].options, ['A', 'B'])
})

test('unavailable diagnostic DOM metadata does not block command recognition', () => {
  const reply = codeReply()
  const getAttribute = reply.getAttribute.bind(reply)
  reply.getAttribute = (name) => {
    if (name === 'data-is-streaming') throw new Error('Unavailable diagnostic attribute')
    return getAttribute(name)
  }
  const app = fixture([reply])
  app.controller.checkNow()
  assert.equal(app.commands().length, 1)
  assert.equal(app.commands()[0].replySnapshotAvailable, false)
})

test('an already-handled reply logs changed content and generation state without repeating commands', () => {
  const app = fixture([chatgptReply('handled-message', 'pwd')], CHATGPT_PAGE)
  app.controller.checkNow()
  app.scan()
  const skipped = () => app.events.filter((event) => event.reason === 'already-handled')
  assert.equal(skipped().length, 1)
  app.scan()
  assert.equal(skipped().length, 1, 'unchanged scans are still suppressed')
  const changed = chatgptReply('handled-message', 'Get-Command mysqlsh')
  const stop = element('button', { 'aria-label': '停止' })
  app.replaceNodes([changed, stop])
  app.scan()
  assert.equal(skipped().length, 2)
  assert.equal(skipped()[1].replyTextLength, commandJson('Get-Command mysqlsh').length)
  assert.equal(skipped()[1].stopButtonFound, true)
  app.replaceNodes([changed])
  app.scan()
  assert.equal(skipped().length, 3)
  assert.equal(skipped()[2].stopButtonFound, false)
  assert.equal(app.commands().length, 1, 'diagnostic changes must not bypass command deduplication')
})

test('ChatGPT detects a new rendered reply before a hidden already-handled turn exactly once', () => {
  const oldReply = chatgptReply('old-message', 'pwd')
  const app = fixture([oldReply], CHATGPT_PAGE)
  app.controller.checkNow()
  oldReply.rendered = false
  app.replaceNodes([chatgptReply('new-message', 'Get-Command mysqlsh'), oldReply])
  app.scan()
  const detected = app.commands().at(-1)
  assert.equal(app.commands().length, 2)
  assert.equal(detected.messageId, 'new-message')
  assert.equal(detected.command, 'Get-Command mysqlsh')
  assert.equal(detected.hiddenTurnCount, 1)
  assert.equal(detected.lastMatchedMessageId, 'old-message')
  assert.equal(detected.selectedFromRenderedTurns, true)
  assert.equal(detected.selectedMatchesLastVisible, true)
  app.scan()
  assert.equal(app.commands().length, 2, 'repeated scans must not dispatch the new command again')
})

test('ChatGPT excludes turns hidden by an ancestor without relying on viewport position', () => {
  for (const attributes of [{ hidden: '' }, { inert: '' }, { 'aria-hidden': 'true' }]) {
    const hiddenBranch = element('div', attributes, [chatgptReply('hidden-message', 'old-command')])
    const current = chatgptReply('current-message', 'pwd')
    current.getBoundingClientRect = () => ({ top: -1000, bottom: -900 })
    const app = fixture([current, hiddenBranch], CHATGPT_PAGE)
    app.controller.checkNow()
    assert.equal(app.commands().length, 1)
    assert.equal(app.commands()[0].messageId, 'current-message')
    assert.equal(app.commands()[0].hiddenTurnCount, 1)
  }
})

test('an empty latest ChatGPT turn waits for its own content instead of executing an older reply', () => {
  for (const hasAnswerMarker of [false, true]) {
    const oldReply = chatgptReply('old-message', 'old-command')
    const placeholder = element('div', { 'data-chatgpt-selection-message-id': 'new-message' },
      hasAnswerMarker ? [element('div', { 'data-markdown-text-style': 'assistant-message' })] : [])
    const app = fixture([oldReply, placeholder], CHATGPT_PAGE)
    app.controller.checkNow()
    assert.equal(app.commands().length, 0)
    assert.equal(app.controller.status().awaitingReplySince !== 0, true)
    app.replaceNodes([oldReply, chatgptReply('new-message', 'Get-Command mysqlsh')])
    app.scan()
    assert.equal(app.commands().length, 1)
    assert.equal(app.commands()[0].messageId, 'new-message')
    assert.equal(app.commands()[0].live, true)
  }
})

test('a latest ChatGPT user turn never falls back to an older assistant command', () => {
  const user = element('div', { 'data-chatgpt-selection-message-id': 'user-message' }, '继续')
  const app = fixture([chatgptReply('old-message', 'old-command'), user], CHATGPT_PAGE)
  app.controller.checkNow()
  assert.equal(app.commands().length, 0)
  assert.ok(app.events.some((event) => event.reason === 'not-assistant-turn' && event.messageId === 'user-message'))
})

test('a latest ChatGPT prose reply does not cause an earlier command to be executed', () => {
  const prose = element('div', { 'data-chatgpt-selection-message-id': 'new-message' }, [
    element('div', { 'data-markdown-text-style': 'assistant-message' }, '【任务完成】检查完毕')
  ])
  const app = fixture([chatgptReply('old-message', 'old-command'), prose], CHATGPT_PAGE)
  app.controller.checkNow()
  app.tick(250)
  assert.equal(app.commands().length, 0)
  assert.ok(app.events.some((event) => event.event === 'task-finished' && event.messageId === 'new-message'))
})

test('ChatGPT waits for a new rendered command to finish generating despite a hidden old turn', () => {
  const oldReply = chatgptReply('old-message', 'old-command')
  oldReply.rendered = false
  const current = chatgptReply('new-message', 'pwd')
  const stop = element('button', { 'aria-label': '停止' })
  const app = fixture([current, oldReply, stop], CHATGPT_PAGE)
  app.controller.checkNow()
  assert.equal(app.commands().length, 0)
  assert.ok(app.events.some((event) => event.reason === 'still-generating' && event.messageId === 'new-message'))
  app.replaceNodes([current, oldReply])
  app.scan()
  assert.equal(app.commands().length, 1)
  assert.equal(app.commands()[0].messageId, 'new-message')
})

test('ending a ChatGPT task baselines the rendered reply rather than the hidden last DOM node', () => {
  const oldReply = chatgptReply('old-message', 'old-command')
  oldReply.rendered = false
  const current = chatgptReply('current-message', 'pwd')
  const app = fixture([current, oldReply], CHATGPT_PAGE)
  app.controller.endTask()
  assert.equal(app.controller.status().lastCommandMessageId, 'current-message')
  app.scan()
  assert.equal(app.commands().length, 0, 'the visible reply at the task boundary must remain handled')
})

test('ending an idle ChatGPT task does not click a non-streaming control labelled stop', () => {
  const idleControl = element('button', { 'aria-label': '停止' })
  const app = fixture([idleControl], CHATGPT_PAGE)
  app.controller.endTask()
  assert.equal(idleControl.clicks, 0)
  const ended = app.events.findLast((event) => event.event === 'end-task')
  assert.equal(ended.stopButtonFound, false)
  assert.equal(ended.awaitingReply, false)
})

test('ChatGPT questions use the same rendered turn selection as commands', () => {
  const oldReply = chatgptReply('old-message', 'old-command')
  oldReply.rendered = false
  const question = JSON.stringify({ type: 'questions', questions: [{ question: '选择哪个安装方式？' }] })
  const current = element('div', { 'data-chatgpt-selection-message-id': 'question-message' }, [
    element('div', { 'data-markdown-text-style': 'assistant-message' }, question)
  ])
  const app = fixture([current, oldReply], CHATGPT_PAGE)
  app.controller.checkNow()
  assert.equal(app.commands().length, 0)
  const detected = app.events.filter((event) => event.event === 'question')
  assert.equal(detected.length, 1)
  assert.equal(detected[0].messageId, 'question-message')
  assert.equal(detected[0].live, true)
})

test('reconfiguring the adapter does not carry ChatGPT hidden-node filtering into Claude', () => {
  const reply = codeReply('pwd')
  reply.rendered = false
  const app = fixture([], CHATGPT_PAGE)
  app.controller.configure({ page: CLAUDE_PAGE })
  app.replaceNodes([reply])
  app.controller.checkNow()
  assert.equal(app.commands().length, 1)
  assert.equal(app.commands()[0].selectedFromRenderedTurns, false)
})

test('diagnostics distinguish hidden cached turns from a visible answer missing its wrapper', () => {
  const oldReply = chatgptReply('old-message', 'pwd')
  const app = fixture([oldReply], CHATGPT_PAGE)
  app.controller.checkNow()
  oldReply.rendered = false
  app.replaceNodes([chatgptAnswer('Get-Command mysqlsh'), oldReply])
  app.scan()
  const skipped = app.events.find((event) => event.reason === 'no-visible-turns')
  assert.equal(skipped.messageId, '')
  assert.equal(skipped.lastMatchedMessageId, 'old-message')
  assert.equal(skipped.hiddenTurnCount, 1)
  assert.equal(skipped.selectedNodeVisible, false)
  assert.equal(skipped.selectedReplyVisible, false)
  assert.equal(skipped.visibleAssistantTurnCount, 0)
  assert.equal(skipped.lastVisibleMessageId, null)
  assert.equal(skipped.visibleAnswerMarkerCount, 1)
  assert.equal(skipped.visibleAnswerOwnerMessageId, null)
  assert.equal(skipped.visibleAnswerKind, 'command')
  assert.equal(skipped.visibleCodeBlockCount, 1)
  assert.equal(app.commands().length, 1)
})

test('all-hidden ChatGPT replies leave the task waiting until a rendered reply arrives', () => {
  const hidden = chatgptReply('hidden-message', 'old-command')
  hidden.rendered = false
  const app = fixture([hidden], CHATGPT_PAGE)
  app.controller.checkNow()
  assert.equal(app.commands().length, 0)
  assert.equal(app.controller.status().awaitingReplySince !== 0, true)
  assert.ok(app.events.some((event) => event.reason === 'no-visible-turns' && event.hiddenTurnCount === 1))
  app.replaceNodes([chatgptReply('new-message', 'pwd'), hidden])
  app.scan()
  assert.equal(app.commands().length, 1)
  assert.equal(app.commands()[0].messageId, 'new-message')
  assert.equal(app.commands()[0].live, true)
})

test('a passive watchdog records a visible new reply while mutations keep the scanner pending', () => {
  const oldReply = chatgptReply('old-message', 'pwd')
  const app = fixture([oldReply], CHATGPT_PAGE)
  app.controller.checkNow()
  oldReply.rendered = false
  app.replaceNodes([chatgptReply('new-message', 'Get-Command mysqlsh'), oldReply])
  app.mutate() // Leave the 800 ms settle callback pending, as on a continually mutating page.
  app.tick(5000)
  const heartbeat = app.events.find((event) => event.event === 'reply-watchdog')
  assert.equal(heartbeat.messageId, 'new-message')
  assert.equal(heartbeat.lastMatchedMessageId, 'old-message')
  assert.equal(heartbeat.hiddenTurnCount, 1)
  assert.equal(heartbeat.lastVisibleMessageId, 'new-message')
  assert.equal(heartbeat.visibleAnswerOwnerMessageId, 'new-message')
  assert.equal(heartbeat.selectedMatchesLastVisible, true)
  assert.equal(heartbeat.replySettlePending, true)
  assert.equal(heartbeat.lastVisibleReplyKind, 'command')
  assert.equal(typeof heartbeat.lastScanAgeMs, 'number')
  assert.equal(typeof heartbeat.lastMutationAgeMs, 'number')
  assert.equal(app.commands().length, 1, 'the watchdog must never execute the new reply')
  app.scan()
  app.tick(5000)
  const settled = app.events.filter((event) => event.event === 'reply-watchdog').at(-1)
  assert.equal(settled.replySettlePending, false)
})

test('idle pages produce no watchdog records and diagnostic failures leave the timer alive', () => {
  const idle = fixture([])
  idle.tick(5000)
  assert.equal(idle.events.some((event) => event.event === 'reply-watchdog'), false)
  const reply = codeReply()
  const getAttribute = reply.getAttribute.bind(reply)
  reply.getAttribute = (name) => {
    if (name === 'data-is-streaming') throw new Error('Unavailable diagnostic attribute')
    return getAttribute(name)
  }
  const app = fixture([reply])
  app.controller.checkNow()
  app.tick(5000)
  app.tick(5000)
  const heartbeats = app.events.filter((event) => event.event === 'reply-watchdog')
  assert.equal(heartbeats.length, 2)
  assert.ok(heartbeats.every((event) => event.replySnapshotAvailable === false))
  assert.equal(app.commands().length, 1)
})

test('Claude Thinking-with-sr-only-running status neither settles early nor leaks into focus snapshots', () => {
  const focusExports = {}
  new Script(ts.transpileModule(readFileSync(new URL('../src/shared/focus-chat.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText).runInNewContext({ exports: focusExports })
  const claudePage = focusExports.focusInterceptorPage('claude', CLAUDE_PAGE)
  const thinkingTurn = element('div', { 'data-testid': 'transcript-row', 'data-rs-index': '1' }, [
    element('div', { 'data-testid': 'assistant-message' }, [
      element('span', { class: 'sr-only', role: 'status', 'aria-live': 'polite' }, 'Claude is thinking'),
      element('div', {}, [
        element('span', {}, 'Thinking'),
        element('span', { class: 'sr-only' }, 'running')
      ])
    ])
  ])
  const composer = element('div', { contenteditable: 'true' }, '')
  const app = fixture([thinkingTurn, composer], claudePage)
  app.controller.checkNow()
  app.tick(250)
  assert.equal(app.events.some((event) => event.event === 'assistant-message' || event.event === 'task-finished'), false)
  assert.notEqual(app.controller.status().awaitingReplySince, 0)
  assert.equal(app.controller.status().lastCommandMessageId, null)
  assert.equal(app.controller.focusSnapshot().reply?.answer, '')

  const commandTurn = element('div', { 'data-testid': 'transcript-row', 'data-rs-index': '1' }, [
    codeReply('Get-Location')
  ])
  app.replaceNodes([commandTurn, composer])
  app.scan()
  assert.equal(app.commands().length, 1)
  assert.equal(app.commands()[0].command, 'Get-Location')
  assert.equal(app.commands()[0].live, true)

  const answerTurn = element('div', { 'data-testid': 'transcript-row', 'data-rs-index': '2' }, [
    element('div', { 'data-testid': 'assistant-message', 'data-is-streaming': 'false' }, [
      element('span', { class: 'sr-only', role: 'status', 'aria-live': 'polite' }, 'Claude responded: '),
      element('div', {}, [
        element('span', {}, 'Thinking'),
        element('span', { class: 'sr-only' }, 'running')
      ]),
      element('p', {}, '这是当前项目的简要说明。')
    ])
  ])
  const answerApp = fixture([commandTurn, answerTurn, composer], claudePage)
  answerApp.controller.checkNow()
  answerApp.tick(250)
  const saved = answerApp.events.filter((event) => event.event === 'assistant-message')
  assert.equal(saved.length, 1)
  assert.equal(saved[0].text, '这是当前项目的简要说明。')
  assert.equal(answerApp.controller.focusSnapshot().reply?.answer, '这是当前项目的简要说明。')
})

test('Claude fallback plain-text settle recognizes completion with single glyph and upgrades to Markdown once recovered', () => {
  const focusExports = {}
  new Script(ts.transpileModule(readFileSync(new URL('../src/shared/focus-chat.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText).runInNewContext({ exports: focusExports })
  const claudePage = focusExports.focusInterceptorPage('claude', CLAUDE_PAGE)
  const wrapper = element('div', { 'aria-hidden': 'true' }, [
    element('button', { type: 'button' }, ['Checking how the search joins and sorts rows', '\uF003']),
    '\n\n',
    element('p', {}, '【任务完成】'),
    '\n\n',
    element('p', {}, [element('strong', {}, '优化点：'), '全表扫描。']),
    '\n\n',
    element('ul', {}, [element('li', {}, [element('code', {}, 'searchCategories'), ' 使用前缀通配符。'])])
  ])
  const reply = element('div', { 'data-testid': 'assistant-message', 'data-is-streaming': 'false' }, [
    element('span', { class: 'sr-only', role: 'status', 'aria-live': 'polite' }, 'Claude responded: '),
    wrapper
  ])
  const app = fixture([reply], claudePage)
  app.controller.checkNow()
  app.tick(250)
  const message = app.events.find((event) => event.event === 'assistant-message')
  const finished = app.events.find((event) => event.event === 'task-finished')
  assert.equal(finished?.completed, true)
  assert.equal(message?.fallback, true)
  assert.ok(message?.text.startsWith('【任务完成】'))

  delete wrapper.attributes['aria-hidden']
  app.tick(1000)
  const refreshes = app.events.filter((event) => event.event === 'assistant-history-markdown')
  assert.equal(refreshes.length, 1)
  assert.equal(refreshes[0].messageId, message.messageId)
  assert.ok(refreshes[0].text.includes('**优化点：**'))
  assert.ok(refreshes[0].text.includes('- `searchCategories` 使用前缀通配符。'))
  assert.equal(refreshes[0].text.includes('Checking how the search joins and sorts rows'), false)

  app.tick(1000)
  assert.equal(app.events.filter((event) => event.event === 'assistant-history-markdown').length, 1)
})

test('Claude auto-expands single and nested thinking toggles after settle while isolating data-perf-reply-text answers', async () => {
  const focusExports = {}
  new Script(ts.transpileModule(readFileSync(new URL('../src/shared/focus-chat.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText).runInNewContext({ exports: focusExports })
  const claudePage = focusExports.focusInterceptorPage('claude', CLAUDE_PAGE)

  const makeToggle = (id, mountPanel) => {
    const button = element('button', { type: 'button', 'data-cds-row-toggle': '', 'aria-expanded': 'false', 'aria-controls': id }, 'Toggle')
    button.click = function () {
      this.clicks += 1
      this.attributes['aria-expanded'] = 'true'
      mountPanel()
    }
    return button
  }

  let stepItem1, stepItem2
  const outerItem = element('div', { 'data-item-key': 'item-outer', 'data-state': 'busy', class: 'group/status' }, [
    element('div', { 'data-cds-row': '' }, [
      element('span', { 'data-morph-key': 'k1' }, 'Analyzing requirements'),
      element('span', { class: 'sr-only' }, 'running')
    ]),
    null
  ])
  outerItem.childNodes[1] = makeToggle('outer-panel', () => {
    const innerPanel1 = element('div', { id: 'inner-panel-1', 'data-cds-row-panel': '' }, [
      element('div', { class: 'standard-markdown' }, [element('p', {}, 'Detail paragraph one')])
    ])
    const innerPanel2 = element('div', { id: 'inner-panel-2', 'data-cds-row-panel': '' }, [
      element('div', { class: 'standard-markdown' }, [element('p', {}, 'Detail paragraph two')])
    ])
    stepItem1 = element('div', { 'data-step-key': 'step-1', 'data-state': 'done' }, [
      element('div', { 'data-cds-row': '' }, 'Read configuration'),
      makeToggle('inner-panel-1', () => { innerPanel1.parentElement = stepItem1; stepItem1.childNodes.push(innerPanel1) })
    ])
    stepItem2 = element('div', { 'data-step-key': 'step-2', 'data-state': 'done' }, [
      element('div', { 'data-cds-row': '' }, 'Verify edge cases'),
      makeToggle('inner-panel-2', () => { innerPanel2.parentElement = stepItem2; stepItem2.childNodes.push(innerPanel2) })
    ])
    const outerPanel = element('div', { id: 'outer-panel', 'data-cds-row-panel': '' }, [stepItem1, stepItem2])
    stepItem1.parentElement = outerPanel
    stepItem2.parentElement = outerPanel
    outerPanel.parentElement = outerItem
    outerItem.childNodes.push(outerPanel)
  })
  outerItem.childNodes[1].parentElement = outerItem

  const answerNode = element('div', { 'data-perf-reply-text': '', class: 'standard-markdown' }, [
    element('p', {}, '这是干净的最终答复。')
  ])
  const footer = element('div', { 'data-testid': 'message-actions' }, [element('time', {}, '2026-11-30')])
  const reply = element('div', { 'data-testid': 'assistant-message', 'data-is-streaming': 'true' }, [
    element('h3', { class: 'sr-only' }, 'Claude responded:'),
    outerItem,
    element('div', { 'data-transcript-live': '' }, [answerNode]),
    element('button', { 'data-testid': 'paper-finch-chip' }, 'Artifact'),
    footer
  ])

  const app = fixture([reply], claudePage)
  const streaming = app.controller.focusSnapshot()
  assert.equal(streaming.generating, 'active')
  assert.equal(streaming.reply.answer, '这是干净的最终答复。')
  assert.equal(streaming.reply.parts[0].progress.active, true)
  assert.equal(outerItem.childNodes[1].clicks, 0, 'never clicks before thinking finishes')

  app.controller.checkNow()
  reply.attributes['data-is-streaming'] = 'false'
  outerItem.attributes['data-state'] = 'done'
  app.mutate()
  app.tick(250)
  app.tick(250)

  const sentMessage = app.events.find(event => event.event === 'assistant-message')
  assert.equal(sentMessage?.text, '这是干净的最终答复。')
  const preExpandId = sentMessage.messageId

  app.tick(0)
  for (let i = 0; i < 4; i += 1) {
    await Promise.resolve()
    app.tick(30)
  }
  await Promise.resolve()

  assert.equal(outerItem.childNodes[1].attributes['aria-expanded'], 'true')
  assert.equal(stepItem1.querySelector('button[data-cds-row-toggle]').attributes['aria-expanded'], 'true')
  assert.equal(stepItem2.querySelector('button[data-cds-row-toggle]').attributes['aria-expanded'], 'true')

  const reasoningEvent = app.events.find(event => event.event === 'assistant-reasoning')
  assert.ok(reasoningEvent)
  assert.equal(reasoningEvent.messageId, preExpandId, 'sourceMessageId stays identical across panel mount')
  assert.ok(reasoningEvent.parts[0].text.includes('Detail paragraph one'))
  assert.ok(reasoningEvent.parts[0].text.includes('Detail paragraph two'))

  const after = app.controller.focusSnapshot()
  assert.equal(after.reply.sourceMessageId, preExpandId)
  assert.equal(after.reply.answer, '这是干净的最终答复。')
  assert.equal(after.reply.parts.length, 1)
  assert.equal(after.reply.parts[0].progress, undefined)

  // Mutation from expanding does not re-emit assistant-message or re-click already open toggles.
  app.mutate()
  app.tick(250)
  app.tick(120)
  assert.equal(app.events.filter(event => event.event === 'assistant-message').length, 1)
  assert.equal(outerItem.childNodes[1].clicks, 1)
})

test('Claude requests native main-process fallback click when synthetic toggle.click keeps panel collapsed', async () => {
  const focusExports = {}
  new Script(ts.transpileModule(readFileSync(new URL('../src/shared/focus-chat.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText).runInNewContext({ exports: focusExports })
  const claudePage = focusExports.focusInterceptorPage('claude', CLAUDE_PAGE)

  let expanded = false
  const toggle = element('button', { type: 'button', 'data-cds-row-toggle': '', 'aria-expanded': 'false' }, 'Thinking')
  toggle.getBoundingClientRect = () => ({ left: 40, top: 80, width: 120, height: 32 })
  const item = element('div', { 'data-item-key': 'item-native', 'data-state': 'done' }, [
    element('div', { 'data-cds-row': '' }, [element('span', { 'data-morph-key': 'm1' }, 'Thinking summary')]),
    toggle
  ])
  const answer = element('div', { 'data-perf-reply-text': '', class: 'standard-markdown' }, [element('p', {}, '最终结论。')])
  const reply = element('div', { 'data-testid': 'assistant-message', 'data-is-streaming': 'false' }, [item, answer])

  const app = fixture([reply], claudePage)
  app.controller.checkNow()
  app.tick(250)
  app.tick(0)
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve()
    app.tick(30)
  }
  await Promise.resolve()

  const fallbackRequests = app.events.filter(event => event.event === 'focus-thinking-expand')
  assert.equal(fallbackRequests.length, 1)
  assert.equal(fallbackRequests[0].action, 'click-needed')

  const prepared = app.controller.prepareFocusThinkingClick('/chat/offline-fixture')
  assert.equal(prepared.outcome, 'ok')
  assert.equal(prepared.x, 100)
  assert.equal(prepared.y, 96)

  toggle.attributes['aria-expanded'] = 'true'
  expanded = true
  const panel = element('div', { 'data-cds-row-panel': '' }, [
    element('div', { class: 'standard-markdown' }, [element('p', {}, 'Trusted native expand detail')])
  ])
  panel.parentElement = item
  item.childNodes.push(panel)

  const finishPromise = app.controller.finishFocusThinkingClick('/chat/offline-fixture', prepared.generation)
  await Promise.resolve()
  app.tick(30)
  const finished = await finishPromise
  assert.equal(expanded, true)
  assert.equal(finished.outcome, 'done')
  assert.equal(app.events.filter(event => event.event === 'assistant-reasoning').length, 1)
  assert.ok(app.events.find(event => event.event === 'assistant-reasoning').parts[0].text.includes('Trusted native expand detail'))
})

test('Claude concatenates all visible answer sections across tool calls and excludes reasoning, quotes and hidden blocks', () => {
  const intro = '代码现状已基本清楚。选型里有几项时效性强的外部事实需要先查证：ES 版本与 RRF 的许可限制、中文分词插件和 Embedding 模型。'
  const hidden = element('div', { 'data-reply-words': '' }, 'hidden section')
  hidden.rendered = false
  const body = element('div', { 'data-reply-words': '' }, [
    element('p', {}, '【任务完成】'),
    element('p', {}, [
      '建议方案：新增专用 MCP 工具，参考 ',
      element('a', { href: 'https://www.elastic.co/subscriptions' }, 'Subscriptions'),
      '。'
    ]),
    element('pre', {}, [element('code', { class: 'language-sql' }, 'SELECT 1;')]),
    element('p', {}, '【交接】@任务协调员')
  ])
  const row = (index, node) => element('div', { 'data-testid': 'transcript-row', 'data-rs-index': String(index) }, [node])
  const user = row(1, element('div', { 'data-testid': 'user-message' }, '设计方案'))
  const reply = element('div', { 'data-testid': 'assistant-message', 'data-is-streaming': 'true' }, [
    element('div', { 'data-reply-words': '' }, [element('p', {}, intro)]),
    element('div', { 'data-cds-row-panel': '' }, [
      element('div', { 'data-reply-words': '' }, 'reasoning leaked section')
    ]),
    element('blockquote', {}, [element('div', { 'data-reply-words': '' }, 'quoted section')]),
    hidden,
    element('div', {}, 'Searched the web'),
    body
  ])

  const app = fixture([user, row(2, reply)], { ...CLAUDE_PAGE, computerUseRequests: true })
  app.controller.checkNow()
  assert.equal(app.events.filter(event => event.event === 'assistant-message').length, 0)

  reply.attributes['data-is-streaming'] = 'false'
  app.scan()
  app.tick(250)

  const messages = app.events.filter(event => event.event === 'assistant-message')
  assert.equal(messages.length, 1)
  assert.ok(messages[0].text.startsWith(intro))
  assert.ok(messages[0].text.includes('【任务完成】'))
  assert.ok(messages[0].text.includes('```sql\nSELECT 1;\n```'))
  assert.ok(messages[0].text.endsWith('【交接】@任务协调员'))
  assert.equal(messages[0].text.includes('reasoning leaked section'), false)
  assert.equal(messages[0].text.includes('quoted section'), false)
  assert.equal(messages[0].text.includes('hidden section'), false)
  assert.equal(messages[0].text.includes('Searched the web'), false)

  const finished = app.events.filter(event => event.event === 'task-finished')
  assert.equal(finished.length, 1)
  assert.equal(finished[0].completed, false)

  const snapshot = app.controller.focusSnapshot()
  assert.equal(snapshot.reply.answer, messages[0].text)
  assert.equal(snapshot.reply.parts.some(part => part.kind === 'search'), false)

  // Ensure code block inside a later section cannot be duplicated when reading markdown again.
  const history = app.events.filter(event => event.event === 'assistant-history-markdown')
  assert.equal(history.length, 0)
})

test('Claude multi-section matching deduplicates nested wrappers and falls back cleanly across marker priorities', () => {
  const nested = element('div', { 'data-testid': 'assistant-message', 'data-is-streaming': 'false' }, [
    element('div', { class: 'font-claude-response' }, [
      element('div', { class: 'font-claude-response' }, '第一段正文')
    ]),
    element('div', { class: 'font-claude-response' }, '第二段正文')
  ])
  const nestedApp = fixture([nested])
  nestedApp.controller.checkNow()
  nestedApp.tick(250)
  assert.equal(nestedApp.events.find(event => event.event === 'assistant-message')?.text, '第一段正文\n\n第二段正文')

  const onlyExcluded = element('div', { 'data-testid': 'assistant-message', 'data-is-streaming': 'false' }, [
    element('div', { 'data-cds-row-panel': '' }, [element('div', { 'data-reply-words': '' }, '仅推理')])
  ])
  const excludedApp = fixture([onlyExcluded])
  excludedApp.controller.checkNow()
  excludedApp.tick(250)
  assert.equal(excludedApp.events.filter(event => event.event === 'assistant-message').length, 0)

  const lowerPriority = element('div', { 'data-testid': 'assistant-message', 'data-is-streaming': 'false' }, [
    element('blockquote', {}, [element('div', { 'data-reply-words': '' }, '被引用')]),
    element('div', { 'data-perf-reply-text': '' }, '可见答复')
  ])
  const fallbackApp = fixture([lowerPriority])
  fallbackApp.controller.checkNow()
  fallbackApp.tick(250)
  assert.equal(fallbackApp.events.find(event => event.event === 'assistant-message')?.text, '可见答复')

  // Non-sectioned sites keep reading only the first matching answer root.
  const chatgptTurn = element('div', { 'data-chatgpt-selection-message-id': 'msg-1' }, [
    element('div', { 'data-markdown-text-style': 'assistant-message' }, '第一块'),
    element('div', { 'data-markdown-text-style': 'assistant-message' }, '第二块')
  ])
  const chatgptApp = fixture([chatgptTurn], CHATGPT_PAGE)
  chatgptApp.controller.checkNow()
  chatgptApp.tick(250)
  assert.equal(chatgptApp.events.find(event => event.event === 'assistant-message')?.text, '第一块')
})

test('Claude detects read_project_notes in a later reply-words section after narration and tool disclosure', () => {
  const version = 'c0aee4c0e9099bc844d7f50e'
  const notesJson = JSON.stringify({ type: 'read_project_notes', version })
  const codeCard = (raw) => element('div', {}, [
    element('div', {}, [element('span', {}, 'json'), element('button', {}, [element('svg', {}, '')])]),
    element('pre', {}, [element('code', {}, raw)])
  ])
  const run = (replyChildren, options = {}) => {
    const user = element('div', { 'data-testid': 'user-message' }, '继续方案设计')
    const reply = element('div', { 'data-testid': 'assistant-message', 'data-is-streaming': 'false' }, replyChildren)
    const app = fixture([user, reply], CLAUDE_PAGE)
    app.controller.configure({
      enabled: true,
      promptInjectionEnabled: true,
      projectNotesVersion: options.projectNotesVersion === undefined ? version : options.projectNotesVersion
    })
    app.computer.report({ event: 'user-message', text: '继续方案设计', submissionKind: 'user', submissionId: 'sub-claude-notes' })
    app.controller.checkNow()
    app.tick(250)
    return app
  }

  // Exact shape from the live screenshot: narration section, tool panel, then JSON card section.
  const hit = run([
    element('div', { 'data-reply-words': '' }, [element('p', {}, '先看一下群消息附件里的上下文。')]),
    element('div', { 'data-cds-row-panel': '' }, [
      element('div', { 'data-reply-words': '' }, [codeCard(JSON.stringify({ type: 'read_project_notes', version: '770af75a66a11d2a174c1b0b' }))])
    ]),
    element('div', { 'data-reply-words': '' }, [codeCard(notesJson)])
  ])
  const events = hit.events.filter(event => event.event === 'project-notes-read')
  assert.equal(events.length, 1)
  assert.equal(events[0].rawJson, notesJson)
  assert.equal(events[0].sourceSubmissionId, 'sub-claude-notes')
  assert.equal(hit.events.some(event => event.event === 'task-finished'), false)

  // Safety checks: mismatch, trailing prose, extra code block in earlier section, quoted/reasoning only.
  for (const children of [
    [
      element('div', { 'data-reply-words': '' }, [element('p', {}, '先看一下群消息附件里的上下文。')]),
      element('div', { 'data-reply-words': '' }, [codeCard(JSON.stringify({ type: 'read_project_notes', version: '770af75a66a11d2a174c1b0b' }))])
    ],
    [
      element('div', { 'data-reply-words': '' }, [codeCard(notesJson)]),
      element('div', { 'data-reply-words': '' }, [element('p', {}, '以上仅为示例。')])
    ],
    [
      element('div', { 'data-reply-words': '' }, [element('pre', {}, [element('code', {}, 'const x = 1')])]),
      element('div', { 'data-reply-words': '' }, [codeCard(notesJson)])
    ],
    [
      element('div', { 'data-cds-row-panel': '' }, [element('div', { 'data-reply-words': '' }, [codeCard(notesJson)])]),
      element('blockquote', {}, [element('div', { 'data-reply-words': '' }, [codeCard(notesJson)])])
    ]
  ]) {
    const miss = run(children)
    assert.equal(miss.events.filter(event => event.event === 'project-notes-read').length, 0)
  }

  // Unrendered <pre> in a later section must still trigger the unrendered-protocol guard.
  const pre = element('pre', {}, [element('code', {}, notesJson)])
  Object.defineProperty(pre, 'innerText', { get: () => '' })
  const unrendered = element('div', { 'data-testid': 'assistant-message', 'data-is-streaming': 'false' }, [
    element('div', { 'data-reply-words': '' }, [element('p', {}, '先看一下群消息附件里的上下文。')]),
    element('div', { 'data-reply-words': '' }, [pre])
  ])
  assert.equal(hit.computer.hasUnrenderedProtocolCodeBlock(unrendered), true)
})

test('Claude multi-section mail and project-rules checks honor later sections consistently', () => {
  const emailJson = JSON.stringify({ type: 'send_email', subject: '完成', body: '已处理。' })
  const rulesJson = JSON.stringify({ type: 'rules_save', mode: 'replace', content: '# 规则\n- A' })
  const hidden = element('div', { 'data-reply-words': '' }, 'hidden intro')
  hidden.rendered = false
  const codeCard = (raw) => element('div', {}, [element('pre', {}, [element('code', {}, raw)])])
  const run = (replyChildren) => {
    const user = element('div', { 'data-testid': 'user-message' }, '执行')
    const reply = element('div', { 'data-testid': 'assistant-message', 'data-is-streaming': 'false' }, replyChildren)
    const app = fixture([user, reply], CLAUDE_PAGE)
    app.controller.configure({ enabled: true, promptInjectionEnabled: true })
    app.computer.report({ event: 'user-message', text: '执行', submissionKind: 'user', submissionId: 'sub-claude-multi' })
    app.controller.checkNow()
    app.tick(250)
    return app
  }

  const emailInSecond = run([hidden, element('div', { 'data-reply-words': '' }, [codeCard(emailJson)])])
  assert.equal(emailInSecond.events.find(event => event.event === 'mail-notification')?.rawJson, emailJson)

  const emailFollowedByProse = run([
    element('div', { 'data-reply-words': '' }, [codeCard(emailJson)]),
    element('div', { 'data-reply-words': '' }, [element('p', {}, '以上只是示例。')])
  ])
  assert.equal(emailFollowedByProse.events.find(event => event.event === 'mail-notification')?.rawJson, '{"type":"send_email","invalid":true}')

  const rulesInSecond = run([hidden, element('div', { 'data-reply-words': '' }, [codeCard(rulesJson)])])
  assert.equal(rulesInSecond.events.find(event => event.event === 'project-rules-request')?.rawJson, rulesJson)

  const rulesFollowedByProse = run([
    element('div', { 'data-reply-words': '' }, [codeCard(rulesJson)]),
    element('div', { 'data-reply-words': '' }, [element('p', {}, '以上只是示例。')])
  ])
  assert.equal(rulesFollowedByProse.events.filter(event => event.event === 'project-rules-request').length, 0)
})
