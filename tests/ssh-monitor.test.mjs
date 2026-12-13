// User-run offline regressions: node --test tests/ssh-monitor.test.mjs
// No SSH server, Python interpreter or Electron process needed.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const read = name => readFileSync(new URL('../src/main/' + name, import.meta.url), 'utf8')
const sampler = read('ssh-monitor/sampler.py')
const compiled = new Script(ts.transpileModule(read('ssh-monitor.ts'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText)

function fixture() {
  const exports = {}, timers = new Set(), channels = []
  compiled.runInNewContext({
    exports, Buffer, Error,
    require(name) {
      assert.equal(name, './ssh-monitor/sampler.py?raw')
      return { default: sampler }
    },
    setTimeout(callback) { timers.add(callback); return callback },
    clearTimeout(callback) { timers.delete(callback) }
  })
  const client = { exec(command, open) {
    const stream = Object.assign(new EventEmitter(), {
      command, stderr: Object.assign(new EventEmitter(), { resume() {} }), writes: [], closed: false,
      open() { open(null, stream) },
      write(data) { this.writes.push(data) },
      end() { this.ended = true },
      close() { this.closed = true; this.emit('close') },
      reply(text) { this.emit('data', Buffer.from(text)) }
    })
    channels.push(stream)
  } }
  return { monitor: new exports.SshMonitor(), parse: exports.parseMonitorSample, timers, client, channels }
}

const data = {
  cpu: 33.1, cores: 32, memoryTotal: 8000, memoryUsed: 2000, processCount: 400, nvidiaError: false,
  gpus: [
    { id: 'GPU 0', name: 'A100', util: 0, used: 100, total: 200 },
    { id: 'AMD 1', name: 'AMD', util: 95, used: null, total: null }
  ],
  processes: [{ pid: 4, name: 'worker', cpu: 202.5, rss: 900, vram: null }]
}
const frame = 'W2T-MON ' + JSON.stringify(data) + '\n'

test('one channel, one read at a time, handles a login banner and fragmented frames', async () => {
  const { monitor, client, channels, timers } = fixture()
  const first = monitor.read(client, 'run')
  const [channel] = channels
  channel.open()
  assert.ok(channel.command.includes('read(' + Buffer.byteLength(sampler) + ')'))
  assert.deepEqual(channel.writes, [sampler + 'next\n'])
  await assert.rejects(monitor.read(client, 'run'), /正在读取/)
  channel.reply('welcome!\n' + frame.slice(0, 4))
  channel.reply(frame.slice(4, -1))
  channel.reply('\n')
  assert.deepEqual(JSON.parse(JSON.stringify(await first)), data)
  const second = monitor.read(client, 'run')
  assert.equal(channels.length, 1)
  assert.equal(channel.writes[1], 'next\n')
  channel.reply(frame)
  await second
  assert.equal(timers.size, 1)
  ;[...timers][0]()
  assert.ok(channel.closed && channel.ended)
  assert.equal(timers.size, 0)
})

test('replacing a pending request closes a late channel and ignores stale stops', async () => {
  const { monitor, client, channels } = fixture()
  const first = monitor.read(client, 'old')
  const next = monitor.read(client, 'new')
  await assert.rejects(first, /已停止/)
  channels[0].open()
  assert.ok(channels[0].closed)
  assert.deepEqual(channels[0].writes, [])
  channels[1].open()
  monitor.stop('old')
  assert.equal(channels[1].closed, false)
  monitor.stop()
  await assert.rejects(next, /已停止/)
  assert.ok(channels[1].closed)
})

test('timeouts, unavailable Python and invalid frames end only the monitor', async () => {
  for (const [act, message] of [
    [(_channel, timers) => [...timers][0](), /超时/],
    [channel => channel.emit('close', 127), /python3/],
    [channel => channel.emit('close', 72), /Linux/],
    [channel => channel.reply('W2T-MON {bad}\n'), /无效/],
    [channel => channel.reply('x'.repeat(128 * 1024 + 1)), /无效/]
  ]) {
    const { monitor, client, channels, timers } = fixture()
    const result = monitor.read(client, 'test')
    channels[0].open()
    act(channels[0], timers)
    await assert.rejects(result, message)
    assert.equal(timers.size, 0)
    assert.ok(channels[0].closed)
  }
})

test('remote input is bounded, excludes extra fields and preserves unavailable readings', () => {
  const { parse } = fixture()
  const result = parse(JSON.stringify({ ...data, extra: 'ignored', cpu: null,
    processes: [{ ...data.processes[0], name: 'foo\nbar', cmd: 'ignored' }] }))
  assert.equal(result.cpu, null)
  assert.equal(result.extra, undefined)
  assert.equal(result.processes[0].cmd, undefined)
  assert.equal(result.processes[0].name, 'foo bar')
  for (const invalid of [{ cpu: 101 }, { memoryUsed: 8001 }, { processes: Array(61).fill(data.processes[0]) },
    { gpus: [{ ...data.gpus[0], util: '0' }] }]) {
    assert.throws(() => parse(JSON.stringify({ ...data, ...invalid })))
  }
})

test('main window visibility events and monitor IPC handlers isolate connections and report windowVisible', async () => {
  const indexSource = read('index.ts')
  const ast = ts.createSourceFile('index.ts', indexSource, ts.ScriptTarget.ES2022, true)
  const workspaceStateNode = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'workspaceState')
  assert.ok(workspaceStateNode)
  const createWindowNode = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'createManagerWindow')
  assert.ok(createWindowNode)
  const createWindowText = createWindowNode.getText(ast)
  for (const event of ['hide', 'show', 'minimize', 'restore']) {
    assert.ok(createWindowText.includes(`window.on('${event}', broadcastWorkspaceState)`), `missing ${event} listener`)
  }
  assert.ok(createWindowText.includes('backgroundThrottling: false'))

  const windowState = { destroyed: false, visible: false, minimized: false }
  const stateFn = new Script(ts.transpileModule(`${workspaceStateNode.getText(ast)}; workspaceState`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 }
  }).outputText).runInNewContext({
    currentSessionId: 's1',
    workspaceOpenSshDialog: false,
    managerWindow: {
      isDestroyed: () => windowState.destroyed,
      isVisible: () => windowState.visible,
      isMinimized: () => windowState.minimized
    }
  })
  assert.equal(stateFn().windowVisible, false)
  windowState.visible = true
  assert.equal(stateFn().windowVisible, true)
  windowState.minimized = true
  assert.equal(stateFn().windowVisible, false)
  windowState.minimized = false
  assert.equal(stateFn().windowVisible, true)
  windowState.destroyed = true
  assert.equal(stateFn().windowVisible, false)
  windowState.destroyed = false
  windowState.visible = false
  assert.equal(stateFn().windowVisible, false)

  const registrations = []
  function visit(node) {
    if (ts.isCallExpression(node) && ['ipcMain.handle', 'ipcMain.on'].includes(node.expression.getText(ast)) &&
        ['IpcChannels.sshMonitorRead', 'IpcChannels.sshMonitorStop'].includes(node.arguments[0]?.getText(ast))) {
      registrations.push(node.getText(ast))
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
  assert.equal(registrations.length, 2)

  const handlers = new Map(), calls = []
  let activeState = { status: 'connected', hostId: 'host-a', connectionId: 'conn-1' }
  const runtime = {
    id: 's1',
    ssh: {
      getState: () => activeState,
      readMonitor: async req => {
        calls.push(['read', req])
        if (req.connectionId !== activeState.connectionId) throw new Error('SSH 主机已断开或切换')
        return data
      },
      stopMonitor: req => calls.push(['stop', req])
    }
  }
  new Script(ts.transpileModule(registrations.join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 }
  }).outputText).runInNewContext({
    IpcChannels: { sshMonitorRead: 'read', sshMonitorStop: 'stop' },
    ipcMain: { handle: (name, fn) => handlers.set(name, fn), on: (name, fn) => handlers.set(name, fn) },
    runtimeForEvent: () => runtime,
    isManagerEvent: () => true,
    runtimes: new Map([['s1', runtime]])
  })

  const badReq = await handlers.get('read')({}, { sessionId: 's1', hostId: 'host-a', monitorId: 'm1' })
  assert.match(badReq.error, /会话已变化/)
  assert.equal(calls.length, 0)
  const goodReq = await handlers.get('read')({}, { sessionId: 's1', hostId: 'host-a', connectionId: 'conn-1', monitorId: 'm1' })
  assert.deepEqual(goodReq.sample, data)
  const inFlight = handlers.get('read')({}, { sessionId: 's1', hostId: 'host-a', connectionId: 'conn-1', monitorId: 'm1' })
  activeState = { ...activeState, connectionId: 'conn-2' }
  assert.match((await inFlight).error, /断开或切换/)
  const staleReq = await handlers.get('read')({}, { sessionId: 's1', hostId: 'host-a', connectionId: 'conn-old', monitorId: 'm1' })
  assert.match(staleReq.error, /断开或切换/)
  handlers.get('stop')({}, { sessionId: 's1', hostId: 'host-a', monitorId: 'm1' })
  handlers.get('stop')({}, { sessionId: 's1', hostId: 'host-a', connectionId: 'conn-1', monitorId: 'm1' })
  assert.deepEqual(calls.filter(c => c[0] === 'stop'), [['stop', { sessionId: 's1', hostId: 'host-a', connectionId: 'conn-1', monitorId: 'm1' }]])
})

