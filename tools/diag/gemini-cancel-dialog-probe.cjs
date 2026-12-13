/**
 * Gemini「要取消生成回答吗？」弹窗结构与遮罩探针（用户运行、用户操作，智能体只读日志）。
 *
 * 运行前请从系统托盘完全退出 Web2Term，然后在仓库根目录 PowerShell 执行：
 *   .\node_modules\electron\dist\electron.exe .\tools\diag\gemini-cancel-dialog-probe.cjs
 *
 * 可选环境变量：
 *   PROBE_START_URL  指定同源 Gemini 地址（如 https://gemini.google.com/app/<id>）
 *   PROBE_PARTITION  指定账号分区（默认 persist:gemini，多账号可设为 persist:gemini-<id>）
 *   PROBE_PROXY      覆盖代理（如 http://127.0.0.1:7897 或 direct）
 *   PROBE_USER_DATA  指定 Web2Term 资料目录
 *
 * 边界：
 *   - 纯观察：不点击、不输入、不发送；不读取 Cookie、存储或网络请求正文。
 *   - 不记录用户输入、对话正文或文件名；长 ID 只保留长度与序号，非界面文本只记字数。
 *   - 日志同步追加到 %TEMP%\gpt-login-diag\gemini-cancel-dialog-*.log。
 */
const { app, BrowserWindow, Menu, session } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ORIGIN = 'https://gemini.google.com'
const start = new URL(process.env.PROBE_START_URL || `${ORIGIN}/app?hl=zh-CN`)
if (start.origin !== ORIGIN || start.username || start.password) {
  throw new Error('PROBE_START_URL 必须是 https://gemini.google.com 同源地址。')
}

const PARTITION = process.env.PROBE_PARTITION || 'persist:gemini'
if (!/^persist:gemini(?:-[a-z0-9_-]{1,96})?$/i.test(PARTITION)) {
  throw new Error('PROBE_PARTITION 必须是有效的 Gemini 分区名称。')
}

const profiles = ['Web2Term', 'gpt-web-to-codex-terminal', 'GPT Web to Codex Terminal']
  .map(name => path.join(app.getPath('appData'), name))
const profile = process.env.PROBE_USER_DATA ||
  profiles.find(root => fs.existsSync(path.join(root, 'conversations.db')) &&
    fs.existsSync(path.join(root, 'Partitions', PARTITION.slice('persist:'.length)))) ||
  profiles.find(root => fs.existsSync(path.join(root, 'Partitions', PARTITION.slice('persist:'.length)))) ||
  profiles.find(root => fs.existsSync(root))
if (!profile || !fs.existsSync(profile)) {
  throw new Error('未找到 Web2Term 资料目录。可用 PROBE_USER_DATA 指定现有目录。')
}
app.setPath('userData', profile)
app.setPath('sessionData', profile)

if (!app.requestSingleInstanceLock()) {
  console.error('请先从系统托盘完全退出 Web2Term（及同类探针），再运行本探针。')
  app.exit(1)
}

function loadProbeProxy() {
  const override = process.env.PROBE_PROXY?.trim()
  if (override) return { rules: override, source: 'override' }
  const filename = path.join(profile, 'conversations.db')
  if (!fs.existsSync(filename)) return { rules: 'direct', source: 'no-settings-db' }
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(filename, { readOnly: true })
  try {
    const setting = db.prepare('SELECT value FROM settings WHERE key = ?')
    const current = setting.get('embedProxy:gemini')
    if (current) return { rules: current.value || 'direct', source: 'gemini-setting' }
    const hasPlatformSettings = ['chatgpt', 'deepseek', 'aistudio', 'claude'].some(id => setting.get(`embedProxy:${id}`))
    const legacy = hasPlatformSettings ? undefined : setting.get('embedProxy')?.value
    return { rules: legacy || 'direct', source: legacy ? 'legacy-setting' : 'default' }
  } finally {
    db.close()
  }
}

