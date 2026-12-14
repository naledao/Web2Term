package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
)

// DeepSeekModelConfig holds the DeepSeek model label and optional thinking effort
// displayed in the desktop client header. UpdatedAt is 0 for the seeded default row.
type DeepSeekModelConfig struct {
	ModelName      string `json:"modelName"`
	ThinkingEffort string `json:"thinkingEffort"`
	UpdatedAt      int64  `json:"updatedAt"`
}

func scanDeepSeekModelConfig(row scanner) (DeepSeekModelConfig, error) {
	var cfg DeepSeekModelConfig
	err := row.Scan(&cfg.ModelName, &cfg.ThinkingEffort, &cfg.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return cfg, ErrNotFound
	}
	return cfg, err
}

func (s *Store) GetDeepSeekModelConfig(ctx context.Context) (DeepSeekModelConfig, error) {
	return scanDeepSeekModelConfig(s.db.QueryRowContext(ctx,
		`SELECT model_name, thinking_effort, updated_at FROM deepseek_model_config WHERE id = 1`))
}

func (s *Store) UpdateDeepSeekModelConfig(ctx context.Context, actorID int64, modelName, thinkingEffort string, now int64) (DeepSeekModelConfig, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return DeepSeekModelConfig{}, err
	}
	defer tx.Rollback()

	var before DeepSeekModelConfig
	hasBefore := true
	err = tx.QueryRowContext(ctx,
		`SELECT model_name, thinking_effort, updated_at FROM deepseek_model_config WHERE id = 1`,
	).Scan(&before.ModelName, &before.ThinkingEffort, &before.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		hasBefore = false
	} else if err != nil {
		return DeepSeekModelConfig{}, err
	}

	if _, err := tx.ExecContext(ctx, `INSERT INTO deepseek_model_config (id, model_name, thinking_effort, updated_at)
		VALUES (1, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			model_name = excluded.model_name,
			thinking_effort = excluded.thinking_effort,
			updated_at = excluded.updated_at`, modelName, thinkingEffort, now); err != nil {
		return DeepSeekModelConfig{}, err
	}

	after := DeepSeekModelConfig{ModelName: modelName, ThinkingEffort: thinkingEffort, UpdatedAt: now}
	detail := map[string]any{"after": map[string]string{"modelName": after.ModelName, "thinkingEffort": after.ThinkingEffort}}
	if hasBefore {
		detail["before"] = map[string]string{"modelName": before.ModelName, "thinkingEffort": before.ThinkingEffort}
	}
	raw, err := json.Marshal(detail)
	if err != nil {
		return DeepSeekModelConfig{}, err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO admin_audit_log (actor_user_id, target_user_id, action, detail, created_at)
		VALUES (?, NULL, ?, ?, ?)`, actorID, "deepseek_model.update", string(raw), now); err != nil {
		return DeepSeekModelConfig{}, err
	}

	if err := tx.Commit(); err != nil {
		return DeepSeekModelConfig{}, err
	}
	return after, nil
}
