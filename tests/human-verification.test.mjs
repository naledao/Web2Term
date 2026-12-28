// Offline regression tests for DeepSeek human-verification / CAPTCHA popup detection and privacy.
// No Electron, browser session, network or shell.
// Run: node --test tests/human-verification.test.mjs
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
const { AISTUDIO_PAGE, DEEPSEEK_PAGE, CLAUDE_PAGE } = loadTsModule('../src/shared/platforms.ts')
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
  rendered = true
  style = {}
  rect = { left: 100, top: 80, right: 500, bottom: 540, width: 400, height: 460 }

  constructor(tag, attributes = {}, content = [], options = {}) {
    this.tagName = tag.toUpperCase()
    this.attributes = attributes
    this.style = options.style ?? {}
    if (options.rect) this.rect = options.rect
    if (options.rendered === false) this.rendered = false
    this.childNodes = (Array.isArray(content) ? content : [content]).map(child =>
      typeof child === 'string' ? { nodeType: 3, nodeValue: child, parentElement: this } : child
    )
    for (const child of this.childNodes) child.parentElement = this
  }

  get className() { return this.attributes.class || '' }
  get src() { return this.attributes.src || '' }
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
  hasAttribute(name) { return Object.hasOwn(this.attributes, name) }
  getAttribute(name) { return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null }
  getClientRects() {
    for (let node = this; node; node = node.parentElement) if (!node.rendered) return []
    return [{}]
  }
  getBoundingClientRect() { return this.rect }
  descendants() { return this.children.flatMap(child => [child, ...child.descendants()]) }
  matches(selector) {
    if (selector.includes(',')) return selector.split(',').some(part => this.matches(part.trim()))
    const trimmed = selector.trim()
    const compound = trimmed.match(/(?:^[a-z][a-z0-9-]*|\.[a-z0-9_-]+|\[[^\]]+\])/gi)
    if (!compound || compound.join('') !== trimmed) return false
    return compound.every(part => {
      if (/^[a-z][a-z0-9-]*$/i.test(part)) return this.tagName.toLowerCase() === part.toLowerCase()
      if (part.startsWith('.')) return this.className.split(/\s+/).includes(part.slice(1))
      const match = /^\[([\w-]+)(?:([*^$~]?=)"([^"]*)"(?:\s+([iI]))?)?\]$/.exec(part)
      if (!match) return false
      const [, attr, op, rawExpected, flag] = match
      const rawActual = this.getAttribute(attr)
      if (rawActual === null) return false
      if (!op) return true
      const actual = flag ? rawActual.toLowerCase() : rawActual
      const expected = flag ? rawExpected.toLowerCase() : rawExpected
      if (op === '=') return actual === expected
      if (op === '*=') return actual.includes(expected)
      if (op === '^=') return actual.startsWith(expected)
      if (op === '$=') return actual.endsWith(expected)
      if (op === '~=') return actual.split(/\s+/).includes(expected)
      return false
    })
  }
  closest(selector) {
    for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node
    return null
  }
  querySelectorAll(selector) {
    return this.descendants().filter(node => node.matches(selector))
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null
  }
}

function el(tag, attrs, content, options) {
  return new ElementFixture(tag, attrs, content, options)
}

