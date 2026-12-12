package store

import (
	"context"
	"database/sql"
	"errors"

	"modernc.org/sqlite"
	sqlite3 "modernc.org/sqlite/lib"

	"web2term/backend/internal/noteplatform"
)

type scanner interface{ Scan(...any) error }

func scanNote(row scanner) (Note, error) {
	var note Note
	var publishedAt sql.NullInt64
	err := row.Scan(&note.ID, &note.Platform, &note.Version, &note.Title, &note.ContentHTML, &note.Status,
		&publishedAt, &note.CreatedAt, &note.UpdatedAt)
	if publishedAt.Valid {
		note.PublishedAt = &publishedAt.Int64
	}
	return note, mapError(err)
}

func scanSummary(row scanner, html *string) (Summary, error) {
	var summary Summary
	var readAt sql.NullInt64
	values := []any{&summary.ID, &summary.Platform, &summary.Version, &summary.Title, &summary.PublishedAt, &summary.IsRead, &readAt}
	if html != nil {
		values = append(values, html)
	}
	err := row.Scan(values...)
	if readAt.Valid {
		summary.ReadAt = &readAt.Int64
	}
	return summary, mapError(err)
}

func mapError(err error) error {
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	var sqliteError *sqlite.Error
	if errors.As(err, &sqliteError) && sqliteError.Code() == sqlite3.SQLITE_CONSTRAINT_UNIQUE {
		return ErrConflict
	}
	return err
}

// IsBusy allows the API to distinguish a retryable database lock from an internal error.
func IsBusy(err error) bool {
	var sqliteError *sqlite.Error
	return errors.As(err, &sqliteError) && (sqliteError.Code()&0xff == sqlite3.SQLITE_BUSY || sqliteError.Code()&0xff == sqlite3.SQLITE_LOCKED)
}

const noteColumns = "id, platform, version, title, content_html, status, published_at, created_at, updated_at"

func (s *Store) CreateReleaseNote(ctx context.Context, input NoteInput, now int64) (Note, error) {
	input, err := normalize(input)
	if err != nil {
		return Note{}, err
	}
	if input.Platform == "" {
		input.Platform = noteplatform.Windows
	}
	if *input.Status == Published && input.PublishedAt == nil {
		input.PublishedAt = &now
	}
	return scanNote(s.db.QueryRowContext(ctx, `INSERT INTO app_release_note
		(platform, version, title, content_html, status, published_at, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING `+noteColumns,
		input.Platform, input.Version, input.Title, input.ContentHTML, *input.Status, input.PublishedAt, now, now))
}

func (s *Store) UpdateReleaseNote(ctx context.Context, id int64, input NoteInput, now int64) (Note, error) {
	input, err := normalize(input)
	if err != nil {
		return Note{}, err
	}
	return scanNote(s.db.QueryRowContext(ctx, `UPDATE app_release_note SET
		platform = COALESCE(NULLIF(?, ''), platform), version = ?, title = ?, content_html = ?, status = ?,
		published_at = CASE WHEN ? = 1 THEN COALESCE(?, published_at, ?) ELSE ? END,
		updated_at = ? WHERE id = ? RETURNING `+noteColumns,
		input.Platform, input.Version, input.Title, input.ContentHTML, *input.Status, *input.Status,
		input.PublishedAt, now, input.PublishedAt, now, id))
}

func (s *Store) GetAdminReleaseNote(ctx context.Context, id int64) (Note, error) {
	return scanNote(s.db.QueryRowContext(ctx, "SELECT "+noteColumns+" FROM app_release_note WHERE id = ?", id))
}

func (s *Store) DeleteReleaseNote(ctx context.Context, id int64) error {
	result, err := s.db.ExecContext(ctx, "DELETE FROM app_release_note WHERE id = ?", id)
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err == nil && count == 0 {
		return ErrNotFound
	}
	return err
}

func (s *Store) ListAdminReleaseNotes(ctx context.Context, limit, offset int) (AdminPage, error) {
	return s.ListAdminReleaseNotesFiltered(ctx, nil, "", limit, offset)
}

