// Offline unit tests for active-command page badge building, injected DOM script,
// and CurrentExecutionCard selection logic.
// Run: node --test tests/active-command-badge.test.mjs
// No Electron, network, real session partition, or external DOM runtime.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Script } from 'node:vm'
import { test } from 'node:test'
import ts from 'typescript'

function loadTs(relativePath, dependencies = {}) {
  const exports = {}
  const mod = { exports }
  const code = ts.transpileModule(readFileSync(new URL(relativePath, import.meta.url), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX
    }
  }).outputText
  new Script(code).runInNewContext({
    exports,
    module: mod,
    console,
    require(name) {
      if (name in dependencies) return dependencies[name]
      throw new Error(`Unexpected test dependency: ${name}`)
    }
  })
  return mod.exports
}

const mounted = loadTs('../src/shared/mounted-terminals.ts')
const { buildActiveCommandBadges, MAX_ACTIVE_COMMAND_BADGES } = loadTs('../src/shared/active-command-badge.ts', {
  './mounted-terminals': mounted
})
const { selectCurrentExecution, executionLabel, executionTimeoutLabel } = loadTs('../src/renderer/src/components/CurrentExecutionCard.tsx', {
  react: { useEffect: () => {}, useState: init => [typeof init === 'function' ? init() : init, () => {}] },
  'react/jsx-runtime': { jsx: () => null, jsxs: () => null }
})

function makeRecord(overrides = {}) {
  return {
    messageId: 'm1',
    conversationId: 'c1',
    command: 'echo hi',
    kind: 'command',
    fileRequest: null,
    deliveryStatus: null,
    description: '测试命令',
    timeoutSeconds: 60,
    status: 'done',
    exitCode: 0,
    output: '',
    createdAt: 1,
    startedAt: 1,
    finishedAt: 2,
    ...overrides
  }
}

function makeTerminal(id, label, options = {}) {
  return {
    id,
    isPrimary: id === 't1',
    role: '',
    kind: 'local',
    label,
    target: label,
    cwd: '/tmp',
    shellKind: 'posix',
    shellLabel: 'bash',
    alive: true,
    running: false,
    status: 'connected',
    message: '',
    ripgrep: 'available',
    canReadFiles: true,
    sendDelaySeconds: 0,
    lines: [],
    ...options
  }
}

const plain = value => JSON.parse(JSON.stringify(value))

test('buildActiveCommandBadges returns empty when no commands are running or waiting', () => {
  const mountedState = { multiTerminal: true, terminals: [makeTerminal('t1', '红魔服务器'), makeTerminal('t2', '本机 · PowerShell')] }
  assert.deepEqual(plain(buildActiveCommandBadges([], mountedState)), { items: [], extraCount: 0 })
  assert.deepEqual(plain(buildActiveCommandBadges([
    makeRecord({ status: 'done' }),
    makeRecord({ messageId: 'm2', status: 'failed' }),
    makeRecord({ messageId: 'm3', status: 'timeout' }),
    makeRecord({ messageId: 'm4', status: 'interrupted' }),
    makeRecord({ messageId: 'm5', status: 'skipped' })
  ], mountedState)), { items: [], extraCount: 0 })
})

test('buildActiveCommandBadges omits t1 prefix in single-terminal mode', () => {
  const mountedState = { multiTerminal: false, terminals: [makeTerminal('t1', '红魔服务器')] }
  const result = plain(buildActiveCommandBadges([
    makeRecord({ status: 'running', description: '检查服务\n状态' })
  ], mountedState))
  assert.equal(result.extraCount, 0)
  assert.deepEqual(result.items, [{
    terminalId: 't1',
    label: '红魔服务器',
    status: '执行中',
    tone: 'running',
    description: '检查服务 状态'
  }])
})

