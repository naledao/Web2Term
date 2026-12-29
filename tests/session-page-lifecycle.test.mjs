// User-run only: node --test tests/session-page-lifecycle.test.mjs
// Runs the main-process lifecycle methods with fake windows and pages. No Electron or network.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'
import { roundBounds, sameBounds, sanitizeRendererEmbedVisibilityDiag, visibilitySessionId } from '../src/main/embed-visibility-log.ts'

const platforms = {}
const platformPath = '../src/shared/platforms.ts'
new Script(ts.transpileModule(readFileSync(new URL(platformPath, import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
}).outputText, { filename: platformPath }).runInNewContext({
  exports: platforms, URL,
  require(name) { assert.equal(name, './types'); return {} }
})
const bgSource = ts.createSourceFile('../src/shared/background-tasks.ts',
  readFileSync(new URL('../src/shared/background-tasks.ts', import.meta.url), 'utf8'), ts.ScriptTarget.ES2022, true)
const formatDurationDecl = bgSource.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'formatTaskDuration')
const formatTaskDuration = new Script(ts.transpileModule(
  `${formatDurationDecl.getText(bgSource).replace(/^export\s+/, '')}; formatTaskDuration`,
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } }
).outputText).runInNewContext({})
const preparedPlatforms = new WeakSet()
const path = '../src/main/session-runtime.ts'
const source = ts.createSourceFile(path, readFileSync(new URL(path, import.meta.url), 'utf8'), ts.ScriptTarget.ES2022, true)
const declaration = source.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'SessionRuntime')
const methods = ['activeEmbed', 'loadEmbed', 'attach', 'setActive', 'reloadLoadedPage', 'summary', 'sendGroupTurn', 'taskRunning', 'getAutonomousTask',
  'applyVisibility', 'setEmbedBounds', 'setEmbedVisible', 'embedVisible', 'hasRealSlotBounds', 'embedSnapshotSerial', 'snapshotHideInFlight',
  'hasActiveRuntimeWork', 'activeBackgroundTasks', 'pendingWorkReasons', 'hasPendingWork', 'loadedPagesIdle', 'canUnloadChatPages', 'unloadChatPages', 'activateAccount', 'detachAccountPage', 'releaseAccount',
  'restoreBackgroundTasks', 'cancelBackgroundAccountNotifications', 'switchGroupIdentity', 'assertAccountSwitchIdle', 'interruptGroupTurn', 'clearGroupTask']
const body = methods.map(name => declaration.members.find(node => node.name?.getText(source) === name).getText(source)).join('\n')
const sharedPlatformAccounts = {}
const sharedPlatformAccountsPath = '../src/shared/platform-accounts.ts'
new Script(ts.transpileModule(readFileSync(new URL(sharedPlatformAccountsPath, import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
}).outputText, { filename: sharedPlatformAccountsPath }).runInNewContext({ exports: sharedPlatformAccounts })
const Runtime = new Script(ts.transpileModule(`class Runtime { ${body} }; Runtime`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 }
}).outputText).runInNewContext({
  DEFAULT_PLATFORM_ACCOUNT_ID: 'default', IpcChannels: {}, parseStoredBackgroundTask: JSON.parse, formatTaskDuration,
  roundBounds, sameBounds, writeEmbedVisibilityDiagnostic() {}, setTimeout,
  isEphemeralConversation: platforms.isEphemeralConversation, classifyPageAuthUrl: platforms.classifyPageAuthUrl,
  supportsPlatformAccounts: platformId => ['chatgpt', 'claude'].includes(platformId),
  fallbackPlatformAccountId: sharedPlatformAccounts.fallbackPlatformAccountId,
  listPlatformAccounts: () => [{ id: 'default' }, { id: 'isolated' }],
  blockPlatformWebNotifications: platform => preparedPlatforms.add(platform),
  compactionStorageKey: (sessionId, accountId) => `compaction:${sessionId}:${accountId}`,
  savedCompactionOwnedByAccount: () => false
})

