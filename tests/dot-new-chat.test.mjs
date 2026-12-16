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

test('a real Dot slug ending in :w and 12 hex digits preserves its URL while legacy :w virtual IDs still resolve with context', () => {
  const path = '/dots/thread:w0123456789ab'
  const baseId = types.chatgptDotConversationIdFromPath(path)
  assert.equal(baseId, 'dot:thread:w0123456789ab')
  assert.equal(types.chatgptDotConversationPath(baseId), path)
  const virtualId = types.createDotVirtualConversationId(baseId, 'fedcba987654')
  assert.equal(virtualId, 'dot:thread:w0123456789ab/wfedcba987654')
  assert.equal(types.chatgptDotConversationPath(virtualId), path)
  assert.equal(types.isSavedConversationId(virtualId), true)

  // Disambiguating a saved Windows legacy `:w<12 hex>` virtual ID requires the original thread/URL.
  const legacyVirtual = 'dot:thread:w0123456789ab'
  assert.equal(types.isDotVirtualConversationIdFor(legacyVirtual, 'dot:thread'), true)
  assert.equal(types.isDotVirtualConversationIdFor(legacyVirtual, baseId), false)
  assert.equal(types.resolveDotConversationPath(legacyVirtual, { baseId: 'dot:thread' }), '/dots/thread')
  assert.equal(types.resolveDotConversationPath(legacyVirtual, { url: 'https://chatgpt.com/dots/thread' }), '/dots/thread')
  assert.equal(types.resolveDotConversationPath(legacyVirtual, { url: 'https://chatgpt.com/dots/thread:w0123456789ab' }), path)
  assert.equal(types.resolveDotConversationPath(legacyVirtual), path)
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
    extractMethod('../src/main/session-runtime.ts', 'SessionRuntime', 'dotConversationUrl'),
    extractMethod('../src/main/session-runtime.ts', 'SessionRuntime', 'startDotSoftwareNewChat'),
    extractMethod('../src/main/session-runtime.ts', 'SessionRuntime', 'startFocusNewChat'),
    extractMethod('../src/main/session-runtime.ts', 'SessionRuntime', 'taskRunning')
  ].join('\n')
  const js = ts.transpileModule(`class TestRuntime {\n${methods}\n}\nmodule.exports = TestRuntime`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const module = { exports: {} }
  new Script(js).runInNewContext({
    module,
    exports: module.exports,
    URL,
    JSON,
    Boolean,
    Promise,
    randomBytes,
    CHATGPT_ORIGIN: types.CHATGPT_ORIGIN,
    chatgptDotConversationIdFromPath: types.chatgptDotConversationIdFromPath,
    createDotVirtualConversationId: types.createDotVirtualConversationId,
    isDotVirtualConversationIdFor: types.isDotVirtualConversationIdFor,
    legacyDotVirtualBaseConversationId: types.legacyDotVirtualBaseConversationId,
    resolveDotConversationPath: types.resolveDotConversationPath
  })
  const TestRuntime = module.exports

  const settings = new Map()
  const makeRuntime = ({ id = 'session-1', account = 'acc-1', url = 'https://chatgpt.com/dots/thread-a', dot = true, busyFlags = {}, savedConversations = [], endTask } = {}) => {
    const events = []
    let currentAccount = account
    let currentUrl = url
    const embed = {
      isDotPage: () => dot,
      getState: () => ({ url: currentUrl }),
      getInterceptorStatus: () => ({
        taskStartedAt: busyFlags.taskRunning ? 1 : null,
        taskFinishedAt: null,
        pendingQuestion: Boolean(busyFlags.pendingQuestion)
      }),
      async endTask() {
        events.push('endTask')
        await endTask?.()
      },
      async startNewChat() { events.push('startNewChat'); return true },
      publishDotConversationChange() {
        events.push('publishDotConversationChange')
        const baseId = types.chatgptDotConversationIdFromPath(new URL(currentUrl).pathname)
        entry.conversationId = runtime.resolveDotConversationId(baseId)
      }
    }
    const entry = { platform: { id: 'chatgpt' }, embed, conversationId: 'dot:thread-a' }
    const runtime = Object.create(TestRuntime.prototype)
    Object.defineProperties(runtime, Object.getOwnPropertyDescriptors({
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
      get focusSending() { return Boolean(busyFlags.focusSending) },
      get focusRevision() { return busyFlags.focusRevision ?? null },
      get stoppingTask() { return busyFlags.stoppingTask ?? null },
      options: {
        store: {
          getSetting: key => settings.get(key) ?? null,
          setSetting: (key, value) => { settings.set(key, value) },
          list: () => savedConversations
        }
      },
      activePlatform: {
        conversationUrl: convId => types.CHATGPT_ORIGIN + (types.chatgptDotConversationPath(convId) ?? `/c/${convId}`)
      },
      runner: { hasInFlightWork: () => Boolean(busyFlags.inFlight) },
      aiOutboundQueue: { stateFor: () => ({ pending: Boolean(busyFlags.queuePending) }) },
      embed,
      activeEmbed: () => entry,
      accountScope: () => currentAccount,
      setAccount: next => { currentAccount = next },
      setUrl: next => { currentUrl = next }
    }))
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

  // Simulated restart resolves to the persisted virtual conversation ID.
  const firstId = first.entry.conversationId
  const restarted = makeRuntime()
  assert.equal(restarted.runtime.resolveDotConversationId('dot:thread-a'), firstId)

  // Workspace and account isolation keep separate virtual mappings per session and account.
  const otherWorkspace = makeRuntime({ id: 'session-2' })
  assert.equal(otherWorkspace.runtime.resolveDotConversationId('dot:thread-a'), 'dot:thread-a')
  const otherAccount = makeRuntime({ account: 'acc-2' })
  assert.equal(otherAccount.runtime.resolveDotConversationId('dot:thread-a'), 'dot:thread-a')

  // Clicking New conversation a second time yields a fresh distinct virtual ID.
  assert.equal(await first.runtime.startFocusNewChat(), 'ok')
  assert.notEqual(first.entry.conversationId, firstId)
  assert.match(first.entry.conversationId, /^dot:thread-a\/w[0-9a-f]{12}$/)

  // Legacy Windows `:w<12 hex>` mapping remains valid for its original thread and upgrades cleanly on New Chat.
  const legacyId = 'dot:thread-a:w001122334455'
  settings.set(first.runtime.dotActiveConversationKey('dot:thread-a'), legacyId)
  first.entry.conversationId = legacyId
  assert.equal(first.runtime.resolveDotConversationId('dot:thread-a'), legacyId)
  assert.equal(first.runtime.dotConversationUrl(legacyId), 'https://chatgpt.com/dots/thread-a')
  assert.equal(await first.runtime.startFocusNewChat(), 'ok')
  assert.match(first.entry.conversationId, /^dot:thread-a\/w[0-9a-f]{12}$/)
  assert.notEqual(first.entry.conversationId, legacyId)
  // Even after active mapping moves on, a stored conversation URL still disambiguates the legacy ID vs a real `:w` slug.
  const withSavedUrl = makeRuntime({
    savedConversations: [
      { id: legacyId, url: 'https://chatgpt.com/dots/thread-a' },
      { id: 'dot:real:w0123456789ab', url: 'https://chatgpt.com/dots/real:w0123456789ab' }
    ]
  })
  assert.equal(withSavedUrl.runtime.dotConversationUrl(legacyId), 'https://chatgpt.com/dots/thread-a')
  assert.equal(withSavedUrl.runtime.dotConversationUrl('dot:real:w0123456789ab'), 'https://chatgpt.com/dots/real:w0123456789ab')

  // Corrupted setting falls back cleanly to baseId.
  settings.set(first.runtime.dotActiveConversationKey('dot:thread-a'), 'invalid-value')
  assert.equal(first.runtime.resolveDotConversationId('dot:thread-a'), 'dot:thread-a')

  // Rejects Dot list (/dots) where no thread is open.
  const listPage = makeRuntime({ url: 'https://chatgpt.com/dots' })
  assert.equal(await listPage.runtime.startFocusNewChat(), 'unavailable')
  assert.deepEqual(listPage.events, [])

  // Rejects busy states without calling endTask or clearing pendingCompaction.
  for (const key of ['taskRunning', 'focusSending', 'focusRevision', 'stoppingTask', 'inFlight', 'queuePending', 'pendingQuestion']) {
    const busyCase = makeRuntime({ busyFlags: { [key]: key === 'focusRevision' ? {} : true } })
    assert.equal(await busyCase.runtime.startFocusNewChat(), 'busy', `expected busy for ${key}`)
    assert.deepEqual(busyCase.events, [])
    assert.deepEqual(busyCase.runtime.pendingCompaction, { id: 'old' })
  }

  // Post-endTask rechecks reject work/state races without committing.
  for (const flag of ['queuePending', 'focusSending', 'stoppingTask']) {
    const busyFlags = {}
    const race = makeRuntime({ busyFlags, endTask() { busyFlags[flag] = true } })
    assert.equal(await race.runtime.startFocusNewChat(), 'busy', flag)
    assert.deepEqual(race.events, ['endTask'])
    assert.equal(settings.get(race.runtime.dotActiveConversationKey('dot:thread-a')), 'invalid-value')
  }

  const changedAccount = makeRuntime({ endTask() { changedAccount.runtime.setAccount('acc-2') } })
  assert.equal(await changedAccount.runtime.startFocusNewChat(), 'unavailable')
  assert.deepEqual(changedAccount.events, ['endTask'])
  assert.equal(changedAccount.runtime.resolveDotConversationId('dot:thread-a'), 'dot:thread-a')

  const changedThread = makeRuntime({ endTask() { changedThread.runtime.setUrl('https://chatgpt.com/dots/thread-b') } })
  assert.equal(await changedThread.runtime.startFocusNewChat(), 'unavailable')
  assert.deepEqual(changedThread.events, ['endTask'])
  assert.equal(changedThread.runtime.resolveDotConversationId('dot:thread-a'), 'dot:thread-a')

  const parallel = makeRuntime()
  assert.deepEqual(await Promise.all([parallel.runtime.startFocusNewChat(), parallel.runtime.startFocusNewChat()]), ['ok', 'unavailable'])
  assert.deepEqual(parallel.events, ['endTask', 'endTask', 'publishDotConversationChange'])
  assert.equal(parallel.runtime.resolveDotConversationId('dot:thread-a'), parallel.entry.conversationId)

  // Non-Dot ChatGPT still uses embed.startNewChat().
  const normal = makeRuntime({ url: 'https://chatgpt.com/c/12345678-1234-1234-1234-123456789abc', dot: false })
  assert.equal(await normal.runtime.startFocusNewChat(), 'ok')
  assert.deepEqual(normal.events, ['startNewChat'])
})

test('SessionRuntime.accountEmbedEntry restores saved legacy and virtual Dot IDs before the page loads', () => {
  const methods = [
    extractMethod('../src/main/session-runtime.ts', 'SessionRuntime', 'dotActiveConversationKey'),
    extractMethod('../src/main/session-runtime.ts', 'SessionRuntime', 'resolveDotConversationId'),
    extractMethod('../src/main/session-runtime.ts', 'SessionRuntime', 'accountEmbedEntry')
  ].join('\n')
  const js = ts.transpileModule(`class TestRuntime {\n${methods}\n}\nmodule.exports = TestRuntime`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const module = { exports: {} }
  new Script(js).runInNewContext({
    module,
    exports: module.exports,
    JSON,
    DEFAULT_PLATFORM_ACCOUNT_ID: 'default',
    isDotVirtualConversationIdFor: types.isDotVirtualConversationIdFor,
    platformForAccount: (_platformId, accountId) => ({ id: 'chatgpt', accountId, homeUrl: 'https://chatgpt.com/' }),
    platformConversationLocation: (_platformId, url) => url ? { url, conversationId: types.chatgptDotConversationIdFromPath(new URL(url).pathname) } : null
  })
  const TestRuntime = module.exports
  const settings = new Map([
    ['dotActiveConversation:["session-1","","dot:thread-a"]', 'dot:thread-a:w001122334455'],
    ['dotActiveConversation:["session-1","acc-2","dot:thread-a"]', 'dot:thread-a/wfedcba987654']
  ])
  const titles = new Map([
    ['dot:thread-a:w001122334455', 'Legacy Virtual Title'],
    ['dot:thread-a/wfedcba987654', 'New Virtual Title']
  ])
  const runtime = Object.assign(Object.create(TestRuntime.prototype), {
    id: 'session-1',
    accountScope: () => undefined,
    accountLocations: () => new Map([['default', 'https://chatgpt.com/dots/thread-a'], ['acc-2', 'https://chatgpt.com/dots/thread-a']]),
    options: {
      store: {
        getSetting: key => settings.get(key) ?? null,
        conversationTitle: id => titles.get(id) ?? ''
      }
    }
  })

  const legacyEntry = runtime.accountEmbedEntry('chatgpt', 'default')
  assert.equal(legacyEntry.conversationId, 'dot:thread-a:w001122334455')
  assert.equal(legacyEntry.url, 'https://chatgpt.com/dots/thread-a')
  assert.equal(legacyEntry.title, 'Legacy Virtual Title')

  const virtualEntry = runtime.accountEmbedEntry('chatgpt', 'acc-2')
  assert.equal(virtualEntry.conversationId, 'dot:thread-a/wfedcba987654')
  assert.equal(virtualEntry.url, 'https://chatgpt.com/dots/thread-a')
  assert.equal(virtualEntry.title, 'New Virtual Title')
})
