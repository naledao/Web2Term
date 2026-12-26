import { progressVmModules } from './fixtures/progress-vm-modules.mjs'
// User-run only: node --test tests/task-tool-collaboration.test.mjs
// Actual coordinator, command runner, progression and runtime routes with synthetic IO.
// No Electron, real shells/files, network, desktop or helper processes.
import assert from 'node:assert/strict'
import * as crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Script } from 'node:vm'
import { test } from 'node:test'
import ts from 'typescript'
import { taskContextModule } from './fixtures/task-context-module.mjs'
import { terminalTranscriptModule } from './fixtures/terminal-transcript-module.mjs'

const compile = source => ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
function load(path, dependencies = {}, globals = {}) {
  const exports = {}
  new Script(compile(readFileSync(new URL(path, import.meta.url), 'utf8'))).runInNewContext({ exports, structuredClone, process, console, AbortController,
    setTimeout, clearTimeout, ...globals, require(name) { if (Object.hasOwn(progressVmModules, name)) return progressVmModules[name]; if (name === '../shared/computer-diagnostics') return load('../src/shared/computer-diagnostics.ts'); if (name === '../shared/computer-actions') return load('../src/shared/computer-actions.ts')
      assert.ok(Object.hasOwn(dependencies, name), name); return dependencies[name] } })
  return exports
}
function methods(path, className, names, globals = {}) {
  const source = ts.createSourceFile(path, readFileSync(new URL(path, import.meta.url), 'utf8'), ts.ScriptTarget.ES2022, true)
  const declaration = source.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === className)
  const body = names.map(name => { const node = declaration.members.find(item => item.name?.getText(source) === name); assert.ok(node, name); return node.getText(source) }).join('\n')
  return new Script(compile(`class Subject { ${body} }\nSubject`)).runInNewContext({ structuredClone, AbortController, process, queueMicrotask, URL, ...globals })
}
const shared = load('../src/shared/autonomous-task.ts')
const files = load('../src/shared/file-requests.ts')
const background = load('../src/shared/background-tasks.ts', { './autonomous-task': taskContextModule })
const { TaskCoordinator } = load('../src/main/task-coordinator.ts', { 'node:crypto': crypto })
const { TaskProgression } = load('../src/main/task-progression.ts', { 'node:crypto': crypto })
const { DesktopCoordinator } = load('../src/main/desktop-coordinator.ts')
const { supportsComputerUsePlatform } = load('../src/shared/computer-use.ts', {
  './computer-progress': progressVmModules['../shared/computer-progress'],
  './computer-use-protocol': load('../src/shared/computer-use-protocol.ts')
})
const Runtime = methods('../src/main/session-runtime.ts', 'SessionRuntime', ['anyTerminalSupportsFiles', 'taskToolMachine', 'taskToolCurrent', 'routeTaskCommand', 'flushTaskTools', 'advanceComputerUse', 'noteAutonomousReply', 'keepDesktopLease', 'canRunConversationInBackground', 'completeComputerTaskFromModel'],
  { ...progressVmModules['../shared/task-presentation'], supportsComputerUsePlatform })
const Embed = methods('../src/main/embed.ts', 'ChatGptEmbed', ['conversationIdAtPath', 'taskActionSource'])
const plain = value => JSON.parse(JSON.stringify(value))
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
function manualClock() {
  const timers = new Map()
  return {
    setTimeout(callback, ms) { const handle = { unref() {} }; timers.set(handle, { callback, ms }); return handle },
    clearTimeout(handle) { timers.delete(handle) },
    fire(ms) {
      const ready = [...timers].filter(([, timer]) => timer.ms === ms)
      assert.ok(ready.length, `No timer for ${ms}`)
      for (const [handle, timer] of ready) { timers.delete(handle); timer.callback() }
    }
  }
}
async function until(check) {
  for (let n = 0; n < 40 && !check(); n++) await new Promise(resolve => setImmediate(resolve))
  assert.ok(check(), 'Synthetic operation did not reach the expected state')
}
const path = '/a/chat/s/chat-a'

