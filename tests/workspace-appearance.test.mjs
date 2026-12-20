// User-run only: node --experimental-strip-types --test tests/workspace-appearance.test.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'
import { defaultPalette, isAppearance, isPalette, isThemeBackground, MAX_THEME_BACKGROUND_HISTORY, paletteTheme, readAppearance, readThemeBackground, resolvedPalette, themeBackgroundSettingKey, themeBackgroundUrl } from '../src/shared/appearance.ts'
import { readLayout, sessionLayoutKey } from '../src/renderer/src/workspace-layout.ts'
import { subscribeWithSnapshot } from '../src/renderer/src/subscribe-with-snapshot.ts'
import { executionStatus } from '../src/renderer/src/execution-status.ts'

const store = (values = {}) => ({ getSetting: key => values[key] ?? null })

test('legacy themes keep their brightness and unknown preferences fall back safely', () => {
  for (const [theme, expected] of [['light', 'mist'], ['dark', 'orbit']]) {
    assert.equal(defaultPalette(theme), expected)
    assert.equal(readAppearance(store(), theme).palette, expected)
    assert.equal(readAppearance(store({ 'appearance.palette': 'invalid' }), theme).palette, expected)
  }
  assert.equal(isAppearance({ palette: 'pulse', largeText: '1', transparency: 100 }), false)
  assert.equal(isAppearance({ palette: 'invalid', largeText: true, transparency: 100 }), false)
})

test('stored palette and readability options survive without losing the system preference', () => {
  for (const palette of ['orbit', 'mist', 'pulse', 'forge', 'system']) {
    const saved = readAppearance(store({ 'appearance.palette': palette,
      'appearance.largeText': '1', 'appearance.reduceTransparency': '1' }), 'light')
    assert.deepEqual(saved, { palette, largeText: true, transparency: 0 })
    assert.ok(isAppearance(saved))
    if (palette !== 'system') assert.equal(paletteTheme(palette), ['orbit', 'pulse'].includes(palette) ? 'dark' : 'light')
  }
})

test('transparency accepts whole percentages and falls back to the previous switch', () => {
  for (const [values, percent] of [
    [{}, 100],
    [{ 'appearance.reduceTransparency': '0' }, 100],
    [{ 'appearance.transparency': '0', 'appearance.reduceTransparency': '0' }, 0],
    [{ 'appearance.transparency': '37', 'appearance.reduceTransparency': '1' }, 37],
    [{ 'appearance.transparency': '100', 'appearance.reduceTransparency': '1' }, 100],
    [{ 'appearance.transparency': '101', 'appearance.reduceTransparency': '1' }, 0],
    [{ 'appearance.transparency': '' }, 100]
  ]) {
    const saved = readAppearance(store(values), 'dark')
    assert.equal(saved.transparency, percent)
    assert.ok(isAppearance(saved))
  }
  for (const transparency of [-1, 101, 12.5, NaN, '37', undefined]) {
    assert.equal(isAppearance({ palette: 'orbit', largeText: false, transparency }), false)
  }
})

