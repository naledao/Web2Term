// User-run offline checks: VM sandbox with fake fetch/XHR/EventSource, no Electron, browser, network or shell.
// Run: node --experimental-strip-types --test tests/deepseek-raw-capture.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Script, createContext } from 'node:vm'
import { test } from 'node:test'
import { DeepSeekRawLog } from '../src/main/deepseek-raw-capture.ts'

const source = readFileSync(new URL('../src/main/injected/deepseek-raw-capture.js', import.meta.url), 'utf8')

const flush = async (rounds = 16) => {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve()
}

const origin = 'https://chat.deepseek.com'
const completion = origin + '/api/v0/chat/completion'
const sampleStream = 'data: ' + JSON.stringify({ p: 'response/content', o: 'SET', v: 'scoped reply' }) + '\n\n'

function makeFakeResponse({ url = completion, status = 200, contentType = 'text/event-stream', chunks = [], bodyText = '' }) {
  const makeReader = () => {
    const encoder = new TextEncoder()
    const list = chunks.map(chunk => encoder.encode(chunk))
    let index = 0
    return {
      async read() {
        if (index >= list.length) return { done: true, value: undefined }
        return { done: false, value: list[index++] }
      },
      async cancel() {
        index = list.length
      }
    }
  }
  const response = {
    url,
    status,
    headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? contentType : null) },
    body: chunks.length ? { getReader: makeReader } : null,
    async text() { return bodyText },
    clone() { return makeFakeResponse({ url, status, contentType, chunks, bodyText }) }
  }
  return response
}

class FakeEventSource {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSED = 2
  constructor(url) {
    this.url = url
    this.readyState = FakeEventSource.OPEN
    this.listeners = new Map()
  }
  addEventListener(type, fn) {
    const list = this.listeners.get(type) ?? []
    list.push(fn)
    this.listeners.set(type, list)
  }
  emit(type, event) {
    for (const fn of this.listeners.get(type) ?? []) fn(event)
  }
  close() {
    this.readyState = FakeEventSource.CLOSED
  }
}

class FakeXMLHttpRequest {
  constructor() {
    this.readyState = 0
    this.status = 0
    this.responseType = ''
    this.responseText = ''
    this.response = null
    this.headers = {}
    this.listeners = new Map()
  }
  open(method, url) {
    this.method = method
    this.url = url
    this.responseURL = new URL(url, origin).href
    this.readyState = 1
  }
  getResponseHeader(name) {
    return this.headers[String(name).toLowerCase()] ?? null
  }
  addEventListener(type, fn) {
    const list = this.listeners.get(type) ?? []
    list.push(fn)
    this.listeners.set(type, list)
  }
  removeEventListener(type, fn) {
    const list = this.listeners.get(type) ?? []
    this.listeners.set(type, list.filter(item => item !== fn))
  }
  emit(type) {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn()
  }
  send() {
    FakeXMLHttpRequest.instances.push(this)
  }
}
FakeXMLHttpRequest.instances = []

function createSandbox({ pageOrigin = origin, pathname = '/a/chat/s/live-chat', fetchImpl, withInterceptor = true } = {}) {
  const states = []
  const ingested = []
  const logs = []
  const eventSources = []
  FakeXMLHttpRequest.instances = []

  class TrackedEventSource extends FakeEventSource {
    constructor(url) {
      super(url)
      eventSources.push(this)
    }
  }

  const listeners = new Map()
  const windowObj = {
    location: { origin: pageOrigin, href: pageOrigin + pathname, pathname },
    addEventListener(name, listener) { listeners.set(name, listener) },
    fetch: fetchImpl ?? (async () => makeFakeResponse({ status: 200, contentType: 'application/json', bodyText: '{}' })),
    XMLHttpRequest: class extends FakeXMLHttpRequest {},
    EventSource: TrackedEventSource,
    __cmdTerminalInterceptor: withInterceptor ? {
      updateDeepSeekRawState(meta) { states.push(meta); return true },
      ingestDeepSeekRawReplies(batch) { ingested.push(...batch); return batch.length }
    } : undefined
  }
  const context = createContext({
    window: windowObj,
    URL,
    TextEncoder,
    TextDecoder,
    WeakMap,
    Map,
    Set,
    Proxy,
    Reflect,
    Promise,
    Date,
    Number,
    String,
    Array,
    Object,
    RegExp,
    JSON,
    console: { log: (line) => logs.push(line) }
  })
  new Script(source).runInContext(context)
  return {
    window: windowObj,
    controller: windowObj.__cmdTerminalDeepSeekRawCapture,
    pageEvent: (name, persisted = false) => listeners.get(name)({ persisted }),
    states,
    ingested,
    logs,
    eventSources,
    xhrs: () => FakeXMLHttpRequest.instances,
    attachInterceptor() {
      windowObj.__cmdTerminalInterceptor = {
        updateDeepSeekRawState(meta) { states.push(meta); return true },
        ingestDeepSeekRawReplies(batch) { ingested.push(...batch); return batch.length }
      }
    }
  }
}