function createHarness({ children = [], page = DEEPSEEK_PAGE, pathname = '/a/chat/s/3fe83bdb-6907-4322-b05e-30759a49c776', innerWidth = 1280, innerHeight = 800 } = {}) {
  const reports = []
  const intervals = []
  const timeouts = []
  let body = el('body', {}, children)
  const document = {
    body,
    documentElement: el('html', {}, [body]),
    addEventListener() {},
    removeEventListener() {},
    querySelectorAll: selector => body.querySelectorAll(selector),
    querySelector: selector => body.querySelector(selector)
  }
  const location = { origin: 'https://chat.deepseek.com', pathname, href: `https://chat.deepseek.com${pathname}` }
  const window = {
    location,
    document,
    innerWidth,
    innerHeight,
    MutationObserver: class { observe() {} disconnect() {} },
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle: node => node?.style ?? {}
  }
  const consoleMock = {
    log(...args) {
      const line = String(args[0] ?? '')
      if (line.startsWith('[cmd-terminal] ')) reports.push(JSON.parse(line.slice('[cmd-terminal] '.length)))
    },
    warn() {},
    info() {}
  }
  const setTimeoutMock = (fn, ms) => {
    const id = timeouts.length + 1
    timeouts.push({ id, fn, ms, cancelled: false })
    return id
  }
  const clearTimeoutMock = id => {
    const item = timeouts.find(t => t.id === id)
    if (item) item.cancelled = true
  }
  const setIntervalMock = (fn, ms) => {
    const id = intervals.length + 1
    intervals.push({ id, fn, ms, cancelled: false })
    return id
  }
  const clearIntervalMock = id => {
    const item = intervals.find(t => t.id === id)
    if (item) item.cancelled = true
  }
  new Script(interceptorSource).runInNewContext({
    window,
    document,
    location,
    navigator: { userAgent: 'Mozilla/5.0' },
    console: consoleMock,
    MutationObserver: window.MutationObserver,
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3 },
    Element: ElementFixture,
    HTMLElement: ElementFixture,
    Event: class { constructor(type) { this.type = type } },
    KeyboardEvent: class {},
    MouseEvent: class {},
    PointerEvent: class {},
    URL,
    Date,
    Math,
    JSON,
    Set,
    Map,
    RegExp,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Promise,
    Error,
    setTimeout: setTimeoutMock,
    clearTimeout: clearTimeoutMock,
    setInterval: setIntervalMock,
    clearInterval: clearIntervalMock,
    requestAnimationFrame: fn => setTimeoutMock(fn, 16),
    cancelAnimationFrame: clearTimeoutMock,
    getComputedStyle: window.getComputedStyle
  })
  const interceptor = window.__cmdTerminalInterceptor
  interceptor.configure({ enabled: true, page, computerPageEpoch: 'epoch-1' })
  return {
    reports,
    intervals,
    timeouts,
    interceptor,
    setBodyChildren(nextChildren) {
      body = el('body', {}, nextChildren)
      document.body = body
    },
    runPoll() {
      for (const item of intervals) if (!item.cancelled) item.fn()
    },
    flushTimeouts() {
      for (const item of timeouts.splice(0)) if (!item.cancelled) item.fn()
    },
    humanVerificationEvents() {
      return reports.filter(item => item.event === 'human-verification')
    }
  }
}

test('validPageHumanVerification and formatHumanVerificationSummary validate shape', () => {
  assert.equal(typesExports.formatHumanVerificationSummary('DeepSeek'), 'DeepSeek 需要完成真人验证')
  assert.equal(typesExports.validPageHumanVerification({
    message: '请完成真人验证后继续',
    path: '/a/chat/s/3fe83bdb-6907-4322-b05e-30759a49c776',
    detectedAt: 1700000000000
  }), true)
  assert.equal(typesExports.validPageHumanVerification({ message: '', path: '/', detectedAt: 0 }), false)
  assert.equal(typesExports.validPageHumanVerification({ message: 'x', path: 'relative', detectedAt: 0 }), false)
  assert.equal(typesExports.validPageHumanVerification({ message: 'a'.repeat(161), path: '/', detectedAt: 0 }), false)
})

test('replyDiagnosticMetadata logs only boolean humanVerificationActive without text', () => {
  const details = replyDiagnosticMetadata('deepseek', {
    event: 'human-verification',
    humanVerificationActive: true,
    humanVerificationMessage: '请完成真人验证后继续',
    pagePath: '/a/chat/s/3fe83bdb-6907-4322-b05e-30759a49c776'
  }, { viewId: 1, conversationId: null, mainPendingQuestion: false })
  assert.equal(details.humanVerificationActive, true)
  assert.equal('humanVerificationMessage' in details, false)
  assert.equal('text' in details, false)
})

