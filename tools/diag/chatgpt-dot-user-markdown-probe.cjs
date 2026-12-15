/** User-run, read-only DOM structure probe for ChatGPT Dot user-message bubbles (.self .message-text). */
const { app, BrowserWindow, Menu, session } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const { createHmac, randomBytes } = require('node:crypto')

const ORIGIN = 'https://chatgpt.com'
const DOT_URL = ORIGIN + '/dots'
const WORLD = 1002
const MAX_LOG_BYTES = 4 * 1024 * 1024
const salt = randomBytes(32)
const alias = value => createHmac('sha256', salt).update(value).digest('hex').slice(0, 16)

const publicSegments = new Set(
  'api backend-api backend-anon v1 v2 f c g chat chats chatgpt dot dots conversation conversations thread threads message messages home task tasks'.split(' ')
)

function sanitizeRoute(raw) {
  try {
    const url = new URL(raw, ORIGIN)
    if (url.origin !== ORIGIN) {
      return { surface: url.protocol === 'https:' && /^(?:auth\.)?openai\.com$/.test(url.hostname) ? 'openai-auth' : 'external' }
    }
    const pathname = url.pathname
    const surface = /^\/dots?(?:\/|$)/.test(pathname) ? 'dot'
      : /^\/(?:g\/[^/]+\/)?c\/[^/]+\/?$/.test(pathname) ? 'chat-thread'
        : pathname === '/' ? 'chat-home' : 'other'
    const segments = pathname.split('/').slice(1, 12)
    const shape = '/' + segments.map(segment => !segment || publicSegments.has(segment) ? segment : ':ref').join('/')
    return { surface, shape, pathRef: alias(pathname) }
  } catch {
    return { surface: 'unavailable' }
  }
}

function redact(value) {
  if (!value || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(redact)
  if (Object.hasOwn(value, 'probeRef')) return alias(value.probeRef)
  if (Object.hasOwn(value, 'probeRoute')) return sanitizeRoute(value.probeRoute)
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, redact(entry)]))
}

