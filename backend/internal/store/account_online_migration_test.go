package store

import (
	"path/filepath"
	"testing"
)

func TestAccountOnlineSchemaRemainsCompatibleWithVersion8(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "backend.db")
	old := legacyV2(t, path)
	t.Cleanup(func() { old.Close() })
	if _, err := old.db.ExecContext(ctx, releaseNotesSchema+feedbackSchema+adminSchema+terminalNotesSchema+
		terminalNotesSyncSchema+terminalNotesDeleteSchema+`PRAGMA user_version = 8;
		INSERT INTO user_account (public_id, email, nickname, last_login_at) VALUES
			('usr_existing', 'existing@example.invalid', 'Existing', 1000),
			('usr_never', 'never@example.invalid', 'Never', NULL);`); err != nil {
		t.Fatal(err)
	}
	if err := old.Close(); err != nil {
		t.Fatal(err)
	}
	checkOnline := func(db *Store, publicID string, want int64) {
		t.Helper()
		user, err := db.GetAdminUser(ctx, publicID)
		if err != nil {
			t.Fatal(err)
		}
		if want == 0 && user.LastOnlineAt == nil {
			return
		}
		if user.LastOnlineAt == nil || *user.LastOnlineAt != want {
			t.Fatalf("unexpected online time for %s, want %d: %+v", publicID, want, user)
		}
	}
	checkVersion := func(db *Store) {
		t.Helper()
		var version int
		if err := db.db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil || version != 8 {
			t.Fatalf("schema version: %d, %v", version, err)
		}
	}
	db, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	checkVersion(db)
	checkOnline(db, "usr_existing", 1000)
	checkOnline(db, "usr_never", 0)
	// The draft schema used the same column at version 9. Keep its newer confirmation.
	if _, err := db.db.ExecContext(ctx, `UPDATE user_account SET last_online_at = 2000 WHERE public_id = 'usr_existing';
		PRAGMA user_version = 9;`); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	draft, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { draft.Close() })
	checkVersion(draft)
	checkOnline(draft, "usr_existing", 2000)
	// The previous binary updates only last_login_at when a user logs in during rollback.
	if _, err := draft.db.ExecContext(ctx, "UPDATE user_account SET last_login_at = 3000 WHERE public_id = 'usr_existing'"); err != nil {
		t.Fatal(err)
	}
	if err := draft.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { reopened.Close() })
	checkVersion(reopened)
	checkOnline(reopened, "usr_existing", 3000)
	checkOnline(reopened, "usr_never", 0)
}
