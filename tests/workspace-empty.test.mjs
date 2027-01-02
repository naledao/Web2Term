// User-run offline regressions for the real workspace lifecycle functions.
// Run: node --test tests/workspace-empty.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const source = readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8')
const ast = ts.createSourceFile('index.ts', source, ts.ScriptTarget.ES2022, true)
const functions = ['focusManagerWindow', 'showEmptyWorkspace', 'showWorkspaceManager', 'restoreWorkspaceSelection', 'archiveSession', 'unarchiveSession', 'deleteArchivedSession']
const code = functions.map(name => {
  const declaration = ast.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === name)
  assert.ok(declaration, `${name} exists`)
  return declaration.getText(ast)
}).join('\n')
const compiled = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText

function fixture(ids = [], current = ids[0] ?? null, groups = []) {
  const disposed = []
  const snapshots = []
  const persisted = []
  const selected = []
  const archived = []
  const paused = []
  const persistedRuntimes = []
  const unarchived = []
  const purged = []
  const savedRecords = new Map()
  let archivedBroadcasts = 0
  let splashCloses = 0
  let shown = 0
  const runtimes = new Map(ids.map(id => [id, { id, web2term: null, mountedTerminals: { web2termShells: () => [] }, getGroupId: () => null, dispose() { disposed.push(id) }, setActive() {} }]))
  const context = {
    runtimes, currentSessionId: current, currentGroupId: null, workspaceOpenSshDialog: true,
    managerWindow: { isDestroyed: () => false, isMinimized: () => false, show() { shown++ }, focus() {}, restore() {} },
    nacosViews: new Map(), pendingQuestionsBySession: new Map(), web2termConnection: null,
    scheduledTasks: { pauseSession(id) { paused.push(id) } },
    store: {
      groups: { listGroups: () => groups, getGroup: id => groups.find(group => group.id === id) },
      getManagedSession(id) { return savedRecords.get(id) ?? null },
      archiveManagedSession(id, ts) { archived.push({ id, ts }); const row = savedRecords.get(id); if (row) row.archivedAt = ts ?? 1; return true },
      unarchiveManagedSession(id) { unarchived.push(id); const row = savedRecords.get(id); if (row) row.archivedAt = null; return true },
      purgeArchivedManagedSession(id) { purged.push(id); return savedRecords.get(id)?.archivedAt != null },
      getSetting() { return null },
      setSetting() {}
    },
    splashWindow: null, splashClosing: false, managerStartup: null, quitting: false, portableTrialStarting: false,
    writeEmbedVisibilityDiagnostic() {}, humanVerificationsBySession: new Map(), usageLimitsBySession: new Map(),
    parseWeb2termBinding() { return null },
    platformById() { return { id: 'chatgpt' } },
    CHATGPT_PLATFORM: { id: 'chatgpt' },
    persistManagedSession(runtime) { persistedRuntimes.push(runtime) },
    persistWorkspaceState() { persisted.push({ id: context.currentSessionId, sshDialog: context.workspaceOpenSshDialog }) },
    broadcastWorkspaceState() { snapshots.push({ id: context.currentSessionId, sshDialog: context.workspaceOpenSshDialog }) },
    closeSplashWindow() { splashCloses++ }, showManagerWhenReady() {}, markSessionViewed() {}, refreshTaskbarCount() {},
    broadcastManagedSessions() {}, broadcastArchivedSessions() { archivedBroadcasts++ }, broadcastSshTransfers() {},
    createSession() { throw new Error('An implicit chat must never be created') },
    disconnectUnusedWeb2term() { throw new Error('Unexpected remote disconnect') },
    selectGroup(id, memberId = null) { context.currentGroupId = id; context.currentSessionId = memberId; return true },
    selectSession(id, sshDialog = false) { selected.push(id); context.currentSessionId = id; context.workspaceOpenSshDialog = sshDialog; return true }
  }
  const actions = new Script(`${compiled}\n({ showEmptyWorkspace, showWorkspaceManager, restoreWorkspaceSelection, archiveSession, unarchiveSession, deleteArchivedSession })`).runInNewContext(context)
  return { actions, context, runtimes, disposed, snapshots, persisted, selected, archived, paused, unarchived, purged, savedRecords, persistedRuntimes, get archivedBroadcasts() { return archivedBroadcasts }, get splashCloses() { return splashCloses }, get shown() { return shown } }
}

