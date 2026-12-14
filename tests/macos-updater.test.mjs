// User-run only. No packaged app, live session or network access is needed.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import * as childProcess from 'node:child_process'
import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { Script } from 'node:vm'
import ts from 'typescript'

function compile(path) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8')
  return new Script(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText)
}

const selector = {}
compile('../src/shared/macos-release.ts').runInNewContext({ exports: selector })
const updater = compile('../src/main/updater.ts')
const dmg = { name: 'Web2Term.dmg', state: 'uploaded', size: 123 }
const release = (tag_name, props = {}) => ({
  tag_name, draft: false, prerelease: false, assets: [dmg], ...props
})

function fixture(releases, current = '0.2.0') {
  const opened = []
  const fetch = async url => {
    assert.equal(url, 'https://api.github.com/repos/naledao/Web2Term/releases?per_page=100&page=1')
    return Response.json(releases)
  }
  const electron = {
    app: { isPackaged: true, getVersion: () => current },
    autoUpdater: { emit() {} },
    session: { fromPartition: () => ({ fetch }) },
    shell: { openExternal: async url => opened.push(url) }
  }
  const api = {}
  updater.runInNewContext({
    exports: api, process: { platform: 'darwin', env: {}, execPath: '', resourcesPath: '', pid: process.pid }, AbortSignal, Buffer, console, setImmediate, setInterval,
    require: name => ({
      electron,
      'electron-updater': { autoUpdater: {} },
      '../shared/macos-release': selector,
      'node:child_process': childProcess,
      'node:crypto': crypto,
      'node:fs': fs,
      'node:path': path
    })[name]
  })
  return { api, opened }
}

test('macOS chooses the highest complete Mac version and downloads the exact checked tag', async () => {
  const releases = [
    release('v9.0.0'), release('mac-v0.2.11', { draft: true }),
    release('mac-v0.2.12', { prerelease: true }), release('mac-v0.2.13-beta.1'),
    release('mac-v0.2.14', { assets: [{ ...dmg, state: 'starter' }] }),
    release('mac-v0.2.15', { assets: [{ ...dmg, size: 0 }] }),
    release('mac-v0.2.9'), release('mac-v0.2.10')
  ]
  const { api, opened } = fixture(releases)
  const result = await api.checkForUpdates()
  assert.equal(result.phase, 'available')
  assert.equal(result.version, '0.2.10')
  releases.unshift(release('mac-v0.3.0'))
  await api.downloadUpdate()
  assert.deepEqual(opened, ['https://github.com/naledao/Web2Term/releases/download/mac-v0.2.10/Web2Term.dmg'])
})

test('a new Windows release never prompts a current or newer Mac', async () => {
  for (const current of ['0.2.0', '0.2.1']) {
    const { api, opened } = fixture([release('v0.9.0'), release('mac-v0.2.0')], current)
    assert.equal((await api.checkForUpdates()).phase, 'idle')
    await api.downloadUpdate()
    assert.deepEqual(opened, [])
  }
})

test('only the website uses a legacy DMG, and only until a Mac release exists', async () => {
  const legacy = [release('v0.1.265'), release('v0.1.266', { assets: [] })]
  const { api, opened } = fixture(legacy, '0.1.260')
  assert.equal((await api.checkForUpdates()).phase, 'error')
  await api.downloadUpdate()
  assert.deepEqual(opened, [])
  const website = () => selector.findMacRelease(async () => legacy, { allowLegacy: true })
  assert.equal((await website()).version, '0.1.265')
  legacy.push(release('v9.9.9'), release('mac-v0.2.0'))
  assert.equal((await website()).version, '0.2.0')
})

test('a release on a later page is preferred to the legacy fallback', async () => {
  const result = await selector.findMacRelease(async url => {
    if (url.endsWith('&page=1')) return Array(100).fill(release('v0.1.265'))
    assert.ok(url.endsWith('&page=2'))
    return [release('mac-v0.2.0')]
  }, { allowLegacy: true })
  assert.equal(result.version, '0.2.0')
})
