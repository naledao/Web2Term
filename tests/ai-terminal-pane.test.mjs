// Offline unit tests for unified AiTerminalPane rendering, state cleanup, and MountedAiTerminalPane delegation.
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

function createHookHarness() {
  let slots = []
  let cleanups = []
  let index = 0
  let pendingEffects = []

  const depsChanged = (prev, next) => {
    if (!prev || !next || prev.length !== next.length) return true
    for (let i = 0; i < prev.length; i += 1) {
      if (!Object.is(prev[i], next[i])) return true
    }
    return false
  }

  const hooks = {
    useState(initial) {
      const slot = index++
      if (slot >= slots.length) {
        slots.push(typeof initial === 'function' ? initial() : initial)
      }
      const setState = (next) => {
        slots[slot] = typeof next === 'function' ? next(slots[slot]) : next
      }
      return [slots[slot], setState]
    },
    useRef(initial) {
      const slot = index++
      if (slot >= slots.length) slots.push({ current: initial })
      return slots[slot]
    },
    useMemo(fn, deps) {
      const slot = index++
      const entry = slots[slot]
      if (!entry || depsChanged(entry.deps, deps)) {
        const value = fn()
        slots[slot] = { value, deps }
        return value
      }
      return entry.value
    },
    useCallback(fn, deps) {
      return hooks.useMemo(() => fn, deps)
    },
    useEffect(fn, deps) {
      const slot = index++
      const entry = slots[slot]
      if (!entry || depsChanged(entry.deps, deps)) {
        slots[slot] = { deps }
        pendingEffects.push({ slot, fn })
      }
    }
  }

  return {
    hooks,
    render(component, props) {
      index = 0
      pendingEffects = []
      const tree = component(props)
      const effects = pendingEffects
      pendingEffects = []
      for (const effect of effects) {
        if (typeof cleanups[effect.slot] === 'function') cleanups[effect.slot]()
        cleanups[effect.slot] = effect.fn()
      }
      return tree
    },
    unmount() {
      for (const cleanup of cleanups) {
        if (typeof cleanup === 'function') cleanup()
      }
      slots = []
      cleanups = []
    }
  }
}

function findAll(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const item of node) findAll(item, predicate, out)
    return out
  }
  if (predicate(node)) out.push(node)
  if (node.props && 'children' in node.props) findAll(node.props.children, predicate, out)
  return out
}

const jsxRuntime = {
  jsx: (type, props) => ({ type, props }),
  jsxs: (type, props) => ({ type, props }),
  Fragment: Symbol('Fragment')
}

const currentExecutionModule = loadTs('../src/renderer/src/components/CurrentExecutionCard.tsx', {
  react: createHookHarness().hooks,
  'react/jsx-runtime': jsxRuntime
})

const SshTerminalLocation = function SshTerminalLocation() { return null }
const TerminalActionsMenu = function TerminalActionsMenu() { return null }
const TerminalCommandInput = function TerminalCommandInput() { return null }
const TerminalTranscript = function TerminalTranscript() { return null }
const fakeHistory = { observe() {}, remember() {}, snapshot: () => [] }

