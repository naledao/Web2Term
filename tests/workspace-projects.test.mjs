import { progressVmModules } from './fixtures/progress-vm-modules.mjs'
// User-run offline regressions. No Electron launch or network.
// Run: node --test tests/workspace-projects.test.mjs
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve, win32 } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { Script } from 'node:vm'
import * as jsxRuntime from 'react/jsx-runtime'
import ts from 'typescript'

const require = createRequire(import.meta.url)
function load(path, overrides = {}) {
  const module = { exports: {} }
  const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  new Script(code, { filename: path }).runInNewContext({
    module, exports: module.exports, Buffer, console,
    require(name) {
      if (Object.hasOwn(progressVmModules, name)) return progressVmModules[name]
      if (Object.hasOwn(overrides, name)) return overrides[name]
      if (name.startsWith('.')) {
        const dependency = new URL(name + '.ts', new URL(path, import.meta.url))
        if (dependency.href.startsWith(new URL('../src/shared/', import.meta.url).href)) return load(dependency.href)
      }
      return require(name)
    }
  })
  return module.exports
}
const { workspaceDirectory, workspaceProjectDraft, workspaceSessionOptions } = load('../src/main/workspace-projects.ts')
const { ConversationStore } = load('../src/main/db.ts', {
  '../shared/focus-chat': load('../src/shared/focus-chat.ts'),
  './context-usage-store': load('../src/main/context-usage-store.ts', { '../shared/context-usage': load('../src/shared/context-usage.ts') }),
  './scheduled-task-store': load('../src/main/scheduled-task-store.ts'),
  './computer-action-storage': load('../src/main/computer-action-storage.ts'),
  './computer-recovery': load('../src/main/computer-recovery.ts', { '../shared/autonomous-task': load('../src/shared/autonomous-task.ts') }),
  '../shared/computer-actions': load('../src/shared/computer-actions.ts'),
  '../shared/autonomous-task': load('../src/shared/autonomous-task.ts'),
  electron: { nativeImage: {} },
  '../shared/file-requests': { parseReadFilesRequest() { throw new Error('Unexpected file request') } },
  './terminal-notes': { normalizeTerminalNotesDirectory() { throw new Error('Unexpected terminal note') } },
  './execution-recovery': { recoverInterruptedExecutions() { return 0 }, interruptRunningCommands() { return 0 } }
})
const plain = value => JSON.parse(JSON.stringify(value))
const session = (id, options = {}) => ({
  id, title: '', url: 'https://chat.deepseek.com/', conversationId: null, platformId: 'deepseek',
  paused: false, promptInjectionEnabled: true, localCwd: '', sshHostId: '', sshAttached: false,
  sshReconnect: false, sshCwd: '', sendDelaySeconds: 3, createdAt: Date.now(), ...options
})
function fixture(run) {
  const directory = mkdtempSync(join(tmpdir(), 'gpt-workspace-projects-test-'))
  const file = join(directory, 'test.db')
  let store = new ConversationStore(file)
  try { run({ directory, file, get store() { return store }, reopen() { store.close(); store = new ConversationStore(file) } }) }
  finally { store.close(); rmSync(directory, { recursive: true, force: true }) }
}

test('global chats and projects without a directory use the normal default without inheriting an active project', () => {
  const projects = [{ id: 'project-a', name: '设备管理', directory: '', createdAt: 1 }]
  assert.deepEqual(plain(workspaceSessionOptions('local', undefined, projects)), { projectId: null, localCwd: '' })
  assert.deepEqual(plain(workspaceSessionOptions('local', null, projects)), { projectId: null, localCwd: '' })
  assert.deepEqual(plain(workspaceSessionOptions('local', 'project-a', projects)), { projectId: 'project-a', localCwd: '' })
  assert.throws(() => workspaceSessionOptions('local', 'deleted', projects), /项目不存在/)
})

