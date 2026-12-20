-- Additive table; keep PRAGMA user_version at 8 so binary rollback stays compatible.
CREATE TABLE IF NOT EXISTS online_machine_snapshot (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    sampled_at   INTEGER NOT NULL UNIQUE,
    online_count INTEGER NOT NULL CHECK (online_count >= 0),
    device_ids   TEXT NOT NULL DEFAULT '[]',
    device_os    TEXT NOT NULL DEFAULT '{}',
    source       TEXT NOT NULL DEFAULT 'auto' CHECK (source IN ('auto', 'manual')),
    created_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_online_machine_snapshot_sampled_at
    ON online_machine_snapshot (sampled_at DESC);
