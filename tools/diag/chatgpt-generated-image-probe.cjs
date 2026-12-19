/** User-run probe. Open an existing image reply, wait for it to appear, press F8, then close. */
const { app, BrowserWindow, Menu, session } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const origin = 'https://chatgpt.com'
const start = new URL(process.env.PROBE_START_URL || origin)
if (start.origin !== origin || start.username || start.password) throw new Error('PROBE_START_URL 必须是 ChatGPT 同源页面。')

const profile = process.env.PROBE_USER_DATA || path.join(app.getPath('appData'), 'GPT Web to Codex Terminal')
app.setPath('userData', profile)
app.setPath('sessionData', profile)
const logDirectory = path.join(app.getPath('temp'), 'gpt-login-diag')
fs.mkdirSync(logDirectory, { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid
const logPath = path.join(logDirectory, 'chatgpt-generated-image-' + stamp + '.log')

function log(event, details = {}) {
  fs.appendFileSync(logPath, JSON.stringify({ at: new Date().toISOString(), event, ...details }) + '\n', 'utf8')
}

/** Read the rendered structure only. Values from URLs, messages, styles and attributes stay in the page. */
function inspectImages() {
  const selectors = {
    selectionId: '[data-chatgpt-selection-message-id]', dilReply: '[data-dil-response][data-dil-message-id]',
    roleWithId: '[data-message-author-role="assistant"][data-message-id]', roleWithoutId: '[data-message-author-role="assistant"]:not([data-message-id])',
    assistantUnit: '[data-content-search-unit-key$=":assistant"]', textAnswer: '[data-markdown-text-style="assistant-message"]',
    user: '[data-message-author-role="user"], [data-content-search-unit-key$=":user"], [class~="group/user-message"]',
    assistantTurn: '[data-turn="assistant"]', turnGroup: '[data-content-search-turn-key], [data-turn-key], [data-turn-id], article[data-testid^="conversation-turn-"]',
    stop: 'button[data-testid="stop-button"], button[aria-label="停止"], button[aria-label="Stop"], button[aria-label="Stop generating"]'
  }
  const identityAttrs = ['data-chatgpt-selection-message-id', 'data-dil-message-id', 'data-message-id', 'data-turn-key',
    'data-turn-id', 'data-content-search-unit-key', 'data-content-search-turn-key', 'data-chatgpt-search-unit-key']
  const identities = new Map()
  const identity = value => {
    if (!identities.has(value)) identities.set(value, identities.size + 1)
    return { ref: identities.get(value), length: value.length, uuid: /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value) }
  }
  const urlShape = raw => {
    if (!raw) return null
    if (/^data:/i.test(raw)) return { protocol: 'data:', length: raw.length,
      mime: /^data:(image\/(?:png|jpeg|webp|gif|avif));/i.exec(raw)?.[1] ?? 'other' }
    try {
      const url = new URL(raw, location.href)
      const standardSegments = /^(?:backend-api|files?|download|content|estuary|assets|images?|image-gen|imagegen|media|blob|v[1-9])$/
      return { protocol: url.protocol, sameOrigin: url.origin === location.origin,
        family: url.hostname === 'chatgpt.com' ? 'chatgpt' : /(?:^|\.)oaiusercontent\.com$/.test(url.hostname) ? 'oaiusercontent' :
          /(?:^|\.)oaistatic\.com$/.test(url.hostname) ? 'oaistatic' : 'other',
        pathShape: url.protocol === 'blob:' ? ':blob' : url.pathname.split('/').filter(Boolean).slice(0, 10).map(part =>
          standardSegments.test(part) ? part : ':segment').join('/'), queryCount: [...url.searchParams].length }
    } catch { return { invalid: true, length: raw.length } }
  }
  const visible = node => node.getClientRects().length > 0 && !node.closest('[hidden], [inert], [aria-hidden="true"]') &&
    !['hidden', 'collapse'].includes(getComputedStyle(node).visibility)
  const describe = node => {
    const { width, height } = node.getBoundingClientRect()
    const names = node.getAttributeNames()
    const role = node.getAttribute('role')
    const testId = node.getAttribute('data-testid') || ''
    return { tag: node.tagName.toLowerCase(), width: Math.round(width), height: Math.round(height),
      markers: Object.keys(selectors).filter(key => node.matches(selectors[key])),
      attrs: names.filter(name => /^(?:data-|aria-|role$|src(?:set)?$|loading$|style$)/.test(name)).slice(0, 32),
      ids: Object.fromEntries(identityAttrs.filter(name => node.hasAttribute(name)).map(name => [name, identity(node.getAttribute(name))])),
      testId: /^(?:conversation-turn-\d+|(?=[a-z-]{1,55}$)(?:[a-z-]*)(?:image|turn|message|edit|share|download|copy|stop)(?:[a-z-]*))$/.test(testId)
        ? testId.replace(/\d+$/, ':index') : undefined,
      role: ['article', 'group', 'img', 'figure', 'button', 'dialog'].includes(role) ? role : undefined,
      classes: [...node.classList].filter(name => /^[a-z/-]{1,70}$/.test(name) && /image|message|turn|assistant|user|preview|gallery|canvas/.test(name)).slice(0, 14) }
  }
  const inspect = node => {
    const chain = []
    for (let parent = node; parent && parent !== document.body && chain.length < 17; parent = parent.parentElement) chain.push(describe(parent))
    const turn = node.closest(selectors.turnGroup)
    const labels = ['编辑', '分享', '下载', '复制', '图片已生成', '生成的图片', 'Edit', 'Share', 'Download', 'Copy', 'Generated image', 'Image created']
    const nearbyControls = turn ? [...turn.querySelectorAll('button, [role="button"]')].slice(0, 35).flatMap(control => {
      const label = [control.getAttribute('aria-label'), control.getAttribute('title'), (control.textContent || '').trim()]
        .find(value => labels.includes(value))
      return label ? [{ label, structure: describe(control) }] : []
    }) : []
    const background = /url\(["']?([^"')]+)["']?\)/.exec(getComputedStyle(node).backgroundImage)?.[1]
    const alt = node.getAttribute('alt') || ''
    return { visible: visible(node), complete: node.complete, naturalWidth: node.naturalWidth, naturalHeight: node.naturalHeight,
      altLength: alt.length, fixedAlt: labels.includes(alt) ? alt : undefined,
      currentSource: urlShape(node.currentSrc), source: urlShape(node.getAttribute('src')), background: urlShape(background),
      chain, nearbyControls }
  }
  const media = [...document.querySelectorAll('img, canvas, [role="img"], [style*="background-image"]')]
  const candidates = media.filter(node => {
    const box = node.getBoundingClientRect()
    return (box.width >= 120 && box.height >= 80) || (node.naturalWidth >= 192 && node.naturalHeight >= 192)
  }).slice(-12)
  return { counts: Object.fromEntries(Object.entries(selectors).map(([key, selector]) => [key, document.querySelectorAll(selector).length])),
    mediaCount: media.length, candidates: candidates.map(inspect), recentTurns: [...document.querySelectorAll(selectors.turnGroup)].slice(-6).map(describe) }
}

const reader = '(' + inspectImages.toString() + ')()'
new vm.Script(reader)

app.whenReady().then(async () => {
  const partition = process.env.PROBE_PARTITION || 'persist:chatgpt'
  const ses = session.fromPartition(partition)
  const proxy = process.env.PROBE_PROXY || 'http://127.0.0.1:7897'
  await ses.setProxy(proxy === 'direct' ? { mode: 'direct' } : { mode: 'fixed_servers', proxyRules: proxy })
  ses.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/' + process.versions.chrome + ' Safari/537.36')
  const win = new BrowserWindow({ width: 1400, height: 950, title: 'ChatGPT 生图只读探针',
    webPreferences: { session: ses, nodeIntegration: false, contextIsolation: true, sandbox: true } })
  const wc = win.webContents
  let pending = null, closing = false, snapshots = 0, last = ''
  const capture = reason => {
    if (pending) return pending
    if (wc.isDestroyed() || !wc.getURL().startsWith(origin + '/') || (snapshots >= 80 && reason === 'poll')) return Promise.resolve()
    const url = wc.getURL()
    let timeout
    pending = Promise.race([wc.executeJavaScript(reader), new Promise((_, reject) => { timeout = setTimeout(reject, 2500) })])
      .then(result => {
        if (wc.isDestroyed() || wc.getURL() !== url) return
        const signature = JSON.stringify(result)
        if (signature !== last || reason === 'manual' || reason === 'final') {
          log('SNAPSHOT', { reason, sequence: ++snapshots, ...result })
          last = signature
        }
        if (reason === 'manual') console.log(`已采集 ${result.candidates.length} 个可见或已加载的媒体候选。`)
      }).catch(() => log('READ-FAILED', { reason })).finally(() => { clearTimeout(timeout); pending = null })
    return pending
  }
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  wc.on('did-fail-load', (_event, code, _description, _url, mainFrame) => { if (mainFrame) log('LOAD-FAILED', { code }) })
  win.setMenu(Menu.buildFromTemplate([{ label: '采集图片结构', accelerator: 'F8', click: () => { void capture('manual') } }]))
  const timer = setInterval(() => { if (!closing) void capture('poll') }, 1500)
  win.on('close', event => {
    if (closing) return
    event.preventDefault()
    closing = true
    clearInterval(timer)
    void Promise.resolve(pending).then(() => capture('final')).finally(() => {
      log('FINAL', { snapshots })
      console.log('日志已保存：' + logPath)
      win.destroy()
    })
  })
  log('START')
  console.log('看到已有图片后按 F8，再关闭窗口。无需重新发消息。\n日志：' + logPath)
  await wc.loadURL(start.href).catch(() => log('PAGE-LOAD-REJECTED'))
}).catch(() => { log('FATAL', { reason: 'startup-failed' }); console.error('日志：' + logPath); app.quit() })
app.on('window-all-closed', () => app.quit())
