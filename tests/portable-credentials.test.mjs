// User-run offline regressions. Run with node --test tests/portable-credentials.test.mjs.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const modules = new Map()
const safeStorage = { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: value => value.toString() }

function load(filename) {
  if (modules.has(filename)) return modules.get(filename).exports
  const module = { exports: {} }
  modules.set(filename, module)
  const output = ts.transpileModule(readFileSync(filename, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true
  } }).outputText
  new Script(`(function (module, exports, require) { ${output}\n })`, { filename }).runInThisContext()(
    module, module.exports, name => name.startsWith('.') ? load(resolve(dirname(filename), name + '.ts'))
      : name === 'electron' ? { nativeImage: {}, safeStorage } : require(name)
  )
  return module.exports
}

const { ConversationStore } = load(resolve('src/main/db.ts'))
const { portableCredentialTargetKey, portableNacosPublicUrl } = load(resolve('src/main/portable-settings.ts'))
const { stageInstalledImport } = load(resolve('src/main/portable-import.ts'))
const { IMPORT_STAGE } = load(resolve('src/main/portable-import-state.ts'))
const { acquireWorkspaceLock, INSTALLED_WORKSPACE_LOCK, openPortableWorkspace } = load(resolve('src/main/portable-workspace.ts'))
const scope = 'ssh'
const hostId = 'remote-host'

function fixture(t) {
  const parent = realpathSync.native(tmpdir())
  const root = mkdtempSync(join(parent, 'web2term-credentials-test-'))
  const workspace = join(root, 'conversations.db')
  const hostPath = host => join(root, `host-${host}.db`)
  t.after(() => {
    assert.equal(dirname(realpathSync.native(root)), parent)
    rmSync(root, { recursive: true })
  })
  return {
    root, workspace, hostPath,
    withStore(host, use) {
      const store = new ConversationStore(workspace, host && { root, hostDatabase: hostPath(host) })
      try { return use(store) } finally { store.close() }
    }
  }
}

function saveConnections(store, id, variant) {
  const host = `${variant}.invalid`
  const username = `${variant}-user`
  const url = `https://${host}/nacos?token=${variant}`
  const secret = `${variant}-secret`
  store.upsertSshHost({ id, name: 'SSH', host, port: 22, username, proxy: `http://user:${variant}@proxy.invalid`, secret })
  store.upsertMysqlConnection({ id, scope, hostId, name: 'MySQL', host, port: 3306, username, secret, database: '' })
  store.upsertRedisConnection({ id, scope, hostId, name: 'Redis', host, port: 6379, username, secret, database: 0, tls: true })
  store.upsertNacosConnection({ id, scope, hostId, name: 'Nacos', url, namespace: '' })
  const ssh = portableCredentialTargetKey(id, host, 22, username)
  return [
    `credential:ssh:${ssh}`, `credential:ssh-proxy:${ssh}`,
    `credential:mysql:${portableCredentialTargetKey(id, scope, hostId, host, 3306, username)}`,
    `credential:redis:${portableCredentialTargetKey(id, scope, hostId, host, 6379, username, true)}`,
    `credential:nacos-url:${portableCredentialTargetKey(id, scope, hostId, portableNacosPublicUrl(url))}`
  ]
}

function rawSettings(path) {
  const db = new DatabaseSync(path, { readOnly: true })
  try { return new Map(db.prepare('SELECT key, value FROM settings').all().map(({ key, value }) => [key, value])) }
  finally { db.close() }
}

