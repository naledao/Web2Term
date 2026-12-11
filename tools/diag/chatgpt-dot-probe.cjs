/** User-run, passive capture of the ChatGPT Dot web UI. See chatgpt-dot-probe.md. */
const { app, BrowserWindow, Menu, session } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const { createHmac, randomBytes } = require('node:crypto')
const { Script } = require('node:vm')

const ORIGIN = 'https://chatgpt.com'
const DOT_URL = ORIGIN + '/dots'
const CHAT_URL = ORIGIN + '/'
const WORLD = 1001
const MAX_LOG_BYTES = 8 * 1024 * 1024
const SAMPLE_MS = 900
const salt = randomBytes(32)
const alias = value => createHmac('sha256', salt).update(value).digest('hex').slice(0, 16)
const publicSegments = new Set(`api backend-api backend-anon v1 v2 f c g chat chats chatgpt dot dots conversation conversations thread threads message messages
  inbox home task tasks run runs activity activities event events stream streaming status history session sessions agent agents orbit messaging
  work codex artifact artifacts file files upload uploads send submit stop cancel response responses settings profile setup onboarding
  preview download content update updates list search bootstrap init detail items result results auth login logout`.split(/\s+/))

// Independent copy of the ordinary-chat selectors in CHATGPT_PAGE. The generic DOM
// inventory below still works if Dot shares none of these selectors.
const chatSelectors = {
  editor: ['div[contenteditable="true"][data-composer-markdown]', 'div[contenteditable="true"][role="textbox"]',
    'textarea#pending-home-input', '#prompt-textarea', 'div[contenteditable="true"]'],
  send: ['[data-composer-footer-responsive] button[aria-label="发送"]', 'button[aria-label="发送"]',
    '[data-composer-footer-responsive] button[aria-label="Send prompt"]', '[data-composer-footer-responsive] button[aria-label="Send"]',
    '[data-testid="send-button"]', 'button[aria-label="Send prompt"]', 'button[aria-label="Send message"]', 'button[aria-label="发送消息"]'],
  stop: ['[data-composer-footer-responsive] button[aria-label="停止"]', 'button[aria-label="停止"]',
    '[data-composer-footer-responsive] button[aria-label="Stop"]', '[data-composer-footer-responsive] button[aria-label="Stop streaming"]',
    '[data-testid="stop-button"]', 'button[aria-label="Stop generating"]', 'button[aria-label="Stop streaming"]', 'button[aria-label="停止生成"]'],
  message: ['[data-content-search-unit-key]', '[data-chatgpt-selection-message-id]', '[data-dil-response][data-dil-message-id]'],
  turn: ['[data-turn-key]', '[data-content-search-unit-key$=":user"]', '[data-content-search-unit-key$=":assistant"]',
    '[class~="group/user-message"][data-chatgpt-search-unit-key]'],
  reply: ['[data-markdown-text-style="assistant-message"]', '[data-dil-response]'],
  reasoning: ['[data-chatgpt-agent-turn-start]', '[data-chatgpt-agent-turn-start] ~ :not([data-content-search-unit-key]) [data-markdown-text-style="assistant-message"]'],
  sidebar: ['a[href^="/c/"]'],
  dot: ['[data-composer-input] div[contenteditable="true"][data-composer-markdown]', '.messages-scroll',
    '.messages-scroll article.message-row.self[data-message-id]:not(.pending)',
    '.messages-scroll article.message-row[data-dot-message="true"][data-message-id] .message-text [data-fitted-message-text]',
    '[data-activity-inline]', '[data-activity-inline][data-visible="true"]']
}

function route(raw) {
  try {
    const url = new URL(raw, ORIGIN)
    if (url.origin !== ORIGIN) {
      const auth = url.protocol === 'https:' && /^(?:auth\.)?openai\.com$/.test(url.hostname)
      return { surface: auth ? 'openai-auth' : 'external' }
    }
    const pathname = url.pathname
    const surface = /^\/dots?(?:\/|$)/.test(pathname) ? 'dot'
      : /^\/(?:g\/[^/]+\/)?c\/[^/]+\/?$/.test(pathname) ? 'chat-thread'
        : pathname === '/' ? 'chat-home' : 'other'
    const segments = pathname.split('/').slice(1, 19)
    const shape = segments.map(segment => !segment || publicSegments.has(segment) ? segment : ':ref')
    const refs = segments.flatMap(segment => segment && !publicSegments.has(segment) ? [alias(segment)] : [])
    return { surface, shape: '/' + shape.join('/'), refs, pathRef: alias(pathname),
      queryRef: url.search ? alias(url.search) : null, fragmentRef: url.hash ? alias(url.hash) : null }
  } catch { return { surface: 'unavailable' } }
}

// Page observations are returned through an isolated world. Only this serializer can
// turn an identifier or href into a log value.
function redact(value) {
  if (!value || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(redact)
  if (Object.hasOwn(value, 'probeRef')) return alias(value.probeRef)
  if (Object.hasOwn(value, 'probeRoute')) return route(value.probeRoute)
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, redact(entry)]))
}

