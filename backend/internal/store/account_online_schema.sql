ALTER TABLE user_account ADD COLUMN last_online_at INTEGER;

UPDATE user_account SET last_online_at = last_login_at WHERE last_login_at IS NOT NULL;
