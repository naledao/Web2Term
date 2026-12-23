package store

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"slices"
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

	items, total, summary, err := s.ListOnlineMachineSnapshots(ctx, OnlineMachineSnapshotFilter{}, 100, 0, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 0 || total != 0 || summary.Count != 0 || summary.PeakAt != nil {
		t.Fatalf("expected empty snapshots, got items=%d total=%d summary=%+v", len(items), total, summary)
	}

	const slot1 int64 = 1793145600000 // 2026-10-28T00:00:00Z / 08:00:00+08:00
	const slot2 int64 = slot1 + 30*60*1000
	const slot3 int64 = slot2 + 30*60*1000

	const devA = "aaaaaaaa-1111-4111-8111-111111111111"
	const devB = "bbbbbbbb-2222-4222-8222-222222222222"
	const devC = "cccccccc-3333-4333-8333-333333333333"

	first, err := s.RecordOnlineMachineSnapshot(ctx, slot1, 2, []string{devB, "  " + devA + " ", devB}, map[string]string{devA: "win32", devB: "darwin"}, OnlineMachineSnapshotAuto, slot1+5)
	if err != nil {
		t.Fatal(err)
	}
	if first.SampledAt != slot1 || first.OnlineCount != 2 || first.Source != OnlineMachineSnapshotAuto ||
		!slices.Equal(first.DeviceIDs, []string{devA, devB}) ||
		first.DeviceOS[devA] != OnlineMachineOSWindows || first.DeviceOS[devB] != OnlineMachineOSMacOS ||
		first.OSCounts != (OnlineMachineOSCounts{Windows: 1, MacOS: 1, Unknown: 0}) {
		t.Fatalf("unexpected first snapshot: %+v", first)
	}

	// Re-recording the same scheduled slot must keep the existing snapshot idempotently.
	dup, err := s.RecordOnlineMachineSnapshot(ctx, slot1, 99, []string{devC}, map[string]string{devC: "macos"}, OnlineMachineSnapshotAuto, slot1+50)
	if err != nil {
		t.Fatal(err)
	}
	if dup.ID != first.ID || dup.OnlineCount != first.OnlineCount || !slices.Equal(dup.DeviceIDs, first.DeviceIDs) || dup.OSCounts != first.OSCounts {
		t.Fatalf("expected idempotent slot %+v, got %+v", first, dup)
	}

	if _, err := s.RecordOnlineMachineSnapshot(ctx, slot2, 1, []string{devC}, nil, OnlineMachineSnapshotAuto, slot2+4); err != nil {
		t.Fatal(err)
	}
	if _, err := s.RecordOnlineMachineSnapshot(ctx, slot3, 0, nil, nil, OnlineMachineSnapshotAuto, slot3+3); err != nil {
		t.Fatal(err)
	}

	// Manual snapshot at the exact same timestamp as slot1 must allocate a distinct millisecond.
	manual, err := s.RecordManualOnlineMachineSnapshot(ctx, 9, slot1, 3, []string{devC, devA, devB}, map[string]string{devA: "windows", devB: "macos", devC: "macos"})
	if err != nil {
		t.Fatal(err)
	}
	if manual.SampledAt <= slot1 || manual.OnlineCount != 3 || manual.Source != OnlineMachineSnapshotManual ||
		!slices.Equal(manual.DeviceIDs, []string{devA, devB, devC}) ||
		manual.OSCounts != (OnlineMachineOSCounts{Windows: 1, MacOS: 2, Unknown: 0}) {
		t.Fatalf("unexpected manual snapshot: %+v", manual)
	}

	fetched, err := s.GetOnlineMachineSnapshot(ctx, manual.ID)
	if err != nil || fetched.ID != manual.ID || !slices.Equal(fetched.DeviceIDs, manual.DeviceIDs) || fetched.OSCounts != manual.OSCounts {
		t.Fatalf("get snapshot mismatch: %+v (%v)", fetched, err)
	}

	// Full list summary and pagination.
	page, total, summary, err := s.ListOnlineMachineSnapshots(ctx, OnlineMachineSnapshotFilter{}, 2, 1, true)
	if err != nil {
		t.Fatal(err)
	}
	if total != 4 || len(page) != 2 || page[0].SampledAt != slot2 || page[1].SampledAt != manual.SampledAt ||
		!slices.Equal(page[0].DeviceIDs, []string{devC}) {
		t.Fatalf("unexpected page: total=%d page=%+v", total, page)
	}
	if summary.Count != 4 || summary.Peak != 3 || summary.Min != 0 || summary.Avg != 1.5 || summary.PeakAt == nil || *summary.PeakAt != manual.SampledAt {
		t.Fatalf("unexpected summary: %+v", summary)
	}

	// Filter by query (device ID substring), source and time window.
	byDevice, devTotal, _, err := s.ListOnlineMachineSnapshots(ctx, OnlineMachineSnapshotFilter{Query: "BBBBBBBB-2222"}, 50, 0, true)
	if err != nil {
		t.Fatal(err)
	}
	if devTotal != 2 || len(byDevice) != 2 {
		t.Fatalf("expected 2 snapshots containing devB, got total=%d items=%+v", devTotal, byDevice)
	}

	from, to := slot2, slot3
	autoOnly, autoTotal, autoSummary, err := s.ListOnlineMachineSnapshots(ctx, OnlineMachineSnapshotFilter{
		From:   &from,
		To:     &to,
		Source: OnlineMachineSnapshotAuto,
	}, 50, 0, false)
	if err != nil {
		t.Fatal(err)
	}
	if autoTotal != 2 || len(autoOnly) != 2 || autoOnly[0].DeviceIDs != nil || autoOnly[0].DeviceOS != nil ||
		autoOnly[1].OSCounts != (OnlineMachineOSCounts{Windows: 0, MacOS: 0, Unknown: 1}) ||
		autoSummary.Peak != 1 || autoSummary.Min != 0 || autoSummary.Avg != 0.5 {
		t.Fatalf("unexpected filtered query: total=%d summary=%+v items=%+v", autoTotal, autoSummary, autoOnly)
	}
	// Distinct device OS resolution prefers a known OS over unknown.
	distinctCount, distinctOS, err := s.CountDistinctOnlineMachineDevices(ctx, nil, slot3)
	if err != nil || distinctCount != 3 || distinctOS != (OnlineMachineOSCounts{Windows: 1, MacOS: 2, Unknown: 0}) {
		t.Fatalf("unexpected distinct OS counts: count=%d os=%+v err=%v", distinctCount, distinctOS, err)
	}
	// Range filtering is inclusive on both ends and resolves OS within the selected window.
	rangeStart, rangeEnd := slot2, slot3
	rangeCount, rangeOS, err := s.CountDistinctOnlineMachineDevices(ctx, &rangeStart, rangeEnd)
	if err != nil || rangeCount != 1 || rangeOS != (OnlineMachineOSCounts{Windows: 0, MacOS: 0, Unknown: 1}) {
		t.Fatalf("unexpected range distinct counts [slot2,slot3]: count=%d os=%+v err=%v", rangeCount, rangeOS, err)
	}
	singleFrom := manual.SampledAt
	singleCount, singleOS, err := s.CountDistinctOnlineMachineDevices(ctx, &singleFrom, slot1+100)
	if err != nil || singleCount != 3 || singleOS != (OnlineMachineOSCounts{Windows: 1, MacOS: 2, Unknown: 0}) {
		t.Fatalf("unexpected range distinct counts around manual: count=%d os=%+v err=%v", singleCount, singleOS, err)
	}
	emptyFrom := slot3 + 1
	emptyCount, emptyOS, err := s.CountDistinctOnlineMachineDevices(ctx, &emptyFrom, slot3+1000)
	if err != nil || emptyCount != 0 || emptyOS != (OnlineMachineOSCounts{}) {
		t.Fatalf("unexpected empty range distinct counts: count=%d os=%+v err=%v", emptyCount, emptyOS, err)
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
	got, total, _, err := reopened.ListOnlineMachineSnapshots(ctx, OnlineMachineSnapshotFilter{}, 50, 0, true)
	if err != nil || total != 3 || !slices.Equal(got[2].DeviceIDs, []string{devA, devB}) {
		t.Fatalf("reopened mismatch: total=%d got=%+v err=%v", total, got, err)
	}
}

func TestOnlineMachineSnapshotDeviceIDsMigrationFromPreviousSchema(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "legacy_snapshots.db")
	old := legacyV2(t, path)
	t.Cleanup(func() { old.Close() })
	if _, err := old.db.ExecContext(ctx, releaseNotesSchema+feedbackSchema+adminSchema+terminalNotesSchema+
		terminalNotesSyncSchema+terminalNotesDeleteSchema+`PRAGMA user_version = 8;
		CREATE TABLE online_machine_snapshot (
			id           INTEGER PRIMARY KEY AUTOINCREMENT,
			sampled_at   INTEGER NOT NULL UNIQUE,
			online_count INTEGER NOT NULL CHECK (online_count >= 0),
			source       TEXT NOT NULL DEFAULT 'auto' CHECK (source IN ('auto', 'manual')),
			created_at   INTEGER NOT NULL
		);
		INSERT INTO online_machine_snapshot (sampled_at, online_count, source, created_at)
		VALUES (1793145600000, 5, 'auto', 1793145600001);`); err != nil {
		t.Fatal(err)
	}
	if err := old.Close(); err != nil {
		t.Fatal(err)
	}

	migrated, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { migrated.Close() })

	var version int
	if err := migrated.db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil || version != 8 {
		t.Fatalf("expected user_version 8 after migration, got %d (%v)", version, err)
	}
	items, total, _, err := migrated.ListOnlineMachineSnapshots(ctx, OnlineMachineSnapshotFilter{}, 10, 0, true)
	if err != nil || total != 1 || len(items) != 1 || items[0].OnlineCount != 5 || len(items[0].DeviceIDs) != 0 ||
		items[0].OSCounts != (OnlineMachineOSCounts{}) {
		t.Fatalf("unexpected migrated snapshot: total=%d items=%+v err=%v", total, items, err)
	}
}
