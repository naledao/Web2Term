// Offline unit tests for software-level "New conversation" on single-thread ChatGPT Dot pages.
// No Electron window, browser session, network, or real user data is touched.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Script } from 'node:vm'
import { test } from 'node:test'
import ts from 'typescript'

function loadTs(relativeUrl, mocks = {}) {
  const filename = new URL(relativeUrl, import.meta.url)
  const raw = readFileSync(filename, 'utf8')
  const transpiled = ts.transpileModule(raw, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const exports = {}
  const module = { exports }
  new Script(transpiled, { filename: filename.pathname }).runInNewContext({
    exports,
    module,
    require(specifier) {
      if (Object.hasOwn(mocks, specifier)) return mocks[specifier]
      throw new Error(`Unexpected require(${specifier}) in ${relativeUrl}`)
    },
    URL,
    RegExp,
    JSON,
    Map,
    Set,
    Array,
    Object,
    String,
    Boolean,
    Number,
    Promise,
    Error
  })
  return module.exports
}

function extractMethod(relativeUrl, className, methodName) {
  const source = readFileSync(new URL(relativeUrl, import.meta.url), 'utf8')
  const sf = ts.createSourceFile(relativeUrl, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  let match = ''
  const visit = node => {
    if (ts.isClassDeclaration(node) && node.name?.text === className) {
      for (const member of node.members) {
        if (ts.isMethodDeclaration(member) && ts.isIdentifier(member.name) && member.name.text === methodName) {
          match = source.slice(member.getStart(sf), member.end)
          return
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  assert.ok(match, `missing ${className}.${methodName} in ${relativeUrl}`)
  return match
}

const types = loadTs('../src/shared/types.ts', {
  './file-requests': { MAX_READ_FILES: 10 }
})

test('virtual Dot conversation IDs preserve URL mapping, stay under 160 chars, and reject invalid tokens', () => {
  const segment = 'a'.repeat(64) + '~' + 'b'.repeat(64)
  const baseId = types.chatgptDotConversationIdFromPath(`/dots/${segment}`)
  assert.equal(baseId, `dot:${segment}`)
  assert.equal(types.chatgptDotConversationPath(baseId), `/dots/${segment}`)

  const virtualId = types.createDotVirtualConversationId(baseId, '0123456789ab')
  assert.equal(virtualId, `dot:${segment}/w0123456789ab`)
  assert.ok(virtualId.length <= 160)
  assert.equal(types.isSavedConversationId(virtualId), true)
  assert.equal(types.chatgptDotConversationPath(virtualId), `/dots/${segment}`)

  // Re-deriving from an already virtual ID replaces the suffix instead of nesting it.
  assert.equal(types.createDotVirtualConversationId(virtualId, 'fedcba987654'), `dot:${segment}/wfedcba987654`)

  // Invalid inputs are rejected.
  assert.equal(types.createDotVirtualConversationId(baseId, 'BAD'), null)
  assert.equal(types.createDotVirtualConversationId(baseId, '0123456789ab1'), null)
  assert.equal(types.createDotVirtualConversationId('ordinary-uuid', '0123456789ab'), null)
})

test('a legacy Dot slug ending in :w and 12 hex digits still maps to its original URL', () => {
  const path = '/dots/thread:w0123456789ab'
  const baseId = types.chatgptDotConversationIdFromPath(path)
  assert.equal(baseId, 'dot:thread:w0123456789ab')
  assert.equal(types.chatgptDotConversationPath(baseId), path)
  const virtualId = types.createDotVirtualConversationId(baseId, 'fedcba987654')
  assert.equal(types.chatgptDotConversationPath(virtualId), path)
  assert.equal(types.isSavedConversationId(virtualId), true)
})

test('ChatGptEmbed.conversationIdAtPath resolves Dot virtual IDs and publishDotConversationChange announces without navigating', () => {
  const methods = [
    extractMethod('../src/main/embed.ts', 'ChatGptEmbed', 'conversationIdAtPath'),
    extractMethod('../src/main/embed.ts', 'ChatGptEmbed', 'publishDotConversationChange')
  ].join('\n')
  const js = ts.transpileModule(`class TestEmbed {\n${methods}\n}\nmodule.exports = TestEmbed`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const module = { exports: {} }
  new Script(js).runInNewContext({ module, exports: module.exports, RegExp })
  const TestEmbed = module.exports

  const embed = Object.assign(Object.create(TestEmbed.prototype), {
    platform: {
      conversationIdFromPath: pathname => types.chatgptConversationIdFromPath(pathname),
      ephemeralChat: null
    },
    ephemeralConversationId: null,
    handlers: {
      resolveDotConversationId: baseId => baseId === 'dot:thread-1' ? 'dot:thread-1/w001122334455' : baseId
    },
    lastCaptured: 'old-key',
    calls: [],
    dot: true,
    isDotPage() { return this.dot },
    invalidateComputerDocument() { this.calls.push('invalidate') },
    publishState() { this.calls.push('publish') },
    captureCurrentConversation() { this.calls.push('capture') }
  })

  assert.equal(embed.conversationIdAtPath('/dots/thread-1'), 'dot:thread-1/w001122334455')
  assert.equal(embed.conversationIdAtPath('/dots/thread-2'), 'dot:thread-2')
  assert.equal(embed.conversationIdAtPath('/c/12345678-1234-1234-1234-123456789abc'), '12345678-1234-1234-1234-123456789abc')

  embed.publishDotConversationChange()
  assert.equal(embed.lastCaptured, '')
  assert.deepEqual(embed.calls, ['invalidate', 'publish', 'capture'])

  // Non-Dot pages are ignored.
  embed.dot = false
  embed.lastCaptured = 'keep'
  embed.calls = []
  embed.publishDotConversationChange()
  assert.equal(embed.lastCaptured, 'keep')
  assert.deepEqual(embed.calls, [])
})

test('SessionRuntime.startFocusNewChat switches Dot to a persisted software conversation and enforces guards', async () => {
  const methods = [
    extractMethod('../src/main/session-runtime.ts', 'SessionRuntime', 'dotActiveConversationKey'),
    extractMethod('../src/main/session-runtime.ts', 'SessionRuntime', 'resolveDotConversationId'),
    extractMethod('../src/main/session-runtime.ts', 'SessionRuntime', 'startDotSoftwareNewChat'),
    extractMethod('../src/main/session-runtime.ts', 'SessionRuntime', 'startFocusNewChat'),
    extractMethod('../src/main/session-runtime.ts', 'SessionRuntime', 'taskRunning'),
    extractMethod('../src/main/session-runtime.ts', 'SessionRuntime', 'accountEmbedEntry')
  ].join('\n')
  const js = ts.transpileModule(`class TestRuntime {\n${methods}\n}\nmodule.exports = TestRuntime`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const module = { exports: {} }
  const defaultAccount = 'default'
  const collision = '001122334455'
  const recoveredToken = '5566778899ab'
  const tokens = []
  new Script(js).runInNewContext({
    module,
    exports: module.exports,
    URL,
    JSON,
    Boolean,
    Promise,
    randomBytes: size => tokens.length ? Buffer.from(tokens.shift(), 'hex') : randomBytes(size),
    DEFAULT_PLATFORM_ACCOUNT_ID: defaultAccount,
    platformForAccount: (id, accountId) => ({ id, accountId, homeUrl: 'https://chatgpt.com/' }),
    platformConversationLocation: (_platformId, url) => url ? {
      url, conversationId: types.chatgptDotConversationIdFromPath(new URL(url).pathname)
    } : null,
    chatgptDotConversationIdFromPath: types.chatgptDotConversationIdFromPath,
    chatgptDotConversationPath: types.chatgptDotConversationPath,
    createDotVirtualConversationId: types.createDotVirtualConversationId
  })
  const TestRuntime = module.exports

  const settings = new Map()
  const makeRuntime = ({ url = 'https://chatgpt.com/dots/thread-a', dot = true, busyFlags = {}, endTask,
    id = 'session-1', account = 'acc-1' } = {}) => {
    const events = []
    const embed = {
      isDotPage: () => dot,
      getState: () => ({ url }),
      getInterceptorStatus: () => ({ taskStartedAt: busyFlags.taskRunning ? 1 : null,
        taskFinishedAt: null, pendingQuestion: Boolean(busyFlags.pendingQuestion) }),
      async endTask() {
        events.push('endTask')
        await endTask?.()
      },
      async startNewChat() { events.push('startNewChat'); return true },
      publishDotConversationChange() {
        events.push('publishDotConversationChange')
        const baseId = types.chatgptDotConversationIdFromPath(new URL(url).pathname)
        entry.conversationId = runtime.resolveDotConversationId(baseId, runtime.accountScope('chatgpt'))
      }
    }
    const entry = { platform: { id: 'chatgpt' }, embed, conversationId: 'dot:thread-a' }
    const runtime = Object.assign(Object.create(TestRuntime.prototype), {
      id,
      disposed: false,
      pendingCompaction: { id: 'old' },
      pendingConversationMessages: new Map([['chatgpt', ['stale']]]),
      pendingContextUsage: new Map([['chatgpt', ['stale']]]),
      lastSubmissions: new Map([['chatgpt', 'sub-1']]),
      focusUiRecoveredTurn: { platformId: 'chatgpt', turnId: 't1' },
      focusFileRequest: { id: 'f1' },
      focusFileCache: { id: 'c1' },
      pendingGoal: 'old-goal',
      deferredCommands: new Set(['cmd']),
      taskEnded: true,
      focusSending: Boolean(busyFlags.focusSending),
      focusRevision: busyFlags.focusRevision ?? null,
      stoppingTask: busyFlags.stoppingTask ?? null,
      options: {
        store: {
          getSetting: key => settings.get(key) ?? null,
          conversationTitle: conversationId => `Title for ${conversationId}`,
          setSetting: (key, value) => { settings.set(key, value) }
        }
      },
      runner: { hasInFlightWork: () => Boolean(busyFlags.inFlight) },
      aiOutboundQueue: { stateFor: () => ({ pending: Boolean(busyFlags.queuePending) }) },
      embed,
      activeEmbed: () => entry,
      accountScope: () => account === defaultAccount ? undefined : account,
      accountLocations: () => new Map([['acc-1', url], ['acc-2', url], [defaultAccount, url]])
    })
    return { runtime, entry, events }
  }

  // Starts a new software conversation without navigating away (no startNewChat call).
  const first = makeRuntime()
  assert.equal(await first.runtime.startFocusNewChat(), 'ok')
  assert.deepEqual(first.events, ['endTask', 'publishDotConversationChange'])
  assert.match(first.entry.conversationId, /^dot:thread-a\/w[0-9a-f]{12}$/)
  assert.equal(first.runtime.pendingCompaction, null)
  assert.equal(first.runtime.pendingConversationMessages.size, 0)
  assert.equal(first.runtime.pendingContextUsage.size, 0)
  assert.equal(first.runtime.lastSubmissions.size, 0)
  assert.equal(first.runtime.focusUiRecoveredTurn, null)
  assert.equal(first.runtime.focusFileRequest, null)
  assert.equal(first.runtime.focusFileCache, null)
  assert.equal(first.runtime.pendingGoal, '')
  assert.equal(first.runtime.deferredCommands.size, 0)
  assert.equal(first.runtime.taskEnded, false)

  // Restore the saved Dot conversation and its title before opening the embed.
  const firstId = first.entry.conversationId
  const restarted = makeRuntime()
  const baseId = 'dot:thread-a'
  const restored = restarted.runtime.accountEmbedEntry('chatgpt', 'acc-1')
  assert.equal(restored.embed, null)
  assert.equal(restored.url, 'https://chatgpt.com/dots/thread-a')
  assert.equal(restored.conversationId, firstId)
  assert.equal(restored.title, `Title for ${firstId}`)
  assert.equal(restarted.runtime.accountEmbedEntry('chatgpt', 'acc-2').conversationId, baseId)
  assert.equal(makeRuntime({ id: 'session-2' }).runtime.accountEmbedEntry('chatgpt', 'acc-1').conversationId, baseId)
  const defaultRuntime = makeRuntime({ account: defaultAccount })
  assert.equal(await defaultRuntime.runtime.startFocusNewChat(), 'ok')
  assert.equal(restarted.runtime.accountEmbedEntry('chatgpt', defaultAccount).conversationId, defaultRuntime.entry.conversationId)
  assert.notEqual(defaultRuntime.entry.conversationId, firstId)

  // Clicking New conversation a second time yields a fresh distinct virtual ID.
  assert.equal(await first.runtime.startFocusNewChat(), 'ok')
  assert.notEqual(first.entry.conversationId, firstId)
  assert.match(first.entry.conversationId, /^dot:thread-a\/w[0-9a-f]{12}$/)

  // Corrupted setting falls back cleanly to baseId.
  settings.set(first.runtime.dotActiveConversationKey(baseId, 'acc-1'), 'invalid-value')
  assert.equal(first.runtime.resolveDotConversationId(baseId, 'acc-1'), 'dot:thread-a')

  // Rejects Dot list (/dots) where no thread is open.
  const listPage = makeRuntime({ url: 'https://chatgpt.com/dots' })
  assert.equal(await listPage.runtime.startFocusNewChat(), 'unavailable')
  assert.deepEqual(listPage.events, [])

  // Rejects busy states without calling endTask.
  for (const key of ['taskRunning', 'focusSending', 'focusRevision', 'stoppingTask', 'inFlight', 'queuePending', 'pendingQuestion']) {
    const busyCase = makeRuntime({ busyFlags: { [key]: key === 'focusRevision' ? {} : true } })
    assert.equal(await busyCase.runtime.startFocusNewChat(), 'busy', `expected busy for ${key}`)
    assert.deepEqual(busyCase.events, [])
    assert.deepEqual(busyCase.runtime.pendingCompaction, { id: 'old' })
  }

  const busyFlags = {}
  const queued = makeRuntime({ busyFlags, endTask() { busyFlags.queuePending = true } })
  assert.equal(await queued.runtime.startFocusNewChat(), 'busy')
  assert.deepEqual(queued.events, ['endTask'])
  assert.equal(settings.get(queued.runtime.dotActiveConversationKey(baseId, 'acc-1')), 'invalid-value')

  const changedAccount = makeRuntime({ endTask() { changedAccount.runtime.accountScope = () => 'acc-2' } })
  assert.equal(await changedAccount.runtime.startFocusNewChat(), 'unavailable')
  assert.deepEqual(changedAccount.events, ['endTask'])
  assert.equal(changedAccount.runtime.resolveDotConversationId(baseId, 'acc-2'), 'dot:thread-a')

  const parallel = makeRuntime()
  assert.deepEqual(await Promise.all([parallel.runtime.startFocusNewChat(), parallel.runtime.startFocusNewChat()]), ['ok', 'unavailable'])
  assert.deepEqual(parallel.events, ['endTask', 'endTask', 'publishDotConversationChange'])
  assert.equal(parallel.runtime.resolveDotConversationId(baseId, 'acc-1'), parallel.entry.conversationId)

  // Retry one collision without ending the active task on repeated collisions.
  const collisionCase = makeRuntime()
  const collidingId = `${baseId}/w${collision}`
  collisionCase.entry.conversationId = collidingId
  tokens.push(collision, collision)
  assert.equal(await collisionCase.runtime.startFocusNewChat(), 'unavailable')
  assert.deepEqual(collisionCase.events, [])
  assert.equal(collisionCase.entry.conversationId, collidingId)
  tokens.push(collision, recoveredToken)
  assert.equal(await collisionCase.runtime.startFocusNewChat(), 'ok')
  assert.equal(collisionCase.entry.conversationId, `${baseId}/w${recoveredToken}`)
  assert.deepEqual(tokens, [])

  // Non-Dot ChatGPT still uses embed.startNewChat().
  const normal = makeRuntime({ url: 'https://chatgpt.com/c/12345678-1234-1234-1234-123456789abc', dot: false })
  assert.equal(await normal.runtime.startFocusNewChat(), 'ok')
  assert.deepEqual(normal.events, ['startNewChat'])
})
