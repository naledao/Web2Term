package store

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
)

func TestChatRestoreAndReply(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "chat.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.db.ExecContext(ctx, `INSERT INTO user_account (id, public_id, email, nickname, role) VALUES
		(1, 'alice', 'alice@example.invalid', 'Alice', 'USER'),
		(2, 'admin', 'admin@example.invalid', 'Admin', 'ADMIN')`); err != nil {
		t.Fatal(err)
	}
	const room = DefaultChatRoomID
	original, err := db.CreateChatMessage(ctx, room, 1, ChatMessageInput{
		Content: "原文😊", Attachments: []ChatAttachment{{Name: "photo.png", Kind: "image"}},
	}, 100)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.SoftDeleteChatMessage(ctx, original.ID, 2, "test reason", 200); err != nil {
		t.Fatal(err)
	}
	reply, err := db.CreateChatMessage(ctx, room, 1, ChatMessageInput{Content: "回复", ReplyToID: &original.ID}, 300)
	if err != nil || reply.ReplyTo == nil || !reply.ReplyTo.Deleted || reply.ReplyTo.Content != "" || reply.ReplyTo.AttachmentCount != 0 {
		t.Fatalf("deleted quote must remain redacted: %+v %v", reply.ReplyTo, err)
	}
	msg, changed, err := db.RestoreChatMessage(ctx, original.ID, 2, 400)
	if err != nil || !changed || msg.Deleted || msg.DeletedAt != nil || msg.ID != original.ID || msg.Content != original.Content ||
		msg.CreatedAt != original.CreatedAt || len(msg.Attachments) != 1 || msg.Attachments[0] != original.Attachments[0] {
		t.Fatalf("unexpected restored message: %+v %v", msg, err)
	}
	if _, changed, err := db.RestoreChatMessage(ctx, original.ID, 2, 500); err != nil || changed {
		t.Fatalf("restore was not idempotent: changed=%v err=%v", changed, err)
	}
	if _, _, err := db.RestoreChatMessage(ctx, 999, 2, 500); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing message: %v", err)
	}
	var records int
	if err := db.db.QueryRowContext(ctx, `SELECT count(*) FROM chat_message_restore
		WHERE message_id = ? AND deleted_by = 2 AND deleted_at = 200 AND delete_reason = 'test reason'
		AND restored_by = 2 AND restored_at = 400`, original.ID).Scan(&records); err != nil || records != 1 {
		t.Fatalf("missing audit record: count=%d err=%v", records, err)
	}
	items, _, err := db.ListChatMessages(ctx, room, 0, 20)
	if err != nil || len(items) != 2 || items[1].ReplyTo == nil || items[1].ReplyTo.Deleted ||
		items[1].ReplyTo.Content != original.Content || items[1].ReplyTo.AttachmentCount != 1 {
		t.Fatalf("quote not restored: %+v %v", items, err)
	}
	checkSync := func(since int64, count int) {
		t.Helper()
		items, more, err := db.ListRestoredChatMessages(ctx, room, reply.ID, since, 10)
		if err != nil || more || len(items) != count || (count > 0 && items[0].ID != original.ID) {
			t.Fatalf("sync since %d: %+v %v", since, items, err)
		}
	}
	checkSync(400, 1)
	checkSync(401, 0)
	if _, err := db.SoftDeleteChatMessage(ctx, original.ID, 2, "again", 600); err != nil {
		t.Fatal(err)
	}
	checkSync(200, 0)
	if _, changed, err := db.RestoreChatMessage(ctx, original.ID, 2, 700); err != nil || !changed {
		t.Fatalf("second cycle: %v %v", changed, err)
	}
	checkSync(200, 1)
}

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