function inspectPage(selectors, includeStructure) {
  if (location.origin !== 'https://chatgpt.com') return null
  const EDITORS = 'textarea, input[type="text"], input:not([type]), [contenteditable]:not([contenteditable="false"]), [role="textbox"]'
  const CONTROLS = 'button, [role="button"], [role="tab"], [role="menuitem"], input[type="submit"], a[href]'
  const ACTIVITY = '[aria-busy], [aria-live], [role="status"], [role="alert"], [role="progressbar"], progress, [data-streaming], [data-loading]'
  const DOT_ROOT = '.messaging-root, .messages-scroll, [data-composer-body], [data-thread-summary-panel-toggle]'
  const DOT_ACTIVITY = '[data-activity-inline], .typing-indicator, [data-thread-opening-pending], [data-streaming], [data-loading]'
  const DOT_ROW = '.messages-scroll article.message-row'
  const DOT_ATTACHMENT = '[data-dot-file-card], [data-attachment-id], a[download]'
  const OVERLAYS = '[role="menu"], [role="listbox"], [role="dialog"], [role="tooltip"], [data-radix-popper-content-wrapper]'
  const DISCOVERY = /agent|assistant|attachment|busy|composer|conversation|activity|dot|edit|event|file|loading|markdown|message|pending|role|state|stream|task|thread|transcript|turn|upload|user/i
  const LABEL = /^(?:Dots?|ChatGPT|Chats?|New (?:chat|thread|task|conversation)|Start a chat|Send(?: prompt| message)?|Stop(?: generating| streaming| task| response)?|Cancel(?: task)?|Try again|Retry|Running|Working|Thinking|Completed|Done|History|Activity|Tasks?|More(?: options)?|Show more|Show less|Details|Back|Close|Continue|Pause|Resume|Pending|Failed|Edit(?: message)?|Delete(?: message)?|Copy(?: message)?|Add (?:photos|files|attachments)|Add photos and files|Upload(?: files)?|Remove(?: attachment)?|Download|Preview|Attach files|新建(?:聊天|对话|任务)|开始聊天|发送(?:消息)?|停止(?:生成|任务|回复)?|取消(?:任务)?|重试|正在运行|进行中|正在处理|正在思考|已完成|历史(?:记录)?|活动|任务|更多(?:选项)?|显示更多|收起|详情|返回|关闭|继续|暂停|恢复|等待中|失败|编辑(?:消息)?|删除(?:消息)?|复制(?:消息)?|添加(?:文件|附件|照片|图片)|上传(?:文件|附件)|移除(?:附件)?|下载|预览)$/i
  const STATE = /^(?:true|false|mixed|on|off|open|closed|expanded|collapsed|active|inactive|loading|pending|queued|running|working|thinking|streaming|paused|idle|ready|done|success|failed|error|cancelled|canceled|complete|completed|stopped|finished|user|assistant|system|tool|dot|agent|user-message|assistant-message|text|submit|dialog|menu|listbox)$/i
  const MARKER = /^(?:[a-z][a-z0-9]{0,34})(?:[-_:][a-z][a-z0-9]{0,24}){0,7}$/i
  const attr = (node, name) => node.getAttribute(name)
  const ref = value => value ? { probeRef: String(value).slice(0, 512) } : null
  const href = node => {
    try { return { probeRoute: new URL(attr(node, 'href'), node.baseURI).href } }
    catch { return null }
  }
  const all = (root, selector) => root.querySelectorAll(selector)
  const visible = node => node.getClientRects().length > 0 && getComputedStyle(node).visibility === 'visible'
  const first = (list, max) => Array.from({ length: Math.min(list.length, max) }, (_, i) => list[i])
  const last = (list, max) => Array.from({ length: Math.min(list.length, max) }, (_, i) => list[Math.max(0, list.length - max) + i])
  const parentOf = node => node?.parentElement || node?.getRootNode().host || null

  function label(value) {
    if (!value) return null
    const simple = value.trim()
    return LABEL.test(simple) ? { fixed: simple } : { length: value.length }
  }

  function describe(node) {
    const attrs = {}
    for (const name of node.getAttributeNames()) {
      if (!name.startsWith('data-') || Object.keys(attrs).length >= 18 || !/^data-[\w-]{1,64}$/.test(name)) continue
      const value = attr(node, name)
      if (value === '' || STATE.test(value) || (['data-testid', 'data-slot', 'data-d-component'].includes(name) && MARKER.test(value))) {
        attrs[name] = value
      } else {
        attrs[name] = /id|key/.test(name) ? ref(value) : { length: value.length }
      }
    }
    const id = attr(node, 'id')
    const state = {}
    for (const name of ['aria-busy', 'aria-live', 'aria-expanded', 'aria-pressed', 'aria-selected', 'aria-checked', 'aria-current', 'aria-haspopup', 'aria-disabled']) {
      const value = attr(node, name)
      if (value && /^(?:true|false|mixed|off|polite|assertive|page|step|location|date|time|dialog|menu|listbox|tree|grid)$/.test(value)) state[name] = value
    }
    const role = attr(node, 'role')
    return { tag: node.localName, role: role && /^[a-z-]{1,24}$/.test(role) ? role : null,
      id: ['prompt-textarea', 'pending-home-input', 'thread', 'main', 'root', 'app'].includes(id) ? id : ref(id),
      classes: Array.from(node.classList).filter(value => /^[-a-z_][\w:/-]{0,63}$/i.test(value)).slice(0, 10),
      attrs, state, label: label(attr(node, 'aria-label') || attr(node, 'title') || attr(node, 'placeholder')),
      controls: ref(attr(node, 'aria-controls')), labelledBy: ref(attr(node, 'aria-labelledby')),
      visible: visible(node), disabled: node.matches(':disabled, [aria-disabled="true"]') }
  }

  function ancestors(node, limit) {
    const chain = []
    for (let parent = parentOf(node); parent && chain.length < limit; parent = parentOf(parent)) {
      chain.push({ ...describe(parent), overflowY: getComputedStyle(parent).overflowY,
        height: parent.clientHeight, scrollHeight: parent.scrollHeight })
    }
    return chain
  }

  function readEditor(node) {
    const metadata = ['type', 'name', 'id', 'autocomplete', 'aria-label'].map(name => attr(node, name)).join(' ')
    const canMeasure = !/password|secret|credential|authorization|token|one-time-code|(?:e-?mail|用户名|电子邮件|验证码|密码)/i.test(metadata) &&
      (node.matches('textarea') || node.isContentEditable)
    const draftLength = canMeasure ? (node.matches('textarea') ? node.value.length : node.textContent.trim().length) : null
    return { ...describe(node), draftLength, focused: node === document.activeElement || node.contains(document.activeElement),
      contentEditable: node.isContentEditable, multiline: attr(node, 'aria-multiline') === 'true' }
  }

  function readControl(node) {
    const action = node.nodeName === 'INPUT' ? null : label(node.textContent)
    const svg = node.querySelector('svg')
    const glyph = svg && first(all(svg, 'path[d], rect, circle, use'), 8).map(part => {
      const geometry = ['d', 'x', 'y', 'width', 'height', 'cx', 'cy', 'r', 'href'].map(name => attr(part, name)).join('|')
      return [part.localName, ref(geometry)]
    })
    return { ...describe(node), caption: action, svg: !!svg, glyph,
      href: node.matches('a[href]') ? href(node) : null }
  }

  function readFileInput(input) {
    const extensions = (attr(input, 'accept') || '').split(',').map(value => value.trim().toLowerCase())
      .filter(value => /^(?:\.[a-z0-9]{1,12}|(?:image|audio|video|text|application)\/[\w.+*-]{1,64})$/.test(value)).slice(0, 20)
    return { ...describe(input), multiple: input.multiple === true, accept: extensions,
      files: first(input.files || [], 8).map(file => ({ bytes: file.size,
        type: /^(?:image|audio|video|text|application)\/[\w.+-]{1,64}$/.test(file.type) ? file.type : null })) }
  }

  function terminalSample(text, user) {
    if (!text) return null
    const body = text.innerText.trim()
    const commandMarker = 'W2T_DOT_DIAG_COMMAND'
    const completionMarker = 'W2T_DOT_DIAG_OK'
    if (!body.includes(commandMarker) && !body.includes(completionMarker)) return null
    if (user) return body.startsWith('模拟终端回传') ? 'fixture-result' : 'fixture-request'
    const unwrapped = body.replace(/^\s*```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```\s*$/i, '$1').trim()
    try {
      const parsed = JSON.parse(unwrapped)
      if (parsed && Object.keys(parsed).length === 3 &&
        parsed.command === "Write-Output 'W2T_DOT_DIAG_COMMAND'" &&
        parsed.description === 'Dot 终端协议采样' && parsed.timeout_seconds === 30) return 'command-object'
    } catch { /* A text bubble can contain a sample without being the request itself. */ }
    if (body.replace(/\r\n/g, '\n') === '【任务完成】\n' + completionMarker) return 'completion'
    return 'marker-in-other-content'
  }

  function dotLifecycle() {
    if (!/^\/dots(?:\/|$)/.test(location.pathname)) return null
    const footer = document.querySelector('[data-composer-footer-responsive]')
    const transcript = document.querySelector('.messages-scroll')
    const rows = all(document, DOT_ROW)
    const activity = [...new Set([
      ...all(document, DOT_ACTIVITY),
      ...first(all(document, ACTIVITY), 96).filter(node => node.closest(DOT_ROOT))
    ])]
    const contentRows = last(rows, 5).map(row => {
      const text = row.querySelector('.message-text')
      const user = row.classList.contains('self')
      return { row: describe(row), user, pending: row.classList.contains('pending'),
        textLength: text?.textContent.length ?? null, replyRoots: text ? all(text, '[data-markdown-text-style="assistant-message"]').length : 0,
        codeBlocks: text ? all(text, 'pre').length : 0, terminalSample: terminalSample(text, user),
        actions: first(all(row, CONTROLS), 10).map(readControl) }
    })
    return { page: { probeRoute: location.href },
      transcript: transcript ? { ...describe(transcript), scrollHeight: transcript.scrollHeight, viewportHeight: transcript.clientHeight } : null,
      controls: footer ? first(all(footer, CONTROLS), 12).map(readControl) : [],
      activity: activity.slice(0, 18).map(node => ({ ...describe(node), caption: label(node.textContent) })),
      rowCount: rows.length, rows: contentRows }
  }

  function dotAttachments() {
    const shape = node => ({
      root: describe(node), textLength: node.textContent.trim().length,
      children: first(all(node, '*'), 32).filter(child => !child.closest('svg')).map(child => ({
        ...describe(child), hasTitle: child.hasAttribute('title'), textLength: child.textContent.trim().length
      }))
    })
    const draft = document.querySelector('[data-composer-attachments-row]')
    return {
      draft: draft ? { wrapper: describe(draft), ancestors: ancestors(draft, 9), cards: first(draft.children, 4).map(shape) } : null,
      recentUserRows: last(all(document, DOT_ROW + '.self'), 3).map(row => ({
        row: describe(row), cards: first(all(row, DOT_ATTACHMENT), 6).map(shape),
        content: first(row.children, 8).map(shape)
      }))
    }
  }

  function dotReplyStructure() {
    return last(all(document, DOT_ROW + '[data-dot-message="true"]:not(.self)'), 4).map(row => {
      const text = row.querySelector('.message-text')
      return {
        row: describe(row), terminalSample: terminalSample(text, false),
        content: text ? [text, ...first(all(text, '*'), 60)].filter(node => !node.closest('svg')).map(node => {
          const style = getComputedStyle(node)
          return { ...describe(node), textLength: node.textContent.length, display: style.display, whiteSpace: style.whiteSpace }
        }) : []
      }
    })
  }

  const state = globalThis.chatgptDotProbe ??= { events: [], timeline: [], dropped: 0, timelineDropped: 0, lastTimeline: '' }
  if (!state.listening) {
    state.listening = true
    let timelineTimer = null
    const sampleTransition = () => {
      if (timelineTimer !== null || !/^\/dots(?:\/|$)/.test(location.pathname)) return
      timelineTimer = setTimeout(() => {
        timelineTimer = null
        const lifecycle = dotLifecycle()
        if (!lifecycle) return
        const signature = JSON.stringify(lifecycle)
        if (signature === state.lastTimeline) return
        state.lastTimeline = signature
        if (state.timeline.length >= 16) { state.timeline.shift(); state.timelineDropped++ }
        state.timeline.push({ observedAt: Date.now(), ...lifecycle })
      }, 180)
    }
    new MutationObserver(records => {
      const relevant = records.some(record => {
        const node = record.target instanceof Element ? record.target : record.target.parentElement
        return node?.closest(DOT_ROOT) || Array.from(record.addedNodes).some(added => added instanceof Element &&
          (added.matches(DOT_ROOT) || added.querySelector(DOT_ROOT)))
      })
      if (relevant) sampleTransition()
    }).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['aria-label', 'title', 'aria-busy', 'aria-live', 'aria-disabled', 'disabled', 'hidden', 'class', 'data-visible',
        'data-state', 'data-message-id', 'data-dot-message', 'data-message-render-skipped', 'data-message-send-animating',
        'data-streaming', 'data-loading', 'data-activity-inline', 'data-thread-opening-pending'] })
    function record(event) {
      if (!event.isTrusted || (event.type === 'keydown' && (event.key !== 'Enter' || event.repeat))) return
      const node = event.composedPath().find(item => item instanceof Element)
      if (!node) return
      if (event.type === 'change' && !node.matches('input[type="file"]')) return
      const target = node.closest(CONTROLS + ', form, ' + EDITORS) || node
      const editor = node.closest(EDITORS) || (document.activeElement?.matches(EDITORS) ? document.activeElement : null)
      const form = target.closest('form')
      const detail = { at: Date.now(), route: { probeRoute: location.href }, type: event.type,
        target: target.matches(CONTROLS) ? readControl(target) : describe(target), ancestors: ancestors(target, 3),
        editor: editor ? readEditor(editor) : null, form: form ? describe(form) : null,
        submitter: event.submitter ? readControl(event.submitter) : null, preventedAtCapture: event.defaultPrevented }
      if (event.type === 'keydown') {
        detail.enter = { composing: event.isComposing, shift: event.shiftKey, ctrl: event.ctrlKey, meta: event.metaKey, alt: event.altKey }
      }
      if (event.type === 'change') detail.fileInput = readFileInput(node)
      if (state.events.length >= 24) { state.events.shift(); state.dropped++ }
      state.events.push(detail)
      // A microtask may run between event listeners. The timer observes after dispatch.
      setTimeout(() => { detail.preventedAfterDispatch = event.defaultPrevented }, 0)
      sampleTransition()
    }
    for (const type of ['click', 'submit', 'keydown', 'change']) window.addEventListener(type, record, { capture: true, passive: true })
  }

  function readScope(editor) {
    const scopes = []
    for (let node = parentOf(editor); node && node !== document.body && scopes.length < 7; node = parentOf(node)) {
      const controls = all(node, CONTROLS)
      if (controls.length > 36) break
      scopes.push({ node, controls })
    }
    const scope = scopes.find(({ node }) => node.matches('form, [data-chatgpt-composer], [data-composer-placement]')) ||
      last(scopes.filter(({ controls }) => controls.length > 0), 1)[0]
    return { editor: readEditor(editor), ancestors: ancestors(editor, 7),
      toolbar: scope ? { root: describe(scope.node), controls: first(scope.controls, 22).map(readControl), total: scope.controls.length } : null }
  }

  const main = document.querySelector('main, [role="main"]') || document.body || document.documentElement
  const editors = all(document, EDITORS)
  const visibleEditors = first(editors, 36).filter(visible)
  const focused = document.activeElement?.closest(EDITORS)
  const candidates = [...new Set([focused, ...visibleEditors.filter(node => main.contains(node)), ...visibleEditors].filter(Boolean))].slice(0, 4)
  const messages = all(document, [...selectors.message, ...selectors.turn, ...selectors.reply, '[data-message-id]', '[data-message-author-role]'].join(', '))
  const recent = last(messages, 16).filter(visible).slice(-6)
  const candidateBlocks = all(main, 'article, [role="listitem"], [role="log"], [role="feed"], pre, [data-role], [data-message-role], [data-turn-id], [data-task-id], [class*="markdown" i], [class*="message" i]')
  const recentBlocks = last(candidateBlocks, 22).filter(visible).slice(-9)
  const activity = all(document, ACTIVITY)
  const selectorHits = Object.fromEntries(Object.entries(selectors).map(([group, entries]) => [group,
    entries.map(selector => {
      const matches = all(document, selector)
      return { selector, total: matches.length, visibleInFirst40: first(matches, 40).filter(visible).length }
    })]))

  const snapshot = { readyState: document.readyState, route: { probeRoute: location.href }, selectorHits,
    editorCount: editors.length, editorScopes: candidates.map(readScope),
    regions: first(all(document, 'main, nav, aside, [role="main"], [role="navigation"], [role="dialog"], [role="log"], [role="feed"], [role="tabpanel"]'), 12).map(describe),
    messages: { total: messages.length, recent: recent.map(node => ({ ...describe(node), textLength: node.textContent.length,
      codeBlocks: all(node, 'pre').length })) },
    candidateBlocks: { total: candidateBlocks.length, recent: recentBlocks.map(node => ({ ...describe(node), textLength: node.textContent.length })) },
    activity: { total: activity.length, signals: first(activity, 48).filter(visible).slice(0, 14).map(node => ({ ...describe(node), caption: label(node.textContent) })) } }

  if (includeStructure) {
    const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_ELEMENT)
    const histogram = new Map(), frames = [], shadowHosts = []
    let scanned = 0, node
    while (scanned < 5000 && (node = walker.nextNode())) {
      scanned++
      if (node.matches('iframe, frame') && frames.length < 12) frames.push({ ...describe(node), src: node.src ? { probeRoute: node.src } : null })
      if (node.shadowRoot && shadowHosts.length < 12) shadowHosts.push(describe(node))
      for (const name of node.getAttributeNames()) {
        if (!/^data-[\w-]{1,64}$/.test(name) || !DISCOVERY.test(name)) continue
        const entry = histogram.get(name)
        if (entry) entry.total++
        else if (histogram.size < 100) histogram.set(name, { total: 1, node })
      }
    }
    const area = [{ node: main, parent: null, depth: 0 }]
    const outline = []
    for (let index = 0; index < area.length; index++) {
      const { node, parent, depth } = area[index]
      if (depth < 11) {
        for (const child of first(node.children, Math.min(12, 110 - area.length))) {
          if (child.matches('script, style, link, svg, noscript')) continue
          area.push({ node: child, parent: index, depth: depth + 1 })
        }
      }
      outline.push({ ...describe(node), parent, children: node.childElementCount })
    }
    const links = all(document, 'a[href]')
    const sameOrigin = first(links, 220).filter(node => node.origin === location.origin)
    const dotLinks = sameOrigin.filter(node => /^\/dots?(?:\/|$)/.test(node.pathname))
    const lastTurn = recent.at(-1) || recentBlocks.at(-1)
    snapshot.structure = { scanned, scanCapped: scanned === 5000, frames, shadowHosts, outline, dot: dotLifecycle(),
      dotAttachments: /^\/dots(?:\/|$)/.test(location.pathname) ? dotAttachments() : null,
      dotReplyStructure: /^\/dots(?:\/|$)/.test(location.pathname) ? dotReplyStructure() : null,
      fileInputs: first(all(document, 'input[type="file"]'), 8).map(readFileInput),
      overlays: first(all(document, OVERLAYS), 30).filter(visible).slice(0, 8).map(node => ({
        root: describe(node), controls: first(all(node, CONTROLS), 20).map(readControl) })),
      attributes: Array.from(histogram, ([name, { total, node }]) => ({ name, total, example: describe(node) })),
      links: { total: links.length, dot: dotLinks.slice(0, 12).map(readControl),
        inMain: sameOrigin.filter(node => main.contains(node)).slice(0, 16).map(readControl) },
      mainControls: first(all(main, CONTROLS), 100).filter(visible).slice(0, 24).map(readControl),
      recentTurnAncestors: lastTurn ? ancestors(lastTurn, 10) : [] }
  }
  const droppedEvents = state.dropped, timelineDropped = state.timelineDropped
  state.dropped = 0
  state.timelineDropped = 0
  return { snapshot, events: state.events.splice(0), droppedEvents, timeline: state.timeline.splice(0), timelineDropped }
}

