/** User-run from the repository root after exiting Web2Term, including its tray instance.
 * .\node_modules\electron\dist\electron.exe .\tools\diag\gemini-thinking-progress-probe.cjs
 * Send a harmless prompt yourself. Mark the live panel and the completed reply with F8.
 * Optional: PROBE_START_URL, PROBE_USER_DATA, PROBE_PARTITION, PROBE_PROXY (or 'direct').
 */
const { app, BrowserWindow, Menu, session } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const { Script } = require('node:vm')

const origin = 'https://gemini.google.com'
const chatPath = /^\/(?:u\/\d{1,3}\/)?app(?:\/[0-9a-f]{16})?\/?$/i
const partition = process.env.PROBE_PARTITION || 'persist:gemini'
const directory = path.join(app.getPath('temp'), 'gpt-login-diag')
const logFile = path.join(directory, `gemini-thinking-progress-${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}.log`)
fs.mkdirSync(directory, { recursive: true })

let written = 0
function log(event, details = {}) {
  const line = JSON.stringify({ at: new Date().toISOString(), event, ...details }) + '\n'
  const bytes = Buffer.byteLength(line)
  if (written + bytes > 2 * 1024 * 1024 - (event === 'FINAL' ? 0 : 1024)) return false
  fs.appendFileSync(logFile, line, 'utf8')
  written += bytes
  return true
}

function route(raw) {
  try {
    const page = new URL(raw)
    if (page.origin === 'https://accounts.google.com') return 'sign-in'
    if (page.origin === origin && chatPath.test(page.pathname)) return /\/[0-9a-f]{16}\/?$/i.test(page.pathname) ? 'conversation' : 'home'
    if (page.origin === origin) return 'gemini-other'
  } catch { /* No committed page yet. */ }
  return 'other'
}

