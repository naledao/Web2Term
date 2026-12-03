/**
 * Google AI Studio 专注对话接入探针（用户运行、用户操作，智能体只读日志）。
 *
 * 默认用 Web2Term 的嵌入方式采集附件、模型与工具、回答内容、历史与临时对话。
 * 日志包含页面结构、请求状态和白名单内的上传协议字段。旧的登录和 403 对照模式仍可显式开启。
 *
 * 运行（项目根目录 PowerShell）：
 *   .\node_modules\electron\dist\electron.exe .\tools\diag\aistudio-focus-probe.cjs
 *
 * 详见同目录 aistudio-focus-probe.md。
 *
 * 边界：
 *   - 纯观察：不点击、不输入、不发送、不改设置；页面被动监听只记事件类型、修饰键和长度。
 *   - 对话正文、输入内容、文件名一律不落日志；只记长度、结构和界面控件自身的短标签。
 *   - Cookie 只记名字、长度、过期类型；登录页 URL 只记 origin + path。
 *   - 对话 id 等长标识只记形状和本次运行内的编号（ref-N），不记原值。
 *   - 显式开启 PROBE_NET_CAPTURE=1 时，请求体、成功响应只记结构，字符串换成长度和字符集；
 *     Authorization 只记方案名和时间戳与本机时钟的差；Cookie 只记名字和长度。
 *     只有 4xx/5xx 的错误正文原样记（去掉邮箱和长令牌），那是服务端的报错，不是对话内容。
 *   - 每个 session 只注册一次 onBeforeSendHeaders（Electron 只有一个槽位）。
 *   - 日志用 appendFileSync 同步追加到 %TEMP%\gpt-login-diag\，不落仓库。
 */
const { app, BrowserWindow, WebContentsView, Menu, ipcMain, session, shell } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ORIGIN = 'https://aistudio.google.com'
const start = new URL(process.env.PROBE_START_URL || ORIGIN + '/prompts/new_chat')
if (start.origin !== ORIGIN || start.username || start.password) throw new Error('PROBE_START_URL 必须是 https://aistudio.google.com 同源地址。')

// 与应用现有的资料目录顺序一致，不加载应用主进程。
const profiles = ['Web2Term', 'gpt-web-to-codex-terminal', 'GPT Web to Codex Terminal'].map(name => path.join(app.getPath('appData'), name))
const profile = process.env.PROBE_USER_DATA || profiles.find(root => fs.existsSync(path.join(root, 'conversations.db'))) || profiles.find(root => fs.existsSync(root))
if (!profile || !fs.existsSync(profile)) throw new Error('未找到 Web2Term 资料目录。可用 PROBE_USER_DATA 指定现有目录。')
app.setPath('userData', profile)
app.setPath('sessionData', profile)

const PARTITION = process.env.PROBE_PARTITION || 'persist:aistudio'
const INLINE_GOOGLE_POPUPS = process.env.PROBE_INLINE_GOOGLE_POPUPS === '1'

function loadProbeProxy() {
  const override = process.env.PROBE_PROXY?.trim()
  if (override) return { rules: override, source: 'override' }
  const filename = path.join(profile, 'conversations.db')
  if (!fs.existsSync(filename)) return { rules: 'direct', source: 'no-settings-db' }
  // Same key precedence as Web2Term. This probe only reads the settings table.
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(filename, { readOnly: true })
  try {
    const setting = db.prepare('SELECT value FROM settings WHERE key = ?')
    const current = setting.get('embedProxy:aistudio')
    if (current) return { rules: current.value || 'direct', source: 'aistudio-setting' }
    const hasPlatformSettings = ['chatgpt', 'deepseek', 'gemini', 'claude'].some(id => setting.get(`embedProxy:${id}`))
    const legacy = hasPlatformSettings ? undefined : setting.get('embedProxy')?.value
    return { rules: legacy || 'direct', source: legacy ? 'legacy-setting' : 'default' }
  } finally { db.close() }
}
/*
 * 默认与 embed.ts 一致，只在新导航时切换页面 UA。
 * PROBE_UA_ON_REDIRECT=1：重定向进 Google 登录主机时也切换，用来验证第一轮"首次登录被拒"的解释。
 */
const UA_ON_REDIRECT = process.env.PROBE_UA_ON_REDIRECT === '1'
/*
 * PROBE_CHROME_OBJECT=1：注册会话 preload（aistudio-chrome-object-preload.cjs），在页面脚本运行前
 * 给主世界的 window.chrome 补上 loadTimes / csi / app。依据见那个文件的注释。
 */
const CHROME_OBJECT = process.env.PROBE_CHROME_OBJECT === '1'
/*
 * 只有专门诊断 403 时才打开 CDP Network。日常结构采集用 Electron 的 webRequest 观察事件。
 */
const NET_CAPTURE = process.env.PROBE_NET_CAPTURE === '1'

app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled')

const directory = path.join(app.getPath('temp'), 'gpt-login-diag')
fs.mkdirSync(directory, { recursive: true })
const logFile = path.join(directory, `aistudio-focus-${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}.log`)
const LOG_CAP = 16 * 1024 * 1024
let bytes = 0
let capped = false
/** 同步追加：写流会缓冲，进程被关时可能丢掉整段。 */
function log(event, details = {}) {
  const line = JSON.stringify({ at: new Date().toISOString(), event, ...redact(details) }) + '\n'
  if (bytes + Buffer.byteLength(line) > LOG_CAP && event !== 'VERDICT' && event !== 'FINAL') {
    if (!capped) {
      capped = true
      fs.appendFileSync(logFile, JSON.stringify({ at: new Date().toISOString(), event: 'LOG-CAPPED', bytes }) + '\n', 'utf8')
    }
    return
  }
  fs.appendFileSync(logFile, line, 'utf8')
  bytes += Buffer.byteLength(line)
}

/* ---------- 标识脱敏：长 id 只留形状和本次运行内编号 ---------- */
const refs = new Map()
function refFor(value) {
  if (!refs.has(value)) refs.set(value, 'ref-' + (refs.size + 1))
  return refs.get(value)
}
function shapeOf(value) {
  const text = String(value)
  const prefix = (/^(?:[A-Za-z]+[-_])+/.exec(text) || [''])[0].slice(0, 24)
  const body = text.slice(prefix.length)
  const charset = /^[0-9a-f-]+$/i.test(body) ? (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body) ? 'uuid' : 'hex')
    : /^[A-Za-z0-9_-]+$/.test(body) ? 'base64url' : 'other'
  return { ref: refFor(text), len: text.length, prefix, bodyLen: body.length, charset }
}
function redact(value) {
  if (Array.isArray(value)) return value.map(redact)
  if (!value || typeof value !== 'object') return value
  const keys = Object.keys(value)
  if (keys.length === 1 && keys[0] === '__id' && typeof value.__id === 'string') return shapeOf(value.__id)
  const out = {}
  for (const key of keys) out[key] = redact(value[key])
  return out
}
const looksLikeId = segment => segment.length >= 12 && /^[A-Za-z0-9_-]+$/.test(segment) && /\d/.test(segment)
/** origin + 路径形状 + 查询参数名（不含值）。登录页的查询里有 continue 地址和账号提示。 */
function urlShape(url) {
  try {
    const parsed = new URL(url)
    const segments = parsed.pathname.split('/').map(segment => {
      if (!looksLikeId(segment)) return segment.slice(0, 48)
      const shape = shapeOf(segment)
      return `<${shape.ref} len=${shape.len} ${shape.charset}>`
    })
    const params = [...new Set([...parsed.searchParams.keys()])].slice(0, 12)
    return { origin: parsed.origin, path: segments.join('/'), params, hash: parsed.hash ? 'present' : '' }
  } catch {
    return { origin: '(unparseable)', path: '', params: [], hash: '' }
  }
}
function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase() } catch { return '' }
}

/* ---------- 导航分类 ---------- */
const GOOGLE_AUTH_HOSTS = new Set(['accounts.google.com', 'accounts.youtube.com'])
function classify(url) {
  const host = hostOf(url)
  if (host === 'aistudio.google.com') return 'AISTUDIO'
  if (GOOGLE_AUTH_HOSTS.has(host)) return 'GOOGLE-AUTH'
  if (/(^|\.)(google\.com|googleusercontent\.com|gstatic\.com|googleapis\.com|youtube\.com)$/.test(host)) return 'OTHER-GOOGLE'
  return 'EXTERNAL'
}
function hop(kind, url, extra = {}) {
  const category = classify(url)
  log(kind, { category, ...urlShape(url), ...extra })
  facts.hops.add(category)
  if (category === 'AISTUDIO') facts.routes.add(urlShape(url).path)
}

/* ---------- 身份：与 src/main/embed.ts 一致（Google 登录主机用 Firefox，其余 Chrome） ---------- */
const chromeVersion = String(process.versions.chrome)
const chromeMajor = chromeVersion.split('.')[0]
const osToken = process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64'
  : process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : 'X11; Linux x86_64'
const CHROME_UA = `Mozilla/5.0 (${osToken}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`
const PAGE_CHROME_UA = process.env.EMBED_USER_AGENT ?? CHROME_UA
const FIREFOX_UA = `Mozilla/5.0 (${process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10.15' : 'X11; Linux x86_64'}; rv:140.0) Gecko/20100101 Firefox/140.0`
const CHROME_BRANDS = `"Google Chrome";v="${chromeMajor}", "Chromium";v="${chromeMajor}", "Not(A:Brand";v="24"`
const CHROME_FULL_VERSION_LIST = `"Google Chrome";v="${chromeVersion}", "Chromium";v="${chromeVersion}", "Not(A:Brand";v="24.0.0.0"`

/*
 * 身份模式（PROBE_IDENTITY），用来对照 GenerateContent 403 的比例。三种模式下 Google 登录主机都用 Firefox。
 *
 *   app       默认，与 src/main/embed.ts 一致：请求头的 sec-ch-ua 改成带 "Google Chrome"，
 *             但页面脚本里的 navigator.userAgentData 仍是 Electron 自己的 ["Not?A_Brand","Chromium"]。
 *             第一、二轮测到的就是这种前后不一致。
 *   chromium  不改 sec-ch-ua：请求头和页面脚本都只说 Chromium，前后一致，但不冒充 Google Chrome。
 *   cdp       用 DevTools 协议的 Emulation.setUserAgentOverride 同时改请求头和 navigator.userAgentData，
 *             两边都说 Google Chrome。代价是给页面挂了调试器（orca 的测量里调试器本身没有影响）。
 */
const IDENTITY = ['app', 'chromium', 'cdp'].includes(process.env.PROBE_IDENTITY) ? process.env.PROBE_IDENTITY : 'app'
const CHROME_METADATA = {
  brands: [{ brand: 'Google Chrome', version: chromeMajor }, { brand: 'Chromium', version: chromeMajor }, { brand: 'Not(A:Brand', version: '24' }],
  fullVersionList: [{ brand: 'Google Chrome', version: chromeVersion }, { brand: 'Chromium', version: chromeVersion }, { brand: 'Not(A:Brand', version: '24.0.0.0' }],
  fullVersion: chromeVersion,
  platform: process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : 'Linux',
  // Windows 11 上真实 Chrome 报的是 13.0.0 以上；页面在 PAGE-UA-DATA 里会如实记下 Electron 自己报的值，可对照。
  platformVersion: process.platform === 'win32' ? '19.0.0' : '',
  architecture: 'x86', model: '', mobile: false, bitness: '64', wow64: false
}

const wireLogged = new Set()

