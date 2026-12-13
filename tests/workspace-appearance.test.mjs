// User-run offline checks. No Electron, network, shell or persisted preferences.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'
import { readLayout, sessionLayoutKey, layouts } from '../src/renderer/src/workspace-layout.ts'
import { subscribeWithSnapshot } from '../src/renderer/src/subscribe-with-snapshot.ts'

test('restoring a layout isolates sessions and presets and preserves existing split preferences', () => {
  const data = new Map([['layout.workspace.A', 'dual'], ['layout.workspace.B', 'review'], ['layout.workspace.C', 'unknown']])
  const storage = { getItem: key => data.get(key) ?? null }
  assert.deepEqual(['A', 'B', 'C', 'D', 'A'].map(id => readLayout(id, storage)), ['dual', 'review', 'split', 'split', 'dual'])
  assert.equal(readLayout('A', { getItem() { throw new Error('disabled') } }), 'split')
  for (const key of ['layout.panelTab', 'layout.panelCollapsed', 'layout.height']) {
    assert.equal(sessionLayoutKey(key, 'A', 'split'), key + '.A')
    const keys = ['A', 'B'].flatMap(id => layouts.map(layout => sessionLayoutKey(key, id, layout)))
    assert.equal(new Set(keys).size, 8)
  }
})

test('the first read is subscribed before dispatch and cannot replace a live update or a new session', async () => {
  for (const scenario of ['initial', 'live', 'disposed']) {
    for (const fail of [false, true]) {
      const seen = []
      let push, resolve, reject, detached = false
      const pending = new Promise((done, error) => { resolve = done; reject = error })
      const off = subscribeWithSnapshot(() => {
        assert.equal(typeof push, 'function')
        if (scenario === 'live') push('live')
        return pending
      }, listener => {
        push = listener
        return () => { detached = true }
      }, value => seen.push(value), error => seen.push(error.message))
      if (scenario === 'disposed') off()
      if (fail) reject(new Error('read error'))
      else resolve('initial')
      await pending.catch(() => {})
      if (scenario !== 'disposed') off()
      push('late')
      assert.equal(detached, true)
      assert.deepEqual(seen, scenario === 'disposed' ? [] : [scenario === 'live' ? 'live' : fail ? 'read error' : 'initial'])
    }
  }
})

test('manual extra terminal creation is bound to the session and SSH target at click time', () => {
  const source = ts.createSourceFile('index.ts', readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8'), ts.ScriptTarget.ES2022, true)
  let handler
  function visit(node) {
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'ipcMain.handle' &&
        node.arguments[0]?.getText(source) === 'IpcChannels.extraTerminalCreate') handler = node.arguments[1]
    ts.forEachChild(node, visit)
  }
  visit(source)
  assert.ok(handler)
  let ssh = { attached: false }, created = 0
  const runtime = { id: 'A', ssh: { getState: () => ssh }, extraTerminals: { create: () => ++created } }
  const create = new Script(ts.transpileModule(`(${handler.getText(source)})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 }
  }).outputText).runInNewContext({ runtimeForEvent: () => runtime })
  assert.equal(create({}, 'A', null), 1)
  assert.equal(create({}, 'B', null), null)
  assert.equal(create({}, 'A', 'previous-host'), null)
  assert.equal(create({}), null)
  ssh = { attached: true, hostId: 'host', status: 'connected' }
  assert.equal(create({}, 'A', null), null)
  assert.equal(create({}, 'A', 'previous-host'), null)
  assert.equal(create({}, 'B', 'host'), null)
  assert.equal(create({}, 'A', 'host'), 2)
  ssh.status = 'disconnected'
  assert.equal(create({}, 'A', 'host'), null)
  assert.equal(created, 2)
})