function fixture(t, options = {}) {
  let runtime, runner, serial = 0, remote = null, activeConversation = 'chat-a', enabled = true
  const toolPreferences = { fileReadingEnabled: true, backgroundTasksEnabled: true, ...options.tools }
  const tasks = new Map(), records = new Map(), history = [], shells = [], runs = [], sends = [], uploads = [], prepared = [], cleaned = [], desktop = [], computerSends = [], fileSources = [], diagnostics = [], terminalLines = []
  const store = {
    autonomousTaskGeneration: () => Math.max(0, ...[...tasks.values()].map(task => task.generation)),
    latestAutonomousTask: (_s, _p, conversation) => [...tasks.values()].filter(task => task.conversationId === conversation).at(-1) ?? null,
    autonomousTaskBySubmission: (_s, _p, submission) => [...tasks.values()].find(task => task.inputs.some(input => input.id === submission)) ?? null,
    saveAutonomousTasks(values) { for (const value of values) { assert.ok(shared.parseAutonomousTask(JSON.stringify(value))); tasks.set(value.id, structuredClone(value)); history.push(structuredClone(value)) } },
    getExecution: id => records.get(id) ? structuredClone(records.get(id)) : null,
    createExecution(record) {
      if (records.has(record.messageId)) return false
      records.set(record.messageId, { ...structuredClone(record), kind: record.fileRequest ? 'read_files' : 'command', fileRequest: record.fileRequest ?? null,
        deliveryStatus: record.fileRequest ? 'pending' : null, output: '', exitCode: null, startedAt: null, finishedAt: null }); return true
    },
    saveRecentCommandJson() {},
    listExecutions: conversation => [...records.values()].filter(row => row.conversationId === conversation).map(row => structuredClone(row)),
    setExecutionStatus: (id, status) => { records.get(id).status = status },
    finishExecution: (id, result) => Object.assign(records.get(id), result),
    setFileDeliveryStatus: (id, status) => { records.get(id).deliveryStatus = status },
    appendConversationMessage() {}, interruptRunningCommands() {}
  }
  const coordinator = new TaskCoordinator('session-a', store, () => {
    runtime?.taskProgression.reconcile(); runner?.reconcileTaskTools()
    queueMicrotask(() => runtime?.flushTaskTools())
  })
  const capability = () => ({ scopeSupported: !remote, computerUseEnabled: true, enabled: !remote, available: !remote, context: { sessionId: 'session-a', platformId: 'deepseek', connection: remote ? 'ssh' : 'local' } })
  class Shell {
    constructor(config) { this.kind = 'windows'; this.alive = true; this.running = false; this.cwd = config.initialCwd; this.label = 'Synthetic shell'; shells.push(this) }
    async run(command) {
      this.running = true; runs.push(command)
      const result = options.run ? await options.run(command) : { output: 'created C:\\work\\report.xlsx', cwd: 'C:\\work\\processed', exitCode: 0 }
      this.running = false; this.cwd = result.cwd ?? this.cwd
      return { timedOut: false, sessionLost: false, interrupted: false, ...result, cwd: this.cwd }
    }
    async interrupt() { this.running = false; return true }
    async whenQuiescent() { await options.quiescent?.() }
    dispose() {}
  }
  const { CommandRunner } = load('../src/main/commands.ts', { 'node:crypto': crypto, './shell': { ConversationShell: Shell, IDLE_TIMEOUT_MS: 300000, MAX_RUNTIME_MS: 1800000 },
    '../shared/file-requests': files, '../shared/background-tasks': background, './terminal-transcript-buffer': terminalTranscriptModule }, options.clock)
  runner = new CommandRunner({ store, currentConversationId: () => activeConversation, terminalModeEnabled: () => enabled, remoteShell: () => remote,
    toolEnabled: tool => tool === 'files' ? toolPreferences.fileReadingEnabled : toolPreferences.backgroundTasksEnabled,
    acquireLocalCommand: options.acquireLocalCommand,
    onAdmissionChanged: options.onAdmissionChanged,
    onCommandDiagnostic: details => diagnostics.push(details),
    startBackgroundTask: options.startBackgroundTask,
    taskTools: { current: context => runtime.taskToolCurrent(context), event: (context, event) => coordinator.noteToolStep(context, event),
      files: (context, sources) => fileSources.push({ context, sources }),
      },
    onIdle: () => { runtime.flushTaskTools(); void runtime.taskProgression.wake() },
    sendRawToPage: async (text, context) => { sends.push({ text, context }); return options.send ? options.send(text, context) : 'ok' },
    filePlatform: () => ({ id: 'deepseek', label: 'DeepSeek' }), fileContext: () => ({ scope: remote ? 'ssh' : 'local', hostId: remote ? 'remote-a' : '', cwd: runner.getLocalWorkingDirectory() }),
    async prepareFiles(request, signal) {
      prepared.push({ request, signal }); if (options.prepare) await options.prepare(request, signal)
      return { text: options.noFiles ? 'File missing' : 'Read report.xlsx', summary: 'File result', attachments: options.noFiles ? [] : [{ path: 'synthetic.xlsx' }], images: [], sources: options.sources, failed: !!options.noFiles,
        cleanup: async () => { cleaned.push(request) } }
    },
    async sendFilesToPage(result, token, current, signal, _messageId, onFailureReason) { uploads.push({ result, token, current, signal }); return options.upload ? options.upload(result, current, signal, onFailureReason) : 'ok' },
    onExecutionChanged() {}, onTerminalChanged(state) { if (state?.lines) terminalLines.push(...state.lines.map(line => line.text)) }, onRemoteLine() {}, onRemoteOutput() {}, onTaskCompleted() {}
  }, 'C:\\work')
  runner.restoreMode(options.mode ?? 'auto')
  const platform = { id: 'deepseek', conversationIdFromPath: value => value === path ? 'chat-a' : null }
  const embed = { conversationIdAtPath: platform.conversationIdFromPath,
    getState: () => ({ conversationId: activeConversation }), getInterceptorStatus: () => ({ enabled }) }
  runtime = Object.assign(new Runtime(), { id: 'session-a', active: true, disposed: false, activePlatformId: 'deepseek', options: { store, localMachineId: 'machine-a' },
    environment: { workingDirectory: 'C:\\work' }, lastPersistedLocalCwd: 'C:\\work', runner, taskCoordinator: coordinator, pendingTaskCommand: null, pendingTaskComputer: null, pendingTaskReply: null,
    deferredCommands: new Map(), backgroundTaskResults: { isSending: false, cancel() {} }, backgroundTasks: { cancelNotifications() {} },
    embed, activePlatform: platform, traceCommand: (_platform, details) => diagnostics.push(details),
    embeds: new Map([['deepseek', { platform, embed, conversationId: 'chat-a' }]]), getComputerUseCapability: capability,
    toolPreferences: () => toolPreferences })
  const progression = new TaskProgression({ coordinator, isCurrent: () => runtime.active && !runtime.disposed, canRun: () => runner.canSendAutomaticResult(),
    machine: () => runtime.taskToolMachine('deepseek'),
    invoke: async (call, lease, signal, step) => { desktop.push({ call, lease, signal, step }); return { type: 'computer_result', version: 1, action: call.action, ok: true, execution: 'executed', code: 'ok', message: 'Observed synthetic report' } },
    send: async text => { computerSends.push(text); return options.computerSend ? options.computerSend(text) : 'ok' },
    onError: () => assert.fail('unexpected persistence error'), schedule: () => () => {} })
  runtime.taskProgression = progression
  const submit = () => coordinator.submit({ platformId: 'deepseek', conversationId: 'chat-a', submission: { id: `user:goal:${++serial}`, kind: 'goal' }, text: '生成报表并打开核对。',
    attachments: [], capability: capability(), machine: { id: 'machine-a', label: '本机', platform: process.platform, arch: process.arch, connection: 'local', workingDirectory: 'C:\\work' } })
  submit()
  const command = (messageId = 'cmd-a', patch = {}) => {
    const result = { messageId, command: 'Write-Output report', description: 'Prepare report', timeoutSeconds: 30, live: true,
      taskSource: { sourceSubmissionId: coordinator.current('deepseek').sourceSubmissionId, taskPromptGeneration: 7, pagePath: path }, ...patch }
    if (result.type === 'read_files') { delete result.command; delete result.timeoutSeconds }
    return result
  }
  const computer = (messageId = 'computer:a') => { const task = coordinator.current('deepseek'); return { sessionId: task.sessionId, platformId: task.platformId,
    conversationId: task.conversationId, taskId: task.id, generation: task.generation, sourceMessageId: messageId,
    stepToken: coordinator.computerStepToken('deepseek'), call: { action: 'observe', parameters: { target: 'window', window_id: 'synthetic-window' } } } }
  t.after(() => { progression.dispose(); runner.disposeAll() })
  return { runtime, runner, coordinator, store, records, tasks, history, shells, runs, sends, uploads, prepared, cleaned, desktop, computerSends, fileSources, diagnostics, terminalLines, command, computer, submit,
    route: action => runtime.routeTaskCommand(action), progress: () => coordinator.current('deepseek').progress,
    setTools(patch) { Object.assign(toolPreferences, patch); runner.reconcileTaskTools() },
    remote: () => { remote = { running: false, alive: true, kind: 'posix', cwd: '/remote', run: async () => ({ output: 'Synthetic remote result', exitCode: 0, cwd: '/remote' }) } }, switchConversation: () => { activeConversation = 'chat-b' }, disable: () => { enabled = false },
    async settled() { for (let n = 0; n < 30; n++) { await new Promise(resolve => setImmediate(resolve)); if (!runner.hasInFlightWork()) break } }
  }
}

