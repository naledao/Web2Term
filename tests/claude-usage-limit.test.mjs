// Offline regression tests for Claude usage-limit detection, validation, and reply-log privacy.
// No Electron, browser session, network or shell.
// Run: node --test tests/claude-usage-limit.test.mjs
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Script } from 'node:vm'
import ts from 'typescript'

const moduleCache = new Map()
function loadTsModule(moduleUrl, mocks = {}) {
  const filePath = typeof moduleUrl === 'string' && moduleUrl.startsWith('.')
    ? fileURLToPath(new URL(moduleUrl, import.meta.url))
    : moduleUrl
  if (moduleCache.has(filePath)) return moduleCache.get(filePath)
  const source = readFileSync(filePath, 'utf8')
  const exports = {}
  const module = { exports }
  moduleCache.set(filePath, exports)
  new Script(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText).runInNewContext({
    exports,
    module,
    require(name) {
      if (Object.hasOwn(mocks, name)) return mocks[name]
      if (name.startsWith('.')) {
        const candidate = resolve(dirname(filePath), name + '.ts')
        if (existsSync(candidate)) return loadTsModule(candidate, mocks)
      }
      throw new Error(`Unexpected require(${name}) in ${filePath}`)
    },
    process: { platform: 'win32', env: {} },
    console,
    Buffer
  })
  return module.exports
}

const typesExports = loadTsModule('../src/shared/types.ts')
const { CLAUDE_PAGE, AISTUDIO_PAGE } = loadTsModule('../src/shared/platforms.ts')
const { replyDiagnosticMetadata } = loadTsModule('../src/main/reply-log.ts', {
  'node:fs': { appendFileSync() {}, mkdirSync() {} },
  'node:os': { tmpdir: () => '/tmp' },
  'node:path': { join: (...parts) => parts.join('/') }
})
const interceptorSource = readFileSync(new URL('../src/main/injected/send-interceptor.js', import.meta.url), 'utf8')

class ElementFixture {
  nodeType = 1
  isConnected = true
  parentElement = null
  position = 0
  rendered = true
  disabled = false
  computedStyle = null

  constructor(tag, attributes = {}, content = []) {
    this.tagName = tag.toUpperCase()
    this.attributes = attributes
    this.childNodes = (Array.isArray(content) ? content : [content]).map(child =>
      typeof child === 'string' ? { nodeType: 3, nodeValue: child, parentElement: this } : child
    )
    for (const child of this.childNodes) child.parentElement = this
  }

  get className() { return this.attributes.class || '' }
  get children() { return this.childNodes.filter(child => child.nodeType === 1) }
  get textContent() {
    return this.childNodes.map(child => child.nodeType === 3 ? child.nodeValue : child.textContent).join('')
  }
  get innerText() {
    const blocks = new Set(['DIV', 'P', 'SECTION', 'ARTICLE', 'LI', 'BR', 'BUTTON'])
    const parts = []
    for (const child of this.childNodes) {
      if (child.nodeType === 3) parts.push(child.nodeValue)
      else if (blocks.has(child.tagName)) parts.push('\n' + child.innerText + '\n')
      else parts.push(child.innerText)
    }
    return parts.join('')
  }
  getAttribute(name) { return this.attributes[name] ?? null }
  getClientRects() {
    if (this.computedStyle?.display === 'contents') return []
    for (let node = this; node; node = node.parentElement) {
      if (!node.rendered || node.computedStyle?.display === 'none') return []
    }
    return [{}]
  }
  compareDocumentPosition(other) { return this.position < other.position ? 4 : this.position > other.position ? 2 : 0 }
  descendants() {
    return this.children.flatMap(child => [child, ...child.descendants()])
  }
  matches(selector) {
    if (selector.includes(',')) return selector.split(',').some(part => this.matches(part.trim()))
    const compound = selector.match(/(?:^[a-z][a-z0-9-]*|\.[a-z0-9_-]+|\[[^\]]+\])/gi)
    if (!compound || compound.join('') !== selector.trim()) return false
    return compound.every(part => {
      if (/^[a-z][a-z0-9-]*$/i.test(part)) return this.tagName.toLowerCase() === part.toLowerCase()
      if (part.startsWith('.')) return this.className.split(/\s+/).includes(part.slice(1))
      const match = /^\[([\w-]+)(?:([*^$~]?=)"([^"]*)")?\]$/.exec(part)
      if (!match) return false
      const value = this.getAttribute(match[1])
      if (value === null) return false
      if (!match[2]) return true
      if (match[2] === '~=') return value.split(/\s+/).includes(match[3])
      if (match[2] === '*=') return value.includes(match[3])
      if (match[2] === '^=') return value.startsWith(match[3])
      if (match[2] === '$=') return value.endsWith(match[3])
      return value === match[3]
    })
  }
  querySelectorAll(selector) { return this.descendants().filter(node => node.matches(selector)) }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null }
  closest(selector) {
    for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node
    return null
  }
  contains(other) { return this === other || this.descendants().includes(other) }
  focus() { if (this._doc) this._doc.activeElement = this }
  dispatchEvent() {}
}

