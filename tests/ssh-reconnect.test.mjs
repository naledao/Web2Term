// User-run offline regressions: node --test tests/ssh-reconnect.test.mjs
// Fake SSH clients, channels and timers only; no Electron, processes or network.
import assert from 'node:assert/strict'
import * as crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import * as stringDecoder from 'node:string_decoder'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'
import { terminalTranscriptModule } from './fixtures/terminal-transcript-module.mjs'

const compile = source => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText
const plain = value => JSON.parse(JSON.stringify(value))
const source = readFileSync(new URL('../src/main/ssh.ts', import.meta.url), 'utf8')
const transcript = {}
new Script(compile(readFileSync(new URL('../src/main/ssh-pty-transcript.ts', import.meta.url), 'utf8')))
  .runInNewContext({ exports: transcript, require(name) {
    assert.equal(name, './terminal-transcript-buffer')
    return terminalTranscriptModule
  } })
const target = { hostId: 'host-a', name: '测试主机', host: 'example.invalid', port: 2222,
  username: 'tester', password: 'memory-only-password', proxy: '' }
const forbidden = () => assert.fail('real I/O is forbidden')

function fixture(t, trust) {
  const clients = [], timers = new Map()
  let timerId = 0
  class Channel extends EventEmitter {
    stderr = new EventEmitter()
    writes = []
    closed = false
    write(text) { this.writes.push(text) }
    close() { this.closed = true; this.emit('close') }
  }
  class Client extends EventEmitter {
    pty = new Channel()
    execCommands = []
    execRequests = []
    shellRequests = []
    ended = false
    constructor() { super(); clients.push(this) }
    connect(options) { this.options = plain(options); this.verify = options.hostVerifier }
    shell(options, callback) {
      const channel = this.shellRequests.length === 0 ? this.pty : new Channel()
      this.shellRequests.push({ options, channel })
      callback(null, channel)
    }
    exec(command, options, callback) {
      if (typeof options === 'function') { callback = options; options = undefined }
      const channel = new Channel()
      this.execCommands.push(command)
      this.execRequests.push({ options, channel })
      callback(null, channel)
    }
    end() { this.ended = true; this.emit('close') }
  }
  class RemoteShell {
    alive = true
    cwd = '/home/tester'
    run() { return Promise.resolve({ output: '/home/tester\n' }) }
    noteCwd(cwd) { this.cwd = cwd }
    dispose(stopRunning) { this.alive = false; this.stopRunning = Boolean(this.stopRunning || stopRunning) }
  }
  const dependencies = {
    ssh2: { Client }, 'node:crypto': crypto, 'node:path': path,
    'node:string_decoder': stringDecoder,
    'node:fs/promises': { stat: forbidden, unlink: forbidden },
    'node:http': { request: forbidden }, 'node:https': { request: forbidden },
    './remote-shell': { RemoteShell, REMOTE_SHELL_COMMAND: 'fixture-shell' },
    './ssh-command-stop': { stopSshCommand: forbidden },
    './git-diagnostic': { writeGitDiagnostic() {} },
    './ssh-pdf-preview': { SshPdfPreviewReader: class { cancel() {} } },
    './ssh-monitor': { SshMonitor: class {
      read(client, id) { this.active = id; return Promise.resolve(client) }
      stop(id) { if (id === undefined || id === this.active) this.active = null }
    } },
    './ssh-pty-transcript': transcript,
    './ssh-file-edit': {},
    '../shared/ssh-directory': { sshWorkingDirectory: state => state.modelCwd || state.ptyCwd }
  }
  const exports = {}
  new Script(compile(source)).runInNewContext({
    exports, Buffer, Error, URL, performance, AbortController,
    setTimeout(callback) { const id = ++timerId; timers.set(id, callback); return id },
    clearTimeout(id) { timers.delete(id) },
    require(name) { assert.ok(name in dependencies, `unexpected dependency ${name}`); return dependencies[name] }
  })
  const manager = new exports.SshManager(() => {}, () => {}, () => {}, (host, key, automatic, signal) =>
    exports.verifySshHost(trust.store, host.host, host.port, key, automatic, trust.confirm, signal))
  t.after(() => manager.dispose())
  return { manager, clients, timers,
    async ready() {
      clients.at(-1).emit('ready')
      for (let i = 0; i < 6; i++) await Promise.resolve()
    },
    retryTimer() {
      const [id, callback] = timers.entries().next().value
      timers.delete(id)
      callback()
    }
  }
}