function fixture(platform = platforms.CHATGPT_PLATFORM) {
  const window = { isDestroyed: () => false }, events = []
  const runner = { hasInFlightWork: () => false }
  const ssh = { getState: () => ({ attached: true, status: 'connected', name: 'SSH' }) }
  const entry = { platform, url: 'https://chatgpt.com/c/a', title: 'Saved conversation', conversationId: 'a', embed: null }
  const runtime = Object.assign(new Runtime(), {
    id: 'workspace', active: false, disposed: false, activePlatformId: entry.platform.id, pageLifecycleEpoch: 0,
    activeHumanVerifications: new Set(), usageLimitNotifications: new Map(),
    embeds: new Map([[entry.platform.id, entry]]), runner, ssh, options: { onSummaryChanged() {} },
    ensureEmbed(id) {
      const slot = this.embeds.get(id)
      if (slot.embed) return slot
      const contents = { getURL: () => slot.url, isLoadingMainFrame: () => false }
      let loaded = false
      slot.embed = {
        visible: false,
        getVisibilityDiagState() { return { visible: this.visible, nativeVisible: this.visible } },
        setBounds(bounds) { this.bounds = bounds },
        setVisible(visible) { this.visible = visible },
        attach(parent) {
          assert.equal(parent, window)
          assert.ok(preparedPlatforms.delete(slot.platform), 'apply the notification policy before opening the page')
          events.push(['open', slot.url]); loaded = true
        },
        reload() { if (loaded) events.push(['reload']) },
        destroy(parent) { assert.equal(parent, window); events.push(['close']); loaded = false },
        contents: () => loaded ? contents : null,
        getHumanVerification: () => null,
        getUsageLimit: () => null,
        getComputerUsePageEpoch: () => 'document',
        getInterceptorStatus: () => ({ taskStartedAt: null, taskFinishedAt: null, enabled: slot.terminalModeEnabled ?? true }),
        readFocusSnapshot: async () => ({ generating: 'idle', nativeDraft: false }),
        questionChatGenerating: async () => false,
        canUnloadPage: async () => true
      }
      return slot
    },
    probeEnvironment: async () => {}, syncWindowsHelperDemand() {}, flushTaskTools() {},
    syncAutonomousTask: (platformId, conversationId) => ({ platformId, conversationId }),
    canRunConversationInBackground: () => true, pageQueues: new Map(), compactions: new Map(),
    aiOutboundQueue: { state: () => ({ pending: 0 }) }, backgroundTaskResults: { isSending: false },
    backgroundTasks: { getState: () => ({ tasks: [] }) }, taskCoordinator: { current: () => null },
    mailNotifications: { busy: false }, toolPromptReads: { busy: false }, scheduledTaskTools: { busy: false },
    mountedTerminals: { hasAny: () => false, ids: () => [] }
  })
  return { runtime, window, events, entry, runner, ssh }
}

test('restart checks detect pending work and unsafe pages without loading cold sessions', async () => {
  const f = fixture()
  f.runtime.attach(f.window)
  assert.equal(await f.runtime.loadedPagesIdle(), true)
  assert.deepEqual(f.events, [])
  f.runtime.setActive(true)
  assert.equal(f.runtime.hasPendingWork(), false)
  assert.deepEqual(Array.from(f.runtime.pendingWorkReasons()), [])
  f.runtime.focusSending = true
  assert.equal(f.runtime.summary().taskRunning, false, 'transient focusSending does not light up the sidebar running dot')
  assert.deepEqual(Array.from(f.runtime.pendingWorkReasons()), ['正在发送消息或执行页面操作'])
  f.runtime.focusSending = false
  f.runner.hasInFlightWork = () => true
  assert.equal(f.runtime.hasPendingWork(), true)
  assert.deepEqual(Array.from(f.runtime.pendingWorkReasons()), ['有命令、文件读取或终端输出正在进行'])
  f.runner.hasInFlightWork = () => false
  f.runtime.backgroundTasks.getState = () => ({
    tasks: [
      { id: 'bg-1', name: 'sync-loop', pid: 76716, targetLabel: 'prod-box', status: 'running', createdAt: Date.now() - 2 * 60 * 60 * 1000 },
      { id: 'bg-2', name: 'done-job', pid: 1234, targetLabel: '本机', status: 'exited', createdAt: Date.now() - 60_000 }
    ]
  })
  assert.equal(f.runtime.activeBackgroundTasks().length, 1)
  assert.equal(f.runtime.summary().activeBackgroundTaskCount, 1)
  const bgReasons = f.runtime.pendingWorkReasons()
  assert.equal(bgReasons.length, 1)
  assert.match(bgReasons[0], /sync-loop/)
  assert.match(bgReasons[0], /PID 76716/)
  assert.match(bgReasons[0], /prod-box/)
  assert.match(bgReasons[0], /已运行 2 小时/)
  f.runtime.backgroundTasks.getState = () => ({ tasks: [] })
  f.entry.embed.canUnloadPage = async () => false
  assert.equal(await f.runtime.loadedPagesIdle(), false)
})

