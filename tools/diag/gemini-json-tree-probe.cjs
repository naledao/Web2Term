/**
 * Gemini JSON 卡片（Tree / 代码 视图）结构探针（用户运行、用户操作，智能体只读日志）。
 *
 * 运行前请从系统托盘完全退出 Web2Term，然后在仓库根目录 PowerShell 执行：
 *   $env:PROBE_START_URL = 'https://gemini.google.com/app/<会话ID>'
 *   .\node_modules\electron\dist\electron.exe .\tools\diag\gemini-json-tree-probe.cjs
 *
 * 可选环境变量：
 *   PROBE_START_URL  指定同源 Gemini 地址（如 https://gemini.google.com/app/<16位ID>）
 *   PROBE_PARTITION  指定账号分区（默认 persist:gemini，多账号可设为 persist:gemini-<id>）
 *   PROBE_PROXY      覆盖代理（如 http://127.0.0.1:7897 或 direct）
 *   PROBE_USER_DATA  指定 Web2Term 资料目录
 *   PROBE_LOG_DIR    指定日志输出目录（默认 %TEMP%\gpt-login-diag）
 *
 * 边界：
 *   - 纯观察：不点击、不输入、不发送、不读写剪贴板；不读取 Cookie、存储或网络请求正文。
 *   - 不记录对话正文、提问/选项内容或用户输入；非界面白名单文本仅保留长度与协议结构布尔标记。
 *   - 日志同步追加到 %TEMP%\gpt-login-diag\gemini-json-tree-*.log。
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
    if (current) return { rules: String(current.value || '').trim() || 'direct', source: 'gemini-setting' }
    const hasPlatformSettings = ['chatgpt', 'deepseek', 'aistudio', 'claude'].some(id => setting.get(`embedProxy:${id}`))
    const legacy = hasPlatformSettings ? undefined : String(setting.get('embedProxy')?.value || '').trim()
    return { rules: legacy || 'direct', source: legacy ? 'legacy-setting' : 'default' }
  } finally {
    db.close()
  }
}

app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled')

const logDir = process.env.PROBE_LOG_DIR || path.join(app.getPath('temp'), 'gpt-login-diag')
fs.mkdirSync(logDir, { recursive: true })
const logFile = path.join(logDir, `gemini-json-tree-${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}.log`)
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
const FIREFOX_UA = `Mozilla/5.0 (${process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : 'X11; Linux x86_64'}; rv:140.0) Gecko/20100101 Firefox/140.0`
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

function summarizeProxy(rules) {
  if (!rules || rules === 'direct') return { mode: 'direct' }
  try {
    const parsed = new URL(rules.includes('://') ? rules : `http://${rules}`)
    const loopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(parsed.hostname.toLowerCase())
    return {
      mode: 'rules',
      scheme: parsed.protocol.replace(/:$/, ''),
      loopback,
      hasPort: Boolean(parsed.port),
      hasAuth: Boolean(parsed.username || parsed.password)
    }
  } catch {
    return { mode: 'rules', parseable: false, len: String(rules).length }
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

/** Isolated-world click & reply-card mutation recorder. Pure observation, no chat text captured. */
function installRecorder() {
  if (location.origin !== 'https://gemini.google.com') return false
  const key = '__geminiJsonTreeProbe'
  if (globalThis[key]?.installed) return false
  const startMs = Date.now()
  const state = globalThis[key] = { installed: true, events: [], mutationSignal: 0 }
  const collapse = raw => String(raw ?? '').replace(/\s+/g, ' ').trim()
  const TOKEN = /^[a-z_][a-z0-9_-]{0,79}$/i
  const UI_LABEL = /^(?:json|tree|树形?|代码|code|raw|原始|源码|格式化|formatted|copy|copy code|copy path|复制|复制代码|复制路径|download|下载|search|搜索|find|查找|expand|expand all|collapse|collapse all|展开|全部展开|折叠|全部折叠|fullscreen|full screen|exit fullscreen|全屏|退出全屏|wrap|word wrap|自动换行|preview|预览|use code with caution|谨慎使用代码|树状视图|代码视图|tree view|code view|toggle.*|切换.*|\d+\s*(?:项|items?))$/i
  const safeLabel = raw => {
    const text = collapse(raw)
    if (!text) return null
    if (UI_LABEL.test(text)) return text
    return { chars: text.length }
  }
  const safeAttrVal = (name, val) => {
    if (val === null || val === undefined) return undefined
    if (/label|title|tooltip|placeholder/i.test(name)) return safeLabel(val)
    if (/^(?:value|data-(?:value|path|key|copy|clipboard|raw|json|content|code))$/i.test(name)) return { chars: String(val).length }
    if (TOKEN.test(val) || /^-?\d{0,4}$/.test(val)) return val
    return { chars: val.length }
  }
  const push = event => {
    if (state.events.length >= 80) state.events.shift()
    state.events.push({ ms: Date.now() - startMs, ...event })
  }

  document.addEventListener('click', event => {
    if (!event.isTrusted) return
    const rawTarget = event.target instanceof Element ? event.target : event.target?.parentElement
    if (!rawTarget) return
    const inReply = !!rawTarget.closest('message-content, model-response')
    if (!inReply) return
    const control = rawTarget.closest('button, [role="button"], [role="tab"], [role="radio"], [role="switch"], [role="option"], mat-button-toggle')
    const node = control || rawTarget
    const attrs = {}
    for (const name of ['role', 'type', 'aria-label', 'aria-pressed', 'aria-selected', 'aria-checked', 'aria-expanded',
      'data-test-id', 'data-testid', 'title', 'mattooltip', 'fonticon', 'svgicon', 'value', 'name']) {
      const val = node.getAttribute?.(name)
      if (val !== null && val !== undefined) attrs[name] = safeAttrVal(name, val)
    }
    push({
      type: 'click',
      inControl: !!control,
      tag: node.localName,
      attrs,
      classes: [...(node.classList || [])].filter(name => TOKEN.test(name)).slice(0, 12),
      text: control ? safeLabel(node.innerText) : undefined,
      parentTag: node.parentElement?.localName || null,
      parentClasses: [...(node.parentElement?.classList || [])].filter(name => TOKEN.test(name)).slice(0, 8)
    })
  }, true)

  const observer = new MutationObserver(records => {
    for (const record of records) {
      const target = record.target instanceof Element ? record.target : record.target?.parentElement
      if (target && (target.closest?.('message-content, model-response') ||
        [...(record.addedNodes || []), ...(record.removedNodes || [])].some(n => n instanceof Element &&
          (n.matches?.('message-content, model-response, pre, code') || n.querySelector?.('pre, code'))))) {
        state.mutationSignal++
        return
      }
    }
  })
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['aria-selected', 'aria-pressed', 'aria-checked', 'aria-expanded', 'hidden', 'class', 'aria-hidden']
  })
  return true
}

