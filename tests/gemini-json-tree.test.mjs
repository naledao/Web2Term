// Offline regression tests for Gemini `json-yaml-tree-view` (`Tree` / loading skeleton)
// cards in `send-interceptor.js`, matching the DOM shapes measured by
// `tools/diag/gemini-json-tree-probe.cjs` (2026-12-20).
// Uses synthetic DOM nodes in a VM; no Electron, network, or real session data.
// Run from the repository root: node --test tests/gemini-json-tree.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const interceptorSource = readFileSync(new URL('../src/main/injected/send-interceptor.js', import.meta.url), 'utf8')
const fixtureHook = 'window[STATE_KEY] = {'
assert.equal(interceptorSource.split(fixtureHook).length, 2)
const instrumentedInterceptor = interceptorSource.replace(
  fixtureHook,
  'window.__geminiTreeFixture = { readReplyText, readCommandText, readComputerText, readMailNotificationText, readReplyMarkdown, checkForCommand, checkProjectNotesRead, geminiViewerCodeBlockOf, setReplyWaiting, state, report };\n' + fixtureHook
)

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
const { GEMINI_PAGE, AISTUDIO_PAGE } = platformExports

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
  get id() { return this.attributes.id || '' }
  get children() { return this.childNodes.filter((child) => child.nodeType === 1) }
  get textContent() { return this.childNodes.map((child) => child.nodeType === 3 ? child.nodeValue : child.textContent).join('') }
  get innerText() {
    if (this.overrideInnerText !== null) return this.overrideInnerText
    if (!this.rendered) return ''
    if (this.attributes.hidden !== undefined) return ''
    return this.childNodes.map((child) => child.nodeType === 3 ? child.nodeValue : child.innerText).join('')
  }
  getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null }
  hasAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attributes, name) }
  getClientRects() {
    for (let node = this; node; node = node.parentElement) {
      if (!node.rendered || node.attributes.hidden !== undefined) return []
    }
    return [{}]
  }
  compareDocumentPosition(other) { return this.position < other.position ? 4 : this.position > other.position ? 2 : 0 }
  getBoundingClientRect() { return { left: 0, top: this.position * 10, width: 100, height: 20 } }

  matches(selector) {
    const trimmed = selector.trim()
    const branches = splitTopLevel(trimmed, ',')
    if (branches.length > 1) return branches.some((part) => this.matches(part))

    const childSplit = splitTopLevelChild(trimmed)
    if (childSplit) return this.matches(childSplit[1]) && !!this.parentElement?.matches(childSplit[0])

    const parts = trimmed.split(/\s+/).filter(Boolean)
    if (parts.length > 1) {
      if (!this.matches(parts[parts.length - 1])) return false
      const ancestorSelector = parts.slice(0, -1).join(' ')
      for (let node = this.parentElement; node; node = node.parentElement) {
        if (node.matches(ancestorSelector)) return true
      }
      return false
    }

    if (trimmed.startsWith(':')) return false
    const compound = [...trimmed.matchAll(/\[([\w-]+)(?:([*^$]?=)"([^"]*)")?\]/g)]
    let rest = trimmed.replace(/\[[^\]]+\]/g, '').trim()
    if (compound.length > 0) {
      const ok = compound.every(([, name, operator, expected]) => {
        const value = this.getAttribute(name)
        if (value === null) return false
        if (!operator) return true
        if (operator === '*=') return value.includes(expected)
        if (operator === '^=') return value.startsWith(expected)
        if (operator === '$=') return value.endsWith(expected)
        return value === expected
      })
      if (!ok) return false
    }
    if (!rest) return compound.length > 0
    if (/^[a-z0-9-]+(?:\.[\w-]+)+$/i.test(rest)) {
      const [tag, ...classes] = rest.split('.')
      return this.tagName.toLowerCase() === tag.toLowerCase() &&
        classes.every((name) => this.className.split(/\s+/).includes(name))
    }
    if (/^\.[\w-]+$/.test(rest)) return this.className.split(/\s+/).includes(rest.slice(1))
    return /^[a-z0-9-]+$/i.test(rest) && this.tagName.toLowerCase() === rest.toLowerCase()
  }

  closest(selector) {
    for (let node = this; node; node = node.parentElement) {
      if (node.nodeType === 1 && node.matches(selector)) return node
    }
    return null
  }

  querySelectorAll(selector) {
    const out = []
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType !== 1) continue
        if (child.matches(selector)) out.push(child)
        walk(child)
      }
    }
    walk(this)
    return out
  }

  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null }
}

