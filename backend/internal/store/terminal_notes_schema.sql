-- 补充说明上传记录。每行保存一份用户主动上传的 Markdown 副本。
CREATE TABLE app_terminal_note (
    -- 所属 Web2Term 账号 ID，由服务端根据当前登录态填写。
    user_id     INTEGER NOT NULL,
    -- 上传记录 ID。同一次上传重试时复用该 UUID。
    id          TEXT NOT NULL,
    -- 导入列表展示的标题。
    title       TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 120),
    -- 用于预览和导入的 Markdown 原文，最大 64 KiB。
    content_md  TEXT NOT NULL CHECK (length(CAST(content_md AS BLOB)) BETWEEN 1 AND 65536),
    -- 首次上传成功时的 Unix 毫秒时间戳，由服务端填写。
    created_at  INTEGER NOT NULL,
    PRIMARY KEY (user_id, id),
    FOREIGN KEY (user_id) REFERENCES user_account (id) ON DELETE CASCADE
);

-- 账号的导入列表按上传时间和记录 ID 倒序排列。
CREATE INDEX idx_app_terminal_note_user_created
    ON app_terminal_note (user_id, created_at DESC, id DESC);
