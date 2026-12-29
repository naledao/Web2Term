// Isolated offline tests only: no Electron, user database, shell, or network.
// Run with Node.js 22.12+ using: node --test tests/command-prose.test.mjs
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const compile = source => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText

function loadTs(relativePath, deps = {}) {
  const exports = {}
  const module = { exports }
  new Script(compile(readFileSync(new URL(relativePath, import.meta.url), 'utf8')), { filename: relativePath }).runInNewContext({
    exports,
    module,
    Date,
    Math,
    Map,
    Set,
    JSON,
    Number,
    String,
    Array,
    Object,
    Error,
    RegExp,
    structuredClone,
    console: { log() {}, info() {}, warn() {}, error() {}, debug() {} },
    require(name) {
      if (Object.hasOwn(deps, name)) return deps[name]
      if (name === 'node:crypto') return { randomUUID }
      throw new Error('Unexpected test dependency: ' + name)
    }
  })
  return module.exports
}

const interceptorText = readFileSync(new URL('../src/main/injected/send-interceptor.js', import.meta.url), 'utf8')

function loadStripHelper() {
  const sliceBetween = (startMarker, endMarker) => {
    const start = interceptorText.indexOf(startMarker)
    assert.ok(start >= 0, `missing marker: ${startMarker}`)
    const end = interceptorText.indexOf(endMarker, start)
    assert.ok(end > start, `missing end marker: ${endMarker}`)
    return interceptorText.slice(start, end)
  }

  const coreHelpers = sliceBetween('  const balancedObjects =', '  // Different page instances must not reuse')
  const protocolHelpers = sliceBetween('  const looksLikeReadFilesReply =', '  // Reading a tool definition has no side effect')
  const stub = `
    const DEFAULT_TIMEOUT_SECONDS = 120
    const MAX_TIMEOUT_SECONDS = 1800
    const MIN_TIMEOUT_SECONDS = 1
    const collapse = s => String(s || '').replace(/\\s+/g, ' ').trim()
    const normalizeBackgroundOptions = () => undefined
    const looksLikeDsmlComputerCall = () => false
    const looksLikeDsmlToolCall = text => /DSML/i.test(String(text || ''))
    const dsmlInProse = (text) => looksLikeDsmlToolCall(text)
    ${coreHelpers}
    ${protocolHelpers}
    module.exports = { stripCommandMarkdown, extractCommand, looksLikeCommandReply }
  `
  const module = { exports: {} }
  new Script(stub, { filename: 'command-prose-subset.js' }).runInNewContext({
    module,
    exports: module.exports,
    JSON,
    Math,
    Number,
    String,
    Array,
    Object,
    RegExp,
    Set,
    Map
  })
  return module.exports
}

const stripHelper = loadStripHelper()

test('stripCommandMarkdown keeps prose and markdown table while stripping trailing executable command fence', () => {
  const markdown = [
    '目前已完成第一轮真实 Chrome 验收，测试版本为 `60bd712`。',
    '',
    '### 已确认的结果',
    '',
    '| 验收项 | 结果 |',
    '| --- | --- |',
    '| 首页静默刷新 | 通过 |',
    '| 快速连续点击 | 尚需核实请求去重 |',
    '',
    '接下来重点核对搜索条件、页码和滚动位置。',
    '',
    '```json',
    '{"command":"node check.mjs","description":"补测去重","terminal":"t2","timeout_seconds":120}',
    '```'
  ].join('\n')

  const parsed = stripHelper.extractCommand(markdown)
  assert.ok(parsed)
  const prose = stripHelper.stripCommandMarkdown(markdown, parsed)
  assert.match(prose, /目前已完成第一轮真实 Chrome 验收/)
  assert.match(prose, /\| 首页静默刷新 \| 通过 \|/)
  assert.match(prose, /接下来重点核对搜索条件、页码和滚动位置。/)
  assert.doesNotMatch(prose, /"command"/)
  assert.doesNotMatch(prose, /node check\.mjs/)
})

test('stripCommandMarkdown handles bare command JSON, JSON label line, and preserves non-command code blocks', () => {
  const bare = '先汇报当前进度。\n\n{"command":"echo ok","description":"check"}'
  assert.equal(stripHelper.stripCommandMarkdown(bare, stripHelper.extractCommand(bare)), '先汇报当前进度。')

  const labeled = [
    '示例片段如下：',
    '',
    '```js',
    'console.log("keep me")',
    '```',
    '',
    'JSON',
    '```json',
    '{"command":"echo ok","description":"check"}',
    '```'
  ].join('\n')
  const stripped = stripHelper.stripCommandMarkdown(labeled, stripHelper.extractCommand(labeled))
  assert.match(stripped, /console\.log\("keep me"\)/)
  assert.doesNotMatch(stripped, /echo ok/)
  assert.doesNotMatch(stripped, /\nJSON\s*$/)

  // Quoted previous command inside blockquote is preserved while trailing executable fence is removed.
  const quoted = '> 之前执行过 `{"command":"old","description":"x"}`\n\n请看结果。\n\n```json\n{"command":"new","description":"y"}\n```'
  const strippedQuoted = stripHelper.stripCommandMarkdown(quoted, stripHelper.extractCommand(quoted))
  assert.equal(strippedQuoted, '')
})