const el = (tag, attrs = {}, children = []) => new ElementFixture(tag, attrs, children)

const QUESTION_JSON = JSON.stringify({
  type: 'questions',
  questions: [
    { question: '配置项放在哪里管理？', options: ['全局设置', '项目配置', '环境变量'] },
    { question: '留空时的默认行为？', options: ['跳过', '提示确认'] }
  ]
}, null, 2)

const COMMAND_JSON = JSON.stringify({
  command: 'git status --short',
  description: '查看仓库状态'
}, null, 2)

const TREE_VISIBLE_TEXT = 'JSON\nTree\n代码\n{\n  type : "questions"\n  questions : [\n    0 : {\n      question : "配置项放在哪里管理？"\n      options : [ ... ] 3 项\n    }\n    1 : {\n      question : "留空时的默认行为？"\n      options : [ ... ] 2 项\n    }\n  ]\n}\nCopy path'

function buildTreeCard(json, { includeRawPre = true, mode = 'view', treeText = TREE_VISIBLE_TEXT } = {}) {
  const rawPre = el('pre', { class: 'only-show-to-message-actions' }, [
    el('code', { 'data-code-language': 'json' }, [json])
  ])
  rawPre.rendered = false
  // Mirrors Chromium: `innerText` on a `display: none` element returns its full textContent.
  rawPre.overrideInnerText = json

  const hiddenPane = el('div', { class: 'code-pane', hidden: '' }, [
    el('div', { class: 'code-pane-inset hide-from-message-actions' }, [
      el('pre', {}, [
        el('code', { class: 'code-container formatted language-json', 'data-code-language': 'json' }, [json])
      ])
    ])
  ])

  const treeViewport = el('div', { class: 'tree-viewport notranslate hide-from-message-actions' }, [treeText])
  const headerBar = el('div', { class: 'header-bar hide-from-message-actions' }, [
    el('span', { class: 'type-label' }, ['JSON']),
    el('button', { class: 'gem-segmented-button-action', 'aria-pressed': 'true' }, ['Tree']),
    el('button', { class: 'gem-segmented-button-action', 'aria-pressed': 'false' }, ['代码'])
  ])

  const shell = el('code-block-header-shell', { 'data-mode': mode }, [
    headerBar,
    el('div', {}, includeRawPre ? [treeViewport, rawPre] : [treeViewport]),
    hiddenPane
  ])
  return el('code-block', { class: 'enable-luminous-code-block' }, [
    el('div', { class: 'code-block' }, [
      el('json-yaml-tree-view', {}, [shell])
    ])
  ])
}

function buildSkeletonCard(json) {
  const rawPre = el('pre', { class: 'only-show-to-message-actions' }, [
    el('code', { 'data-code-language': 'json' }, [json])
  ])
  rawPre.rendered = false
  rawPre.overrideInnerText = json

  return el('code-block', { class: 'enable-luminous-code-block' }, [
    el('div', { class: 'code-block' }, [
      el('div', {}, [
        el('div', { class: 'code-block-loading-card hide-from-message-actions', 'aria-busy': 'true' }, [
          el('span', { class: 'code-block-loading-label' }, ['JSON'])
        ]),
        rawPre
      ])
    ])
  ])
}