test('session summaries and proxy reloads leave cold pages unloaded until selection', () => {
  const f = fixture()
  f.runtime.attach(f.window)
  assert.equal(f.runtime.summary().title, 'Saved conversation')
  assert.equal(f.runtime.summary().conversationId, 'a')
  assert.equal(f.runtime.summary().hasLoadedChatPages, false)
  assert.equal(f.runtime.getAutonomousTask().conversationId, 'a')
  f.runtime.reloadLoadedPage()
  assert.deepEqual(f.events, [])

  f.runtime.setActive(true)
  f.runtime.setActive(true)
  f.runtime.reloadLoadedPage()
  assert.equal(f.runtime.summary().hasLoadedChatPages, true)
  assert.deepEqual(f.events, [['open', f.entry.url], ['reload']])
})

test('AI Studio restores a temporary chat ID only for local history, not for the new page', () => {
  const f = fixture(platforms.AISTUDIO_PLATFORM)
  const id = '11111111-1111-4111-8111-111111111111'
  f.entry.conversationId = id
  f.entry.url = f.entry.platform.conversationUrl(id)
  f.runtime.attach(f.window)
  assert.equal(f.entry.conversationId, id)
  assert.deepEqual(f.events, [])
  f.runtime.setActive(true)
  assert.equal(f.entry.conversationId, null)
  assert.equal(f.entry.localOnlyConversationId, id)
  assert.equal(f.runtime.summary().conversationId, id)
  assert.deepEqual(f.events, [['open', f.entry.platform.homeUrl]])
})

test('eager startup opens the restored page once, and unload closes only that page', async () => {
  const f = fixture()
  f.entry.terminalModeEnabled = false
  f.runtime.attach(f.window, true)
  await f.runtime.unloadChatPages()
  assert.equal(f.runtime.summary().hasLoadedChatPages, false)
  assert.equal(f.runtime.summary().conversationId, 'a')
  assert.equal(f.runtime.runner, f.runner)
  assert.equal(f.runtime.ssh, f.ssh)
  assert.notEqual(f.runtime.activeEmbed(), f.entry, 'closed page callbacks lose their entry')
  assert.deepEqual(f.events, [['open', f.entry.url], ['close']])

  f.runtime.setActive(true)
  assert.equal(f.runtime.activeEmbed().embed.getInterceptorStatus().enabled, false)
  assert.deepEqual(f.events, [['open', f.entry.url], ['close'], ['open', f.entry.url]])
})

test('a page with pending delivery, an unsafe draft state or a concurrent selection stays loaded', async () => {
  const f = fixture()
  f.runtime.attach(f.window, true)
  f.runtime.backgroundTasks.getState = () => ({ tasks: [{ status: 'completed', deliveryStatus: 'pending' }] })
  await assert.rejects(f.runtime.unloadChatPages(), /网页尚未确认空闲/)
  f.runtime.backgroundTasks.getState = () => ({ tasks: [] })
  f.entry.embed.canUnloadPage = async () => false
  await assert.rejects(f.runtime.unloadChatPages(), /网页尚未确认空闲/)
  let confirmIdle
  f.entry.embed.canUnloadPage = () => new Promise(resolve => { confirmIdle = resolve })
  const unload = f.runtime.unloadChatPages()
  f.runtime.setActive(true)
  f.runtime.setActive(false)
  confirmIdle(true)
  await assert.rejects(unload, /网页尚未确认空闲/)
  assert.equal(f.runtime.summary().hasLoadedChatPages, true)
  assert.deepEqual(f.events, [['open', f.entry.url]])
})

