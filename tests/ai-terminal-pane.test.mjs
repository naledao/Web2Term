// Offline unit tests for unified AiTerminalPane display formatting and MountedAiTerminalPane delegation.
// Run: node --test tests/ai-terminal-pane.test.mjs
// No Electron, network, real session partition, or external DOM runtime.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Script } from 'node:vm'
import { test } from 'node:test'
import ts from 'typescript'

function loadTs(relativePath, dependencies = {}, globals = {}) {
  const exports = {}
  const mod = { exports }
  const code = ts.transpileModule(readFileSync(new URL(relativePath, import.meta.url), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX
    }
  }).outputText
  new Script(code).runInNewContext({
    exports,
    module: mod,
    console,
    require(name) {
      if (name in dependencies) return dependencies[name]
      throw new Error(`Unexpected test dependency: ${name}`)
    },
    ...globals
  })
  return mod.exports
}

const currentExecutionModule = loadTs('../src/renderer/src/components/CurrentExecutionCard.tsx', {
  'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) }
})

const hooks = {
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useMemo: (fn) => fn(),
  useRef: (initial) => ({ current: initial }),
  useEffect: () => {}
}

const jsxRuntime = {
  jsx: (type, props) => ({ type, props }),
  jsxs: (type, props) => ({ type, props }),
  Fragment: Symbol('Fragment')
}

const apiCalls = []
const fakeHistory = { observe() {}, remember() {}, snapshot: () => [] }

const paneModule = loadTs(
  '../src/renderer/src/components/AiTerminalPane.tsx',
  {
    react: hooks,
    'react/jsx-runtime': jsxRuntime,
    '../terminal-command-history': { terminalCommandHistory: () => fakeHistory },
    './CurrentExecutionCard': currentExecutionModule,
    './SshTerminalLocation': { default: function SshTerminalLocation() { return null } },
    './TerminalActionsMenu': { default: function TerminalActionsMenu() { return null } },
    './TerminalCommandInput': { default: function TerminalCommandInput() { return null } },
    './TerminalTranscript': { default: function TerminalTranscript() { return null } },
    './AiTerminalPane.css': {}
  },
  {
    window: {
      api: {
        selectDirectory: async () => '/picked',
        setMountedTerminalCwd: async (...args) => apiCalls.push(['setCwd', ...args]),
        sendMountedTerminalInput: async (...args) => apiCalls.push(['sendInput', ...args]),
        interruptMountedTerminal: async (...args) => apiCalls.push(['interrupt', ...args]),
        reconnectMountedTerminal: async (...args) => apiCalls.push(['reconnect', ...args]),
        resetMountedTerminal: async (...args) => apiCalls.push(['reset', ...args]),
        closeWeb2termMountedTerminal: async (...args) => apiCalls.push(['closeWeb2term', ...args]),
        removeMountedTerminal: async (...args) => apiCalls.push(['remove', ...args]),
        setMountedTerminalSendDelay: async (...args) => apiCalls.push(['setSendDelay', ...args])
      }
    }
  }
)

const { default: AiTerminalPane, MountedAiTerminalPane, formatAiTerminalDisplay } = paneModule

function makeMountedSummary(overrides = {}) {
  return {
    id: 't2',
    isPrimary: false,
    role: '',
    kind: 'local',
    label: '本机 · PowerShell',
    target: 'PowerShell',
    cwd: 'C:\\repo',
    shellKind: 'windows',
    shellLabel: 'PowerShell',
    alive: true,
    running: false,
    status: 'connected',
    message: '',
    ripgrep: 'available',
    canReadFiles: true,
    sendDelaySeconds: 5,
    lines: [],
    ...overrides
  }
}

test('formatAiTerminalDisplay formats local, ssh, and web2term headers consistently', () => {
  const local = formatAiTerminalDisplay({
    mode: 'local',
    connected: true,
    shellLabel: 'PowerShell'
  })
  assert.equal(local.title, '本机 · PowerShell')
  assert.equal(local.titleTooltip, undefined)
  assert.equal(local.emptyMessage, '还没有输出。在下面直接输入命令，或让模型在这里执行。')
  assert.equal(local.inputPlaceholder, '输入或粘贴命令，回车执行，Shift+回车换行')

  const sshDisconnected = formatAiTerminalDisplay({
    mode: 'ssh',
    connected: false,
    label: 'prod-box',
    target: 'root@10.0.0.1:22',
    message: '等待重连'
  })
  assert.equal(sshDisconnected.title, 'prod-box')
  assert.equal(sshDisconnected.titleTooltip, 'root@10.0.0.1:22')
  assert.equal(sshDisconnected.emptyMessage, '等待重连')
  assert.equal(sshDisconnected.inputPlaceholder, '尚未连接')

  const web2term = formatAiTerminalDisplay({
    mode: 'web2term',
    connected: true,
    label: 'ignored-when-transport-present',
    transport: {
      kind: 'web2term',
      deviceId: 'dev-1',
      deviceName: 'Mac Studio',
      status: 'ready',
      canClose: true,
      message: '已连接',
      logPath: '/tmp/web2term.log'
    }
  })
  assert.equal(web2term.title, 'web2term · Mac Studio')
  assert.equal(web2term.titleTooltip, 'dev-1\n已连接\n日志：/tmp/web2term.log')
  assert.equal(web2term.inputPlaceholder, '输入或粘贴命令，回车执行，Shift+回车换行')
})