const el = (tag, attrs = {}, content = []) => new ElementFixture(tag, attrs, content)

function createHarness(nodes = [], page = CLAUDE_PAGE) {
  const events = []
  const timers = new Map()
  let timerSerial = 0
  let notifyMutation = () => {}
  let now = 1_700_000_000_000
  const body = el('body', {}, nodes)
  const location = { pathname: '/chat/0a0b0793-3885-3a9b-8a13-3faad6be5a40' }
  const document = {
    body,
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    createRange() { return { selectNodeContents() {} } },
    execCommand(cmd, _ui, value) {
      if (cmd === 'insertText' && this.activeElement) {
        this.activeElement.childNodes = [{ nodeType: 3, nodeValue: String(value ?? ''), parentElement: this.activeElement }]
      }
      return true
    },
    querySelectorAll(selector) {
      ;[body, ...body.descendants()].forEach((node, index) => { node.position = index })
      return body.querySelectorAll(selector)
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null }
  }
  for (const node of [body, ...body.descendants()]) node._doc = document
  const window = { getSelection() { return { removeAllRanges() {}, addRange() {} } } }
  const instrumented = interceptorSource.replace(
    'window[STATE_KEY] = {',
    'window.__usageLimitTest = { checkUsageLimit, readUsageLimitBanner, scheduleUsageLimitCheck, report, submitWithRetry };\nwindow[STATE_KEY] = {'
  )
  new Script(instrumented).runInNewContext({
    window,
    document,
    location,
    Date: Object.assign(function FakeDate() { return new Date(now) }, { now: () => now }),
    Element: ElementFixture,
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_POSITION_FOLLOWING: 4, DOCUMENT_POSITION_PRECEDING: 2 },
    MutationObserver: class {
      constructor(callback) { notifyMutation = callback }
      observe() {}
    },
    getComputedStyle: (node) => ({ visibility: 'visible', ...(node?.computedStyle || {}) }),
    setTimeout(callback, delay) { const id = ++timerSerial; timers.set(id, { callback, delay }); return id },
    clearTimeout(id) { timers.delete(id) },
    console: { log(line) { if (line.startsWith('[cmd-terminal] ')) events.push(JSON.parse(line.slice('[cmd-terminal] '.length))) } }
  })
  const controller = window.__cmdTerminalInterceptor
  controller.configure({ enabled: true, computerPageEpoch: 'epoch-1', page })
  return {
    controller,
    events,
    api: window.__usageLimitTest,
    setNow(value) { now = value },
    advance(ms) { now += ms },
    navigate(path) { location.pathname = path },
    replaceNodes(next) {
      body.childNodes = next
      for (const node of next) node.parentElement = body
    },
    mutate() { notifyMutation() },
    flushTimers(delay) {
      for (const [id, timer] of [...timers]) {
        if (delay !== undefined && timer.delay !== delay) continue
        timers.delete(id)
        timer.callback()
      }
    },
    limitEvents() {
      return events.filter(event => event.event === 'usage-limit')
    }
  }
}

