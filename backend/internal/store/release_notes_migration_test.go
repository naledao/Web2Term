package store

import (
	"database/sql"
	"path/filepath"
	"testing"
)

func legacyV2(t *testing.T, path string) *Store {
	t.Helper()
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(schema + authSchema + "PRAGMA user_version = 2;"); err != nil {
		db.Close()
		t.Fatal(err)
	}
	return &Store{db: db}
}

func TestReleaseNotesMigrationPreservesAccountsDevicesAndReadState(t *testing.T) {
	path := filepath.Join(t.TempDir(), "backend.db")
	old := legacyV2(t, path)
	ctx := t.Context()
	const fixtureEmail = "fixture@example.invalid"
	const fixturePublicID = "usr_fixture"
	var userID int64
	if err := old.db.QueryRowContext(ctx, `INSERT INTO user_account (public_id, email, nickname)
		VALUES (?, ?, ?) RETURNING id`, fixturePublicID, fixtureEmail, fixtureEmail).Scan(&userID); err != nil {
		t.Fatal(err)
	}
	if ok, err := old.Connect(ctx, userID, deviceID, "saved device"); err != nil || !ok {
		t.Fatalf("old device: %v %v", ok, err)
	}
	if err := old.ReserveCode(ctx, "pending@example.invalid", []byte("pending-hash"), 1100); err != nil {
		t.Fatal(err)
	}
	if err := old.Close(); err != nil {
		t.Fatal(err)
	}

	db, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	saved, err := db.UserByID(ctx, userID)
	if err != nil || saved.PublicID != fixturePublicID || saved.Email != fixtureEmail {
		t.Fatalf("account lost: %+v %v", saved, err)
	}
	devices, err := db.List(ctx, userID)
	if err != nil || len(devices) != 1 || devices[0].DeviceName != "saved device" || devices[0].OnlineStatus != 0 {
		t.Fatalf("devices lost: %+v %v", devices, err)
	}
	if _, err := db.LoginWithCode(ctx, "pending@example.invalid", []byte("pending-hash"), 1101, "usr_pending"); err != nil {
		t.Fatalf("pending login code lost: %v", err)
	}
	var version int
	if err := db.db.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version != 8 {
		t.Fatalf("schema version: %d %v", version, err)
	}
	status := Published
	note, err := db.CreateReleaseNote(ctx, NoteInput{Version: "0.1.200", Title: "release", ContentHTML: "<p>HTML</p>", Status: &status}, 2000)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.MarkReleaseNoteRead(ctx, note.ID, machineA, "windows", 2001); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err = Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	detail, err := db.GetReleaseNote(ctx, note.ID, machineA, "windows", 3000)
	if err != nil || !detail.IsRead || detail.ReadAt == nil || *detail.ReadAt != 2001 {
		t.Fatalf("read state lost on reopen: %+v %v", detail, err)
	}
	if _, err := db.UserByID(ctx, userID); err != nil {
		t.Fatal("account missing after reopen:", err)
	}
}

func TestReleaseNotePlatformMigration(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "backend.db")
	old := legacyV2(t, path)
	if _, err := old.db.ExecContext(ctx, releaseNotesSchema+`
		PRAGMA user_version = 3;
		INSERT INTO app_release_note(id,version,title,content_html,status,published_at,created_at,updated_at)
		VALUES (13,'1.2.3','legacy','<p>html</p>',1,100,90,95),(42,'1.2.4','remove','',0,NULL,100,100);
		DELETE FROM app_release_note WHERE id=42;
		INSERT INTO app_release_note_read VALUES ('`+machineA+`',13,110);`); err != nil {
		t.Fatal(err)
	}
	if err := old.Close(); err != nil {
		t.Fatal(err)
	}
	db, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, platform := range []string{"windows", "macos"} {
		n, err := db.GetReleaseNote(ctx, 13, machineA, platform, 200)
		if err != nil || n.Platform != "all" || n.ContentHTML != "<p>html</p>" || n.ReadAt == nil || *n.ReadAt != 110 {
			t.Fatalf("migrated detail: %+v %v", n, err)
		}
	}
	in := input("1.2.3", Published, nil)
	in.Platform = "macos"
	n := create(t, db, in, 200)
	if n.ID <= 42 {
		t.Fatal("reused deleted ID")
	}
	if err := db.DeleteReleaseNote(ctx, 13); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := db.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM app_release_note_read").Scan(&count); err != nil || count != 0 {
		t.Fatalf("read history did not cascade: %d %v", count, err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if got, err := reopened.GetAdminReleaseNote(ctx, n.ID); err != nil || got.Platform != "macos" {
		t.Fatalf("platform lost on reopen: %+v %v", got, err)
	}
}

func TestFailedReleaseNotesMigrationRollsBack(t *testing.T) {
	path := filepath.Join(t.TempDir(), "backend.db")
	old := legacyV2(t, path)
	// A conflicting table forces the migration to fail after its first DDL.
	if _, err := old.db.Exec("CREATE TABLE app_release_note_read (unexpected INTEGER)"); err != nil {
		t.Fatal(err)
	}
	old.Close()
	if next, err := Open(t.Context(), path); err == nil {
		next.Close()
		t.Fatal("conflicting migration was accepted")
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var version, created int
	if err := db.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version != 2 {
		t.Fatalf("version changed on failure: %d %v", version, err)
	}
	if err := db.QueryRow("SELECT COUNT(*) FROM sqlite_master WHERE name = 'app_release_note'").Scan(&created); err != nil || created != 0 {
		t.Fatalf("partially applied table persisted: %d %v", created, err)
	}
}
