// User-run offline regression: node --test tests/terminal-command-history.test.mjs
// No Electron startup, UI automation or network access.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'
import { terminalLimitsModule, terminalTranscriptModule } from './fixtures/terminal-transcript-module.mjs'

const exports = {}
const source = readFileSync(new URL('../src/renderer/src/terminal-command-history.ts', import.meta.url), 'utf8')
new Script(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText).runInNewContext({ exports, require(name) {
  assert.equal(name, '@shared/terminal-limits')
  return terminalLimitsModule
} })
const { TerminalCommandHistory, terminalCommandHistory, navigateCommandHistory, canNavigateCommandHistory } = exports
const commands = (...texts) => texts.map((text) => ({ kind: 'command', text }))

test('keeps complete multiline input, skips blank input and consecutive duplicates', () => {
  const history = new TerminalCommandHistory()
  history.remember('  ')
  history.remember('git status')
  history.remember('git status')
  history.remember('printf first\r\nprintf second')
  assert.deepEqual(Array.from(history.snapshot()), ['git status', 'printf first\nprintf second'])
  const snapshot = history.snapshot()
  snapshot.push('not executed')
  assert.equal(history.snapshot().length, 2)
})

test('output updates and transcript trimming do not duplicate or reorder commands', () => {
  const history = new TerminalCommandHistory()
  history.observe(commands('pwd', 'ls'))
  history.observe([...commands('pwd', 'ls'), { kind: 'output', text: '/root' }])
  assert.deepEqual(Array.from(history.snapshot()), ['pwd', 'ls'])
  history.remember('git status')
  history.observe(commands('ls', 'git status'))
  assert.deepEqual(Array.from(history.snapshot()), ['pwd', 'ls', 'git status'])
  history.observe(commands('git status', 'pwd'))
  assert.deepEqual(Array.from(history.snapshot()), ['pwd', 'ls', 'git status', 'pwd'])
  history.observe([])
  history.observe(commands('whoami'))
  assert.equal(history.snapshot().at(-1), 'whoami')
})

test('SSH echoes never replace submitted input or become additional Up-arrow entries', () => {
  const history = new TerminalCommandHistory()
  const draft = 'web2term help'
  history.remember(draft)
  const echo = { kind: 'command', text: 'siyaoer@412:~$ web2term help', inputEcho: true }
  history.observe([echo])
  history.observe([echo, { kind: 'output', text: '用法：web2term run' }])
  assert.deepEqual(Array.from(history.snapshot()), [draft])
  assert.equal(navigateCommandHistory(null, history.snapshot(), '', 'up').value, draft)

  history.observe([echo, ...commands('git status')])
  assert.deepEqual(Array.from(history.snapshot()), [draft, 'git status'])
  history.observe(commands('git status'))
  assert.deepEqual(Array.from(history.snapshot()), [draft, 'git status'])
})

test('multiline input and literal prompt-like command text are preserved verbatim', () => {
  const history = new TerminalCommandHistory()
  const multiline = "cat <<'END'\nsiyaoer@412:~$ literal file content\nEND"
  const literal = "printf '%s' 'siyaoer@412:~$ web2term help'"
  history.remember(multiline)
  history.observe([
    { kind: 'command', text: "siyaoer@412:~$ cat <<'END'", inputEcho: true },
    { kind: 'output', text: '> siyaoer@412:~$ literal file content\n> END' }
  ])
  history.observe(commands(literal))
  assert.deepEqual(Array.from(history.snapshot()), [multiline, literal])
})

test('cropped transcript text never becomes a replayable command', () => {
  const history = new TerminalCommandHistory()
  history.remember('full command')
  history.observe([{ kind: 'command', text: 'command', truncated: true }, ...commands('pwd')])
  assert.deepEqual(Array.from(history.snapshot()), ['full command', 'pwd'])
})

