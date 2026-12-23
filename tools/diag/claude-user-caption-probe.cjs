/**
 * User-run, read-only Claude user-message caption & read_project_notes probe.
 *
 * Run from the repository root after exiting Web2Term (including its system tray):
 *   .\node_modules\electron\dist\electron.exe .\tools\diag\claude-user-caption-probe.cjs
 *
 * Optional overrides:
 *   PROBE_START_URL   default https://claude.ai/chat/f3afd304-9e82-3aba-8002-95662dde980a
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
const DEFAULT_START_URL = 'https://claude.ai/chat/f3afd304-9e82-3aba-8002-95662dde980a'
const EXPLICIT_PARTITION = process.env.PROBE_PARTITION || ''
const CONVERSATION_PATH = /^\/chat\/([^/?#]+)\/?$/i
const HOME_PATH = /^\/(?:new)?\/?$/i
const WORLD = 1002
const MAX_LOG_BYTES = 4 * 1024 * 1024

const directory = process.env.PROBE_LOG_DIR || path.join(app.getPath('temp'), 'gpt-login-diag')
fs.mkdirSync(directory, { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid
const logPath = path.join(directory, `claude-user-caption-${stamp}.log`)

const config = {
  key: '__claudeUserCaptionProbe_' + randomUUID().replace(/-/g, ''),
  tag: '[claude-user-caption-' + randomUUID() + '] '
}
const digest = value => createHash('sha256').update(String(value)).digest('hex').slice(0, 12)

app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled')

let written = 0
let writeFailed = false
function log(event, data = {}) {
  if (writeFailed) return false
  const line = JSON.stringify({ at: new Date().toISOString(), event, ...data }) + '\n'
  const bytes = Buffer.byteLength(line)
  if (written + bytes > MAX_LOG_BYTES - (['FINAL', 'FATAL', 'LIMIT'].includes(event) ? 0 : 4096)) return false
  try {
    fs.appendFileSync(logPath, line, 'utf8')
    written += bytes
  } catch {
    writeFailed = true
    console.error('诊断日志写入失败：', logPath)
    return false
  }
  if (!['SNAPSHOT'].includes(event)) console.log(line.trimEnd())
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
      ? 'Macintosh; Intel Mac OS X 10_15_7'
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
 * Isolated-world, read-only inspector.
 * All letters/digits/Han are replaced by structural placeholders (a/0/H/L) so no message
 * content, names, paths, emails, or secrets are written to disk.
 * Punctuation, whitespace, Markdown symbols, invisible chars, and tag boundaries remain intact.
 */
