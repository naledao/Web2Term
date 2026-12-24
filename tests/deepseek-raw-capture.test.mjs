// User-run offline checks: fake CDP debugger only, no Electron, browser, network or shell.
// Run: node --experimental-strip-types --test tests/deepseek-raw-capture.test.mjs
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { DeepSeekRawCapture, parseDeepSeekRawBody } from '../src/main/deepseek-raw-capture.ts'

const flush = async (rounds = 12) => {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve()
}

test('parseDeepSeekRawBody reduces SSE patches, relative BATCH ops, continuation deltas, and ignores THINK', () => {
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

  const parsed = parseDeepSeekRawBody(body, 'text/event-stream; charset=utf-8', 'completion', '/a/chat/s/demo', 1234)
  assert.equal(parsed.records.length, 1)
  assert.equal(parsed.records[0].rawText, rawDsml)
  assert.equal(parsed.records[0].rawText.includes('THINK_ONLY_SENTINEL'), false)
  assert.equal(parsed.records[0].messageId, 21)
  assert.equal(parsed.records[0].capturedAt, 1234)
  assert.deepEqual(parsed.fragmentTypes, ['THINK', 'RESPONSE'])
})

test('parseDeepSeekRawBody extracts assistant RESPONSE texts from history_messages JSON', () => {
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
  const parsed = parseDeepSeekRawBody(body, 'application/json', 'history_messages', '/a/chat/s/abc', 5000)
  assert.deepEqual(parsed.records, [{
    endpoint: 'history_messages',
    boundPath: '/a/chat/s/abc',
    capturedAt: 5000,
    messageId: 2,
    rawText: "curl.exe --noproxy '*'"
  }])
})

test('DeepSeekRawCapture reads XHR and renamed SSE responses via CDP and replays after reinjection', async () => {
  const executed = []
  const emitter = new EventEmitter()
  let attached = false
  const bodies = new Map()
  const dbg = Object.assign(emitter, {
    isAttached: () => attached,
    attach: () => { attached = true },
    detach: () => { attached = false },
    sendCommand: async (method, params) => {
      if (method === 'Network.enable') return {}
      if (method === 'Network.getResponseBody') return bodies.get(params.requestId)
      throw new Error(`Unexpected command ${method}`)
    }
  })
  let page = 'https://chat.deepseek.com/a/chat/s/live-chat'
  const contents = {
    debugger: dbg,
    isDestroyed: () => false,
    getURL: () => page,
    executeJavaScript: async (code) => { executed.push(code); return true }
  }
  const capture = new DeepSeekRawCapture()
  assert.equal(capture.attach(contents), true)
  assert.equal(capture.isAttached(contents), true)

  // Simulate XHR streaming on a renamed endpoint (never touches window.fetch).
  const sseBody = 'data: ' + JSON.stringify({
    p: 'response/fragments',
    o: 'APPEND',
    v: [{ id: 1, type: 'RESPONSE', content: "<｜DSML｜parameter name=\"command\" string=\"true\">curl.exe --noproxy '*'</｜DSML｜parameter>" }]
  }) + '\n\n'
  bodies.set('req-1', { body: Buffer.from(sseBody, 'utf8').toString('base64'), base64Encoded: true })
  emitter.emit('message', {}, 'Network.requestWillBeSent', {
    requestId: 'req-1',
    type: 'XHR',
    request: { url: 'https://chat.deepseek.com/api/v0/chat/custom_stream_v2' }
  })
  emitter.emit('message', {}, 'Network.responseReceived', {
    requestId: 'req-1',
    response: { status: 200, mimeType: 'text/event-stream' }
  })
  emitter.emit('message', {}, 'Network.loadingFinished', { requestId: 'req-1', encodedDataLength: sseBody.length })
  await flush()

  // Unrelated origin must be ignored.
  emitter.emit('message', {}, 'Network.requestWillBeSent', {
    requestId: 'req-2',
    type: 'Fetch',
    request: { url: 'https://example.com/api/v0/chat/completion' }
  })
  emitter.emit('message', {}, 'Network.responseReceived', {
    requestId: 'req-2',
    response: { status: 200, mimeType: 'text/event-stream' }
  })
  emitter.emit('message', {}, 'Network.loadingFinished', { requestId: 'req-2', encodedDataLength: 10 })
  await flush()

  const ingested = executed.filter(line => line.includes('ingestDeepSeekRawReplies'))
  assert.equal(ingested.length, 1)
  assert.ok(ingested[0].includes("curl.exe --noproxy '*'"))
  assert.ok(ingested[0].includes('"endpoint":"stream"'))

  // Replay after did-finish-load reinjection re-delivers buffered raw records.
  executed.length = 0
  capture.syncToPage()
  assert.ok(executed.some(line => line.includes('updateDeepSeekRawState')))
  assert.ok(executed.some(line => line.includes('ingestDeepSeekRawReplies') && line.includes("curl.exe --noproxy '*'")))

  // A navigation away from the provider must not receive a buffered reply, even on the same path.
  executed.length = 0
  page = 'https://example.com/a/chat/s/live-chat'
  capture.syncToPage()
  assert.equal(executed.length, 0)
  capture.detach()
  assert.equal(capture.isAttached(contents), false)
  page = 'https://chat.deepseek.com/a/chat/s/another-chat'
  capture.attach(contents)
  capture.syncToPage()
  assert.equal(executed.some(line => line.includes('ingestDeepSeekRawReplies')), false)
  capture.detach()
})