test('a local command already running keeps its result and subsequent steps when its workspace becomes hidden', async t => {
  const held = deferred(), f = fixture(t, { run: () => held.promise })
  f.route(f.command('running-local'))
  await new Promise(resolve => setImmediate(resolve))
  f.runtime.active = false
  assert.equal(f.runtime.canRunConversationInBackground(), true)
  held.resolve({ output: 'background terminal result', exitCode: 0 })
  await f.settled()
  assert.equal(f.records.get('running-local').status, 'done')
  assert.equal(f.sends.length, 1)
  assert.equal(f.sends[0].context.conversationId, 'chat-a')
  f.route(f.command('next-local'))
  await f.settled()
  assert.equal(f.runs.length, 2)
  assert.equal(f.sends.length, 2)
})

test('hidden local file results and the live completion marker stay on the original task', async t => {
  const f = fixture(t)
  f.runtime.active = false
  f.route(f.command('hidden-files', { type: 'read_files', files: [{ path: 'report.xlsx' }] }))
  await f.settled()
  assert.equal(f.uploads.length, 1)
  const task = f.coordinator.current('deepseek')
  assert.equal(f.runtime.completeComputerTaskFromModel('deepseek', 'done-hidden', {
    sourceSubmissionId: task.sourceSubmissionId, taskPromptGeneration: 7, pagePath: path
  }), true)
  assert.equal(f.runtime.taskEnded, true)
  assert.equal(f.store.latestAutonomousTask('session-a', 'deepseek', 'chat-a').status, 'completed')
})

test('a computer request arriving in a hidden terminal task waits for selection and never executes in the background', async t => {
  const acknowledgement = deferred(), f = fixture(t, { send: () => acknowledgement.promise })
  f.route(f.command('before-desktop'))
  await new Promise(resolve => setImmediate(resolve))
  f.runtime.active = false
  const request = f.computer()
  assert.equal(f.runtime.advanceComputerUse(request), 'deferred')
  assert.equal(f.runtime.advanceComputerUse(request), 'duplicate')
  assert.equal(f.runtime.canRunConversationInBackground(), true, 'the terminal result in flight keeps its owner until acknowledged')
  acknowledgement.resolve('ok')
  await f.settled()
  assert.equal(f.records.get('before-desktop').status, 'done')
  assert.equal(f.desktop.length, 0)
  assert.equal(f.coordinator.current('deepseek').status, 'recorded')
  assert.equal(f.runtime.advanceComputerUse({ ...request, taskId: 'another-task' }), 'inactive')
  f.runtime.active = true
  f.runtime.flushTaskTools()
  await f.runtime.taskProgression.wake()
  assert.equal(f.desktop.length, 1)
  assert.equal(f.runtime.pendingTaskComputer, null)
})

test('conversation switches reject disabled task tools before reserving a step, while ordinary commands still work', async t => {
  const f = fixture(t, { tools: { fileReadingEnabled: false, backgroundTasksEnabled: false } })
  assert.equal(f.route(f.command('files-off', { type: 'read_files', files: [{ path: 'report.xlsx' }] })), true)
  assert.equal(f.route(f.command('background-off', { background: true })), true)
  assert.equal(f.progress().stepCount, 0)
  assert.equal(f.records.size, 0); assert.equal(f.prepared.length, 0); assert.equal(f.runs.length, 0)
  assert.equal(f.route(f.command('ordinary-command')), true)
  await f.settled()
  assert.equal(f.runs.length, 1)
})

test('legacy file and background requests also obey the conversation switches', async t => {
  const f = fixture(t, { tools: { fileReadingEnabled: false, backgroundTasksEnabled: false } })
  f.runner.handleDetected(f.command('legacy-files-off', { type: 'read_files', files: [{ path: 'report.xlsx' }], taskSource: undefined }))
  f.runner.handleDetected(f.command('legacy-background-off', { background: true, taskSource: undefined }))
  await f.settled()
  assert.equal(f.records.size, 0); assert.equal(f.prepared.length, 0); assert.equal(f.uploads.length, 0); assert.equal(f.runs.length, 0)
})

test('a file request queued before disabling its tool cannot execute through the manual run button', async t => {
  const f = fixture(t, { mode: 'manual' })
  f.route(f.command('queued-files', { type: 'read_files', files: [{ path: 'report.xlsx' }] }))
  assert.equal(f.records.get('queued-files').status, 'pending')
  f.setTools({ fileReadingEnabled: false })
  await f.runner.runExecution('queued-files')
  assert.equal(f.prepared.length, 0); assert.equal(f.uploads.length, 0)
  assert.equal(f.records.get('queued-files').status, 'skipped')
})

test('disabling files during preparation aborts its work and prevents attachment delivery', async t => {
  const gate = deferred(), f = fixture(t, { prepare: () => gate.promise })
  f.route(f.command('preparing-files', { type: 'read_files', files: [{ path: 'report.xlsx' }] }))
  for (let n = 0; n < 10 && !f.prepared.length; n++) await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.prepared.length, 1)
  f.setTools({ fileReadingEnabled: false })
  assert.equal(f.prepared[0].signal.aborted, true)
  gate.resolve(); await f.settled()
  assert.equal(f.uploads.length, 0)
})

