// Offline unit tests for managed session archive, unarchive, pause, and permanent delete.
// Run: node --experimental-sqlite --test tests/session-archive.test.mjs
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'
import { progressVmModules } from './fixtures/progress-vm-modules.mjs'

const require = createRequire(import.meta.url)

function load(path, overrides = {}) {
  const module = { exports: {} }
  const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  new Script(code, { filename: path }).runInNewContext({
    module, exports: module.exports, Buffer, console, URL, setTimeout, clearTimeout,
    require(name) {
      if (Object.hasOwn(progressVmModules, name)) return progressVmModules[name]
      if (Object.hasOwn(overrides, name)) return overrides[name]
      return require(name)
    }
  })
  return module.exports
}

const deepseekQuestion = load('../src/shared/deepseek-question.ts', {
  './types': {
    chatgptDotConversationIdFromPath: () => null,
    isConversationId: id => /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16}|[A-Za-z0-9_-]{33})$/i.test(id)
  }
})
const focusChat = load('../src/shared/focus-chat.ts')
const platformAccounts = load('../src/shared/platform-accounts.ts')
const scheduledShared = load('../src/shared/scheduled-tasks.ts')
const scheduledTaskStoreMod = load('../src/main/scheduled-task-store.ts', {
  '../shared/focus-chat': focusChat
})
const portableSettings = load('../src/main/portable-settings.ts')
const portableCredentials = load('../src/main/portable-credentials.ts', {
  './portable-settings': portableSettings
})
const portablePaths = load('../src/main/portable-paths.ts')
const focusDrafts = load('../src/shared/focus-drafts.ts', {
  './focus-skills': {},
  './platforms': { platformById: id => ['chatgpt', 'deepseek', 'claude', 'gemini', 'aistudio'].includes(id) }
})
const { ScheduledTasks } = load('../src/main/scheduled-tasks.ts', {
  '../shared/focus-chat': focusChat,
  '../shared/scheduled-tasks': scheduledShared,
  './scheduled-task-time': load('../src/main/scheduled-task-time.ts'),
  './scheduled-task-store': scheduledTaskStoreMod,
  './scheduled-task-target': load('../src/main/scheduled-task-target.ts')
})
const { ConversationStore } = load('../src/main/db.ts', {
  '../shared/focus-chat': focusChat,
  '../shared/focus-review': load('../src/shared/focus-review.ts'),
  '../shared/deepseek-question': deepseekQuestion,
  '../shared/platform-accounts': platformAccounts,
  '../shared/types': {
    isRecentCommandPayload: () => false,
    recentToolKind: () => 'command',
    terminalNotesOwnerKey: owner => JSON.stringify(owner)
  },
  './context-usage-store': load('../src/main/context-usage-store.ts', { '../shared/context-usage': load('../src/shared/context-usage.ts') }),
  './scheduled-task-store': scheduledTaskStoreMod,
  './computer-action-storage': load('../src/main/computer-action-storage.ts'),
  './computer-recovery': load('../src/main/computer-recovery.ts', { '../shared/autonomous-task': load('../src/shared/autonomous-task.ts') }),
  '../shared/computer-actions': load('../src/shared/computer-actions.ts'),
  '../shared/autonomous-task': load('../src/shared/autonomous-task.ts'),
  electron: {
    nativeImage: { createFromBuffer: () => ({ isEmpty: () => true }) },
    safeStorage: { isEncryptionAvailable: () => false, encryptString: value => Buffer.from(value), decryptString: value => value.toString() }
  },
  './portable-credentials': portableCredentials,
  './portable-paths': portablePaths,
  './portable-settings': portableSettings,
  '../shared/focus-drafts': focusDrafts,
  '../shared/background-tasks': { parseBackgroundOptions: () => null },
  '../shared/file-requests': { parseReadFilesRequest: () => null },
  './terminal-notes': { normalizeTerminalNotesDirectory: value => value, terminalNoteContentError: () => null },
  './execution-recovery': { recoverInterruptedExecutions: () => 0, interruptRunningCommands: () => 0 }
})