/** cdp 模式：同一份身份同时作用于请求头和 navigator.userAgentData。Google 登录主机改回 Firefox。 */
async function applyCdpIdentity(contents, url, label) {
  if (IDENTITY !== 'cdp') return
  const dbg = contents.debugger
  try {
    if (!dbg.isAttached()) dbg.attach('1.3')
    const auth = GOOGLE_AUTH_HOSTS.has(hostOf(url))
    // 第一次用时窗口还没有页面，命令一直不返回，整个探针停在空白窗口。加超时，失败就记下来照常继续。
    let timer
    await Promise.race([
      dbg.sendCommand('Emulation.setUserAgentOverride', auth ? { userAgent: FIREFOX_UA } : { userAgent: CHROME_UA, userAgentMetadata: CHROME_METADATA }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('cdp-timeout')), 3000) })
    ]).finally(() => clearTimeout(timer))
    log('CDP-IDENTITY', { view: label, ua: auth ? 'firefox' : 'chrome+metadata', host: hostOf(url) })
  } catch (error) {
    log('CDP-IDENTITY-FAILED', { view: label, message: String(error && error.message).slice(0, 160) })
  }
}

function installIdentity(ses) {
  let notedChrome = false
  let notedFirefox = false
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
      // 只有 app 模式改品牌；chromium 保持 Electron 原样，cdp 由 Emulation 统一改。
      if (IDENTITY !== 'app') continue
      if (lower === 'sec-ch-ua') headers[name] = CHROME_BRANDS
      else if (lower === 'sec-ch-ua-full-version-list') headers[name] = CHROME_FULL_VERSION_LIST
      else if (lower === 'sec-ch-ua-full-version') headers[name] = `"${chromeVersion}"`
      else if (lower === 'user-agent') headers[name] = CHROME_UA
    }
    // 生成请求和 AI Studio 页面实际发出去的身份，各记一次（改写之后的值，不含任何凭据）。
    const host = hostOf(details.url)
    const wireKey = host === 'aistudio.google.com' ? 'aistudio' : host === 'alkalimakersuite-pa.clients6.google.com' ? 'makersuite-rpc' : host === 'waa-pa.clients6.google.com' ? 'waa' : ''
    if (wireKey && !wireLogged.has(wireKey)) {
      wireLogged.add(wireKey)
      const pick = wanted => { const key = Object.keys(headers).find(name => name.toLowerCase() === wanted); return key ? String(headers[key]).slice(0, 200) : null }
      const ua = pick('user-agent') || ''
      log('WIRE-IDENTITY', { mode: IDENTITY, target: wireKey, uaFamily: /Firefox\//.test(ua) ? 'firefox' : /Electron\//.test(ua) ? 'electron' : /Chrome\//.test(ua) ? 'chrome' : 'other',
        secChUa: pick('sec-ch-ua'), secChUaFullVersionList: pick('sec-ch-ua-full-version-list'), secChUaPlatform: pick('sec-ch-ua-platform') })
    }
    if (googleAuth && !notedFirefox) {
      notedFirefox = true
      log('IDENTITY', { kind: 'firefox', host: hostOf(details.url), note: 'Google 登录主机：Firefox UA，删除全部 sec-ch-ua*' })
    } else if (!googleAuth && !notedChrome && /(^|\.)google\.com$/.test(hostOf(details.url))) {
      notedChrome = true
      log('IDENTITY', { kind: 'chrome', mode: IDENTITY, host: hostOf(details.url), brands: IDENTITY === 'app' ? CHROME_BRANDS : '(not rewritten)' })
    }
    callback({ requestHeaders: headers })
    observeUploadRequest(details, headers)
  })
}

/* ---------- 网络：只记主机、路径形状、状态、次数 ---------- */
const netCounts = new Map()
const pendingUploads = new Set()
let uploadTraceCount = 0
let assetTraceCount = 0

function observeUploadRequest(details, headers) {
  if (uploadTraceCount >= 100 || !['POST', 'PUT', 'PATCH'].includes(details.method) ||
    !/(^|\.)(google\.com|googleapis\.com|googleusercontent\.com)$/.test(hostOf(details.url))) return
  const names = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]))
  const protocol = String(names['x-goog-upload-protocol'] || '').trim().toLowerCase()
  const commands = String(names['x-goog-upload-command'] || '').toLowerCase().split(',').map(value => value.trim())
    .filter(value => ['start', 'upload', 'finalize', 'query', 'cancel'].includes(value))
  const supportedProtocol = ['resumable', 'multipart', 'raw'].includes(protocol) ? protocol : null
  if (!supportedProtocol && !commands.length) return
  uploadTraceCount += 1
  pendingUploads.add(details.id)
  log('UPLOAD-REQUEST', { request: details.id, method: details.method, protocol: supportedProtocol, commands, ...urlShape(details.url) })
}

function installNetwork(ses) {
  const filter = { urls: ['*://*.google.com/*', '*://*.googleapis.com/*', '*://*.gstatic.com/*', '*://*.googleusercontent.com/*'] }
  const asset = (details, result) => {
    if (!['script', 'stylesheet'].includes(details.resourceType)) return false
    if (assetTraceCount < 100 || result.error || result.status >= 400) {
      assetTraceCount += 1
      const { origin, path: assetPath } = urlShape(details.url)
      log('NET-ASSET', { origin, path: assetPath, type: details.resourceType, ...result })
    }
    return true
  }
  ses.webRequest.onCompleted(filter, details => {
    if (pendingUploads.delete(details.id)) log('UPLOAD-RESULT', { request: details.id, status: details.statusCode })
    if (asset(details, { status: details.statusCode, fromCache: details.fromCache })) return
    const type = details.resourceType
    const interesting = type === 'mainFrame' || type === 'subFrame' || type === 'xhr' || details.statusCode >= 400
    if (!interesting) return
    const host = hostOf(details.url)
    const shape = urlShape(details.url)
    const key = `${details.method} ${host}${shape.path} ${details.statusCode}`
    const count = (netCounts.get(key) || 0) + 1
    netCounts.set(key, count)
    const generation = /generate|stream|predict|completion|chat/i.test(shape.path)
    if (generation) facts.generationRequests += 1
    // 只算 POST：之前把 OPTIONS 预检的 200 也算成了成功生成。
    if (/\/GenerateContent$/.test(shape.path) && details.method === 'POST') {
      facts.genStatus[details.statusCode] = (facts.genStatus[details.statusCode] || 0) + 1
      updateTitle()
    }
    if (count === 1 || generation) {
      log('NET', { method: details.method, host, path: shape.path, params: shape.params, status: details.statusCode, type, fromCache: details.fromCache, count })
    }
  })
  ses.webRequest.onErrorOccurred(filter, details => {
    if (pendingUploads.delete(details.id)) log('UPLOAD-RESULT', { request: details.id, error: details.error })
    if (asset(details, { error: details.error })) return
    if (!['mainFrame', 'subFrame', 'xhr'].includes(details.resourceType)) return
    log('NET-ERROR', { host: hostOf(details.url), path: urlShape(details.url).path, type: details.resourceType, error: details.error })
  })
}

/* ---------- 第三轮：CDP Network 抓生成请求和 waa 校验请求 ---------- */
const WAA_HOST = 'waa-pa.clients6.google.com'
const RPC_HOST = 'alkalimakersuite-pa.clients6.google.com'
// 枚举值、模型名、类型 URL 不是用户内容，原样记。枚举必须带下划线，免得全大写的短问题被当成枚举记下来。
const SAFE_STRING = /^(?:models\/[\w.-]{1,80}|[A-Z][A-Z0-9]*_[A-Z0-9_]{1,46}|type\.googleapis\.com\/[\w.]{1,120}|application\/[\w.+-]{1,60})$/
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g

function withTimeout(promise, ms, label) {
  let timer
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(label + '-timeout')), ms) })])
    .finally(() => clearTimeout(timer))
}

/** 字符串只记长度；没有空白的长串当成令牌，记长度和字符集（`bang` = 以 ! 开头，BotGuard 令牌常见的形状）。 */
function stringShape(text) {
  if (SAFE_STRING.test(text)) return text
  if (text.length >= 40 && !/\s/.test(text)) {
    const charset = /^[A-Za-z0-9_-]+$/.test(text) ? 'b64url' : /^[A-Za-z0-9+/]+=*$/.test(text) ? 'b64' : 'mixed'
    return `<tok ${text.length} ${charset}${text[0] === '!' ? ' bang' : ''}>`
  }
  return `<s ${text.length}>`
}
/** 结构：数组、对象键、小数字和布尔照记，字符串只记形状。大数字（账号号、项目号、时间戳）只记位数。 */
function skeleton(value, depth = 0) {
  if (value === null || typeof value === 'boolean') return value
  if (typeof value === 'number') return Math.abs(value) < 1e7 ? Math.round(value * 1000) / 1000 : `<n ${String(Math.trunc(Math.abs(value))).length}d>`
  if (typeof value === 'string') return stringShape(value)
  if (depth >= 16) return '<deep>'
  if (Array.isArray(value)) {
    const out = value.slice(0, 40).map(item => skeleton(item, depth + 1))
    if (value.length > 40) out.push(`<+${value.length - 40}>`)
    return out
  }
  if (typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value).slice(0, 40)) out[/^[\w@.$-]{1,60}$/.test(key) ? key : `<key ${key.length}>`] = skeleton(value[key], depth + 1)
    return out
  }
  return `<${typeof value}>`
}
/** 流式响应可能很大：超过 12k 字符的数组只留首尾各两项。 */
function boundedSkeleton(value) {
  const full = skeleton(value)
  const text = JSON.stringify(full)
  if (text.length <= 12000) return { skeleton: full }
  if (Array.isArray(value)) return { topLength: value.length, skeletonHead: skeleton(value.slice(0, 2)), skeletonTail: skeleton(value.slice(-2)) }
  return { skeletonTruncated: text.slice(0, 12000) }
}
function parseJson(text) {
  const trimmed = String(text).replace(/^\)\]\}'\s*/, '').trim()
  if (!/^[[{]/.test(trimmed)) return { ok: false }
  try { return { ok: true, value: JSON.parse(trimmed) } } catch { return { ok: false } }
}
function bodyView(text) {
  const body = String(text == null ? '' : text)
  const bodyBytes = Buffer.byteLength(body)
  const parsed = parseJson(body)
  if (parsed.ok) return { bodyBytes, bodyKind: 'json', ...boundedSkeleton(parsed.value) }
  if (/^[\w%.-]+=/.test(body)) {
    return { bodyBytes, bodyKind: 'form', form: [...new URLSearchParams(body)].slice(0, 30).map(([key, value]) => `${key.slice(0, 40)}:${stringShape(value)}`) }
  }
  return { bodyBytes, bodyKind: body ? 'opaque' : 'empty' }
}
/** 错误正文是服务端的报错，文字照记；邮箱换掉，长令牌只记形状。 */
function errorView(value, depth = 0) {
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return value
  if (typeof value === 'string') {
    const text = value.replace(EMAIL, '<email>')
    if (text.length >= 40 && !/\s/.test(text)) return stringShape(text)
    return text.length <= 400 ? text : text.slice(0, 400) + `…<${text.length}>`
  }
  if (depth >= 12) return '<deep>'
  if (Array.isArray(value)) return value.slice(0, 30).map(item => errorView(item, depth + 1))
  if (typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value).slice(0, 30)) out[key.slice(0, 60)] = errorView(value[key], depth + 1)
    return out
  }
  return `<${typeof value}>`
}
function errorBodyView(text) {
  const body = String(text == null ? '' : text)
  const parsed = parseJson(body)
  if (parsed.ok) return { bodyBytes: Buffer.byteLength(body), bodyKind: 'json', error: errorView(parsed.value) }
  return { bodyBytes: Buffer.byteLength(body), bodyKind: 'text', errorText: body.replace(EMAIL, '<email>').replace(/\S{40,}/g, match => stringShape(match)).slice(0, 1500) }
}

const HEADER_VALUES = new Set(['content-type', 'accept', 'origin', 'x-goog-authuser', 'x-user-agent', 'x-goog-api-client', 'x-javascript-user-agent',
  'x-goog-encode-response-if-executable', 'x-requested-with', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest', 'sec-fetch-storage-access', 'priority',
  'content-encoding', 'server', 'grpc-status', 'grpc-message', 'www-authenticate', 'vary', 'cache-control', 'x-content-type-options',
  'access-control-allow-origin', 'access-control-allow-credentials', 'access-control-expose-headers', ':method', ':scheme', ':authority', ':status'])