function buildCodeCard(json) {
  const pre = el('pre', {}, [
    el('code', { class: 'code-container formatted language-json', 'data-code-language': 'json' }, [json])
  ])
  return el('code-block', { class: 'enable-luminous-code-block' }, [
    el('div', { class: 'code-block' }, [
      el('json-yaml-tree-view', {}, [
        el('code-block-header-shell', { 'data-mode': 'code', class: 'is-code-shell' }, [
          el('div', { class: 'header-bar hide-from-message-actions' }, [
            el('span', { class: 'type-label' }, ['JSON']),
            el('button', { class: 'gem-segmented-button-action', 'aria-pressed': 'false' }, ['Tree']),
            el('button', { class: 'gem-segmented-button-action', 'aria-pressed': 'true' }, ['代码'])
          ]),
          el('div', { class: 'code-pane' }, [
            el('div', { class: 'code-pane-inset' }, [pre])
          ])
        ])
      ])
    ])
  ])
}

function createHarness(page, nodes) {
  const reports = []
  const body = el('body', {}, nodes)
  const doc = {
    documentElement: el('html', {}, [body]),
    body,
    readyState: 'complete',
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    querySelectorAll(selector) { return body.querySelectorAll(selector) },
    querySelector(selector) { return body.querySelector(selector) },
    createTreeWalker() { return { nextNode: () => null } }
  }
  const win = {
    document: doc,
    console: {
      log(line) {
        if (typeof line === 'string' && line.startsWith('[cmd-terminal] ')) {
          reports.push(JSON.parse(line.slice('[cmd-terminal] '.length)))
        }
      },
      warn() {},
      error() {}
    },
    location: { origin: 'https://gemini.google.com', pathname: '/app/09bfe6bde83ff327', href: 'https://gemini.google.com/app/09bfe6bde83ff327' },
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_POSITION_FOLLOWING: 4 },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', fontWeight: '400' }),
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    innerWidth: 1280,
    innerHeight: 800,
    MutationObserver: class { observe() {} disconnect() {} },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    requestAnimationFrame: (fn) => { fn(); return 1 },
    cancelAnimationFrame() {}
  }
  win.window = win
  win.self = win
  win.top = win
  win.globalThis = win
  new Script(instrumentedInterceptor).runInNewContext(win)
  win.__cmdTerminalInterceptor.configure({ enabled: true, promptInjectionEnabled: true, page })
  const api = win.__geminiTreeFixture
  api.state.taskPromptGeneration = 4
  api.setReplyWaiting(Date.now(), 'user-sent', '')
  return { api, reports, controller: win.__cmdTerminalInterceptor }
}

