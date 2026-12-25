// User-run offline regressions. No Electron, network or real source files.
// Run: node --test tests/portable-file-requests.test.mjs
import assert from 'node:assert/strict'
import * as crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { posix, win32 } from 'node:path'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'
import { terminalTranscriptModule } from './fixtures/terminal-transcript-module.mjs'

function load(file, dependencies = {}) {
  const exports = {}
  const source = readFileSync(new URL(`../src/${file}.ts`, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
  new Script(outputText).runInNewContext({ exports, Buffer, TextDecoder, AbortController, structuredClone, setTimeout, clearTimeout, process, console,
    require(name) { assert.ok(Object.hasOwn(dependencies, name), name); return dependencies[name] }
  })
  return exports
}

const requests = load('shared/file-requests')
const mounted = load('shared/mounted-terminals')
const { portableSshEndpointKey } = load('main/portable-settings', { 'node:crypto': crypto })
const { CommandRunner } = load('main/commands', { 'node:crypto': crypto, './shell': {}, '../shared/background-tasks': {},
  '../shared/file-requests': requests, '../shared/mounted-terminals': mounted, './terminal-transcript-buffer': terminalTranscriptModule })

const before = 'E:\\Web2Term'
const after = 'H:\\Web2Term'
const project = 'Projects\\repo'
const cwdAt = root => win32.join(root, project)
const endpoint = { host: 'old.example', port: 22, username: 'owner' }
const sshContext = (target = endpoint) => ({ scope: 'ssh', hostId: 'same-id', cwd: '/workspace', endpoint: portableSshEndpointKey('same-id', target) })
const localContext = root => ({ scope: 'local', hostId: '', cwd: cwdAt(root) })
const readFiles = (messageId, files, live = true) => ({ type: 'read_files', description: '读取文件', messageId, live, files: files.map(path => ({ path })) })
const plain = value => JSON.parse(JSON.stringify(value))

function fixture(t, { root = before, context = localContext(root), initial = [], portable = true } = {}) {
  const records = new Map(initial.map(row => [row.messageId, plain(row)]))
  const reads = [], remoteReads = [], deliveries = [], archived = [], writes = new Map(), files = new Map(), links = new Map()
  const directories = new Set([cwdAt(before), cwdAt(after), 'C:\\external'])
  const path = { ...win32, posix }
  const portablePaths = load('main/portable-paths', { 'node:path': path, 'node:fs': {
    realpathSync: { native: path => {
      if (links.has(path)) return links.get(path)
      if (directories.has(path) || files.has(path)) return path
      throw new Error(`Missing synthetic path: ${path}`)
    } },
    statSync: path => ({ isDirectory: () => directories.has(path) })
  } })
  const access = load('main/file-access', { 'node:path': path, 'node:os': { tmpdir: () => 'C:\\Temp' }, 'node:crypto': crypto,
    './portable-paths': portablePaths, '../shared/file-requests': requests, 'node:fs/promises': {
      async open(path) {
        reads.push(path)
        const bytes = files.get(path)
        assert.ok(bytes, `Unexpected file opened: ${path}`)
        let offset = 0
        return { stat: async () => ({ size: bytes.length, isFile: () => true }), close: async () => {},
          async read(buffer, start, length) {
            const bytesRead = bytes.copy(buffer, start, offset, offset + length)
            offset += bytesRead
            return { bytesRead }
          }
        }
      },
      async mkdtemp() { return 'C:\\Temp\\gpt-read-files-fixture' },
      async mkdir() {}, async writeFile(path, bytes) { writes.set(path, bytes.toString()) }, async rm() {}
    } })
  let liveContext = context
  let beforeDelivery = () => {}
  const runner = new CommandRunner({
    store: {
      listRecentCommandJson: () => [...records.values()].map(({ messageId }) => ({ messageId, tool: 'read_files' })),
      listExecutions: () => [...records.values()], getExecution: id => records.get(id) ?? null,
      createExecution(record) {
        if (records.has(record.messageId)) return false
        records.set(record.messageId, plain({ ...record, kind: 'read_files', deliveryStatus: 'pending' }))
        return true
      },
      setExecutionStatus: (id, status) => { records.get(id).status = status },
      setFileDeliveryStatus: (id, status) => { records.get(id).deliveryStatus = status },
      finishExecution: (id, outcome) => Object.assign(records.get(id), outcome),
      interruptRunningCommands() {}, appendConversationMessage: (...args) => archived.push(args)
    },
    currentConversationId: () => 'chat', fileContext: () => liveContext,
    ...(portable ? { bindPortableFilePaths: request => access.bindPortableFilePaths(root, request),
      portableFileRequestIssue: request => access.portableFileRequestIssue(root, request) } : {}),
    filePlatform: () => ({ id: 'gemini', label: 'Gemini' }),
    prepareFiles: (request, signal) => access.prepareFiles(request, signal, async path => {
      remoteReads.push(path)
      return Buffer.from('original remote file')
    }, 'gemini', 'default', portable ? root : undefined),
    async sendFilesToPage(result, _token, current) {
      beforeDelivery()
      if (!current()) return 'cancelled'
      deliveries.push(Array.from(result.attachments, file => writes.get(file.path)))
      return 'ok'
    },
    remoteShell: () => null, onRemoteLine() {}, onRemoteOutput() {}, onTerminalChanged() {}, onExecutionChanged() {},
    sendRawToPage() { assert.fail('No text result expected') }
  }, liveContext.cwd)
  t.after(() => runner.disposeAll())
  return { runner, records, reads, remoteReads, deliveries, archived, links,
    addFile: (path, contents) => files.set(path, Buffer.from(contents)),
    setContext: context => { liveContext = context },
    beforeDelivery: callback => { beforeDelivery = callback },
    async settle() { await new Promise(setImmediate); assert.equal(runner.hasInFlightWork(), false) }
  }
}

test('local portable recovery and history replay use the original workspace-relative locations at the new drive', async t => {
  const initial = fixture(t)
  const originalAbsolute = win32.join(cwdAt(before), 'absolute.txt')
  initial.runner.handleDetected(readFiles('request', ['relative.txt', originalAbsolute]))
  const record = initial.records.get('request')
  assert.equal(record.fileRequest.context.cwd, 'portable:Projects/repo')
  assert.deepEqual(record.fileRequest.context.portablePaths.files, ['portable:Projects/repo/relative.txt', 'portable:Projects/repo/absolute.txt'])
  assert.equal(record.fileRequest.files[1].path, originalAbsolute)

  const restored = fixture(t, { root: after, initial: [record], context: { ...localContext(after), cwd: 'C:\\elsewhere' } })
  restored.addFile(win32.join(cwdAt(before), 'relative.txt'), 'unrelated old drive relative file')
  restored.addFile(originalAbsolute, 'unrelated old drive absolute file')
  const expectedPaths = [win32.join(cwdAt(after), 'relative.txt'), win32.join(cwdAt(after), 'absolute.txt')]
  restored.addFile(expectedPaths[0], 'moved relative file')
  restored.addFile(expectedPaths[1], 'moved absolute file')
  restored.runner.handleDetected(readFiles('request', ['relative.txt', originalAbsolute], false))
  assert.equal(restored.records.get('request').status, 'pending')
  restored.runner.setMode('auto')
  await restored.settle()
  assert.deepEqual(restored.reads, expectedPaths)
  assert.deepEqual(restored.deliveries, [['moved relative file', 'moved absolute file']])
  assert.ok(restored.records.get('request').output.includes(cwdAt(after)))
  assert.equal(restored.runner.runRecentCommand('chat', 'request'), 'ok')
  await restored.settle()
  assert.deepEqual(restored.reads, [...expectedPaths, ...expectedPaths])
  assert.equal(restored.deliveries.length, 2)
})

test('an external absolute path retains its original location on the same host and cannot be reused after relocation', async t => {
  const initial = fixture(t)
  const external = 'C:\\external\\data.txt'
  initial.addFile(external, 'external file')
  initial.runner.handleDetected(readFiles('external', [external]))
  const pending = plain(initial.records.get('external'))
  await initial.runner.runExecution('external')
  assert.deepEqual(initial.reads, [external])
  assert.deepEqual(initial.deliveries, [['external file']])

  const restored = fixture(t, { root: after, initial: [pending] })
  restored.addFile(external, 'possibly unrelated file after relocation')
  await restored.runner.runExecution('external')
  assert.equal(restored.runner.runRecentCommand('chat', 'external'), 'file-path-changed')
  assert.deepEqual(restored.reads, [])
  assert.deepEqual(restored.deliveries, [])
})

test('a portable file reference that resolves outside the tree never opens the redirected file', async t => {
  const initial = fixture(t)
  initial.runner.handleDetected(readFiles('junction', ['file.txt']))
  const restored = fixture(t, { root: after, initial: [initial.records.get('junction')] })
  restored.addFile('C:\\external\\file.txt', 'external file')
  restored.links.set(win32.join(cwdAt(after), 'file.txt'), 'C:\\external\\file.txt')
  await restored.runner.runExecution('junction')
  assert.deepEqual(restored.reads, [])
  assert.equal(restored.records.get('junction').deliveryStatus, 'cancelled')
})

test('legacy portable file requests and newly scanned history cannot acquire a new origin', async t => {
  const legacy = { messageId: 'legacy', conversationId: 'chat', status: 'pending', kind: 'read_files', deliveryStatus: 'pending',
    fileRequest: { ...requests.parseReadFilesRequest(readFiles('legacy', ['relative.txt'])), context: localContext(before) } }
  const restored = fixture(t, { root: after, initial: [legacy] })
  restored.addFile(win32.join(cwdAt(before), 'relative.txt'), 'unrelated old drive file')
  restored.addFile(win32.join(cwdAt(after), 'relative.txt'), 'new drive file')
  assert.equal(restored.runner.runRecentCommand('chat', 'legacy'), 'file-origin-unknown')
  await restored.runner.runExecution('legacy')
  restored.runner.handleDetected(readFiles('history', ['relative.txt'], false))
  assert.equal(restored.runner.runRecentCommand('chat', 'history'), 'file-origin-unknown')
  assert.equal(restored.records.get('legacy').deliveryStatus, 'cancelled')
  assert.equal(restored.records.get('history').deliveryStatus, 'cancelled')
  assert.deepEqual(restored.reads, [])
  assert.deepEqual(restored.deliveries, [])

  const installed = fixture(t, { portable: false, initial: [legacy] })
  installed.addFile(win32.join(cwdAt(before), 'relative.txt'), 'installed file')
  await installed.runner.runExecution('legacy')
  assert.deepEqual(installed.deliveries, [['installed file']])
})

test('SSH file requests compare address, port and username despite an unchanged saved host ID', async t => {
  const initial = fixture(t, { context: sshContext() })
  initial.runner.handleDetected(readFiles('ssh', ['report.txt']))
  const pending = initial.records.get('ssh')
  const targets = [{ ...endpoint, host: 'new.example' }, { ...endpoint, port: 2222 }, { ...endpoint, username: 'other' }]
  for (const target of targets) {
    const restored = fixture(t, { context: sshContext(target), initial: [pending] })
    assert.equal(restored.runner.runRecentCommand('chat', 'ssh'), 'file-host-changed')
    restored.runner.setMode('auto')
    await restored.settle()
    assert.deepEqual(restored.remoteReads, [])
    assert.deepEqual(restored.deliveries, [])
  }
  const legacy = plain(pending)
  delete legacy.fileRequest.context.endpoint
  const restored = fixture(t, { context: sshContext(), initial: [legacy] })
  assert.equal(restored.runner.runRecentCommand('chat', 'ssh'), 'file-origin-unknown')
  await restored.runner.runExecution('ssh')
  assert.deepEqual(restored.remoteReads, [])

  await initial.runner.runExecution('ssh')
  assert.deepEqual(initial.remoteReads, ['/workspace/report.txt'])
  assert.deepEqual(initial.deliveries, [['original remote file']])
})

test('changing the SSH endpoint while an attachment waits in the page queue prevents delivery and archive', async t => {
  const f = fixture(t, { context: sshContext() })
  f.runner.handleDetected(readFiles('ssh', ['report.txt']))
  f.beforeDelivery(() => f.setContext(sshContext({ ...endpoint, username: 'other' })))
  await f.runner.runExecution('ssh')
  assert.deepEqual(f.remoteReads, ['/workspace/report.txt'])
  assert.deepEqual(f.deliveries, [])
  assert.deepEqual(f.archived, [])
  assert.equal(f.records.get('ssh').deliveryStatus, 'cancelled')
})