test('connection deletion clears every recorded endpoint on this host and on the next host open', t => {
  const { hostPath, withStore } = fixture(t)
  const id = 'deleted'
  const legacyKey = `credential:ssh:${id}`
  const otherAccount = { backendAuth: 'web2term-account', qqMail: 'mail-account', 'credential:future:owner': 'future-credential' }
  const required = [`credentialRequired:mysql:${id}`, `credentialRequired:redis:${id}`]
  const a = withStore('A', store => {
    store.setSettings({ ...otherAccount, [legacyKey]: 'legacy-a' })
    return { deleted: [...saveConnections(store, id, 'old-a'), ...saveConnections(store, id, 'new-a')],
      kept: saveConnections(store, 'kept', 'new-a') }
  })
  const b = withStore('B', store => {
    store.setSettings({ ...otherAccount, [legacyKey]: 'legacy-b' })
    return { deleted: [...saveConnections(store, id, 'old-b'), ...saveConnections(store, id, 'new-a')],
      kept: saveConnections(store, 'kept', 'new-a') }
  })
  withStore('A', store => {
    store.removeRedisConnection(id, scope, 'unrelated-machine')
    assert.equal(store.listRedisConnections(scope, hostId).find(row => row.id === id).secret, 'new-a-secret')
    assert.equal(store.getSetting(required[1]), '1')
    store.removeSshHost(id)
    assert.equal(store.listMysqlConnections(scope, hostId).find(row => row.id === id).secret, 'new-a-secret')
    store.removeMysqlConnection(id)
    store.removeRedisConnection(id, scope, hostId)
    store.removeNacosConnection(id)
    for (const key of [...a.deleted, legacyKey, ...required]) assert.equal(store.getSetting(key), null, key)
  })
  for (const key of [...b.deleted, legacyKey]) assert.equal(rawSettings(hostPath('B')).has(key), true, key)
  withStore('B', store => {
    for (const key of [...b.deleted, legacyKey, ...required]) assert.equal(store.getSetting(key), null, key)
    assert.equal(store.getSshSecret('kept'), 'new-a-secret')
    assert.equal(store.listMysqlConnections(scope, hostId)[0].secret, 'new-a-secret')
    assert.equal(store.listRedisConnections(scope, hostId)[0].secret, 'new-a-secret')
    assert.match(store.listNacosConnections(scope, hostId)[0].url, /token=new-a/)
  })
  for (const [host, keys] of [['A', a.kept], ['B', b.kept]]) {
    const settings = rawSettings(hostPath(host))
    for (const key of keys) assert.equal(settings.has(key), true, key)
    for (const [key, value] of Object.entries(otherAccount)) assert.equal(settings.get(key), value)
  }
})

test('legacy endpoint keys are adopted before edits and unknown hashes are kept while they can belong to live connections', t => {
  const { workspace, hostPath, withStore } = fixture(t)
  const record = { id: 'original', name: 'SSH', host: 'original.invalid', port: 22, username: 'user', proxy: '', secret: '' }
  const other = { ...record, id: 'other', host: 'other.invalid' }
  const old = { ...other, host: 'earlier.invalid' }
  const key = ({ id, host, port, username }) => `credential:ssh:${portableCredentialTargetKey(id, host, port, username)}`
  const orphanedHash = key({ ...record, id: 'already-deleted', host: 'unknown.invalid' })
  const orphanedFlag = 'credentialRequired:mysql:already-deleted'
  withStore(undefined, store => {
    store.upsertSshHost(record)
    store.upsertSshHost(other)
    store.setSetting(orphanedFlag, '1')
  })
  const legacyHost = new DatabaseSync(hostPath('A'))
  try {
    legacyHost.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    const insert = legacyHost.prepare('INSERT INTO settings VALUES (?, ?)')
    for (const entry of [key(record), key(other), key(old), orphanedHash, orphanedFlag]) insert.run(entry, 'legacy-host-value')
  } finally { legacyHost.close() }

  // B migrates first and changes a shared endpoint A still has credentials for.
  withStore('B', store => store.upsertSshHost({ ...record, username: 'different' }))
  withStore('A', store => {
    assert.equal(store.getSshSecret(record.id, record), 'legacy-host-value')
    assert.equal(store.getSshSecret(other.id), 'legacy-host-value')
    assert.equal(store.getSshSecret(old.id, old), 'legacy-host-value')
    assert.equal(store.getSetting(orphanedFlag), null)
  })
  assert.equal(rawSettings(workspace).has(orphanedFlag), false)
  assert.equal(rawSettings(hostPath('A')).has(orphanedFlag), false)
  withStore('B', store => store.removeSshHost(record.id))
  withStore('A', store => {
    assert.equal(store.getSetting(key(record)), null)
    assert.equal(store.getSetting(orphanedHash), 'legacy-host-value')
    store.upsertSshHost(old)
    assert.equal(store.getSshSecret(other.id), 'legacy-host-value')
    store.removeSshHost(other.id)
    for (const entry of [key(other), key(old), orphanedHash]) assert.equal(store.getSetting(entry), null, entry)
  })
})