// Observe the live DOM in an isolated world. Keep only structure, bounded text
// lengths and exact, known UI captions. The actual progress text never leaves it.
function inspectProgress(expectedOrigin, routePattern) {
  if (location.origin !== expectedOrigin || !new RegExp(routePattern, 'i').test(location.pathname)) return null
  const compact = text => String(text ?? '').replace(/\s+/g, ' ').trim()
  const excluded = 'user-query, input-area, rich-textarea, textarea, input, [contenteditable], nav, aside, ' +
    '[role="navigation"], dialog, [role="dialog"], pre, code, script, style, svg'
  const status = /^(?:正在深入思考|正在思考|思考中|正在推理|已思考(?:\s*\d+\s*秒)?|展开思考过程|收起思考过程|思考过程|Thinking deeply|Thinking|Thought for \d+\s*(?:s|seconds?)|Show thinking|Hide thinking|Show thoughts|Hide thoughts)(?:\s*(?:\.{1,3}|…))?$/i
  const candidateSelector = 'thinking-overlay, [class*="thinking"], [class*="reasoning"], [class*="thought"], ' +
    '[data-test-id*="think"], [data-testid*="think"], [role="status"], [aria-live="polite"]'
  const token = value => /^[a-z_][\w-]{0,74}$/i.test(value ?? '') ? value : undefined
  const isExcluded = node => !node || !!node.closest(excluded)
  const visible = node => !node.closest('[hidden], [inert]') && node.getClientRects().length > 0 &&
    !['hidden', 'collapse'].includes(getComputedStyle(node).visibility)
  const caption = text => status.test(compact(text)) ? compact(text) : undefined
  const docState = globalThis.__geminiThinkingProgressProbe ??= { nodes: new WeakMap(), sequence: 0 }
  const alias = node => {
    if (!node) return undefined
    if (!docState.nodes.has(node)) docState.nodes.set(node, ++docState.sequence)
    return docState.nodes.get(node)
  }
  const root = [...document.querySelectorAll('main, [role="main"], chat-window')].find(node => !isExcluded(node) && visible(node)) ?? document.body
  if (!root) return null
  const groups = [...root.querySelectorAll('model-response')].filter(visible).slice(-4)
  const newestUser = [...root.querySelectorAll('user-query')].filter(visible).at(-1)
  const latestAnswer = [...root.querySelectorAll('message-content')].filter(visible).at(-1)
  function order(node, target) {
    if (!target) return 'absent'
    if (node === target) return 'same'
    if (node.contains(target)) return 'contains'
    if (target.contains(node)) return 'inside'
    return node.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING ? 'before' : 'after'
  }
  const candidates = new Map()
  function add(node, evidence) {
    if (!node || node === root || isExcluded(node)) return
    if (!candidates.has(node)) candidates.set(node, new Set())
    candidates.get(node).add(evidence)
  }

  // A label can be outside a model-response while the first answer is mounting.
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let end = root
  while (end.lastChild) end = end.lastChild
  walker.currentNode = end
  let scanned = 0
  for (let text = end; text && scanned < 12_000; text = walker.previousNode(), scanned++) {
    const label = text.parentElement
    if (text.nodeType !== Node.TEXT_NODE || isExcluded(label) || !caption(text.nodeValue) || !visible(label)) continue
    add(label, 'visible-caption')
    // The caption and progress list may be siblings with no identifying classes.
    for (let parent = label.parentElement, depth = 0; parent && depth < 3; parent = parent.parentElement, depth++) {
      if (parent === root || parent.matches('model-response, message-content')) break
      add(parent, 'caption-container')
    }
  }
  for (const node of [...root.querySelectorAll(candidateSelector)].slice(-140)) {
    if (isExcluded(node)) continue
    const marker = node.localName === 'thinking-overlay' || /think|thought|reason/i.test(
      [node.localName, node.getAttribute('class'), node.getAttribute('data-test-id'), node.getAttribute('data-testid')].join(' '))
    if (marker) add(node, 'structure')
    else if (visible(node) && caption(node.getAttribute('aria-label'))) add(node, 'accessible-caption')
  }

  function describe(node) {
    const shown = visible(node)
    const state = {}
    for (const name of ['aria-expanded', 'aria-hidden', 'aria-busy', 'aria-live', 'aria-current', 'data-state', 'data-status']) {
      const value = node.getAttribute(name)
      if (/^(?:true|false|polite|assertive|off|open|closed|active|complete|completed|running|pending|thinking|step|current|done|idle|inactive|skipped)$/i.test(value ?? '')) state[name] = value
    }
    const owns = (node.getAttribute('aria-controls') ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 3)
      .map(id => alias(document.getElementById(id))).filter(Boolean)
    const childText = shown ? [...node.childNodes].filter(child => child.nodeType === Node.TEXT_NODE).map(child => compact(child.nodeValue)).filter(Boolean) : []
    const title = shown ? caption(childText.join(' ')) ?? caption(node.getAttribute('aria-label')) ?? caption(node.getAttribute('title')) : undefined
    return { node: alias(node), tag: node.localName, classes: [...node.classList].map(token).filter(Boolean).slice(0, 10),
      role: token(node.getAttribute('role')), testId: token(node.getAttribute('data-test-id')) ?? token(node.getAttribute('data-testid')),
      visible: shown, hasId: node.hasAttribute('id') || undefined, nativeOpen: node.localName === 'details' ? node.open : undefined,
      state, controls: owns.length ? owns : undefined, title, directTextLengths: childText.map(text => Math.min(5000, text.length)).slice(0, 6) }
  }
  function structure(node, budget, depth = 0) {
    if (isExcluded(node) || budget.left <= 0) return null
    budget.left--
    const row = describe(node)
    row.childCount = node.childElementCount
    if (row.visible && row.directTextLengths.length) {
      const style = getComputedStyle(node)
      row.color = style.color
      row.dimmed = Number(style.opacity) < 0.95
    }
    if (depth < 4 && !node.matches('message-content, model-response')) {
      row.children = [...node.children].slice(0, 12).map(child => structure(child, budget, depth + 1)).filter(Boolean)
    }
    return row
  }

  const priority = ([node, evidence]) => (order(node, newestUser) === 'after' ? 4 : 0) +
    (evidence.has('visible-caption') ? 2 : evidence.has('caption-container') ? 1 : 0)
  const panels = [...candidates].sort((a, b) => priority(b) - priority(a)).slice(0, 8)
    .map(([node, evidence]) => {
      const parents = []
      for (let child = node, parent = child.parentElement; parent && parent !== root && parents.length < 5; child = parent, parent = child.parentElement) {
        const adjacent = [child.previousElementSibling, child.nextElementSibling].filter(sibling => !isExcluded(sibling)).map(describe)
        parents.push({ ...describe(parent), childCount: parent.childElementCount, adjacent })
        if (parent.matches('model-response')) break
      }
      const turn = node.closest('model-response')
      const answer = turn?.querySelector('message-content') ?? latestAnswer
      return { evidence: [...evidence], turn: alias(turn), relationToAnswer: order(node, answer), relationToNewestUser: order(node, newestUser),
        tree: structure(node, { left: 32 }), parents }
    })
  const stop = [...document.querySelectorAll('button[aria-label="停止回答"], button[aria-label="停止生成"], button[aria-label="Stop response"], button[aria-label="Stop generating"]')].some(visible)
  return { ready: document.readyState, stop, groupCount: root.querySelectorAll('model-response').length, lastGroups: groups.map(node => ({
    node: alias(node), answerPresent: !!node.querySelector('message-content'), answerHasMessageId: !!node.querySelector('message-content[id^="message-content-id-"]')
  })), newestUserPresent: !!newestUser, candidateCount: candidates.size, scanBounded: scanned >= 12_000, panels }
}