test('buildActiveCommandBadges labels read_files and waiting states accurately', () => {
  const mountedState = { multiTerminal: true, terminals: [makeTerminal('t1', '红魔服务器'), makeTerminal('t2', '本机 · PowerShell')] }
  const runningFiles = plain(buildActiveCommandBadges([
    makeRecord({ terminalId: 't2', targetLabel: 't2 · 本机 · PowerShell', kind: 'read_files', status: 'running' })
  ], mountedState))
  assert.equal(runningFiles.items[0].status, '读取中')
  assert.equal(runningFiles.items[0].tone, 'running')
  assert.equal(runningFiles.items[0].label, 't2 · 本机 · PowerShell')

  const waiting = plain(buildActiveCommandBadges([
    makeRecord({ messageId: 'm1', terminalId: 't1', status: 'blocked' }),
    makeRecord({ messageId: 'm2', terminalId: 't2', kind: 'read_files', status: 'done', deliveryStatus: 'failed' })
  ], mountedState))
  assert.deepEqual(waiting.items.map(item => [item.terminalId, item.status, item.tone]), [
    ['t1', '需确认', 'waiting'],
    ['t2', '回传失败', 'waiting']
  ])
})

test('buildActiveCommandBadges shows concurrent running terminals ahead of waiting ones and caps overflow', () => {
  const terminals = Array.from({ length: 6 }, (_, i) => makeTerminal(`t${i + 1}`, `节点${i + 1}`, i === 1 ? { role: '前端' } : {}))
  const records = [
    makeRecord({ messageId: 'w1', terminalId: 't1', status: 'pending' }),
    makeRecord({ messageId: 'r2', terminalId: 't2', status: 'running', description: 'a'.repeat(100) }),
    makeRecord({ messageId: 'w2', terminalId: 't2', status: 'pending' }),
    makeRecord({ messageId: 'r3', terminalId: 't3', status: 'running' }),
    makeRecord({ messageId: 'r4', terminalId: 't4', status: 'running' }),
    makeRecord({ messageId: 'r5', terminalId: 't5', status: 'running' }),
    makeRecord({ messageId: 'w6', terminalId: 't6', status: 'pending' })
  ]
  const result = plain(buildActiveCommandBadges(records, { multiTerminal: true, terminals }))
  assert.equal(result.items.length, MAX_ACTIVE_COMMAND_BADGES)
  assert.equal(result.extraCount, 2)
  assert.deepEqual(result.items.map(item => [item.terminalId, item.tone]), [
    ['t2', 'running'],
    ['t3', 'running'],
    ['t4', 'running'],
    ['t5', 'running']
  ])
  assert.equal(result.items[0].label, 't2 · 前端 · 节点2')
  assert.equal(result.items[0].description.length, 80)
  assert.ok(result.items[0].description.endsWith('…'))
})

test('selectCurrentExecution prioritizes running, then newest waiting, then latest record', () => {
  const doneOld = makeRecord({ messageId: '1', status: 'done', command: 'old' })
  const pending1 = makeRecord({ messageId: '2', status: 'pending', command: 'p1' })
  const pending2 = makeRecord({ messageId: '3', status: 'blocked', command: 'p2' })
  const doneNew = makeRecord({ messageId: '4', status: 'done', command: 'new' })
  const running = makeRecord({ messageId: '5', status: 'running', command: 'run' })

  assert.equal(selectCurrentExecution([]), null)
  assert.equal(selectCurrentExecution([doneOld, doneNew])?.messageId, '4')
  assert.equal(selectCurrentExecution([doneOld, pending1, pending2, doneNew])?.messageId, '3')
  assert.equal(selectCurrentExecution([doneOld, pending1, running, pending2])?.messageId, '5')
  assert.equal(executionLabel(makeRecord({ kind: 'read_files', status: 'done', deliveryStatus: 'failed' })), '回传失败')
})

