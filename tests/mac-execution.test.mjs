// User-run offline regression: node --test tests/mac-execution.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const source = readFileSync(new URL('../src/renderer/src/mac-execution.ts', import.meta.url), 'utf8')
const api = {}
new Script(ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
}).outputText).runInNewContext({ exports: api })

const terminal = { shellLabel: 'zsh', alive: true, cwd: '/local' }
const local = { attached: false }
const remote = { attached: true, name: 'lab', target: 'host:22', status: 'connected', remoteExec: true,
  modelCwd: '/model', ptyCwd: '/interactive' }
const auto = { mode: 'auto', paused: false }
const page = { enabled: true, installed: true }

test('a pending SSH snapshot never exposes a local execution target', () => {
  const view = api.macExecution(terminal, null, false, null, null)
  assert.doesNotMatch(view.title, /本机|local|自动执行/)
  assert.equal(view.status, '读取中')
  assert.equal(api.macExecution(terminal, local, false, auto, page).name, '本机 · zsh')
})

test('the model directory is independent of the SSH PTY and of the local shell', () => {
  const view = api.macExecution(terminal, remote, false, auto, page)
  assert.equal(view.directory, '/model')
  assert.match(view.title, /host:22/)
  for (const status of ['connecting', 'error', 'disconnected', 'connected']) {
    const waiting = api.macExecution(terminal, { ...remote, status, remoteExec: false }, false, auto, page)
    assert.equal(waiting.name, 'SSH · lab')
    assert.ok(waiting.status)
    assert.doesNotMatch(waiting.title, /本机|local|interactive|model/)
  }
})

test('device status must be ready before displaying its working directory', () => {
  const transport = { deviceName: 'lab-device', status: 'disconnected' }
  const view = api.macExecution({ ...terminal, transport }, local, true, auto, page)
  assert.equal(view.status, '已断开')
  assert.equal(view.directory, '')
  const cwd = '/very/long/path/with/several/segments/workspace/project'
  const ready = api.macExecution({ ...terminal, cwd, transport: { ...transport, status: 'ready' } }, local, true, auto, page)
  assert.equal(ready.directory, '…/workspace/project')
  assert.ok(ready.title.includes(cwd))
})

test('an auto preference is not an active mode while paused, disabled or loading', () => {
  const mode = (settings, interceptor) => api.macExecution(terminal, local, false, settings, interceptor).mode
  assert.equal(mode(auto, null), '读取中')
  assert.equal(mode(null, page), '读取中')
  assert.equal(mode(auto, { ...page, enabled: false }), '普通对话')
  assert.equal(mode(auto, { ...page, installed: false }), '等待页面')
  assert.equal(mode({ ...auto, paused: true }, page), '已暂停')
  assert.equal(mode({ mode: 'manual', paused: false }, page), '手动确认')
  assert.equal(mode(auto, page), '自动执行')
})
