package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"slices"
	"strings"
)

const (
	OnlineMachineSnapshotAuto   = "auto"
	OnlineMachineSnapshotManual = "manual"

	OnlineMachineOSWindows = "windows"
	OnlineMachineOSMacOS   = "macos"
	OnlineMachineOSUnknown = "unknown"
)

type OnlineMachineOSCounts struct {
	Windows int `json:"windows"`
	MacOS   int `json:"macos"`
	Unknown int `json:"unknown"`
}

func NormalizeOnlineMachineOS(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "windows", "win32", "win":
		return OnlineMachineOSWindows
	case "macos", "darwin", "mac", "osx":
		return OnlineMachineOSMacOS
	default:
		return OnlineMachineOSUnknown
	}
}

type OnlineMachineSnapshot struct {
	ID          int64                 `json:"id"`
	SampledAt   int64                 `json:"sampledAt"`
	OnlineCount int                   `json:"onlineCount"`
	DeviceIDs   []string              `json:"deviceIds"`
	DeviceOS    map[string]string     `json:"deviceOs,omitempty"`
	OSCounts    OnlineMachineOSCounts `json:"osCounts"`
	Source      string                `json:"source"`
	CreatedAt   int64                 `json:"createdAt"`
}

type OnlineMachineSnapshotFilter struct {
	From   *int64
	To     *int64
	Source string
	Query  string
}

type OnlineMachineSnapshotSummary struct {
	Count  int     `json:"count"`
	Peak   int     `json:"peak"`
	PeakAt *int64  `json:"peakAt"`
	Min    int     `json:"min"`
	Avg    float64 `json:"avg"`
}

