package httpapi

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"

	"web2term/backend/internal/auth"
	"web2term/backend/internal/store"
)

func TestNextHalfHourSlot(t *testing.T) {
	cases := []struct {
		in   time.Time
		want time.Time
	}{
		{
			in:   time.Date(2026, 12, 17, 10, 0, 0, 0, time.FixedZone("UTC+8", 8*3600)),
			want: time.Date(2026, 12, 17, 2, 30, 0, 0, time.UTC),
		},
		{
			in:   time.Date(2026, 12, 17, 10, 12, 34, 500, time.FixedZone("UTC+8", 8*3600)),
			want: time.Date(2026, 12, 17, 2, 30, 0, 0, time.UTC),
		},
		{
			in:   time.Date(2026, 12, 17, 10, 29, 59, 999_000_000, time.FixedZone("UTC+8", 8*3600)),
			want: time.Date(2026, 12, 17, 2, 30, 0, 0, time.UTC),
		},
		{
			in:   time.Date(2026, 12, 17, 10, 30, 0, 1, time.FixedZone("UTC+8", 8*3600)),
			want: time.Date(2026, 12, 17, 3, 0, 0, 0, time.UTC),
		},
	}
	for _, tc := range cases {
		got := nextHalfHourSlot(tc.in)
		if !got.Equal(tc.want) {
			t.Fatalf("nextHalfHourSlot(%s) = %s, want %s", tc.in, got, tc.want)
		}
	}
}