const pageScript = `(${inspectProgress.toString()})(${JSON.stringify(origin)},${JSON.stringify(chatPath.source)})`
new Script(pageScript)

async function run() {
  let start
  try { start = new URL(process.env.PROBE_START_URL || `${origin}/app?hl=zh-CN`) } catch { throw new Error('invalid-start-url') }
  if (start.origin !== origin || !chatPath.test(start.pathname) || start.username || start.password) throw new Error('invalid-start-url')
  if (!/^persist:gemini(?:-[a-z0-9_-]{1,96})?$/i.test(partition)) throw new Error('invalid-partition')
  const profiles = ['Web2Term', 'gpt-web-to-codex-terminal', 'GPT Web to Codex Terminal']
    .map(name => path.join(app.getPath('appData'), name))
  const profile = process.env.PROBE_USER_DATA || profiles.find(root => fs.existsSync(path.join(root, 'conversations.db')) &&
    fs.existsSync(path.join(root, 'Partitions', partition.slice('persist:'.length)))) ||
    profiles.find(root => fs.existsSync(path.join(root, 'Partitions', partition.slice('persist:'.length))))
  if (!profile || !fs.existsSync(path.join(profile, 'Partitions', partition.slice('persist:'.length)))) throw new Error('no-existing-gemini-partition')
  app.setPath('userData', profile)
  app.setPath('sessionData', profile)
  if (!app.requestSingleInstanceLock()) throw new Error('profile-in-use')
  await app.whenReady()

  const ses = session.fromPartition(partition)
  const proxy = process.env.PROBE_PROXY || 'http://127.0.0.1:7897'
  await ses.setProxy(proxy === 'direct' ? { mode: 'direct' } : { mode: 'fixed_servers', proxyRules: proxy })
  ses.setPermissionRequestHandler((_contents, _permission, reply) => reply(false))
  const win = new BrowserWindow({ width: 1280, height: 900, title: 'Gemini 思考进度探针',
    webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false } })
  const contents = win.webContents
  const os = process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64' :
    process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : 'X11; Linux x86_64'
  contents.setUserAgent(`Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`)
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.on('page-title-updated', event => event.preventDefault())

  let epoch = 0, count = 0, busy = false, manualQueued = false, failed = false, signature = '', outOfSpace = false
  const conversations = new Map(), generatingConversations = new Set()
  const covered = { generating: false, stopDisappeared: false, progressCaption: false, progressDuringGeneration: false }
  function conversationAlias(url) {
    if (route(url) !== 'conversation') return undefined
    const id = new URL(url).pathname.match(/\/([0-9a-f]{16})\/?$/i)[1].toLowerCase()
    if (!conversations.has(id)) conversations.set(id, `c${conversations.size + 1}`)
    return conversations.get(id)
  }
  async function capture(reason) {
    if (busy) { if (reason === 'F8') manualQueued = true; return }
    if (outOfSpace || contents.isDestroyed()) return
    const url = contents.getURL(), currentEpoch = epoch, here = route(url)
    if (here !== 'home' && here !== 'conversation') return
    busy = true
    let timeout
    try {
      const snapshot = await Promise.race([contents.executeJavaScriptInIsolatedWorld(1001, [{ code: pageScript }]),
        new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('snapshot-timeout')), 2500) })])
      if (!snapshot || contents.isDestroyed() || currentEpoch !== epoch || contents.getURL() !== url) return
      failed = false
      const current = JSON.stringify(snapshot)
      if (current === signature && reason !== 'F8') return
      const hasCaption = snapshot.panels.some(panel => panel.evidence.includes('visible-caption') || panel.evidence.includes('accessible-caption'))
      const conversation = conversationAlias(url)
      outOfSpace = !log('SNAPSHOT', { reason, sequence: count + 1, route: here, conversation, epoch, ...snapshot })
      if (outOfSpace) { console.log('已达到日志上限，可以关闭探针。'); return }
      count++
      signature = current
      if (conversation && snapshot.stop) generatingConversations.add(conversation)
      covered.stopDisappeared ||= !snapshot.stop && generatingConversations.has(conversation)
      covered.generating ||= snapshot.stop
      covered.progressCaption ||= hasCaption
      covered.progressDuringGeneration ||= hasCaption && snapshot.stop
      win.setTitle(`Gemini 思考进度探针 · 快照 ${count} · F8 采集`)
    } catch {
      if (!failed && !contents.isDestroyed()) log('READ-FAILED', { reason, epoch: currentEpoch })
      failed = true
    } finally {
      clearTimeout(timeout)
      busy = false
      if (manualQueued) { manualQueued = false; void capture('F8') }
    }
  }
  contents.on('did-start-navigation', details => {
    if (details.isMainFrame) { epoch++; signature = ''; failed = false }
  })
  function onPage(reason) {
    log('PAGE', { reason, route: route(contents.getURL()), epoch })
    void capture(reason)
  }
  contents.on('did-finish-load', () => onPage('loaded'))
  contents.on('did-navigate-in-page', (_event, _url, mainFrame) => { if (mainFrame) onPage('in-page') })
  contents.on('did-fail-load', (_event, code, _description, _url, mainFrame) => { if (mainFrame && code !== -3) log('LOAD-FAILED', { code, epoch }) })
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: '诊断', submenu: [
    { label: '采集当前进度', accelerator: 'F8', click: () => { void capture('F8') } }, { label: '刷新页面', role: 'reload' }
  ] }]))

  const poll = setInterval(() => { void capture('poll') }, 700)
  win.once('closed', () => {
    clearInterval(poll)
    log('FINAL', { snapshots: count, ...covered, outOfSpace })
    console.log('日志已保存 ' + logFile)
  })
  log('START', { partition: partition === 'persist:gemini' ? 'default' : 'override', electron: process.versions.electron,
    proxy: proxy === 'direct' ? 'direct' : 'configured', startRoute: route(start.href) })
  console.log('日志 ' + logFile)
  console.log('请在 Gemini 选择「任务」并手动发送，看到「正在深入思考」进度和回答结束后各按一次 F8。随后关闭探针。')
  await contents.loadURL(start.href).catch(() => {})
}

app.on('window-all-closed', () => app.quit())
void run().catch(error => {
  const messages = {
    'invalid-start-url': 'PROBE_START_URL 只接受 Gemini 首页或会话链接。',
    'invalid-partition': 'PROBE_PARTITION 必须指定现有 Gemini 分区。',
    'no-existing-gemini-partition': '未找到已有的 Gemini 登录分区。可用 PROBE_USER_DATA 或 PROBE_PARTITION 指定现有资料目录或账号分区。',
    'profile-in-use': '请从托盘退出 Web2Term，并关闭其他 Gemini 探针后重试。'
  }
  const reason = Object.hasOwn(messages, error?.message) ? error.message : 'startup-failed'
  log('FATAL', { reason })
  console.error(messages[reason] || 'Gemini 思考进度探针启动失败。')
  console.log('日志 ' + logFile)
  app.exit(1)
})
