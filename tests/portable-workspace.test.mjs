// User-run offline regressions. No Electron launch, live profile, or network.
// Run: node --test tests/portable-workspace.test.mjs
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const modules = new Map()
const safeStorage = { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: value => value.toString() }
let processSpawnAttempts = 0
function rejectUnexpectedSpawn() {
  processSpawnAttempts += 1
  throw new Error('Portable fixture must not spawn a shell')
}
const childProcess = { ...require('node:child_process'), spawn: rejectUnexpectedSpawn, spawnSync: rejectUnexpectedSpawn }
function load(filename) {
  if (modules.has(filename)) return modules.get(filename).exports
  const module = { exports: {} }
  modules.set(filename, module)
  const output = ts.transpileModule(readFileSync(filename, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true
  } }).outputText
  const compiled = new Script(`(function (module, exports, require) { ${output}\n })`, { filename }).runInThisContext()
  compiled(module, module.exports, name => name.startsWith('.') ? load(resolve(dirname(filename), name + '.ts'))
    : name === 'electron' ? { nativeImage: {}, safeStorage } : name === 'node:child_process' ? childProcess : require(name))
  return module.exports
}
const main = name => load(resolve('src/main', name + '.ts'))
const { openPortableWorkspace, acquireWorkspaceLock, INSTALLED_WORKSPACE_LOCK, markPortableWorkspaceInitialized } = main('portable-workspace')
const { portableDirectoryReference, resolvePortableDirectory, rebaseProjectDirectory } = main('portable-paths')
const { ConversationStore } = main('db')
const { INSTALLED_IMPORT_SNAPSHOT, previewInstalledImport, stageInstalledImport, importedWorkspaceReport } = main('portable-import')
const { createImportStage, commitPortableImport, IMPORT_READY, IMPORT_RESULT, IMPORT_STAGE } = main('portable-import-state')
const { ScheduledTasks } = main('scheduled-tasks')
const { ScheduledTaskStore } = main('scheduled-task-store')
const { needsScheduledDirectoryRebind, sameScheduledTarget } = main('scheduled-task-target')
const { portableSshEndpointKey } = main('portable-settings')
const { matchesBackgroundSshTarget } = load(resolve('src/shared/background-tasks.ts'))

function fixture(t) {
  const parent = realpathSync.native(tmpdir())
  const base = mkdtempSync(join(parent, 'web2term-portable-test-'))
  t.after(() => {
    assert.equal(dirname(realpathSync.native(base)), parent)
    rmSync(base, { recursive: true })
  })
  const root = join(base, '便携 目录')
  mkdirSync(root)
  const exe = join(root, 'Web2Term.exe')
  writeFileSync(exe, 'fixture')
  return { base, root, exe }
}

function withPortableHost(exe, host, run) {
  const workspace = openPortableWorkspace(exe, () => host)
  const store = new ConversationStore(join(workspace.workspace, 'conversations.db'), workspace)
  try { return run(store, workspace) } finally { store.close(); workspace.release() }
}

function saveFixtureSession(store, id, localCwd = '', projectId = null) {
  store.upsertManagedSession({
    id, title: id, url: '', conversationId: null, platformId: 'claude', projectId,
    paused: false, promptInjectionEnabled: true, localCwd, sshHostId: '', sshAttached: false,
    sshReconnect: false, sshCwd: '', sendDelaySeconds: 0, createdAt: 1
  })
}

test('workspace identity survives relocation, uses distinct Windows hosts and excludes another writer', t => {
  const { base, exe, root } = fixture(t)
  const a = openPortableWorkspace(exe, () => 'host-a')
  const firstProfile = a.profile
  assert.throws(() => openPortableWorkspace(exe, () => 'host-b'), /正在使用/)
  a.release()
  const b = openPortableWorkspace(exe, () => 'host-b')
  assert.notEqual(b.profile, firstProfile)
  assert.equal(b.workspace, a.workspace)
  b.release()
  const movedRoot = join(base, '换盘符模拟')
  renameSync(root, movedRoot)
  const moved = openPortableWorkspace(join(movedRoot, 'Web2Term.exe'), () => 'host-a')
  assert.equal(moved.profile, join(movedRoot, firstProfile.slice(root.length + 1)))
  moved.release()
})

test('an empty workspace lock left by a failed first start permits initialization', t => {
  const { exe, root } = fixture(t)
  const data = join(root, 'Data')
  mkdirSync(data)
  writeFileSync(join(data, '.workspace-lock'), '')

  const workspace = openPortableWorkspace(exe, () => 'host-a')
  try {
    const metadata = JSON.parse(readFileSync(join(data, 'workspace.json'), 'utf8'))
    assert.equal(metadata.format, 1)
    assert.match(metadata.id, /^[0-9a-f-]{36}$/)
  } finally { workspace.release() }
})