test('stripCommandMarkdown returns empty string for pure commands and non-command protocols', () => {
  const pureFence = '```json\n{"command":"ls","description":"list"}\n```'
  assert.equal(stripHelper.stripCommandMarkdown(pureFence), '')
  assert.equal(stripHelper.stripCommandMarkdown('{"command":"ls","description":"list"}'), '')

  const readFiles = '先读文件。\n\n```json\n{"type":"read_files","description":"read","files":[{"path":"a.ts"}]}\n```'
  assert.equal(stripHelper.stripCommandMarkdown(readFiles), '')

  const question = '有几个问题。\n\n```json\n{"type":"questions","questions":[{"question":"选哪个？"}]}\n```'
  assert.equal(stripHelper.stripCommandMarkdown(question), '')
})

test('FocusChat and buildFocusTurnTimeline display verified commandProse while keeping legacy command segments hidden', () => {
  const focusShared = loadTs('../src/shared/focus-chat.ts')
  const focusHistory = loadTs('../src/shared/focus-history.ts', { './focus-chat': focusShared })
  const focusChatMod = loadTs('../src/main/focus-chat.ts', {
    '../shared/focus-chat': focusShared,
    '../shared/focus-history': focusHistory,
    '../shared/platform-accounts': loadTs('../src/shared/platform-accounts.ts')
  })

  const chat = new focusChatMod.FocusChat('sess-1', {
    listFocusTurns: () => [],
    saveFocusTurn() {}
  })
  chat.context('chatgpt', 'conv-1')
  chat.begin('chatgpt', 'conv-1', '验收项目')
  const prose = '已确认第一轮验收结果：\n\n| 项 | 结果 |\n| --- | --- |\n| 首页 | 通过 |'
  chat.command('chatgpt', 'msg-cmd-1', true, false, prose)

  let turn = chat.turns('chatgpt', 'conv-1')[0]
  assert.equal(turn.status, 'working')
  assert.equal(turn.segments[0].commandProse, true)
  assert.equal(turn.segments[0].answer, prose)

  // Calling command() again without prose must not wipe already captured prose.
  chat.command('chatgpt', 'msg-cmd-1', true, false)
  turn = chat.turns('chatgpt', 'conv-1')[0]
  assert.equal(turn.segments[0].answer, prose)

  const recordMap = new Map([['msg-cmd-1', {
    messageId: 'msg-cmd-1',
    conversationId: 'conv-1',
    kind: 'command',
    command: 'echo hi',
    description: '补测',
    status: 'done',
    exitCode: 0,
    output: 'ok',
    createdAt: Date.now()
  }]])
  const blocks = focusHistory.buildFocusTurnTimeline(turn, recordMap, 'chatgpt', new Map())
  assert.equal(blocks[0].process.executions[0].messageId, 'msg-cmd-1')
  assert.equal(blocks[0].answer.text, prose)

  // Legacy command segment without commandProse remains hidden even if answer is populated.
  const legacyTurn = structuredClone(turn)
  delete legacyTurn.segments[0].commandProse
  const legacyBlocks = focusHistory.buildFocusTurnTimeline(legacyTurn, recordMap, 'chatgpt', new Map())
  assert.equal(legacyBlocks[0].answer, null)

  // Backfilling a pre-fix empty command segment requires explicit commandProse: true.
  const chat2 = new focusChatMod.FocusChat('sess-2', {
    listFocusTurns: () => [],
    saveFocusTurn() {}
  })
  chat2.context('chatgpt', 'conv-2')
  chat2.begin('chatgpt', 'conv-2', '旧会话')
  chat2.command('chatgpt', 'msg-old', true, false)
  chat2.refreshAnswer('chatgpt', 'conv-2', 'msg-old', prose)
  assert.equal(chat2.turns('chatgpt', 'conv-2')[0].segments[0].answer, '')
  chat2.refreshAnswer('chatgpt', 'conv-2', 'msg-old', prose, { commandProse: true })
  assert.equal(chat2.turns('chatgpt', 'conv-2')[0].segments[0].answer, prose)
  assert.equal(chat2.turns('chatgpt', 'conv-2')[0].segments[0].commandProse, true)
})

test('send-interceptor wires stripCommandMarkdown into command, history refresh, and focusSnapshot', () => {
  assert.match(interceptorText, /const prose = markdown \? stripCommandMarkdown\(markdown, parsed\) : ''/)
  assert.match(interceptorText, /commandProse \? \{ commandProse: true \} : \{\}/)
  assert.match(interceptorText, /const commandProseOf = \(raw, node\) =>/)
  assert.match(interceptorText, /\.\.\.\(answerCommandProse \? \{ commandProse: true \} : \{\}\)/)
})
