package store

import (
	"context"
	"database/sql"
	"errors"
)

var ErrTerminalNoteConflict = errors.New("upload ID already used for a different terminal note")
var ErrTerminalNoteRevisionConflict = errors.New("terminal note already has a newer or different revision")
var ErrTerminalNoteDeleted = errors.New("terminal note ID belongs to a deleted upload")

type TerminalNoteSummary struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	CreatedAt int64  `json:"createdAt"`
}

type TerminalNote struct {
	TerminalNoteSummary
	ContentMD string `json:"contentMd"`
	Revision  int64  `json:"revision"`
}

const terminalNoteDetail = `SELECT n.id, n.title, n.created_at, n.content_md, n.sync_revision
	FROM app_terminal_note n JOIN user_account u ON u.id = n.user_id
	WHERE n.user_id = ? AND n.id = ? AND u.enabled = 1`

func scanTerminalNote(row scanner) (TerminalNote, error) {
	var note TerminalNote
	err := row.Scan(&note.ID, &note.Title, &note.CreatedAt, &note.ContentMD, &note.Revision)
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
		AND NOT EXISTS (SELECT 1 FROM app_terminal_note_deleted WHERE user_id = ? AND id = ?)
		ON CONFLICT(user_id, id) DO NOTHING`, input.ID, input.Title, input.ContentMD, input.CreatedAt, userID, userID, input.ID)
	if err != nil {
		return TerminalNoteSummary{}, false, err
	}
	inserted, err := result.RowsAffected()
	if err != nil {
		return TerminalNoteSummary{}, false, err
	}
	note, err := scanTerminalNote(tx.QueryRowContext(ctx, terminalNoteDetail, userID, input.ID))
	if errors.Is(err, sql.ErrNoRows) {
		deleted, checkErr := wasTerminalNoteDeleted(ctx, tx, userID, input.ID)
		if checkErr != nil {
			return TerminalNoteSummary{}, false, checkErr
		}
		if deleted {
			return TerminalNoteSummary{}, false, ErrTerminalNoteDeleted
		}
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

func (s *Store) UpdateTerminalNote(ctx context.Context, userID int64, id, content string, revision int64) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	// Require the version the editor last read. The same write can be retried after a lost response.
	result, err := tx.ExecContext(ctx, `UPDATE app_terminal_note
		SET content_md = ?, sync_revision = ?
		WHERE user_id = ? AND id = ? AND EXISTS (SELECT 1 FROM user_account WHERE id = ? AND enabled = 1)
		AND (sync_revision = ? OR (sync_revision = ? AND content_md = ?))`,
		content, revision, userID, id, userID, revision-1, revision, content)
	if err != nil {
		return err
	}
	updated, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if updated == 0 {
		if _, err := scanTerminalNote(tx.QueryRowContext(ctx, terminalNoteDetail, userID, id)); err != nil {
			return err
		}
		return ErrTerminalNoteRevisionConflict
	}
	return tx.Commit()
}

func (s *Store) DeleteTerminalNote(ctx context.Context, userID int64, id string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	result, err := tx.ExecContext(ctx, `DELETE FROM app_terminal_note WHERE user_id = ? AND id = ?
		AND EXISTS (SELECT 1 FROM user_account WHERE id = ? AND enabled = 1)`, userID, id, userID)
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if count == 0 {
		deleted, err := wasTerminalNoteDeleted(ctx, tx, userID, id)
		if err != nil {
			return err
		}
		if !deleted {
			return sql.ErrNoRows
		}
		return nil
	}
	if _, err := tx.ExecContext(ctx, "INSERT INTO app_terminal_note_deleted (user_id, id) VALUES (?, ?)", userID, id); err != nil {
		return err
	}
	return tx.Commit()
}

func wasTerminalNoteDeleted(ctx context.Context, tx *sql.Tx, userID int64, id string) (bool, error) {
	var deleted bool
	err := tx.QueryRowContext(ctx, `SELECT EXISTS (
		SELECT 1 FROM app_terminal_note_deleted d JOIN user_account u ON u.id = d.user_id
		WHERE d.user_id = ? AND d.id = ? AND u.enabled = 1)`, userID, id).Scan(&deleted)
	return deleted, err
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