test('project directory applies only to new local chats and missing directories fail before creation', () => fixture(({ directory }) => {
  const project = { id: randomUUID(), name: '项目', directory, createdAt: 1 }
  assert.deepEqual(plain(workspaceSessionOptions('local', project.id, [project])), { projectId: project.id, localCwd: resolve(directory) })
  assert.deepEqual(plain(workspaceSessionOptions('ssh', project.id, [project])), { projectId: project.id, localCwd: '' })
  assert.deepEqual(plain(workspaceSessionOptions('web2term', project.id, [project])), { projectId: project.id, localCwd: '' })
  project.directory = join(directory, 'removed')
  assert.throws(() => workspaceSessionOptions('local', project.id, [project]), /项目目录不存在/)
  assert.equal(workspaceSessionOptions('web2term', project.id, [project]).localCwd, '')
  assert.equal(workspaceSessionOptions('local', null, [project]).localCwd, '')
}))

test('project input allows an optional directory and rejects invalid names, files and relative paths', () => fixture(({ directory }) => {
  assert.deepEqual(plain(workspaceProjectDraft({ name: '  面试  ', directory: '' })), { name: '面试', directory: '' })
  for (const name of ['', '  ', 'x'.repeat(121)]) assert.throws(() => workspaceProjectDraft({ name, directory: '' }), /项目名称/)
  assert.throws(() => workspaceProjectDraft({ name: 'test', directory: 'relative' }), /完整目录/)
  const file = join(directory, 'document.txt')
  writeFileSync(file, 'fixture')
  assert.throws(() => workspaceProjectDraft({ name: 'test', directory: file }), /项目目录不存在/)
}))

test('empty manually-created projects survive restart and execution-directory projects never become sidebar projects', () => fixture(context => {
  const project = context.store.saveWorkspaceProject({ name: '面试', directory: '' })
  context.store.upsert({ id: randomUUID(), title: '旧聊天', url: 'https://chat.deepseek.com/a/chat/s/old' }, {
    machineScope: 'local', hostId: 'machine', machineLabel: '本机', name: '自动目录', path: context.directory
  })
  context.reopen()
  assert.deepEqual(plain(context.store.listWorkspaceProjects()), [plain(project)])
  assert.equal(context.store.listManagedSessions().length, 0)
  assert.equal(context.store.list().length, 1)
}))

test('project membership persists independently of terminal cwd and editing a project affects only future chats', () => fixture(context => {
  const project = context.store.saveWorkspaceProject({ name: '设备管理', directory: context.directory })
  const record = session('chat-a', { projectId: project.id, localCwd: context.directory })
  context.store.upsertManagedSession(record)
  const other = join(context.directory, 'other')
  mkdirSync(other)
  context.store.upsertManagedSession({ ...record, localCwd: other })
  const edited = context.store.saveWorkspaceProject({ id: project.id, name: '设备管理新版', directory: '' })
  context.reopen()
  const restored = context.store.listManagedSessions()[0]
  assert.equal(restored.projectId, project.id)
  assert.equal(restored.localCwd, other)
  assert.equal(context.store.listWorkspaceProjects()[0].name, edited.name)
  assert.equal(workspaceSessionOptions('local', edited.id, context.store.listWorkspaceProjects()).localCwd, '')
}))

test('removing a project keeps its sessions, cwd and history, and detaches only that project', () => fixture(context => {
  const first = context.store.saveWorkspaceProject({ name: 'first', directory: context.directory })
  const second = context.store.saveWorkspaceProject({ name: 'second', directory: '' })
  context.store.upsertManagedSession(session('chat-a', { projectId: first.id, localCwd: context.directory }))
  context.store.upsertManagedSession(session('chat-b', { projectId: second.id }))
  context.store.upsert({ id: randomUUID(), title: 'history', url: 'https://chatgpt.com/c/history' })
  assert.equal(context.store.removeWorkspaceProject(first.id), true)
  context.reopen()
  const rows = context.store.listManagedSessions()
  assert.equal(rows.length, 2)
  assert.equal(rows.find(row => row.id === 'chat-a').projectId, null)
  assert.equal(rows.find(row => row.id === 'chat-a').localCwd, context.directory)
  assert.equal(rows.find(row => row.id === 'chat-b').projectId, second.id)
  assert.equal(context.store.list().length, 1)
}))