function admissionFixture(t, options = {}) {
  const desktop = new DesktopCoordinator()
  let keep = true, admissions = 0
  const foreign = { sessionId: 'foreign-session', platformId: 'deepseek', conversationId: 'foreign-chat', taskId: 'foreign-goal', generation: 1, machineId: 'machine-a' }
  const holder = desktop.acquire({ owner: foreign, kind: 'desktop', signal: new AbortController().signal,
    current: () => true, eligible: () => true, keep: () => keep })
  const f = fixture(t, { ...options,
    acquireLocalCommand(record, signal, conditions) {
      admissions++
      const context = record.taskContext ?? { sessionId: 'session-a', platformId: 'deepseek', conversationId: record.conversationId, taskId: 'legacy-command', generation: 1 }
      return desktop.acquire({ owner: { ...context, machineId: record.taskContext?.machine.id ?? 'machine-a' }, kind: 'command', signal,
        current: conditions.current, eligible: conditions.eligible, keep: () => false, waiting: conditions.waiting })
    }, onAdmissionChanged: () => desktop.reconcile() })
  t.after(() => desktop.dispose())
  return { ...f, desktopCoordinator: desktop, admissions: () => admissions,
    async free() { (await holder).release(); keep = false; desktop.reconcile() } }
}

test('local model command queues before shell creation and resumes once without duplicate manual execution', async t => {
  const f = admissionFixture(t); f.route(f.command()); await f.settled()
  assert.equal(f.shells.length, 0); assert.equal(f.runs.length, 0)
  assert.equal(f.progress().phase, 'waiting-tool'); assert.equal(f.progress().currentStep.execution, 'not_executed')
  assert.match(f.progress().detail, /全局桌面/)
  await f.runner.runExecution('cmd-a'); assert.equal(f.admissions(), 1)
  await f.free(); await f.settled()
  assert.equal(f.runs.length, 1); assert.equal(f.sends.length, 1); assert.equal(f.admissions(), 1)
  assert.equal(f.desktopCoordinator.getState().executing, 0)
})

test('legacy local model commands also queue; read-only files and remote commands use existing execution paths', async t => {
  const local = admissionFixture(t); local.route(local.command('legacy', { taskSource: undefined }))
  await local.settled(); assert.equal(local.shells.length, 0); assert.equal(local.admissions(), 1)
  await local.free(); await local.settled(); assert.equal(local.runs.length, 1)
  const files = admissionFixture(t)
  files.route(files.command('files', { type: 'read_files', files: [{ path: 'report.xlsx' }], command: undefined }))
  await files.settled(); assert.equal(files.prepared.length, 1); assert.equal(files.admissions(), 0)
  const remote = admissionFixture(t); remote.remote()
  remote.route(remote.command('remote', { taskSource: undefined })); await remote.settled()
  assert.equal(remote.admissions(), 0); assert.equal(remote.shells.length, 0)
})

test('runtime yields its sticky lease on ordinary reply, questions, pause and inactive scope without claiming completion', async t => {
  const f = fixture(t)
  f.runtime.advanceComputerUse(f.computer()); await f.runtime.taskProgression.wake()
  const task = f.coordinator.current('deepseek'), lease = { ...task, taskId: task.id }
  assert.equal(f.runtime.keepDesktopLease(lease), true)
  f.runner.setPaused(true); assert.equal(f.runtime.keepDesktopLease(lease), false)
  f.runner.setPaused(false); assert.equal(f.runtime.keepDesktopLease(lease), true)
  f.runtime.active = false; assert.equal(f.runtime.keepDesktopLease(lease), false); f.runtime.active = true
  f.coordinator.noteReply('deepseek', 'reply', 'response')
  assert.equal(f.runtime.keepDesktopLease(lease), false); assert.equal(f.coordinator.current('deepseek').status, 'recorded')
  f.coordinator.noteReply('deepseek', 'question', 'question')
  assert.equal(f.runtime.keepDesktopLease(lease), false)
})

test('switching a queued auto command to manual requires the existing explicit Run action', async t => {
  const f = admissionFixture(t); f.route(f.command()); await f.settled()
  f.runner.setMode('manual'); await f.free(); await f.settled()
  assert.equal(f.runs.length, 0); assert.equal(f.shells.length, 0)
  await f.runner.runExecution('cmd-a'); await f.settled()
  assert.equal(f.runs.length, 1); assert.equal(f.admissions(), 1)
})

test('pausing queued commands prevents execution until resume; skipping cancels without creating a shell', async t => {
  const f = admissionFixture(t); f.route(f.command()); await f.settled()
  f.runner.setPaused(true); await f.free(); await f.settled(); assert.equal(f.runs.length, 0)
  f.runner.setPaused(false); await f.settled(); assert.equal(f.runs.length, 1)
  const g = admissionFixture(t); g.route(g.command()); await g.settled()
  g.runner.skipExecution('cmd-a'); await g.free(); await g.settled()
  assert.equal(g.shells.length, 0); assert.equal(g.records.get('cmd-a').status, 'skipped')
})

test('ending or superseding a task cancels its queued local command before any shell preparation', async t => {
  for (const end of [f => f.runner.endTask(), f => { f.submit(); f.desktopCoordinator.reconcile() }, f => f.runner.resetTerminal()]) {
    const f = admissionFixture(t); f.route(f.command()); await f.settled()
    end(f); await f.free(); await f.settled()
    assert.equal(f.shells.length, 0); assert.equal(f.runs.length, 0)
    assert.equal(f.records.get('cmd-a').status, 'skipped')
  }
})

test('local command permit remains held when the result returned before process retirement', async t => {
  const drain = deferred(), f = admissionFixture(t, { quiescent: () => drain.promise })
  f.route(f.command()); await f.free(); await f.settled()
  assert.equal(f.runs.length, 1); assert.equal(f.sends.length, 1)
  assert.equal(f.desktopCoordinator.getState().executing, 1)
  f.runner.disposeAll(); assert.equal(f.desktopCoordinator.getState().executing, 1)
  drain.resolve(); await f.settled(); assert.equal(f.desktopCoordinator.getState().executing, 0)
})

