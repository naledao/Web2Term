// User-run offline regression. All release metadata and download bytes are fixtures.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const compiled = new Script(ts.transpileModule(readFileSync(new URL('../src/main/updater.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
}).outputText)
const zip = 'Web2Term-Portable-win-x64-0.1.261.zip'
const archiveUrl = `https://github.com/naledao/Web2Term/releases/download/v0.1.261/${zip}`
const apiUrl = 'https://api.github.com/repos/naledao/Web2Term/releases/latest'
const bytes = Buffer.from('portable fixture')
const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex')

function fixture(t, assets, download = bytes, automatic = false) {
  const parent = realpathSync.native(tmpdir())
  const directory = mkdtempSync(join(parent, 'web2term-portable-updater-'))
  t.after(() => {
    assert.equal(dirname(realpathSync.native(directory)), parent)
    rmSync(directory, { recursive: true })
  })
  const target = join(directory, automatic ? 'download.zip' : zip)
  const requests = [], revealed = [], updates = [], restarts = []
  const partition = { async fetch(url) {
    requests.push(url)
    if (url === apiUrl) return { ok: true, async json() { return { tag_name: 'v0.1.261', assets } } }
    assert.equal(url, archiveUrl)
    return { ok: true, body: new ReadableStream({ start(controller) {
      controller.enqueue(download.subarray(0, 5))
      controller.enqueue(download.subarray(5))
      controller.close()
    } }) }
  } }
  const dependencies = {
    electron: {
      app: { isPackaged: true, getVersion: () => '0.1.260', getPath: () => directory },
      session: { fromPartition(name) { assert.equal(name, 'electron-updater'); return partition } },
      dialog: { async showSaveDialog() { return { canceled: false, filePath: target } } },
      shell: { showItemInFolder: path => revealed.push(path) }
    },
    'electron-updater': { autoUpdater: { quitAndInstall() { assert.fail('The portable ZIP uses manual installation') } } },
    './app-identity': { portableWorkspace: () => ({ data: directory, launch: automatic ? { session: 'fixture' } : undefined }) },
    './portable-update': { portableUpdateArchive: () => target, requestPortableRestart: (_workspace, request) => restarts.push(request) }
  }
  const api = {}
  compiled.runInNewContext({ exports: api, require: name => dependencies[name] ?? require(name) })
  api.setUpdaterBroadcast(status => updates.push(status))
  return { api, target, directory, requests, revealed, updates, restarts }
}

test('only an uploaded ZIP for the selected Windows portable version is offered', async t => {
  const f = fixture(t, [
    { name: 'Web2Term-Setup-0.1.261.exe', state: 'uploaded', size: bytes.length },
    { name: 'Web2Term-Portable-win-x64.zip', state: 'uploaded', size: bytes.length },
    { name: zip, state: 'starter', size: bytes.length }
  ])
  assert.equal((await f.api.checkForUpdates()).phase, 'error')
  await f.api.downloadUpdate()
  assert.deepEqual(f.requests, [apiUrl])
})

test('a verified download reports progress and can be used for manual installation', async t => {
  const f = fixture(t, [{ name: zip, state: 'uploaded', size: bytes.length, digest }])
  assert.equal((await f.api.checkForUpdates()).phase, 'available')
  const result = await f.api.downloadUpdate()
  assert.equal(result.phase, 'idle')
  assert.match(result.message, /已下载/)
  assert.deepEqual(f.requests, [apiUrl, archiveUrl])
  assert.deepEqual(readFileSync(f.target), bytes)
  assert.deepEqual(f.revealed, [f.target])
  assert.ok(f.updates.some(status => status.phase === 'downloading' && status.percent > 0 && status.percent < 99))
  assert.deepEqual(readdirSync(f.directory), [zip])
  f.api.installUpdate()
})

test('a same-size digest mismatch leaves the previous ZIP and removes its partial download', async t => {
  const other = Buffer.alloc(bytes.length, 42)
  const f = fixture(t, [{ name: zip, state: 'uploaded', size: bytes.length, digest }], other)
  writeFileSync(f.target, 'previous archive')
  assert.equal((await f.api.checkForUpdates()).phase, 'available')
  const result = await f.api.downloadUpdate()
  assert.equal(result.phase, 'error')
  assert.match(result.message, /SHA-256/)
  assert.equal(readFileSync(f.target, 'utf8'), 'previous archive')
  assert.deepEqual(f.revealed, [])
  assert.deepEqual(readdirSync(f.directory), [zip])
})

test('an automatic update waits for the idle coordinator and pins the exact verified package', async t => {
  const f = fixture(t, [{ name: zip, state: 'uploaded', size: bytes.length, digest }], bytes, true)
  const offer = await f.api.checkForUpdates()
  assert.equal(offer.portableAutomatic, true)
  assert.equal((await f.api.downloadUpdate()).phase, 'waiting')
  assert.equal((await f.api.checkForUpdates()).phase, 'waiting')
  assert.deepEqual(f.restarts, [])
  assert.deepEqual(f.revealed, [])
  assert.deepEqual(readFileSync(f.target), bytes)
  assert.equal(f.api.applyPortableUpdate(), true)
  assert.equal(f.api.applyPortableUpdate(), false)
  assert.equal(f.api.getUpdateStatus().phase, 'installing')
  assert.equal(JSON.stringify(f.restarts[0]), JSON.stringify({ version: '0.1.261', size: bytes.length, sha256: digest.slice(7) }))
})

test('an automatic update cannot schedule a package without SHA-256', async t => {
  const f = fixture(t, [{ name: zip, state: 'uploaded', size: bytes.length }], bytes, true)
  assert.equal((await f.api.checkForUpdates()).phase, 'error')
  assert.equal((await f.api.downloadUpdate()).phase, 'error')
  assert.equal(f.api.applyPortableUpdate(), false)
  assert.deepEqual(f.requests, [apiUrl])
})
