package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"
)

const DefaultChatRoomID = "lobby"

var ErrChatReplyNotFound = errors.New("replied chat message not found")

type ChatRoom struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	CreatedAt   int64  `json:"createdAt"`
}

type ChatAttachment = Attachment

type ChatMention struct {
	PublicID string `json:"publicId"`
	Nickname string `json:"nickname"`
}

type ChatMember struct {
	PublicID  string  `json:"publicId"`
	Nickname  string  `json:"nickname"`
	AvatarURL *string `json:"avatarUrl"`
	Role      string  `json:"role"`
	Online    bool    `json:"online"`
}

type ChatSender struct {
	PublicID  string  `json:"publicId"`
	Nickname  string  `json:"nickname"`
	AvatarURL *string `json:"avatarUrl"`
	Role      string  `json:"role"`
}

type ChatReplyPreview struct {
	ID              int64  `json:"id"`
	SenderNickname  string `json:"senderNickname"`
	Content         string `json:"content"`
	AttachmentCount int    `json:"attachmentCount"`
	Deleted         bool   `json:"deleted"`
}

type ChatMessage struct {
	ID          int64             `json:"id"`
	RoomID      string            `json:"roomId"`
	Sender      ChatSender        `json:"sender"`
	Content     string            `json:"content"`
	Attachments []ChatAttachment  `json:"attachments"`
	Mentions    []ChatMention     `json:"mentions,omitempty"`
	MentionAll  bool              `json:"mentionAll,omitempty"`
	ReplyTo     *ChatReplyPreview `json:"replyTo,omitempty"`
	CreatedAt   int64             `json:"createdAt"`
	Deleted     bool              `json:"deleted"`
	DeletedAt   *int64            `json:"deletedAt,omitempty"`
}

type ChatMessageInput struct {
	Content          string
	Attachments      []ChatAttachment
	ReplyToID        *int64
	MentionPublicIDs []string
	MentionAll       bool
}

type ChatDeleteResult struct {
	RoomID         string
	MessageID      int64
	DeletedAt      int64
	AlreadyDeleted bool
}

const chatMessageSelect = `
SELECT
	m.id,
	m.room_id,
	u.public_id,
	u.email,
	u.nickname,
	u.avatar_url,
	u.role,
	m.content,
	m.attachments_json,
	m.created_at,
	m.deleted_at,
	m.reply_to_id,
	ru.email,
	ru.nickname,
	rm.content,
	rm.attachments_json,
	rm.deleted_at
FROM chat_message m
JOIN user_account u ON u.id = m.user_id
LEFT JOIN chat_message rm ON rm.id = m.reply_to_id
LEFT JOIN user_account ru ON ru.id = rm.user_id
`

func (s *Store) GetChatRoom(ctx context.Context, roomID string) (ChatRoom, error) {
	var room ChatRoom
	err := s.db.QueryRowContext(ctx,
		`SELECT id, name, description, created_at FROM chat_room WHERE id = ?`, roomID,
	).Scan(&room.ID, &room.Name, &room.Description, &room.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return ChatRoom{}, ErrNotFound
	}
	return room, err
}

