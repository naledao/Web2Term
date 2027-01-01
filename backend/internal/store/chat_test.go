package store

import (
	"context"
	"path/filepath"
	"testing"
)

func TestChatStoreLifecycleAndSoftDelete(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "chat.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	// Create two users: one normal user and one admin.
	hash := make([]byte, 32)
	if err := db.ReserveCode(ctx, "alice@example.com", hash, 100); err != nil {
		t.Fatal(err)
	}
	alice, err := db.LoginWithCode(ctx, "alice@example.com", hash, 100, "pub-alice")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.ReserveCode(ctx, "admin@example.com", hash, 100); err != nil {
		t.Fatal(err)
	}
	admin, err := db.LoginWithCode(ctx, "admin@example.com", hash, 100, "pub-admin")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.SetUserRole(ctx, admin.ID, "ADMIN"); err != nil {
		t.Fatal(err)
	}

	room, err := db.GetChatRoom(ctx, DefaultChatRoomID)
	if err != nil || room.ID != DefaultChatRoomID {
		t.Fatalf("expected default lobby room, got %+v, err=%v", room, err)
	}

	m1, err := db.CreateChatMessage(ctx, DefaultChatRoomID, alice.ID, ChatMessageInput{
		Content: "hello everyone",
		Attachments: []ChatAttachment{{
			URL: "https://example.invalid/minio/file-service/2027/01/01/a.png", Name: "a.png", MimeType: "image/png", Size: 123, Kind: "image",
		}},
	}, 1000)
	if err != nil {
		t.Fatal(err)
	}
	if m1.Sender.Nickname != "al***@example.com" {
		t.Fatalf("expected masked default email nickname, got %q", m1.Sender.Nickname)
	}

	m2, err := db.CreateChatMessage(ctx, DefaultChatRoomID, admin.ID, ChatMessageInput{
		Content:   "welcome!",
		ReplyToID: &m1.ID,
	}, 2000)
	if err != nil {
		t.Fatal(err)
	}
	if m2.ReplyTo == nil || m2.ReplyTo.ID != m1.ID || m2.ReplyTo.Content != "hello everyone" || m2.ReplyTo.AttachmentCount != 1 {
		t.Fatalf("unexpected reply preview: %+v", m2.ReplyTo)
	}

	m3, err := db.CreateChatMessage(ctx, DefaultChatRoomID, alice.ID, ChatMessageInput{Content: "third message"}, 3000)
	if err != nil {
		t.Fatal(err)
	}

	// Cursor pagination: latest 2 then older before m2.ID.
	page1, hasMore, err := db.ListChatMessages(ctx, DefaultChatRoomID, 0, 2)
	if err != nil {
		t.Fatal(err)
	}
	if !hasMore || len(page1) != 2 || page1[0].ID != m2.ID || page1[1].ID != m3.ID {
		t.Fatalf("unexpected first page: hasMore=%v items=%+v", hasMore, page1)
	}
	page2, hasMore, err := db.ListChatMessages(ctx, DefaultChatRoomID, page1[0].ID, 2)
	if err != nil {
		t.Fatal(err)
	}
	if hasMore || len(page2) != 1 || page2[0].ID != m1.ID {
		t.Fatalf("unexpected second page: hasMore=%v items=%+v", hasMore, page2)
	}

	// Unread count for admin: m3 was sent by alice after m2 (which admin implicitly read).
	_, unread, err := db.GetChatReadState(ctx, admin.ID, DefaultChatRoomID)
	if err != nil || unread != 1 {
		t.Fatalf("expected 1 unread message for admin, got %d (err=%v)", unread, err)
	}

	// Admin logically deletes m1.
	del, err := db.SoftDeleteChatMessage(ctx, m1.ID, admin.ID, "off-topic", 4000)
	if err != nil {
		t.Fatal(err)
	}
	if del.AlreadyDeleted || del.DeletedAt != 4000 || del.RoomID != DefaultChatRoomID {
		t.Fatalf("unexpected delete result: %+v", del)
	}
	// Idempotent second delete preserves original timestamp.
	delAgain, err := db.SoftDeleteChatMessage(ctx, m1.ID, admin.ID, "ignored", 5000)
	if err != nil || !delAgain.AlreadyDeleted || delAgain.DeletedAt != 4000 {
		t.Fatalf("expected idempotent delete, got %+v (err=%v)", delAgain, err)
	}

	// Listing after soft delete strips content & attachments, and redacts reply preview in m2.
	all, _, err := db.ListChatMessages(ctx, DefaultChatRoomID, 0, 10)
	if err != nil {
		t.Fatal(err)
	}
	if !all[0].Deleted || all[0].Content != "" || len(all[0].Attachments) != 0 {
		t.Fatalf("soft-deleted message leaked payload: %+v", all[0])
	}
	if all[1].ReplyTo == nil || !all[1].ReplyTo.Deleted || all[1].ReplyTo.Content != "" || all[1].ReplyTo.AttachmentCount != 0 {
		t.Fatalf("reply preview to soft-deleted message leaked payload: %+v", all[1].ReplyTo)
	}

	// Sync since m1.ID and deletedSince=3500 returns m2, m3 and deletedIDs=[m1.ID].
	synced, deletedIDs, syncMore, err := db.SyncChatMessages(ctx, DefaultChatRoomID, m1.ID, 3500, 50)
	if err != nil {
		t.Fatal(err)
	}
	if syncMore || len(synced) != 2 || len(deletedIDs) != 1 || deletedIDs[0] != m1.ID {
		t.Fatalf("unexpected sync result: items=%d deleted=%v more=%v", len(synced), deletedIDs, syncMore)
	}

	// Verify row still exists in SQLite with audit columns preserved.
	var storedContent, reason string
	var deletedBy int64
	if err := db.db.QueryRowContext(ctx,
		`SELECT content, deleted_by, delete_reason FROM chat_message WHERE id = ?`, m1.ID,
	).Scan(&storedContent, &deletedBy, &reason); err != nil {
		t.Fatal(err)
	}
	if storedContent != "hello everyone" || deletedBy != admin.ID || reason != "off-topic" {
		t.Fatalf("expected audit fields preserved in DB, got content=%q deletedBy=%d reason=%q", storedContent, deletedBy, reason)
	}
}
