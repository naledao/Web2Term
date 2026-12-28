// Offline unit tests for multi-terminal mounting, prompt generation,
// CommandRunner routing, file-request parsing, and SQLite persistence.
// Run: node --test tests/mounted-terminals.test.mjs
// No Electron, network, real SSH, or real session partition.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Script } from 'node:vm'
import { test } from 'node:test'
import ts from 'typescript'
import { taskContextModule } from './fixtures/task-context-module.mjs'

const compile = source => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText

function load(relativePath, dependencies = {}, globals = {}) {
  const exports = {}
  const mod = { exports }
  const code = compile(readFileSync(new URL(relativePath, import.meta.url), 'utf8'))
  new Script(code).runInNewContext({
    exports,
    module: mod,
    structuredClone,
    console,
    Buffer,
    process,
    setTimeout,
    clearTimeout,
    require(name) {
      if (name in dependencies) return dependencies[name]
      if (name === 'node:crypto' || name === 'node:sqlite' || name === 'node:fs' || name === 'node:os' || name === 'node:path' || name === 'node:string_decoder') {
        throw new Error(`Use explicit dependency injection for ${name}`)
      }
      throw new Error(`Unexpected test dependency: ${name}`)
    },
    ...globals
  })
  return mod.exports
}

import * as nodeCrypto from 'node:crypto'
import * as nodeSqlite from 'node:sqlite'
import * as nodeFs from 'node:fs'
import * as nodeFsPromises from 'node:fs/promises'
import * as nodeOs from 'node:os'
import * as nodePath from 'node:path'

const mounted = load('../src/shared/mounted-terminals.ts')
const fileRequests = load('../src/shared/file-requests.ts')
const backgroundTasks = load('../src/shared/background-tasks.ts', { './autonomous-task': taskContextModule })
const types = load('../src/shared/types.ts', {
  './file-requests': fileRequests,
  './background-tasks': backgroundTasks,
  './mounted-terminals': mounted
})
const injection = load('../src/shared/prompt-injection.ts')
const fileAccess = load('../src/main/file-access.ts', {
  'node:crypto': nodeCrypto,
  'node:fs/promises': nodeFsPromises,
  'node:os': nodeOs,
  'node:path': nodePath,
  '../shared/file-requests': fileRequests,
  './portable-paths': load('../src/main/portable-paths.ts', {
    'node:fs': nodeFs,
    'node:path': nodePath
  })
})
const { CommandRunner } = load('../src/main/commands.ts', {
  'node:crypto': nodeCrypto,
  './shell': { IDLE_TIMEOUT_MS: 360000, MAX_RUNTIME_MS: 1800000, ConversationShell: class {} },
  '../shared/file-requests': fileRequests,
  '../shared/background-tasks': backgroundTasks,
  '../shared/mounted-terminals': mounted,
  './terminal-transcript-buffer': load('../src/main/terminal-transcript-buffer.ts', {
    '../shared/terminal-limits': load('../src/shared/terminal-limits.ts')
  })
})