app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled')

const logDir = process.env.PROBE_LOG_DIR || path.join(app.getPath('temp'), 'gpt-login-diag')
fs.mkdirSync(logDir, { recursive: true })
const logFile = path.join(logDir, `gemini-cancel-dialog-${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}.log`)
const LOG_CAP = 4 * 1024 * 1024
let written = 0
let capped = false

function log(event, details = {}) {
  const line = JSON.stringify({ at: new Date().toISOString(), event, ...details }) + '\n'
  const bytes = Buffer.byteLength(line)
  if (written + bytes > LOG_CAP && event !== 'FINAL') {
    if (!capped) {
      capped = true
      fs.appendFileSync(logFile, JSON.stringify({ at: new Date().toISOString(), event: 'LOG-CAPPED', written }) + '\n', 'utf8')
    }
    return false
  }
  fs.appendFileSync(logFile, line, 'utf8')
  written += bytes
  return true
}

const chromeVersion = String(process.versions.chrome)
const chromeMajor = chromeVersion.split('.')[0]
const osToken = process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64'
  : process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : 'X11; Linux x86_64'
const CHROME_UA = `Mozilla/5.0 (${osToken}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`
const FIREFOX_UA = `Mozilla/5.0 (${process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10.15' : 'X11; Linux x86_64'}; rv:140.0) Gecko/20100101 Firefox/140.0`
const CHROME_BRANDS = `"Google Chrome";v="${chromeMajor}", "Chromium";v="${chromeMajor}", "Not(A:Brand";v="24"`
const CHROME_FULL_VERSION_LIST = `"Google Chrome";v="${chromeVersion}", "Chromium";v="${chromeVersion}", "Not(A:Brand";v="24.0.0.0"`
const GOOGLE_AUTH_HOSTS = new Set(['accounts.google.com', 'accounts.youtube.com'])

function hostOf(raw) {
  try { return new URL(raw).hostname.toLowerCase() } catch { return '' }
}

function routeOf(raw) {
  try {
    const parsed = new URL(raw)
    if (GOOGLE_AUTH_HOSTS.has(parsed.hostname.toLowerCase())) return 'google-auth'
    if (parsed.origin !== ORIGIN) return 'other'
    if (/^\/app\/[0-9a-f]{16}\/?$/i.test(parsed.pathname)) return 'conversation'
    if (/^\/app\/?$/i.test(parsed.pathname)) return 'home'
    return 'gemini-other'
  } catch {
    return 'other'
  }
}

function installIdentity(ses) {
  ses.webRequest.onBeforeSendHeaders({ urls: ['*://*/*'] }, (details, callback) => {
    const headers = { ...details.requestHeaders }
    const googleAuth = GOOGLE_AUTH_HOSTS.has(hostOf(details.url))
    for (const name of Object.keys(headers)) {
      const lower = name.toLowerCase()
      if (googleAuth) {
        if (lower.startsWith('sec-ch-ua')) delete headers[name]
        else if (lower === 'user-agent') headers[name] = FIREFOX_UA
        continue
      }
      if (lower === 'sec-ch-ua') headers[name] = CHROME_BRANDS
      else if (lower === 'sec-ch-ua-full-version-list') headers[name] = CHROME_FULL_VERSION_LIST
      else if (lower === 'sec-ch-ua-full-version') headers[name] = `"${chromeVersion}"`
      else if (lower === 'user-agent') headers[name] = CHROME_UA
    }
    callback({ requestHeaders: headers })
  })
}

