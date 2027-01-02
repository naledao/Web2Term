package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
)

const DefaultChatRoomID = "lobby"

var ErrChatReplyNotFound = errors.New("replied chat message not found")

type ChatRoom struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	CreatedAt   int64  `json:"createdAt"`
}

type ChatAttachment struct {
	URL      string `json:"url"`
	Name     string `json:"name"`
	MimeType string `json:"mimeType"`
	Size     int64  `json:"size"`
	Kind     string `json:"kind"` // "image" or "file"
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
	ReplyTo     *ChatReplyPreview `json:"replyTo,omitempty"`
	CreatedAt   int64             `json:"createdAt"`
	Deleted     bool              `json:"deleted"`
	DeletedAt   *int64            `json:"deletedAt,omitempty"`
}

type ChatMessageInput struct {
	Content     string
	Attachments []ChatAttachment
	ReplyToID   *int64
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
	for rows.Next() {
		if len(items) == limit {
			return items, true, nil
		}
		msg, err := scanChatMessage(rows)
		if err != nil {
			return nil, false, err
		}
		items = append(items, msg)
	}
	return items, false, rows.Err()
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