test('detects DeepSeek modal heading and clears once dismissed', () => {
  const h = createHarness({
    children: [
      el('div', { id: 'root' }, [el('div', { class: 'ds-message' }, ['正常对话内容'])]),
      el('div', { class: 'captcha-modal', style: { position: 'fixed', opacity: '1' } }, [
        el('div', { class: 'captcha-title' }, ['请完成真人验证后继续'])
      ])
    ]
  })
  h.flushTimeouts()
  assert.deepEqual(h.humanVerificationEvents().map(e => ({
    active: e.humanVerificationActive,
    message: e.humanVerificationMessage,
    epoch: e.computerPageEpoch
  })), [{
    active: true,
    message: '请完成真人验证后继续',
    epoch: 'epoch-1'
  }])

  // Remove the modal -> next poll reports cleared
  h.setBodyChildren([el('div', { id: 'root' }, [el('div', { class: 'ds-message' }, ['正常对话内容'])])])
  h.runPoll()
  assert.equal(h.humanVerificationEvents().at(-1).humanVerificationActive, false)
})

test('verification blocks unloading before the first poll and reconfiguration clears the previous rules', () => {
  const h = createHarness({ children: [el('div', { class: 'captcha-modal', style: { position: 'fixed' } }, [
    el('div', { class: 'captcha-title' }, ['请完成真人验证后继续'])
  ])] })
  assert.equal(h.interceptor.canUnloadPage(), false)
  assert.equal(h.interceptor.rendererThrottleProbeState().idle, false)
  h.interceptor.configure({ enabled: true, page: CLAUDE_PAGE, computerPageEpoch: 'epoch-2' })
  h.runPoll()
  h.flushTimeouts()
  assert.deepEqual(h.humanVerificationEvents().map(e => e.humanVerificationActive), [true, false])
  assert.ok(h.intervals.every(timer => timer.cancelled))
})

test('ignores verification phrases inside chat messages, markdown, composer, code, and sidebar links', () => {
  const h = createHarness({
    children: [
      el('div', { 'data-virtual-list-item-key': '1' }, [
        el('div', { class: 'ds-markdown' }, ['请完成真人验证后继续'])
      ]),
      el('div', { class: 'ds-message' }, ['Please complete the human verification to continue']),
      el('textarea', { placeholder: '输入' }, ['请完成真人验证后继续']),
      el('pre', {}, [el('code', {}, ['请完成真人验证后继续'])]),
      el('a', { href: '/a/chat/s/11111111-1111-1111-1111-111111111111' }, ['请完成真人验证后继续'])
    ]
  })
  h.flushTimeouts()
  h.runPoll()
  assert.equal(h.humanVerificationEvents().length, 0)
})

test('ignores hidden modal wrappers (aria-hidden, display none, visibility hidden, opacity 0)', () => {
  const h = createHarness({
    children: [
      el('div', { 'aria-hidden': 'true' }, [el('div', {}, ['请完成真人验证后继续'])]),
      el('div', {}, ['请完成真人验证后继续'], { style: { display: 'none' } }),
      el('div', {}, ['请完成真人验证后继续'], { style: { visibility: 'hidden' } }),
      el('div', {}, ['请完成真人验证后继续'], { style: { opacity: '0' } })
    ]
  })
  h.flushTimeouts()
  h.runPoll()
  assert.equal(h.humanVerificationEvents().length, 0)
})

