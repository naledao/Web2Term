// User-run only: node --test tests/session-reliability.test.mjs
// No Electron, live databases, user files, shell commands or network.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { Script } from 'node:vm'
import { deflateRaw, inflateRawSync } from 'node:zlib'
import ts from 'typescript'

const read = file => readFileSync(new URL('../src/' + file, import.meta.url), 'utf8')
const compile = source => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText
const winProcess = { platform: 'win32', versions: { electron: 'fixture' } }
function load(file, dependencies = {}, proc = winProcess) {
  const exports = {}
  new Script(compile(read(file)), { filename: file }).runInNewContext({
    exports, Buffer, TextDecoder, AbortController, process: proc, require(name) {
      assert.ok(Object.hasOwn(dependencies, name), `unexpected dependency ${name}`)
      return dependencies[name]
    }
  })
  return exports
}

test('switching projects preserves the first note edit baseline and drops stale clean or imported drafts', () => {
  const { editNote, restoreNoteDraft, clearImportedDrafts } = load('renderer/src/note-drafts.ts')
  const a = '["project","a"]', b = '["project","b"]'
  editNote(a, 'first', 'draft A')
  assert.equal(restoreNoteDraft(b, 'other'), undefined)
  editNote(b, 'other', 'draft B', { accountKey: 'fixture' })
  assert.equal(restoreNoteDraft(a, 'newer').text, 'draft A')
  editNote(a, 'newer', 'more typing')
  assert.equal(restoreNoteDraft(a, 'newer').baseline, 'first')
  clearImportedDrafts()
  assert.equal(restoreNoteDraft(b, 'other'), undefined)
  assert.equal(restoreNoteDraft(a, 'newer').text, 'more typing')
  assert.equal(restoreNoteDraft(a, 'more typing'), undefined)
  assert.equal(restoreNoteDraft(a, 'even newer'), undefined)
})

test('free SQL uses field positions for duplicate column names, BIT values, empty and write results', async () => {
  const source = ts.createSourceFile('session-runtime.ts', read('main/session-runtime.ts'), ts.ScriptTarget.ES2022, true)
  const runtime = source.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'SessionRuntime')
  const method = runtime.members.find(node => node.name?.getText(source) === 'executeMysqlSql').getText(source)
  const fields = [{ name: 'n' }, { name: 'n', columnType: 16, columnLength: 1 }]
  const replies = [[[[1, 2], [null, Buffer.from([1])]], fields], [[], fields], [{ affectedRows: 3 }]]
  let closed = 0
  const Runtime = new Script(compile(`class Runtime { ${method} }; Runtime`)).runInNewContext({
    process: winProcess, ...load('main/mysql-field-value.ts'), mysqlErrorMessage(error) { throw error },
    async createConnection() {
      return { async query(options) { assert.equal(options.rowsAsArray, true); return replies.shift() }, async end() { closed++ } }
    }
  })
  const instance = new Runtime()
  instance.mysqlPasswordFor = () => ''
  const query = sql => instance.executeMysqlSql({ host: 'fixture' }, 'fixture', sql)
  const result = await query('SELECT 1 AS n, 2 AS n')
  assert.deepEqual(Array.from(result.columns), ['n', 'n'])
  assert.deepEqual(Array.from(result.rows, row => Array.from(row)), [['1', '2'], [null, '1']])
  assert.equal((await query('SELECT 1 AS n, 2 AS n WHERE FALSE')).rows.length, 0)
  assert.equal((await query('UPDATE fixture SET n = 1')).affectedRows, 3)
  assert.equal(closed, 3)
})

