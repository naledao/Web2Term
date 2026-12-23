package httpapi

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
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

	// HTML admin console pages.
	for _, pagePath := range []string{"/admin", "/admin/", "/admin/online-machines"} {
		page := call(http.MethodGet, pagePath, "", "")
		if page.Code != http.StatusOK ||
			!strings.Contains(page.Header().Get("Content-Type"), "text/html") ||
			page.Header().Get("Cache-Control") != "no-store" ||
			page.Header().Get("Content-Security-Policy") == "" ||
			!strings.Contains(page.Body.String(), "/api/user/login/code") ||
			!strings.Contains(page.Body.String(), "/api/v1/admin/online-machines") ||
			!strings.Contains(page.Body.String(), "device-count-form") ||
			!strings.Contains(page.Body.String(), "compare-window") {
			t.Fatalf("html page %s invalid: status=%d headers=%v", pagePath, page.Code, page.Header())
		}
	}

	// Auth checks on API endpoints.
	const uniqueDevicesPath = "/api/v1/admin/online-machines/unique-devices"
	for _, req := range []struct{ method, path string }{
		{http.MethodGet, "/api/v1/admin/online-machines"},
		{http.MethodGet, uniqueDevicesPath + "?to=0"},
		{http.MethodGet, "/api/v1/admin/online-machines/1"},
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

	openDesktop := func(id, os string) *websocket.Conn {
		ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
		defer cancel()
		headers := http.Header{"X-Device-Id": {id}}
		if os != "" {
			headers.Set("X-Device-Os", os)
		}
		conn, _, err := websocket.Dial(ctx, wsURL+"/ws/client-presence", &websocket.DialOptions{
			HTTPHeader: headers,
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
	_ = openDesktop(testDesktop, "windows")
	_ = openDesktop(strings.ToUpper(testDesktop), "") // duplicate ID must count once and keep known OS
	_ = openDesktop(testDevice, "macos")

	deadline := time.Now().Add(3 * time.Second)
	for api.hub.desktopOnlineCount() != 2 {
		if time.Now().After(deadline) {
			t.Fatalf("expected 2 desktop presence devices, got %d", api.hub.desktopOnlineCount())
		}
		time.Sleep(10 * time.Millisecond)
	}
	wantIDs := []string{testDesktop, testDevice}
	slices.Sort(wantIDs)

	// Scheduled boundary sampling writes desktop count = 2 and both sorted device IDs.
	boundary := time.Date(2026, 12, 17, 2, 0, 0, 0, time.UTC)
	autoSnap, err := api.onlineMachines.sampleBoundary(t.Context(), api.hub, boundary, fixedNow)
	if err != nil {
		t.Fatal(err)
	}
	if autoSnap.OnlineCount != 2 || autoSnap.Source != store.OnlineMachineSnapshotAuto ||
		autoSnap.SampledAt != boundary.UnixMilli() || !slices.Equal(autoSnap.DeviceIDs, wantIDs) ||
		autoSnap.DeviceOS[testDesktop] != store.OnlineMachineOSWindows || autoSnap.DeviceOS[testDevice] != store.OnlineMachineOSMacOS ||
		autoSnap.OSCounts != (store.OnlineMachineOSCounts{Windows: 1, MacOS: 1, Unknown: 0}) {
		t.Fatalf("unexpected auto snapshot: %+v", autoSnap)
	}

	// Manual snapshot via HTTP POST.
	snapRes := call(http.MethodPost, "/api/v1/admin/online-machines/snapshot", "", adminToken)
	if snapRes.Code != http.StatusCreated {
		t.Fatalf("manual snapshot failed: %d %s", snapRes.Code, snapRes.Body.String())
	}
	var manualSnap store.OnlineMachineSnapshot
	if err := json.Unmarshal(snapRes.Body.Bytes(), &manualSnap); err != nil ||
		manualSnap.OnlineCount != 2 || manualSnap.Source != store.OnlineMachineSnapshotManual ||
		!slices.Equal(manualSnap.DeviceIDs, wantIDs) ||
		manualSnap.OSCounts != (store.OnlineMachineOSCounts{Windows: 1, MacOS: 1, Unknown: 0}) {
		t.Fatalf("unexpected manual response: %s (%v)", snapRes.Body.String(), err)
	}

	// Detail endpoint returns full snapshot with deviceIds.
	detailRes := call(http.MethodGet, "/api/v1/admin/online-machines/"+strconv.FormatInt(manualSnap.ID, 10), "", adminToken)
	var detailGot store.OnlineMachineSnapshot
	if detailRes.Code != http.StatusOK || json.Unmarshal(detailRes.Body.Bytes(), &detailGot) != nil ||
		detailGot.ID != manualSnap.ID || !slices.Equal(detailGot.DeviceIDs, wantIDs) ||
		detailGot.DeviceOS[testDesktop] != store.OnlineMachineOSWindows {
		t.Fatalf("detail failed: %d %s", detailRes.Code, detailRes.Body.String())
	}

	// List & summary check (with deviceIds + currentDeviceIds + OS breakdown).
	listRes := call(http.MethodGet, "/api/v1/admin/online-machines", "", adminToken)
	if listRes.Code != http.StatusOK {
		t.Fatalf("list failed: %d %s", listRes.Code, listRes.Body.String())
	}
	var payload struct {
		CurrentOnline    int                                `json:"currentOnline"`
		CurrentDeviceIDs []string                           `json:"currentDeviceIds"`
		CurrentDeviceOS  map[string]string                  `json:"currentDeviceOs"`
		CurrentOSCounts  store.OnlineMachineOSCounts        `json:"currentOsCounts"`
		IntervalMinutes  int                                `json:"intervalMinutes"`
		NextSampleAt     int64                              `json:"nextSampleAt"`
		ServerNow        int64                              `json:"serverNow"`
		Summary          store.OnlineMachineSnapshotSummary `json:"summary"`
		Items            []store.OnlineMachineSnapshot      `json:"items"`
		Total            int                                `json:"total"`
	}
	if err := json.Unmarshal(listRes.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	wantNext := time.Date(2026, 12, 17, 2, 30, 0, 0, time.UTC).UnixMilli()
	if payload.CurrentOnline != 2 || !slices.Equal(payload.CurrentDeviceIDs, wantIDs) ||
		payload.CurrentDeviceOS[testDesktop] != store.OnlineMachineOSWindows ||
		payload.CurrentDeviceOS[testDevice] != store.OnlineMachineOSMacOS ||
		payload.CurrentOSCounts != (store.OnlineMachineOSCounts{Windows: 1, MacOS: 1, Unknown: 0}) ||
		payload.IntervalMinutes != 30 || payload.NextSampleAt != wantNext ||
		payload.Total != 2 || len(payload.Items) != 2 || payload.Summary.Peak != 2 ||
		!slices.Equal(payload.Items[0].DeviceIDs, wantIDs) {
		t.Fatalf("unexpected list payload: %+v", payload)
	}

	// Compact list (includeDeviceIds=0) omits deviceIds/deviceOs on items while keeping osCounts.
	compactRes := call(http.MethodGet, "/api/v1/admin/online-machines?includeDeviceIds=0", "", adminToken)
	var compactPayload struct {
		Items []map[string]any `json:"items"`
	}
	if compactRes.Code != http.StatusOK || json.Unmarshal(compactRes.Body.Bytes(), &compactPayload) != nil ||
		len(compactPayload.Items) != 2 {
		t.Fatalf("compact list decode failed: %d %s", compactRes.Code, compactRes.Body.String())
	}
	if _, hasIDs := compactPayload.Items[0]["deviceIds"]; hasIDs {
		t.Fatalf("compact list did not omit item deviceIds: %s", compactRes.Body.String())
	}
	if _, hasOS := compactPayload.Items[0]["deviceOs"]; hasOS {
		t.Fatalf("compact list did not omit item deviceOs: %s", compactRes.Body.String())
	}
	if _, hasCounts := compactPayload.Items[0]["osCounts"]; !hasCounts {
		t.Fatalf("compact list omitted item osCounts: %s", compactRes.Body.String())
	}

	// Search by device ID substring.
	qRes := call(http.MethodGet, "/api/v1/admin/online-machines?q="+strings.ToUpper(testDesktop[:8]), "", adminToken)
	if qRes.Code != http.StatusOK || !strings.Contains(qRes.Body.String(), `"total":2`) {
		t.Fatalf("device query failed: %d %s", qRes.Code, qRes.Body.String())
	}
	emptyQRes := call(http.MethodGet, "/api/v1/admin/online-machines?q=ffffffff-ffff", "", adminToken)
	if emptyQRes.Code != http.StatusOK || !strings.Contains(emptyQRes.Body.String(), `"total":0`) {
		t.Fatalf("unmatched device query failed: %d %s", emptyQRes.Code, emptyQRes.Body.String())
	}

	legacyAt := autoSnap.SampledAt - 1
	if _, err := db.RecordOnlineMachineSnapshot(t.Context(), legacyAt, 5, nil, nil, store.OnlineMachineSnapshotAuto, legacyAt); err != nil {
		t.Fatal(err)
	}
	laterAt := manualSnap.SampledAt + 1
	const laterDevice = "cccccccc-3333-4333-8333-333333333333"
	if _, err := db.RecordManualOnlineMachineSnapshot(t.Context(), adminID, laterAt, 2, []string{testDesktop, laterDevice}, nil); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		from *int64
		to   int64
		want int
		os   store.OnlineMachineOSCounts
	}{
		{nil, 0, 0, store.OnlineMachineOSCounts{}},
		{nil, legacyAt, 0, store.OnlineMachineOSCounts{}},
		{nil, autoSnap.SampledAt, 2, store.OnlineMachineOSCounts{Windows: 1, MacOS: 1, Unknown: 0}},
		{nil, manualSnap.SampledAt, 2, store.OnlineMachineOSCounts{Windows: 1, MacOS: 1, Unknown: 0}},
		{nil, laterAt, 3, store.OnlineMachineOSCounts{Windows: 1, MacOS: 1, Unknown: 1}},
		{&laterAt, laterAt, 2, store.OnlineMachineOSCounts{Windows: 0, MacOS: 0, Unknown: 2}},
		{&manualSnap.SampledAt, laterAt, 3, store.OnlineMachineOSCounts{Windows: 1, MacOS: 1, Unknown: 1}},
		{&autoSnap.SampledAt, autoSnap.SampledAt, 2, store.OnlineMachineOSCounts{Windows: 1, MacOS: 1, Unknown: 0}},
	} {
		url := uniqueDevicesPath + "?to=" + strconv.FormatInt(tc.to, 10)
		if tc.from != nil {
			url += "&from=" + strconv.FormatInt(*tc.from, 10)
		}
		res := call(http.MethodGet, url, "", adminToken)
		var got struct {
			From              *int64                      `json:"from"`
			To                int64                       `json:"to"`
			UniqueDeviceCount int                         `json:"uniqueDeviceCount"`
			OSCounts          store.OnlineMachineOSCounts `json:"osCounts"`
		}
		if res.Code != http.StatusOK || json.Unmarshal(res.Body.Bytes(), &got) != nil {
			t.Fatalf("unique devices %s: decode failed HTTP %d %s", url, res.Code, res.Body.String())
		}
		fromMatches := (tc.from == nil && got.From == nil) || (tc.from != nil && got.From != nil && *tc.from == *got.From)
		if !fromMatches || got.To != tc.to || got.UniqueDeviceCount != tc.want || got.OSCounts != tc.os {
			t.Fatalf("unique devices %s: want %d %+v, got HTTP %d %s", url, tc.want, tc.os, res.Code, res.Body.String())
		}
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
		{http.MethodGet, "/api/v1/admin/online-machines?q=not-hex!", http.StatusBadRequest},
		{http.MethodGet, "/api/v1/admin/online-machines?includeDeviceIds=maybe", http.StatusBadRequest},
		{http.MethodGet, uniqueDevicesPath, http.StatusBadRequest},
		{http.MethodGet, uniqueDevicesPath + "?from=abc&to=100", http.StatusBadRequest},
		{http.MethodGet, uniqueDevicesPath + "?from=-1&to=100", http.StatusBadRequest},
		{http.MethodGet, uniqueDevicesPath + "?from=200&to=100", http.StatusBadRequest},
		{http.MethodGet, uniqueDevicesPath + "?to=-1", http.StatusBadRequest},
		{http.MethodGet, "/api/v1/admin/online-machines/abc", http.StatusNotFound},
		{http.MethodGet, "/api/v1/admin/online-machines/999999", http.StatusNotFound},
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
		items, total, _, err := db.ListOnlineMachineSnapshots(t.Context(), store.OnlineMachineSnapshotFilter{}, 10, 0, true)
		if err != nil {
			t.Fatal(err)
		}
		if total == 1 {
			if items[0].SampledAt != boundary.UnixMilli() || items[0].OnlineCount != 1 ||
				items[0].Source != store.OnlineMachineSnapshotAuto || !slices.Equal(items[0].DeviceIDs, []string{testDesktop}) {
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
