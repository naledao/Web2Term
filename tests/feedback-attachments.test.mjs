// Offline only. Both the pre-upload and feedback API use in-memory fakes.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import ts from 'typescript'

function load(path, dependencies = {}) {
  const exports = {}
  const source = readFileSync(new URL(path, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  })
  runInNewContext(outputText, {
    exports, require: name => dependencies[name], Buffer, Uint8Array, URL, AbortSignal, AbortController
  })
  return exports
}

const shared = load('../src/shared/feedback.ts')
const { FeedbackService } = load('../src/main/feedback.ts', {
  '../shared/feedback': shared,
  './multipart-upload': load('../src/main/multipart-upload.ts', { 'node:crypto': { randomBytes } })
})
const backendUrl = 'https://example.invalid'
const context = () => ({
  auth: { backendUrl, status: 'signed-in', user: { publicId: 'owner' } },
  credentials: { backendUrl, accessToken: 'fixture' },
  platform: 'win32', machineId: '', appVersion: '1'
})
const file = {
  uploadId: 'b658ef17-dcdb-4bd7-8442-63bc424f3836',
  accountKey: backendUrl + '|owner', name: '截图.png', mimeType: 'image/png', data: Buffer.from('file-bytes')
}
const id = 'TEST1234567890123456'
const draft = { category: 'bug', content: 'example', attachmentIds: [id] }
const attachment = { name: file.name, size: file.data.length, url: backendUrl + '/image.png' }

test('pre-upload sends the bytes once, reports progress, and submission references only the issued ID', async () => {
  const calls = []
  const service = new FeedbackService(context, async (url, init) => {
    calls.push([url, JSON.parse(init.body)])
    return Response.json({ ...draft, id: 1, email: 'a@example.invalid', appVersion: '1', platform: 'win32',
      status: 0, createdAt: 1, updatedAt: 1, attachments: [attachment] }, { status: 201 })
  })
  const progress = []
  const result = await service.upload(file, async (url, headers, body, report) => {
    assert.equal(url, backendUrl + '/api/v1/feedback/attachments?stream=1')
    assert.equal(headers.Authorization, 'Bearer fixture')
    assert.match(headers['Content-Type'], /^multipart\/form-data; boundary=/)
    assert.match(body.toString(), /name="files"; filename="截图.png"/)
    assert.ok(body.includes(file.data))
    report({ percent: 73 })
    return { status: 200, bodyText: JSON.stringify({ attachments: [{ id }] }) }
  }, event => progress.push(event))
  assert.equal(result.value, id)
  assert.equal(progress[0].uploadId, file.uploadId)
  assert.equal(progress[0].percent, 73)
  assert.equal(calls.length, 0)
  const sent = await service.submit(draft)
  assert.equal(sent.value.attachments[0].url, attachment.url)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0][1].attachmentIds, [id])
  assert.doesNotMatch(JSON.stringify(calls), /file-bytes|截图|image\.png/)
})

test('rejects changed accounts, empty and oversized files, duplicate IDs, and unsafe links', async () => {
  let calls = 0
  const unexpected = () => { calls++; throw Error('Unexpected request') }
  const service = new FeedbackService(context, unexpected)
  for (const patch of [{ accountKey: 'other' }, { data: Buffer.alloc(0) }, { data: Buffer.alloc(shared.FEEDBACK_MAX_FILE_BYTES + 1) }]) {
    assert.equal((await service.upload({ ...file, ...patch }, unexpected, assert.fail)).ok, false)
  }
  assert.equal((await service.submit({ ...draft, attachmentIds: [id, id] })).attachmentsInvalid, true)
  assert.equal(calls, 0)
  assert.equal(shared.feedbackAttachments(undefined).length, 0)
  assert.equal(shared.feedbackAttachments([attachment, { ...attachment, url: 'file:///test' },
    { ...attachment, url: 'javascript:void(0)' }]).length, 1)
})

test('a cancelled upload is aborted and an expired ID signals the draft to offer retry', async () => {
  const service = new FeedbackService(context, async () => Response.json({ code: 'INVALID_FEEDBACK_ATTACHMENT' }, { status: 400 }))
  let signal
  const pending = service.upload(file, async (...args) => {
    signal = args.at(-1)
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(Error('cancelled'))))
  }, assert.fail)
  service.cancelUpload(file.uploadId)
  assert.ok(signal.aborted)
  assert.equal((await pending).ok, false)
  assert.equal((await service.submit(draft)).attachmentsInvalid, true)
})
