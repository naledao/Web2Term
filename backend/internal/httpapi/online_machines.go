package httpapi

import (
	"context"
	_ "embed"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"web2term/backend/internal/store"
)

const (
	onlineSnapshotInterval       = 30 * time.Minute
	onlineSnapshotDefaultLimit   = 2000
	onlineSnapshotMaxLimit       = 5000
	maxOnlineSnapshotTimestampMs = 8_640_000_000_000_000
)

//go:embed online_machines.html
var onlineMachinesHTML []byte

type OnlineMachineStatsStore interface {
	RecordOnlineMachineSnapshot(context.Context, int64, int, []string, map[string]string, string, int64) (store.OnlineMachineSnapshot, error)
	RecordManualOnlineMachineSnapshot(context.Context, int64, int64, int, []string, map[string]string) (store.OnlineMachineSnapshot, error)
	GetOnlineMachineSnapshot(context.Context, int64) (store.OnlineMachineSnapshot, error)
	ListOnlineMachineSnapshots(context.Context, store.OnlineMachineSnapshotFilter, int, int, bool) ([]store.OnlineMachineSnapshot, int, store.OnlineMachineSnapshotSummary, error)
	CountDistinctOnlineMachineDevices(context.Context, int64) (int, store.OnlineMachineOSCounts, error)
	DeleteOnlineMachineSnapshot(context.Context, int64, int64, int64) error
}

type onlineMachinesAPI struct {
	store  OnlineMachineStatsStore
	now    func() time.Time
	mu     sync.Mutex
	cancel context.CancelFunc
	wg     sync.WaitGroup
}

// WithOnlineMachineStats enables periodic 30-minute recording of live desktop
// machine counts and device IDs (/ws/client-presence), its admin JSON endpoints,
// and the backend-hosted management HTML page.
func WithOnlineMachineStats(database OnlineMachineStatsStore) Option {
	return func(s *Server) {
		s.onlineMachines = &onlineMachinesAPI{
			store: database,
			now:   time.Now,
		}
	}
}

func withOnlineMachineStatsClock(now func() time.Time) Option {
	return func(s *Server) {
		if s.onlineMachines != nil && now != nil {
			s.onlineMachines.now = now
		}
	}
}

func nextHalfHourSlot(now time.Time) time.Time {
	return now.UTC().Truncate(onlineSnapshotInterval).Add(onlineSnapshotInterval)
}

func (a *onlineMachinesAPI) start(hub *hub, log *slog.Logger) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.cancel != nil {
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	a.cancel = cancel
	a.wg.Add(1)
	go func() {
		defer a.wg.Done()
		a.runSampler(ctx, hub, log)
	}()
}

func (a *onlineMachinesAPI) stop() {
	a.mu.Lock()
	cancel := a.cancel
	a.cancel = nil
	a.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	a.wg.Wait()
}

func (a *onlineMachinesAPI) runSampler(ctx context.Context, hub *hub, log *slog.Logger) {
	target := nextHalfHourSlot(a.now())
	for {
		now := a.now()
		delay := target.Sub(now)
		if delay < 0 {
			delay = 0
		}
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
		actual := a.now()
		if actual.Before(target) {
			continue
		}
		writeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		_, err := a.sampleBoundary(writeCtx, hub, target, actual)
		cancel()
		if err != nil && !errors.Is(err, context.Canceled) && log != nil {
			log.Error("online machine snapshot failed", "error", err, "sampledAt", target.UnixMilli())
		}
		next := target.Add(onlineSnapshotInterval)
		if !actual.Before(next) {
			next = nextHalfHourSlot(actual)
		}
		target = next
	}
}

func (a *onlineMachinesAPI) sampleBoundary(ctx context.Context, hub *hub, boundary, createdAt time.Time) (store.OnlineMachineSnapshot, error) {
	count, deviceIDs, deviceOS, _ := hub.desktopOnlineSnapshot()
	return a.store.RecordOnlineMachineSnapshot(ctx, boundary.UnixMilli(), count, deviceIDs, deviceOS, store.OnlineMachineSnapshotAuto, createdAt.UnixMilli())
}

func (s *Server) adminRedirectOnlineMachines(w http.ResponseWriter, r *http.Request) {
	target := strings.TrimSuffix(r.URL.Path, "/") + "/online-machines"
	if target == "/online-machines" {
		target = "/admin/online-machines"
	}
	http.Redirect(w, r, target, http.StatusFound)
}

func (s *Server) adminOnlineMachinesPage(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(onlineMachinesHTML)
}

