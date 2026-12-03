/** User-run Gemini model menu discovery. Open the task and chat menus by hand. */
const { app, BrowserWindow, Menu, session } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ORIGIN = 'https://gemini.google.com'
const start = new URL(process.env.PROBE_START_URL || ORIGIN + '/app?hl=zh-CN')
if (start.origin !== ORIGIN || start.username || start.password) throw new Error('PROBE_START_URL 必须是 Gemini 同源页面。')

// Match the application's existing profile order without loading its main process.
const profiles = ['Web2Term', 'gpt-web-to-codex-terminal', 'GPT Web to Codex Terminal'].map(name => path.join(app.getPath('appData'), name))
const profile = process.env.PROBE_USER_DATA || profiles.find(root => fs.existsSync(path.join(root, 'conversations.db'))) || profiles.find(root => fs.existsSync(root))
if (!profile || !fs.existsSync(profile)) throw new Error('未找到 Web2Term 登录目录。可用 PROBE_USER_DATA 指定现有目录。')
app.setPath('userData', profile)
app.setPath('sessionData', profile)

const directory = path.join(app.getPath('temp'), 'gpt-login-diag')
const logFile = path.join(directory, `gemini-model-settings-${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}.log`)
fs.mkdirSync(directory, { recursive: true })
let bytes = 0, sequence = 0
function log(event, details = {}) {
  const line = JSON.stringify({ at: new Date().toISOString(), event, ...details }) + '\n'
  if (event === 'SNAPSHOT' && bytes >= 6 * 1024 * 1024) return
  fs.appendFileSync(logFile, line, 'utf8')
  bytes += Buffer.byteLength(line)
}