test('Tree mode questions card (S9) is read and reported as a live question', () => {
  const msg = el('message-content', { id: 'message-content-id-r_tree_q' }, [buildTreeCard(QUESTION_JSON)])
  const { api, reports } = createHarness(GEMINI_PAGE, [msg])

  assert.equal(api.readReplyText(msg), QUESTION_JSON)
  api.checkForCommand()

  const question = reports.find((event) => event.event === 'question')
  assert.ok(question, 'expected question event from Tree mode card')
  assert.equal(question.live, true)
  assert.equal(question.questions.length, 2)
  assert.deepEqual(question.questions[0].options, ['全局设置', '项目配置', '环境变量'])
  assert.deepEqual(question.questions[1].options, ['跳过', '提示确认'])

  const markdown = api.readReplyMarkdown(msg)
  assert.equal((markdown.match(/```json/g) || []).length, 1, 'should emit exactly one json code fence')
  assert.ok(!markdown.includes('Copy path'), 'should not leak Tree chrome')
  assert.ok(!markdown.includes('3 项'), 'should not leak collapsed Tree count')
})

test('Loading skeleton questions card (S5) is read from raw hidden pre', () => {
  const msg = el('message-content', { id: 'message-content-id-r_skel_q' }, [buildSkeletonCard(QUESTION_JSON)])
  const { api, reports } = createHarness(GEMINI_PAGE, [msg])

  assert.equal(api.readReplyText(msg), QUESTION_JSON)
  api.checkForCommand()

  const question = reports.find((event) => event.event === 'question')
  assert.ok(question, 'expected question event from loading skeleton card')
  assert.equal(question.questions.length, 2)
})

test('Tree mode command card runs as a live command with source=code', () => {
  const msg = el('message-content', { id: 'message-content-id-r_tree_cmd' }, [
    buildTreeCard(COMMAND_JSON, { treeText: 'JSON\nTree\n代码\n{\n  command : "git status --short"\n}\nCopy path' })
  ])
  const { api, reports } = createHarness(GEMINI_PAGE, [msg])

  const commandInput = api.readCommandText(msg)
  assert.equal(commandInput.source, 'code')
  assert.equal(commandInput.text, COMMAND_JSON)
  api.checkForCommand()

  const cmd = reports.find((event) => event.event === 'command')
  assert.ok(cmd, 'expected command event from Tree mode card')
  assert.equal(cmd.command, 'git status --short')
  assert.equal(cmd.description, '查看仓库状态')
})

test('Tree mode falls back to hidden code-pane when only-show-to-message-actions is absent', () => {
  const msg = el('message-content', { id: 'message-content-id-r_tree_fb' }, [
    buildTreeCard(QUESTION_JSON, { includeRawPre: false })
  ])
  const { api, reports } = createHarness(GEMINI_PAGE, [msg])

  assert.equal(api.readReplyText(msg), QUESTION_JSON)
  api.checkForCommand()
  assert.ok(reports.some((event) => event.event === 'question'))
  assert.equal((api.readReplyMarkdown(msg).match(/```json/g) || []).length, 1)
})

test('Normal code mode (S12) keeps existing read path untouched', () => {
  const msg = el('message-content', { id: 'message-content-id-r_code_q' }, [buildCodeCard(QUESTION_JSON)])
  const { api, reports } = createHarness(GEMINI_PAGE, [msg])

  assert.equal(api.geminiViewerCodeBlockOf(msg.querySelector('code-block')), null)
  api.checkForCommand()
  assert.ok(reports.some((event) => event.event === 'question'))
})

test('Quoted, hidden, and thinking-overlay viewer cards are never promoted', () => {
  for (const [label, wrapper] of [
    ['blockquote', el('blockquote', {}, [buildTreeCard(QUESTION_JSON)])],
    ['aria-hidden', el('div', { 'aria-hidden': 'true' }, [buildTreeCard(QUESTION_JSON)])],
    ['hidden', el('div', { hidden: '' }, [buildTreeCard(QUESTION_JSON)])],
    ['thinking-overlay', el('thinking-overlay', {}, [buildTreeCard(QUESTION_JSON)])]
  ]) {
    const msg = el('message-content', { id: `message-content-id-r_excl_${label}` }, [wrapper])
    const { api } = createHarness(GEMINI_PAGE, [msg])
    assert.equal(api.geminiViewerCodeBlockOf(msg.querySelector('code-block')), null, label)
  }
})

test('readComputerText and readMailNotificationText emit clean raw JSON without Tree text', () => {
  const computerJson = JSON.stringify({ type: 'computer', version: 1, action: 'observe' })
  const msg = el('message-content', { id: 'message-content-id-r_tree_clean' }, [
    buildTreeCard(computerJson, { treeText: 'JSON\nTree\n代码\n{\n  type : "computer"\n}\nCopy path' })
  ])
  const { api } = createHarness(GEMINI_PAGE, [msg])

  assert.equal(api.readComputerText(msg), computerJson)
  assert.equal(api.readMailNotificationText(msg), computerJson)
})

