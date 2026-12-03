// User-run only: node --test tests/embed-permissions.test.mjs tests/desktop-notifications.test.mjs
// Mocked Electron permission handlers; no application, real sessions or network access.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Script } from 'node:vm'
import { test } from 'node:test'
import ts from 'typescript'

function fixture(partitionArg, id = 'gemini') {
  const partitions = []
  let check, request
  const geminiSession = {
    setPermissionCheckHandler(handler) { check = handler },
    setPermissionRequestHandler(handler) { request = handler }
  }
  const dependencies = {
    electron: { session: { fromPartition(partition) {
      partitions.push(partition)
      assert.equal(partition, partitionArg ?? 'persist:gemini', 'other chat sessions must retain their permissions')
      return geminiSession
    } } }
  }
  const exports = {}
  const source = readFileSync(new URL('../src/main/embed-permissions.ts', import.meta.url), 'utf8')
  new Script(ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText).runInNewContext({ exports, require(name) {
    assert.ok(Object.hasOwn(dependencies, name), `Unexpected dependency: ${name}`)
    return dependencies[name]
  } })
  const block = (partition = partitionArg ?? 'persist:gemini', platformId = id) => exports.blockPlatformWebNotifications({ id: platformId, partition })
  block()
  return { partitions, check, request, block, blockReadOnly: exports.blockGeminiReadOnlyPagePermissions }
}

test('Gemini reply notifications are denied for pages and service workers', () => {
  const f = fixture()
  assert.deepEqual(f.partitions, ['persist:gemini'])
  for (const contents of [null, { getURL: () => 'https://gemini.google.com/app' }]) {
    assert.equal(f.check(contents, 'notifications', 'https://gemini.google.com', {}), false)
    const decisions = []
    f.request(contents, 'notifications', granted => decisions.push(granted), {})
    assert.deepEqual(decisions, [false])
  }
})

test('microphone, clipboard and storage permissions retain their existing behavior', () => {
  const f = fixture()
  for (const permission of ['media', 'clipboard-read', 'clipboard-sanitized-write', 'persistent-storage', 'storage-access']) {
    assert.equal(f.check(null, permission, 'https://gemini.google.com', {}), true)
    const decisions = []
    f.request(null, permission, granted => decisions.push(granted), {})
    assert.deepEqual(decisions, [true])
  }
})

test('custom Gemini account partitions also block notifications idempotently', () => {
  const customPartition = 'persist:gemini-11111111-1111-4111-8111-111111111111'
  const f = fixture(customPartition)
  f.block(customPartition)
  assert.deepEqual(f.partitions, [customPartition])
  assert.equal(f.check(null, 'notifications', 'https://gemini.google.com', {}), false)
  const decisions = []
  f.request(null, 'notifications', granted => decisions.push(granted), {})
  assert.deepEqual(decisions, [false])
})

test('quota pages have no interactive permissions while the chat page in the same session retains them', () => {
  const f = fixture(), usage = {}, chat = {}
  f.blockReadOnly(usage)
  assert.equal(f.check(usage, 'media'), false)
  assert.equal(f.check(chat, 'media'), true)
  f.request(usage, 'clipboard-read', granted => assert.equal(granted, false))
  f.request(chat, 'clipboard-read', granted => assert.equal(granted, true))
})

test('AI Studio denies notifications and preserves media permission', () => {
  const f = fixture('persist:aistudio', 'aistudio')
  f.block('persist:chatgpt', 'chatgpt')
  assert.deepEqual(f.partitions, ['persist:aistudio'])
  for (const contents of [null, {}]) {
    assert.equal(f.check(contents, 'notifications'), false)
    assert.equal(f.check(contents, 'media'), true)
    f.request(contents, 'notifications', granted => assert.equal(granted, false))
    f.request(contents, 'media', granted => assert.equal(granted, true))
  }
})