function loadPaneModule(apiOverrides = {}) {
  const harness = createHookHarness()
  const apiCalls = []
  const mod = loadTs(
    '../src/renderer/src/components/AiTerminalPane.tsx',
    {
      react: harness.hooks,
      'react/jsx-runtime': jsxRuntime,
      '../terminal-command-history': { terminalCommandHistory: () => fakeHistory },
      './CurrentExecutionCard': currentExecutionModule,
      './SshTerminalLocation': { default: SshTerminalLocation },
      './TerminalActionsMenu': { default: TerminalActionsMenu },
      './TerminalCommandInput': { default: TerminalCommandInput },
      './TerminalTranscript': { default: TerminalTranscript },
      './AiTerminalPane.css': {}
    },
    {
      window: {
        api: {
          selectDirectory: async () => '/picked',
          setMountedTerminalCwd: async (...args) => { apiCalls.push(['setCwd', ...args]); return { terminals: [], multiTerminal: false } },
          sendMountedTerminalInput: async (...args) => { apiCalls.push(['sendInput', ...args]) },
          interruptMountedTerminal: async (...args) => { apiCalls.push(['interrupt', ...args]) },
          reconnectMountedTerminal: async (...args) => { apiCalls.push(['reconnect', ...args]); return { terminals: [], multiTerminal: false } },
          resetMountedTerminal: async (...args) => { apiCalls.push(['reset', ...args]); return { terminals: [], multiTerminal: false } },
          closeWeb2termMountedTerminal: async (...args) => { apiCalls.push(['closeWeb2term', ...args]); return { terminals: [], multiTerminal: false } },
          removeMountedTerminal: async (...args) => { apiCalls.push(['remove', ...args]); return { terminals: [], multiTerminal: false } },
          setMountedTerminalSendDelay: async (id, seconds) => {
            apiCalls.push(['setSendDelay', id, seconds])
            return { terminals: [{ id, sendDelaySeconds: seconds }], multiTerminal: true }
          },
          ...apiOverrides
        }
      }
    }
  )
  return { ...mod, harness, apiCalls }
}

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
    sendDelaySeconds: 9,
    lines: [],
    ...overrides
  }
}