test('active-command-badge.js avoids innerHTML, uses closed shadow root + popover, and reports focus clicks', () => {
  class FakeElement {
    constructor(tag) {
      this.tagName = tag.toUpperCase()
      this.attrs = new Map()
      this.dataset = {}
      this.children = []
      this.listeners = new Map()
      this.hidden = false
      this.isConnected = false
      this.popoverOpen = false
      this.textContent = ''
      this.shadow = null
    }
    setAttribute(name, value) { this.attrs.set(name, String(value)) }
    getAttribute(name) { return this.attrs.get(name) ?? null }
    attachShadow(opts) {
      assert.equal(opts.mode, 'closed')
      this.shadow = new FakeElement('#shadow-root')
      return this.shadow
    }
    append(...nodes) {
      for (const node of nodes) {
        if (this.tagName === 'BODY') node.isConnected = true
        this.children.push(node)
      }
    }
    replaceChildren(...nodes) { this.children = nodes }
    addEventListener(type, fn) { this.listeners.set(type, fn) }
    matches(selector) { return selector === ':popover-open' ? this.popoverOpen : false }
    showPopover() { this.popoverOpen = true }
    hidePopover() { this.popoverOpen = false }
    set innerHTML(_value) { throw new Error('innerHTML must never be used (Trusted Types)') }
  }

  const body = new FakeElement('body')
  const logs = []
  const fakeWindow = {}
  const source = readFileSync(new URL('../src/main/injected/active-command-badge.js', import.meta.url), 'utf8')
  new Script(source).runInNewContext({
    window: fakeWindow,
    document: { body, createElement: tag => new FakeElement(tag) },
    console: { log: message => logs.push(message) }
  })

  const badge = fakeWindow.__cmdTerminalActiveCommandBadge
  assert.ok(badge)

  badge.configure({
    theme: 'dark',
    css: '.acb-pill {}',
    reportTag: '[tag] ',
    items: [
      { terminalId: 't2', label: 't2 · 本机 · PowerShell', status: '执行中', tone: 'running', description: '跑单测' },
      { terminalId: 'invalid!', label: 'bad', status: '执行中', tone: 'running', description: '' }
    ],
    extraCount: 2
  })

  assert.equal(body.children.length, 1)
  const host = body.children[0]
  assert.equal(host.getAttribute('popover'), 'manual')
  assert.equal(host.dataset.theme, 'dark')
  assert.equal(host.hidden, false)
  assert.equal(host.popoverOpen, true)

  const list = host.shadow.children[1]
  assert.equal(list.children.length, 2) // 1 valid pill + 1 extra badge
  const pill = list.children[0]
  assert.equal(pill.getAttribute('data-tone'), 'running')
  assert.equal(list.children[1].textContent, '另有 2 个终端活动')

  let prevented = false
  let stopped = false
  pill.listeners.get('click')({
    preventDefault() { prevented = true },
    stopPropagation() { stopped = true }
  })
  assert.equal(prevented, true)
  assert.equal(stopped, true)
  assert.deepEqual(logs, ['[tag] {"event":"focus-terminal","terminalId":"t2"}'])

  badge.configure({ items: [], extraCount: 0 })
  assert.equal(host.hidden, true)
  assert.equal(host.popoverOpen, false)
  assert.equal(list.children.length, 0)
})

test('executionTimeoutLabel shows countdown while running foreground commands', () => {
  const start = 1_000_000
  const running = makeRecord({ status: 'running', startedAt: start, finishedAt: null, exitCode: null, timeoutSeconds: 120 })
  assert.deepEqual(JSON.parse(JSON.stringify(executionTimeoutLabel(running, start))), {
    text: '120s 后超时',
    title: '总超时 120s，剩余 120s'
  })
  assert.deepEqual(JSON.parse(JSON.stringify(executionTimeoutLabel(running, start + 42_100))), {
    text: '78s 后超时',
    title: '总超时 120s，剩余 78s'
  })
  assert.deepEqual(JSON.parse(JSON.stringify(executionTimeoutLabel(running, start + 120_500))), {
    text: '即将超时',
    title: '已达到超时阈值 120s，等待命令终止'
  })
  assert.deepEqual(JSON.parse(JSON.stringify(executionTimeoutLabel({ ...running, startedAt: null }, start))), {
    text: '超时 120s'
  })
  assert.deepEqual(JSON.parse(JSON.stringify(executionTimeoutLabel({ ...running, status: 'done' }, start + 5000))), {
    text: '超时 120s'
  })
  assert.deepEqual(JSON.parse(JSON.stringify(executionTimeoutLabel({ ...running, background: true }, start))), {
    text: '后台任务 · 软件监控'
  })
  assert.deepEqual(JSON.parse(JSON.stringify(executionTimeoutLabel({ ...running, kind: 'read_files' }, start))), {
    text: '文件读取'
  })
})
