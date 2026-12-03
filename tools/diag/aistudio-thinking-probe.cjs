// User-run diagnostics loaded only by a Web2Term development window.
const { createHmac, randomBytes } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Script } = require('node:vm')

const ORIGIN = 'https://aistudio.google.com'
const LOG_LIMIT = 2 * 1024 * 1024
const salt = randomBytes(16)
const intervalMs = 1050
const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
const logPath = path.join(os.tmpdir(), 'gpt-login-diag', `aistudio-thinking-${timestamp}-${process.pid}.log`)
let fileBytes = 0
let logging = true

function log(event, viewId, data) {
  if (!logging) return
  const line = JSON.stringify({ at: new Date().toISOString(), event, viewId, ...data }) + '\n'
  const bytes = Buffer.byteLength(line)
  if (fileBytes + bytes > LOG_LIMIT) {
    logging = false
    console.warn('[AI Studio 思考探针] 已达到日志上限 ' + logPath)
    return
  }
  try {
    fs.appendFileSync(logPath, line, 'utf8')
    fileBytes += bytes
  } catch {
    logging = false
    console.warn('[AI Studio 思考探针] 日志写入失败')
  }
}

function turnRef(id) {
  return typeof id === 'string' && id && id.length <= 512
    ? createHmac('sha256', salt).update(id).digest('hex').slice(0, 12) : null
}

// Serialized into the native app-mode WebContents. Return structure and counts only.
function readNativeThinking() {
  if (location.origin !== 'https://aistudio.google.com' || !location.pathname.startsWith('/prompts/')) return null
  const hint = /(?:thought|think|reason|summar|collaps|expan|accordion|timeline|markdown)/i
  const captionHint = /^(?:Thought(?: for\b.*)?|Thinking(?:[\s.…].*)?|Show (?:thoughts|thinking)|Hide (?:thoughts|thinking)|思考(?:过程|中|了.*)?|已思考.*)$/i
  const compact = value => String(value || '').trim().replace(/\s+/g, ' ')
  const classTokens = node => [...node.classList].filter(name => /^[a-z][a-z0-9_-]{0,49}$/i.test(name) &&
    !/[a-f0-9]{16,}|\d{8,}/i.test(name)).slice(0, 10)
  const visible = node => node.getClientRects().length > 0 && !node.closest('[hidden], [inert], [aria-hidden="true"]') &&
    !['hidden', 'collapse'].includes(getComputedStyle(node).visibility)
  const countText = node => Math.min(String(node || '').length, 250000)
  const matchesCaption = node => {
    const labels = [node.getAttribute('aria-label'), ...[...node.childNodes]
      .filter(child => child.nodeType === Node.TEXT_NODE).map(child => child.nodeValue)]
    for (const value of labels) {
      const text = compact(value)
      if (text.length <= 48 && captionHint.test(text)) return true
    }
    return false
  }
  const describe = node => {
    const role = node.getAttribute('role')
    const expanded = node.getAttribute('aria-expanded')
    const hidden = node.getAttribute('aria-hidden')
    const state = node.getAttribute('data-state')
    const shown = visible(node)
    return {
      tag: node.localName,
      classes: classTokens(node),
      role: ['button', 'group', 'region', 'status', 'heading', 'presentation'].includes(role) ? role : undefined,
      expanded: ['true', 'false'].includes(expanded) ? expanded === 'true' : undefined,
      hidden: node.hidden || hidden === 'true',
      state: ['open', 'closed', 'collapsed', 'expanded', 'active', 'busy', 'done', 'complete', 'running'].includes(state) ? state : undefined,
      visible: shown,
      openShadow: !!node.shadowRoot,
      textChars: countText(node.textContent),
      visibleChars: countText(shown ? node.innerText : ''),
      caption: matchesCaption(node)
    }
  }
  const allRows = [...document.querySelectorAll('ms-chat-turn')]
  const inView = node => {
    const box = node.getBoundingClientRect()
    return box.height > 0 && box.bottom > 0 && box.top < innerHeight
  }
  const recentRows = [...new Set([...allRows.filter(inView).slice(-5), ...allRows.slice(-6)])]
    .sort((a, b) => allRows.indexOf(a) - allRows.indexOf(b))
  const rowInfo = recentRows.map(row => {
    const role = row.querySelector('[data-turn-role]')?.getAttribute('data-turn-role')
    const index = allRows.indexOf(row)
    const base = { id: row.id, index, role: role === 'Model' ? 'model' : role === 'User' ? 'user' : 'other', inView: inView(row) }
    if (role !== 'Model') return base
    const answers = [...row.querySelectorAll('ms-prompt-chunk > ms-text-chunk')]
    const legacy = [...row.querySelectorAll('ms-thought-chunk, .thought-content, ms-thought-chunk ms-text-chunk')]
    const candidates = [...row.querySelectorAll('*')].slice(0, 2200)
    const captions = candidates.filter(matchesCaption)
    const marks = candidates.filter(node => {
      const marker = node.localName + ' ' + classTokens(node).join(' ')
      return hint.test(marker) && !node.closest('pre, code') ||
        (node.hasAttribute('aria-expanded') || node.localName === 'summary') && !node.closest('pre, code, a')
    })
    const markInfo = [...new Set([...legacy, ...captions, ...marks])].slice(0, 16).map(node => {
      const ancestors = []
      for (let current = node.parentElement; current && current !== row && ancestors.length < 5; current = current.parentElement) {
        ancestors.push(describe(current))
      }
      return { ...describe(node), inAnswer: answers.some(answer => answer.contains(node)),
        wrapsAnswer: answers.some(answer => node.contains(answer)), ancestors,
        children: [...node.children].slice(0, 4).map(describe),
        siblings: [...(node.parentElement?.children || [])].filter(sibling => sibling !== node).slice(0, 4).map(describe) }
    })
    return { ...base, answers: answers.slice(0, 4).map(describe),
      legacyChunks: row.querySelectorAll('ms-thought-chunk').length,
      legacyContent: row.querySelectorAll('.thought-content').length,
      nestedTextChunks: row.querySelectorAll('ms-thought-chunk ms-text-chunk').length,
      marks: markInfo }
  })
  return { route: /^\/prompts\/new_chat\/?$/.test(location.pathname) ? 'new-chat' : 'saved-chat',
    ready: document.readyState, visibility: document.visibilityState, totalRows: allRows.length, rows: rowInfo }
}