function cookieNames(value) {
  return String(value).split(/;\s*/).filter(Boolean).map(pair => {
    const index = pair.indexOf('=')
    return index < 0 ? `${pair.slice(0, 40)}:0` : `${pair.slice(0, Math.min(index, 40))}:${pair.length - index - 1}`
  })
}
/** SAPISIDHASH 之类：只记方案名、凭据长度、时间戳与本机时钟的差（秒），哈希不记。 */
function authShape(value, wallMs) {
  const parts = String(value).trim().split(/\s+/)
  const out = []
  for (let index = 0; index < parts.length; index += 2) {
    const scheme = parts[index]
    const credential = parts[index + 1] || ''
    const stamp = /^(\d{9,11})_/.exec(credential)
    out.push({ scheme: /^[A-Za-z0-9]{1,40}$/.test(scheme) ? scheme : `<${scheme.length}>`, credLen: credential.length,
      suffix: /_u$/.test(credential) ? '_u' : '', skewSec: stamp ? Number(stamp[1]) - Math.round(wallMs / 1000) : null })
  }
  return out
}
/** 请求头/响应头：大部分只记长度和字符集；少数不含凭据的头记值。 */
function headerSummary(headers, wallMs) {
  const out = {}
  for (const [rawName, rawValue] of Object.entries(headers || {})) {
    const name = rawName.toLowerCase()
    const value = String(rawValue)
    if (name === 'cookie') out.cookie = cookieNames(value)
    else if (name === 'set-cookie') out['set-cookie'] = value.split('\n').map(line => cookieNames(line.split(';')[0])[0])
    else if (name === 'authorization') out.authorization = authShape(value, wallMs)
    else if (name === 'user-agent') out['user-agent'] = /Firefox\//.test(value) ? 'firefox' : /Electron\//.test(value) ? 'electron' : /Chrome\//.test(value) ? 'chrome' : 'other'
    else if (name === 'referer') out.referer = urlShape(value).path
    else if (name === ':path') out[name] = value.split('?')[0].slice(0, 200)
    else if (HEADER_VALUES.has(name) || name.startsWith('sec-ch-') || (name.startsWith('x-browser-') && name !== 'x-browser-validation')) out[name] = value.slice(0, 200)
    else out[name] = `<${value.length}${/^[A-Za-z0-9_-]+$/.test(value) ? ' b64url' : /^[A-Za-z0-9+/]+=*$/.test(value) ? ' b64' : ''}>`
  }
  return out
}

const netcap = { seq: 0, tracked: new Map(), pendingExtra: new Map(), rpcSeen: new Set(), lastWaaMs: 0, waaCount: 0, outcomes: [], attached: new WeakSet() }
function rpcName(url) {
  try { return new URL(url).pathname.split('/').pop().slice(0, 60) } catch { return '' }
}
/** generate = GenerateContent，每次都记；waa = 校验服务，每次都记；rpc = 其余 makersuite 接口，请求只记首次，响应只记报错。 */
function captureKind(url, method) {
  if (method === 'OPTIONS') return ''
  const host = hostOf(url)
  if (host === WAA_HOST) return 'waa'
  if (host === RPC_HOST) return rpcName(url) === 'GenerateContent' ? 'generate' : 'rpc'
  return ''
}
/** 网络栈实际发出的头（含浏览器自己加的 x-client-data、Cookie）。Cookie 只记名字和长度，被拦的记原因。 */
function logWire(rec, extra) {
  const cookies = (extra.associatedCookies || []).map(entry => ({
    name: String((entry.cookie && entry.cookie.name) || '').slice(0, 60), len: String((entry.cookie && entry.cookie.value) || '').length,
    blocked: entry.blockedReasons && entry.blockedReasons.length ? entry.blockedReasons : undefined,
    exemption: entry.exemptionReason && entry.exemptionReason !== 'None' ? entry.exemptionReason : undefined
  }))
  log('NETCAP-WIRE', { n: rec.n, kind: rec.kind, name: rec.name, headers: headerSummary(extra.headers, rec.wallMs),
    sentCookies: cookies.filter(cookie => !cookie.blocked).length, blockedCookies: cookies.filter(cookie => cookie.blocked) })
}
function onNetworkEvent(dbg, method, params) {
  // ExtraInfo 可能先于 requestWillBeSent 到达：先暂存，等知道这是不是要抓的请求。
  if (method === 'Network.requestWillBeSentExtraInfo') {
    const rec = netcap.tracked.get(params.requestId)
    if (rec) { if (rec.logRequest) logWire(rec, params); return }
    netcap.pendingExtra.set(params.requestId, params)
    if (netcap.pendingExtra.size > 400) netcap.pendingExtra.delete(netcap.pendingExtra.keys().next().value)
    return
  }
  if (method === 'Network.requestWillBeSent') {
    const { requestId, request } = params
    const stashed = netcap.pendingExtra.get(requestId)
    netcap.pendingExtra.delete(requestId)
    const kind = captureKind(request.url, request.method)
    if (!kind) return
    const name = rpcName(request.url)
    const wallMs = Math.round(params.wallTime * 1000)
    const logRequest = kind !== 'rpc' || !netcap.rpcSeen.has(name)
    netcap.rpcSeen.add(name)
    const rec = { n: ++netcap.seq, kind, name, wallMs, t0: params.timestamp, logRequest, status: 0,
      sinceWaaMs: netcap.lastWaaMs ? wallMs - netcap.lastWaaMs : null }
    netcap.tracked.set(requestId, rec)
    if (logRequest) {
      const entry = { n: rec.n, kind, name, method: request.method, resourceType: params.type, wallMs, sinceWaaMs: rec.sinceWaaMs,
        waaCount: netcap.waaCount, initiator: params.initiator && params.initiator.type, headers: headerSummary(request.headers, wallMs),
        hasPostData: !!request.hasPostData }
      if (typeof request.postData === 'string') Object.assign(entry, bodyView(request.postData))
      log('NETCAP-REQUEST', entry)
      if (typeof request.postData !== 'string' && request.hasPostData) {
        withTimeout(dbg.sendCommand('Network.getRequestPostData', { requestId }), 3000, 'post-data')
          .then(result => log('NETCAP-REQUEST-BODY', { n: rec.n, ...bodyView(result.postData) }))
          .catch(error => log('NETCAP-REQUEST-BODY', { n: rec.n, error: String(error && error.message).slice(0, 120) }))
      }
      if (stashed) logWire(rec, stashed)
    }
    if (kind === 'waa') { netcap.lastWaaMs = wallMs; netcap.waaCount += 1 }
    return
  }
  const rec = netcap.tracked.get(params.requestId)
  if (!rec) return
  if (method === 'Network.responseReceived') {
    rec.status = params.response.status
    rec.protocol = params.response.protocol
    rec.responseHeaders = headerSummary(params.response.headers, rec.wallMs)
    return
  }
  if (method === 'Network.loadingFailed') {
    netcap.tracked.delete(params.requestId)
    const ms = Math.round((params.timestamp - rec.t0) * 1000)
    if (rec.kind === 'generate') netcap.outcomes.push({ n: rec.n, status: rec.status || 'failed', ms, sinceWaaMs: rec.sinceWaaMs, wallMs: rec.wallMs })
    log('NETCAP-LOAD-FAILED', { n: rec.n, kind: rec.kind, name: rec.name, status: rec.status, ms, errorText: params.errorText, canceled: params.canceled,
      blockedReason: params.blockedReason, corsError: params.corsErrorStatus && params.corsErrorStatus.corsError })
    return
  }
  if (method !== 'Network.loadingFinished') return
  netcap.tracked.delete(params.requestId)
  const ms = Math.round((params.timestamp - rec.t0) * 1000)
  if (rec.kind === 'generate') netcap.outcomes.push({ n: rec.n, status: rec.status, ms, sinceWaaMs: rec.sinceWaaMs, wallMs: rec.wallMs })
  if (rec.kind === 'rpc' && rec.status < 400) return
  const entry = { n: rec.n, kind: rec.kind, name: rec.name, status: rec.status, protocol: rec.protocol, ms, encodedBytes: params.encodedDataLength, headers: rec.responseHeaders }
  withTimeout(dbg.sendCommand('Network.getResponseBody', { requestId: params.requestId }), 5000, 'response-body')
    .then(result => {
      const text = result.base64Encoded ? Buffer.from(result.body, 'base64').toString('utf8') : String(result.body)
      log('NETCAP-RESPONSE', { ...entry, ...(rec.status >= 400 ? errorBodyView(text) : bodyView(text)) })
    })
    .catch(error => log('NETCAP-RESPONSE', { ...entry, bodyError: String(error && error.message).slice(0, 120) }))
}
/** 只开 Network 域。必须在页面有目标之后调用（先加载 about:blank），否则命令不返回。 */
async function installNetCapture(contents, label) {
  if (!NET_CAPTURE || netcap.attached.has(contents)) return
  netcap.attached.add(contents)
  const dbg = contents.debugger
  try {
    if (!dbg.isAttached()) dbg.attach('1.3')
    dbg.on('message', (_event, method, params) => {
      if (!method.startsWith('Network.')) return
      try { onNetworkEvent(dbg, method, params) } catch (error) { log('NETCAP-ERROR', { method, message: String(error && error.message).slice(0, 160) }) }
    })
    dbg.on('detach', (_event, reason) => log('NETCAP-DETACHED', { view: label, reason }))
    await withTimeout(dbg.sendCommand('Network.enable', { maxPostDataSize: 4 * 1024 * 1024, maxResourceBufferSize: 32 * 1024 * 1024,
      maxTotalBufferSize: 128 * 1024 * 1024 }), 3000, 'network-enable')
    log('NETCAP', { view: label, enabled: true })
  } catch (error) {
    log('NETCAP-FAILED', { view: label, message: String(error && error.message).slice(0, 160) })
  }
}

/* ---------- Cookie：只记名字、长度、过期类型 ---------- */
const GOOGLE_SESSION_COOKIES = new Set(['SID', '__Secure-1PSID', '__Secure-3PSID', '__Secure-1PSIDTS', '__Secure-3PSIDTS', 'SIDCC', '__Secure-1PSIDCC', '__Secure-3PSIDCC'])
async function reportCookies(ses) {
  try {
    const jar = await ses.cookies.get({ domain: 'google.com' })
    const names = [...new Set(jar.map(cookie => cookie.name))]
    const critical = ['SID', '__Secure-1PSID', '__Secure-3PSID']
    log('COOKIES-AT-START', {
      googleCount: jar.length,
      session: jar.filter(cookie => GOOGLE_SESSION_COOKIES.has(cookie.name)).map(cookie => ({
        name: cookie.name, domain: cookie.domain, len: String(cookie.value || '').length, persistent: typeof cookie.expirationDate === 'number'
      })),
      missingCritical: critical.filter(name => !names.includes(name)),
      aistudioHostCookies: jar.filter(cookie => /aistudio/.test(cookie.domain || '')).map(cookie => cookie.name).slice(0, 20)
    })
  } catch (error) {
    log('COOKIES-READ-FAILED', { message: String(error && error.message) })
  }
  ses.cookies.on('changed', (_event, cookie, cause, removed) => {
    const domain = String(cookie.domain || '').replace(/^\./, '').toLowerCase()
    if (!(domain === 'google.com' || domain.endsWith('.google.com'))) return
    if (!GOOGLE_SESSION_COOKIES.has(cookie.name) && !domain.startsWith('aistudio')) return
    if (removed && cause === 'overwrite') return
    log('COOKIE', { name: cookie.name, domain: cookie.domain, change: removed ? 'removed:' + cause : 'set',
      len: String(cookie.value || '').length, persistent: typeof cookie.expirationDate === 'number' })
  })
}