function inspectUserBubbles() {
  if (location.origin !== 'https://chatgpt.com') return null
  const ROW_SELECTOR = '.messages-scroll article.message-row.self'
  const TRACKED_TAGS = [
    'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'div', 'span',
    'strong', 'b', 'em', 'i', 'del', 's', 'code', 'pre',
    'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'td', 'th',
    'blockquote', 'a', 'svg', 'button'
  ]
  const SAFE_DATA_ATTRS = new Set([
    'data-markdown-copy', 'data-d-default-strong', 'data-fitted-message-text',
    'data-code-block', 'data-code-block-source', 'data-message-render-skipped',
    'data-dot-message', 'data-markdown-text-style', 'data-slot', 'data-testid'
  ])
  const SAFE_ENUM = /^(?:true|false|inline-code|rich-block|assistant-message|user-message|separator|heading|presentation|none|list|listitem|group)$/i
  const isVisible = node => node.getClientRects().length > 0 && getComputedStyle(node).visibility === 'visible'
  const countChar = (text, re) => (String(text || '').match(re) || []).length

  const textHints = value => {
    const raw = String(value || '')
    const trimmed = raw.trim()
    const collapsed = raw.replace(/\s+/g, ' ').trim()
    let leadingSyntax = null
    if (/^###\s/.test(trimmed)) leadingSyntax = '###'
    else if (/^##\s/.test(trimmed)) leadingSyntax = '##'
    else if (/^#\s/.test(trimmed)) leadingSyntax = '#'
    else if (/^-{3,}(?:\s+-{2,})*\s*$/.test(trimmed)) leadingSyntax = 'dashes-line'
    else if (/^-{2,}$/.test(trimmed)) leadingSyntax = 'dashes'
    else if (/^\?\?\s/.test(trimmed)) leadingSyntax = '??'
    else if (/^\d+\.\s/.test(trimmed)) leadingSyntax = 'numbered-dot'
    else if (/^>\s/.test(trimmed)) leadingSyntax = '>'
    else if (/^[-*+]\s/.test(trimmed)) leadingSyntax = 'bullet'
    return {
      len: raw.length,
      trimmedLen: trimmed.length,
      leadingSyntax,
      isResultHeader: /^(?:【上一条命令执行结果】|【历史指令重新执行结果】)/.test(trimmed),
      isResultMeta: /^(?:结果|退出码|目录):\s/.test(trimmed),
      isNameLength: collapsed === 'Name Length',
      isDashSeparator: /^-{2,}\s+-{2,}$/.test(trimmed),
      isFileRowPattern: /\.(?:md|java|ts|tsx|js|mjs|json|txt|yml|yaml)\s+\d+$/i.test(trimmed),
      isDoubleQuestionPath: /^\?\?\s+\S+/.test(trimmed),
      hasDash: raw.includes('-'),
      hasDoubleDash: raw.includes('--'),
      hasEmDash: raw.includes('\u2014'),
      hasEnDash: raw.includes('\u2013'),
      hasHash: raw.includes('#'),
      hasZeroWidth: /[\u200b\u2060]/.test(raw),
      hasNbsp: raw.includes('\u00a0'),
      hasNewline: raw.includes('\n'),
      hasCarriageReturn: raw.includes('\r')
    }
  }

  let nodeBudget = 160
  let truncated = false
  function describeNode(element, depth) {
    if (nodeBudget <= 0) {
      truncated = true
      return null
    }
    nodeBudget--
    const tag = element.localName
    const cs = getComputedStyle(element)
    const dataAttrs = {}
    for (const name of element.getAttributeNames()) {
      if (!SAFE_DATA_ATTRS.has(name)) continue
      const val = element.getAttribute(name)
      if (val === '' || SAFE_ENUM.test(val || '')) dataAttrs[name] = val
      else dataAttrs[name] = { length: (val || '').length }
    }
    const role = element.getAttribute('role')
    const ariaHidden = element.getAttribute('aria-hidden')
    const rawText = element.textContent || ''
    const innerText = typeof element.innerText === 'string' ? element.innerText : rawText
    const directTextParts = []
    for (const child of element.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        const value = String(child.nodeValue || '')
        if (value.length > 0) directTextParts.push(textHints(value))
      }
    }
    const entry = {
      tag,
      classes: Array.from(element.classList).filter(c => /^[-a-z_][\w:/-]{0,48}$/i.test(c)).slice(0, 8),
      ...(role && /^[a-z-]{1,24}$/.test(role) ? { role } : {}),
      ...(ariaHidden !== null ? { ariaHidden } : {}),
      ...(Object.keys(dataAttrs).length ? { dataAttrs } : {}),
      style: {
        display: cs.display,
        fontSize: cs.fontSize,
        fontWeight: cs.fontWeight,
        marginTop: cs.marginTop,
        marginBottom: cs.marginBottom,
        borderTop: cs.borderTopStyle !== 'none' ? `${cs.borderTopWidth} ${cs.borderTopStyle}` : 'none',
        borderBottom: cs.borderBottomStyle !== 'none' ? `${cs.borderBottomWidth} ${cs.borderBottomStyle}` : 'none',
        height: cs.height
      },
      textLen: rawText.length,
      innerTextLen: innerText.length,
      ...(directTextParts.length ? { directTextNodes: directTextParts.slice(0, 12) } : {}),
      hints: textHints(rawText)
    }
    if (tag !== 'svg' && depth < 6 && element.children.length > 0) {
      const children = []
      for (const child of element.children) {
        const described = describeNode(child, depth + 1)
        if (!described) break
        children.push(described)
        if (children.length >= 40) {
          truncated = true
          break
        }
      }
      if (children.length) entry.children = children
    }
    return entry
  }

  const allRows = Array.from(document.querySelectorAll(ROW_SELECTOR))
  const visibleRows = allRows.filter(isVisible)
  const targetRows = (visibleRows.length ? visibleRows : allRows).slice(-5)

  const rows = targetRows.map((row, idx) => {
    const idAttrPresent = row.hasAttribute('data-message-id')
    const idVal = row.getAttribute('data-message-id') || ''
    const body = row.querySelector('.message-text')
    const rowInfo = {
      indexFromEnd: targetRows.length - 1 - idx,
      visible: isVisible(row),
      idAttrPresent,
      idEmpty: !idVal,
      idAlias: idVal ? { probeRef: idVal.slice(0, 256) } : null,
      classes: Array.from(row.classList).filter(c => /^[-a-z_][\w:/-]{0,48}$/i.test(c)).slice(0, 10),
      isPending: row.matches('.pending'),
      isRenderSkipped: row.matches('[data-message-render-skipped]'),
      hasMessageText: !!body
    }
    if (!body) return rowInfo

    nodeBudget = 160
    truncated = false
    const innerText = String(body.innerText || '')
    const textContent = String(body.textContent || '')
    const tagCounts = {}
    for (const tag of TRACKED_TAGS) {
      const count = body.querySelectorAll(tag).length
      if (count > 0) tagCounts[tag] = count
    }
    const lines = innerText.split(/\r?\n/)
    const nonEmptyLines = lines.filter(line => line.length > 0).slice(0, 40).map(textHints)
    const collapsedInner = innerText.replace(/\s+/g, ' ').trim()
    const collapsedRaw = textContent.replace(/\s+/g, ' ').trim()
    const isCommandResultBubble = /^(?:【上一条命令执行结果】|【历史指令重新执行结果】)/.test(innerText.trimStart())

    rowInfo.messageText = {
      isCommandResultBubble,
      innerTextLen: innerText.length,
      textContentLen: textContent.length,
      collapsedInnerLen: collapsedInner.length,
      collapsedRawLen: collapsedRaw.length,
      firstInnerLineIsHeader: isCommandResultBubble,
      tagCounts,
      ariaHiddenCount: body.querySelectorAll('[aria-hidden="true"]').length,
      ariaHiddenHrCount: body.querySelectorAll('hr[aria-hidden="true"]').length,
      roleSeparatorCount: body.querySelectorAll('[role="separator"]').length,
      dataMarkdownCopyCount: body.querySelectorAll('[data-markdown-copy]').length,
      dataFittedCount: body.querySelectorAll('[data-fitted-message-text]').length,
      dataDefaultStrongCount: body.querySelectorAll('[data-d-default-strong]').length,
      specialChars: {
        hash: countChar(textContent, /#/g),
        hyphen: countChar(textContent, /-/g),
        emDash: countChar(textContent, /\u2014/g),
        enDash: countChar(textContent, /\u2013/g),
        zwsp: countChar(textContent, /\u200b/g),
        wordJoiner: countChar(textContent, /\u2060/g),
        nbsp: countChar(textContent, /\u00a0/g),
        newline: countChar(textContent, /\n/g),
        carriageReturn: countChar(textContent, /\r/g),
        tab: countChar(textContent, /\t/g),
        asterisk: countChar(textContent, /\*/g),
        underscore: countChar(textContent, /_/g),
        backslash: countChar(textContent, /\\/g),
        question: countChar(textContent, /\?/g)
      },
      innerLineCount: lines.length,
      innerLines: nonEmptyLines,
      innerLinesTruncated: lines.filter(line => line.length > 0).length > 40,
      tree: describeNode(body, 0),
      treeTruncated: truncated
    }
    return rowInfo
  })

  return {
    page: { probeRoute: location.href },
    totalUserRows: allRows.length,
    visibleUserRows: visibleRows.length,
    inspectedCount: rows.length,
    rows
  }
}

async function main() {
  const start = new URL(process.env.PROBE_START_URL || DOT_URL)
  if (start.origin !== ORIGIN || start.username || start.password) {
    throw new Error('PROBE_START_URL 必须是 https://chatgpt.com 下的页面。')
  }
  const profiles = ['Web2Term', 'gpt-web-to-codex-terminal', 'GPT Web to Codex Terminal']
    .map(name => path.join(app.getPath('appData'), name))
  const profile = process.env.PROBE_USER_DATA || profiles.find(root => fs.existsSync(path.join(root, 'conversations.db'))) ||
    profiles.find(root => fs.existsSync(root)) || profiles[0]
  app.setPath('userData', profile)
  app.setPath('sessionData', profile)

  const directory = path.join(app.getPath('temp'), 'gpt-login-diag')
  fs.mkdirSync(directory, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const logPath = path.join(directory, `chatgpt-dot-user-markdown-${stamp}-${process.pid}.log`)
  let bytes = 0
  let logLimited = false
  let writeFailed = false

  function log(event, data = {}) {
    if (writeFailed) return
    const line = JSON.stringify({ at: new Date().toISOString(), event, ...data }) + '\n'
    if (bytes + Buffer.byteLength(line) > MAX_LOG_BYTES && !['LIMIT', 'FINAL', 'FATAL'].includes(event)) {
      if (!logLimited) log('LIMIT', { maxBytes: MAX_LOG_BYTES })
      logLimited = true
      return
    }
    try {
      fs.appendFileSync(logPath, line, 'utf8')
      bytes += Buffer.byteLength(line)
    } catch {
      writeFailed = true
      console.error('探针日志写入失败：' + logPath)
    }
  }

  console.log('Dot 用户气泡结构探针日志：' + logPath)
  const proxy = process.env.PROBE_PROXY || 'http://127.0.0.1:7897'
  log('START', {
    start: sanitizeRoute(start.href),
    electron: process.versions.electron,
    proxy: proxy === 'direct' ? 'direct' : 'fixed',
    profile: process.env.PROBE_USER_DATA ? 'override' : path.basename(profile),
    partition: process.env.PROBE_PARTITION ? 'override' : 'persist:chatgpt'
  })

  await app.whenReady()
  const ses = session.fromPartition(process.env.PROBE_PARTITION || 'persist:chatgpt')
  try {
    await ses.setProxy(proxy === 'direct' ? { mode: 'direct' } : { mode: 'fixed_servers', proxyRules: proxy })
  } catch {
    log('FATAL', { cause: 'proxy-setup' })
    throw new Error('探针代理初始化失败。')
  }

  const baseTitle = 'Dot 用户气泡结构探针 · 打开目标对话并看到紫底气泡后按 F8'
  const win = new BrowserWindow({
    width: 1400,
    height: 940,
    title: baseTitle,
    webPreferences: {
      session: ses,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/' + process.versions.chrome + ' Safari/537.36'
    }
  })
  const contents = win.webContents
  const scriptCode = `(${inspectUserBubbles.toString()})()`
  let closing = false
  let inFlight = null
  let sequence = 0

  async function capture(reason) {
    if (closing || inFlight || logLimited || win.isDestroyed()) return
    const url = contents.getURL()
    if (!url.startsWith(ORIGIN + '/')) {
      log('SKIP', { reason, page: sanitizeRoute(url) })
      return
    }
    inFlight = (async () => {
      try {
        const raw = await Promise.race([
          contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: scriptCode }]),
          new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3000))
        ])
        if (!raw) {
          log('EMPTY', { reason, page: sanitizeRoute(url) })
          return
        }
        const id = ++sequence
        log('USER-BUBBLES', { sequence: id, reason, ...redact(raw) })
        win.setTitle(`${baseTitle} · 已采集 #${id}`)
        console.log(`已采集 #${id}（reason=${reason}，可见用户气泡=${raw.visibleUserRows}，采样=${raw.inspectedCount}）`)
      } catch (error) {
        log('CAPTURE-FAILED', { reason, page: sanitizeRoute(url), error: error?.message === 'timeout' ? 'timeout' : 'exec-failed' })
        console.error('采样失败，请确认已打开目标 Dot 对话后重试 F8。')
      }
    })().finally(() => { inFlight = null })
    await inFlight
  }

  win.on('page-title-updated', event => event.preventDefault())
  win.setMenu(Menu.buildFromTemplate([
    { label: '采集用户气泡 (F8)', accelerator: 'F8', click: () => { void capture('F8') } },
    { label: '转到', submenu: [
      { label: 'Dot 列表', click: () => { void contents.loadURL(DOT_URL).catch(() => {}) } },
      { role: 'reload', label: '刷新', accelerator: 'F5' }
    ] }
  ]))
  contents.setWindowOpenHandler(({ url }) => {
    log('POPUP-DENIED', { page: sanitizeRoute(url) })
    return { action: 'deny' }
  })
  contents.on('did-fail-load', (_event, code, _desc, url, isMainFrame) => {
    if (isMainFrame && code !== -3) log('LOAD-FAILED', { page: sanitizeRoute(url), code })
  })
  contents.on('render-process-gone', (_event, details) => {
    log('RENDERER-GONE', { reason: details.reason, exitCode: details.exitCode })
  })
  win.on('close', event => {
    event.preventDefault()
    if (closing) return
    closing = true
    void (async () => {
      if (inFlight) await inFlight
      log('FINAL', { captures: sequence, logLimited })
      console.log((writeFailed ? '日志可能不完整：' : '日志已保存：') + logPath)
    })().finally(() => {
      win.destroy()
      app.quit()
    })
  })

  void contents.loadURL(start.href).catch(error => {
    if (error.code !== 'ERR_ABORTED') log('LOAD-REJECTED', { page: sanitizeRoute(start.href) })
  })
}

main().catch(error => {
  console.error(error?.message === 'PROBE_START_URL 必须是 https://chatgpt.com 下的页面。'
    ? error.message
    : 'Dot 用户气泡结构探针启动失败。请检查代理和日志目录。')
  app.quit()
})
