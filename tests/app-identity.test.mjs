// User-run offline regressions. All filesystem and Electron operations are mocked.
// Run: node --test tests/app-identity.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const source = readFileSync(new URL('../src/main/app-identity.ts', import.meta.url), 'utf8')
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText
const identity = {}
new Script(ts.transpileModule(readFileSync(new URL('../src/shared/app-identity.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText).runInNewContext({ exports: identity })
const root = join('synthetic', 'app-data')
const modern = join(root, 'Web2Term')
const legacyProduct = join(root, 'GPT Web to Codex Terminal')
const legacyPackage = join(root, 'gpt-web-to-codex-terminal')

function configure({ packaged = true, existing = [], portable = false, platform = 'win32' } = {}) {
  const module = { exports: {} }
  const paths = new Map()
  const calls = []
  const portableData = join('portable', 'Data')
  const portableProfile = join(portableData, 'hosts', 'test-host', 'profile')
  let selectedPortable = false
  const electron = { app: {
    isPackaged: packaged,
    getAppPath: () => join('application', 'resources', 'app.asar'),
    getPath(name) {
      if (name === 'userData') return paths.get(name)
      assert.equal(name, 'appData')
      return root
    },
    setName(name) { calls.push(['name', name]) },
    setPath(name, path) {
      assert.deepEqual(calls[0], ['mkdir', path, true])
      calls.push(['path', name, path])
      paths.set(name, path)
    }
  } }
  const modules = {
    electron,
    '../shared/app-identity': identity,
    './portable-workspace': { openPortableWorkspace(executable) {
      assert.equal(executable, join('portable', 'Web2Term.exe'))
      selectedPortable = true
      return { data: portableData, profile: portableProfile, workspace: join(portableData, 'workspace') }
    } },
    'node:path': { join },
    'node:fs': {
      existsSync(path) { return existing.includes(path) },
      readFileSync: () => JSON.stringify(portable ? { web2termDistribution: 'portable' } : {}),
      mkdirSync(path, options) { calls.push(['mkdir', path, options.recursive]) }
    }
  }
  new Script(code).runInNewContext({ module, exports: module.exports, process: { platform, execPath: join('portable', 'Web2Term.exe') }, require(name) {
    assert.ok(Object.hasOwn(modules, name), `Unexpected dependency: ${name}`)
    return modules[name]
  } })
  module.exports.configureAppIdentity()
  assert.deepEqual(calls[1], ['name', selectedPortable ? 'Web2Term Portable' : packaged ? 'Web2Term' : 'Web2Term (Development)'])
  assert.equal(paths.get('sessionData'), paths.get('userData'))
  assert.equal(module.exports.workspacePath(), selectedPortable ? join(portableData, 'workspace') : paths.get('userData'))
  return paths.get('userData')
}

test('a fresh installation uses the Web2Term profile', () => {
  assert.equal(configure(), modern)
})

test('only a packaged Windows distribution marker selects an independent portable profile', () => {
  const existing = [join(modern, 'conversations.db')]
  assert.equal(configure({ portable: true, existing }), join('portable', 'Data', 'hosts', 'test-host', 'profile'))
  assert.equal(configure({ portable: true, packaged: false, existing }), modern)
  assert.equal(configure({ portable: true, platform: 'darwin', existing }), modern)
})

test('an existing Web2Term database takes precedence over legacy databases', () => {
  assert.equal(configure({ existing: [modern, legacyProduct, legacyPackage,
    join(modern, 'conversations.db'), join(legacyProduct, 'conversations.db'),
    join(legacyPackage, 'conversations.db')] }), modern)
})

test('an empty new profile does not hide a previous installed database', () => {
  assert.equal(configure({ existing: [modern, legacyProduct,
    join(legacyProduct, 'conversations.db')] }), legacyProduct)
})

test('when both legacy databases exist, retain the profile for the current run mode', () => {
  const existing = [legacyProduct, legacyPackage, join(legacyProduct, 'conversations.db'),
    join(legacyPackage, 'conversations.db')]
  assert.equal(configure({ existing }), legacyProduct)
  assert.equal(configure({ packaged: false, existing }), legacyPackage)
})

test('a legacy development database remains available after the package rename', () => {
  assert.equal(configure({ packaged: false, existing: [modern, legacyPackage,
    join(legacyPackage, 'conversations.db')] }), legacyPackage)
})

test('a legacy profile without a database is retained for its existing cookies', () => {
  assert.equal(configure({ existing: [legacyProduct] }), legacyProduct)
})