test('detects Claude screenshot banner with bold span and Pro upsell sibling', () => {
  const h = createHarness([
    el('header', {}, [el('span', {}, 'Free plan'), el('button', {}, 'Upgrade')]),
    el('div', {}, [
      el('div', {}, ['You are ', el('strong', {}, 'out of free messages'), ' until 3:10 AM']),
      el('div', {}, [
        el('p', {}, 'Keep chatting now with Pro'),
        el('p', {}, '$20 billed monthly · Cancel anytime'),
        el('button', {}, 'Upgrade')
      ])
    ])
  ])

  h.flushTimers(600)
  const [event] = h.limitEvents()
  assert.ok(event)
  assert.equal(event.usageLimitActive, true)
  assert.equal(event.usageLimitMessage, 'You are out of free messages until 3:10 AM')
  assert.equal(event.usageLimitResetLabel, '3:10 AM')
  assert.equal(event.pagePath, '/chat/0a0b0793-3885-3a9b-8a13-3faad6be5a40')
  assert.equal(event.computerPageEpoch, 'epoch-1')

  // Repeated scan does not duplicate the event.
  h.mutate()
  h.flushTimers(600)
  assert.equal(h.limitEvents().length, 1)

  // Focus snapshot surfaces the validated usageLimit object.
  const snap = h.controller.focusSnapshot()
  assert.ok(typesExports.validPageUsageLimit(snap.usageLimit))
  assert.equal(snap.usageLimit.message, 'You are out of free messages until 3:10 AM')
  assert.equal(snap.usageLimit.resetLabel, '3:10 AM')
})

test('merges sibling reset line and supports English/Chinese Claude limit variants', () => {
  const cases = [
    {
      nodes: [el('div', {}, [el('div', {}, ['You are ', el('strong', {}, 'out of free messages')]), el('div', {}, 'until 3:10 AM')])],
      resetLabel: '3:10 AM'
    },
    {
      nodes: [el('p', {}, 'You’re out of free messages until 4:15 p.m.')],
      resetLabel: '4:15 p.m.'
    },
    {
      nodes: [el('p', {}, "You've reached your 5-hour limit. Resets at 6:00 PM.")],
      resetLabel: '6:00 PM'
    },
    {
      nodes: [el('p', {}, 'Your free message limit resets in 2 hours')],
      resetLabel: 'in 2 hours'
    },
    {
      nodes: [el('p', {}, "You've hit your weekly limit · resets Tue 9:00 AM")],
      resetLabel: 'Tue 9:00 AM'
    },
    {
      nodes: [el('p', {}, '您的免费消息已用完，将于 3:10 恢复')],
      resetLabel: '3:10'
    },
    {
      nodes: [el('p', {}, 'You are out of free messages. Try again after upgrading to Pro.')],
      resetLabel: undefined
    }
  ]

  for (const item of cases) {
    const h = createHarness(item.nodes)
    h.flushTimers(600)
    const event = h.limitEvents().at(-1)
    assert.ok(event && event.usageLimitActive === true)
    assert.equal(event.usageLimitResetLabel, item.resetLabel)
  }
})