/** Self-contained DOM reader. Only approved labels and bounded structure leave the page. */
function inspectGeminiModelMenu() {
  if (location.origin !== 'https://gemini.google.com') return null
  const EDITOR = 'textarea, input, [contenteditable], [role="textbox"]'
  const EXCLUDED = 'user-query, model-response, message-content, thinking-overlay, nav, aside, [role="navigation"]'
  const CONTROL = 'button, [role="button"], [role="combobox"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [role="radio"], [aria-haspopup]'
  const MENU_ROLES = '[role="menu"], [role="listbox"]'
  const POPUP = MENU_ROLES + ', [role="radiogroup"], .mat-mdc-menu-panel, .mat-menu-panel, [popover]:popover-open'
  // These selectors mirror the v0.1.255 adapter. Broader discovery below shows what they miss.
  const COMPOSERS = ['div.ql-editor[contenteditable="true"]', 'rich-textarea div[contenteditable="true"]', 'div[contenteditable="true"]']
  const SCOPE = 'input-area, fieldset.input-area-fieldset'
  const PICKER_ID = ':is([data-test-id="bard-mode-menu-button"], [data-testid="bard-mode-menu-button"])'
  const TRIGGER = ':is(button, [role="button"])' + PICKER_ID + ', ' + PICKER_ID + ' button[aria-haspopup]'
  const OPTION_PREFIX = 'bard-mode-option-'
  const OPTION = ':is(gem-menu-item[role="menuitemradio"], button):is([data-test-id^="bard-mode-option-"], [data-testid^="bard-mode-option-"])'
  const TRIGGER_LABEL = '[data-test-id="logo-pill-label-container"] .picker-primary-text'
  const OPTION_LABEL = 'gem-menu-item-content .sublabel'
  const MODE = {
    task: { labels: /^(?:任务|任務|tasks?)$/i, placeholder: /^(?:描述任务|描述任務|describe a task)$/i },
    chat: { labels: /^(?:对话|對話|聊天|chat)$/i, placeholder: /^(?:问问\s?Gemini|詢問 Gemini|ask Gemini|message Gemini)$/i }
  }
  const LABEL = /^(?:快速解答|日常帮助|深度研究|代码与分析|高难任务|思考等级|思考强度|选择模型|切换模型|当前模型|低|中|高|深度适中|超级详尽|自动|新|升级|快速|思考|专业版|quick answer(?:s)?|everyday help|deep research|code and analysis|complex tasks|thinking level|thinking effort|select (?:a )?model|switch model|fast(?: and efficient)?|low|medium|high|balanced|auto|new|upgrade|check(?:_small)?|done|lock(?:_outline|_filled)?|arrow_(?:drop_(?:down|up)|right)|expand_(?:more|less)|chevron_(?:right|left)|keyboard_arrow_(?:up|down|right|left))$/i
  const MODEL = /^(?:(?:Gemini\s+)?(?:\d{1,2}(?:\.\d{1,2})?\s+)?(?:Flash(?:[- ]Lite)?|Hydrogen|Pro|Argon|Carbon|Ultra)|Gemini)(?:\s+(?:低|中|高|Low|Medium|High))?$/i
  const token = /^[a-z_][a-z0-9_-]{0,79}$/i
  const collapse = raw => (raw || '').trim().replace(/\s+/g, ' ')
  const safeText = raw => {
    const text = collapse(raw)
    if (!text) return null
    return LABEL.test(text) || MODEL.test(text) || Object.values(MODE).some(mode => mode.labels.test(text)) ? text : { chars: text.length }
  }
  const excluded = node => !!node.closest(EXCLUDED)
  const adapterVisible = node => !!node?.isConnected && node.getClientRects().length > 0 &&
    !node.closest('[hidden], [inert], [aria-hidden="true"]') && !['hidden', 'collapse'].includes(getComputedStyle(node).visibility)
  const visible = node => adapterVisible(node) && !excluded(node)
  const disabled = node => node.disabled === true || node.getAttribute('aria-disabled') === 'true'
  const refs = globalThis.geminiModelProbeRefs ??= new Map()
  const ref = id => {
    if (!refs.has(id) && refs.size < 400) refs.set(id, 'ref-' + (refs.size + 1))
    return refs.get(id) ?? 'ref-limit'
  }
  const idValues = (node, name) => (node.getAttribute(name) ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 5)

  function describe(node) {
    const attrs = {}
    if (node.id) attrs.id = ref(node.id)
    for (const name of ['aria-controls', 'aria-owns', 'aria-labelledby', 'aria-describedby', 'aria-activedescendant']) {
      const ids = idValues(node, name)
      if (ids.length) attrs[name] = ids.map(ref)
    }
    for (const name of ['role', 'type', 'aria-haspopup', 'aria-expanded', 'aria-checked', 'aria-selected', 'aria-pressed',
      'aria-disabled', 'aria-hidden', 'aria-current', 'data-state', 'data-selected', 'data-checked', 'data-locked', 'data-highlighted',
      'data-test-id', 'data-testid', 'fonticon', 'svgicon', 'data-icon', 'tabindex', 'disabled', 'contenteditable']) {
      const value = node.getAttribute(name)
      if (value !== null) attrs[name] = token.test(value) || /^-?\d{0,2}$/.test(value) ? value : { chars: value.length }
    }
    for (const name of ['aria-label', 'title', 'aria-roledescription']) {
      const value = node.getAttribute(name)
      if (value) attrs[name] = safeText(value)
    }
    const tag = node.localName
    // SVG paths can distinguish a checkmark from a lock when there is no icon name.
    const shape = tag === 'path' ? node.getAttribute('d') ?? '' : ''
    return { tag, attrs, classes: [...node.classList].filter(name => token.test(name)).slice(0, 14),
      dataNames: node.getAttributeNames().filter(name => name.startsWith('data-')).slice(0, 18),
      visible: visible(node), disabled: node.matches(':disabled'),
      ...(shape && shape.length <= 420 && /^[MmLlHhVvCcSsQqTtAaZz0-9.,+\-\s]+$/.test(shape) ? { shape } : {}) }
  }

  function tree(node, budget, depth = 0) {
    if (budget.left-- <= 0) return null
    if (node.nodeType === Node.TEXT_NODE) {
      const text = safeText(node.nodeValue)
      return text ? { text } : null
    }
    if (node.nodeType !== Node.ELEMENT_NODE || excluded(node) || node.matches(EDITOR + ', script, style, iframe, img, link, object, embed')) return null
    const result = describe(node)
    if (node.matches(OPTION)) result.matchesCurrentOption = true
    if (depth < 11) {
      const children = [...node.childNodes].slice(0, 65).map(child => tree(child, budget, depth + 1)).filter(Boolean)
      if (children.length) result.children = children
    }
    return result
  }
  function ancestors(node, limit) {
    const chain = []
    for (let parent = node.parentElement; parent && parent !== document.body && chain.length < limit; parent = parent.parentElement) {
      chain.push(describe(parent))
    }
    return chain
  }

  function composerMode(composer) {
    const modes = Object.entries(MODE)
    const placeholders = [composer, composer?.closest('rich-textarea')].flatMap(node =>
      ['aria-placeholder', 'data-placeholder', 'placeholder'].map(attr => collapse(node?.getAttribute(attr))))
    const hinted = modes.filter(([, mode]) => placeholders.some(text => mode.placeholder.test(text)))
    if (hinted.length === 1) return hinted[0][0]
    let parent = composer?.parentElement
    for (let depth = 0; parent && parent !== document.body && depth < 10; depth++, parent = parent.parentElement) {
      const controls = [...parent.querySelectorAll('button, [role="button"], [role="radio"], [role="tab"]')].filter(visible)
      const matches = modes.map(([, mode]) => controls.filter(node => !node.closest(EDITOR + ', header') && !node.querySelector(EDITOR + ', ' + EXCLUDED) &&
        [node.getAttribute('aria-label'), node.textContent].some(text => mode.labels.test(collapse(text)))))
      if (matches.some(rows => rows.length !== 1) || matches[0][0] === matches[1][0]) continue
      const selected = modes.filter((_, index) => ['aria-pressed', 'aria-checked', 'aria-selected', 'data-state', 'data-selected', 'data-checked']
        .some(attr => /^(?:true|on|checked|active|selected)$/.test(matches[index][0].getAttribute(attr))))
      if (selected.length === 1) return selected[0][0]
      break
    }
    return 'unknown'
  }

  function modelLabel(node, selector) {
    const preferred = collapse(node.querySelector(selector)?.textContent)
    if (preferred) return preferred
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      if (text.parentElement?.closest('mat-icon, svg, [role="img"], [aria-hidden="true"], [hidden]')) continue
      const label = collapse(text.nodeValue)
      if (label) return label
    }
    return ''
  }

  function adapterOptions(menu, trigger) {
    const rows = [...menu.querySelectorAll(OPTION)].map(node => {
      const id = ['data-test-id', 'data-testid'].map(attr => node.getAttribute(attr)).find(value => value?.startsWith(OPTION_PREFIX))
      const value = id?.slice(OPTION_PREFIX.length) || ''
      const label = modelLabel(node, OPTION_LABEL)
      const selected = ['aria-selected', 'aria-checked'].some(attr => node.getAttribute(attr) === 'true')
      const rejected = []
      if (!adapterVisible(node)) rejected.push('hidden')
      if (disabled(node)) rejected.push('disabled')
      if (node.closest('[data-locked="true"]') || [...node.querySelectorAll('mat-icon')].some(icon =>
        /^(?:lock|lock_outline|lock_filled)$/.test(icon.getAttribute('fonticon') || collapse(icon.textContent)))) rejected.push('locked')
      if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(value) || /^upsell(?:[_-]|$)/i.test(value)) rejected.push('invalid-model-id')
      if (!label || label.length > 100) rejected.push('invalid-label')
      return { node, value, label, selected, rejected }
    })
    const eligible = rows.filter(row => !row.rejected.length)
    const duplicateValueCount = eligible.length - new Set(eligible.map(row => row.value)).size
    const accepted = duplicateValueCount || eligible.length > 20 ? [] : eligible
    const label = modelLabel(trigger, TRIGGER_LABEL)
    const normalize = name => name.replace(/^(?:Gemini\s+)?\d+(?:\.\d+)*\s+/i, '').replace(/[\s-]+/g, '').toLowerCase()
    const exact = accepted.filter(row => row.label.toLowerCase() === label.toLowerCase())
    const matching = exact.length ? exact : accepted.filter(row => normalize(row.label) === normalize(label))
    const checkedCount = accepted.filter(row => row.selected).length
    return { matchedOptionCount: rows.length, eligibleOptionCount: eligible.length, duplicateValueCount,
      acceptedOptionCount: accepted.length, checkedCount, matchingLabelCount: matching.length,
      triggerLabel: safeText(label),
      result: !accepted.length ? 'model-options-missing' : checkedCount === 1 || matching.length === 1 ? 'settings-read' : 'active-model-missing',
      rows: rows.slice(0, 25).map(row => ({ control: describe(row.node), label: safeText(row.label), selected: row.selected, rejected: row.rejected })) }
  }

  const composer = COMPOSERS.map(selector => document.activeElement?.closest(selector)).find(visible) ||
    COMPOSERS.map(selector => [...document.querySelectorAll(selector)].find(visible)).find(Boolean)
  const scope = composer?.closest(SCOPE)
  // A tagged wrapper, a semantic toolbar control, and an ARIA-linked portal are independent evidence.
  const scopedControls = scope ? [...scope.querySelectorAll(CONTROL + ', ' + PICKER_ID)].filter(visible).slice(0, 24) : []
  const triggers = [...new Set([...document.querySelectorAll(PICKER_ID), ...scopedControls])].filter(visible).slice(0, 24)
  const popups = new Set([...document.querySelectorAll(POPUP)].filter(visible))
  function addLinkedPopup(trigger) {
    for (const name of ['aria-controls', 'aria-owns']) for (const id of idValues(trigger, name)) {
      const panel = document.getElementById(id)
      if (visible(panel) && !panel.matches(EDITOR) && !panel.querySelector(EDITOR + ', ' + EXCLUDED)) popups.add(panel)
    }
  }
  for (const trigger of triggers) addLinkedPopup(trigger)
  for (const popup of [...popups].slice(0, 12)) {
    for (const toggle of [...popup.querySelectorAll('[aria-controls], [aria-owns]')].filter(visible).slice(0, 25)) addLinkedPopup(toggle)
  }
  for (const pane of document.querySelectorAll('.cdk-overlay-pane')) {
    if (visible(pane) && ![...popups].some(popup => pane.contains(popup))) popups.add(pane)
  }
  const nativeTriggers = scope ? [...scope.querySelectorAll(TRIGGER)].filter(adapterVisible) : []
  const nativeTrigger = nativeTriggers.length === 1 ? nativeTriggers[0] : null
  const expanded = nativeTrigger?.getAttribute('aria-expanded') === 'true'
  const controlsId = nativeTrigger?.getAttribute('aria-controls')
  const linked = controlsId ? document.getElementById(controlsId) : null
  const menus = !expanded ? [] : linked ? [linked] : [...document.querySelectorAll(MENU_ROLES)]
  const nativeMenus = menus.filter(node => adapterVisible(node) && node.matches(MENU_ROLES) && (node === linked || node.querySelector(OPTION)))
  const nativeMenu = nativeMenus.length === 1 ? nativeMenus[0] : null
  const optionRead = nativeMenu && !excluded(nativeMenu) && !nativeMenu.querySelector(EDITOR + ', ' + EXCLUDED)
    ? adapterOptions(nativeMenu, nativeTrigger) : null
  const result = !nativeTrigger || disabled(nativeTrigger) ? 'control-missing' : !expanded ? 'menu-closed' :
    !nativeMenu ? 'menu-not-mounted' : optionRead?.result ?? 'menu-outside-probe-scope'
  const route = /^\/app\/[0-9a-f]{16}\/?$/i.test(location.pathname) ? 'conversation' : /^\/app\/?$/.test(location.pathname) ? 'home' : 'other'
  return { route, composerMode: composerMode(composer), viewport: { width: innerWidth, height: innerHeight },
    composer: composer ? { ...describe(composer), ancestors: ancestors(composer, 9) } : null,
    currentAdapter: { result, scope: scope ? describe(scope) : null, scopedTriggerCount: nativeTriggers.length,
      trigger: nativeTrigger ? describe(nativeTrigger) : null, triggerExpanded: nativeTrigger ? expanded : null,
      hasAriaControls: !!controlsId, linkedMenu: linked && !excluded(linked) ? describe(linked) : null, matchingMenuCount: nativeMenus.length,
      optionRead },
    triggers: triggers.map(node => ({ ancestors: ancestors(node, 3), tree: tree(node, { left: 65 }) })),
    popups: [...popups].slice(0, 12).map(node => {
      const options = [...node.querySelectorAll(OPTION)]
      return { ancestors: ancestors(node, 3), currentOptionCount: options.length, visibleCurrentOptionCount: options.filter(visible).length,
        visibleControlCount: [...node.querySelectorAll(CONTROL)].filter(visible).length, tree: tree(node, { left: 320 }) }
    }) }
}