test('formatAiTerminalDisplay formats local, ssh (connected/connecting/disconnected), and web2term headers consistently', () => {
  const { formatAiTerminalDisplay } = loadPaneModule()

  const local = formatAiTerminalDisplay({
    mode: 'local',
    connected: true,
    shellLabel: 'PowerShell'
  })
  assert.equal(local.title, '本机 · PowerShell')
  assert.equal(local.titleTooltip, undefined)
  assert.equal(local.emptyMessage, '还没有输出。在下面直接输入命令，或让模型在这里执行。')
  assert.equal(local.inputPlaceholder, '输入或粘贴命令，回车执行，Shift+回车换行')

  const sshConnecting = formatAiTerminalDisplay({
    mode: 'ssh',
    connected: false,
    reconnecting: true,
    label: 'prod-box',
    target: 'root@10.0.0.1:22',
    message: ''
  })
  assert.equal(sshConnecting.title, 'prod-box')
  assert.equal(sshConnecting.titleTooltip, 'root@10.0.0.1:22')
  assert.equal(sshConnecting.emptyMessage, '正在连接…')
  assert.equal(sshConnecting.inputPlaceholder, '尚未连接')

  const sshDisconnected = formatAiTerminalDisplay({
    mode: 'ssh',
    connected: false,
    reconnecting: false,
    label: 'prod-box',
    target: 'root@10.0.0.1:22',
    message: ''
  })
  assert.equal(sshDisconnected.emptyMessage, '终端未连接，请通过“终端操作 → 重新连接”恢复会话。')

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

test('AiTerminalPane renders unified structure, guards disconnected edits, cleans up cwdDraft, and supports retryable pending files', async () => {
  const { default: AiTerminalPane, harness } = loadPaneModule()
  const cwdChanges = []
  const menuActions = []

  const baseProps = {
    terminalId: 't2',
    isPrimary: false,
    showTerminalBadge: true,
    mode: 'ssh',
    title: 'build-srv',
    titleTooltip: 'ubuntu@10.0.0.2:22',
    status: 'disconnected',
    running: false,
    cwd: '/srv/app',
    ptyCwd: '/home/ubuntu',
    message: '',
    connected: false,
    reconnecting: false,
    resetDisabled: false,
    closeDisabled: true,
    posix: true,
    remote: true,
    active: true,
    visible: true,
    panelId: 'ai-terminal-panel-s1-t2',
    labelledBy: 'ai-terminal-tab-s1-t2',
    actionsVisible: true,
    hideClose: true,
    hideDirectoryPicker: true,
    allowEditDirectory: true,
    sendDelaySeconds: 9,
    lines: [],
    emptyMessage: '终端未连接，请通过“终端操作 → 重新连接”恢复会话。',
    inputLabel: '向 AI 终端 t2 输入命令',
    inputPlaceholder: '尚未连接',
    commandHistory: fakeHistory,
    currentExecution: null,
    pendingExecutions: [{
      messageId: 'm1',
      conversationId: 'c1',
      command: 'read_files: README.md',
      kind: 'read_files',
      fileRequest: null,
      deliveryStatus: 'failed',
      description: '读取 README',
      timeoutSeconds: 60,
      status: 'done',
      exitCode: 0,
      output: '',
      createdAt: 1,
      startedAt: 1,
      finishedAt: 2,
      targetLabel: 't2 · build-srv'
    }],
    onPreviewCommand: () => {},
    onRunExecution: () => {},
    onSkipExecution: () => {},
    onChangeCwd: (path) => { cwdChanges.push(path) },
    onSubmitCommand: () => {},
    onInterrupt: () => {},
    onAction: (action) => { menuActions.push(action) }
  }

  let tree = harness.render(AiTerminalPane, baseProps)
  assert.equal(tree.props.id, 'ai-terminal-panel-s1-t2')
  assert.equal(tree.props.role, 'tabpanel')
  assert.equal(tree.props['aria-labelledby'], 'ai-terminal-tab-s1-t2')
  assert.equal(tree.props['data-terminal-secondary'], true)
  assert.equal(tree.props.hidden, false)

  // Multi-terminal header omits ID/title already shown in the switcher tab, keeping status text.
  const metaHeader = findAll(tree, n => n.props?.className === 'terminal-pane__meta')[0]
  assert.equal(findAll(metaHeader, n => n.props?.className === 'mounted-terminal-badge').length, 0)
  assert.equal(findAll(metaHeader, n => n.props?.className === 'terminal-pane__id').length, 0)
  assert.equal(findAll(metaHeader, n => typeof n.props?.className === 'string' && n.props.className.includes('mounted-terminal-status'))[0].props.children, '未连接')

  // Multi-terminal running state shows the running badge alongside status.
  const runningTree = harness.render(AiTerminalPane, { ...baseProps, connected: true, status: 'connected', running: true })
  const runningMeta = findAll(runningTree, n => n.props?.className === 'terminal-pane__meta')[0]
  assert.equal(findAll(runningMeta, n => n.props?.className === 'badge' && n.props.children === '执行中').length, 1)

  // SSH directory picker hides duplicate title in multi-terminal mode and keeps it in single-terminal mode.
  const sshMultiTree = harness.render(AiTerminalPane, { ...baseProps, useSshDirectoryPicker: true, showTerminalBadge: true })
  assert.equal(findAll(sshMultiTree, n => n.type === SshTerminalLocation)[0].props.hideTitle, true)
  const sshSingleTree = harness.render(AiTerminalPane, { ...baseProps, useSshDirectoryPicker: true, showTerminalBadge: false })
  assert.equal(findAll(sshSingleTree, n => n.type === SshTerminalLocation)[0].props.hideTitle, false)

  // Pending read_files with failed delivery renders "回传失败" + "重试回传" identically to primary.
  const buttons = findAll(tree, n => n.type === 'button')
  assert.ok(buttons.some(b => b.props.children === '重试回传'))

  // Disconnected SSH ignores menu edit-directory action.
  const menu = findAll(tree, n => n.type === TerminalActionsMenu)[0]
  menu.props.onAction('edit-directory')
  tree = harness.render(AiTerminalPane, baseProps)
  assert.equal(findAll(tree, n => n.type === 'form' && n.props.className === 'terminal-pane__cwd-form').length, 0)

  // Connected SSH opens inline cwdDraft, submits trimmed new path, and closes on disconnect.
  const connectedProps = { ...baseProps, connected: true, status: 'connected' }
  tree = harness.render(AiTerminalPane, connectedProps)
  findAll(tree, n => n.type === TerminalActionsMenu)[0].props.onAction('edit-directory')
  tree = harness.render(AiTerminalPane, connectedProps)
  const form = findAll(tree, n => n.type === 'form' && n.props.className === 'terminal-pane__cwd-form')[0]
  assert.ok(form, 'inline cwd form opens when connected')
  const input = findAll(form, n => n.type === 'input')[0]
  input.props.onChange({ target: { value: '  /srv/next  ' } })
  tree = harness.render(AiTerminalPane, connectedProps)
  findAll(tree, n => n.type === 'form' && n.props.className === 'terminal-pane__cwd-form')[0]
    .props.onSubmit({ preventDefault() {} })
  assert.deepEqual(cwdChanges, ['/srv/next'])

  // Open again, then disconnect: effect must clear stale cwdDraft.
  tree = harness.render(AiTerminalPane, connectedProps)
  findAll(tree, n => n.type === TerminalActionsMenu)[0].props.onAction('edit-directory')
  tree = harness.render(AiTerminalPane, connectedProps)
  assert.equal(findAll(tree, n => n.type === 'form' && n.props.className === 'terminal-pane__cwd-form').length, 1)
  tree = harness.render(AiTerminalPane, { ...connectedProps, connected: false, status: 'disconnected' })
  tree = harness.render(AiTerminalPane, { ...connectedProps, connected: false, status: 'disconnected' })
  assert.equal(findAll(tree, n => n.type === 'form' && n.props.className === 'terminal-pane__cwd-form').length, 0)

  // Local directory picker triggers window.api.selectDirectory -> onChangeCwd.
  const localProps = { ...connectedProps, isPrimary: true, showTerminalBadge: false, mode: 'local', cwd: 'C:\\repo', remote: false, posix: false }
  tree = harness.render(AiTerminalPane, localProps)
  assert.equal(tree.props['data-terminal-secondary'], undefined)
  assert.equal(tree.props.role, undefined)
  const singleMeta = findAll(tree, n => n.props?.className === 'terminal-pane__meta')[0]
  assert.equal(findAll(singleMeta, n => n.props?.className === 'terminal-pane__id')[0].props.children, 'build-srv')
  assert.equal(findAll(singleMeta, n => n.props?.className === 'terminal-pane__title-row').length, 0)
  assert.equal(findAll(singleMeta, n => typeof n.props?.className === 'string' && n.props.className.includes('mounted-terminal-status')).length, 0)
  findAll(tree, n => n.type === TerminalActionsMenu)[0].props.onAction('directory')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(cwdChanges, ['/srv/next', '/picked'])

  // Non-directory menu actions forward to onAction.
  findAll(tree, n => n.type === TerminalActionsMenu)[0].props.onAction('reset')
  assert.deepEqual(menuActions, ['reset'])

  harness.unmount()
})

test('MountedAiTerminalPane keeps stable onSendDelayChange, isolates lifecycle busy from interrupt, and preserves ssh empty enter', async () => {
  let resolveReset
  const { default: AiTerminalPane, MountedAiTerminalPane, harness, apiCalls } = loadPaneModule({
    resetMountedTerminal: (id) => {
      apiCalls.push(['reset', id])
      return new Promise(resolve => { resolveReset = resolve })
    }
  })

  const updatedStates = []
  const localTerminal = makeMountedSummary({ id: 't2', kind: 'local', sendDelaySeconds: 9 })
  const props = {
    sessionId: 's1',
    terminal: localTerminal,
    active: true,
    visible: true,
    panelId: 'ai-terminal-panel-s1-t2',
    labelledBy: 'ai-terminal-tab-s1-t2',
    actionsVisible: true,
    currentExecution: null,
    pendingExecutions: [],
    onPreviewCommand: () => {},
    onRunExecution: () => {},
    onSkipExecution: () => {},
    onMountedTerminalsChanged: (next) => updatedStates.push(next)
  }

  const first = harness.render(MountedAiTerminalPane, props)
  const second = harness.render(MountedAiTerminalPane, { ...props, terminal: { ...localTerminal, lines: [{ kind: 'output', text: 'hi' }] } })
  assert.equal(first.type, AiTerminalPane)
  assert.equal(first.props.onSendDelayChange, second.props.onSendDelayChange, 'onSendDelayChange stays referentially stable across output updates')

  // Save sendDelaySeconds updates state via callback.
  await first.props.onSendDelayChange(15)
  assert.deepEqual(apiCalls.slice(0, 1), [['setSendDelay', 't2', 15]])
  assert.equal(updatedStates.length, 1)

  // Local whitespace-only input is skipped.
  first.props.onSubmitCommand('   ')
  assert.equal(apiCalls.filter(c => c[0] === 'sendInput').length, 0)

  // Lifecycle busy locks duplicate reset, but interrupt still executes immediately.
  first.props.onAction('reset')
  const whileBusy = harness.render(MountedAiTerminalPane, props)
  assert.equal(whileBusy.props.removeDisabled, true)
  whileBusy.props.onAction('reset')
  whileBusy.props.onInterrupt()
  assert.deepEqual(apiCalls.filter(c => c[0] === 'reset'), [['reset', 't2']])
  assert.deepEqual(apiCalls.filter(c => c[0] === 'interrupt'), [['interrupt', 't2']])
  resolveReset({ terminals: [localTerminal], multiTerminal: true })
  await Promise.resolve()

  // SSH empty enter is forwarded to interactive PTY.
  const sshTerminal = makeMountedSummary({
    id: 't3',
    kind: 'ssh',
    label: 'build-srv',
    target: 'ubuntu@10.0.0.2:22',
    cwd: '/srv/app',
    shellKind: 'posix',
    status: 'connected'
  })
  const sshEl = harness.render(MountedAiTerminalPane, { ...props, terminal: sshTerminal })
  sshEl.props.onSubmitCommand('')
  assert.deepEqual(apiCalls.filter(c => c[0] === 'sendInput'), [['sendInput', 't3', '']])

  harness.unmount()
})

test('SshTerminalLocation omits title when hideTitle is true and keeps it by default', () => {
  const SshDirectoryPicker = function SshDirectoryPicker() { return null }
  const { default: RealSshTerminalLocation } = loadTs('../src/renderer/src/components/SshTerminalLocation.tsx', {
    'react/jsx-runtime': jsxRuntime,
    './SshDirectoryPicker': { default: SshDirectoryPicker }
  })

  const base = {
    name: 'prod-box',
    target: 'root@10.0.0.1:22',
    cwd: '/root',
    connected: true,
    canEdit: true,
    editing: false,
    onEdit: () => {},
    onPick: () => {}
  }

  const single = RealSshTerminalLocation(base)
  assert.equal(findAll(single, n => n.props?.className === 'terminal-pane__id')[0].props.children, 'prod-box')
  assert.equal(findAll(single, n => n.props?.className === 'terminal-pane__title-row').length, 0)

  const multi = RealSshTerminalLocation({
    ...base,
    hideTitle: true,
    trailing: jsxRuntime.jsx('span', { className: 'mounted-terminal-status', children: '已连接' })
  })
  assert.equal(findAll(multi, n => n.props?.className === 'terminal-pane__id').length, 0)
  assert.equal(findAll(multi, n => n.props?.className === 'terminal-pane__title-row').length, 1)

  const multiNoStatus = RealSshTerminalLocation({ ...base, hideTitle: true })
  assert.equal(findAll(multiNoStatus, n => n.props?.className === 'terminal-pane__id').length, 0)
  assert.equal(findAll(multiNoStatus, n => n.props?.className === 'terminal-pane__title-row').length, 0)
})