const sessionRecord = (id, overrides = {}) => ({
  id,
  title: `Session ${id}`,
  url: 'https://aistudio.google.com/prompts/new_chat',
  conversationId: null,
  platformId: 'aistudio',
  projectId: null,
  paused: false,
  promptInjectionEnabled: true,
  localCwd: 'C:\\demo',
  sshHostId: '',
  sshAttached: false,
  sshReconnect: false,
  sshCwd: '',
  sendDelaySeconds: 3,
  createdAt: 1000,
  ...overrides
})

function withTempDb(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'web2term-archive-test-'))
  const dbPath = join(dir, 'conversations.db')
  const store = new ConversationStore(dbPath)
  try {
    fn(store, dir, dbPath)
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

test('the clean transcript keeps prose and filters standalone project rules protocol with or without a legacy token', () => {
  const dir = mkdtempSync(join(tmpdir(), 'web2term-rules-filter-'))
  const dbPath = join(dir, 'conversations.db')
  let store
  try {
    const body = '{"type":"rules_save","rules":[{"text":"Run the offline tests"}]}'
    const reordered = '{"path":".","type":"rules_list"}'
    const readReq = '{"type":"rules_read","path":"AGENTS.md"}'
    const partial = '{"type":"rules_save","rules":[{"text":"streaming'
    const legacy = '{"turn":"W2T_RULES_0123456789abcdef0123456789abcdef","type":"rules_list","path":"."}'
    const fencedWithProse = '```json\n' + body + '\n```\n\n以上是项目约束保存请求示例。'
    const bareWithProse = body + ' 以上是格式说明。'
    const inlineProse = 'Here is an example: ' + body

    store = new ConversationStore(dbPath)
    for (const content of [body, '~~~json\n' + body + '\n~~~', '```json\n' + readReq + '\n```', 'JSON\n' + reordered, partial, legacy]) {
      assert.equal(store.appendConversationMessage('chat', 'assistant', content, null, 1000), null)
    }
    assert.ok(store.appendConversationMessage('chat', 'assistant', inlineProse, 'example', 1001))
    assert.ok(store.appendConversationMessage('chat', 'assistant', fencedWithProse, 'fenced-prose', 1002))
    assert.ok(store.appendConversationMessage('chat', 'assistant', bareWithProse, 'bare-prose', 1003))
    assert.ok(store.appendConversationMessage('chat', 'user', body, null, 1004))
    assert.equal(store.refreshAssistantMessageMarkdown('chat', 'example', body), false)
    assert.equal(store.refreshAssistantMessageMarkdown('chat', 'example', 'Updated example: ' + body), true)

    // Pre-existing historical tokenless/legacy protocol rows are filtered on read and purged on restart.
    store.close()
    store = null
    const raw = new DatabaseSync(dbPath)
    try {
      raw.prepare('INSERT INTO conversation_messages (id, conversation_id, role, source_message_id, content, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run('stale-tokenless', 'chat', 'assistant', 'src-stale-1', body, 2000)
      raw.prepare('INSERT INTO conversation_messages (id, conversation_id, role, source_message_id, content, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run('stale-fenced', 'chat', 'assistant', 'src-stale-2', '```json\n' + reordered + '\n```', 2001)
      raw.prepare('INSERT INTO conversation_messages (id, conversation_id, role, source_message_id, content, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run('stale-legacy', 'chat', 'assistant', 'src-stale-3', legacy, 2002)
      raw.prepare('INSERT INTO conversation_messages (id, conversation_id, role, source_message_id, content, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run('keep-user', 'chat', 'user', null, legacy, 2003)
    } finally {
      raw.close()
    }

    store = new ConversationStore(dbPath)
    const messages = store.listConversationMessages('chat')
    assert.deepEqual(
      messages.map(m => ({ role: m.role, content: m.content })),
      [
        { role: 'assistant', content: 'Updated example: ' + body },
        { role: 'assistant', content: fencedWithProse },
        { role: 'assistant', content: bareWithProse },
        { role: 'user', content: body },
        { role: 'user', content: legacy }
      ]
    )
    const verifyRaw = new DatabaseSync(dbPath)
    try {
      assert.equal(verifyRaw.prepare('SELECT COUNT(*) AS n FROM conversation_messages WHERE id IN (?, ?, ?)').get('stale-tokenless', 'stale-fenced', 'stale-legacy').n, 0)
    } finally {
      verifyRaw.close()
    }
  } finally {
    store?.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('migrates legacy managed_sessions without archived_at and keeps upsert from unarchiving', () => {
  const dir = mkdtempSync(join(tmpdir(), 'web2term-archive-mig-'))
  const dbPath = join(dir, 'conversations.db')
  let store
  try {
    const legacy = new DatabaseSync(dbPath)
    legacy.exec(`
      CREATE TABLE managed_sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL DEFAULT '',
        conversation_id TEXT,
        platform_id TEXT NOT NULL DEFAULT 'chatgpt',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      INSERT INTO managed_sessions (id, title, url, conversation_id, platform_id, created_at, updated_at)
      VALUES ('legacy-1', 'Legacy Chat', 'https://chatgpt.com/', NULL, 'chatgpt', 100, 100);
    `)
    legacy.close()

    store = new ConversationStore(dbPath)
    assert.deepEqual(store.listManagedSessions().map(s => s.id), ['legacy-1'])
    assert.deepEqual(store.listArchivedManagedSessions(), [])
    assert.equal(store.archiveManagedSession('legacy-1', 2000), true)
    assert.equal(store.archiveManagedSession('legacy-1', 3000), false)
    assert.deepEqual(store.listManagedSessions(), [])
    assert.deepEqual(store.listArchivedManagedSessions().map(s => ({ id: s.id, archivedAt: s.archivedAt })), [
      { id: 'legacy-1', archivedAt: 2000 }
    ])

    // Upserting after archive must not clear archived_at.
    store.upsertManagedSession(sessionRecord('legacy-1', { title: 'Updated' }))
    assert.deepEqual(store.listManagedSessions(), [])
    assert.equal(store.getManagedSession('legacy-1')?.archivedAt, 2000)

    assert.equal(store.unarchiveManagedSession('legacy-1', 4000), true)
    assert.equal(store.unarchiveManagedSession('legacy-1', 5000), false)
    assert.deepEqual(store.listManagedSessions().map(s => s.id), ['legacy-1'])
    assert.deepEqual(store.listArchivedManagedSessions(), [])
  } finally {
    store?.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('pauseSession pauses enabled scheduled tasks and cancels pending runs without deleting them', () => {
  withTempDb((store) => {
    const changed = []
    const scheduler = new ScheduledTasks(store.scheduledTasks, {
      ready: () => null,
      send: async () => ({ outcome: 'ok' }),
      changed: id => changed.push(id),
      now: () => 10_000
    })
    store.upsertManagedSession(sessionRecord('s1', { conversationId: 'conv-1' }))
    const task = scheduler.create(
      { sessionId: 's1', platformId: 'aistudio', conversationId: 'conv-1' },
      { scope: 'local', hostId: 'local', cwd: 'C:\\demo' },
      { type: 'scheduled_task', schedule: { kind: 'interval', minutes: 5 }, prompt: 'ping' },
      'src-1'
    )
    store.scheduledTasks.insertRun(task, 10_000, 10_000, 'manual:1')
    scheduler.pauseSession('s1')

    const tasks = store.scheduledTasks.tasks('s1')
    assert.equal(tasks.length, 1)
    assert.equal(tasks[0].enabled, false)
    assert.equal(tasks[0].deleted, false)
    const runs = store.scheduledTasks.taskRuns(task.id)
    assert.equal(runs[0].status, 'cancelled')
    assert.match(runs[0].message, /归档/)
    assert.equal(changed.includes('s1'), true)
  })
})

test('purgeArchivedManagedSession deletes exclusive data and preserves shared conversations, attachments, and continuation ancestors', () => {
  withTempDb((store, dir, dbPath) => {
    const convExclusive = '11111111-1111-1111-1111-111111111111'
    const convShared = '22222222-2222-2222-2222-222222222222'
    const convAncestor = '33333333-3333-3333-3333-333333333333'
    const convKeptTarget = '44444444-4444-4444-4444-444444444444'
    const jobExclusive = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
    const jobKept = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'

    const sharedBytes = Buffer.from('shared-image-bytes')
    const exclusiveBytes = Buffer.from('exclusive-image-bytes')

    store.upsertManagedSession(sessionRecord('s-arch', {
      conversationId: convExclusive,
      chatgptWorkspace: JSON.stringify({ accountId: 'default', locations: { default: `https://chatgpt.com/c/${convShared}` } })
    }))
    store.upsertManagedSession(sessionRecord('s-live', {
      conversationId: convKeptTarget,
      platformId: 'chatgpt',
      chatgptWorkspace: JSON.stringify({ accountId: 'default', locations: { default: `https://chatgpt.com/c/${convShared}` } })
    }))

    // Active session cannot be purged.
    assert.equal(store.purgeArchivedManagedSession('s-arch'), false)

    // Seed conversations & messages & attachments.
    store.upsert({ id: convExclusive, url: 'https://aistudio.google.com/prompts/new_chat', title: 'Exclusive' })
    store.upsert({ id: convShared, url: `https://chatgpt.com/c/${convShared}`, title: 'Shared' })
    store.upsert({ id: convAncestor, url: `https://chatgpt.com/c/${convAncestor}`, title: 'Ancestor' })
    store.upsert({ id: convKeptTarget, url: `https://chatgpt.com/c/${convKeptTarget}`, title: 'KeptTarget' })

    const msgEx = store.appendConversationMessage(convExclusive, 'user', 'hi exclusive', 'm1', 1000, [
      { fileName: 'only.png', mimeType: 'image/png', dataBase64: exclusiveBytes.toString('base64'), width: 10, height: 10 },
      { fileName: 'shared.png', mimeType: 'image/png', dataBase64: sharedBytes.toString('base64'), width: 10, height: 10 }
    ])
    const msgSh = store.appendConversationMessage(convShared, 'user', 'hi shared', 'm2', 1000, [
      { fileName: 'shared.png', mimeType: 'image/png', dataBase64: sharedBytes.toString('base64'), width: 10, height: 10 }
    ])
    assert.ok(msgEx && msgSh)

    const rawDb = new DatabaseSync(dbPath)
    try {
    const exAtt = rawDb.prepare('SELECT storage_path FROM message_attachments WHERE message_id = ? AND file_name = ?').get(msgEx, 'only.png').storage_path
    const shAtt = rawDb.prepare('SELECT storage_path FROM message_attachments WHERE message_id = ? AND file_name = ?').get(msgSh, 'shared.png').storage_path
    assert.equal(existsSync(join(dir, 'attachments', exAtt)), true)
    assert.equal(existsSync(join(dir, 'attachments', shAtt)), true)

    // Seed focus_turns, background_tasks, scheduled_tasks, executions, recent_command_json, context_usage, autonomous_tasks, computer_*
    rawDb.prepare('INSERT INTO focus_turns (id, session_id, platform_id, conversation_id, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)').run('ft-ex', 's-arch', 'aistudio', convExclusive, '{}', 1000)
    rawDb.prepare('INSERT INTO focus_turns (id, session_id, platform_id, conversation_id, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)').run('ft-anc', 's-arch', 'chatgpt', convAncestor, '{}', 1000)
    rawDb.prepare('INSERT INTO focus_turns (id, session_id, platform_id, conversation_id, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)').run('ft-sh', 's-live', 'chatgpt', convShared, '{}', 1000)
    rawDb.prepare('INSERT INTO background_tasks (id, session_id, payload, active, created_at) VALUES (?, ?, ?, 0, 1000)').run('bg-ex', 's-arch', '{}')
    rawDb.prepare('INSERT INTO executions (message_id, conversation_id, command, status, created_at) VALUES (?, ?, ?, ?, ?)').run('exec-ex', convExclusive, 'echo 1', 'done', 1000)
    rawDb.prepare('INSERT INTO executions (message_id, conversation_id, command, status, created_at) VALUES (?, ?, ?, ?, ?)').run('exec-sh', convShared, 'echo 2', 'done', 1000)
    rawDb.prepare('INSERT INTO recent_command_json (conversation_id, message_id, payload_json, created_at) VALUES (?, ?, ?, ?)').run(convExclusive, 'exec-ex', '{}', 1000)
    rawDb.prepare('INSERT INTO context_usage (id, platform_id, conversation_id, category, state, tokens, characters, images, files, created_at) VALUES (?, ?, ?, ?, ?, 1, 1, 0, 0, 1000)').run('cu-ex', 'aistudio', convExclusive, 'injection', 'sent')
    rawDb.prepare('INSERT INTO autonomous_tasks (id, session_id, platform_id, conversation_id, source_submission_id, generation, payload) VALUES (?, ?, ?, ?, ?, 1, ?)').run('at-ex', 's-arch', 'aistudio', convExclusive, 'sub-1', '{}')
    rawDb.prepare(`INSERT INTO computer_action_claims (execution_id, session_id, platform_id, conversation_id, task_id, generation, machine_id, source_message_id, grant_token, action, kind, request_json, request_hash, created_at)
      VALUES ('ca-1', 's-arch', 'aistudio', ?, 'at-ex', 1, 'm1', 'sm-1', 'gt-1', 'click', 'action', '{}', 'h1', 1000)`).run(convExclusive)
    rawDb.prepare(`INSERT INTO computer_actions (execution_id, execution_state, execution_fact, delivery_state, created_at, updated_at)
      VALUES ('ca-1', 'completed', 'executed', 'sent', 1000, 1000)`).run()
    rawDb.prepare(`INSERT INTO computer_observations (execution_id, image_id, sha256, mime_type, delivery_state, created_at, updated_at)
      VALUES ('ca-1', 'img-1', 'sha1', 'image/png', 'sent', 1000, 1000)`).run()

    store.scheduledTasks.save({
      id: 'st-ex',
      owner: { sessionId: 's-arch', platformId: 'aistudio', conversationId: convExclusive },
      target: { scope: 'local', hostId: 'local', cwd: '' },
      sourceKey: 'sk-ex',
      schedule: { kind: 'interval', minutes: 5 },
      prompt: 'hi',
      enabled: false,
      deleted: false,
      revision: 1,
      nextRunAt: 2000,
      createdAt: 1000,
      updatedAt: 1000
    })

    // Settings keys: session-scoped, exclusive conversation-scoped, compaction, and live continuation ancestor.
    store.setSetting('unseenCompletedCount:s-arch', '2')
    store.setSetting('web2termSession:s-arch', '{"agentId":"a"}')
    store.setSetting('focusConversationReview:s-arch', '[]')
    store.setSetting('conversationCompaction:s-arch', JSON.stringify({ state: { id: jobExclusive, owner: { platformId: 'aistudio', conversationId: convExclusive } } }))
    store.setSetting(`compactionView:${jobExclusive}`, '{}')
    store.setSetting(`compactionView:${jobKept}`, '{}')
    store.setSetting(`dotActiveConversation:${JSON.stringify(['s-arch', '', 'dot-base'])}`, 'dot-base:w1')
    store.setSetting(`conversationTools:${JSON.stringify(['draft', 's-arch', 'aistudio'])}`, '{}')
    store.setSetting(`conversationTools:${JSON.stringify(['conversation', 'aistudio', convExclusive])}:promptInjected`, '1')
    store.setSetting(`conversationTools:${JSON.stringify(['conversation', 'chatgpt', convShared])}:promptInjected`, '1')
    store.setSetting(`conversationContinuation:${JSON.stringify(['chatgpt', convKeptTarget])}`, JSON.stringify({
      version: 1,
      jobId: jobKept,
      source: { sessionId: 's-arch', platformId: 'chatgpt', conversationId: convAncestor }
    }))

    // Archive and purge.
    assert.equal(store.archiveManagedSession('s-arch', 5000), true)
    assert.equal(store.purgeArchivedManagedSession('s-arch'), true)
    assert.equal(store.getManagedSession('s-arch'), null)

    const count = (sql, ...args) => Number(rawDb.prepare(sql).get(...args).n)
    // Exclusive session & conversation records gone.
    assert.equal(count('SELECT COUNT(*) AS n FROM focus_turns WHERE session_id = ?', 's-arch'), 0)
    assert.equal(count('SELECT COUNT(*) AS n FROM background_tasks WHERE session_id = ?', 's-arch'), 0)
    assert.equal(count('SELECT COUNT(*) AS n FROM scheduled_tasks WHERE session_id = ?', 's-arch'), 0)
    assert.equal(count('SELECT COUNT(*) AS n FROM autonomous_tasks WHERE session_id = ?', 's-arch'), 0)
    assert.equal(count('SELECT COUNT(*) AS n FROM computer_action_claims WHERE session_id = ?', 's-arch'), 0)
    assert.equal(count('SELECT COUNT(*) AS n FROM computer_actions WHERE execution_id = ?', 'ca-1'), 0)
    assert.equal(count('SELECT COUNT(*) AS n FROM computer_observations WHERE execution_id = ?', 'ca-1'), 0)
    assert.equal(count('SELECT COUNT(*) AS n FROM conversations WHERE id = ?', convExclusive), 0)
    assert.equal(count('SELECT COUNT(*) AS n FROM conversation_messages WHERE conversation_id = ?', convExclusive), 0)
    assert.equal(count('SELECT COUNT(*) AS n FROM executions WHERE conversation_id = ?', convExclusive), 0)
    assert.equal(count('SELECT COUNT(*) AS n FROM recent_command_json WHERE conversation_id = ?', convExclusive), 0)
    assert.equal(count('SELECT COUNT(*) AS n FROM context_usage WHERE conversation_id = ?', convExclusive), 0)
    assert.equal(store.getSetting('unseenCompletedCount:s-arch'), null)
    assert.equal(store.getSetting('web2termSession:s-arch'), null)
    assert.equal(store.getSetting('focusConversationReview:s-arch'), null)
    assert.equal(store.getSetting('conversationCompaction:s-arch'), null)
    assert.equal(store.getSetting(`compactionView:${jobExclusive}`), null)
    assert.equal(store.getSetting(`dotActiveConversation:${JSON.stringify(['s-arch', '', 'dot-base'])}`), null)
    assert.equal(store.getSetting(`conversationTools:${JSON.stringify(['draft', 's-arch', 'aistudio'])}`), null)
    assert.equal(store.getSetting(`conversationTools:${JSON.stringify(['conversation', 'aistudio', convExclusive])}:promptInjected`), null)
    assert.equal(existsSync(join(dir, 'attachments', exAtt)), false)

    // Shared conversation, shared attachment, and kept continuation ancestor/snapshot remain intact.
    assert.equal(count('SELECT COUNT(*) AS n FROM conversations WHERE id = ?', convShared), 1)
    assert.equal(count('SELECT COUNT(*) AS n FROM conversation_messages WHERE conversation_id = ?', convShared), 1)
    assert.equal(count('SELECT COUNT(*) AS n FROM executions WHERE conversation_id = ?', convShared), 1)
    assert.equal(store.getSetting(`conversationTools:${JSON.stringify(['conversation', 'chatgpt', convShared])}:promptInjected`), '1')
    assert.equal(existsSync(join(dir, 'attachments', shAtt)), true)
    assert.equal(count('SELECT COUNT(*) AS n FROM conversations WHERE id = ?', convAncestor), 1)
    assert.equal(store.getSetting(`compactionView:${jobKept}`), '{}')
    } finally {
      rawDb.close()
    }
  })
})