test('MountedAiTerminalPane delegates directly to AiTerminalPane with unified props and sendDelaySeconds', async () => {
  apiCalls.length = 0
  const localTerminal = makeMountedSummary({ id: 't2', kind: 'local', sendDelaySeconds: 12 })
  const localElement = MountedAiTerminalPane({
    sessionId: 's1',
    terminal: localTerminal,
    active: true,
    visible: true,
    actionsVisible: true,
    currentExecution: null,
    pendingExecutions: [],
    onPreviewCommand: () => {},
    onRunExecution: () => {},
    onSkipExecution: () => {},
    onError: () => {}
  })
  assert.equal(localElement.type, AiTerminalPane)
  assert.equal(localElement.props.isPrimary, false)
  assert.equal(localElement.props.showTerminalBadge, true)
  assert.equal(localElement.props.title, '本机 · PowerShell')
  assert.equal(localElement.props.hideDirectoryPicker, false)
  assert.equal(localElement.props.hideClose, true)
  assert.equal(localElement.props.sendDelaySeconds, 12)
  assert.equal(localElement.props.posix, false)
  assert.equal(localElement.props.remote, false)

  await localElement.props.onSendDelayChange(30)
  await localElement.props.onInterrupt()
  assert.deepEqual(apiCalls, [
    ['setSendDelay', 't2', 30],
    ['interrupt', 't2']
  ])

  const sshTerminal = makeMountedSummary({
    id: 't3',
    kind: 'ssh',
    label: 'build-srv',
    target: 'ubuntu@10.0.0.2:22',
    cwd: '/srv/app',
    shellKind: 'posix',
    status: 'connected',
    ssh: {
      status: 'connected',
      attached: true,
      hostId: 'h1',
      connectionId: 'c1',
      name: 'build-srv',
      target: 'ubuntu@10.0.0.2:22',
      message: '',
      remoteExec: true,
      modelCwd: '/srv/app',
      ptyCwd: '/home/ubuntu',
      lines: []
    }
  })
  const sshElement = MountedAiTerminalPane({
    sessionId: 's1',
    terminal: sshTerminal,
    active: false,
    visible: false,
    actionsVisible: true,
    currentExecution: null,
    pendingExecutions: [],
    onPreviewCommand: () => {},
    onRunExecution: () => {},
    onSkipExecution: () => {},
    onError: () => {}
  })
  assert.equal(sshElement.type, AiTerminalPane)
  assert.equal(sshElement.props.title, 'build-srv')
  assert.equal(sshElement.props.titleTooltip, 'ubuntu@10.0.0.2:22')
  assert.equal(sshElement.props.ptyCwd, '/home/ubuntu')
  assert.equal(sshElement.props.hideDirectoryPicker, true)
  assert.equal(sshElement.props.allowEditDirectory, true)
  assert.equal(sshElement.props.posix, true)
  assert.equal(sshElement.props.remote, true)

  const web2termTerminal = makeMountedSummary({
    id: 't4',
    kind: 'web2term',
    label: 'Office Win',
    cwd: 'D:\\work',
    shellKind: 'windows',
    alive: true,
    status: 'ready',
    transport: {
      kind: 'web2term',
      deviceId: 'agent-9',
      deviceName: 'Office Win',
      status: 'ready',
      canClose: false,
      message: '已就绪'
    }
  })
  const web2termElement = MountedAiTerminalPane({
    sessionId: 's1',
    terminal: web2termTerminal,
    active: true,
    visible: true,
    actionsVisible: true,
    currentExecution: null,
    pendingExecutions: [],
    onPreviewCommand: () => {},
    onRunExecution: () => {},
    onSkipExecution: () => {},
    onError: () => {}
  })
  assert.equal(web2termElement.type, AiTerminalPane)
  assert.equal(web2termElement.props.title, 'web2term · Office Win')
  assert.equal(web2termElement.props.hideClose, false)
  assert.equal(web2termElement.props.closeDisabled, true)
  assert.equal(web2termElement.props.hideDirectoryPicker, false)
  assert.equal(web2termElement.props.posix, false)
  assert.equal(web2termElement.props.remote, true)
})
