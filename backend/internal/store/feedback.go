package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
)

// ErrFeedbackQuota means the user reached FeedbackDailyLimit in the last 24 hours.
var ErrFeedbackQuota = errors.New("feedback quota exceeded")

var ErrFeedbackAttachment = errors.New("invalid or expired feedback attachment")

const (
	FeedbackMaxAttachments = 6
	FeedbackDailyLimit     = 20
	feedbackDayMillis      = 24 * 60 * 60 * 1000
)

// Feedback status values; admin_note is internal and never part of this struct.
const (
	FeedbackPending    = 0
	FeedbackInProgress = 1
	FeedbackResolved   = 2
	FeedbackClosed     = 3
)

type Feedback struct {
	Attachments []Attachment `json:"attachments,omitempty"`
	ID          int64        `json:"id"`
	Category    string       `json:"category"`
	Content     string       `json:"content"`
	Email       string       `json:"email"`
	AppVersion  string       `json:"appVersion"`
	Platform    string       `json:"platform"`
	Status      int          `json:"status"`
	CreatedAt   int64        `json:"createdAt"`
	UpdatedAt   int64        `json:"updatedAt"`
}

// FeedbackInput is validated by the HTTP layer. An empty Email falls back to
// the account's login email; an empty MachineID is stored as NULL.
type FeedbackInput struct {
	AttachmentIDs []string
	MachineID     string
	Category      string
	Content       string
	Email         string
	AppVersion    string
	Platform      string
}

const feedbackColumns = "id, category, content, email, app_version, platform, status, created_at, updated_at, attachments_json"

func scanFeedback(row scanner) (Feedback, error) {
	var item Feedback
	var attachments string
	err := row.Scan(&item.ID, &item.Category, &item.Content, &item.Email, &item.AppVersion, &item.Platform,
		&item.Status, &item.CreatedAt, &item.UpdatedAt, &attachments)
	if err == nil {
		err = json.Unmarshal([]byte(attachments), &item.Attachments)
	}
	return item, err
}

// StageFeedbackUpload keeps server-issued links separate from client input.
func (s *Store) StageFeedbackUpload(ctx context.Context, userID int64, file Attachment, now int64) (string, error) {
	raw, err := json.Marshal(file)
	if err != nil {
		return "", err
	}
	if _, err := s.db.ExecContext(ctx, "DELETE FROM feedback_upload WHERE created_at <= ?", now-feedbackDayMillis); err != nil {
		return "", err
	}
	id := rand.Text()
	_, err = s.db.ExecContext(ctx, "INSERT INTO feedback_upload(id, user_id, attachment_json, created_at) VALUES (?, ?, ?, ?)", id, userID, string(raw), now)
	return id, err
}

// CheckFeedbackQuota avoids forwarding files for accounts already at the limit.
func (s *Store) CheckFeedbackQuota(ctx context.Context, userID, now int64) error {
	return checkFeedbackQuota(ctx, s.db, userID, now)
}

func checkFeedbackQuota(ctx context.Context, q interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, userID, now int64) error {
	var recent int
	if err := q.QueryRowContext(ctx, "SELECT COUNT(*) FROM app_feedback WHERE user_id = ? AND created_at > ?",
		userID, now-feedbackDayMillis).Scan(&recent); err != nil {
		return err
	}
	if recent >= FeedbackDailyLimit {
		return ErrFeedbackQuota
	}
	return nil
}

// CreateFeedback checks the daily quota and inserts in one transaction, so
// concurrent submissions cannot both slip under the limit.
func (s *Store) CreateFeedback(ctx context.Context, userID int64, input FeedbackInput, now int64) (Feedback, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Feedback{}, err
	}
	defer tx.Rollback()
	if err := checkFeedbackQuota(ctx, tx, userID, now); err != nil {
		return Feedback{}, err
	}
	// Consume each upload exactly once, in selection order. Any failed insert
	// or invalid ID rolls back all deletions so a draft can be retried.
	if len(input.AttachmentIDs) > FeedbackMaxAttachments {
		return Feedback{}, ErrFeedbackAttachment
	}
	files := make([]json.RawMessage, 0, len(input.AttachmentIDs))
	for _, id := range input.AttachmentIDs {
		var raw string
		err := tx.QueryRowContext(ctx, `DELETE FROM feedback_upload
			WHERE id = ? AND user_id = ? AND created_at > ? RETURNING attachment_json`,
			id, userID, now-feedbackDayMillis).Scan(&raw)
		if errors.Is(err, sql.ErrNoRows) {
			return Feedback{}, ErrFeedbackAttachment
		}
		if err != nil {
			return Feedback{}, err
		}
		files = append(files, json.RawMessage(raw))
	}
	attachments, err := json.Marshal(files)
	if err != nil {
		return Feedback{}, err
	}
	var machine any
	if input.MachineID != "" {
		machine = input.MachineID
	}
	row := tx.QueryRowContext(ctx, `INSERT INTO app_feedback
		(user_id, machine_id, category, content, email, app_version, platform, created_at, updated_at, attachments_json)
		SELECT id, ?, ?, ?, COALESCE(NULLIF(?, ''), email), ?, ?, ?, ?, ? FROM user_account WHERE id = ? AND enabled = 1
		RETURNING `+feedbackColumns,
		machine, input.Category, input.Content, input.Email, input.AppVersion, input.Platform, now, now, string(attachments), userID)
	item, err := scanFeedback(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Feedback{}, ErrUserDisabled
	}
	if err != nil {
		return Feedback{}, err
	}
	if err := tx.Commit(); err != nil {
		return Feedback{}, err
	}
	return item, nil
}

// ListFeedback returns only the caller's own feedback, newest first.
func (s *Store) ListFeedback(ctx context.Context, userID int64, limit, offset int) ([]Feedback, int, error) {
	var total int
	if err := s.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM app_feedback WHERE user_id = ?", userID).Scan(&total); err != nil {
		return nil, 0, err
	}
	rows, err := s.db.QueryContext(ctx, "SELECT "+feedbackColumns+` FROM app_feedback WHERE user_id = ?
		ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`, userID, limit, offset)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := make([]Feedback, 0, limit)
	for rows.Next() {
		item, err := scanFeedback(rows)
		if err != nil {
			return nil, 0, err
		}
		items = append(items, item)
	}
	return items, total, rows.Err()
}
