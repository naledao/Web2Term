-- Run inside the initialization transaction, with foreign keys enabled.
-- Rebuild both tables: dropping the old parent first would cascade into read history.
ALTER TABLE app_release_note RENAME TO legacy_release_note;
ALTER TABLE app_release_note_read RENAME TO legacy_release_note_read;
DROP INDEX idx_app_release_note_published;
DROP INDEX idx_app_release_note_read_note;

CREATE TABLE app_release_note (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    platform     TEXT NOT NULL DEFAULT 'windows' CHECK (platform IN ('windows', 'macos', 'all')),
    version      TEXT NOT NULL COLLATE BINARY
                 CHECK (length(version) BETWEEN 1 AND 32 AND version = trim(version)),
    title        TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
    content_html TEXT NOT NULL,
    status       INTEGER NOT NULL DEFAULT 0 CHECK (status IN (0, 1, 2)),
    published_at INTEGER,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL,
    CONSTRAINT uk_app_release_note_platform_version UNIQUE (platform, version),
    CONSTRAINT chk_app_release_note_published CHECK (
        status <> 1 OR (published_at IS NOT NULL AND length(trim(content_html)) > 0)
    )
);

-- Preserve the high-water mark even if the highest ID has been deleted.
INSERT INTO sqlite_sequence (name, seq)
    SELECT 'app_release_note', seq FROM sqlite_sequence WHERE name = 'legacy_release_note';
INSERT INTO app_release_note (id, platform, version, title, content_html, status, published_at, created_at, updated_at)
    SELECT id, 'all', version, title, content_html, status, published_at, created_at, updated_at FROM legacy_release_note;

CREATE TABLE app_release_note_read (
    machine_id      TEXT NOT NULL COLLATE BINARY CHECK (length(machine_id) = 36),
    release_note_id INTEGER NOT NULL,
    read_at         INTEGER NOT NULL,
    PRIMARY KEY (machine_id, release_note_id),
    FOREIGN KEY (release_note_id) REFERENCES app_release_note (id) ON DELETE CASCADE
);
INSERT INTO app_release_note_read (machine_id, release_note_id, read_at)
    SELECT machine_id, release_note_id, read_at FROM legacy_release_note_read;

DROP TABLE legacy_release_note_read;
DROP TABLE legacy_release_note;
CREATE INDEX idx_app_release_note_published ON app_release_note (status, published_at DESC, id DESC, platform);
CREATE INDEX idx_app_release_note_read_note ON app_release_note_read (release_note_id);