// Platform is an exact administration filter. An empty filter includes every platform.
func (s *Store) ListAdminReleaseNotesFiltered(ctx context.Context, status *int, platform string, limit, offset int) (AdminPage, error) {
	page := AdminPage{Items: []Note{}, Limit: limit, Offset: offset}
	where, args := " WHERE 1=1", []any{}
	if status != nil {
		where += " AND status = ?"
		args = append(args, *status)
	}
	if platform != "" {
		where += " AND platform = ?"
		args = append(args, platform)
	}
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return page, err
	}
	defer tx.Rollback()
	if err := tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM app_release_note"+where, args...).Scan(&page.Total); err != nil {
		return page, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT id, platform, version, title, '', status, published_at, created_at, updated_at
		FROM app_release_note`+where+` ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`, append(args, limit, offset)...)
	if err != nil {
		return page, err
	}
	defer rows.Close()
	for rows.Next() {
		note, err := scanNote(rows)
		if err != nil {
			return page, err
		}
		page.Items = append(page.Items, note)
	}
	if err := rows.Err(); err != nil {
		return page, err
	}
	if err := rows.Close(); err != nil {
		return page, err
	}
	for i := range page.Items {
		count := 0
		if err := tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM app_release_note_read WHERE release_note_id = ?", page.Items[i].ID).Scan(&count); err != nil {
			return page, err
		}
		page.Items[i].ReadCount = &count
	}
	if err := tx.QueryRowContext(ctx, "SELECT COUNT(DISTINCT machine_id) FROM app_release_note_read").Scan(&page.MachineCount); err != nil {
		return page, err
	}
	return page, tx.Commit()
}

// Use the same visibility predicate for pagination, unread totals, detail and both writes.
const visibleNote = "n.status = 1 AND n.published_at <= ? AND n.platform IN ('all', ?)"

func (s *Store) ListReleaseNotes(ctx context.Context, machineID, platform string, now int64, limit, offset int) (Page, error) {
	page := Page{Items: []Summary{}, Limit: limit, Offset: offset}
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return page, err
	}
	defer tx.Rollback()
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*), COALESCE(SUM(CASE WHEN r.release_note_id IS NULL THEN 1 ELSE 0 END), 0)
		FROM app_release_note n LEFT JOIN app_release_note_read r ON r.release_note_id = n.id AND r.machine_id = ?
		WHERE `+visibleNote, machineID, now, platform).Scan(&page.Total, &page.UnreadCount); err != nil {
		return page, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT n.id, n.platform, n.version, n.title, n.published_at,
		r.release_note_id IS NOT NULL, r.read_at
		FROM app_release_note n LEFT JOIN app_release_note_read r ON r.release_note_id = n.id AND r.machine_id = ?
		WHERE `+visibleNote+`
		ORDER BY n.published_at DESC, n.id DESC LIMIT ? OFFSET ?`, machineID, now, platform, limit, offset)
	if err != nil {
		return page, err
	}
	defer rows.Close()
	for rows.Next() {
		summary, err := scanSummary(rows, nil)
		if err != nil {
			return page, err
		}
		page.Items = append(page.Items, summary)
	}
	if err := rows.Err(); err != nil {
		return page, err
	}
	if err := rows.Close(); err != nil {
		return page, err
	}
	return page, tx.Commit()
}

func (s *Store) GetReleaseNote(ctx context.Context, id int64, machineID, platform string, now int64) (Detail, error) {
	var detail Detail
	summary, err := scanSummary(s.db.QueryRowContext(ctx, `SELECT n.id, n.platform, n.version, n.title, n.published_at,
		r.release_note_id IS NOT NULL, r.read_at, n.content_html
		FROM app_release_note n LEFT JOIN app_release_note_read r ON r.release_note_id = n.id AND r.machine_id = ?
		WHERE n.id = ? AND `+visibleNote, machineID, id, now, platform), &detail.ContentHTML)
	detail.Summary = summary
	return detail, err
}

func (s *Store) MarkReleaseNoteRead(ctx context.Context, id int64, machineID, platform string, now int64) (int64, error) {
	var readAt int64
	err := s.db.QueryRowContext(ctx, `INSERT INTO app_release_note_read (machine_id, release_note_id, read_at)
		SELECT ?, n.id, ? FROM app_release_note n WHERE n.id = ? AND `+visibleNote+`
		ON CONFLICT (machine_id, release_note_id) DO UPDATE
		SET read_at = MAX(app_release_note_read.read_at, excluded.read_at) RETURNING read_at`, machineID, now, id, now, platform).Scan(&readAt)
	return readAt, mapError(err)
}

// MarkAllReleaseNotesRead marks every currently visible note read for one machine.
// Earlier read times are kept; the result counts only notes that were unread.
func (s *Store) MarkAllReleaseNotesRead(ctx context.Context, machineID, platform string, now int64) (int64, error) {
	result, err := s.db.ExecContext(ctx, `INSERT INTO app_release_note_read (machine_id, release_note_id, read_at)
		SELECT ?, n.id, ? FROM app_release_note n WHERE `+visibleNote+`
		ON CONFLICT (machine_id, release_note_id) DO NOTHING`, machineID, now, now, platform)
	if err != nil {
		return 0, mapError(err)
	}
	return result.RowsAffected()
}