test('checks SSH host key before trust and never replaces it during restore or automatic reconnect', async t => {
  const keys = new Map(), prompts = []
  const trust = {
    store: { getSetting: id => keys.get(id) ?? null, setSetting: (id, key) => keys.set(id, key) },
    confirm: async (message, fingerprints) => { prompts.push({ message, fingerprints }); return prompts.length === 2 }
  }
  const f = fixture(t, trust)
  const key = Buffer.from('host A'), changed = Buffer.from('host B')
  f.manager.connect(target, '', '', false, false, true)
  assert.equal(await f.clients.at(-1).verify(key), false)
  assert.equal(prompts.length, 0)
  f.manager.connect(target)
  assert.equal(await f.clients.at(-1).verify(key), false)
  assert.equal(keys.size, 0)
  f.manager.connect(target)
  assert.equal(await f.clients.at(-1).verify(key), true)
  const original = [...keys.values()][0]
  assert.match(original, /^SHA256:/)
  await f.ready()
  f.clients.at(-1).emit('close')
  f.retryTimer()
  assert.equal(await f.clients.at(-1).verify(changed), false)
  f.clients.at(-1).emit('error', new Error('host rejected'))
  assert.match(f.manager.getState().message, /身份已变化/)
  assert.equal(f.timers.size, 0)
  assert.equal(prompts.length, 2)
  f.manager.connect(target)
  assert.equal(await f.clients.at(-1).verify(changed), false)
  assert.equal(prompts.at(-1).fingerprints.previous, original)
  assert.notEqual(prompts.at(-1).fingerprints.current, original)
  assert.equal([...keys.values()][0], original)
  f.manager.connect(target)
  assert.equal(await f.clients.at(-1).verify(key), true)
  assert.equal(prompts.length, 3)
})

test('a late SSH confirmation cannot trust a disconnected host or overwrite another session’s decision', async t => {
  let pinned = null, decide
  const f = fixture(t, {
    store: { getSetting: () => pinned, setSetting: (_id, value) => { pinned = value } },
    confirm: () => new Promise(resolve => { decide = resolve })
  })
  f.manager.connect(target)
  const first = f.clients.at(-1).verify(Buffer.from('host A'))
  assert.equal(f.timers.size, 0, 'the handshake timer is paused while the user is reading')
  f.manager.disconnect()
  decide(true)
  assert.equal(await first, false)
  assert.equal(pinned, null)

  f.manager.connect(target)
  const second = f.clients.at(-1).verify(Buffer.from('host B'))
  pinned = 'SHA256:other-session'
  decide(true)
  assert.equal(await second, false)
  assert.equal(pinned, 'SHA256:other-session')
})

test('numbered SSH terminals request independent PTYs and start in the inherited directory', async t => {
  const f = fixture(t)
  f.manager.connect(target)
  await f.ready()
  const client = f.clients[0], size = { cols: 96, rows: 31 }
  const inHome = await f.manager.openExtraPty(target.hostId, '', size)
  const inProject = await f.manager.openExtraPty(target.hostId, "/work/a'b", size)
  assert.notEqual(inHome, client.pty)
  assert.notEqual(inHome, inProject)
  assert.deepEqual(plain(client.shellRequests[1].options), { term: 'xterm-256color', ...size })
  assert.deepEqual(plain(client.execRequests.at(-1).options), { pty: { term: 'xterm-256color', ...size } })
  assert.match(client.execCommands.at(-1), /^cd '\/work\/a'"'"'b' && exec /)
  assert.deepEqual(client.pty.writes, [], 'startup never writes a cd command to the original interactive terminal')
  await assert.rejects(f.manager.openExtraPty('other-host', '', size), /原 SSH 主机未连接/)
})