test('Gemini history titles are cleaned when saved and when read from older databases', () => fixture(context => {
  const id = '1111111111111111'
  const url = 'https://gemini.google.com/app/' + id
  const prefix = '【角色】 协助用户完成当前目标。 【工作协议】 【执行环境】 【工具目录】'
  const title = prefix + '\u2063\u2063接入 OneDrive - Google Gemini'
  const truncated = prefix + '…'

  context.store.upsert({ id, url, title })
  const db = new DatabaseSync(context.file)
  try {
    const select = db.prepare('SELECT title FROM conversations WHERE id = ?')
    assert.equal(select.get(id).title, '接入 OneDrive')
    db.prepare('UPDATE conversations SET title = ? WHERE id = ?').run(title, id)
  } finally { db.close() }

  context.reopen()
  assert.equal(context.store.conversationTitle(id), '接入 OneDrive')
  assert.equal(context.store.list()[0].title, '接入 OneDrive')

  context.store.upsertMany([{ id, url, title: truncated }])
  assert.equal(context.store.conversationTitle(id), '接入 OneDrive')

  const normal = 'OneDrive 数据上传设计'
  context.store.upsert({ id, url, title: normal })
  assert.equal(context.store.conversationTitle(id), normal)

  const unrecoverableId = '2222222222222222'
  context.store.upsert({ id: unrecoverableId, url: 'https://gemini.google.com/app/' + unrecoverableId, title: truncated })
  assert.equal(context.store.conversationTitle(unrecoverableId), '')

  const otherId = randomUUID()
  context.store.upsert({ id: otherId, url: 'https://chatgpt.com/c/' + otherId, title })
  assert.equal(context.store.conversationTitle(otherId), title)

  context.store.upsertManagedSession(session('gemini-custom', { url, conversationId: id, platformId: 'gemini', title: '手动标题' }))
  assert.equal(context.store.listManagedSessions()[0].title, '手动标题')
}))

test('legacy databases gain explicit nullable membership without changing existing session or history data', () => fixture(context => {
  context.store.upsertManagedSession(session('legacy', { localCwd: context.directory, title: '旧会话' }))
  const db = new DatabaseSync(context.file)
  try {
    db.exec('ALTER TABLE managed_sessions DROP COLUMN workspace_project_id; DROP TABLE workspace_projects;')
  } finally { db.close() }
  context.reopen()
  const restored = context.store.listManagedSessions()[0]
  assert.equal(restored.title, '旧会话')
  assert.equal(restored.localCwd, context.directory)
  assert.equal(restored.projectId, null)
  assert.deepEqual(plain(context.store.listWorkspaceProjects()), [])
}))

test('terminal wait values and automatic/custom mode survive database inserts, updates and restart', () => fixture(context => {
  context.store.upsertManagedSession(session('automatic', { sendDelaySeconds: 6, sendDelayCustomized: false }))
  context.store.upsertManagedSession(session('custom', { sendDelaySeconds: 3, sendDelayCustomized: true }))
  context.store.upsertManagedSession(session('legacy', { sendDelaySeconds: 0 }))
  context.reopen()
  let rows = new Map(context.store.listManagedSessions().map(row => [row.id, row]))
  assert.equal(rows.get('automatic').sendDelaySeconds, 6)
  assert.equal(rows.get('automatic').sendDelayCustomized, false)
  assert.equal(rows.get('custom').sendDelaySeconds, 3)
  assert.equal(rows.get('custom').sendDelayCustomized, true)
  assert.equal(rows.get('legacy').sendDelaySeconds, 0)
  assert.equal(rows.get('legacy').sendDelayCustomized, undefined)

  context.store.upsertManagedSession({ ...rows.get('automatic'), sendDelaySeconds: 0, sendDelayCustomized: true })
  context.store.upsertManagedSession({ ...rows.get('custom'), sendDelaySeconds: 6, sendDelayCustomized: false })
  context.reopen()
  rows = new Map(context.store.listManagedSessions().map(row => [row.id, row]))
  assert.equal(rows.get('automatic').sendDelaySeconds, 0)
  assert.equal(rows.get('automatic').sendDelayCustomized, true)
  assert.equal(rows.get('custom').sendDelaySeconds, 6)
  assert.equal(rows.get('custom').sendDelayCustomized, false)
}))

test('legacy databases gain a nullable wait mode without overwriting their saved wait', () => fixture(context => {
  context.store.upsertManagedSession(session('legacy', { sendDelaySeconds: 6 }))
  const db = new DatabaseSync(context.file)
  try { db.exec('ALTER TABLE managed_sessions DROP COLUMN send_delay_customized') }
  finally { db.close() }
  context.reopen()
  const restored = context.store.listManagedSessions()[0]
  assert.equal(restored.sendDelaySeconds, 6)
  assert.equal(restored.sendDelayCustomized, undefined)
}))

