// Offline unit tests: node --test tests/online-machines-admin.test.mjs
// Uses mocked fetch and AST-extracted IPC guards; no Electron, network, or real user data.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Script, createContext } from 'node:vm'
import { test } from 'node:test'
import ts from 'typescript'

function load(path, dependencies = {}) {
  const exports = {}
  new Script(ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText).runInNewContext({
    exports, Buffer, AbortController, AbortSignal, URL, URLSearchParams, TextEncoder, fetch,
    require: name => dependencies[name] ?? {}
  })
  return exports
}

const releaseNotesShared = load('../src/shared/release-notes.ts')
const feedbackShared = load('../src/shared/feedback.ts')
const deepSeekShared = load('../src/shared/deepseek-model.ts')
const adminShared = load('../src/shared/admin.ts', { './release-notes': releaseNotesShared })
const deps = {
  '../shared/release-notes': releaseNotesShared,
  '../shared/feedback': feedbackShared,
  '../shared/deepseek-model': deepSeekShared,
  '../shared/admin': adminShared,
  '../../../../shared/admin': adminShared
}
const { AdminService } = load('../src/main/admin.ts', deps)
const { desktopPresenceOs } = load('../src/main/desktop-presence.ts', { '../shared/backend-url': {}, './software-network': {} })
const utils = load('../src/renderer/src/components/admin/online-machines-utils.ts', deps)

const BASE = 'https://example.invalid/backend'
const plain = value => JSON.parse(JSON.stringify(value))
const jsonResponse = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'Content-Type': 'application/json' }
})

test('listOnlineMachines builds query params and parses full and compact responses', async () => {
  assert.equal(desktopPresenceOs('win32'), 'windows')
  assert.equal(desktopPresenceOs('darwin'), 'macos')
  assert.equal(desktopPresenceOs('linux'), 'unknown')
  const calls = []
  const sampleItem = {
    id: 42,
    sampledAt: 1793145600000,
    onlineCount: 2,
    deviceIds: ['aaaa-1111', 'bbbb-2222'],
    deviceOs: { 'AAAA-1111': 'windows', 'bbbb-2222': 'macos' },
    osCounts: { windows: 1, macos: 1, unknown: 0 },
    source: 'auto',
    createdAt: 1793145600123
  }
  const admin = new AdminService(
    () => ({ backendUrl: BASE, accessToken: 'tok' }),
    async (url, options) => {
      calls.push({ url, method: options.method, auth: options.headers.Authorization })
      const parsed = new URL(url)
      const include = parsed.searchParams.get('includeDeviceIds') === '1'
      return jsonResponse({
        currentOnline: 2,
        currentDeviceIds: ['aaaa-1111', 'bbbb-2222'],
        currentDeviceOs: { 'aaaa-1111': 'windows', 'bbbb-2222': 'macos' },
        currentOsCounts: { windows: 1, macos: 1, unknown: 0 },
        intervalMinutes: 30,
        nextSampleAt: 1793147400000,
        serverNow: 1793145605000,
        summary: { count: 1, peak: 2, peakAt: 1793145600000, min: 2, avg: 2 },
        items: [include ? sampleItem : { id: 42, sampledAt: 1793145600000, onlineCount: 2, osCounts: { windows: 1, macos: 1, unknown: 0 }, source: 'auto', createdAt: 1793145600123 }],
        total: 1,
        limit: Number(parsed.searchParams.get('limit')),
        offset: Number(parsed.searchParams.get('offset'))
      })
    }
  )

  const full = await admin.listOnlineMachines({
    from: 1000, to: 2000000000000, source: 'manual', q: 'AbCd-12', limit: 50, offset: 0, includeDeviceIds: true
  })
  assert.equal(full.ok, true)
  assert.equal(calls[0].method, 'GET')
  assert.equal(calls[0].auth, 'Bearer tok')
  const url0 = new URL(calls[0].url)
  assert.equal(url0.pathname, '/backend/api/v1/admin/online-machines')
  assert.equal(url0.searchParams.get('limit'), '50')
  assert.equal(url0.searchParams.get('offset'), '0')
  assert.equal(url0.searchParams.get('includeDeviceIds'), '1')
  assert.equal(url0.searchParams.get('source'), 'manual')
  assert.equal(url0.searchParams.get('q'), 'AbCd-12')
  assert.equal(url0.searchParams.get('from'), '1000')
  assert.equal(url0.searchParams.get('to'), '2000000000000')
  assert.equal(full.value.items[0].id, '42')
  assert.deepEqual(plain(full.value.items[0].deviceIds), ['aaaa-1111', 'bbbb-2222'])
  assert.deepEqual(plain(full.value.items[0].deviceOs), { 'aaaa-1111': 'windows', 'bbbb-2222': 'macos' })
  assert.deepEqual(plain(full.value.items[0].osCounts), { windows: 1, macos: 1, unknown: 0 })
  assert.deepEqual(plain(full.value.currentOsCounts), { windows: 1, macos: 1, unknown: 0 })

  const compact = await admin.listOnlineMachines({ source: 'all', limit: 5000, offset: 0, includeDeviceIds: false })
  assert.equal(compact.ok, true)
  const url1 = new URL(calls[1].url)
  assert.equal(url1.searchParams.get('includeDeviceIds'), '0')
  assert.equal(url1.searchParams.get('source'), null)
  assert.equal(url1.searchParams.get('limit'), '5000')
  assert.equal(compact.value.items[0].deviceIds, undefined)
  assert.equal(compact.value.items[0].deviceOs, undefined)
  assert.deepEqual(plain(compact.value.items[0].osCounts), { windows: 1, macos: 1, unknown: 0 })

  // Pre-upgrade backend responses without OS fields remain accepted.
  const legacyAdmin = new AdminService(
    () => ({ backendUrl: BASE, accessToken: 'tok' }),
    async () => jsonResponse({
      currentOnline: 1,
      currentDeviceIds: ['aaaa-1111'],
      intervalMinutes: 30,
      nextSampleAt: 1793147400000,
      serverNow: 1793145605000,
      summary: { count: 1, peak: 1, peakAt: 1793145600000, min: 1, avg: 1 },
      items: [{ id: 1, sampledAt: 1793145600000, onlineCount: 1, deviceIds: ['aaaa-1111'], source: 'auto', createdAt: 1793145600000 }],
      total: 1, limit: 50, offset: 0
    })
  )
  const legacyRes = await legacyAdmin.listOnlineMachines({ limit: 50, offset: 0 })
  assert.equal(legacyRes.ok, true)
  assert.equal(legacyRes.value.currentOsCounts, undefined)
  assert.equal(legacyRes.value.items[0].deviceOs, undefined)

  // Invalid OS value is rejected.
  const badOsAdmin = new AdminService(
    () => ({ backendUrl: BASE, accessToken: 'tok' }),
    async () => jsonResponse({
      currentOnline: 1, currentDeviceIds: ['a'], currentDeviceOs: { a: 'solaris' },
      intervalMinutes: 30, nextSampleAt: 1793147400000, serverNow: 1793145605000,
      summary: { count: 0, peak: 0, peakAt: null, min: 0, avg: 0 },
      items: [], total: 0, limit: 50, offset: 0
    })
  )
  assert.equal((await badOsAdmin.listOnlineMachines({ limit: 50, offset: 0 })).ok, false)
})