test('command, file upload and desktop observation share one task, distinct steps and actual machine context', async t => {
  const f = fixture(t), task = f.coordinator.current('deepseek')
  f.route(f.command()); await f.settled()
  const record = f.records.get('cmd-a'); assert.ok(shared.parseTaskToolContext(record.taskContext))
  assert.equal(record.taskContext.taskId, task.id); assert.equal(f.progress().phase, 'waiting-model'); assert.equal(f.runs.length, 1)
  assert.equal(f.sends[0].context.stepId, record.taskContext.stepId); assert.doesNotMatch(f.sends[0].text, /任务工具上下文|task_context/)
  f.route(f.command('files-a', { type: 'read_files', files: [{ path: 'report.xlsx' }], command: undefined })); await f.settled()
  assert.equal(f.prepared.length, 1); assert.equal(f.uploads.length, 1); assert.doesNotMatch(f.uploads[0].result.text, /任务工具上下文|task_context/)
  assert.equal(f.uploads[0].current(), true); assert.equal(f.progress().phase, 'waiting-model')
  assert.equal(f.runtime.advanceComputerUse(f.computer()), 'accepted'); await f.runtime.taskProgression.wake()
  const result = JSON.parse(f.computerSends[0])
  assert.equal(result.task_context.task_id, task.id); assert.equal(result.task_context.machine.id, 'machine-a')
  assert.equal(result.task_context.machine.working_directory, 'C:\\work\\processed'); assert.equal(result.task_context.tool, 'computer')
  assert.equal(new Set([record.taskContext.stepId, f.records.get('files-a').taskContext.stepId, result.step_id]).size, 3)
  assert.equal(f.progress().stepCount, 3); assert.equal(f.desktop.length, 1); assert.equal(f.tasks.size, 1)
  f.route(f.command()); await f.settled(); assert.equal(f.runs.length, 1)
})

test('manual mode preserves confirmation and a stale queued task never executes on a replacement machine', async t => {
  const f = fixture(t, { mode: 'manual' }); f.route(f.command()); await f.settled()
  assert.equal(f.runs.length, 0); assert.equal(f.progress().phase, 'waiting-tool')
  await f.runner.runExecution('cmd-a'); assert.equal(f.runs.length, 1); assert.equal(f.progress().phase, 'waiting-model')
  const g = fixture(t, { mode: 'manual' }); g.route(g.command()); g.remote(); await g.runner.runExecution('cmd-a')
  assert.equal(g.runs.length, 0); assert.equal(g.records.get('cmd-a').status, 'skipped')
})

test('stale goals and routes do not downgrade tagged requests into ordinary terminal commands', async t => {
  const f = fixture(t), old = f.command(); f.submit(); f.route(old)
  f.route(f.command('wrong-path', { taskSource: { ...f.command().taskSource, pagePath: '/a/chat/s/another' } }))
  await f.settled(); assert.equal(f.records.size, 0); assert.equal(f.runs.length, 0); assert.equal(f.progress().stepCount, 0)
  f.route(f.command('legacy', { live: false, taskSource: undefined })); await f.settled()
  assert.equal(f.records.get('legacy').taskContext, undefined); assert.equal(f.progress().stepCount, 0)
})

test('late shell completion preserves execution history without sending into a new task', async t => {
  const gate = deferred(), f = fixture(t, { run: () => gate.promise })
  f.route(f.command()); await new Promise(resolve => setImmediate(resolve)); assert.equal(f.runs.length, 1)
  f.submit(); gate.resolve({ output: 'actual old result', cwd: 'C:\\work', exitCode: 0 }); await f.settled()
  assert.equal(f.records.get('cmd-a').output, 'actual old result'); assert.equal(f.records.get('cmd-a').status, 'done')
  assert.equal(f.sends.length, 0); assert.equal(f.progress().stepCount, 0)
})

test('late file preparation is cancelled before upload and its staging result is cleaned', async t => {
  const gate = deferred(), f = fixture(t, { prepare: () => gate.promise })
  f.route(f.command('files-a', { type: 'read_files', files: [{ path: 'report.xlsx' }], command: undefined }))
  await new Promise(resolve => setImmediate(resolve)); assert.equal(f.prepared.length, 1)
  f.submit(); gate.resolve(); await f.settled()
  assert.equal(f.prepared[0].signal.aborted, true); assert.equal(f.uploads.length, 0); assert.equal(f.cleaned.length, 1)
  assert.equal(f.records.get('files-a').deliveryStatus, 'cancelled'); assert.equal(f.progress().stepCount, 0)
})

test('a fast command waits for the preceding computer result acknowledgement', async t => {
  const gate = deferred(), f = fixture(t, { computerSend: () => gate.promise })
  assert.equal(f.runtime.advanceComputerUse(f.computer()), 'accepted'); await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.progress().currentStep.delivery, 'sending'); f.route(f.command())
  assert.equal(f.runs.length, 0); assert.ok(f.runtime.pendingTaskCommand)
  gate.resolve('ok'); await f.runtime.taskProgression.wake(); await f.settled()
  assert.equal(f.runs.length, 1); assert.equal(f.progress().stepCount, 2)
})

test('a fast computer request waits for legacy result acknowledgement and is never dispatched after uncertainty', async t => {
  for (const outcome of ['ok', 'unknown']) {
    const gate = deferred(), f = fixture(t, { send: () => gate.promise })
    f.route(f.command()); await new Promise(resolve => setImmediate(resolve))
    assert.equal(f.progress().currentStep.delivery, 'sending')
    assert.equal(f.runtime.advanceComputerUse(f.computer()), 'deferred'); assert.equal(f.desktop.length, 0)
    gate.resolve(outcome); await f.settled(); await f.runtime.taskProgression.wake()
    assert.equal(f.desktop.length, outcome === 'ok' ? 1 : 0)
    if (outcome === 'unknown') { assert.equal(f.progress().phase, 'blocked'); assert.equal(f.records.get('cmd-a').status, 'done'); assert.equal(f.runs.length, 1) }
  }
})

test('fast final replies and clarification questions retain their task state after a legacy send', async t => {
  for (const kind of ['response', 'question']) {
    const gate = deferred(), f = fixture(t, { send: () => gate.promise })
    f.route(f.command()); await new Promise(resolve => setImmediate(resolve))
    f.runtime.noteAutonomousReply('deepseek', 'final-reply', kind); gate.resolve('ok'); await f.settled()
    assert.equal(f.progress().phase, kind === 'question' ? 'waiting-user' : 'responded')
  }
})

test('retrying a busy file delivery reuses prepared bytes and step identity, while unknown is not retried', async t => {
  for (const first of ['busy', 'unknown']) {
    let sends = 0
    const f = fixture(t, { upload: () => ++sends === 1 ? first : 'ok' })
    f.route(f.command('files-a', { type: 'read_files', files: [{ path: 'report.xlsx' }], command: undefined })); await f.settled()
    const step = f.progress().currentStep.id; await f.runner.retryTaskResults(); await f.settled()
    assert.equal(f.prepared.length, 1); assert.equal(f.progress().currentStep.id, step)
    assert.equal(f.uploads.length, first === 'busy' ? 2 : 1)
    assert.equal(f.progress().phase, first === 'busy' ? 'waiting-model' : 'blocked')
  }
})

