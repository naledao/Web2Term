import { progressVmModules } from './fixtures/progress-vm-modules.mjs'
// User-run offline regressions: node --test tests/project-terminal-notes.test.mjs
// Real SQLite and runtime methods with fake terminals/views; no Electron launch,
// shell process, app profile, UI automation or network.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'
import { taskContextModule } from './fixtures/task-context-module.mjs'

const nodeRequire = createRequire(import.meta.url)
const compile = code => ts.transpileModule(code, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText
function load(path, dependencies = {}) {
  const exports = {}
  new Script(compile(readFileSync(new URL(path, import.meta.url), 'utf8')), { filename: path })
    .runInNewContext({ exports, Buffer, URL, console, require(name) { if (Object.hasOwn(progressVmModules, name)) return progressVmModules[name];
      if (name.startsWith('node:')) return nodeRequire(name)
      if (!Object.hasOwn(dependencies, name) && name.startsWith('.')) {
        const dependency = new URL(name + '.ts', new URL(path, import.meta.url))
        if (dependency.href.startsWith(new URL('../src/shared/', import.meta.url).href)) return load(dependency.href)
      }
      assert.ok(Object.hasOwn(dependencies, name), `Unexpected dependency: ${name}`)
      return dependencies[name]
    } })
  return exports
}
const files = load('../src/shared/file-requests.ts')
const tasks = load('../src/shared/background-tasks.ts', { './autonomous-task': taskContextModule })
const types = load('../src/shared/types.ts', { './file-requests': files, './background-tasks': tasks })
const platforms = load('../src/shared/platforms.ts', { './types': types })
const protocol = load('../src/shared/computer-use-protocol.ts')
const computerUse = load('../src/shared/computer-use.ts', { './computer-use-protocol': protocol })
const autonomousTasks = load('../src/shared/autonomous-task.ts')
const notes = load('../src/main/terminal-notes.ts', {
  '../shared/account-terminal-notes': load('../src/shared/account-terminal-notes.ts')
})
const { TerminalNoteSync } = load('../src/main/terminal-note-sync.ts', { '../shared/types': types })
const { ConversationStore } = load('../src/main/db.ts', {
  './group-store': load('../src/main/group-store.ts', { '../shared/group-chat': load('../src/shared/group-chat.ts') }),
  '../shared/deepseek-question': load('../src/shared/deepseek-question.ts', { './types': types }),
  '../shared/mounted-terminals': load('../src/shared/mounted-terminals.ts'),
  '../shared/platform-accounts': load('../src/shared/platform-accounts.ts'),
  '../shared/focus-chat': load('../src/shared/focus-chat.ts'),
  '../shared/focus-review': load('../src/shared/focus-review.ts'),
  '../shared/platform-accounts': load('../src/shared/platform-accounts.ts'),
  './context-usage-store': load('../src/main/context-usage-store.ts', { '../shared/context-usage': load('../src/shared/context-usage.ts') }),
  './scheduled-task-store': load('../src/main/scheduled-task-store.ts', {
    '../shared/focus-chat': load('../src/shared/focus-chat.ts'),
    '../shared/platform-accounts': load('../src/shared/platform-accounts.ts')
  }),
  './computer-action-storage': load('../src/main/computer-action-storage.ts'),
  './computer-recovery': load('../src/main/computer-recovery.ts', { '../shared/autonomous-task': load('../src/shared/autonomous-task.ts') }),
  '../shared/computer-actions': load('../src/shared/computer-actions.ts'),
  '../shared/autonomous-task': autonomousTasks,
  electron: { nativeImage: {} }, '../shared/types': types,
  '../shared/background-tasks': tasks,
  '../shared/file-requests': files, './terminal-notes': notes,
  './execution-recovery': { recoverInterruptedExecutions: () => 0, interruptRunningCommands: () => 0 }
})
const { SessionRuntime } = load('../src/main/session-runtime.ts', {
  '../shared/focus-token-usage': {},
  './conversation-compaction': {},
  './compaction-page': {},
  './focus-review': {},
  '../shared/focus-review': {},
  './platform-accounts': {},
  './embed-permissions': {},
  '../shared/platform-accounts': {},
  './conversation-continuity': {},
  '../shared/conversation-compaction': {},
  './scheduled-task-target': load('../src/main/scheduled-task-target.ts'),
  '../shared/scheduled-tasks': load('../src/shared/scheduled-tasks.ts'),
  './scheduled-task-tools': {},
  '../shared/computer-overlay': {},
  '../shared/autonomous-task': autonomousTasks,
  '../shared/focus-smart-ui': {},
  '../shared/focus-file-links': {},
  '../shared/focus-skills': {},
  '../shared/context-usage': {},
  '../shared/gemini-usage': {},
  '../shared/ssh-directory': {},
  '../shared/github': {},
  '../shared/account-terminal-notes': {},
  './computer-recovery': {},
  './task-coordinator': {},
  './conversation-tools': {},
  './prompt-log': {},
  '../shared/prompt-injection': {},
  './mail-notifications': {},
  '../shared/mail-notification': {},
  './tool-prompt-reads': {},
  '../shared/tool-prompts': {},
  '../shared/conversation-tools': {},
  './desktop-notifications': {},
  './question-chat-send': {},
  './ai-outbound-queue': {},
  './github-cli': {},
  './github-login-task': {},
  './background-launch': {},
  './computer-use-tool': {},
  './task-progression': {},
    './task-background-wait': {},
    './task-continuity': {},
  '../shared/computer-use-protocol': protocol,
  electron: {}, 'mysql2/promise': {}, './mysql-field-value': {}, './command-log': {},
  '../shared/types': types, '../shared/platforms': platforms, '../shared/computer-use': computerUse, '../shared/deepseek-question': {},
  './file-access': {}, './commands': {}, './extra-terminals': {}, './background-tasks': {}, './background-task-results': {}, '../shared/background-tasks': {}, './db': {},
  './focus-chat': {}, './focus-attachments': {}, './focus-chat-log': {}, '../shared/focus-chat': {},
  './project-rule-migration': {},
  './nacos-view': {}, './mysql-table-rows': {}, './mysql-ddl-export': {}, './redis-reader': {},
  './embed-visibility-log': {},
  './task-completion': {},
  '../shared/task-presentation': {},
  '../shared/task-completion': {},
  '../shared/task-clarification': {},
  '../shared/focus-citations': {},
  '../shared/focus-image-download': {},
  '../shared/computer-actions': {},
  '../shared/mounted-terminals': {},
  './mounted-terminals': {},
  '../shared/active-command-badge': {},
  './remote-ripgrep': {},
  '../shared/remote-ripgrep': {},
  '../shared/group-chat': {},
  './group-coordinators': {},
  './embed': {}, './environment': {}, './shell': {}, './ssh': {}, './web2term-shell': {}, './terminal-notes': notes
})
const web2term = load('../src/main/web2term-shell.ts', {
  './powershell-terminal': {},
  './remote-shell': {}, './environment': { REMOTE_DETECT_COMMAND: '' }
})
const main = ts.createSourceFile('index.ts', readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8'), ts.ScriptTarget.ES2022, true)
const migration = main.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'inheritWorkspaceProjectNotes')
assert.ok(migration)
const inherit = new Script(compile(`${migration.getText(main)}\ninheritWorkspaceProjectNotes`))
  .runInNewContext({ localMachineId: 'desktop', ...web2term })

async function fixture(run) {
  const directory = mkdtempSync(join(tmpdir(), 'gpt-project-notes-test-'))
  const path = join(directory, 'test.db')
  let store = new ConversationStore(path)
  const context = { path, get store() { return store }, reopen() { store.close(); store = new ConversationStore(path) } }
  try { await run(context) }
  finally { store.close(); rmSync(directory, { recursive: true, force: true }) }
}
function runtime(store, projectId = null, transport = 'local', cwd = 'C:\\work\\project') {
  const instance = Object.create(SessionRuntime.prototype)
  const events = [], prompts = []
  const terminal = { cwd }
  Object.assign(instance, {
    computerUseTool: { definitions: () => [] },
    mountedTerminals: { hasAny: () => false }, syncActiveCommandBadge() {},
    projectId, disposed: false, lastDirectoryNotes: null, lastPersistedLocalCwd: cwd,
    options: { store, localMachineId: 'desktop', onSummaryChanged() {}, onTerminalNotesSaved() {} },
    web2term: transport === 'web2term' ? { alive: Boolean(cwd), cwd, hostId: 'device', binding: { deviceName: '设备', agentId: 'device' } } : null,
    remoteShell: transport === 'ssh' ? { alive: Boolean(cwd), cwd } : null,
    ssh: { getState: () => ({ attached: transport === 'ssh', modelCwd: cwd, hostId: 'ssh-host', name: 'SSH' }) },
    runner: { getTerminalState: () => terminal }, environment: { ...types.FALLBACK_ENVIRONMENT },
    embeds: new Map(platforms.CHAT_PLATFORMS.map(platform => [platform.id, {
      platform, embed: { setPromptParts(parts) { prompts.push(parts) }, setComputerUseRecognitionEnabled() {} }
    }])),
    toolPrompt: () => '', send: (channel, value) => events.push({ channel, value })
  })
  return { instance, events, prompts, terminal }
}
const session = (id, projectId, patch = {}) => ({
  id, projectId, title: '', url: '', conversationId: null, platformId: 'deepseek', paused: false,
  promptInjectionEnabled: true, localCwd: '', sshHostId: '', sshAttached: false, sshReconnect: false,
  sshCwd: '', sendDelaySeconds: 0, createdAt: 1, ...patch
})

test('new project chats inherit saved notes across directories, terminal modes and offline terminals', () => fixture(({ store }) => {
  const project = store.saveWorkspaceProject({ name: '项目', directory: '' })
  const source = runtime(store, project.id).instance
  source.applyTerminalNotes('统一使用中文回复', source.currentNotes())
  for (const transport of ['local', 'ssh', 'web2term']) {
    for (const cwd of ['', transport === 'local' ? 'D:\\other' : '/srv/other']) {
      const { instance, prompts } = runtime(store, project.id, transport, cwd)
      assert.equal(instance.currentNotes().text, '统一使用中文回复')
      assert.equal(types.canEditTerminalNotes(instance.currentNotes()), true)
      instance.refreshTerminalNotesForOwner(source.currentNotes())
      assert.equal(prompts.length, platforms.CHAT_PLATFORMS.length)
      for (const [i, prompt] of prompts.entries()) {
        assert.equal(prompt.basePrompt.includes('统一使用中文回复'), false)
        if (types.fileReadingPlatform(platforms.CHAT_PLATFORMS[i].id)) {
          assert.match(prompt.basePrompt, /read_project_notes/)
          assert.equal(prompt.projectNotesVersion, notes.projectNotesVersion(project.id, '统一使用中文回复'))
        } else assert.equal(prompt.projectNotesVersion, undefined)
      }
      assert.equal(instance.environment.workingDirectory, cwd)
    }
  }
}))

test('saving in a project refreshes other project chats but leaves unrelated projects and directory notes alone', () => fixture(({ store }) => {
  const first = store.saveWorkspaceProject({ name: 'A', directory: '' })
  const second = store.saveWorkspaceProject({ name: 'B', directory: '' })
  const a = runtime(store, first.id), b = runtime(store, first.id, 'ssh', '/other')
  const other = runtime(store, second.id), global = runtime(store)
  store.setDirectoryNote('local', 'desktop', 'C:\\work\\project', '目录说明')
  store.setWorkspaceProjectNote(second.id, '其他项目')
  a.instance.options.onTerminalNotesSaved = owner => {
    for (const target of [b, other, global]) target.instance.refreshTerminalNotesForOwner(owner)
  }
  a.instance.applyTerminalNotes('新项目说明', a.instance.currentNotes())
  assert.equal(b.events.find(event => event.channel === types.IpcChannels.terminalNotesChanged).value.text, '新项目说明')
  assert.equal(other.events.length, 0)
  assert.equal(global.events.length, 0)
  assert.equal(other.instance.currentNotes().text, '其他项目')
  assert.equal(global.instance.currentNotes().text, '目录说明')
}))

test('project notes survive cwd changes; moving a chat switches prompts and rejects stale saves', () => fixture(({ store }) => {
  const first = store.saveWorkspaceProject({ name: 'A', directory: '' })
  const second = store.saveWorkspaceProject({ name: 'B', directory: '' })
  store.setWorkspaceProjectNote(first.id, '说明 A')
  store.setWorkspaceProjectNote(second.id, '说明 B')
  const { instance, terminal } = runtime(store, first.id)
  const owner = instance.currentNotes()
  terminal.cwd = 'D:\\other'
  assert.equal(types.terminalNotesOwnerKey(owner), types.terminalNotesOwnerKey(instance.currentNotes()))
  instance.applyTerminalNotes('说明 A2', owner)
  instance.setProjectId(second.id)
  assert.equal(instance.environment.extraNotes, '')
  assert.match(instance.environment.projectNotesVersion ?? '', /^[a-f0-9]{24}$/)
  assert.throws(() => instance.applyTerminalNotes('过期保存', owner), /所属项目或工作目录已变化/)
  assert.equal(store.getWorkspaceProjectNote(first.id), '说明 A2')
  store.setDirectoryNote('local', 'desktop', terminal.cwd, '目录说明')
  instance.setProjectId(null)
  assert.equal(instance.environment.extraNotes, '目录说明')
  assert.throws(() => instance.applyTerminalNotes('过期保存', owner), /所属项目或工作目录已变化/)
}))

test('saving an imported draft rejects changes saved while the draft was open', () => fixture(({ store }) => {
  const project = store.saveWorkspaceProject({ name: '项目', directory: '' })
  const a = runtime(store, project.id)
  const b = runtime(store, project.id)
  store.setWorkspaceProjectNote(project.id, '原说明')
  const destination = a.instance.currentNotes()
  b.instance.applyTerminalNotes('其他会话刚保存的说明', b.instance.currentNotes())
  assert.throws(() => a.instance.applyTerminalNotes('导入的说明', destination, destination.text), /目标说明有新修改/)
  assert.equal(store.getWorkspaceProjectNote(project.id), '其他会话刚保存的说明')
  const refreshed = a.instance.currentNotes()
  assert.equal(a.instance.applyTerminalNotes('导入的说明', refreshed, refreshed.text).text, '导入的说明')
}))

test('linked note saves retain the latest pending content across restarts and isolate accounts', () => fixture(context => {
  const account = { backendUrl: 'https://backend.example', accountId: 'first' }
  const other = { ...account, accountId: 'other' }
  const project = context.store.saveWorkspaceProject({ name: '项目', directory: '' })
  const { instance } = runtime(context.store, project.id)
  instance.options.terminalNoteAccount = () => account
  instance.applyTerminalNotes('首次上传', instance.currentNotes())
  const original = instance.currentNotes()
  const ownerKey = types.terminalNotesOwnerKey(original)
  instance.applyTerminalNotes('上传期间保存', original)
  assert.equal(context.store.linkTerminalNote(original, account, 'cloud-id', original.text), true)
  assert.equal(instance.currentNotes().accountLink, 'pending')
  const first = context.store.beginTerminalNoteSync(ownerKey, account)
  assert.equal(first.sendingContent, '上传期间保存')

  instance.applyTerminalNotes('', instance.currentNotes())
  assert.equal(context.store.confirmTerminalNoteSync(first, account), true)
  instance.options.terminalNoteAccount = () => other
  assert.equal(instance.currentNotes().accountLink, undefined)
  instance.applyTerminalNotes('另一个账号的本地正文', instance.currentNotes())
  context.reopen()
  assert.equal(context.store.getSavedTerminalNote(original), '另一个账号的本地正文')
  const pending = context.store.terminalNoteLink(ownerKey, account)
  assert.equal(pending.noteId, 'cloud-id')
  assert.equal(pending.revision, 2)
  assert.equal(pending.remoteRevision, 1)
  assert.equal(pending.pendingContent, '')
  assert.equal(context.store.terminalNoteLink(ownerKey, other), undefined)
  assert.equal(context.store.confirmTerminalNoteSync(context.store.beginTerminalNoteSync(ownerKey, account), account), true)
  assert.equal(context.store.terminalNoteLink(ownerKey, account).pendingContent, null)
}))

test('sync retries an unacknowledged payload before sending the next saved version', async () => {
  const account = { backendUrl: 'https://backend.example', accountId: 'first' }
  let link = { ownerKey: 'owner', noteId: 'cloud-id', revision: 1, remoteRevision: 0, pendingContent: '旧版本', sendingContent: null }
  const store = {
    terminalNoteLink() { return link },
    beginTerminalNoteSync() {
      if (link.pendingContent === null) return undefined
      link = { ...link, sendingContent: link.sendingContent ?? link.pendingContent }
      return link
    },
    confirmTerminalNoteSync(sent) {
      if (sent.remoteRevision !== link.remoteRevision || sent.sendingContent !== link.sendingContent) return false
      link = {
        ...link, remoteRevision: link.remoteRevision + 1, sendingContent: null,
        pendingContent: sent.sendingContent === link.pendingContent ? null : link.pendingContent
      }
      return true
    }
  }
  let finishFirst
  let firstStarted
  const started = new Promise(resolve => { firstStarted = resolve })
  const calls = []
  const sync = new TerminalNoteSync(() => store, () => account, {
    async update(id, revision, content) {
      calls.push([id, revision, content])
      if (calls.length === 1) return new Promise(resolve => { finishFirst = resolve; firstStarted() })
      return { ok: true, value: null }
    }
  }, () => {})
  const result = sync.sync(link.ownerKey)
  await started
  link = { ...link, revision: 2, pendingContent: '新版本' }
  assert.equal(sync.sync(link.ownerKey), result)
  finishFirst({ ok: false, message: 'timeout' })
  assert.equal((await result).ok, true)
  assert.deepEqual(calls, [['cloud-id', 1, '旧版本'], ['cloud-id', 1, '旧版本'], ['cloud-id', 2, '新版本']])
  assert.equal(link.pendingContent, null)
})

test('import associates even identical content and unlink keeps the local note', () => fixture(({ store }) => {
  const account = { backendUrl: 'https://backend.example', accountId: 'owner' }
  const project = store.saveWorkspaceProject({ name: '项目', directory: '' })
  const { instance } = runtime(store, project.id)
  instance.options.terminalNoteAccount = () => account
  const remote = { id: 'remote-id', revision: 7, title: '项目说明', contentMd: '同一段正文', createdAt: 1 }
  instance.applyTerminalNotes(remote.contentMd, instance.currentNotes())
  const imported = instance.applyTerminalNotes(remote.contentMd, instance.currentNotes(), remote.contentMd, remote)
  assert.equal(imported.accountLink, 'synced')
  assert.equal(imported.accountNoteId, remote.id)
  const ownerKey = types.terminalNotesOwnerKey(imported)
  assert.equal(store.terminalNoteLink(ownerKey, account).remoteRevision, 7)
  instance.applyTerminalNotes('仅本地有的更新', imported)
  assert.equal(instance.currentNotes().accountLink, 'pending')
  const sync = new TerminalNoteSync(() => store, () => account, {}, () => {})
  assert.equal(sync.unlink(instance.currentNotes()).ok, true)
  assert.equal(instance.currentNotes().text, '仅本地有的更新')
  assert.equal(instance.currentNotes().accountNoteId, undefined)
  assert.equal(store.terminalNoteLink(ownerKey, account), undefined)
}))

test('deleting an upload unlinks every matching local note only in the original account', () => fixture(async ({ store }) => {
  const account = { backendUrl: 'https://backend.example', accountId: 'owner' }
  const otherAccount = { ...account, accountId: 'other' }
  const otherBackend = { ...account, backendUrl: 'https://other.example' }
  const remote = { id: 'remote-id', revision: 2, contentMd: '远程正文' }
  const project = store.saveWorkspaceProject({ name: '项目', directory: '' })
  const projectNote = { projectId: project.id }
  const directoryNote = { scope: 'local', hostId: 'desktop', directoryKey: 'C:\\work' }
  store.saveTerminalNote(projectNote, '本地项目说明', account, remote)
  store.saveTerminalNote(directoryNote, '本地目录说明', account, remote)
  store.saveTerminalNote(projectNote, '本地项目说明', otherAccount, remote)
  store.saveTerminalNote(projectNote, '本地项目说明', otherBackend, remote)

  const calls = [], changed = []
  let deleted = false
  const sync = new TerminalNoteSync(() => store, () => account, {
    async delete(id) {
      calls.push(id)
      return deleted ? { ok: true, value: null } : { ok: false, message: 'offline' }
    }
  }, ownerKey => changed.push(ownerKey))
  const projectKey = types.terminalNotesOwnerKey(projectNote)
  const directoryKey = types.terminalNotesOwnerKey(directoryNote)
  assert.equal((await sync.delete(remote.id, JSON.stringify([otherAccount.backendUrl, otherAccount.accountId]))).ok, false)
  assert.equal(calls.length, 0)
  assert.equal((await sync.delete(remote.id, sync.accountKey())).ok, false)
  assert.equal(store.terminalNoteLink(projectKey, account).noteId, remote.id)
  deleted = true
  assert.equal((await sync.delete(remote.id, sync.accountKey())).ok, true)
  assert.deepEqual(new Set(changed), new Set([projectKey, directoryKey]))
  assert.equal(store.terminalNoteLink(projectKey, account), undefined)
  assert.equal(store.terminalNoteLink(directoryKey, account), undefined)
  assert.equal(store.terminalNoteLink(projectKey, otherAccount).noteId, remote.id)
  assert.equal(store.terminalNoteLink(projectKey, otherBackend).noteId, remote.id)
  assert.equal(store.getSavedTerminalNote(projectNote), '本地项目说明')
  assert.equal(store.getSavedTerminalNote(directoryNote), '本地目录说明')
}))

test('refresh reads the linked remote record and protects pending and concurrent changes', async () => {
  const account = { backendUrl: 'https://backend.example', accountId: 'owner' }
  const notes = {
    projectId: 'p', scope: 'local', hostId: 'desktop', directoryKey: '',
    accountNoteId: 'remote-id', text: '本地正文'
  }
  const remote = { id: 'remote-id', revision: 9, title: '项目说明', contentMd: '远程正文', createdAt: 1 }
  let link = { noteId: remote.id, revision: 3, pendingContent: '本地正文' }
  let saved
  let loading
  let onRequest
  const store = {
    terminalNoteLink() { return link },
    beginTerminalNoteSync() { return undefined },
    saveTerminalNote(_owner, text, _account, from) { saved = [text, from]; link = { ...link, pendingContent: null } }
  }
  const api = {
    get(id) {
      assert.equal(id, remote.id)
      return new Promise(resolve => {
        loading = () => resolve({ ok: true, value: remote })
        onRequest()
      })
    }
  }
  const sync = new TerminalNoteSync(() => store, () => account, api, () => {})
  assert.equal((await sync.refresh(notes, false, () => true)).ok, false)
  assert.equal(loading, undefined)
  const staleStarted = new Promise(resolve => { onRequest = resolve })
  const stale = sync.refresh(notes, true, () => true)
  await staleStarted
  link = { ...link, revision: 4 }
  loading()
  assert.equal((await stale).ok, false)
  assert.equal(saved, undefined)
  const changedRemoteStarted = new Promise(resolve => { onRequest = resolve })
  const changedRemote = sync.refresh(notes, true, () => true, remote.revision - 1)
  await changedRemoteStarted
  loading()
  const changedRemoteResult = await changedRemote
  assert.equal(changedRemoteResult.ok, false)
  assert.equal(changedRemoteResult.code, 'conflict')
  assert.equal(saved, undefined)
  assert.equal(link.pendingContent, notes.text)
  const freshStarted = new Promise(resolve => { onRequest = resolve })
  const fresh = sync.refresh(notes, true, () => true, remote.revision)
  await freshStarted
  loading()
  assert.equal((await fresh).ok, true)
  assert.deepEqual(saved, [remote.contentMd, remote])
})

test('sync conflicts stay scoped to the linked remote revision until refresh', async () => {
  const account = { backendUrl: 'https://backend.example', accountId: 'owner' }
  const notes = { projectId: 'p', scope: 'local', hostId: 'desktop', directoryKey: '', accountNoteId: 'remote-id' }
  const ownerKey = types.terminalNotesOwnerKey(notes)
  const remote = { id: notes.accountNoteId, revision: 4, title: '项目说明', contentMd: '远程正文', createdAt: 1 }
  let link = { noteId: remote.id, revision: 2, remoteRevision: 3, pendingContent: '本地正文', sendingContent: '本地正文' }
  const changes = []
  const store = {
    terminalNoteLink() { return link },
    beginTerminalNoteSync() { return link },
    saveTerminalNote(_owner, _text, _account, from) {
      link = { ...link, remoteRevision: from.revision, pendingContent: null, sendingContent: null }
    }
  }
  const api = {
    async update() { return { ok: false, code: 'conflict', message: '远程已有更新' } },
    async get() { return { ok: true, value: remote } }
  }
  const sync = new TerminalNoteSync(() => store, () => account, api, key => changes.push(key))
  assert.equal((await sync.sync(ownerKey)).ok, false)
  assert.equal(sync.hasConflict(ownerKey, account, remote.id, 3), true)
  assert.equal(sync.hasConflict(ownerKey, account, remote.id, 4), false)
  assert.equal(sync.hasConflict(ownerKey, { ...account, accountId: 'other' }, remote.id, 3), false)
  assert.deepEqual(changes, [ownerKey])
  assert.equal((await sync.refresh(notes, true, () => true, remote.revision)).ok, true)
  assert.equal(sync.hasConflict(ownerKey, account, remote.id, 3), false)
  assert.deepEqual(changes, [ownerKey, ownerKey])
})

test('directory notes discovered after reconnect update project chats that were already open', () => fixture(({ store }) => {
  const project = store.saveWorkspaceProject({ name: '项目', directory: '' })
  const offline = runtime(store, project.id, 'web2term', '')
  const ssh = runtime(store, project.id, 'ssh', '/srv/resumed')
  offline.instance.refreshDirectoryNotes()
  assert.equal(offline.instance.environment.extraNotes, '')
  store.setDirectoryNote('ssh', 'ssh-host', '/srv/resumed', '恢复目录的说明')
  ssh.instance.options.onTerminalNotesSaved = owner => offline.instance.refreshTerminalNotesForOwner(owner)
  ssh.instance.refreshDirectoryNotes()
  assert.equal(offline.instance.environment.extraNotes, '')
  assert.equal(ssh.instance.environment.extraNotes, '')
  assert.equal(store.getWorkspaceProjectNote(project.id), '恢复目录的说明')
}))

test('startup inherits old project notes before shells reconnect, using only that project’s saved targets', () => fixture(context => {
  const { store } = context
  const root = store.saveWorkspaceProject({ name: '根目录', directory: 'C:\\root' })
  const local = store.saveWorkspaceProject({ name: '本机', directory: '' })
  const ssh = store.saveWorkspaceProject({ name: 'SSH', directory: '' })
  const remote = store.saveWorkspaceProject({ name: '远程', directory: '' })
  const empty = store.saveWorkspaceProject({ name: '无说明', directory: '' })
  const binding = { agentId: '00000000-1234-5678-9abc-0123456789ab', backendUrl: 'https://example.invalid', userId: 'owner', deviceName: '设备', cwd: '/srv/device' }
  store.setDirectoryNote('local', 'desktop', root.directory, '根目录说明')
  store.setDirectoryNote('local', 'desktop', 'D:\\old', '旧对话说明')
  store.setDirectoryNote('ssh', 'ssh-host', '/srv/ssh', 'SSH 说明')
  store.setDirectoryNote('ssh', web2term.web2termHostId(binding), binding.cwd, '远程说明')
  store.upsertManagedSession(session('old-local', local.id, { localCwd: 'D:\\old' }))
  store.upsertManagedSession(session('old-ssh', ssh.id, { sshAttached: true, sshHostId: 'ssh-host', sshCwd: '/srv/ssh' }))
  store.upsertManagedSession(session('old-device', remote.id))
  store.setSetting('web2termSession:old-device', JSON.stringify(binding))
  inherit(store)
  for (const [project, expected] of [[root, '根目录说明'], [local, '旧对话说明'], [ssh, 'SSH 说明'], [remote, '远程说明']]) {
    assert.equal(store.getWorkspaceProjectNote(project.id), expected)
  }
  assert.equal(store.getWorkspaceProjectNote(empty.id), null)
  assert.equal(store.getDirectoryNote('local', 'desktop', 'D:\\old'), '旧对话说明')
  context.reopen()
  assert.equal(runtime(context.store, remote.id, 'web2term', '').instance.currentNotes().text, '远程说明')
}))

test('latest directory notes win migration; explicit clearing persists through restart, rename and directory edits', () => fixture(context => {
  const { store } = context
  const project = store.saveWorkspaceProject({ name: '项目', directory: 'C:\\root' })
  store.setDirectoryNote('local', 'desktop', project.directory, '旧说明')
  store.setDirectoryNote('ssh', 'ssh-host', '/newer', '最新说明')
  const db = new DatabaseSync(context.path)
  try { db.prepare("UPDATE terminal_directory_notes SET updated_at = 200 WHERE machine_scope = 'ssh'").run()
    db.prepare("UPDATE terminal_directory_notes SET updated_at = 100 WHERE machine_scope = 'local'").run() }
  finally { db.close() }
  store.inheritWorkspaceProjectNote(project.id, [
    { scope: 'local', hostId: 'desktop', directory: project.directory },
    { scope: 'ssh', hostId: 'ssh-host', directory: '/newer' }
  ])
  assert.equal(store.getWorkspaceProjectNote(project.id), '最新说明')
  const instance = runtime(store, project.id).instance
  instance.applyTerminalNotes('', instance.currentNotes())
  store.saveWorkspaceProject({ id: project.id, name: '改名', directory: 'D:\\new' })
  context.reopen()
  inherit(context.store)
  assert.equal(context.store.getWorkspaceProjectNote(project.id), '')
  assert.equal(runtime(context.store, project.id, 'ssh', '/newer').instance.currentNotes().text, '')
  assert.equal(context.store.getDirectoryNote('ssh', 'ssh-host', '/newer'), '最新说明')
  context.store.removeWorkspaceProject(project.id)
  assert.equal(context.store.getWorkspaceProjectNote(project.id), null)
  assert.throws(() => context.store.setWorkspaceProjectNote(project.id, '说明'), /项目不存在/)
}))

test('old database schemas gain nullable project notes without losing saved projects', () => fixture(context => {
  const project = context.store.saveWorkspaceProject({ name: '旧项目', directory: '' })
  const db = new DatabaseSync(context.path)
  try { db.exec('ALTER TABLE workspace_projects DROP COLUMN terminal_notes') }
  finally { db.close() }
  context.reopen()
  assert.equal(context.store.listWorkspaceProjects()[0].id, project.id)
  assert.equal(context.store.getWorkspaceProjectNote(project.id), null)
  context.store.setWorkspaceProjectNote(project.id, '升级后说明')
  context.reopen()
  assert.equal(context.store.getWorkspaceProjectNote(project.id), '升级后说明')
}))

test('unassigned chats retain directory isolation and stale-directory save protection', () => fixture(({ store }) => {
  const first = runtime(store), same = runtime(store, null, 'local', 'c:/work/project/'), other = runtime(store, null, 'local', 'D:\\other')
  const owner = first.instance.currentNotes()
  first.instance.applyTerminalNotes('目录说明', owner)
  assert.equal(same.instance.currentNotes().text, '目录说明')
  assert.equal(other.instance.currentNotes().text, '')
  first.terminal.cwd = 'D:\\other'
  assert.throws(() => first.instance.applyTerminalNotes('过期保存', owner), /工作目录已变化/)
  assert.equal(types.canEditTerminalNotes(runtime(store, null, 'web2term', '').instance.currentNotes()), false)
}))

test('remote Windows directory notes survive database normalization and stay scoped to the device', () => fixture(({ store }) => {
  const first = runtime(store, null, 'web2term', 'D:\\中文 项目')
  first.instance.web2term.kind = 'windows'
  first.instance.web2term.hostId = 'web2term:windows-fixture'
  const owner = first.instance.currentNotes()
  first.instance.applyTerminalNotes('Windows 目录说明', owner)
  assert.equal(first.instance.currentNotes().text, 'Windows 目录说明')
  assert.equal(store.getDirectoryNote('ssh', 'web2term:windows-fixture', 'd:/中文 项目/'), 'Windows 目录说明')
  assert.equal(store.getDirectoryNote('ssh', 'web2term:another-device', 'D:\\中文 项目'), null)
}))