func TestOnlineMachineStatsAuthPageAndCRUD(t *testing.T) {
	_, db := fixture(t)
	mailer := &releaseNotesMail{}
	accounts, err := auth.New(db, mailer, strings.Repeat("fixture-secret-", 3))
	if err != nil {
		t.Fatal(err)
	}
	fixedNow := time.Date(2026, 12, 17, 2, 15, 0, 0, time.UTC) // 10:15:00+08:00
	api := New(db, accounts, slog.New(slog.NewTextHandler(io.Discard, nil)),
		WithAdmin(db),
		WithOnlineMachineStats(db),
		withOnlineMachineStatsClock(func() time.Time { return fixedNow }),
	)
	t.Cleanup(api.Shutdown)

	h := api.Handler()
	call := func(method, path, body, token string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		if body != "" {
			r.Header.Set("Content-Type", "application/json")
		}
		r.RemoteAddr = "192.0.2.50:1234"
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	login := func(email string) (string, int64) {
		if w := call(http.MethodPost, "/api/user/login/code", `{"email":"`+email+`"}`, ""); w.Code != 204 {
			t.Fatalf("login code: %d %s", w.Code, w.Body.String())
		}
		w := call(http.MethodPost, "/api/user/login", `{"email":"`+email+`","code":"`+mailer.code+`"}`, "")
		var response auth.LoginResponse
		if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil || w.Code != 200 {
			t.Fatalf("login: %d %s", w.Code, w.Body.String())
		}
		id, err := accounts.Introspect(t.Context(), "Bearer "+response.AccessToken)
		if err != nil {
			t.Fatal(err)
		}
		return response.AccessToken, id
	}

	userToken, _ := login("user@example.invalid")
	adminToken, adminID := login("admin@example.invalid")
	if err := db.SetUserRole(t.Context(), adminID, store.RoleAdmin); err != nil {
		t.Fatal(err)
	}

	// HTML page and redirects.
	for _, redirectPath := range []string{"/admin", "/admin/"} {
		w := call(http.MethodGet, redirectPath, "", "")
		if w.Code != http.StatusFound || w.Header().Get("Location") != "/admin/online-machines" {
			t.Fatalf("redirect %s: got %d Location=%q", redirectPath, w.Code, w.Header().Get("Location"))
		}
	}
	page := call(http.MethodGet, "/admin/online-machines", "", "")
	if page.Code != http.StatusOK ||
		!strings.Contains(page.Header().Get("Content-Type"), "text/html") ||
		page.Header().Get("Cache-Control") != "no-store" ||
		page.Header().Get("Content-Security-Policy") == "" ||
		!strings.Contains(page.Body.String(), "/api/user/login/code") ||
		!strings.Contains(page.Body.String(), "/api/v1/admin/online-machines") {
		t.Fatalf("html page invalid: status=%d headers=%v", page.Code, page.Header())
	}

	// Auth checks on API endpoints.
	for _, req := range []struct{ method, path string }{
		{http.MethodGet, "/api/v1/admin/online-machines"},
		{http.MethodPost, "/api/v1/admin/online-machines/snapshot"},
		{http.MethodDelete, "/api/v1/admin/online-machines/1"},
	} {
		if w := call(req.method, req.path, "", ""); w.Code != http.StatusUnauthorized {
			t.Fatalf("anonymous %s %s: want 401 got %d", req.method, req.path, w.Code)
		}
		if w := call(req.method, req.path, "", userToken); w.Code != http.StatusForbidden {
			t.Fatalf("non-admin %s %s: want 403 got %d", req.method, req.path, w.Code)
		}
	}

	// Live desktop presence connections vs agent connection (agent must not count).
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http")

	agentConn := dial(t, wsURL, "agent", testDevice, "Bearer "+adminToken)
	heartbeat(t, agentConn)

	openDesktop := func(id string) *websocket.Conn {
		ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
		defer cancel()
		conn, _, err := websocket.Dial(ctx, wsURL+"/ws/client-presence", &websocket.DialOptions{
			HTTPHeader: http.Header{"X-Device-Id": {id}},
		})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { conn.CloseNow() })
		conn.CloseRead(t.Context())
		if err := conn.Ping(ctx); err != nil {
			t.Fatal(err)
		}
		return conn
	}
	_ = openDesktop(testDesktop)
	_ = openDesktop(strings.ToUpper(testDesktop)) // duplicate ID must count once
	_ = openDesktop(testDevice)

	deadline := time.Now().Add(3 * time.Second)
	for api.hub.desktopOnlineCount() != 2 {
		if time.Now().After(deadline) {
			t.Fatalf("expected 2 desktop presence devices, got %d", api.hub.desktopOnlineCount())
		}
		time.Sleep(10 * time.Millisecond)
	}

	// Scheduled boundary sampling writes desktop count = 2.
	boundary := time.Date(2026, 12, 17, 2, 0, 0, 0, time.UTC)
	autoSnap, err := api.onlineMachines.sampleBoundary(t.Context(), api.hub, boundary, fixedNow)
	if err != nil {
		t.Fatal(err)
	}
	if autoSnap.OnlineCount != 2 || autoSnap.Source != store.OnlineMachineSnapshotAuto || autoSnap.SampledAt != boundary.UnixMilli() {
		t.Fatalf("unexpected auto snapshot: %+v", autoSnap)
	}

	// Manual snapshot via HTTP POST.
	snapRes := call(http.MethodPost, "/api/v1/admin/online-machines/snapshot", "", adminToken)
	if snapRes.Code != http.StatusCreated {
		t.Fatalf("manual snapshot failed: %d %s", snapRes.Code, snapRes.Body.String())
	}
	var manualSnap store.OnlineMachineSnapshot
	if err := json.Unmarshal(snapRes.Body.Bytes(), &manualSnap); err != nil ||
		manualSnap.OnlineCount != 2 || manualSnap.Source != store.OnlineMachineSnapshotManual {
		t.Fatalf("unexpected manual response: %s (%v)", snapRes.Body.String(), err)
	}

	// List & summary check.
	listRes := call(http.MethodGet, "/api/v1/admin/online-machines", "", adminToken)
	if listRes.Code != http.StatusOK {
		t.Fatalf("list failed: %d %s", listRes.Code, listRes.Body.String())
	}
	var payload struct {
		CurrentOnline   int                              `json:"currentOnline"`
		IntervalMinutes int                              `json:"intervalMinutes"`
		NextSampleAt    int64                            `json:"nextSampleAt"`
		ServerNow       int64                            `json:"serverNow"`
		Summary         store.OnlineMachineSnapshotSummary `json:"summary"`
		Items           []store.OnlineMachineSnapshot    `json:"items"`
		Total           int                              `json:"total"`
	}
	if err := json.Unmarshal(listRes.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	wantNext := time.Date(2026, 12, 17, 2, 30, 0, 0, time.UTC).UnixMilli()
	if payload.CurrentOnline != 2 || payload.IntervalMinutes != 30 || payload.NextSampleAt != wantNext ||
		payload.Total != 2 || len(payload.Items) != 2 || payload.Summary.Peak != 2 {
		t.Fatalf("unexpected list payload: %+v", payload)
	}

	// Validation errors.
	for _, bad := range []struct {
		method, path string
		want         int
	}{
		{http.MethodGet, "/api/v1/admin/online-machines?limit=0", http.StatusBadRequest},
		{http.MethodGet, "/api/v1/admin/online-machines?from=abc", http.StatusBadRequest},
		{http.MethodGet, "/api/v1/admin/online-machines?from=200&to=100", http.StatusBadRequest},
		{http.MethodGet, "/api/v1/admin/online-machines?source=weird", http.StatusBadRequest},
		{http.MethodDelete, "/api/v1/admin/online-machines/abc", http.StatusNotFound},
		{http.MethodDelete, "/api/v1/admin/online-machines/007", http.StatusNotFound},
		{http.MethodDelete, "/api/v1/admin/online-machines/999999", http.StatusNotFound},
	} {
		if w := call(bad.method, bad.path, "", adminToken); w.Code != bad.want {
			t.Fatalf("%s %s: want %d got %d (%s)", bad.method, bad.path, bad.want, w.Code, w.Body.String())
		}
	}

	// Delete manual snapshot.
	delPath := "/api/v1/admin/online-machines/" + strconv.FormatInt(manualSnap.ID, 10)
	if w := call(http.MethodDelete, delPath, "", adminToken); w.Code != http.StatusNoContent {
		t.Fatalf("delete: want 204 got %d (%s)", w.Code, w.Body.String())
	}
	if w := call(http.MethodDelete, delPath, "", adminToken); w.Code != http.StatusNotFound {
		t.Fatalf("repeat delete: want 404 got %d", w.Code)
	}
}

func TestOnlineMachineSchedulerFiresOnBoundaryAndStopsCleanly(t *testing.T) {
	_, db := fixture(t)
	accounts, err := auth.New(db, &releaseNotesMail{}, strings.Repeat("fixture-secret-", 3))
	if err != nil {
		t.Fatal(err)
	}

	// Start 15ms before the 10:30:00Z boundary; once timer fires, return >= boundary.
	boundary := time.Date(2026, 12, 17, 10, 30, 0, 0, time.UTC)
	var step atomic.Int32
	fakeNow := func() time.Time {
		if step.Add(1) <= 2 {
			return boundary.Add(-15 * time.Millisecond)
		}
		return boundary.Add(5 * time.Millisecond)
	}

	api := New(db, accounts, slog.New(slog.NewTextHandler(io.Discard, nil)),
		WithOnlineMachineStats(db),
		withOnlineMachineStatsClock(fakeNow),
	)
	api.hub.markDesktopPresenceOnline(&desktopPresencePeer{id: testDesktop})
	t.Cleanup(api.Shutdown)

	deadline := time.Now().Add(3 * time.Second)
	for {
		items, total, _, err := db.ListOnlineMachineSnapshots(t.Context(), store.OnlineMachineSnapshotFilter{}, 10, 0)
		if err != nil {
			t.Fatal(err)
		}
		if total == 1 {
			if items[0].SampledAt != boundary.UnixMilli() || items[0].OnlineCount != 1 || items[0].Source != store.OnlineMachineSnapshotAuto {
				t.Fatalf("unexpected scheduled item: %+v", items[0])
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("scheduler did not record snapshot in time")
		}
		time.Sleep(10 * time.Millisecond)
	}
}