/** Isolated-world click & overlay mutation recorder. Pure observation, no chat text captured. */
function installRecorder() {
  if (location.origin !== 'https://gemini.google.com') return false
  const key = '__geminiCancelDialogProbe'
  if (globalThis[key]?.installed) return false
  const startMs = Date.now()
  const state = globalThis[key] = { installed: true, events: [], mutationSignal: 0 }
  const collapse = raw => String(raw ?? '').replace(/\s+/g, ' ').trim()
  const TOKEN = /^[a-z_][a-z0-9_-]{0,79}$/i
  const UI_TEXT = /^(?:停止回答|停止生成|发送|发送消息|接着提问|问问\s?Gemini|描述任务|不要|是，?取消|取消|确认|确定|继续|继续生成|关闭|知道了|发起新对话|新对话|Stop response|Stop generating|Send message|Cancel|Yes,\s*cancel|No|Don'?t|Keep|Keep generating|Confirm|Close|Dismiss|New chat|Ask Gemini)$/i
  const DIALOG_PHRASE = /(?:取消|停止|生成|回答|新问题|新对话|等待|不要|继续|保留|放弃|关闭|cancel|stop|generat|response|new chat|question|wait|confirm|discard|keep|abort|dismiss)/i
  const EXCLUDED = 'user-query, model-response, message-content, rich-textarea, [contenteditable="true"], textarea, input'
  const OVERLAY_SEL = '.cdk-overlay-pane, [role="dialog"], [role="alertdialog"], mat-dialog-container, dialog'

  const safeLabel = (raw, inOverlay = false) => {
    const text = collapse(raw)
    if (!text) return null
    if (UI_TEXT.test(text)) return text
    if (inOverlay && text.length <= 160 && DIALOG_PHRASE.test(text)) return text
    return { chars: text.length }
  }

  const push = (event) => {
    if (state.events.length >= 60) state.events.shift()
    state.events.push({ ms: Date.now() - startMs, ...event })
  }

  document.addEventListener('click', event => {
    if (!event.isTrusted) return
    const rawTarget = event.target instanceof Element ? event.target : event.target?.parentElement
    if (!rawTarget) return
    const inOverlay = !!rawTarget.closest(OVERLAY_SEL)
    const isBackdrop = rawTarget.classList?.contains('cdk-overlay-backdrop') || !!rawTarget.closest('.cdk-overlay-backdrop')
    const control = rawTarget.closest('button, [role="button"], a[href], [role="menuitem"]')
    if (!inOverlay && !isBackdrop && (!control || control.closest(EXCLUDED))) return
    const node = control || rawTarget
    const classes = [...(node.classList || [])].filter(name => TOKEN.test(name)).slice(0, 10)
    push({
      type: 'click',
      inOverlay,
      isBackdrop,
      tag: node.localName,
      role: node.getAttribute?.('role') || undefined,
      testId: node.getAttribute?.('data-test-id') || node.getAttribute?.('data-testid') || undefined,
      ariaLabel: safeLabel(node.getAttribute?.('aria-label'), inOverlay),
      text: control ? safeLabel(node.innerText, inOverlay) : undefined,
      classes
    })
  }, true)

  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.type !== 'childList') continue
      for (const node of [...record.addedNodes, ...record.removedNodes]) {
        if (node instanceof Element && (node.matches?.(OVERLAY_SEL + ', .cdk-overlay-backdrop') ||
          node.querySelector?.(OVERLAY_SEL + ', .cdk-overlay-backdrop'))) {
          state.mutationSignal++
          return
        }
      }
    }
  })
  observer.observe(document.documentElement, { childList: true, subtree: true })
  return true
}

