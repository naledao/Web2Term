package httpapi

import (
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"web2term/backend/internal/auth"
)

func TestAdminWebConsoleRoutesAndHeaders(t *testing.T) {
	_, db := fixture(t)
	accounts, err := auth.New(db, &releaseNotesMail{}, strings.Repeat("fixture-secret-", 3))
	if err != nil {
		t.Fatal(err)
	}
	api := New(db, accounts, slog.New(slog.NewTextHandler(io.Discard, nil)),
		WithAdmin(db),
		WithOnlineMachineStats(db),
		WithDeepSeekModel(db),
		WithReleaseNotes(db, ""),
	)
	t.Cleanup(api.Shutdown)
	h := api.Handler()

	paths := []string{
		"/admin",
		"/admin/",
		"/admin/overview",
		"/admin/feedback",
		"/admin/release-notes",
		"/admin/users",
		"/admin/machines",
		"/admin/online-machines",
		"/admin/deepseek-model",
	}
	requiredMarkers := []string{
		"/api/user/login/code",
		"/api/user/login",
		"/api/user/me",
		"/api/v1/admin/stats",
		"/api/v1/admin/feedback",
		"/api/v1/admin/release-notes",
		"/api/v1/admin/users",
		"/api/v1/admin/machines",
		"/api/v1/admin/online-machines",
		"/api/v1/admin/deepseek-model",
		"device-count-form",
		"device-count-start",
		"device-count-end",
		"compare-window",
		"devices-modal",
		"confirm-modal",
		"section-overview",
		"section-feedback",
		"section-release-notes",
		"section-users",
		"section-machines",
		"section-online-machines",
		"section-deepseek-model",
	}

	for _, path := range paths {
		r := httptest.NewRequest(http.MethodGet, path, nil)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != http.StatusOK {
			t.Fatalf("GET %s: want 200 got %d", path, w.Code)
		}
		if !strings.Contains(w.Header().Get("Content-Type"), "text/html") ||
			w.Header().Get("Cache-Control") != "no-store" ||
			w.Header().Get("X-Content-Type-Options") != "nosniff" ||
			w.Header().Get("X-Frame-Options") != "DENY" ||
			w.Header().Get("Referrer-Policy") != "no-referrer" ||
			w.Header().Get("Content-Security-Policy") == "" {
			t.Fatalf("GET %s: unexpected headers %v", path, w.Header())
		}
		body := w.Body.String()
		for _, marker := range requiredMarkers {
			if !strings.Contains(body, marker) {
				t.Fatalf("GET %s: missing expected marker %q", path, marker)
			}
		}
	}

	// Unknown section should not be served.
	r := httptest.NewRequest(http.MethodGet, "/admin/unknown-section", nil)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != http.StatusNotFound {
		t.Fatalf("GET /admin/unknown-section: want 404 got %d", w.Code)
	}
}