test('restoration saves each final state once and broadcasts only complete session and group lists', () => {
  const names = ['restoreManagedSessions', 'persistManagedSession', 'broadcastManagedSessions', 'broadcastGroups']
  const body = names.map(name => ast.statements.find(node =>
    ts.isFunctionDeclaration(node) && node.name?.text === name).getText(ast)).join('\n')
  const records = Array.from({ length: 100 }, (_, i) => ({ id: String(i), platformId: 'chatgpt' }))
  const sent = [], saved = [], bindings = [], hostSettings = []
  let count = 0, reads = 0
  const ctx = {
    pendingRestoreWrites: null, platformById: () => ({}),
    store: {
      listManagedSessions() { reads++; return records },
      portableSessionDirectoryReference(id, reference, directory) {
        assert.equal(id, '3')
        assert.equal(reference, 'previous')
        assert.equal(directory, '/workspace/3')
        return 'relative/3'
      },
      setSettings(settings) { hostSettings.push({ ...settings }) },
      upsertManagedSession(row) { saved.push(row) },
      setSetting(key, value) { bindings.push([key, JSON.parse(value)]) }
    },
    IpcChannels: { managerSessionsChanged: 'sessions', groupsChanged: 'groups' },
    managerWindow: { isDestroyed: () => false, webContents: { send: (...args) => sent.push(args) } },
    managedSessions: () => count, groupManager: { listSummaries: () => count },
    inheritWorkspaceProjectNotes(_store, rows) { assert.equal(rows, records) },
    createSession(_kind, activate, record) {
      assert.equal(activate, false)
      assert.equal(record, records[count++])
      const runtime = {
        id: record.id, isDisposed: () => false, cwd: '',
        persistentState: () => ({ id: record.id, localCwd: runtime.cwd }),
        portableLocalState: () => record.id === '3' ? { reference: 'previous', directory: runtime.cwd } : null,
        setPortableLocalReference(reference) { assert.equal(reference, 'relative/3') },
        web2term: record.id === '3' ? {
          reconnectOnStartup: true, hostId: 'example', persistentBinding: () => ({ cwd: runtime.cwd, reconnect: true })
        } : null
      }
      ctx.persistManagedSession(runtime)
      runtime.cwd = '/workspace/' + record.id
      ctx.persistManagedSession(runtime)
      ctx.broadcastManagedSessions()
      ctx.broadcastGroups()
    }
  }
  new Script(ts.transpileModule(body, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText).runInNewContext(ctx)
  ctx.restoreManagedSessions(ctx.store)
  assert.equal(reads, 1)
  assert.deepEqual(saved, records.map(({ id }) => id === '3'
    ? { id, localCwd: 'relative/3', sshReconnect: false } : { id, localCwd: '/workspace/' + id }))
  assert.deepEqual(hostSettings, [{
    'portableHost:paused:3': '0', 'portableHost:sshReconnect:3': '', 'portableHost:deviceReconnect:3': 'example'
  }])
  assert.deepEqual(bindings, [['web2termSession:3', { cwd: '/workspace/3', reconnect: false }]])
  assert.deepEqual(sent, [['sessions', 100], ['groups', 100]])
  ctx.broadcastManagedSessions()
  assert.equal(sent.length, 3, 'normal updates resume immediately')
  ctx.createSession = () => { throw new Error('failed restore') }
  assert.throws(() => ctx.restoreManagedSessions(ctx.store), /failed restore/)
  assert.equal(ctx.pendingRestoreWrites, null)
})

test('archiving the last chat disposes it, pauses tasks, keeps records, and broadcasts an empty workspace', () => {
  const app = fixture(['last'])
  assert.equal(app.actions.archiveSession('last'), true)
  assert.equal(app.runtimes.size, 0)
  assert.equal(app.context.currentSessionId, null)
  assert.deepEqual(app.disposed, ['last'])
  assert.deepEqual(app.paused, ['last'])
  assert.deepEqual(app.archived.map(entry => entry.id), ['last'])
  assert.equal(app.archivedBroadcasts, 1)
  assert.equal(app.persistedRuntimes.length, 1)
  assert.deepEqual(app.persisted, [{ id: null, sshDialog: false }])
  assert.deepEqual(app.snapshots, [{ id: null, sshDialog: false }])
  assert.deepEqual(app.selected, [])
})

test('restoring zero chats, including a stale last selection, stays empty and releases the splash', () => {
  for (const savedId of ['', 'deleted-chat']) {
    const app = fixture()
    app.actions.restoreWorkspaceSelection(savedId, true)
    assert.equal(app.runtimes.size, 0)
    assert.equal(app.context.currentSessionId, null)
    assert.equal(app.context.workspaceOpenSshDialog, false)
    assert.equal(app.splashCloses, 1)
    assert.deepEqual(app.persisted, [{ id: null, sshDialog: false }])
  }
})

test('showing an empty workspace does not create a chat', () => {
  const app = fixture()
  assert.equal(app.actions.showWorkspaceManager(), true)
  assert.equal(app.runtimes.size, 0)
  assert.equal(app.shown, 1)
})

test('archiving an active chat selects an existing chat when one remains', () => {
  const app = fixture(['first', 'second'])
  assert.equal(app.actions.archiveSession('first'), true)
  assert.deepEqual(app.selected, ['second'])
  assert.equal(app.context.currentSessionId, 'second')
  assert.equal(app.snapshots.length, 0)
})

test('archiving a background chat does not change the active chat', () => {
  const app = fixture(['active', 'background'])
  assert.equal(app.actions.archiveSession('background'), true)
  assert.equal(app.context.currentSessionId, 'active')
  assert.deepEqual(app.selected, [])
  assert.deepEqual(app.snapshots, [])
})

test('unarchiving rolls back if session restore fails and refuses active sessions', () => {
  const app = fixture(['active'])
  app.savedRecords.set('active', { id: 'active', platformId: 'chatgpt', archivedAt: null })
  assert.equal(app.actions.unarchiveSession('active'), false)

  app.savedRecords.set('arch-1', { id: 'arch-1', platformId: 'chatgpt', archivedAt: 12345 })
  app.context.createSession = () => null
  assert.equal(app.actions.unarchiveSession('arch-1'), false)
  assert.deepEqual(app.unarchived, ['arch-1'])
  assert.deepEqual(app.archived, [{ id: 'arch-1', ts: 12345 }])
  assert.equal(app.savedRecords.get('arch-1').archivedAt, 12345)
})

test('permanent delete refuses active sessions and purges archived sessions', () => {
  const app = fixture(['active'])
  app.savedRecords.set('active', { id: 'active', platformId: 'chatgpt', archivedAt: 123 })
  assert.equal(app.actions.deleteArchivedSession('active'), false)
  assert.deepEqual(app.purged, [])

  app.savedRecords.set('arch-1', { id: 'arch-1', platformId: 'chatgpt', archivedAt: 456 })
  assert.equal(app.actions.deleteArchivedSession('arch-1'), true)
  assert.deepEqual(app.purged, ['arch-1'])
  assert.equal(app.archivedBroadcasts, 1)
})

test('startup restores an existing selection and SSH dialog, or falls back to an existing chat', () => {
  const app = fixture(['first', 'saved'])
  app.actions.restoreWorkspaceSelection('saved', true)
  assert.equal(app.context.currentSessionId, 'saved')
  assert.equal(app.context.workspaceOpenSshDialog, true)
  app.actions.restoreWorkspaceSelection('missing', false)
  assert.equal(app.context.currentSessionId, 'first')
  assert.equal(app.splashCloses, 0)
})


test('restoring a group keeps only a member belonging to that group selected', () => {
  const app = fixture(['member', 'standalone'], null, [{ id: 'group', archivedAt: null }])
  app.runtimes.get('member').getGroupId = () => 'group'
  app.actions.restoreWorkspaceSelection('member', false, 'group')
  assert.equal(app.context.currentGroupId, 'group')
  assert.equal(app.context.currentSessionId, 'member')
  app.actions.restoreWorkspaceSelection('standalone', false, 'group')
  assert.equal(app.context.currentGroupId, 'group')
  assert.equal(app.context.currentSessionId, null)
})
