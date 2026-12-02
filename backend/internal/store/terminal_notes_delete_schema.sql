-- 只保留已删除记录的账号与 ID，避免迟到的首次上传重试恢复已删除正文。
CREATE TABLE app_terminal_note_deleted (
    user_id INTEGER NOT NULL,
    id      TEXT NOT NULL,
    PRIMARY KEY (user_id, id),
    FOREIGN KEY (user_id) REFERENCES user_account (id) ON DELETE CASCADE
) WITHOUT ROWID;
