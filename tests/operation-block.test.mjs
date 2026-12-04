// User-run only: node --test tests/operation-block.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import * as jsxRuntime from 'react/jsx-runtime'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

const source = path => readFileSync(new URL(path, import.meta.url), 'utf8')
const compilerOptions = { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX }

function moduleAt(path, dependencies = {}) {
  const exports = {}
  new Script(ts.transpileModule(source(path), { compilerOptions }).outputText)
    .runInNewContext({ exports, require: name => dependencies[name] ?? {} })
  return exports
}

const { operationBlock } = moduleAt('../src/shared/operation-block.ts')
const { default: Controls } = moduleAt('../src/renderer/src/components/FocusModelSettings.tsx', { 'react/jsx-runtime': jsxRuntime })

test('reports the highest-priority applicable restriction and a relevant next action', () => {
  const cases = [
    ['question', '模型正在等你回答问题。回答并等任务结束后', 'question'],
    ['editing', '正在编辑消息。发送或取消编辑后', null],
    ['sending', '消息正在发送。发送完成后，如果没有任务在运行', null],
    ['stopping', '正在停止生成。停止后', null],
    ['compaction', '正在压缩会话或生成交接文档。完成或取消后', null],
    ['queue', '发送队列中还有消息。处理完后', null],
    ['paused', '任务已暂停，但尚未结束。恢复并等它完成，或结束任务后', 'control'],
    ['task', '任务正在运行。等它完成或结束任务后', 'control'],
    ['answering', '模型正在回答。回答结束后', null]
  ]
  const active = Object.fromEntries(cases.map(([reason]) => [reason, true]))
  for (const [reason, copy, action] of cases) {
    const block = operationBlock(active, '刷新页面')
    assert.equal(block.reason, reason)
    assert.equal(block.message, copy + '，可刷新页面。')
    assert.equal(block.action, action)
    active[reason] = false
  }
  assert.equal(operationBlock(active, '刷新页面'), null)
  assert.match(operationBlock({ task: true }, '新建对话').message, /也可以在左侧新建聊天。$/)
})

test('model refresh is keyboard-accessible while blocked, while a pending request disables it natively', () => {
  const props = {
    settings: { model: 'example', models: [{ value: 'example', label: 'Example' }], efforts: [] },
    disabled: true, showEffort: false,
    block: operationBlock({ task: true }, '调整模型设置'),
    onChange() {}, onRefresh() {}, onBlocked() {}
  }
  const busy = renderToStaticMarkup(Controls({ ...props, pending: null }))
  const refresh = busy.match(/<button[^>]*>/)?.[0] ?? ''
  assert.match(refresh, /aria-disabled="true"/)
  assert.doesNotMatch(refresh, /\sdisabled=/)
  assert.match(busy, /data-operation-blocked=""/)
  assert.match(busy, /<select disabled=""/)

  const pending = renderToStaticMarkup(Controls({ ...props, pending: 'read' }))
  const disabledRefresh = pending.match(/<button[^>]*>/)?.[0] ?? ''
  assert.match(disabledRefresh, /\sdisabled=""/)
  assert.doesNotMatch(disabledRefresh, /aria-disabled=/)
})

test('page commands report busy during a task, while stopping a load still dispatches', () => {
  const path = '../src/main/session-runtime.ts'
  const file = ts.createSourceFile(path, source(path), ts.ScriptTarget.Latest, true)
  function find(node) {
    if (ts.isMethodDeclaration(node) && node.name.getText(file) === 'sendEmbedCommand') return node
    return ts.forEachChild(node, find)
  }
  const method = find(file)
  assert.ok(method)
  const implementation = new Script(ts.transpileModule(`({${method.getText(file)}}).sendEmbedCommand`, { compilerOptions }).outputText).runInNewContext()
  const calls = []
  const runtime = {
    taskRunning: () => true, pendingCompaction: 'existing',
    embed: { command: command => { calls.push(command); return true } }
  }
  assert.equal(implementation.call(runtime, 'reload'), 'busy')
  assert.equal(implementation.call(runtime, 'home'), 'busy')
  assert.deepEqual(calls, [])
  assert.equal(implementation.call(runtime, 'stop'), 'ok')
  assert.deepEqual(calls, ['stop'])
  assert.equal(runtime.pendingCompaction, 'existing')
  runtime.taskRunning = () => false
  runtime.embed.command = () => false
  assert.equal(implementation.call(runtime, 'home'), 'unavailable')
})
