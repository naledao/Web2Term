import assert from 'node:assert/strict'
import test from 'node:test'
import { createUploadReader, requestProgress } from '../src/main/upload-response.ts'

const ndjson = 'application/x-ndjson; charset=utf-8'
const encode = event => Buffer.from(JSON.stringify(event) + '\n')

test('multipart and forwarding percentages stay below completion until the result arrives', () => {
  const events = [0, 500, 1000].map(n => requestProgress(n, 1000))
  const reader = createUploadReader(200, ndjson, 4096, event => events.push(event))
  const progress = loaded => encode({ type: 'progress', loaded, total: 800 })
  reader.push(Buffer.concat([progress(0), progress(400), progress(100), progress(800)]))
  assert.deepEqual(events.map(e => e.percent), [0, 25, 50, 74, 98])
  assert.equal(events[1].phase, 'uploading')
  assert.deepEqual(events.at(-1), { phase: 'processing', loaded: 800, total: 800, percent: 98 })
  const attachments = [{ name: '截图.png' }, { name: '附件.txt' }]
  for (const byte of encode({ type: 'done', attachments })) reader.push(Uint8Array.of(byte))
  assert.deepEqual(reader.end(), { status: 200, bodyText: JSON.stringify({ attachments }) })
})

test('avatar done returns the user and late failure retains its status and message', () => {
  const user = { nickname: '小明', avatarUrl: 'https://example.invalid/a.png' }
  const reader = createUploadReader(200, ndjson, 4096, () => {})
  reader.push(encode({ type: 'done', user }))
  assert.deepEqual(JSON.parse(reader.end().bodyText), user)

  const failed = createUploadReader(200, ndjson, 4096, () => {})
  failed.push(encode({ type: 'progress', loaded: 1, total: 1 }))
  failed.push(encode({ type: 'error', status: 502, message: '转存失败' }))
  const result = failed.end()
  assert.equal(result.status, 502)
  assert.equal(JSON.parse(result.bodyText).message, '转存失败')
})

test('legacy JSON and early HTTP failures pass through unchanged', () => {
  for (const status of [200, 401, 413]) {
    const reader = createUploadReader(status, 'application/json', 4096, assert.fail)
    const bodyText = JSON.stringify({ message: '中文', attachments: [] }, null, 2)
    reader.push(Buffer.from(bodyText))
    assert.deepEqual(reader.end(), { status, bodyText })
  }
})

test('incomplete, malformed, conflicting and oversized streams cannot succeed', () => {
  for (const body of [
    '{"type":"progress","loaded":1,"total":1}\n',
    '{"type":"done",',
    '{"type":"done"}\n',
    '{"type":"progress","loaded":-1,"total":1}\n',
    '{"type":"done","attachments":[]}\n{"type":"error","status":502}\n',
    'x'.repeat(257)
  ]) {
    const reader = createUploadReader(200, ndjson, 256, () => {})
    assert.throws(() => {
      reader.push(Buffer.from(body))
      reader.end()
    })
  }
})
