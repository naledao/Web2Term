/**
 * User-run, read-only Claude thinking-structure probe, for showing Claude's thinking in 专注对话.
 *
 * Run from the repository root after exiting Web2Term (including its system tray):
 *   .\node_modules\electron\dist\electron.exe .\tools\diag\claude-thinking-probe.cjs
 *
 * Optional overrides:
 *   PROBE_START_URL   https://claude.ai/new or https://claude.ai/chat/<id>
 *   PROBE_PARTITION   persist:claude (or persist:claude-<accountId>)
 *   PROBE_USER_DATA   existing Web2Term profile directory
 *   PROBE_PROXY       http://127.0.0.1:7897 (default), or 'direct' / ''
 *   PROBE_LOG_DIR     override log directory (default %TEMP%\gpt-login-diag)
 */
const { app, BrowserWindow, Menu, dialog, session } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { Script } = require('node:vm')

const ORIGIN = 'https://claude.ai'
const EXPLICIT_PARTITION = process.env.PROBE_PARTITION || ''
const CONVERSATION_PATH = /^\/chat\/([^/?#]+)\/?$/i
const HOME_PATH = /^\/(?:new)?\/?$/i
const directory = process.env.PROBE_LOG_DIR || path.join(app.getPath('temp'), 'gpt-login-diag')
fs.mkdirSync(directory, { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid
const logPath = path.join(directory, `claude-thinking-${stamp}.log`)

const config = {
  key: '__claudeThinkingProbe_' + randomUUID().replace(/-/g, ''),
  tag: '[claude-thinking-' + randomUUID() + '] '
}
const digest = value => createHash('sha256').update(String(value)).digest('hex').slice(0, 12)

app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled')

let written = 0
const MAX_LOG_BYTES = 4 * 1024 * 1024
function log(event, data = {}) {
  const line = JSON.stringify({ at: new Date().toISOString(), event, ...data }) + '\n'
  const bytes = Buffer.byteLength(line)
  if (written + bytes > MAX_LOG_BYTES - (['COVERAGE', 'FINAL', 'FATAL'].includes(event) ? 0 : 4096)) return false
  try {
    fs.appendFileSync(logPath, line, 'utf8')
    written += bytes
  } catch {
    console.error('诊断日志写入失败：', logPath)
    return false
  }
  if (!['SNAPSHOT', 'STRUCTURE', 'PAGE-EVENT'].includes(event)) console.log(line.trimEnd())
  return true
}

function routeInfo(raw) {
  try {
    const url = new URL(raw)
    if (url.origin !== ORIGIN) return { origin: url.origin, kind: 'external', conversation: null }
    const chat = CONVERSATION_PATH.exec(url.pathname)
    if (chat) return { origin: ORIGIN, kind: 'conversation', conversation: digest(chat[1]) }
    if (HOME_PATH.test(url.pathname)) return { origin: ORIGIN, kind: 'home', conversation: null }
    if (/^\/login/i.test(url.pathname)) return { origin: ORIGIN, kind: 'login', conversation: null }
    return { origin: ORIGIN, kind: 'other', conversation: null }
  } catch {
    return { origin: null, kind: 'unavailable', conversation: null }
  }
}

const chromeVersion = String(process.versions.chrome)
const majorVersion = chromeVersion.split('.')[0]
const CHROME_BRANDS = `"Google Chrome";v="${majorVersion}", "Chromium";v="${majorVersion}", "Not(A:Brand";v="24"`
const CHROME_FULL_VERSION_LIST = `"Google Chrome";v="${chromeVersion}", "Chromium";v="${chromeVersion}", "Not(A:Brand";v="24.0.0.0"`

function chromeLikeUserAgent() {
  const platformToken = process.platform === 'win32'
    ? 'Windows NT 10.0; Win64; x64'
    : process.platform === 'darwin'
      ? 'Macintosh; Intel Mac OS X 10_15_7'
      : 'X11; Linux x86_64'
  return `Mozilla/5.0 (${platformToken}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`
}

const GOOGLE_AUTH_HOSTS = new Set(['accounts.google.com', 'accounts.youtube.com'])
const FIREFOX_VERSION = '140.0'
function googleAuthUserAgent() {
  const platformToken = process.platform === 'win32'
    ? 'Windows NT 10.0; Win64; x64'
    : process.platform === 'darwin'
      ? 'Macintosh; Intel Mac OS X 10.15'
      : 'X11; Linux x86_64'
  return `Mozilla/5.0 (${platformToken}; rv:${FIREFOX_VERSION}) Gecko/20100101 Firefox/${FIREFOX_VERSION}`
}

let notedIdentity = false
function installChromeIdentity(ses) {
  // Single onBeforeSendHeaders slot for the whole partition; never register a second one.
  ses.webRequest.onBeforeSendHeaders({ urls: ['*://*/*'] }, (details, callback) => {
    const headers = { ...details.requestHeaders }
    let touched = false
    let googleAuth = false
    let host = ''
    try {
      host = new URL(details.url).hostname.toLowerCase()
      googleAuth = GOOGLE_AUTH_HOSTS.has(host)
    } catch { /* ignore */ }

    for (const name of Object.keys(headers)) {
      const lower = name.toLowerCase()
      if (googleAuth) {
        if (lower.startsWith('sec-ch-ua')) {
          delete headers[name]
          touched = true
        } else if (lower === 'user-agent') {
          headers[name] = googleAuthUserAgent()
          touched = true
        }
        continue
      }
      if (lower === 'sec-ch-ua') {
        headers[name] = CHROME_BRANDS
        touched = true
      } else if (lower === 'sec-ch-ua-full-version-list') {
        headers[name] = CHROME_FULL_VERSION_LIST
        touched = true
      } else if (lower === 'sec-ch-ua-full-version') {
        headers[name] = `"${chromeVersion}"`
        touched = true
      } else if (lower === 'user-agent') {
        headers[name] = chromeLikeUserAgent()
        touched = true
      }
    }

    if (!notedIdentity && touched && /(^|\.)(claude\.ai|anthropic\.com)$/.test(host)) {
      notedIdentity = true
      const beforeKey = Object.keys(details.requestHeaders || {}).find(key => key.toLowerCase() === 'sec-ch-ua')
      log('IDENTITY-PATCH', {
        host,
        secChUaBefore: beforeKey ? details.requestHeaders[beforeKey] : '(absent)',
        secChUaAfter: CHROME_BRANDS
      })
    }
    callback({ requestHeaders: headers })
  })
}

/**
 * Self-contained DOM inspector executed in isolated world 1001.
 * Never clicks, types, reads storage/cookies, or records message/thinking content.
 */
function inspectClaudeThinking(config) {
  if (location.origin !== 'https://claude.ai') return null

  // Independent copies of the shipped CLAUDE_PAGE selectors (src/shared/platforms.ts).
  const TRANSCRIPT_ROW = '[data-testid="transcript-row"]'
  const USER_MSG = '[data-testid="user-message"]'
  const USER_WRAPPER = '[class~="group/message-row"][class~="ms-auto"]'
  const ASSISTANT_MSG = '[data-testid="assistant-message"]'
  const RESPONSE_FONT = '[class*="font-claude-response"]'
  const COMPOSER = 'div[contenteditable="true"][data-testid="chat-input"], div.ProseMirror[contenteditable="true"], div[contenteditable="true"]'
  const STOP = ['button[aria-label="Stop response"]', 'button[aria-label="停止响应"]', 'button[aria-label="Stop generating"]', 'button[aria-label="停止生成"]']

  // Only strictly fixed UI captions are ever written verbatim; model-generated summaries and
  // thinking steps are reduced to lengths.
  const THINKING_LIKE = /^(?:Thinking|Thought for|Thought|Show thinking|Hide thinking|Show thoughts|Hide thoughts|View thinking|Searching|Searched|思考中|正在思考|深度思考|扩展思考|已思考|思考了|思考过程)/i
  const SAFE_CAPTION = /^(?:Thinking deeply|Thinking|Thought for\s+(?:\d+\s*(?:h|hr|hrs|hours?|m|min|mins|minutes?|s|sec|secs|seconds?)\s*)+|Show thinking|Hide thinking|Show thoughts|Hide thoughts|Show more|Show less|View thinking|Expand|Collapse|Done|Running|Claude responded:?|Searching(?:\s+the\s+web)?|Searched(?:\s+the\s+web)?|Web\s+search|思考中|正在思考|深度思考|扩展思考|思考过程|已思考(?:\s*\d+\s*(?:小时|分钟|分|秒钟|秒))+|思考了(?:\s*\d+\s*(?:小时|分钟|分|秒钟|秒))+|展开思考过程|收起思考过程|显示思考过程|隐藏思考过程|展开|收起)(?:\s*(?:\.{1,3}|…))?$/i
  const NAME_HINT = /think|thought|reason|cot|collaps|expand|disclos|accordion|step|timeline|status|cds-row|step-key|item-key|standard-markdown/i

  const collapse = value => String(value || '').replace(/\s+/g, ' ').trim()
  const round = number => Math.round(number * 10) / 10
  const safeToken = value => typeof value === 'string' && /^[a-z0-9_.:-]{1,80}$/i.test(value) ? value : undefined
  const safeCaption = value => {
    const text = collapse(value)
    if (!text || text.length > 80) return null
    return SAFE_CAPTION.test(text) ? text : null
  }
  const labelMeta = value => {
    const text = collapse(value)
    if (!text) return null
    const exact = safeCaption(text)
    if (exact) return exact
    return (THINKING_LIKE.test(text) ? '[thinking-like chars=' : '[text chars=') + text.length + ']'
  }

  let state = globalThis[config.key]
  if (!state) {
    state = { nodes: new WeakMap(), sequence: 0, ids: new Map(), observer: null }
    globalThis[config.key] = state
  }
  const alias = node => {
    if (!node) return undefined
    if (!state.nodes.has(node)) state.nodes.set(node, 'n' + (++state.sequence))
    return state.nodes.get(node)
  }
  const idRef = value => {
    if (!value) return undefined
    if (!state.ids.has(value) && state.ids.size < 500) state.ids.set(value, 'id-' + (state.ids.size + 1))
    return state.ids.get(value) || 'id-limit'
  }

  const hiddenReasonOf = node => {
    if (!node || !node.isConnected) return 'detached'
    if (node.hasAttribute('hidden') || node.closest('[hidden]')) return 'hidden-attr'
    if (node.closest('[inert]')) return 'inert'
    const css = getComputedStyle(node)
    if (css.display === 'none') return 'display-none'
    if (css.visibility === 'hidden' || css.visibility === 'collapse') return 'visibility-' + css.visibility
    if (Number(css.opacity) === 0) return 'opacity-0'
    if (node.getClientRects().length === 0) return 'no-rects'
    const rect = node.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return 'zero-size'
    return null
  }
  const isVisible = node => hiddenReasonOf(node) === null

  const cssHintOf = node => {
    const css = getComputedStyle(node)
    const rect = node.getBoundingClientRect()
    const hint = {}
    if (css.display !== 'block') hint.display = css.display
    if (css.visibility !== 'visible') hint.visibility = css.visibility
    if (Number(css.opacity) < 1) hint.opacity = css.opacity
    if (css.overflow !== 'visible') hint.overflow = css.overflow
    if (css.overflowY !== 'visible' && css.overflowY !== css.overflow) hint.overflowY = css.overflowY
    if (css.gridTemplateRows && css.gridTemplateRows !== 'none') hint.gridTemplateRows = css.gridTemplateRows
    if (css.maxHeight && css.maxHeight !== 'none') hint.maxHeight = css.maxHeight
    if (rect.height <= 4 || hiddenReasonOf(node)) hint.height = round(rect.height)
    return Object.keys(hint).length ? hint : undefined
  }

  const attrsOf = node => {
    const result = {}
    const cls = typeof node.className === 'string' ? collapse(node.className) : ''
    if (cls) result.class = cls.slice(0, 320)
    for (const name of ['role', 'type', 'aria-expanded', 'aria-hidden', 'aria-busy', 'aria-live', 'aria-haspopup', 'aria-current', 'data-state', 'data-status', 'data-is-streaming', 'open', 'hidden', 'inert', 'disabled', 'tabindex']) {
      const value = node.getAttribute(name)
      if (value === null) continue
      result[name] = value === '' ? '' : (/^[\w .:/-]{0,80}$/.test(value) ? value : '[chars=' + value.length + ']')
    }
    for (const name of ['data-testid', 'data-test-id']) {
      const value = node.getAttribute(name)
      if (value !== null) result[name] = safeToken(value) || '[chars=' + value.length + ']'
    }
    const rsIndex = node.getAttribute('data-rs-index')
    if (rsIndex !== null) result['data-rs-index'] = /^-?\d{1,6}$/.test(rsIndex) ? rsIndex : '[chars=' + rsIndex.length + ']'
    for (const name of ['aria-label', 'title']) {
      const value = node.getAttribute(name)
      if (value !== null) result[name] = labelMeta(value)
    }
    for (const name of ['aria-controls', 'aria-labelledby', 'aria-describedby']) {
      const value = node.getAttribute(name)
      if (value) {
        result[name] = value.trim().split(/\s+/).slice(0, 4).map(id => idRef(id) + (document.getElementById(id) ? '@' + alias(document.getElementById(id)) : '')).join(' ')
      }
    }
    if (node.hasAttribute('id')) result.id = idRef(node.getAttribute('id'))
    const dataNames = [...node.attributes].map(attr => attr.name).filter(name => name.startsWith('data-') && !['data-testid', 'data-test-id', 'data-state', 'data-status', 'data-is-streaming', 'data-rs-index'].includes(name))
    if (dataNames.length) result.dataNames = dataNames.slice(0, 20)
    return result
  }

  const describe = (node, withCss = false) => {
    if (!node) return null
    const rect = node.getBoundingClientRect()
    const hiddenReason = hiddenReasonOf(node)
    return {
      node: alias(node),
      tag: node.tagName.toLowerCase(),
      attrs: attrsOf(node),
      visible: hiddenReason === null,
      ...(hiddenReason ? { hiddenReason } : {}),
      ...(withCss || hiddenReason ? { css: cssHintOf(node) } : {}),
      bounds: { x: round(rect.x), y: round(rect.y), width: round(rect.width), height: round(rect.height) },
      childCount: node.childElementCount,
      textChars: collapse(node.textContent).length
    }
  }

  const relation = (a, b) => {
    if (!a || !b) return 'absent'
    if (a === b) return 'same'
    if (a.contains(b)) return 'contains'
    if (b.contains(a)) return 'inside'
    return a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? 'before' : 'after'
  }

  const challenge = /cdn-cgi\/challenge|__cf_chl/i.test(location.href) ||
    /just a moment|验证|verify you are human/i.test(document.title)
  const composer = [...document.querySelectorAll(COMPOSER)].find(isVisible) || null
  const stopFound = STOP.some(selector => [...document.querySelectorAll(selector)].some(isVisible))

  const allTranscriptRows = [...document.querySelectorAll(TRANSCRIPT_ROW)]
  const allUsers = [...document.querySelectorAll(USER_MSG)]
  const allAssistants = [...document.querySelectorAll(ASSISTANT_MSG)]
  const newestUser = allUsers.at(-1) || [...document.querySelectorAll(USER_WRAPPER)].at(-1) || null

  const rowPool = allTranscriptRows.length
    ? allTranscriptRows
    : [...new Set(allAssistants.map(node => node.closest('[class~="group/message-row"]') || node.parentElement || node))]

  const relevantRows = rowPool.filter(row =>
    row.querySelector(ASSISTANT_MSG) ||
    row.matches?.(ASSISTANT_MSG) ||
    (newestUser && !row.contains(newestUser) && (newestUser.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING))
  )
  const sampledRows = (relevantRows.length ? relevantRows : rowPool).slice(-4)

  const escape = value => String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch])
  const CONTROL_SEL = 'button, [role="button"], summary, details, [aria-expanded], [data-state]'

  const turns = sampledRows.map((row, index) => {
    const assistants = row.matches(ASSISTANT_MSG) ? [row] : [...row.querySelectorAll(ASSISTANT_MSG)]
    const assistant = assistants.at(-1) || null
    const responseFontNodes = [...row.querySelectorAll(RESPONSE_FONT)]
    const controlNodes = [...row.querySelectorAll(CONTROL_SEL)].filter(node => !node.closest('pre, code'))
    const controlledIds = new Set()
    const relatedPanels = new Set()
    for (const control of controlNodes) {
      for (const id of (control.getAttribute('aria-controls') || '').trim().split(/\s+/).filter(Boolean)) {
        controlledIds.add(id)
        const target = document.getElementById(id)
        if (target) relatedPanels.add(target)
      }
      if (control.hasAttribute('aria-expanded') || control.hasAttribute('data-state')) {
        if (control.nextElementSibling) relatedPanels.add(control.nextElementSibling)
        if (control.parentElement && control.parentElement !== row && control.parentElement.nextElementSibling) {
          relatedPanels.add(control.parentElement.nextElementSibling)
        }
      }
    }

    const controls = controlNodes.slice(0, 30).map(control => {
      const ownText = collapse([...control.childNodes].filter(child => child.nodeType === 3).map(child => child.nodeValue).join(' '))
      const wholeText = collapse(control.textContent)
      const targetIds = (control.getAttribute('aria-controls') || '').trim().split(/\s+/).filter(Boolean).slice(0, 4)
      const targets = targetIds.map(id => document.getElementById(id)).filter(Boolean).map(target => describe(target, true))
      const parent = control.parentElement
      const next = control.nextElementSibling
      const parentNext = parent && parent !== row ? parent.nextElementSibling : null
      return {
        ...describe(control, true),
        role: safeToken(control.getAttribute('role')),
        testId: safeToken(control.getAttribute('data-testid')) || safeToken(control.getAttribute('data-test-id')),
        ariaExpanded: control.getAttribute('aria-expanded'),
        dataState: control.getAttribute('data-state'),
        safeCaption: safeCaption(wholeText) || safeCaption(ownText) || safeCaption(control.getAttribute('aria-label')),
        location: !assistant ? 'no-assistant' : assistant.contains(control) ? 'inside-assistant' :
          (control.compareDocumentPosition(assistant) & Node.DOCUMENT_POSITION_FOLLOWING) ? 'before-assistant' : 'after-assistant',
        inResponseFont: responseFontNodes.some(font => font === control || font.contains(control)),
        targets: targets.length ? targets : undefined,
        parent: parent ? { node: alias(parent), tag: parent.tagName.toLowerCase(), classes: collapse(parent.className).slice(0, 140), testId: safeToken(parent.getAttribute('data-testid')) } : null,
        nextSibling: next ? describe(next, true) : null,
        parentNextSibling: parentNext ? describe(parentNext, true) : null
      }
    })

    const responseFonts = responseFontNodes.slice(0, 20).map(font => ({
      ...describe(font, true),
      insideAssistant: !!(assistant && (assistant === font || assistant.contains(font))),
      insideExpandable: !!font.closest('[aria-expanded], [data-state], details'),
      relationToAssistant: relation(font, assistant),
      firstChildTags: [...font.children].slice(0, 8).map(child => child.tagName.toLowerCase())
    }))

    const candidateMap = new Map()
    const addCandidate = (node, why) => {
      if (!node || node === row || node.closest(USER_MSG)) return
      if (!candidateMap.has(node)) candidateMap.set(node, new Set())
      candidateMap.get(node).add(why)
    }
    for (const el of row.querySelectorAll('*')) {
      if (el.closest('pre, code, svg')) continue
      const cls = typeof el.className === 'string' ? el.className : ''
      const testId = el.getAttribute('data-testid') || el.getAttribute('data-test-id') || ''
      const aria = el.getAttribute('aria-label') || ''
      if (NAME_HINT.test(cls) || NAME_HINT.test(testId) || NAME_HINT.test(aria) || el.tagName === 'DETAILS' || el.hasAttribute('aria-expanded')) {
        addCandidate(el, 'attribute-or-class')
      }
      if (el.id && controlledIds.has(el.id)) addCandidate(el, 'aria-controls-target')
      const own = collapse([...el.childNodes].filter(child => child.nodeType === 3).map(child => child.nodeValue).join(' '))
      const whole = collapse(el.textContent)
      if ((own && own.length <= 120 && THINKING_LIKE.test(own)) ||
        (whole && whole.length <= 120 && el.childElementCount <= 4 && THINKING_LIKE.test(whole))) {
        addCandidate(el, 'thinking-caption')
      }
    }

    const thinkingCandidates = [...candidateMap.entries()].slice(0, 25).map(([node, reasons]) => {
      const whole = collapse(node.textContent)
      const own = collapse([...node.childNodes].filter(child => child.nodeType === 3).map(child => child.nodeValue).join(' '))
      return {
        why: [...reasons],
        ...describe(node, true),
        safeCaption: safeCaption(own) || safeCaption(whole) || safeCaption(node.getAttribute('aria-label')),
        inAssistant: !!(assistant && (assistant === node || assistant.contains(node))),
        inResponseFont: responseFontNodes.some(font => font === node || font.contains(node)),
        relationToFirstResponseFont: relation(node, responseFontNodes[0] || null)
      }
    })

    const hasInteractiveOrMarker = el => !!(el.matches?.(CONTROL_SEL) || el.matches?.(RESPONSE_FONT) ||
      el.matches?.(ASSISTANT_MSG) || el.matches?.(USER_MSG) || el.querySelector?.(CONTROL_SEL) ||
      el.getAttribute('data-testid') || (el.id && controlledIds.has(el.id)))

    const structure = (node, budget, depth = 0) => {
      if (budget.left-- <= 0) return ''
      if (node.nodeType === 3) {
        const text = collapse(node.nodeValue)
        if (!text) return ''
        const exact = safeCaption(text)
        return escape(exact ? '[caption: ' + exact + ']' : '[text chars=' + text.length + ']')
      }
      if (node.nodeType !== 1 || /^(SCRIPT|STYLE|NOSCRIPT|LINK|META)$/i.test(node.tagName)) return ''
      const tag = node.tagName.toLowerCase()
      if (tag === 'svg') {
        const rect = node.getBoundingClientRect()
        return '<svg w="' + round(rect.width) + '" h="' + round(rect.height) + '"' +
          (typeof node.className?.baseVal === 'string' && node.className.baseVal ? ' class="' + escape(collapse(node.className.baseVal).slice(0, 120)) + '"' : '') + '/>'
      }
      if (tag === 'img') {
        const rect = node.getBoundingClientRect()
        return '<img w="' + round(rect.width) + '" h="' + round(rect.height) + '"/>'
      }
      const attrs = attrsOf(node)
      const marks = [
        node === row && 'ROW',
        node.matches(USER_MSG) && 'USER',
        node.matches(ASSISTANT_MSG) && 'ASSISTANT',
        node.matches(RESPONSE_FONT) && 'RESPONSE-FONT',
        node.hasAttribute('aria-expanded') && 'EXPANDABLE',
        node.id && controlledIds.has(node.id) && 'CONTROLLED-PANEL',
        relatedPanels.has(node) && 'RELATED-PANEL',
        node.matches('.sr-only') && 'SR-ONLY'
      ].filter(Boolean)
      const hidden = hiddenReasonOf(node)
      const clsStr = typeof node.className === 'string' ? node.className : ''
      const hint = hidden || node.hasAttribute('aria-expanded') || node.hasAttribute('data-state') ||
        (node.id && controlledIds.has(node.id)) || relatedPanels.has(node) || /grid-rows|overflow-hidden|max-h/i.test(clsStr)
        ? cssHintOf(node) : null
      let attrText = Object.entries(attrs).map(([key, value]) => {
        const serialized = Array.isArray(value) ? value.join(',') : value == null ? '' : String(value)
        return ' ' + key + '="' + escape(serialized) + '"'
      }).join('')
      attrText += ' probe-node="' + alias(node) + '"'
      if (marks.length) attrText += ' probe-mark="' + marks.join(' ') + '"'
      if (hidden) attrText += ' probe-hidden="' + escape(hidden) + '"'
      if (hint) attrText += ' probe-css="' + escape(JSON.stringify(hint)) + '"'

      if (node.matches(USER_MSG)) {
        return '<' + tag + attrText + '>[user text chars=' + collapse(node.textContent).length + ']</' + tag + '>'
      }
      if (tag === 'pre' || (tag === 'code' && !node.closest('pre') && String(node.textContent || '').includes('\n'))) {
        return '<' + tag + attrText + '>[code chars=' + String(node.textContent || '').length + ']</' + tag + '>'
      }
      if (depth >= 26) return '<' + tag + attrText + '>[depth limit chars=' + collapse(node.textContent).length + ']</' + tag + '>'

      const children = [...node.childNodes]
      // Summarize long runs of plain prose/step-paragraph siblings while preserving toggles & step cards.
      const elemChildren = children.filter(child => child.nodeType === 1)
      const hasLooseText = children.some(child => child.nodeType === 3 && collapse(child.nodeValue))
      const insideThinking = !!node.closest('[aria-expanded], [data-state], details') || (node.id && controlledIds.has(node.id)) ||
        relatedPanels.has(node) || [...relatedPanels].some(panel => panel.contains(node)) ||
        thinkingCandidates.some(item => item.node === alias(node))
      const plainChildren = elemChildren.length > 8 && elemChildren.every(child => !hasInteractiveOrMarker(child))
      const plainProseList = elemChildren.length > 8 && elemChildren.every(child => /^(P|LI|TR|H[1-6])$/i.test(child.tagName) && !hasInteractiveOrMarker(child))
      const plainEngineRuns = elemChildren.length > 8 && elemChildren.every(child => child.hasAttribute('data-transcript-engine-root') && !child.querySelector(CONTROL_SEL))
      if (!hasLooseText && (plainEngineRuns || (!insideThinking && (plainProseList || plainChildren)))) {
        const head = elemChildren.slice(0, 4).map(child => structure(child, budget, depth + 1)).join('')
        const tail = elemChildren.slice(-2).map(child => structure(child, budget, depth + 1)).join('')
        return '<' + tag + attrText + '>' + head + '<!-- omitted ' + (elemChildren.length - 6) + ' similar siblings -->' + tail + '</' + tag + '>'
      }
      const cap = insideThinking ? 32 : 20
      let emitted = 0
      let out = ''
      for (const child of children) {
        if (child.nodeType === 1 && ++emitted > cap) {
          out += '<!-- omitted ' + (elemChildren.length - cap) + ' element siblings -->'
          break
        }
        out += structure(child, budget, depth + 1)
      }
      return '<' + tag + attrText + '>' + out + '</' + tag + '>'
    }

    const statusNodes = [...row.querySelectorAll('.group\\/status, [data-item-key], [data-step-key]')].slice(0, 30).map(el => {
      const toggle = el.querySelector(':scope [data-cds-row-toggle]')
      const panel = [...el.children].find(child => child.hasAttribute('data-cds-row-panel')) || null
      const titleEl = el.querySelector(':scope [data-morph-key], :scope [data-cds-row-title]')
      const titleText = collapse(titleEl?.textContent || '')
      return {
        node: alias(el),
        kind: el.hasAttribute('data-step-key') ? 'step' : el.hasAttribute('data-item-key') ? 'item' : 'status',
        dataState: el.getAttribute('data-state'),
        open: el.hasAttribute('data-open'),
        closed: el.hasAttribute('data-closed'),
        toggleExpanded: toggle?.getAttribute('aria-expanded') ?? null,
        panelPresent: !!panel,
        panelVisible: panel ? isVisible(panel) : false,
        panelParagraphs: panel ? panel.querySelectorAll('[data-transcript-engine-root]').length : 0,
        panelStandardMarkdown: panel ? panel.querySelectorAll('.standard-markdown').length : 0,
        safeTitle: safeCaption(titleText) || (titleText ? '[chars=' + titleText.length + ']' : null),
        textChars: collapse(el.textContent).length
      }
    })
    const allStandardMarkdown = [...row.querySelectorAll('.standard-markdown')]
    const answerSummary = {
      standardMarkdownCount: allStandardMarkdown.length,
      standardMarkdownInsidePanel: allStandardMarkdown.filter(el => !!el.closest('[data-cds-row-panel]')).length,
      standardMarkdownOutsidePanel: allStandardMarkdown.filter(el => !el.closest('[data-cds-row-panel]')).slice(0, 10).map(el => ({
        ...describe(el),
        inAssistant: !!(assistant && assistant.contains(el)),
        hasPerfReplyText: el.hasAttribute('data-perf-reply-text')
      })),
      perfReplyTextOutsidePanel: [...row.querySelectorAll('[data-perf-reply-text]')].filter(el => !el.closest('[data-cds-row-panel]')).length
    }

    const budget = { left: 750 }
    return {
      index,
      row: describe(row),
      relationToNewestUser: relation(row, newestUser),
      hasUser: !!row.querySelector(USER_MSG),
      assistantCount: assistants.length,
      assistant: assistant ? {
        ...describe(assistant),
        streaming: assistant.getAttribute('data-is-streaming')
      } : null,
      statusItems: statusNodes,
      answerSummary,
      responseFonts,
      controls,
      thinkingCandidates,
      markup: structure(row, budget),
      markupTruncated: budget.left < 0
    }
  })

  const testIdHistogram = {}
  const hintClasses = {}
  for (const row of sampledRows) {
    for (const el of row.querySelectorAll('*')) {
      const tid = el.getAttribute('data-testid') || el.getAttribute('data-test-id')
      if (tid) testIdHistogram[tid] = (testIdHistogram[tid] || 0) + 1
      for (const cls of el.classList) {
        if (NAME_HINT.test(cls) || /grid-rows|overflow-hidden|max-h|sr-only|border|rounded/i.test(cls)) {
          hintClasses[cls] = (hintClasses[cls] || 0) + 1
        }
      }
    }
  }

  // Check if anything thinking-related exists inside <main> outside the sampled rows.
  const main = document.querySelector('main') || document.body
  const globalOutsideHints = main ? [...main.querySelectorAll('[data-testid*="think" i], [class*="think" i], [class*="thought" i], [aria-expanded], details')]
    .filter(el => !sampledRows.some(row => row === el || row.contains(el)) && !el.closest('nav, aside, [role="navigation"]'))
    .slice(-12)
    .map(el => ({
      ...describe(el),
      safeCaption: safeCaption(el.textContent) || safeCaption(el.getAttribute('aria-label'))
    })) : []

  return {
    readyState: document.readyState,
    challenge,
    ready: !!composer,
    stopFound,
    viewport: { width: innerWidth, height: innerHeight },
    counts: {
      transcriptRows: allTranscriptRows.length,
      userMessages: allUsers.length,
      assistantMessages: allAssistants.length,
      streamingTrue: document.querySelectorAll('[data-testid="assistant-message"][data-is-streaming="true"]').length,
      streamingFalse: document.querySelectorAll('[data-testid="assistant-message"][data-is-streaming="false"]').length,
      responseFonts: document.querySelectorAll(RESPONSE_FONT).length,
      detailsElements: document.querySelectorAll('details').length,
      ariaExpanded: document.querySelectorAll('[aria-expanded]').length
    },
    turns,
    testIdHistogram,
    hintClasses,
    globalOutsideHints
  }
}

/** Passive page observer in isolated world 1001. */
function observeClaudeThinking(config) {
  if (location.origin !== 'https://claude.ai') return 'wrong-origin'
  if (globalThis[config.key]) return 'already-installed'
  const THINKING_LIKE = /^(?:Thinking|Thought for|Thought|Show thinking|Hide thinking|Show thoughts|Hide thoughts|View thinking|Searching|Searched|思考中|正在思考|深度思考|扩展思考|已思考|思考了|思考过程)/i
  const SAFE_CAPTION = /^(?:Thinking deeply|Thinking|Thought for\s+(?:\d+\s*(?:h|hr|hrs|hours?|m|min|mins|minutes?|s|sec|secs|seconds?)\s*)+|Show thinking|Hide thinking|Show thoughts|Hide thoughts|Show more|Show less|View thinking|Expand|Collapse|Done|Running|Claude responded:?|Searching(?:\s+the\s+web)?|Searched(?:\s+the\s+web)?|Web\s+search|思考中|正在思考|深度思考|扩展思考|思考过程|已思考(?:\s*\d+\s*(?:小时|分钟|分|秒钟|秒))+|思考了(?:\s*\d+\s*(?:小时|分钟|分|秒钟|秒))+|展开思考过程|收起思考过程|显示思考过程|隐藏思考过程|展开|收起)(?:\s*(?:\.{1,3}|…))?$/i
  const collapse = value => String(value || '').replace(/\s+/g, ' ').trim()
  const labelMeta = value => {
    const text = collapse(value)
    if (!text) return ''
    if (text.length <= 80 && SAFE_CAPTION.test(text)) return text
    return (THINKING_LIKE.test(text) ? '[thinking-like chars=' : '[label chars=') + text.length + ']'
  }
  const emit = (event, data = {}) => {
    console.log(config.tag + JSON.stringify({ event, ...data, href: location.href }))
  }
  let mutationTimer = null
  let counts = { attributes: 0, childList: 0, characterData: 0 }
  document.addEventListener('click', event => {
    if (!event.isTrusted || !(event.target instanceof Element)) return
    if (event.target.closest('nav, aside, [role="navigation"]')) return
    const control = event.target.closest('button, [role="button"], summary, [aria-expanded], [data-state]') || event.target
    const text = collapse(control.textContent || control.getAttribute('aria-label') || '')
    emit('click', {
      tag: control.tagName.toLowerCase(),
      testId: control.getAttribute('data-testid') || control.getAttribute('data-test-id') || undefined,
      role: control.getAttribute('role') || undefined,
      ariaExpanded: control.getAttribute('aria-expanded'),
      dataState: control.getAttribute('data-state'),
      classes: typeof control.className === 'string' ? control.className.slice(0, 180) : '',
      label: labelMeta(text),
      inAssistant: !!control.closest('[data-testid="assistant-message"]'),
      inTranscriptRow: !!control.closest('[data-testid="transcript-row"]'),
      inResponseFont: !!control.closest('[class*="font-claude-response"]')
    })
  }, { capture: true, passive: true })

  document.addEventListener('keydown', event => {
    if (!event.isTrusted || event.key !== 'Enter' || event.repeat || !(event.target instanceof Element)) return
    if (event.target.closest('[contenteditable="true"], textarea')) {
      emit('enter', { shift: event.shiftKey, composing: event.isComposing === true })
    }
  }, { capture: true, passive: true })

  document.addEventListener('toggle', event => {
    if (event.target instanceof HTMLDetailsElement) {
      emit('details-toggle', { open: event.target.open, inAssistant: !!event.target.closest('[data-testid="assistant-message"]') })
    }
  }, { capture: true, passive: true })

  const observer = new MutationObserver(records => {
    for (const record of records) counts[record.type]++
    if (mutationTimer) return
    mutationTimer = setTimeout(() => {
      mutationTimer = null
      emit('dom-change', { counts })
      counts = { attributes: 0, childList: 0, characterData: 0 }
    }, 350)
  })
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['class', 'style', 'hidden', 'open', 'inert', 'aria-expanded', 'aria-hidden', 'aria-busy', 'data-is-streaming', 'data-state', 'data-status', 'data-open', 'data-closed', 'data-item-key', 'data-step-key']
  })
  globalThis[config.key] = () => {
    observer.disconnect()
    clearTimeout(mutationTimer)
    delete globalThis[config.key]
  }
  return 'installed'
}