test('theme backgrounds are replaced and reset independently for each resolved palette', () => {
  const orbit = 'a'.repeat(64) + '.jpg'
  const mist = 'b'.repeat(64) + '.png'
  const saved = { [themeBackgroundSettingKey('orbit')]: orbit, [themeBackgroundSettingKey('mist')]: mist }
  assert.deepEqual(readThemeBackground(store(saved), resolvedPalette('system', 'dark')), { palette: 'orbit', fileName: orbit })
  assert.deepEqual(readThemeBackground(store(saved), resolvedPalette('system', 'light')), { palette: 'mist', fileName: mist })
  assert.equal(readThemeBackground(store(saved), 'forge'), undefined)
  saved[themeBackgroundSettingKey('orbit')] = mist
  assert.deepEqual(readThemeBackground(store(saved), 'orbit'), { palette: 'orbit', fileName: mist })
  saved[themeBackgroundSettingKey('orbit')] = ''
  assert.equal(readThemeBackground(store(saved), 'orbit'), undefined)
  assert.deepEqual(readThemeBackground(store(saved), 'mist'), { palette: 'mist', fileName: mist })
  assert.equal(isThemeBackground({ palette: 'orbit', fileName: null }), true)
  assert.equal(isPalette('orbit'), true)
  assert.equal(isPalette('system'), false)
  assert.equal(isPalette('unknown'), false)
  for (const candidate of [
    { palette: 'system', fileName: orbit }, { palette: 'orbit', fileName: 'https://example.test/background.jpg' },
    { palette: 'orbit', fileName: 'data:image/jpeg;base64,/9j/2Q==' }, { palette: 'orbit', fileName: orbit + '\n' },
    { palette: 'orbit', fileName: '../' + orbit }
  ]) assert.equal(isThemeBackground(candidate), false)
})