test('parseBody reduces SSE patches, relative BATCH ops, continuation deltas, and ignores THINK', () => {
  const sandbox = createSandbox()
  const rawCommand = [
    "Write-Output '=== curl /api/tags (noproxy) ==='",
    "curl.exe --noproxy '*' -s -m 10 http://127.0.0.1:11501/api/tags",
    "Write-Output ''",
    "Write-Output '=== curl /api/version ==='",
    "curl.exe --noproxy '*' -s -m 10 http://127.0.0.1:11501/api/version"
  ].join('\n')
  const rawDsml = [
    '<｜DSML｜calls>',
    '<｜DSML｜invoke name="command">',
    `<｜DSML｜parameter name="command" string="true">${rawCommand}</｜DSML｜parameter>`,
    '<｜DSML｜parameter name="description" string="true">验证 Ollama</｜DSML｜parameter>',
    '<｜DSML｜parameter name="timeout_seconds" string="false">40</｜DSML｜parameter>',
    '</｜DSML｜invoke>',
    '</｜DSML｜calls>'
  ].join('\n')
  const mid = Math.floor(rawDsml.length / 2)
  const body = [
    'data: ' + JSON.stringify({ v: { response: { message_id: 21, status: 'WIP', fragments: [] } } }),
    'data: ' + JSON.stringify({ p: 'response/fragments', o: 'APPEND', v: [{ id: 1, type: 'THINK', content: 'THINK_ONLY_SENTINEL' }] }),
    'data: ' + JSON.stringify({ p: 'response/fragments', o: 'APPEND', v: [{ id: 2, type: 'RESPONSE', content: rawDsml.slice(0, mid) }] }),
    'data: ' + JSON.stringify({ p: 'response/fragments/-1/content', o: 'APPEND', v: rawDsml.slice(mid, mid + 10) }),
    'data: ' + JSON.stringify({ v: rawDsml.slice(mid + 10) }),
    'data: ' + JSON.stringify({ p: 'response', o: 'BATCH', v: [{ p: 'status', o: 'SET', v: 'FINISHED' }] })
  ].join('\n\n')

  const parsed = sandbox.controller.parseBody(body, 'text/event-stream; charset=utf-8', 'completion', '/a/chat/s/demo', 1234)
  assert.equal(parsed.records.length, 1)
  assert.equal(parsed.records[0].rawText, rawDsml)
  assert.equal(parsed.records[0].rawText.includes('THINK_ONLY_SENTINEL'), false)
  assert.equal(parsed.records[0].messageId, 21)
  assert.equal(parsed.records[0].capturedAt, 1234)
  assert.deepEqual([...parsed.fragmentTypes], ['THINK', 'RESPONSE'])
})

test('parseBody extracts assistant RESPONSE texts from history_messages JSON', () => {
  const sandbox = createSandbox()
  const body = JSON.stringify({
    code: 0,
    data: {
      biz_data: {
        chat_messages: [
          { message_id: 1, role: 'USER', fragments: [{ type: 'REQUEST', content: 'user prompt' }] },
          { message_id: 2, role: 'ASSISTANT', fragments: [{ type: 'THINK', content: 'thought' }, { type: 'RESPONSE', content: "curl.exe --noproxy '*'" }] }
        ]
      }
    }
  })
  const parsed = sandbox.controller.parseBody(body, 'application/json', 'history_messages', '/a/chat/s/abc', 5000)
  assert.equal(parsed.records.length, 1)
  assert.equal(parsed.records[0].endpoint, 'history_messages')
  assert.equal(parsed.records[0].boundPath, '/a/chat/s/abc')
  assert.equal(parsed.records[0].capturedAt, 5000)
  assert.equal(parsed.records[0].messageId, 2)
  assert.equal(parsed.records[0].rawText, "curl.exe --noproxy '*'")
})