/* ======================================================================
 * 页面内脚本。都是自包含函数，经 toString() 注入隔离世界 1001；
 * 所以 node --check 能检查它们的语法，也不会碰到模板字符串反引号问题。
 * ====================================================================== */

/** 被动记录用户操作。只记类型、修饰键、长度和控件自身的短标签。 */
function installAiStudioRecorder() {
  if (globalThis.__w2tAiStudio) return false
  const state = { events: [], seq: 0, mutations: 0, dropped: 0, lastInputPush: 0, lastMutations: -1, lastFull: 0, fileNames: new Set() }
  globalThis.__w2tAiStudio = state
  const TOKEN = /^[a-z_][a-z0-9_-]{0,79}$/i
  const EDITOR = 'textarea, [contenteditable=""], [contenteditable="true"], [role="textbox"]'
  const CONTROL = 'button, a[href], [role="button"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [role="tab"], [role="switch"], [role="checkbox"], [role="radio"], [role="combobox"], mat-select, mat-slide-toggle, mat-checkbox, input[type="checkbox"], input[type="radio"]'
  const TURN = 'ms-chat-turn, [data-turn-role], .chat-turn-container'
  const OVERLAY = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], mat-dialog-container, .cdk-overlay-pane'
  const squash = value => String(value == null ? '' : value).replace(/\s+/g, ' ').trim()
  const rememberFiles = files => { for (const file of files || []) if (file.name && state.fileNames.size < 48) state.fileNames.add(file.name) }
  const short = (value, max) => {
    let text = squash(value)
    for (const name of state.fileNames) {
      const normalized = squash(name)
      if (normalized) text = text.replaceAll(normalized, '«file»')
    }
    return !text ? '' : text.length <= max ? text : { chars: text.length }
  }
  const push = (type, detail) => {
    if (state.events.length >= 200) { state.dropped += 1; return 0 }
    state.seq += 1
    state.events.push({ seq: state.seq, ms: Date.now(), type, ...detail })
    return state.seq
  }
  addEventListener('error', event => {
    const element = event.target
    if (element instanceof Element && ['script', 'link'].includes(element.localName)) {
      const source = element.getAttribute(element.localName === 'script' ? 'src' : 'href')
      let host = null
      try { if (source) host = new URL(source, location.href).hostname } catch {}
      push('asset-error', { tag: element.localName, host })
    }
  }, true)
  const elementOf = node => node instanceof Element ? node : node && node.parentElement
  const region = el => !el ? 'none' : el.closest(OVERLAY) ? 'overlay' : el.closest(TURN) ? 'turn' : el.closest(EDITOR) ? 'editor'
    : el.closest('nav, [role="navigation"], aside') ? 'nav' : 'page'
  const host = el => { for (let node = el; node; node = node.parentElement) if (node.localName.includes('-')) return node.localName; return '' }
  const valueLen = editor => !editor ? null : squash(editor.value != null ? editor.value : editor.innerText).length
  const control = el => ({
    tag: el.localName, host: host(el.parentElement), region: region(el),
    aria: short(el.getAttribute('aria-label'), 60), tip: short(el.getAttribute('mattooltip'), 60),
    text: short(el.innerText, 40), cls: [...el.classList].filter(name => TOKEN.test(name)).slice(0, 8),
    disabled: el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true'
  })

  // 页面自己看到的身份：品牌和高熵值（版本、平台），不涉及用户数据。
  if (navigator.userAgentData && navigator.userAgentData.getHighEntropyValues) {
    navigator.userAgentData.getHighEntropyValues(['fullVersionList', 'platformVersion', 'architecture', 'bitness', 'model', 'wow64'])
      .then(values => push('ua-data', { brands: values.brands.map(b => b.brand + '/' + b.version), fullVersionList: (values.fullVersionList || []).map(b => b.brand + '/' + b.version),
        platform: values.platform, platformVersion: values.platformVersion, architecture: values.architecture, bitness: values.bitness, mobile: values.mobile }))
      .catch(error => push('ua-data', { error: String(error && error.message).slice(0, 80) }))
  } else push('ua-data', { userAgentData: false })
  // 第三轮：每次发送前页面收到了多少真实输入、窗口是否有焦点。只记次数，不记坐标和按键。
  const activity = { moves: 0, downs: 0, keys: 0, wheels: 0, blurs: 0, hides: 0 }
  let lastSend = { ...activity, ms: Date.now() }
  const pushActivity = (via, trusted) => {
    const since = {}
    for (const key of Object.keys(activity)) since[key] = activity[key] - lastSend[key]
    push('activity', { via, trusted, total: { ...activity }, sinceLastSend: since, msSinceLastSend: Date.now() - lastSend.ms,
      hasFocus: document.hasFocus(), visibility: document.visibilityState })
    lastSend = { ...activity, ms: Date.now() }
  }
  addEventListener('pointermove', event => { if (event.isTrusted) activity.moves += 1 }, { capture: true, passive: true })
  addEventListener('pointerdown', event => { if (event.isTrusted) activity.downs += 1 }, { capture: true, passive: true })
  addEventListener('keydown', event => { if (event.isTrusted) activity.keys += 1 }, { capture: true, passive: true })
  addEventListener('wheel', event => { if (event.isTrusted) activity.wheels += 1 }, { capture: true, passive: true })
  addEventListener('blur', () => { activity.blurs += 1 })
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') activity.hides += 1 })
  addEventListener('keydown', event => {
    if (!['Enter', 'Escape', 'Tab'].includes(event.key)) return
    const editor = elementOf(event.target) && elementOf(event.target).closest(EDITOR)
    const seq = push('key', { key: event.key, ctrl: event.ctrlKey, meta: event.metaKey, shift: event.shiftKey, alt: event.altKey,
      composing: event.isComposing, inEditor: !!editor, editorTag: editor ? editor.localName : '', valueLen: valueLen(editor), trusted: event.isTrusted })
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && editor) pushActivity('ctrl-enter', event.isTrusted)
    // 事件分发完后再看：页面是否拦截了默认行为、输入框是否被清空（清空 ≈ 已发送）。
    setTimeout(() => push('key-after', { of: seq, defaultPrevented: event.defaultPrevented, valueLen: valueLen(editor) }), 0)
    setTimeout(() => push('key-after-600ms', { of: seq, valueLen: valueLen(editor), connected: editor ? editor.isConnected : null }), 600)
  }, true)
  addEventListener('click', event => {
    const el = elementOf(event.target)
    const hit = el && el.closest(CONTROL)
    if (!hit) return
    push('click', { ...control(hit), trusted: event.isTrusted })
    if (hit.closest('ms-run-button')) pushActivity('run-button', event.isTrusted)
  }, true)
  addEventListener('input', event => {
    const editor = elementOf(event.target) && elementOf(event.target).closest(EDITOR)
    if (!editor || Date.now() - state.lastInputPush < 800) return
    state.lastInputPush = Date.now()
    push('input', { editorTag: editor.localName, region: region(editor.parentElement), valueLen: valueLen(editor) })
  }, true)
  addEventListener('change', event => {
    const el = elementOf(event.target)
    if (!el || !el.matches('input[type="file"]')) return
    const files = [...(el.files || [])]
    rememberFiles(files)
    push('file-input', { count: files.length, totalBytes: files.reduce((sum, file) => sum + file.size, 0),
      exts: files.map(file => ((/\.[a-z0-9]{1,8}$/i.exec(file.name) || [''])[0]).toLowerCase()), accept: short(el.getAttribute('accept'), 80),
      host: host(el.parentElement) })
  }, true)
  addEventListener('paste', event => {
    const editor = elementOf(event.target) && elementOf(event.target).closest(EDITOR)
    const data = event.clipboardData
    rememberFiles(data?.files)
    push('paste', { inEditor: !!editor, types: data ? [...data.types].slice(0, 6) : [], files: data ? data.files.length : 0 })
  }, true)
  addEventListener('drop', event => {
    rememberFiles(event.dataTransfer?.files)
    push('drop', { files: event.dataTransfer ? event.dataTransfer.files.length : 0, region: region(elementOf(event.target)) })
  }, true)
  addEventListener('toggle', event => {
    const el = elementOf(event.target)
    if (el && el.localName === 'details') push('toggle', { open: el.open, host: host(el.parentElement) })
  }, true)
  new MutationObserver(list => { state.mutations += list.length })
    .observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true })
  return true
}

