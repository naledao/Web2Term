// Offline unit tests: node --test tests/deepseek-model.test.mjs
// Mocked fetch and IPC callbacks; no Electron, UI automation, or live backend.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Script, createContext } from 'node:vm'
import { test } from 'node:test'
import ts from 'typescript'

function load(path, dependencies = {}) {
  const exports = {}
  new Script(ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText).runInNewContext({
    exports, Buffer, AbortController, AbortSignal, URL, URLSearchParams, TextEncoder, fetch,
    require: name => dependencies[name] ?? {}
  })
  return exports
}

const urls = load('../src/shared/backend-url.ts')
const modelShared = load('../src/shared/deepseek-model.ts')
const adminShared = load('../src/shared/admin.ts', { './release-notes': load('../src/shared/release-notes.ts') })
const deps = {
  '../shared/backend-url': urls,
  '../shared/deepseek-model': modelShared,
  '../shared/release-notes': load('../src/shared/release-notes.ts'),
  '../shared/feedback': load('../src/shared/feedback.ts'),
  '../shared/admin': adminShared
}
const { DeepSeekModelService } = load('../src/main/deepseek-model.ts', deps)
const { AdminService } = load('../src/main/admin.ts', deps)
const BASE = 'https://example.invalid/backend'
const response = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

test('public model fetch preserves proxy prefix, omits credentials, caches and coalesces', async () => {
  let calls = 0, now = 1000, resolveFirst
  const state = { backendUrl: BASE }
  const service = new DeepSeekModelService(() => state, async (url, options) => {
    calls++
    assert.equal(url, `${BASE}/api/v1/deepseek-model`)
    assert.equal(options.method, 'GET')
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'manual')
    assert.equal(options.headers.Authorization, undefined)
    if (calls === 1) return new Promise(done => { resolveFirst = done })
    return response({ modelName: 'DeepSeek-V5', thinkingEffort: '', updatedAt: 2000 })
  }, () => now)

  const [a, b] = [service.get(), service.get()]
  resolveFirst(response({ modelName: 'DeepSeek-V4.1-Flash-1017', thinkingEffort: 'high', updatedAt: 0 }))
  const [ra, rb] = await Promise.all([a, b])
  assert.equal(calls, 1)
  assert.equal(ra.ok, true)
  assert.deepEqual(rb, ra)
  assert.equal(ra.value.modelName, 'DeepSeek-V4.1-Flash-1017')

  // Cached within refresh window.
  now += 30_000
  assert.equal((await service.get()).value.modelName, 'DeepSeek-V4.1-Flash-1017')
  assert.equal(calls, 1)

  // Forced refresh bypasses cache.
  const forced = await service.get(true)
  assert.equal(calls, 2)
  assert.equal(forced.value.modelName, 'DeepSeek-V5')
  assert.equal(forced.value.thinkingEffort, '')

  // Invalidate clears cache and bumps source revision.
  service.invalidate()
  const afterInvalidate = await service.get()
  assert.equal(calls, 3)
  assert.notEqual(afterInvalidate.source, forced.source)
})

test('model service rejects invalid responses, redirects, empty URL and aborts on invalidate', async () => {
  const empty = new DeepSeekModelService(() => ({ backendUrl: '' }), async () => { throw new Error('unexpected') })
  assert.equal((await empty.get()).ok, false)

  for (const bad of [
    { modelName: '', thinkingEffort: 'high', updatedAt: 0 },
    { modelName: 'bad\nmodel', thinkingEffort: 'high', updatedAt: 0 },
    { modelName: 'ok', thinkingEffort: 'bad\teffort', updatedAt: 0 },
    { modelName: 'ok', thinkingEffort: 'high', updatedAt: -1 }
  ]) {
    const s = new DeepSeekModelService(() => ({ backendUrl: BASE }), async () => response(bad))
    assert.equal((await s.get()).ok, false)
  }

  for (const status of [302, 404, 429, 500]) {
    const s = new DeepSeekModelService(() => ({ backendUrl: BASE }), async () => new Response('secret', { status }))
    const res = await s.get()
    assert.equal(res.ok, false)
    assert.ok(!res.message.includes('secret'))
  }

  let resolvePending, signal
  const state = { backendUrl: BASE }
  const s = new DeepSeekModelService(() => state, async (_url, options) => {
    signal = options.signal
    return new Promise(done => { resolvePending = done })
  })
  const pending = s.get()
  state.backendUrl = 'https://other.invalid'
  s.invalidate()
  assert.equal(signal.aborted, true)
  resolvePending(response({ modelName: 'Old', thinkingEffort: 'high', updatedAt: 0 }))
  assert.equal((await pending).ok, false)
})