test('ignores upsells, remaining counters, hidden nodes, messages, editors, code, and navigation', () => {
  const hidden = el('div', {}, 'You are out of free messages until 3:10 AM')
  hidden.rendered = false
  const h = createHarness([
    el('header', {}, 'You are out of free messages until 3:10 AM'),
    el('nav', {}, [el('a', { href: '/chat/123' }, 'You are out of free messages until 3:10 AM')]),
    el('aside', {}, 'You are out of free messages until 3:10 AM'),
    el('div', { 'data-testid': 'assistant-message' }, 'You are out of free messages until 3:10 AM'),
    el('div', { 'data-testid': 'user-message' }, 'You are out of free messages until 3:10 AM'),
    el('div', { class: 'group/message-row ms-auto' }, 'You are out of free messages until 3:10 AM'),
    el('div', { contenteditable: 'true', 'data-testid': 'chat-input' }, 'You are out of free messages until 3:10 AM'),
    el('pre', {}, [el('code', {}, 'You are out of free messages until 3:10 AM')]),
    el('blockquote', {}, 'You are out of free messages until 3:10 AM'),
    el('div', { 'aria-hidden': 'true' }, 'You are out of free messages until 3:10 AM'),
    hidden,
    el('div', {}, 'Free plan · Upgrade'),
    el('div', {}, 'Keep chatting now with Pro · $20 billed monthly · Cancel anytime'),
    el('div', {}, '3 free messages remaining')
  ])
  h.flushTimers(600)
  assert.equal(h.limitEvents().length, 0)
  assert.equal(h.controller.focusSnapshot().usageLimit, null)
})

test('preserves detectedAt across SPA path change and emits clear event when banner disappears', () => {
  const h = createHarness([el('p', {}, 'You are out of free messages until 3:10 AM')])
  h.flushTimers(600)
  const first = h.controller.focusSnapshot().usageLimit
  assert.ok(first)

  h.advance(10_000)
  h.navigate('/new')
  h.mutate()
  h.flushTimers(600)
  const second = h.controller.focusSnapshot().usageLimit
  assert.equal(second.path, '/new')
  assert.equal(second.detectedAt, first.detectedAt)
  assert.equal(h.limitEvents().length, 2)

  h.replaceNodes([])
  h.mutate()
  h.flushTimers(600)
  const cleared = h.limitEvents().at(-1)
  assert.equal(cleared.usageLimitActive, false)
  assert.equal(h.controller.focusSnapshot().usageLimit, null)
})

test('sendRaw emits usage-limit before send-failed when send button stays disabled', async () => {
  const sendButton = el('button', { 'data-testid': 'chat-input-send', 'aria-label': 'Send message' }, '↑')
  sendButton.disabled = true
  const composer = el('div', { contenteditable: 'true', 'data-testid': 'chat-input' }, '')
  const h = createHarness([
    el('p', {}, 'You are out of free messages until 3:10 AM'),
    composer,
    sendButton
  ])
  // Simulate immediate deadline expiry on the send loop before the 600ms debounce timer fires.
  const pending = h.controller.sendRaw('command output')
  h.advance(20_000)
  h.flushTimers()
  const outcome = await pending
  assert.equal(outcome, 'stuck')
  const limitIndex = h.events.findIndex(event => event.event === 'usage-limit' && event.usageLimitActive === true)
  const failIndex = h.events.findIndex(event => event.event === 'send-failed')
  assert.ok(limitIndex >= 0, 'expected usage-limit event')
  assert.ok(failIndex > limitIndex, 'usage-limit must arrive before send-failed')

  // Feed the actual page events into the main-process handler, including stale failures.
  const src = ts.createSourceFile('embed.ts', readFileSync(new URL('../src/main/embed.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
  const cls = src.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'ChatGptEmbed')
  const methods = ['handlePageReport', 'allowedPagePath', 'focusPage', 'completeTask', 'resetTaskPrompt'].map(name =>
    cls.members.find(member => member.name?.getText(src) === name).getText(src)).join('\n')
  const Embed = new Script(ts.transpileModule(`class Embed { ${methods} }; Embed`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 }
  }).outputText).runInNewContext({
    URL, INTERCEPTOR_LOG_TAG: '[cmd-terminal] ', console: { warn() {} }, supportsFocusView: () => true,
    normalizeGroupTurnToken: loadTsModule('../src/shared/group-chat.ts').normalizeGroupTurnToken,
    formatUsageLimitSummary: typesExports.formatUsageLimitSummary, writeReplyDiagnostic() {}, writePromptDiagnostic() {}
  })
  const limit = h.events[limitIndex], failed = h.events[failIndex], blocked = []
  let url = 'https://claude.ai' + limit.pagePath
  const contents = { getURL: () => url, isDestroyed: () => false }
  const embed = Object.assign(new Embed(), {
    platform: loadTsModule('../src/shared/platforms.ts').CLAUDE_PLATFORM,
    computerPageEpoch: 'epoch-1', taskPromptGeneration: 0, usageLimit: null,
    interceptor: { taskStartedAt: 1, taskFinishedAt: null },
    liveContents: () => contents, getInterceptorStatus: () => embed.interceptor, conversationIdAtUrl: () => null,
    clearPendingConversationReports() {}, installInterceptor() {}, publishState() {},
    handlers: { onInterceptor() {}, onUsageLimitBlocked: value => blocked.push(value) }
  })
  const report = event => embed.handlePageReport('[cmd-terminal] ' + JSON.stringify(event))
  report(limit)
  report({ ...failed, computerPageEpoch: 'old' })
  report({ ...failed, taskPromptGeneration: -1 })
  url = 'https://claude.ai/chat/other'
  report(failed)
  url = 'https://example.com' + limit.pagePath
  report(failed)
  assert.equal(embed.interceptor.taskFinishedAt, null)
  url = 'https://claude.ai' + limit.pagePath
  report(failed)
  report(failed)
  assert.notEqual(embed.interceptor.taskFinishedAt, null)
  assert.match(embed.interceptor.taskError, /Claude.*额度/)
  assert.deepEqual(blocked.map(value => value.resetLabel), ['3:10 AM'])
})