func parseOptionalMillisParam(r *http.Request, name string) (*int64, bool) {
	raw := strings.TrimSpace(r.URL.Query().Get(name))
	if raw == "" {
		return nil, true
	}
	val, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || val < 0 || val > maxOnlineSnapshotTimestampMs {
		return nil, false
	}
	return &val, true
}

func parseOptionalBoolParam(r *http.Request, name string, fallback bool) (bool, bool) {
	raw := strings.TrimSpace(r.URL.Query().Get(name))
	switch raw {
	case "":
		return fallback, true
	case "1", "true":
		return true, true
	case "0", "false":
		return false, true
	default:
		return false, false
	}
}

type onlineMachineSnapshotSeriesItem struct {
	ID          int64                       `json:"id"`
	SampledAt   int64                       `json:"sampledAt"`
	OnlineCount int                         `json:"onlineCount"`
	OSCounts    store.OnlineMachineOSCounts `json:"osCounts"`
	Source      string                      `json:"source"`
	CreatedAt   int64                       `json:"createdAt"`
}

func (s *Server) adminListOnlineMachines(w http.ResponseWriter, r *http.Request) {
	if !s.requireAdmin(w, r) {
		return
	}
	limit, okLimit := queryInt(r, "limit", onlineSnapshotDefaultLimit, 1, onlineSnapshotMaxLimit)
	offset, okOffset := queryInt(r, "offset", 0, 0, 1_000_000)
	if !okLimit || !okOffset {
		feedbackFailure(w, http.StatusBadRequest, "INVALID_PAGINATION", "分页参数无效")
		return
	}
	from, okFrom := parseOptionalMillisParam(r, "from")
	to, okTo := parseOptionalMillisParam(r, "to")
	if !okFrom || !okTo || (from != nil && to != nil && *from > *to) {
		feedbackFailure(w, http.StatusBadRequest, "INVALID_TIME_RANGE", "时间范围参数无效")
		return
	}
	source := strings.TrimSpace(r.URL.Query().Get("source"))
	if source == "all" {
		source = ""
	}
	if source != "" && source != store.OnlineMachineSnapshotAuto && source != store.OnlineMachineSnapshotManual {
		feedbackFailure(w, http.StatusBadRequest, "INVALID_SOURCE", "采集来源参数无效")
		return
	}
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	if len(query) > 36 || strings.IndexFunc(query, func(r rune) bool {
		return !(r == '-' || r >= '0' && r <= '9' || r >= 'a' && r <= 'f' || r >= 'A' && r <= 'F')
	}) != -1 {
		feedbackFailure(w, http.StatusBadRequest, "INVALID_QUERY", "设备 ID 只能包含十六进制字符和连字符")
		return
	}
	includeDeviceIDs, okInclude := parseOptionalBoolParam(r, "includeDeviceIds", true)
	if !okInclude {
		feedbackFailure(w, http.StatusBadRequest, "INVALID_INCLUDE_DEVICE_IDS", "includeDeviceIds 参数无效")
		return
	}

	items, total, summary, err := s.onlineMachines.store.ListOnlineMachineSnapshots(r.Context(), store.OnlineMachineSnapshotFilter{
		From:   from,
		To:     to,
		Source: source,
		Query:  query,
	}, limit, offset, includeDeviceIDs)
	if err != nil {
		if store.IsBusy(err) {
			feedbackFailure(w, http.StatusServiceUnavailable, "DATABASE_BUSY", "服务繁忙，请稍后重试")
			return
		}
		s.log.Error("admin online machine stats list failed", "error", err)
		feedbackFailure(w, http.StatusInternalServerError, "INTERNAL_ERROR", "读取在线机器统计失败，请稍后重试")
		return
	}
	var responseItems any = items
	if !includeDeviceIDs {
		compact := make([]onlineMachineSnapshotSeriesItem, 0, len(items))
		for _, item := range items {
			compact = append(compact, onlineMachineSnapshotSeriesItem{
				ID:          item.ID,
				SampledAt:   item.SampledAt,
				OnlineCount: item.OnlineCount,
				OSCounts:    item.OSCounts,
				Source:      item.Source,
				CreatedAt:   item.CreatedAt,
			})
		}
		responseItems = compact
	}
	now := s.onlineMachines.now()
	currentOnline, currentDeviceIDs, currentDeviceOS, currentOSCounts := s.hub.desktopOnlineSnapshot()
	writeJSON(w, http.StatusOK, map[string]any{
		"currentOnline":    currentOnline,
		"currentDeviceIds": currentDeviceIDs,
		"currentDeviceOs":  currentDeviceOS,
		"currentOsCounts":  currentOSCounts,
		"intervalMinutes":  int(onlineSnapshotInterval / time.Minute),
		"nextSampleAt":     nextHalfHourSlot(now).UnixMilli(),
		"serverNow":        now.UnixMilli(),
		"summary":          summary,
		"items":            responseItems,
		"total":            total,
		"limit":            limit,
		"offset":           offset,
	})
}