test('a host that reopens after an ID is reused purges the deleted generation only', t => {
  const { withStore } = fixture(t)
  const id = 'reused'
  const untracked = `credential:mysql:${portableCredentialTargetKey(id, scope, hostId, 'old.invalid', 3306, 'old-user')}`
  withStore('A', store => saveConnections(store, id, 'endpoint'))
  withStore('B', store => {
    saveConnections(store, id, 'endpoint')
    store.setSetting(untracked, 'legacy-untracked-secret')
  })
  withStore('A', store => {
    store.removeMysqlConnection(id)
    saveConnections(store, id, 'endpoint')
    assert.equal(store.listMysqlConnections(scope, hostId)[0].secret, 'endpoint-secret')
  })
  withStore('B', store => {
    assert.equal(store.listMysqlConnections(scope, hostId)[0].secret, '')
    assert.equal(store.getSetting(untracked), null)
    assert.equal(store.getSetting(`credentialRequired:mysql:${id}`), '1')
    assert.equal(store.listRedisConnections(scope, hostId)[0].secret, 'endpoint-secret')
  })
  withStore('A', store => assert.equal(store.listMysqlConnections(scope, hostId)[0].secret, 'endpoint-secret'))
})

test('installed import preserves the deletion cursor and clears expired credentials before imported IDs are reused', async t => {
  const { root } = fixture(t)
  const source = join(root, 'installed')
  const portableRoot = join(root, 'portable')
  const executable = join(portableRoot, 'Web2Term.exe')
  mkdirSync(portableRoot)
  writeFileSync(executable, 'fixture')

  const ssh = { id: 'reused', name: 'SSH', host: 'same.invalid', port: 22, username: 'user', proxy: '' }
  const mysql = { id: 'from-old-workspace', name: 'MySQL', scope, hostId, host: ssh.host, port: 3306, username: ssh.username, database: '' }
  const installed = new ConversationStore(join(source, 'conversations.db'))
  try {
    installed.upsertSshHost({ ...ssh, secret: 'installed-secret' })
    installed.upsertSshHost({ ...ssh, id: 'sentinel', secret: '' })
    installed.upsertMysqlConnection({ ...mysql, secret: 'installed-mysql-secret' })
  } finally { installed.close() }
  const unlockInstalled = acquireWorkspaceLock(join(source, INSTALLED_WORKSPACE_LOCK))
  unlockInstalled()

  const open = host => {
    const portable = openPortableWorkspace(executable, () => host)
    const workspace = join(portable.workspace, 'conversations.db')
    try {
      const store = new ConversationStore(workspace, portable)
      return { portable, workspace, store, close() { try { store.close() } finally { portable.release() } } }
    } catch (error) {
      portable.release()
      throw error
    }
  }
  const readSequences = path => {
    const db = new DatabaseSync(path, { readOnly: true })
    try { return db.prepare('SELECT sequence FROM portable_connection_deletions ORDER BY sequence').all().map(row => row.sequence) }
    finally { db.close() }
  }
  const sshKey = `credential:ssh:${portableCredentialTargetKey(ssh.id, ssh.host, ssh.port, ssh.username)}`
  const mysqlKey = `credential:mysql:${portableCredentialTargetKey(mysql.id, scope, hostId, mysql.host, mysql.port, mysql.username)}`
  const cursor = 'portableHost:lastConnectionCredentialDeletion'
  const first = open('A')
  try {
    first.store.upsertSshHost({ ...ssh, id: 'first-deletion', secret: '' })
    first.store.removeSshHost('first-deletion')
  } finally { first.close() }
  const offline = open('B')
  try {
    assert.equal(offline.store.getSetting(cursor), '1')
    offline.store.upsertSshHost({ ...ssh, secret: 'offline-secret' })
    offline.store.setSettings({ [mysqlKey]: 'legacy-offline-secret', backendAuth: 'unrelated-login' })
  } finally { offline.close() }

  const live = open('A')
  try {
    live.store.removeSshHost(ssh.id)
    assert.equal(live.store.getSetting(cursor), '2')
    assert.equal(live.store.portableImportBlocker(), null)
    let checks = 0
    await assert.rejects(() => stageInstalledImport(source, live.portable, () => {
      if (++checks === 2) {
        const db = new DatabaseSync(join(live.portable.data, IMPORT_STAGE, 'workspace', 'conversations.db'))
        try {
          db.exec(`CREATE TABLE portable_connection_deletions (sequence INTEGER PRIMARY KEY,
            kind TEXT NOT NULL, connection_id TEXT NOT NULL, endpoints TEXT NOT NULL, cleared_kind INTEGER NOT NULL DEFAULT 0);
            CREATE TRIGGER fail_deletion_copy BEFORE INSERT ON portable_connection_deletions WHEN new.sequence=2
            BEGIN SELECT RAISE(ABORT, 'fixture deletion copy failure'); END`)
        } finally { db.close() }
      }
      return live.store.portableImportBlocker() === null
    }), /fixture deletion copy failure/)
    assert.deepEqual(readSequences(live.workspace), [1, 2])
    assert.equal(existsSync(join(live.portable.data, IMPORT_STAGE)), false)
    assert.equal(rawSettings(offline.portable.hostDatabase).get(sshKey), 'offline-secret')
    await stageInstalledImport(source, live.portable, () => live.store.portableImportBlocker() === null)
    assert.deepEqual(readSequences(live.workspace), [1, 2])
  } finally { live.close() }

  const imported = open('B')
  let importedCursor
  try {
    assert.deepEqual(readSequences(imported.workspace).slice(0, 2), [1, 2])
    importedCursor = Number(imported.store.getSetting(cursor))
    assert.ok(importedCursor >= 2)
    assert.deepEqual(imported.store.listSshHosts().map(row => row.id).sort(), ['reused', 'sentinel'])
    assert.equal(imported.store.getSshSecret(ssh.id), '')
    assert.equal(imported.store.getSetting(mysqlKey), null)
    assert.equal(imported.store.getSetting('backendAuth'), 'unrelated-login')
    imported.store.upsertSshHost({ ...ssh, secret: 'fresh-secret' })
  } finally { imported.close() }

  const deleting = open('A')
  try { deleting.store.removeSshHost(ssh.id) } finally { deleting.close() }
  const returning = open('B')
  try {
    assert.ok(Number(returning.store.getSetting(cursor)) > importedCursor)
    assert.equal(returning.store.getSetting(sshKey), null)
    assert.equal(returning.store.listSshHosts()[0].id, 'sentinel')
  } finally { returning.close() }
})