function readFocusRendering() {
  const root = document.querySelector('section.focus-chat')
  if (!root || root.querySelector('.focus-chat__brand-icon')?.getAttribute('alt') !== 'AI Studio') return { open: false }
  const replies = [...root.querySelectorAll('.focus-assistant')].slice(-6).map(reply => ({
    steps: [...reply.querySelectorAll('details.focus-process')].slice(0, 6).map(step => ({
      open: step.open,
      reasoning: [...step.querySelectorAll('details.focus-reasoning')].slice(0, 8).map(block => ({
        open: block.open,
        bodyChars: Math.min([...block.children].filter(node => node.localName !== 'summary')
          .reduce((sum, node) => sum + (node.textContent || '').length, 0), 50000),
        inLayout: block.getClientRects().length > 0
      }))
    }))
  }))
  return { open: root.getClientRects().length > 0 && !root.closest('[hidden], [inert], [aria-hidden="true"]'), replies }
}

const nativeSource = '(' + readNativeThinking.toString() + ')()'
const rendererSource = '(' + readFocusRendering.toString() + ')()'
new Script(nativeSource)
new Script(rendererSource)

function reasoningSizes(parts) {
  return Array.isArray(parts) ? parts.filter(part => part?.kind === 'reasoning' && typeof part.text === 'string')
    .slice(0, 12).map(part => part.text.length) : []
}

function focusSummary(page) {
  return {
    usable: !!page,
    generating: ['active', 'idle', 'unknown'].includes(page?.generating) ? page.generating : undefined,
    live: page?.reply ? { turn: turnRef(page.reply.sourceMessageId), reasoningChars: reasoningSizes(page.reply.parts) } : null,
    backfill: Array.isArray(page?.aiStudioReasoning) ? page.aiStudioReasoning.slice(0, 12)
      .filter(item => item && typeof item.text === 'string')
      .map(item => ({ turn: turnRef(item.sourceMessageId), textChars: item.text.length })) : []
  }
}

function startAiStudioThinkingProbe({ native, renderer, isOriginalVisible }) {
  fs.mkdirSync(path.dirname(logPath), { recursive: true })
  const viewId = native.id
  const marks = new Map()
  let stopped = false
  let busy = false
  const capture = (event, data) => {
    if (stopped || !logging) return
    const state = JSON.stringify(data, event === 'NATIVE'
      ? (key, value) => ['textChars', 'visibleChars'].includes(key) ? Number(value > 0) : value
      : undefined)
    if (marks.get(event) === state) return
    marks.set(event, state)
    log(event, viewId, data)
  }
  const readNative = async () => {
    const url = native.getURL()
    try { if (new URL(url).origin !== ORIGIN) return } catch { return }
    const original = isOriginalVisible()
    const page = await native.executeJavaScript(nativeSource)
    if (page && !native.isDestroyed() && native.getURL() === url) {
      const rows = page.rows.map(({ id, ...rest }) => ({ ...rest, turn: turnRef(id) }))
      capture('NATIVE', { ...page, rows, original })
    }
    if (!renderer.isDestroyed()) {
      const rendering = await renderer.executeJavaScript(rendererSource)
      capture('RENDERER', { ...rendering, original: isOriginalVisible() })
    }
  }
  const tick = async () => {
    if (busy || stopped || !logging || native.isDestroyed()) return
    busy = true
    try { await readNative() } catch { capture('UNAVAILABLE', { stage: 'document-read' }) }
    finally { busy = false }
  }
  const timer = setInterval(() => void tick(), intervalMs)
  const deadline = setTimeout(() => stop('timeout'), 8 * 60 * 1000)
  timer.unref()
  deadline.unref()
  const onDestroyed = () => stop()
  function stop(reason = 'view-closed') {
    if (stopped) return
    stopped = true
    clearInterval(timer)
    clearTimeout(deadline)
    native.off('destroyed', onDestroyed)
    log('STOP', viewId, { reason })
    console.log('[AI Studio 思考探针] 日志已保存 ' + logPath)
  }
  native.once('destroyed', onDestroyed)
  log('START', viewId, { mode: 'web2term-existing-view', intervalMs })
  console.log('[AI Studio 思考探针] 正在采集 ' + logPath)
  return {
    stop,
    read(page) {
      capture('READER', focusSummary(page))
    },
    snapshot(page, turns) {
      capture('FOCUS', {
        ...focusSummary(page),
        stored: turns.slice(-6).map(turn => turn.segments.slice(-10).map(segment => ({
          turn: turnRef(segment.sourceMessageId), cycle: segment.cycle, settled: segment.settled,
          command: turn.executionIds.includes(segment.sourceMessageId),
          reasoningChars: reasoningSizes(segment.parts)
        })))
      })
    },
    received(messageId, parts) {
      capture('REASONING-EVENT', { turn: turnRef(messageId), reasoningChars: reasoningSizes(parts) })
    }
  }
}

module.exports = { startAiStudioThinkingProbe }