test('a missing file reports its real read error without attachments and never claims output verification', async t => {
  const f = fixture(t, { noFiles: true })
  f.route(f.command('files-a', { type: 'read_files', files: [{ path: 'missing.xlsx' }], command: undefined })); await f.settled()
  assert.equal(f.uploads.length, 0); assert.equal(f.sends.length, 1); assert.match(f.sends[0].text, /File missing/)
  assert.equal(f.records.get('files-a').status, 'failed'); assert.equal(f.progress().phase, 'waiting-model')
})

test('busy bound text delivery retries the saved result and does not run the command twice', async t => {
  let attempts = 0
  const f = fixture(t, { send: () => ++attempts === 1 ? 'busy' : 'ok' })
  f.route(f.command()); await f.settled()
  assert.equal(f.progress().phase, 'waiting-delivery'); assert.equal(f.records.get('cmd-a').status, 'done')
  const step = f.progress().currentStep.id
  await f.runner.retryTaskResults(); await f.settled()
  assert.equal(f.runs.length, 1); assert.equal(f.sends.length, 2); assert.equal(f.sends[0].text, f.sends[1].text)
  assert.equal(f.progress().currentStep.id, step); assert.equal(f.progress().phase, 'waiting-model')
  await f.runner.retryTaskResults(); assert.equal(f.sends.length, 2)
})

test('a pending result queues the next command and releases it only after the original result is delivered', async t => {
  let deliveries = 0
  const f = fixture(t, { send: () => ++deliveries === 1 ? 'busy' : 'ok' })
  f.route(f.command('result-pending')); await f.settled()
  f.route(f.command('after-pending', { command: 'Write-Output next' }))
  assert.equal(f.records.has('after-pending'), false)
  assert.equal(f.runtime.pendingTaskCommand.command.messageId, 'after-pending')
  assert.ok(f.diagnostics.some(row => row.event === 'deferred' && row.reason === 'waiting-task-result'
    && row.taskPhase === 'waiting-delivery' && row.taskDelivery === 'pending'))
  await f.runner.retryTaskResults(); await f.settled()
  assert.equal(f.runs.length, 2)
  assert.equal(f.sends.length, 3) // A definitely unsent attempt, its retry, then the next result.
  assert.equal(f.sends[0].text, f.sends[1].text)
  assert.equal(f.progress().phase, 'waiting-model')
  assert.equal(f.progress().currentStep.sourceMessageId, 'after-pending')
  assert.ok(f.diagnostics.some(row => row.event === 'deferred-flush' && row.messageId === 'after-pending'))
})

test('a command superseded before shell execution releases its task step as not executed', async t => {
  const f = fixture(t)
  f.route(f.command('preparing-original'))
  f.route(f.command('newer-legacy', { command: 'Write-Output replacement', taskSource: undefined }))
  await f.settled()
  assert.equal(f.records.get('preparing-original').status, 'skipped')
  assert.equal(f.progress().currentStep.execution, 'not_executed')
  assert.equal(f.progress().currentStep.delivery, 'cancelled')
  assert.equal(f.progress().phase, 'responded')
  assert.deepEqual(f.runs, ['Write-Output replacement'])
})

test('a superseded delayed result keeps its successful execution and task ownership until delivery', async t => {
  const clock = manualClock(), f = fixture(t, { clock })
  f.runner.setSendDelay(1)
  f.route(f.command('original-render'))
  await until(() => f.records.get('original-render')?.status === 'done')
  // Reproduce a late report from an older page bridge without task provenance.
  f.route(f.command('late-render', { taskSource: undefined, description: '说明补全后的重复回复' }))
  await until(() => f.records.get('late-render')?.status === 'done')
  clock.fire(1000); await f.settled()
  assert.equal(f.records.get('original-render').status, 'done')
  assert.equal(f.records.get('original-render').exitCode, 0)
  assert.equal(f.progress().phase, 'waiting-delivery')
  assert.equal(f.sends.filter(row => row.context?.sourceMessageId === 'original-render').length, 0)
  f.route(f.command('after-superseded', { command: 'Write-Output next' }))
  assert.equal(f.records.has('after-superseded'), false)
  await f.runner.retryTaskResults()
  await until(() => f.records.get('after-superseded')?.status === 'done')
  clock.fire(1000); await f.settled()
  assert.equal(f.runs.length, 3)
  assert.equal(f.sends.filter(row => row.context?.sourceMessageId === 'original-render').length, 1)
  assert.equal(f.records.get('original-render').status, 'done')
  assert.equal(f.progress().phase, 'waiting-model')
  assert.equal(f.progress().currentStep.sourceMessageId, 'after-superseded')
})

test('pausing during the result delay retains the original receipt and resumes delivery without rerunning', async t => {
  const clock = manualClock(), f = fixture(t, { clock })
  f.runner.setSendDelay(1); f.route(f.command('pause-during-delay'))
  await until(() => f.records.get('pause-during-delay')?.status === 'done')
  f.runner.setPaused(true); clock.fire(1000); await f.settled()
  assert.equal(f.sends.length, 0)
  assert.equal(f.progress().phase, 'waiting-delivery')
  f.runner.setPaused(false)
  await f.runner.retryTaskResults(); await f.settled()
  assert.equal(f.runs.length, 1)
  assert.equal(f.sends.length, 1)
  assert.equal(f.records.get('pause-during-delay').status, 'done')
  assert.equal(f.progress().phase, 'waiting-model')
})

test('an unconfirmed delivery logs why the next command was rejected and never silently runs it', async t => {
  const f = fixture(t, { send: () => 'unknown' })
  f.route(f.command('uncertain-result')); await f.settled()
  f.route(f.command('blocked-next'))
  assert.equal(f.records.has('blocked-next'), false)
  assert.equal(f.progress().phase, 'blocked')
  assert.ok(f.diagnostics.some(row => row.event === 'skipped' && row.reason === 'task-step-unavailable'
    && row.messageId === 'blocked-next' && row.taskPhase === 'blocked' && row.taskDelivery === 'uncertain'))
})

test('a goal replacement discards a deferred command and its saved predecessor result', async t => {
  const f = fixture(t, { send: () => 'busy' })
  f.route(f.command('old-result')); await f.settled()
  f.route(f.command('old-deferred-next')); f.submit()
  await f.runner.retryTaskResults(); await f.settled()
  assert.equal(f.runs.length, 1)
  assert.equal(f.sends.length, 1)
  assert.equal(f.records.has('old-deferred-next'), false)
  assert.equal(f.runtime.pendingTaskCommand, null)
})