test('a managed runtime uses the original Data rather than creating a version-local workspace', t => {
  const { root, exe } = fixture(t)
  const original = openPortableWorkspace(exe, () => 'host-a')
  original.release()
  const version = '0.1.262'
  const directory = join(root, 'App', version)
  mkdirSync(directory, { recursive: true })
  const runtime = join(directory, 'Web2Term.exe')
  writeFileSync(runtime, 'fixture')
  const oldSession = process.env.WEB2TERM_PORTABLE_SESSION
  t.after(() => {
    if (oldSession === undefined) delete process.env.WEB2TERM_PORTABLE_SESSION
    else process.env.WEB2TERM_PORTABLE_SESSION = oldSession
  })
  delete process.env.WEB2TERM_PORTABLE_SESSION
  assert.throws(() => openPortableWorkspace(runtime, () => 'host-a', version), /根目录/)
  process.env.WEB2TERM_PORTABLE_SESSION = 'a'.repeat(32)
  const upgraded = openPortableWorkspace(runtime, () => 'host-a', version)
  try {
    assert.equal(upgraded.data, original.data)
    assert.equal(upgraded.profile, original.profile)
    assert.equal(existsSync(join(directory, 'Data')), false)
  } finally { upgraded.release() }
})

test('missing and newer metadata fail before accessing an existing database', t => {
  const { exe, root } = fixture(t)
  const data = join(root, 'Data')
  mkdirSync(join(data, 'workspace'), { recursive: true })
  writeFileSync(join(data, 'workspace', 'conversations.db'), 'old bytes')
  assert.throws(() => openPortableWorkspace(exe, () => 'host-a'), /缺少工作区信息/)
  assert.equal(existsSync(join(data, 'workspace.json')), false)
  writeFileSync(join(data, 'workspace.json'), '{"format":999,"id":"new"}')
  assert.throws(() => openPortableWorkspace(exe, () => 'host-a'), /较新版/)
  assert.equal(readFileSync(join(data, 'workspace', 'conversations.db'), 'utf8'), 'old bytes')
})

test('an older program leaves a newer-format Data directory untouched before taking its lock', t => {
  const { root, exe } = fixture(t)
  const data = join(root, 'Data')
  mkdirSync(data)
  const newer = '{"format":999,"id":"2f74476b-fdcc-45ec-a681-6e2a688c6c60"}\n'
  const metadata = join(data, 'workspace.json')
  writeFileSync(metadata, newer)
  assert.throws(() => openPortableWorkspace(exe, () => 'host-a'), /较新版/)
  assert.equal(readFileSync(metadata, 'utf8'), newer)
  assert.equal(existsSync(join(data, '.workspace-lock')), false)
  assert.equal(existsSync(join(data, 'hosts')), false)
  assert.equal(existsSync(join(data, 'workspace')), false)
})

for (const marked of [false, true]) {
  test(`a missing shared database is preserved as an error ${marked ? 'with an initialization marker' : 'for an older workspace'}`, t => {
    const { exe } = fixture(t)
    const workspace = openPortableWorkspace(exe, () => 'host-a')
    const database = join(workspace.workspace, 'conversations.db')
    try {
      new ConversationStore(database, workspace).close()
      if (marked) markPortableWorkspaceInitialized(workspace)
    } finally { workspace.release() }
    rmSync(database)
    assert.throws(() => openPortableWorkspace(exe, () => 'host-b'), /工作区数据库缺失或为空/)
    assert.equal(existsSync(database), false)
  })
}