/** Isolated-world DOM inspector. Captures dialog/backdrop DOM and background element visibility. */
function inspectCancelDialog(includeMarkup = false) {
  if (location.origin !== 'https://gemini.google.com') return null
  const recorder = globalThis.__geminiCancelDialogProbe
  const events = recorder ? recorder.events.splice(0) : []
  const collapse = raw => String(raw ?? '').replace(/\s+/g, ' ').trim()
  const TOKEN = /^[a-z_][a-z0-9_-]{0,79}$/i
  const UI_TEXT = /^(?:停止回答|停止生成|发送|发送消息|接着提问|问问\s?Gemini|描述任务|不要|是，?取消|取消|确认|确定|继续|继续生成|关闭|知道了|发起新对话|新对话|Stop response|Stop generating|Send message|Cancel|Yes,\s*cancel|No|Don'?t|Keep|Keep generating|Confirm|Close|Dismiss|New chat|Ask Gemini)$/i
  const DIALOG_PHRASE = /(?:取消|停止|生成|回答|新问题|新对话|等待|不要|继续|保留|放弃|关闭|cancel|stop|generat|response|new chat|question|wait|confirm|discard|keep|abort|dismiss)/i
  const EXCLUDED = 'user-query, model-response, message-content, rich-textarea, [contenteditable="true"], textarea, input'
  const OVERLAY_SEL = '.cdk-overlay-pane, [role="dialog"], [role="alertdialog"], mat-dialog-container, dialog'

  const refs = globalThis.__geminiCancelDialogRefs ??= new Map()
  const ref = id => {
    if (!id) return undefined
    if (!refs.has(id) && refs.size < 400) refs.set(id, 'ref-' + (refs.size + 1))
    return refs.get(id) ?? 'ref-limit'
  }
  const idList = (node, attr) => (node.getAttribute?.(attr) ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 5).map(ref)

  const safeText = (raw, insideOverlay = false) => {
    const text = collapse(raw)
    if (!text) return null
    if (UI_TEXT.test(text)) return text
    if (insideOverlay && text.length <= 200 && DIALOG_PHRASE.test(text)) return text
    return { chars: text.length }
  }

  // Exact visibility check matching src/main/injected/send-interceptor.js
  const interceptorVisible = el => {
    if (!el || !el.isConnected || el.getClientRects().length === 0) return false
    if (el.closest('[hidden], [inert], [aria-hidden="true"]')) return false
    const visibility = getComputedStyle(el).visibility
    return visibility !== 'hidden' && visibility !== 'collapse'
  }
  const rawVisible = el => !!el?.isConnected && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).visibility !== 'collapse'

  const describeHit = el => {
    if (!el) return null
    const rect = el.getBoundingClientRect()
    const x = Math.round(rect.left + rect.width / 2), y = Math.round(rect.top + rect.height / 2)
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return { offscreen: true }
    const hit = document.elementFromPoint(x, y)
    if (!hit) return { hit: null }
    return {
      sameOrDescendant: hit === el || el.contains(hit),
      tag: hit.localName,
      role: hit.getAttribute('role') || undefined,
      classes: [...hit.classList].filter(name => TOKEN.test(name)).slice(0, 8),
      inOverlay: !!hit.closest(OVERLAY_SEL),
      isBackdrop: hit.classList.contains('cdk-overlay-backdrop') || !!hit.closest('.cdk-overlay-backdrop')
    }
  }

  const probeElement = (el, selector = undefined) => {
    if (!el) return { found: false, selector }
    const ariaHiddenHost = el.closest('[aria-hidden="true"]')
    const inertHost = el.closest('[inert]')
    const hiddenHost = el.closest('[hidden]')
    return {
      found: true,
      selector,
      tag: el.localName,
      role: el.getAttribute('role') || undefined,
      ariaLabel: safeText(el.getAttribute('aria-label'), false),
      disabled: el.disabled === true || el.getAttribute('aria-disabled') === 'true',
      rects: el.getClientRects().length,
      interceptorVisible: interceptorVisible(el),
      rawVisible: rawVisible(el),
      computedVisibility: getComputedStyle(el).visibility,
      pointerEvents: getComputedStyle(el).pointerEvents,
      ariaHiddenAncestor: ariaHiddenHost ? { tag: ariaHiddenHost.localName, classes: [...ariaHiddenHost.classList].slice(0, 6) } : null,
      inertAncestor: inertHost ? { tag: inertHost.localName, classes: [...inertHost.classList].slice(0, 6) } : null,
      hiddenAncestor: hiddenHost ? { tag: hiddenHost.localName, classes: [...hiddenHost.classList].slice(0, 6) } : null,
      hitAtCenter: describeHit(el)
    }
  }

  const findFirst = selectors => {
    for (const selector of selectors) {
      const nodes = [...document.querySelectorAll(selector)]
      const hit = nodes.find(rawVisible) || nodes[0]
      if (hit) return { node: hit, selector }
    }
    return { node: null, selector: undefined }
  }

  const composerMatch = findFirst(['div.ql-editor[contenteditable="true"]', 'rich-textarea div[contenteditable="true"]', 'div[contenteditable="true"]'])
  const stopMatch = findFirst(['button[aria-label="停止回答"]', 'button[aria-label="Stop response"]', 'button[aria-label="停止生成"]', 'button[aria-label="Stop generating"]'])
  const sendMatch = findFirst(['button[aria-label="发送"]', 'button[aria-label="Send message"]'])
  const modelMatch = findFirst([':is(button, [role="button"]):is([data-test-id="bard-mode-menu-button"], [data-testid="bard-mode-menu-button"])'])

  const composerAncestorBlocking = []
  for (let cur = composerMatch.node; cur && cur !== document.documentElement.parentElement; cur = cur.parentElement) {
    if (cur.hasAttribute('aria-hidden') || cur.hasAttribute('inert') || cur.hasAttribute('hidden')) {
      composerAncestorBlocking.push({
        tag: cur.localName,
        ariaHidden: cur.getAttribute('aria-hidden'),
        inert: cur.hasAttribute('inert'),
        hidden: cur.hasAttribute('hidden'),
        classes: [...cur.classList].filter(name => TOKEN.test(name)).slice(0, 8)
      })
    }
  }

  const appRoot = document.querySelector('app-root')
  const overlayContainer = document.querySelector('.cdk-overlay-container')
  const rootBlockingAttrs = [document.documentElement, document.body, appRoot,
    ...(document.body ? [...document.body.children].filter(el => el !== overlayContainer && (el.hasAttribute('aria-hidden') || el.hasAttribute('inert') || el.hasAttribute('hidden'))) : [])
  ].filter(Boolean).map(el => ({
    tag: el.localName,
    classes: [...el.classList].filter(name => TOKEN.test(name)).slice(0, 8),
    ariaHidden: el.getAttribute('aria-hidden'),
    inert: el.hasAttribute('inert'),
    hidden: el.hasAttribute('hidden'),
    pointerEvents: getComputedStyle(el).pointerEvents
  }))

  const backdrops = [...document.querySelectorAll('.cdk-overlay-backdrop')].map(el => ({
    classes: [...el.classList].filter(name => TOKEN.test(name)).slice(0, 10),
    ariaHidden: el.getAttribute('aria-hidden'),
    rawVisible: rawVisible(el),
    pointerEvents: getComputedStyle(el).pointerEvents,
    opacity: getComputedStyle(el).opacity
  }))

  const describeOverlayNode = el => {
    const attrs = {}
    if (el.id) attrs.id = ref(el.id)
    for (const name of ['aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-owns']) {
      const ids = idList(el, name)
      if (ids.length) attrs[name] = ids
    }
    for (const name of ['role', 'type', 'aria-modal', 'aria-label', 'aria-disabled', 'aria-hidden', 'aria-busy',
      'data-test-id', 'data-testid', 'data-state', 'tabindex', 'disabled', 'fonticon', 'svgicon']) {
      const val = el.getAttribute(name)
      if (val === null) continue
      attrs[name] = name === 'aria-label' ? safeText(val, true) : (TOKEN.test(val) || /^-?\d{0,3}$/.test(val) ? val : { chars: val.length })
    }
    return {
      tag: el.localName,
      attrs,
      classes: [...el.classList].filter(name => TOKEN.test(name)).slice(0, 14),
      dataNames: el.getAttributeNames().filter(name => name.startsWith('data-')).slice(0, 16),
      rawVisible: rawVisible(el),
      interceptorVisible: interceptorVisible(el),
      disabled: el.disabled === true || el.getAttribute('aria-disabled') === 'true'
    }
  }

  const treeOf = (el, budget, depth = 0) => {
    if (budget.left-- <= 0 || !el) return null
    if (el.nodeType === Node.TEXT_NODE) {
      const text = safeText(el.nodeValue, true)
      return text ? { text } : null
    }
    if (el.nodeType !== Node.ELEMENT_NODE || el.closest(EXCLUDED) || el.matches('script, style, svg, img')) return null
    const info = describeOverlayNode(el)
    if (depth < 10) {
      const children = [...el.childNodes].slice(0, 40).map(child => treeOf(child, budget, depth + 1)).filter(Boolean)
      if (children.length) info.children = children
    }
    return info
  }

  const sanitizeOverlayMarkup = el => {
    if (!el || !includeMarkup) return undefined
    const clone = el.cloneNode(true)
    const walker = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const t = collapse(node.nodeValue)
      if (!t) continue
      const safe = safeText(t, true)
      if (typeof safe !== 'string') node.nodeValue = `«${t.length}»`
    }
    for (const item of [clone, ...clone.querySelectorAll('*')]) {
      for (const attr of [...item.attributes]) {
        if (attr.name === 'id') {
          item.setAttribute(attr.name, ref(attr.value) || 'ref')
        } else if (attr.name === 'aria-labelledby' || attr.name === 'aria-describedby') {
          item.setAttribute(attr.name, attr.value.trim().split(/\s+/).filter(Boolean).map(id => ref(id) || 'ref').join(' '))
        } else if (attr.value.length > 80) {
          item.setAttribute(attr.name, `«len:${attr.value.length}»`)
        }
      }
    }
    return clone.outerHTML.slice(0, 20_000)
  }

  const allOverlayNodes = [...document.querySelectorAll(OVERLAY_SEL)].filter(node => !node.closest(EXCLUDED) && rawVisible(node))
  const topOverlays = allOverlayNodes.filter(node => !allOverlayNodes.some(other => other !== node && other.contains(node)))
  const dialogs = topOverlays.slice(0, 8).map(root => {
    const headingEls = [...root.querySelectorAll('h1, h2, h3, [role="heading"], [mat-dialog-title], .mat-mdc-dialog-title')]
    const controlEls = [...root.querySelectorAll('button, [role="button"], a[href]')].filter(rawVisible)
    return {
      ...describeOverlayNode(root),
      headings: headingEls.slice(0, 4).map(el => ({ tag: el.localName, classes: [...el.classList].slice(0, 6), text: safeText(el.innerText, true) })),
      controls: controlEls.slice(0, 12).map(btn => ({
        ...describeOverlayNode(btn),
        text: safeText(btn.innerText, true),
        hitAtCenter: describeHit(btn)
      })),
      tree: treeOf(root, { left: 160 }),
      ...(includeMarkup ? { markup: sanitizeOverlayMarkup(root) } : {})
    }
  })

  const modelResponses = [...document.querySelectorAll('model-response')]
  const latestResponse = modelResponses.at(-1)
  const latestMessageContent = latestResponse?.querySelector('message-content') || null
  const sparkPanel = latestResponse?.querySelector('spark-thinking-steps') || null

  return {
    route: location.pathname === '/app' || location.pathname === '/app/' ? 'home'
      : /^\/app\/[0-9a-f]{16}\/?$/i.test(location.pathname) ? 'conversation' : 'other',
    readyState: document.readyState,
    mutationSignal: recorder ? recorder.mutationSignal : 0,
    events,
    rootBlockingAttrs,
    composerAncestorBlocking,
    composer: {
      ...probeElement(composerMatch.node, composerMatch.selector),
      draftLength: composerMatch.node ? collapse(composerMatch.node.innerText).length : 0
    },
    stopButton: probeElement(stopMatch.node, stopMatch.selector),
    sendButton: probeElement(sendMatch.node, sendMatch.selector),
    modelTrigger: probeElement(modelMatch.node, modelMatch.selector),
    turns: {
      userQueries: document.querySelectorAll('user-query').length,
      modelResponses: modelResponses.length,
      messageContents: document.querySelectorAll('message-content').length,
      latestResponse: latestResponse ? {
        rawVisible: rawVisible(latestResponse),
        interceptorVisible: interceptorVisible(latestResponse),
        hasThinkingOverlay: !!latestResponse.querySelector('thinking-overlay'),
        hasSparkProgress: !!sparkPanel,
        sparkHeaderClasses: sparkPanel?.querySelector('.thinking-header') ? [...sparkPanel.querySelector('.thinking-header').classList] : null,
        answerIdPrefix: latestMessageContent?.id ? (latestMessageContent.id.match(/^[a-z0-9_-]+?-r_/i)?.[0] || 'other') : null,
        answerTextLength: latestMessageContent ? collapse(latestMessageContent.innerText).length : 0
      } : null
    },
    overlayContainer: overlayContainer ? {
      childCount: overlayContainer.childElementCount,
      classes: [...overlayContainer.classList].filter(name => TOKEN.test(name))
    } : null,
    backdrops,
    dialogs
  }
}

