// User-run only: node --test tests/composer-paste.test.mjs
// Isolated unit tests for linear trimPastedLines, large-text paste planning,
// execCommand bypass on large textarea inserts, and group mention fast path.
// No Electron, browser profile, network, shell, or application storage.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

function loadTs(relativePath, globals = {}) {
  const exports = {}
  const module = { exports }
  const code = ts.transpileModule(readFileSync(new URL(relativePath, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  new Script(code, { filename: relativePath }).runInNewContext({
    exports,
    module,
    TextEncoder,
    Date,
    Math,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    RegExp,
    Error,
    ...globals,
    require(name) {
      throw new Error(`Unexpected dependency: ${name}`)
    }
  })
  return module.exports
}

const paste = loadTs('../src/renderer/src/composer-paste.ts')
const groupChat = loadTs('../src/shared/group-chat.ts')
const {
  COMPOSER_EXEC_INSERT_MAX,
  COMPOSER_TEXT_MAX,
  trimPastedLines,
  nextPastedTextFilename,
  planLargeTextPaste,
  insertTextareaText
} = paste

test('trimPastedLines strips leading and trailing blank lines in linear time while preserving inner content', () => {
  assert.equal(trimPastedLines(''), '')
  assert.equal(trimPastedLines('  \t\r\n\n  indented\n\n  middle\n  \t \r\n\n'), '  indented\n\n  middle')
  assert.equal(trimPastedLines('single line  '), 'single line  ')
  assert.equal(trimPastedLines('  \n\t\r\n  '), '  ')

  // Regression: the previous regex had O(N^2) backtracking on long runs of blank lines.
  const pathological = 'start' + '\n'.repeat(80_000) + 'end\n\n'
  const started = performance.now()
  const trimmed = trimPastedLines(pathological)
  const elapsedMs = performance.now() - started
  assert.equal(trimmed, 'start' + '\n'.repeat(80_000) + 'end')
  assert.ok(elapsedMs < 100, `trimPastedLines took too long: ${elapsedMs}ms`)
})

test('planLargeTextPaste inserts text within limit and converts oversized text into a .txt attachment when allowed', () => {
  const normal = planLargeTextPaste({
    currentValue: 'hello ',
    selectionStart: 6,
    selectionEnd: 6,
    pastedText: 'world',
    maxLength: COMPOSER_TEXT_MAX,
    canAttachFile: true,
    remainingFileSlots: 3,
    remainingFileBytes: 25 * 1024 * 1024,
    maxFileBytes: 20 * 1024 * 1024,
    existingFileNames: []
  })
  assert.deepEqual({ ...normal }, { kind: 'insert', text: 'world', notice: '' })

  const huge = '日志行内容 ABC123\n'.repeat(3_000) // ~39k chars > 20,000
  const attached = planLargeTextPaste({
    currentValue: '',
    selectionStart: 0,
    selectionEnd: 0,
    pastedText: huge,
    maxLength: COMPOSER_TEXT_MAX,
    canAttachFile: true,
    remainingFileSlots: 2,
    remainingFileBytes: 20 * 1024 * 1024,
    maxFileBytes: 20 * 1024 * 1024,
    existingFileNames: ['pasted-text.txt']
  })
  assert.equal(attached.kind, 'attach')
  assert.equal(attached.fileName, 'pasted-text-2.txt')
  assert.equal(attached.text, huge)
  assert.ok(attached.byteLength > huge.length)
  assert.match(attached.notice, /pasted-text-2\.txt/)
  assert.equal(nextPastedTextFilename(['pasted-text.txt', 'pasted-text-2.txt']), 'pasted-text-3.txt')
})

test('planLargeTextPaste truncates safely without splitting surrogate pairs when attachments are unavailable or full', () => {
  // Put an emoji (2 UTF-16 code units) across the truncation boundary.
  const emoji = '😀'
  const pasted = 'a'.repeat(9) + emoji + 'b'.repeat(20)
  const truncated = planLargeTextPaste({
    currentValue: '',
    selectionStart: 0,
    selectionEnd: 0,
    pastedText: pasted,
    maxLength: 10,
    canAttachFile: false,
    attachUnavailableReason: 'AI Studio 暂不支持附件',
    remainingFileSlots: 3,
    remainingFileBytes: 25 * 1024 * 1024,
    maxFileBytes: 20 * 1024 * 1024,
    existingFileNames: []
  })
  assert.equal(truncated.kind, 'truncate')
  assert.equal(truncated.text, 'a'.repeat(9))
  assert.match(truncated.notice, /AI Studio 暂不支持附件/)

  const fullSlots = planLargeTextPaste({
    currentValue: 'x'.repeat(20),
    selectionStart: 20,
    selectionEnd: 20,
    pastedText: 'y'.repeat(50),
    maxLength: 20,
    canAttachFile: true,
    remainingFileSlots: 0,
    remainingFileBytes: 25 * 1024 * 1024,
    maxFileBytes: 20 * 1024 * 1024,
    existingFileNames: []
  })
  assert.equal(fullSlots.kind, 'truncate')
  assert.equal(fullSlots.text, '')
  assert.match(fullSlots.notice, /附件数量已达上限/)
})

test('insertTextareaText uses execCommand only for small pastes and bypasses it for large pastes', () => {
  const execCalls = []
  const rafCallbacks = []
  const helper = loadTs('../src/renderer/src/composer-paste.ts', {
    document: {
      execCommand: (cmd, ui, val) => {
        execCalls.push({ cmd, ui, length: val.length })
        return true
      }
    },
    requestAnimationFrame: cb => { rafCallbacks.push(cb); return 1 }
  })

  const makeInput = (value, selectionStart = value.length, selectionEnd = value.length) => ({
    value,
    selectionStart,
    selectionEnd,
    isConnected: true,
    focused: false,
    caret: null,
    focus() { this.focused = true },
    setSelectionRange(s, e) { this.caret = [s, e] }
  })

  // Small paste uses execCommand to keep Ctrl+Z undo history.
  const smallInput = makeInput('hi ')
  let appliedSmall = null
  helper.insertTextareaText(smallInput, 'there', (v, c) => { appliedSmall = [v, c] }, COMPOSER_TEXT_MAX)
  assert.equal(execCalls.length, 1)
  assert.equal(appliedSmall, null)

  // Large paste (> COMPOSER_EXEC_INSERT_MAX) bypasses execCommand and updates directly with clamping.
  const largeInput = makeInput('prefix:')
  let appliedLarge = null
  const bigText = 'L'.repeat(COMPOSER_EXEC_INSERT_MAX + 500)
  helper.insertTextareaText(largeInput, bigText, (v, c) => {
    largeInput.value = v
    appliedLarge = [v, c]
  }, COMPOSER_TEXT_MAX)
  assert.equal(execCalls.length, 1)
  assert.equal(appliedLarge[0], 'prefix:' + bigText)
  assert.equal(appliedLarge[1], 7 + bigText.length)
  for (const cb of rafCallbacks) cb()
  assert.deepEqual(largeInput.caret, [7 + bigText.length, 7 + bigText.length])
})

test('findGroupMentionRanges short-circuits immediately when text has no @ symbol', () => {
  const bigLog = 'INFO 2027-01-02 request completed in 12ms\n'.repeat(5_000)
  const agents = [{ id: 'a1', name: '前端' }, { id: 'a2', name: '后端' }]
  const started = performance.now()
  const ranges = groupChat.findGroupMentionRanges(bigLog, agents)
  const elapsedMs = performance.now() - started
  assert.deepEqual([...ranges], [])
  assert.ok(elapsedMs < 50, `findGroupMentionRanges took too long: ${elapsedMs}ms`)
})
