// User-run only: node --test tests/claude-new-chat-bounce.test.mjs
// Exercises the actual SessionRuntime.embedHandlers().onState/onComputerDocumentChanged
// logic against synthetic Claude same-document navigations and fake timers.
// No Electron, browser profile, network, shell, or application storage.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const runtimeSourceText = readFileSync(new URL('../src/main/session-runtime.ts', import.meta.url), 'utf8')
const source = ts.createSourceFile('session-runtime.ts', runtimeSourceText, ts.ScriptTarget.ES2022, true)
const runtimeClass = source.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'SessionRuntime')
const embedHandlers = runtimeClass.members.find(node => node.name?.getText(source) === 'embedHandlers')
const constants = source.statements
  .filter(node => ts.isVariableStatement(node) && /CLAUDE_NEW_CHAT_BOUNCE_/.test(node.getText(source)))
  .map(node => node.getText(source))
  .join('\n')

function fixture() {
  let now = 10_000
  let nextTimerId = 1
  const timers = new Map()
  const calls = []
  const sentStates = []
  const diag = []
  let currentEmbedState = { url: 'https://claude.ai/new', title: '', isLoading: false, canGoBack: false, canGoForward: false, conversationId: null, botCheckSince: null }

  class FixedDate extends Date { static now() { return now } }
  const Runtime = new Script(ts.transpileModule(`${constants}\nclass Actual { ${embedHandlers.getText(source)} }; Actual`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText).runInNewContext({
    URL,
    Date: FixedDate,
    setTimeout(fn, ms) {
      const id = nextTimerId++
      timers.set(id, { fn, at: now + ms })
      return { id, unref() {} }
    },
    clearTimeout(handle) {
      if (handle && typeof handle.id === 'number') timers.delete(handle.id)
    },
    IpcChannels: { embedState: 'embedState', interceptorEvent: 'interceptorEvent' },
    supportsPlatformAccounts: () => false,
    platformConversationLocation: () => null,
    isRestorableUrl: url => /^https:\/\//.test(url),
    supportsFocusView: () => true,
    normalizePlatformConversationTitle: (_platformId, title) => String(title ?? '').trim()
  })

  const platform = {
    id: 'claude',
    label: 'Claude',
    homeUrl: 'https://claude.ai/new',
    allowedOriginPattern: /^https:\/\/([a-z0-9-]+\.)*(claude\.ai|anthropic\.com)(\/|$)/i
  }
  const embed = {
    getState: () => currentEmbedState,
    refreshInjectionPlan: () => calls.push('refreshInjectionPlan'),
    resetTaskPrompt: () => calls.push('resetTaskPrompt'),
    getInterceptorStatus: () => ({ taskError: undefined }),
    armCommandBaseline: async () => { calls.push('armCommandBaseline') },
    recordNavDiag: (event, details) => diag.push({ event, ...details })
  }
  const entry = { platform, embed, conversationId: null, url: 'https://claude.ai/new', title: '' }
  const runtime = Object.assign(new Runtime(), {
    disposed: false,
    activePlatformId: 'claude',
    embeds: new Map([['claude', entry]]),
    aiOutboundQueue: { bindUnassigned: (_p, id) => calls.push(['bindUnassigned', id]) },
    conversationTools: { bind: (_p, prev, next) => calls.push(['tools.bind', prev, next]) },
    focusChat: { context: (_p, id) => calls.push(['focus.context', id]) },
    runner: { getAutomation: () => ({ mode: 'auto' }) },
    options: { onSummaryChanged: () => {} },
    send: (channel, payload) => { if (channel === 'embedState') sentStates.push(payload) },
    decorateEmbedState: state => state,
    interruptTaskControl: () => calls.push('interruptTaskControl'),
    syncAutonomousTask: (_p, id) => calls.push(['syncTask', id]),
    refreshComputerUseCapabilities: () => calls.push('refreshCaps')
  })
  const handlers = runtime.embedHandlers(entry)
  const emitState = patch => {
    currentEmbedState = { ...currentEmbedState, ...patch }
    handlers.onState(currentEmbedState)
  }
  const advance = ms => {
    now += ms
    for (const [id, timer] of [...timers]) {
      if (timer.at <= now) {
        timers.delete(id)
        timer.fn()
      }
    }
  }
  return { entry, handlers, calls, sentStates, diag, emitState, advance, timerCount: () => timers.size }
}

const CHAT_A = 'b496150a-3295-3aea-929a-841988c982f7'
const CHAT_B = '190189af-eb75-3a01-82c0-a6dc4e55f50e'

test('claude new-chat /new bounce within grace preserves conversationId and skips reset/interrupt', () => {
  const f = fixture()
  f.emitState({ url: `https://claude.ai/chat/${CHAT_A}`, conversationId: CHAT_A, isLoading: true })
  assert.equal(f.entry.conversationId, CHAT_A)
  f.calls.length = 0
  f.sentStates.length = 0

  f.advance(85)
  f.emitState({ url: 'https://claude.ai/new', conversationId: null, isLoading: true })
  assert.equal(f.entry.conversationId, CHAT_A)
  assert.equal(f.timerCount(), 1)
  assert.deepEqual(f.calls, [])
  assert.deepEqual(f.sentStates, [])
  assert.equal(f.diag.at(-1)?.event, 'new-chat-bounce-deferred')

  f.advance(14)
  f.emitState({ url: `https://claude.ai/chat/${CHAT_A}`, conversationId: CHAT_A, isLoading: true })
  assert.equal(f.entry.conversationId, CHAT_A)
  assert.equal(f.timerCount(), 0)
  assert.deepEqual(f.calls, [])
  assert.equal(f.sentStates.length, 1)
  assert.equal(f.sentStates[0].conversationId, CHAT_A)
  assert.equal(f.diag.at(-1)?.event, 'new-chat-bounce-cancelled')

  // Advancing past the original grace window does not trigger a delayed reset.
  f.advance(1_000)
  assert.equal(f.entry.conversationId, CHAT_A)
  assert.deepEqual(f.calls, [])
})

test('claude genuine navigation to /new commits reset after grace window', () => {
  const f = fixture()
  f.emitState({ url: `https://claude.ai/chat/${CHAT_A}`, conversationId: CHAT_A })
  f.calls.length = 0

  f.advance(500)
  f.emitState({ url: 'https://claude.ai/new', conversationId: null })
  assert.equal(f.entry.conversationId, CHAT_A)
  f.advance(499)
  assert.equal(f.entry.conversationId, CHAT_A)
  f.advance(1)
  assert.equal(f.entry.conversationId, null)
  assert.ok(f.calls.includes('interruptTaskControl'))
  assert.ok(f.calls.includes('resetTaskPrompt'))
  assert.ok(f.calls.includes('armCommandBaseline'))
  assert.deepEqual(f.diag.slice(-2).map(item => item.event), ['new-chat-bounce-committed', 'on-state-conv-change'])
})

test('claude switching to another chat cancels pending bounce and resets immediately', () => {
  const f = fixture()
  f.emitState({ url: `https://claude.ai/chat/${CHAT_A}`, conversationId: CHAT_A })
  f.calls.length = 0

  f.advance(100)
  f.emitState({ url: 'https://claude.ai/new', conversationId: null })
  f.advance(20)
  f.emitState({ url: `https://claude.ai/chat/${CHAT_B}`, conversationId: CHAT_B })
  assert.equal(f.entry.conversationId, CHAT_B)
  assert.equal(f.timerCount(), 0)
  assert.ok(f.calls.includes('interruptTaskControl'))
  assert.ok(f.calls.includes('resetTaskPrompt'))
})

test('claude /login redirect is never deferred even right after creating a chat', () => {
  const f = fixture()
  f.emitState({ url: `https://claude.ai/chat/${CHAT_A}`, conversationId: CHAT_A })
  f.calls.length = 0

  f.advance(50)
  f.emitState({ url: 'https://claude.ai/login?from=logout&reauth=1', conversationId: null })
  assert.equal(f.entry.conversationId, null)
  assert.equal(f.timerCount(), 0)
  assert.ok(f.calls.includes('interruptTaskControl'))
  assert.ok(f.calls.includes('resetTaskPrompt'))
})

test('full-document navigation clears bounce candidate and pending timer', () => {
  const f = fixture()
  f.emitState({ url: `https://claude.ai/chat/${CHAT_A}`, conversationId: CHAT_A })
  f.calls.length = 0

  f.advance(50)
  f.emitState({ url: 'https://claude.ai/new', conversationId: null })
  assert.equal(f.timerCount(), 1)
  f.handlers.onComputerDocumentChanged()
  assert.equal(f.timerCount(), 0)
  assert.equal(f.entry.recentNewChat, undefined)

  f.emitState({ url: 'https://claude.ai/new', conversationId: null })
  assert.equal(f.entry.conversationId, null)
  assert.equal(f.timerCount(), 0)
})

test('claude /new after the bounce window resets immediately', () => {
  const f = fixture()
  f.emitState({ url: `https://claude.ai/chat/${CHAT_A}`, conversationId: CHAT_A })
  f.calls.length = 0

  f.advance(5_000)
  f.emitState({ url: 'https://claude.ai/new', conversationId: null })
  assert.equal(f.entry.conversationId, null)
  assert.equal(f.timerCount(), 0)
  assert.ok(f.calls.includes('interruptTaskControl'))
  assert.ok(f.calls.includes('resetTaskPrompt'))
})