const RECORDER_SCRIPT = `(${installRecorder.toString()})()`
const INSPECT_POLL_SCRIPT = `(${inspectCancelDialog.toString()})(false)`
const INSPECT_MARKUP_SCRIPT = `(${inspectCancelDialog.toString()})(true)`
for (const code of [RECORDER_SCRIPT, INSPECT_POLL_SCRIPT, INSPECT_MARKUP_SCRIPT]) new vm.Script(code)

async function run() {
  const proxy = loadProbeProxy()
  await app.whenReady()
  const ses = session.fromPartition(PARTITION)
  await ses.setProxy(proxy.rules === 'direct' ? { mode: 'direct' } : { proxyRules: proxy.rules })
  ses.setPermissionRequestHandler((_contents, _permission, reply) => reply(false))
  installIdentity(ses)

  const win = new BrowserWindow({
    width: 1320,
    height: 920,
    title: 'Gemini 取消生成弹窗探针',
    webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false }
  })
  const contents = win.webContents
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.on('page-title-updated', event => event.preventDefault())

  let epoch = 0
  let sequence = 0
  let busy = false
  let manualQueued = false
  let signature = ''
  let lastMutationSignal = 0
  let sawDialog = false
  let sawAriaHidden = false
  let outOfSpace = false

  async function capture(reason) {
    if (busy) {
      if (reason === 'F8') manualQueued = true
      return
    }
    if (outOfSpace || contents.isDestroyed()) return
    const url = contents.getURL()
    const route = routeOf(url)
    if (!['home', 'conversation', 'gemini-other'].includes(route)) return
    const currentEpoch = epoch
    busy = true
    let timer
    try {
      await contents.executeJavaScriptInIsolatedWorld(1001, [{ code: RECORDER_SCRIPT }]).catch(() => {})
      const includeMarkup = reason === 'F8'
      const snapshot = await Promise.race([
        contents.executeJavaScriptInIsolatedWorld(1001, [{ code: includeMarkup ? INSPECT_MARKUP_SCRIPT : INSPECT_POLL_SCRIPT }]),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('snapshot-timeout')), 2500) })
      ])
      if (!snapshot || contents.isDestroyed() || currentEpoch !== epoch || contents.getURL() !== url) return

      for (const event of snapshot.events || []) {
        log('PAGE-EVENT', { epoch: currentEpoch, ...event })
      }

      const mutationChanged = snapshot.mutationSignal !== lastMutationSignal
      lastMutationSignal = snapshot.mutationSignal

      const stableCopy = { ...snapshot, events: undefined, mutationSignal: undefined, markup: undefined }
      const nextSignature = JSON.stringify(stableCopy)
      const shouldLog = reason === 'F8' || nextSignature !== signature || (snapshot.events?.length ?? 0) > 0 || mutationChanged
      if (!shouldLog) return

      // On first dialog appearance or F8, capture sanitized markup automatically too.
      let enriched = snapshot
      if (!includeMarkup && snapshot.dialogs.length > 0 && nextSignature !== signature) {
        enriched = await Promise.race([
          contents.executeJavaScriptInIsolatedWorld(1001, [{ code: INSPECT_MARKUP_SCRIPT }]),
          new Promise(resolve => setTimeout(() => resolve(snapshot), 1500))
        ]) || snapshot
      }

      signature = nextSignature
      if (enriched.dialogs.length > 0) sawDialog = true
      if (enriched.composer.ariaHiddenAncestor || enriched.composer.inertAncestor) sawAriaHidden = true

      outOfSpace = !log('SNAPSHOT', {
        reason,
        sequence: ++sequence,
        epoch: currentEpoch,
        ...enriched,
        events: undefined
      })
      if (outOfSpace) {
        console.log('日志达到上限，请关闭探针。')
        return
      }
      win.setTitle(`Gemini 取消生成弹窗探针 · 快照 ${sequence} · 弹窗 ${enriched.dialogs.length} · 停止按钮 ${enriched.stopButton.found ? '有' : '无'} · F8 手动采集`)
    } catch (error) {
      log('SNAPSHOT-ERROR', { reason, epoch: currentEpoch, message: String(error?.message || error).slice(0, 160) })
    } finally {
      clearTimeout(timer)
      busy = false
      if (manualQueued) {
        manualQueued = false
        void capture('F8')
      }
    }
  }

  Menu.setApplicationMenu(Menu.buildFromTemplate([{
    label: '诊断',
    submenu: [
      { label: '采集当前状态（含弹窗结构）', accelerator: 'F8', click: () => { void capture('F8') } },
      { label: '刷新页面', role: 'reload' }
    ]
  }]))

  contents.on('did-start-navigation', details => {
    if (details.isMainFrame) {
      epoch++
      signature = ''
      lastMutationSignal = 0
      log('NAV', { epoch, route: routeOf(details.url) })
    }
  })
  contents.on('did-finish-load', () => { void capture('loaded') })
  contents.on('did-navigate-in-page', (_event, _url, mainFrame) => { if (mainFrame) void capture('in-page') })

  const poll = setInterval(() => { void capture('poll') }, 400)
  win.once('closed', () => {
    clearInterval(poll)
    log('FINAL', { snapshots: sequence, sawDialog, sawAriaHidden, outOfSpace })
    console.log('日志已保存 ' + logFile)
  })

  log('START', {
    partition: PARTITION === 'persist:gemini' ? 'default' : 'override',
    proxySource: proxy.source,
    electron: process.versions.electron,
    startRoute: routeOf(start.href)
  })
  console.log('日志 ' + logFile)
  console.log('操作步骤：')
  console.log('1. 打开一个使用 Neon / 深入思考的对话，发一条会思考几秒的问题（或打开已有会话）。')
  console.log('2. 出现「正在深入思考…」和停止按钮后，点击停止按钮弹出「要取消生成回答吗？」。')
  console.log('3. 弹窗出现后停留 2 秒（可按 F8 补采），先点一次「不要」观察恢复，再触发一次并点「是，取消」等回答停止。')
  console.log('4. 完成后直接关闭探针窗口，把日志路径发给智能体。')
  await contents.loadURL(start.href).catch(() => {})
}

app.on('window-all-closed', () => app.quit())
void run().catch(error => {
  log('FATAL', { message: String(error?.message || error).slice(0, 200) })
  console.error('Gemini 取消生成弹窗探针启动失败：', error?.message || error)
  console.log('日志 ' + logFile)
  app.quit()
})