test('portable paths reject traversal and escaping junctions and external paths require per-host confirmation', t => {
  const { root, base } = fixture(t)
  const shared = join(root, 'Projects', '示例', 'sub')
  const external = join(base, '外部')
  mkdirSync(shared, { recursive: true })
  mkdirSync(join(external, 'sub'), { recursive: true })
  assert.equal(portableDirectoryReference(root, shared), 'portable:Projects/示例/sub')
  assert.equal(resolvePortableDirectory(root, 'portable:Projects/示例/sub'), shared)
  assert.equal(resolvePortableDirectory(root, external), null)
  assert.equal(resolvePortableDirectory(root, external, external), external)
  assert.equal(resolvePortableDirectory(root, external, ''), '')
  assert.equal(resolvePortableDirectory(root, 'portable:../外部'), null)
  assert.equal(rebaseProjectDirectory('portable:Projects/示例', 'portable:Projects/示例/sub', external), join(external, 'sub'))
  assert.equal(rebaseProjectDirectory('portable:../外部', 'portable:../外部', external), null)
  symlinkSync(external, join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.equal(resolvePortableDirectory(root, 'portable:escape'), null)
  assert.equal(portableDirectoryReference(root, join(root, 'escape')), external)
})

test('a portable terminal retains the selected directory when it disappears before the shell starts', async t => {
  const { root } = fixture(t)
  const project = join(root, 'selected-project')
  mkdirSync(project)
  const { ConversationShell } = main('shell')
  renameSync(project, join(root, 'moved-project'))
  const terminal = new ConversationShell({ initialCwd: project, requireWorkingDirectory: true })
  t.after(() => terminal.dispose())
  const result = await terminal.run('echo fixture')
  assert.equal(result.cwd, project)
  assert.equal(result.rejected, true)
  assert.match(result.output, /重新定位目录/)
  assert.equal(processSpawnAttempts, 0)
})

test('projects can use the default directory and session subdirectories travel without carrying host overrides', t => {
  const { exe, root, base } = fixture(t)
  const project = join(root, 'Projects', 'demo')
  const sub = join(project, 'src')
  const replacement = join(base, 'external')
  mkdirSync(sub, { recursive: true })
  mkdirSync(replacement)
  const withHost = (host, run) => {
    const workspace = openPortableWorkspace(exe, () => host)
    const store = new ConversationStore(join(workspace.workspace, 'conversations.db'), workspace)
    try { return run(store) } finally { store.close(); workspace.release() }
  }
  const reference = withHost('A', store => {
    const created = store.saveWorkspaceProject({ name: 'Default directory', directory: '' })
    assert.equal(created.directory, '')
    assert.equal(created.needsDirectory, undefined)
    const edited = store.saveWorkspaceProject({ ...created, directory: project })
    const cleared = store.saveWorkspaceProject({ ...edited, directory: '' })
    assert.equal(cleared.directory, '')
    assert.equal(cleared.needsDirectory, undefined)
    store.saveWorkspaceProject({ ...cleared, directory: project })
    store.bindPortableSessionDirectory('chat', 'portable:Projects/demo', project)
    return store.portableSessionDirectoryReference('chat', 'portable:Projects/demo', sub)
  })
  assert.equal(reference, 'portable:Projects/demo/src')
  withHost('B', store => {
    assert.equal(store.listWorkspaceProjects()[0].directory, project)
    assert.equal(store.resolveLocalDirectory('session', 'chat', reference), sub)
    store.bindPortableSessionDirectory('chat', reference, replacement)
    assert.equal(store.portableSessionDirectoryReference('chat', reference, project), reference)
    assert.equal(store.resolveLocalDirectory('session', 'chat', reference), project)
  })
  withHost('A', store => assert.equal(store.resolveLocalDirectory('session', 'chat', reference), sub))
})

test('first and repeated location follow the shared portable cwd across hosts while explicit overrides stay local', t => {
  const { exe, root, base } = fixture(t)
  const project = join(root, 'Projects', 'demo')
  const subdir = join(project, 'src')
  const alternate = join(project, 'other')
  const external = join(base, 'external')
  mkdirSync(subdir, { recursive: true })
  mkdirSync(alternate)
  mkdirSync(external)
  const initial = 'portable:Projects/demo'
  const sessions = ['follows', 'legacy', 'external', 'portable-override', 'legacy-override']
  const mapping = id => `portableHost:directoryOverride:session:${id}`
  const legacy = id => `portableHost:directory:session:${id}`
  const enabled = id => `portableHost:localEnabled:${id}`
  const projectId = withPortableHost(exe, 'A', store => {
    const { id } = store.saveWorkspaceProject({ name: 'Project', directory: project })
    for (const session of sessions) saveFixtureSession(store, session, initial, id)
    store.bindPortableSessionDirectory('follows', initial, project)
    assert.equal(store.getSetting(enabled('follows')), '1')
    assert.equal(store.getSetting(mapping('follows')), null)
    assert.equal(store.getSetting(legacy('follows')), null)
    store.setSettings({ [legacy('legacy')]: initial, [enabled('legacy')]: '1', [legacy('external')]: external })
    store.bindPortableSessionDirectory('portable-override', initial, alternate)
    store.setSetting(legacy('legacy-override'), 'portable:Projects/demo/other')
    assert.equal(store.resolveLocalDirectory('session', 'legacy-override', initial), alternate)
    return id
  })

  withPortableHost(exe, 'B', store => {
    assert.equal(store.getSetting(enabled('follows')), null)
    for (const id of sessions) {
      store.bindPortableSessionDirectory(id, initial, project)
      assert.equal(store.getSetting(mapping(id)), null)
      const middle = store.portableSessionDirectoryReference(id, initial, alternate)
      saveFixtureSession(store, id, middle, projectId)
      saveFixtureSession(store, id, store.portableSessionDirectoryReference(id, middle, subdir), projectId)
    }
  })

  withPortableHost(exe, 'A', store => {
    for (const { id, localCwd } of store.listManagedSessions()) assert.equal(localCwd, 'portable:Projects/demo/src', id)
    assert.equal(store.resolveLocalDirectory('session', 'follows', 'portable:Projects/demo/src'), subdir)
    assert.equal(store.resolveLocalDirectory('session', 'legacy', 'portable:Projects/demo/src'), subdir)
    assert.equal(store.getSetting(legacy('legacy')), null)
    assert.equal(store.resolveLocalDirectory('session', 'external', 'portable:Projects/demo/src'), external)
    assert.equal(store.resolveLocalDirectory('session', 'portable-override', 'portable:Projects/demo/src'), alternate)
    assert.equal(store.resolveLocalDirectory('session', 'legacy-override', 'portable:Projects/demo/src'), alternate)

    // Re-locating a prior override at the shared path enables following navigation again.
    store.bindPortableSessionDirectory('portable-override', 'portable:Projects/demo/src', subdir)
    assert.equal(store.getSetting(mapping('portable-override')), null)
    assert.equal(store.portableSessionDirectoryReference('portable-override', 'portable:Projects/demo/src', project), initial)
  })
})

test('moving a local project on the same host lets its schedule bind the replacement directory', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const store = new ScheduledTaskStore(db)
  const original = { machineId: 'A', transport: 'local', key: 'A', cwd: 'C:\\original', label: '本机' }
  const replacement = { ...original, cwd: 'D:\\replacement' }
  const start = 60_000
  let now = start
  const scheduler = new ScheduledTasks(store, { machineId: 'A', now: () => now, changed() {},
    ready: () => '等待重新绑定目录', send: async () => assert.fail('must not send an overdue run'),
    schedule: () => ({ unref() {} }), cancel() {} })
  t.after(() => scheduler.dispose())
  const task = scheduler.create({ sessionId: 'session', conversationId: 'conversation', platformId: 'chatgpt' }, original,
    { type: 'scheduled_task', schedule: { kind: 'interval', minutes: 1 }, prompt: 'Run' }, 'same-host-directory')
  assert.equal(needsScheduledDirectoryRebind(original, replacement), true)
  assert.equal(needsScheduledDirectoryRebind(original, { ...original, cwd: 'c:\\ORIGINAL\\' }), false)
  assert.throws(() => scheduler.rebind('session', task.id, original), /已绑定/)

  now = start + 120_000
  scheduler.start()
  await scheduler.tick()
  assert.equal(store.runs('pending').length, 1)
  scheduler.rebind('session', task.id, replacement)
  assert.equal(store.runs('pending').length, 0)
  assert.equal(store.get(task.id).target.cwd, replacement.cwd)
  assert.equal(store.get(task.id).nextRunAt, now + 60_000)
})