test('missing optional log folders are benign; export failures and counts agree with the ZIP manifest', async () => {
  const now = Date.UTC(2026, 11, 12)
  for (const scenario of ['empty', 'complete', 'partial']) {
    const writes = []
    const error = code => Object.assign(new Error(code), { code })
    const { exportDiagnosticLogs } = load('main/log-export.ts', {
      electron: { app: { getPath: () => 'C:\\app', getName: () => 'fixture', getVersion: () => '1' } },
      'node:os': { platform: () => 'win32', arch: () => 'x64', release: () => 'fixture', tmpdir: () => 'C:\\tmp' },
      'node:path': path.win32, 'node:util': { promisify }, 'node:zlib': { deflateRaw },
      'node:fs/promises': {
        async open() { return { async write(bytes) { writes.push(bytes) }, async close() {} } },
        async readdir(dir) {
          if (scenario === 'empty') throw error('ENOENT')
          if (dir === 'C:\\app\\logs') throw error(scenario === 'partial' ? 'EACCES' : 'ENOENT')
          return scenario === 'partial' ? ['ok.log', 'failed.log', 'metadata.log'] : ['ok.log']
        },
        async stat(file) {
          if (file.endsWith('metadata.log')) throw error('EIO')
          return { isFile: () => true, mtimeMs: now, mtime: new Date(now) }
        },
        async readFile(file) {
          if (file.endsWith('failed.log')) throw error('EPERM')
          return Buffer.from('ok')
        }
      }
    })
    const result = await exportDiagnosticLogs('C:\\fixture.zip', now)
    const manifest = JSON.parse(inflateRawSync(writes.at(-3)).toString())
    assert.equal(result.fileCount, scenario === 'empty' ? 0 : 1)
    assert.equal(result.failedCount, scenario === 'partial' ? 3 : 0)
    assert.equal(manifest.fileCount, result.fileCount)
    assert.equal(manifest.failedCount, result.failedCount)
    assert.equal(manifest.failures.length, result.failedCount)
    if (scenario === 'partial') assert.deepEqual(manifest.failures.map(entry => entry.code).sort(), ['EACCES', 'EIO', 'EPERM'])
  }
})

test('Windows project rule migration rejects drive/UNC/device/link paths, normalizes slash keys, and tolerates fh.stat dev mismatch', async t => {
  const types = load('shared/types.ts', {
    './file-requests': load('shared/file-requests.ts'),
    './background-tasks': {}
  })
  const notes = load('main/terminal-notes.ts', {
    'node:crypto': { createHash }, 'node:path': path,
    '../shared/account-terminal-notes': load('shared/account-terminal-notes.ts')
  })
  const directory = realpathSync(mkdtempSync(path.join(tmpdir(), 'w2t-win-rules-')))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  mkdirSync(path.join(directory, 'Docs'), { recursive: true })
  mkdirSync(path.join(directory, 'junction-dir'), { recursive: true })
  writeFileSync(path.join(directory, 'Docs', 'AGENTS.md'), '# Rules\n- Windows safe.\n')

  const junctionNames = new Set(['junction-dir'])
  const { open, lstat, stat, realpath, readdir } = await import('node:fs/promises')
  const { prepareProjectRules, projectRuleStep } = load('main/project-rule-migration.ts', {
    '../shared/types': types,
    './terminal-notes': notes,
    './file-access': { MAX_FILE_BYTES: 20 * 1024 * 1024 },
    'node:fs': { constants: { O_RDONLY: 0 } },
    'node:fs/promises': {
      readdir, realpath, stat,
      async lstat(target) {
        const info = await lstat(target)
        if (junctionNames.has(path.basename(target))) return { isSymbolicLink: () => true }
        return info
      },
      async open(target, flags) {
        const fh = await open(target, flags)
        return {
          async stat(opts) {
            const s = await fh.stat(opts)
            return new Proxy(s, { get(obj, prop) { return prop === 'dev' ? 2585084924n : Reflect.get(obj, prop) } })
          },
          read: fh.read.bind(fh),
          close: fh.close.bind(fh)
        }
      }
    },
    'node:path': path,
    'node:crypto': { randomUUID }
  }, process)

  const target = { projectId: 'P1', directory, text: '', accountLinkKey: 'local' }
  const turn = await prepareProjectRules({ sessionId: 's', platformId: 'gemini', conversationId: 'c' }, '迁移', target)
  const access = { target: () => target, save: text => { target.text = text }, confirm: async () => true }
  const step = body => projectRuleStep(turn, { ...body, turn: turn.token }, access, () => true)

  for (const bad of ['C:AGENTS.md', 'C:/AGENTS.md', '\\\\server\\share\\AGENTS.md', 'Docs\\AGENTS.md', 'con.md', 'NUL', 'Docs/a:b.md', 'Docs/AGENTS.md.']) {
    await assert.rejects(step({ type: 'rules_read', path: bad }), /相对文档路径/, bad)
  }
  await assert.rejects(step({ type: 'rules_list', path: 'junction-dir' }), /符号链接/)
  const listed = JSON.parse((await step({ type: 'rules_list', path: 'Docs/' })).send)
  assert.equal(listed.path, 'Docs')
  assert.deepEqual(listed.entries, ['AGENTS.md'])

  const readRes = JSON.parse((await step({ type: 'rules_read', path: 'docs/agents.md' })).send)
  assert.equal(readRes.path, process.platform === 'win32' ? 'Docs/AGENTS.md' : readRes.path)
  if (process.platform === 'win32') {
    const saved = await step({ type: 'rules_save', rules: [{ path: 'docs/agents.md', from: 2, to: 2 }] })
    assert.match(saved.finish, /新增 1 条/)
    assert.equal(target.text, '- Windows safe.\n（来源：`Docs/AGENTS.md:2-2`）')
  }
})