test('Non-Gemini platforms ignore Gemini viewer helper', () => {
  const msg = el('message-content', { id: 'message-content-id-r_other' }, [buildTreeCard(QUESTION_JSON)])
  const { api } = createHarness(AISTUDIO_PAGE, [msg])

  assert.equal(api.geminiViewerCodeBlockOf(msg.querySelector('code-block')), null)
})

test('readReplyText and readReplyMarkdown preserve surrounding prose around a Tree card without duplicating JSON', () => {
  const msg = el('message-content', { id: 'message-content-id-r_prose_tree' }, [
    el('p', {}, ['请确认以下问题：']),
    buildTreeCard(QUESTION_JSON),
    el('p', {}, ['选完我继续执行。'])
  ])
  const { api } = createHarness(GEMINI_PAGE, [msg])

  const text = api.readReplyText(msg)
  assert.ok(text.includes('请确认以下问题：'))
  assert.ok(text.includes(QUESTION_JSON))
  assert.ok(text.includes('选完我继续执行。'))
  assert.ok(!text.includes('Copy path'))
  assert.ok(!text.includes('3 项'))

  const markdown = api.readReplyMarkdown(msg)
  assert.ok(markdown.includes('请确认以下问题：'))
  assert.ok(markdown.includes('选完我继续执行。'))
  assert.equal((markdown.match(/```json/g) || []).length, 1)
  assert.ok(!markdown.includes('Copy path'))
})

test('checkProjectNotesRead deduplicates both <pre> elements inside a Tree mode card', () => {
  const notesJson = JSON.stringify({ type: 'read_project_notes' })
  const msg = el('message-content', { id: 'message-content-id-r_notes_tree' }, [
    buildTreeCard(notesJson, { treeText: 'JSON\nTree\n代码\n{\n  type : "read_project_notes"\n}\nCopy path' })
  ])
  const { api, reports } = createHarness(GEMINI_PAGE, [msg])
  api.report({ event: 'user-message', text: '读取说明', submissionKind: 'user', submissionId: 'sub-1' })
  assert.equal(api.checkProjectNotesRead(msg, 'message-content-id-r_notes_tree', api.readReplyText(msg)), true)
  const evt = reports.find((event) => event.event === 'project-notes-read')
  assert.ok(evt, 'expected project-notes-read event from Tree mode card')
  assert.equal(evt.rawJson, notesJson)
})

test('interceptor configure syncs and clears projectNotesVersion for trailing notes cards', () => {
  const version = 'c0aee4c0e9099bc844d7f50e'
  const notesJson = JSON.stringify({ type: 'read_project_notes', version })
  const msg = el('message-content', { id: 'message-content-id-r_notes_prose' }, [
    el('p', {}, ['继续前先读取项目说明。']),
    buildTreeCard(notesJson, { treeText: 'JSON\nTree\n代码\n{\n  type : "read_project_notes"\n}\nCopy path' })
  ])
  const { api, controller, reports } = createHarness(GEMINI_PAGE, [msg])
  api.report({ event: 'user-message', text: '继续验收', submissionKind: 'user', submissionId: 'sub-1' })
  assert.equal(api.checkProjectNotesRead(msg, 'message-content-id-r_notes_prose', api.readReplyText(msg)), false)
  controller.configure({ projectNotesVersion: version })
  assert.equal(api.state.projectNotesVersion, version)
  controller.configure({ enabled: true })
  assert.equal(api.state.projectNotesVersion, version)
  assert.equal(api.checkProjectNotesRead(msg, 'message-content-id-r_notes_prose', api.readReplyText(msg)), true)
  assert.equal(reports.find((event) => event.event === 'project-notes-read')?.rawJson, notesJson)
  controller.configure({ projectNotesVersion: 'not-a-hash' })
  assert.equal(api.state.projectNotesVersion, null)
  controller.configure({ projectNotesVersion: version })
  controller.configure({ projectNotesVersion: null })
  assert.equal(api.state.projectNotesVersion, null)
})