function inspectClaudeUserCaption() {
  if (location.origin !== 'https://claude.ai') return null

  const USER_ROW_SELECTOR = '[class~="group/message-row"][class~="ms-auto"]'
  const USER_MSG_SELECTOR = '[data-testid="user-message"]'
  const FILE_CARD_SELECTOR = '[data-testid="file-thumbnail"]'
  const ASSISTANT_MSG_SELECTOR = '[data-testid="assistant-message"]'
  const ASSISTANT_REPLY_SELECTORS = ['[data-reply-words]', '[data-perf-reply-text]', '[class*="font-claude-response"]']
  const SENTINEL = '\u2063'
  const TRACKED_TAGS = [
    'p', 'div', 'span', 'br', 'hr', 'ul', 'ol', 'li', 'pre', 'code',
    'strong', 'b', 'em', 'i', 'del', 's', 'blockquote', 'table', 'thead', 'tbody', 'tr', 'td', 'th',
    'a', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'button', 'svg'
  ]
  const SAFE_UI_LABEL = /^(?:Show more|Show less|Expand|Collapse|Copy|Copy code|Copied|Copied!|json|javascript|typescript|python|bash|sh|powershell|shell|text|plain|markdown|yaml|yml|sql|html|css|xml|展开|收起|显示更多|显示更少|复制|复制代码|已复制)$/i
  const BLOCK_TAGS = new Set(['p', 'li', 'pre', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'tr', 'hr', 'button'])

  const isVisible = node => {
    if (!node || !node.isConnected) return false
    if (node.closest?.('[hidden], [inert]')) return false
    const cs = getComputedStyle(node)
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false
    if (Number(cs.opacity) === 0) return false
    return node.getClientRects().length > 0
  }
  const collapse = value => String(value || '').replace(/\s+/g, ' ').trim()
  const nonWs = value => String(value || '').replace(/\s+/g, '')
  const stripRenderedMarkup = value => String(value || '')
    .replace(/~{3,}|`+/g, '')
    .replace(/[\u200b-\u200d\u2060\u2063\ufeff]+/g, '')
  const wordsOnly = value => String(value || '').replace(/[^\p{L}\p{N}]+/gu, '')
  const skeletonOf = value => String(value || '')
    .replace(/\p{Script=Han}/gu, 'H')
    .replace(/[A-Za-z]/g, 'a')
    .replace(/\p{Letter}/gu, 'L')
    .replace(/\p{Number}/gu, '0')
  const safeLabelOf = value => {
    const text = collapse(value)
    if (!text) return null
    if (SAFE_UI_LABEL.test(text)) return text
    return '[text len=' + text.length + ']'
  }
  const classesOf = node => Array.from(node.classList || [])
    .filter(name => /^[-a-z_][\w:/[\]-]{0,48}$/i.test(name))
    .slice(0, 8)
  const tagCountsOf = root => {
    const counts = {}
    for (const tag of TRACKED_TAGS) {
      const n = root.querySelectorAll(tag).length
      if (n > 0) counts[tag] = n
    }
    return counts
  }
  const specialCharsOf = value => {
    const raw = String(value || '')
    const count = re => (raw.match(re) || []).length
    return {
      sentinel: count(/\u2063/g),
      zwsp: count(/\u200b/g),
      zwnj: count(/\u200c/g),
      zwj: count(/\u200d/g),
      wordJoiner: count(/\u2060/g),
      bom: count(/\ufeff/g),
      nbsp: count(/\u00a0/g),
      emDash: count(/\u2014/g),
      enDash: count(/\u2013/g),
      ellipsis: count(/\u2026/g),
      smartDoubleQuote: count(/[“”]/g),
      smartSingleQuote: count(/[‘’]/g),
      backtick: count(/`/g),
      tilde: count(/~/g),
      asterisk: count(/\*/g),
      underscore: count(/_/g),
      dash: count(/-/g),
      hash: count(/#/g),
      gt: count(/>/g),
      lt: count(/</g),
      pipe: count(/\|/g),
      backslash: count(/\\/g),
      newline: count(/\n/g),
      cr: count(/\r/g),
      tab: count(/\t/g)
    }
  }
  const findSentinelIndices = value => {
    const raw = String(value || '')
    const indices = []
    let from = 0
    while (indices.length < 10) {
      const at = raw.indexOf(SENTINEL, from)
      if (at === -1) break
      indices.push(at)
      from = at + 1
    }
    return indices
  }

  // Exact copy of attachmentNameSources length measurement (no text returned).
  const attachmentNameSourcesCount = root => {
    const clone = root.cloneNode(true)
    clone.querySelectorAll('textarea, [contenteditable]:not([contenteditable="false"]), input').forEach(node => node.remove())
    const sources = [clone, ...clone.querySelectorAll('*')].flatMap(node => [
      collapse(node.textContent || ''), node.getAttribute('title'), node.getAttribute('aria-label'), node.getAttribute('alt')
    ])
    const unique = [...new Set(sources.filter(Boolean))]
    return {
      sourceCount: unique.length,
      joinedLen: unique.join(' ').length,
      joinedNonWsLen: nonWs(unique.join(' ')).length
    }
  }

  // Walk text nodes inside root to map each character offset to exact DOM provenance.
  const sentinelSliceMeta = root => {
    const fullText = String(root.textContent || '')
    const fullInner = String(root.innerText || '')
    const indices = findSentinelIndices(fullText)
    const innerIndices = findSentinelIndices(fullInner)
    const lastIdx = indices.length ? indices[indices.length - 1] : -1
    const lastInnerIdx = innerIndices.length ? innerIndices[innerIndices.length - 1] : -1
    const afterRaw = lastIdx >= 0 ? fullText.slice(lastIdx + 1) : ''
    const afterInner = lastInnerIdx >= 0 ? fullInner.slice(lastInnerIdx + 1) : ''
    return {
      textContentLen: fullText.length,
      nonWsTextLen: nonWs(fullText).length,
      innerTextLen: fullInner.length,
      nonWsInnerLen: nonWs(fullInner).length,
      sentinelCount: indices.length,
      sentinelIndices: indices,
      innerSentinelIndices: innerIndices,
      afterSentinelRawLen: afterRaw.length,
      afterSentinelNonWsLen: nonWs(afterRaw).length,
      afterSentinelPlainLen: stripRenderedMarkup(nonWs(afterRaw)).length,
      afterSentinelWordLen: wordsOnly(afterRaw).length,
      afterSentinelInnerLen: afterInner.length,
      afterSentinelInnerNonWsLen: nonWs(afterInner).length,
      afterSentinelInnerWordLen: wordsOnly(afterInner).length,
      afterSentinelSpecialChars: lastIdx >= 0 ? specialCharsOf(afterRaw) : null,
      afterSentinelSkeleton: lastIdx >= 0 ? skeletonOf(afterRaw).slice(0, 2000) : null,
      afterSentinelInnerSkeleton: lastInnerIdx >= 0 ? skeletonOf(afterInner).slice(0, 2000) : null,
      // Check if Show more hid text via CSS clamp or DOM truncation.
      beforeSentinelTagCounts: lastIdx >= 0 ? undefined : tagCountsOf(root)
    }
  }

  // Describe leaf-ish blocks and any inline structural anomalies (a, code, pre, ol/ul/li, button).
  const describeBlocks = (root, afterSentinelOffset) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let cursor = 0
    const nodeRanges = new Map()
    let current
    while ((current = walker.nextNode())) {
      const len = String(current.nodeValue || '').length
      nodeRanges.set(current, { start: cursor, end: cursor + len })
      cursor += len
    }

    const rangeForElement = element => {
      const w = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
      let min = Infinity
      let max = -1
      let t
      while ((t = w.nextNode())) {
        const r = nodeRanges.get(t)
        if (!r) continue
        if (r.start < min) min = r.start
        if (r.end > max) max = r.end
      }
      if (max < 0) return { start: -1, end: -1 }
      return { start: min, end: max }
    }

    const fullText = String(root.textContent || '')
    const candidates = []
    const seen = new Set()
    const collect = el => {
      if (!el || seen.has(el)) return
      const tag = el.localName
      const isCandidate = BLOCK_TAGS.has(tag) ||
        (tag === 'a') ||
        (tag === 'code' && !el.closest('pre')) ||
        (tag === 'div' && el.getAttribute('data-testid'))
      if (isCandidate) {
        const r = rangeForElement(el)
        if (afterSentinelOffset < 0 || r.end > afterSentinelOffset || tag === 'button') {
          seen.add(el)
          candidates.push({ el, r })
        }
      }
      if (tag === 'pre' || tag === 'button' || tag === 'svg') return
      for (const child of el.children) collect(child)
    }
    collect(root)

    // Keep last 40 blocks if sentinel missing, otherwise all after sentinel (capped at 120).
    const sliced = afterSentinelOffset < 0 ? candidates.slice(-40) : candidates.slice(0, 120)
    let cumNonWs = 0
    let cumWord = 0
    const blocks = []
    for (const { el, r } of sliced) {
      const tag = el.localName
      const raw = String(el.textContent || '')
      const inner = typeof el.innerText === 'string' ? el.innerText : raw
      const overlapStart = afterSentinelOffset >= 0 ? Math.max(r.start, afterSentinelOffset) : r.start
      const overlapText = r.start >= 0 && r.end > overlapStart ? fullText.slice(overlapStart, r.end) : ''
      const overlapNonWs = nonWs(overlapText)
      const overlapWord = wordsOnly(overlapText)
      const startNonWs = cumNonWs
      const startWord = cumWord
      // Only advance cumulative offset for non-overlapping outer blocks (skip inline code/a inside p/li).
      const nestedInBlock = el.parentElement?.closest('p, li, pre, blockquote, h1, h2, h3, h4, h5, h6, button')
      const countsTowardTotal = !nestedInBlock && !el.closest('.sr-only') && tag !== 'button'
      if (countsTowardTotal) {
        cumNonWs += overlapNonWs.length
        cumWord += overlapWord.length
      }
      const parentList = tag === 'li' ? el.closest('ol, ul') : null
      const entry = {
        tag,
        visible: isVisible(el),
        nested: !!nestedInBlock,
        ...(el.getAttribute('data-testid') ? { testId: el.getAttribute('data-testid').slice(0, 60) } : {}),
        ...(el.getAttribute('aria-hidden') !== null ? { ariaHidden: el.getAttribute('aria-hidden') } : {}),
        ...(parentList ? { listTag: parentList.localName, listIndex: Array.from(parentList.children).indexOf(el) } : {}),
        classes: classesOf(el),
        rawLen: raw.length,
        innerLen: inner.length,
        overlapNonWsLen: overlapNonWs.length,
        overlapWordLen: overlapWord.length,
        ...(countsTowardTotal ? { cumNonWsRange: [startNonWs, cumNonWs], cumWordRange: [startWord, cumWord] } : {}),
        skeleton: skeletonOf(overlapText || raw).slice(0, 320)
      }
      if (tag === 'button') {
        entry.safeLabel = safeLabelOf(raw)
        entry.ariaExpanded = el.getAttribute('aria-expanded')
        entry.ariaLabel = safeLabelOf(el.getAttribute('aria-label'))
      }
      if (tag === 'a') {
        const href = String(el.getAttribute('href') || '')
        entry.hrefLen = href.length
        entry.hrefDiffersFromText = href !== raw.trim() && href !== ('mailto:' + raw.trim())
        entry.hrefHasScheme = /^[a-z][a-z0-9+.-]*:/i.test(href)
      }
      if (tag === 'pre') {
        const codeChild = el.querySelector('code')
        const prev = el.previousElementSibling
        const parent = el.parentElement
        entry.hasCodeChild = !!codeChild
        entry.codeLangClass = codeChild ? Array.from(codeChild.classList).filter(c => /^(?:language|lang)-/i.test(c)).slice(0, 2) : []
        entry.codeTextLen = codeChild ? String(codeChild.textContent || '').length : 0
        entry.preMinusCodeLen = codeChild ? raw.length - String(codeChild.textContent || '').length : 0
        entry.buttonsInsidePre = el.querySelectorAll('button').length
        entry.prevSiblingTag = prev ? prev.localName : null
        entry.prevSiblingSafeLabel = prev ? safeLabelOf(prev.textContent || '') : null
        entry.prevSiblingButtons = prev ? prev.querySelectorAll('button').length : 0
        entry.parentTag = parent ? parent.localName : null
        entry.parentTextMinusPreLen = parent ? String(parent.textContent || '').length - raw.length : 0
      }
      if (tag === 'li') {
        const trimmed = raw.trimStart()
        entry.startsWithMarker = /^(?:[-*+•◦▪‣]|\d+[.)])\s/.test(trimmed)
        entry.childTags = Array.from(el.children).map(c => c.localName).slice(0, 12)
      }
      if (tag === 'p' || tag === 'blockquote' || tag === 'code') {
        entry.childTags = Array.from(el.children).map(c => c.localName).slice(0, 12)
      }
      blocks.push(entry)
    }

    return {
      totalCandidateCount: candidates.length,
      truncated: afterSentinelOffset < 0 ? candidates.length > 40 : candidates.length > 120,
      countedNonWsTotal: cumNonWs,
      countedWordTotal: cumWord,
      blocks
    }
  }

  // Also inspect all code blocks in the LAST assistant message for read_project_notes compatibility.
  const inspectAssistantReadNotes = () => {
    const turns = Array.from(document.querySelectorAll(ASSISTANT_MSG_SELECTOR))
    const last = turns.at(-1)
    if (!last) return { assistantTurnCount: turns.length }
    let answer = null
    let matchedSelector = null
    for (const selector of ASSISTANT_REPLY_SELECTORS) {
      const hit = last.matches(selector) ? last : last.querySelector(selector)
      if (hit) { answer = hit; matchedSelector = selector; break }
    }
    const root = answer || last
    const visitMailText = element => {
      if (!element) return ''
      if (element.nodeType === 3) return element.nodeValue || ''
      if (element.nodeType !== 1) return ''
      if (element.tagName === 'PRE') return '\n' + String((element.querySelector('code') || element).textContent || '') + '\n'
      if (element.matches('script, style, button, [role="button"], svg')) return ''
      if (element.matches('.md-code-block-banner') && element.parentElement?.querySelector('pre')) return ''
      const content = [...element.childNodes].map(visitMailText).join('')
      if (element.matches('blockquote, q, cite')) return '\n> ' + content + '\n'
      return element.matches('p, div, section, article, li, br') ? '\n' + content + '\n' : content
    }
    const rawMailText = visitMailText(root).trim()
    let input = rawMailText.replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1').trim()
    const rawBlocks = [...root.querySelectorAll('pre')]
    const blocks = rawBlocks.map(pre => {
      const code = pre.querySelector('code') || pre
      const codeText = String(code.textContent || '').trim()
      const prev = pre.previousElementSibling
      return {
        visible: isVisible(pre),
        quoted: !!pre.closest('blockquote, q, cite, .sr-only'),
        codeLen: codeText.length,
        preTextLen: String(pre.textContent || '').length,
        prevSiblingTag: prev ? prev.localName : null,
        prevSiblingSafeLabel: prev ? safeLabelOf(prev.textContent || '') : null,
        prevSiblingRole: prev?.getAttribute?.('role') || null,
        prevSiblingIsButton: !!prev?.matches?.('button, [role="button"]')
      }
    })
    let strippedMatchesCode = null
    let exactMatchesCode = null
    let parsedType = null
    let parseOk = false
    let parsedKeys = null
    let versionLen = null
    if (blocks.length === 1 && blocks[0].visible && !blocks[0].quoted) {
      const code = (rawBlocks[0].querySelector('code') || rawBlocks[0]).textContent.trim()
      exactMatchesCode = input === code
      strippedMatchesCode = input.replace(/^json\s+/i, '') === code
      if (exactMatchesCode || strippedMatchesCode) input = code
    }
    try {
      const parsed = JSON.parse(input)
      parseOk = true
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        parsedType = typeof parsed.type === 'string' && /^[a-z0-9_]{1,40}$/i.test(parsed.type) ? parsed.type : null
        parsedKeys = Object.keys(parsed).filter(k => /^[a-z0-9_]{1,40}$/i.test(k)).slice(0, 10)
        if (typeof parsed.version === 'string') versionLen = parsed.version.length
      }
    } catch { /* ignore */ }
    return {
      assistantTurnCount: turns.length,
      answerMarkerFound: !!answer,
      matchedSelector,
      rootTag: root.localName,
      rootClasses: classesOf(root),
      rootInnerTextLen: String(root.innerText || '').length,
      rootTextContentLen: String(root.textContent || '').length,
      rawMailTextLen: rawMailText.length,
      rawMailTextPrefixSafe: /^json\s/i.test(rawMailText) ? 'json+ws' : rawMailText.startsWith('{') ? '{' : 'other',
      rawMailTextSkeleton: skeletonOf(rawMailText).slice(0, 160),
      preCount: rawBlocks.length,
      blocks,
      exactMatchesCode,
      strippedMatchesCode,
      parseOk,
      parsedType,
      parsedKeys,
      versionLen
    }
  }

  const userRows = Array.from(document.querySelectorAll(USER_ROW_SELECTOR))
  const rowSummaries = userRows.slice(-2).map((row, idx) => {
    const userMsg = row.querySelector(USER_MSG_SELECTOR)
    const fileCards = Array.from(row.querySelectorAll(FILE_CARD_SELECTOR))
    const buttons = Array.from(row.querySelectorAll('button')).map(btn => ({
      safeLabel: safeLabelOf(btn.textContent || ''),
      ariaLabel: safeLabelOf(btn.getAttribute('aria-label')),
      ariaExpanded: btn.getAttribute('aria-expanded'),
      dataState: btn.getAttribute('data-state'),
      visible: isVisible(btn),
      inUserMessage: !!userMsg?.contains(btn)
    }))
    const cssClampNodes = userMsg ? Array.from(userMsg.querySelectorAll('*')).concat([userMsg]).filter(el => {
      const cs = getComputedStyle(el)
      return (cs.maxHeight && cs.maxHeight !== 'none') ||
        (cs.webkitLineClamp && cs.webkitLineClamp !== 'none') ||
        cs.overflowY === 'hidden' || cs.overflowY === 'clip'
    }).slice(0, 10).map(el => {
      const cs = getComputedStyle(el)
      return {
        tag: el.localName,
        classes: classesOf(el),
        maxHeight: cs.maxHeight,
        lineClamp: cs.webkitLineClamp,
        overflowY: cs.overflowY,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight
      }
    }) : []

    const meta = userMsg ? sentinelSliceMeta(userMsg) : null
    const lastSentinel = meta && meta.sentinelIndices.length ? meta.sentinelIndices[meta.sentinelIndices.length - 1] : -1
    const afterOffset = lastSentinel >= 0 ? lastSentinel + 1 : -1

    return {
      indexFromStart: userRows.length - Math.min(2, userRows.length) + idx,
      visible: isVisible(row),
      rowTextContentLen: String(row.textContent || '').length,
      rowInnerTextLen: String(row.innerText || '').length,
      fileTurnText: attachmentNameSourcesCount(row),
      fileCardCount: fileCards.length,
      fileCardTextLens: fileCards.map(c => String(c.textContent || '').length),
      userMessageFound: !!userMsg,
      userMessageClasses: userMsg ? classesOf(userMsg) : [],
      userMessageTagCounts: userMsg ? tagCountsOf(userMsg) : null,
      rowTagCounts: tagCountsOf(row),
      buttons,
      cssClampNodes,
      sentinelMeta: meta,
      blockDetails: userMsg ? describeBlocks(userMsg, afterOffset) : null,
      rowHasSentinelOutsideUserMsg: row.textContent?.includes(SENTINEL) && !userMsg?.textContent?.includes(SENTINEL)
    }
  })

  return {
    totalUserRows: userRows.length,
    rows: rowSummaries,
    assistantReadNotes: inspectAssistantReadNotes()
  }
}

