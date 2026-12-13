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

test('command drafts stay with their session and target and IME selection never submits', () => {
  const component = {}, jsx = (type, props) => ({ type, props })
  const react = {
    useRef: current => ({ current }), useEffect() {},
    useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}]
  }
  const input = readFileSync(new URL('../src/renderer/src/components/TerminalCommandInput.tsx', import.meta.url), 'utf8')
  new Script(ts.transpileModule(input, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX }
  }).outputText).runInNewContext({ exports: component, require(name) {
    if (name === 'react') return react
    if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx }
    assert.equal(name, '../terminal-command-history')
    return exports
  } })
  const sent = []
  function mount(session, target) {
    const form = component.default({ history: terminalCommandHistory(session, target), posix: true, onSubmit: text => sent.push(text) })
    const editor = form.props.children.find(child => child.type === 'textarea').props
    return { editor, submit: () => form.props.onSubmit({ preventDefault() {} }) }
  }
  mount('draft-a', 'local').editor.onChange({ currentTarget: { value: '本机命令' } })
  mount('draft-a', 'ssh:1').editor.onChange({ currentTarget: { value: '远端命令' } })
  assert.equal(mount('draft-a', 'ssh:2').editor.value, '')
  assert.equal(mount('draft-b', 'local').editor.value, '')
  const local = mount('draft-a', 'local')
  assert.equal(local.editor.value, '本机命令')
  for (const [isComposing, keyCode] of [[true, 13], [false, 229], [false, 13]]) {
    local.editor.onKeyDown({ key: 'Enter', nativeEvent: { isComposing }, keyCode, preventDefault() {},
      currentTarget: { form: { requestSubmit: local.submit } } })
  }
  assert.deepEqual(sent, ['本机命令'])
  assert.equal(mount('draft-a', 'local').editor.value, '')
  assert.equal(mount('draft-a', 'ssh:1').editor.value, '远端命令')
})