/** 一次结构快照。force=false 时页面无变化且距上次完整快照不足 5 秒就只交回事件。 */
function aiStudioSnapshot(force) {
  const state = globalThis.__w2tAiStudio || { events: [], mutations: 0, dropped: 0, lastMutations: -1, lastFull: 0 }
  const events = state.events.splice(0)
  if (!force && events.length === 0 && state.mutations === state.lastMutations && Date.now() - state.lastFull < 5000) {
    return { idle: true, dropped: state.dropped }
  }
  state.lastMutations = state.mutations
  state.lastFull = Date.now()
  // 第一轮里一次 TrustedHTML 异常就让整份快照连同已取出的操作事件一起丢了；现在失败也把事件交回去。
  try {

  const TOKEN = /^[a-z_][a-z0-9_-]{0,79}$/i
  const EDITOR = 'textarea, [contenteditable=""], [contenteditable="true"], [role="textbox"]'
  const CONTROL = 'button, a[href], [role="button"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [role="tab"], [role="switch"], [role="checkbox"], [role="radio"], [role="combobox"], [role="slider"], input, select, mat-select, mat-slide-toggle, mat-checkbox, mat-slider'
  // 猜测，不是知识。MISS 不说明什么，结构直方图和滚动容器才是依据。
  const TURN_GUESS = 'ms-chat-turn'
  const TURN_ANY = 'ms-chat-turn, [data-turn-role], .chat-turn-container'
  const OVERLAY = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], mat-dialog-container, .cdk-overlay-pane'
  const LABEL_ATTRS = new Set(['aria-label', 'placeholder', 'title', 'mattooltip', 'aria-description'])
  const ATTRS = ['id', 'role', 'type', 'name', 'aria-label', 'placeholder', 'title', 'mattooltip', 'aria-expanded', 'aria-checked',
    'aria-selected', 'aria-pressed', 'aria-disabled', 'aria-haspopup', 'aria-busy', 'aria-live', 'aria-controls', 'aria-labelledby', 'data-test-id', 'data-testid',
    'data-turn-role', 'data-turn-id', 'iconname', 'fonticon', 'disabled', 'contenteditable', 'tabindex', 'accept']

  const squash = value => String(value == null ? '' : value).replace(/\s+/g, ' ').trim()
  const hideFileNames = value => {
    let text = String(value ?? '')
    for (const name of state.fileNames || []) text = text.replaceAll(name, '«file»')
    return text
  }
  const short = (value, max) => { const text = squash(hideFileNames(value)); return !text ? '' : text.length <= max ? text : { chars: text.length } }
  const tokens = el => [...(el.classList || [])].filter(name => TOKEN.test(name)).slice(0, 12)
  const visible = el => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden' &&
    !el.closest('[aria-hidden="true"], [hidden], [inert]')
  const hostTag = el => { for (let node = el; node; node = node.parentElement) if (node.localName.includes('-')) return node.localName; return '' }
  const idValue = value => /^[a-z][a-z_-]{0,40}$/i.test(value) ? value : { __id: value }

  function describe(el, maxText) {
    const out = { tag: el.localName }
    const cls = tokens(el)
    if (cls.length) out.cls = cls
    const attrs = {}
    for (const name of ATTRS) {
      const value = el.getAttribute(name)
      if (value === null) continue
      if (name === 'id' || name === 'data-turn-id' || name === 'aria-controls' || name === 'aria-labelledby') attrs[name] = idValue(value)
      else if (LABEL_ATTRS.has(name)) attrs[name] = short(value, 60)
      else attrs[name] = TOKEN.test(value) || /^-?\d{0,4}$/.test(value) ? value : { chars: value.length }
    }
    if (Object.keys(attrs).length) out.attrs = attrs
    const dataNames = el.getAttributeNames().filter(name => name.startsWith('data-')).slice(0, 12)
    if (dataNames.length) out.data = dataNames
    if (el.matches(CONTROL)) {
      out.text = short(el.innerText, maxText || 40)
      out.disabled = el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true'
      if (el.matches('input[type="number"], input[type="range"]')) out.value = String(el.value).slice(0, 12)
      if (el.matches('[role="slider"]')) out.value = String(el.getAttribute('aria-valuenow') || '').slice(0, 12)
      if (el.matches('input[type="checkbox"], input[type="radio"]')) out.checked = el.checked
    }
    if (!visible(el)) out.hidden = true
    return out
  }
  const controlsIn = (root, limit, maxText) => [...root.querySelectorAll(CONTROL)].filter(visible).slice(0, limit)
    .map(el => ({ host: hostTag(el.parentElement), ...describe(el, maxText) }))
  const chain = (el, limit) => {
    const out = []
    for (let node = el && el.parentElement; node && node !== document.body && out.length < limit; node = node.parentElement) {
      out.push({ tag: node.localName, cls: tokens(node).slice(0, 8), controls: [...node.querySelectorAll(CONTROL)].filter(visible).length })
    }
    return out
  }
  const histogram = values => {
    const counts = {}
    for (const value of values) counts[value] = (counts[value] || 0) + 1
    return Object.entries(counts).sort((a, b) => b[1] - a[1])
  }

  /** 结构标记：文本换成长度，长属性值换成长度，URL 和 id 抹掉，SVG 路径清空。 */
  function sanitizeMarkup(root, max, maskLabels = false) {
    if (!root) return ''
    const clone = root.cloneNode(true)
    const walker = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT)
    const texts = []
    while (walker.nextNode()) texts.push(walker.currentNode)
    for (const node of texts) {
      const text = squash(node.nodeValue)
      const parent = node.parentElement
      const icon = parent && (parent.localName === 'mat-icon' || /material|symbol|icon/i.test(String(parent.className || '')))
      node.nodeValue = !text ? '' : icon && TOKEN.test(text) ? text : '«' + text.length + '»'
    }
    for (const el of [clone, ...clone.querySelectorAll('*')]) {
      // AI Studio 开了 Trusted Types：给 innerHTML 赋值会抛异常，所以逐个移除子节点。
      if (el.localName === 'svg') { while (el.firstChild) el.removeChild(el.firstChild); continue }
      for (const name of el.getAttributeNames()) {
        const value = hideFileNames(el.getAttribute(name))
        if (name === 'style' || name === 'value' || name.startsWith('_ng') || name === 'd') el.removeAttribute(name)
        else if (/^(src|href|srcset|xlink:href|action|poster)$/.test(name)) el.setAttribute(name, '«url»')
        else if (maskLabels && !['id', 'class', 'role', 'name', 'type', 'data-testid', 'data-test-id',
          'data-turn-role', 'aria-hidden', 'aria-expanded', 'aria-disabled', 'aria-haspopup', 'aria-selected', 'disabled'].includes(name)) {
          el.setAttribute(name, '«' + value.length + '»')
        }
        else if (name !== 'class' && value.length > 60) el.setAttribute(name, '«' + value.length + '»')
        else el.setAttribute(name, value.replace(/[0-9a-f]{8,}[0-9a-f-]*/gi, '«hex»').replace(/[A-Za-z0-9_-]{20,}/g, '«id»'))
      }
    }
    return clone.outerHTML.slice(0, max)
  }

  const all = [...document.querySelectorAll('*')]
  const bodyText = squash(document.body ? document.body.innerText : '')
  const msCount = all.filter(el => el.localName.startsWith('ms-')).length
  const appRoot = document.querySelector('app-root')
  const startup = { document: document.readyState, appRoot: !!appRoot, rootChildren: appRoot?.children.length ?? null,
    studioElements: msCount, externalScripts: document.querySelectorAll('script[src]').length,
    stylesheets: document.querySelectorAll('link[rel="stylesheet"]').length }

  const pageKind = document.querySelector('input[type="password"], input[name="Passwd"]') ? 'google-password'
    : document.querySelector('input[type="email"], input[name="identifier"]') && location.hostname !== 'aistudio.google.com' ? 'google-identifier'
      : /not available in your (country|region)|isn.t available in your|not supported in your (country|region)|所在的(国家|地区).{0,10}(不可用|不支持)|无法在您所在/i.test(bodyText) ? 'region-unavailable'
        : location.hostname === 'aistudio.google.com' && msCount > 5 ? 'aistudio' : 'unknown'

  /* 输入框：所有候选，加上第一个可见候选的祖先链和工具栏。 */
  const editors = [...document.querySelectorAll(EDITOR)].filter(visible)
  const composer = editors.find(el => !el.closest(TURN_ANY + ', ' + OVERLAY)) || null
  let toolbar = composer
  for (let hops = 0; toolbar && toolbar !== document.body && hops < 14; hops += 1) {
    if ([...toolbar.querySelectorAll(CONTROL)].filter(visible).filter(el => !el.matches(EDITOR)).length >= 2) break
    toolbar = toolbar.parentElement
  }
  if (toolbar === document.body) toolbar = null
  const toolbarControls = toolbar ? controlsIn(toolbar, 30).filter(entry => !['textarea'].includes(entry.tag)) : []
  const PRIMARY = /\b(run|stop|send|cancel)\b|运行|停止|发送|取消/i
  const primary = toolbar ? [...toolbar.querySelectorAll(CONTROL)].filter(visible)
    .filter(el => PRIMARY.test(squash(el.innerText) + ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('mattooltip') || '')) || el.getAttribute('type') === 'submit')
    .slice(0, 4).map(el => ({ host: hostTag(el.parentElement), ...describe(el) })) : []

  /* 轮次：先试猜测选择器；再看最大的滚动容器里的直接子元素，猜错了也能写出描述符。 */
  const turnNodes = [...document.querySelectorAll(TURN_GUESS)]
  /*
   * 第一轮测到：一次回答 = 一个只有思考的 model 轮 + 紧跟的正文 model 轮；屏幕外的轮次内容被卸载
   * （只剩 more_vert）。所以每一轮都记角色、是否已加载、各块长度和是否在视口内。
   */
  const turnInfo = el => {
    const roleEl = el.querySelector('[data-turn-role]')
    const container = el.querySelector('.chat-turn-container')
    const role = roleEl ? roleEl.getAttribute('data-turn-role')
      : container && container.classList.contains('user') ? 'user(class)' : container && container.classList.contains('model') ? 'model(class)' : '?'
    const thought = el.querySelector('ms-thought-chunk')
    const answerLen = [...el.querySelectorAll('ms-text-chunk')].filter(node => !node.closest('ms-thought-chunk'))
      .reduce((sum, node) => sum + squash(node.innerText).length, 0)
    const rect = el.getBoundingClientRect()
    const pill = el.querySelector('.model-run-time-pill')
    const chunks = [...el.querySelectorAll('ms-prompt-chunk')].slice(0, 6).map(chunk => ({
      id: chunk.id ? { __id: chunk.id } : null,
      kids: [...chunk.children].map(child => child.localName).filter(tag => tag.includes('-')).slice(0, 6)
    }))
    const errors = [...el.querySelectorAll('[class*="error" i], [class*="warning" i], .turn-information')]
      .filter(node => visible(node) && squash(node.innerText)).slice(0, 3)
      .map(node => ({ tag: node.localName, cls: tokens(node).slice(0, 6), text: squash(hideFileNames(node.innerText)).slice(0, 200) }))
    return {
      role, loaded: !!el.querySelector('ms-prompt-chunk'), chunks,
      thoughtLen: thought ? squash((thought.querySelector('.thought-content') || thought).innerText).length : null,
      answerLen, textLen: squash(el.innerText).length,
      inProgress: !!el.querySelector('.in-progress, .thinking-shimmer, ms-chat-loading-indicator'),
      pill: pill ? short(pill.innerText, 20) : null,
      thoughtExpanded: thought ? !!thought.querySelector('.thought-panel.mat-expanded') : null,
      errors,
      inView: rect.bottom > 0 && rect.top < innerHeight
    }
  }
  const turnMap = turnNodes.slice(-60).map((el, i) => {
    const info = turnInfo(el)
    return [turnNodes.length - Math.min(60, turnNodes.length) + i, info.role, info.loaded ? 1 : 0, info.thoughtLen, info.answerLen,
      info.inProgress ? 1 : 0, info.pill, info.inView ? 1 : 0]
  })
  const turnSlice = turnNodes.slice(-8)
  const turns = turnSlice.map((el, i) => {
    const inner = el.querySelector('[data-turn-role], .chat-turn-container, [class*="turn"]')
    const thoughts = [...el.querySelectorAll('*')]
      .filter(node => /thought|thinking|reasoning/i.test(node.localName + ' ' + String(node.className || '')))
      .filter(node => !node.parentElement || !/thought|thinking|reasoning/i.test(node.parentElement.localName + ' ' + String(node.parentElement.className || '')))
      .slice(0, 3)
      .map(node => ({ ...describe(node), textLen: squash(node.innerText).length,
        expanded: node.getAttribute('aria-expanded') || (node.classList.contains('mat-expanded') ? 'mat-expanded' : null) }))
    const reply = turnInfo(el)
    const answerShape = reply.loaded && /model/i.test(reply.role) ? (() => {
      const answer = 'ms-prompt-chunk > ms-text-chunk'
      const shape = item => ({
        tag: item.localName,
        insideAnswer: !!item.closest(answer) && !item.closest('ms-thought-chunk'),
        inThought: !!item.closest('ms-thought-chunk'),
        parents: chain(item, 4).map(({ tag, cls }) => ({ tag, cls }))
      })
      return {
        textChunks: [...el.querySelectorAll(answer)].filter(item => !item.closest('ms-thought-chunk')).length,
        sources: [...el.querySelectorAll('ms-grounding-sources, ms-search-entry-point')].slice(0, 6).map(shape),
        codeBlocks: [...el.querySelectorAll('ms-code-block, pre')].slice(0, 8).map(item => ({
          ...shape(item), hasPre: item.matches('pre') || !!item.querySelector('pre'), hasCode: !!item.querySelector('code'),
          footerTags: [...item.children].slice(-4).map(child => child.localName)
        })),
        formulas: el.querySelectorAll('ms-katex').length
      }
    })() : undefined
    return {
      index: turnNodes.length - turnSlice.length + i,
      ...describe(el),
      reply,
      answerShape,
      inner: inner ? describe(inner) : null,
      textLen: squash(el.innerText).length,
      height: Math.round(el.getBoundingClientRect().height),
      customTags: histogram([...el.querySelectorAll('*')].map(node => node.localName).filter(tag => tag.includes('-'))).slice(0, 16),
      thoughts,
      busy: el.querySelectorAll('[aria-busy="true"], mat-progress-spinner, mat-spinner, mat-progress-bar, [role="progressbar"]').length,
      controls: controlsIn(el, 14)
    }
  })

  const scrollers = all
    .filter(el => el.scrollHeight > el.clientHeight + 40 && el.clientHeight > 120 && /(auto|scroll)/.test(getComputedStyle(el).overflowY) && visible(el))
    .sort((a, b) => b.scrollHeight - a.scrollHeight)
    .slice(0, 3)
    .map(el => {
      const kids = [...el.children]
      const summary = kid => ({ tag: kid.localName, cls: tokens(kid).slice(0, 6), textLen: squash(kid.innerText).length,
        customInside: histogram([...kid.querySelectorAll('*')].map(node => node.localName).filter(tag => tag.includes('-'))).slice(0, 5) })
      return { ...describe(el), scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, scrollTop: Math.round(el.scrollTop),
        turnsInside: el.querySelectorAll(TURN_GUESS).length, childCount: kids.length,
        firstChildren: kids.slice(0, 3).map(summary), lastChildren: kids.slice(-5).map(summary), chain: chain(el, 6) }
    })

  /* 弹层：服务条款、Drive 授权、模型列表、菜单。 */
  const overlayRoots = [...document.querySelectorAll(OVERLAY)].filter(visible)
    .filter((el, i, list) => !list.some((other, j) => j !== i && other.contains(el) && other !== el))
    .slice(0, 6)
  const overlays = overlayRoots.map(el => ({ ...describe(el), host: hostTag(el),
      headings: [...el.querySelectorAll('h1, h2, h3, [role="heading"], .mat-mdc-dialog-title, [mat-dialog-title]')].slice(0, 4).map(node => short(node.innerText, 80)),
      controls: controlsIn(el, 40, 160) }))

  /* 模型选择、运行设置、工具开关：按自定义元素名或类名找顶层面板。 */
  const PANEL = /model-selector|model-picker|run-settings|prompt-settings|settings-panel|right-side-panel|tools|grounding|thinking/i
  const panelCandidates = all.filter(el => el.localName.includes('-') && PANEL.test(el.localName + ' ' + String(el.className || '')) && visible(el))
  const panels = panelCandidates.filter(el => !panelCandidates.some(other => other !== el && other.contains(el))).slice(0, 5)
    .map(el => ({ ...describe(el), controls: controlsIn(el, 45, 160) }))

  const routeSegments = location.pathname.split('/').filter(Boolean)
    .map(segment => segment.length >= 12 && /^[A-Za-z0-9_-]+$/.test(segment) && /\d/.test(segment) ? { __id: segment } : segment.slice(0, 48))
  const promptLinks = [...document.querySelectorAll('a[href]')].flatMap(el => {
    try {
      const url = new URL(el.getAttribute('href'), location.href)
      return url.hostname === 'aistudio.google.com' && /^\/prompts\/(?!new_chat)/.test(url.pathname) ? [{ el, url }] : []
    } catch { return [] }
  })
  const fileInputs = [...document.querySelectorAll('input[type="file"]')].slice(0, 6).map(el => {
    const rawAccept = el.getAttribute('accept') || ''
    const tokens = rawAccept.split(',').map(value => value.trim()).filter(Boolean)
    const accept = tokens.filter(value => /^(?:\.[a-z0-9][a-z0-9_.+-]{0,31}|[a-z0-9][a-z0-9.+_-]{0,63}\/(?:\*|[a-z0-9][a-z0-9.+_-]{0,95}))$/i.test(value)).slice(0, 300)
    return { host: hostTag(el), accept, acceptLength: rawAccept.length, omittedAcceptTokens: tokens.length - accept.length,
      multiple: el.multiple, chain: chain(el, 5) }
  })
  const promptBox = composer?.closest('ms-prompt-box') || document.querySelector('ms-prompt-box')
  const visiblePanel = el => visible(el) || [...el.querySelectorAll(CONTROL)].some(visible)
  const settingsPanel = [...document.querySelectorAll('ms-right-side-panel ms-run-settings')].find(visiblePanel) || null
  const modelCard = document.querySelector('ms-model-selector button.model-selector-card')
  const thinking = settingsPanel?.querySelector('mat-select[aria-label="Thinking Level"], mat-select[aria-label*="Thinking" i]')
  // The collapsed model card already mounts ms-sliding-right-panel hosts. Keep a
  // dedicated capture for the content of a visible model panel.
  const modelPanels = [...document.querySelectorAll('ms-model-selector ms-sliding-right-panel, ms-sliding-right-panel[title*="model" i]')]
    .filter(el => el.childElementCount > 0 && visiblePanel(el)).slice(0, 3)
  const settingsButtons = [...document.querySelectorAll('button, [role="button"]')].filter(el => {
    if (!visible(el) || el.closest(TURN_ANY + ', ' + EDITOR)) return false
    const attributes = ['aria-label', 'title', 'mattooltip', 'data-test-id', 'data-testid'].map(name => el.getAttribute(name) || '')
    return /run.settings|prompt.settings|运行设置|執行設定/i.test(attributes.join(' ')) ||
      /^(?:tune|settings|instant_mix)$/.test(squash(el.innerText))
  }).slice(0, 12)
  const temporaryLabels = new Set(['Temporary chat', '临时对话', '臨時對話'])
  const temporaryMarkers = []
  for (const el of all) {
    const marker = [...el.childNodes].find(node => node.nodeType === Node.TEXT_NODE && temporaryLabels.has(squash(node.nodeValue)))
    if (!marker || !visible(el) || el.closest(TURN_ANY + ', ' + EDITOR + ', ' + OVERLAY)) continue
    temporaryMarkers.push({ label: squash(marker.nodeValue), tag: el.localName, cls: tokens(el), parents: chain(el, 4) })
    if (temporaryMarkers.length >= 4) break
  }
  const library = /^\/library\/?$/.test(location.pathname)
    ? document.querySelector('main, [role="main"]') || promptLinks[0]?.el.parentElement?.parentElement : null
  const bodyStyle = document.body ? getComputedStyle(document.body) : null

  return {
    kind: pageKind,
    startup,
    route: { host: location.hostname, segments: routeSegments, params: [...new URL(location.href).searchParams.keys()].slice(0, 10) },
    title: document.title === 'Google AI Studio' ? document.title : { chars: document.title.length, studioSuffix: document.title.endsWith(' | Google AI Studio') },
    // 只有在不是对话页时才带正文开头，用来认地区限制/错误页；登录页不带（账号选择器里有邮箱）。
    bodyHead: pageKind === 'unknown' || pageKind === 'region-unavailable' ? bodyText.slice(0, 160) : '',
    viewport: { width: innerWidth, height: innerHeight },
    identity: { webdriver: navigator.webdriver === true, uaFamily: /Firefox\//.test(navigator.userAgent) ? 'firefox' : /Electron\//.test(navigator.userAgent) ? 'electron' : /Chrome\//.test(navigator.userAgent) ? 'chrome' : 'other',
      brands: navigator.userAgentData ? navigator.userAgentData.brands.map(brand => brand.brand + '/' + brand.version) : null },
    customElements: histogram(all.map(el => el.localName).filter(tag => tag.includes('-'))).slice(0, 60),
    dataAttrs: histogram(all.flatMap(el => el.getAttributeNames().filter(name => name.startsWith('data-')))).slice(0, 30),
    testIds: histogram(all.flatMap(el => ['data-test-id', 'data-testid'].map(name => el.getAttribute(name)).filter(Boolean).map(value => TOKEN.test(value) ? value : '(long)'))).slice(0, 30),
    editors: editors.slice(0, 6).map(el => ({ ...describe(el), host: hostTag(el), valueLen: squash(el.value != null ? el.value : el.innerText).length,
      focused: document.activeElement === el, rows: el.getAttribute('rows') })),
    composer: composer ? { tag: composer.localName, host: hostTag(composer), chain: chain(composer, 10) } : null,
    composerValueLen: composer ? squash(composer.value != null ? composer.value : composer.innerText).length : null,
    toolbar: toolbar ? { ...describe(toolbar), controls: toolbarControls } : null,
    primary,
    turnGuess: { selector: TURN_GUESS, count: turnNodes.length },
    turnMapColumns: ['index', 'role', 'loaded', 'thoughtLen', 'answerLen', 'inProgress', 'pill', 'inView'],
    turnMap,
    turns,
    // 页面自己的提示（第一轮两次 GenerateContent 403 时出现过 ms-toast）。界面文字，最多 200 字。
    notices: [...document.querySelectorAll('ms-toast, mat-snack-bar-container, .mat-mdc-snack-bar-container, [role="alert"]')]
      .filter(el => visible(el) && !el.closest('.cdk-visually-hidden') && squash(el.innerText))
      .slice(0, 4).map(el => ({ tag: el.localName, host: hostTag(el.parentElement), cls: tokens(el).slice(0, 6), text: squash(el.innerText).slice(0, 200) })),
    model: {
      selector: modelCard ? short(modelCard.innerText, 200) : null,
      name: short(modelCard?.querySelector('.title')?.innerText, 80),
      id: short(modelCard?.querySelector('[data-test-id="model-name"]')?.innerText, 80),
      thinkingLevel: visible(thinking) ? short(thinking.innerText, 40) : null
    },
    modelPanels: modelPanels.map(el => ({ ...describe(el), parents: chain(el, 4), controls: controlsIn(el, 50, 100) })),
    settings: { open: !!settingsPanel, buttons: settingsButtons.map(el => ({ ...describe(el), parents: chain(el, 4) })) },
    temporaryMarkers,
    scrollers,
    overlays,
    panels,
    busy: {
      ariaBusy: document.querySelectorAll('[aria-busy="true"]').length,
      progress: [...document.querySelectorAll('mat-progress-spinner, mat-spinner, mat-progress-bar, [role="progressbar"]')].filter(visible).length
    },
    files: { inputs: fileInputs },
    theme: { html: tokens(document.documentElement), body: document.body ? tokens(document.body) : [],
      bg: bodyStyle ? bodyStyle.backgroundColor : '', colorScheme: bodyStyle ? bodyStyle.colorScheme : '',
      prefersDark: matchMedia('(prefers-color-scheme: dark)').matches },
    promptLinks: { count: promptLinks.length, samples: promptLinks.slice(0, 5).map(({ el, url }) => ({
      route: url.pathname.split('/').filter(Boolean).map(segment => segment.length >= 12 && /\d/.test(segment) ? { __id: segment } : segment.slice(0, 48)),
      cls: tokens(el), visible: visible(el),
      chain: chain(el, 4) })) },
    events,
    mutations: state.mutations,
    dropped: state.dropped,
    markup: {
      lastTurn: sanitizeMarkup(turnNodes[turnNodes.length - 1] || null, 40000),
      prevTurn: sanitizeMarkup(turnNodes[turnNodes.length - 2] || null, 40000),
      // 猜测落空时，取最大滚动容器的最后一个子元素作为"可能的轮次"。
      lastScrollChild: turnNodes.length ? '' : sanitizeMarkup((() => {
        const top = all.filter(el => el.scrollHeight > el.clientHeight + 40 && el.clientHeight > 120 && visible(el)).sort((a, b) => b.scrollHeight - a.scrollHeight)[0]
        return top ? top.lastElementChild : null
      })(), 30000),
      toolbar: sanitizeMarkup(toolbar, 20000),
      fileComposer: sanitizeMarkup(promptBox, 16000, true),
      overlays: overlayRoots.slice(0, 3).map(root => sanitizeMarkup(root, 7000, true)).join('\n'),
      modelPanels: modelPanels.map(root => sanitizeMarkup(root, 14000, true)).join('\n'),
      runSettings: sanitizeMarkup(settingsPanel, 18000, true),
      settingsButtons: settingsButtons.map(el => sanitizeMarkup(el, 1200, true)).join('\n'),
      library: sanitizeMarkup(library, 16000, true)
    }
  }
  } catch (error) {
    return { snapshotError: String((error && error.message) || error).slice(0, 200), events, dropped: state.dropped }
  }
}

