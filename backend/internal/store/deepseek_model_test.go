package store

import (
	"encoding/json"
	"path/filepath"
	"testing"
)

func TestDeepSeekModelConfigSeedUpdateAuditAndPersistence(t *testing.T) {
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

	initial, err := s.GetDeepSeekModelConfig(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if initial.ModelName != "DeepSeek-V4.1-Flash-1017" || initial.ThinkingEffort != "high" || initial.UpdatedAt != 0 {
		t.Fatalf("unexpected default config: %+v", initial)
	}

	updated, err := s.UpdateDeepSeekModelConfig(ctx, 7, "DeepSeek-V5", "max", 123456)
	if err != nil {
		t.Fatal(err)
	}
	if updated.ModelName != "DeepSeek-V5" || updated.ThinkingEffort != "max" || updated.UpdatedAt != 123456 {
		t.Fatalf("unexpected updated config: %+v", updated)
	}

	var actorID int64
	var targetID *int64
	var action, detail string
	var createdAt int64
	if err := s.db.QueryRowContext(ctx,
		`SELECT actor_user_id, target_user_id, action, detail, created_at FROM admin_audit_log ORDER BY id DESC LIMIT 1`,
	).Scan(&actorID, &targetID, &action, &detail, &createdAt); err != nil {
		t.Fatal(err)
	}
	if actorID != 7 || targetID != nil || action != "deepseek_model.update" || createdAt != 123456 {
		t.Fatalf("unexpected audit entry: actor=%d target=%v action=%q at=%d", actorID, targetID, action, createdAt)
	}
	var parsed struct {
		Before map[string]string `json:"before"`
		After  map[string]string `json:"after"`
	}
	if err := json.Unmarshal([]byte(detail), &parsed); err != nil {
		t.Fatal(err)
	}
	if parsed.Before["modelName"] != "DeepSeek-V4.1-Flash-1017" || parsed.Before["thinkingEffort"] != "high" ||
		parsed.After["modelName"] != "DeepSeek-V5" || parsed.After["thinkingEffort"] != "max" {
		t.Fatalf("unexpected audit detail: %s", detail)
	}

	// Reopening the database must preserve the edited config instead of reseeding.
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { reopened.Close() })
	got, err := reopened.GetDeepSeekModelConfig(ctx)
	if err != nil || got != updated {
		t.Fatalf("reopened config mismatch: %+v (%v)", got, err)
	}
}