test('recalls a complete model command from a terminal snapshot up to the history budget', () => {
  const { MAX_TERMINAL_COMMAND_HISTORY_CHARS } = terminalLimitsModule
  const { TerminalTranscriptBuffer, MAX_TERMINAL_LINE_CHARS } = terminalTranscriptModule
  const transcript = new TerminalTranscriptBuffer()
  const history = new TerminalCommandHistory()
  const normalized = 'echo hello\n' + 'x'.repeat(MAX_TERMINAL_COMMAND_HISTORY_CHARS - 'echo hello\n'.length)
  transcript.append({ kind: 'command', text: normalized.replaceAll('\n', '\r\n') })
  transcript.appendOutput('x'.repeat(MAX_TERMINAL_LINE_CHARS + 1))

  const [command, output] = transcript.snapshot()
  assert.equal(command.truncated, undefined)
  assert.equal(output.truncated, true)
  assert.equal(output.text.length, MAX_TERMINAL_LINE_CHARS)
  history.observe(transcript.snapshot())
  assert.equal(navigateCommandHistory(null, history.snapshot(), '', 'up').value, normalized)

  transcript.append({ kind: 'command', text: normalized + 'y' })
  assert.equal(transcript.snapshot().at(-1).truncated, true)
  history.observe(transcript.snapshot())
  assert.deepEqual(Array.from(history.snapshot()), [normalized])
})

test('bounds retained input by count and characters', () => {
  const history = new TerminalCommandHistory()
  for (let index = 0; index < 205; index++) history.remember(`command ${index}`)
  assert.equal(history.snapshot().length, 200)
  assert.equal(history.snapshot()[0], 'command 5')
  const large = new TerminalCommandHistory()
  large.remember('x'.repeat(120_000))
  large.remember('y'.repeat(120_000))
  large.remember('z'.repeat(200_001))
  assert.equal(large.snapshot().length, 1)
  assert.equal(large.snapshot()[0], 'y'.repeat(120_000))
})

test('retains history across a session remount and isolates connections and sessions', () => {
  const local = terminalCommandHistory('history-test-session', 'local')
  local.remember('local command')
  assert.equal(terminalCommandHistory('history-test-session', 'local'), local)
  assert.equal(terminalCommandHistory('history-test-session', 'ssh:host-a').snapshot().length, 0)
  assert.equal(terminalCommandHistory('history-test-session', 'web2term:device-a').snapshot().length, 0)
  assert.equal(terminalCommandHistory('history-test-other-session', 'local').snapshot().length, 0)
})

test('Up traverses newest to oldest, Down restores the unsent draft', () => {
  assert.equal(navigateCommandHistory(null, [], 'draft', 'up'), null)
  assert.equal(navigateCommandHistory(null, ['one'], 'draft', 'down'), null)
  let recalled = navigateCommandHistory(null, ['one', 'two'], 'unsent draft', 'up')
  assert.equal(recalled.value, 'two')
  recalled = navigateCommandHistory(recalled.cursor, ['one', 'two'], recalled.value, 'up')
  assert.equal(recalled.value, 'one')
  recalled = navigateCommandHistory(recalled.cursor, ['one', 'two'], recalled.value, 'up')
  assert.equal(recalled.value, 'one')
  recalled = navigateCommandHistory(recalled.cursor, ['one', 'two'], recalled.value, 'down')
  assert.equal(recalled.value, 'two')
  recalled = navigateCommandHistory(recalled.cursor, ['one', 'two'], recalled.value, 'down')
  assert.equal(recalled.value, 'unsent draft')
  assert.equal(recalled.cursor, null)
})

test('new AI commands cannot shift the history being browsed', () => {
  const entries = ['one', 'two']
  let recalled = navigateCommandHistory(null, entries, '', 'up')
  entries.push('AI command')
  recalled = navigateCommandHistory(recalled.cursor, entries, recalled.value, 'up')
  assert.equal(recalled.value, 'one')
  recalled = navigateCommandHistory(recalled.cursor, entries, recalled.value, 'down')
  assert.equal(recalled.value, 'two')
  recalled = navigateCommandHistory(recalled.cursor, entries, recalled.value, 'down')
  assert.equal(recalled.value, '')
  assert.equal(navigateCommandHistory(null, entries, '', 'up').value, 'AI command')
})