test('group send waits for AI Studio terms without labelling them as a CAPTCHA', async () => {
  const { runtime, entry, window } = fixture(platforms.AISTUDIO_PLATFORM)
  entry.url = entry.platform.homeUrl
  runtime.attach(window, true)
  const signal = new AbortController().signal
  Object.assign(runtime, {
    _groupId: 'group', getAccountId: () => 'default', accountScope: () => 'default',
    queueSend: request => ({ completion: request.execute(signal) })
  })
  entry.embed.getState = () => ({ botCheckSince: null, url: entry.url })
  entry.embed.getHumanVerification = () => ({ kind: 'confirmation', message: 'Welcome to AI Studio' })
  const waiting = [], reasons = []
  assert.equal(await runtime.sendGroupTurn({ groupId: 'group', platformId: 'aistudio', accountId: 'default',
    groupTurnId: 'turn', signal, text: '测试', onWaitingReason: value => waiting.push(value),
    onFailureReason: reason => reasons.push(reason) }), 'busy')
  assert.deepEqual(reasons, ['human-confirmation'])
  assert.match(waiting[0], /AI Studio 需要手动确认弹窗/)
  assert.equal(runtime.summary().humanVerificationKind, 'confirmation')
  entry.embed.getHumanVerification = () => null
  assert.equal(runtime.summary().humanVerification, false)
  assert.equal(runtime.summary().humanVerificationKind, undefined)

  // Verification without kind keeps the existing human-verification path.
  entry.embed.getHumanVerification = () => ({ message: '请完成真人验证' })
  const verifyWaiting = [], verifyReasons = []
  assert.equal(await runtime.sendGroupTurn({ groupId: 'group', platformId: 'aistudio', accountId: 'default',
    groupTurnId: 'turn-verify', signal, text: '测试', onWaitingReason: value => verifyWaiting.push(value),
    onFailureReason: reason => verifyReasons.push(reason) }), 'busy')
  assert.deepEqual(verifyReasons, ['human-verification'])
  assert.match(verifyWaiting[0], /AI Studio 需要完成真人验证/)
  assert.equal(runtime.summary().humanVerification, true)
  assert.equal(runtime.summary().humanVerificationKind, undefined)

  // Active usage-limit fails fast on group send and surfaces in session summary.
  entry.embed.getHumanVerification = () => null
  entry.embed.getUsageLimit = () => ({ message: 'You are out of free messages until tomorrow at 12:20 AM', resetLabel: 'tomorrow at 12:20 AM' })
  const limitReasons = []
  assert.equal(await runtime.sendGroupTurn({ groupId: 'group', platformId: 'aistudio', accountId: 'default',
    groupTurnId: 'turn-limit', signal, text: '测试', onFailureReason: reason => limitReasons.push(reason) }), 'unavailable')
  assert.deepEqual(limitReasons, ['usage-limit'])
  assert.equal(runtime.summary().usageLimit, true)
  assert.equal(runtime.summary().usageLimitResetLabel, 'tomorrow at 12:20 AM')
  entry.embed.getUsageLimit = () => null
  assert.equal(runtime.summary().usageLimit, false)
  assert.equal(runtime.summary().usageLimitResetLabel, undefined)
})

test('a verification appearing while another page is still checking idle blocks the entire unload', async () => {
  const f = fixture(platforms.DEEPSEEK_PLATFORM)
  f.runtime.attach(f.window, true)
  const claude = { platform: platforms.CLAUDE_PLATFORM, url: platforms.CLAUDE_PLATFORM.homeUrl, conversationId: null }
  f.runtime.embeds.set('claude', claude)
  f.runtime.loadEmbed('claude')
  let confirmIdle
  claude.embed.canUnloadPage = () => new Promise(resolve => { confirmIdle = resolve })
  const unload = f.runtime.unloadChatPages()
  f.entry.embed.getHumanVerification = () => ({ message: '请完成真人验证' })
  confirmIdle(true)
  await assert.rejects(unload, /网页尚未确认空闲/)
  assert.deepEqual(f.events, [['open', f.entry.url], ['open', claude.url]])
})

