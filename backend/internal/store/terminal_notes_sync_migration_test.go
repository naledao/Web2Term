package store

import (
	"path/filepath"
	"testing"
)

func TestTerminalNoteSyncMigrationPreservesExistingUploads(t *testing.T) {
	path := filepath.Join(t.TempDir(), "backend.db")
	old := legacyV2(t, path)
	ctx := t.Context()
	if _, err := old.db.Exec(releaseNotesSchema + feedbackSchema + adminSchema + terminalNotesSchema + "PRAGMA user_version = 6;"); err != nil {
		old.Close()
		t.Fatal(err)
	}
	var userID int64
	if err := old.db.QueryRow(`INSERT INTO user_account (public_id, email, nickname)
		VALUES ('usr_sync', 'sync@example.invalid', '测试账号') RETURNING id`).Scan(&userID); err != nil {
		old.Close()
		t.Fatal(err)
	}
	original := TerminalNote{
		TerminalNoteSummary: TerminalNoteSummary{ID: "58f58d34-04a3-4f9b-b8ed-4a3a3eeef840", Title: "老版本上传的说明", CreatedAt: 12345},
		ContentMD:           "# 原文",
	}
	if _, err := old.db.ExecContext(ctx, `INSERT INTO app_terminal_note (user_id, id, title, content_md, created_at)
		VALUES (?, ?, ?, ?, ?)`, userID, original.ID, original.Title, original.ContentMD, original.CreatedAt); err != nil {
		old.Close()
		t.Fatal(err)
	}
	if err := old.Close(); err != nil {
		t.Fatal(err)
	}

	next, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { next.Close() })
	if got, err := next.GetTerminalNote(ctx, userID, original.ID); err != nil || got != original {
		t.Fatalf("old upload lost: %+v, %v", got, err)
	}
	if err := next.UpdateTerminalNote(ctx, userID, original.ID, "", 1); err != nil {
		t.Fatalf("migrated upload could not be cleared: %v", err)
	}
}
