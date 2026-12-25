/* Passively reads unrendered DeepSeek chat responses in the page's main world via
 * fetch / XMLHttpRequest / EventSource wrappers (no CDP, no credentials/tokens,
 * no clipboard, and never alters requests or data returned to the page).
 * Installed once per document by embed.ts; feeds `window.__w2tDeepSeekRawCapture`
 * and `window.__cmdTerminalInterceptor` for lossless DSML restoration.
 */
;(() => {
  const CONTROLLER_KEY = '__cmdTerminalDeepSeekRawCapture'
  const DEEPSEEK_ORIGIN = 'https://chat.deepseek.com'
  if (typeof window === 'undefined' || window.location.origin !== DEEPSEEK_ORIGIN || window[CONTROLLER_KEY]) return
  const CHAT_ENDPOINT_RE = /^\/api\/v0\/chat\/(completion|edit_message|regenerate|resume_stream|continue|history_messages)$/
  const CONTENT_PATH_RE = /^response\/(?:fragments\/(?:-1|\d+)\/content|content)$/
  const MAX_RECORDS = 24
  const MAX_TEXT_CHARS = 512_000
  const MAX_SSE_BYTES = 2_000_000
  const MAX_HISTORY_BYTES = 4_000_000
  const PENDING_TTL_MS = 15_000

  let enabled = false
  let reportTag = ''
  let installed = false
  let lastSeenEndpoint = ''
  let lastError = ''
  let nextRequestSeq = 1
  let epoch = 0
  let path = window.location.pathname
  let recipient = null
  const pendingRequests = new Map()
  const records = []
  const xhrMeta = typeof WeakMap === 'function' ? new WeakMap() : null
  const textEncoder = typeof TextEncoder === 'function' ? new TextEncoder() : null

  const utf8ByteLength = (text) => {
    const str = String(text || '')
    if (textEncoder) return textEncoder.encode(str).length
    let bytes = 0
    for (let i = 0; i < str.length; i += 1) {
      const code = str.charCodeAt(i)
      if (code < 0x80) bytes += 1
      else if (code < 0x800) bytes += 2
      else if (code >= 0xd800 && code <= 0xdbff) { bytes += 4; i += 1 }
      else bytes += 3
    }
    return bytes
  }

  const appendCapped = (base, chunk) => {
    if (base.length >= MAX_TEXT_CHARS) return base
    return (base + chunk).slice(0, MAX_TEXT_CHARS)
  }

  const cloneFragment = (item) => ({
    type: typeof item.type === 'string' ? item.type : '',
    content: typeof item.content === 'string' ? item.content.slice(0, MAX_TEXT_CHARS) : '',
    status: typeof item.status === 'string' ? item.status : ''
  })

  const normalizePatchPath = (path, prefix = '') => {
    const combined = [prefix, typeof path === 'string' ? path : '']
      .map(part => part.trim())
      .filter(Boolean)
      .join('/')
    const clean = combined.replace(/\/+/g, '/').replace(/^\/+|\/+$/g, '')
    if (!clean) return ''
    if (clean === 'response' || clean.startsWith('response/')) return clean
    if (
      clean === 'fragments' ||
      clean.startsWith('fragments/') ||
      clean === 'content' ||
      clean === 'status' ||
      clean === 'message_id'
    ) {
      return 'response/' + clean
    }
    return clean
  }

  const safePathToken = (path) => String(path || '').replace(/[^a-zA-Z0-9_/-]/g, '').slice(0, 64)

  const noteMeta = (acc, path, fragments) => {
    const safe = safePathToken(path)
    if (safe && acc.paths.length < 16 && !acc.paths.includes(safe)) acc.paths.push(safe)
    if (fragments) {
      for (const frag of fragments) {
        const type = String(frag.type || '').toUpperCase()
        if (/^[A-Z0-9_]{1,24}$/.test(type) && acc.fragmentTypes.length < 8 && !acc.fragmentTypes.includes(type)) {
          acc.fragmentTypes.push(type)
        }
      }
    }
  }

  const applyResponseSnapshot = (acc, snap) => {
    if (Number.isSafeInteger(snap.message_id)) acc.messageId = Number(snap.message_id)
    if (typeof snap.status === 'string') acc.status = snap.status
    if (typeof snap.content === 'string') acc.content = snap.content.slice(0, MAX_TEXT_CHARS)
    if (Array.isArray(snap.fragments)) {
      acc.fragments = snap.fragments
        .filter(item => !!item && typeof item === 'object')
        .map(cloneFragment)
      noteMeta(acc, 'response/fragments', acc.fragments)
    }
  }

  const resolveFragment = (acc, segment) => {
    const index = segment === '-1' ? acc.fragments.length - 1 : Number(segment)
    if (!Number.isInteger(index) || index < 0 || index >= acc.fragments.length) return null
    return acc.fragments[index]
  }

  const applySseOp = (acc, op, prefix = '') => {
    if (!op || typeof op !== 'object') return
    acc.eventCount += 1
    if (Number.isSafeInteger(op.response_message_id)) acc.messageId = Number(op.response_message_id)
    if (op.o === 'BATCH' && Array.isArray(op.v)) {
      const nextPrefix = normalizePatchPath(op.p, prefix)
      for (const child of op.v) applySseOp(acc, child, nextPrefix)
      return
    }
    if (!op.p && !op.o) {
      const v = op.v
      if (v && typeof v === 'object' && 'response' in v) {
        const response = v.response
        if (response && typeof response === 'object') {
          applyResponseSnapshot(acc, response)
          return
        }
      }
      if (op.response && typeof op.response === 'object') {
        applyResponseSnapshot(acc, op.response)
        return
      }
      if (typeof v === 'string' && CONTENT_PATH_RE.test(acc.lastPath) && (acc.lastOp || 'APPEND') === 'APPEND') {
        if (acc.lastPath === 'response/content') {
          acc.content = appendCapped(acc.content, v)
        } else {
          const match = /^response\/fragments\/(-1|\d+)\/content$/.exec(acc.lastPath)
          const frag = match ? resolveFragment(acc, match[1]) : null
          if (frag) frag.content = appendCapped(frag.content, v)
        }
      }
      return
    }
    const path = normalizePatchPath(op.p, prefix)
    if (!path) return
    const action = typeof op.o === 'string' ? op.o.toUpperCase() : (typeof op.v === 'string' ? 'APPEND' : 'SET')
    acc.lastPath = path
    acc.lastOp = action
    noteMeta(acc, path)

    if (path === 'response') {
      if (op.v && typeof op.v === 'object') applyResponseSnapshot(acc, op.v)
      return
    }
    if (path === 'response/fragments') {
      const incoming = Array.isArray(op.v)
        ? op.v.filter(item => !!item && typeof item === 'object').map(cloneFragment)
        : (op.v && typeof op.v === 'object' ? [cloneFragment(op.v)] : [])
      if (action === 'APPEND') acc.fragments.push(...incoming)
      else if (action === 'SET' && Array.isArray(op.v)) acc.fragments = incoming
      noteMeta(acc, path, incoming)
      return
    }
    const fragContentMatch = /^response\/fragments\/(-1|\d+)\/content$/.exec(path)
    if (fragContentMatch && typeof op.v === 'string') {
      const frag = resolveFragment(acc, fragContentMatch[1])
      if (frag) frag.content = action === 'SET' ? op.v.slice(0, MAX_TEXT_CHARS) : appendCapped(frag.content, op.v)
      return
    }
    const fragStatusMatch = /^response\/fragments\/(-1|\d+)\/status$/.exec(path)
    if (fragStatusMatch && typeof op.v === 'string') {
      const frag = resolveFragment(acc, fragStatusMatch[1])
      if (frag) frag.status = op.v
      return
    }
    const fragObjMatch = /^response\/fragments\/(-1|\d+)$/.exec(path)
    if (fragObjMatch && op.v && typeof op.v === 'object' && action === 'SET') {
      const index = fragObjMatch[1] === '-1' ? acc.fragments.length - 1 : Number(fragObjMatch[1])
      if (Number.isInteger(index) && index >= 0 && index < acc.fragments.length) {
        acc.fragments[index] = cloneFragment(op.v)
        noteMeta(acc, path, [acc.fragments[index]])
      }
      return
    }
    if (path === 'response/content' && typeof op.v === 'string') {
      acc.content = action === 'SET' ? op.v.slice(0, MAX_TEXT_CHARS) : appendCapped(acc.content, op.v)
      return
    }
    if (path === 'response/status' && typeof op.v === 'string') {
      acc.status = op.v
      return
    }
    if (path === 'response/message_id' && Number.isSafeInteger(op.v)) {
      acc.messageId = Number(op.v)
    }
  }

  const responseTextOf = (fragments, fallbackContent) => {
    if (Array.isArray(fragments) && fragments.length > 0) {
      return fragments
        .filter(item => !!item && typeof item === 'object' && String(item.type ?? '').toUpperCase() === 'RESPONSE')
        .map(item => typeof item.content === 'string' ? item.content : '')
        .join('')
        .slice(0, MAX_TEXT_CHARS)
    }
    return typeof fallbackContent === 'string' ? fallbackContent.slice(0, MAX_TEXT_CHARS) : ''
  }

  const createSseState = () => ({
    messageId: null,
    status: '',
    content: '',
    fragments: [],
    lastPath: '',
    lastOp: '',
    paths: [],
    fragmentTypes: [],
    eventCount: 0
  })

  const parseBody = (body, mimeType, endpoint, boundPath, capturedAt = Date.now()) => {
    const isSse = /event-stream/i.test(String(mimeType || '')) || (endpoint !== 'history_messages' && /^\s*(?:event:|data:)/.test(body))
    if (!isSse) {
      const parsed = JSON.parse(body)
      const messages = parsed?.data?.biz_data?.chat_messages
      if (!Array.isArray(messages)) return { records: [], paths: [], fragmentTypes: [], eventCount: 0 }
      const out = []
      const fragmentTypes = []
      for (const item of messages.slice(-20)) {
        if (!item || typeof item !== 'object') continue
        if (String(item.role ?? '').toUpperCase() !== 'ASSISTANT') continue
        if (Array.isArray(item.fragments)) {
          for (const frag of item.fragments) {
            const type = frag && typeof frag === 'object' ? String(frag.type ?? '').toUpperCase() : ''
            if (/^[A-Z0-9_]{1,24}$/.test(type) && fragmentTypes.length < 8 && !fragmentTypes.includes(type)) {
              fragmentTypes.push(type)
            }
          }
        }
        const rawText = responseTextOf(item.fragments, item.content)
        if (!rawText) continue
        out.push({
          endpoint: 'history_messages',
          boundPath,
          capturedAt,
          messageId: Number.isSafeInteger(item.message_id) ? Number(item.message_id) : null,
          rawText
        })
      }
      return { records: out, paths: ['data/biz_data/chat_messages'], fragmentTypes, eventCount: out.length }
    }

    const acc = createSseState()
    for (const block of body.split(/\r?\n\r?\n/)) {
      const dataLines = []
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart())
      }
      if (dataLines.length === 0) continue
      const payload = dataLines.join('\n').trim()
      if (!payload || payload === '[DONE]') continue
      try {
        applySseOp(acc, JSON.parse(payload))
      } catch {
        /* ignore non-JSON keepalives */
      }
    }
    const rawText = responseTextOf(acc.fragments, acc.content)
    return {
      records: rawText
        ? [{ endpoint, boundPath, capturedAt, messageId: acc.messageId, rawText }]
        : [],
      paths: acc.paths,
      fragmentTypes: acc.fragmentTypes,
      eventCount: acc.eventCount
    }
  }

  const resetCapture = () => {
    epoch++
    for (const request of pendingRequests.values()) {
      request.finalized = true
      request.cancelRead?.()
    }
    pendingRequests.clear()
    records.length = 0
    recipient = null
    lastSeenEndpoint = ''
    lastError = ''
  }

  // A first send on / acquires a conversation id. Never carry that send on to a second chat.
  const refreshPath = () => {
    const next = window.location.origin === DEEPSEEK_ORIGIN ? window.location.pathname : ''
    if (next !== path) {
      if (path === '/' && next.startsWith('/a/chat/s/')) {
        for (const item of [...pendingRequests.values(), ...records]) {
          if (item.boundPath === '/') item.boundPath = next
        }
        recipient = null
      } else resetCapture()
      path = next
    }
    return path
  }

  const apiUrl = (value, base) => {
    try {
      const url = new URL(value, base)
      if (url.origin !== DEEPSEEK_ORIGIN || !url.pathname.startsWith('/api/')) return null
      // History can be prefetched for a different conversation, including after a same-origin redirect.
      if (url.pathname === '/api/v0/chat/history_messages') {
        const sessionId = url.searchParams.get('chat_session_id')
        if (sessionId !== null && '/a/chat/s/' + sessionId !== path) return null
      }
      return url
    } catch { return null }
  }

  const resolveTrackedTarget = (rawUrl) => {
    if (!enabled || !rawUrl || !refreshPath()) return null
    const url = apiUrl(rawUrl, window.location.href)
    if (!url) return null
    const match = CHAT_ENDPOINT_RE.exec(url.pathname)
    return {
      id: nextRequestSeq++,
      epoch,
      endpoint: match ? match[1] : 'stream',
      boundPath: path,
      startedAt: Date.now(),
      mimeType: '',
      streaming: false,
      active: !!match,
      finalized: false
    }
  }

  const pendingForCurrentPage = () => {
    const now = Date.now()
    let count = 0
    for (const req of pendingRequests.values()) {
      if (!req.active || now - req.startedAt > PENDING_TTL_MS) continue
      if (req.boundPath === path) count += 1
    }
    return count
  }

  const emitLog = (metadata) => {
    if (!enabled || !reportTag) return
    try {
      console.log(reportTag + JSON.stringify(metadata))
    } catch {
      /* diagnostic logging must never interrupt capture */
    }
  }

  const pushState = () => {
    if (!refreshPath()) return
    const interceptor = window.__cmdTerminalInterceptor
    if (!interceptor?.updateDeepSeekRawState) return
    try {
      interceptor.updateDeepSeekRawState({
        attached: enabled && installed,
        path,
        pending: pendingForCurrentPage(),
        lastSeenEndpoint,
        lastError
      })
    } catch {
      /* page interceptor may be replacing itself */
    }
  }

  const pushRecords = (batch) => {
    if (!enabled || !refreshPath() || !batch.length) return
    const interceptor = window.__cmdTerminalInterceptor
    if (!interceptor?.ingestDeepSeekRawReplies) return
    try {
      interceptor.ingestDeepSeekRawReplies((recipient === interceptor ? batch : records).filter(item => item.boundPath === path))
      recipient = interceptor
    } catch {
      /* sync() replays after interceptor injection */
    }
  }

  const current = (tracked) => enabled && refreshPath() && tracked.epoch === epoch && !tracked.finalized

  const limitFor = (endpoint) => (endpoint === 'history_messages' ? MAX_HISTORY_BYTES : MAX_SSE_BYTES)

  const recordParsed = (tracked, parsed, byteLength) => {
    if (tracked.boundPath !== path) return
    if (parsed.records.length > 0) {
      records.push(...parsed.records)
      if (records.length > MAX_RECORDS) records.splice(0, records.length - MAX_RECORDS)
      pushRecords(parsed.records)
    }
    const safeMime = /^[\w.+/-]{1,80}$/.test(tracked.mimeType) ? tracked.mimeType : 'other'
    const rawChars = parsed.records.reduce((sum, item) => sum + item.rawText.length, 0)
    emitLog({
      event: 'captured',
      endpoint: tracked.endpoint,
      mime: safeMime,
      bytes: byteLength,
      events: parsed.eventCount,
      extracted: parsed.records.length,
      chars: rawChars,
      fragments: parsed.fragmentTypes,
      paths: parsed.paths.slice(0, 12)
    })
  }

  const finishBody = (tracked, body) => {
    if (!current(tracked)) return
    tracked.finalized = true
    pendingRequests.delete(tracked.id)
    try {
      const byteLength = utf8ByteLength(body)
      if (!body || byteLength > limitFor(tracked.endpoint)) {
        lastError = !body ? 'empty-body' : 'size-limit'
        return
      }
      const parsed = parseBody(body, tracked.mimeType, tracked.endpoint, tracked.boundPath, Date.now())
      recordParsed(tracked, parsed, byteLength)
    } catch {
      lastError = 'body-unavailable'
      emitLog({ event: 'read-failed', endpoint: tracked.endpoint, reason: 'body-unavailable' })
    } finally {
      pushState()
    }
  }

  const failTracked = (tracked, reason = 'loading-failed') => {
    if (tracked.finalized) return
    tracked.finalized = true
    const wasActive = tracked.active
    const deleted = pendingRequests.delete(tracked.id)
    if (deleted && wasActive) {
      lastError = reason
      pushState()
    }
  }

  const urlFromFetchInput = (input) => {
    if (typeof input === 'string') return input
    if (input && typeof input === 'object') {
      if (typeof input.href === 'string') return input.href
      if (typeof input.url === 'string') return input.url
    }
    return ''
  }

  const containsSseDone = (text) => /(?:^|\r?\n)data:\s*\[DONE\]\s*(?:\r?\n|$)/.test(text)

  const readFetchBody = async (response, tracked) => {
    const limit = limitFor(tracked.endpoint)
    let clone
    try {
      clone = response.clone()
    } catch {
      failTracked(tracked, 'body-unavailable')
      emitLog({ event: 'read-failed', endpoint: tracked.endpoint, reason: 'body-unavailable' })
      return
    }
    try {
      if (clone.body && typeof clone.body.getReader === 'function') {
        const reader = clone.body.getReader()
        tracked.cancelRead = () => { void reader.cancel().catch(() => {}) }
        const decoder = typeof TextDecoder === 'function' ? new TextDecoder('utf-8') : null
        let totalBytes = 0
        let body = ''
        let sawDone = false
        try {
          while (true) {
            const step = await reader.read()
            if (!current(tracked)) return
            if (step.done) break
            const chunk = step.value
            const chunkBytes = chunk && typeof chunk.byteLength === 'number' ? chunk.byteLength : 0
            totalBytes += chunkBytes
            if (totalBytes > limit) {
              tracked.cancelRead()
              tracked.finalized = true
              pendingRequests.delete(tracked.id)
              lastError = 'size-limit'
              pushState()
              return
            }
            const decoded = typeof chunk === 'string'
              ? chunk
              : (decoder ? decoder.decode(chunk, { stream: true }) : '')
            body += decoded
            const tail = body.slice(-Math.max(decoded.length + 32, 64))
            if (tracked.streaming && containsSseDone(tail)) {
              sawDone = true
              break
            }
          }
          if (sawDone) tracked.cancelRead()
          if (decoder) body += decoder.decode()
        } catch {
          failTracked(tracked, 'body-unavailable')
          emitLog({ event: 'read-failed', endpoint: tracked.endpoint, reason: 'body-unavailable' })
          return
        }
        finishBody(tracked, body)
        return
      }
      const text = await clone.text()
      finishBody(tracked, text)
    } catch {
      failTracked(tracked, 'body-unavailable')
      emitLog({ event: 'read-failed', endpoint: tracked.endpoint, reason: 'body-unavailable' })
    }
  }

  const installFetchHook = () => {
    if (typeof window.fetch !== 'function') return
    const originalFetch = window.fetch
    const wrappedFetch = function fetch(input, init) {
      let tracked = null
      try {
        tracked = resolveTrackedTarget(urlFromFetchInput(input))
      } catch {
        tracked = null
      }
      if (tracked && tracked.active) {
        pendingRequests.set(tracked.id, tracked)
        pushState()
      }
      const promise = originalFetch.apply(this, arguments)
      if (!tracked || !promise || typeof promise.then !== 'function') return promise
      promise.then((response) => {
        try {
          if (!current(tracked)) return
          // The request URL is not the final URL after a redirect.
          if (!apiUrl(response.url)) return failTracked(tracked, 'unexpected-origin')
          const status = typeof response?.status === 'number' ? response.status : null
          const mimeType = typeof response?.headers?.get === 'function' ? String(response.headers.get('content-type') || '') : ''
          tracked.mimeType = mimeType
          const isStream = /event-stream/i.test(mimeType)
          if (status !== null && status >= 400) {
            pendingRequests.delete(tracked.id)
            if (tracked.active) pushState()
            return
          }
          if (!tracked.active && !isStream) {
            pendingRequests.delete(tracked.id)
            return
          }
          tracked.active = true
          tracked.streaming = isStream || tracked.endpoint !== 'history_messages'
          pendingRequests.set(tracked.id, tracked)
          lastSeenEndpoint = tracked.endpoint
          pushState()
          void readFetchBody(response, tracked)
        } catch {
          failTracked(tracked, 'body-unavailable')
        }
      }, () => {
        failTracked(tracked, 'loading-failed')
      })
      return promise
    }
    try {
      Object.defineProperty(wrappedFetch, 'name', { value: originalFetch.name || 'fetch' })
    } catch { /* ignore */ }
    window.fetch = wrappedFetch
  }

  const installXhrHook = () => {
    if (typeof window.XMLHttpRequest !== 'function' || !xhrMeta) return
    const proto = window.XMLHttpRequest.prototype
    if (!proto || typeof proto.open !== 'function' || typeof proto.send !== 'function') return
    const origOpen = proto.open
    const origSend = proto.send

    proto.open = function open(method, url) {
      try {
        const tracked = resolveTrackedTarget(url)
        if (tracked) xhrMeta.set(this, tracked)
        else xhrMeta.delete(this)
      } catch {
        xhrMeta.delete(this)
      }
      return origOpen.apply(this, arguments)
    }

    proto.send = function send() {
      const tracked = xhrMeta.get(this)
      if (!tracked || !current(tracked)) return origSend.apply(this, arguments)
      tracked.startedAt = Date.now()
      if (tracked.active) {
        pendingRequests.set(tracked.id, tracked)
        pushState()
      }
      const xhr = this
      const onReadyState = () => {
        try {
          if (!current(tracked) || xhr.readyState < 2 || tracked.mimeType) return
          if (!apiUrl(xhr.responseURL)) return failTracked(tracked, 'unexpected-origin')
          const status = typeof xhr.status === 'number' ? xhr.status : null
          let mimeType = ''
          try { mimeType = String(xhr.getResponseHeader('content-type') || '') } catch { mimeType = '' }
          tracked.mimeType = mimeType
          const isStream = /event-stream/i.test(mimeType)
          if (status !== null && status >= 400) {
            tracked.finalized = true
            pendingRequests.delete(tracked.id)
            if (tracked.active) pushState()
            return
          }
          if (!tracked.active && !isStream) {
            tracked.finalized = true
            pendingRequests.delete(tracked.id)
            return
          }
          tracked.active = true
          tracked.streaming = isStream || tracked.endpoint !== 'history_messages'
          pendingRequests.set(tracked.id, tracked)
          lastSeenEndpoint = tracked.endpoint
          pushState()
        } catch {
          failTracked(tracked, 'body-unavailable')
        }
      }
      const onLoad = () => {
        if (!tracked.mimeType) onReadyState()
        cleanup()
        if (!enabled || tracked.finalized || !tracked.active) {
          pendingRequests.delete(tracked.id)
          return
        }
        try {
          const responseType = String(xhr.responseType || '')
          if (responseType === '' || responseType === 'text') {
            finishBody(tracked, String(xhr.responseText || ''))
          } else if (responseType === 'arraybuffer' && xhr.response && typeof TextDecoder === 'function') {
            const bytes = xhr.response.byteLength || 0
            if (bytes > limitFor(tracked.endpoint)) {
              tracked.finalized = true
              pendingRequests.delete(tracked.id)
              lastError = 'size-limit'
              pushState()
              return
            }
            finishBody(tracked, new TextDecoder('utf-8').decode(xhr.response))
          } else {
            failTracked(tracked, 'body-unavailable')
          }
        } catch {
          failTracked(tracked, 'body-unavailable')
        }
      }
      const onFail = () => {
        cleanup()
        failTracked(tracked, 'loading-failed')
      }
      const cleanup = () => {
        try {
          xhr.removeEventListener('readystatechange', onReadyState)
          xhr.removeEventListener('load', onLoad)
          xhr.removeEventListener('error', onFail)
          xhr.removeEventListener('abort', onFail)
          xhr.removeEventListener('timeout', onFail)
        } catch { /* ignore */ }
      }
      try {
        xhr.addEventListener('readystatechange', onReadyState)
        xhr.addEventListener('load', onLoad)
        xhr.addEventListener('error', onFail)
        xhr.addEventListener('abort', onFail)
        xhr.addEventListener('timeout', onFail)
      } catch { /* ignore */ }
      return origSend.apply(this, arguments)
    }
  }

  const installEventSourceHook = () => {
    const OriginalEventSource = window.EventSource
    if (typeof OriginalEventSource !== 'function' || typeof Proxy !== 'function') return
    window.EventSource = new Proxy(OriginalEventSource, {
      construct(target, args, newTarget) {
        const es = Reflect.construct(target, args, newTarget)
        let tracked = null
        try {
          tracked = resolveTrackedTarget(args[0])
        } catch {
          tracked = null
        }
        if (!tracked) return es
        tracked.active = true
        tracked.streaming = true
        tracked.mimeType = 'text/event-stream'
        pendingRequests.set(tracked.id, tracked)
        lastSeenEndpoint = tracked.endpoint
        pushState()

        const acc = createSseState()
        let totalBytes = 0
        let oversized = false
        const finalize = () => {
          if (!current(tracked)) return
          tracked.finalized = true
          pendingRequests.delete(tracked.id)
          if (oversized) {
            lastError = 'size-limit'
            pushState()
            return
          }
          try {
            const rawText = responseTextOf(acc.fragments, acc.content)
            const parsed = {
              records: rawText
                ? [{ endpoint: tracked.endpoint, boundPath: tracked.boundPath, capturedAt: Date.now(), messageId: acc.messageId, rawText }]
                : [],
              paths: acc.paths,
              fragmentTypes: acc.fragmentTypes,
              eventCount: acc.eventCount
            }
            recordParsed(tracked, parsed, totalBytes)
          } catch {
            lastError = 'body-unavailable'
          } finally {
            pushState()
          }
        }
        const onMessage = (event) => {
          if (!current(tracked)) return
          if (event.origin !== DEEPSEEK_ORIGIN) return failTracked(tracked, 'unexpected-origin')
          const payload = typeof event?.data === 'string' ? event.data : ''
          if (!payload) return
          if (payload.trim() === '[DONE]') { finalize(); return }
          totalBytes += utf8ByteLength(payload)
          if (totalBytes > MAX_SSE_BYTES) {
            oversized = true
            finalize()
            return
          }
          try {
            applySseOp(acc, JSON.parse(payload))
            if (acc.status === 'FINISHED') finalize()
          } catch {
            /* ignore non-JSON keepalives */
          }
        }
        const onError = () => {
          if (es.readyState === target.CLOSED) finalize()
        }
        try {
          es.addEventListener('message', onMessage)
          es.addEventListener('error', onError)
          if (typeof es.close === 'function') {
            const origClose = es.close.bind(es)
            es.close = () => {
              finalize()
              return origClose()
            }
          }
        } catch { /* ignore */ }
        return es
      }
    })
  }

  const installHooks = () => {
    if (installed) return
    installed = true
    installFetchHook()
    installXhrHook()
    installEventSourceHook()
  }

  const sync = () => {
    pushState()
    if (recipient !== window.__cmdTerminalInterceptor) pushRecords(records)
  }

  // A document can be restored from the back/forward cache with its wrappers still installed.
  let resumeOnRestore = false
  window.addEventListener('pagehide', event => {
    resumeOnRestore = event.persisted && enabled
    resetCapture()
    enabled = false
    pushState()
  })
  window.addEventListener('pageshow', event => {
    if (event.persisted && resumeOnRestore) {
      enabled = true
      sync()
    }
  })

  window[CONTROLLER_KEY] = {
    configure(config) {
      if (config && typeof config === 'object') {
        if (typeof config.reportTag === 'string') reportTag = config.reportTag
        if (typeof config.enabled === 'boolean') enabled = config.enabled
      }
      if (enabled) installHooks()
      else resetCapture()
      sync()
      return true
    },
    sync,
    parseBody
  }
})()
