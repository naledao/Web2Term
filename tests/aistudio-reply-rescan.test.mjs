// Offline regression tests for delayed `innerText` visibility in `send-interceptor.js`.
// Uses synthetic DOM nodes and timers in a VM; no Electron, network, or real session data.
// Run from the repository root: node --test tests/aistudio-reply-rescan.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const interceptorSource = readFileSync(new URL('../src/main/injected/send-interceptor.js', import.meta.url), 'utf8')
const fixtureHook = 'window[STATE_KEY] = {'
assert.equal(interceptorSource.split(fixtureHook).length, 2)
const instrumentedInterceptor = interceptorSource.replace(fixtureHook,
  'window.__rescanFixture = { report, setReplyWaiting, state };\n' + fixtureHook)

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
const { AISTUDIO_PAGE } = platformExports

function splitTopLevel(input, separator) {
  const parts = []
  let depth = 0
  let start = 0
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]
    if (ch === '(' || ch === '[') depth += 1
    else if (ch === ')' || ch === ']') depth -= 1
    else if (depth === 0 && ch === separator) {
      parts.push(input.slice(start, i).trim())
      start = i + 1
    }
  }
  parts.push(input.slice(start).trim())
  return parts
}

function splitTopLevelChild(input) {
  let depth = 0
  for (let i = input.length - 1; i >= 2; i -= 1) {
    const ch = input[i]
    if (ch === ')' || ch === ']') depth += 1
    else if (ch === '(' || ch === '[') depth -= 1
    else if (depth === 0 && input.slice(i - 2, i + 1) === ' > ') {
      return [input.slice(0, i - 2).trim(), input.slice(i + 1).trim()]
    }
  }
  return null
}

function extractHasClauses(selector) {
  const clauses = []
  let rest = ''
  for (let i = 0; i < selector.length;) {
    if (selector.startsWith(':has(', i)) {
      let depth = 1
      let j = i + 5
      while (j < selector.length && depth > 0) {
        if (selector[j] === '(') depth += 1
        else if (selector[j] === ')') depth -= 1
        j += 1
      }
      clauses.push(selector.slice(i + 5, j - 1).trim())
      i = j
      continue
    }
    rest += selector[i]
    i += 1
  }
  return { base: rest.trim(), has: clauses }
}

class ElementFixture {
  nodeType = 1
  isConnected = true
  parentElement = null
  position = 0
  rendered = true
  overrideInnerText = null

  constructor(tag, attributes = {}, content = []) {
    this.tagName = tag.toUpperCase()
    this.attributes = attributes
    this.childNodes = (Array.isArray(content) ? content : [content]).map((child) =>
      typeof child === 'string' ? { nodeType: 3, nodeValue: child } : child
    )
    for (const child of this.childNodes) child.parentElement = this
  }

  get className() { return this.attributes.class || '' }
  get children() { return this.childNodes.filter((child) => child.nodeType === 1) }
  get textContent() { return this.childNodes.map((child) => child.nodeType === 3 ? child.nodeValue : child.textContent).join('') }
  get innerText() {
    if (this.overrideInnerText !== null) return this.overrideInnerText
    return this.childNodes.map((child) => child.nodeType === 3 ? child.nodeValue : child.innerText).join('')
  }
  getAttribute(name) { return this.attributes[name] ?? null }
  getClientRects() {
    for (let node = this; node; node = node.parentElement) if (!node.rendered) return []
    return [{}]
  }
  compareDocumentPosition(other) { return this.position < other.position ? 4 : this.position > other.position ? 2 : 0 }
  getBoundingClientRect() { return { left: 0, top: this.position * 10, width: 10, height: 10 } }