test('a monitor cannot follow a reconnect to the same host or stop a newer run', async t => {
  const f = fixture(t)
  f.manager.connect(target)
  await f.ready()
  const request = { sessionId: 'test', hostId: target.hostId, connectionId: f.manager.getState().connectionId, monitorId: 'old' }
  assert.ok(request.connectionId)
  await assert.rejects(f.manager.readMonitor({ ...request, hostId: 'other' }), /主机已断开或切换/)
  await assert.rejects(f.manager.readMonitor({ ...request, connectionId: '' }), /主机已断开或切换/)
  assert.equal(await f.manager.readMonitor(request), f.clients[0])
  f.manager.reconnect()
  assert.equal(f.manager.monitor.active, null)
  await f.ready()
  const next = { ...request, connectionId: f.manager.getState().connectionId, monitorId: 'new' }
  assert.notEqual(next.connectionId, request.connectionId)
  assert.equal(await f.manager.readMonitor(next), f.clients[1])
  await assert.rejects(f.manager.readMonitor(request), /主机已断开或切换/)
  assert.equal(f.manager.monitor.active, 'new')
  f.manager.stopMonitor({ ...request, monitorId: next.monitorId })
  assert.equal(f.manager.monitor.active, 'new')
  f.manager.stopMonitor(next)
  assert.equal(f.manager.monitor.active, null)
  assert.equal(f.manager.execShell().alive, true)
  assert.equal(f.clients[1].pty.closed, false)
})

test('a failed handshake can retry with the same unsaved credentials and transcript', t => {
  const f = fixture(t)
  f.manager.connect(target, '/work/model', '/work/manual')
  f.clients[0].emit('error', new Error('Connection lost before handshake'))
  assert.equal(f.manager.getState().status, 'error')
  const before = plain(f.manager.getState().lines)
  const next = f.manager.reconnect()
  assert.equal(next.status, 'connecting')
  assert.match(next.message, /重新连接/)
  assert.deepEqual(plain(next.lines.slice(0, before.length)), before)
  assert.equal(f.clients.length, 2)
  assert.equal(f.clients[1].options.password, target.password)
  assert.equal(f.clients[1].options.port, 2222)
  assert.equal(f.manager.reconnectCwd, '/work/model')
  assert.equal(f.manager.reconnectPtyCwd, '/work/manual')
  assert.equal(f.manager.reconnect().status, 'connecting')
  assert.equal(f.clients.length, 2, 'a second click does not dial another client')
  assert.ok(!JSON.stringify(next).includes(target.password), 'credentials never enter renderer state')
})

test('a live reconnect restores both directories and ignores callbacks from the old client', async t => {
  const f = fixture(t)
  f.manager.connect(target)
  await f.ready()
  const old = f.clients[0], shell = f.manager.execShell()
  shell.noteCwd('/work/model')
  f.manager.ptyCwd = '/work/manual'
  f.manager.pushModelLine({ kind: 'command', text: 'never-replay-this-command' })
  f.manager.pushModelOutput('preserved output')
  f.manager.reconnect()
  assert.equal(old.ended, true)
  assert.equal(shell.stopRunning, true)
  assert.ok(f.manager.getState().lines.some(line => line.text === 'preserved output'))
  old.emit('error', new Error('late error'))
  old.emit('close')
  assert.equal(f.manager.getState().status, 'connecting')
  assert.equal(f.clients.length, 2)
  await f.ready()
  assert.equal(f.manager.execShell().cwd, '/work/model')
  assert.deepEqual(f.clients[1].pty.writes, ["cd '/work/manual'\n"])
  assert.deepEqual(f.clients[1].execCommands, ["cd '/work/model' && fixture-shell"])
})

