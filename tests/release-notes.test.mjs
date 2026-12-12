// User-run only: node --test tests/release-notes.test.mjs
// Mocked fetch and renderer callbacks; no Electron, UI automation, or live backend.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Script, createContext } from 'node:vm'
import { test } from 'node:test'
import ts from 'typescript'

function load(path, dependencies = {}, platform = 'darwin') {
  const exports = {}
  new Script(ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText).runInNewContext({ exports, Buffer, AbortController, AbortSignal, URL, URLSearchParams, TextEncoder, fetch,
    process: { platform }, require: name => dependencies[name] ?? {} })
  return exports
}
const urls = load('../src/shared/backend-url.ts')
const platforms = load('../src/shared/release-notes.ts')
const publicService = platform => load('../src/main/release-notes.ts', { '../shared/backend-url': urls, '../shared/release-notes': platforms }, platform).ReleaseNotesService
const ReleaseNotesService = publicService('darwin')
const sharedAdmin = load('../src/shared/admin.ts', { './release-notes': platforms })
const { AdminService } = load('../src/main/admin.ts', { '../shared/admin': sharedAdmin, '../shared/release-notes': platforms })
const MACHINE = 'f15f800e-0123-4123-8123-123456789abc'
const BASE = 'https://example.invalid/backend'
const SOURCE = `0:${BASE}`
const note = (id = '1', read = false) => ({ id, version: '0.1.190', title: '更新说明', publishedAt: 1793145600000, isRead: read, readAt: read ? 1793145600010 : null })
const page = (items = [note()], unreadCount = 1) => ({ items, total: items.length, unreadCount, limit: 20, offset: 0 })
const response = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
const plain = value => JSON.parse(JSON.stringify(value))
function fixture(request) {
  const state = { backendUrl: BASE, machineId: MACHINE.toUpperCase() }
  return { state, service: new ReleaseNotesService(() => state, request) }
}

test('public API preserves proxy prefix, omits credentials, and marks only on explicit read', async () => {
  const calls = []
  const { service } = fixture(async (url, options) => {
    calls.push({ url, options })
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'manual')
    assert.equal(options.headers.Authorization, undefined)
    if (calls.length === 1) return response(page([{ ...note(), id: 1 }]))
    if (calls.length === 2) return response({ ...note(), id: 1, contentHtml: '<p>更新正文</p>' })
    assert.equal(options.headers['Content-Type'], 'application/json')
    assert.deepEqual(JSON.parse(options.body), { machineId: MACHINE })
    return response({ id: 1, machineId: MACHINE, isRead: true, readAt: 1793145600010 })
  })
  const list = await service.list({ platform: 'windows' })
  assert.equal(list.ok, true)
  assert.equal(list.value.items[0].id, '1')
  assert.equal(list.value.items[0].platform, 'all')
  assert.equal(calls[0].url, `${BASE}/api/v1/release-notes?machineId=${MACHINE}&limit=20&offset=0&platform=macos`)
  const detail = await service.detail({ id: '1', source: list.source, platform: 'all' })
  assert.equal(calls[1].url, `${BASE}/api/v1/release-notes/1?machineId=${MACHINE}&platform=macos`)
  assert.equal(detail.value.platform, 'all')
  assert.equal(detail.value.contentHtml, '<p>更新正文</p>')
  assert.equal(calls.length, 2)
  assert.ok(calls.every(call => call.options.method === 'GET'))
  const read = await service.markRead({ id: '1', source: list.source, platform: 'windows' })
  assert.equal(read.ok, true)
  assert.equal(calls[2].url, `${BASE}/api/v1/release-notes/1/read?platform=macos`)
  assert.equal(calls[2].options.method, 'POST')
})

