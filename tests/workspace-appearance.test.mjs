// User-run only: node --experimental-strip-types --test tests/workspace-appearance.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { defaultPalette, isAppearance, paletteTheme, readAppearance } from '../src/shared/appearance.ts'
import { readLayout, sessionLayoutKey } from '../src/renderer/src/workspace-layout.ts'
import { subscribeWithSnapshot } from '../src/renderer/src/subscribe-with-snapshot.ts'
import { executionStatus } from '../src/renderer/src/execution-status.ts'

const store = (values = {}) => ({ getSetting: key => values[key] ?? null })

test('legacy themes keep their brightness and unknown preferences fall back safely', () => {
  for (const [theme, expected] of [['light', 'mist'], ['dark', 'orbit']]) {
    assert.equal(defaultPalette(theme), expected)
    assert.equal(readAppearance(store(), theme).palette, expected)
    assert.equal(readAppearance(store({ 'appearance.palette': 'invalid' }), theme).palette, expected)
  }
  assert.equal(isAppearance({ palette: 'pulse', largeText: '1', reduceTransparency: false }), false)
  assert.equal(isAppearance({ palette: 'invalid', largeText: true, reduceTransparency: false }), false)
})

test('stored palette and readability options survive without losing the system preference', () => {
  for (const palette of ['orbit', 'mist', 'pulse', 'forge', 'system']) {
    const saved = readAppearance(store({ 'appearance.palette': palette,
      'appearance.largeText': '1', 'appearance.reduceTransparency': '1' }), 'light')
    assert.deepEqual(saved, { palette, largeText: true, reduceTransparency: true })
    assert.ok(isAppearance(saved))
    if (palette !== 'system') assert.equal(paletteTheme(palette), ['orbit', 'pulse'].includes(palette) ? 'dark' : 'light')
  }
})

test('layouts and panel preferences are isolated by session and layout, retaining legacy split keys', () => {
  const data = new Map()
  const storage = { getItem: key => data.get(key) ?? null }
  const ids = ['A', 'B', 'C', 'D']
  for (const [index, layout] of ['dual', 'review', 'focus', 'split'].entries()) {
    data.set(sessionLayoutKey('layout.workspace', ids[index]), layout)
  }
  assert.deepEqual([...ids, 'A'].map(id => readLayout(id, storage)), ['dual', 'review', 'focus', 'split', 'dual'])
  assert.equal(sessionLayoutKey('layout.panelTab', 'A', 'split'), 'layout.panelTab.A')
  const keys = ids.flatMap(id => ['split', 'focus', 'review', 'dual'].map(layout => sessionLayoutKey('layout.panelTab', id, layout)))
  assert.equal(new Set(keys).size, keys.length)
  assert.equal(readLayout('X', { getItem: () => 'invalid' }), 'split')
  assert.equal(readLayout('X', { getItem() { throw new Error('storage disabled') } }), 'split')
})

const terminal = { alive: true, shellLabel: 'PowerShell', cwd: 'C:\\projects\\really-long-project-name\\packages\\desktop' }
const manual = { mode: 'manual' }
const enabled = { installed: true, enabled: true }

test('local status keeps the full Windows path accessible and distinguishes execution modes', () => {
  const local = { attached: false }
  const result = executionStatus(terminal, local, false, manual, enabled)
  assert.equal(result.name, '本机 · PowerShell')
  assert.equal(result.directory, '…\\packages\\desktop')
  assert.ok(result.title.includes(terminal.cwd))
  assert.equal(result.mode, '手动确认')
  assert.equal(executionStatus(terminal, local, false, { mode: 'auto' }, enabled).mode, '自动执行')
  assert.equal(executionStatus(terminal, local, false, { paused: true }, enabled).mode, '已暂停')
  assert.equal(executionStatus(terminal, local, false, manual, { enabled: false }).mode, '普通对话')
})

test('SSH status uses the model directory and never falls back to the local path on disconnect', () => {
  const host = { attached: true, name: 'Demo', status: 'connected', remoteExec: true, modelCwd: '/srv/demo', cwd: '/tmp' }
  const status = overrides => executionStatus(terminal, { ...host, ...overrides }, false, manual, enabled)
  assert.equal(status({}).directory, '/srv/demo')
  for (const overrides of [{ status: 'disconnected' }, { remoteExec: false }, { status: 'connecting' }]) {
    const result = status(overrides)
    assert.equal(result.name, 'SSH · Demo')
    assert.equal(result.cwd, '')
    assert.ok(result.status)
    assert.ok(!result.title.includes(terminal.cwd))
  }
})

test('a late snapshot cannot replace newer terminal data or retarget a switched workspace', async () => {
  for (const scenario of ['initial', 'live', 'switched', 'live-before-error']) {
    const seen = []
    let push, resolve, reject
    const pending = new Promise((done, fail) => { resolve = done; reject = fail })
    const off = subscribeWithSnapshot(() => pending, listener => {
      push = listener
      return () => seen.push('cleanup')
    }, value => seen.push(value), () => seen.push('error'))
    if (scenario.startsWith('live')) push('latest')
    if (scenario === 'switched') off()
    if (scenario === 'live-before-error') reject(new Error('stale'))
    else resolve('initial')
    await Promise.resolve()
    assert.deepEqual(seen, [scenario === 'switched' ? 'cleanup' : scenario === 'initial' ? 'initial' : 'latest'])
  }
})