test('manual reconnect remains available after automatic retries are exhausted', async t => {
  const f = fixture(t)
  f.manager.connect(target)
  await f.ready()
  f.manager.execShell().noteCwd('/work/saved')
  f.clients[0].emit('error', new Error('offline'))
  for (let attempt = 0; attempt < 3; attempt++) {
    f.retryTimer()
    f.clients.at(-1).emit('error', new Error('still offline'))
  }
  assert.equal(f.manager.getState().status, 'error')
  assert.equal(f.timers.size, 0)
  assert.equal(f.manager.reconnect().status, 'connecting')
  assert.equal(f.manager.reconnectAttempts, 0)
  assert.equal(f.manager.reconnectCwd, '/work/saved')
  assert.equal(f.clients.length, 5)
})

test('disconnect retains retry settings, while dismiss and restore forget old credentials', async t => {
  const f = fixture(t)
  f.manager.connect(target)
  await f.ready()
  f.manager.execShell().noteCwd('/work/saved')
  f.manager.ptyCwd = '/work/manual'
  f.manager.disconnect()
  assert.equal(f.manager.reconnect().status, 'connecting')
  assert.equal(f.manager.reconnectCwd, '/work/saved')
  await f.ready()
  assert.equal(f.manager.execShell().cwd, '/work/saved')
  assert.deepEqual(f.clients[1].execCommands, ["cd '/work/saved' && fixture-shell"])
  assert.deepEqual(f.clients[1].pty.writes, ["cd '/work/manual'\n"])
  f.manager.dismiss()
  assert.equal(f.manager.reconnect(), null)
  f.manager.restoreAttachment({ hostId: 'host-b', name: '另一台主机', host: 'other.invalid', port: 22 })
  assert.equal(f.manager.reconnect(), null, 'a restored pane must resolve its own saved host')
  assert.equal(f.clients.length, 2)
})

test('a removed SSH host stays attached for history but has no connection endpoint', t => {
  const f = fixture(t)
  f.manager.connect(target)
  assert.deepEqual({ ...f.manager.connectionEndpoint }, {
    hostId: target.hostId, host: target.host, port: target.port, username: target.username
  })
  const state = f.manager.restoreAttachment({ hostId: 'removed-host', name: '原 SSH 主机', host: '', port: 0 })
  assert.equal(state.attached, true)
  assert.equal(state.hostId, 'removed-host')
  assert.equal(state.remoteExec, false)
  assert.match(state.message, /已移除/)
  assert.equal(f.manager.connectionEndpoint, null)
  assert.equal(f.manager.reconnect(), null)
  assert.equal(f.clients.length, 1)
})

const runtimeSource = ts.createSourceFile('session-runtime.ts', readFileSync(new URL('../src/main/session-runtime.ts', import.meta.url), 'utf8'), ts.ScriptTarget.ES2022, true)
const runtime = runtimeSource.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'SessionRuntime')
const reconnect = runtime.members.find(node => node.name?.getText(runtimeSource) === 'reconnectSsh')
const Runtime = new Script(compile(`class Runtime { ${reconnect.getText(runtimeSource)} }; Runtime`)).runInNewContext({ Error })

test('a restored SSH pane reconnects only its saved host at the saved directory', () => {
  const calls = []
  const host = { id: target.hostId, name: target.name, host: target.host, port: target.port, username: target.username, proxy: 'http://proxy.invalid:7897' }
  const instance = Object.assign(new Runtime(), {
    ssh: { getState: () => ({ attached: true, hostId: target.hostId, status: 'disconnected' }), reconnect: () => null },
    runner: { prepareTerminalReconnect() { calls.push('invalidate') } },
    options: { store: { listSshHosts: () => [{ ...host, id: 'unrelated-host' }, host] } },
    sshCwd: '/work/restored',
    connectSsh(draft, cwd) { calls.push({ draft: plain(draft), cwd }); return { status: 'connecting' } }
  })
  assert.equal(instance.reconnectSsh().status, 'connecting')
  assert.deepEqual(calls, ['invalidate', { draft: { ...host, password: '' }, cwd: '/work/restored' }])
  instance.options.store.listSshHosts = () => []
  assert.throws(() => instance.reconnectSsh(), /配置已不存在/)
  instance.options.store.listSshHosts = () => [host]
  instance.connectSsh = () => ({ status: 'error', message: '请输入密码' })
  assert.throws(() => instance.reconnectSsh(), /请输入密码/)
})