test('multiline cursor movement and selection are preserved except at history boundaries', () => {
  const text = 'first\nsecond\nthird'
  assert.equal(canNavigateCommandHistory(text, 3, 3, 'up'), true)
  assert.equal(canNavigateCommandHistory(text, 8, 8, 'up'), false)
  assert.equal(canNavigateCommandHistory(text, 8, 8, 'down'), false)
  assert.equal(canNavigateCommandHistory(text, 16, 16, 'down'), true)
  assert.equal(canNavigateCommandHistory(text, 0, 3, 'up'), false)
  assert.equal(canNavigateCommandHistory('', 0, 0, 'up'), true)
  assert.equal(canNavigateCommandHistory('pwd', 3, 3, 'down'), true)
})

function loadTerminalCommandInput() {
  const component = {}, jsx = (type, props) => ({ type, props })
  let current = null
  const hooks = {
    useState(initial) {
      const instance = current, slot = instance.stateIndex++
      if (!(slot in instance.states)) instance.states[slot] = typeof initial === 'function' ? initial() : initial
      const set = next => {
        const resolved = typeof next === 'function' ? next(instance.states[slot]) : next
        if (!Object.is(instance.states[slot], resolved)) {
          instance.states[slot] = resolved
          instance.dirty = true
        }
      }
      return [instance.states[slot], set]
    },
    useRef(initial) {
      const instance = current, slot = instance.refIndex++
      if (!(slot in instance.refs)) instance.refs[slot] = { current: initial }
      return instance.refs[slot]
    },
    useEffect(effect, deps) {
      const instance = current, slot = instance.effectIndex++
      const prev = instance.effects[slot]
      if (!prev || !deps || deps.some((dep, index) => !Object.is(dep, prev.deps[index]))) {
        instance.pendingEffects.push({ slot, effect, deps })
      }
    }
  }
  const input = readFileSync(new URL('../src/renderer/src/components/TerminalCommandInput.tsx', import.meta.url), 'utf8')
  new Script(ts.transpileModule(input, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX }
  }).outputText).runInNewContext({
    exports: component,
    requestAnimationFrame() {},
    require(name) {
      if (name === 'react') return hooks
      if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx }
      assert.equal(name, '../terminal-command-history')
      return exports
    }
  })
  function createInstance() {
    const instance = { states: [], refs: [], effects: [], pendingEffects: [], stateIndex: 0, refIndex: 0, effectIndex: 0, dirty: false }
    let lastProps = null, lastForm = null
    function render(props = lastProps) {
      lastProps = props
      for (let pass = 0; pass < 8; pass++) {
        instance.stateIndex = 0
        instance.refIndex = 0
        instance.effectIndex = 0
        instance.pendingEffects = []
        instance.dirty = false
        current = instance
        try { lastForm = component.default(props) } finally { current = null }
        if (!instance.dirty) break
      }
      for (const item of instance.pendingEffects) {
        instance.effects[item.slot]?.cleanup?.()
        instance.effects[item.slot] = { deps: item.deps, cleanup: item.effect() }
      }
      const editor = lastForm.props.children.find(child => child.type === 'textarea').props
      return { editor, form: lastForm, submit: () => lastForm.props.onSubmit({ preventDefault() {} }), rerender: (next = lastProps) => render(next) }
    }
    return { render }
  }
  return { TerminalCommandInput: component.default, createInstance }
}

test('command drafts stay with their session and target and IME selection never submits', () => {
  const { createInstance } = loadTerminalCommandInput()
  const sent = []
  function mount(session, target) {
    return createInstance().render({ history: terminalCommandHistory(session, target), posix: true, onSubmit: text => sent.push(text) })
  }
  mount('draft-a', 'local').editor.onChange({ currentTarget: { value: '本机命令' } })
  mount('draft-a', 'ssh:1').editor.onChange({ currentTarget: { value: '远端命令' } })
  assert.equal(mount('draft-a', 'ssh:2').editor.value, '')
  assert.equal(mount('draft-b', 'local').editor.value, '')
  const local = mount('draft-a', 'local')
  assert.equal(local.editor.value, '本机命令')
  for (const [isComposing, keyCode] of [[true, 13], [false, 229], [false, 13]]) {
    local.editor.onKeyDown({
      key: 'Enter', nativeEvent: { isComposing }, keyCode, preventDefault() {},
      currentTarget: { value: local.editor.value, selectionStart: local.editor.value.length, selectionEnd: local.editor.value.length, form: { requestSubmit: local.submit } }
    })
  }
  assert.deepEqual(sent, ['本机命令'])
  assert.equal(mount('draft-a', 'local').editor.value, '')
  assert.equal(mount('draft-a', 'ssh:1').editor.value, '远端命令')
})