test('SshTaskManager pauses on hide, preserves manual pause, clears history on retry and distinguishes VRAM query errors', async () => {
  const jsx = (type, props) => ({ type, props })
  const Fragment = ({ children }) => children
  const instances = new Map()
  let current = null, stateCursor = 0, effectCursor = 0, dirty = false
  const react = {
    memo: component => component,
    useState(initial) {
      const instance = current, index = stateCursor++
      if (!(index in instance.states)) {
        instance.states[index] = typeof initial === 'function' ? initial() : initial
      }
      return [instance.states[index], next => {
        const value = typeof next === 'function' ? next(instance.states[index]) : next
        if (!Object.is(instance.states[index], value)) {
          instance.states[index] = value
          dirty = true
        }
      }]
    },
    useEffect(fn, deps) {
      const instance = current, index = effectCursor++
      instance.pendingEffects.push({ index, fn, deps })
    }
  }

  let timerSeq = 0, uuidSeq = 0
  const timers = new Map(), docListeners = new Map(), readQueue = [], stopCalls = []
  const documentObj = {
    hidden: false,
    addEventListener(name, fn) { docListeners.set(name, fn) },
    removeEventListener(name, fn) { if (docListeners.get(name) === fn) docListeners.delete(name) }
  }
  const windowObj = {
    setTimeout(fn) { const id = ++timerSeq; timers.set(id, fn); return id },
    clearTimeout(id) { timers.delete(id) },
    api: {
      readSshMonitor(req) {
        return new Promise((resolve, reject) => readQueue.push({ req, resolve, reject }))
      },
      stopSshMonitor(req) { stopCalls.push(req) }
    }
  }
  const exports = {}
  const componentCode = readFileSync(new URL('../src/renderer/src/components/SshTaskManager.tsx', import.meta.url), 'utf8')
  new Script(ts.transpileModule(componentCode, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX }
  }).outputText).runInNewContext({
    exports,
    window: windowObj,
    document: documentObj,
    crypto: { randomUUID: () => `mon-${++uuidSeq}` },
    performance: { now: () => 100 },
    Date,
    Math,
    Number,
    require(name) {
      if (name === 'react') return react
      if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment }
      if (name.endsWith('.css')) return {}
      assert.fail(`unexpected import: ${name}`)
    }
  })

  const SshTaskManager = exports.default
  function renderNode(node, path, seen, pending) {
    if (!node || typeof node !== 'object') return node
    if (Array.isArray(node)) return node.map((child, idx) => renderNode(child, `${path}[${idx}]`, seen, pending))
    if (typeof node.type === 'function') {
      if (node.type === Fragment) return renderNode(node.props?.children, path, seen, pending)
      const key = node.props?.key !== undefined ? `${path}:${node.props.key}` : path
      seen.add(key)
      let inst = instances.get(key)
      if (!inst) { inst = { states: [], effects: [], pendingEffects: [] }; instances.set(key, inst) }
      inst.pendingEffects = []
      current = inst; stateCursor = 0; effectCursor = 0
      const out = node.type(node.props)
      for (const eff of inst.pendingEffects) pending.push({ inst, ...eff })
      return renderNode(out, key, seen, pending)
    }
    if (node.props?.children !== undefined) {
      return { ...node, props: { ...node.props, children: renderNode(node.props.children, path, seen, pending) } }
    }
    return node
  }

  let latestProps = null, tree = null
  function mountOrRender(props = latestProps) {
    latestProps = props
    for (let pass = 0; pass < 10; pass++) {
      dirty = false
      const seen = new Set(), pending = []
      tree = renderNode({ type: SshTaskManager, props }, 'root', seen, pending)
      for (const [key, inst] of [...instances.entries()]) {
        if (!seen.has(key)) {
          for (const eff of inst.effects) eff.cleanup?.()
          instances.delete(key)
        }
      }
      for (const { inst, index, fn, deps } of pending) {
        const prev = inst.effects[index]
        const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, i) => !Object.is(d, prev.deps[i]))
        if (changed) {
          prev?.cleanup?.()
          const cleanup = fn()
          inst.effects[index] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined }
        }
      }
      if (!dirty) break
    }
    return tree
  }

  const findAll = (node, pred) => {
    if (!node || typeof node !== 'object') return []
    if (Array.isArray(node)) return node.flatMap(n => findAll(n, pred))
    return [...(pred(node) ? [node] : []), ...findAll(node.props?.children, pred)]
  }
  const textOf = node => {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(textOf).join('')
    return typeof node === 'object' ? textOf(node.props?.children) : ''
  }
  const runNextTimer = () => {
    const [id, fn] = timers.entries().next().value
    timers.delete(id)
    fn()
  }
  const flushAsync = async () => {
    await new Promise(resolve => setImmediate(resolve))
    mountOrRender()
  }

  const baseProps = { sessionId: 's1', hostId: 'h1', connectionId: 'conn-1', name: 'host', target: 'host:22', status: 'connected', visible: true }
  mountOrRender(baseProps)
  assert.equal(timers.size, 1)
  runNextTimer()
  assert.equal(readQueue.length, 1)
  assert.equal(readQueue[0].req.connectionId, 'conn-1')
  readQueue.shift().resolve({ sample: { ...data, cpu: 25, nvidiaError: false, processes: [{ pid: 1, name: 'old-proc', cpu: 50, rss: 100, vram: null }] } })
  await flushAsync()
  assert.ok(textOf(tree).includes('old-proc'))
  assert.equal(timers.size, 1)

  // Hiding (minimized / tray / modal / tab switch / collapsed) clears timers & releases monitor channel.
  mountOrRender({ ...baseProps, visible: false })
  assert.equal(timers.size, 0)
  assert.equal(stopCalls.length, 1)
  assert.equal(stopCalls[0].connectionId, 'conn-1')

  // Restoring visibility starts exactly one poll round.
  mountOrRender({ ...baseProps, visible: true })
  assert.equal(timers.size, 1)

  // Manual pause is preserved across visibility hide -> show.
  findAll(tree, n => n.type === 'button' && textOf(n) === '暂停')[0].props.onClick()
  mountOrRender()
  assert.equal(timers.size, 0)
  mountOrRender({ ...baseProps, visible: false })
  mountOrRender({ ...baseProps, visible: true })
  assert.equal(timers.size, 0)
  assert.ok(findAll(tree, n => n.type === 'button' && textOf(n) === '继续').length === 1)

  // Resume, trigger error, then retry clears old history before first new sample arrives.
  findAll(tree, n => n.type === 'button' && textOf(n) === '继续')[0].props.onClick()
  mountOrRender()
  assert.equal(timers.size, 1)
  runNextTimer()
  readQueue.shift().resolve({ error: '读取远程资源超时，请重试。' })
  await flushAsync()
  assert.ok(textOf(tree).includes('当前显示上次采集的数据。'))

  findAll(tree, n => n.type === 'button' && textOf(n) === '重试')[0].props.onClick()
  mountOrRender()
  assert.ok(!textOf(tree).includes('old-proc'))
  assert.ok(textOf(tree).includes('正在读取远程主机的资源占用…'))
  assert.equal(timers.size, 1)
  runNextTimer()
  readQueue.shift().resolve({ sample: {
    cpu: 60, cores: 8, memoryTotal: 8000, memoryUsed: 4000, processCount: 1, nvidiaError: true,
    gpus: [{ id: 'GPU 0', name: 'A100', util: 40, used: 100, total: 200 }],
    processes: [{ pid: 2, name: 'new-proc', cpu: 60, rss: 200, vram: null }]
  } })
  await flushAsync()
  assert.ok(textOf(tree).includes('new-proc'))
  assert.ok(!textOf(tree).includes('old-proc'))
  const cpuPolygon = findAll(tree, n => n.type === 'polyline')[0].props.points
  assert.equal(cpuPolygon.split(' ').length, 1, 'new trend chart does not mix in pre-retry samples')

  // VRAM sort with nvidiaError=true keeps GPU metrics & error notice without claiming no processes detected.
  findAll(tree, n => n.type === 'button' && textOf(n).startsWith('显存'))[0].props.onClick()
  mountOrRender()
  assert.ok(textOf(tree).includes('nvidia-smi 查询失败或超时'))
  assert.ok(!textOf(tree).includes('未检测到可读取显存占用的 NVIDIA 计算进程。'))

  // When compute query succeeds with zero processes (nvidiaError=false), show empty state.
  runNextTimer()
  readQueue.shift().resolve({ sample: {
    cpu: 60, cores: 8, memoryTotal: 8000, memoryUsed: 4000, processCount: 1, nvidiaError: false,
    gpus: [{ id: 'GPU 0', name: 'A100', util: 40, used: 100, total: 200 }],
    processes: [{ pid: 2, name: 'new-proc', cpu: 60, rss: 200, vram: null }]
  } })
  await flushAsync()
  assert.ok(textOf(tree).includes('未检测到可读取显存占用的 NVIDIA 计算进程。'))
})
