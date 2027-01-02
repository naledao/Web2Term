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

func TestChatMentionsAndMembers(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "chat-mentions.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	if _, err := db.db.ExecContext(ctx, `INSERT INTO user_account (id, public_id, email, nickname, role, enabled) VALUES
		(1, 'usr_11111111111111111111111111111111', 'secret12345@qq.com', 'secret12345@qq.com', 'USER', 1),
		(2, 'usr_22222222222222222222222222222222', 'niba@example.invalid', '泥巴', 'ADMIN', 1),
		(3, 'usr_33333333333333333333333333333333', 'lurker@example.invalid', '潜水员', 'USER', 1),
		(4, 'usr_44444444444444444444444444444444', 'disabled@example.invalid', '禁用号', 'USER', 0)`); err != nil {
		t.Fatal(err)
	}

	const room = DefaultChatRoomID
	m1, err := db.CreateChatMessage(ctx, room, 2, ChatMessageInput{
		Content:          "@se***@qq.com 晚上好",
		MentionPublicIDs: []string{"usr_11111111111111111111111111111111", "usr_11111111111111111111111111111111", "usr_44444444444444444444444444444444"},
	}, 1000)
	if err != nil {
		t.Fatal(err)
	}
	if len(m1.Mentions) != 1 || m1.Mentions[0].PublicID != "usr_11111111111111111111111111111111" || m1.Mentions[0].Nickname != "se***@qq.com" || m1.MentionAll {
		t.Fatalf("unexpected m1 mentions: %+v", m1)
	}

	m2, err := db.CreateChatMessage(ctx, room, 2, ChatMessageInput{
		Content:          "@所有人 @se***@qq.com 发版啦",
		MentionPublicIDs: []string{"usr_11111111111111111111111111111111"},
		MentionAll:       true,
	}, 2000)
	if err != nil {
		t.Fatal(err)
	}
	if !m2.MentionAll || len(m2.Mentions) != 1 {
		t.Fatalf("unexpected m2 mentions: %+v", m2)
	}

	// User 1 has 2 unread mentions (m2 counted once despite both @all and direct mention).
	total, ids, err := db.ListUnreadChatMentions(ctx, 1, room, 0, 50)
	if err != nil || total != 2 || len(ids) != 2 || ids[0] != m1.ID || ids[1] != m2.ID {
		t.Fatalf("unexpected unread mentions for user 1: total=%d ids=%v err=%v", total, ids, err)
	}
	// Sender (user 2) does not get self-mention unread count even on @all.
	totalSelf, idsSelf, err := db.ListUnreadChatMentions(ctx, 2, room, 0, 50)
	if err != nil || totalSelf != 0 || len(idsSelf) != 0 {
		t.Fatalf("sender should not count own mentions: total=%d ids=%v err=%v", totalSelf, idsSelf, err)
	}

	// Soft-deleting m1 hides its mentions and drops it from unread mentions; restoring brings them back.
	if _, err := db.SoftDeleteChatMessage(ctx, m1.ID, 2, "cleanup", 3000); err != nil {
		t.Fatal(err)
	}
	total, ids, err = db.ListUnreadChatMentions(ctx, 1, room, 0, 50)
	if err != nil || total != 1 || len(ids) != 1 || ids[0] != m2.ID {
		t.Fatalf("deleted mention still counted: total=%d ids=%v err=%v", total, ids, err)
	}
	listed, _, err := db.ListChatMessages(ctx, room, 0, 10)
	if err != nil || len(listed) != 2 || len(listed[0].Mentions) != 0 || listed[0].MentionAll || !listed[1].MentionAll {
		t.Fatalf("unexpected listed mentions after soft delete: %+v %v", listed, err)
	}
	restored, changed, err := db.RestoreChatMessage(ctx, m1.ID, 2, 4000)
	if err != nil || !changed || len(restored.Mentions) != 1 {
		t.Fatalf("restored message lost mentions: %+v changed=%v err=%v", restored, changed, err)
	}
	total, ids, err = db.ListUnreadChatMentions(ctx, 1, room, 0, 50)
	if err != nil || total != 2 || len(ids) != 2 {
		t.Fatalf("restored mention not recounted: total=%d ids=%v err=%v", total, ids, err)
	}

	// Members list: online user 1 + speaker user 2; offline non-speaker user 3 excluded; raw email cannot be probed.
	members, err := db.ListChatMembers(ctx, room, []int64{1}, "", 20)
	if err != nil || len(members) != 2 || members[0].PublicID != "usr_11111111111111111111111111111111" || !members[0].Online || members[1].PublicID != "usr_22222222222222222222222222222222" || members[1].Online {
		t.Fatalf("unexpected members ordering: %+v %v", members, err)
	}
	probed, err := db.ListChatMembers(ctx, room, []int64{1}, "secret12345", 20)
	if err != nil || len(probed) != 0 {
		t.Fatalf("raw unmasked email must not be searchable: %+v %v", probed, err)
	}
	byID, err := db.ListChatMembers(ctx, room, []int64{1}, "usr_111111", 20)
	if err != nil || len(byID) != 1 || byID[0].Nickname != "se***@qq.com" {
		t.Fatalf("expected publicId search hit: %+v %v", byID, err)
	}

	// Ghost mentions (text missing @token) and self-mentions are ignored.
	mGhost, err := db.CreateChatMessage(ctx, room, 2, ChatMessageInput{
		Content:          "普通文本没有提及任何人",
		MentionPublicIDs: []string{"usr_11111111111111111111111111111111", "usr_22222222222222222222222222222222"},
		MentionAll:       true,
	}, 5000)
	if err != nil {
		t.Fatal(err)
	}
	if len(mGhost.Mentions) != 0 || mGhost.MentionAll {
		t.Fatalf("ghost mentions must not be persisted: %+v", mGhost)
	}
	mSelf, err := db.CreateChatMessage(ctx, room, 2, ChatMessageInput{
		Content:          "@泥巴 自言自语",
		MentionPublicIDs: []string{"usr_22222222222222222222222222222222"},
	}, 6000)
	if err != nil {
		t.Fatal(err)
	}
	if len(mSelf.Mentions) != 0 {
		t.Fatalf("self mention must not be persisted: %+v", mSelf)
	}

	// Newcomer (user 3, never read room) does not get unread @all count from announcements posted before account creation.
	totalNewcomerOld, idsNewcomerOld, err := db.ListUnreadChatMentions(ctx, 3, room, 0, 50)
	if err != nil || totalNewcomerOld != 0 || len(idsNewcomerOld) != 0 {
		t.Fatalf("newcomer should not receive pre-signup @all mentions: total=%d ids=%v err=%v", totalNewcomerOld, idsNewcomerOld, err)
	}
	// Announcements posted after account creation DO count for the newcomer.
	futureMs := int64(4_000_000_000_000)
	mFutureAll, err := db.CreateChatMessage(ctx, room, 2, ChatMessageInput{
		Content:    "@所有人 新公告",
		MentionAll: true,
	}, futureMs)
	if err != nil {
		t.Fatal(err)
	}
	totalNewcomerNew, idsNewcomerNew, err := db.ListUnreadChatMentions(ctx, 3, room, 0, 50)
	if err != nil || totalNewcomerNew != 1 || len(idsNewcomerNew) != 1 || idsNewcomerNew[0] != mFutureAll.ID {
		t.Fatalf("newcomer should receive post-signup @all mentions: total=%d ids=%v err=%v", totalNewcomerNew, idsNewcomerNew, err)
	}

	// Speaker whose only message is soft-deleted does not show up in offline speakers list.
	mLurker, err := db.CreateChatMessage(ctx, room, 3, ChatMessageInput{Content: "冒泡"}, futureMs+1000)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.SoftDeleteChatMessage(ctx, mLurker.ID, 2, "spam", futureMs+2000); err != nil {
		t.Fatal(err)
	}
	afterDelMembers, err := db.ListChatMembers(ctx, room, nil, "潜水员", 20)
	if err != nil || len(afterDelMembers) != 0 {
		t.Fatalf("speaker with only deleted messages should not appear offline: %+v %v", afterDelMembers, err)
	}
}