test('theme backgrounds migrate to raster files and history retains references after reset', async () => {
  const nodeRequire = createRequire(import.meta.url)
  const cache = new Map()
  const loadTs = (relPath) => {
    const fileUrl = relPath instanceof URL ? relPath : new URL(relPath, import.meta.url)
    const key = fileUrl.href
    if (cache.has(key)) return cache.get(key).exports
    const mod = { exports: {} }
    cache.set(key, mod)
    const code = ts.transpileModule(readFileSync(fileUrl, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
    }).outputText
    new Script(code, { filename: fileUrl.pathname }).runInNewContext({
      module: mod, exports: mod.exports, Buffer, console, URL, Response,
      require(name) {
        if (name === 'electron') return { nativeImage: {} }
        if (name.startsWith('.')) return loadTs(new URL(name + (name.endsWith('.ts') ? '' : '.ts'), fileUrl))
        return nodeRequire(name)
      }
    })
    return mod.exports
  }
  const { ConversationStore } = loadTs('../src/main/db.ts')
  const { migrateThemeBackgroundData, serveThemeBackground, writeThemeBackgroundFile } = loadTs('../src/main/theme-background-files.ts')
  const { DatabaseSync } = nodeRequire('node:sqlite')
  const tempDir = mkdtempSync(join(tmpdir(), 'web2term-bg-history-'))
  const dbPath = join(tempDir, 'conversations.db')
  const directory = join(tempDir, 'theme-backgrounds')
  let db
  try {
    const old = new DatabaseSync(dbPath)
    const oldJpeg = 'data:image/jpeg;base64,/9j/4AA='
    const pulseKey = themeBackgroundSettingKey('pulse')
    old.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE theme_background_history (id TEXT PRIMARY KEY, palette TEXT NOT NULL,
        sha256 TEXT NOT NULL, data_url TEXT NOT NULL, last_used_at INTEGER NOT NULL, UNIQUE(palette, sha256));`)
    old.prepare('INSERT INTO settings VALUES (?, ?)').run(pulseKey, oldJpeg)
    old.prepare('INSERT INTO theme_background_history VALUES (?, ?, ?, ?, ?)').run('legacy', 'pulse', 'legacy-hash', oldJpeg, 800)
    old.close()
    db = new ConversationStore(dbPath)
    assert.throws(() => db.migrateThemeBackgroundFiles([pulseKey], () => { throw Error('disk failure') }), /disk failure/)
    assert.equal(db.getSetting(pulseKey), oldJpeg)
    db.migrateThemeBackgroundFiles([pulseKey], value => migrateThemeBackgroundData(directory, value))
    const migrated = db.getSetting(pulseKey)
    assert.match(migrated, /^[0-9a-f]{64}\.jpg$/)
    assert.deepEqual(readFileSync(join(directory, migrated)), Buffer.from('/9j/4AA=', 'base64'))
    const oldHistory = db.listThemeBackgroundHistory('pulse', 10)[0]
    assert.equal(oldHistory.id, 'legacy')
    assert.equal(oldHistory.lastUsedAt, 800)
    assert.equal(oldHistory.fileName, migrated)
    db.migrateThemeBackgroundFiles([pulseKey], () => assert.fail('file reference must not be migrated again'))

    const original = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aU9sAAAAASUVORK5CYII=', 'base64')
    const imgA = writeThemeBackgroundFile(directory, original)
    assert.match(imgA, /\.png$/)
    assert.equal(writeThemeBackgroundFile(directory, original), imgA)
    const response = await serveThemeBackground(directory, new Request(themeBackgroundUrl(imgA)))
    assert.equal(response.headers.get('content-type'), 'image/png')
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), original)
    const privatePath = new Request('theme-background://images/../conversations.db')
    assert.equal((await serveThemeBackground(directory, privatePath)).status, 404)
    assert.throws(() => writeThemeBackgroundFile(directory, Buffer.from('not an image')), /无法读取/)
    const imgB = 'b'.repeat(64) + '.jpg'
    const imgC = 'c'.repeat(64) + '.jpg'
    const imgD = 'd'.repeat(64) + '.jpg'

    // Legacy background migration helper semantics: idempotent history seeding without changing settings.
    db.setSetting(themeBackgroundSettingKey('orbit'), imgA)
    db.recordThemeBackgroundHistory('orbit', imgA, 1000, MAX_THEME_BACKGROUND_HISTORY)
    db.recordThemeBackgroundHistory('orbit', imgA, 1001, MAX_THEME_BACKGROUND_HISTORY)
    assert.deepEqual(Array.from(db.listThemeBackgroundHistory('orbit', 10), item => item.fileName), [imgA])
    assert.deepEqual(db.listThemeBackgroundHistory('mist', 10), [])

    // Rapid same-timestamp updates preserve strict MRU order and isolate themes.
    db.setThemeBackground(themeBackgroundSettingKey('orbit'), 'orbit', imgB, 2000, 3)
    db.setThemeBackground(themeBackgroundSettingKey('orbit'), 'orbit', imgC, 2000, 3)
    db.setThemeBackground(themeBackgroundSettingKey('mist'), 'mist', imgD, 2000, 3)
    assert.deepEqual(Array.from(db.listThemeBackgroundHistory('orbit', 10), item => item.fileName), [imgC, imgB, imgA])
    assert.deepEqual(Array.from(db.listThemeBackgroundHistory('mist', 10), item => item.fileName), [imgD])

    // Re-applying an older entry deduplicates and promotes it to the front.
    db.setThemeBackground(themeBackgroundSettingKey('orbit'), 'orbit', imgA, 2000, 3)
    assert.deepEqual(Array.from(db.listThemeBackgroundHistory('orbit', 10), item => item.fileName), [imgA, imgC, imgB])
    assert.deepEqual(readThemeBackground(db, 'orbit'), { palette: 'orbit', fileName: imgA })

    // Resetting active background to default leaves history intact so entries can be re-applied.
    db.setSetting(themeBackgroundSettingKey('orbit'), '')
    assert.equal(readThemeBackground(db, 'orbit'), undefined)
    assert.deepEqual(Array.from(db.listThemeBackgroundHistory('orbit', 10), item => item.fileName), [imgA, imgC, imgB])

    // Adding beyond the cap prunes only the oldest item for that theme.
    db.setThemeBackground(themeBackgroundSettingKey('orbit'), 'orbit', imgD, 3000, 3)
    assert.deepEqual(Array.from(db.listThemeBackgroundHistory('orbit', 10), item => item.fileName), [imgD, imgA, imgC])
    assert.deepEqual(Array.from(db.listThemeBackgroundHistory('mist', 10), item => item.fileName), [imgD])

    // Removal is strictly scoped to (palette, id).
    const mistId = db.listThemeBackgroundHistory('mist', 10)[0].id
    db.removeThemeBackgroundHistory('orbit', mistId)
    assert.equal(db.listThemeBackgroundHistory('mist', 10).length, 1)
    assert.equal(db.listThemeBackgroundHistory('orbit', 10).length, 3)
    const orbitOldestId = db.listThemeBackgroundHistory('orbit', 10)[2].id
    db.removeThemeBackgroundHistory('orbit', orbitOldestId)
    assert.deepEqual(Array.from(db.listThemeBackgroundHistory('orbit', 10), item => item.fileName), [imgD, imgA])
  } finally {
    db?.close()
    rmSync(tempDir, { recursive: true, force: true })
  }
})

test('layouts and panel preferences are isolated by session and layout, retaining legacy split keys', () => {
  const data = new Map()
  const storage = { getItem: key => data.get(key) ?? null }
  const ids = ['A', 'B', 'C', 'D']
  for (const [index, layout] of ['dual', 'review', 'focus', 'split'].entries()) {
    data.set(sessionLayoutKey('layout.workspace', ids[index]), layout)
  }
  assert.deepEqual([...ids, 'A'].map(id => readLayout(id, storage)), ['dual', 'review', 'focus', 'split', 'dual'])
  assert.equal(sessionLayoutKey('layout.panelTab', 'A', 'split'), 'layout.panelTab.A')
  const keys = ids.flatMap(id => ['split', 'focus', 'review', 'dual'].map(layout => sessionLayoutKey('layout.panelTab', id, layout)))
  assert.equal(new Set(keys).size, keys.length)
  assert.equal(readLayout('X', { getItem: () => 'invalid' }), 'split')
  assert.equal(readLayout('X', { getItem() { throw new Error('storage disabled') } }), 'split')
})

const terminal = { alive: true, shellLabel: 'PowerShell', cwd: 'C:\\projects\\really-long-project-name\\packages\\desktop' }
const manual = { mode: 'manual' }
const enabled = { installed: true, enabled: true }

test('local status keeps the full Windows path accessible and distinguishes execution modes', () => {
  const local = { attached: false }
  const result = executionStatus(terminal, local, false, manual, enabled)
  assert.equal(result.name, '本机 · PowerShell')
  assert.equal(result.directory, '…\\packages\\desktop')
  assert.ok(result.title.includes(terminal.cwd))
  assert.equal(result.mode, '手动确认')
  assert.equal(executionStatus(terminal, local, false, { mode: 'auto' }, enabled).mode, '自动执行')
  assert.equal(executionStatus(terminal, local, false, { paused: true }, enabled).mode, '已暂停')
  assert.equal(executionStatus(terminal, local, false, manual, { enabled: false }).mode, '普通对话')
})

test('SSH status uses the model directory and never falls back to the local path on disconnect', () => {
  const host = { attached: true, name: 'Demo', status: 'connected', remoteExec: true, modelCwd: '/srv/demo', cwd: '/tmp' }
  const status = overrides => executionStatus(terminal, { ...host, ...overrides }, false, manual, enabled)
  assert.equal(status({}).directory, '/srv/demo')
  for (const overrides of [{ status: 'disconnected' }, { remoteExec: false }, { status: 'connecting' }]) {
    const result = status(overrides)
    assert.equal(result.name, 'SSH · Demo')
    assert.equal(result.cwd, '')
    assert.ok(result.status)
    assert.ok(!result.title.includes(terminal.cwd))
  }
})

test('a late snapshot cannot replace newer terminal data or retarget a switched workspace', async () => {
  for (const scenario of ['initial', 'live', 'switched', 'live-before-error', 'initial-error']) {
    for (const withHandler of [true, false]) {
      const seen = [], logged = []
      const originalError = console.error
      console.error = (...args) => logged.push(args)
      try {
        let push, resolve, reject, detached = false
        const pending = new Promise((done, fail) => { resolve = done; reject = fail })
        const off = subscribeWithSnapshot(() => {
          assert.equal(typeof push, 'function')
          if (scenario.startsWith('live')) push('latest')
          return pending
        }, listener => {
          push = listener
          return () => { detached = true; seen.push('cleanup') }
        }, value => seen.push(value), withHandler ? () => seen.push('error') : undefined)
        if (scenario === 'switched') off()
        if (scenario === 'live-before-error' || scenario === 'initial-error') reject(new Error('stale'))
        else resolve('initial')
        await pending.catch(() => {})
        await Promise.resolve()
        if (scenario !== 'switched') off()
        push('after-cleanup')
        assert.equal(detached, true)
        if (scenario === 'initial-error') {
          assert.deepEqual(seen, withHandler ? ['error', 'cleanup'] : ['cleanup'])
          assert.equal(logged.length, withHandler ? 0 : 1)
        } else {
          assert.equal(logged.length, 0)
          assert.deepEqual(seen, scenario === 'switched' ? ['cleanup']
            : [scenario === 'initial' ? 'initial' : 'latest', 'cleanup'])
        }
      } finally {
        console.error = originalError
      }
    }
  }
})

test('manual extra terminal creation is bound to the session and SSH target at click time', () => {
  const source = ts.createSourceFile('index.ts', readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8'), ts.ScriptTarget.ES2022, true)
  let handler
  function visit(node) {
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'ipcMain.handle' &&
        node.arguments[0]?.getText(source) === 'IpcChannels.extraTerminalCreate') handler = node.arguments[1]
    ts.forEachChild(node, visit)
  }
  visit(source)
  assert.ok(handler)
  let ssh = { attached: false }, created = 0
  const runtime = { id: 'A', ssh: { getState: () => ssh }, extraTerminals: { create: () => ++created } }
  const create = new Script(ts.transpileModule(`(${handler.getText(source)})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 }
  }).outputText).runInNewContext({ runtimeForEvent: () => runtime })
  assert.equal(create({}, 'A', null), 1)
  assert.equal(create({}, 'B', null), null)
  assert.equal(create({}, 'A', 'previous-host'), null)
  assert.equal(create({}), null)
  ssh = { attached: true, hostId: 'host', status: 'connected' }
  assert.equal(create({}, 'A', null), null)
  assert.equal(create({}, 'A', 'previous-host'), null)
  assert.equal(create({}, 'B', 'host'), null)
  assert.equal(create({}, 'A', 'host'), 2)
  ssh.status = 'disconnected'
  assert.equal(create({}, 'A', 'host'), null)
  assert.equal(created, 2)
})