test('send-failed uses the new group scope, not the preceding group turn, except for raw results', () => {
  const h = createHarness([el('p', {}, 'You are out of free messages until 3:10 AM')])
  const path = '/chat/0a0b0793-3885-3a9b-8a13-3faad6be5a40'
  h.api.report({ event: 'user-message', submissionId: 'user:group:previous' })
  for (const [raw, scope, expected] of [
    [false, { group: true, token: 'current', path }, 'current'],
    [false, undefined, undefined],
    [true, undefined, 'previous']
  ]) {
    h.api.submitWithRetry('failed', 0, raw, null, 0, 0, 0, null, { scope, taskPromptGeneration: 0 })
    assert.equal(h.events.at(-1).event, 'send-failed')
    assert.equal(h.events.at(-1).groupTurnId, expected)
  }
})

test('validPageUsageLimit, formatUsageLimitSummary, and replyDiagnosticMetadata stay clean', () => {
  assert.equal(typesExports.formatUsageLimitSummary({ resetLabel: '3:10 AM' }), 'Claude 消息额度已用完（恢复时间：3:10 AM）')
  assert.equal(typesExports.formatUsageLimitSummary({}), 'Claude 消息额度已用完')
  assert.equal(typesExports.validPageUsageLimit({ message: '', path: '/chat/1', detectedAt: 1 }), false)
  assert.equal(typesExports.validPageUsageLimit({ message: 'Out of free messages', path: 'bad', detectedAt: 1 }), false)

  const meta = replyDiagnosticMetadata('claude', {
    event: 'usage-limit',
    usageLimitActive: true,
    usageLimitMessage: 'You are out of free messages until 3:10 AM',
    usageLimitResetLabel: '3:10 AM'
  }, { viewId: 1, conversationId: '0a0b0793-3885-3a9b-8a13-3faad6be5a40', mainPendingQuestion: false })
  assert.deepEqual(JSON.parse(JSON.stringify(meta)), {
    platformId: 'claude',
    event: 'usage-limit',
    viewId: 1,
    conversationId: '0a0b0793-3885-3a9b-8a13-3faad6be5a40',
    mainPendingQuestion: false,
    usageLimitActive: true
  })
})