function loadStoreClass() {
  const builtins = {
    'node:sqlite': nodeSqlite,
    'node:crypto': nodeCrypto,
    'node:fs': nodeFs,
    'node:path': nodePath,
    'node:os': nodeOs,
    electron: { nativeImage: { createFromDataURL: () => ({ isEmpty: () => true }) } }
  }
  const cache = new Map()
  const baseDir = nodePath.resolve(new URL('../src/main', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
  function loadLocal(absPath) {
    if (cache.has(absPath)) return cache.get(absPath).exports
    const mod = { exports: {} }
    cache.set(absPath, mod)
    const dir = nodePath.dirname(absPath)
    const code = compile(nodeFs.readFileSync(absPath, 'utf8'))
    new Script(code, { filename: absPath }).runInNewContext({
      exports: mod.exports,
      module: mod,
      structuredClone,
      console,
      Buffer,
      process,
      setTimeout,
      clearTimeout,
      require(name) {
        if (name in builtins) return builtins[name]
        const target = nodePath.resolve(dir, name.endsWith('.ts') ? name : `${name}.ts`)
        if (nodeFs.existsSync(target)) return loadLocal(target)
        throw new Error(`Unexpected test dependency: ${name} from ${absPath}`)
      }
    })
    return mod.exports
  }
  return loadLocal(nodePath.join(baseDir, 'db.ts'))
}

function makeFakeStore() {
  const rows = new Map()
  const recent = []
  return {
    rows,
    recent,
    createExecution(record) {
      if (rows.has(record.messageId)) return false
      rows.set(record.messageId, {
        ...record,
        kind: record.fileRequest ? 'read_files' : 'command',
        fileRequest: record.fileRequest ?? null,
        deliveryStatus: record.fileRequest ? 'pending' : null,
        exitCode: null,
        output: '',
        startedAt: null,
        finishedAt: null
      })
      return true
    },
    getExecution(id) { return rows.get(id) ?? null },
    listExecutions(conversationId) {
      return [...rows.values()].filter(r => r.conversationId === conversationId)
    },
    setExecutionStatus(id, status) {
      const row = rows.get(id)
      if (!row) return
      row.status = status
      if (status === 'running' && row.startedAt === null) row.startedAt = Date.now()
    },
    finishExecution(id, update) {
      const row = rows.get(id)
      if (!row) return
      Object.assign(row, update)
    },
    setFileDeliveryStatus(id, status) {
      const row = rows.get(id)
      if (row) row.deliveryStatus = status
    },
    saveRecentCommandJson(conversationId, messageId, payloadJson) {
      recent.push({ conversationId, messageId, payloadJson })
    },
    listRecentCommandJson(conversationId) {
      return recent.filter(r => r.conversationId === conversationId).map(r => {
        const parsed = JSON.parse(r.payloadJson)
        return { messageId: r.messageId, command: parsed.command ?? '', description: parsed.description ?? '', tool: parsed.type === 'read_files' ? 'read_files' : undefined }
      })
    },
    interruptRunningCommands() {}
  }
}

function makeFakeShell(kind, cwd, runImpl) {
  const calls = []
  return {
    calls,
    kind,
    probeCommand: 'echo probe',
    alive: true,
    running: false,
    cwd,
    async run(command, timeoutMs) {
      calls.push({ command, timeoutMs })
      if (runImpl) return runImpl(command, timeoutMs)
      return { output: `ran:${command}`, exitCode: 0, cwd, rejected: false, interrupted: false, sessionLost: false, timedOut: false }
    },
    async interrupt() { return true },
    dispose() {}
  }
}

test('mounted terminal ID and role helpers normalize safely', () => {
  assert.equal(mounted.nextMountedTerminalId([]), 't2')
  assert.equal(mounted.nextMountedTerminalId(['t1', 't2']), 't3')
  assert.equal(mounted.nextMountedTerminalId(['t1', 't4', 't2']), 't5')
  assert.equal(mounted.normalizeTerminalId(' t2 '), 't2')
  assert.equal(mounted.normalizeTerminalId(''), null)
  assert.equal(mounted.normalizeTerminalId('t2\nrm'), null)
  assert.equal(mounted.normalizeTerminalRole('  后端\nAPI  '), '后端 API')
  assert.equal(mounted.normalizeTerminalRole('x'.repeat(100)).length, 64)
  assert.equal(mounted.isValidMountedTerminalId('t1'), true)
  assert.equal(mounted.isValidMountedTerminalId('t12'), true)
  assert.equal(mounted.isValidMountedTerminalId('t0'), false)
  assert.equal(mounted.isValidMountedTerminalId('prod'), false)
})

test('single-terminal prompts and result headers stay unchanged', () => {
  const singleEnv = {
    ...types.FALLBACK_ENVIRONMENT,
    workingDirectory: 'C:\\repo',
    powerShellVersion: '5.1.19041.1',
    powerShellEdition: 'Desktop'
  }
  const singlePrompt = types.buildTerminalPrompt(singleEnv, '', 'chatgpt')
  assert.equal(singlePrompt.includes('【已挂载终端】'), false)
  assert.equal(types.buildMountedTerminalsPromptSection([
    mounted.promptInfoFromEnvironment('t1', singleEnv, { isPrimary: true, canReadFiles: true, alive: true })
  ]), '')
  assert.equal(types.withReplyProtocol('prefix\n\n', 'chatgpt', false), 'prefix\n\n' + types.REPLY_PROTOCOL_REMINDER)
  assert.equal(mounted.formatResultTerminalHeader({ terminalId: 't1', multiTerminal: false }), '')
})

test('multi-terminal prompt hides SSH nickname/target and emits delta updates', () => {
  const winEnv = {
    ...types.FALLBACK_ENVIRONMENT,
    kind: 'windows',
    osCaption: 'Microsoft Windows 11',
    osVersion: '10.0.22631',
    architecture: '64-bit',
    powerShellExe: 'powershell.exe',
    powerShellVersion: '5.1.22621',
    powerShellEdition: 'Desktop',
    workingDirectory: 'C:\\workspace',
    ripgrep: 'available',
    detected: true
  }
  const linuxEnv = {
    ...types.FALLBACK_ENVIRONMENT,
    kind: 'posix',
    osCaption: 'Ubuntu 22.04',
    osVersion: '5.15.0',
    architecture: 'x86_64',
    powerShellExe: '',
    shellPath: '/bin/bash',
    shellVersion: '5.1.16',
    workingDirectory: '/srv/api',
    remoteName: 'SECRET-LADDER-HOST',
    remoteTarget: 'root@203.0.113.99:2222',
    ripgrep: 'missing',
    detected: true
  }
  const t1 = mounted.promptInfoFromEnvironment('t1', winEnv, { role: '前端开发机', isPrimary: true, canReadFiles: true, alive: true })
  const t2 = mounted.promptInfoFromEnvironment('t2', linuxEnv, { role: '后端API', isPrimary: false, canReadFiles: true, alive: true })
  const envMulti = { ...winEnv, mountedTerminals: [t1, t2] }
  const prompt = types.buildTerminalPrompt(envMulti, '', 'chatgpt')

  assert.match(prompt, /【已挂载终端】/)
  assert.match(prompt, /t1（默认主终端，角色：前端开发机，已连接，read_files：支持）/)
  assert.match(prompt, /t2（角色：后端API，已连接，read_files：支持）/)
  assert.match(prompt, /PowerShell 5\.1 不支持 &&\/\|\|/)
  assert.match(prompt, /t2（POSIX）：直接写 shell 命令/)
  // Privacy guard: NEVER leak SSH nickname, address, user or transport words.
  assert.equal(prompt.includes('SECRET-LADDER-HOST'), false)
  assert.equal(prompt.includes('203.0.113.99'), false)
  assert.equal(prompt.includes('2222'), false)
  assert.equal(prompt.includes('ssh'), false)
  assert.equal(prompt.includes('SSH'), false)
  assert.equal(prompt.includes('web2term'), false)

  // Standalone fenced block must parse cleanly under prompt-injection section splitter.
  const sections = injection.splitPromptSections(prompt)
  const mountedSection = sections.find(s => s.heading === '【已挂载终端】')
  assert.ok(mountedSection)
  // Primary Windows dialect already lives in 【命令规范】, so 【已挂载终端】 only adds the secondary POSIX hint.
  assert.doesNotMatch(mountedSection.text, /（Windows）：/)
  assert.match(mountedSection.text, /- t2（POSIX）：/)
  // Conversely, when POSIX is primary, 【已挂载终端】 only adds the secondary Windows hint.
  const posixPrimary = types.buildMountedTerminalsPromptSection([
    { ...t2, isPrimary: true },
    { ...t1, isPrimary: false }
  ])
  assert.match(posixPrimary, /- t1（Windows）：.*PowerShell 5\.1/)
  assert.doesNotMatch(posixPrimary, /（POSIX）：/)

  // Changing t2's directory produces a compact delta update instead of a full resend.
  const initialPlan = injection.planInjection(null, prompt + '\n\n', 'chatgpt')
  assert.equal(initialPlan.mode, 'full')
  const ledger = injection.commitInjection(null, initialPlan, 1000)
  const t2Moved = mounted.promptInfoFromEnvironment('t2', { ...linuxEnv, workingDirectory: '/srv/api/logs' }, { role: '后端API', isPrimary: false, canReadFiles: true, alive: true })
  const updatedPrompt = types.buildTerminalPrompt({ ...winEnv, mountedTerminals: [t1, t2Moved] }, '', 'chatgpt')
  const deltaPlan = injection.planInjection(ledger, updatedPrompt + '\n\n', 'chatgpt')
  assert.equal(deltaPlan.mode, 'delta')
  assert.deepEqual([...deltaPlan.changed], ['【已挂载终端】'])
  const transmitted = types.withReplyProtocol(deltaPlan.prefix, 'chatgpt', true)
  assert.equal(transmitted.split('JSON 顶层用 "terminal"').length, 2)
  assert.ok(transmitted.endsWith(types.REPLY_PROTOCOL_REMINDER))

  // A removed terminal ID must not survive in a copyable command example.
  const t3 = { ...t2, id: 't3' }
  const disconnected = { ...t3, alive: false }
  for (const [terminals, target] of [[[t1, t3], 't3'], [[t1, disconnected], 't1'], [[{ ...t1, alive: false }, disconnected], null]]) {
    const section = types.buildMountedTerminalsPromptSection(terminals)
    const example = section.match(/```json\n(.+)\n```/)
    assert.equal(example && JSON.parse(example[1]).terminal, target)
    assert.doesNotMatch(section, /"t2"/)
    assert.match(section, /重新连接/)
  }

  assert.match(types.withReplyProtocol('【终端助手】\n\n', 'chatgpt', true), /必须.*terminal/)
  assert.doesNotMatch(types.replyProtocolReminderFor('chatgpt', true), /"t2"/)
})

test('mounted dialect exceptions follow terminal IDs even within one shell family', () => {
  const info = (id, env) => mounted.promptInfoFromEnvironment(id, { ...types.FALLBACK_ENVIRONMENT, ...env },
    { canReadFiles: true, alive: true })
  const core = info('t1', { kind: 'windows', powerShellExe: 'pwsh.exe', powerShellVersion: '7.4', powerShellEdition: 'Core' })
  const desktop = info('t2', { kind: 'windows', powerShellVersion: '5.1', powerShellEdition: 'Desktop' })
  const linux = info('t3', { kind: 'posix', osCaption: 'Ubuntu', shellPath: '/bin/bash' })
  const mac = info('t4', { kind: 'posix', osCaption: 'macOS', shellPath: '/bin/zsh' })
  const section = (primary, ...others) => types.buildMountedTerminalsPromptSection([{ ...primary, isPrimary: true }, ...others])
  for (const extra of [[], [linux]]) {
    assert.match(section(core, desktop, ...extra), /- t2（Windows）：.*PowerShell 5\.1 不支持 &&\/\|\|/)
    assert.doesNotMatch(section(desktop, core, ...extra), /5\.1 不支持/)
  }
  for (const extra of [[], [core]]) {
    assert.match(section(linux, mac, ...extra), /- t4（POSIX）：.*macOS 用 BSD 参数.*zsh/)
    assert.doesNotMatch(section(mac, linux, ...extra), /BSD 参数/)
  }
  const grouped = section(core, desktop, { ...desktop, id: 't5' }, mac, linux)
  assert.match(grouped, /- t2、t5（Windows）：.*5\.1 不支持/)
  assert.doesNotMatch(grouped, /- t3（POSIX）：.*BSD 参数/)
  assert.doesNotMatch(section(linux, { ...linux, id: 't5' }), /（POSIX）：/)
  const fallback = types.buildMountedTerminalsPromptSection([desktop, mac])
  assert.match(fallback, /5\.1 不支持/)
  assert.match(fallback, /BSD 参数/)
})

test('multi-terminal violation reminders retain terminal targeting and cross-platform deltas deduplicate independently', () => {
  const winEnv = { ...types.FALLBACK_ENVIRONMENT, kind: 'windows', osCaption: 'Microsoft Windows 11',
    powerShellExe: 'powershell.exe', powerShellVersion: '5.1', powerShellEdition: 'Desktop', workingDirectory: 'C:\\workspace', detected: true }
  const linuxEnv = { ...types.FALLBACK_ENVIRONMENT, kind: 'posix', osCaption: 'Ubuntu 22.04',
    shellPath: '/bin/bash', workingDirectory: '/srv/api', detected: true }
  const t1 = mounted.promptInfoFromEnvironment('t1', winEnv, { isPrimary: true, canReadFiles: true, alive: true })
  const t2 = mounted.promptInfoFromEnvironment('t2', linuxEnv, { isPrimary: false, canReadFiles: true, alive: true })
  const t2Moved = mounted.promptInfoFromEnvironment('t2', { ...linuxEnv, workingDirectory: '/srv/api/next' }, { isPrimary: false, canReadFiles: true, alive: true })

  for (const [platform, marker] of [['deepseek', '「智能搜索」'], ['gemini', 'Gemini 搜索']]) {
    const full = types.buildTerminalPrefix({ ...winEnv, mountedTerminals: [t1, t2] }, '', platform)
    const ledger = injection.commitInjection(null, injection.planInjection(null, full, platform), 1000)

    // 1. Protocol violation reminder must still include 【已挂载终端】 and an online "terminal" example.
    const reminderPlan = injection.planInjection(injection.noteInjectionViolation(ledger), full, platform)
    assert.equal(reminderPlan.mode, 'reminder')
    assert.match(reminderPlan.prefix, /【已挂载终端】/)
    assert.match(reminderPlan.prefix, /"terminal":"t2"/)
    const reminderSent = types.withReplyProtocol(reminderPlan.prefix, platform, true)
    assert.equal(reminderSent.split('JSON 顶层用 "terminal"').length, 2)
    assert.equal(reminderSent.split(marker).length, 2)

    // Even a synthetic prefix carrying REPLY_PROTOCOL_SECTION without 【已挂载终端】 keeps multi-terminal targeting.
    const completionOnly = types.REPLY_PROTOCOL_SECTION + '\n\n'
    const guarded = types.withReplyProtocol(completionOnly, platform, true)
    assert.equal(guarded.split('JSON 顶层用 "terminal"').length, 2)
    assert.ok(guarded.endsWith('\n\n'))

    // 2. Mounted-only delta deduplicates MULTI_TERMINAL_REMINDER while keeping platform guidance once.
    const movedFull = types.buildTerminalPrefix({ ...winEnv, mountedTerminals: [t1, t2Moved] }, '', platform)
    const mountedDelta = injection.planInjection(ledger, movedFull, platform)
    assert.equal(mountedDelta.mode, 'delta')
    assert.deepEqual([...mountedDelta.changed], ['【已挂载终端】'])
    const mountedSent = types.withReplyProtocol(mountedDelta.prefix, platform, true)
    assert.equal(mountedSent.split('JSON 顶层用 "terminal"').length, 2)
    assert.equal(mountedSent.split(marker).length, 2)

    // 3. Routing-only delta deduplicates platform guidance while keeping MULTI_TERMINAL_REMINDER once.
    const genericLedger = injection.commitInjection(null, injection.planInjection(null,
      types.buildTerminalPrefix({ ...winEnv, mountedTerminals: [t1, t2] }, '', 'chatgpt'), platform), 1000)
    const routingDelta = injection.planInjection(genericLedger, full, platform)
    assert.equal(routingDelta.mode, 'delta')
    assert.deepEqual([...routingDelta.changed], ['【任务路由】'])
    const routingSent = types.withReplyProtocol(routingDelta.prefix, platform, true)
    assert.equal(routingSent.split(marker).length, 2)
    assert.equal(routingSent.split('JSON 顶层用 "terminal"').length, 2)

    // 4. Combined routing + mounted delta deduplicates both and appends only REPLY_PROTOCOL_REMINDER.
    const bothDelta = injection.planInjection(genericLedger, movedFull, platform)
    assert.equal(bothDelta.mode, 'delta')
    assert.deepEqual([...bothDelta.changed], ['【任务路由】', '【已挂载终端】'])
    const bothSent = types.withReplyProtocol(bothDelta.prefix, platform, true)
    assert.equal(bothSent.split(marker).length, 2)
    assert.equal(bothSent.split('JSON 顶层用 "terminal"').length, 2)
    assert.ok(bothSent.endsWith(types.REPLY_PROTOCOL_REMINDER))
  }
})

test('parseReadFilesRequest preserves optional terminal field and rejects bad values', () => {
  const ok = fileRequests.parseReadFilesRequest({
    type: 'read_files',
    terminal: ' t2 ',
    files: [{ path: '/srv/api/app.log' }],
    description: '读取日志'
  })
  assert.equal(ok.terminalId, 't2')
  const okLegacy = fileRequests.parseReadFilesRequest({
    type: 'read_files',
    files: [{ path: 'README.md' }],
    description: '读取说明'
  })
  assert.equal('terminalId' in okLegacy, false)
  assert.equal(fileRequests.parseReadFilesRequest({
    type: 'read_files',
    terminal: 'bad\nvalue',
    files: [{ path: 'a.txt' }],
    description: '非法终端'
  }), null)
  assert.equal(fileRequests.parseReadFilesRequest({
    type: 'read_files',
    terminal: 123,
    files: [{ path: 'a.txt' }],
    description: '非字符串终端'
  }), null)
})

test('prepareFiles labels multi-terminal read_files output without breaking prefix', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'w2t-mt-files-'))
  try {
    const filePath = join(dir, 'hello.txt')
    nodeFs.writeFileSync(filePath, 'hello multi terminal')
    const controller = new AbortController()
    const result = await fileAccess.prepareFiles({
      type: 'read_files',
      files: [{ path: 'hello.txt' }],
      description: '读取测试文件',
      context: { scope: 'local', hostId: '', cwd: dir, terminalId: 't2', terminalRole: '测试机', multiTerminal: true }
    }, controller.signal)
    try {
      assert.equal(result.text.startsWith('【read_files 结果】\n'), true)
      assert.match(result.text, /终端: t2（测试机）/)
      assert.equal(result.text.includes('主机:'), false)
    } finally {
      await result.cleanup()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('CommandRunner routes multi-terminal commands strictly and fails safe on missing/unknown ID', async () => {
  const store = makeFakeStore()
  const sentMessages = []
  const t1Shell = makeFakeShell('windows', 'C:\\dev')
  const t2Shell = makeFakeShell('posix', '/srv/api')
  const t1Lines = []
  const t2Lines = []
  let t2Connected = true

  const terminals = () => ({
    t1: {
      id: 't1',
      role: '开发机',
      label: '本机 · PowerShell',
      transport: 'local',
      shellKind: 'windows',
      osCaption: 'Windows 11',
      isPrimary: true,
      isLocal: true,
      isRemote: false,
      shell: t1Shell,
      connectionKey: t1Shell,
      ready: true,
      cwd: t1Shell.cwd,
      canReadFiles: true,
      fileContext: () => ({ scope: 'local', hostId: '', cwd: t1Shell.cwd, terminalId: 't1', terminalRole: '开发机', multiTerminal: true }),
      sendDelaySeconds: 0,
      onLine: line => t1Lines.push(line),
      onOutput: () => {}
    },
    t2: {
      id: 't2',
      role: '后端API',
      label: 'api-prod',
      transport: 'ssh',
      shellKind: 'posix',
      osCaption: 'Ubuntu 22.04',
      isPrimary: false,
      isLocal: false,
      isRemote: true,
      shell: t2Connected ? t2Shell : null,
      connectionKey: t2Connected ? t2Shell : null,
      ready: t2Connected,
      cwd: t2Shell.cwd,
      canReadFiles: true,
      fileContext: () => ({ scope: 'ssh', hostId: 'host-2', cwd: t2Shell.cwd, terminalId: 't2', terminalRole: '后端API', multiTerminal: true }),
      sendDelaySeconds: 0,
      onLine: line => t2Lines.push(line),
      onOutput: () => {},
      onCwdChanged: cwd => { t2Shell.cwd = cwd }
    }
  })

  const runner = new CommandRunner({
    store,
    currentConversationId: () => 'conv-1',
    sendRawToPage: async (text) => { sentMessages.push(text); return 'ok' },
    fileContext: () => ({ scope: 'local', hostId: '', cwd: 'C:\\dev' }),
    filePlatform: () => ({ id: 'chatgpt', label: 'ChatGPT' }),
    prepareFiles: async () => { throw new Error('unused') },
    sendFilesToPage: async () => 'ok',
    remoteShell: () => null,
    onRemoteLine: () => {},
    onRemoteOutput: () => {},
    onExecutionChanged: () => {},
    onTerminalChanged: () => {},
    onTaskCompleted: () => {},
    defaultTerminalId: () => 't1',
    isMultiTerminal: () => true,
    listTerminalIds: () => ['t1', 't2'],
    resolveTerminal: id => terminals()[id] ?? null
  }, 'C:\\dev')
  runner.restoreMode('auto')
  runner.restorePaused(false)

  const settle = () => new Promise(resolve => setTimeout(resolve, 40))

  // 1. Omitting `terminal` in multi-terminal mode must NOT execute on t1 or t2.
  runner.handleDetected({ messageId: 'm1', command: 'echo oops', description: '漏填终端', timeoutSeconds: 30, live: true })
  await settle()
  assert.equal(t1Shell.calls.length, 0)
  assert.equal(t2Shell.calls.length, 0)
  assert.equal(store.getExecution('m1').status, 'skipped')
  assert.match(sentMessages.at(-1), /必须.*terminal/)

  // 2. Unknown `terminal` must NOT fall back to t1.
  runner.handleDetected({ messageId: 'm2', terminalId: 't9', command: 'echo bad', description: '未知终端', timeoutSeconds: 30, live: true })
  await settle()
  assert.equal(t1Shell.calls.length, 0)
  assert.equal(t2Shell.calls.length, 0)
  assert.equal(store.getExecution('m2').status, 'skipped')
  assert.match(sentMessages.at(-1), /未找到目标终端 "t9"/)

  // 3. Explicit `t2` executes ONLY on t2, records targetLabel, and labels result header.
  runner.handleDetected({ messageId: 'm3', terminalId: 't2', command: 'systemctl status api', description: '查看服务', timeoutSeconds: 30, live: true })
  await settle()
  assert.equal(t1Shell.calls.length, 0)
  assert.equal(t2Shell.calls.length, 1)
  assert.equal(t2Shell.calls[0].command, 'systemctl status api')
  assert.equal(store.getExecution('m3').terminalId, 't2')
  assert.equal(store.getExecution('m3').targetLabel, 't2 · 后端API · api-prod')
  assert.match(sentMessages.at(-1), /^【上一条命令执行结果】\n终端: t2（后端API · Ubuntu 22\.04）\n/)
  assert.ok(t2Lines.some(l => l.kind === 'command' && l.text === 'systemctl status api'))

  // 4. Disconnected t2 must stay pending and NOT fall back to t1.
  t2Connected = false
  runner.handleDetected({ messageId: 'm4', terminalId: 't2', command: 'ls', description: '断开测试', timeoutSeconds: 30, live: true })
  await settle()
  assert.equal(t1Shell.calls.length, 0)
  assert.equal(t2Shell.calls.length, 1)
  assert.equal(store.getExecution('m4').status, 'pending')

  runner.disposeAll()
})

test('ConversationStore persists mounted terminals, primary role, and execution target metadata', () => {
  const dir = mkdtempSync(join(tmpdir(), 'w2t-mt-db-'))
  const dbPath = join(dir, 'app.db')
  const { ConversationStore } = loadStoreClass()
  const store = new ConversationStore(dbPath)
  try {
    store.upsertManagedSession({
      id: 'sess-1',
      title: '跨设备联调',
      url: 'https://chatgpt.com',
      conversationId: 'conv-1',
      platformId: 'chatgpt',
      paused: false,
      promptInjectionEnabled: true,
      localCwd: 'C:\\repo',
      sshHostId: '',
      sshAttached: false,
      sshReconnect: false,
      sshCwd: '',
      sendDelaySeconds: 0,
      primaryTerminalRole: '前端开发机',
      createdAt: 100
    })
    assert.equal(store.getManagedSession('sess-1').primaryTerminalRole, '前端开发机')

    store.upsertMountedTerminal({
      sessionId: 'sess-1',
      terminalId: 't2',
      role: '后端API',
      kind: 'ssh',
      localCwd: '',
      sshHostId: 'host-2',
      sshAttached: true,
      sshReconnect: true,
      sshCwd: '/srv/api',
      web2termBinding: '',
      sendDelaySeconds: 2,
      sortOrder: 1,
      createdAt: 200
    })
    const loaded = store.listMountedTerminals('sess-1')
    assert.equal(loaded.length, 1)
    assert.equal(loaded[0].terminalId, 't2')
    assert.equal(loaded[0].role, '后端API')
    assert.equal(loaded[0].sshHostId, 'host-2')
    assert.equal(loaded[0].sshCwd, '/srv/api')
    assert.equal(loaded[0].sendDelaySeconds, 2)

    store.createExecution({
      messageId: 'exec-1',
      conversationId: 'conv-1',
      command: 'tail -n 20 app.log',
      description: '看日志',
      timeoutSeconds: 30,
      status: 'pending',
      createdAt: 300,
      terminalId: 't2',
      targetLabel: 't2 · 后端API · api-prod',
      targetTransport: 'ssh',
      targetCwd: '/srv/api'
    })
    const summary = store.listExecutions('conv-1', false)[0]
    assert.equal(summary.terminalId, 't2')
    assert.equal(summary.targetLabel, 't2 · 后端API · api-prod')
    assert.equal(summary.targetTransport, 'ssh')
    assert.equal(summary.targetCwd, '/srv/api')

    store.removeMountedTerminal('sess-1', 't2')
    assert.equal(store.listMountedTerminals('sess-1').length, 0)

    store.upsertMountedTerminal({
      sessionId: 'sess-1',
      terminalId: 't3',
      role: '测试机',
      kind: 'local',
      localCwd: 'C:\\tests',
      sshHostId: '',
      sshAttached: false,
      sshReconnect: false,
      sshCwd: '',
      web2termBinding: '',
      sendDelaySeconds: 0,
      sortOrder: 2,
      createdAt: 400
    })
    store.removeManagedSession('sess-1')
    assert.equal(store.listMountedTerminals('sess-1').length, 0)
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P0/P2: interrupting local t2 to run local t1 succeeds immediately and t1 interrupt does not kill t2', async () => {
  const store = makeFakeStore()
  const sent = []
  let t2Interrupted = 0
  let releaseT2
  const t1Shell = makeFakeShell('windows', 'C:\\dev')
  const t2Shell = makeFakeShell('windows', 'C:\\other', (command) => {
    if (command === 'wait-forever') {
      t2Shell.running = true
      return new Promise(resolve => {
        releaseT2 = () => {
          t2Shell.running = false
          resolve({ output: 'stopped', exitCode: null, cwd: t2Shell.cwd, rejected: false, interrupted: true, sessionLost: false, timedOut: false })
        }
      })
    }
    return Promise.resolve({ output: `t2:${command}`, exitCode: 0, cwd: t2Shell.cwd, rejected: false, interrupted: false, sessionLost: false, timedOut: false })
  })
  t2Shell.interrupt = async () => { t2Interrupted += 1; releaseT2?.(); return true }
  const t1Lines = []
  const t2Lines = []
  const terminals = {
    t1: {
      id: 't1', role: '', label: '本机', transport: 'local', shellKind: 'windows', osCaption: 'Windows',
      isPrimary: true, isLocal: true, isRemote: false, shell: t1Shell, connectionKey: t1Shell, ready: true, cwd: t1Shell.cwd,
      canReadFiles: true, fileContext: () => ({ scope: 'local', hostId: '', cwd: t1Shell.cwd }),
      sendDelaySeconds: 0, onLine: l => t1Lines.push(l), onOutput: () => {}
    },
    t2: {
      id: 't2', role: '子项目', label: '本机 · PowerShell', transport: 'local', shellKind: 'windows', osCaption: 'Windows',
      isPrimary: false, isLocal: true, isRemote: false, shell: t2Shell, connectionKey: t2Shell, ready: true, cwd: t2Shell.cwd,
      canReadFiles: true, fileContext: () => ({ scope: 'local', hostId: '', cwd: t2Shell.cwd }),
      sendDelaySeconds: 0, onLine: l => t2Lines.push(l), onOutput: () => {}
    }
  }
  const runner = new CommandRunner({
    store,
    currentConversationId: () => 'conv-1',
    sendRawToPage: async text => { sent.push(text); return 'ok' },
    fileContext: () => ({ scope: 'local', hostId: '', cwd: 'C:\\dev' }),
    filePlatform: () => ({ id: 'chatgpt', label: 'ChatGPT' }),
    prepareFiles: async () => { throw new Error('unused') },
    sendFilesToPage: async () => 'ok',
    remoteShell: () => null,
    onRemoteLine: () => {},
    onRemoteOutput: () => {},
    onExecutionChanged: () => {},
    onTerminalChanged: () => {},
    onTaskCompleted: () => {},
    defaultTerminalId: () => 't1',
    isMultiTerminal: () => true,
    listTerminalIds: () => ['t1', 't2'],
    resolveTerminal: id => terminals[id] ?? null
  }, 'C:\\dev')
  // Use injected fake localShell via t1's resolved shell: test preemption from t2 -> t1.
  runner.localShell = t1Shell
  runner.restoreMode('auto')
  runner.restorePaused(false)

  runner.handleDetected({ messageId: 'long-t2', terminalId: 't2', command: 'wait-forever', description: '长任务', timeoutSeconds: 30, live: true })
  await new Promise(resolve => setTimeout(resolve, 25))
  assert.equal(t2Shell.running, true)

  // Interrupting t1 must NOT kill running t2.
  const handledOnT1 = await runner.interruptTerminal(true, 't1')
  assert.equal(handledOnT1, false)
  assert.equal(t2Interrupted, 0)
  assert.equal(t2Shell.running, true)

  // Sending a command to t1 preempts local t2 WITHOUT waiting 10s for remote replacement.
  const start = Date.now()
  runner.handleDetected({ messageId: 'fast-t1', terminalId: 't1', command: 'echo hi', description: '切回 t1', timeoutSeconds: 30, live: true })
  await new Promise(resolve => setTimeout(resolve, 80))
  assert.ok(Date.now() - start < 2000)
  assert.equal(t2Interrupted, 1)
  assert.equal(t1Shell.calls.length, 1)
  assert.equal(t1Shell.calls[0].command, 'echo hi')
  assert.ok(!t1Lines.some(l => l.text?.includes('远端命令会话中断后没有及时重建')))
  assert.ok(!t2Lines.some(l => l.text?.includes('正在确认远端命令')))
  assert.match(sent.at(-1), /终端: t1/)

  runner.disposeAll()
})

test('P1/P2: rejected read_files persists kind=read_files in SQLite (including taskContext) and notifies live chat', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'w2t-mt-rf-'))
  const { ConversationStore } = loadStoreClass()
  const store = new ConversationStore(join(dir, 'app.db'))
  const sent = []
  try {
    const taskContext = {
      sessionId: 'sess-1',
      taskId: 'task-1',
      generation: 1,
      stepId: 'step-1',
      sourceMessageId: 'rf-1',
      platformId: 'chatgpt',
      conversationId: 'conv-1',
      tool: 'read_files',
      machine: { id: 'm1', label: '本机', platform: 'win32', arch: 'x64', connection: 'local', workingDirectory: 'C:\\dev' }
    }
    const t1 = {
      id: 't1', role: '', label: 'web2term', transport: 'web2term', shellKind: 'posix', osCaption: 'Linux',
      isPrimary: true, isLocal: false, isRemote: true, shell: null, connectionKey: null, ready: true, cwd: '/app',
      canReadFiles: false, fileContext: () => { throw new Error('web2term 不支持 read_files') },
      sendDelaySeconds: 0, onLine: () => {}, onOutput: () => {}
    }
    const t2 = {
      id: 't2', role: '本地', label: '本机', transport: 'local', shellKind: 'windows', osCaption: 'Windows',
      isPrimary: false, isLocal: true, isRemote: false, shell: null, connectionKey: null, ready: true, cwd: 'C:\\dev',
      canReadFiles: true, fileContext: () => ({ scope: 'local', hostId: '', cwd: 'C:\\dev' }),
      sendDelaySeconds: 0, onLine: () => {}, onOutput: () => {}
    }
    const runner = new CommandRunner({
      store,
      currentConversationId: () => 'conv-1',
      sendRawToPage: async text => { sent.push(text); return 'ok' },
      fileContext: () => ({ scope: 'local', hostId: '', cwd: 'C:\\dev' }),
      filePlatform: () => ({ id: 'chatgpt', label: 'ChatGPT' }),
      prepareFiles: async () => { throw new Error('unused') },
      sendFilesToPage: async () => 'ok',
      remoteShell: () => null,
      onRemoteLine: () => {},
      onRemoteOutput: () => {},
      onExecutionChanged: () => {},
      onTerminalChanged: () => {},
      onTaskCompleted: () => {},
      defaultTerminalId: () => 't1',
      isMultiTerminal: () => true,
      listTerminalIds: () => ['t1', 't2'],
      resolveTerminal: id => ({ t1, t2 }[id] ?? null)
    }, 'C:\\dev')

    // Missing terminal on autonomous task read_files must not throw in SQLite.
    runner.handleDetected({ type: 'read_files', messageId: 'rf-1', files: [{ path: 'a.txt' }], description: '漏填终端', live: true }, 'conv-1', taskContext)
    const row1 = store.getExecution('rf-1')
    assert.equal(row1.kind, 'read_files')
    assert.equal(row1.status, 'skipped')
    assert.equal(row1.deliveryStatus, 'cancelled')

    // Targeting unsupported web2term t1 while t2 supports files sends failure back to live chat.
    runner.handleDetected({ type: 'read_files', terminalId: 't1', messageId: 'rf-2', files: [{ path: 'b.txt' }], description: '读不支持的终端', live: true }, 'conv-1')
    await new Promise(resolve => setTimeout(resolve, 20))
    const row2 = store.getExecution('rf-2')
    assert.equal(row2.kind, 'read_files')
    assert.equal(row2.status, 'skipped')
    assert.match(sent.at(-1), /不支持 read_files/)
    runner.disposeAll()
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P1/P2/P3: executionKeyOf, parseReadFilesRequest(null), structured multiTerminal flag, and send-interceptor Dot/lenient fixes', () => {
  // executionKeyOf distinguishes t1 vs t2 when messageId is empty.
  const { executionKeyOf } = load('../src/main/commands.ts', {
    'node:crypto': nodeCrypto,
    './shell': { IDLE_TIMEOUT_MS: 360000, MAX_RUNTIME_MS: 1800000, ConversationShell: class {} },
    '../shared/file-requests': fileRequests,
    '../shared/background-tasks': backgroundTasks,
    '../shared/mounted-terminals': mounted,
    './terminal-transcript-buffer': load('../src/main/terminal-transcript-buffer.ts', {
      '../shared/terminal-limits': load('../src/shared/terminal-limits.ts')
    })
  })
  const baseKey = executionKeyOf({ messageId: '', command: 'ls', description: '列出' }, 'c1')
  const t1Key = executionKeyOf({ messageId: '', terminalId: 't1', command: 'ls', description: '列出' }, 'c1')
  const t2Key = executionKeyOf({ messageId: '', terminalId: 't2', command: 'ls', description: '列出' }, 'c1')
  assert.equal(t1Key, baseKey)
  assert.notEqual(t2Key, baseKey)

  // terminal: null must NOT fall back to terminalId.
  assert.equal(fileRequests.parseReadFilesRequest({
    type: 'read_files',
    terminal: null,
    terminalId: 't2',
    files: [{ path: 'a.txt' }],
    description: '测试'
  }), null)

  // Literal 【已挂载终端】 in single-terminal user notes must NOT enable multiTerminal flag.
  const partsSingle = types.buildTerminalPromptParts({
    ...types.FALLBACK_ENVIRONMENT,
    extraNotes: '笔记里提到了【已挂载终端】这个词'
  }, '', 'chatgpt')
  assert.equal(partsSingle.multiTerminal, false)

  // send-interceptor.js invariants verified directly from source.
  const interceptor = readFileSync(new URL('../src/main/injected/send-interceptor.js', import.meta.url), 'utf8')
  assert.match(interceptor, /const offset = lines\[1\]\?\.startsWith\('终端: '\) \? 2 : 1/)
  assert.match(interceptor, /if \(hasTerminalKey && \(rawTerminal === null/)
  assert.match(interceptor, /"terminal"\\s\*:\\s\*\\\?\.\*|(?:"\(?:terminal\|description\|timeout_seconds\)")|terminal\|description\|timeout_seconds/)
  assert.match(interceptor, /'terminal' in request \? request\.terminal : request\.terminalId/)
})

test('P1 #5/#6/#7: MountedTerminals resourceKeyFor parity, addSsh rollback, addWeb2term reconnect + lowercase + close defer, and device rename scope', async () => {
  const { normalizeResourceKey } = load('../src/main/group-coordinators.ts', {
    '../shared/group-chat': load('../src/shared/group-chat.ts', { './types': types, './focus-chat': { cleanFocusUserText: s => s } })
  })
  assert.equal(normalizeResourceKey('local', 'M1', '/Users/alice/repo'), 'local:m1:/Users/alice/repo')
  assert.equal(normalizeResourceKey('local', 'M1', 'C:\\'), 'local:m1:c:')
  assert.equal(normalizeResourceKey('ssh', 'HOST-A', '/srv/app/'), 'ssh:host-a:/srv/app')
  assert.equal(normalizeResourceKey('web2term', 'ABCDEF', ''), 'web2term:abcdef')

  // Test MountedTerminals directly with lightweight fakes.
  const persisted = []
  const deleted = []
  const upsertedHosts = []
  let w2tReconnects = 0
  let w2tClosed = 0
  let w2tDisposed = 0
  let w2tOnClosed = null
  const createdShells = []
  const fakeConnection = {
    getState: () => ({ status: 'disconnected', agentId: '', auth: { status: 'signed-in', backendUrl: 'https://b', user: { publicId: 'u1' } } }),
    terminals: { getState: () => ({ sessions: [] }) }
  }
  class FakeWeb2termShell {
    constructor(binding) {
      this.binding = binding
      this.kind = binding.shellKind ?? 'posix'
      this.cwd = binding.cwd ?? ''
      this.alive = false
      this.running = false
      this.reconnectOnStartup = true
      this.needsConnection = true
      this.transport = { kind: 'web2term', deviceId: binding.agentId, deviceName: binding.deviceName, status: 'disconnected', canClose: true, message: '', logPath: null }
      this.onOutput = () => {}
      this.onChanged = () => {}
      this.onReady = () => {}
      this.onClosed = () => {}
      createdShells.push(this)
    }
    activate() {}
    reconnect() { w2tReconnects += 1 }
    close() { w2tClosed += 1; w2tOnClosed = () => this.onClosed(false) }
    dispose() { w2tDisposed += 1 }
    sync() {}
  }
  class FakeSshManager {
    constructor() { this.state = { status: 'disconnected', attached: false, hostId: '', connectionId: '', name: '', target: '', message: '', remoteExec: false, modelCwd: '', ptyCwd: '', lines: [] } }
    getState() { return this.state }
    execShell() { return null }
    connect() { return { ...this.state, status: 'connecting', attached: true } }
    dispose() {}
  }
  const { MountedTerminals } = load('../src/main/mounted-terminals.ts', {
    'node:crypto': nodeCrypto,
    'node:os': nodeOs,
    electron: { safeStorage: { isEncryptionAvailable: () => true } },
    './commands': { posixQuote: s => `'${s}'`, summariseResult: () => ({ kind: 'notice', text: 'ok' }) },
    './environment': load('../src/main/environment.ts', {
      'node:os': nodeOs,
      './posix-shell': { localPosixShellPath: () => '/bin/sh' },
      '../shared/types': types
    }),
    './group-coordinators': { normalizeResourceKey },
    './portable-settings': load('../src/main/portable-settings.ts', { 'node:crypto': nodeCrypto }),
    './shell': { ConversationShell: class { constructor(o) { this.cwd = o.initialCwd; this.kind = 'posix'; this.label = 'sh'; this.alive = true; this.running = false; this.probeCommand = 'true' } async run() { return { output: '', exitCode: 0, cwd: this.cwd, rejected: false, interrupted: false, sessionLost: false, timedOut: false } } dispose() {} }, resolvePowerShell: () => 'powershell.exe' },
    './ssh': { SshManager: FakeSshManager },
    './terminal-transcript-buffer': load('../src/main/terminal-transcript-buffer.ts', {
      '../shared/terminal-limits': load('../src/shared/terminal-limits.ts')
    }),
    './web2term-shell': { parseWeb2termBinding: s => JSON.parse(s), Web2termShell: FakeWeb2termShell },
    '../shared/mounted-terminals': mounted,
    '../shared/types': types
  })

  const closedEvents = []
  const manager = new MountedTerminals({
    sessionId: 'sess-1',
    store: {
      upsertMountedTerminal: r => persisted.push(r),
      removeMountedTerminal: (_s, id) => deleted.push(id),
      upsertSshHost: h => upsertedHosts.push(h),
      getSshSecret: () => '',
      listSshHosts: () => []
    },
    localMachineId: 'MACHINE-1',
    web2termConnection: fakeConnection,
    defaultSshProxy: () => '',
    normalizeProxy: s => s,
    encryptSecret: s => s,
    decryptSecret: s => s,
    verifySshHost: async () => {},
    checkWeb2termSlot: () => {},
    onWeb2termClosed: (binding, unconfirmed) => closedEvents.push({ agentId: binding.agentId, unconfirmed }),
    onChanged: () => {},
    onPromptChanged: () => {}
  })

  // addSsh without password must throw, roll back, and NOT persist host or mounted terminal.
  assert.throws(() => manager.addSsh({ id: null, name: 'prod', host: '10.0.0.1', port: 22, username: 'root', password: '', proxy: '' }))
  assert.equal(manager.hasAny(), false)
  assert.equal(persisted.length, 0)
  assert.equal(upsertedHosts.length, 0)

  // addLocal preserves POSIX cwd in resourceKeyFor matching normalizeResourceKey.
  const localA = manager.addLocal('/srv/a', 'A')
  const localB = manager.addLocal('/srv/b', 'B')
  assert.equal(manager.resourceKeyFor(localA.id), 'local:machine-1:/srv/a')
  assert.equal(manager.resourceKeyFor(localB.id), 'local:machine-1:/srv/b')
  assert.notEqual(manager.resourceKeyFor(localA.id), manager.resourceKeyFor(localB.id))

  // addWeb2term lowercases UUID and calls reconnect().
  const w2t = manager.addWeb2term({
    agentId: 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE',
    deviceName: 'box-1',
    backendUrl: 'https://backend-a',
    userId: 'user-1'
  }, 'linux-box')
  assert.equal(w2tReconnects, 1)
  assert.equal(createdShells[0].binding.agentId, 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')

  // syncWeb2termDeviceName must NOT overwrite a different backendUrl or userId.
  manager.syncWeb2termDeviceName('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', 'WRONG', 'https://backend-other', 'user-1')
  assert.equal(createdShells[0].binding.deviceName, 'box-1')
  manager.syncWeb2termDeviceName('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', 'box-renamed', 'https://backend-a', 'user-1')
  assert.equal(createdShells[0].binding.deviceName, 'box-renamed')

  // remove() on web2term closes FIRST and defers dispose() until onClosed fires.
  manager.remove(w2t.id)
  assert.equal(w2tClosed, 1)
  assert.equal(w2tDisposed, 0)
  assert.equal(closedEvents.length, 0)
  w2tOnClosed()
  assert.equal(w2tDisposed, 1)
  assert.equal(closedEvents.length, 1)
  assert.ok(deleted.includes(w2t.id))
  manager.disposeAll()
})

test('overlapping runOnShell calls across shells never leak activeShell or hasInFlightWork', async () => {
  const store = makeFakeStore()
  let resolveA, resolveB, resolveC
  const shellA = makeFakeShell('posix', '/srv/a', () => new Promise(r => { resolveA = r }))
  const shellB = makeFakeShell('posix', '/srv/b', () => new Promise(r => { resolveB = r }))
  let currentRemote = shellA
  const runner = new CommandRunner({
    store,
    currentConversationId: () => 'conv-1',
    sendRawToPage: async () => 'ok',
    fileContext: () => ({ scope: 'ssh', hostId: 'h1', cwd: '/srv/a' }),
    filePlatform: () => null,
    prepareFiles: async () => { throw new Error('unused') },
    sendFilesToPage: async () => 'cancelled',
    remoteShell: () => currentRemote,
    onRemoteLine: () => {},
    onRemoteOutput: () => {},
    onExecutionChanged: () => {},
    onTerminalChanged: () => {},
    onTaskCompleted: () => {}
  })

  // Start run A on shellA (claims activeShell slot).
  const runA = runner.sendTerminalInput('cmd-a')
  await Promise.resolve()
  assert.equal(runner.hasInFlightWork(), true)

  // Before run A settles, remote switches to shellB and runEnvironmentProbe overlaps on shellB.
  currentRemote = shellB
  const runB = runner.runEnvironmentProbe()
  await Promise.resolve()
  assert.equal(runner.hasInFlightWork(), true)

  // Run A finishes first: activeShell must clear, while runningShells keeps hasInFlightWork true for B.
  resolveA({ output: 'done-a', exitCode: 0, cwd: '/srv/a', rejected: false, interrupted: false, sessionLost: false, timedOut: false })
  await runA
  assert.equal(runner.activeShell, null)
  assert.equal(runner.activeTarget, null)
  assert.equal(runner.hasInFlightWork(), true)
  assert.equal(runner.runRecentCommand('conv-1', 'missing'), 'busy')

  // Run B finishes second: activeShell stays null, runningShells empties, hasInFlightWork becomes false.
  resolveB({ output: 'done-b', exitCode: 0, cwd: '/srv/b', rejected: false, interrupted: false, sessionLost: false, timedOut: false })
  await runB
  assert.equal(runner.activeShell, null)
  assert.equal(runner.activeTarget, null)
  assert.equal(runner.hasInFlightWork(), false)
  // After all runs settle, runRecentCommand proceeds past the busy check.
  assert.equal(runner.runRecentCommand('conv-1', 'missing'), 'unavailable')

  // Same-slot replacement guard: a late finally from a superseded run must not clear the replacement owner.
  const shellC = makeFakeShell('posix', '/srv/c', () => new Promise(r => { resolveC = r }))
  const runOld = runner.runOnShell(shellA, 'old-cmd', undefined, true, { id: 't1', isPrimary: true, isRemote: true })
  assert.equal(runner.activeShell, shellA)
  runner.activeShell = null
  runner.activeTarget = null
  const targetC = { id: 't2', isPrimary: false, isRemote: true }
  const runNew = runner.runOnShell(shellC, 'new-cmd', undefined, true, targetC)
  assert.equal(runner.activeShell, shellC)
  assert.equal(runner.activeTarget, targetC)
  resolveA({ output: 'late-old', exitCode: 0, cwd: '/srv/a', rejected: false, interrupted: true, sessionLost: false, timedOut: false })
  await runOld
  assert.equal(runner.activeShell, shellC)
  assert.equal(runner.activeTarget, targetC)
  assert.equal(runner.hasInFlightWork(), true)
  resolveC({ output: 'done-c', exitCode: 0, cwd: '/srv/c', rejected: false, interrupted: false, sessionLost: false, timedOut: false })
  await runNew
  assert.equal(runner.activeShell, null)
  assert.equal(runner.activeTarget, null)
  assert.equal(runner.hasInFlightWork(), false)

  runner.disposeAll()
})

test('mounted terminals inherit default sendDelaySeconds until customized and migrate legacy zero rows', () => {
  const { MountedTerminals } = load('../src/main/mounted-terminals.ts', {
    'node:crypto': nodeCrypto,
    'node:os': nodeOs,
    electron: { safeStorage: { isEncryptionAvailable: () => true } },
    './commands': { posixQuote: s => `'${s}'`, summariseResult: () => ({ kind: 'notice', text: 'ok' }) },
    './environment': {
      nodeFallback: () => ({ ...types.FALLBACK_ENVIRONMENT, kind: 'windows', workingDirectory: 'C:\\repo', detected: true }),
      parseLocalPosixEnvironment: () => types.FALLBACK_ENVIRONMENT,
      parseRemoteEnvironment: () => types.FALLBACK_ENVIRONMENT,
      parseRemoteWindowsEnvironment: () => types.FALLBACK_ENVIRONMENT,
      parseWindowsEnvironment: () => types.FALLBACK_ENVIRONMENT
    },
    './group-coordinators': { normalizeResourceKey: (t, i, c) => `${t}:${i}:${c}` },
    './portable-settings': load('../src/main/portable-settings.ts', { 'node:crypto': nodeCrypto }),
    './shell': {
      resolvePowerShell: () => 'powershell.exe',
      ConversationShell: class {
        kind = 'windows'
        label = 'PowerShell'
        alive = true
        running = false
        probeCommand = 'probe'
        constructor(opts) { this.cwd = opts.initialCwd || 'C:\\repo' }
        async run() { return { output: '', exitCode: 0, cwd: this.cwd, rejected: false, interrupted: false, timedOut: false, sessionLost: false } }
        dispose() {}
      }
    },
    './ssh': { SshManager: class { dispose() {} } },
    './terminal-transcript-buffer': load('../src/main/terminal-transcript-buffer.ts', {
      '../shared/terminal-limits': load('../src/shared/terminal-limits.ts')
    }),
    './web2term-shell': { parseWeb2termBinding: () => null, Web2termShell: class {} },
    '../shared/mounted-terminals': mounted,
    '../shared/types': types
  })

  const dir = mkdtempSync(join(tmpdir(), 'mounted-send-delay-'))
  const { ConversationStore } = loadStoreClass()
  const store = new ConversationStore(join(dir, 'data.db'))
  try {
    let defaultDelay = 9
    let changeEvents = 0
    const manager = new MountedTerminals({
      sessionId: 'sess-delay',
      store,
      localMachineId: 'M1',
      web2termConnection: null,
      defaultSendDelaySeconds: () => defaultDelay,
      defaultSshProxy: () => '',
      normalizeProxy: s => s,
      encryptSecret: s => s,
      decryptSecret: s => s,
      verifySshHost: async () => {},
      checkWeb2termSlot: () => {},
      onChanged: () => { changeEvents += 1 },
      onPromptChanged: () => {}
    })

    // Newly mounted terminal inherits default delay (e.g. 9s on DeepSeek).
    const t2 = manager.addLocal('C:\\repo')
    assert.equal(t2.sendDelaySeconds, 9)
    assert.equal(manager.getSendDelay('t2'), 9)

    // Platform switch / default change propagates to uncustomized terminals.
    defaultDelay = 3
    changeEvents = 0
    manager.notifyDefaultSendDelayChanged()
    assert.equal(changeEvents, 1)
    assert.equal(manager.getSendDelay('t2'), 3)
    assert.equal(manager.getSummary('t2').sendDelaySeconds, 3)

    // Explicit customization (including 0) sticks across default changes and reloads.
    manager.setSendDelay('t2', 0)
    assert.equal(manager.getSendDelay('t2'), 0)
    defaultDelay = 9
    manager.notifyDefaultSendDelayChanged()
    assert.equal(manager.getSendDelay('t2'), 0)

    // Legacy row (sendDelayCustomized undefined, sendDelaySeconds 0) inherits default on restore;
    // legacy row with non-zero delay stays customized.
    store.upsertMountedTerminal({
      sessionId: 'sess-delay',
      terminalId: 't3',
      role: '',
      kind: 'local',
      localCwd: 'C:\\legacy-zero',
      sshHostId: '',
      sshAttached: false,
      sshReconnect: false,
      sshCwd: '',
      web2termBinding: '',
      sendDelaySeconds: 0,
      sortOrder: 2,
      createdAt: 300
    })
    store.upsertMountedTerminal({
      sessionId: 'sess-delay',
      terminalId: 't4',
      role: '',
      kind: 'local',
      localCwd: 'C:\\legacy-custom',
      sshHostId: '',
      sshAttached: false,
      sshReconnect: false,
      sshCwd: '',
      web2termBinding: '',
      sendDelaySeconds: 15,
      sortOrder: 3,
      createdAt: 400
    })
    manager.disposeAll()

    const restored = new MountedTerminals({
      sessionId: 'sess-delay',
      store,
      localMachineId: 'M1',
      web2termConnection: null,
      defaultSendDelaySeconds: () => defaultDelay,
      defaultSshProxy: () => '',
      normalizeProxy: s => s,
      encryptSecret: s => s,
      decryptSecret: s => s,
      verifySshHost: async () => {},
      checkWeb2termSlot: () => {},
      onChanged: () => {},
      onPromptChanged: () => {}
    })
    restored.restore(store.listMountedTerminals('sess-delay'))
    assert.equal(restored.getSendDelay('t2'), 0, 'explicitly customized 0 survives reload')
    assert.equal(restored.getSendDelay('t3'), 9, 'legacy uncustomized 0 inherits platform default')
    assert.equal(restored.getSendDelay('t4'), 15, 'legacy non-zero delay remains customized')
    restored.disposeAll()
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
