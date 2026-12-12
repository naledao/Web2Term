// User-run only. Exercise the updater entry points without Electron, disk writes, or network.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Writable } from 'node:stream'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'
import * as release from '../src/main/mac-release.ts'
import * as selector from '../src/shared/macos-release.ts'

const require = createRequire(import.meta.url)
function compile(name) {
  const source = readFileSync(new URL(`../src/main/${name}.ts`, import.meta.url), 'utf8')
  return new Script(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText)
}
const updater = compile('updater')
const macUpdater = compile('mac-updater')
const pages = 'https://api.github.com/repos/naledao/Web2Term/releases?per_page=100&page='
const dmg = { name: 'Web2Term.dmg', state: 'uploaded', size: 123 }
const stable = (tag_name, props = {}) => ({ tag_name, draft: false, prerelease: false, assets: [dmg], ...props })
const signed = stable('mac-v0.1.265', { assets: [dmg,
  { ...dmg, name: 'appcast-101.xml' }, { ...dmg, name: 'Web2Term-Setup-0.1.265-101.dmg', size: 3 }
] })

function fixture(releases, { manual = true, bridgePresent = true, failure = '', pending = null, build = '100', current = '0.1.265' } = {}) {
  const opened = [], requests = [], calls = [], saved = [], progress = []
  const network = {
    async fetch(url) {
      requests.push(url)
      if (url.startsWith(pages)) {
        const page = Number(url.slice(pages.length))
        const headers = page * 100 < releases.length ? { Link: `<${pages}${page + 1}>; rel="next"` } : {}
        return Response.json(releases.slice((page - 1) * 100, page * 100), { headers })
      }
      if (url.endsWith('/appcast-101.xml')) return new Response('<rss/>')
      if (url.endsWith('/Web2Term-Setup-0.1.265-101.dmg')) return new Response('DMG')
      throw new Error(`Unexpected URL: ${url}`)
    }
  }
  const bridge = { build, run(json, complete) {
    const request = JSON.parse(json)
    calls.push(request)
    complete(request.install ? 'DMG signature invalid' : failure)
  } }
  const modules = {
    electron: {
      app: { isPackaged: true, getVersion: () => current, getPath: () => '/mock', once() {} },
      session: { fromPartition: name => { assert.equal(name, 'electron-updater'); return network } },
      shell: { openExternal: async url => opened.push(url) }
    },
    'electron-updater': { autoUpdater: {} },
    'node:fs': {
      existsSync: path => path.endsWith('manual-mac-updates') ? manual : bridgePresent,
      accessSync() {}, rmSync() {}, constants: { W_OK: 2 },
      createWriteStream: () => new Writable({ write(chunk, encoding, done) { done() } })
    },
    'node:http': { createServer: () => ({
      once() {}, listen(port, ip, ready) { ready() }, address: () => ({ port: 1234 }), close() {}, closeAllConnections() {}
    }) },
    'node:module': { createRequire: () => () => bridge },
    '../shared/macos-release': selector, './mac-release': release, './mac-updater': {}
  }
  const context = {
    process: { platform: 'darwin', resourcesPath: '/Applications/Web2Term.app/Contents/Resources' },
    __filename: 'updater.js', AbortSignal, Buffer, require: name => modules[name] ?? require(name)
  }
  macUpdater.runInNewContext({ ...context, exports: modules['./mac-updater'] })
  const api = {}
  updater.runInNewContext({ ...context, exports: api })
  api.configureMacUpdater({ pendingBuild: () => pending, savePendingBuild: value => saved.push(value),
    confirmAndSave: async unsaved => !unsaved })
  api.setUpdaterBroadcast(status => progress.push(status))
  return { api, opened, requests, calls, saved, progress, network }
}

test('Mac: applying the same proxy again clears a reported failure and unblocks checks', async () => {
  const f = fixture([signed], { manual: false })
  const proxy = 'http://127.0.0.1:8888'
  f.network.setProxy = async () => { throw new Error('proxy rejected') }
  assert.match(await f.api.applyUpdateProxy(proxy), /proxy rejected/)
  const failure = await f.api.checkForUpdates()
  assert.equal(failure.phase, 'error')
  assert.match(failure.message, /proxy rejected/)
  assert.equal(f.requests.length, 0)
  f.network.setProxy = async options => { assert.equal(options.proxyRules, proxy) }
  f.network.closeAllConnections = async () => {}
  assert.equal(await f.api.applyUpdateProxy(proxy), undefined)
  assert.equal((await f.api.checkForUpdates()).phase, 'available')
})