function observePageEvents(config) {
  if (globalThis[config.key + '_obs']) return 'already-installed'
  globalThis[config.key + '_obs'] = true
  const emit = payload => {
    try { console.log(config.tag + JSON.stringify({ href: location.href, ...payload })) } catch { /* ignore */ }
  }
  const SAFE_BUTTON = /^(?:Show more|Show less|Expand|Collapse|展开|收起|显示更多|显示更少)$/i
  document.addEventListener('click', event => {
    const button = event.target?.closest?.('button')
    if (!button) return
    const text = String(button.textContent || '').replace(/\s+/g, ' ').trim()
    if (!SAFE_BUTTON.test(text)) return
    emit({ event: 'collapse-click', label: text, ariaExpanded: button.getAttribute('aria-expanded') })
  }, true)
  return 'installed'
}

const pageSource = `(${inspectClaudeUserCaption.toString()})()`
const observerSource = `(${observePageEvents.toString()})(${JSON.stringify(config)})`
new Script(pageSource, { filename: 'claude-user-caption-page.js' })
new Script(observerSource, { filename: 'claude-user-caption-observer.js' })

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
  } catch { /* Safe fallback if SQLite unavailable. */ }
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
        items.push({ partition: 'persist:claude', kind: 'default', label: labels.get('default') || '默认账号 (persist:claude)' })
      } else if (/^claude-[a-z0-9_-]{1,96}$/i.test(entry.name)) {
        const accountId = entry.name.slice('claude-'.length)
        items.push({
          partition: 'persist:' + entry.name,
          kind: 'alt-account',
          label: labels.get(accountId) || ('其他账号 (' + entry.name + ')')
        })
      }
    }
  }
  return items.length ? items : [{ partition: 'persist:claude', kind: 'default', label: '默认账号 (persist:claude)' }]
}

