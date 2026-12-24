// User-run only: node --test tests/focus-model-settings.test.mjs
// Actual page methods + native dispatcher. Synthetic DOM/input only; never Electron/network.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Script, createContext } from 'node:vm'
import { test } from 'node:test'
import * as jsxRuntime from 'react/jsx-runtime'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

function moduleAt(path, dependencies = {}, globals = {}) {
  const exports = {}
  new Script(ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX }
  }).outputText).runInNewContext({ ...globals, exports, require: name => dependencies[name] ?? {} })
  return exports
}
const shared = moduleAt('../src/shared/focus-chat.ts')
const { AISTUDIO_PAGE, CHATGPT_PAGE, CLAUDE_PAGE, GEMINI_PAGE } = moduleAt('../src/shared/platforms.ts')
const { dispatchFocusModelClick } = moduleAt('../src/main/focus-model-click.ts')
const { default: Controls } = moduleAt('../src/renderer/src/components/FocusModelSettings.tsx', { 'react/jsx-runtime': jsxRuntime })
const pagePath = '../src/main/injected/send-interceptor.js'
function actual(name, context, method = false, path = pagePath) {
  const file = ts.createSourceFile(path, readFileSync(new URL(path, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
  function find(node) {
    if ((method ? ts.isMethodDeclaration(node) : ts.isVariableDeclaration(node)) && node.name?.getText(file) === name) return node
    return ts.forEachChild(node, find)
  }
  const node = find(file)
  assert.ok(node, name)
  const code = method ? '({' + node.getText(file).replace(/^(?:private|public|protected)\s+/, '') + '}).' + name : '(' + node.initializer.getText(file) + ')'
  return new Script(ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText).runInContext(context)
}
function automaticRead(context) {
  context.compaction ??= { blocked: false }
  context.modelSettingsKind ??= context.owner.platformId
  context.geminiReadModel ??= { current: null }
  context.geminiReadMode ??= { current: null }
  context.geminiMode ??= null
  context.setSettingError ??= () => {}
  Object.defineProperty(context, 'modelSettingsBlocked', { get: () => !context.ready || context.working || context.editingId || context.compaction.blocked })
  context.setTimeout ??= callback => { callback(); return 1 }
  context.clearTimeout ??= () => {}
  const path = '../src/renderer/src/components/FocusChatView.tsx'
  const file = ts.createSourceFile(path, readFileSync(new URL(path, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  function find(node) {
    if (ts.isCallExpression(node) && node.expression.getText(file) === 'useEffect' &&
      node.arguments[0]?.getText(file).includes('modelReadAttempted.current = true')) return node.arguments[0]
    return ts.forEachChild(node, find)
  }
  const callback = find(file)
  assert.ok(callback, 'automatic model-settings read effect')
  return new Script('(' + callback.getText(file) + ')').runInContext(context)
}

test('AI Studio reads and changes models and tools while restoring only the controls it opened', async () => {
  const { modelSettings: rules, runSettings, composerModeControlSelector, composerModes } = AISTUDIO_PAGE.focus
  let expanded = false, level = 'High', panelVisible = false, now = 0
  let dialogOpen = false, toolsDialogOpen = false, category = 'Featured', model = 'gemini-4-hydrogen'
  let categoryReadyAt = 0, closeReadyAt = 0, blockedCategory = null
  let offscreenCategory = 'Gemma', blockAllCategories = false
  let keepDialogOpenOnSelection = false
  const clicks = []
  const modelNames = new Map([
    ['gemini-4-hydrogen', 'Gemini 4 Hydrogen'], ['gemini-4-neon', 'Gemini 4 Neon'],
    ['gemma-fixture', 'Gemma'], ['image-fixture', 'Image']
  ])
  const trigger = {
    querySelector(selector) {
      const textContent = { [rules.modelIdSelector]: model, [rules.modelLabelSelector]: modelNames.get(model) }[selector]
      return textContent ? { textContent } : null
    }
  }
  const openSettings = {}, closeSettings = {}, closeDialog = {}
  const categories = ['Featured', 'Gemini', 'Gemma'].map(textContent => ({
    textContent, getAttribute: attr => attr === 'aria-selected' ? String(category === textContent) : null,
    click() { press(this) }
  }))
  const clickPoint = target => {
    if (!target) return { ok: false, detail: 'target-not-visible' }
    if (target === blockedCategory || (categories.includes(target) && (now < categoryReadyAt || blockAllCategories)) ||
      (target === closeDialog && now < closeReadyAt)) return { ok: false, detail: 'hit-test-missed' }
    if (categories.includes(target) && target.textContent === offscreenCategory) return { ok: false, detail: 'target-offscreen' }
    return { ok: true }
  }
  const rows = [...modelNames].map(([value, textContent]) => {
    const title = { value, textContent }
    return { id: 'model-carousel-row-models/' + value, title, querySelector: () => title }
  })
  const dialog = {
    querySelectorAll(selector) {
      if (selector === rules.closeMenuSelector) return [closeDialog]
      if (selector === rules.categorySelector) return categories
      if (selector === rules.modelOptionSelector) return category === 'Gemini' ? rows.slice(0, 2) :
        category === 'Gemma' ? [rows[2]] : [rows[3]]
      return []
    }
  }
  const thinking = {
    id: 'mat-select-0',
    getAttribute: attr => attr === 'aria-expanded' ? String(expanded) : null,
    get textContent() { return expanded ? level + ' Low Medium High Extra High' : level },
    contains: node => node === thinking
  }
  const options = ['Low', 'Medium', 'High', 'Extra High'].map(textContent => ({
    textContent, getAttribute: attr => attr === 'aria-selected' ? String(level === textContent) : null
  }))
  const menu = { matches: selector => selector === rules.effort.menuSelector, querySelectorAll: () => options, contains: node => options.includes(node) }
  const switches = composerModes.map((mode, index) => ({
    active: index === 0, textContent: '',
    getAttribute(attr) {
      return attr === 'aria-label' ? mode.labels.at(-1) : attr === 'aria-checked' ? String(this.active) : null
    }
  }))
  const popupUrlSwitch = {
    textContent: '',
    getAttribute: attr => attr === 'aria-label' ? 'URL context' : switches[1].getAttribute(attr)
  }
  const extraSwitch = { textContent: '', getAttribute: attr => attr === 'aria-label' ? 'Code execution' : 'true' }
  const toolsDialog = {
    querySelectorAll: selector => selector === composerModeControlSelector ? [switches[0], popupUrlSwitch, extraSwitch] : []
  }
  const panel = {
    querySelectorAll(selector) {
      if (selector === rules.triggerSelector) return [trigger]
      if (selector === rules.effort.triggerSelector) return model.startsWith('gemini-') ? [thinking] : []
      if (selector === runSettings.closeSelector) return [closeSettings]
      if (selector === composerModeControlSelector) return switches
      return []
    }
  }
  const document = {
    activeElement: thinking, getElementById: id => expanded && id === 'mat-select-0-panel' ? menu : null,
    querySelectorAll: selector => selector === rules.menuSelector && dialogOpen ? [dialog] :
      selector === runSettings.toolsDialogSelector && toolsDialogOpen ? [toolsDialog] :
      selector === runSettings.openSelector && !panelVisible && !dialogOpen ? [openSettings] : []
  }
  const press = target => {
    if (target === openSettings) { clicks.push('open-settings'); panelVisible = true }
    else if (target === closeSettings) { clicks.push('close-settings'); panelVisible = false }
    else if (target === trigger) {
      clicks.push('open-models'); dialogOpen = true; category = 'Featured'
      categoryReadyAt = closeReadyAt = now + 160
    }
    else if (target === closeDialog) { clicks.push('close-models'); dialogOpen = false }
    else if (categories.includes(target)) { category = target.textContent; clicks.push(category); closeReadyAt = now + 160 }
    else if (target === popupUrlSwitch) { switches[1].active = !switches[1].active; clicks.push('URL context') }
    else if (switches.includes(target)) { target.active = !target.active; clicks.push(target.getAttribute('aria-label')) }
    else if (rows.some(row => row.title === target)) {
      model = target.value; dialogOpen = keepDialogOpenOnSelection; level = 'High'; clicks.push(model)
    }
  }
  const location = { pathname: rules.newChatPath }
  const context = createContext({
    PAGE: AISTUDIO_PAGE, document, location, focusModelCache: null, focusModeChanging: null, focusEditing: null, fileSend: null,
    state: { taskPromptGeneration: 1, programmatic: false, awaitingReplySince: 0, pendingQuestion: false },
    getComposer: () => dialogOpen ? null : {}, findStopButton: () => null, collapse: value => String(value ?? '').trim().replace(/\s+/g, ' '),
    queryAll: selectors => panelVisible && !dialogOpen && selectors.includes(runSettings.panelSelector) ? [panel] : [],
    queryFirstVisible: ([selector], root) => root.querySelectorAll(selector)[0] ?? null,
    isVisibleElement: Boolean, controlDisabled: () => false, focusModelClickPoint: clickPoint, pressButton: press,
    Date: { now: () => now }, setTimeout(callback, delay) { now += delay; queueMicrotask(callback) },
    report() {
      const { click } = context.focusModeChanging
      queueMicrotask(() => {
        const point = clickPoint(click.target)
        click.dispatched = click.validate() && point.ok
        if (!point.ok) click.detailReason = point.detail
        if (!click.dispatched) return
        if (click.target === thinking) {
          clicks.push(click.dismiss ? 'dismiss' : 'open')
          expanded = !click.dismiss
        } else if (options.includes(click.target)) {
          level = click.target.textContent
          clicks.push(level)
          expanded = false
        } else press(click.target)
      })
    }
  })
  for (const name of ['focusAiStudioRunSettings', 'focusAiStudioControl', 'focusAiStudioToolsRoot', 'focusAiStudioModelMenu', 'focusAiStudioCategory',
    'focusAiStudioModelOptions', 'focusAiStudioEffortOptions', 'focusModelPickerParts', 'focusModelSettingsOf',
    'focusComposerModeMatches', 'focusComposerModeControls', 'focusComposerModesOf', 'focusAiStudioToolState']) {
    context[name] = actual(name, context)
  }
  const update = actual('updateModelSettings', context, true)
  const change = (kind, value = null) => update(kind, value, location.pathname, 'ai-studio-operation')
  const read = await change('read')
  assert.equal(read.outcome, 'ok')
  assert.deepEqual(clicks, ['open-settings', 'open', 'dismiss', 'open-models', 'Gemini', 'Gemma', 'close-models', 'close-settings'])
  assert.equal(read.settings.model, 'gemini-4-hydrogen')
  assert.deepEqual(Array.from(read.settings.models, option => option.value), ['gemini-4-hydrogen', 'gemini-4-neon', 'gemma-fixture'])
  assert.deepEqual(Array.from(read.settings.efforts, option => option.value), ['low', 'medium', 'high', 'extra-high'])
  assert.equal(shared.validFocusModelSettings(read.settings), true)
  offscreenCategory = null

  clicks.length = 0
  dialogOpen = true
  category = 'Featured'
  assert.equal((await change('read')).outcome, 'ok')
  assert.equal(dialogOpen, true)
  assert.equal(category, 'Featured')
  dialogOpen = false
  panelVisible = true
  expanded = true
  assert.equal((await change('read')).outcome, 'ok')
  assert.deepEqual(clicks, [])
  assert.equal(expanded, true)
  assert.equal((await change('effort', 'extra-high')).settings.effort, 'extra-high')
  assert.equal(expanded, false)

  assert.equal((await change('model', 'gemini-4-neon')).settings.model, 'gemini-4-neon')
  assert.equal(panelVisible, true)
  assert.equal((await change('effort', 'extra-high')).settings.effort, 'extra-high')
  assert.equal((await change('model', 'image-fixture')).outcome, 'unavailable')
  panelVisible = false
  clicks.length = 0
  const setMode = actual('setComposerMode', context, true)
  assert.equal(await setMode('url-context', true, location.pathname), 'ok')
  assert.deepEqual(clicks, ['open-settings', 'Browse the url context', 'close-settings'])
  assert.equal(context.focusAiStudioToolState().find(mode => mode.id === 'url-context')?.active, true)
  toolsDialogOpen = true
  clicks.length = 0
  assert.equal(await setMode('code-execution', false, location.pathname), 'invalid')
  assert.equal(await setMode('url-context', false, location.pathname), 'ok')
  assert.deepEqual(clicks, ['URL context'])
  assert.equal(toolsDialogOpen, true)
  assert.equal(panelVisible, false)
  const tools = context.focusAiStudioToolState()
  assert.deepEqual(Array.from(tools, mode => mode.id), ['google-search', 'url-context'])
  assert.equal(tools.find(mode => mode.id === 'url-context')?.active, false)
  toolsDialogOpen = false

  context.state.awaitingReplySince = 1
  assert.equal((await change('model', 'gemma-fixture')).outcome, 'busy')
  assert.equal(context.focusModelSettingsOf().effort, 'extra-high')
  location.pathname = '/prompts/' + '1' + 'A'.repeat(32)
  assert.equal(context.focusModelSettingsOf().effort, 'extra-high')
  context.state.awaitingReplySince = 0
  const { outcome, settings } = await change('model', 'gemma-fixture')
  assert.equal(outcome, 'ok')
  assert.equal(settings.model, 'gemma-fixture')
  assert.equal(panelVisible, false)
  assert.equal(settings.effortSupported, false)
  assert.equal(settings.effort, null)
  assert.equal(settings.efforts.length, 0)
  assert.equal(shared.validFocusModelSettings(settings), true)

  clicks.length = 0
  blockedCategory = categories.find(button => button.textContent === 'Gemini')
  const blocked = await change('model', 'gemini-4-hydrogen')
  assert.equal(blocked.outcome, 'unavailable')
  assert.equal(blocked.diagnostic?.detail, 'hit-test-missed')
  assert.equal(blocked.settings.model, 'gemma-fixture')
  assert.deepEqual(clicks, ['open-settings', 'open-models', 'close-models', 'close-settings'])
  assert.equal(dialogOpen, false)
  assert.equal(panelVisible, false)
  blockedCategory = null
  clicks.length = 0
  keepDialogOpenOnSelection = true
  const retried = await change('model', 'gemini-4-hydrogen')
  assert.equal(retried.outcome, 'ok')
  assert.equal(retried.settings.model, 'gemini-4-hydrogen')
  assert.deepEqual(clicks, ['open-settings', 'open-models', 'Gemini', 'gemini-4-hydrogen', 'close-models', 'close-settings'])
  assert.equal(dialogOpen, false)
  assert.equal(panelVisible, false)

  context.focusModelCache = null
  blockAllCategories = true
  const partial = await change('read')
  assert.equal(partial.reason, 'model-options-missing')
  assert.deepEqual(Array.from(partial.settings.efforts, option => option.value), ['low', 'medium', 'high', 'extra-high'])
  assert.equal(dialogOpen, false)
  assert.equal(panelVisible, false)
})

test('AI Studio falls back to relaxed close selectors, Escape, and multi-account paths', async () => {
  const types = moduleAt('../src/shared/types.ts')
  const { AISTUDIO_PLATFORM } = moduleAt('../src/shared/platforms.ts', { './types': types })
  const { modelSettings: rules, runSettings } = AISTUDIO_PAGE.focus
  const promptId = '1' + 'A'.repeat(32)
  assert.equal(AISTUDIO_PLATFORM.conversationIdFromPath(`/u/1/prompts/${promptId}`), promptId)
  assert.equal(new RegExp(AISTUDIO_PLATFORM.ephemeralChat.pathPattern).test('/u/1/prompts/new_chat'), true)
  assert.equal(new RegExp(AISTUDIO_PAGE.conversationPathPattern).test(`/u/1/prompts/${promptId}`), true)
  assert.equal(new RegExp(AISTUDIO_PAGE.newChatPathPattern).test('/u/1/prompts/new_chat'), true)

  let dialogOpen = false, panelVisible = false, category = 'Gemini', now = 0
  let closeMode = 'data-test', ignoreCloseClick = false, ignoreEscape = false, rejectEscape = false
  const clicks = []
  const trigger = {
    querySelector: selector => ({
      [rules.modelIdSelector]: 'gemini-4-neon',
      [rules.modelLabelSelector]: 'Gemini 4 Neon'
    }[selector] ? { textContent: selector === rules.modelIdSelector ? 'gemini-4-neon' : 'Gemini 4 Neon' } : null)
  }
  const openSettings = {}, closeSettings = {}, relaxedClose = {}
  const categories = ['Gemini', 'Gemma'].map(textContent => ({
    textContent, getAttribute: attr => attr === 'aria-selected' ? String(category === textContent) : null,
    click() { category = this.textContent; clicks.push(category) }
  }))
  const rows = [
    ['gemini-4-neon', 'Gemini 4 Neon'],
    ['gemma-4-26b-a4b-it', 'Gemma 4 26B A4B IT']
  ].map(([value, textContent]) => {
    const title = { value, textContent }
    return { id: 'model-carousel-row-models/' + value, title, querySelector: () => title }
  })
  const dialog = {
    querySelectorAll(selector) {
      if (selector === 'button[data-test-close-button]') return closeMode === 'data-test' ? [relaxedClose] : []
      if (selector === rules.categorySelector) return categories
      if (selector === rules.modelOptionSelector) return category === 'Gemini' ? [rows[0]] : [rows[1]]
      return []
    }
  }
  const panel = {
    querySelectorAll(selector) {
      if (selector === rules.triggerSelector) return [trigger]
      if (selector === runSettings.closeSelector) return [closeSettings]
      return []
    }
  }
  const document = {
    activeElement: null,
    getElementById: () => null,
    querySelectorAll: selector => selector === rules.menuSelector && dialogOpen ? [dialog] :
      selector === runSettings.openSelector && !panelVisible && !dialogOpen ? [openSettings] : []
  }
  const location = { pathname: '/u/1/prompts/new_chat' }
  const context = createContext({
    PAGE: AISTUDIO_PAGE, document, location, focusModelCache: null, focusModeChanging: null, focusEditing: null, fileSend: null,
    state: { taskPromptGeneration: 1, programmatic: false, awaitingReplySince: 0, pendingQuestion: false },
    getComposer: () => dialogOpen ? null : {}, findStopButton: () => null, collapse: value => String(value ?? '').trim().replace(/\s+/g, ' '),
    queryAll: selectors => panelVisible && !dialogOpen && selectors.includes(runSettings.panelSelector) ? [panel] : [],
    queryFirstVisible: ([selector], root) => root.querySelectorAll(selector)[0] ?? null,
    isVisibleElement: Boolean, controlDisabled: () => false,
    focusModelClickPoint: target => target ? { ok: true } : { ok: false, detail: 'target-not-visible' },
    Date: { now: () => now }, setTimeout(callback, delay) { now += delay; queueMicrotask(callback) },
    report() {
      const { click } = context.focusModeChanging
      queueMicrotask(() => {
        if (click.dismiss && rejectEscape) {
          click.dispatched = false
          click.reason = 'native-click-window-unfocused'
          return
        }
        click.dispatched = click.validate()
        if (!click.dispatched) return
        if (click.dismiss) {
          clicks.push('escape-models')
          if (!ignoreEscape) dialogOpen = false
        } else if (click.target === openSettings) { clicks.push('open-settings'); panelVisible = true }
        else if (click.target === closeSettings) { clicks.push('close-settings'); panelVisible = false }
        else if (click.target === trigger) { clicks.push('open-models'); dialogOpen = true; category = 'Gemini' }
        else if (click.target === relaxedClose) { clicks.push('close-models'); if (!ignoreCloseClick) dialogOpen = false }
        else if (categories.includes(click.target)) { category = click.target.textContent; clicks.push(category) }
      })
    }
  })
  for (const name of ['focusAiStudioRunSettings', 'focusAiStudioControl', 'focusAiStudioToolsRoot', 'focusAiStudioModelMenu', 'focusAiStudioCategory',
    'focusAiStudioModelOptions', 'focusAiStudioEffortOptions', 'focusModelPickerParts', 'focusModelSettingsOf',
    'focusComposerModeMatches', 'focusComposerModeControls', 'focusComposerModesOf', 'focusAiStudioToolState']) {
    context[name] = actual(name, context)
  }
  const update = actual('updateModelSettings', context, true)
  const read = () => update('read', null, location.pathname, 'ai-studio-fallback')

  // Case 1: relaxed close button selector succeeds without needing Escape.
  assert.equal((await read()).outcome, 'ok')
  assert.deepEqual(clicks, ['open-settings', 'open-models', 'Gemma', 'close-models', 'close-settings'])

  // Case 2: close button missing -> Escape closes the dialog.
  clicks.length = 0
  closeMode = 'none'
  assert.equal((await read()).outcome, 'ok')
  assert.deepEqual(clicks, ['open-settings', 'open-models', 'Gemma', 'escape-models', 'close-settings'])

  // Case 3: close button click fails to dismiss -> Escape closes the dialog.
  clicks.length = 0
  closeMode = 'data-test'
  ignoreCloseClick = true
  assert.equal((await read()).outcome, 'ok')
  assert.deepEqual(clicks, ['open-settings', 'open-models', 'Gemma', 'close-models', 'escape-models', 'close-settings'])

  // Case 4: Escape rejected preserves the exact failure detail instead of folding to menu-close-unconfirmed.
  rejectEscape = true
  const rejected = await read()
  assert.equal(rejected.outcome, 'unknown')
  assert.equal(rejected.reason, 'menu-close-unconfirmed')
  assert.equal(rejected.diagnostic?.detail, 'native-click-window-unfocused')
  dialogOpen = false
  panelVisible = false
  rejectEscape = false
  ignoreCloseClick = false

  // Case 5: Escape dispatched but dialog remains open reports menu-close-unconfirmed.
  closeMode = 'none'
  ignoreEscape = true
  const stuck = await read()
  assert.equal(stuck.outcome, 'unknown')
  assert.equal(stuck.reason, 'menu-close-unconfirmed')
  assert.equal(stuck.diagnostic?.detail, 'menu-close-unconfirmed')
  dialogOpen = false
  panelVisible = false
  ignoreEscape = false

  // Case 6: first send from /u/1/prompts/new_chat to /u/1/prompts/<id> retains cached models.
  assert.equal((await read()).outcome, 'ok')
  assert.equal(context.focusModelSettingsOf().models.length, 2)
  context.state.awaitingReplySince = 1
  location.pathname = `/u/1/prompts/${promptId}`
  assert.equal(context.focusModelSettingsOf().models.length, 2)
})

function geminiFixture({ emptyHydrogenId = false, taskModelMenu = false } = {}) {
  const rules = GEMINI_PAGE.focus.modelSettings
  let open = false, effortOpen = false, active = '56fdd199312815e2', activeEffort = 'high', now = 0, nextHit, reject = false, requireClick = false
  let composerMode = 'chat', nativeTask = false
  const clicks = [], draft = { value: '保持草稿', closest: selector => selector === rules.composerScopeSelector ? scope : null }
  const element = (attributes, label, left, localName = 'button') => ({
    isConnected: true, localName, label, getAttribute: name => attributes[name] ?? null,
    contains(node) { return node === this }, closest: () => null, querySelector: () => null, querySelectorAll: () => [],
    getBoundingClientRect: () => ({ left, right: left + 20, top: 10, bottom: 30, width: 20, height: 20 })
  })
  const option = (value, label, model, shortName, left, disabled = false, testId = value) => {
    const row = element({ role: 'menuitemradio', 'data-test-id': `bard-mode-option-${testId}`, 'aria-disabled': String(disabled) }, label, left, 'gem-menu-item')
    const getAttribute = row.getAttribute
    row.getAttribute = name => name === 'aria-checked' ? String(active === value) : getAttribute(name)
    row.querySelector = selector => selector === 'gem-menu-item-content .sublabel' ? { textContent: model } : null
    return { ...row, value, shortName }
  }
  const flash = option('8c46e95b1a07cecc', '快速解答', '3.5 Flash-Lite', 'Flash Lite', 40)
  const hydrogen = option('56fdd199312815e2', '日常帮助', '4 Hydrogen', 'Hydrogen', 70, false, emptyHydrogenId ? '' : undefined)
  const pro = option('e6fa609c3fa255c0', '深度研究', '3.1 Pro', 'Pro', 100)
  const argon = option('argon', '代码与分析', '4 Argon', 'Argon', 130)
  const locked = taskModelMenu
    ? option('upsell_MODE_CATEGORY_PRO', '升级', '4 Argon', 'Argon', 160)
    : option('upsell_MODE_CATEGORY_ULTRA', '高难任务', '4 Carbon', 'Carbon', 160)
  locked.querySelectorAll = selector => selector === 'mat-icon' ? [element({ fonticon: 'lock' }, '', 0)] : []
  const disabled = option('unavailable', '不可用', '3.0 Pro', 'Pro', 190, true)
  const options = taskModelMenu ? [hydrogen, locked] : [flash, hydrogen, pro, argon, locked, disabled]
  const trigger = element({}, '', 10)
  const otherTrigger = element({}, '其他入口', 260)
  trigger.getAttribute = name => ({ 'aria-expanded': String(open), 'aria-controls': open ? 'angular-menu' : null })[name] ?? null
  trigger.querySelector = selector => {
    if (selector === '[data-test-id="logo-pill-label-container"] .picker-primary-text') return { textContent: options.find(option => option.value === active).shortName }
    if (selector === '[data-test-id="logo-pill-label-container"] .picker-secondary-text') return { textContent: levels.find(option => option.value === activeEffort).label }
    return null
  }
  const scope = { contains: node => node === trigger }
  const menu = element({ role: 'menu', 'data-test-id': 'gem-mode-menu' }, '', 230, 'gem-menu')
  const thinking = element({}, '思考等级', 280, 'gem-menu-item')
  thinking.getAttribute = name => ({ role: 'menuitem', 'aria-haspopup': 'true', 'aria-expanded': String(effortOpen), 'aria-controls': 'effort-menu' })[name] ?? null
  thinking.querySelector = selector => selector === 'gem-menu-item-content .label' ? { textContent: thinking.label } : null
  const effortMenu = element({ role: 'menu' }, '', 310, 'gem-menu')
  const levels = [['low', '低'], ['medium', '中'], ['high', '高']].map(([value, label], index) => {
    const row = element({ role: 'menuitemradio' }, label, 350 + index * 30, 'gem-menu-item')
    row.getAttribute = name => ({ role: 'menuitemradio', 'aria-checked': String(activeEffort === value) })[name] ?? null
    row.querySelector = selector => selector === 'gem-menu-item-content .label' ? { textContent: label } : null
    return { ...row, value }
  })
  const findRows = (rows, selector) => rows.filter(row => selector.split(',').some(rule => {
    const part = rule.trim()
    return part.split('[')[0] === row.localName && [...part.matchAll(/\[([\w-]+)(?:(\^?=)"([^"]+)")?\]/g)].every(([, name, operator, value]) => {
      const attr = row.getAttribute(name)
      return operator === '=' ? attr === value : operator === '^=' ? attr?.startsWith(value) : attr !== null
    })
  }))
  menu.querySelectorAll = selector => findRows([...options, thinking, ...levels], selector)
  effortMenu.querySelectorAll = selector => findRows(levels, selector)
  menu.querySelector = selector => menu.querySelectorAll(selector)[0] ?? null
  menu.contains = node => node === menu || node === thinking || options.includes(node) || effortMenu.contains(node)
  effortMenu.contains = node => node === effortMenu || levels.includes(node)
  const visible = node => !!node && (node === trigger || node === otherTrigger || open && (!effortMenu.contains(node) || effortOpen))
  const document = {
    activeElement: trigger, getElementById: id => open ? ({ 'angular-menu': menu, 'effort-menu': effortMenu })[id] ?? null : null,
    elementFromPoint(x) {
      nextHit = [trigger, ...options, thinking, ...levels].find(node => visible(node) && x >= node.getBoundingClientRect().left && x <= node.getBoundingClientRect().right)
      return nextHit
    },
    createTreeWalker(node) {
      const texts = [{ nodeValue: 'check', parentElement: { closest: () => ({}) } }, { nodeValue: node.label }, { nodeValue: '模型说明' }]
      return { nextNode: () => texts.shift() }
    }
  }
  const context = createContext({ PAGE: GEMINI_PAGE, document, NodeFilter: { SHOW_TEXT: 4 }, location: { pathname: '/app' },
    Date: { now: () => now }, setTimeout(callback, delay) { now += delay; queueMicrotask(callback) },
    focusModelCache: null, focusModeChanging: null, focusEditing: null, fileSend: null,
    state: { taskPromptGeneration: 1, programmatic: false, awaitingReplySince: 0, pendingQuestion: false },
    getComposer: () => draft, findStopButton: () => null,
    focusComposerModesOf: () => nativeTask ? [] : [{ data: { id: composerMode, active: true } }],
    focusGeminiConversationTask: () => nativeTask,
    queryAll: selectors => selectors.includes(rules.triggerSelector) ? [otherTrigger, trigger] : [],
    collapse: value => String(value || '').replace(/\s+/g, ' ').trim(), controlDisabled: node => node.getAttribute('aria-disabled') === 'true',
    isVisibleElement: visible,
    innerWidth: 1000, innerHeight: 800, getComputedStyle: () => ({ direction: 'ltr' }), report(payload) {
      queueMicrotask(() => { void dispatchFocusModelClick(contents, payload.focusModelToken, payload.count, () => true, () => true) })
    } })
  for (const name of ['focusModelPickerParts', 'focusGeminiModelLabel', 'focusGeminiModelName', 'focusGeminiModelOption', 'focusGeminiModelOptions',
    'focusGeminiEffortParts', 'focusGeminiEffortValue', 'focusGeminiEffortOptions', 'focusModelSettingsOf',
    'focusGeminiComposerMode']) context[name] = actual(name, context)
  const api = {}
  context.focusModelClickPoint = actual('focusModelClickPoint', context)
  for (const name of ['prepareFocusModelClick', 'finishFocusModelClick', 'updateModelSettings']) api[name] = actual(name, context, true)
  context.window = { __cmdTerminalInterceptor: api }
  const contents = { getZoomFactor: () => 1, executeJavaScript: source => Promise.resolve(new Script(source).runInContext(context)),
    sendInputEvent(event) {
      if (event.type === 'keyDown' && event.keyCode === 'Escape') {
        if (effortOpen) {
          clicks.push('dismiss-effort')
          effortOpen = false
          document.activeElement = thinking
        } else {
          clicks.push('dismiss')
          open = false
          document.activeElement = trigger
        }
      }
      if (event.type === 'mouseMove' && nextHit === thinking && !requireClick) {
        clicks.push('hover-effort')
        effortOpen = true
        document.activeElement = thinking
      }
      if (event.type !== 'mouseUp') return
      if (nextHit === trigger) {
        assert.equal(open, false, 'the backdrop covers the trigger while the menu is open')
        clicks.push('open')
        open = true
        document.activeElement = options[0]
      } else if (nextHit === thinking) {
        clicks.push('open-effort')
        effortOpen = true
        document.activeElement = levels[0]
      } else if (options.includes(nextHit) || levels.includes(nextHit)) {
        const value = nextHit.value
        clicks.push(value)
        if (!reject && options.includes(nextHit)) active = value
        if (!reject && levels.includes(nextHit)) activeEffort = value
        open = false
        effortOpen = false
        document.activeElement = trigger
      }
    } }
  return { context, clicks, draft, read: context.focusModelSettingsOf, declineChange() { reject = true }, clickOnly() { requireClick = true },
    setComposerMode(mode) { composerMode = mode }, showNativeTask() { nativeTask = true },
    change: (kind, value = null, allowToolWait = false) =>
      api.updateModelSettings(kind, value, context.location.pathname, 'gemini-operation', allowToolWait) }
}

test('Gemini reads model names from custom radio rows and confirms a choice from the abbreviated button label', async () => {
  const f = geminiFixture()
  const read = await f.change('read')
  assert.equal(read.outcome, 'ok')
  assert.equal(read.settings.model, '56fdd199312815e2')
  assert.deepEqual(Array.from(read.settings.models, item => [item.value, item.label]), [
    ['8c46e95b1a07cecc', '3.5 Flash-Lite'], ['56fdd199312815e2', '4 Hydrogen'], ['e6fa609c3fa255c0', '3.1 Pro'], ['argon', '4 Argon']
  ])
  assert.equal(read.settings.effort, 'high')
  assert.deepEqual(Array.from(read.settings.efforts, item => [item.value, item.label]), [['low', '低'], ['medium', '中'], ['high', '高']])
  assert.deepEqual(f.clicks, ['open', 'dismiss'])
  assert.equal(shared.validFocusModelSettings(read.settings), true)

  const switched = await f.change('model', 'argon')
  assert.equal(switched.outcome, 'ok')
  assert.equal(f.read().model, 'argon')
  assert.equal(f.read().efforts.length, 0, 'another model must refresh its own available levels')
  assert.equal(f.draft.value, '保持草稿')
  assert.deepEqual(f.clicks, ['open', 'dismiss', 'open', 'argon'])

  assert.equal((await f.change('model', '8c46e95b1a07cecc')).outcome, 'ok')
  assert.equal(f.read().model, '8c46e95b1a07cecc', 'a hyphenated model name still matches the short button label')
})

test('Gemini rejects locked options and active tasks, and an unapplied native click remains unconfirmed', async () => {
  const f = geminiFixture()
  f.context.state.awaitingReplySince = 1
  assert.equal((await f.change('model', 'argon')).outcome, 'busy')
  assert.deepEqual(f.clicks, [])
  f.context.state.awaitingReplySince = 0

  const toolWait = geminiFixture()
  toolWait.context.state.awaitingReplySince = 1
  toolWait.context.state.replyActionDetected = true
  assert.equal((await toolWait.change('model', 'argon', false)).outcome, 'busy')
  assert.deepEqual(toolWait.clicks, [])
  toolWait.context.state.replyActionDetected = false
  assert.equal((await toolWait.change('model', 'argon', true)).outcome, 'busy')
  assert.deepEqual(toolWait.clicks, [])
  toolWait.context.state.replyActionDetected = true
  assert.equal((await toolWait.change('model', 'argon', true)).outcome, 'ok')
  assert.equal(toolWait.read().model, 'argon')
  assert.equal((await f.change('model', 'upsell_MODE_CATEGORY_ULTRA')).reason, 'option-unavailable')
  assert.deepEqual(f.clicks, ['open', 'dismiss'])
  f.declineChange()
  const unchanged = await f.change('model', 'argon')
  assert.equal(unchanged.reason, 'selection-unconfirmed')
  assert.equal(unchanged.settings.model, '56fdd199312815e2')
})

test('Gemini selects strength from the linked menu and confirms it after the submenu closes', async () => {
  for (const requireClick of [false, true]) {
    const f = geminiFixture()
    if (requireClick) f.clickOnly()
    const changed = await f.change('effort', 'medium')
    assert.equal(changed.outcome, 'ok')
    assert.equal(changed.settings.effort, 'medium')
    assert.equal(changed.settings.model, '56fdd199312815e2')
    assert.equal(f.draft.value, '保持草稿')
    assert.deepEqual(f.clicks, ['open', requireClick ? 'open-effort' : 'hover-effort', 'medium'])
    assert.equal(f.read().effort, 'medium')
  }
})

test('Gemini task mode reads and changes models without reading or changing thinking strength', async () => {
  const f = geminiFixture()
  assert.equal((await f.change('read')).settings.effort, 'high')
  f.clicks.length = 0
  f.setComposerMode('task')
  const effort = await f.change('effort', 'medium')
  assert.equal(effort.outcome, 'unavailable')
  assert.deepEqual(f.clicks, [])

  const read = await f.change('read')
  assert.equal(read.outcome, 'ok')
  assert.equal(read.settings.effortSupported, false)
  assert.equal(read.settings.effort, null)
  assert.equal(read.settings.efforts.length, 0)
  assert.equal(shared.validFocusModelSettings(read.settings), true)
  assert.deepEqual(f.clicks, ['open', 'dismiss'])
  assert.equal((await f.change('model', 'argon')).outcome, 'ok')
  assert.equal(f.read().model, 'argon')

  f.context.location.pathname = '/app/0123456789abcdef'
  f.context.state.awaitingReplySince = 1
  assert.equal(f.read().effortSupported, false, 'the setting survives navigation caused by the first send')
  f.context.location.pathname = '/app'
  f.context.state.awaitingReplySince = 0
  f.setComposerMode('chat')
  assert.equal((await f.change('read')).settings.effortSupported, undefined)
  assert.equal(f.read().effort, 'high')
})

test('Gemini task mode reads the checked Hydrogen option with an empty model ID and excludes the locked upgrade', async () => {
  const f = geminiFixture({ emptyHydrogenId: true, taskModelMenu: true })
  f.setComposerMode('task')

  const read = await f.change('read')
  assert.equal(read.outcome, 'ok')
  assert.equal(read.settings.model, 'label:4 hydrogen')
  assert.deepEqual(Array.from(read.settings.models, item => [item.value, item.label]), [['label:4 hydrogen', '4 Hydrogen']])
  assert.equal(read.settings.effortSupported, false)
  assert.equal(shared.validFocusModelSettings(read.settings), true)
  assert.deepEqual(f.clicks, ['open', 'dismiss'])
  assert.equal(f.read().model, 'label:4 hydrogen', 'the closed picker still displays the confirmed model')
})

test('Gemini can switch back to a model with an empty ID using its unique menu label', async () => {
  const f = geminiFixture({ emptyHydrogenId: true })
  f.setComposerMode('task')
  assert.equal((await f.change('model', 'argon')).outcome, 'ok')

  const value = 'label:4 hydrogen'
  assert.equal(shared.validFocusModelSettingsRequest({ kind: 'model', value }), true)
  const switched = await f.change('model', value)
  assert.equal(switched.outcome, 'ok')
  assert.equal(switched.settings.model, value)
  assert.equal(f.read().model, value)
})

test('an existing Gemini task without home mode switches only reads the model picker', async () => {
  const f = geminiFixture()
  f.context.location.pathname = '/app/0123456789abcdef'
  f.showNativeTask()
  const read = await f.change('read')
  assert.equal(read.outcome, 'ok')
  assert.equal(read.settings.effortSupported, false)
  assert.equal(read.settings.efforts.length, 0)
  assert.deepEqual(f.clicks, ['open', 'dismiss'])
})

test('Gemini rejects an unavailable level and does not retry a selection the page did not apply', async () => {
  const f = geminiFixture()
  f.context.state.awaitingReplySince = 1
  assert.equal((await f.change('effort', 'medium')).outcome, 'busy')
  assert.deepEqual(f.clicks, [])
  f.context.state.awaitingReplySince = 0
  assert.equal((await f.change('effort', 'extreme')).reason, 'option-unavailable')
  assert.deepEqual(f.clicks, ['open', 'dismiss'])
  f.declineChange()
  const unchanged = await f.change('effort', 'medium')
  assert.equal(unchanged.reason, 'selection-unconfirmed')
  assert.equal(unchanged.settings.effort, 'high')
  assert.deepEqual(f.clicks, ['open', 'dismiss', 'open', 'hover-effort', 'medium'])
})
function fixture({ triggerLabel = '选择 ChatGPT 模型' } = {}) {
  let open = false, view = 'effort', model = 'GPT-6', effort = 'high', now = 0, step = 0
  let focused = true, owner = true, blocked = false, duplicates = false, range = '2', afterInput = null, hit = null
  let triggerVisible = true, effortPresent = true
  const composer = { draft: 'keep this draft exactly' }, inputs = [], reports = []
  const rules = CHATGPT_PAGE.focus.modelSettings
  const node = (text, attributes, box, visible = () => true) => ({
    textContent: text, id: attributes.id || '', isConnected: true, visible,
    getAttribute(key) { return attributes[key] ?? null },
    contains(other) { return this === other },
    closest(selector) { return selector.includes('aria-hidden') && !this.visible() ? {} : null },
    getBoundingClientRect() { return { left: box[0], top: box[1], width: box[2], height: box[3], right: box[0] + box[2], bottom: box[1] + box[3] } }
  })
  let trigger = node('High', { id: 'native-trigger' }, [10, 10, 160, 32], () => triggerVisible)
  trigger.getAttribute = key => ({ 'aria-label': triggerLabel, 'aria-haspopup': 'menu',
    'aria-expanded': String(open), 'aria-controls': open ? 'native-menu' : null,
    [rules.effortAttribute]: effortPresent ? effort : null })[key] ?? null
  const models = ['GPT-6', 'GPT-5.6 Sol'].map((text, i) => {
    const item = node(text, {}, [10, 80 + i * 35, 240, 30], () => open && view === 'model')
    item.getAttribute = key => key === 'aria-checked' ? String(model === text) : null
    return item
  })
  const toggle = node('High', {}, [10, 75, 240, 30], () => open && view === 'effort')
  const slider = node('', {}, [10, 135, 220, 32], () => open && view === 'effort')
  const root = node('', {}, [20, 140, 200, 20], () => open && view === 'effort')
  const rangeInput = node('', {}, [0, 0, 0, 0])
  rangeInput.getAttribute = key => ({ 'aria-valuemin': '0', 'aria-valuemax': range })[key] ?? null
  slider.querySelector = selector => selector === '[role="slider"]' ? rangeInput : selector === rules.sliderRootSelector ? root : null
  const menu = node('', { role: 'menu', 'aria-labelledby': trigger.id }, [10, 60, 250, 140], () => open)
  menu.querySelectorAll = selector => selector === rules.modelSelector ? duplicates ? [...models, models[0]] : models :
    selector === rules.viewToggleSelector ? [toggle] : []
  menu.querySelector = selector => selector === rules.sliderSelector ? slider : null
  const context = createContext({ PAGE: CHATGPT_PAGE, location: { pathname: '/' }, Date: { now: () => now },
    focusModeChanging: null, focusModelCache: null, focusEditing: null, fileSend: null,
    pendingFallbackMarkdown: null, pendingFallbackMarkdownTimer: null, thinkingExpandTimer: null,
    expandedTurnKeyAliases: new Map(), focusDisclosureProgressOf() {},
    state: { taskPromptGeneration: 1, programmatic: false, awaitingReplySince: 0, pendingQuestion: false },
    setReplyWaiting: since => { context.state.awaitingReplySince = since },
    getComposer: () => composer, findStopButton: () => null,
    // Match the measured button's attributes, including the absence of legacy markers.
    queryAll: selectors => selectors.some(selector => selector.replace(/\[[^\]]+\]/g, '') === 'button' &&
      [...selector.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)].every(([, name, value]) =>
        value === undefined ? trigger.getAttribute(name) !== null : trigger.getAttribute(name) === value)) ? [trigger] : [],
    isVisibleElement: element => element?.isConnected && element.visible(), controlDisabled: () => blocked,
    collapse: value => String(value || '').replace(/\s+/g, ' ').trim(),
    innerWidth: 1000, innerHeight: 800, getComputedStyle: () => ({ direction: 'ltr' }),
    document: { getElementById: id => id === 'native-menu' && open ? menu : null,
      elementFromPoint(x, y) { hit = [trigger, ...models, toggle, root].find(item => {
        const b = item.getBoundingClientRect()
        return item.visible() && x >= b.left && x < b.right && y >= b.top && y < b.bottom
      }); return hit } },
    setTimeout(callback, delay) { now += delay; queueMicrotask(callback) },
    report(payload) {
      reports.push(payload)
      if (payload.count !== step + 1) return
      step = payload.count
      queueMicrotask(() => { void dispatchFocusModelClick(contents, payload.focusModelToken, payload.count, () => owner, () => focused) })
    }
  })
  for (const name of ['focusAsciiModelValue', 'focusChatgptModelLabel', 'focusChatgptModelOptions', 'focusChatgptSubmenuParts',
    'focusChatgptSelectionLabelModel', 'focusChatgptEffortLabel', 'focusChatgptSliderRange',
    'focusModelPickerParts', 'focusModelSettingsOf', 'clearFallbackMarkdown']) context[name] = actual(name, context)
  const api = {}
  context.focusModelClickPoint = actual('focusModelClickPoint', context)
  for (const name of ['prepareFocusModelClick', 'finishFocusModelClick', 'updateModelSettings']) api[name] = actual(name, context, true)
  context.window = { __cmdTerminalInterceptor: api }
  const contents = { getZoomFactor: () => 1.5, executeJavaScript: source => Promise.resolve(new Script(source).runInContext(context)),
    sendInputEvent(event) {
      inputs.push(event)
      if (event.type !== 'mouseUp') return
      if (hit === trigger) { open = !open; if (open) view = 'effort' }
      else if (hit === toggle) view = 'model'
      else if (models.includes(hit)) { model = hit.textContent; view = 'effort'; effort = 'medium' }
      else if (hit === root) effort = ['none', 'medium', 'high'][Math.round((event.x / 1.5 - 20) / 100)]
      afterInput?.(hit)
    } }
  return { context, contents, inputs, reports, composer, get trigger() { return trigger }, models, read: context.focusModelSettingsOf,
    resetHistory: actual('armBaseline', context),
    change: async (kind, value = null) => { step = 0; return await api.updateModelSettings(kind, value, context.location.pathname, 'test-operation') },
    originalOpen() { open = true }, isOpen: () => open,
    replaceTrigger() { const previous = trigger; trigger = { ...previous, isConnected: true }; previous.isConnected = false },
    showTrigger(value) { triggerVisible = value }, showEffortAttribute(value) { effortPresent = value },
    failFocus() { focused = false }, changeOwner() { owner = false }, duplicateModels() { duplicates = true },
    differentRange() { range = '5' }, afterInput(callback) { afterInput = callback } }
}

test('the measured trigger without the legacy marker reads settings and closes its own popup without selecting anything', async () => {
  const f = fixture()
  assert.equal(f.trigger.getAttribute('data-codex-intelligence-trigger'), null)
  assert.equal(f.context.queryAll(['button[data-codex-intelligence-trigger][aria-label="选择 ChatGPT 模型"]']).length, 0)
  assert.equal(f.read().model, null)
  const result = await f.change('read')
  assert.equal(result.outcome, 'ok')
  assert.equal(result.settings.model, 'GPT-6')
  assert.equal(result.settings.effort, 'high')
  assert.deepEqual(Array.from(result.settings.models, item => item.value), ['GPT-6', 'GPT-5.6 Sol'])
  assert.deepEqual(Array.from(result.settings.efforts, item => item.value), ['none', 'medium', 'high'])
  assert.equal(f.inputs.filter(event => event.type === 'mouseUp').length, 2)
  assert.equal(f.isOpen(), false)
  assert.equal(f.composer.draft, 'keep this draft exactly')
  assert.equal(shared.validFocusModelSettings(result.settings), true)
})

test('an English page with a localized trigger label still reads the model and effort', async () => {
  // 2026-11-23: the account language was English and the Chinese aria-label never matched,
  // leaving the focus view on 正在等待模型控件… with modelSettingsReady false.
  for (const triggerLabel of ['Choose ChatGPT model', 'Model selector', null]) {
    const f = fixture({ triggerLabel })
    assert.equal(f.context.queryAll([CHATGPT_PAGE.focus.modelSettings.triggerSelector]).length, 1, String(triggerLabel))
    const result = await f.change('read')
    assert.equal(result.outcome, 'ok', String(triggerLabel))
    assert.equal(result.settings.model, 'GPT-6')
    assert.equal(result.settings.effort, 'high')
    assert.equal(f.isOpen(), false)
    assert.equal(f.composer.draft, 'keep this draft exactly')
  }
})

test('the ChatGPT trigger and file-draft ignore rules do not depend on the UI language', () => {
  for (const selector of [CHATGPT_PAGE.focus.modelSettings.triggerSelector, CHATGPT_PAGE.fileDraftIgnoreSelector]) {
    assert.ok(selector.split(',').some(part => !part.includes('aria-label')), selector)
  }
  assert.ok([].concat(CHATGPT_PAGE.focus.edit.cancelLabel).includes('Cancel'))
  assert.ok(CHATGPT_PAGE.focus.edit.buttonSelectors.some(selector => selector.includes('"Edit message"')))
})

test('confirmed settings survive trigger replacement and temporary removal without opening the menu', async () => {
  const f = fixture(), result = await f.change('read')
  const expected = JSON.stringify(result.settings), inputs = f.inputs.length
  f.replaceTrigger()
  assert.equal(JSON.stringify(f.read()), expected)
  f.showTrigger(false)
  assert.equal(JSON.stringify(f.read()), expected)
  f.showTrigger(true)
  f.showEffortAttribute(false)
  assert.equal(JSON.stringify(f.read()), expected)
  f.showEffortAttribute(true)
  assert.equal(JSON.stringify(f.read()), expected)
  assert.equal(f.inputs.length, inputs)
  assert.equal(f.isOpen(), false)
  assert.equal(f.composer.draft, 'keep this draft exactly')
})

test('the first text or attachment send retains settings when home becomes its new conversation', async () => {
  for (const sending of ['waiting', 'programmatic', 'attachment']) {
    const f = fixture(), result = await f.change('read')
    const expected = JSON.stringify(result.settings), inputs = f.inputs.length
    if (sending === 'waiting') f.context.state.awaitingReplySince = 1
    if (sending === 'programmatic') f.context.state.programmatic = true
    if (sending === 'attachment') f.context.fileSend = { submitted: true }
    f.context.location.pathname = '/c/6ade12d0-6344-83e8-a38d-4666cda5b371'
    f.replaceTrigger()
    f.showTrigger(false)
    assert.equal(JSON.stringify(f.read()), expected, sending)
    f.context.state.awaitingReplySince = 0
    f.context.state.programmatic = false
    f.context.fileSend = null
    f.showTrigger(true)
    assert.equal(JSON.stringify(f.read()), expected, sending + ' after generation')
    assert.equal(f.inputs.length, inputs)
    assert.equal(f.isOpen(), false)
  }
})

test('settings survive interim conversation ids and task completion without requiring another native click', async () => {
  for (const sending of ['waiting', 'programmatic', 'attachment']) {
    const f = fixture(), result = await f.change('read')
    const expected = JSON.stringify(result.settings), inputs = f.inputs.length
    if (sending === 'waiting') f.context.state.awaitingReplySince = 1
    if (sending === 'programmatic') f.context.state.programmatic = true
    if (sending === 'attachment') f.context.fileSend = { submitted: true }
    f.failFocus()
    f.showTrigger(false)
    for (const path of ['/c/interim-id', '/c/final-id']) {
      f.context.location.pathname = path
      assert.equal(JSON.stringify(f.read()), expected, sending + ' at ' + path)
    }
    f.context.state.awaitingReplySince = 0
    f.context.state.programmatic = false
    f.context.fileSend = null
    f.context.state.taskPromptGeneration++
    f.replaceTrigger()
    f.showTrigger(true)
    assert.equal(JSON.stringify(f.read()), expected, sending + ' after task completion')
    assert.equal(f.inputs.length, inputs)
    const refresh = await f.change('read')
    assert.equal(refresh.reason, 'native-click-window-unfocused')
    assert.equal(JSON.stringify(refresh.settings), expected, 'a failed explicit refresh retains confirmed settings')
  }
})

test('home-send inheritance ends at idle, a new task generation, or explicit history navigation', async () => {
  for (const boundary of ['idle', 'generation', 'history']) {
    const f = fixture()
    await f.change('read')
    f.context.state.awaitingReplySince = 1
    f.context.location.pathname = '/c/created'
    assert.equal(f.read().model, 'GPT-6')
    if (boundary === 'idle') {
      f.context.state.awaitingReplySince = 0
      assert.equal(f.read().model, 'GPT-6')
    }
    if (boundary === 'generation') f.context.state.taskPromptGeneration++
    if (boundary === 'history') f.resetHistory()
    f.context.state.awaitingReplySince = 1
    f.context.location.pathname = '/c/unrelated'
    const switched = f.read()
    assert.equal(switched.model, null, boundary)
    assert.equal(switched.effort, null, boundary)
    assert.equal(switched.models.length, 0, boundary)
    assert.equal(switched.efforts.length, 0, boundary)
  }
})

test('arming the same conversation history preserves its confirmed settings', async () => {
  const f = fixture(), result = await f.change('read')
  f.resetHistory()
  assert.equal(JSON.stringify(f.read()), JSON.stringify(result.settings))
})

test('a remounted focus view keeps confirmed settings when its task becomes idle', async () => {
  const f = fixture(), initial = await f.change('read'), reads = []
  f.context.state.awaitingReplySince = 1
  for (const path of ['/c/interim-id', '/c/final-id']) {
    f.context.location.pathname = path
    f.read()
  }
  const context = createContext({ owner: { platformId: 'chatgpt' }, visible: true, ready: true, working: true,
    editingId: null, sendLock: { current: false }, modelReadAttempted: { current: false },
    modelReadAttempts: { current: 0 }, settingPending: null,
    state: { modelSettings: f.read(), modelSettingsReady: true }, updateModelSettings: kind => { reads.push(kind) } })
  const effect = automaticRead(context)
  effect()
  assert.equal(context.modelReadAttempted.current, false, 'wait while the task is working')
  f.context.state.awaitingReplySince = 0
  f.context.state.taskPromptGeneration++
  context.state.modelSettings = f.read()
  context.working = false
  effect()
  assert.equal(context.modelReadAttempted.current, true)
  assert.deepEqual(reads, [], 'task completion must not reopen the native menu')
  assert.equal(JSON.stringify(context.state.modelSettings), JSON.stringify(initial.settings))
  context.modelReadAttempted = { current: false }
  context.state.modelSettings = { model: null, effort: null, models: [], efforts: [] }
  effect()
  effect()
  assert.deepEqual(reads, ['read'], 'a different conversation without settings still reads once')
})

test('initialization waits for a late model trigger instead of spending its only read on a ready composer', () => {
  const reads = []
  const context = createContext({ owner: { platformId: 'chatgpt' }, visible: true, ready: true, working: false,
    editingId: null, sendLock: { current: false }, modelReadAttempted: { current: false }, modelReadAttempts: { current: 0 },
    settingPending: null, state: { modelSettingsReady: false, modelSettings: { model: null, effort: null, models: [], efforts: [] } },
    updateModelSettings: kind => reads.push(kind) })
  const effect = automaticRead(context)
  for (let snapshot = 0; snapshot < 8; snapshot++) effect()
  assert.deepEqual(reads, [])
  assert.equal(context.modelReadAttempted.current, false)
  assert.equal(context.modelReadAttempts.current, 0)
  assert.equal(context.sendLock.current, false, 'waiting for hydration must leave the local draft usable')
  context.state.modelSettingsReady = true
  effect(); effect()
  assert.deepEqual(reads, ['read'])
  assert.equal(context.modelReadAttempts.current, 1)
})

test('new chat resets initialization even when reloading home keeps the same null conversation owner', () => {
  let navigations = 0
  const context = createContext({ modelReadAttempted: { current: true }, modelReadAttempts: { current: 3 }, geminiReadModel: { current: 'argon' }, setSettingError() {},
    props: { onNewChat() {
      assert.equal(context.modelReadAttempted.current, false)
      assert.equal(context.modelReadAttempts.current, 0)
      assert.equal(context.geminiReadModel.current, null)
      navigations++
    } } })
  const start = actual('startNewChat', context, false, '../src/renderer/src/components/FocusChatView.tsx')
  start()
  assert.equal(navigations, 1)
})

test('Gemini reads each changed model once when its levels need refreshing', () => {
  const reads = []
  const context = createContext({ owner: { platformId: 'gemini' }, visible: true, ready: true, working: false,
    editingId: null, sendLock: { current: false }, modelReadAttempted: { current: false }, modelReadAttempts: { current: 0 },
    settingPending: null, state: { modelSettingsReady: true, modelSettings: { model: 'argon', efforts: [{ value: 'high', label: '高' }] } },
    updateModelSettings: kind => reads.push(kind) })
  const effect = automaticRead(context)
  effect()
  assert.deepEqual(reads, [])
  context.state.modelSettings = { model: 'hydrogen', efforts: [] }
  effect(); effect()
  assert.deepEqual(reads, ['read'])
})

test('Gemini task mode skips a read for missing thinking strength once the model is known', () => {
  const reads = [], errors = []
  const context = createContext({ owner: { platformId: 'gemini' }, visible: true, ready: true, working: false,
    editingId: null, sendLock: { current: false }, modelReadAttempted: { current: false }, modelReadAttempts: { current: 0 },
    geminiMode: 'task', settingPending: null, state: { modelSettingsReady: true, modelSettings: { model: 'neon', efforts: [] } },
    setSettingError: value => errors.push(value), updateModelSettings: kind => reads.push(kind) })
  const effect = automaticRead(context)
  effect()
  assert.deepEqual(reads, [])
  assert.deepEqual(errors, [''])
  context.geminiMode = 'chat'
  effect(); effect()
  assert.deepEqual(reads, ['read'])
})

function rendererInitialization(results, { platformId = 'chatgpt' } = {}) {
  const owner = { sessionId: 'workspace', platformId, conversationId: null }
  const empty = { model: null, effort: null, models: [], efforts: [] }
  let pending, requests = 0
  const errors = [], context = createContext({ owner, ownerKey: 'workspace:home', visible: true, ready: true, working: false,
    editingId: null, sendLock: { current: false }, settingBusy: { current: false }, readEpoch: { current: 0 }, alive: { current: true },
    lastSnapshot: { current: '' }, modelReadAttempted: { current: false }, modelReadAttempts: { current: 0 }, settingPending: null,
    state: { ...owner, ready: true, modelSettingsReady: true, modelSettings: empty },
    useCallback: callback => callback, focusOwnerKey: () => 'workspace:home',
    setSettingPending(value) { context.settingPending = value }, setSettingError(value) { errors.push(value) }, setError() {},
    applySnapshot(value) { context.state = value }, setState(value) { context.state = value }, window: { api: {
      async updateFocusModelSettings() { requests++; return results.shift() },
      async getFocusChat() { return context.state }
    } } })
  const effect = automaticRead(context)
  const update = actual('updateModelSettings', context, false, '../src/renderer/src/components/FocusChatView.tsx')
  context.updateModelSettings = (...args) => { pending = update(...args); return pending }
  return { context, errors, effect, wait: () => pending, requests: () => requests }
}

test('a pre-input trigger race recovers on readiness without showing a persistent error or replaying a click', async () => {
  const settings = { model: 'GPT-6', effort: 'high', models: [{ value: 'GPT-6', label: 'GPT-6' }], efforts: [{ value: 'high', label: 'High' }] }
  const f = rendererInitialization([{ outcome: 'unavailable', reason: 'control-missing', settings: null }, { outcome: 'ok', settings }])
  f.effect(); await f.wait()
  assert.equal(f.requests(), 1)
  assert.equal(f.context.modelReadAttempted.current, false)
  assert.deepEqual(f.errors.filter(Boolean), [])
  f.context.state.modelSettingsReady = false
  f.effect()
  assert.equal(f.requests(), 1)
  f.context.state.modelSettingsReady = true
  f.effect(); await f.wait()
  assert.equal(f.context.state.modelSettings.model, 'GPT-6')
  assert.equal(f.context.state.modelSettings.effort, 'high')
  f.effect()
  assert.equal(f.requests(), 2)
  assert.equal(f.context.sendLock.current, false)
  assert.equal(f.context.settingBusy.current, false)
})

test('post-compaction initialization waits for the page to settle and does not run while compaction is blocked', async () => {
  const settings = { model: 'GPT-6', effort: 'high', models: [{ value: 'GPT-6', label: 'GPT-6' }], efforts: [{ value: 'high', label: 'High' }] }
  const f = rendererInitialization([{ outcome: 'ok', settings }]), timers = []
  f.context.setTimeout = (callback, delay) => { const timer = { callback, delay, cancelled: false }; timers.push(timer); return timer }
  f.context.clearTimeout = timer => { timer.cancelled = true }
  f.context.compaction.blocked = true
  f.effect()
  assert.equal(timers.length, 0)
  f.context.compaction.blocked = false
  const cancel = f.effect()
  assert.equal(f.requests(), 0, 'DOM readiness alone must not immediately dispatch native input')
  assert.equal(f.context.modelReadAttempts.current, 0)
  cancel()
  assert.equal(timers[0].cancelled, true, 'navigation or readiness changes cancel the pending initialization')
  f.effect()
  timers.at(-1).callback()
  await f.wait()
  assert.equal(f.requests(), 1)
  assert.equal(f.context.state.modelSettings.model, 'GPT-6')
})

test('an explicitly rejected first click can recover without switching views or reporting an uncertain selection', async () => {
  const settings = { model: 'GPT-6', effort: 'high', models: [{ value: 'GPT-6', label: 'GPT-6' }], efforts: [{ value: 'high', label: 'High' }] }
  for (const reason of ['native-click-not-dispatched', 'native-click-window-unfocused', 'native-click-unreachable', 'native-click-dispatch-failed']) {
    const f = rendererInitialization([{ outcome: 'unavailable', reason, settings: null }, { outcome: 'ok', settings }])
    f.effect(); await f.wait()
    assert.equal(f.context.modelReadAttempted.current, false, reason)
    assert.deepEqual(f.errors.filter(Boolean), [], reason)
    f.effect(); await f.wait()
    assert.equal(f.requests(), 2, reason)
    assert.equal(f.context.state.modelSettings.model, 'GPT-6', reason)
  }
})

test('Gemini refresh explains a rejected background read and clears the notice on success', async () => {
  const unfocused = { outcome: 'unavailable', reason: 'native-click-window-unfocused', settings: null }
  const settings = { model: 'neon', effort: null, models: [{ value: 'neon', label: '4 Neon' }], efforts: [] }
  const f = rendererInitialization([unfocused, { outcome: 'ok', settings }], { platformId: 'gemini' })
  f.context.state.modelSettingsReady = false
  await f.context.updateModelSettings('read')
  assert.equal(f.errors.at(-1), 'unfocused')
  f.effect()
  assert.equal(f.requests(), 1)
  f.context.state.modelSettingsReady = true
  f.effect(); await f.wait()
  assert.equal(f.requests(), 2)
  assert.equal(f.context.state.modelSettings.model, 'neon')
  assert.equal(f.errors.at(-1), '')
})

test('focus guidance is limited to confirmed pre-input read refusals', async () => {
  const unfocused = { outcome: 'unavailable', reason: 'native-click-window-unfocused', settings: null }
  const f = rendererInitialization([unfocused, unfocused, unfocused], { platformId: 'gemini' })
  for (let attempt = 0; attempt < 4; attempt++) { f.effect(); await f.wait() }
  assert.equal(f.requests(), 3)
  assert.deepEqual(f.errors.filter(Boolean), ['unfocused'])
  const other = rendererInitialization([{ outcome: 'unavailable', reason: 'control-missing', settings: null }])
  await other.context.updateModelSettings('read')
  assert.equal(other.errors.at(-1), 'read')
  const chatgptUnfocused = rendererInitialization([unfocused])
  await chatgptUnfocused.context.updateModelSettings('read')
  assert.equal(chatgptUnfocused.errors.at(-1), 'unfocused')
  const change = rendererInitialization([unfocused], { platformId: 'gemini' })
  await change.context.updateModelSettings('model', 'neon')
  assert.equal(change.errors.at(-1), 'change')
})

test('automatic recovery is bounded and never retries an uncertain native input result', async () => {
  const missing = () => ({ outcome: 'unavailable', reason: 'control-missing', settings: null })
  const f = rendererInitialization([missing(), missing(), missing()])
  for (let attempt = 0; attempt < 5; attempt++) { f.effect(); await f.wait() }
  assert.equal(f.requests(), 3)
  assert.equal(f.context.modelReadAttempted.current, true)
  assert.equal(f.errors.filter(Boolean).length, 1)
  for (const result of [{ outcome: 'unknown', reason: 'native-input-failed' }, { outcome: 'unknown', reason: 'menu-unavailable' }]) {
    const g = rendererInitialization([{ ...result, settings: null }])
    g.effect(); await g.wait(); g.effect()
    assert.equal(g.requests(), 1)
    assert.equal(g.context.modelReadAttempted.current, true)
    assert.equal(g.errors.filter(Boolean).length, 1)
  }
})

test('new documents and client-side navigation keep the hidden view painting without showing or focusing it', () => {
  const path = '../src/main/embed.ts'
  const file = ts.createSourceFile(path, readFileSync(new URL(path, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
  const handlers = new Map()
  function visit(node) {
    if (ts.isCallExpression(node) && node.expression.getText(file) === 'contents.on' && ts.isStringLiteral(node.arguments[0]) &&
      ['dom-ready', 'did-finish-load', 'did-navigate-in-page'].includes(node.arguments[0].text)) handlers.set(node.arguments[0].text, node.arguments[1])
    ts.forEachChild(node, visit)
  }
  visit(file)
  const settings = []
  const conversationId = '0123456789abcdef'
  const conversationUrl = 'https://gemini.google.com/app/' + conversationId
  const contents = {
    getURL: () => conversationUrl,
    isLoading: () => false,
    setBackgroundThrottling: value => settings.push(value)
  }
  const context = createContext({ URL, contents, conversationUrl, describeNavUrl: url => url, userNavigation: () => false })
  const keepRendering = actual('keepRenderingWhileHidden', context, true, path)
  const embed = { platform: { id: 'gemini', page: GEMINI_PAGE }, geminiFocusHome: { chosen: true },
    liveContents: () => contents, conversationIdAtUrl: () => conversationId, recordNavDiag() {},
    installInterceptor() {}, installTheme() {}, installSelectionQuestion() {}, publishState() {}, captureCurrentConversation() {},
    dismissSelectionQuestion() {}, flushPendingConversationReports() {}, stopThrottleProbe() {} }
  embed.keepRenderingWhileHidden = () => keepRendering.call(embed)
  context.embed = embed
  for (const event of ['dom-ready', 'did-finish-load', 'did-navigate-in-page']) {
    assert.ok(handlers.has(event), event)
    new Script('(function () { (' + handlers.get(event).getText(file) + ')(null, conversationUrl, true) }).call(embed)').runInContext(context)
    if (event === 'dom-ready' || event === 'did-navigate-in-page') assert.equal(embed.geminiFocusHome.chosen, false)
    embed.geminiFocusHome.chosen = true
  }
  assert.deepEqual(settings, [false, false, false])
})

test('the embed snapshot boundary accepts boolean model readiness and rejects malformed readiness', async () => {
  const context = createContext({ URL, Promise, setTimeout, clearTimeout,
    validFocusComposerModes: shared.validFocusComposerModes, validFocusModelSettings: shared.validFocusModelSettings,
    validFocusSendFailure: shared.validFocusSendFailure })
  const read = actual('readFocusSnapshot', context, true, '../src/main/embed.ts')
  for (const value of [undefined, false, true, 'true', 1, null]) {
    const raw = { path: '/', ready: true, nativeDraft: false, waiting: false, generating: 'idle', reply: null, modelSettingsReady: value }
    const embed = { focusPage: () => ({ getURL: () => 'https://chatgpt.com/', isDestroyed: () => false,
      executeJavaScript: async () => raw }) }
    const snapshot = await read.call(embed)
    if (value === undefined || typeof value === 'boolean') assert.equal(snapshot, raw)
    else assert.equal(snapshot, null)
  }
})

test('manual navigation and switching between conversations discard settings even if a reply is active', async () => {
  const f = fixture()
  await f.change('read')
  f.context.location.pathname = '/c/first'
  assert.equal(f.read().model, null, 'idle navigation from home must not inherit a selection')
  assert.equal(f.read().models.length, 0)
  await f.change('read')
  assert.equal(f.read().model, 'GPT-6')
  f.context.state.awaitingReplySince = 1
  f.context.location.pathname = '/c/second'
  f.showTrigger(false)
  const switched = f.read()
  assert.equal(switched.model, null)
  assert.equal(switched.effort, null)
  assert.equal(switched.models.length, 0)
  assert.equal(switched.efforts.length, 0)
  f.context.location.pathname = '/'
  assert.equal(f.read().model, null, 'returning to home must not resurrect the previous selection')
})

test('live menu evidence still updates settings and invalid menus invalidate confirmed selections', async () => {
  const f = fixture()
  await f.change('read')
  f.replaceTrigger()
  const changed = await f.change('model', 'GPT-5.6 Sol')
  assert.equal(changed.outcome, 'ok')
  assert.equal(changed.settings.model, 'GPT-5.6 Sol')
  assert.equal(changed.settings.effort, 'medium')
  f.originalOpen()
  f.duplicateModels()
  assert.equal(f.read().model, null)
  assert.equal(f.read().models.length, 0)
  f.differentRange()
  assert.equal(f.read().effort, null)
  assert.equal(f.read().efforts.length, 0)
})
test('model switch opens native list, selects once, and reads the model-specific effort afterward', async () => {
  const f = fixture(), result = await f.change('model', 'GPT-5.6 Sol')
  assert.equal(result.outcome, 'ok')
  assert.equal(result.settings.model, 'GPT-5.6 Sol')
  assert.equal(result.settings.effort, 'medium')
  assert.equal(f.inputs.filter(event => event.type === 'mouseUp').length, 4)
  assert.equal(f.isOpen(), false)
  assert.equal(f.composer.draft, 'keep this draft exactly')
})
test('all three measured effort values use native input at the matching slider position', async () => {
  for (const value of ['none', 'medium', 'high']) {
    const f = fixture()
    const result = await f.change('effort', value)
    assert.equal(result.outcome, 'ok')
    assert.equal(result.settings.effort, value)
    assert.equal(f.inputs.filter(event => event.type === 'mouseUp').length, value === 'high' ? 2 : 3)
    assert.equal(f.composer.draft, 'keep this draft exactly')
  }
})
test('refresh preserves a menu that was already open and never chooses a different model', async () => {
  const f = fixture(); f.originalOpen()
  const result = await f.change('read')
  assert.equal(result.outcome, 'ok')
  assert.equal(f.isOpen(), true)
  assert.equal(f.inputs.length, 0)
})
test('unfocused window, ambiguous models and an unmeasured slider range fail closed', async () => {
  const focus = fixture(); focus.failFocus()
  assert.notEqual((await focus.change('model', 'GPT-5.6 Sol')).outcome, 'ok')
  assert.equal(focus.inputs.length, 0)
  const duplicate = fixture(); duplicate.duplicateModels()
  assert.notEqual((await duplicate.change('model', 'GPT-5.6 Sol')).outcome, 'ok')
  assert.equal(duplicate.read().model, null)
  const range = fixture(); range.differentRange()
  assert.notEqual((await range.change('effort', 'medium')).outcome, 'ok')
  assert.deepEqual(Array.from(range.read().efforts), [])
})

test('ChatGPT 2026-12 merged picker reads non-ASCII presets, legacy submenu, 0..3/0..4 ticks, and settles view transitions', async () => {
  let open = false, view = 'simple', legacyOpen = false, model = '默认', effort = 'high', now = 0, step = 0
  let transitionMisses = 0, sliderRange = '4', sliderNow = '2', pos0Attr = 'none'
  const rules = CHATGPT_PAGE.focus.modelSettings
  const composer = { draft: 'keep' }, inputs = []
  const textLeaf = value => ({ nodeType: 3, nodeValue: value })
  const makeNode = (attributes = {}, box = [0, 0, 0, 0], visible = () => true, children = []) => ({
    nodeType: 1, id: attributes.id || '', isConnected: true, visible, childNodes: children,
    get textContent() { return children.map(c => c.nodeType === 3 ? c.nodeValue : c.textContent).join('') },
    getAttribute(key) { return attributes[key] ?? null },
    contains(other) { return this === other || children.some(c => c.nodeType === 1 && c.contains(other)) },
    closest(selector) {
      if (selector.includes('aria-hidden') && !this.visible()) return {}
      return null
    },
    matches(selector) { return selector === '.sr-only' && attributes.class === 'sr-only' },
    querySelector(selector) {
      if (selector === rules.modelLabelRootSelector) return children.find(c => c.nodeType === 1 && c.getAttribute('data-menu-row-content') !== null) || null
      if (selector === rules.selectionLabelSelector) return children.find(c => c.nodeType === 1 && c.getAttribute('data-model-selection-label') !== null) || null
      return null
    },
    querySelectorAll() { return [] },
    getBoundingClientRect() { return { left: box[0], top: box[1], width: box[2], height: box[3], right: box[0] + box[2], bottom: box[1] + box[3] } }
  })
  const radioRow = (label, box, subtitle = '', isVisible = () => open && view === 'advanced') => {
    const labelSpan = makeNode({}, box, isVisible, [textLeaf(label)])
    const inner = subtitle
      ? [makeNode({}, box, isVisible, [labelSpan, makeNode({}, box, isVisible, [textLeaf(subtitle)])])]
      : [labelSpan]
    const rowContent = makeNode({ 'data-menu-row-content': '' }, box, isVisible, inner)
    const row = makeNode({ role: 'menuitemradio' }, box, isVisible, [rowContent])
    row.getAttribute = key => key === 'role' ? 'menuitemradio' : key === 'aria-checked' ? String(model === label) : null
    return row
  }
  const trigger = makeNode({ id: 'chatgpt-trigger' }, [10, 10, 160, 32], () => true)
  trigger.getAttribute = key => ({
    'aria-haspopup': 'menu',
    'aria-expanded': String(open),
    'aria-controls': open ? 'chatgpt-root-menu' : null,
    [rules.effortAttribute]: effort
  })[key] ?? null
  const selLabel = makeNode({ 'data-model-selection-label': '' }, [20, 75, 120, 20], () => open && view === 'simple', [])
  Object.defineProperty(selLabel, 'textContent', { get: () => model.replace(/^GPT[- ]+/i, '') })
  const viewToggle = makeNode({}, [10, 70, 240, 32], () => open && view === 'simple', [selLabel])
  const mainRadios = [
    radioRow('默认', [10, 70, 240, 30]),
    radioRow('GPT-6.3 Astra', [10, 102, 240, 30]),
    radioRow('GPT-6.2 Sol', [10, 134, 240, 30])
  ]
  const legacyToggle = makeNode({ id: 'legacy-toggle' }, [10, 166, 240, 30], () => open && view === 'advanced', [textLeaf('旧版模型')])
  legacyToggle.getAttribute = key => ({
    id: 'legacy-toggle', role: 'menuitem', 'aria-haspopup': 'menu',
    'aria-expanded': String(legacyOpen), 'aria-controls': legacyOpen ? 'legacy-menu' : null
  })[key] ?? null
  const legacyRadios = [
    radioRow('GPT-6.1 Sol', [260, 166, 220, 30], '', () => open && legacyOpen),
    radioRow('GPT-5.6 Sol', [260, 198, 220, 30], '（即将下线）', () => open && legacyOpen)
  ]
  const legacyMenu = makeNode({ id: 'legacy-menu', role: 'menu' }, [255, 160, 230, 80], () => open && legacyOpen)
  legacyMenu.getAttribute = key => key === 'role' ? 'menu' : key === 'aria-labelledby' ? 'legacy-toggle' : null
  legacyMenu.querySelectorAll = selector => selector === rules.modelSelector ? legacyRadios : []
  const hiddenRange = makeNode({ role: 'slider', 'aria-hidden': 'true' }, [0, 0, 0, 0], () => false)
  hiddenRange.getAttribute = key => ({ role: 'slider', 'aria-valuemin': '0', 'aria-valuemax': sliderRange, 'aria-valuenow': sliderNow, 'aria-hidden': 'true' })[key] ?? null
  const makeTicks = count => Array.from({ length: count }, (_, i) => {
    const tick = makeNode({ 'data-selected': String(i <= Number(sliderNow)) }, [30 + i * 40, 145, 20, 14], () => open && view === 'simple')
    tick.getAttribute = key => key === 'data-selected' ? String(i <= Number(sliderNow)) : null
    return tick
  })
  const slider = makeNode({}, [10, 135, 240, 32], () => open && view === 'simple', [hiddenRange])
  slider.querySelector = selector => selector === '[role="slider"]' ? hiddenRange : null
  slider.querySelectorAll = selector => selector === rules.sliderTickSelector ? makeTicks(Number(sliderRange) + 1) : []
  const rootMenu = makeNode({ id: 'chatgpt-root-menu', role: 'menu' }, [10, 60, 250, 200], () => open)
  rootMenu.getAttribute = key => key === 'role' ? 'menu' : key === 'aria-labelledby' ? 'chatgpt-trigger' : null
  rootMenu.querySelector = selector => selector === rules.sliderSelector ? slider : null
  rootMenu.querySelectorAll = selector => selector === rules.modelSelector ? mainRadios :
    selector === rules.viewToggleSelector ? [viewToggle] :
    selector === rules.submenuToggleSelector ? [legacyToggle] : []
  let hit = null
  const context = createContext({
    PAGE: CHATGPT_PAGE, location: { pathname: '/' }, Date: { now: () => now },
    focusModeChanging: null, focusModelCache: null, focusEditing: null, fileSend: null,
    state: { taskPromptGeneration: 1, programmatic: false, awaitingReplySince: 0, pendingQuestion: false },
    getComposer: () => composer, findStopButton: () => null,
    queryAll: selectors => selectors.some(s => s.includes('button')) ? [trigger] : [],
    isVisibleElement: el => !!el?.isConnected && el.visible(), controlDisabled: () => false,
    collapse: value => String(value || '').replace(/\s+/g, ' ').trim(),
    innerWidth: 1000, innerHeight: 800, getComputedStyle: () => ({ direction: 'ltr' }),
    document: {
      getElementById: id => id === 'chatgpt-root-menu' && open ? rootMenu : id === 'legacy-menu' && open && legacyOpen ? legacyMenu : null,
      elementFromPoint(x, y) {
        if (transitionMisses > 0) { transitionMisses--; hit = rootMenu; return hit }
        const candidates = [trigger, viewToggle, slider, ...mainRadios, legacyToggle, ...legacyRadios]
        hit = candidates.find(item => {
          const b = item.getBoundingClientRect()
          return item.visible() && x >= b.left && x < b.right && y >= b.top && y < b.bottom
        }) ?? null
        return hit
      }
    },
    setTimeout(callback, delay) { now += delay; queueMicrotask(callback) },
    report(payload) {
      if (payload.count !== step + 1) return
      step = payload.count
      queueMicrotask(() => { void dispatchFocusModelClick(contents, payload.focusModelToken, payload.count, () => true, () => true) })
    }
  })
  for (const name of ['focusAsciiModelValue', 'focusChatgptModelLabel', 'focusChatgptModelOptions', 'focusChatgptSubmenuParts',
    'focusChatgptSelectionLabelModel', 'focusChatgptEffortLabel', 'focusChatgptSliderRange',
    'focusModelPickerParts', 'focusModelSettingsOf', 'clearFallbackMarkdown']) context[name] = actual(name, context)
  const api = {}
  context.focusModelClickPoint = actual('focusModelClickPoint', context)
  for (const name of ['prepareFocusModelClick', 'finishFocusModelClick', 'updateModelSettings']) api[name] = actual(name, context, true)
  context.window = { __cmdTerminalInterceptor: api }
  const contents = {
    getZoomFactor: () => 1,
    executeJavaScript: source => Promise.resolve(new Script(source).runInContext(context)),
    sendInputEvent(event) {
      inputs.push(event)
      if (event.type === 'keyDown' && event.keyCode === 'Escape') { legacyOpen = false; return }
      if (event.type === 'mouseMove' && hit === legacyToggle) { legacyOpen = true; return }
      if (event.type !== 'mouseUp') return
      if (hit === trigger) { open = !open; legacyOpen = false; if (open) view = 'simple' }
      else if (hit === viewToggle) { view = 'advanced'; transitionMisses = 2 }
      else if (mainRadios.includes(hit)) {
        model = hit.querySelector(rules.modelLabelRootSelector).textContent
        view = 'simple'
        sliderRange = model === 'GPT-6.2 Sol' ? '3' : '4'
        sliderNow = '2'; effort = 'high'
      } else if (legacyRadios.includes(hit)) {
        const label = context.focusChatgptModelLabel(hit, rules)
        model = label
        legacyOpen = false; view = 'simple'
        sliderRange = '4'; sliderNow = '3'; effort = 'xhigh'
      } else if (hit === slider) {
        const clickX = event.x
        const ticks = slider.querySelectorAll(rules.sliderTickSelector)
        const idx = ticks.findIndex(t => { const b = t.getBoundingClientRect(); return clickX >= b.left && clickX <= b.right })
        if (idx >= 0) {
          sliderNow = String(idx)
          effort = idx === 0 ? pos0Attr : ['none', 'medium', 'high', 'xhigh', 'max'][idx]
        }
      }
    }
  }
  const run = (kind, value = null) => { step = 0; return api.updateModelSettings(kind, value, '/', 'op') }

  // 1. Initial read picks up non-ASCII preset ("默认") + main + legacy models (with subtitle stripped) + 0..4 efforts.
  const initial = await run('read')
  assert.equal(initial.outcome, 'ok')
  assert.equal(initial.settings.models.find(m => m.label === '默认')?.value.startsWith('u8:'), true)
  assert.equal(initial.settings.model, initial.settings.models[0].value)
  assert.ok(initial.settings.models.some(m => m.value === 'GPT-5.6 Sol' && m.label === 'GPT-5.6 Sol'))
  assert.deepEqual(Array.from(initial.settings.efforts, e => e.value), ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.equal(shared.validFocusModelSettings(initial.settings), true)

  // 2. Switching to GPT-6.2 Sol waits out view-switch transition misses and reads 0..3 slider.
  const sol = await run('model', 'GPT-6.2 Sol')
  assert.equal(sol.outcome, 'ok')
  assert.equal(sol.settings.model, 'GPT-6.2 Sol')
  assert.deepEqual(Array.from(sol.settings.efforts, e => e.value), ['low', 'medium', 'high', 'xhigh'])
  assert.equal(sol.settings.effort, 'high')

  // 3. Switching to a legacy model closes submenu cleanly and confirms via selection label ("6.1 Sol").
  const legacy = await run('model', 'GPT-6.1 Sol')
  assert.equal(legacy.outcome, 'ok')
  assert.equal(legacy.settings.model, 'GPT-6.1 Sol')
  assert.equal(legacy.settings.effort, 'xhigh')
  assert.equal(open, false)

  // 4. Setting effort on 0..4 targets tick centers and learns dynamic position-0 attribute ('none').
  const maxRes = await run('effort', 'max')
  assert.equal(maxRes.outcome, 'ok')
  assert.equal(maxRes.settings.effort, 'max')
  const zeroRes = await run('effort', 'low')
  assert.equal(zeroRes.outcome, 'ok')
  assert.equal(zeroRes.settings.effort, 'none')
  assert.equal(zeroRes.settings.efforts[0].value, 'none')
})

test('ChatGPT scrolls overflow-clipped rows (e.g. legacy submenu toggle) inside the menu viewport before clicking', async () => {
  let open = false, view = 'simple', legacyOpen = false, model = 'GPT-6.1 Sol', now = 0, step = 0, scrollTop = 0, scrolled = false
  const rules = CHATGPT_PAGE.focus.modelSettings
  const composer = { draft: 'keep' }
  const textLeaf = value => ({ nodeType: 3, nodeValue: value })
  const makeNode = (attributes = {}, boxFn = () => [0, 0, 0, 0], visible = () => true, children = [], parent = null) => {
    const el = {
      nodeType: 1, id: attributes.id || '', isConnected: true, visible, childNodes: children, parentElement: parent,
      get textContent() { return children.map(c => c.nodeType === 3 ? c.nodeValue : c.textContent).join('') },
      getAttribute(key) { return attributes[key] ?? null },
      contains(other) { return this === other || children.some(c => c.nodeType === 1 && c.contains(other)) },
      closest(selector) { return selector.includes('aria-hidden') && !this.visible() ? {} : null },
      matches() { return false },
      querySelector(selector) {
        if (selector === rules.modelLabelRootSelector) return children.find(c => c.nodeType === 1 && c.getAttribute('data-menu-row-content') !== null) || null
        if (selector === rules.selectionLabelSelector) return children.find(c => c.nodeType === 1 && c.getAttribute('data-model-selection-label') !== null) || null
        return null
      },
      querySelectorAll() { return [] },
      getBoundingClientRect() { const b = boxFn(); return { left: b[0], top: b[1], width: b[2], height: b[3], right: b[0] + b[2], bottom: b[1] + b[3] } }
    }
    return el
  }
  const rootMenu = makeNode({ id: 'chatgpt-root-menu', role: 'menu' }, () => [10, 60, 250, 140], () => open)
  const groupWrap = makeNode({ role: 'group' }, () => [10, 60, 250, 140], () => open, [], rootMenu)
  const trigger = makeNode({ id: 'chatgpt-trigger' }, () => [10, 10, 160, 32], () => true)
  trigger.getAttribute = key => ({
    'aria-haspopup': 'menu', 'aria-expanded': String(open),
    'aria-controls': open ? 'chatgpt-root-menu' : null, [rules.effortAttribute]: 'xhigh'
  })[key] ?? null
  const selLabel = makeNode({ 'data-model-selection-label': '' }, () => [20, 75, 120, 20], () => open && view === 'simple', [])
  Object.defineProperty(selLabel, 'textContent', { get: () => model.replace(/^GPT[- ]+/i, '') })
  const viewToggle = makeNode({}, () => [10, 70, 240, 32], () => open && view === 'simple', [selLabel], groupWrap)
  const rowContent = text => makeNode({ 'data-menu-row-content': '' }, () => [10, 70, 240, 30], () => open && view === 'advanced', [textLeaf(text)])
  const astra = makeNode({ role: 'menuitemradio' }, () => [10, 70 - scrollTop, 240, 30], () => open && view === 'advanced', [rowContent('GPT-6.3 Astra')], groupWrap)
  astra.getAttribute = key => key === 'role' ? 'menuitemradio' : key === 'aria-checked' ? String(model === 'GPT-6.3 Astra') : null
  // Positioned at y=220..250: inside innerHeight (800), but clipped below rootMenu (bottom=200) until scrolled.
  const legacyToggle = makeNode({ id: 'legacy-toggle' }, () => [10, 220 - scrollTop, 240, 30], () => open && view === 'advanced', [textLeaf('旧版模型')], groupWrap)
  legacyToggle.getAttribute = key => ({
    id: 'legacy-toggle', role: 'menuitem', 'aria-haspopup': 'menu',
    'aria-expanded': String(legacyOpen), 'aria-controls': legacyOpen ? 'legacy-menu' : null
  })[key] ?? null
  legacyToggle.scrollIntoView = () => { scrollTop = 90; scrolled = true }
  const sol = makeNode({ role: 'menuitemradio' }, () => [260, 130, 220, 30], () => open && legacyOpen, [rowContent('GPT-6.1 Sol')])
  sol.getAttribute = key => key === 'role' ? 'menuitemradio' : key === 'aria-checked' ? String(model === 'GPT-6.1 Sol') : null
  const legacyMenu = makeNode({ id: 'legacy-menu', role: 'menu' }, () => [255, 125, 230, 60], () => open && legacyOpen)
  legacyMenu.getAttribute = key => key === 'role' ? 'menu' : key === 'aria-labelledby' ? 'legacy-toggle' : null
  legacyMenu.querySelectorAll = selector => selector === rules.modelSelector ? [sol] : []
  const slider = makeNode({}, () => [10, 135, 240, 32], () => open && view === 'simple', [], groupWrap)
  const hiddenRange = makeNode({ role: 'slider' }, () => [0, 0, 0, 0], () => false)
  hiddenRange.getAttribute = key => ({ role: 'slider', 'aria-valuemin': '0', 'aria-valuemax': '4', 'aria-valuenow': '3' })[key] ?? null
  slider.querySelector = selector => selector === '[role="slider"]' ? hiddenRange : null
  rootMenu.getAttribute = key => key === 'role' ? 'menu' : key === 'aria-labelledby' ? 'chatgpt-trigger' : null
  rootMenu.querySelector = selector => selector === rules.sliderSelector ? slider : null
  rootMenu.querySelectorAll = selector => selector === rules.modelSelector ? [astra] :
    selector === rules.viewToggleSelector ? [viewToggle] :
    selector === rules.submenuToggleSelector ? [legacyToggle] : []
  let hit = null
  const context = createContext({
    PAGE: CHATGPT_PAGE, location: { pathname: '/' }, Date: { now: () => now },
    focusModeChanging: null, focusModelCache: null, focusEditing: null, fileSend: null,
    state: { taskPromptGeneration: 1, programmatic: false, awaitingReplySince: 0, pendingQuestion: false },
    getComposer: () => composer, findStopButton: () => null,
    queryAll: selectors => selectors.some(s => s.includes('button')) ? [trigger] : [],
    isVisibleElement: el => !!el?.isConnected && el.visible(), controlDisabled: () => false,
    collapse: value => String(value || '').replace(/\s+/g, ' ').trim(),
    innerWidth: 1000, innerHeight: 800,
    getComputedStyle: el => el === rootMenu ? { direction: 'ltr', overflowX: 'hidden', overflowY: 'auto' } :
      el === groupWrap ? { direction: 'ltr', overflowX: 'hidden', overflowY: 'visible' } : { direction: 'ltr' },
    document: {
      getElementById: id => id === 'chatgpt-root-menu' && open ? rootMenu : id === 'legacy-menu' && open && legacyOpen ? legacyMenu : null,
      elementFromPoint(x, y) {
        const candidates = [trigger, viewToggle, astra, legacyToggle, sol]
        hit = candidates.find(item => {
          const b = item.getBoundingClientRect()
          if (item === legacyToggle && y >= rootMenu.getBoundingClientRect().bottom) return false
          return item.visible() && x >= b.left && x < b.right && y >= b.top && y < b.bottom
        }) ?? null
        return hit
      }
    },
    setTimeout(callback, delay) { now += delay; queueMicrotask(callback) },
    report(payload) {
      if (payload.count !== step + 1) return
      step = payload.count
      queueMicrotask(() => { void dispatchFocusModelClick(contents, payload.focusModelToken, payload.count, () => true, () => true) })
    }
  })
  for (const name of ['focusAsciiModelValue', 'focusChatgptModelLabel', 'focusChatgptModelOptions', 'focusChatgptSubmenuParts',
    'focusChatgptSelectionLabelModel', 'focusChatgptEffortLabel', 'focusChatgptSliderRange',
    'focusModelPickerParts', 'focusModelSettingsOf', 'clearFallbackMarkdown']) context[name] = actual(name, context)
  const api = {}
  context.focusModelClickPoint = actual('focusModelClickPoint', context)
  for (const name of ['prepareFocusModelClick', 'finishFocusModelClick', 'updateModelSettings']) api[name] = actual(name, context, true)
  context.window = { __cmdTerminalInterceptor: api }
  const contents = {
    getZoomFactor: () => 1,
    executeJavaScript: source => Promise.resolve(new Script(source).runInContext(context)),
    sendInputEvent(event) {
      if (event.type === 'keyDown' && event.keyCode === 'Escape') { legacyOpen = false; return }
      if (event.type === 'mouseMove' && hit === legacyToggle) { legacyOpen = true; return }
      if (event.type !== 'mouseUp') return
      if (hit === trigger) { open = !open; legacyOpen = false; if (open) { scrollTop = 0; view = 'simple' } }
      else if (hit === viewToggle) view = 'advanced'
    }
  }
  const res = await api.updateModelSettings('read', null, '/', 'op')
  assert.equal(res.outcome, 'ok')
  assert.equal(scrolled, true)
  assert.equal(res.settings.model, 'GPT-6.1 Sol')
  assert.equal(res.settings.effort, 'xhigh')
})
test('an unfocused first read reports that no native click was dispatched', async () => {
  const f = fixture()
  f.failFocus()
  const result = await f.change('read')
  assert.equal(result.outcome, 'unavailable')
  assert.equal(result.reason, 'native-click-window-unfocused')
  assert.equal(f.inputs.length, 0)
  assert.equal(f.isOpen(), false)
})
test('an unreachable first trigger is retryable before any native input', async () => {
  const f = fixture()
  f.context.document.elementFromPoint = () => null
  const result = await f.change('read')
  assert.equal(result.outcome, 'unavailable')
  assert.equal(result.reason, 'native-click-unreachable')
  assert.equal(f.inputs.length, 0)
  assert.equal(f.isOpen(), false)
})
test('a partial native input failure remains uncertain and does not dispatch cleanup or another click', async () => {
  const f = fixture(), send = f.contents.sendInputEvent
  f.contents.sendInputEvent = event => {
    send(event)
    if (event.type === 'mouseDown') throw new Error('synthetic partial native input failure')
  }
  const result = await f.change('read')
  assert.equal(result.outcome, 'unknown')
  assert.equal(result.reason, 'native-input-failed')
  assert.equal(f.inputs.filter(event => event.type === 'mouseDown').length, 1)
  assert.equal(f.inputs.filter(event => event.type === 'mouseUp').length, 0)
  assert.equal(f.context.focusModeChanging, null)
})
test('the embed defers a background-window read without opening the native menu', async () => {
  let calls = 0
  const context = createContext({ BrowserWindow: { getFocusedWindow: () => null } })
  const read = actual('updateFocusModelSettings', context, true, '../src/main/embed.ts')
  const embed = { platform: { id: 'chatgpt', page: CHATGPT_PAGE }, view: {}, focusEditToken: null, focusModelNativeClick: null,
    focusPage: () => ({ executeJavaScript: async () => { calls++ } }) }
  const result = await read.call(embed, { kind: 'read' }, 'test-operation', () => true)
  assert.equal(result.outcome, 'unavailable')
  assert.equal(result.reason, 'native-click-window-unfocused')
  assert.equal(calls, 0)
})
test('path changes stop later native steps, release the page lock, and preserve the draft', async () => {
  const f = fixture()
  f.afterInput(() => { f.context.location.pathname = '/c/other' })
  assert.equal((await f.change('model', 'GPT-5.6 Sol')).outcome, 'cancelled')
  assert.equal(f.inputs.filter(event => event.type === 'mouseUp').length, 1)
  assert.equal(f.context.focusModeChanging, null)
  assert.equal(f.composer.draft, 'keep this draft exactly')
})
test('native dispatcher rechecks owner after its awaited coordinate read', async () => {
  let owns = true, sent = 0
  const contents = { getZoomFactor: () => 1, sendInputEvent() { sent++ },
    async executeJavaScript() { owns = false; return { x: 40, y: 40 } } }
  await dispatchFocusModelClick(contents, 'test-operation', 1, () => owns, () => true)
  assert.equal(sent, 0)
})
test('runtime shares the send lock and rejects a result whose workspace owner changed', async () => {
  let resolve, owns = true, running = true
  const pending = new Promise(done => { resolve = done })
  const context = createContext({ validFocusModelSettingsRequest: shared.validFocusModelSettingsRequest,
    randomUUID: () => 'runtime-token', writeFocusDiagnostic() {} })
  const change = actual('updateFocusModelSettings', context, true, '../src/main/session-runtime.ts')
  const runtime = { active: true, activePlatform: { page: GEMINI_PAGE }, focusSending: false, focusRevision: null,
    taskRunning() { return this.focusSending || running }, ownsFocus: () => owns, runner: { hasInFlightWork: () => false },
    embed: { getInterceptorStatus: () => ({ pendingQuestion: null }), updateFocusModelSettings: () => pending } }
  const request = { sessionId: 's', platformId: 'gemini', conversationId: null, kind: 'read' }
  assert.equal((await change.call(runtime, request)).outcome, 'busy')
  assert.equal(runtime.focusSending, false)
  running = false
  const first = change.call(runtime, request)
  assert.equal(runtime.focusSending, true)
  assert.equal((await change.call(runtime, request)).outcome, 'busy')
  owns = false
  resolve({ outcome: 'ok', settings: { model: null, effort: null, models: [], efforts: [] } })
  assert.equal((await first).outcome, 'cancelled')
  assert.equal(runtime.focusSending, false)
})
test('model settings diagnostics log the requested effort and bounded result metadata', async () => {
  const records = []
  const { writeFocusDiagnostic } = moduleAt('../src/main/focus-chat-log.ts', {
    '../shared/focus-chat': shared,
    'node:os': { tmpdir: () => 'mock-temp' },
    'node:path': { join },
    'node:fs': { mkdirSync() {}, appendFileSync(_path, line) { records.push(JSON.parse(line.slice(line.indexOf(' ') + 1))) } }
  }, { Buffer, process: { pid: 7 } })
  const context = createContext({ validFocusModelSettingsRequest: shared.validFocusModelSettingsRequest,
    randomUUID: () => 'runtime-token', writeFocusDiagnostic })
  const change = actual('updateFocusModelSettings', context, true, '../src/main/session-runtime.ts')
  const owner = { sessionId: 's', platformId: 'chatgpt', conversationId: null }
  const options = Array.from({ length: 20 }, (_, index) => ({ value: `gpt-${index}`, label: `GPT ${index}` }))
  const settings = { model: 'gpt-0', effort: 'high', models: options, efforts: [{ value: 'high', label: 'High' }] }
  const runtime = { active: true, activePlatform: { page: CHATGPT_PAGE }, focusSending: false, ownsFocus: () => true,
    taskRunning: () => false, runner: { hasInFlightWork: () => false },
    embed: { getInterceptorStatus: () => ({}), updateFocusModelSettings: async () => ({ outcome: 'ok', settings }) } }

  assert.equal((await change.call(runtime, { ...owner, kind: 'effort', value: 'high' })).outcome, 'ok')
  const [request, outcome] = records
  assert.equal(request.event, 'model-setting-request')
  assert.equal(request.effort, 'high')
  assert.equal(outcome.event, 'model-setting-outcome')
  assert.equal(outcome.model, 'gpt-0')
  assert.equal(outcome.modelLabel, 'GPT 0')
  assert.equal(outcome.effort, 'high')
  assert.equal(outcome.modelCount, 20)
  assert.deepEqual(outcome.modelOptions, options.map(item => item.label))

  writeFocusDiagnostic(owner, { event: 'model-setting-outcome', model: '<invalid>', effort: 'high\ninvalid',
    modelLabel: 'x'.repeat(101), modelCount: -1, modelOptions: ['\ninvalid', ...outcome.modelOptions],
    prompt: 'private prompt', message: 'private message', cookie: 'private cookie' })
  const filtered = records.at(-1)
  assert.equal(filtered.model, null)
  assert.equal(filtered.modelLabel, null)
  assert.equal(filtered.effort, null)
  assert.equal(Object.hasOwn(filtered, 'modelCount'), false)
  assert.deepEqual(filtered.modelOptions, outcome.modelOptions.slice(0, 19))
  assert.doesNotMatch(JSON.stringify(filtered), /private/)

  writeFocusDiagnostic(owner, {
    event: 'view-state',
    ready: true,
    modelSettingsReady: false,
    pageModelSettingsReady: true,
    sessionActive: true,
    windowFocused: false
  })
  const viewState = records.at(-1)
  assert.equal(viewState.modelSettingsReady, false)
  assert.equal(viewState.pageModelSettingsReady, true)
  assert.equal(viewState.sessionActive, true)
  assert.equal(viewState.windowFocused, false)
})
test('request and settings validation reject stale/malformed selections and oversized lists', () => {
  assert.equal(shared.validFocusModelSettingsRequest({ kind: 'read' }), true)
  assert.equal(shared.validFocusModelSettingsRequest({ kind: 'read', value: 'GPT-6' }), false)
  assert.equal(shared.validFocusModelSettingsRequest({ kind: 'model', value: 'GPT-6' }), true)
  assert.equal(shared.validFocusModelSettingsRequest({ kind: 'effort', value: '<script>' }), false)
  assert.equal(shared.validFocusModelSettings({ model: 'missing', effort: null, models: [], efforts: [] }), false)
  assert.equal(shared.validFocusModelSettings({ model: null, effort: null, models: Array(21).fill({ value: 'GPT-6', label: 'GPT-6' }), efforts: [] }), false)
})
test('header renders two labelled native selects, actual options, and a recoverable unknown state', () => {
  const html = renderToStaticMarkup(Controls({ settings: { model: 'GPT-6', effort: 'high',
    models: [{ value: 'GPT-6', label: 'GPT-6' }], efforts: [{ value: 'high', label: 'High' }] },
    disabled: false, pending: null, onChange() {}, onRefresh() {} }))
  assert.equal((html.match(/<select/g) || []).length, 2)
  assert.match(html, /当前模型/); assert.match(html, /思考强度/)
  assert.match(html, /value="GPT-6" selected=""/)
  assert.match(html, /value="high" selected=""/)
  const unknown = renderToStaticMarkup(Controls({ settings: null, disabled: false, pending: null, onChange() {}, onRefresh() {} }))
  assert.equal((unknown.match(/<select[^>]*disabled/g) || []).length, 2)
  assert.match(unknown, /刷新模型和思考强度/)
  assert.doesNotMatch(unknown, /GPT-6/)
  const waiting = renderToStaticMarkup(Controls({ settings: null, disabled: false, pending: null, waiting: true, onChange() {}, onRefresh() {} }))
  assert.match(waiting, /正在等待模型控件/)
  assert.match(waiting, /读取中…/)
  assert.doesNotMatch(waiting, /尚未读取/)

  const blockedTask = renderToStaticMarkup(Controls({
    settings: null, disabled: true, pending: null, waiting: true, waitingReason: 'blocked',
    block: { reason: 'task', message: '任务正在运行。', action: 'control' }, onChange() {}, onRefresh() {}
  }))
  assert.match(blockedTask, /待读取/)
  assert.match(blockedTask, /任务结束后读取/)
  assert.doesNotMatch(blockedTask, /读取中…|正在等待模型控件/)

  const blockedAnswer = renderToStaticMarkup(Controls({
    settings: null, disabled: true, pending: null, waiting: true, waitingReason: 'blocked',
    block: { reason: 'answering', message: '模型正在回答。', action: null }, onChange() {}, onRefresh() {}
  }))
  assert.match(blockedAnswer, /待读取/)
  assert.match(blockedAnswer, /回答结束后读取/)
  assert.doesNotMatch(blockedAnswer, /读取中…|正在等待模型控件/)

  const blockedOther = renderToStaticMarkup(Controls({
    settings: null, disabled: true, pending: null, waiting: true, waitingReason: 'blocked',
    block: null, onChange() {}, onRefresh() {}
  }))
  assert.match(blockedOther, /待读取/)
  assert.match(blockedOther, /当前操作结束后读取/)

  const unfocused = renderToStaticMarkup(Controls({
    settings: null, disabled: false, pending: null, waiting: true, waitingReason: 'unfocused',
    onChange() {}, onRefresh() {}
  }))
  assert.match(unfocused, /待读取/)
  assert.match(unfocused, /切回窗口后读取/)
  assert.doesNotMatch(unfocused, /读取中…|正在等待模型控件/)

  const waitControl = renderToStaticMarkup(Controls({
    settings: null, disabled: false, pending: null, waiting: true, waitingReason: 'control',
    onChange() {}, onRefresh() {}
  }))
  assert.match(waitControl, /读取中…/)
  assert.match(waitControl, /正在等待模型控件/)
})

test('FocusChatView reports blocked or unfocused instead of pretending to wait for model controls', () => {
  const evalReason = overrides => actual('modelWaitingReason', createContext({
    modelSettingsKind: 'chatgpt',
    ready: true,
    state: { modelSettings: null, modelSettingsReady: true },
    modelReadAttempted: { current: false },
    settingPending: null,
    modelSettingsBlocked: false,
    sending: false,
    ...overrides
  }), false, '../src/renderer/src/components/FocusChatView.tsx')

  assert.equal(evalReason({ modelSettingsBlocked: true }), 'blocked')
  assert.equal(evalReason({ sending: true }), 'blocked')
  assert.equal(evalReason({ state: { modelSettings: null, modelSettingsReady: false, modelSettingsWaitReason: 'unfocused' } }), 'unfocused')
  assert.equal(evalReason({ state: { modelSettings: null, modelSettingsReady: false, modelSettingsWaitReason: 'control' } }), 'control')
  assert.equal(evalReason({ state: { modelSettings: null, modelSettingsReady: true } }), 'control')
  assert.equal(evalReason({ modelSettingsKind: 'gemini', state: { modelSettings: null, modelSettingsReady: undefined } }), null)
  assert.equal(evalReason({ modelSettingsKind: 'gemini', state: { modelSettings: null, modelSettingsReady: false, modelSettingsWaitReason: 'unfocused' } }), 'unfocused')
  assert.equal(evalReason({ modelSettingsKind: 'gemini', state: { modelSettings: null, modelSettingsReady: false, modelSettingsWaitReason: 'control' } }), 'control')
  assert.equal(evalReason({ modelSettingsKind: 'chatgpt', state: { modelSettings: null, modelSettingsReady: undefined } }), 'control')
  assert.equal(evalReason({ ready: false }), null)
  assert.equal(evalReason({ modelReadAttempted: { current: true } }), null)
  assert.equal(evalReason({ settingPending: 'read' }), null)
  assert.equal(evalReason({ state: { modelSettings: { model: 'GPT-6' }, modelSettingsReady: true } }), null)
})

test('Gemini renders both settings with native labels and disables them during a task', () => {
  const html = renderToStaticMarkup(Controls({ platformLabel: 'Gemini', settings: {
    model: 'argon', effort: 'medium', models: [{ value: 'argon', label: '4 Argon' }], efforts: [{ value: 'medium', label: '中' }]
  }, disabled: true, pending: null, onChange() {}, onRefresh() {} }))
  assert.equal((html.match(/<select[^>]*disabled/g) || []).length, 2)
  assert.match(html, /value="argon" selected="">4 Argon/)
  assert.match(html, /value="medium" selected="">中/)
  assert.match(html, /Gemini 模型设置/)
  assert.match(html, /aria-label="刷新模型和思考强度"/)
})

test('Gemini task mode shows the model selector and a model-only refresh button', () => {
  const html = renderToStaticMarkup(Controls({ platformLabel: 'Gemini', showEffort: false, settings: {
    model: 'neon', effort: 'medium', models: [{ value: 'neon', label: '4 Neon' }], efforts: [{ value: 'medium', label: '中' }]
  }, disabled: false, pending: null, onChange() {}, onRefresh() {} }))
  assert.equal((html.match(/<select/g) || []).length, 1)
  assert.match(html, /value="neon" selected="">4 Neon/)
  assert.match(html, /aria-label="刷新模型"/)
  assert.doesNotMatch(html, /思考强度/)
})

function claudeFixture() {
  const rules = CLAUDE_PAGE.focus.modelSettings
  let open = false, subMenu = null, activeModel = 'claude-sonnet-5-5', activeEffort = 'medium'
  let now = 0, nextHit = null, requireClick = false, decline = false
  const clicks = [], draft = { value: '保留 Claude 草稿' }
  const textNode = value => ({ nodeType: 3, nodeValue: value })
  const span = (children, attributes = {}) => ({
    nodeType: 1, tagName: 'SPAN', isConnected: true,
    getAttribute: name => attributes[name] ?? null,
    childNodes: Array.isArray(children) ? children : [textNode(children)],
    getBoundingClientRect: () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 })
  })
  const makeRadio = (attrs, children, left) => ({
    nodeType: 1, tagName: 'DIV', isConnected: true,
    getAttribute: name => attrs[name] ?? null,
    childNodes: children,
    contains(node) { return node === this },
    closest: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({ left, right: left + 20, top: 10, bottom: 30, width: 20, height: 20 })
  })
  const lockedOpus = makeRadio({ role: 'menuitem', 'data-model-id': 'claude-opus-5-5' },
    [span('Opus 5.5'), span('Pro'), span('Upgrade')], 40)
  const sonnet55 = makeRadio({ role: 'menuitemradio', 'data-model-id': 'claude-sonnet-5-5' },
    [span('Sonnet 5.5'), span('Everyday tasks')], 70)
  const haiku55 = makeRadio({ role: 'menuitemradio', 'data-model-id': 'claude-haiku-5-5' },
    [span('Haiku 5.5'), span('Fastest for quick answers')], 100)
  const sonnet5 = makeRadio({ role: 'menuitemradio', 'data-model-id': 'claude-sonnet-5' },
    [span('Sonnet 5')], 130)
  const sonnet46 = makeRadio({ role: 'menuitemradio', 'data-model-id': 'claude-sonnet-4-6' },
    [span('Sonnet 4.6')], 160)
  const mainModels = [lockedOpus, sonnet55, haiku55]
  const moreModels = [sonnet5, sonnet46]
  const allModels = [
    { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
    { id: 'claude-haiku-5-5', label: 'Haiku 5.5' },
    { id: 'claude-sonnet-5', label: 'Sonnet 5' },
    { id: 'claude-sonnet-4-6', label: 'Sonnet 4.6' }
  ]
  for (const [node, id] of [[sonnet55, 'claude-sonnet-5-5'], [haiku55, 'claude-haiku-5-5'],
    [sonnet5, 'claude-sonnet-5'], [sonnet46, 'claude-sonnet-4-6']]) {
    const base = node.getAttribute
    node.getAttribute = name => name === 'aria-checked' ? String(activeModel === id) : base(name)
  }
  const effortLevels = [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['extra', 'Extra'], ['max', 'Max']].map(([id, label], index) => {
    const node = makeRadio({ role: 'menuitemradio', 'data-effort-id': id },
      id === 'medium' ? [span(label), span('Recommended')] : [span(label)], 260 + index * 30)
    const base = node.getAttribute
    node.getAttribute = name => name === 'aria-checked' ? String(activeEffort === id) : base(name)
    return { id, label, node }
  })
  const effortToggle = {
    nodeType: 1, tagName: 'DIV', isConnected: true,
    getAttribute: name => ({
      role: 'menuitem', 'aria-haspopup': 'menu',
      'aria-expanded': String(subMenu === 'effort'),
      'aria-controls': subMenu === 'effort' ? 'claude-effort-menu' : null
    })[name] ?? null,
    get childNodes() {
      const current = effortLevels.find(item => item.id === activeEffort)?.label ?? ''
      return [span('Effort'), span(current)]
    },
    contains(node) { return node === this },
    getBoundingClientRect: () => ({ left: 190, right: 210, top: 10, bottom: 30, width: 20, height: 20 })
  }
  const moreToggle = {
    nodeType: 1, tagName: 'DIV', isConnected: true,
    getAttribute: name => ({
      role: 'menuitem', 'aria-haspopup': 'menu',
      'aria-expanded': String(subMenu === 'more'),
      'aria-controls': subMenu === 'more' ? 'claude-more-menu' : null
    })[name] ?? null,
    childNodes: [span('More models')],
    contains(node) { return node === this },
    getBoundingClientRect: () => ({ left: 220, right: 240, top: 10, bottom: 30, width: 20, height: 20 })
  }
  const trigger = {
    nodeType: 1, tagName: 'BUTTON', id: 'claude-trigger', isConnected: true,
    getAttribute: name => ({
      type: 'button', 'data-testid': 'model-selector-dropdown',
      'aria-haspopup': 'menu', 'aria-expanded': String(open),
      'aria-controls': open ? 'claude-main-menu' : null
    })[name] ?? null,
    get childNodes() {
      const modelLabel = allModels.find(item => item.id === activeModel)?.label ?? ''
      const effortLabel = activeModel === 'claude-sonnet-4-6' ? '' : (effortLevels.find(item => item.id === activeEffort)?.label ?? '')
      return [
        span('', { 'aria-hidden': 'true' }),
        span([
          span([span(modelLabel), ...(effortLabel ? [span(effortLabel)] : [])]),
          ...(activeEffort === 'max' && effortLabel ? [span('!', { role: 'img', 'aria-label': 'Max warning' })] : [])
        ])
      ]
    },
    contains(node) { return node === this },
    closest: () => null,
    getBoundingClientRect: () => ({ left: 10, right: 30, top: 10, bottom: 30, width: 20, height: 20 })
  }
  const matchRows = (rows, selector) => rows.filter(row => selector.split(',').some(part => {
    const attrs = [...part.trim().matchAll(/\[([\w-]+)(?:="([^"]+)")?\]/g)]
    return attrs.length > 0 && attrs.every(([, name, value]) => {
      const actualValue = row.getAttribute(name)
      return value === undefined ? actualValue !== null : actualValue === value
    })
  }))
  const moreMenu = {
    nodeType: 1, tagName: 'DIV', id: 'claude-more-menu', isConnected: true,
    getAttribute: name => ({ role: 'menu' })[name] ?? null,
    querySelectorAll: selector => matchRows(moreModels, selector),
    querySelector: selector => matchRows(moreModels, selector)[0] ?? null,
    contains: node => node === moreMenu || moreModels.includes(node),
    getBoundingClientRect: () => ({ left: 120, right: 185, top: 40, bottom: 80, width: 65, height: 40 })
  }
  const effortMenu = {
    nodeType: 1, tagName: 'DIV', id: 'claude-effort-menu', isConnected: true,
    getAttribute: name => ({ role: 'menu' })[name] ?? null,
    querySelectorAll: selector => matchRows(effortLevels.map(item => item.node), selector),
    querySelector: selector => matchRows(effortLevels.map(item => item.node), selector)[0] ?? null,
    contains: node => node === effortMenu || effortLevels.some(item => item.node === node),
    getBoundingClientRect: () => ({ left: 250, right: 410, top: 40, bottom: 80, width: 160, height: 40 })
  }
  const mainMenu = {
    nodeType: 1, tagName: 'DIV', id: 'claude-main-menu', isConnected: true,
    getAttribute: name => ({ role: 'menu', 'aria-labelledby': 'claude-trigger' })[name] ?? null,
    querySelectorAll: selector => {
      const toggles = activeModel === 'claude-sonnet-4-6' ? [moreToggle] : [effortToggle, moreToggle]
      return matchRows([...mainModels, ...toggles], selector)
    },
    querySelector: selector => mainMenu.querySelectorAll(selector)[0] ?? null,
    contains: node => node === mainMenu || mainModels.includes(node) || node === effortToggle || node === moreToggle,
    getBoundingClientRect: () => ({ left: 35, right: 245, top: 40, bottom: 120, width: 210, height: 80 })
  }
  const visible = node => {
    if (!node) return false
    if (node === trigger || trigger.childNodes.includes(node)) return true
    if (open && (mainMenu.contains(node) || (node.nodeType === 1 && node.getAttribute?.('aria-hidden') !== 'true'))) {
      if (subMenu === 'more' && moreMenu.contains(node)) return true
      if (subMenu === 'effort' && effortMenu.contains(node)) return true
      if (mainMenu.contains(node)) return true
    }
    return false
  }
  // Ensure inner text spans inside trigger and menu rows count as visible when their parent is visible.
  const allNodesVisible = node => {
    if (!node) return false
    if (node.getAttribute?.('aria-hidden') === 'true' || node.getAttribute?.('role') === 'img') return false
    if (node === trigger || mainMenu.contains(node) || (subMenu === 'more' && moreMenu.contains(node)) || (subMenu === 'effort' && effortMenu.contains(node))) return visible(node)
    return true
  }
  const document = {
    activeElement: trigger,
    getElementById: id => open ? ({
      'claude-main-menu': mainMenu,
      'claude-more-menu': subMenu === 'more' ? moreMenu : null,
      'claude-effort-menu': subMenu === 'effort' ? effortMenu : null
    })[id] ?? null : null,
    elementFromPoint(x) {
      const hitPool = [trigger, ...mainModels, ...(activeModel === 'claude-sonnet-4-6' ? [moreToggle] : [effortToggle, moreToggle]),
        ...(subMenu === 'more' ? moreModels : []), ...(subMenu === 'effort' ? effortLevels.map(item => item.node) : [])]
      nextHit = hitPool.find(node => visible(node) && x >= node.getBoundingClientRect().left && x <= node.getBoundingClientRect().right) ?? null
      return nextHit
    }
  }
  const context = createContext({
    PAGE: CLAUDE_PAGE, document, location: { pathname: '/new' },
    Date: { now: () => now }, setTimeout(callback, delay) { now += delay; queueMicrotask(callback) },
    focusModelCache: null, focusModeChanging: null, focusEditing: null, fileSend: null,
    state: { taskPromptGeneration: 1, programmatic: false, awaitingReplySince: 0, pendingQuestion: false },
    getComposer: () => draft, findStopButton: () => null,
    queryAll: selectors => selectors.includes(rules.triggerSelector) ? [trigger] : [],
    collapse: value => String(value || '').replace(/\s+/g, ' ').trim(),
    controlDisabled: node => node?.getAttribute('aria-disabled') === 'true',
    isVisibleElement: allNodesVisible,
    innerWidth: 1000, innerHeight: 800,
    report(payload) {
      queueMicrotask(() => { void dispatchFocusModelClick(contents, payload.focusModelToken, payload.count, () => true, () => true) })
    }
  })
  for (const name of ['focusModelPickerParts', 'focusVisibleTextNodes', 'focusClaudeMenuPanel', 'focusClaudeSubmenuToggle',
    'focusClaudeRadioOptions', 'focusGeminiModelLabel', 'focusGeminiModelName', 'focusGeminiModelOption', 'focusGeminiModelOptions',
    'focusGeminiEffortParts', 'focusGeminiEffortValue', 'focusGeminiEffortOptions', 'focusModelSettingsOf']) {
    context[name] = actual(name, context)
  }
  const api = {}
  context.focusModelClickPoint = actual('focusModelClickPoint', context)
  for (const name of ['prepareFocusModelClick', 'finishFocusModelClick', 'updateModelSettings']) api[name] = actual(name, context, true)
  context.window = { __cmdTerminalInterceptor: api }
  const contents = {
    getZoomFactor: () => 1,
    executeJavaScript: source => Promise.resolve(new Script(source).runInContext(context)),
    sendInputEvent(event) {
      if (event.type === 'keyDown' && event.keyCode === 'Escape') {
        if (subMenu) {
          clicks.push('dismiss-' + subMenu)
          subMenu = null
          document.activeElement = mainMenu
        } else if (open) {
          clicks.push('dismiss-main')
          open = false
          document.activeElement = trigger
        }
      }
      if (event.type === 'mouseMove' && !requireClick) {
        if (nextHit === moreToggle && subMenu !== 'more') { clicks.push('hover-more'); subMenu = 'more' }
        if (nextHit === effortToggle && subMenu !== 'effort') { clicks.push('hover-effort'); subMenu = 'effort' }
      }
      if (event.type !== 'mouseUp') return
      if (nextHit === trigger) {
        clicks.push('open')
        open = !open
        if (!open) subMenu = null
      } else if (nextHit === moreToggle) {
        clicks.push('click-more')
        subMenu = 'more'
      } else if (nextHit === effortToggle) {
        clicks.push('click-effort')
        subMenu = 'effort'
      } else if ([...mainModels, ...moreModels].includes(nextHit) && nextHit.getAttribute('role') === 'menuitemradio') {
        const id = nextHit.getAttribute('data-model-id')
        clicks.push(id)
        if (!decline) activeModel = id
        open = false
        subMenu = null
        document.activeElement = trigger
      } else if (effortLevels.some(item => item.node === nextHit)) {
        const id = nextHit.getAttribute('data-effort-id')
        clicks.push(id)
        if (!decline) activeEffort = id
        open = false
        subMenu = null
        document.activeElement = trigger
      }
    }
  }
  return {
    context, effortToggle, clicks, draft, read: context.focusModelSettingsOf,
    clickOnly() { requireClick = true },
    declineChange() { decline = true },
    change: (kind, value = null) => api.updateModelSettings(kind, value, context.location.pathname, 'claude-op')
  }
}

test('Claude reads models across main/More-models menus, ignores locked Upgrade items, and reads all 5 Effort levels', async () => {
  const f = claudeFixture()
  const read = await f.change('read')
  assert.equal(read.outcome, 'ok')
  assert.equal(read.settings.model, 'claude-sonnet-5-5')
  assert.deepEqual(Array.from(read.settings.models, item => [item.value, item.label]), [
    ['claude-sonnet-5-5', 'Sonnet 5.5'],
    ['claude-haiku-5-5', 'Haiku 5.5'],
    ['claude-sonnet-5', 'Sonnet 5'],
    ['claude-sonnet-4-6', 'Sonnet 4.6']
  ])
  assert.equal(read.settings.effort, 'medium')
  assert.deepEqual(Array.from(read.settings.efforts, item => [item.value, item.label]), [
    ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['extra', 'Extra'], ['max', 'Max']
  ])
  assert.deepEqual(f.clicks, ['open', 'hover-more', 'hover-effort', 'dismiss-effort', 'dismiss-main'])
  assert.equal(shared.validFocusModelSettings(read.settings), true)
})

test('Claude switches main-menu and More-models models, preserves selection across /new -> /chat, and switches Effort', async () => {
  for (const requireClick of [false, true]) {
    const f = claudeFixture()
    if (requireClick) f.clickOnly()
    assert.equal((await f.change('read')).outcome, 'ok')
    f.clicks.length = 0

    // Switch to Max effort (trigger displays warning icon role="img" which must not break label reading).
    const maxRes = await f.change('effort', 'max')
    assert.equal(maxRes.outcome, 'ok')
    assert.equal(maxRes.settings.effort, 'max')
    assert.equal(f.read().model, 'claude-sonnet-5-5')
    assert.equal(f.read().effort, 'max')
    assert.deepEqual(f.clicks, ['open', requireClick ? 'click-effort' : 'hover-effort', 'max'])

    // Switch to Haiku 5.5 on the main menu.
    f.clicks.length = 0
    const haiku = await f.change('model', 'claude-haiku-5-5')
    assert.equal(haiku.outcome, 'ok')
    assert.equal(haiku.settings.model, 'claude-haiku-5-5')
    assert.deepEqual(f.clicks, ['open', 'claude-haiku-5-5'])

    // Switch to Sonnet 4.6 inside More models (which has no Effort submenu).
    f.clicks.length = 0
    const legacy = await f.change('model', 'claude-sonnet-4-6')
    assert.equal(legacy.outcome, 'ok')
    assert.equal(legacy.settings.model, 'claude-sonnet-4-6')
    assert.equal(legacy.settings.efforts.length, 0)
    assert.equal(legacy.settings.effort, null)
    assert.deepEqual(f.clicks, ['open', requireClick ? 'click-more' : 'hover-more', 'claude-sonnet-4-6'])

    // First send from /new to /chat/<uuid> retains cached models.
    f.context.state.awaitingReplySince = 1
    f.context.location.pathname = '/chat/11111111-1111-4111-8111-111111111111'
    assert.equal(f.read().model, 'claude-sonnet-4-6')
    assert.equal(f.read().models.length, 4)
    assert.equal(f.draft.value, '保留 Claude 草稿')
  }
})

test('Claude rejects locked options and refreshes Effort availability after switching models in FocusChatView', async () => {
  const f = claudeFixture()
  await f.change('read')
  assert.equal((await f.change('model', 'claude-opus-5-5')).reason, 'option-unavailable')
  f.declineChange()
  assert.equal((await f.change('effort', 'extra')).reason, 'selection-unconfirmed')

  const reads = []
  const view = createContext({
    owner: { platformId: 'claude' }, modelSettingsKind: 'claude', visible: true, ready: true, working: false, editingId: null, sending: false,
    sendLock: { current: false }, modelReadAttempted: { current: true }, modelReadAttempts: { current: 1 },
    geminiReadModel: { current: 'claude-sonnet-5-5' }, settingPending: null,
    state: { modelSettingsReady: true, modelSettings: { model: 'claude-haiku-5-5', effort: null, models: [{ value: 'claude-haiku-5-5', label: 'Haiku 5.5' }], efforts: [] } },
    updateModelSettings(kind, value, automatic) { reads.push({ kind, value, automatic }) }
  })
  automaticRead(view).call(view)
  assert.deepEqual(reads, [{ kind: 'read', value: undefined, automatic: true }])
})

test('claude focus view waits for Base UI submenu toggle hit-test readiness before hovering', async () => {
  const f = claudeFixture()
  const rules = f.context.PAGE.focus.modelSettings
  const originalHit = f.context.document.elementFromPoint
  let blockedHits = 2
  f.context.document.elementFromPoint = (x, y) => {
    const menu = f.context.focusModelPickerParts()?.menu
    const more = menu ? f.context.focusClaudeSubmenuToggle(menu, rules.moreModelsLabels) : null
    if (more && blockedHits > 0) {
      const b = more.getBoundingClientRect()
      if (x >= b.left && x < b.right && y >= b.top && y < b.bottom) {
        blockedHits -= 1
        return null
      }
    }
    return originalHit(x, y)
  }
  const res = await f.change('read')
  assert.equal(blockedHits, 0)
  assert.equal(res.outcome, 'ok')
  assert.ok(res.settings.models.length >= 4)
  assert.ok(res.settings.efforts.length > 0)
  assert.ok(res.settings.effort !== null)
  assert.deepEqual(f.clicks, ['open', 'hover-more', 'hover-effort', 'dismiss-effort', 'dismiss-main'])
})

test('claude focus view dismisses an overlapping sibling submenu so effort remains readable', async () => {
  const f = claudeFixture()
  const rules = f.context.PAGE.focus.modelSettings
  const originalHit = f.context.document.elementFromPoint
  f.context.document.elementFromPoint = (x, y) => {
    const menu = f.context.focusModelPickerParts()?.menu
    const more = menu ? f.context.focusClaudeSubmenuToggle(menu, rules.moreModelsLabels) : null
    const effort = menu ? f.context.focusClaudeSubmenuToggle(menu, rules.effortMenu.toggleLabels) : null
    const morePanel = more ? f.context.focusClaudeMenuPanel(more) : null
    if (morePanel && effort) {
      const b = effort.getBoundingClientRect()
      if (x >= b.left && x < b.right && y >= b.top && y < b.bottom) return morePanel
    }
    return originalHit(x, y)
  }
  const res = await f.change('read')
  assert.equal(res.outcome, 'ok')
  assert.ok(res.settings.models.length >= 4)
  assert.ok(res.settings.efforts.length > 0)
  assert.ok(f.clicks.includes('hover-more'))
  assert.ok(f.clicks.includes('hover-effort'))
})

test('claude focus view scrolls offscreen submenu toggles into view before dispatching hover', async () => {
  const f = claudeFixture()
  const { effortToggle } = f
  let scrolled = null
  const originalRect = effortToggle.getBoundingClientRect.bind(effortToggle)
  effortToggle.getBoundingClientRect = () => scrolled ? originalRect() : { ...originalRect(), top: 960, bottom: 980 }
  effortToggle.scrollIntoView = options => { scrolled = options }
  const res = await f.change('read')
  assert.deepEqual(structuredClone(scrolled), { block: 'nearest', inline: 'nearest', behavior: 'instant' })
  assert.equal(res.outcome, 'ok')
  assert.ok(res.settings.efforts.length > 0)
})

test('claude submenu failure returns allowlisted sub-step diagnostics across interceptor and embed', async () => {
  const f = claudeFixture()
  const rules = f.context.PAGE.focus.modelSettings
  const originalHit = f.context.document.elementFromPoint
  f.context.document.elementFromPoint = (x, y) => {
    const menu = f.context.focusModelPickerParts()?.menu
    const effort = menu ? f.context.focusClaudeSubmenuToggle(menu, rules.effortMenu.toggleLabels) : null
    if (effort) {
      const b = effort.getBoundingClientRect()
      if (x >= b.left && x < b.right && y >= b.top && y < b.bottom) return null
    }
    return originalHit(x, y)
  }
  const failed = await f.change('read')
  assert.equal(failed.outcome, 'unknown')
  assert.equal(failed.reason, 'menu-unavailable')
  assert.equal(failed.diagnostic?.stage, 'open')
  assert.equal(failed.diagnostic?.target, 'effort-menu')
  assert.equal(failed.diagnostic?.detail, 'hit-test-missed')
  assert.ok(failed.diagnostic?.settleMs >= 500)
  assert.ok(failed.diagnostic?.stepCount >= 2)

  const view = {}
  const embedContext = createContext({
    URL, Promise, setTimeout, clearTimeout,
    BrowserWindow: { getFocusedWindow: () => ({ contentView: { children: [view] } }) },
    validFocusModelSettings: shared.validFocusModelSettings,
    validFocusModelSettingDiagnostic: shared.validFocusModelSettingDiagnostic,
    dispatchFocusModelClick: () => {}
  })
  const updateEmbed = actual('updateFocusModelSettings', embedContext, true, '../src/main/embed.ts')
  const sanitized = await updateEmbed.call({
    platform: { id: 'claude', page: { focus: { modelSettings: rules } } },
    view, focusEditToken: null, focusModelNativeClick: null,
    focusPage: () => ({
      isDestroyed: () => false,
      getURL: () => 'https://claude.ai/chat/123',
      executeJavaScript: async () => ({
        outcome: 'unknown', reason: 'menu-unavailable',
        settings: { model: 'claude-sonnet-4-6', effort: null, models: [{ value: 'claude-sonnet-4-6', label: 'Sonnet 4.6' }], efforts: [] },
        diagnostic: { stage: 'open', target: 'effort-menu', detail: 'hit-test-missed', stepCount: 3, settleMs: 520, extra: 'drop-me' }
      })
    })
  }, { kind: 'read' }, 'embed-diag-op', () => true)
  assert.deepEqual(structuredClone(sanitized.diagnostic), { stage: 'open', target: 'effort-menu', detail: 'hit-test-missed', stepCount: 3, settleMs: 520 })
})

test('validFocusModelSettingDiagnostic and clipped targets report structured non-PII layout geometry', async () => {
  const checked = shared.validFocusModelSettingDiagnostic({
    stage: 'open', target: 'more-models', detail: 'target-offscreen', stepCount: 3, settleMs: 910,
    clipAxis: 'y', clipOverflowX: 'hidden', clipOverflowY: 'hidden', clipRole: 'group',
    clipAttr: 'picker-view', clipDepth: 2, clipScrollable: false, clipTransitionsReady: true,
    targetLeft: 10, targetTop: 320, targetRight: 230, targetBottom: 356,
    clipLeft: 10, clipTop: 100, clipRight: 230, clipBottom: 240,
    clipScrollTop: 0, clipScrollHeight: 420, clipClientHeight: 140,
    viewportWidth: 1280, viewportHeight: 720,
    extraText: 'secret prompt'
  })
  assert.deepEqual(structuredClone(checked), {
    stage: 'open', target: 'more-models', detail: 'target-offscreen', stepCount: 3, settleMs: 910,
    clipAxis: 'y', clipOverflowX: 'hidden', clipOverflowY: 'hidden', clipRole: 'group',
    clipAttr: 'picker-view', clipDepth: 2, clipScrollable: false, clipTransitionsReady: true,
    targetLeft: 10, targetTop: 320, targetRight: 230, targetBottom: 356,
    clipLeft: 10, clipTop: 100, clipRight: 230, clipBottom: 240,
    clipScrollTop: 0, clipScrollHeight: 420, clipClientHeight: 140,
    viewportWidth: 1280, viewportHeight: 720
  })

  const rejected = shared.validFocusModelSettingDiagnostic({
    clipAxis: 'diagonal', clipOverflowY: 'arbitrary', clipAttr: 'class-name',
    clipDepth: 99, targetTop: 99_999, clipScrollTop: -5, hitRelation: 'user-text'
  })
  assert.equal(rejected, undefined)

  const menuNode = {
    isConnected: true, parentElement: null,
    getAttribute: key => key === 'role' ? 'menu' : null,
    contains: node => node === pickerView || node === row || node === menuNode,
    getBoundingClientRect: () => ({ left: 10, top: 60, width: 220, height: 320, right: 230, bottom: 380 })
  }
  const pickerView = {
    isConnected: true, parentElement: menuNode, scrollTop: 0, scrollHeight: 400, clientHeight: 140,
    scrollLeft: 0, scrollWidth: 220, clientWidth: 220,
    getAttribute: key => ({ role: 'group', 'data-model-picker-view': 'advanced', 'data-transitions-ready': '', 'data-reduced-motion': '' })[key] ?? null,
    contains: node => node === row || node === pickerView,
    getBoundingClientRect: () => ({ left: 10, top: 100, width: 220, height: 140, right: 230, bottom: 240 })
  }
  const row = {
    isConnected: true, parentElement: pickerView,
    getAttribute: key => key === 'role' ? 'menuitem' : null,
    closest: selector => selector.includes('[role="menu"]') ? menuNode : null,
    contains: node => node === row,
    getBoundingClientRect: () => ({ left: 10, top: 320, width: 220, height: 36, right: 230, bottom: 356 })
  }
  let currentHit = null
  const clickContext = createContext({
    innerWidth: 1280, innerHeight: 720,
    document: { body: {}, documentElement: {}, elementFromPoint: () => currentHit },
    isVisibleElement: () => true, controlDisabled: () => false,
    getComputedStyle: node => node === pickerView
      ? { overflowX: 'hidden', overflowY: 'hidden', direction: 'ltr', position: 'relative' }
      : { overflowX: 'visible', overflowY: 'visible', direction: 'ltr', position: 'static' }
  })
  const clickPoint = actual('focusModelClickPoint', clickContext)
  const clipped = clickPoint(row)
  assert.equal(clipped.ok, false)
  assert.equal(clipped.detail, 'target-offscreen')
  assert.equal(clipped.scrollable, false)
  assert.deepEqual(structuredClone(clipped.diagInfo), {
    clipAxis: 'y', clipScrollable: false, clipOverflowX: 'hidden', clipOverflowY: 'hidden',
    clipRole: 'group', clipAttr: 'picker-view', clipDepth: 1,
    clipTransitionsReady: true, clipReducedMotion: true,
    targetLeft: 10, targetTop: 320, targetRight: 230, targetBottom: 356,
    clipLeft: 10, clipTop: 100, clipRight: 230, clipBottom: 240,
    clipScrollTop: 0, clipScrollHeight: 400, clipClientHeight: 140,
    clipScrollLeft: 0, clipScrollWidth: 220, clipClientWidth: 220,
    viewportWidth: 1280, viewportHeight: 720
  })

  row.getBoundingClientRect = () => ({ left: 10, top: 180, width: 220, height: 36, right: 230, bottom: 216 })
  currentHit = null
  const missedNull = clickPoint(row)
  assert.equal(missedNull.ok, false)
  assert.equal(missedNull.detail, 'hit-test-missed')
  assert.equal(missedNull.diagInfo?.hitRelation, 'null')

  currentHit = {
    getAttribute: key => key === 'role' ? 'menu' : null,
    getBoundingClientRect: () => ({ left: 10, top: 60, width: 220, height: 320, right: 230, bottom: 380 }),
    contains: node => node === row
  }
  const missedAncestor = clickPoint(row)
  assert.equal(missedAncestor.diagInfo?.hitRelation, 'ancestor')
  assert.equal(missedAncestor.diagInfo?.hitRole, 'menu')
})

test('ChatGPT 2026-12-24 mutually exclusive simple/advanced views read, switch, preserve caches, and fail closed', async () => {
  let open = false, view = 'simple', legacyOpen = false, model = '默认', effort = 'none', now = 0, step = 0
  let sliderRange = '4', sliderNow = '0', declineModelClick = false, hideViewToggle = false, emptyAdvanced = false
  const rules = CHATGPT_PAGE.focus.modelSettings
  const composer = { draft: 'keep draft' }, clicks = []
  const textLeaf = value => ({ nodeType: 3, nodeValue: value })
  const makeNode = (attributes = {}, box = [0, 0, 0, 0], visible = () => true, children = []) => ({
    nodeType: 1, id: attributes.id || '', isConnected: true, visible, childNodes: children,
    get textContent() { return children.map(c => c.nodeType === 3 ? c.nodeValue : c.textContent).join('') },
    getAttribute(key) { return attributes[key] ?? null },
    contains(other) { return this === other || children.some(c => c.nodeType === 1 && c.contains(other)) },
    closest(selector) {
      if (selector.includes('aria-hidden') && !this.visible()) return {}
      return null
    },
    matches(selector) { return selector === '.sr-only' && attributes.class === 'sr-only' },
    querySelector(selector) {
      if (selector === rules.modelLabelRootSelector) return children.find(c => c.nodeType === 1 && c.getAttribute('data-menu-row-content') !== null) || null
      if (selector === rules.selectionLabelSelector) return children.find(c => c.nodeType === 1 && c.getAttribute('data-model-selection-label') !== null) || null
      return null
    },
    querySelectorAll() { return [] },
    getBoundingClientRect() { return { left: box[0], top: box[1], width: box[2], height: box[3], right: box[0] + box[2], bottom: box[1] + box[3] } }
  })
  const radioRow = (label, box, isVisible = () => open && view === 'advanced') => {
    const labelSpan = makeNode({}, box, isVisible, [textLeaf(label)])
    const rowContent = makeNode({ 'data-menu-row-content': '' }, box, isVisible, [labelSpan])
    const row = makeNode({ role: 'menuitemradio' }, box, isVisible, [rowContent])
    row.getAttribute = key => key === 'role' ? 'menuitemradio' : key === 'aria-checked' ? String(model === label) : null
    return row
  }
  const trigger = makeNode({ id: 'chatgpt-trigger' }, [10, 10, 160, 32], () => true)
  trigger.getAttribute = key => ({
    'aria-haspopup': 'menu',
    'aria-expanded': String(open),
    'aria-controls': open ? 'chatgpt-root-menu' : null,
    [rules.effortAttribute]: effort
  })[key] ?? null
  const selLabel = makeNode({ 'data-model-selection-label': '' }, [20, 75, 120, 20], () => open && view === 'simple', [])
  Object.defineProperty(selLabel, 'textContent', {
    // Non-explicit default preset displays an inline label that does not match "默认".
    get: () => model === '默认' ? 'ChatGPT' : model.replace(/^GPT[- ]+/i, '')
  })
  const viewToggle = makeNode({}, [10, 70, 240, 32], () => open && view === 'simple', [selLabel])
  const effortHeader = makeNode({}, [10, 66, 240, 36], () => open && view === 'simple')
  effortHeader.getAttribute = key => key === 'data-explicit-model' ? String(model !== '默认') : null
  const viewNode = makeNode({}, [10, 60, 250, 200], () => open)
  viewNode.getAttribute = key => key === 'data-model-picker-view' ? view : null
  const modelList = makeNode({}, [10, 66, 240, 180], () => open && view === 'advanced')
  const mainRadios = [
    radioRow('默认', [10, 70, 240, 30]),
    radioRow('GPT-6.3 Astra', [10, 102, 240, 30]),
    radioRow('GPT-6.2 Sol', [10, 134, 240, 30]),
    radioRow('GPT-6.1 Terra', [10, 166, 240, 30])
  ]
  const legacyToggle = makeNode({ id: 'legacy-toggle' }, [10, 198, 240, 30], () => open && view === 'advanced', [textLeaf('旧版模型')])
  legacyToggle.getAttribute = key => ({
    id: 'legacy-toggle', role: 'menuitem', 'aria-haspopup': 'menu',
    'aria-expanded': String(legacyOpen), 'aria-controls': legacyOpen ? 'legacy-menu' : null
  })[key] ?? null
  modelList.querySelectorAll = selector => selector === rules.submenuToggleSelector && view === 'advanced' && !emptyAdvanced ? [legacyToggle] : []
  const legacyRadios = [radioRow('GPT-6.1 Sol', [260, 198, 220, 30], () => open && legacyOpen)]
  const legacyMenu = makeNode({ id: 'legacy-menu', role: 'menu' }, [255, 190, 230, 50], () => open && legacyOpen)
  legacyMenu.getAttribute = key => key === 'role' ? 'menu' : key === 'aria-labelledby' ? 'legacy-toggle' : null
  legacyMenu.querySelectorAll = selector => selector === rules.modelSelector ? legacyRadios : []
  const hiddenRange = makeNode({ role: 'slider', 'aria-hidden': 'true' }, [0, 0, 0, 0], () => false)
  hiddenRange.getAttribute = key => ({ role: 'slider', 'aria-valuemin': '0', 'aria-valuemax': sliderRange, 'aria-valuenow': sliderNow, 'aria-hidden': 'true' })[key] ?? null
  const makeTicks = count => Array.from({ length: count }, (_, i) => {
    const tick = makeNode({ 'data-selected': String(i <= Number(sliderNow)) }, [30 + i * 40, 145, 20, 14], () => open && view === 'simple')
    tick.getAttribute = key => key === 'data-selected' ? String(i <= Number(sliderNow)) : null
    return tick
  })
  const slider = makeNode({}, [10, 135, 240, 32], () => open && view === 'simple', [hiddenRange])
  slider.querySelector = selector => selector === '[role="slider"]' ? hiddenRange : null
  slider.querySelectorAll = selector => selector === rules.sliderTickSelector ? makeTicks(Number(sliderRange) + 1) : []
  const rootMenu = makeNode({ id: 'chatgpt-root-menu', role: 'menu' }, [10, 60, 250, 200], () => open)
  rootMenu.getAttribute = key => key === 'role' ? 'menu' : key === 'aria-labelledby' ? 'chatgpt-trigger' : null
  // Strictly unmount the inactive view from querySelector / querySelectorAll.
  rootMenu.querySelector = selector => {
    if (selector === '[data-model-picker-view]') return viewNode
    if (selector === '[data-explicit-model]') return view === 'simple' ? effortHeader : null
    if (selector === '[data-model-picker-list]') return view === 'advanced' ? modelList : null
    if (selector === rules.sliderSelector) return view === 'simple' ? slider : null
    return null
  }
  rootMenu.querySelectorAll = selector => {
    if (selector === rules.viewToggleSelector) return view === 'simple' && !hideViewToggle ? [viewToggle] : []
    if (selector === rules.modelSelector) return view === 'advanced' && !emptyAdvanced ? mainRadios : []
    if (selector === rules.submenuToggleSelector) return view === 'advanced' && !emptyAdvanced ? [legacyToggle] : []
    return []
  }
  let hit = null
  const context = createContext({
    PAGE: CHATGPT_PAGE, location: { pathname: '/' }, Date: { now: () => now },
    focusModeChanging: null, focusModelCache: null, focusEditing: null, fileSend: null,
    state: { taskPromptGeneration: 1, programmatic: false, awaitingReplySince: 0, pendingQuestion: false },
    getComposer: () => composer, findStopButton: () => null,
    queryAll: selectors => selectors.some(s => s.includes('button')) ? [trigger] : [],
    isVisibleElement: el => !!el?.isConnected && el.visible(), controlDisabled: () => false,
    collapse: value => String(value || '').replace(/\s+/g, ' ').trim(),
    innerWidth: 1000, innerHeight: 800, getComputedStyle: () => ({ direction: 'ltr' }),
    document: {
      getElementById: id => id === 'chatgpt-root-menu' && open ? rootMenu : id === 'legacy-menu' && open && legacyOpen ? legacyMenu : null,
      elementFromPoint(x, y) {
        const candidates = view === 'simple'
          ? [trigger, ...(hideViewToggle ? [] : [viewToggle]), slider]
          : [trigger, ...(emptyAdvanced ? [] : mainRadios), ...(emptyAdvanced ? [] : [legacyToggle]), ...(legacyOpen ? legacyRadios : [])]
        hit = candidates.find(item => {
          const b = item.getBoundingClientRect()
          return item.visible() && x >= b.left && x < b.right && y >= b.top && y < b.bottom
        }) ?? null
        return hit
      }
    },
    setTimeout(callback, delay) { now += delay; queueMicrotask(callback) },
    report(payload) {
      if (payload.count !== step + 1) return
      step = payload.count
      queueMicrotask(() => { void dispatchFocusModelClick(contents, payload.focusModelToken, payload.count, () => true, () => true) })
    }
  })
  for (const name of ['focusAsciiModelValue', 'focusChatgptModelLabel', 'focusChatgptModelOptions', 'focusChatgptSubmenuParts',
    'focusChatgptSelectionLabelModel', 'focusChatgptEffortLabel', 'focusChatgptSliderRange',
    'focusModelPickerParts', 'focusModelSettingsOf', 'clearFallbackMarkdown']) context[name] = actual(name, context)
  const api = {}
  context.focusModelClickPoint = actual('focusModelClickPoint', context)
  for (const name of ['prepareFocusModelClick', 'finishFocusModelClick', 'updateModelSettings']) api[name] = actual(name, context, true)
  context.window = { __cmdTerminalInterceptor: api }
  const contents = {
    getZoomFactor: () => 1,
    executeJavaScript: source => Promise.resolve(new Script(source).runInContext(context)),
    sendInputEvent(event) {
      if (event.type === 'keyDown' && event.keyCode === 'Escape') { clicks.push('dismiss-legacy'); legacyOpen = false; return }
      if (event.type === 'mouseMove' && hit === legacyToggle) { clicks.push('hover-legacy'); legacyOpen = true; return }
      if (event.type !== 'mouseUp') return
      if (hit === trigger) {
        clicks.push(open ? 'close' : 'open')
        open = !open; legacyOpen = false
        if (open) view = 'simple'
      } else if (hit === viewToggle) {
        clicks.push('toggle-advanced')
        view = 'advanced'
      } else if (mainRadios.includes(hit)) {
        const nextModel = hit.querySelector(rules.modelLabelRootSelector).textContent
        clicks.push('pick:' + nextModel)
        if (!declineModelClick) {
          model = nextModel
          sliderRange = model === 'GPT-6.2 Sol' ? '3' : '4'
          sliderNow = model === 'GPT-6.2 Sol' ? '0' : '1'
          effort = model === 'GPT-6.2 Sol' ? 'none' : 'medium'
        }
        view = 'simple'
      } else if (legacyRadios.includes(hit)) {
        const nextModel = context.focusChatgptModelLabel(hit, rules)
        clicks.push('pick:' + nextModel)
        model = nextModel
        legacyOpen = false; view = 'simple'
        sliderRange = '4'; sliderNow = '2'; effort = 'high'
      } else if (hit === slider) {
        const ticks = slider.querySelectorAll(rules.sliderTickSelector)
        const idx = ticks.findIndex(t => { const b = t.getBoundingClientRect(); return event.x >= b.left && event.x <= b.right })
        clicks.push('slider:' + idx)
        if (idx >= 0) {
          sliderNow = String(idx)
          effort = idx === 0 ? (model === 'GPT-6.1 Terra' ? 'low' : 'none') : ['none', 'medium', 'high', 'xhigh', 'max'][idx]
        }
      }
    }
  }
  const run = (kind, value = null) => { step = 0; return api.updateModelSettings(kind, value, '/', 'mut-ex-op') }
  const defaultValue = 'u8:e9bb98e8aea4'

  // 1. Read opens simple -> toggles to advanced -> reads main + legacy -> keeps 0..4 effort from simple.
  const initial = await run('read')
  assert.equal(initial.outcome, 'ok')
  assert.equal(initial.settings.model, defaultValue)
  assert.equal(initial.settings.effort, 'none')
  assert.deepEqual(Array.from(initial.settings.models, m => m.label), ['默认', 'GPT-6.3 Astra', 'GPT-6.2 Sol', 'GPT-6.1 Terra', 'GPT-6.1 Sol'])
  assert.deepEqual(Array.from(initial.settings.efforts, e => e.value), ['none', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(clicks, ['open', 'toggle-advanced', 'hover-legacy', 'dismiss-legacy', 'close'])
  assert.equal(open, false)
  assert.equal(shared.validFocusModelSettings(initial.settings), true)

  // 2. Switching effort in simple view preserves cached models and current default model.
  clicks.length = 0
  const med = await run('effort', 'medium')
  assert.equal(med.outcome, 'ok')
  assert.equal(med.settings.model, defaultValue)
  assert.equal(med.settings.effort, 'medium')
  assert.equal(med.settings.models.length, 5)
  assert.deepEqual(clicks, ['open', 'slider:1', 'close'])

  // 3. Switching to GPT-6.2 Sol toggles to advanced, flips back to simple (0..3, pos 0 = none), confirms via selection label.
  clicks.length = 0
  const sol = await run('model', 'GPT-6.2 Sol')
  assert.equal(sol.outcome, 'ok')
  assert.equal(sol.settings.model, 'GPT-6.2 Sol')
  assert.equal(sol.settings.effort, 'none')
  assert.deepEqual(Array.from(sol.settings.efforts, e => e.value), ['none', 'medium', 'high', 'xhigh'])
  assert.deepEqual(clicks, ['open', 'toggle-advanced', 'pick:GPT-6.2 Sol', 'close'])

  // 4. Switching to GPT-6.1 Terra resets pos0 to low on 0..4 slider and confirms selection.
  const terra = await run('model', 'GPT-6.1 Terra')
  assert.equal(terra.outcome, 'ok')
  assert.equal(terra.settings.model, 'GPT-6.1 Terra')
  assert.equal(terra.settings.effort, 'medium')
  assert.deepEqual(Array.from(terra.settings.efforts, e => e.value), ['low', 'medium', 'high', 'xhigh', 'max'])
  const terraLow = await run('effort', 'low')
  assert.equal(terraLow.outcome, 'ok')
  assert.equal(terraLow.settings.effort, 'low')

  // 5. Rejected click on GPT-6.2 Sol that returns to simple with GPT-6.1 Terra still shown fails closed.
  declineModelClick = true
  const rejected = await run('model', 'GPT-6.2 Sol')
  assert.equal(rejected.outcome, 'unknown')
  assert.equal(rejected.reason, 'selection-unconfirmed')
  declineModelClick = false

  // 6. Switching back to 默认 (explicit flips true -> false with inline label "ChatGPT") confirms cleanly.
  const backDefault = await run('model', defaultValue)
  assert.equal(backDefault.outcome, 'ok')
  assert.equal(backDefault.settings.model, defaultValue)
  assert.equal(backDefault.settings.effort, 'medium')

  // 7. Switching to legacy model GPT-6.1 Sol and refreshing keeps selection + efforts.
  const legacyPick = await run('model', 'GPT-6.1 Sol')
  assert.equal(legacyPick.outcome, 'ok')
  assert.equal(legacyPick.settings.model, 'GPT-6.1 Sol')
  assert.equal(legacyPick.settings.effort, 'high')
  const legacyRefresh = await run('read')
  assert.equal(legacyRefresh.outcome, 'ok')
  assert.equal(legacyRefresh.settings.model, 'GPT-6.1 Sol')
  assert.equal(legacyRefresh.settings.effort, 'high')

  // 8. Missing view toggle fails closed with model-options-missing.
  hideViewToggle = true
  const noToggle = await run('read')
  assert.equal(noToggle.outcome, 'unavailable')
  assert.equal(noToggle.reason, 'model-options-missing')
  hideViewToggle = false

  // 9. Empty advanced list after toggling still reports model-options-missing.
  emptyAdvanced = true
  const emptyList = await run('read')
  assert.equal(emptyList.outcome, 'unavailable')
  assert.equal(emptyList.reason, 'model-options-missing')
  emptyAdvanced = false
  assert.equal(composer.draft, 'keep draft')
})

test('ChatGPT switching from explicit model to uncached inline default confirms the explicit true->false transition', async () => {
  let open = false, view = 'simple', model = 'GPT-6.2 Sol', effort = 'medium', now = 0, step = 0
  const rules = CHATGPT_PAGE.focus.modelSettings
  const textLeaf = value => ({ nodeType: 3, nodeValue: value })
  const makeNode = (attributes = {}, box = [0, 0, 0, 0], visible = () => true, children = []) => ({
    nodeType: 1, id: attributes.id || '', isConnected: true, visible, childNodes: children,
    get textContent() { return children.map(c => c.nodeType === 3 ? c.nodeValue : c.textContent).join('') },
    getAttribute(key) { return attributes[key] ?? null },
    contains(other) { return this === other || children.some(c => c.nodeType === 1 && c.contains(other)) },
    closest(selector) { return selector.includes('aria-hidden') && !this.visible() ? {} : null },
    matches() { return false },
    querySelector(selector) {
      if (selector === rules.modelLabelRootSelector) return children.find(c => c.nodeType === 1 && c.getAttribute('data-menu-row-content') !== null) || null
      if (selector === rules.selectionLabelSelector) return children.find(c => c.nodeType === 1 && c.getAttribute('data-model-selection-label') !== null) || null
      return null
    },
    querySelectorAll() { return [] },
    getBoundingClientRect() { return { left: box[0], top: box[1], width: box[2], height: box[3], right: box[0] + box[2], bottom: box[1] + box[3] } }
  })
  const radioRow = (label, box) => {
    const rowContent = makeNode({ 'data-menu-row-content': '' }, box, () => open && view === 'advanced', [makeNode({}, box, () => open && view === 'advanced', [textLeaf(label)])])
    const row = makeNode({ role: 'menuitemradio' }, box, () => open && view === 'advanced', [rowContent])
    row.getAttribute = key => key === 'role' ? 'menuitemradio' : key === 'aria-checked' ? String(model === label) : null
    return row
  }
  const trigger = makeNode({ id: 't' }, [10, 10, 160, 32], () => true)
  trigger.getAttribute = key => ({ 'aria-haspopup': 'menu', 'aria-expanded': String(open), 'aria-controls': open ? 'm' : null, [rules.effortAttribute]: effort })[key] ?? null
  const selLabel = makeNode({ 'data-model-selection-label': '' }, [20, 75, 120, 20], () => open && view === 'simple', [])
  Object.defineProperty(selLabel, 'textContent', { get: () => model === '默认' ? 'ChatGPT' : model.replace(/^GPT[- ]+/i, '') })
  const viewToggle = makeNode({}, [10, 70, 240, 32], () => open && view === 'simple', [selLabel])
  const effortHeader = makeNode({}, [10, 66, 240, 36], () => open && view === 'simple')
  effortHeader.getAttribute = key => key === 'data-explicit-model' ? String(model !== '默认') : null
  const viewNode = makeNode({}, [10, 60, 250, 200], () => open)
  viewNode.getAttribute = key => key === 'data-model-picker-view' ? view : null
  const modelList = makeNode({}, [10, 66, 240, 120], () => open && view === 'advanced')
  const mainRadios = [radioRow('默认', [10, 70, 240, 30]), radioRow('GPT-6.2 Sol', [10, 102, 240, 30])]
  const hiddenRange = makeNode({ role: 'slider', 'aria-hidden': 'true' }, [0, 0, 0, 0], () => false)
  hiddenRange.getAttribute = key => ({ role: 'slider', 'aria-valuemin': '0', 'aria-valuemax': '4', 'aria-valuenow': '1', 'aria-hidden': 'true' })[key] ?? null
  const slider = makeNode({}, [10, 135, 240, 32], () => open && view === 'simple', [hiddenRange])
  slider.querySelector = selector => selector === '[role="slider"]' ? hiddenRange : null
  const rootMenu = makeNode({ id: 'm', role: 'menu' }, [10, 60, 250, 200], () => open)
  rootMenu.getAttribute = key => key === 'role' ? 'menu' : key === 'aria-labelledby' ? 't' : null
  rootMenu.querySelector = selector => ({ '[data-model-picker-view]': viewNode, '[data-explicit-model]': view === 'simple' ? effortHeader : null,
    '[data-model-picker-list]': view === 'advanced' ? modelList : null, [rules.sliderSelector]: view === 'simple' ? slider : null })[selector] ?? null
  rootMenu.querySelectorAll = selector => selector === rules.viewToggleSelector && view === 'simple' ? [viewToggle] :
    selector === rules.modelSelector && view === 'advanced' ? mainRadios : []
  let hit = null
  const context = createContext({
    PAGE: CHATGPT_PAGE, location: { pathname: '/' }, Date: { now: () => now },
    focusModeChanging: null, focusModelCache: null, focusEditing: null, fileSend: null,
    state: { taskPromptGeneration: 1, programmatic: false, awaitingReplySince: 0, pendingQuestion: false },
    getComposer: () => ({}), findStopButton: () => null,
    queryAll: () => [trigger], isVisibleElement: el => !!el?.isConnected && el.visible(), controlDisabled: () => false,
    collapse: value => String(value || '').replace(/\s+/g, ' ').trim(),
    innerWidth: 1000, innerHeight: 800, getComputedStyle: () => ({ direction: 'ltr' }),
    document: {
      getElementById: id => id === 'm' && open ? rootMenu : null,
      elementFromPoint(x, y) {
        const candidates = view === 'simple' ? [trigger, viewToggle, slider] : [trigger, ...mainRadios]
        hit = candidates.find(item => { const b = item.getBoundingClientRect(); return item.visible() && x >= b.left && x < b.right && y >= b.top && y < b.bottom }) ?? null
        return hit
      }
    },
    setTimeout(callback, delay) { now += delay; queueMicrotask(callback) },
    report(payload) {
      if (payload.count !== step + 1) return
      step = payload.count
      queueMicrotask(() => { void dispatchFocusModelClick(contents, payload.focusModelToken, payload.count, () => true, () => true) })
    }
  })
  for (const name of ['focusAsciiModelValue', 'focusChatgptModelLabel', 'focusChatgptModelOptions', 'focusChatgptSubmenuParts',
    'focusChatgptSelectionLabelModel', 'focusChatgptEffortLabel', 'focusChatgptSliderRange',
    'focusModelPickerParts', 'focusModelSettingsOf', 'clearFallbackMarkdown']) context[name] = actual(name, context)
  const api = {}
  context.focusModelClickPoint = actual('focusModelClickPoint', context)
  for (const name of ['prepareFocusModelClick', 'finishFocusModelClick', 'updateModelSettings']) api[name] = actual(name, context, true)
  context.window = { __cmdTerminalInterceptor: api }
  const contents = {
    getZoomFactor: () => 1,
    executeJavaScript: source => Promise.resolve(new Script(source).runInContext(context)),
    sendInputEvent(event) {
      if (event.type !== 'mouseUp') return
      if (hit === trigger) { open = !open; if (open) view = 'simple' }
      else if (hit === viewToggle) view = 'advanced'
      else if (mainRadios.includes(hit)) { model = hit.querySelector(rules.modelLabelRootSelector).textContent; view = 'simple' }
    }
  }
  const run = (kind, value = null) => { step = 0; return api.updateModelSettings(kind, value, '/', 'inline-op') }
  const first = await run('read')
  assert.equal(first.outcome, 'ok')
  assert.equal(first.settings.model, 'GPT-6.2 Sol')
  const switched = await run('model', 'u8:e9bb98e8aea4')
  assert.equal(switched.outcome, 'ok')
  assert.equal(switched.settings.model, 'u8:e9bb98e8aea4')
  assert.equal(context.focusModelSettingsOf().model, 'u8:e9bb98e8aea4')
})