const pageSource = '(' + inspectClaudeThinking.toString() + ')(' + JSON.stringify(config) + ')'
const observerSource = '(' + observeClaudeThinking.toString() + ')(' + JSON.stringify({ tag: config.tag, key: config.key + '_obs' }) + ')'
new Script(pageSource, { filename: 'claude-thinking-page.js' })
new Script(observerSource, { filename: 'claude-thinking-observer.js' })

function listAccountLabels(profile) {
  const labels = new Map()
  const dbPath = path.join(profile, 'conversations.db')
  if (!fs.existsSync(dbPath)) return labels
  try {
    const { DatabaseSync } = require('node:sqlite')
    const db = new DatabaseSync(dbPath, { readOnly: true })
    try {
      const rows = db.prepare("SELECT id, label FROM platform_accounts WHERE platform_id = 'claude' ORDER BY sort_order ASC, created_at ASC").all()
      for (const row of rows) {
        if (typeof row?.id === 'string' && typeof row?.label === 'string') labels.set(row.id, row.label)
      }
    } finally {
      db.close()
    }
  } catch { /* Safe fallback: directory names alone suffice if SQLite is unavailable. */ }
  return labels
}

function discoverClaudePartitions(profile) {
  const partitionsRoot = path.join(profile, 'Partitions')
  const labels = listAccountLabels(profile)
  const items = []
  if (fs.existsSync(partitionsRoot)) {
    for (const entry of fs.readdirSync(partitionsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      if (entry.name === 'claude') {
        items.push({ partition: 'persist:claude', kind: 'default', label: labels.get('default') || '默认账号' })
      } else if (/^claude-[a-z0-9_-]{1,96}$/i.test(entry.name) && entry.name !== 'claude-probe-alt') {
        const accountId = entry.name.slice('claude-'.length)
        items.push({
          partition: 'persist:' + entry.name,
          kind: 'alt-account',
          label: labels.get(accountId) || ('已有其他账号 (' + accountId.slice(0, 8) + ')')
        })
      }
    }
  }
  const alts = items.filter(item => item.kind === 'alt-account')
  const def = items.find(item => item.kind === 'default')
  const probeAlt = {
    partition: 'persist:claude-probe-alt',
    kind: 'probe-alt',
    label: fs.existsSync(path.join(partitionsRoot, 'claude-probe-alt'))
      ? '探针独立测试账号 (persist:claude-probe-alt，已保存登录)'
      : '新建独立登录分区 (persist:claude-probe-alt，手动登录另一个号，不影响默认账号)'
  }
  return [...alts, probeAlt, ...(def ? [def] : [{ partition: 'persist:claude', kind: 'default', label: '默认账号 (persist:claude)' }])]
}

async function run() {
  let start
  try { start = new URL(process.env.PROBE_START_URL || `${ORIGIN}/new`) } catch { throw new Error('invalid-start-url') }
  if (start.origin !== ORIGIN || start.username || start.password) throw new Error('invalid-start-url')
  if (EXPLICIT_PARTITION && !/^persist:claude(?:-[a-z0-9_-]{1,96})?$/i.test(EXPLICIT_PARTITION)) throw new Error('invalid-partition')

  const profiles = ['Web2Term', 'gpt-web-to-codex-terminal', 'GPT Web to Codex Terminal']
    .map(name => path.join(app.getPath('appData'), name))
  const profile = process.env.PROBE_USER_DATA ||
    profiles.find(root => fs.existsSync(path.join(root, 'conversations.db'))) ||
    profiles.find(root => fs.existsSync(path.join(root, 'Partitions'))) ||
    profiles[0]
  if (!profile || !fs.existsSync(profile)) throw new Error('no-existing-profile')

  app.setPath('userData', profile)
  app.setPath('sessionData', profile)
  if (!app.requestSingleInstanceLock()) throw new Error('profile-in-use')
  await app.whenReady()

  let chosenPartition = EXPLICIT_PARTITION
  let partitionKind = EXPLICIT_PARTITION
    ? (EXPLICIT_PARTITION === 'persist:claude' ? 'default' : 'override')
    : 'default'
  if (!chosenPartition) {
    const candidates = discoverClaudePartitions(profile)
    const buttons = [...candidates.map(item => item.label), '取消']
    const picked = await dialog.showMessageBox({
      type: 'question',
      title: '选择 Claude 探针账号分区',
      message: '请选择本轮探针使用的 Claude 登录分区：',
      detail: '提示：选择已有其他账号或独立登录分区（persist:claude-probe-alt），不会覆盖默认账号的登录状态。',
      buttons,
      defaultId: 0,
      cancelId: buttons.length - 1,
      noLink: true
    })
    if (picked.response < 0 || picked.response >= candidates.length) {
      app.quit()
      return
    }
    chosenPartition = candidates[picked.response].partition
    partitionKind = candidates[picked.response].kind
  }

  const ses = session.fromPartition(chosenPartition)
  const proxy = process.env.PROBE_PROXY ?? 'http://127.0.0.1:7897'
  await ses.setProxy(proxy === '' || proxy === 'direct' ? { mode: 'direct' } : { mode: 'fixed_servers', proxyRules: proxy })
  ses.setPermissionRequestHandler((_contents, _permission, reply) => reply(false))
  ses.setUserAgent(chromeLikeUserAgent())
  installChromeIdentity(ses)

  const instructions = [
    '请按以下顺序操作（探针仅只读采集，不自动点击或发送）：',
    '1. 如已有带思考过程的对话（如截图中的对话），可先打开它，点击思考标题「展开」等 3 秒，再点击「收起」等 3 秒。',
    '2. 在开启思考 / Extended thinking / 较高 Effort 的状态下，发送一条需要思考的问题，例如：',
    '   请先思考再回答：一个三位数，各位数字之和是 15，百位比个位大 3，十位是个位的 2 倍，求这个数。',
    '3. 等待模型思考并输出完整回答（期间不要点击页面，让日志记录实时思考过程）。',
    '4. 回答结束后，点一次思考标题切换展开/收起，等 3 秒；再点一次切换回来，等 3 秒（必要时按 F8 补采）。',
    '5. 直接关闭窗口，把终端打印的日志路径发给智能体。',
    '',
    '日志路径：' + logPath
  ].join('\n')

  const win = new BrowserWindow({
    width: 1360,
    height: 940,
    minWidth: 780,
    minHeight: 620,
    title: 'Claude 思考结构探针 — 请展开/收起思考并发送一条思考对话',
    webPreferences: {
      session: ses,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false
    }
  })
  const wc = win.webContents
  wc.setUserAgent(chromeLikeUserAgent())
  wc.setWindowOpenHandler(({ url }) => {
    try {
      const host = new URL(url).hostname.toLowerCase()
      if (/^(?:[a-z0-9-]+\.)*(?:claude\.ai|anthropic\.com)$/.test(host) || GOOGLE_AUTH_HOSTS.has(host)) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            width: 560,
            height: 740,
            webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true }
          }
        }
      }
    } catch { /* deny invalid popup URLs */ }
    return { action: 'deny' }
  })
  wc.on('did-create-window', childWindow => {
    childWindow.webContents.setUserAgent(chromeLikeUserAgent())
  })
  win.on('page-title-updated', event => event.preventDefault())

  let epoch = 0
  let sequence = 0
  let structureCount = 0
  let eventCount = 0
  let captureFailures = 0
  let closing = false
  let activeCapture = null
  let captureTimer = null
  let lastCaptureAt = 0
  let lastSignature = ''
  let lastStructureSignature = ''
  const pendingReasons = new Set()
  const observed = {
    streaming: false,
    idle: false,
    assistantTurns: false,
    streamingTrueSeen: false,
    streamingFalseSeen: false,
    responseFontsSeen: false,
    expandableControlsSeen: false,
    expandedStateSeen: false,
    collapsedStateSeen: false,
    thinkingCaptionsSeen: false,
    thinkingClicks: 0,
    events: {}
  }

  async function bounded(promise, timeout = 4500) {
    let timeoutId
    try {
      return await Promise.race([
        promise,
        new Promise((_, reject) => { timeoutId = setTimeout(() => reject(new Error('capture-timeout')), timeout) })
      ])
    } finally {
      clearTimeout(timeoutId)
    }
  }

  function requestCapture(reason, delayOverride = null) {
    if (closing || wc.isDestroyed()) return
    pendingReasons.add(reason)
    if (activeCapture || captureTimer) return
    const delay = delayOverride !== null ? delayOverride : Math.max(100, 700 - (Date.now() - lastCaptureAt))
    captureTimer = setTimeout(() => {
      captureTimer = null
      const reasons = [...pendingReasons]
      pendingReasons.clear()
      void capture(reasons.join(','))
    }, delay)
  }

  function capture(reason, final = false) {
    if ((closing && !final) || win.isDestroyed() || wc.isDestroyed()) return Promise.resolve()
    if (activeCapture) return activeCapture
    lastCaptureAt = Date.now()
    activeCapture = captureNow(reason).finally(() => {
      activeCapture = null
      if (pendingReasons.size && !closing) requestCapture('follow-up')
    })
    return activeCapture
  }

  async function captureNow(reason) {
    const capturedUrl = wc.getURL()
    const currentEpoch = epoch
    const route = routeInfo(capturedUrl)
    if (route.origin !== ORIGIN) return
    try {
      const raw = await bounded(wc.executeJavaScriptInIsolatedWorld(1001, [{ code: pageSource }]))
      if (!raw || wc.isDestroyed() || currentEpoch !== epoch || wc.getURL() !== capturedUrl) return

      const { turns, ...info } = raw
      const summary = {
        ...info,
        route: route.kind,
        conversation: route.conversation,
        epoch,
        turns: turns.map(({ markup, markupTruncated, ...turn }) => ({ ...turn, markupTruncated }))
      }
      const signature = digest(JSON.stringify(summary))
      const redact = markup => markup.replace(/\[(?:text|thinking-like|user text|code) chars=\d+\]/g, '[redacted]')
      const structurePayload = turns.map(turn => ({ index: turn.index, markup: redact(turn.markup) }))
      const structureSignature = digest(JSON.stringify([route.kind, route.conversation, structurePayload]))
      const isFinal = reason === 'final' || reason === 'F8'

      if (!isFinal && signature === lastSignature && structureSignature === lastStructureSignature) return
      lastSignature = signature
      const id = ++sequence

      observed.streaming ||= info.stopFound || info.counts.streamingTrue > 0
      observed.idle ||= !info.stopFound && info.counts.streamingTrue === 0
      observed.assistantTurns ||= info.counts.assistantMessages > 0
      observed.streamingTrueSeen ||= info.counts.streamingTrue > 0
      observed.streamingFalseSeen ||= info.counts.streamingFalse > 0
      observed.responseFontsSeen ||= info.counts.responseFonts > 0
      for (const turn of turns) {
        for (const control of turn.controls) {
          if (control.ariaExpanded !== null || control.dataState !== null) observed.expandableControlsSeen = true
          if (control.ariaExpanded === 'true' || control.dataState === 'open') observed.expandedStateSeen = true
          if (control.ariaExpanded === 'false' || control.dataState === 'closed') observed.collapsedStateSeen = true
        }
        if (turn.thinkingCandidates.some(candidate => candidate.safeCaption)) observed.thinkingCaptionsSeen = true
      }

      const ok = log('SNAPSHOT', { id, reason, ...summary })
      if (!ok) {
        console.log('已达到日志大小上限，可以关闭探针。')
        return
      }
      if (structureSignature !== lastStructureSignature || isFinal) {
        log('STRUCTURE', {
          id,
          route: route.kind,
          conversation: route.conversation,
          turns: turns.map(turn => ({
            index: turn.index,
            assistant: turn.assistant,
            markup: turn.markup,
            truncated: turn.markupTruncated
          }))
        })
        lastStructureSignature = structureSignature
        structureCount++
      }
      if (!win.isDestroyed()) {
        win.setTitle(`Claude 思考结构探针 · 快照 ${sequence} · 结构 ${structureCount} · 点击 ${observed.thinkingClicks} · F8 采集`)
      }
    } catch (error) {
      captureFailures++
      log('CAPTURE-FAILED', {
        reason,
        category: error?.message === 'capture-timeout' ? 'timeout' : 'page-unavailable',
        errorName: error?.name
      })
    }
  }

  function installObserver() {
    if (closing || wc.isDestroyed() || routeInfo(wc.getURL()).origin !== ORIGIN) return
    void bounded(wc.executeJavaScriptInIsolatedWorld(1001, [{ code: observerSource }])).then(status => {
      if (status === 'installed') log('OBSERVER-READY', { route: routeInfo(wc.getURL()) })
      requestCapture('observer-ready', 120)
    }).catch(error => log('OBSERVER-FAILED', { errorName: error?.name }))
  }

  wc.on('console-message', (event, _level, legacyMessage) => {
    const message = typeof legacyMessage === 'string' ? legacyMessage : event?.message
    if (closing || typeof message !== 'string' || !message.startsWith(config.tag) || message.length > 16000) return
    try {
      const report = JSON.parse(message.slice(config.tag.length))
      if (report.href !== wc.getURL() || routeInfo(report.href).origin !== ORIGIN) return
      if (!['click', 'enter', 'details-toggle', 'dom-change'].includes(report.event)) return
      const { href, event: action, ...metadata } = report
      const route = routeInfo(href)
      log('PAGE-EVENT', { action, route: route.kind, conversation: route.conversation, ...metadata })
      eventCount++
      observed.events[action] = (observed.events[action] || 0) + 1
      if (action === 'click' && (metadata.ariaExpanded !== null || metadata.dataState !== null || (typeof metadata.label === 'string' && !metadata.label.startsWith('[label chars')))) {
        observed.thinkingClicks++
      }
      if (action === 'click' || action === 'details-toggle') {
        requestCapture(action + '-immediate', 80)
        setTimeout(() => { if (!closing) requestCapture(action + '-settled', 80) }, 450)
      } else if (action === 'enter') {
        requestCapture('enter', 120)
      } else {
        requestCapture(action)
      }
    } catch {
      log('PAGE-EVENT-INVALID')
    }
  })

  wc.on('did-start-navigation', details => {
    if (details.isMainFrame) {
      epoch++
      lastSignature = ''
      lastStructureSignature = ''
    }
  })
  wc.on('dom-ready', installObserver)
  wc.on('did-finish-load', () => {
    log('PAGE-LOADED', { route: routeInfo(wc.getURL()), epoch })
    installObserver()
    requestCapture('page-loaded', 150)
  })
  wc.on('did-navigate-in-page', (_event, url, isMain) => {
    if (isMain) {
      log('NAVIGATE', { route: routeInfo(url), epoch })
      requestCapture('navigation', 150)
    }
  })
  wc.on('did-fail-load', (_event, code, _description, url, isMain) => {
    if (isMain && code !== -3) log('LOAD-FAILED', { code, route: routeInfo(url), epoch })
  })
  wc.on('render-process-gone', (_event, details) => {
    log('RENDER-PROCESS-GONE', { reason: details.reason, exitCode: details.exitCode })
  })

  const menu = Menu.buildFromTemplate([
    { label: '诊断', submenu: [
      { label: '采集当前状态', accelerator: 'F8', click: () => { void capture('F8') } },
      { label: '刷新页面', role: 'reload' },
      { label: '操作说明', click: () => { void dialog.showMessageBox(win, { type: 'info', title: 'Claude 思考结构探针', message: instructions }) } }
    ] }
  ])
  Menu.setApplicationMenu(menu)
  win.setMenu(menu)
  win.setMenuBarVisibility(true)

  const poll = setInterval(() => requestCapture('periodic'), 1200)
  win.on('close', event => {
    if (closing) return
    event.preventDefault()
    closing = true
    clearInterval(poll)
    clearTimeout(captureTimer)
    pendingReasons.clear()
    win.setTitle('Claude 思考结构探针 — 正在保存日志…')
    void (async () => {
      try {
        await bounded((async () => {
          if (activeCapture) await activeCapture
          await capture('final', true)
        })(), 5500)
      } catch {
        log('FINAL-INCOMPLETE', { cause: 'close-timeout' })
      } finally {
        log('COVERAGE', {
          snapshots: sequence,
          structures: structureCount,
          pageEvents: eventCount,
          captureFailures,
          ...observed,
          notes: 'Candidate markers are discovery evidence only; missing states were not covered in this run.'
        })
        console.log('\n日志已保存：' + logPath + '\n把这个日志路径发给智能体即可。\n')
        if (!win.isDestroyed()) win.destroy()
      }
    })()
  })

  log('START', {
    origin: ORIGIN,
    partition: partitionKind,
    profile: process.env.PROBE_USER_DATA ? 'override' : path.basename(profile),
    proxy: proxy === '' || proxy === 'direct' ? 'direct' : process.env.PROBE_PROXY ? 'explicit-probe-proxy' : 'default-local-proxy',
    electron: process.versions.electron,
    chrome: chromeVersion,
    startRoute: routeInfo(start.href),
    observationOnly: true
  })
  console.log('\n' + instructions + '\n')
  await wc.loadURL(start.href).catch(() => log('PAGE-LOAD-REJECTED', { route: routeInfo(start.href) }))
}

app.on('window-all-closed', () => app.quit())
void run().catch(error => {
  const messages = {
    'invalid-start-url': 'PROBE_START_URL 只接受 https://claude.ai 同源页面。',
    'invalid-partition': 'PROBE_PARTITION 必须指定有效的 Claude 分区（如 persist:claude 或 persist:claude-<ID>）。',
    'no-existing-profile': '未找到 Web2Term 资料目录。可用 PROBE_USER_DATA 指定目录。',
    'profile-in-use': '请先退出正在运行的 Web2Term（包括系统托盘）以及其他探针后再重试。'
  }
  const reason = Object.hasOwn(messages, error?.message) ? error.message : 'startup-failed'
  log('FATAL', { reason })
  console.error(messages[reason] || 'Claude 思考结构探针启动失败。')
  console.log('日志：' + logPath)
  app.exit(1)
})