test('read-all posts the machine once, validates the reply and explains a backend without the endpoint', async () => {
  const calls = []
  const { service } = fixture(async (url, options) => {
    calls.push({ url, options })
    assert.equal(options.credentials, 'omit')
    assert.deepEqual(JSON.parse(options.body), { machineId: MACHINE })
    return response({ machineId: MACHINE, markedCount: 3, readAt: 1793145600020 })
  })
  const result = await service.markAllRead({ source: SOURCE, platform: 'all' })
  assert.deepEqual(plain(result), { ok: true, source: SOURCE, value: { markedCount: 3, readAt: 1793145600020 } })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, `${BASE}/api/v1/release-notes/read-all?platform=macos`)
  assert.equal(calls[0].options.method, 'POST')
  assert.equal((await service.markAllRead({ source: 'old-backend' })).ok, false)
  assert.equal(calls.length, 1)
  for (const bad of [{ machineId: 'other', markedCount: 1, readAt: 1 }, { machineId: MACHINE, markedCount: -1, readAt: 1 }, { machineId: MACHINE, markedCount: 1 }]) {
    const { service: invalid } = fixture(async () => response(bad))
    assert.equal((await invalid.markAllRead({ source: SOURCE })).ok, false)
  }
  const { service: old } = fixture(async () => new Response('', { status: 404 }))
  assert.match((await old.markAllRead({ source: SOURCE })).message, /一键已读/u)
})

test('same-version notes: Mac paging and read-all include shared notes but exclude Windows and other machines', async () => {
  const rows = ['windows', 'macos', 'all'].map((platform, index) => ({ ...note(String(index + 1)), platform }))
  const reads = new Set()
  const request = async (url, options) => {
    const { pathname, searchParams } = new URL(url)
    const platform = searchParams.get('platform')
    const machineId = options.method === 'POST' ? JSON.parse(options.body).machineId : searchParams.get('machineId')
    const visible = rows.filter(row => row.platform === platform || row.platform === 'all')
    const key = row => `${machineId}:${row.id}`
    const unread = visible.filter(row => !reads.has(key(row)))
    if (pathname.endsWith('/read-all')) {
      for (const row of unread) reads.add(key(row))
      return response({ machineId, markedCount: unread.length, readAt: 1793145600010 })
    }
    const limit = Number(searchParams.get('limit')), offset = Number(searchParams.get('offset'))
    const items = visible.slice(offset, offset + limit).map(row => ({ ...note(row.id, reads.has(key(row))), platform: row.platform }))
    return response({ items, limit, offset, total: visible.length, unreadCount: unread.length })
  }
  const { service: mac } = fixture(request)
  const badge = await mac.list({ limit: 1 })
  assert.equal(badge.value.total, 2)
  assert.equal(badge.value.unreadCount, 2)
  assert.equal(badge.value.items[0].platform, 'macos')
  // Mark all while the second page is still unloaded.
  assert.equal((await mac.markAllRead({ source: badge.source })).value.markedCount, 2)
  const next = await mac.list({ limit: 1, offset: 1 })
  assert.equal(next.value.unreadCount, 0)
  assert.equal(next.value.items[0].platform, 'all')
  assert.equal(next.value.items[0].isRead, true)
  const WindowsService = publicService('win32')
  const windows = new WindowsService(() => ({ backendUrl: BASE, machineId: MACHINE }), request)
  const sameMachine = await windows.list()
  assert.deepEqual(plain(sameMachine.value.items.map(row => [row.id, row.platform, row.isRead])), [['1', 'windows', false], ['3', 'all', true]])
  assert.equal(sameMachine.value.unreadCount, 1)
  const other = new ReleaseNotesService(() => ({ backendUrl: BASE, machineId: 'f15f800e-0123-4123-8123-123456789def' }), request)
  assert.equal((await other.list()).value.unreadCount, 2)
})

