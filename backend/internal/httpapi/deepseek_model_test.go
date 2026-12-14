package httpapi

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"web2term/backend/internal/auth"
	"web2term/backend/internal/store"
)

func TestDeepSeekModelPublicReadAndAdminUpdate(t *testing.T) {
	_, db := fixture(t)
	mailer := &releaseNotesMail{}
	accounts, err := auth.New(db, mailer, strings.Repeat("fixture-secret-", 3))
	if err != nil {
		t.Fatal(err)
	}
	api := New(db, accounts, slog.New(slog.NewTextHandler(io.Discard, nil)), WithDeepSeekModel(db))
	api.deepSeekModel.now = func() time.Time { return time.UnixMilli(1793145600000) }
	defer api.Shutdown()
	h := api.Handler()

	call := func(method, path, body, token string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		if body != "" {
			r.Header.Set("Content-Type", "application/json")
		}
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	login := func(email string) string {
		if w := call("POST", "/api/user/login/code", `{"email":"`+email+`"}`, ""); w.Code != 204 {
			t.Fatalf("login code: %d %s", w.Code, w.Body.String())
		}
		w := call("POST", "/api/user/login", `{"email":"`+email+`","code":"`+mailer.code+`"}`, "")
		var response auth.LoginResponse
		if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil || w.Code != 200 {
			t.Fatalf("login: %d %s", w.Code, w.Body.String())
		}
		return response.AccessToken
	}

	userToken := login("user@example.invalid")
	adminToken := login("admin@example.invalid")
	adminID, err := accounts.Introspect(t.Context(), "Bearer "+adminToken)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.SetUserRole(t.Context(), adminID, "ADMIN"); err != nil {
		t.Fatal(err)
	}

	// Public read requires no authentication and returns the seeded default.
	var cfg store.DeepSeekModelConfig
	w := call("GET", "/api/v1/deepseek-model", "", "")
	if w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" || json.Unmarshal(w.Body.Bytes(), &cfg) != nil {
		t.Fatalf("public get failed: %d %s", w.Code, w.Body.String())
	}
	if cfg.ModelName != "DeepSeek-V4.1-Flash-1017" || cfg.ThinkingEffort != "high" || cfg.UpdatedAt != 0 {
		t.Fatalf("unexpected default: %+v", cfg)
	}

	// Admin endpoints enforce authentication and ADMIN role.
	for _, path := range []struct{ method, body string }{
		{"GET", ""},
		{"PUT", `{"modelName":"X","thinkingEffort":""}`},
	} {
		if res := call(path.method, "/api/v1/admin/deepseek-model", path.body, ""); res.Code != 401 {
			t.Fatalf("anonymous %s: expected 401, got %d", path.method, res.Code)
		}
		if res := call(path.method, "/api/v1/admin/deepseek-model", path.body, userToken); res.Code != 403 {
			t.Fatalf("non-admin %s: expected 403, got %d", path.method, res.Code)
		}
	}

	// Validation rejects empty/overlong/control-char values.
	for _, bad := range []string{
		`{"modelName":"   ","thinkingEffort":"high"}`,
		`{"modelName":"bad\nname","thinkingEffort":"high"}`,
		`{"modelName":"` + strings.Repeat("a", 121) + `","thinkingEffort":"high"}`,
		`{"modelName":"ok","thinkingEffort":"bad\teffort"}`,
		`{"modelName":"ok","thinkingEffort":"` + strings.Repeat("b", 65) + `"}`,
	} {
		if res := call("PUT", "/api/v1/admin/deepseek-model", bad, adminToken); res.Code != 400 {
			t.Fatalf("expected 400 for %s, got %d %s", bad, res.Code, res.Body.String())
		}
	}

	// Valid update trims whitespace and allows clearing thinkingEffort.
	res := call("PUT", "/api/v1/admin/deepseek-model", `{"modelName":" DeepSeek-V4.2 ","thinkingEffort":"   "}`, adminToken)
	if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &cfg) != nil {
		t.Fatalf("admin put failed: %d %s", res.Code, res.Body.String())
	}
	if cfg.ModelName != "DeepSeek-V4.2" || cfg.ThinkingEffort != "" || cfg.UpdatedAt != 1793145600000 {
		t.Fatalf("unexpected updated response: %+v", cfg)
	}

	// Both public and admin GET immediately return the updated config.
	for _, target := range []struct{ path, token string }{
		{"/api/v1/deepseek-model", ""},
		{"/api/v1/admin/deepseek-model", adminToken},
	} {
		var got store.DeepSeekModelConfig
		g := call("GET", target.path, "", target.token)
		if g.Code != 200 || json.Unmarshal(g.Body.Bytes(), &got) != nil || got != cfg {
			t.Fatalf("get %s mismatch: %d %s", target.path, g.Code, g.Body.String())
		}
	}
}