test('an import interrupted during commit resumes without rewriting the report', t => {
  const { exe } = fixture(t)
  const portable = openPortableWorkspace(exe, () => 'host')
  try {
    const stage = createImportStage(portable.data)
    const staged = join(stage, 'workspace')
    mkdirSync(staged)
    writeFileSync(join(staged, 'fixture'), 'imported-data')
    const report = '{ "format": 1, "sessions": 1 }\n'
    writeFileSync(join(stage, IMPORT_READY), report)
    renameSync(portable.workspace, join(stage, 'previous'))
    renameSync(staged, portable.workspace)
    commitPortableImport(portable.data)
    assert.equal(readFileSync(join(portable.data, IMPORT_RESULT), 'utf8'), report)
    assert.equal(readFileSync(join(portable.workspace, 'fixture'), 'utf8'), 'imported-data')
    assert.equal(existsSync(stage), false)
  } finally { portable.release() }
})

test('an unowned import directory is retained', t => {
  const { exe } = fixture(t)
  const portable = openPortableWorkspace(exe, () => 'host')
  try {
    const stage = join(portable.data, IMPORT_STAGE)
    mkdirSync(stage)
    const file = join(stage, 'keep.txt')
    writeFileSync(file, 'keep')
    writeFileSync(join(stage, '.owner'), 'web2term-portable-')
    assert.throws(() => commitPortableImport(portable.data), /无法确认导入临时目录的归属/)
    assert.throws(() => createImportStage(portable.data), /无法确认导入临时目录的归属/)
    assert.equal(readFileSync(file, 'utf8'), 'keep')
  } finally { portable.release() }
})

test('a legacy import interrupted while writing its ownership marker can be retried', t => {
  const { exe } = fixture(t)
  const portable = openPortableWorkspace(exe, () => 'host')
  try {
    const stage = join(portable.data, IMPORT_STAGE)
    mkdirSync(stage)
    writeFileSync(join(stage, '.owner'), 'web2term-portable-')
    commitPortableImport(portable.data)
    assert.equal(existsSync(stage), false)
    assert.equal(createImportStage(portable.data), stage)
    mkdirSync(join(stage, 'workspace'))
    commitPortableImport(portable.data)
    assert.equal(existsSync(stage), false)
    assert.equal(existsSync(portable.workspace), true)
  } finally { portable.release() }
})

test('A → B → A preserves credentials, project mappings, drafts and account cleanup ownership', t => {
  const { exe, base } = fixture(t)
  const external = join(base, 'same name')
  mkdirSync(external)
  const key = 'focus-chat.draft.["session","claude",null]'
  const withHost = (id, run) => {
    const workspace = openPortableWorkspace(exe, () => id)
    const store = new ConversationStore(join(workspace.workspace, 'conversations.db'), workspace)
    try { return run(store) } finally { store.close(); workspace.release() }
  }
  const accountId = 'd5e777c8-06b3-4dea-9e10-b5b2481f6669'
  const hostKey = 'ssh.hostKey.["example.invalid",22]'
  const project = withHost('A', store => {
    store.setSetting(hostKey, 'SHA256:fixtureA')
    store.setSettings({ localMachineId: 'A', windowsAgentEnabledFor: 'owner-A', backendAuth: 'secret-A' })
    store.savePlatformAccountRecord('claude', { id: accountId, label: '测试', hasQuota: false })
    saveFixtureSession(store, 'session')
    store.writeFocusDraft(key, 'portable draft')
    return store.saveWorkspaceProject({ name: 'Test', directory: external })
  })
  withHost('B', store => {
    assert.equal(store.getSetting('localMachineId'), null)
    assert.equal(store.getSetting(hostKey), null)
    store.setSetting(hostKey, 'SHA256:fixtureB')
    assert.equal(store.getSetting('windowsAgentEnabledFor'), null)
    assert.equal(store.getSetting('backendAuth'), null)
    assert.equal(store.listWorkspaceProjects()[0].needsDirectory, true)
    assert.deepEqual(store.initializeFocusDrafts([[key, 'old host migration']]), { entries: [[key, 'portable draft']], sessionIds: ['session'] })
    assert.equal(store.listPlatformAccountRecords('claude').find(row => row.id === accountId).hasQuota, false)
    const cleanupKey = `cleanup.platformAccount.claude.${accountId}`
    store.setSetting(cleanupKey, '1')
    store.removePlatformAccountRecord('claude', accountId)
    assert.equal(store.getSetting(cleanupKey), null)
    store.setSetting(`portableHost:accountCleared:claude:${accountId}`, '1')
    store.setSettings({ localMachineId: 'B', backendAuth: 'secret-B' })
    store.saveWorkspaceProject({ ...project, directory: base })
    assert.equal(store.listWorkspaceProjects()[0].directory, base)
  })
  withHost('A', store => {
    assert.equal(store.getSetting('localMachineId'), 'A')
    assert.equal(store.getSetting(hostKey), 'SHA256:fixtureA')
    assert.equal(store.getSetting('backendAuth'), 'secret-A')
    assert.equal(store.listWorkspaceProjects()[0].directory, external)
    assert.equal(store.listPlatformAccountRecords('claude').length, 1)
    assert.equal(store.deletedPlatformAccounts()[0].accountId, accountId)
  })
})

