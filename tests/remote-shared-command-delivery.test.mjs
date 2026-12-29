// Offline regression: node --test tests/remote-shared-command-delivery.test.mjs
// In-memory records and fake remote shells only; no Electron, SSH, database or network.
import assert from 'node:assert/strict'
import * as crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'
import { taskContextModule } from './fixtures/task-context-module.mjs'
import * as mountedTerminals from '../src/shared/mounted-terminals.ts'
import { terminalTranscriptModule } from './fixtures/terminal-transcript-module.mjs'

const commandsCompiled = ts.transpileModule(
  readFileSync(new URL('../src/main/commands.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
).outputText
const backgroundProtocol = {}
new Script(
  ts.transpileModule(
    readFileSync(new URL('../src/shared/background-tasks.ts', import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
  ).outputText
).runInNewContext({
  exports: backgroundProtocol,
  require(name) {
    assert.equal(name, './autonomous-task')
    return taskContextModule
  }
})

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function makeShell(cwd = '/root', runImpl) {
  return {
    kind: 'posix',
    label: 'Shell',
    probeCommand: 'echo probe',
    alive: true,
    running: false,
    cwd,
    async run(command, timeoutMs) {
      this.running = true
      try {
        const result = await runImpl(command, timeoutMs)
        if (result.cwd) this.cwd = result.cwd
        return result
      } finally {
        this.running = false
      }
    },
    async interrupt() { this.running = false; return true },
    async whenQuiescent() {},
    dispose() {}
  }
}

function fixture(t, options = {}) {
  const records = new Map()
  const sent = []
  const diagnostics = []
  const runs = []
  let activeConversation = 'chat-a'
  let sshAttached = true
  let connectionKey = options.connectionKey
  let remote = makeShell('/root', async (command, timeoutMs) => {
    runs.push({ command, timeoutMs })
    if (options.run) return options.run(command, timeoutMs)
    return {
      output: 'ok output',
      exitCode: 0,
      timedOut: false,
      interrupted: false,
      rejected: false,
      sessionLost: false,
      cwd: '/root'
    }
  })

  const exports = {}
  new Script(commandsCompiled, { filename: 'commands.cjs' }).runInNewContext({
    exports, process, console, setTimeout, clearTimeout, AbortController,
    require(id) {
      if (id === 'node:crypto') return crypto
      if (id === './shell') return { ConversationShell: class {}, IDLE_TIMEOUT_MS: 300000, MAX_RUNTIME_MS: 1800000 }
      if (id === '../shared/file-requests') return { parseReadFilesRequest: () => assert.fail('unexpected file request') }
      if (id === '../shared/background-tasks') return backgroundProtocol
      if (id === '../shared/mounted-terminals') return mountedTerminals
      if (id === './terminal-transcript-buffer') return terminalTranscriptModule
      assert.fail(`unexpected dependency: ${id}`)
    }
  })

  const released = []
  const remoteLines = []
  let terminalLines = []
  const runner = new exports.CommandRunner({
    store: {
      getExecution: id => records.get(id) ?? null,
      createExecution(record) {
        if (records.has(record.messageId)) return false
        records.set(record.messageId, {
          ...record,
          kind: 'command',
          fileRequest: null,
          deliveryStatus: null,
          exitCode: null,
          output: '',
          startedAt: null,
          finishedAt: null
        })
        return true
      },
      listExecutions: id => [...records.values()].filter(r => r.conversationId === id),
      setExecutionStatus: (id, status) => { records.get(id).status = status },
      finishExecution: (id, outcome) => Object.assign(records.get(id), outcome),
      saveRecentCommandJson() {},
      listRecentCommandJson: () => [],
      appendConversationMessage() {},
      interruptRunningCommands() {}
    },
    currentConversationId: () => activeConversation,
    terminalModeEnabled: () => true,
    remoteShell: () => remote,
    ...(options.useConnectionKey ? {
      remoteConnectionKey: () => connectionKey,
      remoteExecutionReady: () => !sshAttached || !!remote
    } : {}),
    ...(options.executionAllowed ? { executionAllowed: options.executionAllowed } : {}),
    ...(options.resolveTerminal ? { resolveTerminal: options.resolveTerminal, isMultiTerminal: () => true } : {}),
    needsRemoteCommandAdmission: () => true,
    acquireRemoteCommand: async (record, signal, conditions) => {
      if (options.acquire) await options.acquire(record, signal, conditions)
      return { release: () => released.push(record.messageId) }
    },
    onCommandDiagnostic: d => diagnostics.push(d),
    onExecutionChanged() {},
    onTerminalChanged(state) { if (state?.lines) terminalLines = state.lines },
    onRemoteLine: line => remoteLines.push(line),
    onRemoteOutput() {},
    onTaskCompleted() {},
    usageLimitSummary: () => options.usageLimit ?? null,
    async sendRawToPage(text, _ctx, convId, msgId) {
      sent.push({ text, convId, msgId })
      return options.deliveryOutcome ?? 'ok'
    }
  }, '/local')

  runner.restoreMode(options.mode ?? 'auto')
  t.after(() => runner.disposeAll())

  const enqueue = (messageId, command = 'echo hi') => {
    records.set(messageId, {
      messageId,
      conversationId: 'chat-a',
      kind: 'command',
      fileRequest: null,
      deliveryStatus: null,
      command,
      description: 'test',
      timeoutSeconds: 60,
      status: 'pending',
      exitCode: null,
      output: '',
      createdAt: Date.now(),
      startedAt: null,
      finishedAt: null
    })
  }

  const settled = async () => {
    for (let i = 0; i < 40; i++) {
      await new Promise(setImmediate)
      if (!runner.hasInFlightWork()) return
    }
    assert.fail('command runner stayed in flight')
  }

  return {
    runner, records, sent, diagnostics, runs, released, remoteLines, getTerminalLines: () => terminalLines, enqueue, settled,
    replaceRemote: next => { remote = next },
    setConnectionKey: next => { connectionKey = next },
    setSshAttached: next => { sshAttached = next },
    switchConversation: id => { activeConversation = id }
  }
}

test('shared remote command delivers output after finishExecution marks it done', async t => {
  const f = fixture(t)
  f.enqueue('cmd-done')
  await f.runner.runExecution('cmd-done')
  await f.settled()

  assert.equal(f.records.get('cmd-done').status, 'done')
  assert.equal(f.sent.length, 1)
  assert.match(f.sent[0].text, /ok output/)
  assert.equal(f.sent[0].convId, 'chat-a')
  assert.equal(f.sent[0].msgId, 'cmd-done')
  assert.ok(f.diagnostics.some(d => d.event === 'delivery' && d.deliveryOutcome === 'ok'))
  assert.deepEqual(f.released, ['cmd-done'])
})

test('command delivery distinguishes macOS diagnostics from quota exhaustion', async t => {
  const limit = 'Claude 消息额度已用完（恢复时间：3:10 AM）'
  for (const [deliveryOutcome, usageLimit, expected] of [
    ['busy', null, /网页正在生成.*系统临时目录下的 gpt-login-diag\/<平台>-raw-send-\*\.log/],
    ['stuck', null, /结果提交状态未确认.*系统临时目录下的 gpt-login-diag\/<平台>-reply-\*\.log/],
    ['stuck', limit, /Claude 消息额度已用完（恢复时间：3:10 AM），执行结果未能回传给模型/]
  ]) {
    const f = fixture(t, { deliveryOutcome, usageLimit })
    f.enqueue('cmd-delivery')
    await f.runner.runExecution('cmd-delivery')
    await f.settled()
    const error = f.remoteLines.find(line => line.kind === 'error')
    assert.match(error.text, expected)
    assert.doesNotMatch(error.text, /%TEMP%/)
  }
})

test('shared remote command delivers failed and timed-out results', async t => {
  for (const [id, result, expectedStatus] of [
    ['cmd-fail', { output: 'boom', exitCode: 2, timedOut: false, interrupted: false, rejected: false, sessionLost: false, cwd: '/root' }, 'failed'],
    ['cmd-timeout', { output: 'partial', exitCode: null, timedOut: true, interrupted: false, rejected: false, sessionLost: false, cwd: '/root' }, 'timeout']
  ]) {
    const f = fixture(t, { run: async () => result })
    f.enqueue(id)
    await f.runner.runExecution(id)
    await f.settled()

    assert.equal(f.records.get(id).status, expectedStatus)
    assert.equal(f.sent.length, 1)
    assert.ok(f.diagnostics.some(d => d.event === 'delivery' && d.deliveryOutcome === 'ok'))
  }
})

test('shared remote command delivers when approvalCurrent or remoteShell changes mid-run on the same conversation', async t => {
  const hold1 = deferred()
  const f1 = fixture(t, { run: () => hold1.promise })
  let approved = true
  f1.enqueue('cmd-revoked')
  const p1 = f1.runner.runExecution('cmd-revoked', () => approved)
  await new Promise(setImmediate)
  approved = false
  hold1.resolve({ output: 'late', exitCode: 0, timedOut: false, interrupted: false, rejected: false, sessionLost: false, cwd: '/root' })
  await p1
  await f1.settled()
  assert.equal(f1.records.get('cmd-revoked').status, 'done')
  assert.equal(f1.sent.length, 1)
  assert.equal(f1.sent[0].convId, 'chat-a')
  assert.ok(f1.diagnostics.some(d => d.event === 'delivery' && d.deliveryOutcome === 'ok'))
  assert.ok(!f1.diagnostics.some(d => d.event === 'delivery' && d.reason === 'ownership-changed'))

  const hold2 = deferred()
  const f2 = fixture(t, { run: () => hold2.promise })
  f2.enqueue('cmd-swapped')
  const p2 = f2.runner.runExecution('cmd-swapped')
  await new Promise(setImmediate)
  f2.replaceRemote(makeShell('/other', async () => assert.fail('must not run on new shell')))
  hold2.resolve({ output: 'old host', exitCode: 0, timedOut: false, interrupted: false, rejected: false, sessionLost: false, cwd: '/root' })
  await p2
  await f2.settled()
  assert.equal(f2.records.get('cmd-swapped').status, 'done')
  assert.equal(f2.sent.length, 1)
  assert.equal(f2.sent[0].convId, 'chat-a')
  assert.ok(f2.diagnostics.some(d => d.event === 'delivery' && d.deliveryOutcome === 'ok'))
  assert.ok(!f2.diagnostics.some(d => d.event === 'delivery' && d.reason === 'ownership-changed'))
})

test('shared remote timeout and sessionLost deliver when the same SSH connection reopens its exec channel', async t => {
  for (const [id, result, expectedStatus] of [
    ['cmd-reopen-timeout', { output: '', exitCode: null, timedOut: 'ceiling', timeoutMs: 60000, interrupted: false, rejected: false, sessionLost: false, cwd: '/root' }, 'timeout'],
    ['cmd-reopen-lost', { output: 'bye', exitCode: null, timedOut: false, interrupted: false, rejected: false, sessionLost: true, cwd: '/root' }, 'failed']
  ]) {
    const conn = {}
    const hold = deferred()
    const f = fixture(t, { useConnectionKey: true, connectionKey: conn, run: () => hold.promise })
    f.enqueue(id)
    const run = f.runner.runExecution(id)
    await new Promise(setImmediate)
    // Simulate SshManager.onClosed(false): exec becomes null while the SSH client stays the same.
    f.replaceRemote(null)
    hold.resolve(result)
    await run
    await f.settled()

    assert.equal(f.records.get(id).status, expectedStatus)
    assert.ok(f.diagnostics.some(d => d.event === 'finished' && d.enabled === true))
    assert.equal(f.sent.length, 1)
    assert.ok(f.diagnostics.some(d => d.event === 'delivery' && d.deliveryOutcome === 'ok'))
    assert.deepEqual(f.released, [id])
  }
})

test('shared remote timeout delivers when SSH connection key changes or disconnects on the same conversation', async t => {
  for (const [id, nextKey] of [['cmd-disconnected', null], ['cmd-reconnected', {}]]) {
    const conn = {}
    const hold = deferred()
    const f = fixture(t, { useConnectionKey: true, connectionKey: conn, run: () => hold.promise })
    f.enqueue(id)
    const run = f.runner.runExecution(id)
    await new Promise(setImmediate)
    f.replaceRemote(null)
    f.setConnectionKey(nextKey)
    hold.resolve({ output: '', exitCode: null, timedOut: 'ceiling', timeoutMs: 60000, interrupted: false, rejected: false, sessionLost: false, cwd: '/root' })
    await run
    await f.settled()

    assert.equal(f.records.get(id).status, 'timeout')
    assert.equal(f.sent.length, 1)
    assert.equal(f.sent[0].convId, 'chat-a')
    assert.ok(f.diagnostics.some(d => d.event === 'delivery' && d.deliveryOutcome === 'ok'))
    assert.ok(!f.diagnostics.some(d => d.event === 'delivery' && d.reason === 'ownership-changed'))
  }
})

test('shared remote command delivers after transient conversation switch to null and back', async t => {
  const hold = deferred()
  const f = fixture(t, { useConnectionKey: true, connectionKey: {}, run: () => hold.promise })
  f.enqueue('cmd-roundtrip')
  const run = f.runner.runExecution('cmd-roundtrip')
  await new Promise(setImmediate)
  f.switchConversation(null)
  f.runner.reconcileTaskTools()
  f.switchConversation('chat-a')
  hold.resolve({ output: 'downloaded', exitCode: 0, timedOut: false, interrupted: false, rejected: false, sessionLost: false, cwd: '/root' })
  await run
  await f.settled()

  assert.equal(f.records.get('cmd-roundtrip').status, 'done')
  assert.equal(f.sent.length, 1)
  assert.match(f.sent[0].text, /downloaded/)
  assert.equal(f.sent[0].convId, 'chat-a')
  assert.ok(f.diagnostics.some(d => d.event === 'delivery' && d.deliveryOutcome === 'ok'))
  assert.ok(!f.diagnostics.some(d => d.event === 'delivery' && d.reason === 'ownership-changed'))
})

test('group SSH with no exec channel still stores detected commands without executing locally', async t => {
  const f = fixture(t, { useConnectionKey: true, connectionKey: {} })
  f.replaceRemote(null)
  f.setSshAttached(true)
  assert.equal(f.runner.handleDetected({ command: 'echo test', description: 'reopen window', timeoutSeconds: 60, messageId: 'cmd-reopen-window', live: true }), true)
  await f.settled()

  assert.equal(f.records.get('cmd-reopen-window').status, 'pending')
  assert.equal(f.runs.length, 0)
  assert.equal(f.sent.length, 0)
  assert.equal(f.runner.runRecentCommand('chat-a', 'cmd-reopen-window'), 'busy')
})

test('manual runExecution explains unavailable remote SSH channel and mirrors the error to the SSH transcript', async t => {
  const f = fixture(t, { useConnectionKey: true, connectionKey: {} })
  f.replaceRemote(null)
  f.setSshAttached(true)
  f.enqueue('cmd-ssh-not-ready')
  await f.runner.runExecution('cmd-ssh-not-ready')
  await f.settled()

  assert.equal(f.records.get('cmd-ssh-not-ready').status, 'pending')
  assert.equal(f.runs.length, 0)
  assert.ok(f.remoteLines.some(line => line.kind === 'error' && /远端命令会话尚未就绪/.test(line.text)))

  // Local terminal (SSH detached) reports stopping locally and never mirrors to SSH.
  const local = fixture(t, { useConnectionKey: true, connectionKey: null, executionAllowed: () => false })
  local.replaceRemote(null)
  local.setSshAttached(false)
  local.enqueue('cmd-stopping')
  await local.runner.runExecution('cmd-stopping')
  await local.settled()

  assert.equal(local.records.get('cmd-stopping').status, 'pending')
  assert.equal(local.runs.length, 0)
  assert.equal(local.remoteLines.length, 0)
  assert.ok(local.getTerminalLines().some(line => line.kind === 'notice' && /当前任务正在停止/.test(line.text)))
})

test('shared remote command logs conversation-changed instead of silently dropping delivery', async t => {
  for (const [id, nextConversation] of [['cmd-conv-other', 'chat-b'], ['cmd-conv-null', null]]) {
    const hold = deferred()
    const f = fixture(t, { run: () => hold.promise })
    f.enqueue(id)
    const run = f.runner.runExecution(id)
    await new Promise(setImmediate)
    f.switchConversation(nextConversation)
    hold.resolve({ output: 'wrong chat', exitCode: 0, timedOut: false, interrupted: false, rejected: false, sessionLost: false, cwd: '/root' })
    await run
    await f.settled()

    assert.equal(f.sent.length, 0)
    assert.ok(f.diagnostics.some(d => d.event === 'delivery' && d.reason === 'conversation-changed'))
  }
})

test('shared remote command still refuses to execute when skipped during admission', async t => {
  const gate = deferred()
  const f = fixture(t, { acquire: () => gate.promise })
  f.enqueue('cmd-skipped')
  const run = f.runner.runExecution('cmd-skipped')
  await new Promise(setImmediate)
  f.records.get('cmd-skipped').status = 'skipped'
  gate.resolve()
  await run
  await f.settled()

  assert.equal(f.runs.length, 0)
  assert.equal(f.sent.length, 0)
  assert.deepEqual(f.released, ['cmd-skipped'])
})

test('endTask during send delay wakes immediately, records supersededBy end-task, and notifies the target terminal', async t => {
  const f = fixture(t)
  f.runner.setSendDelay(60)
  f.enqueue('cmd-end-during-delay')
  const run = f.runner.runExecution('cmd-end-during-delay')
  for (let i = 0; i < 20 && f.records.get('cmd-end-during-delay').status !== 'done'; i++) {
    await new Promise(setImmediate)
  }
  assert.equal(f.records.get('cmd-end-during-delay').status, 'done')

  const startedAt = Date.now()
  await f.runner.endTask('已被新的 @ 交接打断。')
  await run
  await f.settled()

  assert.ok(Date.now() - startedAt < 2000)
  assert.equal(f.sent.length, 0)
  assert.ok(f.diagnostics.some(d => d.event === 'delivery' && d.reason === 'superseded' && d.supersededBy === 'end-task'))
  assert.ok(f.remoteLines.some(line => line.kind === 'notice' && line.text === '结果未回传给模型：已被新的 @ 交接打断。'))
  assert.ok(f.remoteLines.some(line => line.kind === 'notice' && /已被新的 @ 交接打断。已结束任务的自动推进与回传/.test(line.text)))
})

test('terminal reset wakes delayed delivery and reports the reset on the target terminal', async t => {
  const f = fixture(t)
  f.runner.setSendDelay(60)
  f.enqueue('cmd-reset')
  const run = f.runner.runExecution('cmd-reset')
  for (let i = 0; i < 20 && f.records.get('cmd-reset').status !== 'done'; i++) {
    await new Promise(setImmediate)
  }
  assert.equal(f.records.get('cmd-reset').status, 'done')

  const startedAt = Date.now()
  f.runner.resetTerminal()
  await run
  await f.settled()
  assert.ok(Date.now() - startedAt < 2000)
  assert.equal(f.sent.length, 0)
  assert.ok(f.diagnostics.some(d => d.event === 'delivery' && d.reason === 'superseded' && d.supersededBy === 'terminal-reset'))
  assert.ok(f.remoteLines.some(line => line.kind === 'notice' && line.text.startsWith('结果未回传给模型：终端已重置')))
})

test('endTask during non-primary terminal send delay writes the cancellation notice to that terminal', async t => {
  const t2Lines = []
  const t2Shell = makeShell('C:\\repo', async () => ({
    output: 't2 output', exitCode: 0, timedOut: false, interrupted: false, rejected: false, sessionLost: false, cwd: 'C:\\repo'
  }))
  t2Shell.kind = 'windows'
  const f = fixture(t, {
    resolveTerminal: id => id === 't2' ? {
      id: 't2', role: '本地', label: 'PowerShell', transport: 'local', shellKind: 'windows',
      isPrimary: false, isLocal: true, isRemote: false, shell: t2Shell, connectionKey: 'local',
      ready: true, cwd: 'C:\\repo', canReadFiles: false, fileContext: () => ({}),
      sendDelaySeconds: 60, onLine: line => t2Lines.push(line), onOutput() {}
    } : null
  })
  f.enqueue('cmd-t2-delay')
  f.records.get('cmd-t2-delay').terminalId = 't2'
  const run = f.runner.runExecution('cmd-t2-delay')
  for (let i = 0; i < 20 && f.records.get('cmd-t2-delay').status !== 'done'; i++) {
    await new Promise(setImmediate)
  }
  await f.runner.endTask('已被新的 @ 交接打断。')
  await run
  await f.settled()

  assert.equal(f.sent.length, 0)
  assert.ok(t2Lines.some(line => line.kind === 'notice' && line.text === '结果未回传给模型：已被新的 @ 交接打断。'))
})

test('newer command and pause during send delay report clear terminal notices', async t => {
  const f = fixture(t)
  f.runner.setSendDelay(60)
  f.enqueue('cmd-first')
  const firstRun = f.runner.runExecution('cmd-first')
  for (let i = 0; i < 20 && f.records.get('cmd-first').status !== 'done'; i++) {
    await new Promise(setImmediate)
  }
  f.enqueue('cmd-second')
  const secondRun = f.runner.runExecution('cmd-second')
  await firstRun
  assert.ok(f.diagnostics.some(d => d.event === 'delivery' && d.reason === 'superseded' && d.supersededBy === 'newer-command'))
  assert.ok(f.remoteLines.some(line => line.kind === 'notice' && line.text === '结果未回传给模型：已被后续命令取代。'))
  await f.runner.endTask()
  await secondRun

  const pausedHold = deferred()
  const p2 = fixture(t, { run: () => pausedHold.promise })
  p2.enqueue('cmd-paused-2')
  const pausedRun = p2.runner.runExecution('cmd-paused-2')
  await new Promise(setImmediate)
  p2.runner.setPaused(true)
  pausedHold.resolve({ output: 'ok', exitCode: 0, timedOut: false, interrupted: false, rejected: false, sessionLost: false, cwd: '/root' })
  await pausedRun
  await p2.settled()
  assert.ok(p2.diagnostics.some(d => d.event === 'delivery' && d.reason === 'paused'))
  assert.ok(p2.remoteLines.some(line => line.kind === 'notice' && line.text === '已暂停，结果未回传给模型。'))
})