test('manual updates pick the highest complete mac-v across pages and pin the checked URL', async () => {
  const releases = [stable('mac-v0.2.9'), ...Array(99).fill(stable('v9.0.0')),
    stable('mac-v0.2.11', { draft: true }), stable('mac-v0.2.12', { prerelease: true }),
    stable('mac-v0.2.13-beta.1'), stable('mac-v0.2.014'), stable('mac-v0.2.15', { assets: [] }),
    stable('mac-v0.2.16', { assets: [{ ...dmg, state: 'starter' }] }),
    stable('mac-v0.2.17', { assets: [{ ...dmg, size: 0 }] }),
    stable('mac-v0.2.10', { assets: [{ ...dmg, browser_download_url: 'https://example.invalid/wrong.dmg' }] }),
    stable('mac-v0.2.8')]
  const { api, opened, requests } = fixture(releases)
  const result = await api.checkForUpdates()
  assert.equal(result.phase, 'available')
  assert.equal(result.version, '0.2.10')
  releases.unshift(stable('mac-v0.3.0'))
  await api.downloadUpdate()
  assert.deepEqual(requests, [`${pages}1`, `${pages}2`])
  assert.deepEqual(opened, ['https://github.com/naledao/Web2Term/releases/download/mac-v0.2.10/Web2Term.dmg'])
})

test('a higher Windows version never prompts an up-to-date or newer Mac', async () => {
  for (const current of ['0.2.0', '0.2.1']) {
    const { api, opened } = fixture([stable('v9.0.0'), stable('mac-v0.2.0')], { current })
    assert.equal((await api.checkForUpdates()).phase, 'idle')
    await api.downloadUpdate()
    assert.deepEqual(opened, [])
  }
})

test('a failed later page invalidates the previous offer and the partial result', async () => {
  const releases = [stable('mac-v0.2.0')]
  const { api, opened, network } = fixture(releases)
  assert.equal((await api.checkForUpdates()).phase, 'available')
  releases.push(...Array(99).fill(stable('mac-v0.2.1')), stable('mac-v0.2.2'))
  const fetch = network.fetch
  network.fetch = async url => url === `${pages}2` ? new Response(null, { status: 503 }) : fetch(url)
  const result = await api.checkForUpdates()
  assert.equal(result.phase, 'error')
  assert.match(result.message, /HTTP 503/)
  await api.downloadUpdate()
  assert.deepEqual(opened, [])
})

test('only the website can opt into a legacy DMG before the first independent Mac release', async () => {
  const releases = [stable('v0.1.265'), stable('mac-v0.2.0', { assets: [] })]
  const { api, opened } = fixture(releases, { current: '0.1.260' })
  const result = await api.checkForUpdates()
  assert.equal(result.phase, 'error')
  assert.match(result.message, /暂无可下载的 macOS 安装包/)
  await api.downloadUpdate()
  assert.deepEqual(opened, [])
  const website = () => selector.findMacRelease(async () => releases, { allowLegacy: true })
  assert.equal((await website()).version, '0.1.265')
  releases.push(stable('v9.0.0'), stable('mac-v0.2.1'))
  assert.equal((await website()).version, '0.2.1')
})

test('missing bridge or invalid signed feed never switches to the browser or downloads the DMG', async () => {
  for (const option of [{ bridgePresent: false }, { failure: 'Invalid feed signature' }]) {
    const f = fixture([stable('mac-v0.1.266'), signed], { manual: false, ...option })
    assert.equal((await f.api.checkForUpdates()).phase, 'error')
    await f.api.downloadUpdate()
    assert.equal(f.requests.some(url => url.endsWith('.dmg')), false)
    assert.deepEqual(f.opened, [])
  }
})

test('same-version build downloads on demand, waits for confirmation and reports installer failure', async () => {
  const f = fixture([...Array(100).fill(stable('v9.0.0')), signed], { manual: false })
  const offer = await f.api.checkForUpdates()
  assert.equal(offer.phase, 'available')
  assert.equal(offer.version, '0.1.265')
  assert.equal(offer.offeredBuild, 101)
  assert.equal(f.calls[0].install, false)
  const base = 'https://github.com/naledao/Web2Term/releases/download/mac-v0.1.265'
  assert.deepEqual(f.requests, [`${pages}1`, `${pages}2`, `${base}/appcast-101.xml`])
  assert.equal((await f.api.downloadUpdate()).phase, 'downloaded')
  assert.equal(f.api.getUpdateStatus().version, '0.1.265')
  assert.equal(f.requests[3], `${base}/Web2Term-Setup-0.1.265-101.dmg`)
  assert.equal(f.requests[3], f.calls[0].url)
  assert.ok(f.progress.some(s => s.phase === 'downloading' && s.percent > 0))
  await f.api.installUpdate(true)
  assert.equal(f.api.getUpdateStatus().phase, 'downloaded')
  assert.equal(f.calls.length, 1)
  await f.api.installUpdate(false)
  assert.equal(f.calls[1].install, true)
  assert.deepEqual(f.saved, ['101', ''])
  assert.equal(f.api.getUpdateStatus().message, 'DMG signature invalid')
  assert.deepEqual(f.opened, [])
})

test('only the relaunched build can confirm a successful upgrade', async () => {
  for (const build of ['100', '101']) {
    const f = fixture([signed], { manual: false, pending: '101', build })
    const state = await f.api.checkForUpdates()
    assert.match(state.installResult, build === '101' ? /已成功更新/ : /未确认成功/)
    assert.equal(state.phase, build === '101' ? 'idle' : 'available')
    assert.deepEqual(f.saved, [''])
  }
})