test('browsing history and switching target preserves the unsent draft', () => {
  const { createInstance } = loadTerminalCommandInput()
  const localHistory = terminalCommandHistory('browse-session', 'local')
  const sshHistory = terminalCommandHistory('browse-session', 'ssh:host-1')
  localHistory.remember('git status')
  localHistory.remember('npm run build')
  const propsFor = history => ({ history, posix: true, remote: history === sshHistory, label: '命令', placeholder: '', onSubmit() {}, onInterrupt() {} })
  const mounted = createInstance()
  let view = mounted.render(propsFor(localHistory))
  view.editor.onChange({ currentTarget: { value: 'echo unsent' } })
  view = view.rerender()
  assert.equal(view.editor.value, 'echo unsent')

  view.editor.onKeyDown({
    key: 'ArrowUp', nativeEvent: { isComposing: false }, keyCode: 38, preventDefault() {},
    currentTarget: { value: view.editor.value, selectionStart: 0, selectionEnd: 0 }
  })
  view = view.rerender()
  assert.equal(view.editor.value, 'npm run build')

  view = view.rerender(propsFor(sshHistory))
  assert.equal(view.editor.value, '')
  view = view.rerender(propsFor(localHistory))
  assert.equal(view.editor.value, 'echo unsent')
  assert.equal(createInstance().render(propsFor(localHistory)).editor.value, 'echo unsent')

  view.editor.onKeyDown({
    key: 'ArrowUp', nativeEvent: { isComposing: false }, keyCode: 38, preventDefault() {},
    currentTarget: { value: view.editor.value, selectionStart: 0, selectionEnd: 0 }
  })
  view = view.rerender()
  assert.equal(view.editor.value, 'npm run build')
  view.editor.onChange({ currentTarget: { value: 'npm run build --watch' } })
  view = view.rerender(propsFor(sshHistory))
  view = view.rerender(propsFor(localHistory))
  assert.equal(view.editor.value, 'npm run build --watch')
})