test('detects AI Studio daily limit upgrade banner and extracts reset window', () => {
  const bannerText = "You've reached your Google AI Pro daily limit for this model (resets in 2 hours, 30 minutes). You can switch to another model, wait for it to reset, upgrade to Google AI Ultra, or link an API key to continue."
  const h = createHarness([
    el('div', { class: 'quota-banner' }, [
      el('div', {}, 'Upgrade to go further with Gemini'),
      el('p', {}, [el('span', { 'aria-hidden': 'true' }, 'error'), bannerText]),
      el('div', {}, [el('button', {}, 'Continue to upgrade'), el('button', {}, 'Link API key')])
    ])
  ], AISTUDIO_PAGE)
  h.navigate('/prompts/1217Bs8nUl7DbWG820h6PW5zuk19rF0Dr')
  h.flushTimers(600)
  const [event] = h.limitEvents()
  assert.ok(event)
  assert.equal(event.usageLimitActive, true)
  assert.equal(event.usageLimitMessage, bannerText)
  assert.equal(event.usageLimitResetLabel, 'in 2 hours, 30 minutes')
  assert.equal(typesExports.validPageUsageLimit(h.controller.focusSnapshot().usageLimit), true)
  assert.equal(
    typesExports.formatUsageLimitSummary(h.controller.focusSnapshot().usageLimit, 'AI Studio'),
    'AI Studio 消息额度已用完（恢复时间：in 2 hours, 30 minutes）'
  )
})

test('AI Studio usage-limit ignores chat turns, composer drafts, history links, menus, and plain upsells', () => {
  const h = createHarness([
    el('ms-chat-turn', {}, [el('div', { class: 'model-error' }, "You've reached your rate limit. Please try again later.")]),
    el('ms-prompt-media', {}, "You've reached your rate limit."),
    el('ms-prompt-box-tools', {}, 'quota exceeded'),
    el('ms-horizontal-scroll', {}, 'quota exceeded'),
    el('ms-model-carousel', {}, 'quota exceeded'),
    el('nav', {}, [el('a', { href: '/prompts/1217Bs8nUl7DbWG820h6PW5zuk19rF0Dr' }, "You've reached your Google AI Pro daily limit")]),
    el('textarea', {}, "You've reached your rate limit."),
    el('pre', {}, [el('code', {}, 'quota exceeded')]),
    el('div', {}, 'Upgrade to go further with Gemini')
  ], AISTUDIO_PAGE)
  h.navigate('/prompts/1217Bs8nUl7DbWG820h6PW5zuk19rF0Dr')
  h.flushTimers(600)
  assert.equal(h.limitEvents().length, 0)
  assert.equal(h.controller.focusSnapshot().usageLimit, null)
})