test('deleting a session clears its text and skills and rejects orphaned migration or late writes', t => {
  const { exe } = fixture(t)
  const draft = 'focus-chat.draft.["removed","claude",null]'
  const skills = 'focus-chat.skills.["removed","claude","conversation","default"]'
  const kept = 'focus-chat.draft.["kept","chatgpt",null]'
  withPortableHost(exe, 'A', store => {
    saveFixtureSession(store, 'removed')
    saveFixtureSession(store, 'kept')
    assert.equal(store.writeFocusDraft(draft, 'delete this text'), true)
    assert.equal(store.writeFocusDraft(skills, '["git_review"]'), true)
    assert.equal(store.writeFocusDraft(kept, 'keep this text'), true)

    store.removeManagedSession('removed')
    assert.equal(store.writeFocusDraft(draft, 'late text'), false)
    assert.equal(store.writeFocusDraft(skills, '["scheduled_task"]'), false)
    assert.deepEqual(store.initializeFocusDrafts([[draft, 'old host text'], [skills, '["git_review"]']]),
      { entries: [[kept, 'keep this text']], sessionIds: ['kept'] })
    store.removeManagedSession('kept')
    assert.equal(store.canImportPortableWorkspace(), true)
  })

  // A pre-release database can already contain orphaned rows, including malformed keys.
  withPortableHost(exe, 'B', (store, workspace) => {
    const oldDb = new DatabaseSync(join(workspace.workspace, 'conversations.db'))
    try {
      const insert = oldDb.prepare('INSERT INTO focus_drafts (key, value) VALUES (?, ?)')
      insert.run(draft, 'orphaned text')
      insert.run(skills, '["git_review"]')
      insert.run('focus-chat.draft.not-json', 'malformed')
    } finally { oldDb.close() }
  })
  withPortableHost(exe, 'B', store => {
    assert.deepEqual(store.initializeFocusDrafts([[draft, 'stale localStorage']]), { entries: [], sessionIds: [] })
    assert.equal(store.canImportPortableWorkspace(), true)
  })
})

for (const [key, value] of [['theme', 'dark'], ['defaultPlatformId', 'claude'], ['userAvatarDataUrl', ''],
  ['defaultChatView', 'focus'], ['computerUseEnabled', '0']]) {
  test(`portable import protects the saved shared preference ${key}`, t => {
    const { exe } = fixture(t)
    withPortableHost(exe, 'A', store => {
      store.initializeFocusDrafts([])
      store.setSettings({ localMachineId: 'host id', backendUrl: 'https://host.invalid/', workspaceSessionId: '',
        'web2termSession:deleted': '', 'conversationCompaction:deleted': '' })
      assert.equal(store.portableImportBlocker(), null)
      store.setSetting(key, value)
      assert.equal(store.portableImportBlocker(), 'settings')
      assert.equal(store.canImportPortableWorkspace(), false)
    })
    withPortableHost(exe, 'B', store => {
      assert.equal(store.getSetting(key), value)
      assert.equal(store.portableImportBlocker(), 'settings')
    })
  })
}

test('portable import accepts seeded accounts and protects a changed default account', t => {
  const { exe } = fixture(t)
  withPortableHost(exe, 'A', store => {
    assert.equal(store.portableImportBlocker(), null)
    store.setPlatformAccountQuotaRecord('claude', 'default', false)
    assert.equal(store.portableImportBlocker(), 'settings')
    saveFixtureSession(store, 'session')
    assert.equal(store.portableImportBlocker(), 'content')
  })
})