test('detects visible hCaptcha challenge iframe and ignores invisible or off-screen iframes', () => {
  const hiddenH = createHarness({
    children: [
      el('iframe', {
        src: 'https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html#frame=challenge'
      }, [], { style: { visibility: 'hidden', opacity: '0', pointerEvents: 'none' } }),
      el('iframe', {
        src: 'https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html#frame=challenge'
      }, [], { rect: { left: -9999, top: -9999, right: -9599, bottom: -9539, width: 400, height: 460 } }),
      el('iframe', {
        src: 'https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html#frame=checkbox-invisible'
      }, [], { rect: { left: 1000, top: 700, right: 1256, bottom: 760, width: 256, height: 60 } }),
      el('iframe', {
        src: 'https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html#frame=checkbox'
      }, [], { rect: { left: 100, top: 100, right: 404, bottom: 178, width: 304, height: 78 } })
    ]
  })
  hiddenH.flushTimeouts()
  hiddenH.runPoll()
  assert.equal(hiddenH.humanVerificationEvents().length, 0)

  const visibleH = createHarness({
    children: [
      el('iframe', {
        src: 'https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html#frame=challenge',
        title: 'Main content of the hCaptcha challenge'
      }, [], { rect: { left: 440, top: 160, right: 840, bottom: 620, width: 400, height: 460 } })
    ]
  })
  visibleH.flushTimeouts()
  assert.equal(visibleH.humanVerificationEvents().length, 1)
  assert.equal(visibleH.humanVerificationEvents()[0].humanVerificationActive, true)
  assert.equal(visibleH.humanVerificationEvents()[0].humanVerificationMessage, DEEPSEEK_PAGE.humanVerification.defaultMessage)

  const dialogCheckboxH = createHarness({
    children: [
      el('div', { role: 'dialog', 'aria-modal': 'true' }, [
        el('iframe', {
          src: 'https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html#frame=checkbox'
        }, [], { rect: { left: 440, top: 300, right: 744, bottom: 378, width: 304, height: 78 } })
      ])
    ]
  })
  dialogCheckboxH.flushTimeouts()
  assert.equal(dialogCheckboxH.humanVerificationEvents().length, 1)
  assert.equal(dialogCheckboxH.humanVerificationEvents()[0].humanVerificationActive, true)
})

test('does not start poll or emit when platform has no humanVerification rules', () => {
  assert.equal(CLAUDE_PAGE.humanVerification, undefined)
  const h = createHarness({
    page: CLAUDE_PAGE,
    children: [el('div', {}, ['请完成真人验证后继续'])]
  })
  h.flushTimeouts()
  assert.equal(h.intervals.length, 0)
  assert.equal(h.humanVerificationEvents().length, 0)
})

test('detects English modal heading even when chat messages contain the same phrase', () => {
  const h = createHarness({
    children: [
      el('div', { 'data-virtual-list-item-key': '1' }, [
        el('div', { class: 'ds-markdown' }, ['Please complete the human verification to continue'])
      ]),
      el('div', { role: 'dialog', 'aria-modal': 'true' }, [
        el('span', {}, ['Please complete the ']),
        el('strong', {}, ['human verification']),
        el('span', {}, [' to continue'])
      ])
    ]
  })
  h.flushTimeouts()
  assert.equal(h.humanVerificationEvents().length, 1)
  assert.equal(h.humanVerificationEvents()[0].humanVerificationActive, true)
  assert.equal(h.humanVerificationEvents()[0].humanVerificationMessage, 'Please complete the human verification to continue')
})

