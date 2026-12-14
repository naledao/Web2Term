-- Additive table; keep PRAGMA user_version at 8 so binary rollback stays compatible.
CREATE TABLE IF NOT EXISTS deepseek_model_config (
    id              INTEGER PRIMARY KEY CHECK (id = 1),
    model_name      TEXT NOT NULL CHECK (length(trim(model_name)) BETWEEN 1 AND 120),
    thinking_effort TEXT NOT NULL DEFAULT '' CHECK (length(thinking_effort) <= 64),
    updated_at      INTEGER NOT NULL DEFAULT 0
);

INSERT OR IGNORE INTO deepseek_model_config (id, model_name, thinking_effort, updated_at)
VALUES (1, 'DeepSeek-V4.1-Flash-1017', 'high', 0);