test('Windows directory validation normalizes spaces, Chinese characters, slashes and UNC roots', () => {
  const valid = new Set([
    'D:\\开发 目录\\示例 Project',
    'D:\\',
    '\\\\server\\share\\中文 目录'
  ])
  const { workspaceDirectory: winDirectory } = load('../src/main/workspace-projects.ts', {
    'node:path': win32,
    'node:fs': { statSync: target => ({ isDirectory: () => valid.has(win32.resolve(target)) }) }
  })
  assert.equal(winDirectory(''), '')
  assert.equal(winDirectory('   '), '')
  assert.equal(winDirectory(' D:/开发 目录/示例 Project/ '), 'D:\\开发 目录\\示例 Project')
  assert.equal(winDirectory('D:\\'), 'D:\\')
  assert.equal(winDirectory('\\\\server\\share\\中文 目录\\'), '\\\\server\\share\\中文 目录')
  assert.throws(() => winDirectory('C:relative'), /完整目录/)
  assert.throws(() => winDirectory('D:\\不存在 目录'), /项目目录不存在/)
})

test('Windows Explorer reveals only the saved project directory requested by the manager main frame', () => fixture(context => {
  const source = ts.createSourceFile('index.ts', readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8'), ts.ScriptTarget.ES2022, true)
  const isManagerDecl = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'isManagerEvent')
  const register = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'registerIpcHandlers')
  const revealStmt = register.body.statements.find(node => ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)
    && node.expression.expression.getText(source) === 'ipcMain.handle'
    && node.expression.arguments[0]?.getText(source) === 'IpcChannels.workspaceProjectReveal')
  assert.ok(isManagerDecl && revealStmt)
  const handler = revealStmt.expression.arguments[1]

  const folderWithSpaces = join(context.directory, '示例 Project 子目录')
  const editedFolder = join(context.directory, '更新 目录')
  mkdirSync(folderWithSpaces, { recursive: true })
  mkdirSync(editedFolder, { recursive: true })

  const project = context.store.saveWorkspaceProject({ name: 'Windows 示例', directory: folderWithSpaces })
  context.store.upsertManagedSession(session('local-1', { projectId: project.id, localCwd: context.directory }))
  context.store.upsertManagedSession(session('ssh-1', { projectId: project.id, sshHostId: 'host-a', sshCwd: '/srv/app' }))
  context.store.upsertManagedSession(session('w2t-1', { projectId: project.id, localCwd: '', sshCwd: '/opt/device' }))

  const shown = []
  const mainFrame = {}
  const webContents = { mainFrame }
  let destroyed = false
  const vmContext = {
    managerWindow: { isDestroyed: () => destroyed, webContents },
    store: context.store,
    workspaceDirectory,
    shell: { showItemInFolder: directory => shown.push(directory) }
  }
  const evalExpr = code => new Script(ts.transpileModule(`(${code})`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText).runInNewContext(vmContext)
  vmContext.isManagerEvent = evalExpr(isManagerDecl.getText(source))
  const reveal = evalExpr(handler.getText(source))
  const validEvent = { sender: webContents, senderFrame: mainFrame }

  reveal(validEvent, project.id)
  context.store.saveWorkspaceProject({ id: project.id, name: project.name, directory: editedFolder })
  reveal(validEvent, project.id)
  assert.deepEqual(shown, [resolve(folderWithSpaces), resolve(editedFolder)])

  assert.throws(() => reveal({ sender: webContents, senderFrame: {} }, project.id), /当前窗口/)
  assert.throws(() => reveal({ sender: { mainFrame }, senderFrame: mainFrame }, project.id), /当前窗口/)
  destroyed = true
  assert.throws(() => reveal(validEvent, project.id), /当前窗口/)
  destroyed = false
  assert.throws(() => reveal(validEvent, editedFolder), /项目已不存在/)
  assert.throws(() => reveal(validEvent, 'missing-id'), /项目已不存在/)
  assert.throws(() => reveal(validEvent, null), /项目已不存在/)

  const missingDir = join(context.directory, '已删除 目录')
  mkdirSync(missingDir)
  context.store.saveWorkspaceProject({ id: project.id, name: project.name, directory: missingDir })
  rmSync(missingDir, { recursive: true, force: true })
  assert.throws(() => reveal(validEvent, project.id), /项目目录不存在/)

  const fileProject = context.store.saveWorkspaceProject({ name: '文件检查', directory: editedFolder })
  rmSync(editedFolder, { recursive: true, force: true })
  writeFileSync(editedFolder, 'replaced-with-file')
  assert.throws(() => reveal(validEvent, fileProject.id), /项目目录不存在/)

  context.store.saveWorkspaceProject({ id: project.id, name: project.name, directory: '' })
  assert.throws(() => reveal(validEvent, project.id), /选择本机目录/)

  context.store.removeWorkspaceProject(project.id)
  assert.throws(() => reveal(validEvent, project.id), /项目已不存在/)

  assert.deepEqual(shown, [resolve(folderWithSpaces), resolve(editedFolder)])
  const afterSessions = new Map(context.store.listManagedSessions().map(item => [item.id, item]))
  assert.equal(afterSessions.size, 3)
  assert.equal(afterSessions.get('local-1').localCwd, context.directory)
  assert.equal(afterSessions.get('ssh-1').sshCwd, '/srv/app')
  assert.equal(afterSessions.get('w2t-1').sshCwd, '/opt/device')
  assert.equal(afterSessions.get('w2t-1').localCwd, '')
}))