test('portable SSH credentials follow the saved endpoint and stay isolated between workstation users', t => {
  const { exe } = fixture(t)
  const endpoint = { id: 'ssh-host', name: 'Example', host: 'primary.invalid', port: 22, username: 'alice' }
  const updated = { ...endpoint, username: 'bob' }
  const withHost = (id, run) => {
    const workspace = openPortableWorkspace(exe, () => id)
    const store = new ConversationStore(join(workspace.workspace, 'conversations.db'), workspace)
    try { return run(store) } finally { store.close(); workspace.release() }
  }
  withHost('A', store => {
    store.upsertSshHost({ ...endpoint, proxy: 'http://local-a.invalid:80', secret: 'fixture-ciphertext-a' })
    assert.equal(store.getSshSecret(endpoint.id), 'fixture-ciphertext-a')
    assert.equal(store.getSshSecret(endpoint.id, updated), '')
    assert.equal(store.listSshHosts()[0].username, endpoint.username)
    // A pre-release build stored ciphertext without a connection identity.
    store.setSetting(`credential:ssh:${endpoint.id}`, 'unbound-fixture-ciphertext')
  })
  withHost('B', store => {
    assert.equal(store.getSshSecret(endpoint.id), '')
    store.upsertSshHost({ ...updated, proxy: 'http://local-b.invalid:80', secret: 'fixture-ciphertext-b' })
    assert.equal(store.getSshSecret(endpoint.id), 'fixture-ciphertext-b')
  })
  withHost('A', store => {
    assert.equal(store.getSshSecret(endpoint.id), '')
    assert.equal(store.listSshHosts()[0].hasPassword, false)
    assert.equal(store.listSshHosts()[0].proxy, '')
    store.upsertSshHost({ ...endpoint, name: 'Renamed', proxy: 'http://local-a.invalid:80', secret: '' })
    assert.equal(store.getSshSecret(endpoint.id), 'fixture-ciphertext-a')
    assert.equal(store.getSetting(`credential:ssh:${endpoint.id}`), 'unbound-fixture-ciphertext')
  })
})

test('changing the SSH endpoint requires explicitly rebinding the schedule even on the same workstation', t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const store = new ScheduledTaskStore(db)
  const original = { machineId: 'A', transport: 'ssh', key: JSON.stringify(['saved-ssh-host', 'original.invalid:22']),
    cwd: '/work', label: 'SSH', sshEndpoint: 'alice' }
  const replacement = { ...original, key: JSON.stringify(['saved-ssh-host', 'replacement.invalid:2222']), sshEndpoint: 'bob' }
  assert.equal(sameScheduledTarget(original, replacement), false)
  const start = 60000
  const scheduler = new ScheduledTasks(store, { machineId: 'A', now: () => start, changed() {} })
  const task = scheduler.create({ sessionId: 'session', conversationId: 'conversation', platformId: 'chatgpt' }, original,
    { type: 'scheduled_task', schedule: { kind: 'interval', minutes: 1 }, prompt: 'Run' }, 'same-machine-ssh', true)
  assert.throws(() => scheduler.rebind('session', task.id, { ...replacement, key: JSON.stringify(['unrelated-host', 'replacement.invalid:2222']) }))
  scheduler.rebind('session', task.id, replacement)
  assert.equal(sameScheduledTarget(store.get(task.id).target, replacement), true)
  assert.equal(store.runs('pending').length, 0)
  assert.equal(store.get(task.id).nextRunAt, start + 60000)
})

test('portable SSH background tasks only match the exact connection that started them', () => {
  const host = { hostId: 'saved-host', address: 'example.invalid:22' }
  const alice = { host: 'example.invalid', port: 22, username: 'alice' }
  const saved = { ...host, endpoint: portableSshEndpointKey(host.hostId, alice) }
  const changed = { ...host, endpoint: portableSshEndpointKey(host.hostId, { ...alice, username: 'bob' }) }
  assert.equal(matchesBackgroundSshTarget(saved, { ...saved }), true)
  assert.equal(matchesBackgroundSshTarget(saved, changed), false)
  assert.equal(matchesBackgroundSshTarget(host, changed), false)
  assert.equal(matchesBackgroundSshTarget(host, { ...host }), true)
})

test('editing shared toolbox connections on B never attaches credentials saved for a different target on A', t => {
  const { exe } = fixture(t)
  const scope = { scope: 'ssh', hostId: 'remote' }
  const mysql = { ...scope, id: 'mysql', name: 'MySQL', host: 'a.invalid', port: 3306, username: 'alice', database: 'db' }
  const redis = { ...scope, id: 'redis', name: 'Redis', host: 'a.invalid', port: 6379, username: 'alice', tls: true, database: 0 }
  const nacos = { ...scope, id: 'nacos', name: 'Nacos', namespace: '', url: 'https://a.invalid/nacos?token=fixture-a' }
  const withHost = (id, run) => {
    const portable = openPortableWorkspace(exe, () => id)
    const store = new ConversationStore(join(portable.workspace, 'conversations.db'), portable)
    try { run(store) } finally { store.close(); portable.release() }
  }
  withHost('A', store => {
    store.upsertMysqlConnection({ ...mysql, secret: 'mysql-a' })
    store.upsertRedisConnection({ ...redis, secret: 'redis-a' })
    store.upsertNacosConnection(nacos)
  })
  withHost('B', store => {
    assert.equal(store.listNacosConnections('ssh', 'remote')[0].url, 'https://a.invalid/nacos')
    store.upsertMysqlConnection({ ...mysql, username: 'bob', secret: 'mysql-b' })
    store.upsertRedisConnection({ ...redis, tls: false, secret: 'redis-b' })
    store.upsertNacosConnection({ ...nacos, url: 'https://b.invalid/nacos?token=fixture-b' })
  })
  withHost('A', store => {
    assert.equal(store.listMysqlConnections('ssh', 'remote')[0].secret, '')
    assert.equal(store.listRedisConnections('ssh', 'remote')[0].secret, '')
    assert.equal(store.listNacosConnections('ssh', 'remote')[0].url, 'https://b.invalid/nacos')
  })
  withHost('B', store => {
    store.upsertMysqlConnection({ ...mysql, secret: '' })
    store.upsertRedisConnection({ ...redis, secret: '' })
    store.upsertNacosConnection({ ...nacos, url: 'https://a.invalid/nacos' })
  })
  withHost('A', store => {
    assert.equal(store.listMysqlConnections('ssh', 'remote')[0].secret, 'mysql-a')
    assert.equal(store.listRedisConnections('ssh', 'remote')[0].secret, 'redis-a')
    assert.equal(store.listNacosConnections('ssh', 'remote')[0].url, nacos.url)
  })
})