func (s *Store) CreateChatMessage(ctx context.Context, roomID string, userID int64, input ChatMessageInput, now int64) (ChatMessage, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return ChatMessage{}, err
	}
	defer tx.Rollback()

	var enabled int
	if err := tx.QueryRowContext(ctx, `SELECT enabled FROM user_account WHERE id = ?`, userID).Scan(&enabled); errors.Is(err, sql.ErrNoRows) {
		return ChatMessage{}, ErrNotFound
	} else if err != nil {
		return ChatMessage{}, err
	} else if enabled != 1 {
		return ChatMessage{}, ErrUserDisabled
	}

	var roomExists int
	if err := tx.QueryRowContext(ctx, `SELECT 1 FROM chat_room WHERE id = ?`, roomID).Scan(&roomExists); errors.Is(err, sql.ErrNoRows) {
		return ChatMessage{}, ErrNotFound
	} else if err != nil {
		return ChatMessage{}, err
	}

	var replyTo any
	if input.ReplyToID != nil {
		var replyRoom string
		err := tx.QueryRowContext(ctx, `SELECT room_id FROM chat_message WHERE id = ?`, *input.ReplyToID).Scan(&replyRoom)
		if errors.Is(err, sql.ErrNoRows) || (err == nil && replyRoom != roomID) {
			return ChatMessage{}, ErrChatReplyNotFound
		}
		if err != nil {
			return ChatMessage{}, err
		}
		replyTo = *input.ReplyToID
	}

	attachments := input.Attachments
	if attachments == nil {
		attachments = []ChatAttachment{}
	}
	attachmentsJSON, err := json.Marshal(attachments)
	if err != nil {
		return ChatMessage{}, err
	}

	var id int64
	err = tx.QueryRowContext(ctx, `
		INSERT INTO chat_message (room_id, user_id, content, attachments_json, reply_to_id, created_at)
		VALUES (?, ?, ?, ?, ?, ?)
		RETURNING id`,
		roomID, userID, input.Content, string(attachmentsJSON), replyTo, now,
	).Scan(&id)
	if err != nil {
		return ChatMessage{}, err
	}

	if input.MentionAll && containsChatMentionToken(input.Content, "@所有人") {
		if _, err := tx.ExecContext(ctx, `
			INSERT OR IGNORE INTO chat_message_mention (message_id, target_user_id, display_nickname)
			VALUES (?, NULL, '所有人')`, id); err != nil {
			return ChatMessage{}, err
		}
	}
	if len(input.MentionPublicIDs) > 0 {
		seen := make(map[string]struct{}, len(input.MentionPublicIDs))
		for _, rawPubID := range input.MentionPublicIDs {
			pubID := strings.TrimSpace(rawPubID)
			if pubID == "" {
				continue
			}
			if _, dup := seen[pubID]; dup {
				continue
			}
			seen[pubID] = struct{}{}
			var targetID int64
			var targetEmail, targetNick string
			err := tx.QueryRowContext(ctx,
				`SELECT id, email, nickname FROM user_account WHERE public_id = ? AND enabled = 1`,
				pubID,
			).Scan(&targetID, &targetEmail, &targetNick)
			if errors.Is(err, sql.ErrNoRows) {
				continue
			}
			if err != nil {
				return ChatMessage{}, err
			}
			if targetID == userID {
				continue
			}
			displayName := chatDisplayName(targetNick, targetEmail)
			if !contentMentionsTarget(input.Content, displayName, targetNick, pubID) {
				continue
			}
			if _, err := tx.ExecContext(ctx, `
				INSERT OR IGNORE INTO chat_message_mention (message_id, target_user_id, display_nickname)
				VALUES (?, ?, ?)`,
				id, targetID, displayName,
			); err != nil {
				return ChatMessage{}, err
			}
		}
	}

	// Sender has implicitly read up to their own newly posted message.
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO chat_read_state (user_id, room_id, last_read_message_id, updated_at)
		VALUES (?, ?, ?, ?)
		ON CONFLICT (user_id, room_id) DO UPDATE SET
			last_read_message_id = MAX(chat_read_state.last_read_message_id, excluded.last_read_message_id),
			updated_at = excluded.updated_at`,
		userID, roomID, id, now,
	); err != nil {
		return ChatMessage{}, err
	}

	msg, err := scanChatMessage(tx.QueryRowContext(ctx, chatMessageSelect+` WHERE m.id = ?`, id))
	if err != nil {
		return ChatMessage{}, err
	}
	msgs := []ChatMessage{msg}
	if err := attachChatMentions(ctx, tx, msgs); err != nil {
		return ChatMessage{}, err
	}
	msg = msgs[0]
	if err := tx.Commit(); err != nil {
		return ChatMessage{}, err
	}
	return msg, nil
}

// ListChatMessages returns messages ordered oldest-to-newest (ascending id).
// When beforeID > 0, only messages strictly older than beforeID are returned.
func (s *Store) ListChatMessages(ctx context.Context, roomID string, beforeID int64, limit int) ([]ChatMessage, bool, error) {
	if _, err := s.GetChatRoom(ctx, roomID); err != nil {
		return nil, false, err
	}
	var rows *sql.Rows
	var err error
	if beforeID > 0 {
		rows, err = s.db.QueryContext(ctx,
			chatMessageSelect+` WHERE m.room_id = ? AND m.id < ? ORDER BY m.id DESC LIMIT ?`,
			roomID, beforeID, limit+1,
		)
	} else {
		rows, err = s.db.QueryContext(ctx,
			chatMessageSelect+` WHERE m.room_id = ? ORDER BY m.id DESC LIMIT ?`,
			roomID, limit+1,
		)
	}
	if err != nil {
		return nil, false, err
	}
	defer rows.Close()

	items := make([]ChatMessage, 0, limit)
	for rows.Next() {
		msg, err := scanChatMessage(rows)
		if err != nil {
			return nil, false, err
		}
		items = append(items, msg)
	}
	if err := rows.Err(); err != nil {
		return nil, false, err
	}
	hasMore := false
	if len(items) > limit {
		hasMore = true
		items = items[:limit]
	}
	slices.Reverse(items)
	if err := attachChatMentions(ctx, s.db, items); err != nil {
		return nil, false, err
	}
	return items, hasMore, nil
}

// SyncChatMessages fetches messages newer than afterID (ascending id) plus IDs of
// messages logically deleted at or after deletedSince.
func (s *Store) SyncChatMessages(ctx context.Context, roomID string, afterID, deletedSince int64, limit int) ([]ChatMessage, []int64, bool, error) {
	if _, err := s.GetChatRoom(ctx, roomID); err != nil {
		return nil, nil, false, err
	}

	items := make([]ChatMessage, 0)
	hasMore := false
	if afterID > 0 {
		rows, err := s.db.QueryContext(ctx,
			chatMessageSelect+` WHERE m.room_id = ? AND m.id > ? ORDER BY m.id ASC LIMIT ?`,
			roomID, afterID, limit+1,
		)
		if err != nil {
			return nil, nil, false, err
		}
		for rows.Next() {
			msg, err := scanChatMessage(rows)
			if err != nil {
				rows.Close()
				return nil, nil, false, err
			}
			items = append(items, msg)
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return nil, nil, false, err
		}
		if len(items) > limit {
			hasMore = true
			items = items[:limit]
		}
	}

	deletedIDs := make([]int64, 0)
	if deletedSince > 0 {
		rows, err := s.db.QueryContext(ctx, `
			SELECT id FROM chat_message
			WHERE room_id = ? AND deleted_at IS NOT NULL AND deleted_at >= ?
			ORDER BY deleted_at ASC, id ASC
			LIMIT 501`,
			roomID, deletedSince,
		)
		if err != nil {
			return nil, nil, false, err
		}
		for rows.Next() {
			var id int64
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return nil, nil, false, err
			}
			if len(deletedIDs) == 500 {
				hasMore = true
				break
			}
			deletedIDs = append(deletedIDs, id)
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return nil, nil, false, err
		}
	}
	if err := attachChatMentions(ctx, s.db, items); err != nil {
		return nil, nil, false, err
	}
	return items, deletedIDs, hasMore, nil
}

// SoftDeleteChatMessage marks a message as logically deleted by an administrator.
// Calling it on an already deleted message is idempotent and preserves the original deletion timestamp.
func (s *Store) SoftDeleteChatMessage(ctx context.Context, messageID, adminUserID int64, reason string, now int64) (ChatDeleteResult, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return ChatDeleteResult{}, err
	}
	defer tx.Rollback()

	var roomID string
	var deletedAt sql.NullInt64
	err = tx.QueryRowContext(ctx, `SELECT room_id, deleted_at FROM chat_message WHERE id = ?`, messageID).Scan(&roomID, &deletedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return ChatDeleteResult{}, ErrNotFound
	}
	if err != nil {
		return ChatDeleteResult{}, err
	}
	if deletedAt.Valid {
		return ChatDeleteResult{
			RoomID:         roomID,
			MessageID:      messageID,
			DeletedAt:      deletedAt.Int64,
			AlreadyDeleted: true,
		}, nil
	}

	var reasonValue any
	if strings.TrimSpace(reason) != "" {
		reasonValue = strings.TrimSpace(reason)
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE chat_message
		SET deleted_at = ?, deleted_by = ?, delete_reason = ?
		WHERE id = ? AND deleted_at IS NULL`,
		now, adminUserID, reasonValue, messageID,
	); err != nil {
		return ChatDeleteResult{}, err
	}
	if err := tx.Commit(); err != nil {
		return ChatDeleteResult{}, err
	}
	return ChatDeleteResult{
		RoomID:         roomID,
		MessageID:      messageID,
		DeletedAt:      now,
		AlreadyDeleted: false,
	}, nil
}