const source = '(' + inspectGeminiModelMenu.toString() + ')()'
new vm.Script(source)

let win, poll, pending = false, manualQueued = false, signature = '', sawPopup = false, readFailed = false
async function capture(reason) {
  if (!win || win.isDestroyed()) return
  if (pending) {
    if (reason === 'F8') manualQueued = true
    return
  }
  const contents = win.webContents
  try { if (new URL(contents.getURL()).origin !== ORIGIN) return } catch { return }
  pending = true
  let timeout
  try {
    const snapshot = await Promise.race([contents.executeJavaScriptInIsolatedWorld(1001, [{ code: source }]),
      new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('snapshot-timeout')), 2500) })])
    if (!snapshot || win.isDestroyed()) return
    readFailed = false
    const next = JSON.stringify(snapshot)
    if (next === signature && reason !== 'F8') return
    signature = next
    sawPopup ||= snapshot.popups.length > 0
    log('SNAPSHOT', { sequence: ++sequence, reason, ...snapshot })
    win.setTitle(`Gemini 模型探针 · 快照 ${sequence} · ${snapshot.composerMode} · ${snapshot.currentAdapter.result}`)
  } catch {
    if (!readFailed && !win.isDestroyed()) log('READ-FAILED', { reason })
    readFailed = true
  } finally {
    clearTimeout(timeout)
    pending = false
    if (manualQueued) {
      manualQueued = false
      void capture('F8')
    }
  }
}