test('fetch hook reads cloned SSE stream including split [DONE], ignores foreign origins, and replays on sync', async () => {
  const sseText = 'data: ' + JSON.stringify({
    p: 'response/fragments',
    o: 'APPEND',
    v: [{ id: 1, type: 'RESPONSE', content: "<｜DSML｜parameter name=\"command\" string=\"true\">curl.exe --noproxy '*'</｜DSML｜parameter>" }]
  }) + '\n\ndata: [DONE]\n\n'
  const splitAt = sseText.length - 6
  const calls = []
  const sandbox = createSandbox({
    withInterceptor: false,
    fetchImpl: async (url) => {
      calls.push(String(url))
      if (String(url).includes('example.com')) {
        return makeFakeResponse({ status: 200, contentType: 'text/event-stream', chunks: [sseText] })
      }
      return makeFakeResponse({
        status: 200,
        contentType: 'text/event-stream',
        chunks: [sseText.slice(0, splitAt), sseText.slice(splitAt)]
      })
    }
  })
  sandbox.controller.configure({ enabled: true, reportTag: '[deepseek-raw:test] ' })

  await sandbox.window.fetch('https://example.com/api/v0/chat/completion')
  const response = await sandbox.window.fetch('https://chat.deepseek.com/api/v0/chat/custom_stream_v2')
  assert.equal(response.status, 200)
  await flush()

  // Captured before send-interceptor was injected; sync() must replay state and buffered records.
  assert.equal(sandbox.ingested.length, 0)
  sandbox.attachInterceptor()
  sandbox.controller.sync()
  assert.equal(sandbox.ingested.length, 1)
  assert.equal(sandbox.ingested[0].endpoint, 'stream')
  assert.ok(sandbox.ingested[0].rawText.includes("curl.exe --noproxy '*'"))
  assert.ok(sandbox.states.some(state => state.attached === true && state.pending === 0))
  assert.equal(sandbox.logs.length, 1)
  assert.ok(sandbox.logs[0].startsWith('[deepseek-raw:test] '))
  assert.equal(sandbox.logs[0].includes('curl.exe'), false)

  // Calling configure again must not double-wrap fetch.
  const wrappedFetch = sandbox.window.fetch
  sandbox.controller.configure({ enabled: true, reportTag: '[deepseek-raw:test] ' })
  assert.equal(sandbox.window.fetch, wrappedFetch)
  assert.deepEqual(calls, [
    'https://example.com/api/v0/chat/completion',
    'https://chat.deepseek.com/api/v0/chat/custom_stream_v2'
  ])
})

test('XHR and EventSource hooks capture same-origin SSE responses without touching non-matching calls', async () => {
  const sandbox = createSandbox({ pathname: '/a/chat/s/xhr-chat' })
  sandbox.controller.configure({ enabled: true, reportTag: '[deepseek-raw:xhr] ' })

  // XHR renamed streaming endpoint.
  const xhr = new sandbox.window.XMLHttpRequest()
  xhr.open('POST', '/api/v0/chat/renamed_stream')
  xhr.send('{}')
  xhr.status = 200
  xhr.headers['content-type'] = 'text/event-stream; charset=utf-8'
  xhr.readyState = 2
  xhr.emit('readystatechange')
  assert.equal(sandbox.states.at(-1).pending, 1)
  xhr.responseText = 'data: ' + JSON.stringify({
    p: 'response/fragments',
    o: 'APPEND',
    v: [{ id: 1, type: 'RESPONSE', content: 'from-xhr' }]
  }) + '\n\n'
  xhr.readyState = 4
  xhr.emit('load')
  assert.equal(sandbox.states.at(-1).pending, 0)

  // EventSource completion stream.
  const es = new sandbox.window.EventSource('https://chat.deepseek.com/api/v0/chat/completion')
  assert.equal(sandbox.states.at(-1).pending, 1)
  es.emit('message', {
    origin,
    data: JSON.stringify({ p: 'response/fragments', o: 'APPEND', v: [{ id: 2, type: 'RESPONSE', content: 'from-es' }] })
  })
  es.emit('message', {
    origin,
    data: JSON.stringify({ p: 'response', o: 'BATCH', v: [{ p: 'status', o: 'SET', v: 'FINISHED' }] })
  })
  es.close()

  assert.deepEqual(sandbox.ingested.map(item => [item.endpoint, item.rawText]), [
    ['stream', 'from-xhr'],
    ['completion', 'from-es']
  ])
})

test('Mac: raw capture rejects foreign documents, redirects and cross-origin stream events', async () => {
  const other = 'https://example.com'
  assert.equal(createSandbox({ pageOrigin: other }).controller, undefined)
  const redirected = makeFakeResponse({ url: other + '/api/v0/chat/completion', chunks: [sampleStream] })
  let cloned = false
  redirected.clone = () => { cloned = true }
  const s = createSandbox({ fetchImpl: async () => redirected })
  s.controller.configure({ enabled: true })
  assert.equal(await s.window.fetch(completion), redirected)
  assert.equal(cloned, false)
  const xhr = new s.window.XMLHttpRequest()
  xhr.open('POST', completion)
  xhr.send()
  xhr.status = 200
  xhr.readyState = 4
  xhr.responseURL = other + '/api/v0/chat/completion'
  xhr.responseText = sampleStream
  xhr.emit('load')
  const es = new s.window.EventSource(completion)
  es.emit('message', { origin: other, data: sampleStream.slice(6) })
  es.close()
  assert.equal(s.states.at(-1).pending, 0)
  assert.deepEqual(s.ingested, [])
})