// RestoreChatMessage returns the current message and whether this request changed it.
func (s *Store) RestoreChatMessage(ctx context.Context, messageID, adminUserID, now int64) (ChatMessage, bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return ChatMessage{}, false, err
	}
	defer tx.Rollback()

	result, err := tx.ExecContext(ctx, `
		INSERT INTO chat_message_restore (message_id, deleted_at, deleted_by, delete_reason, restored_at, restored_by)
		SELECT id, deleted_at, deleted_by, delete_reason, ?, ?
		FROM chat_message WHERE id = ? AND deleted_at IS NOT NULL`, now, adminUserID, messageID)
	if err != nil {
		return ChatMessage{}, false, err
	}
	changed, err := result.RowsAffected()
	if err != nil {
		return ChatMessage{}, false, err
	}
	if changed > 0 {
		if _, err := tx.ExecContext(ctx, `
			UPDATE chat_message SET deleted_at = NULL, deleted_by = NULL, delete_reason = NULL
			WHERE id = ?`, messageID); err != nil {
			return ChatMessage{}, false, err
		}
	}
	msg, err := scanChatMessage(tx.QueryRowContext(ctx, chatMessageSelect+` WHERE m.id = ?`, messageID))
	if errors.Is(err, sql.ErrNoRows) {
		return ChatMessage{}, false, ErrNotFound
	}
	if err != nil {
		return ChatMessage{}, false, err
	}
	msgs := []ChatMessage{msg}
	if err := attachChatMentions(ctx, tx, msgs); err != nil {
		return ChatMessage{}, false, err
	}
	msg = msgs[0]
	if err := tx.Commit(); err != nil {
		return ChatMessage{}, false, err
	}
	return msg, changed > 0, nil
}

