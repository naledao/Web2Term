/** User-run probe. Press F8 on an existing generated image, open it, press F8 again, then use ChatGPT's Download button. */
const { app, BrowserWindow, Menu, nativeImage, session } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const { Script } = require('node:vm')

const origin = 'https://chatgpt.com'
const start = new URL(process.env.PROBE_START_URL || origin)
if (start.origin !== origin || start.username || start.password) throw new Error('PROBE_START_URL 必须是 ChatGPT 同源页面。')
const profiles = ['Web2Term', 'gpt-web-to-codex-terminal', 'GPT Web to Codex Terminal']
  .map(name => path.join(app.getPath('appData'), name))
const profile = process.env.PROBE_USER_DATA || profiles.find(root => fs.existsSync(path.join(root, 'conversations.db')))
  || profiles.find(root => fs.existsSync(root)) || profiles[0]
app.setPath('userData', profile)
app.setPath('sessionData', profile)
const directory = path.join(app.getPath('temp'), 'gpt-login-diag')
fs.mkdirSync(directory, { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid
const logPath = path.join(directory, 'chatgpt-original-image-download-' + stamp + '.log')

function log(event, details = {}) {
  fs.appendFileSync(logPath, JSON.stringify({ at: new Date().toISOString(), event, ...details }) + '\n', 'utf8')
}

// Also runs in an isolated JavaScript world on the page. Never return a full address.
function urlShape(raw, base = 'https://chatgpt.com') {
  if (!raw) return null
  if (/^data:/i.test(raw)) return { protocol: 'data:', chars: raw.length }
  try {
    const url = new URL(raw, base)
    const staticSegment = /^(?:backend-api|estuary|files?|images?|assets|media|content|download|preview|original|imagegen|image-gen|public|private|v[1-9])$/
    const host = url.hostname || (url.protocol === 'blob:' ? new URL(url.origin).hostname : '')
    return { protocol: url.protocol, family: host === 'chatgpt.com' ? 'chatgpt' :
      /(?:^|\.)oaiusercontent\.com$/.test(host) ? 'oaiusercontent' : /(?:^|\.)oaistatic\.com$/.test(host) ? 'oaistatic' : 'other',
      path: url.protocol === 'blob:' ? ':blob' : url.pathname.split('/').filter(Boolean).slice(0, 10)
        .map(segment => staticSegment.test(segment) ? segment : ':segment').join('/'),
      queryCount: [...url.searchParams].length,
      options: [...new Set(url.searchParams.keys())].filter(key => /^(?:download|size|width|height|quality|format|variant|w|h)$/i.test(key)) }
  } catch { return { invalid: true, chars: raw.length } }
}

function inspectPage(armedUntil, describeUrl) {
  const gallery = '[data-testid="generated-image-gallery"]'
  const viewer = 'dialog, [role="dialog"], [aria-modal="true"], [data-testid*="image-viewer"], [data-testid*="lightbox"]'
  const buttons = 'a[href], button, [role="button"], [role="menuitem"], [download]'
  const state = globalThis.__web2termOriginalImageProbe ??= { armedUntil: 0, clicks: [], listening: false }
  state.armedUntil = armedUntil
  const visible = node => {
    const box = node.getBoundingClientRect()
    return box.width > 0 && box.height > 0 && box.right > 0 && box.left < innerWidth && box.bottom > 0 && box.top < innerHeight &&
      !node.closest('[hidden], [inert], [aria-hidden="true"]') && !['hidden', 'collapse'].includes(getComputedStyle(node).visibility)
  }
  const marker = node => {
    const value = node.getAttribute('data-testid') || ''
    const parts = value.split('-')
    const visual = /^(?:image|images|gallery|lightbox|viewer|media|download|save|preview|toolbar|share|edit|close)$/
    const qualifier = /^(?:chatgpt|dalle|generated|full|size|original|button|trigger|dialog|modal|menu|controls|actions|container|content|action|item|open)$/
    return parts.length <= 6 && parts.some(part => visual.test(part)) && parts.every(part => visual.test(part) || qualifier.test(part)) ? value : undefined
  }
  const locationOf = node => node.closest(viewer) ? 'viewer' : node.closest(gallery) ? 'gallery' : 'page'
  const actionOf = node => {
    const text = [node.getAttribute('aria-label'), node.getAttribute('title'), marker(node), (node.textContent || '').slice(0, 100)].join(' ')
    if (node.hasAttribute('download') || /下载|另存|download|save[ -](?:image|as)/i.test(text)) return 'download'
    if (/原图|original/i.test(text)) return 'original'
    if (/编辑|\bedit\b/i.test(text)) return 'edit'
    if (/分享|share/i.test(text)) return 'share'
    if (/关闭|close/i.test(text)) return 'close'
    if (/更多|more|menu/i.test(text)) return 'menu'
    return 'other'
  }
  const describeControl = node => ({ action: actionOf(node), scope: locationOf(node), tag: node.localName, testId: marker(node),
    attrs: node.getAttributeNames().filter(name => /^(?:aria-[a-z-]+|data-[a-z-]+|href|role|title|download|tabindex)$/.test(name)).slice(0, 16),
    href: describeUrl(node.getAttribute('href'), location.href), hasDownload: node.hasAttribute('download'),
    icon: ['download', 'save', 'image', 'share', 'close', 'more'].find(name => node.querySelector(`svg[data-icon="${name}"]`)) })
  if (!state.listening) {
    state.listening = true
    document.addEventListener('click', event => {
      if (!event.isTrusted || Date.now() > state.armedUntil || state.clicks.length >= 16) return
      const node = event.target instanceof Element ? event.target.closest(buttons) : null
      if (!node || (locationOf(node) === 'page' && !['download', 'original'].includes(actionOf(node)))) return
      state.clicks.push({ at: Date.now(), ...describeControl(node) })
    }, { capture: true, passive: true })
  }
  const images = [...document.images].filter(image => {
    if (!visible(image)) return false
    const { width, height } = image.getBoundingClientRect()
    return locationOf(image) !== 'page' || (width >= 200 && height >= 140)
  }).slice(-16).map(image => {
    const { width, height } = image.getBoundingClientRect()
    const containers = []
    for (let node = image.parentElement; node && containers.length < 8; node = node.parentElement) {
      if (node.matches(gallery + ', ' + viewer + ', button, figure, a') || marker(node)) {
        containers.push({ tag: node.localName, testId: marker(node), dialog: node.matches(viewer) })
      }
    }
    return { scope: locationOf(image), naturalWidth: image.naturalWidth, naturalHeight: image.naturalHeight, complete: image.complete,
      width: Math.round(width), height: Math.round(height), source: describeUrl(image.currentSrc || image.src, location.href),
      responsive: image.hasAttribute('srcset') || !!image.closest('picture'), containers }
  })
  const controls = [...document.querySelectorAll(buttons)].filter(node => visible(node) &&
    (locationOf(node) !== 'page' || ['download', 'original'].includes(actionOf(node)))).slice(-24).map(describeControl)
  return { images, controls, clicks: state.clicks.splice(0) }
}

function permitsImageWindow(raw) {
  if (raw === 'about:blank') return true
  const source = urlShape(raw)
  return ['https:', 'blob:'].includes(source?.protocol) && ['chatgpt', 'oaiusercontent', 'oaistatic'].includes(source.family)
}

function mimeType(raw) {
  const type = raw?.split(';')[0].trim().toLowerCase()
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(type || '') && type.length <= 80 ? type : 'unknown'
}

function downloadedSize(item, mime, extension) {
  if ((!/^image\/(?:png|jpeg|webp|gif|avif|bmp)$/.test(mime) && extension === 'other') || item.getReceivedBytes() > 32 * 1024 * 1024) return null
  try {
    const file = item.getSavePath()
    if (!file) return null
    const stats = fs.statSync(file)
    if (!stats.isFile() || stats.size > 32 * 1024 * 1024) return null
    const image = nativeImage.createFromPath(file)
    return image.isEmpty() ? null : image.getSize()
  } catch { return null }
}

// Check the embedded reader as well as the standalone script syntax.
new Script(`(${inspectPage})(0, ${urlShape})`)

app.whenReady().then(async () => {
  const ses = session.fromPartition(process.env.PROBE_PARTITION || 'persist:chatgpt')
  const proxy = process.env.PROBE_PROXY || 'http://127.0.0.1:7897'
  await ses.setProxy(proxy === 'direct' ? { mode: 'direct' } : { mode: 'fixed_servers', proxyRules: proxy })
  ses.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/' + process.versions.chrome + ' Safari/537.36')
  const options = { width: 1440, height: 960, title: 'ChatGPT 原图下载探针',
    webPreferences: { session: ses, nodeIntegration: false, contextIsolation: true, sandbox: true } }
  const win = new BrowserWindow(options)
  const views = new Map()
  let armedUntil = 0, closing = false, snapshots = 0, downloads = 0, completed = 0, responses = 0, clicks = 0

  function capture(contents, reason) {
    const view = views.get(contents)
    if (!view || contents.isDestroyed() || !permitsImageWindow(contents.getURL()) || contents.getURL() === 'about:blank' ||
        (snapshots >= 64 && reason === 'poll')) return Promise.resolve()
    if (view.pending) return reason === 'poll' ? view.pending : view.pending.then(() => capture(contents, reason))
    const code = `(${inspectPage})(${armedUntil}, ${urlShape})`
    const page = contents.getURL()
    let timeout
    view.pending = Promise.race([contents.executeJavaScriptInIsolatedWorld(1001, [{ code }]),
      new Promise((_, reject) => { timeout = setTimeout(reject, 2500) })]).then(({ clicks: actions, ...snapshot }) => {
      if (contents.isDestroyed() || contents.getURL() !== page) return
      for (const action of actions) log('CLICK', { sequence: ++clicks, view: view.id, ...action })
      const signature = JSON.stringify(snapshot)
      if (view.signature !== signature || reason !== 'poll') {
        view.signature = signature
        log('SNAPSHOT', { sequence: ++snapshots, view: view.id, reason, ...snapshot })
      }
      if (reason === 'F8') console.log(`已采集 ${snapshot.images.length} 张图片和 ${snapshot.controls.length} 个控件。`)
    }).catch(() => { if (reason !== 'poll') log('READ-FAILED', { view: view.id, reason }) })
      .finally(() => { clearTimeout(timeout); view.pending = null })
    return view.pending
  }

  function attach(window) {
    const contents = window.webContents
    views.set(contents, { id: contents.id, pending: null, signature: '' })
    window.on('closed', () => views.delete(contents))
    contents.on('did-fail-load', (_event, code, _description, _url, mainFrame) => { if (mainFrame) log('LOAD-FAILED', { view: contents.id, code }) })
    contents.setWindowOpenHandler(({ url }) => {
      const allowed = Date.now() <= armedUntil && views.size < 3 && permitsImageWindow(url)
      if (Date.now() <= armedUntil) log('WINDOW-REQUEST', { view: contents.id, allowed, source: urlShape(url) })
      return allowed ? { action: 'allow', overrideBrowserWindowOptions: options } : { action: 'deny' }
    })
    contents.on('did-create-window', attach)
  }

  attach(win)
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: '采集图片与下载入口', accelerator: 'F8', click: (_item, focused) => {
    const contents = (focused || win).webContents
    armedUntil = Date.now() + 120000
    void capture(contents, 'F8')
  } }]))
  ses.webRequest.onCompleted({ urls: ['https://chatgpt.com/*', 'https://*.oaiusercontent.com/*', 'https://*.oaistatic.com/*'] }, details => {
    if (Date.now() > armedUntil || responses >= 60 || !['GET', 'HEAD'].includes(details.method) ||
        ![...views.keys()].some(contents => contents.id === details.webContentsId)) return
    const header = name => Object.entries(details.responseHeaders || {}).find(([key]) => key.toLowerCase() === name)?.[1]?.[0]
    const mime = mimeType(header('content-type'))
    const attachment = /^attachment(?:\s*;|$)/i.test(header('content-disposition') || '')
    const source = urlShape(details.url)
    if (!attachment && !mime.startsWith('image/') && !source?.options?.includes('download')) return
    const length = header('content-length') || ''
    log('IMAGE-RESPONSE', { sequence: ++responses, status: details.statusCode, mime, attachment,
      bytes: /^\d{1,12}$/.test(length) ? Number(length) : null, source })
  })
  const onDownload = (_event, item, contents) => {
    if (Date.now() > armedUntil || downloads >= 8 || (contents ? !views.has(contents) : !permitsImageWindow(item.getURL()))) return
    const sequence = ++downloads
    const mime = mimeType(item.getMimeType())
    const ext = path.extname(item.getFilename()).slice(1).toLowerCase()
    const extension = /^(?:jpg|jpeg|png|webp|gif|avif|bmp)$/.test(ext) ? ext : 'other'
    log('DOWNLOAD', { sequence, view: contents?.id ?? null, mime, extension, totalBytes: item.getTotalBytes(),
      source: urlShape(item.getURL()), redirects: item.getURLChain().slice(-6).map(url => urlShape(url)) })
    console.log('已检测到下载。若弹出保存窗口，请选择保存。')
    item.once('done', (_doneEvent, state) => {
      const success = state === 'completed'
      if (success) completed++
      log('DOWNLOAD-DONE', { sequence, state: ['completed', 'cancelled', 'interrupted'].includes(state) ? state : 'unknown',
        receivedBytes: item.getReceivedBytes(), dimensions: success ? downloadedSize(item, mime, extension) : null })
      console.log(success ? '下载已完成，可以关闭探针。' : '本次下载未完成，可重试一次。')
    })
  }
  ses.on('will-download', onDownload)
  const timer = setInterval(() => {
    if (!closing && Date.now() <= armedUntil) for (const contents of views.keys()) void capture(contents, 'poll')
  }, 1200)
  win.on('close', event => {
    event.preventDefault()
    if (closing) return
    closing = true
    clearInterval(timer)
    void Promise.all([...views.keys()].map(async contents => {
      await views.get(contents)?.pending
      if (armedUntil > 0) await capture(contents, 'final')
    })).finally(() => {
      ses.webRequest.onCompleted(null)
      ses.removeListener('will-download', onDownload)
      log('FINAL', { snapshots, clicks, responses, downloads, completed })
      console.log('日志已保存：' + logPath)
      win.destroy()
      app.quit()
    })
  })
  log('START')
  console.log('打开已有的 ChatGPT 生图会话。图片出现后按 F8，点击图片打开大图，再按 F8。\n手动点击网页里的下载按钮，保存成功后关闭探针。\n日志：' + logPath)
  await win.loadURL(start.href).catch(() => log('PAGE-LOAD-REJECTED'))
}).catch(() => { log('FATAL', { reason: 'startup-failed' }); console.error('日志：' + logPath); app.quit() })

app.on('window-all-closed', () => app.quit())
