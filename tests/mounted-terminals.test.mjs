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
  '../shared/file-requests': fileRequests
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
  assert.match(prompt, /POSIX 终端：直接写 shell 命令/)
  // Privacy guard: NEVER leak SSH nickname, address, user or transport words.
  assert.equal(prompt.includes('SECRET-LADDER-HOST'), false)
  assert.equal(prompt.includes('203.0.113.99'), false)
  assert.equal(prompt.includes('2222'), false)
  assert.equal(prompt.includes('ssh'), false)
  assert.equal(prompt.includes('SSH'), false)
  assert.equal(prompt.includes('web2term'), false)

  // Standalone fenced block must parse cleanly under prompt-injection section splitter.
  const sections = injection.splitPromptSections(prompt)
  assert.ok(sections.some(s => s.heading === '【已挂载终端】'))

  // Changing t2's directory produces a compact delta update instead of a full resend.
  const initialPlan = injection.planInjection(null, prompt + '\n\n', 'chatgpt')
  assert.equal(initialPlan.mode, 'full')
  const ledger = injection.commitInjection(null, initialPlan, 1000)
  const t2Moved = mounted.promptInfoFromEnvironment('t2', { ...linuxEnv, workingDirectory: '/srv/api/logs' }, { role: '后端API', isPrimary: false, canReadFiles: true, alive: true })
  const updatedPrompt = types.buildTerminalPrompt({ ...winEnv, mountedTerminals: [t1, t2Moved] }, '', 'chatgpt')
  const deltaPlan = injection.planInjection(ledger, updatedPrompt + '\n\n', 'chatgpt')
  assert.equal(deltaPlan.mode, 'delta')
  assert.deepEqual([...deltaPlan.changed], ['【已挂载终端】'])

  assert.match(types.withReplyProtocol('【终端助手】\n\n', 'chatgpt', true), /必须.*terminal/)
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
