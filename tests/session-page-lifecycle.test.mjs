// User-run only: node --test tests/session-page-lifecycle.test.mjs
// Runs the main-process lifecycle methods with fake windows and pages. No Electron or network.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const path = '../src/main/session-runtime.ts'
const source = ts.createSourceFile(path, readFileSync(new URL(path, import.meta.url), 'utf8'), ts.ScriptTarget.ES2022, true)
const declaration = source.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'SessionRuntime')
const methods = ['activeEmbed', 'loadEmbed', 'attach', 'setActive', 'reloadLoadedPage', 'summary', 'taskRunning', 'getAutonomousTask',
  'hasActiveRuntimeWork', 'canUnloadChatPages', 'unloadChatPages']
const body = methods.map(name => declaration.members.find(node => node.name?.getText(source) === name).getText(source)).join('\n')
const Runtime = new Script(ts.transpileModule(`class Runtime { ${body} }; Runtime`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 }
}).outputText).runInNewContext()

function fixture() {
  const window = { isDestroyed: () => false }, events = []
  const runner = { hasInFlightWork: () => false }
  const ssh = { getState: () => ({ attached: true, status: 'connected', name: 'SSH' }) }
  const entry = { platform: { id: 'chatgpt' }, url: 'https://chatgpt.com/c/a', title: 'Saved conversation', conversationId: 'a', embed: null }
  const runtime = Object.assign(new Runtime(), {
    id: 'workspace', active: false, disposed: false, activePlatformId: entry.platform.id, pageLifecycleEpoch: 0,
    embeds: new Map([[entry.platform.id, entry]]), runner, ssh, options: { onSummaryChanged() {} },
    ensureEmbed(id) {
      const slot = this.embeds.get(id)
      if (slot.embed) return slot
      const contents = { getURL: () => slot.url, isLoadingMainFrame: () => false }
      let loaded = false
      slot.embed = {
        attach(parent) { assert.equal(parent, window); events.push(['open', slot.url]); loaded = true },
        reload() { if (loaded) events.push(['reload']) },
        destroy(parent) { assert.equal(parent, window); events.push(['close']); loaded = false },
        contents: () => loaded ? contents : null,
        getComputerUsePageEpoch: () => 'document',
        getInterceptorStatus: () => ({ taskStartedAt: null, taskFinishedAt: null, enabled: slot.terminalModeEnabled ?? true }),
        canUnloadPage: async () => true
      }
      return slot
    },
    probeEnvironment: async () => {}, syncWindowsHelperDemand() {}, applyVisibility() {}, flushTaskTools() {},
    syncAutonomousTask: (platformId, conversationId) => ({ platformId, conversationId }),
    canRunConversationInBackground: () => true, pageQueues: new Map(), compactions: new Map(),
    aiOutboundQueue: { state: () => ({ pending: 0 }) }, backgroundTaskResults: { isSending: false },
    backgroundTasks: { getState: () => ({ tasks: [] }) }, taskCoordinator: { current: () => null },
    mailNotifications: { busy: false }, toolPromptReads: { busy: false }, scheduledTaskTools: { busy: false }
  })
  return { runtime, window, events, entry, runner, ssh }
}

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