  matches(selector) {
    const trimmed = selector.trim()
    const branches = splitTopLevel(trimmed, ',')
    if (branches.length > 1) return branches.some((part) => this.matches(part))

    const childSplit = splitTopLevelChild(trimmed)
    if (childSplit) return this.matches(childSplit[1]) && !!this.parentElement?.matches(childSplit[0])

    const { base, has } = extractHasClauses(trimmed)
    if (has.length > 0) {
      if (base && !this.matches(base)) return false
      return has.every((inner) => this.querySelectorAll(inner).length > 0)
    }

    const parts = base.split(/\s+/).filter(Boolean)
    if (parts.length > 1) {
      if (!this.matches(parts[parts.length - 1])) return false
      const ancestorSelector = parts.slice(0, -1).join(' ')
      for (let node = this.parentElement; node; node = node.parentElement) {
        if (node.matches(ancestorSelector)) return true
      }
      return false
    }

    const compound = [...base.matchAll(/\[([\w-]+)(?:([*^$]?=)"([^"]*)")?\]/g)]
    if (compound.length > 0) {
      const tagAndClasses = base.replace(/\[[^\]]+\]/g, '').trim()
      if (tagAndClasses && !this.matches(tagAndClasses)) return false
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

    if (/^[a-z0-9-]+(?:\.[\w-]+)+$/i.test(base)) {
      const [tag, ...classes] = base.split('.')
      return this.tagName.toLowerCase() === tag.toLowerCase() &&
        classes.every((name) => this.className.split(/\s+/).includes(name))
    }
    if (/^\.[\w-]+$/.test(base)) return this.className.split(/\s+/).includes(base.slice(1))
    return /^[a-z0-9-]+$/i.test(base) && this.tagName.toLowerCase() === base.toLowerCase()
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

const el = (tag, attributes = {}, content = []) => new ElementFixture(tag, attributes, content)

function aiStudioCodeTurn(id, jsonText, initiallyHiddenInnerText = true) {
  const code = el('code', {}, jsonText)
  const pre = el('pre', {}, [code])
  const textChunk = el('ms-text-chunk', {}, [pre])
  if (initiallyHiddenInnerText) pre.overrideInnerText = ''
  const turn = el('ms-chat-turn', { id }, [
    el('div', { 'data-turn-role': 'Model' }, [
      el('div', {}, 'Model'),
      el('ms-prompt-chunk', {}, [textChunk]),
      el('div', {}, 'code JSON download content_copy')
    ])
  ])
  return { turn, pre, textChunk }
}

function createFixture(nodes) {
  const events = []
  const timers = new Map()
  let timerSerial = 0
  let notifyMutation
  let now = 1_000_000
  const composer = el('ms-prompt-box', {}, [el('textarea', {})])
  const body = el('body', {}, [...nodes, composer])
  const window = {}
  const location = { pathname: '/prompts/offline-fixture' }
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
  class FakeDate extends Date {
    static now() { return now }
  }
  new Script(instrumentedInterceptor).runInNewContext({
    window,
    document,
    Date: FakeDate,
    location,
    Element: ElementFixture,
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_POSITION_FOLLOWING: 4, DOCUMENT_POSITION_PRECEDING: 2 },
    MutationObserver: class {
      constructor(callback) { notifyMutation = callback }
      observe() {}
    },
    getComputedStyle: () => ({ visibility: 'visible' }),
    setTimeout(callback, delay) {
      const id = ++timerSerial
      timers.set(id, { callback, delay })
      return id
    },
    clearTimeout(id) { timers.delete(id) },
    console: {
      log(line) {
        events.push(JSON.parse(line.slice('[cmd-terminal] '.length)))
      }
    }
  })
  const controller = window.__cmdTerminalInterceptor
  controller.configure({ enabled: true, page: AISTUDIO_PAGE })

  const isRescanTimer = (timer) => timer.callback.name !== 'replyWatchdog' && timer.callback.name !== 'syncRenderedAssistantHistory'
  const pendingRescans = () => [...timers.values()].filter(isRescanTimer)
  const fireNextRescan = () => {
    const entry = [...timers.entries()].find(([, timer]) => isRescanTimer(timer))
    assert.ok(entry, 'expected a pending rescan timer')
    const [id, timer] = entry
    timers.delete(id)
    now += timer.delay
    timer.callback()
    return timer.delay
  }

  return {
    events,
    controller,
    confirmResult() {
      window.__rescanFixture.state.taskActive = true
      window.__rescanFixture.state.replyActionDetected = false
      window.__rescanFixture.setReplyWaiting(++now, 'result-sent')
    },
    triggerMutationAndSettle() {
      notifyMutation()
      const entry = [...timers.entries()].find(([, timer]) => timer.delay === 800 && isRescanTimer(timer))
      assert.ok(entry, 'expected settle timer after mutation')
      const [id, timer] = entry
      timers.delete(id)
      now += timer.delay
      timer.callback()
    },
    replaceNodes(next) {
      body.childNodes = [...next, composer]
      for (const node of body.childNodes) node.parentElement = body
    },
    pendingRescans,
    fireNextRescan,
    scans: () => events.filter((event) => event.event === 'scan'),
    readFilesEvents: () => events.filter((event) => event.event === 'read-files'),
    commandEvents: () => events.filter((event) => event.event === 'command')
  }
}

test('rescans and dispatches read-files when innerText recovers without DOM mutation', () => {
  const payload = JSON.stringify({
    type: 'read_files',
    files: [{ path: 'C:\\codes\\demo\\App.java' }],
    description: '读取示例文件'
  })
  const { turn, pre } = aiStudioCodeTurn('turn-read-files-1', payload, true)
  const f = createFixture([turn])
  f.confirmResult()

  f.triggerMutationAndSettle()
  assert.equal(f.readFilesEvents().length, 0)
  assert.equal(f.scans().at(-1).emptyTextRetry, 1)
  assert.deepEqual(f.pendingRescans().map((timer) => timer.delay), [400])

  // Simulate innerText becoming readable with zero DOM mutations.
  pre.overrideInnerText = null
  const delay = f.fireNextRescan()
  assert.equal(delay, 400)
  assert.equal(f.readFilesEvents().length, 1)
  assert.equal(f.readFilesEvents()[0].messageId, 'turn-read-files-1')
  assert.equal(f.pendingRescans().length, 0)
})

test('rescans and dispatches command when innerText recovers without DOM mutation', () => {
  const payload = JSON.stringify({
    command: 'git status -s',
    description: '检查工作区状态'
  })
  const { turn, pre } = aiStudioCodeTurn('turn-command-1', payload, true)
  const f = createFixture([turn])
  f.confirmResult()

  f.triggerMutationAndSettle()
  assert.equal(f.commandEvents().length, 0)
  assert.equal(f.scans().at(-1).emptyTextRetry, 1)

  pre.overrideInnerText = null
  f.fireNextRescan()
  assert.equal(f.commandEvents().length, 1)
  assert.equal(f.commandEvents()[0].command, 'git status -s')
  assert.equal(f.pendingRescans().length, 0)
})

test('stops retrying after bounded backoff and resets budget on the next reply wait', () => {
  const payload = JSON.stringify({
    type: 'read_files',
    files: [{ path: 'C:\\codes\\demo\\Hidden.java' }],
    description: '读取隐藏文件'
  })
  const { turn } = aiStudioCodeTurn('turn-stuck-1', payload, true)
  const f = createFixture([turn])
  f.confirmResult()

  f.triggerMutationAndSettle()
  const delays = []
  while (f.pendingRescans().length > 0) delays.push(f.fireNextRescan())
  assert.deepEqual(delays, [400, 600, 800, 1200, 2000, 3000, 5000, 8000])
  assert.equal(f.readFilesEvents().length, 0)

  // A new confirmed send starts a fresh retry budget.
  f.confirmResult()
  f.triggerMutationAndSettle()
  assert.deepEqual(f.pendingRescans().map((timer) => timer.delay), [400])
})

test('does not schedule empty-text retries when idle or when textContent is empty', () => {
  const payload = JSON.stringify({ type: 'read_files', files: [{ path: 'C:\\codes\\demo\\A.java' }] })
  const { turn } = aiStudioCodeTurn('turn-idle-1', payload, true)
  const idleFixture = createFixture([turn])
  idleFixture.triggerMutationAndSettle()
  assert.equal(idleFixture.pendingRescans().length, 0)

  const emptyTurn = aiStudioCodeTurn('turn-blank-1', '   \n  ', true).turn
  const blankFixture = createFixture([emptyTurn])
  blankFixture.confirmResult()
  blankFixture.triggerMutationAndSettle()
  assert.equal(blankFixture.pendingRescans().length, 0)
})