// Only return still-visible messages at or before the client's cursor.
// More recent messages are already included in the normal sync page.
func (s *Store) ListRestoredChatMessages(ctx context.Context, roomID string, throughID, since int64, limit int) ([]ChatMessage, bool, error) {
	items := make([]ChatMessage, 0)
	if since == 0 || throughID == 0 {
		return items, false, nil
	}
	rows, err := s.db.QueryContext(ctx, chatMessageSelect+`
		WHERE m.room_id = ? AND m.id <= ? AND m.deleted_at IS NULL
		  AND m.id IN (SELECT message_id FROM chat_message_restore WHERE restored_at >= ?)
		ORDER BY m.id LIMIT ?`, roomID, throughID, since, limit+1)
	if err != nil {
		return nil, false, err
	}
	defer rows.Close()
	hasMore := false
	for rows.Next() {
		if len(items) == limit {
			hasMore = true
			break
		}
		msg, err := scanChatMessage(rows)
		if err != nil {
			return nil, false, err
		}
		items = append(items, msg)
	}
	if err := rows.Err(); err != nil {
		return nil, false, err
	}
	rows.Close()
	if err := attachChatMentions(ctx, s.db, items); err != nil {
		return nil, false, err
	}
	return items, hasMore, nil
}

func (s *Store) GetChatReadState(ctx context.Context, userID int64, roomID string) (int64, int, error) {
	if _, err := s.GetChatRoom(ctx, roomID); err != nil {
		return 0, 0, err
	}
	var lastReadID int64
	err := s.db.QueryRowContext(ctx,
		`SELECT last_read_message_id FROM chat_read_state WHERE user_id = ? AND room_id = ?`,
		userID, roomID,
	).Scan(&lastReadID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return 0, 0, err
	}
	var unread int
	err = s.db.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM chat_message
		WHERE room_id = ? AND id > ? AND user_id != ? AND deleted_at IS NULL`,
		roomID, lastReadID, userID,
	).Scan(&unread)
	return lastReadID, unread, err
}

func (s *Store) UpdateChatReadState(ctx context.Context, userID int64, roomID string, lastReadMessageID, now int64) (int64, error) {
	if _, err := s.GetChatRoom(ctx, roomID); err != nil {
		return 0, err
	}
	var saved int64
	err := s.db.QueryRowContext(ctx, `
		INSERT INTO chat_read_state (user_id, room_id, last_read_message_id, updated_at)
		VALUES (?, ?, ?, ?)
		ON CONFLICT (user_id, room_id) DO UPDATE SET
			last_read_message_id = MAX(chat_read_state.last_read_message_id, excluded.last_read_message_id),
			updated_at = excluded.updated_at
		RETURNING last_read_message_id`,
		userID, roomID, lastReadMessageID, now,
	).Scan(&saved)
	return saved, err
}

// ListUnreadChatMentions returns the count and oldest message IDs (up to limit) of
// unread messages in roomID that mention userID directly or via @所有人.
func (s *Store) ListUnreadChatMentions(ctx context.Context, userID int64, roomID string, afterMessageID int64, limit int) (int, []int64, error) {
	if _, err := s.GetChatRoom(ctx, roomID); err != nil {
		return 0, nil, err
	}
	if limit <= 0 {
		limit = 50
	}
	// When the user has never read this room (afterMessageID == 0), do not flood them
	// with historical @所有人 announcements posted before their account existed.
	var mentionAllFloorMs int64
	if afterMessageID == 0 {
		var createdAtRaw string
		err := s.db.QueryRowContext(ctx, `SELECT created_at FROM user_account WHERE id = ?`, userID).Scan(&createdAtRaw)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return 0, nil, err
		}
		if parsed, ok := parseSQLiteTimestampMillis(createdAtRaw); ok {
			mentionAllFloorMs = parsed
		}
	}
	var total int
	err := s.db.QueryRowContext(ctx, `
		SELECT COUNT(DISTINCT m.id)
		FROM chat_message m
		JOIN chat_message_mention mm ON mm.message_id = m.id
		WHERE m.room_id = ?
		  AND m.id > ?
		  AND m.deleted_at IS NULL
		  AND m.user_id != ?
		  AND (mm.target_user_id = ? OR (mm.target_user_id IS NULL AND (? > 0 OR m.created_at >= ?)))`,
		roomID, afterMessageID, userID, userID, afterMessageID, mentionAllFloorMs,
	).Scan(&total)
	if err != nil {
		return 0, nil, err
	}
	if total == 0 {
		return 0, []int64{}, nil
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT DISTINCT m.id
		FROM chat_message m
		JOIN chat_message_mention mm ON mm.message_id = m.id
		WHERE m.room_id = ?
		  AND m.id > ?
		  AND m.deleted_at IS NULL
		  AND m.user_id != ?
		  AND (mm.target_user_id = ? OR (mm.target_user_id IS NULL AND (? > 0 OR m.created_at >= ?)))
		ORDER BY m.id ASC
		LIMIT ?`,
		roomID, afterMessageID, userID, userID, afterMessageID, mentionAllFloorMs, limit,
	)
	if err != nil {
		return 0, nil, err
	}
	defer rows.Close()
	ids := make([]int64, 0, min(total, limit))
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return 0, nil, err
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return 0, nil, err
	}
	return total, ids, nil
}