app.whenReady().then(async () => {
  const partition = process.env.PROBE_PARTITION || 'persist:gemini'
  const proxy = process.env.PROBE_PROXY || 'http://127.0.0.1:7897'
  const ses = session.fromPartition(partition)
  await ses.setProxy({ proxyRules: proxy })
  const osToken = process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64' :
    process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : 'X11; Linux x86_64'
  ses.setUserAgent(`Mozilla/5.0 (${osToken}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`)
  win = new BrowserWindow({ width: 1320, height: 940, title: 'Gemini 模型探针',
    webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false } })
  win.on('page-title-updated', event => event.preventDefault())
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: '诊断', submenu: [
    { label: '采集当前状态', accelerator: 'F8', click: () => { void capture('F8') } }
  ] }]))
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('did-finish-load', () => { void capture('loaded') })
  win.webContents.on('did-fail-load', (_event, code, _description, _url, mainFrame) => { if (mainFrame) log('LOAD-FAILED', { code }) })
  win.on('closed', () => {
    clearInterval(poll)
    log('FINAL', { snapshots: sequence, sawPopup })
    console.log('日志已保存 ' + logFile)
  })
  log('START', { schema: 2, partition: partition === 'persist:gemini' ? partition : 'override', electron: process.versions.electron, chrome: process.versions.chrome })
  console.log('日志 ' + logFile)
  console.log('先在首页选「任务」，展开 Hydrogen 所在的模型菜单，按 F8 并保持菜单打开 2 秒。')
  console.log('再关闭菜单，切到「对话」，同样展开模型菜单，按 F8 并保持打开 2 秒。')
  console.log('采集期间无需切换模型或发消息。完成后关闭探针窗口。')
  poll = setInterval(() => { void capture('poll') }, 500)
  await win.loadURL(start.href)
}).catch(() => {
  log('FATAL', { reason: 'startup-or-navigation-failed' })
  console.log('日志 ' + logFile)
  app.quit()
})
app.on('window-all-closed', () => app.quit())
