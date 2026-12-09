// User-run only: node --test tests/portable-zip-download.test.mjs
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const requireModule = createRequire(import.meta.url)
const source = readFileSync(new URL('../src/main/portable-zip-download.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022
} }).outputText
const releaseUrl = 'https://api.github.com/repos/naledao/Web2Term/releases/latest'
const name = 'Web2Term-Portable-win-x64-1.2.3.zip'
const archive = 'archive bytes'
const asset = { name, state: 'uploaded', size: Buffer.byteLength(archive),
  digest: `sha256:${createHash('sha256').update(archive).digest('hex')}` }

function makeDownloader(fetch, onChanged = () => {}) {
  const exports = {}
  new Script(compiled).runInNewContext({ exports, AbortSignal, Error, require: name => name === './updater'
    ? { RELEASE_API_URL: releaseUrl, updaterSession: () => ({ fetch }) } : requireModule(name) })
  return new exports.PortableZipDownloader(onChanged)
}

test('an invalid download preserves the existing file and a verified retry replaces it', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'web2term-zip-test-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const target = join(folder, name)
  await writeFile(target, 'existing file')
  const urls = [], states = []
  let body = 'corrupt bytes'
  const downloader = makeDownloader(async url => {
    urls.push(url)
    return url === releaseUrl ? Response.json({ tag_name: 'v1.2.3', assets: [asset] }) : new Response(body)
  }, state => states.push(state))
  const chooseTarget = async suggested => {
    assert.equal(suggested, name)
    return target
  }

  await downloader.download(chooseTarget)
  assert.equal(downloader.getState().phase, 'error')
  assert.match(downloader.getState().message, /SHA-256/)
  assert.equal(await readFile(target, 'utf8'), 'existing file')
  assert.deepEqual(await readdir(folder), [name])

  body = archive
  await downloader.download(chooseTarget)
  assert.equal(downloader.getState().phase, 'done')
  assert.equal(downloader.getState().path, target)
  assert.equal(await readFile(target, 'utf8'), archive)
  assert.deepEqual(await readdir(folder), [name])
  assert.ok(states.some(state => state.phase === 'downloading' && state.percent === 99))
  assert.equal(urls[1], `https://github.com/naledao/Web2Term/releases/download/v1.2.3/${name}`)
})

test('a release without its versioned ZIP and a cancelled save never request the archive', async () => {
  const urls = []
  let assets = []
  let prompts = 0
  const downloader = makeDownloader(async url => {
    urls.push(url)
    return Response.json({ tag_name: 'v1.2.3', assets })
  })
  const chooseTarget = async () => { prompts += 1 }
  await downloader.download(chooseTarget)
  assert.equal(downloader.getState().phase, 'error')
  assert.match(downloader.getState().message, /尚未发布/)
  assert.equal(prompts, 0)

  assets = [asset]
  await downloader.download(chooseTarget)
  assert.equal(prompts, 1)
  assert.equal(downloader.getState().phase, 'idle')
  assert.deepEqual(urls, [releaseUrl, releaseUrl])
})