test('detects Claude banner inside display:contents wrappers, inline tooltip button, zero-width chars, and composer fieldset chrome', () => {
  // 1. Ancestor with Tailwind `display: contents` (getClientRects() === []) + inline tooltip button on `messages`
  //    with no surrounding whitespace, matching the live "You are out of free messages until tomorrow at 12:20 AM" banner.
  const contentsAncestor = el('div', { class: 'contents' }, [
    el('div', { class: 'banner' }, [
      el('p', {}, [
        el('span', {}, 'You are out of free'),
        el('button', {}, 'messages'),
        el('span', {}, 'until\u200B tomorrow at 12:20 AM')
      ]),
      el('button', {}, 'Upgrade')
    ])
  ])
  contentsAncestor.computedStyle = { display: 'contents' }
  const h1 = createHarness([contentsAncestor])
  h1.flushTimers(600)
  const [e1] = h1.limitEvents()
  assert.ok(e1 && e1.usageLimitActive === true, 'expected banner under display:contents ancestor to be detected')
  assert.equal(e1.usageLimitResetLabel, 'tomorrow at 12:20 AM')
  assert.equal(
    typesExports.formatUsageLimitSummary({ resetLabel: e1.usageLimitResetLabel }, 'Claude'),
    'Claude 消息额度已用完（恢复时间：tomorrow at 12:20 AM）'
  )

  // 2. Banner element itself has display: contents while wrapping visible children.
  const contentsBanner = el('div', { class: 'contents' }, [
    'You are out of free ',
    el('button', {}, 'messages'),
    ' until tomorrow at 12:20 AM'
  ])
  contentsBanner.computedStyle = { display: 'contents' }
  const h2 = createHarness([contentsBanner])
  h2.flushTimers(600)
  const [e2] = h2.limitEvents()
  assert.ok(e2 && e2.usageLimitActive === true, 'expected display:contents banner node itself to be detected')
  assert.equal(e2.usageLimitResetLabel, 'tomorrow at 12:20 AM')

  // 3. Semantic <aside>/<header> inside the composer <fieldset> is detected, while top-level <aside>/<header> stay ignored.
  const composerFieldset = el('fieldset', {}, [
    el('aside', {}, [
      el('span', {}, 'You are out of free messages until tomorrow at 12:20 AM'),
      el('button', {}, 'Upgrade')
    ]),
    el('div', { contenteditable: 'true', 'data-testid': 'chat-input' }, '')
  ])
  const h3 = createHarness([composerFieldset])
  h3.flushTimers(600)
  const [e3] = h3.limitEvents()
  assert.ok(e3 && e3.usageLimitActive === true, 'expected composer-fieldset aside banner to be detected')
  assert.equal(e3.usageLimitResetLabel, 'tomorrow at 12:20 AM')

  // 4. Hidden display:none ancestor still suppresses detection.
  const hiddenAncestor = el('div', {}, [el('p', {}, 'You are out of free messages until tomorrow at 12:20 AM')])
  hiddenAncestor.computedStyle = { display: 'none' }
  const h4 = createHarness([hiddenAncestor])
  h4.flushTimers(600)
  assert.equal(h4.limitEvents().length, 0)
})

test('sendRaw fails fast after graceUntil when usage-limit banner is visible and send button stays disabled', async () => {
  const sendButton = el('button', { 'data-testid': 'chat-input-send', 'aria-label': 'Send message' }, '↑')
  sendButton.disabled = true
  const composer = el('div', { contenteditable: 'true', 'data-testid': 'chat-input' }, '')
  const wrapper = el('div', { class: 'contents' }, [
    el('div', {}, 'You are out of free messages until tomorrow at 12:20 AM'),
    composer,
    sendButton
  ])
  wrapper.computedStyle = { display: 'contents' }
  const h = createHarness([wrapper])
  const pending = h.controller.sendRaw('command output')
  // Advance past SEND_BUTTON_GRACE_MS (700ms) but well below SEND_TIMEOUT_MS (10,000ms).
  h.advance(800)
  h.flushTimers(80)
  const outcome = await pending
  assert.equal(outcome, 'stuck')
  const limitIndex = h.events.findIndex(event => event.event === 'usage-limit' && event.usageLimitActive === true)
  const failIndex = h.events.findIndex(event => event.event === 'send-failed')
  assert.ok(limitIndex >= 0, 'expected usage-limit event on fast-fail')
  assert.ok(failIndex > limitIndex, 'usage-limit must arrive before send-failed')
  assert.equal(h.events[failIndex].usageLimitActive, true)
})

test('replyDiagnosticMetadata logs send-failed usage-limit metadata without leaking DOM or composer text', () => {
  const meta = replyDiagnosticMetadata('claude', {
    event: 'send-failed',
    text: 'secret command output that must never be logged',
    composerLeft: 'secret composer draft',
    sendButtonFound: true,
    sendButtonDisabled: true,
    usageLimitActive: false,
    usageLimitMissReason: 'ignored-aside'
  }, { viewId: 5, conversationId: '8fc78ccc-8efd-3a36-b66f-ddd8dca1ad8a', mainPendingQuestion: false })
  const serialized = JSON.stringify(meta)
  assert.equal(meta.sendButtonFound, true)
  assert.equal(meta.sendButtonDisabled, true)
  assert.equal(meta.usageLimitActive, false)
  assert.equal(meta.usageLimitMissReason, 'ignored-aside')
  assert.doesNotMatch(serialized, /secret/)
  assert.equal('composerLeft' in meta, false)
})