/** Isolated-world JSON card inspector. Emits metadata, protocol flags and redacted DOM only. */
function inspectJsonCards(includeMarkup = false) {
  if (location.origin !== 'https://gemini.google.com') return null
  const recorder = globalThis.__geminiJsonTreeProbe
  const events = recorder ? recorder.events.splice(0) : []
  const collapse = raw => String(raw ?? '').replace(/\s+/g, ' ').trim()
  const TOKEN = /^[a-z_][a-z0-9_-]{0,79}$/i
  const UI_LABEL = /^(?:json|tree|树形?|代码|code|raw|原始|源码|格式化|formatted|copy|copy code|copy path|复制|复制代码|复制路径|download|下载|search|搜索|find|查找|expand|expand all|collapse|collapse all|展开|全部展开|折叠|全部折叠|fullscreen|full screen|exit fullscreen|全屏|退出全屏|wrap|word wrap|自动换行|preview|预览|use code with caution|谨慎使用代码|树状视图|代码视图|tree view|code view|\d+\s*(?:项|items?))$/i
  const ICON_LIGATURE = /^(?:code|data_object|account_tree|search|content_copy|copy|download|open_in_full|close_fullscreen|fullscreen|fullscreen_exit|expand_more|expand_less|chevron_right|chevron_left|keyboard_arrow_right|keyboard_arrow_down|unfold_more|unfold_less|wrap_text|close|check|done|more_vert|visibility|visibility_off|description|terminal)$/i
  const TOGGLE_LABEL = /^(?:tree|树形?|树状视图|tree view|代码|code|代码视图|code view|raw|原始|源码|formatted|格式化)$/i
  const COPY_PATH_LABEL = /^(?:copy path|复制路径)$/i
  const CONTROL_SEL = 'button, [role="button"], [role="tab"], [role="radio"], [role="switch"], [role="menuitem"], mat-button-toggle, [aria-pressed], [aria-selected], [aria-checked]'
  const PROTOCOL_TYPES = new Set([
    'question', 'questions', 'read_files', 'scheduled_task', 'send_email',
    'read_tool_prompt', 'read_project_notes', 'rules_list', 'rules_read', 'rules_save',
    'review_tools', 'review_report', 'repair_patch'
  ])

  const refs = globalThis.__geminiJsonTreeRefs ??= new Map()
  const ref = id => {
    if (!id) return undefined
    if (!refs.has(id) && refs.size < 400) refs.set(id, 'ref-' + (refs.size + 1))
    return refs.get(id) ?? 'ref-limit'
  }
  const idHint = id => {
    if (!id) return undefined
    const prefix = String(id).match(/^[a-z0-9_-]+?-r_/i)?.[0]
    return prefix ? prefix + '<hash>' : ref(id)
  }
  const safeText = (raw, el = null) => {
    const text = collapse(raw)
    if (!text) return null
    if (UI_LABEL.test(text)) return text
    if (el && (el.localName === 'mat-icon' || el.classList?.contains('google-symbols') || el.classList?.contains('material-icons')) && ICON_LIGATURE.test(text)) {
      return text
    }
    return { chars: text.length }
  }
  const safeAttr = (name, val) => {
    if (val === null || val === undefined) return undefined
    if (name === 'id') return idHint(val)
    if (name === 'aria-labelledby' || name === 'aria-describedby' || name === 'aria-controls' || name === 'aria-owns') {
      return val.trim().split(/\s+/).filter(Boolean).slice(0, 6).map(ref)
    }
    if (/label|title|tooltip|placeholder/i.test(name)) return safeText(val)
    if (/^(?:value|data-(?:value|path|key|copy|clipboard|raw|json|content|code))$/i.test(name)) return { chars: String(val).length }
    if (TOKEN.test(val) || /^-?\d{0,4}$/.test(val)) return val
    return { chars: val.length }
  }

  // Exact visibility check matching src/main/injected/send-interceptor.js
  const interceptorVisible = el => {
    if (!el || !el.isConnected || el.getClientRects().length === 0) return false
    if (el.closest('[hidden], [inert], [aria-hidden="true"]')) return false
    const visibility = getComputedStyle(el).visibility
    return visibility !== 'hidden' && visibility !== 'collapse'
  }
  const rawVisible = el => !!el?.isConnected && el.getClientRects().length > 0 &&
    getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).visibility !== 'collapse'

  const balancedObjects = input => {
    const out = []
    const text = String(input || '')
    for (let i = 0; i < text.length; i++) {
      if (text[i] !== '{') continue
      let depth = 0
      let inStr = false
      let esc = false
      for (let j = i; j < text.length; j++) {
        const ch = text[j]
        if (inStr) {
          if (esc) esc = false
          else if (ch === '\\') esc = true
          else if (ch === '"') inStr = false
          continue
        }
        if (ch === '"') { inStr = true; continue }
        if (ch === '{') depth++
        else if (ch === '}') {
          depth--
          if (depth === 0) {
            out.push(text.slice(i, j + 1))
            if (out.length >= 24) return out
            break
          }
        }
      }
    }
    return out
  }

  // Mirror of send-interceptor.js protocol checks (booleans & counts only, no content returned).
  const looksLikeQuestionReply = s => /"type"\s*:\s*"questions?"/.test(s)
  const looksLikeReadFilesReply = s => /"type"\s*:\s*"read_files"/.test(s)
  const looksLikeScheduledReply = s => /"type"\s*:\s*"scheduled_task"/.test(s)
  const looksLikeMailReply = s => /"type"\s*:\s*"send_email"/.test(s)
  const looksLikeToolPromptReadReply = s => /"type"\s*:\s*"read_tool_prompt"/.test(s)
  const looksLikeProjectRulesReply = s => /"type"\s*:\s*"(?:rules_list|rules_read|rules_save)"/.test(s)
  const looksLikeCommandReply = s => /\{\s*["']command["']\s*:\s*["']/s.test(s) ||
    looksLikeReadFilesReply(s) || looksLikeScheduledReply(s) || looksLikeMailReply(s) || looksLikeToolPromptReadReply(s)
  const looksLikeProtocolCode = (s, includePartial = false) => {
    if (looksLikeCommandReply(s) || looksLikeQuestionReply(s) || looksLikeProjectRulesReply(s) ||
      /"type"\s*:\s*"read_project_notes"/.test(s)) return true
    return includePartial && (
      /^\s*\{\s*"(?:command|background|description|timeout_seconds|type|questions?|files|action|tools|to|subject|body|version|turn)"\s*:/.test(s) ||
      /^\s*\{\s*"[a-z_]{0,20}$/.test(s)
    )
  }

  const analyzeTextFlags = raw => {
    const s = String(raw || '')
    const trimmed = s.trim()
    const hasQuotedTypeQuestions = looksLikeQuestionReply(s)
    const hasUnquotedTypeQuestions = /(?:^|[\s{,])type\s*:\s*"questions?"/.test(s)
    const hasQuotedCommand = /"command"\s*:\s*"/.test(s)
    const hasUnquotedCommand = /(?:^|[\s{,])command\s*:\s*"/.test(s)
    const hasQuotedTypeAny = /"type"\s*:\s*"[a-z_]+"/.test(s)
    const hasUnquotedTypeAny = /(?:^|[\s{,])type\s*:\s*"[a-z_]+"/.test(s)
    const hasQuotedKey = /"(?:type|questions?|options|command)"\s*:/.test(s)
    const hasUnquotedKey = /(?:^|[\s{,])(?:type|questions?|options|command)\s*:/.test(s)
    const keyStyle = hasQuotedKey && hasUnquotedKey ? 'mixed'
      : hasQuotedKey ? 'quoted' : hasUnquotedKey ? 'unquoted' : 'none'
    const optionsArrayCount = (s.match(/["']?options["']?\s*:\s*\[/g) || []).length
    const optionsHasQuotedStringItem = /["']?options["']?\s*:\s*\[\s*"/.test(s)
    const optionsHasObjectItem = /["']?options["']?\s*:\s*\[\s*\{/.test(s)
    const collapsedItemMatches = s.match(/\b\d+\s*(?:项|items?)\b/gi) || []
    let directJson = null
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          directJson = {
            ok: true,
            parsedType: typeof parsed.type === 'string' && PROTOCOL_TYPES.has(parsed.type) ? parsed.type : (typeof parsed.type === 'string' ? 'other' : null),
            hasCommandKey: 'command' in parsed,
            questionCount: Array.isArray(parsed.questions) ? parsed.questions.length : undefined,
            optionsLengths: Array.isArray(parsed.questions)
              ? parsed.questions.slice(0, 20).map(q => Array.isArray(q?.options) ? q.options.length : null)
              : (Array.isArray(parsed.options) ? [parsed.options.length] : undefined)
          }
        }
      } catch {
        directJson = { ok: false }
      }
    }
    const balancedKinds = []
    let balancedQuestionInfo = null
    for (const candidate of balancedObjects(s)) {
      let parsed
      try { parsed = JSON.parse(candidate) } catch { continue }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
      if (typeof parsed.type === 'string' && PROTOCOL_TYPES.has(parsed.type)) {
        balancedKinds.push(parsed.type)
        if ((parsed.type === 'question' || parsed.type === 'questions') && !balancedQuestionInfo) {
          balancedQuestionInfo = {
            questionCount: parsed.type === 'questions' && Array.isArray(parsed.questions) ? parsed.questions.length : 1,
            optionsLengths: parsed.type === 'questions' && Array.isArray(parsed.questions)
              ? parsed.questions.slice(0, 20).map(q => Array.isArray(q?.options) ? q.options.length : null)
              : (Array.isArray(parsed.options) ? [parsed.options.length] : [])
          }
        }
      } else if (typeof parsed.command === 'string') {
        balancedKinds.push('command')
      }
    }
    const headTokens = []
    const head = s.slice(0, 120)
    if (/\bjson\b/i.test(head)) headTokens.push('JSON')
    if (/\btree\b/i.test(head)) headTokens.push('Tree')
    if (/(?:代码|\bcode\b)/i.test(head)) headTokens.push('代码')
    if (/(?:copy path|复制路径)/i.test(s)) headTokens.push('Copy path')
    return {
      len: s.length,
      trimmedLen: trimmed.length,
      startsWithBrace: trimmed.startsWith('{'),
      endsWithBrace: trimmed.endsWith('}'),
      looksLikeQuestionReply: hasQuotedTypeQuestions,
      looksLikeCommandReply: looksLikeCommandReply(s),
      looksLikeProtocolCode: looksLikeProtocolCode(s, false),
      looksLikeProtocolPartial: looksLikeProtocolCode(s, true),
      hasQuotedTypeQuestions,
      hasUnquotedTypeQuestions,
      hasQuotedCommand,
      hasUnquotedCommand,
      hasQuotedTypeAny,
      hasUnquotedTypeAny,
      keyStyle,
      optionsArrayCount,
      optionsHasQuotedStringItem,
      optionsHasObjectItem,
      hasArrayIndexZeroColon: /(?:^|[\s\[,])0\s*:\s*\{/.test(s),
      collapsedItemCount: collapsedItemMatches.length,
      headTokens,
      directJson,
      balancedKinds: [...new Set(balancedKinds)],
      balancedQuestionInfo
    }
  }

  // Mirror send-interceptor.js readReplyText on Gemini (assistantReplySelectors is empty).
  const readReplyTextSim = root => {
    const skip = '.sr-only'
    const hasMath = !!root.querySelector?.('.katex-display, .katex, math')
    if (!(root.querySelector?.(skip) || hasMath) || !root.childNodes) return String(root.innerText || '')
    const block = /^(?:ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|DD|DIV|DL|DT|FIELDSET|FIGCAPTION|FIGURE|FOOTER|FORM|H[1-6]|HEADER|HR|LI|MAIN|NAV|OL|P|PRE|SECTION|TABLE|TR|UL)$/
    const walk = current => {
      if (current.nodeType === 3) return current.nodeValue || ''
      if (current.nodeType !== 1) return ''
      const tag = current.tagName
      if (tag === 'BR') return '\n'
      if (current.matches?.(skip) || /^(?:SCRIPT|STYLE|NOSCRIPT|SVG)$/.test(tag) || current.getAttribute?.('aria-hidden') === 'true') return ''
      const body = [...(current.childNodes || [])].map(walk).join('')
      return block.test(tag) ? '\n' + body + '\n' : body
    }
    return walk(root).replace(/[ \t]*\n[ \t]*(?:\n[ \t]*)+/g, '\n\n').trim()
  }

  const isExcludedCodeElement = element => {
    if (!element?.closest) return false
    if (element.closest('blockquote, q, cite, .sr-only, [hidden], [inert], [aria-hidden="true"]')) return true
    return !!element.closest('thinking-overlay')
  }

  const hasOpenShadowPres = root => {
    const hosts = []
    const walk = container => {
      if (!container?.querySelectorAll) return
      for (const el of container.querySelectorAll('*')) {
        if (el.shadowRoot) {
          const shadowPres = [...el.shadowRoot.querySelectorAll('pre')]
          hosts.push({
            tag: el.localName,
            classes: [...el.classList].filter(n => TOKEN.test(n)).slice(0, 8),
            preCount: shadowPres.length,
            codeCount: el.shadowRoot.querySelectorAll('code').length,
            textFlags: analyzeTextFlags(el.shadowRoot.textContent || '')
          })
          walk(el.shadowRoot)
          if (hosts.length >= 10) return
        }
      }
    }
    walk(root)
    return hosts
  }

  const describeElement = el => {
    const attrs = {}
    const dataAttrJsonHints = []
    for (const attr of [...(el.attributes || [])]) {
      const name = attr.name
      if (name.startsWith('_ngcontent-') || name.startsWith('_nghost-') || name === 'class' || name === 'style') continue
      if (name.startsWith('data-') && attr.value && attr.value.length > 12 &&
        (/["']?(?:type|command|questions?|options)["']?\s*:/.test(attr.value) || attr.value.trim().startsWith('{'))) {
        dataAttrJsonHints.push({ name, ...analyzeTextFlags(attr.value) })
        attrs[name] = { chars: attr.value.length, jsonHint: true }
        continue
      }
      if (name === 'id' || name.startsWith('aria-') || name.startsWith('data-') ||
        ['role', 'type', 'tabindex', 'disabled', 'hidden', 'inert', 'title', 'mattooltip', 'fonticon', 'svgicon', 'value', 'name', 'dir', 'lang', 'contenteditable'].includes(name)) {
        attrs[name] = safeAttr(name, attr.value)
      }
    }
    const hiddenHost = el.closest?.('[hidden]')
    const inertHost = el.closest?.('[inert]')
    const ariaHiddenHost = el.closest?.('[aria-hidden="true"]')
    const cs = getComputedStyle(el)
    return {
      tag: el.localName,
      attrs,
      ...(dataAttrJsonHints.length ? { dataAttrJsonHints } : {}),
      classes: [...(el.classList || [])].filter(n => TOKEN.test(n)).slice(0, 14),
      rawVisible: rawVisible(el),
      interceptorVisible: interceptorVisible(el),
      display: cs.display,
      visibility: cs.visibility,
      rects: el.getClientRects().length,
      disabled: el.disabled === true || el.getAttribute?.('aria-disabled') === 'true',
      ...(hiddenHost && hiddenHost !== el ? { hiddenAncestorTag: hiddenHost.localName } : {}),
      ...(inertHost && inertHost !== el ? { inertAncestorTag: inertHost.localName } : {}),
      ...(ariaHiddenHost && ariaHiddenHost !== el ? { ariaHiddenAncestorTag: ariaHiddenHost.localName } : {})
    }
  }

  const cardTextWithoutChrome = card => {
    const walk = node => {
      if (node.nodeType === 3) return node.nodeValue || ''
      if (node.nodeType !== 1) return ''
      if (node.matches?.('script, style, button, [role="button"], svg')) return ''
      const inner = [...node.childNodes].map(walk).join('')
      return /^(?:DIV|P|PRE|LI|TR|SECTION)$/.test(node.tagName) ? '\n' + inner + '\n' : inner
    }
    return walk(card)
  }

  const redactedTree = (root, budget, depth = 0) => {
    if (budget.left-- <= 0 || !root) return null
    if (root.nodeType === 3) {
      const t = safeText(root.nodeValue, root.parentElement)
      return t ? { text: t } : null
    }
    if (root.nodeType !== 1) return null
    if (['script', 'style', 'noscript'].includes(root.localName)) return { tag: root.localName, omitted: true }
    const info = describeElement(root)
    if (root.localName === 'svg') { info.svgOmitted = true; return info }
    if (depth >= 12) { info.childCount = root.childNodes.length; return info }
    const rawChildren = [...root.childNodes]
    const children = []
    let skipped = 0
    for (let i = 0; i < rawChildren.length; i++) {
      if (i >= 18 && rawChildren.length > 20) { skipped = rawChildren.length - i; break }
      const child = redactedTree(rawChildren[i], budget, depth + 1)
      if (child) children.push(child)
    }
    if (children.length) info.children = children
    if (skipped > 0) info.omittedChildren = skipped
    return info
  }

  const sanitizeMarkup = el => {
    if (!el || !includeMarkup) return undefined
    const clone = el.cloneNode(true)
    for (const svg of clone.querySelectorAll('svg')) {
      svg.innerHTML = ''
      svg.setAttribute('data-omitted', '1')
    }
    for (const drop of clone.querySelectorAll('script, style, noscript')) drop.remove()
    const walker = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const raw = collapse(node.nodeValue)
      if (!raw) continue
      const safe = safeText(raw, node.parentElement)
      if (typeof safe !== 'string') node.nodeValue = `«${raw.length}»`
    }
    for (const item of [clone, ...clone.querySelectorAll('*')]) {
      for (const attr of [...item.attributes]) {
        const name = attr.name
        if (name.startsWith('_ngcontent-') || name.startsWith('_nghost-')) {
          item.removeAttribute(name)
          continue
        }
        if (name === 'style') {
          if (attr.value.length > 80) item.setAttribute(name, `«len:${attr.value.length}»`)
          continue
        }
        if (name === 'id') {
          item.setAttribute(name, idHint(attr.value) || 'ref')
        } else if (['aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-owns'].includes(name)) {
          item.setAttribute(name, attr.value.trim().split(/\s+/).filter(Boolean).map(id => ref(id) || 'ref').join(' '))
        } else if (/label|title|tooltip|placeholder/i.test(name)) {
          const safe = safeText(attr.value)
          item.setAttribute(name, typeof safe === 'string' ? safe : `«${attr.value.length}»`)
        } else if (/^(?:value|data-(?:value|path|key|copy|clipboard|raw|json|content|code))$/i.test(name)) {
          item.setAttribute(name, `«len:${attr.value.length}»`)
        } else if (name !== 'class' && attr.value && !TOKEN.test(attr.value) && !/^-?\d{0,4}$/.test(attr.value)) {
          item.setAttribute(name, `«len:${attr.value.length}»`)
        }
      }
    }
    const html = clone.outerHTML
    return { len: html.length, truncated: html.length > 28000, html: html.slice(0, 28000) }
  }

  const tagHistogramOf = root => {
    const counts = new Map()
    for (const el of root.querySelectorAll('*')) {
      const tag = el.localName
      if (tag.includes('-') || /^(?:pre|code|table|ul|ol|button|svg|input|textarea)$/.test(tag)) {
        counts.set(tag, (counts.get(tag) || 0) + 1)
      }
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([tag, count]) => ({ tag, count }))
  }

  const ancestorChain = (el, stopAt) => {
    const chain = []
    for (let cur = el; cur && cur !== document.body && chain.length < 14; cur = cur.parentElement) {
      chain.push(describeElement(cur))
      if (cur === stopAt) break
    }
    return chain
  }

  const findCardsInMessage = msg => {
    const markerMap = new Map()
    const addMarker = (el, signal) => {
      if (!el || el === msg) return
      if (!markerMap.has(el)) markerMap.set(el, new Set())
      markerMap.get(el).add(signal)
    }

    const pres = [...msg.querySelectorAll('pre')]
    for (const pre of pres) addMarker(pre, 'pre')

    for (const el of msg.querySelectorAll(CONTROL_SEL)) {
      const text = collapse(el.innerText)
      const label = collapse(el.getAttribute('aria-label'))
      if (TOGGLE_LABEL.test(text) || TOGGLE_LABEL.test(label)) addMarker(el, 'toggle-label')
      if (COPY_PATH_LABEL.test(text) || COPY_PATH_LABEL.test(label)) addMarker(el, 'copy-path')
    }

    for (const el of msg.querySelectorAll('*')) {
      const tag = el.localName
      if (tag.includes('-') && /(?:code|json|tree|viewer|prism|highlight|syntax)/i.test(tag)) {
        addMarker(el, 'custom-tag')
      }
      if (el.getAttribute?.('role') === 'tree') addMarker(el, 'role-tree')
    }

    const markers = [...markerMap.keys()]
    const climbToCard = marker => {
      let best = marker
      let bestCustom = null
      for (let cur = marker; cur && cur !== msg && cur !== document.body; cur = cur.parentElement) {
        const isCardTag = cur.localName === 'code-block' || cur.localName === 'json-yaml-tree-view' || cur.localName === 'code-block-header-shell'
        const otherCustomCard = cur.querySelectorAll('code-block, json-yaml-tree-view').length
        if (otherCustomCard > (isCardTag ? 1 : 0) && !cur.matches?.('code-block')) {
          if (cur.querySelectorAll('code-block').length > 1 || cur.querySelectorAll('json-yaml-tree-view').length > 1) break
        }
        const containedPres = pres.filter(p => cur.contains(p)).length
        if (containedPres > 1 && !isCardTag) break
        const containedCopyPaths = [...cur.querySelectorAll(CONTROL_SEL)]
          .filter(el => COPY_PATH_LABEL.test(collapse(el.innerText))).length
        if (containedCopyPaths > 1) break
        if (cur.localName.includes('-') && /(?:code-block|codeblock|json-yaml-tree-view|json-viewer|json-tree|tree-viewer)/i.test(cur.localName)) {
          bestCustom = cur
        }
        best = cur
        if (cur.parentElement === msg) break
      }
      return bestCustom || best
    }

    const cardMap = new Map()
    for (const marker of markers) {
      const root = climbToCard(marker)
      if (!cardMap.has(root)) cardMap.set(root, new Set())
      for (const sig of markerMap.get(marker)) cardMap.get(root).add(sig)
    }

    // Deduplicate nested roots: keep outermost card per subtree.
    const roots = [...cardMap.keys()]
    const outerRoots = roots.filter(node => !roots.some(other => other !== node && other.contains(node)))
    return outerRoots.map(root => {
      const mergedSignals = new Set(cardMap.get(root))
      for (const node of roots) {
        if (root.contains(node)) for (const sig of cardMap.get(node)) mergedSignals.add(sig)
      }
      return { root, signals: [...mergedSignals] }
    })
  }

  const allMessages = [...document.querySelectorAll('message-content')]
  const messagesToInspect = []
  const recentStart = Math.max(0, allMessages.length - 40)
  for (let i = 0; i < allMessages.length; i++) {
    const msg = allMessages[i]
    const fromEnd = allMessages.length - 1 - i
    const hasTreeMode = !!msg.querySelector('[data-mode="tree"], .tree-viewport, .tree-row, .node-toggle-button')
    if (i < recentStart && !hasTreeMode) continue
    const cards = findCardsInMessage(msg)
    const textContentFlags = analyzeTextFlags(msg.textContent || '')
    const hasHiddenPre = [...msg.querySelectorAll('pre')].some(p => !interceptorVisible(p))
    const hasQuestion = textContentFlags.hasQuotedTypeQuestions || textContentFlags.hasUnquotedTypeQuestions
    const hasCommand = textContentFlags.hasQuotedCommand || textContentFlags.hasUnquotedCommand
    const priority = (hasTreeMode ? 8 : 0) + (hasQuestion ? 4 : 0) + (hasHiddenPre ? 2 : 0) + (fromEnd === 0 ? 1 : 0)
    const hasSignal = priority > 0 ||
      cards.some(c => c.signals.some(s => s !== 'pre') || analyzeTextFlags(c.root.textContent || '').keyStyle !== 'none') ||
      hasCommand || textContentFlags.headTokens.includes('Tree') || textContentFlags.headTokens.includes('Copy path')
    if (hasSignal) messagesToInspect.push({ msg, fromEnd, cards, priority })
  }

  // Prioritize tree-mode / question / hidden-pre turns over ordinary code-mode command turns.
  const selected = messagesToInspect
    .sort((a, b) => (b.priority - a.priority) || (a.fromEnd - b.fromEnd))
    .slice(0, 5)
    .sort((a, b) => b.fromEnd - a.fromEnd)

  const inspectMessage = ({ msg, fromEnd, cards }) => {
    const response = msg.closest('model-response')
    const rendered = readReplyTextSim(msg)
    const renderedFlags = analyzeTextFlags(rendered)
    const textContentFlags = analyzeTextFlags(msg.textContent || '')
    const allPres = [...msg.querySelectorAll('pre')]
    const commandBlock = allPres.findLast(item => /"command"\s*:/.test(String(item.textContent || '')))
    const commandVisible = String(commandBlock?.innerText || '')
    const commandPos = commandVisible ? rendered.lastIndexOf(commandVisible) : -1
    const readCommandTextSource = commandBlock && commandPos >= 0 && !/"(?:command|background)"/.test(rendered.slice(commandPos + commandVisible.length))
      ? 'code' : 'rendered'
    const hasUnrenderedProtocol = allPres.some(pre => {
      if (isExcludedCodeElement(pre)) return false
      const codeText = String((pre.querySelector?.('code') || pre).textContent || '')
      if (!codeText.trim() || !looksLikeProtocolCode(codeText, true)) return false
      const preText = String(pre.innerText || '')
      return !preText.trim() || (!looksLikeProtocolCode(preText, false) && looksLikeProtocolCode(codeText, false))
    })
    const hasUnrenderedProtocolNoPartial = allPres.some(pre => {
      if (isExcludedCodeElement(pre)) return false
      const codeText = String((pre.querySelector?.('code') || pre).textContent || '')
      if (!codeText.trim() || !looksLikeProtocolCode(codeText, false)) return false
      const preText = String(pre.innerText || '')
      return !preText.trim() || (!looksLikeProtocolCode(preText, false) && looksLikeProtocolCode(codeText, false))
    })

    const multiLineCodesOutsidePre = [...msg.querySelectorAll('code')].filter(el =>
      !el.closest('pre') && /\n/.test(String(el.textContent || '').trim())
    ).map(el => ({
      ...describeElement(el),
      textContentFlags: analyzeTextFlags(el.textContent || ''),
      innerTextFlags: analyzeTextFlags(el.innerText || '')
    }))

    const cardReports = cards.slice(0, 6).map(({ root, signals }) => {
      const cardPres = [...root.querySelectorAll('pre')].slice(0, 6).map(pre => {
        const code = pre.querySelector('code')
        const preText = String(pre.innerText || '')
        const codeText = String((code || pre).textContent || '')
        const prePos = preText ? rendered.lastIndexOf(preText) : -1
        return {
          ...describeElement(pre),
          isExcluded: isExcludedCodeElement(pre),
          hasCodeChild: !!code,
          codeTag: code?.localName || null,
          codeClasses: code ? [...code.classList].filter(n => TOKEN.test(n)).slice(0, 10) : [],
          codeLangAttr: code?.getAttribute('data-language') || code?.getAttribute('data-lang') || pre.getAttribute('data-language') || null,
          preInnerTextFlags: analyzeTextFlags(preText),
          preTextContentFlags: analyzeTextFlags(pre.textContent || ''),
          codeTextContentFlags: analyzeTextFlags(codeText),
          preTextContentEqualsCode: pre.textContent === codeText,
          preInnerTextInReplyIndex: prePos
        }
      })

      const controls = [...root.querySelectorAll(CONTROL_SEL)].slice(0, 28).map(el => ({
        ...describeElement(el),
        text: safeText(el.innerText, el)
      }))

      // Collect any hidden descendants inside the card that hold textContent not visible via innerText.
      const hiddenJsonHolders = []
      for (const el of root.querySelectorAll('*')) {
        if (el.localName === 'pre' || el.localName === 'code') continue
        const hidden = el.hasAttribute('hidden') || el.hasAttribute('inert') || el.getAttribute('aria-hidden') === 'true' ||
          getComputedStyle(el).display === 'none' || getComputedStyle(el).visibility === 'hidden'
        if (!hidden) continue
        const tc = String(el.textContent || '')
        if (tc.length >= 16 && (/["']?(?:type|command|questions?|options)["']?\s*:/.test(tc))) {
          hiddenJsonHolders.push({
            tag: el.localName,
            classes: [...el.classList].filter(n => TOKEN.test(n)).slice(0, 8),
            flags: analyzeTextFlags(tc)
          })
          if (hiddenJsonHolders.length >= 6) break
        }
      }

      const dataAttrJsonHints = []
      for (const el of [root, ...root.querySelectorAll('*')]) {
        for (const attr of [...(el.attributes || [])]) {
          if (!attr.name.startsWith('data-') || !attr.value || attr.value.length < 16) continue
          if (/["']?(?:type|command|questions?|options)["']?\s*:/.test(attr.value) || attr.value.trim().startsWith('{')) {
            dataAttrJsonHints.push({ tag: el.localName, attr: attr.name, flags: analyzeTextFlags(attr.value) })
            if (dataAttrJsonHints.length >= 6) break
          }
        }
        if (dataAttrJsonHints.length >= 6) break
      }

      const shadowHosts = hasOpenShadowPres(root)
      return {
        signals,
        chain: ancestorChain(root, response || msg),
        tagHistogram: tagHistogramOf(root),
        hasRoleTree: !!root.querySelector('[role="tree"], [role="treeitem"]'),
        preCount: root.querySelectorAll('pre').length,
        codeCount: root.querySelectorAll('code').length,
        cardInnerTextFlags: analyzeTextFlags(root.innerText || ''),
        cardTextContentFlags: analyzeTextFlags(root.textContent || ''),
        cardWithoutChromeFlags: analyzeTextFlags(cardTextWithoutChrome(root)),
        pres: cardPres,
        hiddenJsonHolders,
        dataAttrJsonHints,
        shadowHosts,
        controls,
        ...(includeMarkup ? {
          tree: redactedTree(root, { left: 220 }),
          markup: sanitizeMarkup(root)
        } : {})
      }
    })

      const msgShadowHosts = hasOpenShadowPres(msg)
      return {
      fromEnd,
      idHint: idHint(msg.id),
      rawVisible: rawVisible(msg),
      interceptorVisible: interceptorVisible(msg),
      hasThinkingOverlay: !!response?.querySelector('thinking-overlay'),
      hasSparkProgress: !!response?.querySelector('spark-thinking-steps'),
      totalPreCount: allPres.length,
      visiblePreCount: allPres.filter(interceptorVisible).length,
      totalCodeCount: msg.querySelectorAll('code').length,
      openShadowHostsOnMessage: msgShadowHosts.length,
      ...(msgShadowHosts.length ? { shadowHostSummaries: msgShadowHosts } : {}),
      readReplyTextFlags: renderedFlags,
      messageTextContentFlags: textContentFlags,
      readCommandTextSource,
      hasUnrenderedProtocol,
      hasUnrenderedProtocolNoPartial,
      multiLineCodesOutsidePre: multiLineCodesOutsidePre.slice(0, 6),
      cards: cardReports
    }
  }

  // Check Gemini task status badge ("完成") at top right for context.
  const vw = document.documentElement?.clientWidth || window.innerWidth
  const taskStatusLabels = ['完成', '已完成', '任务已完成', '任務已完成', 'done', 'completed', 'task completed', 'mark as done']
  const topRightDonePill = vw > 0 && [...document.querySelectorAll('button, [role="button"], [role="status"], mat-chip, mat-chip-option')].some(node => {
    const labels = ['aria-label', 'title'].map(a => collapse(node.getAttribute(a)).toLowerCase()).concat(collapse(node.textContent).toLowerCase())
    if (!labels.some(l => taskStatusLabels.includes(l))) return false
    if (node.closest('user-query, model-response, message-content, nav, aside, [role="dialog"]')) return false
    if (!interceptorVisible(node)) return false
    const r = node.getBoundingClientRect()
    return r.top >= 0 && r.bottom <= 96 && r.left >= Math.max(vw / 2, vw - 240) && r.right <= vw
  })

  const stopFound = ['button[aria-label="停止回答"]', 'button[aria-label="Stop response"]']
    .some(sel => [...document.querySelectorAll(sel)].some(rawVisible))
  const sendFound = ['button[aria-label="发送"]', 'button[aria-label="Send message"]']
    .some(sel => [...document.querySelectorAll(sel)].some(rawVisible))

  return {
    route: location.pathname === '/app' || location.pathname === '/app/' ? 'home'
      : /^\/app\/[0-9a-f]{16}\/?$/i.test(location.pathname) ? 'conversation' : 'other',
    readyState: document.readyState,
    mutationSignal: recorder ? recorder.mutationSignal : 0,
    events,
    topRightDonePill,
    stopFound,
    sendFound,
    totalUserQueries: document.querySelectorAll('user-query').length,
    totalModelResponses: document.querySelectorAll('model-response').length,
    totalMessageContents: allMessages.length,
    totalDocumentPres: document.querySelectorAll('pre').length,
    inspectedMessages: selected.map(inspectMessage)
  }
}

const RECORDER_SCRIPT = `(${installRecorder.toString()})()`
const INSPECT_POLL_SCRIPT = `(${inspectJsonCards.toString()})(false)`
const INSPECT_MARKUP_SCRIPT = `(${inspectJsonCards.toString()})(true)`
for (const code of [RECORDER_SCRIPT, INSPECT_POLL_SCRIPT, INSPECT_MARKUP_SCRIPT]) new vm.Script(code)

async function run() {
  const proxy = loadProbeProxy()
  await app.whenReady()
  const ses = session.fromPartition(PARTITION)
  await ses.setProxy(proxy.rules === 'direct' ? { mode: 'direct' } : { proxyRules: proxy.rules })
  ses.setPermissionRequestHandler((_contents, _permission, reply) => reply(false))
  installIdentity(ses)

  let netErrorCount = 0
  ses.webRequest.onErrorOccurred({ urls: ['*://*/*'] }, details => {
    if (details.error === 'net::ERR_ABORTED') return
    if (netErrorCount >= 25) return
    netErrorCount++
    const host = hostOf(details.url)
    const hostKind = host === 'gemini.google.com' ? 'gemini'
      : GOOGLE_AUTH_HOSTS.has(host) ? 'google-auth'
        : host.endsWith('.gstatic.com') || host === 'gstatic.com' ? 'gstatic'
          : host.endsWith('.googleusercontent.com') || host === 'googleusercontent.com' ? 'googleusercontent'
            : host.endsWith('.google.com') || host === 'google.com' ? 'other-google'
              : 'other'
    log('NET-ERROR', {
      error: String(details.error || '').slice(0, 80),
      resourceType: details.resourceType,
      hostKind,
      route: routeOf(details.url)
    })
    if (details.resourceType === 'mainFrame') {
      console.error(`[probe] 主框架网络错误: ${details.error} (${hostKind})`)
    }
  })

  const win = new BrowserWindow({
    width: 1320,
    height: 920,
    title: 'Gemini JSON 卡片探针',
    webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false }
  })
  const contents = win.webContents
  contents.setUserAgent(CHROME_UA)
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.on('page-title-updated', event => event.preventDefault())

  let epoch = 0
  let sequence = 0
  let busy = false
  let manualQueued = false
  let signature = ''
  let lastMutationSignal = 0
  let sawCard = false
  let outOfSpace = false
  let lastSkippedRoute = ''

  async function capture(reason) {
    if (busy) {
      if (reason === 'F8') manualQueued = true
      return
    }
    if (outOfSpace || contents.isDestroyed()) return
    const url = contents.getURL()
    const route = routeOf(url)
    if (!['home', 'conversation', 'gemini-other'].includes(route)) {
      if (reason === 'F8' || route !== lastSkippedRoute) {
        lastSkippedRoute = route
        const scheme = (() => { try { return new URL(url).protocol.replace(/:$/, '') } catch { return url ? 'invalid' : 'empty' } })()
        log('SKIP-ROUTE', { reason, epoch, route, scheme })
      }
      return
    }
    lastSkippedRoute = ''
    const currentEpoch = epoch
    busy = true
    let timer
    try {
      await contents.executeJavaScriptInIsolatedWorld(1001, [{ code: RECORDER_SCRIPT }]).catch(() => {})
      const includeMarkup = reason === 'F8'
      const snapshot = await Promise.race([
        contents.executeJavaScriptInIsolatedWorld(1001, [{ code: includeMarkup ? INSPECT_MARKUP_SCRIPT : INSPECT_POLL_SCRIPT }]),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('snapshot-timeout')), 3000) })
      ])
      if (!snapshot || contents.isDestroyed() || currentEpoch !== epoch || contents.getURL() !== url) return

      for (const event of snapshot.events || []) {
        log('PAGE-EVENT', { epoch: currentEpoch, ...event })
      }

      const mutationChanged = snapshot.mutationSignal !== lastMutationSignal
      lastMutationSignal = snapshot.mutationSignal

      const stableCopy = { ...snapshot, events: undefined, mutationSignal: undefined }
      const nextSignature = JSON.stringify(stableCopy)
      const cardCount = snapshot.inspectedMessages.reduce((sum, m) => sum + m.cards.length, 0)
      const shouldLog = reason === 'F8' || nextSignature !== signature || (snapshot.events?.length ?? 0) > 0
      if (!shouldLog) return

      // Auto-capture redacted tree + sanitized markup whenever card structure changes or on F8.
      let enriched = snapshot
      if (!includeMarkup && cardCount > 0 && nextSignature !== signature) {
        enriched = await Promise.race([
          contents.executeJavaScriptInIsolatedWorld(1001, [{ code: INSPECT_MARKUP_SCRIPT }]),
          new Promise(resolve => setTimeout(() => resolve(snapshot), 2000))
        ]) || snapshot
      }

      signature = nextSignature
      if (cardCount > 0) sawCard = true

      outOfSpace = !log('SNAPSHOT', {
        reason,
        sequence: ++sequence,
        epoch: currentEpoch,
        mutationChanged,
        ...enriched,
        events: undefined
      })
      if (outOfSpace) {
        console.log('日志达到上限，请关闭探针。')
        return
      }
      win.setTitle(`Gemini JSON 卡片探针 · 快照 ${sequence} · 卡片 ${cardCount} · F8 手动采集`)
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
      { label: '采集当前 JSON 卡片结构', accelerator: 'F8', click: () => { void capture('F8') } },
      { label: '刷新页面', role: 'reload' }
    ]
  }]))

  contents.on('did-start-navigation', details => {
    if (details.isMainFrame) {
      epoch++
      signature = ''
      lastMutationSignal = 0
      log('NAV', { epoch, route: routeOf(details.url), inPlace: details.isSameDocument === true })
    }
  })
  contents.on('did-redirect-navigation', details => {
    if (details.isMainFrame) {
      log('REDIRECT', { epoch, route: routeOf(details.url), inPlace: details.isSameDocument === true })
    }
  })
  contents.on('did-navigate', (_event, url, httpResponseCode) => {
    const route = routeOf(url)
    log('DID-NAVIGATE', { epoch, route, httpResponseCode })
    console.log(`[probe] 页面跳转: route=${route} status=${httpResponseCode}`)
  })
  contents.on('did-fail-provisional-load', (_event, code, description, url) => {
    const route = routeOf(url)
    log('FAIL-PROVISIONAL-LOAD', { epoch, code, description: String(description || '').slice(0, 120), route })
    console.error(`[probe] 预加载失败: ${code} ${description} (route=${route})`)
    if (code !== -3) win.setTitle(`Gemini JSON 卡片探针 · 加载失败 ${code} ${description}`)
  })
  contents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    const route = routeOf(url)
    log('FAIL-LOAD', { epoch, code, description: String(description || '').slice(0, 120), route, isMainFrame })
    if (isMainFrame) {
      console.error(`[probe] 页面加载失败: ${code} ${description} (route=${route})`)
      if (code !== -3) win.setTitle(`Gemini JSON 卡片探针 · 加载失败 ${code} ${description}`)
    }
  })
  contents.on('dom-ready', () => {
    log('DOM-READY', { epoch, route: routeOf(contents.getURL()) })
    void capture('dom-ready')
  })
  contents.on('did-finish-load', () => {
    log('FINISH-LOAD', { epoch, route: routeOf(contents.getURL()) })
    void capture('loaded')
  })
  contents.on('did-navigate-in-page', (_event, _url, mainFrame) => { if (mainFrame) void capture('in-page') })
  contents.on('render-process-gone', (_event, details) => {
    log('RENDER-GONE', { epoch, reason: details?.reason, exitCode: details?.exitCode })
    console.error(`[probe] 渲染进程退出: ${details?.reason} (${details?.exitCode})`)
    win.setTitle(`Gemini JSON 卡片探针 · 渲染进程退出 ${details?.reason}`)
  })
  win.on('unresponsive', () => {
    log('UNRESPONSIVE', { epoch })
    console.error('[probe] 窗口无响应')
  })

  const poll = setInterval(() => { void capture('poll') }, 500)
  win.once('closed', () => {
    clearInterval(poll)
    log('FINAL', { snapshots: sequence, sawCard, outOfSpace })
    console.log('日志已保存 ' + logFile)
  })

  log('START', {
    partition: PARTITION === 'persist:gemini' ? 'default' : 'override',
    proxySource: proxy.source,
    proxy: summarizeProxy(proxy.rules),
    electron: process.versions.electron,
    startRoute: routeOf(start.href)
  })
  console.log('日志 ' + logFile)
  console.log('操作步骤：')
  console.log('1. 打开包含 JSON Tree/代码 卡片的 Gemini 会话（如果已通过 PROBE_START_URL 指定则等待加载完）。')
  console.log('2. 卡片默认处于 Tree 视图时停留约 2 秒（可按 F8 手动补采一次）。')
  console.log('3. 点击该 JSON 卡片右上角的「代码」切到源码视图，停留约 2 秒（可再按 F8）。')
  console.log('4. 再点回「Tree」，停留约 2 秒（可选：顺便展开一个 options 看 DOM 变化），然后关闭探针窗口。')
  console.log('5. 把终端打印的日志路径发给智能体。')
  await contents.loadURL(start.href).catch(error => {
    log('LOAD-ERROR', {
      code: error?.code,
      errno: error?.errno,
      message: String(error?.message || error).slice(0, 200)
    })
    console.error('[probe] loadURL 异常:', error?.code || '', error?.message || error)
  })
}

app.on('window-all-closed', () => app.quit())
void run().catch(error => {
  log('FATAL', { message: String(error?.message || error).slice(0, 200) })
  console.error('Gemini JSON 卡片探针启动失败：', error?.message || error)
  console.log('日志 ' + logFile)
  app.quit()
})