test('an explicitly rebound task skips overdue delivery and starts at the next trigger', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const store = new ScheduledTaskStore(db)
  const a = { machineId: 'A', transport: 'local', key: 'A', cwd: 'portable:Projects/a', label: '本机' }
  const b = { ...a, machineId: 'B', key: 'B' }
  const start = 60000
  const owner = { sessionId: 'session', conversationId: 'conversation', platformId: 'chatgpt' }
  const task = new ScheduledTasks(store, { now: () => start, changed() {} }).create(owner, a,
    { type: 'scheduled_task', schedule: { kind: 'interval', minutes: 1 }, prompt: 'Run' }, 'source', true)
  const now = start + 360000
  const deliveries = []
  const scheduler = new ScheduledTasks(store, { machineId: 'B', now: () => now, changed() {},
    ready: () => null, send: async (task, run) => { deliveries.push(run); return { outcome: 'ok' } },
    schedule: () => ({ unref() {} }), cancel() {} })
  scheduler.start()
  await scheduler.tick()
  assert.deepEqual(deliveries, [])
  assert.equal(store.get(task.id).nextRunAt, start + 60000)
  scheduler.rebind('session', task.id, b)
  await scheduler.tick()
  assert.deepEqual(deliveries, [])
  assert.equal(store.get(task.id).nextRunAt, now + 60000)
  assert.equal(store.runs('pending').length, 0)
  scheduler.dispose()
})

test('import preview rejects a source SQLite sidecar that is not a regular file', t => {
  const { base, exe } = fixture(t)
  const source = join(base, 'installed')
  const sourceDb = join(source, 'conversations.db')
  new ConversationStore(sourceDb).close()
  const release = acquireWorkspaceLock(join(source, INSTALLED_WORKSPACE_LOCK))
  release()
  mkdirSync(sourceDb + '-wal')
  const portable = openPortableWorkspace(exe, () => 'new host')
  try {
    assert.throws(() => previewInstalledImport(source, portable), /安装版数据库的辅助文件无效/)
  } finally { portable.release() }
})

