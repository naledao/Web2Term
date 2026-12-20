// Offline test of the real capture function with synthetic WebContents, download and filesystem.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { Script } from 'node:vm'
import ts from 'typescript'

const target = { sourceMessageId: 'image-turn:7ccb76a6-3320-41a9-8ce4-ff99225645b0', previewSource: 'data:image/png;base64,YQ==' }
const directory = join('mock-temp', 'original-image')
const destination = join(directory, 'original')

function fixture() {
  const exports = {}, ses = new EventEmitter(), actions = [], reads = [], removed = []
  const image = Uint8Array.of(0x89, 0x50, 0x4e, 0x47)
  const modules = {
    'node:crypto': { randomUUID: () => '927a8ceb-8228-44ff-9e22-66e889a4262a' },
    'node:fs/promises': { mkdtemp: async () => directory, stat: async () => ({ size: image.length }),
      readFile: async file => { reads.push(file); return image }, unlink: async file => { removed.push(file) }, rmdir: async dir => { removed.push(dir) } },
    'node:os': { tmpdir: () => 'mock-temp' }, 'node:path': { join }, '../shared/focus-image-download': { MAX_FOCUS_IMAGE_BYTES: 25 * 1024 * 1024 }
  }
  const code = readFileSync(new URL('../src/main/focus-image-download.ts', import.meta.url), 'utf8')
  new Script(ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText)
    .runInNewContext({ exports, require: name => { assert.ok(name in modules); return modules[name] }, URL, setTimeout, clearTimeout, setInterval, clearInterval })
  const contents = { session: ses, isDestroyed: () => false, getURL: () => 'https://chatgpt.com/c/active',
    executeJavaScript: async code => {
      assert.match(code, /controlFocusImageDownload/)
      actions.push(/"action":"([a-z]+)"/.exec(code)?.[1])
      return 'ok'
    } }
  const item = (url = 'blob:https://chatgpt.com/file') => Object.assign(new EventEmitter(), {
    getURL: () => url, getMimeType: () => 'image/png', getTotalBytes: () => image.length, getReceivedBytes: () => image.length,
    setSavePath(file) { this.destination = file }, cancel() { this.emit('done', {}, 'cancelled') }
  })
  return { ses, contents, item, actions, reads, removed, image,
    start: (current = () => true) => exports.downloadNativeFocusImage(contents, target, current) }
}

test('captures the owned download and reads the original only after completion', async () => {
  const f = fixture()
  let settled = false
  const result = f.start().then(value => { settled = true; return value })
  await setImmediate()
  assert.deepEqual(f.actions, ['prepare', 'open', 'ready', 'download'])
  const unrelated = f.item(), foreign = f.item('blob:https://other.example/file'), original = f.item()
  f.ses.emit('will-download', {}, unrelated, {})
  f.ses.emit('will-download', {}, foreign, f.contents)
  f.ses.emit('will-download', {}, original, f.contents)
  assert.equal(unrelated.destination, undefined)
  assert.equal(foreign.destination, undefined)
  assert.equal(original.destination, destination)
  assert.deepEqual(f.reads, [])
  assert.equal(settled, false)
  original.emit('done', {}, 'completed')
  const downloaded = await result
  assert.equal(downloaded.outcome, 'ok')
  assert.equal(downloaded.mime, 'image/png')
  assert.deepEqual(downloaded.bytes, f.image)
  assert.deepEqual(f.reads, [destination])
  assert.equal(f.ses.listenerCount('will-download'), 0)
  assert.equal(f.actions.at(-1), 'close')
  assert.ok(f.removed.includes(destination))
})

test('a session switch rejects the completed download without reading it', async () => {
  const f = fixture()
  let current = true
  const result = f.start(() => current)
  await setImmediate()
  const original = f.item()
  f.ses.emit('will-download', {}, original, f.contents)
  current = false
  original.emit('done', {}, 'completed')
  assert.equal((await result).outcome, 'cancelled')
  assert.deepEqual(f.reads, [])
  assert.equal(f.ses.listenerCount('will-download'), 0)
})