test('online machine admin methods validate inputs and map errors', async () => {
  const calls = []
  const admin = new AdminService(
    () => ({ backendUrl: BASE, accessToken: 'tok' }),
    async (url, options) => {
      calls.push({ url, method: options.method, body: options.body })
      if (url.includes('/unique-devices')) {
        const parsed = new URL(url)
        const from = parsed.searchParams.get('from')
        return jsonResponse({
          ...(from !== null ? { from: Number(from) } : {}),
          to: Number(parsed.searchParams.get('to')),
          uniqueDeviceCount: 7,
          osCounts: { windows: 4, macos: 2, unknown: 1 }
        })
      }
      if (options.method === 'POST') return jsonResponse({ id: 9, sampledAt: 1793145600000, onlineCount: 3, deviceIds: ['a', 'b', 'c'], source: 'manual', createdAt: 1793145600000 }, 201)
      if (options.method === 'DELETE') return new Response(null, { status: 204 })
      return jsonResponse({ id: 9, sampledAt: 1793145600000, onlineCount: 3, deviceIds: ['a', 'b', 'c'], source: 'manual', createdAt: 1793145600000 })
    }
  )

  // Reject invalid params without issuing network calls
  assert.equal((await admin.listOnlineMachines({ limit: 5001 })).ok, false)
  assert.equal((await admin.listOnlineMachines({ from: 200, to: 100 })).ok, false)
  assert.equal((await admin.listOnlineMachines({ q: 'not-hex!' })).ok, false)
  assert.equal((await admin.listOnlineMachines({ q: 'a'.repeat(37) })).ok, false)
  assert.equal((await admin.countOnlineUniqueDevices(-1)).ok, false)
  assert.equal((await admin.countOnlineUniqueDevices({ to: -1 })).ok, false)
  assert.equal((await admin.countOnlineUniqueDevices({ from: -1, to: 100 })).ok, false)
  assert.equal((await admin.countOnlineUniqueDevices({ from: 200, to: 100 })).ok, false)
  assert.equal((await admin.getOnlineMachineSnapshot('0')).ok, false)
  assert.equal((await admin.deleteOnlineMachineSnapshot('abc')).ok, false)
  assert.equal(calls.length, 0)

  const unique = await admin.countOnlineUniqueDevices({ to: 1793145600000 })
  assert.equal(unique.ok, true)
  assert.deepEqual(plain(unique.value), { to: 1793145600000, uniqueDeviceCount: 7, osCounts: { windows: 4, macos: 2, unknown: 1 } })
  assert.equal(new URL(calls[0].url).searchParams.get('from'), null)

  const ranged = await admin.countOnlineUniqueDevices({ from: 1793059200000, to: 1793145600000 })
  assert.equal(ranged.ok, true)
  assert.deepEqual(plain(ranged.value), { from: 1793059200000, to: 1793145600000, uniqueDeviceCount: 7, osCounts: { windows: 4, macos: 2, unknown: 1 } })
  assert.equal(new URL(calls[1].url).searchParams.get('from'), '1793059200000')
  assert.equal(new URL(calls[1].url).searchParams.get('to'), '1793145600000')

  const created = await admin.createOnlineMachineSnapshot()
  assert.equal(created.ok, true)
  assert.equal(created.value.id, '9')
  assert.equal(created.value.source, 'manual')
  assert.deepEqual(plain(created.value.deviceIds), ['a', 'b', 'c'])

  const detail = await admin.getOnlineMachineSnapshot('9')
  assert.equal(detail.ok, true)
  assert.equal(detail.value.id, '9')

  const deleted = await admin.deleteOnlineMachineSnapshot('9')
  assert.equal(deleted.ok, true)
  assert.equal(deleted.value, null)

  // Malformed response and mismatched/missing unique-devices timestamps are rejected
  const bad = new AdminService(
    () => ({ backendUrl: BASE, accessToken: 'tok' }),
    async () => jsonResponse({ to: 1234, uniqueDeviceCount: 1 })
  )
  assert.equal((await bad.countOnlineUniqueDevices({ to: 5678 })).ok, false)
  assert.equal((await bad.countOnlineUniqueDevices({ from: 100, to: 1234 })).ok, false)
  const badFrom = new AdminService(
    () => ({ backendUrl: BASE, accessToken: 'tok' }),
    async () => jsonResponse({ from: 99, to: 1234, uniqueDeviceCount: 1 })
  )
  assert.equal((await badFrom.countOnlineUniqueDevices({ from: 100, to: 1234 })).ok, false)

  const forbidden = new AdminService(
    () => ({ backendUrl: BASE, accessToken: 'tok' }),
    async () => jsonResponse({ message: '需要管理员权限' }, 403)
  )
  const forbiddenRes = await forbidden.listOnlineMachines()
  assert.equal(forbiddenRes.ok, false)
  assert.equal(forbiddenRes.forbidden, true)
})

