// Isolated offline tests only: no Electron, user database, shell, or network.
// Run with Node.js 22.12+ using: node --experimental-sqlite --test tests/group-attachments.test.mjs
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const compile = source => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX }
}).outputText

function loadTs(relativePath, deps = {}) {
  const exports = {}
  const module = { exports }
  const code = compile(readFileSync(new URL(relativePath, import.meta.url), 'utf8'))
  new Script(code, { filename: relativePath }).runInNewContext({
    exports,
    module,
    Date,
    Math,
    Map,
    Set,
    JSON,
    Number,
    String,
    Array,
    Object,
    Error,
    Promise,
    AbortController,
    AbortSignal,
    RegExp,
    Buffer,
    console: { log() {}, info() {}, warn() {}, error() {}, debug() {} },
    structuredClone,
    require(name) {
      if (Object.hasOwn(deps, name)) return deps[name]
      if (name === 'node:crypto') return { createHash, randomUUID }
      if (name === 'node:fs') return { existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync }
      if (name === 'node:os') return os
      if (name === 'node:path') return path
      throw new Error('Unexpected test dependency: ' + name)
    }
  })
  return module.exports
}

const groupChat = loadTs('../src/shared/group-chat.ts')
const groupRoleSync = loadTs('../src/shared/group-role-sync.ts')
const platformAccounts = loadTs('../src/shared/platform-accounts.ts')
const coordinators = loadTs('../src/main/group-coordinators.ts')
const groupStoreMod = loadTs('../src/main/group-store.ts', { '../shared/group-chat': groupChat })
const groupManagerMod = loadTs('../src/main/group-manager.ts', {
  '../shared/group-chat': groupChat,
  '../shared/group-role-sync': groupRoleSync,
  '../shared/platform-accounts': platformAccounts,
  './group-store': groupStoreMod
})

const {
  GROUP_MAX_BATCH_BYTES,
  GROUP_MAX_FILES,
  GROUP_PROMPT_TEXT_MAX,
  GROUP_USER_TEXT_MAX,
  formatGroupAttachmentSize,
  formatGroupDeltaPrompt,
  isGroupImageMimeType,
  sanitizeGroupAttachmentFileName,
  validGroupFiles
} = groupChat
const { AccountSendCoordinator, ResourceLeaseCoordinator } = coordinators
const { GroupStore } = groupStoreMod
const { GroupManager } = groupManagerMod
const tick = () => new Promise(resolve => setImmediate(resolve))

function makeInput(fileName, mimeType, bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes, 'utf8')
  return {
    fileName,
    mimeType,
    sizeBytes: buf.length,
    dataBase64: buf.toString('base64')
  }
}

function createTempAttachmentsDir() {
  return mkdtempSync(path.join(os.tmpdir(), 'web2term-group-att-test-'))
}