test('delayed SSH state hides local drafts and blocks local submission while preserving Web2Term availability', async () => {
  const { TerminalCommandInput, createInstance } = loadTerminalCommandInput()
  const appSource = ts.createSourceFile('App.tsx', readFileSync(new URL('../src/renderer/src/App.tsx', import.meta.url), 'utf8'),
    ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX)
  const appComponent = appSource.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'App')
  const decls = new Map()
  for (const statement of appComponent.body.statements) {
    if (!ts.isVariableStatement(statement)) continue
    for (const decl of statement.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.initializer) decls.set(decl.name.text, decl.initializer.getText(appSource))
    }
  }
  let inputExpr = null
  function visit(node) {
    if (inputExpr) return
    if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(appSource) === 'TerminalCommandInput') {
      inputExpr = (ts.isBinaryExpression(node.parent) ? node.parent : node).getText(appSource)
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(appComponent)
  assert.ok(inputExpr)

  const harnessCode = ts.transpileModule(`
    (function ({ sessionId, sessionKind, ssh, terminal, window, TerminalCommandInput, terminalCommandHistory, useCallback, useMemo }) {
      const sshActive = ${decls.get('sshActive')};
      const web2termActive = ${decls.get('web2termActive')};
      const terminalTargetReady = ${decls.get('terminalTargetReady')};
      const remoteTerminal = ${decls.get('remoteTerminal')};
      const commandHistoryTarget = ${decls.get('commandHistoryTarget')};
      const commandHistory = ${decls.get('commandHistory')};
      const commandHistoryLines = ${decls.get('commandHistoryLines')};
      const posixTerminal = ${decls.get('posixTerminal')};
      const submitCommand = ${decls.get('submitCommand')};
      const setSsh = () => {};
      const setTerminal = () => {};
      const interruptTerminal = () => {};
      const element = (${inputExpr});
      return { element, submitCommand, commandHistoryTarget };
    })
  `, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText
  const evaluate = new Script(harnessCode).runInNewContext({
    require: name => name === 'react/jsx-runtime' ? { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) } : {}
  })

  createInstance().render({
    history: terminalCommandHistory('delayed-ssh', 'local'), posix: false, remote: false, label: '终端命令', placeholder: '',
    onSubmit() {}, onInterrupt() {}
  }).editor.onChange({ currentTarget: { value: 'local-unsent-draft' } })
  createInstance().render({
    history: terminalCommandHistory('delayed-ssh', 'ssh:host-1'), posix: true, remote: true, label: 'SSH 命令', placeholder: '',
    onSubmit() {}, onInterrupt() {}
  }).editor.onChange({ currentTarget: { value: 'remote-unsent-draft' } })

  const localCalls = [], sshCalls = []
  const fakeWindow = {
    api: {
      sendTerminalInput: async text => { localCalls.push(text); return { alive: true, shellKind: 'powershell', lines: [] } },
      sendSshInput: async text => { sshCalls.push(text); return { attached: true, hostId: 'host-1', target: 'host-1', status: 'connected', lines: [] } }
    }
  }
  const evalState = (sessionId, sessionKind, ssh, terminal) => evaluate({
    sessionId, sessionKind, ssh, terminal, window: fakeWindow, TerminalCommandInput, terminalCommandHistory,
    useCallback: fn => fn, useMemo: fn => fn()
  })

  const pending = evalState('delayed-ssh', 'ssh', null, { alive: true, shellKind: 'powershell', lines: [] })
  assert.equal(Boolean(pending.element), false)
  await pending.submitCommand('should-not-send-local')
  assert.deepEqual(localCalls, [])
  assert.deepEqual(sshCalls, [])

  const resolvedSsh = evalState('delayed-ssh', 'ssh', { attached: true, hostId: 'host-1', target: 'host-1', status: 'connected', lines: [] }, null)
  assert.equal(resolvedSsh.commandHistoryTarget, 'ssh:host-1')
  assert.equal(resolvedSsh.element.type, TerminalCommandInput)
  const sshView = createInstance().render(resolvedSsh.element.props)
  assert.equal(sshView.editor.value, 'remote-unsent-draft')
  assert.equal(sshView.editor.disabled, false)
  sshView.submit()
  await Promise.resolve()
  assert.deepEqual(sshCalls, ['remote-unsent-draft'])
  assert.deepEqual(localCalls, [])

  const resolvedLocal = evalState('delayed-ssh', 'local', { attached: false }, { alive: true, shellKind: 'powershell', lines: [] })
  const localView = createInstance().render(resolvedLocal.element.props)
  assert.equal(localView.editor.value, 'local-unsent-draft')
  assert.equal(localView.editor.disabled, false)
  localView.submit()
  await Promise.resolve()
  assert.deepEqual(localCalls, ['local-unsent-draft'])

  const web2termConnecting = evalState('web2term-session', 'web2term', null, {
    alive: false, transport: { kind: 'web2term', deviceId: 'dev-1', status: 'connecting', message: '正在连接设备…' }, lines: []
  })
  assert.equal(web2termConnecting.element.type, TerminalCommandInput)
  assert.equal(web2termConnecting.element.props.disabled, true)

  const web2termReady = evalState('web2term-session', 'web2term', null, {
    alive: true, transport: { kind: 'web2term', deviceId: 'dev-1', status: 'connected' }, lines: []
  })
  assert.equal(web2termReady.element.props.disabled, false)
  await web2termReady.submitCommand('pwd')
  assert.deepEqual(localCalls, ['local-unsent-draft', 'pwd'])
})
