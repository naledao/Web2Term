package store

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"testing"
)

func TestOnlineMachineSnapshotsSchemaPersistenceAndQueries(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "backend.db")
	s, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}

	var version int
	if err := s.db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil || version != 8 {
		t.Fatalf("expected user_version 8, got %d (%v)", version, err)
	}

	items, total, summary, err := s.ListOnlineMachineSnapshots(ctx, OnlineMachineSnapshotFilter{}, 100, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 0 || total != 0 || summary.Count != 0 || summary.PeakAt != nil {
		t.Fatalf("expected empty snapshots, got items=%d total=%d summary=%+v", len(items), total, summary)
	}

	const slot1 int64 = 1793145600000 // 2026-10-28T00:00:00Z / 08:00:00+08:00
	const slot2 int64 = slot1 + 30*60*1000
	const slot3 int64 = slot2 + 30*60*1000

	first, err := s.RecordOnlineMachineSnapshot(ctx, slot1, 7, OnlineMachineSnapshotAuto, slot1+5)
	if err != nil {
		t.Fatal(err)
	}
	if first.SampledAt != slot1 || first.OnlineCount != 7 || first.Source != OnlineMachineSnapshotAuto {
		t.Fatalf("unexpected first snapshot: %+v", first)
	}

	// Re-recording the same scheduled slot must keep the existing snapshot idempotently.
	dup, err := s.RecordOnlineMachineSnapshot(ctx, slot1, 99, OnlineMachineSnapshotAuto, slot1+50)
	if err != nil {
		t.Fatal(err)
	}
	if dup != first {
		t.Fatalf("expected idempotent slot %+v, got %+v", first, dup)
	}

	if _, err := s.RecordOnlineMachineSnapshot(ctx, slot2, 15, OnlineMachineSnapshotAuto, slot2+4); err != nil {
		t.Fatal(err)
	}
	if _, err := s.RecordOnlineMachineSnapshot(ctx, slot3, 10, OnlineMachineSnapshotAuto, slot3+3); err != nil {
		t.Fatal(err)
	}

	// Manual snapshot at the exact same timestamp as slot1 must allocate a distinct millisecond.
	manual, err := s.RecordManualOnlineMachineSnapshot(ctx, 9, slot1, 20)
	if err != nil {
		t.Fatal(err)
	}
	if manual.SampledAt <= slot1 || manual.OnlineCount != 20 || manual.Source != OnlineMachineSnapshotManual {
		t.Fatalf("unexpected manual snapshot: %+v", manual)
	}

	// Full list summary and pagination.
	page, total, summary, err := s.ListOnlineMachineSnapshots(ctx, OnlineMachineSnapshotFilter{}, 2, 1)
	if err != nil {
		t.Fatal(err)
	}
	if total != 4 || len(page) != 2 || page[0].SampledAt != slot2 || page[1].SampledAt != manual.SampledAt {
		t.Fatalf("unexpected page: total=%d page=%+v", total, page)
	}
	if summary.Count != 4 || summary.Peak != 20 || summary.Min != 7 || summary.Avg != 13.0 || summary.PeakAt == nil || *summary.PeakAt != manual.SampledAt {
		t.Fatalf("unexpected summary: %+v", summary)
	}

	// Filter by source and time window.
	from, to := slot2, slot3
	autoOnly, autoTotal, autoSummary, err := s.ListOnlineMachineSnapshots(ctx, OnlineMachineSnapshotFilter{
		From:   &from,
		To:     &to,
		Source: OnlineMachineSnapshotAuto,
	}, 50, 0)
	if err != nil {
		t.Fatal(err)
	}
	if autoTotal != 2 || len(autoOnly) != 2 || autoSummary.Peak != 15 || autoSummary.Min != 10 || autoSummary.Avg != 12.5 {
		t.Fatalf("unexpected filtered query: total=%d summary=%+v items=%+v", autoTotal, autoSummary, autoOnly)
	}

	// Delete snapshot and verify audit log.
	if err := s.DeleteOnlineMachineSnapshot(ctx, 9, manual.ID, slot3+1000); err != nil {
		t.Fatal(err)
	}
	if err := s.DeleteOnlineMachineSnapshot(ctx, 9, manual.ID, slot3+2000); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound on second delete, got %v", err)
	}

	var action, detail string
	var actorID int64
	if err := s.db.QueryRowContext(ctx,
		`SELECT actor_user_id, action, detail FROM admin_audit_log ORDER BY id DESC LIMIT 1`,
	).Scan(&actorID, &action, &detail); err != nil {
		t.Fatal(err)
	}
	var parsed map[string]any
	if actorID != 9 || action != "online_machine_snapshot.delete" || json.Unmarshal([]byte(detail), &parsed) != nil {
		t.Fatalf("unexpected audit entry: actor=%d action=%q detail=%s", actorID, action, detail)
	}

	// Reopening preserves saved records.
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { reopened.Close() })
	_, total, _, err = reopened.ListOnlineMachineSnapshots(ctx, OnlineMachineSnapshotFilter{}, 50, 0)
	if err != nil || total != 3 {
		t.Fatalf("reopened count mismatch: total=%d err=%v", total, err)
	}
}