/** 非 AI Studio 页面（Google 登录、授权）只判断是什么页，不装监听、不读正文。 */
function foreignPageKind() {
  return {
    host: location.hostname,
    kind: document.querySelector('input[type="password"], input[name="Passwd"]') ? 'google-password'
      : document.querySelector('input[type="email"], input[name="identifier"]') ? 'google-identifier'
        : /\/signin\/rejected/.test(location.pathname) ? 'google-rejected'
          : /consent|oauth|approval/i.test(location.pathname) ? 'google-consent' : 'other',
    // 第一轮被拒那次：请求头是 Firefox，页面自身的 UA 还是 Chrome。这里记页面看到的是什么。
    pageUa: /Firefox\//.test(navigator.userAgent) ? 'firefox' : /Chrome\//.test(navigator.userAgent) ? 'chrome' : 'other',
    userAgentData: !!navigator.userAgentData,
    title: String(document.title || '').slice(0, 60)
  }
}

const RECORD_AND_SNAPSHOT = force => `(() => { const installed = (${installAiStudioRecorder.toString()})(); const snap = (${aiStudioSnapshot.toString()})(${force}); snap.recorderInstalled = installed; return snap })()`
const SOURCE_POLL = RECORD_AND_SNAPSHOT(false)
const SOURCE_FORCE = RECORD_AND_SNAPSHOT(true)
const SOURCE_FOREIGN = `(${foreignPageKind.toString()})()`
for (const source of [SOURCE_POLL, SOURCE_FORCE, SOURCE_FOREIGN]) new vm.Script(source)

