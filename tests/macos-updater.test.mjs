// User-run only. Stub Electron and GitHub so no real session or network is used.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const source = readFileSync(new URL('../src/main/updater.ts', import.meta.url), 'utf8')
const updater = new Script(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText)

const dmg = { name: 'Web2Term.dmg', state: 'uploaded', size: 123 }
function fixture(releases) {
  const opened = []
  const fetch = async url => {
    assert.equal(url, 'https://api.github.com/repos/naledao/Web2Term/releases')
    return Response.json(releases)
  }
  const electron = {
    app: { isPackaged: true, getVersion: () => '0.1.265' },
    session: { fromPartition: () => ({ fetch }) },
    shell: { openExternal: async url => opened.push(url) },
  }
  const api = {}
  updater.runInNewContext({
    exports: api, process: { platform: 'darwin' }, AbortSignal,
    require: name => name === 'electron' ? electron : { autoUpdater: {} }
  })
  return { api, opened }
}

test('a Mac update uses the exact downloadable release even when Windows ships more often', async () => {
  const { api, opened } = fixture([
    { tag_name: 'v0.1.272', assets: [{ name: 'Web2Term-Setup.exe' }] },
    { tag_name: 'v0.1.271', draft: true, assets: [dmg] },
    { tag_name: 'v0.1.270', prerelease: true, assets: [dmg] },
    { tag_name: 'v0.1.269', assets: [{ ...dmg, state: 'starter' }] },
    { tag_name: 'v0.1.268', assets: [{ ...dmg, size: 0 }] },
    { tag_name: 'v0.1.267', assets: [dmg] },
    { tag_name: 'v0.1.266', assets: [dmg] },
  ])
  const result = await api.checkForUpdates()
  assert.equal(result.phase, 'available')
  assert.equal(result.version, '0.1.267')
  await api.downloadUpdate()
  assert.deepEqual(opened, ['https://github.com/naledao/Web2Term/releases/download/v0.1.267/Web2Term.dmg'])
})

test('a Windows-only release never prompts a current Mac to download an update', async () => {
  const { api, opened } = fixture([
    { tag_name: 'v0.1.266', assets: [] },
    { tag_name: 'v0.1.265', assets: [dmg] }
  ])
  assert.equal((await api.checkForUpdates()).phase, 'idle')
  await api.downloadUpdate()
  assert.deepEqual(opened, [])
})

test('missing Mac assets report an error without opening a broken download', async () => {
  const { api, opened } = fixture([{ tag_name: 'v0.1.266', assets: [] }])
  const result = await api.checkForUpdates()
  assert.equal(result.phase, 'error')
  assert.match(result.message, /暂无可下载的 macOS 安装包/)
  await api.downloadUpdate()
  assert.deepEqual(opened, [])
})