test('a failed host cleanup is retried after the workspace deletion has committed', t => {
  const { hostPath, withStore } = fixture(t)
  const id = 'retry'
  const [key] = withStore('A', store => saveConnections(store, id, 'endpoint'))
  const db = new DatabaseSync(hostPath('A'))
  try { db.exec(`CREATE TRIGGER fail_delete BEFORE DELETE ON settings WHEN old.key LIKE 'credential:ssh:%'
    BEGIN SELECT RAISE(ABORT, 'fixture host cleanup failure'); END`) }
  finally { db.close() }
  withStore('A', store => {
    assert.throws(() => store.removeSshHost(id), /fixture host cleanup failure/)
    assert.deepEqual(store.listSshHosts(), [])
    assert.equal(store.getSetting(key), 'endpoint-secret')
  })
  const recovery = new DatabaseSync(hostPath('A'))
  try { recovery.exec('DROP TRIGGER fail_delete') } finally { recovery.close() }
  withStore('A', store => assert.equal(store.getSetting(key), null))
})

test('installed connections continue to store their own inline credentials', t => {
  const { workspace, withStore } = fixture(t)
  withStore(undefined, store => {
    saveConnections(store, 'deleted', 'endpoint')
    saveConnections(store, 'kept', 'endpoint')
    store.removeSshHost('deleted')
    store.removeMysqlConnection('deleted')
    store.removeRedisConnection('deleted', scope, hostId)
    store.removeNacosConnection('deleted')
    assert.equal(store.getSshSecret('kept'), 'endpoint-secret')
    assert.equal(store.listMysqlConnections(scope, hostId)[0].secret, 'endpoint-secret')
    assert.equal(store.listRedisConnections(scope, hostId)[0].secret, 'endpoint-secret')
    assert.match(store.listNacosConnections(scope, hostId)[0].url, /token=endpoint/)
  })
  const db = new DatabaseSync(workspace, { readOnly: true })
  try { assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'portable_connection_%'").get(), undefined) }
  finally { db.close() }
})