test('Mac rejects a mixed page and never displays or marks an invalid detail', async () => {
  for (const platform of ['windows', 'darwin', 'linux', '', null, 1]) {
    const invalid = { ...note('2'), platform }
    const calls = []
    const { service } = fixture(async (url, options) => {
      calls.push(options.method)
      return response(new URL(url).pathname.endsWith('/2') ? { ...invalid, contentHtml: '<p>不可见</p>' }
        : page([{ ...note(), platform: 'macos' }, invalid], 2))
    })
    const list = await service.list()
    assert.equal(list.ok, false)
    const f = renderer({ getReleaseNote: input => service.detail(input), markReleaseNoteRead: input => service.markRead(input) })
    await f.selectNote({ ...note('2'), platform: 'all' }, SOURCE)
    assert.equal(f.ctx.detail, null)
    assert.match(f.ctx.detailError, /响应格式异常/u)
    assert.deepEqual(calls, ['GET', 'GET'])
  }
})

test('cross-platform detail and single-read 404s stay errors without an unscoped retry', async () => {
  const calls = []
  const { service } = fixture(async url => { calls.push(url); return new Response('', { status: 404 }) })
  const input = { id: '1', source: SOURCE, platform: 'windows' }
  assert.match((await service.detail(input)).message, /不存在/u)
  assert.match((await service.markRead(input)).message, /不存在/u)
  assert.deepEqual(calls, [`${BASE}/api/v1/release-notes/1?machineId=${MACHINE}&platform=macos`, `${BASE}/api/v1/release-notes/1/read?platform=macos`])
})

test('empty settings, invalid pagination, IDs and stale sources do not make requests', async () => {
  let calls = 0
  const { service, state } = fixture(async () => { calls++; throw new Error('unexpected request') })
  for (const input of [{ limit: 0 }, { limit: 101 }, { offset: -1 }, { offset: 1.5 }]) assert.equal((await service.list(input)).ok, false)
  for (const id of ['../1', '0', '01', '9223372036854775808']) assert.equal((await service.detail({ id, source: SOURCE })).ok, false)
  assert.equal((await service.markRead({ id: '1', source: 'old-backend' })).ok, false)
  state.backendUrl = ''
  assert.equal((await service.list()).ok, false)
  state.backendUrl = BASE; state.machineId = ''
  assert.equal((await service.list()).ok, false)
  assert.equal(calls, 0)
})

test('redirect and server error bodies are not exposed or followed', async () => {
  for (const status of [302, 404, 429, 500]) {
    let count = 0
    const { service } = fixture(async () => { count++; return new Response('private upstream body', { status, headers: { Location: 'https://other.invalid' } }) })
    const result = await service.list()
    assert.equal(result.ok, false)
    assert.ok(!result.message.includes('private upstream body'))
    assert.equal(count, 1)
  }
  const { service } = fixture(async () => { throw new Error('private transport detail') })
  assert.ok(!(await service.list()).message.includes('private transport detail'))
})

test('response validation rejects invalid timestamps, unsafe numeric IDs, malformed HTML and oversized bodies', async () => {
  for (const bad of [{ ...note(), publishedAt: 9007199254740991 }, { ...note(), id: 9007199254740992 }, { ...note(), isRead: true }, { ...note(), readAt: 'yesterday' }]) {
    const { service } = fixture(async () => response(page([bad])))
    assert.equal((await service.list()).ok, false)
  }
  for (const contentHtml of [null, '中'.repeat(400000)]) {
    const { service } = fixture(async () => response({ ...note(), contentHtml }))
    assert.equal((await service.detail({ id: '1', source: SOURCE })).ok, false)
  }
  const { service } = fixture(async () => new Response(' '.repeat(8 * 1024 * 1024 + 1)))
  assert.equal((await service.list()).ok, false)
})

test('a backend switch aborts pending requests and rejects old content even if a transport ignores abort', async () => {
  let resolve, signal
  const { service, state } = fixture(async (_url, options) => {
    signal = options.signal
    return new Promise(done => { resolve = done })
  })
  const pending = service.list()
  state.backendUrl = 'https://new.invalid'
  service.invalidate()
  assert.equal(signal.aborted, true)
  resolve(response(page()))
  assert.equal((await pending).ok, false)
  assert.equal((await service.detail({ id: '1', source: SOURCE })).ok, false)
})

