package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"web2term/backend/internal/auth"
	"web2term/backend/internal/store"
)

// Minimal 1x1 PNG header bytes recognized by http.DetectContentType as image/png.
var testPNGBytes = []byte{
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
	0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
}

func TestProfileUpdateNicknameAndAvatar(t *testing.T) {
	_, db := fixture(t)
	mailer := &releaseNotesMail{}
	accounts, err := auth.New(db, mailer, strings.Repeat("profile-secret-", 3))
	if err != nil {
		t.Fatal(err)
	}
	uploader := &stubFileUploader{}
	api := New(db, accounts, slog.New(slog.NewTextHandler(io.Discard, nil)),
		WithAdmin(db),
		WithProfile(db),
		WithChat(db),
		WithFileUploader(uploader),
	)
	defer api.Shutdown()

	srv := httptest.NewServer(api.Handler())
	defer srv.Close()

	doJSON := func(method, path, body, token string) *http.Response {
		t.Helper()
		req, err := http.NewRequest(method, srv.URL+path, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		resp, err := srv.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return resp
	}

	resp := doJSON("POST", "/api/user/login/code", `{"email":"alice@example.invalid"}`, "")
	resp.Body.Close()
	resp = doJSON("POST", "/api/user/login", `{"email":"alice@example.invalid","code":"`+mailer.code+`"}`, "")
	var loginOut auth.LoginResponse
	if err := json.NewDecoder(resp.Body).Decode(&loginOut); err != nil || resp.StatusCode != 200 {
		t.Fatalf("login failed: %d %v", resp.StatusCode, err)
	}
	resp.Body.Close()
	token := loginOut.AccessToken

	// Invalid nickname rejected.
	badResp := doJSON("PATCH", "/api/user/me", `{"nickname":"   "}`, token)
	badResp.Body.Close()
	if badResp.StatusCode != 400 {
		t.Fatalf("expected 400 for empty nickname, got %d", badResp.StatusCode)
	}

	// Update nickname succeeds.
	patchResp := doJSON("PATCH", "/api/user/me", `{"nickname":"小爱丽丝"}`, token)
	var updated store.User
	if err := json.NewDecoder(patchResp.Body).Decode(&updated); err != nil || patchResp.StatusCode != 200 {
		t.Fatalf("nickname update failed: %d %v", patchResp.StatusCode, err)
	}
	patchResp.Body.Close()
	if updated.Nickname != "小爱丽丝" {
		t.Fatalf("expected nickname 小爱丽丝, got %q", updated.Nickname)
	}

	// Reject non-image avatar upload.
	var badBuf bytes.Buffer
	badMW := multipart.NewWriter(&badBuf)
	p, _ := badMW.CreateFormFile("file", "bad.txt")
	_, _ = p.Write([]byte("plain text not an image"))
	_ = badMW.Close()
	badAvatarReq, _ := http.NewRequest("POST", srv.URL+"/api/user/me/avatar", &badBuf)
	badAvatarReq.Header.Set("Authorization", "Bearer "+token)
	badAvatarReq.Header.Set("Content-Type", badMW.FormDataContentType())
	badAvatarResp, err := srv.Client().Do(badAvatarReq)
	if err != nil {
		t.Fatal(err)
	}
	badAvatarResp.Body.Close()
	if badAvatarResp.StatusCode != 400 {
		t.Fatalf("expected 400 for non-image avatar, got %d", badAvatarResp.StatusCode)
	}

	// Upload valid PNG avatar.
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	part, _ := mw.CreateFormFile("file", "face.png")
	_, _ = part.Write(testPNGBytes)
	_ = mw.Close()
	avatarReq, _ := http.NewRequest("POST", srv.URL+"/api/user/me/avatar", &buf)
	avatarReq.Header.Set("Authorization", "Bearer "+token)
	avatarReq.Header.Set("Content-Type", mw.FormDataContentType())
	avatarResp, err := srv.Client().Do(avatarReq)
	if err != nil {
		t.Fatal(err)
	}
	var withAvatar store.User
	if err := json.NewDecoder(avatarResp.Body).Decode(&withAvatar); err != nil || avatarResp.StatusCode != 200 {
		t.Fatalf("avatar upload failed: %d %v", avatarResp.StatusCode, err)
	}
	avatarResp.Body.Close()
	if withAvatar.AvatarURL == nil || !strings.Contains(*withAvatar.AvatarURL, "/avatars/") {
		t.Fatalf("expected avatars URL, got %+v", withAvatar.AvatarURL)
	}

	// Clear avatar via PATCH /api/user/me.
	clearResp := doJSON("PATCH", "/api/user/me", `{"clearAvatar":true}`, token)
	var cleared store.User
	if err := json.NewDecoder(clearResp.Body).Decode(&cleared); err != nil || clearResp.StatusCode != 200 {
		t.Fatalf("clear avatar failed: %d %v", clearResp.StatusCode, err)
	}
	clearResp.Body.Close()
	if cleared.AvatarURL != nil {
		t.Fatalf("expected nil avatarUrl after clear, got %q", *cleared.AvatarURL)
	}

	// Confirm GET /api/user/me reflects saved nickname.
	meReq, _ := http.NewRequestWithContext(context.Background(), "GET", srv.URL+"/api/user/me", nil)
	meReq.Header.Set("Authorization", "Bearer "+token)
	meResp, err := srv.Client().Do(meReq)
	if err != nil {
		t.Fatal(err)
	}
	defer meResp.Body.Close()
	var me store.User
	if err := json.NewDecoder(meResp.Body).Decode(&me); err != nil || me.Nickname != "小爱丽丝" {
		t.Fatalf("unexpected /api/user/me: %+v %v", me, err)
	}
}