const source = detailed => '(' + inspectPage.toString() + ')(' + JSON.stringify(chatSelectors) + ', ' + detailed + ')'
const pageScripts = { sample: source(false), detailed: source(true) }
for (const code of Object.values(pageScripts)) new Script(code)

function inspectAvatar(capture) {
  if (location.origin !== 'https://chatgpt.com' || !/^\/dots(?:\/|$)/.test(location.pathname)) return { reason: 'not-dot' }
  if (!globalThis.__dotAvatarPointer) {
    const pointer = { point: null }
    globalThis.__dotAvatarPointer = pointer
    window.addEventListener('pointermove', event => {
      if (event.isTrusted) pointer.point = { x: event.clientX, y: event.clientY }
    }, { passive: true, capture: true })
    document.documentElement.addEventListener('pointerleave', () => { pointer.point = null }, { passive: true })
  }
  if (!capture) return null
  const point = globalThis.__dotAvatarPointer.point
  if (!point) return { reason: 'move-pointer' }
  const { x, y } = point
  if (x < 0 || x >= innerWidth || y < 0 || y > Math.min(innerHeight * 0.4, 220)) return { reason: 'outside-header' }

  function asset(value) {
    if (!value || value === 'none') return null
    if (value.startsWith('#')) return { kind: 'svg-fragment' }
    try {
      const url = new URL(value, location.href)
      const kind = url.protocol.slice(0, -1)
      const staticHost = url.hostname === 'cdn.oaistatic.com' || url.hostname === 'chatgpt.com'
      const staticPath = /^\/(?:_next\/static|static|assets|cdn\/assets|images)\/[\w./-]+$/.test(url.pathname)
      if (kind === 'https' && staticHost && staticPath && !url.username && !url.password) {
        return { kind, publicUrl: url.origin + url.pathname }
      }
      return { kind: ['blob', 'data', 'http', 'https'].includes(kind) ? kind : 'other' }
    } catch { return null }
  }

  const tagFamily = 'img, svg, canvas, video, lottie-player, dotlottie-player, rive-player'
  const layers = document.elementsFromPoint(x, y).slice(0, 12)
  // A decorative canvas can set pointer-events:none and be absent from the hit stack.
  const media = [...new Set([...document.querySelectorAll(tagFamily)].slice(0, 1800).concat(layers))]
  const candidates = []
  for (const node of media) {
    const rect = node.getBoundingClientRect()
    if (rect.width < 16 || rect.height < 16 || x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) continue
    const style = getComputedStyle(node)
    if (style.visibility !== 'visible' || style.opacity === '0') continue
    const tag = node.localName
    const sources = []
    const add = (usage, value) => { const ref = asset(value); if (ref) sources.push({ usage, ...ref }) }
    if (node.matches(tagFamily)) add('src', node.currentSrc || node.getAttribute('src'))
    if (tag === 'svg') {
      const use = node.querySelector('use')
      add('svg-use', use?.getAttribute('href') || use?.getAttribute('xlink:href'))
    }
    if (rect.width <= 210 && rect.height <= 210) {
      for (const layer of ['', '::before', '::after']) {
        const rules = layer ? getComputedStyle(node, layer) : style
        for (const property of ['backgroundImage', 'maskImage']) {
          const value = rules[property]
          if (!value || value === 'none') continue
          const url = value.match(/url\(["']?(.*?)["']?\)/)?.[1]
          if (url) add(layer + property, url)
          else if (value.includes('gradient(')) sources.push({ usage: layer + property, kind: 'gradient' })
        }
      }
    }
    if (!sources.length && !node.matches(tagFamily)) continue
    const square = Math.min(rect.width, rect.height) / Math.max(rect.width, rect.height)
    const cropCandidate = square >= 0.65 && rect.width >= 24 && rect.height >= 24 && rect.width <= 176 && rect.height <= 176
    const box = { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) }
    const pixels = tag === 'canvas' ? { width: node.width, height: node.height }
      : tag === 'img' ? { width: node.naturalWidth, height: node.naturalHeight }
        : tag === 'video' ? { width: node.videoWidth, height: node.videoHeight } : undefined
    const kinds = tag === 'svg' ? [...new Set([...node.children].slice(0, 30).map(child => child.localName))] : undefined
    candidates.push({ tag, box, pixels, kinds, sources, cropCandidate })
  }
  const closest = candidates.find(candidate => candidate.cropCandidate)
  const box = closest?.box || { x: Math.round(x) - 60, y: Math.round(y) - 60, width: 120, height: 120 }
  const left = Math.max(0, box.x)
  const top = Math.max(0, box.y)
  const right = Math.min(innerWidth, box.x + box.width)
  const bottom = Math.min(innerHeight, box.y + box.height)
  const loadedVisualAssets = performance.getEntriesByType('resource').filter(entry =>
    /\.(?:glb|gltf|riv|lottie|wasm)(?:[?#]|$)/i.test(entry.name) || /\/(?:avatar|mascot|dot)[-.][\w.-]+\.(?:webp|png|avif|svg)(?:[?#]|$)/i.test(entry.name))
    .map(entry => asset(entry.name)?.publicUrl).filter(Boolean)
  return { crop: { x: left, y: top, width: right - left, height: bottom - top },
    cropFrom: closest?.tag || 'pointer', candidates: candidates.slice(0, 12),
    theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
    loadedVisualAssets: [...new Set(loadedVisualAssets)].slice(0, 24) }
}

const avatarScript = capture => '(' + inspectAvatar.toString() + ')(' + capture + ')'
new Script(avatarScript(true))

function observeRequests(ses, contents, log) {
  const filter = { urls: [ORIGIN + '/*', 'wss://chatgpt.com/*'] }
  const contentsId = contents.id
  const pending = new Map()
  let started = 0, finished = 0, limited = false
  ses.webRequest.onBeforeRequest(filter, (details, proceed) => {
    proceed({})
    if (details.webContentsId !== contentsId || contents.isDestroyed() || !['xhr', 'webSocket'].includes(details.resourceType)) return
    const target = route(details.url.replace(/^wss:/, 'https:'))
    const existing = pending.get(details.id)
    if (existing) {
      log('REQUEST-REDIRECT', { request: existing.request, target })
      return
    }
    if (started >= 800) {
      if (!limited) log('REQUEST-LIMIT', { max: 800 })
      limited = true
      return
    }
    const record = { request: ++started, startedAt: details.timestamp }
    pending.set(details.id, record)
    log('REQUEST', { request: record.request, target, page: route(contents.getURL()),
      method: /^[A-Z]{1,12}$/.test(details.method) ? details.method : 'other', type: details.resourceType })
  })
  ses.webRequest.onResponseStarted(filter, details => {
    const record = pending.get(details.id)
    if (!record) return
    const headers = details.responseHeaders || {}
    const contentTypeKey = Object.keys(headers).find(key => key.toLowerCase() === 'content-type')
    const mime = (headers[contentTypeKey]?.[0] || '').split(';', 1)[0].trim().toLowerCase()
    const format = ['text/event-stream', 'application/json', 'application/x-ndjson', 'application/jsonl'].includes(mime) ? mime : null
    log('RESPONSE-START', { request: record.request, status: details.statusCode, format,
      elapsedMs: Math.round(details.timestamp - record.startedAt) })
  })
  function finish(details) {
    const record = pending.get(details.id)
    if (!record) return
    pending.delete(details.id)
    finished++
    log('REQUEST-END', { request: record.request, status: details.statusCode,
      error: /^net::ERR_[A-Z0-9_]+$/.test(details.error || '') ? details.error : null,
      elapsedMs: Math.round(details.timestamp - record.startedAt) })
  }
  ses.webRequest.onCompleted(filter, finish)
  ses.webRequest.onErrorOccurred(filter, finish)
  return () => ({ started, finished, pending: pending.size, limited })
}

async function main() {
  const avatarMode = process.argv.includes('--dot-avatar')
  const start = new URL(process.env.PROBE_START_URL || DOT_URL)
  if (start.origin !== ORIGIN || start.username || start.password) throw new Error('PROBE_START_URL 必须是 https://chatgpt.com 下的页面。')
  const profiles = ['Web2Term', 'gpt-web-to-codex-terminal', 'GPT Web to Codex Terminal']
    .map(name => path.join(app.getPath('appData'), name))
  const profile = process.env.PROBE_USER_DATA || profiles.find(root => fs.existsSync(path.join(root, 'conversations.db'))) ||
    profiles.find(root => fs.existsSync(root)) || profiles[0]
  app.setPath('userData', profile)
  app.setPath('sessionData', profile)

  const directory = path.join(app.getPath('temp'), 'gpt-login-diag')
  fs.mkdirSync(directory, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const logPath = path.join(directory, `chatgpt-dot${avatarMode ? '-avatar' : ''}-${stamp}-${process.pid}.log`)
  let bytes = 0, logLimited = false, writeFailed = false
  function log(event, data = {}) {
    if (writeFailed) return
    const line = JSON.stringify({ at: new Date().toISOString(), event, ...data }) + '\n'
    if (bytes + Buffer.byteLength(line) > MAX_LOG_BYTES && !['LIMIT', 'FINAL', 'FATAL'].includes(event)) {
      if (!logLimited) log('LIMIT', { maxBytes: MAX_LOG_BYTES })
      logLimited = true
      return
    }
    try { fs.appendFileSync(logPath, line, 'utf8'); bytes += Buffer.byteLength(line) }
    catch { writeFailed = true; console.error('探针日志写入失败：' + logPath) }
  }

  console.log('ChatGPT Dot 探针日志：' + logPath)
  const proxy = process.env.PROBE_PROXY || 'http://127.0.0.1:7897'
  log('START', { start: route(start.href), electron: process.versions.electron, proxy: proxy === 'direct' ? 'direct' : 'fixed',
    profile: process.env.PROBE_USER_DATA ? 'override' : path.basename(profile),
    partition: process.env.PROBE_PARTITION ? 'override' : 'persist:chatgpt',
    sampleMs: avatarMode ? null : SAMPLE_MS, coverage: avatarMode ? 'avatar' : 'reply-lifecycle-and-composer' })
  await app.whenReady()
  const ses = session.fromPartition(process.env.PROBE_PARTITION || 'persist:chatgpt')
  try {
    await ses.setProxy(proxy === 'direct' ? { mode: 'direct' } : { mode: 'fixed_servers', proxyRules: proxy })
  } catch {
    log('FATAL', { cause: 'proxy-setup' })
    throw new Error('探针代理初始化失败。')
  }
  const title = avatarMode ? 'Dot 头像探针 · 指向顶部头像后按 F8' : 'ChatGPT Dot 探针 · F8 采样'
  const win = new BrowserWindow({ width: 1400, height: 940, title,
    webPreferences: { session: ses, nodeIntegration: false, contextIsolation: true, sandbox: true,
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/' + process.versions.chrome + ' Safari/537.36' } })
  const contents = win.webContents
  const networkSummary = avatarMode ? () => null : observeRequests(ses, contents, log)
  let closing = false, inFlight = null, deferred = null, signature = '', sequence = 0, manual = 0, pageEvents = 0, transitions = 0, failures = 0
  const surfaces = new Set()

  async function read(reason, detailed) {
    const url = contents.getURL()
    if (!url.startsWith(ORIGIN + '/')) return
    let timeout
    try {
      const result = await Promise.race([
        contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: detailed ? pageScripts.detailed : pageScripts.sample }]),
        new Promise((_, reject) => { timeout = setTimeout(reject, 2500) })
      ])
      if (!result) return
      for (const event of result.events) log('PAGE-EVENT', { sequence: ++pageEvents, detail: redact(event) })
      if (result.droppedEvents) log('PAGE-EVENT-LIMIT', { dropped: result.droppedEvents })
      for (const transition of result.timeline) log('DOT-TRANSITION', { sequence: ++transitions, ...redact(transition) })
      if (result.timelineDropped) log('DOT-TRANSITION-LIMIT', { dropped: result.timelineDropped })
      const { structure, ...current } = redact(result.snapshot)
      const key = JSON.stringify(current)
      if (detailed || key !== signature) {
        signature = key
        surfaces.add(current.route.surface)
        const id = ++sequence
        log('SNAPSHOT', { sequence: id, reason, ...current })
        if (structure) log('STRUCTURE', { sequence: id, ...structure })
        if (reason === 'F8' && !logLimited && !writeFailed) {
          manual++
          win.setTitle('ChatGPT Dot 探针 · F8 采样 · 已采集 #' + id)
          console.log('已采集 F8 快照 #' + id)
        }
      }
    } catch {
      log('READ-FAILED', { reason, page: route(url), failures: ++failures })
    } finally { clearTimeout(timeout) }
  }

  function capture(reason, detailed = false) {
    if (avatarMode || closing || logLimited || win.isDestroyed()) return
    if (inFlight) {
      if (detailed && (deferred !== 'F8' || reason === 'F8')) deferred = reason
      return
    }
    inFlight = read(reason, detailed).finally(() => {
      inFlight = null
      const next = deferred
      deferred = null
      if (next) capture(next, true)
    })
  }

  async function captureAvatar() {
    const url = contents.getURL()
    const result = await contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: avatarScript(true) }])
    if (!result?.crop) {
      log('AVATAR-SKIPPED', { reason: result?.reason ?? 'unavailable', page: route(url) })
      console.log('请在 Dot 对话中把鼠标移到网页顶部头像上，再按 F8。')
      return
    }
    const zoom = contents.getZoomFactor()
    const x = Math.floor(result.crop.x * zoom), y = Math.floor(result.crop.y * zoom)
    const width = Math.ceil((result.crop.x + result.crop.width) * zoom) - x
    const height = Math.ceil((result.crop.y + result.crop.height) * zoom) - y
    const sample = manual + 1
    const image = await contents.capturePage({ x, y, width, height })
    if (closing || contents.getURL() !== url) return
    if (image.isEmpty()) throw new Error('empty-capture')
    const png = logPath.replace(/\.log$/, `-${sample}.png`)
    fs.writeFileSync(png, image.toPNG())
    manual = sample
    log('AVATAR', { sequence: sample, page: route(url), zoom, ...result, png: path.basename(png), imageSize: image.getSize() })
    win.setTitle(title + ' · 已采集 #' + sample)
    console.log('头像截图已保存：' + png)
  }

  function open(url) {
    void contents.loadURL(url).catch(error => {
      if (error.code !== 'ERR_ABORTED') log('LOAD-REJECTED', { page: route(url) })
    })
  }
  win.on('page-title-updated', event => event.preventDefault())
  const captureManually = () => {
    if (!avatarMode) return capture('F8', true)
    if (closing || inFlight || manual >= 8 || logLimited || writeFailed) return
    inFlight = captureAvatar().catch(() => {
      log('AVATAR-FAILED', { failures: ++failures })
      console.log('头像采样失败，请重新把鼠标移到头像上再按 F8。')
    }).finally(() => { inFlight = null })
  }
  win.setMenu(Menu.buildFromTemplate([
    { label: '采集快照', accelerator: 'F8', click: captureManually },
    { label: '转到', submenu: [
      { label: 'Dot', click: () => open(DOT_URL) },
      { label: '普通 ChatGPT（对照）', click: () => open(CHAT_URL) },
      { role: 'reload', label: '刷新', accelerator: 'F5' }
    ] },
    ...(avatarMode ? [] : [{ label: 'F8 采样', click: captureManually }])
  ]))
  contents.setWindowOpenHandler(({ url }) => { log('POPUP-DENIED', { page: route(url) }); return { action: 'deny' } })
  contents.on('did-navigate', (_event, url, status) => log('NAVIGATION', { kind: 'document', page: route(url), status }))
  contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
    if (!isMainFrame) return
    log('NAVIGATION', { kind: 'in-page', page: route(url) })
    if (avatarMode) installAvatarPointer()
    capture('in-page', true)
  })
  function installAvatarPointer() {
    void contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: avatarScript(false) }]).catch(() => {})
  }
  contents.on('dom-ready', () => {
    if (avatarMode) installAvatarPointer()
    else capture('dom-ready')
  })
  contents.on('did-finish-load', () => capture('loaded', true))
  contents.on('before-input-event', (_event, input) => {
    if (avatarMode) return
    const current = contents.getURL()
    if (!current.startsWith(ORIGIN + '/') || input.type !== 'keyDown' || input.key !== 'Enter' || input.isAutoRepeat) return
    log('NATIVE-ENTER', { page: route(current), shift: input.shift, ctrl: input.control, meta: input.meta, alt: input.alt })
  })
  contents.on('did-fail-load', (_event, code, _description, url, isMainFrame) => {
    if (isMainFrame && code !== -3) log('LOAD-FAILED', { page: route(url), code })
  })
  contents.on('render-process-gone', (_event, details) => log('RENDERER-GONE', { reason: details.reason, exitCode: details.exitCode }))
  const timer = avatarMode ? null : setInterval(() => capture('poll'), SAMPLE_MS)
  win.on('close', event => {
    event.preventDefault()
    if (closing) return
    closing = true
    if (timer) clearInterval(timer)
    void (async () => {
      await inFlight
      if (!avatarMode && !logLimited && !contents.isDestroyed()) await read('final', true)
      log('FINAL', { snapshots: sequence, manual, pageEvents, transitions, failures, logLimited, surfaces: [...surfaces], network: networkSummary() })
      console.log((writeFailed ? '日志可能不完整：' : '日志已保存：') + logPath)
    })().finally(() => { win.destroy(); app.quit() })
  })
  open(start.href)
}

main().catch(error => {
  console.error(error.message === 'PROBE_START_URL 必须是 https://chatgpt.com 下的页面。' ? error.message : 'Dot 探针启动失败。请检查代理和日志目录。')
  app.quit()
})