test('online-machines IPC handlers enforce admin window guards', () => {
  const path = '../src/main/index.ts'
  const file = ts.createSourceFile(path, readFileSync(new URL(path, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
  let adminGuard
  const targetChannels = [
    'IpcChannels.adminOnlineMachinesList',
    'IpcChannels.adminOnlineMachinesUniqueDevices',
    'IpcChannels.adminOnlineMachineGet',
    'IpcChannels.adminOnlineMachineSnapshot',
    'IpcChannels.adminOnlineMachineDelete'
  ]
  const handlers = new Map()
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'isAdminEvent') adminGuard = node
    if (ts.isCallExpression(node) && node.expression.getText(file) === 'ipcMain.handle') {
      const channel = node.arguments[0]?.getText(file)
      if (targetChannels.includes(channel)) handlers.set(channel, node.arguments[1])
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  assert.ok(adminGuard)
  assert.equal(handlers.size, targetChannels.length)

  const managerFrame = {}, managerWC = { mainFrame: managerFrame }
  const adminFrame = {}, adminWC = { mainFrame: adminFrame }
  const otherFrame = {}
  const ctx = createContext({
    adminWindow: { isDestroyed: () => false, webContents: adminWC },
    deniedAdmin: { ok: false, forbidden: true },
    admin: {
      listOnlineMachines: () => ({ ok: true }),
      countOnlineUniqueDevices: () => ({ ok: true }),
      getOnlineMachineSnapshot: () => ({ ok: true }),
      createOnlineMachineSnapshot: () => ({ ok: true }),
      deleteOnlineMachineSnapshot: () => ({ ok: true })
    }
  })
  const evalExpr = source => new Script(ts.transpileModule('(' + source + ')', { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText).runInContext(ctx)
  ctx.isAdminEvent = evalExpr(adminGuard.getText(file))

  for (const key of targetChannels) {
    const handler = evalExpr(handlers.get(key).getText(file))
    assert.equal(handler({ sender: managerWC, senderFrame: managerFrame }, {}).ok, false)
    assert.equal(handler({ sender: adminWC, senderFrame: otherFrame }, {}).ok, false)
    assert.equal(handler({ sender: adminWC, senderFrame: adminFrame }, {}).ok, true)
  }
})

test('online-machines utils format Beijing time, compute diffs, and encode CSV', () => {
  const tsMs = Date.parse('2026-12-19T16:30:45Z')
  assert.equal(utils.fmtBeijingDateTime(tsMs), '2026-12-20 00:30:45')
  assert.equal(utils.fmtBeijingShortDateTime(tsMs), '12-20 00:30')
  assert.equal(utils.fmtBeijingTime(tsMs), '00:30:45')
  assert.equal(utils.fmtBeijingInput(tsMs), '2026-12-20T00:30')
  assert.equal(utils.parseBeijingInput('2026-12-20T00:30'), Date.parse('2026-12-19T16:30:00Z'))
  assert.equal(utils.parseBeijingInput('invalid'), null)

  assert.equal(utils.formatCountdown(10_000, 10_000), '即将自动统计 · 每 30 分钟一次')
  assert.equal(utils.formatCountdown(135_000, 10_000), '剩余 02 分 05 秒 · 每 30 分钟保存')

  const diff = utils.computeSnapshotDiff(['a', 'b', 'a'], ['b', 'c', 'c'])
  assert.deepEqual(plain(diff), { same: ['b'], onlyA: ['a'], onlyB: ['c'] })
  assert.deepEqual(plain(utils.filterCompareEntries(diff, 'diff', 'all', '')), [
    { id: 'a', kind: 'onlyA' },
    { id: 'c', kind: 'onlyB' }
  ])
  assert.deepEqual(plain(utils.filterCompareEntries(diff, 'diff', 'onlyA', 'A')), [{ id: 'a', kind: 'onlyA' }])
  assert.deepEqual(plain(utils.filterCompareEntries(diff, 'same', 'all', '')), [{ id: 'b', kind: 'same' }])

  const csv = utils.buildSnapshotsCsv([{
    id: '1', sampledAt: tsMs, onlineCount: 2, deviceIds: ['u1', 'u"2'],
    deviceOs: { u1: 'windows', 'u"2': 'macos' }, osCounts: { windows: 1, macos: 1, unknown: 0 },
    source: 'manual', createdAt: tsMs
  }])
  assert.ok(csv.startsWith('\uFEFF'))
  assert.ok(csv.includes('"Windows数","macOS数","未知系统数"'))
  assert.ok(csv.includes('"u1; u""2"'))
  assert.ok(csv.includes('"u1:Windows; u""2:macOS"'))
  assert.ok(csv.includes('"手动采集"'))

  const mergedOs = utils.mergeCompareDeviceOs(
    { deviceOs: { a: 'windows', b: 'unknown' } },
    { deviceOs: { b: 'macos', c: 'windows' } }
  )
  assert.deepEqual(plain(mergedOs), { a: 'windows', b: 'macos', c: 'windows' })
  assert.equal(utils.formatOsCountsSummary({ windows: 2, macos: 1, unknown: 0 }), 'Win 2 · Mac 1')
  assert.equal(utils.formatOsCountsSummary({ windows: 2, macos: 1, unknown: 3 }), 'Win 2 · Mac 1 · 未知 3')

  const cmpCsv = utils.buildComparisonCsv({ id: '1', sampledAt: tsMs }, { id: '2', sampledAt: tsMs + 1800_000 }, diff, mergedOs)
  assert.ok(cmpCsv.startsWith('\uFEFF'))
  assert.ok(cmpCsv.includes('"b","macOS","相同（A与B均在线）","在线","在线"'))
  assert.ok(cmpCsv.includes('"a","Windows","不同（仅时间点A在线）","在线","离线"'))
  assert.ok(cmpCsv.includes('"c","Windows","不同（仅时间点B在线）","离线","在线"'))
})