test('import keeps WAL history, conversation lineage, attachments and Markdown exports and strips identities', async t => {
  const { base, exe } = fixture(t)
  const source = join(base, 'installed')
  const sourceDb = join(source, 'conversations.db')
  new ConversationStore(sourceDb).close()
  const release = acquireWorkspaceLock(join(source, INSTALLED_WORKSPACE_LOCK))
  const portable = openPortableWorkspace(exe, () => 'new host')
  const install = new DatabaseSync(sourceDb)
  try {
    install.exec('PRAGMA wal_autocheckpoint=0')
    const save = install.prepare('INSERT INTO settings (key,value) VALUES (?,?)')
    save.run('backendAuth', 'fixture ciphertext')
    save.run('localMachineId', 'old host')
    save.run('appearance.palette', 'forge')
    save.run('appearance.largeText', '1')
    save.run('appearance.reduceTransparency', '1')
    const toolsKey = 'conversationTools:["conversation","claude","target"]'
    save.run(toolsKey, JSON.stringify({ fileReadingEnabled: false, computerUseEnabled: false, scheduledTasksEnabled: true }))
    save.run(toolsKey + ':promptInjected', '1')
    const job = 'a9d137e8-5205-4d94-8402-a24be9a35a32'
    const oldJob = 'c9bbac08-e4a4-4fb2-aaa6-a31708aa5b53'
    const lineageKey = 'conversationContinuation:["claude","target"]'
    const lineage = JSON.stringify({ version: 1, jobId: oldJob, source: { platformId: 'claude', sessionId: 'first', conversationId: 'abc' },
      rootConversationId: 'abc', hiddenMessageIds: [], hiddenSourceIds: [] })
    save.run(lineageKey, lineage)
    const markdown = '# Active handoff'
    save.run('conversationCompaction:session', JSON.stringify({ state: { id: job, hasSource: false, hasSummary: true },
      summaryHash: createHash('sha256').update(markdown).digest('hex') }))
    const exports = [
      { parts: ['compactions', job, 'summary.md'], body: markdown },
      { parts: ['compactions', oldJob, 'source.md'], body: '# Historical snapshot' },
      { parts: ['claude', 'context-6eb10bbf-3cb4-4c0a-81a0-2129a0b333c7', 'claude-context.md'], body: '# Question context' }
    ]
    for (const item of exports) {
      const file = join(source, 'exports', ...item.parts)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, item.body)
    }
    writeFileSync(join(source, 'exports', 'compactions', oldJob, 'summary-interrupted.tmp'), 'incomplete temporary export')
    install.prepare('INSERT INTO workspace_projects (id,name,directory,created_at) VALUES (?,?,?,?)').run('project', 'WAL project', source, 1)
    install.exec("INSERT INTO managed_sessions (id, created_at, updated_at) VALUES ('session', 1, 1)")
    const draft = 'focus-chat.draft.["session","chatgpt",null]'
    const skill = 'focus-chat.skills.["session","chatgpt",null]'
    const insertDraft = install.prepare('INSERT INTO focus_drafts (key, value) VALUES (?, ?)')
    insertDraft.run(draft, '[]')
    insertDraft.run(skill, '[]')
    insertDraft.run('focus-chat.draft.["deleted","chatgpt",null]', 'orphan')
    const image = Buffer.from('fixture image')
    const digest = createHash('sha256').update(image).digest('hex')
    const name = digest + '.png'
    writeFileSync(join(source, 'attachments', name), image)
    install.exec("INSERT INTO conversations (id,url,title,created_at,updated_at) VALUES ('conversation','https://example.invalid','Saved',1,1)")
    install.exec("INSERT INTO conversation_messages (id,conversation_id,role,content,created_at) VALUES ('message','conversation','user','Saved',1)")
    install.prepare(`INSERT INTO message_attachments (id,message_id,kind,mime_type,file_name,storage_path,sha256,size_bytes,ordinal,created_at)
      VALUES ('attachment','message','image','image/png',?,?,?,?,0,1)`).run(name, name, digest, image.length)
    assert.throws(() => previewInstalledImport(source, portable), /正在使用/)
    release()
    assert.equal(existsSync(sourceDb + '-wal'), true)
    assert.equal(previewInstalledImport(source, portable).projects, 1)

    const scratch = join(source, INSTALLED_IMPORT_SNAPSHOT)
    mkdirSync(scratch)
    mkdirSync(join(scratch, '.owner'))
    mkdirSync(join(scratch, 'attachments'))
    writeFileSync(join(scratch, 'conversations.db'), 'interrupted snapshot')
    writeFileSync(join(scratch, 'keep.txt'), 'unrecognized file')
    await assert.rejects(() => stageInstalledImport(source, portable, () => true), /无法确认安装版导入快照的归属/)
    assert.equal(readFileSync(join(scratch, 'keep.txt'), 'utf8'), 'unrecognized file')
    assert.equal(readFileSync(join(scratch, 'conversations.db'), 'utf8'), 'interrupted snapshot')
    rmSync(join(scratch, 'keep.txt'))

    install.prepare('UPDATE message_attachments SET sha256=?').run('incorrect fixture hash')
    await assert.rejects(() => stageInstalledImport(source, portable, () => true), /附件校验失败/)
    assert.equal(existsSync(scratch), false)
    assert.deepEqual(readFileSync(join(source, 'attachments', name)), image)
    assert.equal(existsSync(join(portable.workspace, 'attachments', name)), false)
    assert.equal(existsSync(join(portable.data, IMPORT_STAGE)), false)
    install.prepare('UPDATE message_attachments SET sha256=?').run(digest)
    let emptyChecks = 0
    await assert.rejects(() => stageInstalledImport(source, portable, () => ++emptyChecks === 1), /导入期间工作区新增了内容/)
    assert.equal(existsSync(join(portable.data, IMPORT_STAGE)), false)
    const report = await stageInstalledImport(source, portable, () => true)
    assert.equal(report.attachments, 1)
    assert.equal(report.drafts, 1)
    assert.equal(report.exportFiles, exports.length)
    assert.equal(existsSync(join(portable.workspace, 'attachments', name)), false)
    assert.equal(existsSync(scratch), false)
    assert.equal(existsSync(sourceDb + '-wal'), true)
    assert.equal(install.prepare("SELECT value FROM settings WHERE key='backendAuth'").get().value, 'fixture ciphertext')
    portable.release()
    const reopened = openPortableWorkspace(exe, () => 'new host')
    try {
      assert.equal(importedWorkspaceReport(reopened).projects, 1)
      assert.deepEqual(readFileSync(join(reopened.workspace, 'attachments', name)), image)
      for (const item of exports) assert.equal(readFileSync(join(reopened.workspace, 'exports', ...item.parts), 'utf8'), item.body)
      assert.equal(existsSync(join(reopened.workspace, 'exports', 'compactions', oldJob, 'summary-interrupted.tmp')), false)
      const store = new ConversationStore(join(reopened.workspace, 'conversations.db'), reopened)
      try {
        assert.equal(store.getSetting('backendAuth'), null)
        assert.equal(store.getSetting('localMachineId'), null)
        assert.equal(store.getSetting('appearance.palette'), 'forge')
        assert.equal(store.getSetting('appearance.largeText'), '1')
        assert.equal(store.getSetting('appearance.reduceTransparency'), '1')
        assert.deepEqual(JSON.parse(store.getSetting(toolsKey)), { fileReadingEnabled: false, computerUseEnabled: false })
        assert.equal(store.getSetting(toolsKey + ':promptInjected'), null)
        assert.equal(store.getSetting(lineageKey), lineage)
        assert.equal(store.listWorkspaceProjects()[0].needsDirectory, true)
        assert.deepEqual(new Map(store.initializeFocusDrafts([]).entries), new Map([[draft, '[]'], [skill, '[]']]))
      } finally { store.close() }
    } finally { reopened.release() }
  } finally { install.close() }
})
