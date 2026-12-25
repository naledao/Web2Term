// Offline unit tests: node --test tests/gemini-preferred-model.test.mjs
// Synthetic DOM/store/embed only; never launches Electron or accesses the network.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Script, createContext } from 'node:vm'
import { test } from 'node:test'
import ts from 'typescript'

function loadTs(path, dependencies = {}) {
  const exports = {}
  new Script(ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText).runInNewContext({ exports, require: name => dependencies[name] ?? {} })
  return exports
}

const plain = value => JSON.parse(JSON.stringify(value))
const shared = loadTs('../src/shared/focus-chat.ts')
const { accountSlotKey } = loadTs('../src/shared/group-chat.ts')
const { DEFAULT_PLATFORM_ACCOUNT_ID } = loadTs('../src/shared/platform-accounts.ts')
const { GEMINI_PAGE } = loadTs('../src/shared/platforms.ts')
const interceptorPath = '../src/main/injected/send-interceptor.js'
const runtimePath = '../src/main/session-runtime.ts'

function extract(name, context, method = false, path = interceptorPath) {
  const file = ts.createSourceFile(path, readFileSync(new URL(path, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
  function find(node) {
    if ((method ? ts.isMethodDeclaration(node) : ts.isVariableDeclaration(node)) && node.name?.getText(file) === name) return node
    return ts.forEachChild(node, find)
  }
  const node = find(file)
  assert.ok(node, `Could not find ${name} in ${path}`)
  const code = method
    ? '({' + node.getText(file).replace(/^(?:private|public|protected)\s+/, '') + '}).' + name
    : '(' + node.initializer.getText(file) + ')'
  return new Script(ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText).runInContext(context)
}

test('preferred model keys isolate account and mode and validate payloads', () => {
  const defaultChat = shared.geminiPreferredModelKey(undefined, 'chat')
  const defaultTask = shared.geminiPreferredModelKey(undefined, 'task')
  const acctChat = shared.geminiPreferredModelKey('acct-2', 'chat')
  assert.notEqual(defaultChat, defaultTask)
  assert.notEqual(defaultChat, acctChat)

  const valid = shared.parseGeminiPreferredModel(JSON.stringify({ value: 'hydrogen', label: '4 Hydrogen', updatedAt: 100 }))
  assert.deepEqual(plain(valid), { value: 'hydrogen', label: '4 Hydrogen', updatedAt: 100 })
  assert.equal(shared.parseGeminiPreferredModel(''), null)
  assert.equal(shared.parseGeminiPreferredModel('not-json'), null)
  assert.equal(shared.parseGeminiPreferredModel(JSON.stringify({ value: 'bad\nid', label: '4 Hydrogen', updatedAt: 1 })), null)
  assert.equal(shared.parseGeminiPreferredModel(JSON.stringify({ value: 'hydrogen', label: '', updatedAt: 1 })), null)
  assert.equal(shared.parseGeminiPreferredModel(JSON.stringify({ value: 'hydrogen', label: '4 Hydrogen', updatedAt: -1 })), null)
  assert.equal(shared.validFocusModelValue('label:4 hydrogen'), true)
  assert.equal(shared.validFocusModelLabel('4 Hydrogen'), true)
})

test('page observer reports only trusted manual Gemini model switches after DOM confirmation', () => {
  const rules = GEMINI_PAGE.focus.modelSettings
  let clickHandler = null
  let currentModel = 'flash'
  let expanded = true
  let focusModeChanging = null
  let timers = []
  const reported = []

  const menu = { contains: node => node === option || node === lockedOption }
  const option = {
    getAttribute: attr => ({ 'data-test-id': 'bard-mode-option-hydrogen', 'aria-checked': 'false' })[attr] ?? null,
    closest: () => null,
    querySelectorAll: () => [],
    querySelector: sel => sel === rules.modelLabelSelector ? { textContent: '4 Hydrogen' } : null
  }
  const lockedOption = {
    getAttribute: attr => ({ 'data-test-id': 'bard-mode-option-ultra', 'aria-checked': 'false' })[attr] ?? null,
    closest: sel => sel === '[data-locked="true"]' ? {} : null,
    querySelectorAll: () => [],
    querySelector: sel => sel === rules.modelLabelSelector ? { textContent: 'Ultra' } : null
  }
  const makeTarget = node => ({ closest: sel => sel === rules.modelSelector ? node : null })

  const context = createContext({
    PAGE: { focus: { modelSettings: rules } },
    document: { addEventListener: (event, fn, capture) => { if (event === 'click' && capture) clickHandler = fn } },
    location: { pathname: '/app/0123456789abcdef' },
    computerPageEpoch: 'epoch-1',
    pendingGeminiModelPick: null,
    geminiModelPickSerial: 0,
    isVisibleElement: () => true,
    controlDisabled: () => false,
    collapse: value => String(value ?? '').replace(/\s+/g, ' ').trim(),
    focusGeminiModelLabel: (node, selector) => node.querySelector(selector)?.textContent ?? '',
    focusComposerModesOf: () => [{ data: { id: 'task', active: true, disabled: false } }],
    focusGeminiComposerMode: modes => modes.find(m => m.active)?.id,
    focusModelPickerParts: () => ({ trigger: { getAttribute: () => String(expanded), querySelector: () => ({ textContent: currentModel === 'flash' ? '4 Hydrogen' : currentModel }) }, menu: expanded ? menu : null }),
    focusModelSettingsOf: () => ({ model: currentModel, effort: null, models: [], efforts: [] }),
    report: payload => reported.push(payload),
    setTimeout: fn => { timers.push(fn); return timers.length },
    clearTimeout: () => {}
  })
  Object.defineProperty(context, 'focusModeChanging', { get: () => focusModeChanging, set: value => { focusModeChanging = value } })
  context.focusGeminiModelName = extract('focusGeminiModelName', context)
  context.focusGeminiModelOption = extract('focusGeminiModelOption', context)
  const install = extract('installGeminiModelSelectionObserver', context)
  install()
  assert.ok(clickHandler)

  const flush = () => {
    const batch = timers
    timers = []
    for (const fn of batch) fn()
  }

  // Untrusted click is ignored.
  clickHandler({ isTrusted: false, target: makeTarget(option) })
  assert.equal(timers.length, 0)

  // Programmatic click (focusModeChanging active) is ignored.
  focusModeChanging = {}
  clickHandler({ isTrusted: true, target: makeTarget(option) })
  focusModeChanging = null
  assert.equal(timers.length, 0)

  // Locked option is ignored.
  clickHandler({ isTrusted: true, target: makeTarget(lockedOption) })
  assert.equal(timers.length, 0)

  // Valid manual click whose model never switches does not report.
  clickHandler({ isTrusted: true, target: makeTarget(option) })
  for (let i = 0; i < 32; i++) flush()
  assert.equal(reported.length, 0)

  // Valid manual click confirmed after menu closes reports once.
  clickHandler({ isTrusted: true, target: makeTarget(option) })
  expanded = false
  currentModel = 'hydrogen'
  flush()
  assert.equal(reported.length, 0) // requires 2 stable reads
  flush()
  assert.deepEqual(plain(reported), [{
    event: 'gemini-model-selected',
    geminiModelValue: 'hydrogen',
    geminiModelLabel: '4 Hydrogen',
    geminiComposerMode: 'task',
    pagePath: '/app/0123456789abcdef',
    computerPageEpoch: 'epoch-1'
  }])
})

test('page observer captures manual Gemini selection via pointerdown/click even when menu detaches or models cache is empty', () => {
  const rules = GEMINI_PAGE.focus.modelSettings
  const handlers = new Map()
  let currentModel = 'hydrogen'
  let triggerLabel = '4 Hydrogen'
  let menuContainsOption = true
  let optionVisible = true
  let timers = []
  let now = 1000
  const reported = []

  const rect = { left: 10, right: 110, top: 20, bottom: 60 }
  const option = {
    getAttribute: attr => ({ 'data-test-id': 'bard-mode-option-neon', 'aria-checked': 'false' })[attr] ?? null,
    closest: () => null,
    querySelectorAll: () => [],
    querySelector: sel => sel === rules.modelLabelSelector ? { textContent: '4 Neon' } : null,
    getBoundingClientRect: () => rect
  }
  const menu = { contains: node => menuContainsOption && node === option }
  const makeTarget = node => ({ closest: sel => sel === rules.modelSelector ? node : null })

  const context = createContext({
    PAGE: { focus: { modelSettings: rules } },
    Date: { now: () => now },
    document: {
      addEventListener: (event, fn, capture) => {
        if (capture) handlers.set(event, fn)
      }
    },
    location: { pathname: '/app/0123456789abcdef' },
    computerPageEpoch: 'epoch-2',
    pendingGeminiModelPick: null,
    geminiModelPickSerial: 0,
    focusModeChanging: null,
    isVisibleElement: node => (node === option ? optionVisible : true),
    controlDisabled: () => false,
    collapse: value => String(value ?? '').replace(/\s+/g, ' ').trim(),
    focusGeminiModelLabel: (node, selector) => node.querySelector(selector)?.textContent ?? '',
    focusComposerModesOf: () => [{ data: { id: 'task', active: true, disabled: false } }],
    focusGeminiComposerMode: modes => modes.find(m => m.active)?.id,
    focusModelPickerParts: () => ({
      trigger: {
        getAttribute: () => String(menuContainsOption),
        querySelector: sel => sel === rules.triggerLabelSelector ? { textContent: triggerLabel } : null
      },
      menu: menuContainsOption ? menu : null
    }),
    // models: [] simulates closed menu where cached model list has not yet populated.
    focusModelSettingsOf: () => ({ model: currentModel, effort: null, models: [], efforts: [] }),
    report: payload => reported.push(payload),
    setTimeout: fn => { timers.push(fn); return timers.length },
    clearTimeout: () => {}
  })
  context.focusGeminiModelName = extract('focusGeminiModelName', context)
  context.focusGeminiModelOption = extract('focusGeminiModelOption', context)
  extract('installGeminiModelSelectionObserver', context)()

  // 1. pointerdown arms selection, then Angular detaches/hides the option before click arrives.
  handlers.get('pointerdown')({ isTrusted: true, button: 0, clientX: 50, clientY: 40, target: makeTarget(option) })
  menuContainsOption = false
  optionVisible = false
  handlers.get('click')({ isTrusted: true, detail: 1, target: makeTarget(option) })
  assert.equal(reported.length, 0)
  triggerLabel = '4 Neon'
  currentModel = 'neon'
  for (let i = 0; i < 4 && timers.length > 0; i += 1) timers.shift()()
  assert.deepEqual(plain(reported), [{
    event: 'gemini-model-selected',
    geminiModelValue: 'neon',
    geminiModelLabel: '4 Neon',
    geminiComposerMode: 'task',
    pagePath: '/app/0123456789abcdef',
    computerPageEpoch: 'epoch-2'
  }])

  // 2. Dragging outside the option rect before pointerup cancels armedPress and produces no selection.
  menuContainsOption = true
  optionVisible = true
  triggerLabel = '4 Neon'
  currentModel = 'neon'
  timers = []
  handlers.get('pointerdown')({ isTrusted: true, button: 0, clientX: 50, clientY: 40, target: makeTarget(option) })
  handlers.get('pointerup')({ isTrusted: true, button: 0, clientX: 500, clientY: 500, target: makeTarget(option) })
  for (const fn of timers.splice(0)) fn()
  assert.equal(reported.length, 1)

  // 3. Swallowed click after valid pointerup inside rect confirms via fallback timer.
  now += 200
  triggerLabel = '4 Hydrogen'
  currentModel = 'hydrogen'
  const neonOption = {
    ...option,
    getAttribute: attr => ({ 'data-test-id': 'bard-mode-option-neon', 'aria-checked': 'false' })[attr] ?? null,
    querySelector: sel => sel === rules.modelLabelSelector ? { textContent: '4 Neon' } : null
  }
  const neonMenu = { contains: node => menuContainsOption && node === neonOption }
  context.focusModelPickerParts = () => ({
    trigger: {
      getAttribute: () => String(menuContainsOption),
      querySelector: sel => sel === rules.triggerLabelSelector ? { textContent: triggerLabel } : null
    },
    menu: menuContainsOption ? neonMenu : null
  })
  const makeNeonTarget = { closest: sel => sel === rules.modelSelector ? neonOption : null }
  handlers.get('pointerdown')({ isTrusted: true, button: 0, clientX: 50, clientY: 40, target: makeNeonTarget })
  menuContainsOption = false
  optionVisible = false
  handlers.get('pointerup')({ isTrusted: true, button: 0, clientX: 55, clientY: 45, target: makeNeonTarget })
  // Run the 40ms pointerup fallback timer, then confirm with trigger label fallback.
  triggerLabel = '4 Neon'
  currentModel = 'neon'
  for (let i = 0; i < 6 && timers.length > 0; i += 1) timers.shift()()
  assert.equal(reported.length, 2)
  assert.equal(reported[1].geminiModelValue, 'neon')
})

function makeRuntime(initialSettings = {}) {
  const settings = new Map(Object.entries(initialSettings))
  const diagnostics = []
  let active = true
  let focused = true
  let accountId = undefined
  let liveMode = 'task'
  let snapshot = {
    path: '/app/0123456789abcdef',
    ready: true,
    nativeDraft: false,
    waiting: false,
    generating: 'idle',
    reply: null,
    composerMode: 'task',
    modelSettings: {
      model: 'hydrogen',
      effort: null,
      models: [{ value: 'hydrogen', label: '4 Hydrogen' }, { value: 'flash', label: '3 Flash' }],
      efforts: []
    }
  }
  let interceptorStatus = { taskStartedAt: null, taskFinishedAt: null, pendingQuestion: false }
  const modelCalls = []
  let updateResult = req => {
    const ok = snapshot.modelSettings.models.some(m => m.value === req.value)
    if (ok) snapshot = { ...snapshot, modelSettings: { ...snapshot.modelSettings, model: req.value } }
    return { outcome: ok ? 'ok' : 'unavailable', reason: ok ? 'selection-confirmed' : 'option-unavailable', settings: snapshot.modelSettings }
  }
  let inFlightWork = false
  let conversationId = '0123456789abcdef'
  const modelCallOptions = []
  const modeCalls = []
  let modeResult = (id, modeActive) => {
    if (id === 'task' && modeActive) {
      liveMode = 'task'
      snapshot = {
        ...snapshot,
        composerMode: 'task',
        composerModes: [{ id: 'chat', active: false, disabled: false }, { id: 'task', active: true, disabled: false }]
      }
    }
    return 'ok'
  }
  const embedPath = '../src/main/embed.ts'
  const embed = {
    geminiFocusHome: { chosen: false },
    liveGeminiComposerMode: () => liveMode,
    readFocusSnapshot: async () => snapshot,
    getInterceptorStatus: () => interceptorStatus,
    getState: () => ({ conversationId }),
    setFocusComposerMode: async (id, modeActive, automatic) => {
      modeCalls.push({ id, active: modeActive, automatic })
      if (automatic && embed.geminiFocusHome.chosen) return 'unavailable'
      embed.geminiFocusHome.chosen = true
      const outcome = await modeResult(id, modeActive, automatic)
      if (automatic && (outcome === 'busy' || outcome === 'unavailable')) embed.geminiFocusHome.chosen = false
      return outcome
    },
    updateFocusModelSettings: async (req, token, owns, options) => {
      modelCalls.push(req)
      modelCallOptions.push(options ?? null)
      return updateResult(req, token, owns, options)
    }
  }
  embed.hasChosenGeminiFocusHome = extract('hasChosenGeminiFocusHome', createContext({}), true, embedPath).bind(embed)
  embed.needsDefaultGeminiFocusMode = extract('needsDefaultGeminiFocusMode', createContext({}), true, embedPath).bind(embed)
  const context = createContext({
    accountSlotKey,
    DEFAULT_PLATFORM_ACCOUNT_ID,
    geminiComposerModeKey: shared.geminiComposerModeKey,
    geminiModelLabelsDiffer: shared.geminiModelLabelsDiffer,
    geminiPreferredModelKey: shared.geminiPreferredModelKey,
    parseGeminiPreferredModel: shared.parseGeminiPreferredModel,
    validGeminiComposerMode: shared.validGeminiComposerMode,
    validFocusModelSettingsRequest: shared.validFocusModelSettingsRequest,
    validFocusModelValue: shared.validFocusModelValue,
    validFocusModelLabel: shared.validFocusModelLabel,
    writeFocusDiagnostic: (owner, payload) => diagnostics.push({ owner, payload }),
    randomUUID: () => 'tok-1',
    console: { info() {} }
  })
  const runtime = {
    id: 'sess-1',
    activePlatformId: 'gemini',
    activePlatform: { page: { focus: GEMINI_PAGE.focus } },
    stoppingTask: false,
    focusRevision: 0,
    focusSending: false,
    observedGeminiModels: new Map(),
    geminiAutoRestoreCooldown: new Map(),
    geminiBaselineModels: new Map(),
    pendingGeminiHomeBaseline: null,
    lastObservedGeminiConversationId: null,
    window: { isDestroyed: () => false, isFocused: () => focused },
    embed,
    runner: { hasInFlightWork: () => inFlightWork },
    options: {
      store: {
        getSetting: key => settings.get(key) ?? null,
        setSetting: (key, value) => settings.set(key, value)
      }
    },
    get active() { return active },
    set active(value) { active = value },
    accountScope: () => accountId,
    ownsFocus: owner => owner.sessionId === 'sess-1' && owner.platformId === 'gemini' && owner.accountId === accountId,
    taskRunning() {
      if (this.focusSending) return true
      return interceptorStatus.taskStartedAt !== null && interceptorStatus.taskFinishedAt === null
    }
  }
  for (const name of [
    'savedGeminiComposerMode',
    'resolveGeminiComposerMode',
    'readGeminiPreferredModel',
    'saveGeminiPreferredModel',
    'observedGeminiModelKey',
    'recordObservedGeminiModel',
    'geminiBaselineKey',
    'recordGeminiBaseline',
    'clearGeminiHomeBaseline',
    'bindPendingGeminiHomeBaseline',
    'resolveGeminiTargetModel',
    'geminiRestoreCooldownKey',
    'tryRestoreGeminiPreferredModel',
    'ensureDefaultGeminiGroupTaskMode',
    'ensureGeminiPreferredModel',
    'runFocusModelSettings',
    'updateFocusModelSettings',
    'enqueueFileResult',
    'queueSend',
    'sendGroupTurn'
  ]) {
    runtime[name] = extract(name, context, true, runtimePath).bind(runtime)
  }
  return {
    runtime, settings, diagnostics, modelCalls, modelCallOptions, modeCalls, embed,
    setAccount: next => { accountId = next },
    setConversationId: next => { conversationId = next },
    setInFlightWork: next => { inFlightWork = next },
    setFocused: next => { focused = next },
    setLiveMode: next => { liveMode = next },
    setSnapshot: next => { snapshot = next },
    setInterceptorStatus: next => { interceptorStatus = next },
    setUpdateResult: fn => { updateResult = fn },
    setModeResult: fn => { modeResult = fn },
    setActive: next => { active = next }
  }
}

test('manual switch records preference and send switches back only when needed', async () => {
  const h = makeRuntime()
  const owner = { sessionId: 'sess-1', platformId: 'gemini', conversationId: '0123456789abcdef', accountId: undefined }

  // Before any manual selection, sending does not open the model menu.
  h.setSnapshot({
    path: '/app/0123456789abcdef', ready: true, nativeDraft: false, waiting: false, generating: 'idle', reply: null, composerMode: 'task',
    modelSettings: { model: 'flash', effort: null, models: [{ value: 'hydrogen', label: '4 Hydrogen' }, { value: 'flash', label: '3 Flash' }], efforts: [] }
  })
  h.runtime.recordObservedGeminiModel(owner, 'flash', 'task', true)
  assert.deepEqual(plain(await h.runtime.ensureGeminiPreferredModel(h.embed, owner, new AbortController().signal)), { ok: true })
  assert.equal(h.modelCalls.length, 0)

  // Manual switch records preference for default account + task mode.
  const manual = await h.runtime.updateFocusModelSettings({ ...owner, kind: 'model', value: 'hydrogen' })
  assert.equal(manual.outcome, 'ok')
  const key = shared.geminiPreferredModelKey(undefined, 'task')
  assert.equal(shared.parseGeminiPreferredModel(h.settings.get(key))?.value, 'hydrogen')
  assert.equal(shared.parseGeminiPreferredModel(h.settings.get(key))?.label, '4 Hydrogen')
  assert.equal(h.diagnostics.at(-1).payload.modelSource, 'user')
  assert.equal(h.diagnostics.at(-1).payload.previousModel, 'flash')
  assert.equal(h.diagnostics.at(-1).payload.resultModel, 'hydrogen')
  const request = h.diagnostics.find(({ payload }) => payload.event === 'model-setting-request')?.payload
  assert.equal(request?.model, 'hydrogen')
  const { model, modelLabel, effort, modelCount, modelOptions } = h.diagnostics.at(-1).payload
  assert.deepEqual(plain({ model, modelLabel, effort, modelCount, modelOptions }), {
    model: 'hydrogen', modelLabel: '4 Hydrogen', effort: null, modelCount: 2, modelOptions: ['4 Hydrogen', '3 Flash']
  })
  assert.equal(h.modelCalls.length, 1)

  // Matching model sends immediately without another click.
  assert.deepEqual(plain(await h.runtime.ensureGeminiPreferredModel(h.embed, owner, new AbortController().signal)), { ok: true })
  assert.equal(h.modelCalls.length, 1)

  // Simulated outer withFocusSending + page drifting to flash triggers auto switch back to hydrogen.
  h.setSnapshot({
    path: '/app/0123456789abcdef', ready: true, nativeDraft: false, waiting: false, generating: 'idle', reply: null, composerMode: 'task',
    modelSettings: { model: 'flash', effort: null, models: [{ value: 'hydrogen', label: '4 Hydrogen' }, { value: 'flash', label: '3 Flash' }], efforts: [] }
  })
  h.runtime.focusSending = true
  const ensured = await h.runtime.ensureGeminiPreferredModel(h.embed, owner, new AbortController().signal)
  h.runtime.focusSending = false
  assert.deepEqual(plain(ensured), { ok: true })
  assert.equal(h.modelCalls.length, 2)
  assert.equal(h.modelCalls[1].value, 'hydrogen')
  assert.equal(h.diagnostics.at(-1).payload.modelSource, 'auto')

  // Null current model also verifies/switches before sending.
  h.setSnapshot({
    path: '/app/0123456789abcdef', ready: true, nativeDraft: false, waiting: false, generating: 'idle', reply: null, composerMode: 'task',
    modelSettings: { model: null, effort: null, models: [{ value: 'hydrogen', label: '4 Hydrogen' }, { value: 'flash', label: '3 Flash' }], efforts: [] }
  })
  assert.deepEqual(plain(await h.runtime.ensureGeminiPreferredModel(h.embed, owner, new AbortController().signal)), { ok: true })
  assert.equal(h.modelCalls.length, 3)

  // Active generation while drifted returns busy so the queue waits safely.
  h.setSnapshot({
    path: '/app/0123456789abcdef', ready: true, nativeDraft: false, waiting: true, generating: 'active', reply: null, composerMode: 'task',
    modelSettings: { model: 'flash', effort: null, models: [{ value: 'hydrogen', label: '4 Hydrogen' }, { value: 'flash', label: '3 Flash' }], efforts: [] }
  })
  h.setInterceptorStatus({ taskStartedAt: 1, taskFinishedAt: null, pendingQuestion: false })
  assert.deepEqual(plain(await h.runtime.ensureGeminiPreferredModel(h.embed, owner, new AbortController().signal)), { ok: false, outcome: 'busy' })
  assert.equal(h.modelCalls.length, 3)

  // Unfocused/failed switch blocks send with model-switch-failed instead of sending with wrong model.
  h.setInterceptorStatus({ taskStartedAt: null, taskFinishedAt: 2, pendingQuestion: false })
  h.setSnapshot({
    path: '/app/0123456789abcdef', ready: true, nativeDraft: false, waiting: false, generating: 'idle', reply: null, composerMode: 'task',
    modelSettings: { model: 'flash', effort: null, models: [{ value: 'hydrogen', label: '4 Hydrogen' }, { value: 'flash', label: '3 Flash' }], efforts: [] }
  })
  h.setUpdateResult(() => ({ outcome: 'unavailable', reason: 'native-click-window-unfocused', settings: null }))
  assert.deepEqual(plain(await h.runtime.ensureGeminiPreferredModel(h.embed, owner, new AbortController().signal)), { ok: false, outcome: 'model-switch-failed' })
  // Failed switch never overwrites the remembered preference.
  assert.equal(shared.parseGeminiPreferredModel(h.settings.get(key))?.value, 'hydrogen')

  // Switching account or mode uses a separate preference slot.
  h.setLiveMode('chat')
  h.modelCalls.length = 0
  assert.deepEqual(plain(await h.runtime.ensureGeminiPreferredModel(h.embed, owner, new AbortController().signal)), { ok: true })
  assert.equal(h.modelCalls.length, 0)
  h.setLiveMode('task')
  h.setAccount('acct-2')
  assert.deepEqual(plain(await h.runtime.ensureGeminiPreferredModel(h.embed, { ...owner, accountId: 'acct-2' }, new AbortController().signal)), { ok: true })
  assert.equal(h.modelCalls.length, 0)
})

test('passive and result auto-restore switch back when idle and respect cooldowns', async () => {
  const h = makeRuntime()
  const owner = { sessionId: 'sess-1', platformId: 'gemini', conversationId: '0123456789abcdef', accountId: undefined }
  const drifted = {
    path: '/app/0123456789abcdef', ready: true, nativeDraft: false, waiting: false, generating: 'idle', reply: null, composerMode: 'task',
    modelSettingsReady: true,
    modelSettings: { model: 'flash', effort: null, models: [{ value: 'hydrogen', label: '4 Hydrogen' }, { value: 'flash', label: '3 Flash' }], efforts: [] }
  }
  const key = shared.geminiPreferredModelKey(undefined, 'task')
  h.settings.set(key, JSON.stringify({ value: 'hydrogen', label: '4 Hydrogen', updatedAt: Date.now() }))
  h.setSnapshot(drifted)

  // Unfocused window skips passive restore without setting fail cooldown.
  h.setFocused(false)
  assert.equal(await h.runtime.tryRestoreGeminiPreferredModel(h.embed, owner, undefined, () => true, { trigger: 'passive', snapshot: drifted, composerMode: 'task' }), null)
  assert.equal(h.modelCalls.length, 0)
  assert.equal(h.runtime.geminiAutoRestoreCooldown.size, 0)

  // Focused idle passive restore switches back immediately and logs trigger='passive'.
  h.setFocused(true)
  const restored = await h.runtime.tryRestoreGeminiPreferredModel(h.embed, owner, undefined, () => true, { trigger: 'passive', snapshot: drifted, composerMode: 'task' })
  assert.equal(restored?.model, 'hydrogen')
  assert.equal(h.modelCalls.length, 1)
  assert.equal(h.diagnostics.at(-1).payload.modelSource, 'auto')
  assert.equal(h.diagnostics.at(-1).payload.modelTrigger, 'passive')

  // Immediately drifting again skips passive restore inside the 15s ok cooldown,
  // while result delivery still restores before sending the next tool result.
  h.setSnapshot(drifted)
  assert.equal(await h.runtime.tryRestoreGeminiPreferredModel(h.embed, owner, undefined, () => true, { trigger: 'passive', snapshot: drifted, composerMode: 'task' }), null)
  assert.equal(h.modelCalls.length, 1)
  const resultRestored = await h.runtime.tryRestoreGeminiPreferredModel(h.embed, owner, new AbortController().signal, () => true, { trigger: 'result' })
  assert.equal(resultRestored?.model, 'hydrogen')
  assert.equal(h.modelCalls.length, 2)
  assert.equal(h.diagnostics.at(-1).payload.modelTrigger, 'result')

  // Active generation skips restore without failing or throwing.
  const activeSnap = { ...drifted, generating: 'active', waiting: true }
  h.setSnapshot(activeSnap)
  assert.equal(await h.runtime.tryRestoreGeminiPreferredModel(h.embed, owner, new AbortController().signal, () => true, { trigger: 'result' }), null)
  assert.equal(h.modelCalls.length, 2)

  // Failed switch returns null (never blocks tool results) and enters 30s fail cooldown.
  h.setSnapshot(drifted)
  h.setUpdateResult(() => ({ outcome: 'unavailable', reason: 'option-unavailable', settings: null }))
  assert.equal(await h.runtime.tryRestoreGeminiPreferredModel(h.embed, owner, new AbortController().signal, () => true, { trigger: 'result' }), null)
  assert.equal(h.modelCalls.length, 3)
  assert.equal(await h.runtime.tryRestoreGeminiPreferredModel(h.embed, owner, new AbortController().signal, () => true, { trigger: 'result' }), null)
  assert.equal(h.modelCalls.length, 3)
})

test('result trigger restores during runner in-flight delivery when page reply action is detected and preserves baseline across new conversation creation', async () => {
  const h = makeRuntime()
  h.setAccount('acct-1')
  const owner = { sessionId: 'sess-1', platformId: 'gemini', accountId: 'acct-1', conversationId: null }
  const convOwner = { ...owner, conversationId: 'conv-new-1' }
  const neonSnapshot = {
    modelSettings: {
      model: 'neon',
      effort: null,
      models: [
        { value: 'hydrogen', label: '4 Hydrogen', selected: false, disabled: false },
        { value: 'neon', label: '4 Neon', selected: true, disabled: false }
      ],
      efforts: []
    },
    composerMode: { id: 'task', label: 'Task', supported: true, modes: [] },
    generating: 'idle',
    waiting: false,
    replyActionDetected: false
  }
  const driftedToolWait = {
    modelSettings: {
      model: 'hydrogen',
      effort: null,
      models: [
        { value: 'hydrogen', label: '4 Hydrogen', selected: true, disabled: false },
        { value: 'neon', label: '4 Neon', selected: false, disabled: false }
      ],
      efforts: []
    },
    composerMode: { id: 'task', label: 'Task', supported: true, modes: [] },
    generating: 'idle',
    waiting: true,
    replyActionDetected: true
  }

  // Starting on /app (conversationId: null) without persistent saved preference still captures 4 Neon as baseline.
  h.setConversationId(null)
  h.setSnapshot(neonSnapshot)
  h.runtime.focusSending = true
  await h.runtime.ensureGeminiPreferredModel(h.embed, owner, new AbortController().signal, () => true)
  h.runtime.focusSending = false
  assert.equal(h.modelCalls.length, 0)

  // New conversation receives a conversationId; pending home baseline binds to it and protects against drift to 4 Hydrogen.
  h.setConversationId('conv-new-1')
  h.runtime.bindPendingGeminiHomeBaseline('conv-new-1')
  h.setInFlightWork(true)

  // Still awaiting reply without replyActionDetected -> skips result restore.
  const waitingNoReply = { ...driftedToolWait, replyActionDetected: false }
  h.setSnapshot(waitingNoReply)
  assert.equal(
    await h.runtime.tryRestoreGeminiPreferredModel(h.embed, convOwner, new AbortController().signal, () => true, { trigger: 'result' }),
    null
  )
  assert.equal(h.modelCalls.length, 0)

  // Once replyActionDetected is true (turn finished, tool execution running in-flight), result trigger restores to 4 Neon with allowToolWait: true.
  h.setSnapshot(driftedToolWait)
  h.setUpdateResult(() => ({ outcome: 'ok', reason: null, settings: neonSnapshot.modelSettings }))
  const restored = await h.runtime.tryRestoreGeminiPreferredModel(
    h.embed,
    convOwner,
    new AbortController().signal,
    () => true,
    { trigger: 'result' }
  )
  assert.equal(restored?.model, 'neon')
  assert.equal(h.modelCalls.length, 1)
  assert.equal(h.modelCalls[0].value, 'neon')
  assert.equal(h.modelCallOptions[0]?.allowToolWait, true)

  // A 'busy' outcome during result restore uses a 2s cooldown instead of 30s.
  h.setSnapshot(driftedToolWait)
  h.setUpdateResult(() => ({ outcome: 'busy', reason: 'generating', settings: null }))
  h.runtime.geminiAutoRestoreCooldown.clear()
  await h.runtime.tryRestoreGeminiPreferredModel(h.embed, convOwner, new AbortController().signal, () => true, { trigger: 'result' })
  const key = h.runtime.geminiRestoreCooldownKey('task', 'conv-new-1', 'neon')
  const cooldown = h.runtime.geminiAutoRestoreCooldown.get(key)
  assert.ok(typeof cooldown?.until === 'number' && cooldown.until - Date.now() <= 2500)
})

test('Gemini restores before sending a queued file result and honors cancellation during restore', async () => {
  const accountId = 'acct-1'
  const preferenceKey = shared.geminiPreferredModelKey(accountId, 'task')
  const controller = new AbortController()
  const h = makeRuntime({ [preferenceKey]: JSON.stringify({ value: 'flash', label: '3 Flash', updatedAt: 100 }) })
  h.setAccount(accountId)
  h.setInFlightWork(true)
  const models = [{ value: 'hydrogen', label: '4 Hydrogen' }, { value: 'flash', label: '3 Flash' }]
  h.setSnapshot({
    composerMode: 'task', waiting: true, replyActionDetected: true, generating: 'idle',
    modelSettings: { model: 'hydrogen', effort: null, models, efforts: [] }
  })
  const events = []
  h.runtime.embeds = new Map([['gemini', { embed: h.embed }]])
  h.runtime.aiOutboundQueue = {
    enqueue: request => ({ completion: request.execute(request.signal, { owner: request.owner }) })
  }
  const result = { text: 'file result', attachments: [{ fileName: 'result.txt', sizeBytes: 10 }] }
  h.embed.sendFileResult = async (sent, token, current, signal, messageId) => {
    assert.equal(sent, result)
    assert.equal(token, 'file-1')
    assert.equal(signal, controller.signal)
    assert.equal(messageId, 'message-1')
    assert.equal(current(), true)
    events.push('send-file')
    return 'sent'
  }
  let cancelDuringRestore = false
  h.setUpdateResult((request, _token, owns, options) => {
    assert.equal(owns(), true)
    assert.equal(request.value, 'flash')
    assert.equal(options.allowToolWait, true)
    events.push('restore')
    if (cancelDuringRestore) controller.abort()
    return { outcome: 'ok', settings: { model: 'flash', effort: null, models, efforts: [] } }
  })

  assert.equal(await h.runtime.enqueueFileResult(result, 'file-1', () => true, controller.signal, 'message-1'), 'sent')
  cancelDuringRestore = true
  assert.equal(await h.runtime.enqueueFileResult(result, 'file-2', () => true, controller.signal, 'message-2'), 'cancelled')
  assert.deepEqual(events, ['restore', 'send-file', 'restore'])
})

test('group sends handle inactive or unfocused Gemini views without falsely returning cancelled', async () => {
  const preferenceKey = shared.geminiPreferredModelKey(undefined, 'task')
  const h = makeRuntime({ [preferenceKey]: JSON.stringify({ value: 'hydrogen', label: '4 Hydrogen', updatedAt: 100 }) })
  const owner = { sessionId: 'sess-1', platformId: 'gemini', conversationId: '0123456789abcdef', accountId: undefined }
  const models = [{ value: 'hydrogen', label: '4 Hydrogen' }, { value: 'flash', label: '3 Flash' }]

  // Inactive group member view with unread cache (model: null) proceeds without calling native menu click.
  h.setActive(false)
  h.setSnapshot({
    path: '/app/0123456789abcdef', ready: true, nativeDraft: false, waiting: false, generating: 'idle', reply: null, composerMode: 'task',
    modelSettings: { model: null, effort: null, models: [], efforts: [] }
  })
  assert.deepEqual(plain(await h.runtime.ensureGeminiPreferredModel(h.embed, owner, new AbortController().signal, { fromGroup: true })), { ok: true })
  assert.equal(h.modelCalls.length, 0)

  // Active view in an unfocused window with unread cache also skips native menu click during group send.
  h.setActive(true)
  h.setFocused(false)
  assert.deepEqual(plain(await h.runtime.ensureGeminiPreferredModel(h.embed, owner, new AbortController().signal, { fromGroup: true })), { ok: true })
  assert.equal(h.modelCalls.length, 0)

  // A known mismatch in an inactive view logs the drift and proceeds with the live model.
  h.setActive(false)
  h.setFocused(true)
  h.setSnapshot({
    path: '/app/0123456789abcdef', ready: true, nativeDraft: false, waiting: false, generating: 'idle', reply: null, composerMode: 'task',
    modelSettings: { model: 'flash', effort: null, models, efforts: [] }
  })
  assert.deepEqual(
    plain(await h.runtime.ensureGeminiPreferredModel(h.embed, owner, new AbortController().signal, { fromGroup: true })),
    { ok: true }
  )
  assert.equal(h.modelCalls.length, 0)
  assert.equal(h.diagnostics.at(-1).payload.outcome, 'unavailable')
  assert.equal(h.diagnostics.at(-1).payload.reason, 'native-click-window-unfocused')
  assert.equal(shared.parseGeminiPreferredModel(h.settings.get(preferenceKey))?.value, 'hydrogen')

  // Active focused group member view still switches back to the preferred model before sending.
  h.setActive(true)
  h.setFocused(true)
  assert.deepEqual(plain(await h.runtime.ensureGeminiPreferredModel(h.embed, owner, new AbortController().signal, { fromGroup: true })), { ok: true })
  assert.equal(h.modelCalls.length, 1)
  assert.equal(h.modelCalls[0].value, 'hydrogen')

  // A missing option in the focused picker reports a switch failure.
  h.setSnapshot({ composerMode: 'task', modelSettings: { model: 'flash', effort: null, models, efforts: [] } })
  h.setUpdateResult(() => ({ outcome: 'invalid', reason: 'option-unavailable', settings: null }))
  assert.deepEqual(
    plain(await h.runtime.ensureGeminiPreferredModel(h.embed, owner, new AbortController().signal, { fromGroup: true })),
    { ok: false, outcome: 'model-switch-failed' }
  )
})

test('a cold Gemini cache records label drift without blocking a background group send', async () => {
  const preferenceKey = shared.geminiPreferredModelKey(undefined, 'task')
  const h = makeRuntime({ [preferenceKey]: JSON.stringify({ value: 'hydrogen', label: '4 Hydrogen', updatedAt: 100 }) })
  const conversationId = h.embed.getState().conversationId
  const path = '/app/' + conversationId
  const rules = GEMINI_PAGE.focus.modelSettings
  let label = '3 Flash'
  const trigger = { querySelector: selector => selector === rules.triggerLabelSelector ? { textContent: label } : null }
  const page = createContext({
    PAGE: GEMINI_PAGE, location: { pathname: path }, focusModelCache: null, fileSend: null,
    state: { programmatic: false, awaitingReplySince: 0 },
    collapse: text => String(text ?? '').trim(),
    focusModelPickerParts: () => ({ trigger, menu: null })
  })
  page.focusGeminiModelLabel = extract('focusGeminiModelLabel', page)
  const readModelSettings = extract('focusModelSettingsOf', page)
  let sends = 0
  const entry = { conversationId, embed: h.embed }
  Object.assign(h.runtime, {
    _groupId: 'group-1', activeEmbed: () => entry, getAccountId: () => DEFAULT_PLATFORM_ACCOUNT_ID,
    conversationReview: { protected: () => false }, withFocusSending: execute => execute(),
    aiOutboundQueue: { enqueue: request => ({ completion: request.execute(request.signal) }) }
  })
  h.embed.contents = () => ({ isLoadingMainFrame: () => false })
  h.embed.sendScopedUserTask = async () => { sends++; return 'ok' }
  h.setInterceptorStatus({ installed: true, taskStartedAt: null, taskFinishedAt: null, pendingQuestion: false })
  h.setActive(false)

  for (const [visibleLabel, expectDiagnostic] of [
    ['3 Flash', true],
    ['3 Hydrogen', true],
    ['Hydrogen', false]
  ]) {
    const diagnosticsBefore = h.diagnostics.length
    label = visibleLabel
    const modelSettings = readModelSettings('task')
    assert.equal(modelSettings.model, null)
    assert.equal(modelSettings.modelLabel, visibleLabel)
    assert.equal(shared.validFocusModelSettings(modelSettings), true)
    h.setSnapshot({ path, ready: true, waiting: false, generating: 'idle', composerMode: 'task', modelSettings })
    assert.equal(await h.runtime.sendGroupTurn({
      groupId: 'group-1', groupTurnId: visibleLabel, platformId: 'gemini', accountId: DEFAULT_PLATFORM_ACCOUNT_ID,
      text: 'test', signal: new AbortController().signal
    }), 'ok')
    assert.equal(h.diagnostics.length > diagnosticsBefore, expectDiagnostic)
  }
  assert.equal(sends, 3)
  assert.equal(h.modelCalls.length, 0)
})

test('background group send switches a fresh Gemini home page to Tasks before checking preferred models', async () => {
  const chatPref = shared.geminiPreferredModelKey(undefined, 'chat')
  const taskPref = shared.geminiPreferredModelKey(undefined, 'task')
  const h = makeRuntime({
    [chatPref]: JSON.stringify({ value: 'flash', label: '3 Flash', updatedAt: 100 }),
    [taskPref]: JSON.stringify({ value: 'hydrogen', label: '4 Hydrogen', updatedAt: 100 })
  })
  h.setConversationId(null)
  h.setActive(false)
  h.setFocused(false)
  h.setLiveMode(undefined)
  h.setInterceptorStatus({ installed: true, taskStartedAt: null, taskFinishedAt: null, pendingQuestion: false })
  const waitingReasons = []
  const sentModes = []
  const entry = { conversationId: null, embed: h.embed }
  Object.assign(h.runtime, {
    _groupId: 'group-1', activeEmbed: () => entry, getAccountId: () => DEFAULT_PLATFORM_ACCOUNT_ID,
    conversationReview: { protected: () => false },
    withFocusSending: async work => {
      const owned = !h.runtime.focusSending
      if (owned) h.runtime.focusSending = true
      try { return await work() } finally { if (owned) h.runtime.focusSending = false }
    },
    aiOutboundQueue: { enqueue: request => ({ completion: request.execute(request.signal) }) }
  })
  h.embed.contents = () => ({ isLoadingMainFrame: () => false })
  h.embed.sendScopedUserTask = async () => { sentModes.push(h.embed.liveGeminiComposerMode()); return 'ok' }

  const models = [{ value: 'flash', label: '3 Flash' }, { value: 'hydrogen', label: '4 Hydrogen' }]
  const homeChat = {
    path: '/app', ready: true, nativeDraft: false, waiting: false, generating: 'idle', reply: null,
    composerMode: 'chat',
    composerModes: [{ id: 'chat', active: true, disabled: false }, { id: 'task', active: false, disabled: false }],
    modelSettings: { model: 'hydrogen', modelLabel: '4 Hydrogen', effort: null, models, efforts: [] }
  }
  const send = turnId => h.runtime.sendGroupTurn({
    groupId: 'group-1', groupTurnId: turnId, platformId: 'gemini', accountId: DEFAULT_PLATFORM_ACCOUNT_ID,
    text: 'hello', signal: new AbortController().signal, onWaitingReason: reason => waitingReasons.push(reason)
  })

  // Fresh /app defaults to Chat and has not chosen a mode yet: switch to Tasks before model check.
  h.setSnapshot(homeChat)
  assert.equal(await send('turn-1'), 'ok')
  assert.deepEqual(h.modeCalls, [{ id: 'task', active: true, automatic: true }])
  assert.deepEqual(sentModes, ['task'])
  assert.equal(h.diagnostics.some(d => d.payload.event === 'composer-mode-request' && d.payload.composerMode === 'task'), true)
  assert.equal(h.diagnostics.some(d => d.payload.event === 'composer-mode-outcome' && d.payload.outcome === 'ok'), true)

  // A new home visit where Tasks controls are not mounted yet waits before sending.
  h.embed.geminiFocusHome = { chosen: false }
  h.setLiveMode(undefined)
  h.modeCalls.length = 0
  sentModes.length = 0
  h.setSnapshot({ ...homeChat, ready: false, composerModes: [] })
  const pendingJob = h.runtime.aiOutboundQueue.enqueue
  const attempts = []
  h.runtime.aiOutboundQueue.enqueue = request => ({
    completion: (async () => {
      const first = await request.execute(request.signal)
      attempts.push(first)
      h.setSnapshot(homeChat)
      const second = await request.execute(request.signal)
      attempts.push(second)
      return second
    })()
  })
  assert.equal(await send('turn-2'), 'ok')
  assert.deepEqual(attempts, ['busy', 'ok'])
  assert.deepEqual(h.modeCalls, [{ id: 'task', active: true, automatic: true }])
  assert.deepEqual(sentModes, ['task'])
  assert.equal(waitingReasons.includes('等待 Gemini 任务模式控件就绪…'), true)
  assert.equal(waitingReasons.at(-1), '')
  h.runtime.aiOutboundQueue.enqueue = pendingJob

  // Explicit user choice on /app (chosen=true, chat) is preserved.
  h.embed.geminiFocusHome = { chosen: true }
  h.setLiveMode('chat')
  h.modeCalls.length = 0
  sentModes.length = 0
  h.setSnapshot({ ...homeChat, modelSettings: { ...homeChat.modelSettings, model: 'flash', modelLabel: '3 Flash' } })
  assert.equal(await send('turn-3'), 'ok')
  assert.equal(h.modeCalls.length, 0)
  assert.deepEqual(sentModes, ['chat'])

  // Native draft on /app is neither overridden nor stalled.
  h.embed.geminiFocusHome = { chosen: false }
  h.setLiveMode(undefined)
  h.modeCalls.length = 0
  sentModes.length = 0
  h.setSnapshot({
    ...homeChat, nativeDraft: true, composerModes: [],
    modelSettings: { ...homeChat.modelSettings, model: 'flash', modelLabel: '3 Flash' }
  })
  assert.equal(await send('turn-4'), 'ok')
  assert.equal(h.modeCalls.length, 0)
  assert.deepEqual(sentModes, [undefined])

  // Transient 'unavailable' retries; 'unknown' does not click again.
  h.embed.geminiFocusHome = { chosen: false }
  h.setLiveMode(undefined)
  h.modeCalls.length = 0
  h.setSnapshot(homeChat)
  h.setModeResult(() => 'unavailable')
  assert.equal(await send('turn-5'), 'busy')
  assert.equal(h.embed.hasChosenGeminiFocusHome(), false)
  h.setModeResult(() => 'unknown')
  h.setSnapshot({ ...homeChat, modelSettings: { ...homeChat.modelSettings, model: 'flash', modelLabel: '3 Flash' } })
  assert.equal(await send('turn-6'), 'ok')
  assert.equal(h.embed.hasChosenGeminiFocusHome(), true)
  assert.equal(h.modeCalls.length, 2)

  // 'busy' from setFocusComposerMode retries without consuming geminiFocusHome.
  h.embed.geminiFocusHome = { chosen: false }
  h.setLiveMode(undefined)
  h.modeCalls.length = 0
  h.setSnapshot(homeChat)
  h.setModeResult(() => 'busy')
  assert.equal(await send('turn-7'), 'busy')
  assert.equal(h.embed.hasChosenGeminiFocusHome(), false)
  assert.equal(h.modeCalls.length, 1)
})

test('sendGroupTurn never blocks the shared outbound queue on unknown or stuck outcomes', async () => {
  const queueSource = readFileSync(new URL('../src/main/ai-outbound-queue.ts', import.meta.url), 'utf8')
  const queueExports = {}
  new Script(ts.transpileModule(queueSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText).runInNewContext({
    exports: queueExports,
    require(id) {
      if (id === 'node:crypto') return { randomUUID: (() => { let i = 0; return () => `id-${++i}` })() }
      if (id === '../shared/focus-chat') return { focusOwnerAccountId: owner => owner.accountId ?? owner.claudeAccountId }
      throw new Error('Unexpected require: ' + id)
    },
    setTimeout, clearTimeout, queueMicrotask, Promise, Map, Set, Math, String, AbortController
  })

  const h = makeRuntime({})
  const realQueue = new queueExports.AiOutboundQueue()
  const entry = { conversationId: 'conv-1', embed: h.embed }
  let capturedOutcome = 'unknown'
  Object.assign(h.runtime, {
    _groupId: 'group-1', activeEmbed: () => entry, getAccountId: () => DEFAULT_PLATFORM_ACCOUNT_ID,
    conversationReview: { protected: () => false }, withFocusSending: execute => execute(),
    aiOutboundQueue: realQueue,
    queueSend: request => realQueue.enqueue({
      retryable: outcome => outcome === 'busy' || outcome === 'no-composer',
      blockOnFailure: outcome => outcome === 'unknown' || outcome === 'stuck',
      aborted: outcome => outcome === 'unknown' || outcome === 'stuck' ? outcome : request.cancelled(),
      failed: () => 'unknown',
      ...request
    })
  })
  h.embed.contents = () => ({ isLoadingMainFrame: () => false })
  h.embed.sendScopedUserTask = async () => capturedOutcome
  h.setInterceptorStatus({ installed: true, taskStartedAt: null, taskFinishedAt: null, pendingQuestion: false })
  h.setActive(false)

  for (const [turnId, outcome] of [['turn-unknown', 'unknown'], ['turn-stuck', 'stuck']]) {
    capturedOutcome = outcome
    const result = await h.runtime.sendGroupTurn({
      groupId: 'group-1', groupTurnId: turnId, platformId: 'gemini', accountId: DEFAULT_PLATFORM_ACCOUNT_ID,
      text: 'handoff', signal: new AbortController().signal
    })
    assert.equal(result, outcome)
    assert.equal(realQueue.state().blocked, null, `${outcome} group send must not block the lane`)
    let rawRan = false
    const followUp = realQueue.enqueue({
      kind: 'auxiliary', owner: { sessionId: 's-1', platformId: 'gemini', conversationId: 'conv-1' },
      sourceId: `raw-${turnId}`, text: 'command result',
      execute: async () => { rawRan = true; return 'ok' },
      retryable: () => false,
      cancelled: () => 'stale',
      failed: () => 'stuck'
    })
    assert.equal(await followUp.completion, 'ok')
    assert.equal(rawRan, true)
  }
  realQueue.dispose()
})
