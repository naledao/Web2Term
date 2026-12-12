// User-run only: node --test tests/mac-reliability.test.mjs
// No Electron, live databases, user files, shell commands or network.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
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
const mac = { platform: 'darwin', versions: { electron: 'fixture' } }
function load(file, dependencies = {}) {
  const exports = {}
  new Script(compile(read(file)), { filename: file }).runInNewContext({
    exports, Buffer, process: mac, require(name) {
      assert.ok(Object.hasOwn(dependencies, name), `unexpected dependency ${name}`)
      return dependencies[name]
    }
  })
  return exports
}

test('Mac: Finder reveals only the current saved project directory requested by the main window', () => {
  const source = ts.createSourceFile('index.ts', read('main/index.ts'), ts.ScriptTarget.ES2022, true)
  const register = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'registerIpcHandlers')
  const handler = register.body.statements.find(node => ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)
    && node.expression.arguments[0]?.getText(source) === 'IpcChannels.workspaceProjectReveal').expression.arguments[1]
  const folder = '/Users/A/示例 Project'
  const project = { id: 'p', directory: folder }
  const { workspaceDirectory } = load('main/workspace-projects.ts', {
    'node:path': path.posix,
    'node:fs': { statSync: directory => ({ isDirectory: () => directory === folder }) }
  })
  const shown = []
  const sender = { mainFrame: {} }
  const event = { sender, senderFrame: sender.mainFrame }
  const reveal = new Script(compile(`(${handler.getText(source)})`)).runInNewContext({
    process: mac, fromManager: request => request.sender === sender, workspaceDirectory,
    store: { listWorkspaceProjects: () => [project] }, shell: { showItemInFolder: directory => shown.push(directory) }
  })
  reveal(event, 'p')
  assert.throws(() => reveal({ ...event, senderFrame: {} }, 'p'), /当前窗口/)
  assert.throws(() => reveal({ ...event, sender: { mainFrame: sender.mainFrame } }, 'p'), /当前窗口/)
  assert.throws(() => reveal(event, folder), /项目已不存在/)
  project.directory = ''
  assert.throws(() => reveal(event, 'p'), /选择本机目录/)
  project.directory = '/missing'
  assert.throws(() => reveal(event, 'p'), /项目目录不存在/)
  assert.deepEqual(shown, [folder])
})

test('Mac: local directory keys normalize separators without discarding case or significant spaces', () => {
  const { normalizeTerminalNotesDirectory: key } = load('main/terminal-notes.ts', {
    'node:crypto': { createHash }, 'node:os': { platform: () => 'darwin' }, 'node:path': path,
    '../shared/account-terminal-notes': { TERMINAL_NOTE_BYTE_LIMIT: 65536 }
  })
  assert.equal(key('local', '/'), '/')
  assert.equal(key('local', '/Users/A/My work/./src/../'), '/Users/A/My work')
  assert.equal(key('local', '/Users/A/work '), '/Users/A/work ')
  assert.notEqual(key('local', '/Users/A/work'), key('local', '/Users/a/work'))
  assert.equal(key('local', 'relative'), '')
  assert.equal(key('local', 'C:\\Work\\'), 'c:\\work')
  assert.equal(key('ssh', '/srv/notes/'), '/srv/notes')
  assert.equal(key('ssh', '/srv/notes', 'windows'), '')
})

test('Mac: switching A to B to A preserves the first edit baseline, not a later push', () => {
  const { editNote, restoreNoteDraft, clearImportedDrafts } = load('renderer/src/mac-note-drafts.ts')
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

test('Mac: free SQL uses field positions for duplicate column names, BIT values, empty and write results', async () => {
  const source = ts.createSourceFile('session-runtime.ts', read('main/session-runtime.ts'), ts.ScriptTarget.ES2022, true)
  const runtime = source.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'SessionRuntime')
  const method = runtime.members.find(node => node.name?.getText(source) === 'executeMysqlSql').getText(source)
  const fields = [{ name: 'n' }, { name: 'n', columnType: 16, columnLength: 1 }]
  const replies = [[[[1, 2], [null, Buffer.from([1])]], fields], [[], fields], [{ affectedRows: 3 }]]
  let closed = 0
  const Runtime = new Script(compile(`class Runtime { ${method} }; Runtime`)).runInNewContext({
    process: mac, ...load('main/mysql-field-value.ts'), mysqlErrorMessage(error) { throw error },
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

test('Mac: missing optional log folders are benign; failures and successful files agree with the ZIP manifest', async () => {
  const now = Date.UTC(2026, 11, 12)
  for (const scenario of ['empty', 'complete', 'partial']) {
    const writes = []
    const error = code => Object.assign(new Error(code), { code })
    const { exportDiagnosticLogs } = load('main/log-export.ts', {
      electron: { app: { getPath: () => '/app', getName: () => 'fixture', getVersion: () => '1' } },
      'node:os': { platform: () => 'darwin', arch: () => 'arm64', release: () => 'fixture', tmpdir: () => '/tmp' },
      'node:path': path.posix, 'node:util': { promisify }, 'node:zlib': { deflateRaw },
      'node:fs/promises': {
        async open() { return { async write(bytes) { writes.push(bytes) }, async close() {} } },
        async readdir(dir) {
          if (scenario === 'empty') throw error('ENOENT')
          if (dir === '/app/logs') throw error(scenario === 'partial' ? 'EACCES' : 'ENOENT')
          return scenario === 'partial' ? ['ok.log', 'failed.log', 'metadata.log'] : ['ok.log']
        },
        async stat(file) {
          if (file.endsWith('/metadata.log')) throw error('EIO')
          return { isFile: () => true, mtimeMs: now, mtime: new Date(now) }
        },
        async readFile(file) {
          if (file.endsWith('/failed.log')) throw error('EPERM')
          return Buffer.from('ok')
        }
      }
    })
    const result = await exportDiagnosticLogs('fixture.zip', now)
    const manifest = JSON.parse(inflateRawSync(writes.at(-3)).toString())
    assert.equal(result.fileCount, scenario === 'empty' ? 0 : 1)
    assert.equal(result.failedCount, scenario === 'partial' ? 3 : 0)
    assert.equal(manifest.fileCount, result.fileCount)
    assert.equal(manifest.failedCount, result.failedCount)
    assert.equal(manifest.failures.length, result.failedCount)
    if (scenario === 'partial') assert.deepEqual(manifest.failures.map(entry => entry.code).sort(), ['EACCES', 'EIO', 'EPERM'])
  }
})
