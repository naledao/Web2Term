package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"strings"
)

const (
	OnlineMachineSnapshotAuto   = "auto"
	OnlineMachineSnapshotManual = "manual"
)

type OnlineMachineSnapshot struct {
	ID          int64  `json:"id"`
	SampledAt   int64  `json:"sampledAt"`
	OnlineCount int    `json:"onlineCount"`
	Source      string `json:"source"`
	CreatedAt   int64  `json:"createdAt"`
}

type OnlineMachineSnapshotFilter struct {
	From   *int64
	To     *int64
	Source string
}

type OnlineMachineSnapshotSummary struct {
	Count  int     `json:"count"`
	Peak   int     `json:"peak"`
	PeakAt *int64  `json:"peakAt"`
	Min    int     `json:"min"`
	Avg    float64 `json:"avg"`
}

func scanOnlineMachineSnapshot(row scanner) (OnlineMachineSnapshot, error) {
	var item OnlineMachineSnapshot
	err := row.Scan(&item.ID, &item.SampledAt, &item.OnlineCount, &item.Source, &item.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return item, ErrNotFound
	}
	return item, err
}

// RecordOnlineMachineSnapshot persists a scheduled 30-minute snapshot idempotently
// for the given sampledAt boundary. If a row already exists at sampledAt, it is kept.
func (s *Store) RecordOnlineMachineSnapshot(ctx context.Context, sampledAt int64, onlineCount int, source string, createdAt int64) (OnlineMachineSnapshot, error) {
	if onlineCount < 0 {
		onlineCount = 0
	}
	if source != OnlineMachineSnapshotManual {
		source = OnlineMachineSnapshotAuto
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return OnlineMachineSnapshot{}, err
	}
	defer tx.Rollback()

	if _, err := tx.ExecContext(ctx, `INSERT INTO online_machine_snapshot (sampled_at, online_count, source, created_at)
		VALUES (?, ?, ?, ?) ON CONFLICT(sampled_at) DO NOTHING`, sampledAt, onlineCount, source, createdAt); err != nil {
		return OnlineMachineSnapshot{}, err
	}
	item, err := scanOnlineMachineSnapshot(tx.QueryRowContext(ctx,
		`SELECT id, sampled_at, online_count, source, created_at FROM online_machine_snapshot WHERE sampled_at = ?`, sampledAt))
	if err != nil {
		return OnlineMachineSnapshot{}, err
	}
	if err := tx.Commit(); err != nil {
		return OnlineMachineSnapshot{}, err
	}
	return item, nil
}

