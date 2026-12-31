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
  'window.__rescanFixture = { report, setReplyWaiting, state, readComputerText };\n' + fixtureHook)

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

function aiStudioCodeCardTurn(id, jsonText, initiallyHiddenInnerText = true, header = 'code JSON download content_copy') {
  const code = el('code', {}, jsonText)
  const pre = el('pre', {}, [code])
  const textChunk = el('ms-text-chunk', {}, [
    el('mat-expansion-panel-header', { role: 'button' }, header),
    el('div', {}, [pre])
  ])
  if (initiallyHiddenInnerText) pre.overrideInnerText = ''
  const turn = el('ms-chat-turn', { id }, [
    el('div', { 'data-turn-role': 'Model' }, [
      el('div', {}, 'Model'),
      el('ms-prompt-chunk', {}, [textChunk])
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
    confirmGoal() {
      window.__rescanFixture.report({ event: 'user-message', text: '分析项目', submissionKind: 'goal' })
      window.__rescanFixture.state.taskActive = true
      window.__rescanFixture.state.replyActionDetected = false
      window.__rescanFixture.setReplyWaiting(++now, 'user-sent')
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
    fireDelay(delay) {
      const entry = [...timers.entries()].find(([, timer]) => isRescanTimer(timer) && timer.delay === delay && !/checkUsageLimit|checkHumanVerification/.test(String(timer.callback)))
      assert.ok(entry, `expected a pending ${delay}ms timer`)
      const [id, timer] = entry
      timers.delete(id)
      now += timer.delay
      timer.callback()
      return timer.delay
    },
    pendingRetryTimers: () => pendingRescans().filter((timer) => !/checkUsageLimit|checkHumanVerification/.test(String(timer.callback))),
    scans: () => events.filter((event) => event.event === 'scan'),
    readFilesEvents: () => events.filter((event) => event.event === 'read-files'),
    toolPromptReadEvents: () => events.filter((event) => event.event === 'tool-prompt-read'),
    assistantMessages: () => events.filter((event) => event.event === 'assistant-message'),
    taskFinishedEvents: () => events.filter((event) => event.event === 'task-finished'),
    commandEvents: () => events.filter((event) => event.event === 'command'),
    parseFailedEvents: () => events.filter((event) => event.event === 'parse-failed'),
    readComputerText: (node) => window.__rescanFixture.readComputerText(node)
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

test('retries and dispatches read_tool_prompt when AI Studio code-card header is visible before pre innerText', () => {
  const payload = JSON.stringify({ type: 'read_tool_prompt', tools: ['read_files'] })
  const { turn, pre } = aiStudioCodeCardTurn('turn-tool-prompt-card-1', payload, true)
  const f = createFixture([turn])
  f.confirmGoal()

  f.triggerMutationAndSettle()
  assert.equal(f.toolPromptReadEvents().length, 0)
  assert.equal(f.assistantMessages().length, 0)
  assert.equal(f.taskFinishedEvents().length, 0)
  assert.equal(f.scans().at(-1).emptyTextRetry, 1)
  assert.deepEqual(f.pendingRescans().map((timer) => timer.delay), [400])
  assert.equal(f.controller.focusSnapshot().reply.answer, '')

  assert.equal(f.fireNextRescan(), 400)
  assert.equal(f.toolPromptReadEvents().length, 0)
  assert.deepEqual(f.pendingRescans().map((timer) => timer.delay), [600])

  pre.overrideInnerText = null
  assert.equal(f.fireNextRescan(), 600)
  assert.equal(f.toolPromptReadEvents().length, 1)
  assert.equal(f.toolPromptReadEvents()[0].rawJson, payload)
  assert.equal(f.assistantMessages().length, 0)
  assert.equal(f.taskFinishedEvents().length, 0)
  assert.equal(f.controller.status().awaitingReplySince, 0)
})

test('retries and dispatches command inside AI Studio code card with visible header', () => {
  const payload = JSON.stringify({ command: 'Get-Content -LiteralPath App.java', description: '读取文件' })
  const { turn, pre } = aiStudioCodeCardTurn('turn-command-card-1', payload, true)
  const f = createFixture([turn])
  f.confirmGoal()

  f.triggerMutationAndSettle()
  assert.equal(f.commandEvents().length, 0)
  assert.equal(f.assistantMessages().length, 0)
  assert.deepEqual(f.pendingRescans().map((timer) => timer.delay), [400])

  pre.overrideInnerText = null
  f.fireNextRescan()
  assert.equal(f.commandEvents().length, 1)
  assert.equal(f.commandEvents()[0].command, 'Get-Content -LiteralPath App.java')
  assert.equal(f.assistantMessages().length, 0)
})

test('never settles unrendered protocol code card as assistant-message when retries exhaust', () => {
  const payload = JSON.stringify({ type: 'read_tool_prompt', tools: ['read_files'] })
  const { turn, pre } = aiStudioCodeCardTurn('turn-tool-prompt-exhausted-1', payload, true)
  const f = createFixture([turn])
  f.confirmGoal()

  f.triggerMutationAndSettle()
  const delays = []
  while (f.pendingRescans().length > 0) delays.push(f.fireNextRescan())
  assert.deepEqual(delays, [400, 600, 800, 1200, 2000, 3000, 5000, 8000, 250])
  assert.equal(f.assistantMessages().length, 0)
  assert.equal(f.taskFinishedEvents().length, 0)
  assert.equal(f.toolPromptReadEvents().length, 0)
  assert.notEqual(f.controller.status().awaitingReplySince, 0)

  // Recovering visibility later still dispatches the request cleanly.
  pre.overrideInnerText = null
  f.triggerMutationAndSettle()
  assert.equal(f.toolPromptReadEvents().length, 1)
  assert.equal(f.toolPromptReadEvents()[0].rawJson, payload)
})

test('settleAssistantReply defers when an unrendered protocol pre mounts during the 250ms settle window', () => {
  const payload = JSON.stringify({ type: 'read_tool_prompt', tools: ['read_files'] })
  const header = el('mat-expansion-panel-header', { role: 'button' }, 'code JSON download content_copy')
  const bodyWrap = el('div', {}, [])
  const textChunk = el('ms-text-chunk', {}, [header, bodyWrap])
  const turn = el('ms-chat-turn', { id: 'turn-late-pre-1' }, [
    el('div', { 'data-turn-role': 'Model' }, [
      el('div', {}, 'Model'),
      el('ms-prompt-chunk', {}, [textChunk])
    ])
  ])
  const f = createFixture([turn])
  f.confirmGoal()

  f.triggerMutationAndSettle()
  assert.deepEqual(f.pendingRescans().map((timer) => timer.delay), [250])

  const pre = el('pre', {}, [el('code', {}, payload)])
  pre.overrideInnerText = ''
  pre.parentElement = bodyWrap
  bodyWrap.childNodes.push(pre)

  assert.equal(f.fireNextRescan(), 250)
  assert.equal(f.assistantMessages().length, 0)
  assert.equal(f.taskFinishedEvents().length, 0)
  assert.deepEqual(f.pendingRescans().map((timer) => timer.delay), [400])

  pre.overrideInnerText = null
  assert.equal(f.fireNextRescan(), 400)
  assert.equal(f.toolPromptReadEvents().length, 1)
  assert.equal(f.toolPromptReadEvents()[0].rawJson, payload)
})

test('normal prose with quoted or non-protocol collapsed pre settles without waiting for retries', () => {
  const quotedPre = el('pre', {}, [el('code', {}, '{"command":"git status"}')])
  quotedPre.overrideInnerText = ''
  const configPre = el('pre', {}, [el('code', {}, '{"port":8080}')])
  configPre.overrideInnerText = ''
  const textChunk = el('ms-text-chunk', {}, [
    el('p', {}, '这是普通说明正文。'),
    el('blockquote', {}, [quotedPre]),
    configPre
  ])
  const turn = el('ms-chat-turn', { id: 'turn-prose-collapsed-1' }, [
    el('div', { 'data-turn-role': 'Model' }, [
      el('div', {}, 'Model'),
      el('ms-prompt-chunk', {}, [textChunk])
    ])
  ])
  const f = createFixture([turn])
  f.confirmGoal()

  f.triggerMutationAndSettle()
  assert.deepEqual(f.pendingRescans().map((timer) => timer.delay), [250])
  assert.equal(f.fireNextRescan(), 250)
  assert.equal(f.assistantMessages().length, 1)
  assert.match(f.assistantMessages()[0].text, /这是普通说明正文。/)
  assert.equal(f.taskFinishedEvents().length, 1)
  assert.equal(f.taskFinishedEvents()[0].completed, false)
})

function aiStudioCollapsedCodeCardTurn(id, jsonText, header = 'code JSON download content_copy expand_more', wrapAttrs = {}) {
  const code = el('code', {}, jsonText)
  const pre = el('pre', {}, [code])
  pre.overrideInnerText = ''
  pre.rendered = false
  const bodyWrap = el('div', wrapAttrs, [pre])
  bodyWrap.rendered = false
  const textChunk = el('ms-text-chunk', {}, [
    el('mat-expansion-panel-header', { role: 'button' }, header),
    bodyWrap
  ])
  const turn = el('ms-chat-turn', { id }, [
    el('div', { 'data-turn-role': 'Model' }, [
      el('div', {}, 'Model'),
      el('ms-prompt-chunk', {}, [textChunk])
    ])
  ])
  return { turn, pre, bodyWrap, textChunk }
}

test('dispatches valid command inside a collapsed AI Studio JSON code card without stalling', () => {
  const payload = JSON.stringify({ command: 'git status -s', description: '检查工作区', timeout_seconds: 30 })
  const { turn } = aiStudioCollapsedCodeCardTurn('turn-collapsed-cmd-1', payload)
  const f = createFixture([turn])
  f.confirmGoal()

  f.triggerMutationAndSettle()
  assert.equal(f.commandEvents().length, 1)
  assert.equal(f.commandEvents()[0].command, 'git status -s')
  assert.equal(f.commandEvents()[0].commandSource, 'code')
  assert.equal(f.assistantMessages().length, 0)
  assert.equal(f.pendingRetryTimers().length, 0)
})

test('reports parse-failed for malformed command JSON inside a collapsed AI Studio code card', () => {
  const broken = '{"command":"Write-Output \'a\'","description":invalid}'
  const { turn } = aiStudioCollapsedCodeCardTurn('turn-collapsed-bad-cmd-1', broken)
  const f = createFixture([turn])
  f.confirmGoal()

  f.triggerMutationAndSettle()
  assert.equal(f.commandEvents().length, 0)
  assert.equal(f.parseFailedEvents().length, 0)
  assert.equal(f.fireDelay(1000), 1000)
  assert.equal(f.parseFailedEvents().length, 1)
  assert.equal(f.parseFailedEvents()[0].commandSource, 'code')
  assert.equal(f.parseFailedEvents()[0].parseErrorCode, 'invalid-json')
  assert.equal(f.assistantMessages().length, 0)
})

test('dispatches read_tool_prompt and reads computer requests from collapsed AI Studio code cards', () => {
  const toolPayload = JSON.stringify({ type: 'read_tool_prompt', tools: ['read_files'] })
  const { turn: toolTurn } = aiStudioCollapsedCodeCardTurn('turn-collapsed-tool-1', toolPayload)
  const f = createFixture([toolTurn])
  f.confirmGoal()
  f.triggerMutationAndSettle()
  assert.equal(f.toolPromptReadEvents().length, 1)
  assert.equal(f.toolPromptReadEvents()[0].rawJson, toolPayload)

  const computerPayload = JSON.stringify({ type: 'computer', version: 1, action: 'list_windows' })
  const { turn: computerTurn } = aiStudioCollapsedCodeCardTurn('turn-collapsed-computer-1', computerPayload)
  const f2 = createFixture([computerTurn])
  assert.equal(f2.readComputerText(computerTurn), computerPayload)
})

test('ignores excluded collapsed pre elements and keeps waiting for partial stubs', () => {
  const payload = JSON.stringify({ command: 'git status', description: 'should not run' })
  for (const [label, turn, expectsProse] of [
    ['hidden', aiStudioCollapsedCodeCardTurn('turn-hidden-1', payload, undefined, { hidden: '' }).turn, false],
    ['aria-hidden', aiStudioCollapsedCodeCardTurn('turn-aria-1', payload, undefined, { 'aria-hidden': 'true' }).turn, false],
    ['blockquote', (() => {
      const pre = el('pre', {}, [el('code', {}, payload)])
      pre.overrideInnerText = ''
      pre.rendered = false
      return el('ms-chat-turn', { id: 'turn-quote-1' }, [
        el('div', { 'data-turn-role': 'Model' }, [
          el('ms-prompt-chunk', {}, [el('ms-text-chunk', {}, [el('p', {}, '说明'), el('blockquote', {}, [pre])])])
        ])
      ])
    })(), true],
    ['thought', (() => {
      const pre = el('pre', {}, [el('code', {}, payload)])
      pre.overrideInnerText = ''
      pre.rendered = false
      return el('ms-chat-turn', { id: 'turn-thought-1' }, [
        el('div', { 'data-turn-role': 'Model' }, [
          el('ms-thought-chunk', {}, [el('div', { class: 'thought-content' }, [pre])]),
          el('ms-prompt-chunk', {}, [el('ms-text-chunk', {}, [el('p', {}, '说明')])])
        ])
      ])
    })(), true]
  ]) {
    const f = createFixture([turn])
    f.confirmGoal()
    f.triggerMutationAndSettle()
    assert.equal(f.commandEvents().length, 0, label + ' must not dispatch')
    assert.equal(f.parseFailedEvents().length, 0, label + ' must not report parse-failed')
    assert.equal(f.fireDelay(250), 250, label + ' must settle normally')
    if (expectsProse) assert.equal(f.assistantMessages().length, 1, label + ' should settle as prose')
  }

  const { turn: partialTurn } = aiStudioCollapsedCodeCardTurn('turn-collapsed-partial-1', '{"comm')
  const fPartial = createFixture([partialTurn])
  fPartial.confirmGoal()
  fPartial.triggerMutationAndSettle()
  assert.equal(fPartial.commandEvents().length, 0)
  assert.equal(fPartial.parseFailedEvents().length, 0)
  assert.deepEqual(fPartial.pendingRetryTimers().map((timer) => timer.delay), [400])
})