test('unattached and connecting SSH panes ignore repeated reconnect requests', () => {
  for (const state of [{ attached: false, status: 'disconnected' }, { attached: true, status: 'connecting' }]) {
    const instance = Object.assign(new Runtime(), { ssh: { getState: () => state, reconnect: forbidden }, runner: { prepareTerminalReconnect: forbidden } })
    assert.equal(instance.reconnectSsh(), state)
  }
})

const main = ts.createSourceFile('index.ts', readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8'), ts.ScriptTarget.ES2022, true)
const registrations = []
function visit(node) {
  if (ts.isCallExpression(node) && node.expression.getText(main) === 'ipcMain.handle'
    && ['IpcChannels.terminalReconnect', 'IpcChannels.terminalReset'].includes(node.arguments[0]?.getText(main))) registrations.push(node.getText(main))
  ts.forEachChild(node, visit)
}
visit(main)
assert.equal(registrations.length, 2)

test('device reconnect retains output while reset clears it, including when offline', () => {
  const calls = [], handlers = new Map()
  let lines = [{ kind: 'output', text: 'previous device output' }]
  const device = { alive: false, transport: { status: 'error' },
    reconnect() { calls.push('reconnect') }, reset() { calls.push('reset') } }
  const runner = { getTerminalState: () => ({ lines }),
    prepareTerminalReconnect() { calls.push('invalidate') },
    resetTerminal() { calls.push('clear'); lines = [] } }
  const current = { web2term: device, runner, ssh: { getState: () => ({ attached: false }) } }
  new Script(compile(registrations.join('\n'))).runInNewContext({
    IpcChannels: { terminalReconnect: 'reconnect', terminalReset: 'reset' },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    runtimeForEvent: () => current
  })
  assert.equal(handlers.get('reconnect')({}).lines.length, 1)
  assert.deepEqual(calls, ['invalidate', 'reconnect'])
  for (const status of ['connecting', 'closing']) {
    device.transport.status = status
    handlers.get('reconnect')({})
  }
  assert.deepEqual(calls, ['invalidate', 'reconnect'], 'connecting or closing terminals are not replaced again')
  device.transport.status = 'error'
  assert.equal(handlers.get('reset')({}).lines.length, 0)
  assert.deepEqual(calls, ['invalidate', 'reconnect', 'clear', 'reset'])
})

test('exec channel retries refund established timeouts, reset after stability, avoid dead resurrection, and still stop rapid crashes', async t => {
  let now = 1_000_000
  const shells = []
  const clients = []
  const updates = []
  class Channel extends EventEmitter {
    stderr = new EventEmitter()
    write() {}
    close() { this.emit('close') }
  }
  class Client extends EventEmitter {
    pty = new Channel()
    constructor() { super(); clients.push(this) }
    connect() {}
    shell(_options, callback) { callback(null, this.pty) }
    exec(_command, options, callback) {
      if (typeof options === 'function') callback = options
      callback(null, new Channel())
    }
    end() { this.emit('close') }
  }
  class FakeRemoteShell {
    alive = true
    cwd = '/work'
    constructor(_stream, handlers) {
      this.handlers = handlers
      this.probe = new Promise(resolve => { this.resolveProbe = resolve })
      shells.push(this)
    }
    run() { return this.probe }
    noteCwd(cwd) { this.cwd = cwd }
    close(interrupted, timedOut = false) {
      this.alive = false
      this.handlers.onClosed(interrupted, timedOut)
    }
    dispose() { this.alive = false }
  }
  const dependencies = {
    ssh2: { Client }, 'node:crypto': crypto, 'node:path': path,
    'node:string_decoder': stringDecoder,
    'node:fs/promises': { stat: forbidden, unlink: forbidden },
    'node:http': { request: forbidden }, 'node:https': { request: forbidden },
    './remote-shell': { RemoteShell: FakeRemoteShell, REMOTE_SHELL_COMMAND: 'fixture-shell' },
    './ssh-command-stop': { stopSshCommand: forbidden },
    './git-diagnostic': { writeGitDiagnostic() {} },
    './ssh-pdf-preview': { SshPdfPreviewReader: class { cancel() {} } },
    './ssh-monitor': { SshMonitor: class { stop() {} } },
    './ssh-pty-transcript': transcript,
    './ssh-file-edit': {},
    '../shared/ssh-directory': { sshWorkingDirectory: state => state.modelCwd || state.ptyCwd }
  }
  const exports = {}
  const FakeDate = Object.assign(function (...args) { return new Date(...args) }, { now: () => now })
  new Script(compile(source)).runInNewContext({
    exports, Buffer, Error, URL, performance, AbortController, Date: FakeDate,
    setTimeout, clearTimeout,
    require(name) { assert.ok(name in dependencies, `unexpected dependency ${name}`); return dependencies[name] }
  })
  const manager = new exports.SshManager(state => updates.push(state), () => {}, () => {})
  t.after(() => manager.dispose())
  const settle = async () => { for (let i = 0; i < 6; i++) await Promise.resolve() }
  const finishProbe = async (shell, output = '/home/tester\n') => { shell.resolveProbe({ output }); await settle() }

  manager.connect(target)
  clients.at(-1).emit('ready')
  // A channel that dies during its initial $HOME probe must never overwrite the replacement.
  const first = shells[0]
  assert.equal(shells.length, 1)
  first.close(false, true)
  assert.equal(shells.length, 2, 'probe timeout consumes an attempt and opens a replacement')
  await finishProbe(first)
  assert.equal(manager.execShell(), null, 'dead channel must not be resurrected after replacement started')

  const second = shells[1]
  await finishProbe(second)
  assert.equal(manager.execShell(), second)
  // Repeated command timeouts on an established channel do not exhaust MAX_EXEC_ATTEMPTS
  // and do not emit a transient remoteExec=false state while reopening.
  for (let i = 0; i < 5; i++) {
    now += 1_000
    const current = shells.at(-1)
    const beforeUpdates = updates.length
    current.close(false, true)
    assert.equal(shells.length, i + 3)
    assert.equal(
      updates.slice(beforeUpdates).some(state => state.remoteExec === false),
      false,
      'timeout recycle must not publish a transient null exec backend'
    )
    await finishProbe(shells.at(-1))
    assert.equal(manager.execShell(), shells.at(-1))
  }
  assert.ok(manager.getState().lines.some(line => line.text === '命令超时，正在重开命令会话…'))

  // Stability >= 30s resets retry budget after an unexpected close.
  now += 30_000
  shells.at(-1).close(false, false)
  assert.equal(manager.execAttempts, 1)
  await finishProbe(shells.at(-1))
  assert.equal(manager.execShell(), shells.at(-1))

  // Three consecutive rapid unexpected closes still stop retrying without a misleading "正在重开…".
  for (let i = 0; i < 2; i++) {
    now += 1_000
    shells.at(-1).close(false, false)
    await finishProbe(shells.at(-1))
    assert.equal(manager.execShell(), shells.at(-1))
  }
  const lineCountBeforeGiveUp = manager.getState().lines.length
  now += 1_000
  shells.at(-1).close(false, false)
  assert.equal(manager.execShell(), null)
  const newLines = manager.getState().lines.slice(lineCountBeforeGiveUp).map(line => line.text)
  assert.deepEqual(plain(newLines), ['命令会话反复断开，已放弃重开。请重新连接主机后再执行模型命令。'])
})