// RecordManualOnlineMachineSnapshot inserts a manually triggered snapshot without
// overwriting an existing scheduled boundary, and logs the action in admin_audit_log.
func (s *Store) RecordManualOnlineMachineSnapshot(ctx context.Context, actorID, sampledAt int64, onlineCount int) (OnlineMachineSnapshot, error) {
	if onlineCount < 0 {
		onlineCount = 0
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return OnlineMachineSnapshot{}, err
	}
	defer tx.Rollback()

	candidate := sampledAt
	var inserted OnlineMachineSnapshot
	saved := false
	for range 100 {
		res, err := tx.ExecContext(ctx, `INSERT INTO online_machine_snapshot (sampled_at, online_count, source, created_at)
			VALUES (?, ?, ?, ?) ON CONFLICT(sampled_at) DO NOTHING`,
			candidate, onlineCount, OnlineMachineSnapshotManual, sampledAt)
		if err != nil {
			return OnlineMachineSnapshot{}, err
		}
		affected, err := res.RowsAffected()
		if err != nil {
			return OnlineMachineSnapshot{}, err
		}
		if affected == 1 {
			inserted, err = scanOnlineMachineSnapshot(tx.QueryRowContext(ctx,
				`SELECT id, sampled_at, online_count, source, created_at FROM online_machine_snapshot WHERE sampled_at = ?`, candidate))
			if err != nil {
				return OnlineMachineSnapshot{}, err
			}
			saved = true
			break
		}
		candidate++
	}
	if !saved {
		return OnlineMachineSnapshot{}, errors.New("could not allocate manual snapshot timestamp")
	}

	raw, err := json.Marshal(map[string]any{
		"snapshotId":  inserted.ID,
		"sampledAt":   inserted.SampledAt,
		"onlineCount": inserted.OnlineCount,
		"source":      inserted.Source,
	})
	if err != nil {
		return OnlineMachineSnapshot{}, err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO admin_audit_log (actor_user_id, target_user_id, action, detail, created_at)
		VALUES (?, NULL, ?, ?, ?)`, actorID, "online_machine_snapshot.create", string(raw), sampledAt); err != nil {
		return OnlineMachineSnapshot{}, err
	}
	if err := tx.Commit(); err != nil {
		return OnlineMachineSnapshot{}, err
	}
	return inserted, nil
}

func buildOnlineMachineSnapshotWhere(filter OnlineMachineSnapshotFilter) (string, []any) {
	var where []string
	var args []any
	if filter.From != nil {
		where = append(where, "sampled_at >= ?")
		args = append(args, *filter.From)
	}
	if filter.To != nil {
		where = append(where, "sampled_at <= ?")
		args = append(args, *filter.To)
	}
	if filter.Source != "" {
		where = append(where, "source = ?")
		args = append(args, filter.Source)
	}
	if len(where) == 0 {
		return "", nil
	}
	return " WHERE " + strings.Join(where, " AND "), args
}

// ListOnlineMachineSnapshots returns snapshots newest first along with summary
// statistics computed over the full filtered window.
func (s *Store) ListOnlineMachineSnapshots(ctx context.Context, filter OnlineMachineSnapshotFilter, limit, offset int) ([]OnlineMachineSnapshot, int, OnlineMachineSnapshotSummary, error) {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, 0, OnlineMachineSnapshotSummary{}, err
	}
	defer tx.Rollback()

	clause, args := buildOnlineMachineSnapshotWhere(filter)
	var summary OnlineMachineSnapshotSummary
	var maxVal, minVal sql.NullInt64
	var avgVal sql.NullFloat64
	if err := tx.QueryRowContext(ctx,
		"SELECT COUNT(*), MAX(online_count), MIN(online_count), AVG(online_count) FROM online_machine_snapshot"+clause,
		args...,
	).Scan(&summary.Count, &maxVal, &minVal, &avgVal); err != nil {
		return nil, 0, OnlineMachineSnapshotSummary{}, err
	}
	if summary.Count > 0 {
		summary.Peak = int(maxVal.Int64)
		summary.Min = int(minVal.Int64)
		summary.Avg = math.Round(avgVal.Float64*10) / 10
		var peakAt int64
		if err := tx.QueryRowContext(ctx,
			"SELECT sampled_at FROM online_machine_snapshot"+clause+" ORDER BY online_count DESC, sampled_at DESC, id DESC LIMIT 1",
			args...,
		).Scan(&peakAt); err != nil {
			return nil, 0, OnlineMachineSnapshotSummary{}, err
		}
		summary.PeakAt = &peakAt
	}

	rows, err := tx.QueryContext(ctx,
		"SELECT id, sampled_at, online_count, source, created_at FROM online_machine_snapshot"+clause+" ORDER BY sampled_at DESC, id DESC LIMIT ? OFFSET ?",
		append(args, limit, offset)...)
	if err != nil {
		return nil, 0, OnlineMachineSnapshotSummary{}, err
	}
	defer rows.Close()

	items := make([]OnlineMachineSnapshot, 0, min(limit, summary.Count))
	for rows.Next() {
		item, err := scanOnlineMachineSnapshot(rows)
		if err != nil {
			return nil, 0, OnlineMachineSnapshotSummary{}, err
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, OnlineMachineSnapshotSummary{}, err
	}
	if err := tx.Commit(); err != nil {
		return nil, 0, OnlineMachineSnapshotSummary{}, err
	}
	return items, summary.Count, summary, nil
}

func (s *Store) DeleteOnlineMachineSnapshot(ctx context.Context, actorID, id, now int64) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	existing, err := scanOnlineMachineSnapshot(tx.QueryRowContext(ctx,
		`SELECT id, sampled_at, online_count, source, created_at FROM online_machine_snapshot WHERE id = ?`, id))
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM online_machine_snapshot WHERE id = ?`, id); err != nil {
		return err
	}
	raw, err := json.Marshal(map[string]any{
		"snapshotId":  existing.ID,
		"sampledAt":   existing.SampledAt,
		"onlineCount": existing.OnlineCount,
		"source":      existing.Source,
	})
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO admin_audit_log (actor_user_id, target_user_id, action, detail, created_at)
		VALUES (?, NULL, ?, ?, ?)`, actorID, "online_machine_snapshot.delete", string(raw), now); err != nil {
		return err
	}
	return tx.Commit()
}