// ListChatMembers returns currently online members and recent speakers in roomID.
// Search matches only the public display name (never raw unmasked emails) or publicId.
func (s *Store) ListChatMembers(ctx context.Context, roomID string, onlineUserIDs []int64, query string, limit int) ([]ChatMember, error) {
	if _, err := s.GetChatRoom(ctx, roomID); err != nil {
		return nil, err
	}
	if limit <= 0 {
		limit = 20
	}

	type memberEntry struct {
		member    ChatMember
		lastMsgID int64
	}
	entries := make(map[int64]*memberEntry)

	needle := strings.ToLower(strings.TrimSpace(query))
	speakerLimit := 200
	if needle != "" {
		speakerLimit = 2000
	}

	rows, err := s.db.QueryContext(ctx, `
		SELECT u.id, u.public_id, u.email, u.nickname, u.avatar_url, u.role, MAX(m.id) AS last_msg_id
		FROM chat_message m
		JOIN user_account u ON u.id = m.user_id
		WHERE m.room_id = ? AND m.deleted_at IS NULL AND u.enabled = 1
		GROUP BY u.id
		ORDER BY last_msg_id DESC
		LIMIT ?`,
		roomID, speakerLimit,
	)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var (
			uid       int64
			pubID     string
			email     string
			nick      string
			avatarURL *string
			role      string
			lastMsgID int64
		)
		if err := rows.Scan(&uid, &pubID, &email, &nick, &avatarURL, &role, &lastMsgID); err != nil {
			rows.Close()
			return nil, err
		}
		entries[uid] = &memberEntry{
			member: ChatMember{
				PublicID:  pubID,
				Nickname:  chatDisplayName(nick, email),
				AvatarURL: avatarURL,
				Role:      role,
			},
			lastMsgID: lastMsgID,
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	if len(onlineUserIDs) > 0 {
		onlineSet := make(map[int64]struct{}, len(onlineUserIDs))
		missing := make([]int64, 0, len(onlineUserIDs))
		for _, uid := range onlineUserIDs {
			if uid <= 0 {
				continue
			}
			if _, seen := onlineSet[uid]; seen {
				continue
			}
			onlineSet[uid] = struct{}{}
			if entry, ok := entries[uid]; ok {
				entry.member.Online = true
			} else {
				missing = append(missing, uid)
			}
		}
		const batchSize = 500
		for start := 0; start < len(missing); start += batchSize {
			end := min(start+batchSize, len(missing))
			batch := missing[start:end]
			args := make([]any, len(batch))
			placeholders := make([]string, len(batch))
			for i, uid := range batch {
				args[i] = uid
				placeholders[i] = "?"
			}
			onlineRows, err := s.db.QueryContext(ctx,
				`SELECT id, public_id, email, nickname, avatar_url, role FROM user_account WHERE enabled = 1 AND id IN (`+strings.Join(placeholders, ",")+`)`,
				args...,
			)
			if err != nil {
				return nil, err
			}
			for onlineRows.Next() {
				var (
					uid       int64
					pubID     string
					email     string
					nick      string
					avatarURL *string
					role      string
				)
				if err := onlineRows.Scan(&uid, &pubID, &email, &nick, &avatarURL, &role); err != nil {
					onlineRows.Close()
					return nil, err
				}
				entries[uid] = &memberEntry{
					member: ChatMember{
						PublicID:  pubID,
						Nickname:  chatDisplayName(nick, email),
						AvatarURL: avatarURL,
						Role:      role,
						Online:    true,
					},
				}
			}
			if err := onlineRows.Err(); err != nil {
				onlineRows.Close()
				return nil, err
			}
			onlineRows.Close()
		}
	}

	list := make([]*memberEntry, 0, len(entries))
	for _, entry := range entries {
		if needle != "" {
			if !strings.Contains(strings.ToLower(entry.member.Nickname), needle) &&
				!strings.Contains(strings.ToLower(entry.member.PublicID), needle) {
				continue
			}
		}
		list = append(list, entry)
	}

	slices.SortFunc(list, func(a, b *memberEntry) int {
		if a.member.Online != b.member.Online {
			if a.member.Online {
				return -1
			}
			return 1
		}
		if a.lastMsgID != b.lastMsgID {
			if a.lastMsgID > b.lastMsgID {
				return -1
			}
			return 1
		}
		if c := strings.Compare(strings.ToLower(a.member.Nickname), strings.ToLower(b.member.Nickname)); c != 0 {
			return c
		}
		return strings.Compare(a.member.PublicID, b.member.PublicID)
	})

	if len(list) > limit {
		list = list[:limit]
	}
	out := make([]ChatMember, len(list))
	for i, entry := range list {
		out[i] = entry.member
	}
	return out, nil
}

func isWordByteBeforeAt(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') || (b >= '0' && b <= '9') || b == '_' || b == '.' || b == '-'
}

// containsChatMentionToken checks that token (e.g. "@nickname" or "@所有人") appears in
// content at a valid @ boundary, preventing ghost mentions with empty or unrelated text.
func containsChatMentionToken(content, token string) bool {
	if token == "" || content == "" {
		return false
	}
	offset := 0
	for {
		idx := strings.Index(content[offset:], token)
		if idx < 0 {
			return false
		}
		pos := offset + idx
		if pos == 0 || !isWordByteBeforeAt(content[pos-1]) {
			return true
		}
		offset = pos + 1
	}
}

func contentMentionsTarget(content, displayName, rawNick, publicID string) bool {
	if containsChatMentionToken(content, "@"+displayName) {
		return true
	}
	trimmedNick := strings.TrimSpace(rawNick)
	if trimmedNick != "" && trimmedNick != displayName && containsChatMentionToken(content, "@"+trimmedNick) {
		return true
	}
	shortID := strings.TrimSpace(publicID)
	if len(shortID) > 10 {
		shortID = shortID[:10]
	}
	if shortID != "" && strings.Contains(content, "("+shortID+")") && strings.Contains(content, "@") {
		return true
	}
	return false
}

func parseSQLiteTimestampMillis(raw string) (int64, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return 0, false
	}
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02 15:04:05.999", "2006-01-02 15:04:05"} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UnixMilli(), true
		}
	}
	return 0, false
}