/* ---------- 汇总，用于关窗时的 VERDICT ---------- */
const facts = {
  kinds: new Set(), hops: new Set(), routes: new Set(), primaryLabels: new Set(), overlayHeadings: new Set(),
  maxTurns: 0, turnGuessHit: false, snapshotErrors: new Map(), notices: new Set(), stopClicks: 0, unloadedSeen: false,
  splitReplies: 0, models: new Set(), pageUas: new Set(), genStatus: {}, pageUaData: new Set(),
  chromeObjectInjected: 0, mainWorldChrome: new Set(), sawThought: false, sawBusy: false, sawComposerText: false,
  generationRequests: 0, snapshots: 0, markups: 0, popups: 0, foreign: new Set(), editorTags: new Set(), sendActivity: []
}

const VOLATILE = new Set(['textLen', 'mutations', 'events', 'dropped', 'valueLen', 'composerValueLen', 'scrollTop', 'height',
  'scrollHeight', 'markup', 'recorderInstalled', 'focused', 'busy', 'turnMap', 'reply', 'thoughtLen', 'answerLen', 'inView'])
/** 直方图只比较名字：流式输出时节点数每一帧都在变，按计数比较会每 700ms 写一份完整快照。 */
const HISTOGRAMS = new Set(['customElements', 'customTags', 'customInside', 'dataAttrs', 'testIds'])
const stable = snap => JSON.stringify(snap, (key, value) => VOLATILE.has(key) ? undefined
  : HISTOGRAMS.has(key) && Array.isArray(value) ? value.map(entry => entry[0]).sort() : value)
const normalizeMarkup = html => html.replace(/«\d+»/g, '«»')

let win = null
let mainContents = null
let lastKind = ''
let lastTurns = 0
/** 标题实时显示身份模式和生成请求的成败，方便边跑边看。 */
function updateTitle() {
  if (!win || win.isDestroyed()) return
  const gen = Object.entries(facts.genStatus).map(([status, count]) => status + '×' + count).join(' ') || '无'
  win.setTitle(`AI Studio 探针 · 身份 ${IDENTITY}${CHROME_OBJECT ? ' + chrome 对象' : ''}${NET_CAPTURE ? ' · 抓包' : ''} · 生成 ${gen} · ${lastKind || '…'} · 快照 ${facts.snapshots} · 轮次 ${lastTurns}`)
}
let pending = null
let forceNext = false
let lastKey = ''
let lastProgress = ''
let lastProgressAt = 0
let lastForeign = ''
const lastMarkup = new Map()
const candidateMarkup = new Map()
const markupCounts = new Map()
const keyEvents = new Map()

function absorb(snap, reason) {
  for (const event of snap.events || []) {
    log('PAGE-EVENT', event)
    if (event.type === 'key' && event.key === 'Enter' && event.inEditor) keyEvents.set(event.seq, { ...event })
    if (event.type === 'activity' && facts.sendActivity.length < 100) facts.sendActivity.push(event)
    if (event.type === 'ua-data') facts.pageUaData.add(JSON.stringify({ ...event, seq: undefined, ms: undefined, type: undefined }))
    if (event.type === 'click' && typeof event.text === 'string' && /\bstop\b|停止/i.test(event.text)) facts.stopClicks += 1
    if ((event.type === 'key-after' || event.type === 'key-after-600ms') && keyEvents.has(event.of)) {
      Object.assign(keyEvents.get(event.of), event.type === 'key-after' ? { defaultPrevented: event.defaultPrevented } : { valueLenAfter600: event.valueLen })
    }
  }
  if (snap.snapshotError) {
    const count = (facts.snapshotErrors.get(snap.snapshotError) || 0) + 1
    facts.snapshotErrors.set(snap.snapshotError, count)
    if (count === 1 || count % 20 === 0) log('SNAPSHOT-ERROR', { message: snap.snapshotError, count })
    return
  }
  if (snap.idle) return
  facts.kinds.add(snap.kind)
  if (snap.kind !== 'aistudio' && snap.kind !== 'unknown') return void logSnapshot(snap, reason)
  facts.maxTurns = Math.max(facts.maxTurns, (snap.turnGuess && snap.turnGuess.count) || 0)
  if (snap.turnGuess && snap.turnGuess.count > 0) facts.turnGuessHit = true
  if ((snap.turns || []).some(turn => turn.thoughts.length > 0)) facts.sawThought = true
  if (snap.busy && (snap.busy.ariaBusy > 0 || snap.busy.progress > 0)) facts.sawBusy = true
  if (snap.composerValueLen > 0) facts.sawComposerText = true
  for (const notice of snap.notices || []) facts.notices.add(notice.text)
  if (typeof snap.model?.selector === 'string') facts.models.add(snap.model.selector +
    (typeof snap.model.thinkingLevel === 'string' ? ' | thinking=' + snap.model.thinkingLevel : ''))
  const map = snap.turnMap || []
  if (map.some(row => row[2] === 0)) facts.unloadedSeen = true
  // 一次回答拆成两轮：只有思考的 model 轮后面紧跟另一个 model 轮。
  facts.splitReplies = Math.max(facts.splitReplies, map.filter((row, i) => i > 0 && /model/i.test(row[1]) && /model/i.test(map[i - 1][1]) &&
    map[i - 1][3] !== null && map[i - 1][4] === 0).length)
  for (const editor of snap.editors || []) facts.editorTags.add(editor.tag + '@' + editor.host)
  for (const control of snap.primary || []) {
    const label = typeof control.text === 'string' && control.text ? control.text
      : control.attrs && typeof control.attrs['aria-label'] === 'string' ? control.attrs['aria-label'] : '(unlabelled)'
    facts.primaryLabels.add(label + (control.disabled ? ' [disabled]' : ''))
  }
  for (const overlay of snap.overlays || []) for (const heading of overlay.headings) if (typeof heading === 'string' && heading) facts.overlayHeadings.add(heading)
  logSnapshot(snap, reason)
}

function logSnapshot(snap, reason) {
  const { events, markup, ...rest } = snap
  const key = stable(rest)
  if (key !== lastKey) {
    lastKey = key
    facts.snapshots += 1
    log('SNAPSHOT', { n: facts.snapshots, ...rest })
    lastKind = snap.kind === 'unknown' && snap.startup?.appRoot && snap.startup.studioElements === 0
      ? snap.startup.document === 'complete' ? '网页未初始化' : '正在加载网页'
      : snap.kind
    lastTurns = (snap.turnGuess && snap.turnGuess.count) || 0
    updateTitle()
  }
  // 生成过程中的长度变化单独记，节流 1 秒，避免每个字一份完整快照。
  const progress = JSON.stringify({
    turnMap: snap.turnMap || [],
    notices: (snap.notices || []).map(notice => notice.text),
    composer: snap.composerValueLen, busy: snap.busy,
    primary: (snap.primary || []).map(control => [control.text, control.attrs && control.attrs['aria-label'], control.disabled])
  })
  if (progress !== lastProgress && Date.now() - lastProgressAt >= 1000) {
    lastProgress = progress
    lastProgressAt = Date.now()
    log('PROGRESS', JSON.parse(progress))
  }
  // 结构标记要在连续两次完整快照里不变才记：流式输出时每一帧都在长，记下来的是半成品。
  const manual = reason === 'F8' || reason === 'close'
  for (const [which, html] of Object.entries(markup || {})) {
    const count = markupCounts.get(which) || 0
    if (!html || count >= 24) continue
    const normalized = normalizeMarkup(html)
    const settled = normalized === candidateMarkup.get(which)
    candidateMarkup.set(which, normalized)
    if (normalized === lastMarkup.get(which)) continue
    if (!settled && !manual) { forceNext = true; continue }
    lastMarkup.set(which, normalized)
    markupCounts.set(which, count + 1)
    facts.markups += 1
    log('MARKUP', { which, settled, reason, chars: html.length, html })
  }
}

function capture(reason) {
  if (!mainContents || mainContents.isDestroyed()) return
  if (pending) return reason === 'F8' || reason === 'close' ? pending.then(() => capture(reason)) : pending
  pending = readSnapshot(mainContents, reason).finally(() => { pending = null })
  return pending
}

async function readSnapshot(contents, reason) {
  let origin = ''
  try { origin = new URL(contents.getURL()).origin } catch { return }
  let timeout
  try {
    const foreign = origin !== ORIGIN
    const code = foreign ? SOURCE_FOREIGN : forceNext || reason === 'F8' || reason === 'close' ? SOURCE_FORCE : SOURCE_POLL
    forceNext = false
    const snap = await Promise.race([contents.executeJavaScriptInIsolatedWorld(1001, [{ code }]),
      new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('snapshot-timeout')), 4000) })])
    if (!snap) return
    if (foreign) {
      const key = JSON.stringify(snap)
      facts.foreign.add(snap.host + ':' + snap.kind)
      facts.pageUas.add(snap.host + ':' + snap.kind + ':' + snap.pageUa + (snap.userAgentData ? '+uaData' : ''))
      if (key !== lastForeign) { lastForeign = key; log('FOREIGN-PAGE', { reason, ...snap }) }
      if (win && !win.isDestroyed()) win.setTitle(`AI Studio 探针 · ${snap.host} · ${snap.kind}`)
      return
    }
    if (snap.recorderInstalled) log('RECORDER-INSTALLED', { reason })
    if (reason === 'F8') {
      const detail = { settingsOpen: snap.settings?.open ?? null, modelPanels: snap.modelPanels?.length ?? 0, overlays: snap.overlays?.length ?? 0,
        settingsButtons: snap.settings?.buttons?.length ?? 0, snapshotError: !!snap.snapshotError }
      log('MANUAL-CAPTURE', detail)
      if (snap.kind === 'aistudio' && detail.settingsOpen !== null) {
        console.log(`F8 已采集 · 运行设置${detail.settingsOpen ? '已打开' : '已关闭'} · 模型侧板 ${detail.modelPanels} · 弹层 ${detail.overlays}`)
      }
    }
    absorb(snap, reason)
  } catch (error) {
    log('READ-FAILED', { reason, message: String(error && error.message).slice(0, 120) })
  } finally {
    clearTimeout(timeout)
  }
}