const rendererPath = '../src/renderer/src/components/ReleaseNotes.tsx'
const rendererFile = ts.createSourceFile(rendererPath, readFileSync(new URL(rendererPath, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
function actual(name, context, file = rendererFile) {
  function find(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(file) === name) return node.initializer
    return ts.forEachChild(node, find)
  }
  const initializer = find(file)
  assert.ok(initializer, name)
  return new Script(ts.transpileModule('(' + initializer.getText(file) + ')', { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText).runInContext(context)
}
function renderer(api) {
  const ctx = createContext({
    alive: { current: true }, visible: { current: true }, epoch: { current: 0 }, listRequest: { current: 0 }, detailRequest: { current: 0 },
    readAttempts: { current: new Set() }, inFlightReads: { current: new Set() }, confirmedReads: { current: new Map() }, readRevision: { current: 0 },
    readAllBefore: { current: new Map() }, readingAll: false, readAllError: '',
    catalog: { items: [note()], total: 1, offset: 1, source: SOURCE }, detail: { note: { ...note(), contentHtml: '<p>内容</p>' }, source: SOURCE },
    readError: null, reading: null, badgeRefreshes: 0,
    window: { api }, useCallback: fn => fn,
    EMPTY: { items: [], total: 0, offset: 0, source: '' }, select() {},
    refreshBadge() { ctx.badgeRefreshes++; return Promise.resolve() },
    setUnread(value) { ctx.unread = value }, setLoading() {}, setListError() {}, setSelected() {}, setDetailError(value) { ctx.detailError = value }, setDetailLoading() {}, setFrameError() {},
    setReading(value) { ctx.reading = typeof value === 'function' ? value(ctx.reading) : value },
    setReadError(value) { ctx.readError = value },
    setReadingAll(value) { ctx.readingAll = value }, setReadAllError(value) { ctx.readAllError = value },
    setDetail(value) { ctx.detail = typeof value === 'function' ? value(ctx.detail) : value },
    setCatalog(value) { ctx.catalog = typeof value === 'function' ? value(ctx.catalog) : value }
  })
  ctx.compareReleaseNotes = actual('compareReleaseNotes', ctx)
  return { ctx, markRead: actual('markRead', ctx), markAllRead: () => actual('markAllRead', ctx)(), loadPage: actual('loadPage', ctx), selectNote: actual('select', ctx) }
}

test('same-version entries remain independently selectable and readable by ID', async () => {
  const items = [{ ...note('1'), platform: 'macos' }, { ...note('2'), platform: 'all' }]
  const writes = []
  const f = renderer({
    async listReleaseNotes() { return { ok: true, source: SOURCE, value: page(items, 2) } },
    async getReleaseNote({ id }) { return { ok: true, source: SOURCE, value: { ...items.find(item => item.id === id), contentHtml: '<p>正文</p>' } } },
    async markReleaseNoteRead({ id }) { writes.push(id); return { ok: true, source: SOURCE, value: { id, readAt: 1793145600010 } } }
  })
  await f.loadPage()
  assert.equal(f.ctx.unread, 2)
  assert.deepEqual(plain(f.ctx.catalog.items), items)
  await f.selectNote(items[1], SOURCE)
  assert.deepEqual(writes, [])
  await f.markRead(f.ctx.detail)
  assert.deepEqual(writes, ['2'])
  assert.deepEqual(plain(f.ctx.catalog.items.map(item => item.isRead)), [false, true])
})

test('loading a catalog does not mark a note; displaying it saves once and retains unread state on failure until retry', async () => {
  let writes = 0
  const f = renderer({
    async listReleaseNotes() { return { ok: true, source: SOURCE, value: page() } },
    async markReleaseNoteRead() { writes++; return writes === 1 ? { ok: false, source: SOURCE, message: '保存失败' } : { ok: true, source: SOURCE, value: { id: '1', readAt: 1793145600010 } } }
  })
  await f.loadPage({ offset: 0, source: SOURCE })
  assert.equal(writes, 0)
  const target = f.ctx.detail
  await f.markRead(target)
  assert.equal(f.ctx.catalog.items[0].isRead, false)
  assert.equal(f.ctx.readError.message, '保存失败')
  await f.markRead(target)
  assert.equal(writes, 1)
  await f.markRead(target, true)
  assert.equal(writes, 2)
  assert.equal(f.ctx.catalog.items[0].isRead, true)
  assert.equal(f.ctx.detail.note.isRead, true)
  assert.equal(f.ctx.badgeRefreshes, 1)
})

test('late list data cannot undo a confirmed read and late read cannot replace a newly selected detail', async () => {
  let resolveList
  const f = renderer({
    listReleaseNotes: () => new Promise(resolve => { resolveList = resolve }),
    async markReleaseNoteRead() { return { ok: true, source: SOURCE, value: { id: '1', readAt: 1793145600010 } } }
  })
  const target = f.ctx.detail
  const pending = f.loadPage({ offset: 0, source: SOURCE })
  f.ctx.detail = { note: { ...note('2'), contentHtml: '<p>另一个版本</p>' }, source: SOURCE }
  await f.markRead(target)
  assert.equal(f.ctx.detail.note.id, '2')
  resolveList({ ok: true, source: SOURCE, value: page() })
  await pending
  assert.equal(f.ctx.catalog.items[0].isRead, true)
  assert.equal(f.ctx.catalog.items[0].readAt, 1793145600010)
})

test('reselecting a version after a failed read allows a fresh display attempt without duplicating an in-flight write', async () => {
  let writes = 0, finishRead
  const f = renderer({
    async getReleaseNote() { return { ok: true, source: SOURCE, value: { ...note(), contentHtml: '<p>内容</p>' } } },
    markReleaseNoteRead() {
      writes++
      return writes === 1 ? Promise.resolve({ ok: false, source: SOURCE, message: '保存失败' }) : new Promise(resolve => { finishRead = resolve })
    }
  })
  await f.markRead(f.ctx.detail)
  await f.selectNote(note(), SOURCE)
  assert.equal(writes, 1)
  const pending = f.markRead(f.ctx.detail)
  await f.markRead(f.ctx.detail, true)
  assert.equal(writes, 2)
  finishRead({ ok: true, source: SOURCE, value: { id: '1', readAt: 1793145600010 } })
  await pending
  assert.equal(f.ctx.detail.note.isRead, true)
})

test('already-read, closed and invalidated views never apply a read result', async () => {
  let resolveRead, writes = 0
  const f = renderer({ markReleaseNoteRead: () => { writes++; return new Promise(resolve => { resolveRead = resolve }) } })
  const original = plain(f.ctx.catalog)
  await f.markRead({ ...f.ctx.detail, note: { ...f.ctx.detail.note, isRead: true } })
  f.ctx.visible.current = false
  await f.markRead(f.ctx.detail)
  assert.equal(writes, 0)
  f.ctx.visible.current = true
  const pending = f.markRead(f.ctx.detail)
  f.ctx.epoch.current++
  resolveRead({ ok: true, source: SOURCE, value: { id: '1', readAt: 1793145600010 } })
  await pending
  assert.deepEqual(plain(f.ctx.catalog), original)
  assert.equal(f.ctx.badgeRefreshes, 0)
})

test('read-all marks loaded notes and the open detail, and later stale pages stay read', async () => {
  let resolveList, writes = 0
  const later = { ...note('2'), publishedAt: 1793145600030 }
  const f = renderer({
    async markAllReleaseNotesRead(request) { writes++; assert.equal(request.source, SOURCE); return { ok: true, source: SOURCE, value: { markedCount: 1, readAt: 1793145600020 } } },
    listReleaseNotes: () => new Promise(resolve => { resolveList = resolve })
  })
  await f.markAllRead()
  assert.equal(writes, 1)
  assert.equal(f.ctx.catalog.items[0].isRead, true)
  assert.equal(f.ctx.catalog.items[0].readAt, 1793145600020)
  assert.equal(f.ctx.detail.note.isRead, true)
  assert.equal(f.ctx.readingAll, false)
  assert.equal(f.ctx.badgeRefreshes, 1)
  const pending = f.loadPage({ offset: 1, source: SOURCE })
  resolveList({ ok: true, source: SOURCE, value: { ...page([note('3'), later], 2), offset: 1 } })
  await pending
  const byId = Object.fromEntries(f.ctx.catalog.items.map(item => [item.id, item]))
  assert.equal(byId['3'].isRead, true)
  assert.equal(byId['2'].isRead, false)
})

test('a failed or invalidated read-all leaves notes unread', async () => {
  let resolveRead
  const failed = renderer({ async markAllReleaseNotesRead() { return { ok: false, source: SOURCE, message: '服务暂时不可用' } } })
  await failed.markAllRead()
  assert.equal(failed.ctx.readAllError, '服务暂时不可用')
  assert.equal(failed.ctx.catalog.items[0].isRead, false)
  assert.equal(failed.ctx.readAllBefore.current.size, 0)
  const f = renderer({ markAllReleaseNotesRead: () => new Promise(resolve => { resolveRead = resolve }) })
  const original = plain(f.ctx.catalog)
  const pending = f.markAllRead()
  f.ctx.epoch.current++
  resolveRead({ ok: true, source: SOURCE, value: { markedCount: 1, readAt: 1793145600020 } })
  await pending
  assert.deepEqual(plain(f.ctx.catalog), original)
  assert.equal(f.ctx.badgeRefreshes, 0)
})

const adminNote = { id: 1, version: '1.2.3', title: '新功能', platform: 'windows', status: 1, publishedAt: 1000,
  createdAt: 900, updatedAt: 1000, contentHtml: '<p>更新</p>', readCount: 1 }
const adminFixture = request => new AdminService(() => ({ backendUrl: BASE, accessToken: 'mock' }), request)

test('admin distinguishes no platform filter from exact all, and combines each platform with status', async () => {
  const calls = []
  const service = adminFixture(async url => {
    const params = new URL(url).searchParams
    calls.push([params.get('platform'), params.get('status')])
    const item = { ...adminNote, platform: params.get('platform') ?? undefined }
    return response({ items: [item], total: 1, limit: 20, offset: 0, machineCount: 1 })
  })
  assert.equal((await service.listReleaseNotes()).value.items[0].platform, 'all')
  for (const platform of ['windows', 'macos', 'all']) {
    const result = await service.listReleaseNotes({ platform, status: 1 })
    assert.equal(result.value.items[0].platform, platform)
  }
  assert.equal((await service.listReleaseNotes({ platform: 'darwin' })).ok, false)
  assert.deepEqual(calls, [[null, null], ['windows', '1'], ['macos', '1'], ['all', '1']])
  const unfiltered = adminFixture(async () => response({ items: [adminNote], total: 1, limit: 20, offset: 0 }))
  assert.match((await unfiltered.listReleaseNotes({ platform: 'macos' })).message, /未按平台筛选/u)
})

test('admin creates Mac notes and quick changes preserve the latest detail platform in JSON only', async () => {
  const writes = []
  const service = adminFixture(async (url, options) => {
    if (options.method === 'GET') return response(adminNote)
    const data = JSON.parse(options.body)
    writes.push([options.method, url, data.platform, data.status])
    return response({ ...adminNote, ...data }, options.method === 'POST' ? 201 : 200)
  })
  const path = '../src/renderer/src/components/admin/AdminReleaseNotes.tsx'
  const file = ts.createSourceFile(path, readFileSync(new URL(path, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const ctx = createContext({
    ...platforms, busy: null, editing: null, alive: { current: true }, detailRequest: { current: 0 }, appVersion: '1.2.3',
    window: { api: { getAdminReleaseNote: id => service.getReleaseNote(id), updateAdminReleaseNote: input => service.updateReleaseNote(input) } },
    confirmDiscard: () => true, setDraft(draft) { ctx.draft = draft }, setOpeningId() {}, setEditing() {}, setBaseline() {},
    setDetailLoading() {}, resetMessages() {}, setBusy() {}, setListNotice() {}, refreshList() {}, setListError(error) { assert.equal(error, '') }
  })
  for (const name of ['TEMPLATE', 'openNew', 'fromLocalInput', 'inputOf', 'sameDraft', 'quickStatus']) ctx[name] = actual(name, ctx, file)
  ctx.openNew()
  const input = ctx.inputOf(ctx.draft)
  assert.equal(input.platform, 'macos')
  assert.equal(ctx.sameDraft(ctx.draft, { ...ctx.draft, platform: 'all' }), false)
  assert.equal((await service.createReleaseNote(input)).value.platform, 'macos')
  for (const platform of [undefined, null, 'darwin', 'unknown']) {
    assert.equal((await service.createReleaseNote({ ...input, platform })).ok, false)
  }
  const staleRow = { ...adminNote, id: '1', platform: 'all' }
  await ctx.quickStatus(staleRow, 2)
  await ctx.quickStatus(staleRow, 1)
  const api = `${BASE}/api/v1/admin/release-notes`
  assert.deepEqual(writes, [['POST', api, 'macos', 0], ['PUT', `${api}/1`, 'windows', 2], ['PUT', `${api}/1`, 'windows', 1]])
})

test('admin overview keeps same-version reach by ID and rejects unknown platforms', async () => {
  const noteReach = [adminNote, { ...adminNote, id: 2, platform: 'macos' }, { ...adminNote, id: 3, platform: undefined }]
  const service = adminFixture(async () => response({
    users: { total: 1, new7d: 1, online7d: 1, disabled: 0, admins: 1 }, feedback: { pending: 0, inProgress: 0, new7d: 0, total: 0 },
    releaseNotes: { published: 3, scheduled: 0, drafts: 0, offline: 0 }, machines: { total: 1, read7d: 1, read30d: 1, dailyNew: [], noteReach }
  }))
  const result = await service.getStats()
  assert.deepEqual(plain(result.value.machines.noteReach.map(row => [row.id, row.platform])), [['1', 'windows'], ['2', 'macos'], ['3', 'all']])
  noteReach[2].platform = 'unknown'
  assert.equal((await service.getStats()).ok, false)
})

test('release-note IPC rejects embedded frames and other windows before dispatch', async () => {
  const path = '../src/main/index.ts'
  const file = ts.createSourceFile(path, readFileSync(new URL(path, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
  let guard
  const callbacks = []
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'isManagerEvent') guard = node
    if (ts.isCallExpression(node) && node.expression.getText(file) === 'ipcMain.handle' &&
      ['IpcChannels.releaseNotesList', 'IpcChannels.releaseNotesDetail', 'IpcChannels.releaseNotesRead', 'IpcChannels.releaseNotesReadAll'].includes(node.arguments[0]?.getText(file))) callbacks.push(node.arguments[1])
    ts.forEachChild(node, visit)
  }
  visit(file)
  assert.ok(guard)
  assert.equal(callbacks.length, 4)
  const mainFrame = {}, webContents = { mainFrame }, otherFrame = {}
  let dispatched = 0
  const context = createContext({ managerWindow: { isDestroyed: () => false, webContents }, deniedReleaseNotes: { ok: false },
    releaseNotes: { list() { dispatched++; return { ok: true } }, detail() { dispatched++; return { ok: true } }, markRead() { dispatched++; return { ok: true } }, markAllRead() { dispatched++; return { ok: true } } } })
  const evaluate = source => new Script(ts.transpileModule('(' + source + ')', { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText).runInContext(context)
  context.isManagerEvent = evaluate(guard.getText(file))
  for (const node of callbacks) {
    const callback = evaluate(node.getText(file))
    assert.equal((await callback({ sender: webContents, senderFrame: otherFrame }, {})).ok, false)
    assert.equal((await callback({ sender: { mainFrame }, senderFrame: mainFrame }, {})).ok, false)
    assert.equal((await callback({ sender: webContents, senderFrame: mainFrame }, {})).ok, true)
  }
  assert.equal(dispatched, callbacks.length)
})