test('preload exposes revealWorkspaceProject forwarding only the project id', () => {
  const sharedTypes = load('../src/shared/types.ts', {
    './file-requests': load('../src/shared/file-requests.ts'),
    './background-tasks': {}
  })
  const invoked = []
  let exposedApi
  const preloadCode = ts.transpileModule(readFileSync(new URL('../src/preload/index.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const deps = {
    electron: {
      contextBridge: { exposeInMainWorld(name, api) { if (name === 'api') exposedApi = api } },
      ipcRenderer: {
        invoke(channel, ...args) { invoked.push([channel, args]); return Promise.resolve() },
        on() {}, removeListener() {}, send() {}
      }
    },
    '../shared/types': sharedTypes,
    '../shared/windows-agent': load('../src/shared/windows-agent.ts')
  }
  new Script(preloadCode, { filename: 'preload/index.ts' }).runInNewContext({
    exports: {}, require: name => deps[name] ?? {}, process: { contextIsolated: true }
  })
  assert.equal(typeof exposedApi?.revealWorkspaceProject, 'function')
  exposedApi.revealWorkspaceProject('project-123')
  assert.deepEqual(invoked, [[sharedTypes.IpcChannels.workspaceProjectReveal, ['project-123']]])
})

test('sidebar project menu shows Explorer action only when directory is set and surfaces IPC errors without switching sessions', async () => {
  let stateIndex = 0
  let refIndex = 0
  const states = []
  const refs = []
  const hooks = {
    useState(init) {
      const index = stateIndex++
      if (!(index in states)) states[index] = typeof init === 'function' ? init() : init
      return [states[index], next => { states[index] = typeof next === 'function' ? next(states[index]) : next }]
    },
    useRef(init) {
      const index = refIndex++
      if (!(index in refs)) refs[index] = { current: init }
      return refs[index]
    },
    useEffect() {}
  }
  const Menu = {
    Root: props => jsxRuntime.jsx('div', { 'data-menu-root': true, children: props.children }),
    Trigger: props => jsxRuntime.jsx('button', { type: 'button', 'aria-label': props['aria-label'], children: props.children }),
    Portal: props => jsxRuntime.jsx('div', { children: props.children }),
    Positioner: props => jsxRuntime.jsx('div', { children: props.children }),
    Popup: props => jsxRuntime.jsx('div', { children: props.children }),
    Item: props => jsxRuntime.jsx('button', { role: 'menuitem', onClick: props.onClick, disabled: props.disabled, children: props.children })
  }
  const revealed = []
  const sideEffects = []
  let revealImpl = async id => { revealed.push(id) }
  const deps = {
    react: hooks,
    'react/jsx-runtime': jsxRuntime,
    '@base-ui/react/menu': { Menu },
    '@shared/platforms': { platformById: () => ({ label: 'ChatGPT' }) },
    './WorkspaceIcon': { default: () => null },
    './WorkspaceNavigation.css': {}
  }
  const exports = {}
  const code = ts.transpileModule(readFileSync(new URL('../src/renderer/src/components/WorkspaceNavigation.tsx', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX }
  }).outputText
  new Script(code, { filename: 'WorkspaceNavigation.tsx' }).runInNewContext({
    exports,
    Error,
    require: name => deps[name] ?? {},
    localStorage: { getItem: () => '{}', setItem() {} },
    window: {
      api: {
        revealWorkspaceProject: id => revealImpl(id),
        openManagedSession: () => { sideEffects.push('open'); return Promise.resolve(true) },
        renameManagedSession: () => { sideEffects.push('rename'); return Promise.resolve(true) },
        moveManagedSession: () => { sideEffects.push('move'); return Promise.resolve(true) },
        unloadManagedSessionPages: () => { sideEffects.push('unload'); return Promise.resolve() }
      }
    }
  })
  const WorkspaceNavigation = exports.default

  const textOf = node => {
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(textOf).join('')
    if (node && typeof node === 'object') return textOf(node.props?.children)
    return ''
  }
  const expand = node => {
    if (Array.isArray(node)) return node.map(expand)
    if (node && typeof node === 'object') {
      if (typeof node.type === 'function') return expand(node.type(node.props))
      if (node.props && 'children' in node.props) {
        return { ...node, props: { ...node.props, children: expand(node.props.children) } }
      }
    }
    return node
  }
  const findAll = (node, pred, out = []) => {
    if (Array.isArray(node)) { node.forEach(item => findAll(item, pred, out)); return out }
    if (node && typeof node === 'object') {
      if (pred(node)) out.push(node)
      if (node.props && 'children' in node.props) findAll(node.props.children, pred, out)
    }
    return out
  }

  const projects = [
    { id: 'proj-dir', name: '有目录项目', directory: 'D:\\开发 目录\\示例 Project', createdAt: 1 },
    { id: 'proj-empty', name: '默认目录项目', directory: '', createdAt: 2 }
  ]
  const props = {
    sessions: [session('chat-1', { projectId: 'proj-dir', title: '工作区一', localCwd: 'D:\\开发 目录\\示例 Project' })],
    projects,
    activeId: 'chat-1',
    container: { current: null },
    creating: false,
    newChatButton: { current: null },
    status: '',
    onNewChat() { sideEffects.push('newChat') },
    onNewProject() { sideEffects.push('newProject') },
    onEditProject() { sideEffects.push('editProject') },
    onRemoveProject() { sideEffects.push('removeProject') },
    onMoveSession() { sideEffects.push('moveSession') },
    onDeleteSession() { sideEffects.push('deleteSession') }
  }

  const render = () => {
    stateIndex = 0
    refIndex = 0
    return expand(WorkspaceNavigation(props))
  }

  const tree = render()
  const sections = findAll(tree, node => node.type === 'section' && node.props?.className === 'workspace-navigation__project')
  assert.equal(sections.length, 2)
  const head0 = findAll(sections[0], node => node.props?.className === 'workspace-navigation__project-head')[0]
  const head1 = findAll(sections[1], node => node.props?.className === 'workspace-navigation__project-head')[0]
  const dirMenuItems = findAll(head0, node => node.props?.role === 'menuitem').map(item => textOf(item).trim())
  const emptyMenuItems = findAll(head1, node => node.props?.role === 'menuitem').map(item => textOf(item).trim())
  assert.deepEqual(dirMenuItems, ['新建工作区', '在资源管理器中显示', '编辑项目…', '移除项目…'])
  assert.deepEqual(emptyMenuItems, ['新建工作区', '编辑项目…', '移除项目…'])

  const revealItem = findAll(head0, node => node.props?.role === 'menuitem' && textOf(node).trim() === '在资源管理器中显示')[0]
  revealItem.props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(revealed, ['proj-dir'])
  assert.deepEqual(sideEffects, [])

  revealImpl = async () => {
    throw new Error("Error invoking remote method 'workspace:project-reveal': Error: 项目目录不存在或无法访问，请重新选择目录。")
  }
  revealItem.props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  const errorTree = render()
  const alerts = findAll(errorTree, node => node.props?.role === 'alert').map(item => textOf(item))
  assert.deepEqual(alerts, ['项目目录不存在或无法访问，请重新选择目录。'])
  assert.deepEqual(sideEffects, [])
})
