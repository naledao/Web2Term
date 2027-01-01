package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"web2term/backend/internal/config"
	"web2term/backend/internal/fileservice"
	"web2term/backend/internal/store"
)

type uploadTransport func(*http.Request) (*http.Response, error)

func (f uploadTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

type uploadProfile struct{}

func (uploadProfile) UpdateUserProfile(_ context.Context, id int64, _, avatar *string, _ bool) (store.User, error) {
	return store.User{ID: id, AvatarURL: avatar}, nil
}

func TestUploadResponses(t *testing.T) {
	api, db := fixture(t)
	WithChat(db)(api)
	WithProfile(uploadProfile{})(api)
	const chat = "/api/v1/chat/rooms/lobby/attachments"
	const avatar = "/api/user/me/avatar"
	for _, tc := range []struct {
		name, path, field string
		stream            bool
		upstreamStatus    int
	}{
		{"chat", chat, "files", true, 200},
		{"avatar", avatar, "file", true, 200},
		{"legacy chat", chat, "files", false, 200},
		{"legacy avatar", avatar, "file", false, 200},
		{"late error", chat, "files", true, 413},
		{"legacy error", chat, "files", false, 413},
		{"avatar error", avatar, "file", true, 502},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := httptest.NewRecorder()
			transport := uploadTransport(func(r *http.Request) (*http.Response, error) {
				defer r.Body.Close()
				if _, err := io.Copy(io.Discard, r.Body); err != nil {
					return nil, err
				}
				// Reading EOF synchronizes with the pipe writer. The service hasn't
				// replied yet, so only progress may have been sent to the desktop.
				if w.Flushed != tc.stream || (tc.stream && !strings.Contains(w.Body.String(), `"type":"progress"`)) {
					t.Errorf("unexpected response before upstream result: %s", w.Body)
				}
				return &http.Response{StatusCode: tc.upstreamStatus, Body: io.NopCloser(strings.NewReader(
					`{"urls":["https://example.invalid/image.png"]}`))}, nil
			})
			client, err := fileservice.New(config.FileService{
				UploadURL: "https://example.invalid/upload", AuthToken: "test",
			}, fileservice.WithHTTPClient(&http.Client{Transport: transport}))
			if err != nil {
				t.Fatal(err)
			}
			WithFileUploader(client)(api)
			var buf bytes.Buffer
			mw := multipart.NewWriter(&buf)
			part, err := mw.CreateFormFile(tc.field, "test.png")
			if err != nil {
				t.Fatal(err)
			}
			_, _ = part.Write(testPNGBytes)
			_ = mw.Close()
			path := tc.path
			if tc.stream {
				path += "?stream=1"
			}
			req := httptest.NewRequest(http.MethodPost, path, &buf)
			req.Header.Set("Authorization", "Bearer owner")
			req.Header.Set("Content-Type", mw.FormDataContentType())
			api.Handler().ServeHTTP(w, req)

			lines := strings.Split(strings.TrimSpace(w.Body.String()), "\n")
			if tc.stream {
				if w.Code != 200 || w.Header().Get("X-Accel-Buffering") != "no" ||
					!strings.HasPrefix(w.Header().Get("Content-Type"), "application/x-ndjson") || len(lines) < 3 {
					t.Fatalf("expected streamed response: %d %v %s", w.Code, w.Header(), w.Body)
				}
				var p struct {
					Type          string
					Loaded, Total int
				}
				if err := json.Unmarshal([]byte(lines[len(lines)-2]), &p); err != nil ||
					p.Type != "progress" || p.Loaded != len(testPNGBytes) || p.Total != p.Loaded {
					t.Fatalf("expected file byte count before result: %s", w.Body)
				}
			} else if w.Code != tc.upstreamStatus || len(lines) != 1 {
				t.Fatalf("unexpected legacy response: %d %s", w.Code, w.Body)
			}
			var last map[string]any
			if err := json.Unmarshal([]byte(lines[len(lines)-1]), &last); err != nil {
				t.Fatal(err)
			}
			if tc.upstreamStatus != 200 {
				if last["message"] == nil || tc.stream && (last["type"] != "error" || last["status"] != float64(tc.upstreamStatus)) {
					t.Fatalf("missing upload error: %v", last)
				}
				return
			}
			if tc.stream && last["type"] != "done" || !tc.stream && last["type"] != nil {
				t.Fatalf("unexpected result type: %v", last)
			}
			if tc.path == avatar && tc.stream {
				last = last["user"].(map[string]any)
			}
			if tc.path == avatar && last["avatarUrl"] == nil || tc.path == chat && last["attachments"] == nil {
				t.Fatalf("missing upload result: %v", last)
			}
		})
	}
}
