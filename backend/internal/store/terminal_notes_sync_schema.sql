-- 允许清空已关联的说明，并按保存版本拒绝迟到的旧正文。
ALTER TABLE app_terminal_note RENAME TO app_terminal_note_v6;
DROP INDEX idx_app_terminal_note_user_created;

CREATE TABLE app_terminal_note (
    -- 所属 Web2Term 账号 ID，由服务端根据当前登录态填写。
    user_id       INTEGER NOT NULL,
    -- 首次上传分配的记录 ID，后续保存沿用。
    id            TEXT NOT NULL,
    -- 导入列表展示的标题。
    title         TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 120),
    -- 当前 Markdown 原文，允许清空，最大 64 KiB。
    content_md    TEXT NOT NULL CHECK (length(CAST(content_md AS BLOB)) <= 65536),
    -- 首次上传成功时的 Unix 毫秒时间戳。
    created_at    INTEGER NOT NULL,
    -- 最近一次同步的保存版本。旧记录和首次上传从 0 开始。
    sync_revision INTEGER NOT NULL DEFAULT 0 CHECK (sync_revision >= 0),
    PRIMARY KEY (user_id, id),
    FOREIGN KEY (user_id) REFERENCES user_account (id) ON DELETE CASCADE
);

INSERT INTO app_terminal_note (user_id, id, title, content_md, created_at)
SELECT user_id, id, title, content_md, created_at FROM app_terminal_note_v6;
DROP TABLE app_terminal_note_v6;

CREATE INDEX idx_app_terminal_note_user_created
    ON app_terminal_note (user_id, created_at DESC, id DESC);