function hookContents(contents, label) {
  contents.setUserAgent(PAGE_CHROME_UA)
  contents.on('did-start-navigation', details => {
    if (!details.isMainFrame || details.isSameDocument) return
    hop('START-NAV', details.url, { view: label })
    if (IDENTITY === 'cdp') { void applyCdpIdentity(contents, details.url, label); return }
    // 与 embed.ts 的 followGoogleAuthIdentity 相同：到 Google 登录主机时页面自身的 UA 也换成 Firefox。
    const wanted = GOOGLE_AUTH_HOSTS.has(hostOf(details.url)) ? FIREFOX_UA : PAGE_CHROME_UA
    if (contents.getUserAgent() !== wanted) {
      contents.setUserAgent(wanted)
      log('PAGE-IDENTITY', { view: label, ua: wanted === FIREFOX_UA ? 'firefox' : 'chrome', host: hostOf(details.url) })
    }
  })
  contents.on('did-redirect-navigation', details => {
    if (!details.isMainFrame) return
    hop('REDIRECT', details.url, { view: label })
    if (!UA_ON_REDIRECT) return
    if (IDENTITY === 'cdp') { void applyCdpIdentity(contents, details.url, label); return }
    const wanted = GOOGLE_AUTH_HOSTS.has(hostOf(details.url)) ? FIREFOX_UA : PAGE_CHROME_UA
    if (contents.getUserAgent() !== wanted) {
      contents.setUserAgent(wanted)
      log('PAGE-IDENTITY', { view: label, on: 'redirect', ua: wanted === FIREFOX_UA ? 'firefox' : 'chrome', host: hostOf(details.url) })
    }
  })
  contents.on('did-navigate', (_e, url, status) => { hop('NAVIGATE', url, { view: label, status }); forceNext = true })
  contents.on('did-navigate-in-page', (_e, url, isMainFrame) => { if (isMainFrame) { hop('IN-PAGE', url, { view: label }); forceNext = true } })
  contents.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
    if (isMainFrame) log('LOAD-FAILED', { view: label, code, description, ...urlShape(url) })
  })
  contents.on('render-process-gone', (_e, details) => log('RENDERER-GONE', { view: label, reason: details.reason }))
  contents.on('unresponsive', () => log('UNRESPONSIVE', { view: label }))
  contents.on('console-message', details => {
    // 只记页面自己的错误级别输出的前 120 字符，用来认"地区不可用"之类的启动失败。
    if (details.level === 'error') log('CONSOLE-ERROR', { view: label, message: String(details.message).slice(0, 120) })
  })
}

app.whenReady().then(async () => {
  const ses = session.fromPartition(PARTITION)
  const proxy = loadProbeProxy()
  if (proxy.rules === 'direct') await ses.setProxy({ mode: 'direct' })
  else if (proxy.rules === 'system') await ses.setProxy({ mode: 'system' })
  else await ses.setProxy({ proxyRules: proxy.rules })
  ses.setUserAgent(CHROME_UA)
  ses.setPermissionCheckHandler((_contents, permission) => permission !== 'notifications')
  ses.setPermissionRequestHandler((_contents, permission, callback) => callback(permission !== 'notifications'))
  installIdentity(ses)
  if (CHROME_OBJECT) {
    ipcMain.on('aistudio-probe:chrome-object', (event, result) => {
      if (event.sender.session !== ses || event.senderFrame !== event.sender.mainFrame) return
      log('CHROME-OBJECT', { result })
      if (result && Array.isArray(result.now)) facts.chromeObjectInjected += 1
    })
    ses.registerPreloadScript({ type: 'frame', id: 'aistudio-chrome-object', filePath: path.join(__dirname, 'aistudio-chrome-object-preload.cjs') })
  }
  installNetwork(ses)
  await reportCookies(ses)

  log('START', {
    probe: 'aistudio-focus', electron: process.versions.electron, chrome: chromeVersion,
    view: 'WebContentsView', partition: PARTITION, partitionIsDefault: !process.env.PROBE_PARTITION,
    uaOnRedirect: UA_ON_REDIRECT ? 'redirect-too' : 'app-behaviour', identity: IDENTITY, chromeObject: CHROME_OBJECT, netCapture: NET_CAPTURE,
    proxy: proxy.rules === 'direct' || proxy.rules === 'system' ? proxy.rules : 'fixed', proxySource: proxy.source,
    popupMode: INLINE_GOOGLE_POPUPS ? 'inline-google' : 'external',
    start: urlShape(start.href), profile: path.basename(profile)
  })
  console.log('日志 ' + logFile)
  console.log('照 tools\\diag\\aistudio-focus-probe.md 的步骤操作；F8 立即采集一次，完成后直接关窗。')

  win = new BrowserWindow({ width: 1360, height: 960, title: 'AI Studio 探针', backgroundColor: '#141922' })
  const view = new WebContentsView({
    webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false,
      webSecurity: true, spellcheck: false, backgroundThrottling: false }
  })
  const contents = view.webContents
  mainContents = contents
  win.contentView.addChildView(view)
  const resize = () => {
    const { width, height } = win.getContentBounds()
    view.setBounds({ x: 0, y: 0, width: Math.max(1, width), height: Math.max(1, height) })
  }
  resize()
  win.on('resize', resize)
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: '诊断', submenu: [
      { label: '立即采集', accelerator: 'F8', click: () => { void capture('F8') } },
      { label: '重新加载页面', accelerator: 'Ctrl+R', click: () => { if (!contents.isDestroyed()) contents.reload() } }
    ] },
    { role: 'editMenu', label: '编辑' }
  ]))
  hookContents(contents, 'main')
  // cdp 身份和第三轮抓包都要在加载 AI Studio 之前就位：先给窗口一个空白页，调试接口才有目标可用。
  if (IDENTITY === 'cdp' || NET_CAPTURE) await contents.loadURL('about:blank').catch(() => {})
  if (NET_CAPTURE) await installNetCapture(contents, 'main')
  if (IDENTITY === 'cdp') await applyCdpIdentity(contents, start.href, 'main')
  updateTitle()

  contents.setWindowOpenHandler(details => {
    const category = classify(details.url)
    facts.popups += 1
    const inline = INLINE_GOOGLE_POPUPS && category !== 'EXTERNAL' && /^https:\/\//i.test(details.url)
    const external = !inline && /^https?:\/\//i.test(details.url)
    log('POPUP', { category, disposition: details.disposition, ...urlShape(details.url),
      action: inline ? 'inline' : external ? 'external' : 'deny' })
    if (inline) return { action: 'allow', overrideBrowserWindowOptions: { width: 620, height: 760,
      webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false } } }
    if (external) void shell.openExternal(details.url).catch(() => log('POPUP-OPEN-FAILED', { category }))
    return { action: 'deny' }
  })
  contents.on('did-create-window', child => {
    hookContents(child.webContents, 'popup')
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    child.on('closed', () => log('POPUP-CLOSED', {}))
  })
  contents.on('did-finish-load', () => {
    void capture('loaded')
    if (hostOf(contents.getURL()) !== 'aistudio.google.com') return
    // 只读：页面主世界里 window.chrome 有哪些成员。对照组应为空，注入组应为 loadTimes/csi/app。
    contents.executeJavaScript('Object.keys(window.chrome || {})')
      .then(keys => { log('MAIN-WORLD-CHROME', { keys }); facts.mainWorldChrome.add(JSON.stringify(keys)) })
      .catch(error => log('MAIN-WORLD-CHROME-FAILED', { message: String(error && error.message).slice(0, 120) }))
  })

  let closing = false
  win.on('close', event => {
    event.preventDefault()
    if (closing) return
    closing = true
    clearInterval(poll)
    const done = () => {
      writeVerdict()
      if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false })
      if (win && !win.isDestroyed()) win.destroy()
    }
    Promise.race([capture('close'), new Promise(resolve => setTimeout(resolve, 3000))]).then(done, done)
  })
  win.on('closed', () => {
    console.log('日志已保存 ' + logFile)
    app.quit()
  })

  const poll = setInterval(() => { void capture('poll') }, 700)
  contents.focus()
  await contents.loadURL(start.href).catch(error => log('LOAD-REJECTED', { message: String(error && error.message).slice(0, 160) }))
}).catch(error => {
  log('FATAL', { message: String(error && error.message).slice(0, 200) })
  console.log('日志 ' + logFile)
  app.quit()
})
app.on('window-all-closed', () => app.quit())

function writeVerdict() {
  const enters = [...keyEvents.values()].map(event => ({
    ctrl: event.ctrl, meta: event.meta, shift: event.shift, composing: event.composing, before: event.valueLen,
    defaultPrevented: event.defaultPrevented, after600: event.valueLenAfter600,
    looksSent: event.valueLen > 0 && event.valueLenAfter600 === 0
  }))
  const missing = []
  if (!facts.kinds.has('aistudio')) missing.push('从未进入 AI Studio 对话页：先看 NAVIGATE/REDIRECT/POPUP、FOREIGN-PAGE 和 LOAD-FAILED')
  if (!facts.sawComposerText) missing.push('从未在输入框有字时采到快照：发送按钮的状态没有证据')
  if (!facts.sawBusy && ![...facts.primaryLabels].some(label => /stop|停止/i.test(label))) missing.push('从未采到生成中状态：停止控件没有证据')
  if (enters.length === 0) missing.push('没有在输入框里按过 Enter：Enter/Ctrl+Enter 哪个发送没有证据')
  if (!enters.some(event => event.ctrl || event.meta)) missing.push('没有按过 Ctrl+Enter')
  if (!enters.some(event => !event.ctrl && !event.meta && !event.shift)) missing.push('没有按过单独的 Enter')
  if (facts.maxTurns === 0) missing.push('猜测的轮次选择器 ms-chat-turn 从未命中：用 SNAPSHOT.scrollers 和 MARKUP lastScrollChild 写描述符')
  if (!facts.sawThought) missing.push('没有采到思考块（需要思考模型，且展开/收起一次）')
  if (facts.stopClicks === 0) missing.push('没有在生成中点过停止')
  if (!facts.unloadedSeen) missing.push('没有采到屏幕外轮次被卸载（往上滚一次历史再滚回来）')
  if (facts.snapshotErrors.size > 0) missing.push('有快照失败，见 SNAPSHOT-ERROR')
  if (![...facts.routes].some(route => !/new_chat/.test(route) && /^\/prompts\//.test(route))) missing.push('没有看到新对话发送后跳到 /prompts/<id> 的路由')
  if (NET_CAPTURE && netcap.outcomes.length === 0) missing.push('抓包开着，但没有抓到任何 GenerateContent：先看 NETCAP / NETCAP-FAILED')
  // 每次生成配上发送前 5 秒内最近的一次 activity（页面时钟和 CDP wallTime 都是本机时钟）。
  const generateOutcomes = netcap.outcomes.map(outcome => {
    const act = [...facts.sendActivity].reverse().find(item => item.ms <= outcome.wallMs + 50 && outcome.wallMs - item.ms < 5000)
    return { ...outcome, activity: act ? { via: act.via, trusted: act.trusted, leadMs: outcome.wallMs - act.ms, hasFocus: act.hasFocus,
      visibility: act.visibility, msSinceLastSend: act.msSinceLastSend, ...act.sinceLastSend } : null }
  })
  log('VERDICT', {
    netCapture: NET_CAPTURE, waaCount: netcap.waaCount, generateOutcomes,
    identity: IDENTITY, chromeObject: CHROME_OBJECT, chromeObjectInjected: facts.chromeObjectInjected,
    mainWorldChrome: [...facts.mainWorldChrome].map(text => JSON.parse(text)), generateContentStatus: facts.genStatus, pageUaData: [...facts.pageUaData].map(text => JSON.parse(text)),
    pageKinds: [...facts.kinds], foreignPages: [...facts.foreign], hops: [...facts.hops], routes: [...facts.routes].slice(0, 20),
    turnGuessHit: facts.turnGuessHit, maxTurns: facts.maxTurns, sawThought: facts.sawThought, sawBusy: facts.sawBusy,
    sawComposerText: facts.sawComposerText, editorTags: [...facts.editorTags], primaryLabels: [...facts.primaryLabels].slice(0, 20),
    overlayHeadings: [...facts.overlayHeadings].slice(0, 20), enters, generationRequests: facts.generationRequests,
    popups: facts.popups, snapshots: facts.snapshots, markups: facts.markups,
    snapshotErrors: [...facts.snapshotErrors.entries()], notices: [...facts.notices].slice(0, 20), stopClicks: facts.stopClicks,
    unloadedSeen: facts.unloadedSeen, splitReplies: facts.splitReplies, models: [...facts.models].slice(0, 10), signInPageUa: [...facts.pageUas],
    netTop: [...netCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([key, count]) => key + ' x' + count),
    missingEvidence: missing
  })
  log('FINAL', { logFile })
}