func (s *Server) adminCountDistinctOnlineMachineDevices(w http.ResponseWriter, r *http.Request) {
	if !s.requireAdmin(w, r) {
		return
	}
	to, ok := parseOptionalMillisParam(r, "to")
	if !ok || to == nil {
		feedbackFailure(w, http.StatusBadRequest, "INVALID_TIME_RANGE", "请选择有效的截止时间")
		return
	}

	count, osCounts, err := s.onlineMachines.store.CountDistinctOnlineMachineDevices(r.Context(), *to)
	switch {
	case store.IsBusy(err):
		feedbackFailure(w, http.StatusServiceUnavailable, "DATABASE_BUSY", "服务繁忙，请稍后重试")
	case err != nil:
		s.log.Error("admin distinct online machine device count failed", "error", err)
		feedbackFailure(w, http.StatusInternalServerError, "INTERNAL_ERROR", "读取累计上线设备数失败，请稍后重试")
	default:
		writeJSON(w, http.StatusOK, map[string]any{"to": *to, "uniqueDeviceCount": count, "osCounts": osCounts})
	}
}

func (s *Server) adminGetOnlineMachineSnapshot(w http.ResponseWriter, r *http.Request) {
	if !s.requireAdmin(w, r) {
		return
	}
	id, ok := onlineSnapshotID(w, r)
	if !ok {
		return
	}
	item, err := s.onlineMachines.store.GetOnlineMachineSnapshot(r.Context(), id)
	switch {
	case errors.Is(err, store.ErrNotFound):
		feedbackFailure(w, http.StatusNotFound, "SNAPSHOT_NOT_FOUND", "统计记录不存在")
	case store.IsBusy(err):
		feedbackFailure(w, http.StatusServiceUnavailable, "DATABASE_BUSY", "服务繁忙，请稍后重试")
	case err != nil:
		s.log.Error("admin get online machine snapshot failed", "error", err)
		feedbackFailure(w, http.StatusInternalServerError, "INTERNAL_ERROR", "读取统计记录失败，请稍后重试")
	default:
		writeJSON(w, http.StatusOK, item)
	}
}

func (s *Server) adminCreateOnlineMachineSnapshot(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.requireAdminUser(w, r)
	if !ok {
		return
	}
	now := s.onlineMachines.now().UnixMilli()
	count, deviceIDs, deviceOS, _ := s.hub.desktopOnlineSnapshot()
	item, err := s.onlineMachines.store.RecordManualOnlineMachineSnapshot(r.Context(), actor.ID, now, count, deviceIDs, deviceOS)
	if err != nil {
		if store.IsBusy(err) {
			feedbackFailure(w, http.StatusServiceUnavailable, "DATABASE_BUSY", "服务繁忙，请稍后重试")
			return
		}
		s.log.Error("admin manual online machine snapshot failed", "error", err)
		feedbackFailure(w, http.StatusInternalServerError, "INTERNAL_ERROR", "保存快照失败，请稍后重试")
		return
	}
	writeJSON(w, http.StatusCreated, item)
}

func onlineSnapshotID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	raw := r.PathValue("id")
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || id <= 0 || raw != strconv.FormatInt(id, 10) {
		feedbackFailure(w, http.StatusNotFound, "SNAPSHOT_NOT_FOUND", "统计记录不存在")
		return 0, false
	}
	return id, true
}

func (s *Server) adminDeleteOnlineMachineSnapshot(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.requireAdminUser(w, r)
	if !ok {
		return
	}
	id, ok := onlineSnapshotID(w, r)
	if !ok {
		return
	}
	err := s.onlineMachines.store.DeleteOnlineMachineSnapshot(r.Context(), actor.ID, id, s.onlineMachines.now().UnixMilli())
	switch {
	case errors.Is(err, store.ErrNotFound):
		feedbackFailure(w, http.StatusNotFound, "SNAPSHOT_NOT_FOUND", "统计记录不存在")
	case store.IsBusy(err):
		feedbackFailure(w, http.StatusServiceUnavailable, "DATABASE_BUSY", "服务繁忙，请稍后重试")
	case err != nil:
		s.log.Error("admin delete online machine snapshot failed", "error", err)
		feedbackFailure(w, http.StatusInternalServerError, "INTERNAL_ERROR", "删除统计记录失败，请稍后重试")
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}