test('extraTerminalTarget rejects disconnected attached SSH and update-drafts reports unsaved note drafts', async () => {
  const source = ts.createSourceFile('session-runtime.ts', read('main/session-runtime.ts'), ts.ScriptTarget.ES2022, true)
  const runtime = source.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'SessionRuntime')
  const method = runtime.members.find(node => node.name?.getText(source) === 'extraTerminalTarget').getText(source)
  const Runtime = new Script(compile(`class Runtime { ${method} }; Runtime`)).runInNewContext({
    Error, sshWorkingDirectory: state => state.modelCwd || state.ptyCwd
  })
  const disconnected = Object.assign(new Runtime(), { ssh: { getState: () => ({ attached: true, status: 'disconnected' }) } })
  assert.throws(() => disconnected.extraTerminalTarget(), /SSH 未连接/)
  const local = Object.assign(new Runtime(), {
    options: { portable: {} },
    portableLocalUnavailable: () => null,
    ssh: { getState: () => ({ attached: false }) },
    runner: { getTerminalState: () => ({ cwd: 'C:\\proj' }) },
    lastPersistedLocalCwd: 'C:\\fallback'
  })
  assert.deepEqual(JSON.parse(JSON.stringify(local.extraTerminalTarget())), { transport: 'local', cwd: 'C:\\proj', requireWorkingDirectory: true })
  local.portableLocalUnavailable = () => '请先定位此对话的本机目录。'
  assert.throws(() => local.extraTerminalTarget(), /请先定位/)

  const installCalls = []
  const drafts = load('renderer/src/note-drafts.ts')
  const update = load('renderer/src/update-drafts.ts', {
    react: { useLayoutEffect() {} },
    './note-drafts': drafts
  })
  const exports = { window: { api: { installUpdate: unsaved => { installCalls.push(unsaved); return Promise.resolve() } } } }
  const { requestUpdateInstall } = (() => {
    const mod = {}
    new Script(compile(read('renderer/src/update-drafts.ts'))).runInNewContext({
      exports: mod, window: exports.window, Set, Symbol,
      require(name) {
        if (name === 'react') return { useLayoutEffect() {} }
        if (name === './note-drafts') return drafts
        throw new Error(name)
      }
    })
    return mod
  })()
  await requestUpdateInstall()
  drafts.noteDrafts.set('k', { text: 'edited', baseline: '' })
  await requestUpdateInstall()
  drafts.noteDrafts.clear()
  await requestUpdateInstall()
  assert.deepEqual(installCalls, [false, true, false])
  assert.ok(update.requestUpdateInstall)
})

test('the portable launcher only restarts with a fresh clean editor state and a verified waiting package', async () => {
  const source = ts.createSourceFile('index.ts', read('main/index.ts'), ts.ScriptTarget.ES2022, true)
  const register = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'registerIpcHandlers')
  const handler = register.body.statements.find(node => ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)
    && node.expression.arguments[0]?.getText(source) === 'IpcChannels.updateInstall').expression.arguments[1]
  let phase = 'waiting', restarts = 0
  const install = new Script(compile(`(${handler.getText(source)})`)).runInNewContext({
    requireUpdaterWindow(event) { if (event !== 'main') throw new Error('unexpected window') },
    portableWorkspace: () => ({}), getUpdateStatus: () => ({ phase }),
    async restartForPortableUpdate() { restarts++ }
  })
  await assert.rejects(install('other', false), /unexpected window/)
  await install('main', true)
  await install('main', undefined)
  phase = 'downloading'
  await install('main', false)
  assert.equal(restarts, 0)
  phase = 'waiting'
  await install('main', false)
  assert.equal(restarts, 1)
})