test('admin service validates, saves and notifies main window on update', async () => {
  let changed = 0
  const calls = []
  const admin = new AdminService(
    () => ({ backendUrl: BASE, accessToken: 'tok' }),
    async (url, options) => {
      calls.push({ url, method: options.method, body: options.body ? JSON.parse(options.body) : null })
      return response({ modelName: 'DeepSeek-V5', thinkingEffort: '', updatedAt: 1793145600000 })
    },
    () => {},
    () => {},
    () => { changed++ }
  )

  const got = await admin.getDeepSeekModel()
  assert.equal(got.ok, true)
  assert.equal(calls[0].url, `${BASE}/api/v1/admin/deepseek-model`)
  assert.equal(calls[0].method, 'GET')

  assert.equal((await admin.updateDeepSeekModel({ modelName: '  ', thinkingEffort: 'high' })).ok, false)
  assert.equal((await admin.updateDeepSeekModel({ modelName: 'ok', thinkingEffort: 'a'.repeat(65) })).ok, false)
  assert.equal(calls.length, 1)

  const updated = await admin.updateDeepSeekModel({ modelName: ' DeepSeek-V5 ', thinkingEffort: '  ' })
  assert.equal(updated.ok, true)
  assert.equal(changed, 1)
  assert.equal(calls[1].method, 'PUT')
  assert.deepEqual(calls[1].body, { modelName: 'DeepSeek-V5', thinkingEffort: '' })
})

test('deepseek-model IPC handlers enforce manager and admin window guards', async () => {
  const path = '../src/main/index.ts'
  const file = ts.createSourceFile(path, readFileSync(new URL(path, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
  let managerGuard, adminGuard
  const handlers = new Map()
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'isManagerEvent') managerGuard = node
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'isAdminEvent') adminGuard = node
    if (ts.isCallExpression(node) && node.expression.getText(file) === 'ipcMain.handle') {
      const channel = node.arguments[0]?.getText(file)
      if (['IpcChannels.deepseekModelGet', 'IpcChannels.adminDeepSeekModelGet', 'IpcChannels.adminDeepSeekModelUpdate'].includes(channel)) {
        handlers.set(channel, node.arguments[1])
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  assert.ok(managerGuard && adminGuard)
  assert.equal(handlers.size, 3)

  const managerFrame = {}, managerWC = { mainFrame: managerFrame }
  const adminFrame = {}, adminWC = { mainFrame: adminFrame }
  const otherFrame = {}
  const ctx = createContext({
    quitting: false,
    managerWindow: { isDestroyed: () => false, webContents: managerWC },
    adminWindow: { isDestroyed: () => false, webContents: adminWC },
    deniedDeepSeekModel: { ok: false },
    deniedAdmin: { ok: false },
    deepSeekModel: { get: () => ({ ok: true }) },
    admin: { getDeepSeekModel: () => ({ ok: true }), updateDeepSeekModel: () => ({ ok: true }) }
  })
  const evalExpr = source => new Script(ts.transpileModule('(' + source + ')', { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText).runInContext(ctx)
  ctx.isManagerEvent = evalExpr(managerGuard.getText(file))
  ctx.isAdminEvent = evalExpr(adminGuard.getText(file))

  const publicHandler = evalExpr(handlers.get('IpcChannels.deepseekModelGet').getText(file))
  assert.equal(publicHandler({ sender: adminWC, senderFrame: adminFrame }, false).ok, false)
  assert.equal(publicHandler({ sender: managerWC, senderFrame: otherFrame }, false).ok, false)
  assert.equal(publicHandler({ sender: managerWC, senderFrame: managerFrame }, false).ok, true)

  for (const key of ['IpcChannels.adminDeepSeekModelGet', 'IpcChannels.adminDeepSeekModelUpdate']) {
    const handler = evalExpr(handlers.get(key).getText(file))
    assert.equal(handler({ sender: managerWC, senderFrame: managerFrame }, {}).ok, false)
    assert.equal(handler({ sender: adminWC, senderFrame: otherFrame }, {}).ok, false)
    assert.equal(handler({ sender: adminWC, senderFrame: adminFrame }, {}).ok, true)
  }
})