function createTestDb() {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE managed_sessions (
      id TEXT PRIMARY KEY,
      group_id TEXT,
      archived_at INTEGER,
      updated_at INTEGER
    );
    CREATE TABLE message_attachments (
      id TEXT PRIMARY KEY,
      storage_path TEXT NOT NULL
    );
  `)
  return db
}

function createManagerHarness({ attachmentsDir, onSend }) {
  const db = createTestDb()
  const store = new GroupStore(db, {
    attachmentsDir,
    onAttachmentsRemoved(storagePaths) {
      const checkMessage = db.prepare('SELECT 1 FROM message_attachments WHERE storage_path = ? LIMIT 1')
      for (const storagePath of storagePaths) {
        if (checkMessage.get(storagePath) || store.isStoragePathReferenced(storagePath)) continue
        const full = path.join(attachmentsDir, storagePath)
        if (existsSync(full)) unlinkSync(full)
      }
    }
  })
  const runtimes = new Map()
  const accountSendCoordinator = new AccountSendCoordinator()
  const resourceLeaseCoordinator = new ResourceLeaseCoordinator()
  let counter = 0
  const manager = new GroupManager({
    store,
    accountSendCoordinator,
    resourceLeaseCoordinator,
    listAccounts: () => [{ id: 'default', label: '默认账号', hasQuota: true, sortOrder: 0, createdAt: 0, updatedAt: 0 }],
    listProjectNames: () => new Map(),
    getRuntime: id => runtimes.get(id),
    createMemberRuntime: ({ group, platformId, accountId, name }) => {
      const id = 'sess-' + (++counter)
      db.prepare('INSERT INTO managed_sessions (id, group_id, archived_at, updated_at) VALUES (?, ?, NULL, ?)').run(id, group.id, Date.now())
      let groupId = group.id
      const rt = {
        id,
        getGroupId: () => groupId,
        setGroupId: next => { groupId = next },
        getTitle: () => name,
        getPlatformId: () => platformId,
        getAccountId: () => accountId,
        getConversationId: () => 'conv-' + id,
        getKind: () => 'local',
        getTarget: () => '本机',
        getCwd: () => 'C:\\repo',
        getLocalCwd: () => 'C:\\repo',
        getSshHostId: () => '',
        getProjectId: () => null,
        isLoaded: () => true,
        isBusy: () => false,
        isTaskRunning: () => false,
        isDisposed: () => false,
        listPendingExecutions: () => [],
        canApproveGroupExecution: () => false,
        getPendingQuestion: () => null,
        ensureLoadedForGroup() {},
        async sendGroupTurn(request) {
          return onSend ? onSend(rt, request) : 'ok'
        },
        async runExecutionFromGroup() {},
        async skipExecutionFromGroup() {},
        async answerQuestionFromGroup() { return {} },
        async cancelQuestionFromGroup() { return {} },
        async stopGroupGeneration() { return 'ok' },
        async resetForGroup() {},
        async unloadChatPages() {}
      }
      runtimes.set(id, rt)
      return rt
    },
    getLastSlotBounds: () => null,
    archiveMemberSession: id => {
      db.prepare('UPDATE managed_sessions SET archived_at = ? WHERE id = ?').run(Date.now(), id)
    },
    unarchiveMemberSession: id => {
      db.prepare('UPDATE managed_sessions SET archived_at = NULL WHERE id = ?').run(id)
    },
    purgeArchivedMemberSession: id => {
      db.prepare('DELETE FROM managed_sessions WHERE id = ?').run(id)
    },
    onGroupsChanged() {},
    onGroupSnapshotChanged() {},
    onSessionsChanged() {}
  })
  return { db, store, manager, runtimes }
}

test('validGroupFiles and filename helpers enforce limits and Windows safety', () => {
  const png = makeInput('shot.png', 'image/png', Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  assert.equal(validGroupFiles([png]), true)
  assert.equal(validGroupFiles([png, png, png]), true)
  assert.equal(validGroupFiles([png, png, png, png]), false)
  assert.equal(validGroupFiles([{ ...png, fileName: 'a/b.png' }]), false)
  assert.equal(validGroupFiles([{ ...png, sizeBytes: 0, dataBase64: '' }]), false)
  assert.equal(validGroupFiles([{ ...png, mimeType: 'not-a-mime' }]), false)
  assert.equal(isGroupImageMimeType('image/png'), true)
  assert.equal(isGroupImageMimeType('application/pdf'), false)
  assert.equal(sanitizeGroupAttachmentFileName('CON.txt'), '_CON.txt')
  assert.equal(sanitizeGroupAttachmentFileName('a<b>:c?.png '), 'a_b__c_.png')
  assert.equal(formatGroupAttachmentSize(512), '1 KB')
  assert.equal(formatGroupAttachmentSize(2 * 1024 * 1024), '2.0 MB')
  assert.equal(GROUP_MAX_FILES, 3)
  assert.equal(GROUP_MAX_BATCH_BYTES, 25 * 1024 * 1024)
})

test('GroupStore persists attachments, deduplicates files, indexes pure attachments, and guards shared files', () => {
  const dir = createTempAttachmentsDir()
  try {
    const db = createTestDb()
    const store = new GroupStore(db, {
      attachmentsDir: dir,
      onAttachmentsRemoved(storagePaths) {
        const checkMessage = db.prepare('SELECT 1 FROM message_attachments WHERE storage_path = ? LIMIT 1')
        for (const storagePath of storagePaths) {
          if (checkMessage.get(storagePath) || store.isStoragePathReferenced(storagePath)) continue
          const full = path.join(dir, storagePath)
          if (existsSync(full)) unlinkSync(full)
        }
      }
    })
    const g1 = store.createGroup({ title: 'G1' })
    const g2 = store.createGroup({ title: 'G2' })
    const sharedBytes = Buffer.from('shared-image-bytes')
    const sharedFile = makeInput('shared.png', 'image/png', sharedBytes)
    const pdfBytes = Buffer.from('%PDF-1.4\nhello')
    const pdfFile = makeInput('spec.pdf', 'application/pdf', pdfBytes)

    // Pure attachment message with empty text gets contextSeq and appears in unread messages.
    const m1 = store.appendMessage({
      groupId: g1.id,
      senderKind: 'user',
      senderName: '我',
      text: '',
      attachments: [sharedFile, pdfFile]
    })
    assert.ok(m1.contextSeq > 0)
    assert.equal(m1.attachments?.length, 2)
    assert.equal(m1.attachments[0].kind, 'image')
    assert.equal(m1.attachments[1].kind, 'file')

    const unread = store.listUnreadMessages(g1.id, 0)
    assert.equal(unread.length, 1)
    assert.equal(unread[0].id, m1.id)
    assert.equal(unread[0].attachments?.length, 2)

    assert.equal(store.readAttachmentDataUrl(m1.attachments[0].id), `data:image/png;base64,${sharedBytes.toString('base64')}`)
    assert.equal(store.readAttachmentDataUrl(m1.attachments[1].id), null)

    const sharedHash = createHash('sha256').update(sharedBytes).digest('hex')
    const sharedPath = `${sharedHash}.png`
    const pdfHash = createHash('sha256').update(pdfBytes).digest('hex')
    const pdfPath = `${pdfHash}.pdf`
    assert.equal(existsSync(path.join(dir, sharedPath)), true)
    assert.equal(existsSync(path.join(dir, pdfPath)), true)

    // Same file referenced by single-chat message_attachments and G2.
    db.prepare('INSERT INTO message_attachments (id, storage_path) VALUES (?, ?)').run('single-1', sharedPath)
    store.appendMessage({
      groupId: g2.id,
      senderKind: 'user',
      senderName: '我',
      text: 'reuse',
      attachments: [sharedFile]
    })

    // Resetting G1 removes unreferenced PDF but keeps shared image!
    store.resetGroup(g1.id)
    assert.equal(existsSync(path.join(dir, pdfPath)), false)
    assert.equal(existsSync(path.join(dir, sharedPath)), true)

    // Archiving & deleting G2 still keeps shared image because single-chat references it.
    store.archiveGroup(g2.id)
    store.deleteArchivedGroup(g2.id)
    assert.equal(existsSync(path.join(dir, sharedPath)), true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('formatGroupDeltaPrompt summarizes historical attachments and strictly bounds inlineHistory', () => {
  const longText = 'A'.repeat(4000)
  const unread = Array.from({ length: 12 }, (_, idx) => ({
    id: `m-${idx}`,
    groupId: 'g1',
    seq: idx + 1,
    contextSeq: idx + 1,
    senderKind: idx % 2 === 0 ? 'user' : 'agent',
    senderAgentId: idx % 2 === 0 ? null : 'a1',
    senderName: idx % 2 === 0 ? '我' : 'A',
    senderColor: '#10a37f',
    senderPlatformId: idx % 2 === 0 ? null : 'chatgpt',
    targetAgentIds: [],
    targetAll: false,
    replyToSeq: null,
    text: idx === 0 ? '' : longText,
    status: 'done',
    error: '',
    syncCount: 0,
    executions: [],
    ...(idx === 0 ? {
      attachments: [{
        id: 'att-1', messageId: 'm-0', kind: 'image', mimeType: 'image/png',
        fileName: 'ui.png', sha256: 'abc', width: null, height: null, sizeBytes: 4096, ordinal: 0
      }]
    } : {}),
    createdAt: idx,
    updatedAt: idx
  }))
  const formatted = formatGroupDeltaPrompt({
    group: { title: 'Test', dispatchMode: 'auto_relay' },
    self: { id: 'a2', name: 'B', rolePrompt: 'Reviewer', platformId: 'claude' },
    agents: [
      { id: 'a1', name: 'A', platformId: 'chatgpt', muted: false },
      { id: 'a2', name: 'B', platformId: 'claude', muted: false }
    ],
    unreadMessages: unread,
    triggerText: '',
    triggerAttachments: [{ fileName: 'error.png', kind: 'image', mimeType: 'image/png', sizeBytes: 2048 }],
    inlineHistory: true
  })
  assert.equal(formatted.historyMarkdown, null)
  assert.equal(formatted.historyFileName, null)
  assert.ok(formatted.prompt.length <= GROUP_PROMPT_TEXT_MAX)
  assert.match(formatted.prompt, /【随本条上传的附件】error\.png（图片，2 KB）/)
  assert.match(formatted.prompt, /【近期群消息增量】/)
  assert.match(formatted.prompt, /请查看随消息上传的图片或附件并回复。/)

  const withRelayOverflow = formatGroupDeltaPrompt({
    group: { title: 'Test', dispatchMode: 'auto_relay' },
    self: { id: 'a2', name: 'B', rolePrompt: '', platformId: 'claude' },
    agents: [{ id: 'a2', name: 'B', platformId: 'claude', muted: false }],
    unreadMessages: unread.slice(0, 1),
    triggerText: 'X'.repeat(GROUP_USER_TEXT_MAX + 500),
    isAutoRelay: true,
    inlineHistory: true
  })
  assert.equal(withRelayOverflow.historyMarkdown, null)
  assert.ok(withRelayOverflow.prompt.length <= GROUP_PROMPT_TEXT_MAX)
  assert.match(withRelayOverflow.prompt, /接力正文过长已截断/)

  const historyFileSummary = formatGroupDeltaPrompt({
    group: { title: 'Test', dispatchMode: 'mention' },
    self: { id: 'a2', name: 'B', rolePrompt: '', platformId: 'claude' },
    agents: [{ id: 'a2', name: 'B', platformId: 'claude', muted: false }],
    unreadMessages: unread.slice(0, 1),
    triggerText: '看看'
  })
  assert.match(historyFileSummary.historyMarkdown ?? '', /（仅附件）/)
  assert.match(historyFileSummary.historyMarkdown ?? '', /ui\.png（图片，4 KB）（未随本条重新上传/)
})

test('GroupManager fans out duplicate-named attachments, inlines history at 3 files, falls back on unsupported-file-type, retries, and relays current-turn attachments', async () => {
  const dir = createTempAttachmentsDir()
  const calls = []
  let mixedFallbackTriggered = false
  let failOnceForRetry = false
  try {
    const { store, manager } = createManagerHarness({
      attachmentsDir: dir,
      async onSend(rt, req) {
        const snapshot = {
          sessionId: rt.id,
          name: rt.getTitle(),
          text: req.text,
          fileNames: (req.attachments ?? []).map(item => item.fileName),
          mimeTypes: (req.attachments ?? []).map(item => item.mimeType),
          paths: (req.attachments ?? []).map(item => item.path),
          pathsExistDuringSend: (req.attachments ?? []).every(item => existsSync(item.path)),
          contents: (req.attachments ?? []).map(item => readFileSync(item.path, 'utf8'))
        }
        calls.push(snapshot)
        if (rt.getTitle() === 'B' && snapshot.fileNames.some(name => name.startsWith('group-context-'))) {
          if (!mixedFallbackTriggered) {
            mixedFallbackTriggered = true
            return 'unsupported-file-type'
          }
        }
        if (failOnceForRetry) {
          failOnceForRetry = false
          return 'upload-failed'
        }
        return 'ok'
      }
    })

    const group = store.createGroup({ title: 'Attachments', dispatchMode: 'auto_relay', allOrder: 'parallel' })
    const a = manager.addAgent(group.id, { name: 'A', platformId: 'chatgpt', accountId: 'default' })
    const b = manager.addAgent(group.id, { name: 'B', platformId: 'claude', accountId: 'default' })

    // Seed an unread message so history .md would normally be attached.
    store.appendMessage({ groupId: group.id, senderKind: 'user', senderName: '我', text: '历史消息 1' })

    // 1. Send 2 duplicate-named attachments to @A @B; B rejects mixed upload once and falls back to inlineHistory.
    const dup1 = makeInput('image.png', 'image/png', 'IMG-ONE')
    const dup2 = makeInput('image.png', 'image/png', 'IMG-TWO')
    manager.sendUserMessage(group.id, { text: '@A @B 看这两张图', files: [dup1, dup2] })
    await tick()
    await tick()
    await tick()

    const callsForA = calls.filter(item => item.name === 'A')
    const callsForB = calls.filter(item => item.name === 'B')
    assert.equal(callsForA.length, 1)
    assert.equal(callsForA[0].pathsExistDuringSend, true)
    assert.equal(callsForA[0].fileNames.length, 3)
    assert.deepEqual([...callsForA[0].fileNames.slice(0, 2)], ['image.png', 'image.png'])
    assert.notEqual(callsForA[0].paths[0], callsForA[0].paths[1])
    assert.deepEqual([...callsForA[0].contents.slice(0, 2)], ['IMG-ONE', 'IMG-TWO'])
    assert.equal(callsForA[0].paths.every(p => !existsSync(p)), true)

    assert.equal(callsForB.length, 2)
    assert.equal(callsForB[0].fileNames.length, 3)
    assert.equal(callsForB[1].fileNames.length, 2)
    assert.deepEqual([...callsForB[1].fileNames], ['image.png', 'image.png'])
    assert.match(callsForB[1].text, /【近期群消息增量】/)

    // 2. Sending 3 attachments automatically inlines history (never exceeds 3 files).
    calls.length = 0
    store.appendMessage({ groupId: group.id, senderKind: 'user', senderName: '我', text: '历史消息 2' })
    manager.sendUserMessage(group.id, {
      text: '@A 三附件测试',
      files: [
        makeInput('1.png', 'image/png', '1'),
        makeInput('2.png', 'image/png', '2'),
        makeInput('3.pdf', 'application/pdf', '3')
      ]
    })
    await tick()
    await tick()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].fileNames.length, 3)
    assert.deepEqual([...calls[0].fileNames], ['1.png', '2.png', '3.pdf'])
    assert.match(calls[0].text, /【近期群消息增量】/)

    // 3. Auto-relay from A -> B forwards current-turn user attachments, and retry re-sends them too.
    calls.length = 0
    const relayFile = makeInput('bug.png', 'image/png', 'BUG-SHOT')
    failOnceForRetry = true
    manager.sendUserMessage(group.id, { text: '@A', files: [relayFile] })
    await tick()
    await tick()
    const failedReply = store.listMessages(group.id, 50).filter(m => m.senderAgentId === a.id).at(-1)
    assert.equal(failedReply.status, 'failed')
    assert.match(failedReply.error, /消息附件上传失败/)

    // Retry re-sends bug.png.
    calls.length = 0
    manager.retryMessageDelivery(group.id, failedReply.id)
    await tick()
    await tick()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].fileNames[0], 'bug.png')
    assert.equal(calls[0].contents[0], 'BUG-SHOT')

    // A completes and hands off to B -> B receives bug.png!
    calls.length = 0
    const activeRetryDelivery = manager.getSnapshot(group.id).deliveries.filter(d => d.messageId === failedReply.id).at(-1)
    assert.ok(activeRetryDelivery)
    manager.onAgentReplySettled(a.sessionId, '已定位问题。\n【交接】@B', activeRetryDelivery.id)
    await tick()
    await tick()
    await tick()
    const bRelayCalls = calls.filter(item => item.name === 'B')
    assert.ok(bRelayCalls.length >= 1)
    assert.equal(bRelayCalls.at(-1).fileNames[0], 'bug.png')
    assert.equal(bRelayCalls.at(-1).contents[0], 'BUG-SHOT')

    // Verify stored user attachment bytes remain untouched after all dispatches.
    const storedMsg = store.listMessages(group.id, 50).find(m => m.senderKind === 'user' && m.attachments?.[0]?.fileName === 'bug.png')
    assert.ok(storedMsg)
    assert.equal(store.readAttachmentBytes(storedMsg.attachments[0].id)?.bytes.toString('utf8'), 'BUG-SHOT')

    // 4. Subsequent text-only message does NOT carry old attachments.
    calls.length = 0
    manager.sendUserMessage(group.id, { text: '@B 新问题无图' })
    await tick()
    await tick()
    const freshCall = calls.find(item => item.name === 'B')
    assert.ok(freshCall)
    assert.equal(freshCall.fileNames.includes('bug.png'), false)

    // 5. Missing file on disk fails cleanly.
    const missingMsg = store.appendMessage({
      groupId: group.id,
      senderKind: 'user',
      senderName: '我',
      text: 'missing',
      attachments: [makeInput('gone.png', 'image/png', 'WILL-BE-DELETED')]
    })
    const goneRecord = store.getAttachmentRecord(missingMsg.attachments[0].id)
    unlinkSync(path.join(dir, goneRecord.storagePath))
    const reply = store.appendMessage({
      groupId: group.id,
      senderKind: 'agent',
      senderAgentId: a.id,
      senderName: 'A',
      senderPlatformId: 'chatgpt',
      replyToSeq: missingMsg.seq,
      text: '',
      status: 'failed'
    })
    manager.retryMessageDelivery(group.id, reply.id)
    await tick()
    await tick()
    const updatedReply = store.getMessage(reply.id)
    assert.equal(updatedReply.status, 'failed')
    assert.match(updatedReply.error, /已丢失/)
    assert.equal(b.id !== a.id, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