test('detects AI Studio Welcome terms confirmation modal as kind=confirmation and clears on dismiss', () => {
  assert.equal(AISTUDIO_PAGE.humanVerification?.kind, 'confirmation')
  assert.equal(typesExports.formatHumanVerificationSummary('AI Studio', { kind: 'confirmation' }), 'AI Studio 需要手动确认弹窗')
  assert.equal(typesExports.humanVerificationLabels({ kind: 'confirmation' }).pill, '需确认弹窗')
  assert.equal(typesExports.validPageHumanVerification({
    message: AISTUDIO_PAGE.humanVerification.defaultMessage,
    path: '/prompts/1w7jG4YDalGAk70uVyCi6U9CSd0dNLYzA',
    detectedAt: Date.now(),
    kind: 'confirmation'
  }), true)
  assert.equal(typesExports.validPageHumanVerification({
    message: 'x',
    path: '/prompts/1w7jG4YDalGAk70uVyCi6U9CSd0dNLYzA',
    detectedAt: Date.now(),
    kind: 'unknown'
  }), false)

  const modal = el('div', { class: 'welcome-modal' }, [
    el('h2', {}, ['Welcome to AI Studio']),
    el('p', {}, ['Your Google AI plan includes access to the latest models and features in AI Studio, with higher rate limits to build with Gemini and more.']),
    el('p', {}, [
      'By clicking "Continue" you agree to the ',
      el('a', { href: 'https://ai.google.dev/gemini-api/terms' }, ['Gemini API Additional Terms of Service']),
      ' and the ',
      el('a', { href: 'https://policies.google.com/privacy' }, ['Google Privacy Policy']),
      '.'
    ]),
    el('button', {}, ['Continue'])
  ])
  const h = createHarness({
    page: AISTUDIO_PAGE,
    pathname: '/prompts/1w7jG4YDalGAk70uVyCi6U9CSd0dNLYzA',
    children: [modal]
  })
  h.flushTimeouts()
  assert.equal(h.humanVerificationEvents().length, 1)
  const event = h.humanVerificationEvents()[0]
  assert.deepEqual({
    event: event.event,
    humanVerificationActive: event.humanVerificationActive,
    humanVerificationMessage: event.humanVerificationMessage,
    humanVerificationKind: event.humanVerificationKind,
    pagePath: event.pagePath,
    computerPageEpoch: event.computerPageEpoch
  }, {
    event: 'human-verification',
    humanVerificationActive: true,
    humanVerificationMessage: AISTUDIO_PAGE.humanVerification.defaultMessage,
    humanVerificationKind: 'confirmation',
    pagePath: '/prompts/1w7jG4YDalGAk70uVyCi6U9CSd0dNLYzA',
    computerPageEpoch: 'epoch-1'
  })
  h.setBodyChildren([el('div', {}, ['normal workspace'])])
  h.runPoll()
  assert.equal(h.humanVerificationEvents().length, 2)
  assert.equal(h.humanVerificationEvents()[1].humanVerificationActive, false)

  // Heading alone triggers only inside a modal dialog container.
  const headingDialog = createHarness({
    page: AISTUDIO_PAGE,
    pathname: '/prompts/1w7jG4YDalGAk70uVyCi6U9CSd0dNLYzA',
    children: [el('mat-dialog-container', {}, [el('header', {}, [el('h2', {}, ['Welcome to AI Studio'])])])]
  })
  headingDialog.flushTimeouts()
  assert.equal(headingDialog.humanVerificationEvents().length, 1)
  assert.equal(headingDialog.humanVerificationEvents()[0].humanVerificationKind, 'confirmation')

  // Chinese terms confirmation modal also triggers.
  const zhTerms = createHarness({
    page: AISTUDIO_PAGE,
    pathname: '/prompts/1w7jG4YDalGAk70uVyCi6U9CSd0dNLYzA',
    children: [el('div', {}, [el('p', {}, ['点击“继续”即表示您同意 Gemini API 附加服务条款和 Google 隐私权政策。'])])]
  })
  zhTerms.flushTimeouts()
  assert.equal(zhTerms.humanVerificationEvents().length, 1)
  assert.equal(zhTerms.humanVerificationEvents()[0].humanVerificationKind, 'confirmation')

  // Never false-positive on chat messages, code blocks, editors, hidden elements, or plain non-dialog heading.
  const ignored = createHarness({
    page: AISTUDIO_PAGE,
    pathname: '/prompts/1w7jG4YDalGAk70uVyCi6U9CSd0dNLYzA',
    children: [
      el('div', {}, [el('h2', {}, ['Welcome to AI Studio'])]),
      el('ms-chat-turn', {}, [
        el('p', {}, ['By clicking "Continue" you agree to the Gemini API Additional Terms of Service and the Google Privacy Policy.'])
      ]),
      el('pre', {}, [el('code', {}, ['By clicking "Continue" you agree to the Gemini API Additional Terms of Service'])]),
      el('textarea', {}, ['By clicking "Continue" you agree to the Gemini API Additional Terms of Service']),
      el('div', { 'aria-hidden': 'true' }, [el('p', {}, ['By clicking "Continue" you agree to the Gemini API Additional Terms of Service'])])
    ]
  })
  ignored.flushTimeouts()
  assert.equal(ignored.humanVerificationEvents().length, 0)
})