test('group identity switches preserve drafts on both active and dormant pages', async () => {
  const f = fixture()
  f.runtime.attach(f.window, true)
  const claude = { platform: platforms.CLAUDE_PLATFORM, url: platforms.CLAUDE_PLATFORM.homeUrl, conversationId: null }
  f.runtime.embeds.set('claude', claude)
  f.runtime.loadEmbed('claude')
  const changes = []
  f.runtime.accountIdFor = () => 'default'
  f.runtime.activateAccount = (platformId, accountId, active, embed) => changes.push([platformId, accountId, active, embed])
  f.runtime.switchPlatform = platformId => { changes.push([platformId]); return true }

  const draft = async () => ({ generating: 'idle', nativeDraft: true })
  f.entry.embed.readFocusSnapshot = draft
  claude.embed.readFocusSnapshot = draft
  await assert.rejects(f.runtime.switchGroupIdentity('chatgpt', 'isolated'), /ChatGPT.*有草稿/)
  await assert.rejects(f.runtime.switchGroupIdentity('claude', 'isolated'), /Claude.*有草稿/)
  assert.deepEqual(changes, [])
  assert.equal(f.runtime.switchingAccountPlatform, null)

  claude.embed.readFocusSnapshot = async () => ({ generating: 'idle', nativeDraft: false })
  await f.runtime.switchGroupIdentity('claude', 'isolated')
  assert.deepEqual(changes, [['claude', 'isolated', false, claude.embed], ['claude']], 'switching platforms keeps the old source page and its draft')
})

test('group identity switches check for compaction before and after the page probe', async () => {
  const f = fixture()
  f.runtime.attach(f.window, true)
  f.runtime.accountIdFor = () => 'default'
  f.runtime.activateAccount = () => assert.fail('replaced the account during a compaction')
  f.runtime.compactions.set('default', { busy: false, inProgress: true })
  await assert.rejects(f.runtime.switchGroupIdentity('chatgpt', 'isolated'), /任务正在运行/)

  f.runtime.compactions.clear()
  let finishProbe
  f.entry.embed.readFocusSnapshot = () => new Promise(resolve => { finishProbe = resolve })
  const switching = f.runtime.switchGroupIdentity('chatgpt', 'isolated')
  f.runtime.compactions.set('default', { busy: true, inProgress: false })
  finishProbe({ generating: 'idle', nativeDraft: false })
  await assert.rejects(switching, /任务正在运行/)
  assert.equal(f.runtime.switchingAccountPlatform, null)
})

test('deleting an account resets a cold workspace without opening its replacement page', async () => {
  for (const previouslyLoaded of [false, true]) {
    const f = fixture()
    const account = { accountId: 'removed', locations: new Map([['removed', f.entry.url]]) }
    const replacement = { ...f.entry, url: 'https://chatgpt.com/c/default-chat', conversationId: 'default-chat' }
    const cancellations = []
    Object.assign(f.runtime, {
      accountWorkspace: () => account, accountLocations: () => account.locations,
      accountIdFor: () => account.accountId, accountScope: () => undefined, accountEmbedEntry: () => replacement,
      focusChat: { resetContext() {}, context() {} }, taskCoordinator: { ...f.runtime.taskCoordinator, clearContext() {} },
      conversationTools: { setAccountScope() {}, clearPlatformAccountDraft() {} },
      pendingConversationMessages: new Map(), pendingContextUsage: new Map(), lastSubmissions: new Map(), deferredCommands: new Map(),
      refreshComputerUseCapabilities() {}, getEmbedState: () => ({}), send() {}
    })
    f.runtime.options.store = { getSetting: () => null, setSetting() {} }
    f.runtime.backgroundTaskResults.discardAccount = (...args) => cancellations.push(['queue', ...args])
    f.runtime.backgroundTasks.cancelAccountNotifications = (...args) => cancellations.push(['store', ...args])
    f.runtime.attach(f.window, previouslyLoaded)
    if (previouslyLoaded) await f.runtime.unloadChatPages()
    const beforeRemoval = f.events.slice()
    f.runtime.activeHumanVerifications.add('chatgpt:removed').add('deepseek:default')
    f.runtime.usageLimitNotifications.set('chatgpt:removed', 'old').set('claude:default', 'unrelated')

    f.runtime.releaseAccount('chatgpt', 'removed')
    assert.deepEqual([...f.runtime.activeHumanVerifications], ['deepseek:default'])
    assert.deepEqual([...f.runtime.usageLimitNotifications.keys()], ['claude:default'])
    assert.deepEqual(cancellations, [['queue', 'chatgpt', 'removed'], ['store', 'chatgpt', 'removed']])
    assert.equal(account.accountId, 'default')
    assert.equal(f.runtime.summary().conversationId, 'default-chat')
    assert.equal(f.runtime.summary().hasLoadedChatPages, false)
    assert.deepEqual(f.events, beforeRemoval)

    f.runtime.setActive(true)
    assert.deepEqual(f.events.at(-1), ['open', replacement.url])
  }
})