test('WorkspaceApp update status and App snapshot effects subscribe before reading and ignore stale results', async () => {
  const wsSource = ts.createSourceFile('WorkspaceApp.tsx', readFileSync(new URL('../src/renderer/src/WorkspaceApp.tsx', import.meta.url), 'utf8'),
    ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX)
  const wsComponent = wsSource.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'WorkspaceApp')
  const updateEffect = wsComponent.body.statements.find(node => ts.isExpressionStatement(node) &&
    ts.isCallExpression(node.expression) && node.expression.expression.getText(wsSource) === 'useEffect' &&
    node.expression.arguments[0].getText(wsSource).includes('onUpdateChanged'))
  assert.ok(updateEffect)
  const compiledUpdate = ts.transpileModule('(' + updateEffect.expression.arguments[0].getText(wsSource) + ')', {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText

  for (const mode of ['live', 'disposed-fail', 'read-fail']) {
    let listener, resolveRead, rejectRead, noticed = null, live = null
    const logged = []
    const originalError = console.error
    console.error = (...args) => logged.push(args)
    try {
      const cleanup = new Script(compiledUpdate).runInNewContext({
        subscribeWithSnapshot,
        setUpdateLive: value => { live = value },
        setUpdateNotice: value => { noticed = value },
        noticedVersion: { current: '' },
        window: {
          api: {
            onUpdateChanged(cb) { listener = cb; return () => { listener = null } },
            getUpdateStatus() {
              assert.equal(typeof listener, 'function')
              return new Promise((res, rej) => { resolveRead = res; rejectRead = rej })
            }
          }
        }
      })()
      if (mode === 'live') {
        listener({ phase: 'available', version: '1.2.0', percent: 0, message: '' })
        resolveRead({ phase: 'idle', version: '', percent: 0, message: '' })
      } else if (mode === 'disposed-fail') {
        cleanup()
        rejectRead(new Error('update error'))
      } else {
        rejectRead(new Error('update error'))
      }
      await new Promise(resolve => setImmediate(resolve))
      if (mode === 'live') {
        assert.deepEqual(noticed, { version: '1.2.0' })
        assert.equal(live.phase, 'available')
        assert.equal(logged.length, 0)
        cleanup()
      } else if (mode === 'disposed-fail') {
        assert.equal(live, null)
        assert.equal(logged.length, 0)
      } else {
        assert.equal(logged.length, 1)
        cleanup()
      }
    } finally {
      console.error = originalError
    }
  }

  const appSource = ts.createSourceFile('App.tsx', readFileSync(new URL('../src/renderer/src/App.tsx', import.meta.url), 'utf8'),
    ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX)
  const appComponent = appSource.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'App')
  const decls = new Map()
  const effects = []
  for (const statement of appComponent.body.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const decl of statement.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.initializer) decls.set(decl.name.text, decl.initializer)
      }
    } else if (ts.isExpressionStatement(statement) && ts.isCallExpression(statement.expression) &&
        statement.expression.expression.getText(appSource) === 'useEffect') {
      effects.push(statement.expression.arguments[0].getText(appSource))
    }
  }

  const msgEffect = effects.find(text => text.includes('onInterceptorEvent') && text.includes('refreshConversationMessages'))
  assert.ok(msgEffect)
  const msgCode = ts.transpileModule(`(function ({ conversationRequestRef, transcriptConversationId, transcriptScrollKey, setConversationTranscript, conversationMessagesEqual, window }) {
    const refreshConversationMessages = ${decls.get('refreshConversationMessages').arguments[0].getText(appSource)};
    const run = ${msgEffect};
    return { cleanup: run() };
  })`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  {
    let interceptorListener, resolveFirst, resolveSecond, resolveThird, transcript = { ownerKey: null, messages: [] }
    const conversationRequestRef = { current: 0 }
    let callCount = 0
    const runner = new Script(msgCode).runInNewContext()
    const { cleanup } = runner({
      conversationRequestRef, transcriptConversationId: 'conv-1', transcriptScrollKey: 's:p:conv-1',
      setConversationTranscript: next => { transcript = typeof next === 'function' ? next(transcript) : next },
      conversationMessagesEqual: () => false,
      window: {
        api: {
          onInterceptorEvent(cb) { interceptorListener = cb; return () => { interceptorListener = null } },
          listConversationMessages() {
            assert.equal(typeof interceptorListener, 'function')
            callCount++
            return new Promise(resolve => {
              if (callCount === 1) resolveFirst = resolve
              else if (callCount === 2) resolveSecond = resolve
              else resolveThird = resolve
            })
          }
        }
      }
    })
    interceptorListener()
    resolveSecond([{ id: 'newer' }])
    await new Promise(resolve => setImmediate(resolve))
    resolveFirst([{ id: 'stale' }])
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(transcript.messages, [{ id: 'newer' }])
    interceptorListener()
    cleanup()
    assert.equal(interceptorListener, null)
    resolveThird([{ id: 'after-cleanup' }])
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(transcript.messages, [{ id: 'newer' }])
  }

  const execEffect = effects.find(text => text.includes('onExecutionChanged'))
  assert.ok(execEffect)
  const execCode = ts.transpileModule(`(function ({ executionRequestRef, conversationId, setExecutions, window }) {
    const refreshExecutions = ${decls.get('refreshExecutions').arguments[0].getText(appSource)};
    const run = ${execEffect};
    return { cleanup: run() };
  })`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  {
    let execListener, resolveInit, resolveEmpty, records = []
    const executionRequestRef = { current: 0 }
    let callCount = 0
    const runner = new Script(execCode).runInNewContext()
    const { cleanup } = runner({
      executionRequestRef, conversationId: 'conv-1',
      setExecutions: next => { records = next },
      window: {
        api: {
          onExecutionChanged(cb) { execListener = cb; return () => { execListener = null } },
          listExecutions() {
            assert.equal(typeof execListener, 'function')
            callCount++
            return new Promise(resolve => { if (callCount === 1) resolveInit = resolve; else resolveEmpty = resolve })
          }
        }
      }
    })
    execListener([{ messageId: 'm1', conversationId: 'other-conv' }])
    execListener([{ messageId: 'm2', conversationId: 'conv-1' }])
    resolveInit([{ messageId: 'stale', conversationId: 'conv-1' }])
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(records, [{ messageId: 'm2', conversationId: 'conv-1' }])
    execListener([])
    cleanup()
    assert.equal(execListener, null)
    resolveEmpty([{ messageId: 'after-cleanup', conversationId: 'conv-1' }])
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(records, [{ messageId: 'm2', conversationId: 'conv-1' }])
  }

  const notesEffect = effects.find(text => text.includes('onTerminalNotesChanged'))
  assert.ok(notesEffect)
  const notesRunner = new Script(ts.transpileModule(`(${notesEffect})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText)
  for (const mode of ['push-before-error', 'disposed-error']) {
    let notesListener, rejectNotes, applied = null, notesError = ''
    const cleanup = notesRunner.runInNewContext({
      subscribeWithSnapshot,
      applyNotes: value => { applied = value },
      setNotesError: message => { notesError = message },
      window: {
        api: {
          onTerminalNotesChanged(cb) { notesListener = cb; return () => { notesListener = null } },
          getTerminalNotes() {
            assert.equal(typeof notesListener, 'function')
            return new Promise((_res, rej) => { rejectNotes = rej })
          }
        }
      }
    })()
    if (mode === 'push-before-error') notesListener({ text: 'pushed' })
    else cleanup()
    rejectNotes(new Error('notes read failed'))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(notesError, '')
    assert.deepEqual(applied, mode === 'push-before-error' ? { text: 'pushed' } : null)
    if (mode === 'push-before-error') cleanup()
  }
})

test('WorkspaceNavigation ignores Enter and Escape during IME composition including keyCode 229', async () => {
  let states = [], refs = [], stateIndex = 0, refIndex = 0
  const hooks = {
    useState: initial => {
      const slot = stateIndex++
      if (!(slot in states)) states[slot] = typeof initial === 'function' ? initial() : initial
      return [states[slot], next => { states[slot] = typeof next === 'function' ? next(states[slot]) : next }]
    },
    useRef: initial => {
      const slot = refIndex++
      if (!(slot in refs)) refs[slot] = { current: initial }
      return refs[slot]
    },
    useEffect() {}
  }
  const jsx = (type, props) => ({ type, props })
  const Menu = {
    Root: ({ children }) => children,
    Trigger: ({ children }) => children,
    Portal: ({ children }) => children,
    Positioner: ({ children }) => children,
    Popup: ({ children }) => typeof children === 'function' ? children() : children,
    Item: ({ children }) => children
  }
  const renamed = []
  const deps = {
    react: hooks, 'react/jsx-runtime': { jsx, jsxs: jsx }, '@base-ui/react/menu': { Menu },
    '@shared/platforms': { platformById: () => ({ label: 'ChatGPT' }) }, './WorkspaceIcon': { default: () => null }, './WorkspaceNavigation.css': {}
  }
  const exports = {}
  const code = ts.transpileModule(readFileSync(new URL('../src/renderer/src/components/WorkspaceNavigation.tsx', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX }
  }).outputText
  new Script(code).runInNewContext({
    exports, Error, require: name => deps[name] ?? {}, localStorage: { getItem: () => '{}', setItem() {} },
    window: { api: { renameManagedSession: async (id, name) => { renamed.push([id, name]); return true } } }
  })
  const WorkspaceNavigation = exports.default
  const findAll = (node, pred, out = []) => {
    if (Array.isArray(node)) { node.forEach(item => findAll(item, pred, out)); return out }
    if (node && typeof node === 'object') {
      if (pred(node)) out.push(node)
      if (node.props && 'children' in node.props) findAll(node.props.children, pred, out)
    }
    return out
  }
  const props = {
    sessions: [{ id: 's1', title: 'Alpha', target: 'local', platformId: 'chatgpt', projectId: null }],
    projects: [], activeId: 's1', container: { current: null }, creating: false, newChatButton: { current: null }, status: '',
    onNewChat() {}, onNewProject() {}, onEditProject() {}, onRemoveProject() {}, onMoveSession() {}, onDeleteSession() {}
  }
  const render = () => { stateIndex = 0; refIndex = 0; return WorkspaceNavigation(props) }

  let tree = render()
  findAll(tree, node => node.props?.className === 'workspace-navigation__chat-link')[0].props.onDoubleClick()
  tree = render()
  let renameInput = findAll(tree, node => node.props?.className === 'workspace-navigation__rename')[0]
  assert.ok(renameInput)
  for (const [key, isComposing, keyCode] of [['Enter', true, 13], ['Enter', false, 229], ['Escape', true, 27], ['Escape', false, 229]]) {
    renameInput.props.onKeyDown({ key, nativeEvent: { isComposing }, keyCode, preventDefault() {} })
    tree = render()
    assert.equal(findAll(tree, node => node.props?.className === 'workspace-navigation__rename').length, 1)
    assert.equal(renamed.length, 0)
  }
  renameInput.props.onKeyDown({ key: 'Escape', nativeEvent: { isComposing: false }, keyCode: 27, preventDefault() {} })
  tree = render()
  assert.equal(findAll(tree, node => node.props?.className === 'workspace-navigation__rename').length, 0)
  findAll(tree, node => node.props?.className === 'workspace-navigation__chat-link')[0].props.onDoubleClick()
  tree = render()
  renameInput = findAll(tree, node => node.props?.className === 'workspace-navigation__rename')[0]
  renameInput.props.onKeyDown({ key: 'Enter', nativeEvent: { isComposing: false }, keyCode: 13, preventDefault() {} })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(renamed, [['s1', 'Alpha']])

  tree = render()
  const searchInput = findAll(tree, node => node.type === 'input' && node.props?.type === 'search')[0]
  searchInput.props.onChange({ target: { value: 'alp' } })
  tree = render()
  for (const [isComposing, keyCode] of [[true, 27], [false, 229]]) {
    findAll(tree, node => node.type === 'input' && node.props?.type === 'search')[0]
      .props.onKeyDown({ key: 'Escape', nativeEvent: { isComposing }, keyCode })
    tree = render()
    assert.equal(findAll(tree, node => node.type === 'input' && node.props?.type === 'search')[0].props.value, 'alp')
  }
  findAll(tree, node => node.type === 'input' && node.props?.type === 'search')[0]
    .props.onKeyDown({ key: 'Escape', nativeEvent: { isComposing: false }, keyCode: 27 })
  tree = render()
  assert.equal(findAll(tree, node => node.type === 'input' && node.props?.type === 'search')[0].props.value, '')
})