func normalizeSnapshotDeviceIDs(ids []string) []string {
	if len(ids) == 0 {
		return []string{}
	}
	seen := make(map[string]struct{}, len(ids))
	out := make([]string, 0, len(ids))
	for _, raw := range ids {
		id := strings.ToLower(strings.TrimSpace(raw))
		if id == "" {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		out = append(out, id)
	}
	slices.Sort(out)
	return out
}

func marshalSnapshotDeviceIDs(ids []string) (string, error) {
	raw, err := json.Marshal(normalizeSnapshotDeviceIDs(ids))
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

func unmarshalSnapshotDeviceIDs(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return []string{}
	}
	var ids []string
	if err := json.Unmarshal([]byte(raw), &ids); err != nil || ids == nil {
		return []string{}
	}
	return ids
}

func normalizeSnapshotDeviceOS(ids []string, raw map[string]string) (map[string]string, OnlineMachineOSCounts) {
	out := make(map[string]string)
	var counts OnlineMachineOSCounts
	if len(ids) == 0 {
		return out, counts
	}
	var lookup map[string]string
	if len(raw) > 0 {
		lookup = make(map[string]string, len(raw))
		for k, v := range raw {
			key := strings.ToLower(strings.TrimSpace(k))
			if key == "" {
				continue
			}
			os := NormalizeOnlineMachineOS(v)
			if existing, ok := lookup[key]; ok && existing != OnlineMachineOSUnknown && os == OnlineMachineOSUnknown {
				continue
			}
			lookup[key] = os
		}
	}
	for _, id := range ids {
		os := OnlineMachineOSUnknown
		if lookup != nil {
			if candidate, ok := lookup[id]; ok {
				os = candidate
			}
		}
		switch os {
		case OnlineMachineOSWindows:
			counts.Windows++
			out[id] = os
		case OnlineMachineOSMacOS:
			counts.MacOS++
			out[id] = os
		default:
			counts.Unknown++
		}
	}
	return out, counts
}

func marshalSnapshotDeviceOS(ids []string, raw map[string]string) (string, error) {
	normalized, _ := normalizeSnapshotDeviceOS(ids, raw)
	encoded, err := json.Marshal(normalized)
	if err != nil {
		return "", err
	}
	return string(encoded), nil
}

func unmarshalSnapshotDeviceOS(ids []string, raw string) (map[string]string, OnlineMachineOSCounts) {
	if len(ids) == 0 {
		return map[string]string{}, OnlineMachineOSCounts{}
	}
	var parsed map[string]string
	if strings.TrimSpace(raw) != "" {
		_ = json.Unmarshal([]byte(raw), &parsed)
	}
	return normalizeSnapshotDeviceOS(ids, parsed)
}

func scanOnlineMachineSnapshot(row scanner, withDeviceIDs bool) (OnlineMachineSnapshot, error) {
	var item OnlineMachineSnapshot
	var rawIDs, rawOS string
	err := row.Scan(&item.ID, &item.SampledAt, &item.OnlineCount, &rawIDs, &rawOS, &item.Source, &item.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return item, ErrNotFound
	}
	if err != nil {
		return item, err
	}
	ids := unmarshalSnapshotDeviceIDs(rawIDs)
	deviceOS, counts := unmarshalSnapshotDeviceOS(ids, rawOS)
	item.OSCounts = counts
	if withDeviceIDs {
		item.DeviceIDs = ids
		item.DeviceOS = deviceOS
	}
	return item, nil
}

// RecordOnlineMachineSnapshot persists a scheduled 30-minute snapshot idempotently
// for the given sampledAt boundary. If a row already exists at sampledAt, it is kept.
func (s *Store) RecordOnlineMachineSnapshot(ctx context.Context, sampledAt int64, onlineCount int, deviceIDs []string, deviceOS map[string]string, source string, createdAt int64) (OnlineMachineSnapshot, error) {
	if onlineCount < 0 {
		onlineCount = 0
	}
	if source != OnlineMachineSnapshotManual {
		source = OnlineMachineSnapshotAuto
	}
	normalizedIDs := normalizeSnapshotDeviceIDs(deviceIDs)
	encodedIDs, err := json.Marshal(normalizedIDs)
	if err != nil {
		return OnlineMachineSnapshot{}, err
	}
	encodedOS, err := marshalSnapshotDeviceOS(normalizedIDs, deviceOS)
	if err != nil {
		return OnlineMachineSnapshot{}, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return OnlineMachineSnapshot{}, err
	}
	defer tx.Rollback()

	if _, err := tx.ExecContext(ctx, `INSERT INTO online_machine_snapshot (sampled_at, online_count, device_ids, device_os, source, created_at)
		VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(sampled_at) DO NOTHING`, sampledAt, onlineCount, string(encodedIDs), encodedOS, source, createdAt); err != nil {
		return OnlineMachineSnapshot{}, err
	}
	item, err := scanOnlineMachineSnapshot(tx.QueryRowContext(ctx,
		`SELECT id, sampled_at, online_count, device_ids, device_os, source, created_at FROM online_machine_snapshot WHERE sampled_at = ?`, sampledAt), true)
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
func (s *Store) RecordManualOnlineMachineSnapshot(ctx context.Context, actorID, sampledAt int64, onlineCount int, deviceIDs []string, deviceOS map[string]string) (OnlineMachineSnapshot, error) {
	if onlineCount < 0 {
		onlineCount = 0
	}
	normalizedIDs := normalizeSnapshotDeviceIDs(deviceIDs)
	encodedIDs, err := json.Marshal(normalizedIDs)
	if err != nil {
		return OnlineMachineSnapshot{}, err
	}
	encodedOS, err := marshalSnapshotDeviceOS(normalizedIDs, deviceOS)
	if err != nil {
		return OnlineMachineSnapshot{}, err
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
		res, err := tx.ExecContext(ctx, `INSERT INTO online_machine_snapshot (sampled_at, online_count, device_ids, device_os, source, created_at)
			VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(sampled_at) DO NOTHING`,
			candidate, onlineCount, string(encodedIDs), encodedOS, OnlineMachineSnapshotManual, sampledAt)
		if err != nil {
			return OnlineMachineSnapshot{}, err
		}
		affected, err := res.RowsAffected()
		if err != nil {
			return OnlineMachineSnapshot{}, err
		}
		if affected == 1 {
			inserted, err = scanOnlineMachineSnapshot(tx.QueryRowContext(ctx,
				`SELECT id, sampled_at, online_count, device_ids, device_os, source, created_at FROM online_machine_snapshot WHERE sampled_at = ?`, candidate), true)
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

func (s *Store) GetOnlineMachineSnapshot(ctx context.Context, id int64) (OnlineMachineSnapshot, error) {
	return scanOnlineMachineSnapshot(s.db.QueryRowContext(ctx,
		`SELECT id, sampled_at, online_count, device_ids, device_os, source, created_at FROM online_machine_snapshot WHERE id = ?`, id), true)
}

func (s *Store) CountDistinctOnlineMachineDevices(ctx context.Context, from *int64, to int64) (int, OnlineMachineOSCounts, error) {
	where := "WHERE snapshot.sampled_at <= ?"
	args := []any{to}
	if from != nil {
		where = "WHERE snapshot.sampled_at >= ? AND snapshot.sampled_at <= ?"
		args = []any{*from, to}
	}
	rows, err := s.db.QueryContext(ctx, `
		WITH device_states AS (
			SELECT
				device.value AS device_id,
				CASE os_entry.value
					WHEN 'windows' THEN 'windows'
					WHEN 'macos' THEN 'macos'
					ELSE 'unknown'
				END AS os,
				snapshot.sampled_at AS sampled_at
			FROM online_machine_snapshot AS snapshot
			CROSS JOIN json_each(snapshot.device_ids) AS device
			LEFT JOIN json_each(snapshot.device_os) AS os_entry
				ON os_entry.key = device.value
			`+where+`
		),
		ranked AS (
			SELECT
				device_id,
				os,
				ROW_NUMBER() OVER (
					PARTITION BY device_id
					ORDER BY CASE os WHEN 'windows' THEN 1 WHEN 'macos' THEN 1 ELSE 0 END DESC, sampled_at DESC
				) AS rn
			FROM device_states
		)
		SELECT os, COUNT(*)
		FROM ranked
		WHERE rn = 1
		GROUP BY os
	`, args...)
	if err != nil {
		return 0, OnlineMachineOSCounts{}, err
	}
	defer rows.Close()

	var counts OnlineMachineOSCounts
	for rows.Next() {
		var os string
		var n int
		if err := rows.Scan(&os, &n); err != nil {
			return 0, OnlineMachineOSCounts{}, err
		}
		switch os {
		case OnlineMachineOSWindows:
			counts.Windows += n
		case OnlineMachineOSMacOS:
			counts.MacOS += n
		default:
			counts.Unknown += n
		}
	}
	if err := rows.Err(); err != nil {
		return 0, OnlineMachineOSCounts{}, err
	}
	return counts.Windows + counts.MacOS + counts.Unknown, counts, nil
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
	if filter.Query != "" {
		where = append(where, `device_ids LIKE ? ESCAPE '\'`)
		args = append(args, likePattern(strings.ToLower(filter.Query)))
	}
	if len(where) == 0 {
		return "", nil
	}
	return " WHERE " + strings.Join(where, " AND "), args
}

// ListOnlineMachineSnapshots returns snapshots newest first along with summary
// statistics computed over the full filtered window.
func (s *Store) ListOnlineMachineSnapshots(ctx context.Context, filter OnlineMachineSnapshotFilter, limit, offset int, includeDeviceIDs bool) ([]OnlineMachineSnapshot, int, OnlineMachineSnapshotSummary, error) {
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

	cols := "id, sampled_at, online_count, device_ids, device_os, source, created_at"
	rows, err := tx.QueryContext(ctx,
		"SELECT "+cols+" FROM online_machine_snapshot"+clause+" ORDER BY sampled_at DESC, id DESC LIMIT ? OFFSET ?",
		append(args, limit, offset)...)
	if err != nil {
		return nil, 0, OnlineMachineSnapshotSummary{}, err
	}
	defer rows.Close()

	items := make([]OnlineMachineSnapshot, 0, min(limit, summary.Count))
	for rows.Next() {
		item, err := scanOnlineMachineSnapshot(rows, includeDeviceIDs)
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

	var existing OnlineMachineSnapshot
	err = tx.QueryRowContext(ctx,
		`SELECT id, sampled_at, online_count, source, created_at FROM online_machine_snapshot WHERE id = ?`, id,
	).Scan(&existing.ID, &existing.SampledAt, &existing.OnlineCount, &existing.Source, &existing.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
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
