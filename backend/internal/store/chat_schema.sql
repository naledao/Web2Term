-- Additive community chat tables. Kept compatible with schema user_version 8
-- so deployment rollback to an older backend binary can still open SQLite.
CREATE TABLE IF NOT EXISTS chat_room (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    created_at  INTEGER NOT NULL
);

INSERT OR IGNORE INTO chat_room (id, name, description, created_at)
VALUES ('lobby', 'Web2Term 交流群', 'Web2Term 用户实时交流群', CAST(strftime('%s', 'now') AS INTEGER) * 1000);

CREATE TABLE IF NOT EXISTS chat_message (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id          TEXT NOT NULL,
    user_id          INTEGER NOT NULL,
    content          TEXT NOT NULL DEFAULT '' CHECK (length(content) <= 4000),
    attachments_json TEXT NOT NULL DEFAULT '[]',
    reply_to_id      INTEGER,
    created_at       INTEGER NOT NULL,
    deleted_at       INTEGER,
    deleted_by       INTEGER,
    delete_reason    TEXT CHECK (delete_reason IS NULL OR length(delete_reason) <= 200),
    FOREIGN KEY (room_id) REFERENCES chat_room (id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES user_account (id) ON DELETE CASCADE,
    FOREIGN KEY (reply_to_id) REFERENCES chat_message (id) ON DELETE SET NULL,
    FOREIGN KEY (deleted_by) REFERENCES user_account (id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_message_room_id
    ON chat_message (room_id, id DESC);

CREATE INDEX IF NOT EXISTS idx_chat_message_room_user_id
    ON chat_message (room_id, user_id, id DESC);

CREATE INDEX IF NOT EXISTS idx_chat_message_room_deleted
    ON chat_message (room_id, deleted_at)
    WHERE deleted_at IS NOT NULL;

-- Archive each completed deletion before clearing the active moderation fields.
CREATE TABLE IF NOT EXISTS chat_message_restore (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id    INTEGER NOT NULL REFERENCES chat_message (id) ON DELETE CASCADE,
    deleted_at    INTEGER NOT NULL,
    deleted_by    INTEGER REFERENCES user_account (id) ON DELETE SET NULL,
    delete_reason TEXT,
    restored_at   INTEGER NOT NULL,
    restored_by   INTEGER REFERENCES user_account (id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_message_restore_time
    ON chat_message_restore (restored_at, message_id);

CREATE TABLE IF NOT EXISTS chat_read_state (
    user_id              INTEGER NOT NULL,
    room_id              TEXT NOT NULL,
    last_read_message_id INTEGER NOT NULL DEFAULT 0,
    updated_at           INTEGER NOT NULL,
    PRIMARY KEY (user_id, room_id),
    FOREIGN KEY (user_id) REFERENCES user_account (id) ON DELETE CASCADE,
    FOREIGN KEY (room_id) REFERENCES chat_room (id) ON DELETE CASCADE
);

-- Structured @mentions (target_user_id IS NULL denotes @所有人).
CREATE TABLE IF NOT EXISTS chat_message_mention (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id       INTEGER NOT NULL REFERENCES chat_message (id) ON DELETE CASCADE,
    target_user_id   INTEGER REFERENCES user_account (id) ON DELETE CASCADE,
    display_nickname TEXT NOT NULL DEFAULT ''
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_mention_msg_user
    ON chat_message_mention (message_id, COALESCE(target_user_id, 0));

CREATE INDEX IF NOT EXISTS idx_chat_mention_target
    ON chat_message_mention (target_user_id, message_id DESC);