type chatQueryer interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
}

func attachChatMentions(ctx context.Context, q chatQueryer, items []ChatMessage) error {
	if len(items) == 0 {
		return nil
	}
	byID := make(map[int64]*ChatMessage, len(items))
	args := make([]any, 0, len(items))
	placeholders := make([]string, 0, len(items))
	for i := range items {
		if items[i].Deleted {
			continue
		}
		byID[items[i].ID] = &items[i]
		args = append(args, items[i].ID)
		placeholders = append(placeholders, "?")
	}
	if len(args) == 0 {
		return nil
	}
	rows, err := q.QueryContext(ctx, `
		SELECT mm.message_id, mm.target_user_id, COALESCE(u.public_id, ''), mm.display_nickname, COALESCE(u.nickname, ''), COALESCE(u.email, '')
		FROM chat_message_mention mm
		LEFT JOIN user_account u ON u.id = mm.target_user_id
		WHERE mm.message_id IN (`+strings.Join(placeholders, ",")+`)
		ORDER BY mm.id ASC`,
		args...,
	)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var (
			messageID   int64
			targetID    sql.NullInt64
			publicID    string
			displayNick string
			userNick    string
			userEmail   string
		)
		if err := rows.Scan(&messageID, &targetID, &publicID, &displayNick, &userNick, &userEmail); err != nil {
			return err
		}
		msg := byID[messageID]
		if msg == nil {
			continue
		}
		if !targetID.Valid {
			msg.MentionAll = true
			continue
		}
		if publicID == "" {
			continue
		}
		nick := strings.TrimSpace(displayNick)
		if nick == "" {
			nick = chatDisplayName(userNick, userEmail)
		}
		msg.Mentions = append(msg.Mentions, ChatMention{
			PublicID: publicID,
			Nickname: nick,
		})
	}
	return rows.Err()
}