test('restoration cancels saved notifications with a deleted account and replays valid and legacy routes', () => {
  const f = fixture(), cancelled = [], queued = []
  const records = ['removed', 'removed', 'default', undefined].map((accountId, index) => ({
    owner: { platformId: 'chatgpt', conversationId: 'chat', accountId }, settled: true,
    task: { id: `task-${index}`, deliveryStatus: 'pending' }
  }))
  f.runtime.options.store = { listBackgroundTaskPayloads: () => records.map(record => JSON.stringify(record)) }
  f.runtime.backgroundTasks.restore = () => {}
  f.runtime.backgroundTasks.cancelAccountNotifications = (...args) => cancelled.push(['store', ...args])
  f.runtime.backgroundTaskResults.discardAccount = (...args) => cancelled.push(['queue', ...args])
  f.runtime.backgroundTaskResults.capture = () => task => queued.push(task.id)

  f.runtime.restoreBackgroundTasks(new Map([['chatgpt', new Set(['default'])]]))
  assert.deepEqual(cancelled, [['queue', 'chatgpt', 'removed'], ['store', 'chatgpt', 'removed']])
  assert.deepEqual(queued, ['task-2', 'task-3'])

  const cancelledAfterDefaultRemoved = [], queuedAfterDefaultRemoved = []
  f.runtime.backgroundTasks.cancelAccountNotifications = (...args) => cancelledAfterDefaultRemoved.push(['store', ...args])
  f.runtime.backgroundTaskResults.discardAccount = (...args) => cancelledAfterDefaultRemoved.push(['queue', ...args])
  f.runtime.backgroundTaskResults.capture = () => task => queuedAfterDefaultRemoved.push(task.id)
  f.runtime.restoreBackgroundTasks(new Map([['chatgpt', new Set(['isolated'])]]))
  assert.deepEqual(cancelledAfterDefaultRemoved, [
    ['queue', 'chatgpt', 'removed'], ['store', 'chatgpt', 'removed'],
    ['queue', 'chatgpt', 'default'], ['store', 'chatgpt', 'default']
  ])
  assert.deepEqual(queuedAfterDefaultRemoved, [])
})

test('deleting the default account switches to the next usable account and keeps other platforms default compaction', () => {
  const f = fixture()
  const account = { accountId: 'default', locations: new Map([['default', f.entry.url]]) }
  const replacement = { ...f.entry, url: 'https://chatgpt.com/c/isolated-chat', conversationId: 'isolated-chat' }
  const disposed = []
  Object.assign(f.runtime, {
    accountWorkspace: () => account, accountLocations: () => account.locations,
    accountIdFor: () => account.accountId, accountScope: () => undefined, accountEmbedEntry: () => replacement,
    focusChat: { resetContext() {}, context() {} }, taskCoordinator: { ...f.runtime.taskCoordinator, clearContext() {} },
    conversationTools: { setAccountScope() {}, clearPlatformAccountDraft() {} },
    pendingConversationMessages: new Map(), pendingContextUsage: new Map(), lastSubmissions: new Map(), deferredCommands: new Map(),
    refreshComputerUseCapabilities() {}, getEmbedState: () => ({}), send() {}
  })
  f.runtime.options.store = { getSetting: () => null, setSetting() {} }
  f.runtime.backgroundTaskResults.discardAccount = () => {}
  f.runtime.backgroundTasks.cancelAccountNotifications = () => {}
  f.runtime.compactions.set('default', { ownedBy: (platformId, accountId) => platformId === 'claude' && accountId === 'default', dispose: () => disposed.push('claude-default') })
  f.runtime.releaseAccount('chatgpt', 'default')
  assert.equal(account.accountId, 'isolated')
  assert.deepEqual(disposed, [])
  assert.equal(f.runtime.compactions.has('default'), true)
})

