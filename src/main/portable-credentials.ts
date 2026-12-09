import type { DatabaseSync } from 'node:sqlite'
import { PORTABLE_CONNECTION_CREDENTIAL_PREFIXES, portableCredentialTargetKey } from './portable-settings'
import type { PortableConnectionKind } from './portable-settings'

const TABLES: Record<PortableConnectionKind, string> = {
  ssh: 'ssh_hosts', mysql: 'mysql_connections', redis: 'redis_connections', nacos: 'nacos_connections'
}
const KINDS = Object.keys(TABLES) as PortableConnectionKind[]
const APPLIED_DELETION = 'portableHost:lastConnectionCredentialDeletion'
const ENDPOINT_DIGEST = /^[a-f0-9]{64}$/i

const DELETIONS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS main.portable_connection_deletions (
    sequence INTEGER PRIMARY KEY,
    kind TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    endpoints TEXT NOT NULL,
    cleared_kind INTEGER NOT NULL DEFAULT 0
  );`

function deletionColumns(db: DatabaseSync): string[] {
  return db.prepare('PRAGMA main.table_info(portable_connection_deletions)').all().map(row => String(row.name))
}

function ensureDeletionSchema(db: DatabaseSync): void {
  db.exec(DELETIONS_SCHEMA)
  if (!deletionColumns(db).includes('cleared_kind')) {
    db.exec('ALTER TABLE main.portable_connection_deletions ADD COLUMN cleared_kind INTEGER NOT NULL DEFAULT 0')
  }
}

function transaction(db: DatabaseSync, write: () => void): void {
  db.exec('BEGIN IMMEDIATE')
  try {
    write()
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

/** Host databases survive installed imports and continue reading the same deletion sequences. */
export function stagePortableConnectionDeletions(previous: DatabaseSync | undefined, destination: DatabaseSync): void {
  const columns = previous ? deletionColumns(previous) : []
  const clearedKind = columns.includes('cleared_kind') ? 'cleared_kind' : '0 AS cleared_kind'
  const read = previous && columns.length ? previous.prepare(`SELECT sequence, kind, connection_id, endpoints, ${clearedKind}
    FROM main.portable_connection_deletions`) : undefined
  read?.setReadBigInts(true)
  transaction(destination, () => {
    ensureDeletionSchema(destination)
    const insert = destination.prepare(`INSERT INTO main.portable_connection_deletions
      (sequence, kind, connection_id, endpoints, cleared_kind) VALUES (?, ?, ?, ?, ?)`)
    if (read) {
      for (const row of read.iterate()) insert.run(row.sequence, row.kind, row.connection_id, row.endpoints, row.cleared_kind)
    }
    // The previous workspace is empty. Clear even untracked legacy keys before any host
    // loads the newly imported connections, which could reuse an old ID and endpoint.
    for (const kind of KINDS) insert.run(null, kind, '', '[]', 1)
  })
}

/** The shared workspace tracks endpoint digests. Secret values are local to the attached host database. */
export class PortableConnectionCredentials {
  constructor(private readonly db: DatabaseSync) {}

  initialize(): void {
    this.db.exec(`CREATE TABLE IF NOT EXISTS main.portable_connection_endpoints (
      kind TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      endpoint TEXT NOT NULL,
      PRIMARY KEY (kind, connection_id, endpoint)
    );`)
    ensureDeletionSchema(this.db)
    transaction(this.db, () => {
      for (const kind of KINDS) {
        this.rememberCurrentEndpoints(kind)
        const table = TABLES[kind]
        // An older version can delete a connection without recording its deletion.
        for (const { connection_id: id } of this.db.prepare(`SELECT DISTINCT endpoint.connection_id
          FROM main.portable_connection_endpoints endpoint WHERE endpoint.kind=?
          AND NOT EXISTS (SELECT 1 FROM main.${table} connection WHERE connection.id=endpoint.connection_id)`).all(kind)) {
          this.recordDeletion(kind, String(id))
        }
        this.clearOrphanedAuthorizationFlags('main', kind)
      }
    })
    this.applyDeletions(true)
  }

  private rememberCurrentEndpoints(kind: PortableConnectionKind): void {
    const table = TABLES[kind]
    const columns = kind === 'ssh' ? 'host, port, username'
      : `machine_scope, host_id, ${kind === 'nacos' ? 'url' : 'host, port, username'}${kind === 'redis' ? ', tls' : ''}`
    const insert = this.db.prepare('INSERT OR IGNORE INTO main.portable_connection_endpoints VALUES (?, ?, ?)')
    for (const row of this.db.prepare(`SELECT id, ${columns} FROM main.${table}`).all()) {
      const id = String(row.id)
      const parts: Array<string | number | boolean> = [id]
      if (kind !== 'ssh') parts.push(String(row.machine_scope), String(row.host_id))
      if (kind === 'nacos') parts.push(String(row.url))
      else parts.push(String(row.host), Number(row.port), String(row.username))
      if (kind === 'redis') parts.push(Boolean(row.tls))
      insert.run(kind, id, portableCredentialTargetKey(...parts))
    }
  }

  save(kind: PortableConnectionKind, id: string, endpoint: string, writeConnection: () => void): void {
    this.applyDeletions()
    // The attached WAL databases can commit independently after a power loss. A host
    // credential must already have a durable owner before the local secret can be saved.
    this.db.prepare('INSERT OR IGNORE INTO main.portable_connection_endpoints VALUES (?, ?, ?)').run(kind, id, endpoint)
    transaction(this.db, writeConnection)
  }

  remove(kind: PortableConnectionKind, id: string, deleteConnection: () => boolean): void {
    transaction(this.db, () => {
      if (deleteConnection()) this.recordDeletion(kind, id)
    })
    this.applyDeletions(true)
  }

  private recordDeletion(kind: PortableConnectionKind, id: string): void {
    const endpoints = this.db.prepare('SELECT endpoint FROM main.portable_connection_endpoints WHERE kind=? AND connection_id=?')
      .all(kind, id).map(row => row.endpoint)
    this.db.prepare(`INSERT INTO main.portable_connection_deletions (kind, connection_id, endpoints, cleared_kind)
      SELECT ?, ?, ?, NOT EXISTS (SELECT 1 FROM main.${TABLES[kind]})`)
      .run(kind, id, JSON.stringify(endpoints))
    this.db.prepare('DELETE FROM main.portable_connection_endpoints WHERE kind=? AND connection_id=?').run(kind, id)
    this.db.prepare('DELETE FROM main.settings WHERE key=?').run(`credentialRequired:${kind}:${id}`)
  }

  private applyDeletions(sweepLegacy = false): void {
    // Commit the workspace deletion first. A host commits its cleanup and cursor together,
    // so closing or losing power between the two commits leaves the deletion replayable.
    transaction(this.db, () => {
      const cursor = this.db.prepare('SELECT value FROM host.settings WHERE key=?').get(APPLIED_DELETION)?.value ?? '0'
      const read = this.db.prepare(`SELECT sequence, kind, connection_id, endpoints, cleared_kind FROM main.portable_connection_deletions
        WHERE sequence>CAST(? AS INTEGER) ORDER BY sequence`)
      read.setReadBigInts(true)
      const deletions = read.all(cursor)
      const remove = this.db.prepare('DELETE FROM host.settings WHERE key=?')
      for (const row of deletions) {
        const kind = row.kind as PortableConnectionKind
        if (row.cleared_kind) {
          this.clearHostCredentialKind(kind)
          continue
        }
        const id = String(row.connection_id)
        const endpoints: string[] = JSON.parse(String(row.endpoints))
        // A pre-release build stored some credentials directly under the connection ID.
        if (!ENDPOINT_DIGEST.test(id)) endpoints.push(id)
        for (const prefix of PORTABLE_CONNECTION_CREDENTIAL_PREFIXES[kind]) {
          for (const endpoint of endpoints) remove.run(prefix + endpoint)
        }
        remove.run(`credentialRequired:${kind}:${id}`)
      }
      if (deletions.length) {
        this.db.prepare('INSERT OR REPLACE INTO host.settings (key, value) VALUES (?, ?)')
          .run(APPLIED_DELETION, String(deletions[deletions.length - 1].sequence))
      }
      if (sweepLegacy || deletions.length) this.clearUnownedHostCredentials()
    })
  }

  private clearUnownedHostCredentials(): void {
    for (const kind of KINDS) {
      this.clearOrphanedAuthorizationFlags('host', kind)
      // Untracked legacy hashes cannot be attributed to a connection. They are safe to purge
      // when this kind has no live connections, including any which might use a historic endpoint.
      if (!this.db.prepare(`SELECT 1 FROM main.${TABLES[kind]} LIMIT 1`).get()) this.clearHostCredentialKind(kind)
    }
  }

  private clearHostCredentialKind(kind: PortableConnectionKind): void {
    const remove = this.db.prepare('DELETE FROM host.settings WHERE key GLOB ?')
    for (const prefix of PORTABLE_CONNECTION_CREDENTIAL_PREFIXES[kind]) remove.run(prefix + '*')
    remove.run(`credentialRequired:${kind}:*`)
  }

  private clearOrphanedAuthorizationFlags(schema: 'main' | 'host', kind: PortableConnectionKind): void {
    const prefix = `credentialRequired:${kind}:`
    this.db.prepare(`DELETE FROM ${schema}.settings WHERE key GLOB ?
      AND NOT EXISTS (SELECT 1 FROM main.${TABLES[kind]} WHERE id=substr(key, ?))`).run(prefix + '*', prefix.length + 1)
  }
}
