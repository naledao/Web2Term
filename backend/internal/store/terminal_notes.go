package store

import (
	"context"
	"database/sql"
	"errors"
)

var ErrTerminalNoteConflict = errors.New("upload ID already used for a different terminal note")

type TerminalNoteSummary struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	CreatedAt int64  `json:"createdAt"`
}

type TerminalNote struct {
	TerminalNoteSummary
	ContentMD string `json:"contentMd"`
}

const terminalNoteDetail = `SELECT n.id, n.title, n.created_at, n.content_md
	FROM app_terminal_note n JOIN user_account u ON u.id = n.user_id
	WHERE n.user_id = ? AND n.id = ? AND u.enabled = 1`

func scanTerminalNote(row scanner) (TerminalNote, error) {
	var note TerminalNote
	err := row.Scan(&note.ID, &note.Title, &note.CreatedAt, &note.ContentMD)
	return note, err
}

func (s *Store) CreateTerminalNote(ctx context.Context, userID int64, input TerminalNote) (TerminalNoteSummary, bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return TerminalNoteSummary{}, false, err
	}
	defer tx.Rollback()

	result, err := tx.ExecContext(ctx, `INSERT INTO app_terminal_note (user_id, id, title, content_md, created_at)
		SELECT id, ?, ?, ?, ? FROM user_account WHERE id = ? AND enabled = 1
		ON CONFLICT(user_id, id) DO NOTHING`, input.ID, input.Title, input.ContentMD, input.CreatedAt, userID)
	if err != nil {
		return TerminalNoteSummary{}, false, err
	}
	inserted, err := result.RowsAffected()
	if err != nil {
		return TerminalNoteSummary{}, false, err
	}
	note, err := scanTerminalNote(tx.QueryRowContext(ctx, terminalNoteDetail, userID, input.ID))
	if errors.Is(err, sql.ErrNoRows) {
		return TerminalNoteSummary{}, false, ErrUserDisabled
	}
	if err != nil {
		return TerminalNoteSummary{}, false, err
	}
	if note.Title != input.Title || note.ContentMD != input.ContentMD {
		return TerminalNoteSummary{}, false, ErrTerminalNoteConflict
	}
	if err := tx.Commit(); err != nil {
		return TerminalNoteSummary{}, false, err
	}
	return note.TerminalNoteSummary, inserted == 1, nil
}

func (s *Store) GetTerminalNote(ctx context.Context, userID int64, id string) (TerminalNote, error) {
	return scanTerminalNote(s.db.QueryRowContext(ctx, terminalNoteDetail, userID, id))
}

func (s *Store) ListTerminalNotes(ctx context.Context, userID int64, limit int, before TerminalNoteSummary) ([]TerminalNoteSummary, bool, error) {
	query := `SELECT n.id, n.title, n.created_at
		FROM app_terminal_note n JOIN user_account u ON u.id = n.user_id
		WHERE n.user_id = ? AND u.enabled = 1`
	args := []any{userID}
	if before.ID != "" {
		query += " AND (n.created_at, n.id) < (?, ?)"
		args = append(args, before.CreatedAt, before.ID)
	}
	rows, err := s.db.QueryContext(ctx, query+" ORDER BY n.created_at DESC, n.id DESC LIMIT ?", append(args, limit+1)...)
	if err != nil {
		return nil, false, err
	}
	defer rows.Close()
	items := make([]TerminalNoteSummary, 0, limit+1)
	for rows.Next() {
		var item TerminalNoteSummary
		if err := rows.Scan(&item.ID, &item.Title, &item.CreatedAt); err != nil {
			return nil, false, err
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, false, err
	}
	if len(items) > limit {
		return items[:limit], true, nil
	}
	return items, false, nil
}