test('queued saved results are discarded on goal replacement and corrupt task provenance cannot execute', async t => {
  const f = fixture(t, { send: () => 'busy' })
  f.route(f.command()); await f.settled(); f.submit(); await f.runner.retryTaskResults()
  assert.equal(f.sends.length, 1); assert.equal(f.records.get('cmd-a').status, 'done')
  const g = fixture(t, { mode: 'manual' }); g.route(g.command()); g.records.get('cmd-a').taskContext = null
  await g.runner.runExecution('cmd-a'); assert.equal(g.runs.length, 0)
})

test('resetting the terminal discards its saved delivery without rerunning or resending', async t => {
  const f = fixture(t, { send: () => 'busy' })
  f.route(f.command()); await f.settled(); f.runner.resetTerminal(); await f.runner.retryTaskResults()
  assert.equal(f.runs.length, 1); assert.equal(f.sends.length, 1); assert.equal(f.progress().phase, 'blocked')
})

test('main bridge validates task provenance separately from the original command JSON', () => {
  const embed = Object.assign(new Embed(), { computerUseRecognitionEnabled: true, taskPromptGeneration: 7,
    platform: { id: 'deepseek', page: { computerUseRequests: true }, allowedOriginPattern: /^https:\/\/chat\.deepseek\.com\//, conversationIdFromPath: value => value === path ? 'chat-a' : null },
    liveContents: () => ({ getURL: () => 'https://chat.deepseek.com' + path }) })
  const payload = { live: true, sourceSubmissionId: 'user:goal:1', taskPromptGeneration: 7, pagePath: path }
  assert.equal(embed.taskActionSource(payload).sourceSubmissionId, 'user:goal:1')
  for (const patch of [{ live: false }, { taskPromptGeneration: 6 }, { pagePath: '/a/chat/s/other' }, { sourceSubmissionId: 'forged' }]) assert.equal(embed.taskActionSource({ ...payload, ...patch }), undefined)
})

test('persisted task contexts have strict scope, kind and local machine contracts', () => {
  const context = { sessionId: 's', platformId: 'deepseek', conversationId: 'c', taskId: 't', generation: 1, stepId: crypto.randomUUID(), sourceMessageId: 'reply', tool: 'command',
    machine: { id: 'm', label: 'local', platform: 'win32', arch: 'x64', connection: 'local', workingDirectory: 'C:\\work' } }
  assert.deepEqual(plain(shared.parseTaskToolContext(context)), context)
  for (const patch of [{ generation: 0 }, { conversationId: null }, { extra: true }, { tool: 'computer' }, { machine: { ...context.machine, connection: 'ssh' } }]) assert.equal(shared.parseTaskToolContext({ ...context, ...patch }), null)
})

test('a fast computer request waits for the background notification send acknowledgement', async t => {
  const f = fixture(t), task = f.coordinator.current('deepseek')
  const lease = { sessionId: task.sessionId, platformId: task.platformId, conversationId: task.conversationId, taskId: task.id, generation: task.generation }
  const startup = f.coordinator.reserveToolStep(lease, 'background:start', 'command', task.machine)
  f.coordinator.noteToolStep(startup, { stage: 'background', execution: 'executed' })
  f.runtime.backgroundTaskResults.isSending = true
  const request = f.computer('after-background')
  assert.equal(f.runtime.advanceComputerUse(request), 'deferred')
  f.runtime.noteAutonomousReply('deepseek', request.sourceMessageId, 'response')
  f.runtime.flushTaskTools()
  assert.equal(f.desktop.length, 0)
  f.coordinator.noteBackgroundDelivery(startup, false)
  f.runtime.backgroundTaskResults.isSending = false
  f.runtime.flushTaskTools(); await f.settled()
  assert.equal(f.desktop.length, 1)
  assert.equal(f.progress().currentStep.sourceMessageId, 'after-background')
})

test('uncertain background delivery blocks its deferred command without executing it', async t => {
  const f = fixture(t), task = f.coordinator.current('deepseek')
  const lease = { sessionId: task.sessionId, platformId: task.platformId, conversationId: task.conversationId, taskId: task.id, generation: task.generation }
  const startup = f.coordinator.reserveToolStep(lease, 'background:start', 'command', task.machine)
  f.coordinator.noteToolStep(startup, { stage: 'background', execution: 'executed' })
  f.runtime.backgroundTaskResults.isSending = true
  f.route(f.command('after-background'))
  assert.equal(f.runs.length, 0)
  f.coordinator.noteBackgroundDelivery(startup, true)
  f.runtime.backgroundTaskResults.isSending = false
  f.runtime.flushTaskTools(); await f.settled()
  assert.equal(f.progress().phase, 'blocked'); assert.equal(f.runs.length, 0)
  assert.equal(f.records.has('after-background'), false)
})

test('a reused background startup is delivered as not executed and never launches a shell command', async t => {
  const f = fixture(t, { startBackgroundTask: async (_record, shell) => ({ registered: 0, reused: true,
    result: { output: 'Reuse existing background_id: task-a; no launch occurred', exitCode: 0, cwd: shell.cwd, rejected: false, interrupted: false, sessionLost: false, timedOut: false } }) })
  f.route(f.command('repeat-background', { background: true, backgroundOptions: { kind: 'job' } }))
  await f.settled()
  assert.equal(f.runs.length, 0); assert.equal(f.sends.length, 1)
  assert.equal(f.records.get('repeat-background').status, 'skipped')
  assert.equal(f.progress().currentStep.execution, 'not_executed')
  assert.equal(f.progress().phase, 'waiting-model')
  assert.match(f.sends[0].text, /no launch occurred/)
})

test('read sources reach the task index once and are not recaptured on upload retry or after a goal change', async t => {
  let deliveries = 0
  const sources = [{ path: 'C:\\work\\report.xlsx', sizeBytes: 42, sha256: 'a'.repeat(64) }]
  const f = fixture(t, { sources, upload: () => ++deliveries === 1 ? 'busy' : 'ok' })
  f.route(f.command('files-with-source', { type: 'read_files', files: [{ path: 'report.xlsx' }] })); await f.settled()
  assert.equal(f.fileSources.length, 1)
  assert.deepEqual(f.fileSources[0].sources, sources)
  await f.runner.retryTaskResults(); await f.settled()
  assert.equal(f.prepared.length, 1); assert.equal(f.fileSources.length, 1)
  const gate = deferred(), stale = fixture(t, { sources, prepare: () => gate.promise })
  stale.route(stale.command('stale-files', { type: 'read_files', files: [{ path: 'report.xlsx' }] }))
  for (let i = 0; i < 20 && !stale.prepared.length; i++) await new Promise(setImmediate)
  stale.submit(); gate.resolve(); await stale.settled()
  assert.equal(stale.fileSources.length, 0)
})


test('an empty command in an autonomous goal sends evidence requirements without running a shell or completing', async t => {
  const f = fixture(t)
  f.route(f.command('completion-claim', { command: '', description: '模型说已完成' }))
  await f.settled()
  assert.equal(f.runs.length, 0)
  assert.equal(f.records.get('completion-claim').status, 'skipped')
  assert.equal(f.sends.length, 1)
  assert.match(f.sends[0].text, /task_completion_required/)
  assert.match(f.sends[0].text, /computer.complete_task/)
  assert.equal(f.coordinator.current('deepseek').status, 'recorded')
  assert.equal(f.progress().phase, 'waiting-model')
  assert.equal(f.coordinator.completionNotificationAllowed('deepseek', 'chat-a'), false)
})

// Chat log 2026-11-03: a goal sent on a remote (Ubuntu) terminal never became a task; after switching back to
// the local terminal, its reply carried that submission as task source and was skipped as task-source-mismatch.
test('a reply tagged with a goal that never became a task runs as an ordinary command, while a stopped task stays rejected', async t => {
  const f = fixture(t)
  const tagged = (messageId, sourceSubmissionId) => ({ messageId, command: 'Write-Output report', description: 'Prepare report',
    timeoutSeconds: 30, live: true, taskSource: { sourceSubmissionId, taskPromptGeneration: 7, pagePath: path } })
  const stopped = f.coordinator.current('deepseek').sourceSubmissionId
  f.coordinator.stop('deepseek', 'stopped')
  assert.equal(f.coordinator.current('deepseek'), null)
  assert.equal(f.route(tagged('late-stopped', stopped)), true)
  await f.settled()
  assert.equal(f.runs.length, 0, 'a late reply of a recorded task never downgrades to an ordinary command')
  assert.ok(f.diagnostics.some(item => item.reason === 'task-missing' && item.messageId === 'late-stopped'))
  assert.equal(f.route(tagged('after-remote', 'user:remote-goal:1')), true)
  await f.settled()
  assert.equal(f.runs.length, 1)
  assert.ok(f.diagnostics.some(item => item.reason === 'task-source-untracked' && item.messageId === 'after-remote'))
  assert.equal(f.coordinator.current('deepseek'), null, 'running it creates no task')
})

test('a running task rejects unknown goals and a failed ownership lookup after stop never permits execution', async t => {
  const f = fixture(t)
  const tagged = messageId => ({ messageId, command: 'Write-Output report', description: 'Prepare report',
    timeoutSeconds: 30, live: true, taskSource: { sourceSubmissionId: 'user:remote-goal:1', taskPromptGeneration: 7, pagePath: path } })
  f.route(tagged('other-goal'))
  await f.settled()
  assert.equal(f.runs.length, 0)
  assert.ok(f.diagnostics.some(item => item.reason === 'task-source-mismatch' && item.messageId === 'other-goal'))
  f.coordinator.stop('deepseek', 'stopped')
  // Unlike the confirmed remote-only case above, we cannot establish this goal was never tracked.
  f.store.autonomousTaskBySubmission = () => { throw new Error('lookup failed') }
  f.route(tagged('blocked-goal'))
  await f.settled()
  assert.equal(f.runs.length, 0)
  assert.ok(f.diagnostics.some(item => item.reason === 'task-missing' && item.messageId === 'blocked-goal'))
})

test('leftover draft attachments halt task auto-retry and upload failure reasons stay distinct', async t => {
  const f = fixture(t, {
    upload: (_result, _current, _signal, onFailureReason) => {
      onFailureReason?.('draft-attachment-present')
      return 'busy'
    }
  })
  f.route(f.command('draft-leftover', { type: 'read_files', files: [{ path: 'README.md' }] }))
  await f.settled()
  assert.equal(f.records.get('draft-leftover').deliveryStatus, 'failed')
  assert.equal(f.runner.taskFileResult, null)
  assert.equal(f.runner.taskResultTimer, null)
  assert.ok(f.terminalLines.some(line => line.includes('残留未清理的附件草稿')))

  const net = fixture(t, {
    upload: (_result, _current, _signal, onFailureReason) => {
      onFailureReason?.('upload-network-error')
      return 'upload-failed'
    }
  })
  net.route(net.command('net-fail', { type: 'read_files', files: [{ path: 'README.md' }] }))
  await net.settled()
  assert.equal(net.records.get('net-fail').deliveryStatus, 'failed')
  assert.ok(net.terminalLines.some(line => line.includes('附件上传请求失败')))

  const blocked = fixture(t, {
    upload: (_result, _current, _signal, onFailureReason) => {
      onFailureReason?.('local-upload-entry-blocked')
      return 'upload-failed'
    }
  })
  blocked.route(blocked.command('entry-blocked', { type: 'read_files', files: [{ path: 'README.md' }] }))
  await blocked.settled()
  assert.equal(blocked.records.get('entry-blocked').deliveryStatus, 'failed')
  assert.ok(blocked.terminalLines.some(line => line.includes('本地上传入口不可用或被页面状态拦截')))

  const clickFailed = fixture(t, {
    upload: (_result, _current, _signal, onFailureReason) => {
      onFailureReason?.('native-click-dispatch-failed')
      return 'upload-failed'
    }
  })
  clickFailed.route(clickFailed.command('click-failed', { type: 'read_files', files: [{ path: 'README.md' }] }))
  await clickFailed.settled()
  assert.equal(clickFailed.records.get('click-failed').deliveryStatus, 'failed')
  assert.ok(clickFailed.terminalLines.some(line => line.includes('未能向') && line.includes('派发附件入口点击')))

  const pickerOpen = fixture(t, {
    upload: (_result, _current, _signal, onFailureReason) => {
      onFailureReason?.('external-picker-open')
      return 'upload-failed'
    }
  })
  pickerOpen.route(pickerOpen.command('picker-open', { type: 'read_files', files: [{ path: 'README.md' }] }))
  await pickerOpen.settled()
  assert.equal(pickerOpen.records.get('picker-open').deliveryStatus, 'failed')
  assert.ok(pickerOpen.terminalLines.some(line => line.includes('云端硬盘/外部文件弹窗')))
})