function bounded(promise, ms = 4000) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('capture-timeout')), ms))
  ])
}

async function run() {
  let start
  try { start = new URL(process.env.PROBE_START_URL || DEFAULT_START_URL) } catch { throw new Error('invalid-start-url') }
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
  let partitionKind = EXPLICIT_PARTITION ? (EXPLICIT_PARTITION === 'persist:claude' ? 'default' : 'override') : 'default'
  if (!chosenPartition) {
    const candidates = discoverClaudePartitions(profile)
    if (candidates.length === 1) {
      chosenPartition = candidates[0].partition
      partitionKind = candidates[0].kind
    } else {
      const buttons = [...candidates.map(item => item.label), '取消']
      const picked = await dialog.showMessageBox({
        type: 'question',
        title: '选择 Claude 账号分区',
        message: '请选择打开目标对话所在的 Claude 登录分区：',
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
  }

  const ses = session.fromPartition(chosenPartition)
  const proxy = process.env.PROBE_PROXY ?? 'http://127.0.0.1:7897'
  await ses.setProxy(proxy === '' || proxy === 'direct' ? { mode: 'direct' } : { mode: 'fixed_servers', proxyRules: proxy })
  ses.setPermissionRequestHandler((_contents, _permission, reply) => reply(false))
  ses.setUserAgent(chromeLikeUserAgent())
  installChromeIdentity(ses)

  const win = new BrowserWindow({
    width: 1360,
    height: 940,
    title: 'Claude 用户消息结构探针 · 加载后会自动采集，点开 Show more 后再按 F8',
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
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.on('page-title-updated', event => event.preventDefault())

  let sequence = 0
  let closing = false
  let inFlight = null
  let lastSignature = ''

  async function capture(reason, force = false) {
    if (closing || inFlight || win.isDestroyed()) return
    const route = routeInfo(wc.getURL())
    if (route.origin !== ORIGIN) {
      if (force) log('SKIP', { reason, route })
      return
    }
    inFlight = (async () => {
      try {
        const data = await bounded(wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code: pageSource }]))
        if (!data) return
        const sig = JSON.stringify({
          totalUserRows: data.totalUserRows,
          rows: data.rows.map(r => [r.rowTextContentLen, r.sentinelMeta?.textContentLen, r.sentinelMeta?.afterSentinelRawLen, r.buttons.map(b => b.safeLabel)]),
          reply: [data.assistantReadNotes?.assistantTurnCount, data.assistantReadNotes?.rawMailTextLen]
        })
        if (!force && sig === lastSignature) return
        lastSignature = sig
        const id = ++sequence
        log('SNAPSHOT', { id, reason, route, ...data })
        console.log(`已采集 #${id}（reason=${reason}，用户消息数=${data.totalUserRows}）`)
        if (!win.isDestroyed()) {
          win.setTitle(`Claude 用户消息结构探针 · 已采集 #${id} · 点开 Show more 后自动采集 / F8 补采`)
        }
      } catch (error) {
        log('CAPTURE-FAILED', { reason, error: error?.message === 'capture-timeout' ? 'timeout' : 'exec-failed' })
      }
    })().finally(() => { inFlight = null })
    await inFlight
  }

  function installObserver() {
    if (closing || wc.isDestroyed() || routeInfo(wc.getURL()).origin !== ORIGIN) return
    void bounded(wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code: observerSource }])).then(status => {
      log('OBSERVER', { status, route: routeInfo(wc.getURL()) })
    }).catch(() => { /* ignore */ })
  }

  wc.on('console-message', (event, _level, legacyMessage) => {
    const message = typeof legacyMessage === 'string' ? legacyMessage : event?.message
    if (closing || typeof message !== 'string' || !message.startsWith(config.tag) || message.length > 4000) return
    try {
      const report = JSON.parse(message.slice(config.tag.length))
      if (report.href !== wc.getURL() || report.event !== 'collapse-click') return
      log('COLLAPSE-CLICK', { label: report.label, ariaExpanded: report.ariaExpanded })
      setTimeout(() => { if (!closing) void capture('after-collapse-click-150ms', true) }, 150)
      setTimeout(() => { if (!closing) void capture('after-collapse-click-700ms', true) }, 700)
    } catch { /* ignore */ }
  })

  wc.on('did-finish-load', () => {
    log('PAGE-LOADED', { route: routeInfo(wc.getURL()) })
    installObserver()
    setTimeout(() => { if (!closing) void capture('loaded-1s', true) }, 1000)
    setTimeout(() => { if (!closing) void capture('loaded-3s', false) }, 3000)
  })
  wc.on('did-fail-load', (_event, code, _desc, url, isMain) => {
    if (isMain && code !== -3) log('LOAD-FAILED', { code, route: routeInfo(url) })
  })
  wc.on('render-process-gone', (_event, details) => {
    log('RENDERER-GONE', { reason: details.reason, exitCode: details.exitCode })
  })

  const menu = Menu.buildFromTemplate([
    { label: '诊断', submenu: [
      { label: '手动采集 (F8)', accelerator: 'F8', click: () => { void capture('F8', true) } },
      { label: '刷新页面', role: 'reload' },
      { label: '查看说明', click: () => {
        void dialog.showMessageBox(win, {
          type: 'info',
          title: 'Claude 用户消息结构探针',
          message: [
            '1. 等待目标对话加载完成（会自动采集折叠状态）。',
            '2. 点击用户消息气泡底部的「Show more」展开全文（会自动再采集展开状态）。',
            '3. 可按 F8 补采一次，然后直接关闭窗口。',
            '',
            '仅记录脱敏后的结构占位符（H/a/0）和标签计数，不记录任何正文、账号或 Cookie。',
            '',
            '日志：' + logPath
          ].join('\n')
        })
      } }
    ] }
  ])
  Menu.setApplicationMenu(menu)
  win.setMenu(menu)
  win.setMenuBarVisibility(true)

  const poll = setInterval(() => { void capture('poll', false) }, 1500)
  win.on('close', event => {
    if (closing) return
    event.preventDefault()
    closing = true
    clearInterval(poll)
    void (async () => {
      if (inFlight) await inFlight
      await capture('final', true)
      log('FINAL', { snapshots: sequence, writeFailed })
      console.log('\n日志已保存：' + logPath + '\n')
    })().finally(() => {
      if (!win.isDestroyed()) win.destroy()
      app.quit()
    })
  })

  log('START', {
    start: routeInfo(start.href),
    partition: partitionKind,
    proxy: proxy === '' || proxy === 'direct' ? 'direct' : 'fixed',
    electron: process.versions.electron
  })
  void wc.loadURL(start.href).catch(error => {
    if (error?.code !== 'ERR_ABORTED') log('LOAD-REJECTED', { route: routeInfo(start.href) })
  })
}

run().catch(error => {
  console.error('探针启动失败：', error?.message || error)
  log('FATAL', { error: String(error?.message || error).slice(0, 120) })
  app.quit()
})