type chatRowScanner interface {
	Scan(dest ...any) error
}

func scanChatMessage(row chatRowScanner) (ChatMessage, error) {
	var (
		msg             ChatMessage
		senderEmail     string
		senderNickname  string
		attachmentsJSON string
		deletedAt       sql.NullInt64
		replyID         sql.NullInt64
		replyEmail      sql.NullString
		replyNickname   sql.NullString
		replyContent    sql.NullString
		replyAttachJSON sql.NullString
		replyDeletedAt  sql.NullInt64
	)
	err := row.Scan(
		&msg.ID,
		&msg.RoomID,
		&msg.Sender.PublicID,
		&senderEmail,
		&senderNickname,
		&msg.Sender.AvatarURL,
		&msg.Sender.Role,
		&msg.Content,
		&attachmentsJSON,
		&msg.CreatedAt,
		&deletedAt,
		&replyID,
		&replyEmail,
		&replyNickname,
		&replyContent,
		&replyAttachJSON,
		&replyDeletedAt,
	)
	if err != nil {
		return ChatMessage{}, err
	}
	msg.Sender.Nickname = chatDisplayName(senderNickname, senderEmail)

	if deletedAt.Valid {
		ts := deletedAt.Int64
		msg.Deleted = true
		msg.DeletedAt = &ts
		msg.Content = ""
		msg.Attachments = []ChatAttachment{}
	} else {
		msg.Attachments = decodeChatAttachments(attachmentsJSON)
	}

	if replyID.Valid {
		preview := &ChatReplyPreview{
			ID:             replyID.Int64,
			SenderNickname: chatDisplayName(replyNickname.String, replyEmail.String),
		}
		if replyDeletedAt.Valid {
			preview.Deleted = true
		} else {
			preview.Content = truncateRunes(replyContent.String, 120)
			preview.AttachmentCount = len(decodeChatAttachments(replyAttachJSON.String))
		}
		msg.ReplyTo = preview
	}
	return msg, nil
}

func decodeChatAttachments(raw string) []ChatAttachment {
	if raw == "" || raw == "[]" {
		return []ChatAttachment{}
	}
	var out []ChatAttachment
	if err := json.Unmarshal([]byte(raw), &out); err != nil || out == nil {
		return []ChatAttachment{}
	}
	return out
}

// chatDisplayName avoids exposing raw email addresses in a public room when the
// account still uses its default registration nickname.
func chatDisplayName(nickname, email string) string {
	name := strings.TrimSpace(nickname)
	mail := strings.TrimSpace(email)
	if name != "" && !strings.EqualFold(name, mail) {
		return name
	}
	if mail == "" {
		return "用户"
	}
	local, domain, ok := strings.Cut(mail, "@")
	if !ok || local == "" {
		return mail
	}
	runes := []rune(local)
	switch {
	case len(runes) <= 1:
		return "*@" + domain
	case len(runes) == 2:
		return string(runes[:1]) + "*@" + domain
	default:
		return string(runes[:2]) + "***@" + domain
	}
}

func truncateRunes(s string, maxRunes int) string {
	runes := []rune(s)
	if len(runes) <= maxRunes {
		return s
	}
	return string(runes[:maxRunes]) + "…"
}