test('reselecting a session requires fresh bounds and visibility, and rejects a late dialog snapshot', async () => {
  const { runtime, window, entry } = fixture()
  runtime.attach(window)
  runtime.setActive(true)
  const bounds = { x: 20, y: 44, width: 900, height: 740 }
  const snapshots = []
  runtime.send = (_, snapshot) => snapshots.push(snapshot)
  let finishCapture
  entry.embed.captureSnapshot = () => new Promise(resolve => { finishCapture = resolve })
  runtime.setEmbedVisible(true)
  assert.equal(entry.embed.visible, false)
  runtime.setEmbedBounds(bounds)
  assert.equal(entry.embed.visible, true)
  runtime.setEmbedVisible(false)
  runtime.setActive(false)
  assert.equal(entry.embed.visible, false)
  runtime.setActive(true)
  runtime.setEmbedBounds(bounds)
  assert.equal(entry.embed.visible, false, 'the old request cannot show the reselected page')
  runtime.setEmbedVisible(true)
  finishCapture('previous view')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(snapshots, [])
  assert.equal(entry.embed.visible, true)

  // A layout collapse while a capture is pending must not restore the old native rectangle.
  runtime.setEmbedVisible(false)
  runtime.setEmbedBounds({ x: 0, y: 0, width: 0, height: 0 })
  runtime.setEmbedVisible(true)
  assert.equal(entry.embed.visible, false)
  assert.deepEqual(runtime.lastBounds, bounds, 'preserve the background viewport')
  runtime.setEmbedBounds(bounds)
  finishCapture('cancelled hide')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(entry.embed.visible, true)
  assert.deepEqual(snapshots, [])
})

test('only the current workspace session can position or reveal a native chat; global dialogs may hide it', () => {
  const main = ts.createSourceFile('index.ts', readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8'), ts.ScriptTarget.ES2022, true)
  const registration = main.statements.find(node => ts.isFunctionDeclaration(node) && node.name.text === 'registerIpcHandlers')
  const handlers = registration.body.statements.filter(node => ts.isExpressionStatement(node) &&
    ts.isCallExpression(node.expression) && node.expression.expression.getText(main) === 'ipcMain.on' &&
    ['IpcChannels.embedSetBounds', 'IpcChannels.embedSetVisible', 'IpcChannels.embedVisibilityDiag'].includes(node.expression.arguments[0].getText(main)))
  const calls = [], logs = [], ipc = {}
  const runtime = { id: 'new', setEmbedBounds: bounds => calls.push(['bounds', bounds.width]), setEmbedVisible: value => calls.push(['visible', value]) }
  const code = ts.transpileModule(handlers.map(node => node.getText(main)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } })
  new Script(code.outputText).runInNewContext({
    IpcChannels: { embedSetBounds: 'bounds', embedSetVisible: 'visible', embedVisibilityDiag: 'diag' },
    ipcMain: { on(name, callback) { ipc[name] = callback } }, currentGroupId: null, currentSessionId: runtime.id,
    runtimeForEvent: event => event === 'manager' ? runtime : null, isManagerEvent: event => event === 'manager',
    visibilitySessionId, roundBounds, sanitizeRendererEmbedVisibilityDiag,
    writeEmbedVisibilityDiagnostic(event, details) { logs.push({ event, ...details }) }
  })
  const bounds = { x: 1, y: 2, width: 800, height: 500 }
  ipc.bounds('manager', bounds, 'new')
  ipc.visible('manager', true, 'new')
  for (const stale of ['old', '', null, 'https://private.invalid/']) {
    ipc.bounds('manager', { ...bounds, width: 0 }, stale)
    ipc.visible('manager', false, stale)
  }
  ipc.visible('manager', true)
  ipc.bounds('manager', bounds)
  ipc.bounds('manager', { ...bounds, width: NaN }, 'new')
  ipc.visible('other', true, 'new')
  ipc.visible('manager', false)
  assert.deepEqual(calls, [['bounds', 800], ['visible', true], ['visible', false]])
  assert.ok(logs.some(log => log.reason === 'session-mismatch' && log.callerSessionId === 'old'))
  ipc.diag('manager', { event: 'renderer-bounds-report', sessionId: 'new', width: 800, text: 'private', platformId: 'private/path' })
  assert.equal(logs.at(-1).width, 800)
  assert.doesNotMatch(JSON.stringify(logs), /private/)
})
