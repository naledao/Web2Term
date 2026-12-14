package httpapi

import (
	"context"
	"errors"
	"net/http"
	"time"

	"web2term/backend/internal/store"
)

const (
	deepSeekModelNameMaxRunes      = 120
	deepSeekThinkingEffortMaxRunes = 64
)

type DeepSeekModelStore interface {
	GetDeepSeekModelConfig(context.Context) (store.DeepSeekModelConfig, error)
	UpdateDeepSeekModelConfig(context.Context, int64, string, string, int64) (store.DeepSeekModelConfig, error)
}

type deepSeekModelAPI struct {
	store DeepSeekModelStore
	now   func() time.Time
}

// WithDeepSeekModel mounts the public read endpoint and the role-gated admin endpoints
// for the DeepSeek model display configuration.
func WithDeepSeekModel(database DeepSeekModelStore) Option {
	return func(s *Server) { s.deepSeekModel = &deepSeekModelAPI{store: database, now: time.Now} }
}

func (s *Server) getDeepSeekModel(w http.ResponseWriter, r *http.Request) {
	cfg, err := s.deepSeekModel.store.GetDeepSeekModelConfig(r.Context())
	s.writeDeepSeekModel(w, cfg, err)
}

func (s *Server) adminGetDeepSeekModel(w http.ResponseWriter, r *http.Request) {
	if !s.requireAdmin(w, r) {
		return
	}
	cfg, err := s.deepSeekModel.store.GetDeepSeekModelConfig(r.Context())
	s.writeDeepSeekModel(w, cfg, err)
}

func (s *Server) adminUpdateDeepSeekModel(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.requireAdminUser(w, r)
	if !ok {
		return
	}
	var payload struct {
		ModelName      string `json:"modelName"`
		ThinkingEffort string `json:"thinkingEffort"`
	}
	if !decode(w, r, &payload) {
		return
	}
	modelName, okName := shortText(payload.ModelName, deepSeekModelNameMaxRunes)
	if !okName || modelName == "" {
		feedbackFailure(w, http.StatusBadRequest, "INVALID_MODEL_NAME", "模型名称需为 1～120 个字符的单行文本")
		return
	}
	thinkingEffort, okEffort := shortText(payload.ThinkingEffort, deepSeekThinkingEffortMaxRunes)
	if !okEffort {
		feedbackFailure(w, http.StatusBadRequest, "INVALID_THINKING_EFFORT", "思考强度需为 64 个字符以内的单行文本")
		return
	}
	cfg, err := s.deepSeekModel.store.UpdateDeepSeekModelConfig(r.Context(), actor.ID, modelName, thinkingEffort, s.deepSeekModel.now().UnixMilli())
	s.writeDeepSeekModel(w, cfg, err)
}

func (s *Server) writeDeepSeekModel(w http.ResponseWriter, cfg store.DeepSeekModelConfig, err error) {
	switch {
	case errors.Is(err, store.ErrNotFound):
		feedbackFailure(w, http.StatusNotFound, "DEEPSEEK_MODEL_NOT_FOUND", "模型配置不存在")
	case store.IsBusy(err):
		feedbackFailure(w, http.StatusServiceUnavailable, "DEEPSEEK_MODEL_BUSY", "服务繁忙，请稍后重试")
	case err != nil:
		s.log.Error("deepseek model config operation failed")
		feedbackFailure(w, http.StatusInternalServerError, "INTERNAL_ERROR", "操作失败，请稍后重试")
	default:
		writeJSON(w, http.StatusOK, cfg)
	}
}