test('Mac: history prefetches and redirects for another chat stay out of the current page', async () => {
  const history = origin + '/api/v0/chat/history_messages?chat_session_id='
  const active = history + 'live-chat', other = history + 'other-chat'
  const bodyText = JSON.stringify({ data: { biz_data: { chat_messages: [{ role: 'ASSISTANT', content: 'history reply' }] } } })
  let finalUrl = other
  const s = createSandbox({ fetchImpl: async () => makeFakeResponse({ url: finalUrl, contentType: 'application/json', bodyText }) })
  s.controller.configure({ enabled: true })
  await s.window.fetch(other)
  await s.window.fetch(active)
  await flush()
  assert.deepEqual(s.ingested, [])
  assert.equal(s.states.at(-1).pending, 0)
  finalUrl = active
  await s.window.fetch(active)
  await flush()
  assert.deepEqual(s.ingested.map(r => [r.boundPath, r.rawText]), [['/a/chat/s/live-chat', 'history reply']])
})

test('Mac: only the first home-to-chat transition inherits a reply; sync never crosses pages or origins', async () => {
  const s = createSandbox({ pathname: '/', withInterceptor: false, fetchImpl: async () => makeFakeResponse({ chunks: [sampleStream] }) })
  s.controller.configure({ enabled: true })
  await s.window.fetch(completion)
  await flush()
  s.attachInterceptor()
  s.window.location.pathname = '/a/chat/s/first'
  s.controller.sync()
  s.controller.sync()
  assert.deepEqual(s.ingested.map(r => [r.boundPath, r.rawText]), [['/a/chat/s/first', 'scoped reply']])
  s.attachInterceptor()
  s.window.location.pathname = '/a/chat/s/second'
  s.controller.sync()
  assert.equal(s.ingested.length, 1)
  await s.window.fetch(completion)
  await flush()
  assert.equal(s.ingested.length, 2)
  s.window.location.origin = 'https://example.com'
  const states = s.states.length
  s.attachInterceptor()
  s.controller.sync()
  assert.equal(s.states.length, states)
  assert.equal(s.ingested.length, 2)
})

test('Mac: disabled, navigated and restored documents drop buffered replies and late fetch completions', async () => {
  for (const transition of ['disable', 'switch', 'pagehide']) {
    let resolveLate
    const late = new Promise(resolve => { resolveLate = resolve })
    const response = makeFakeResponse({ chunks: [sampleStream] })
    const s = createSandbox({ withInterceptor: false, fetchImpl: async url => url === completion ? response : late })
    s.controller.configure({ enabled: true })
    await s.window.fetch(completion)
    await flush()
    const pending = s.window.fetch('/api/v0/chat/continue')
    if (transition === 'pagehide') {
      s.pageEvent('pagehide', true)
      s.pageEvent('pageshow', true)
    } else if (transition === 'switch') {
      s.window.location.pathname = '/a/chat/s/other'
      s.controller.sync()
    } else {
      s.controller.configure({ enabled: false })
      s.controller.configure({ enabled: true })
    }
    s.attachInterceptor()
    resolveLate(response)
    await pending
    await flush()
    s.controller.sync()
    assert.equal(s.states.at(-1).pending, 0, transition)
    assert.equal(s.states.at(-1).attached, true, transition)
    assert.deepEqual(s.ingested, [], transition)
  }
})

test('DeepSeekRawLog filters console messages by per-view tag and allowlists metadata only', () => {
  const logger = new DeepSeekRawLog()
  const written = []
  logger.writeLog = entry => written.push(entry)
  assert.equal(logger.consumeConsoleMessage('[deepseek-raw:other] {"event":"captured"}'), false)
  assert.equal(logger.consumeConsoleMessage('plain console log'), false)
  assert.equal(
    logger.consumeConsoleMessage(logger.reportTag + JSON.stringify({
      event: 'captured',
      endpoint: 'completion',
      mime: 'text/event-stream',
      bytes: 120,
      events: 3,
      extracted: 1,
      chars: 42,
      fragments: ['RESPONSE', 'bad-type'],
      paths: ['response/fragments', 'bad path!'],
      secretText: 'should-never-be-logged'
    })),
    true
  )
  assert.deepEqual(written, [{ event: 'captured', endpoint: 'completion', mime: 'text/event-stream', bytes: 120,
    events: 3, extracted: 1, chars: 42, fragments: ['RESPONSE'], paths: ['response/fragments'] }])
})
