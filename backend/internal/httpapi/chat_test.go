package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"web2term/backend/internal/auth"
	"web2term/backend/internal/fileservice"
	"web2term/backend/internal/store"
)

type chatAdminFixture struct{ fixtureUsers }

func (a chatAdminFixture) Authenticate(ctx context.Context, authorization string) (store.User, error) {
	user, err := a.fixtureUsers.Authenticate(ctx, authorization)
	if user.ID == 42 {
		user.Role = roleAdmin
	}
	return user, err
}

type restoreFixture struct {
	ChatStore
	calls int
}

func (f *restoreFixture) RestoreChatMessage(_ context.Context, id, adminID, _ int64) (store.ChatMessage, bool, error) {
	if adminID != 42 || id != 3 {
		return store.ChatMessage{}, false, store.ErrNotFound
	}
	f.calls++
	return store.ChatMessage{ID: id, RoomID: "lobby", Content: "restored"}, f.calls == 1, nil
}

func (f *restoreFixture) ListRestoredChatMessages(_ context.Context, room string, throughID, since int64, limit int) ([]store.ChatMessage, bool, error) {
	if room != "lobby" || throughID != 8 || since != 100 || limit != 25 {
		return nil, false, fmt.Errorf("unexpected sync arguments")
	}
	return []store.ChatMessage{{ID: 3, RoomID: room, Content: "restored"}}, false, nil
}

func TestChatRestorePermissionsAndPush(t *testing.T) {
	api, db := fixture(t)
	api.users = chatAdminFixture{}
	f := &restoreFixture{ChatStore: db}
	WithChat(f)(api)
	h := api.Handler()
	// Observe the hub queue directly. No sockets or network requests.
	client := &chatClient{roomID: "lobby", send: make(chan []byte, 4), conn: &websocket.Conn{}}
	if status := api.chat.hub.reserve(client); status != 0 {
		t.Fatal(status)
	}
	defer api.chat.hub.leave(client)
	for _, tc := range []struct {
		id, token string
		status    int
	}{
		{"3", "", 401}, {"3", "Bearer other", 403}, {"03", "Bearer owner", 404},
		{"4", "Bearer owner", 404}, {"3", "Bearer owner", 200}, {"3", "Bearer owner", 200},
	} {
		resp := request(t, h, "POST", "/api/v1/chat/messages/"+tc.id+"/restore", "", tc.token)
		if resp.Code != tc.status || (tc.status == 200 && !strings.Contains(resp.Body.String(), `"content":"restored"`)) {
			t.Fatalf("expected %d, got %d: %s", tc.status, resp.Code, resp.Body)
		}
	}
	if f.calls != 2 || len(client.send) != 1 {
		t.Fatalf("unexpected restores: calls=%d broadcasts=%d", f.calls, len(client.send))
	}
	var event struct {
		Type    string
		Payload store.ChatMessage
	}
	if err := json.Unmarshal(<-client.send, &event); err != nil || event.Type != "message.restored" || event.Payload.ID != 3 || event.Payload.Content != "restored" {
		t.Fatalf("unexpected push: %+v %v", event, err)
	}
	resp := request(t, h, "GET", "/api/v1/chat/rooms/lobby/sync?afterId=8&deletedSince=100&limit=25", "", "Bearer other")
	var sync struct {
		Items    []store.ChatMessage
		Restored []store.ChatMessage
	}
	if resp.Code != 200 || json.Unmarshal(resp.Body.Bytes(), &sync) != nil || len(sync.Items) != 0 ||
		len(sync.Restored) != 1 || sync.Restored[0].ID != 3 || sync.Restored[0].Content != "restored" {
		t.Fatalf("unexpected sync: %d %s", resp.Code, resp.Body)
	}
}

type stubFileUploader struct {
	prefix string
	names  []string
}

func (u *stubFileUploader) Upload(_ context.Context, files []fileservice.File, opts fileservice.UploadOptions) ([]string, error) {
	u.prefix = opts.Prefix
	urls := make([]string, len(files))
	for i, f := range files {
		_, _ = io.ReadAll(f.Body)
		u.names = append(u.names, f.Name)
		urls[i] = fmt.Sprintf("https://frp.kangnasi.xyz:51493/minio/file-service/%s/%d-%s", opts.Prefix, i, f.Name)
	}
	return urls, nil
}

func (u *stubFileUploader) UploadOne(ctx context.Context, file fileservice.File, opts fileservice.UploadOptions) (string, error) {
	urls, err := u.Upload(ctx, []fileservice.File{file}, opts)
	if err != nil {
		return "", err
	}
	return urls[0], nil
}

func TestChatAPILivePushPaginationAndAdminSoftDelete(t *testing.T) {
	_, db := fixture(t)
	mailer := &releaseNotesMail{}
	accounts, err := auth.New(db, mailer, strings.Repeat("chat-secret-", 4))
	if err != nil {
		t.Fatal(err)
	}
	uploader := &stubFileUploader{}
	api := New(db, accounts, slog.New(slog.NewTextHandler(io.Discard, nil)),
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

	login := func(email string) (string, int64) {
		t.Helper()
		resp := doJSON("POST", "/api/user/login/code", `{"email":"`+email+`"}`, "")
		resp.Body.Close()
		if resp.StatusCode != 204 {
			t.Fatalf("login code: %d", resp.StatusCode)
		}
		resp = doJSON("POST", "/api/user/login", `{"email":"`+email+`","code":"`+mailer.code+`"}`, "")
		defer resp.Body.Close()
		var out auth.LoginResponse
		if err := json.NewDecoder(resp.Body).Decode(&out); err != nil || resp.StatusCode != 200 {
			t.Fatalf("login failed: %d %v", resp.StatusCode, err)
		}
		uid, err := accounts.Introspect(context.Background(), "Bearer "+out.AccessToken)
		if err != nil {
			t.Fatal(err)
		}
		return out.AccessToken, uid
	}

	memberToken, _ := login("member@example.invalid")
	adminToken, adminID := login("admin@example.invalid")
	if err := db.SetUserRole(context.Background(), adminID, "ADMIN"); err != nil {
		t.Fatal(err)
	}

	// Connect member WebSocket to lobby.
	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/ws/chat?roomId=lobby"
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{
		HTTPHeader: http.Header{"Authorization": {"Bearer " + memberToken}},
	})
	if err != nil {
		t.Fatalf("websocket dial failed: %v", err)
	}
	defer conn.CloseNow()

	readEvent := func(wantType string) map[string]any {
		t.Helper()
		deadline := time.Now().Add(5 * time.Second)
		for time.Now().Before(deadline) {
			rctx, rcancel := context.WithTimeout(context.Background(), 2*time.Second)
			_, raw, err := conn.Read(rctx)
			rcancel()
			if err != nil {
				t.Fatalf("ws read failed waiting for %s: %v", wantType, err)
			}
			var evt map[string]any
			if err := json.Unmarshal(raw, &evt); err != nil {
				t.Fatalf("bad ws json: %v", err)
			}
			if evt["type"] == wantType {
				return evt
			}
		}
		t.Fatalf("timed out waiting for event %s", wantType)
		return nil
	}

	// Initial presence event should show 1 online user.
	presence := readEvent("presence.update")
	if int(presence["payload"].(map[string]any)["onlineUsers"].(float64)) != 1 {
		t.Fatalf("unexpected presence payload: %+v", presence)
	}

	// Upload one image attachment via chat upload endpoint.
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	part, err := mw.CreateFormFile("files", "screen.png")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = part.Write([]byte("fake-png-data"))
	_ = mw.Close()

	upReq, err := http.NewRequest("POST", srv.URL+"/api/v1/chat/rooms/lobby/attachments", &buf)
	if err != nil {
		t.Fatal(err)
	}
	upReq.Header.Set("Authorization", "Bearer "+memberToken)
	upReq.Header.Set("Content-Type", mw.FormDataContentType())
	upResp, err := srv.Client().Do(upReq)
	if err != nil {
		t.Fatal(err)
	}
	defer upResp.Body.Close()
	if upResp.StatusCode != 200 {
		body, _ := io.ReadAll(upResp.Body)
		t.Fatalf("upload failed: %d %s", upResp.StatusCode, body)
	}
	var upResult struct {
		Attachments []store.ChatAttachment `json:"attachments"`
	}
	if err := json.NewDecoder(upResp.Body).Decode(&upResult); err != nil || len(upResult.Attachments) != 1 {
		t.Fatalf("unexpected upload response: %+v %v", upResult, err)
	}
	if upResult.Attachments[0].Kind != "image" || !strings.HasPrefix(uploader.prefix, "chat/") {
		t.Fatalf("unexpected attachment/prefix: %+v prefix=%q", upResult.Attachments[0], uploader.prefix)
	}

	// Member sends a message with the uploaded attachment.
	attachJSON, _ := json.Marshal(upResult.Attachments)
	sendResp := doJSON("POST", "/api/v1/chat/rooms/lobby/messages",
		`{"content":"看这张截图","attachments":`+string(attachJSON)+`}`, memberToken)
	defer sendResp.Body.Close()
	if sendResp.StatusCode != 201 {
		body, _ := io.ReadAll(sendResp.Body)
		t.Fatalf("send message failed: %d %s", sendResp.StatusCode, body)
	}
	var created store.ChatMessage
	if err := json.NewDecoder(sendResp.Body).Decode(&created); err != nil {
		t.Fatal(err)
	}

	// Member WebSocket should receive message.created immediately.
	createdEvt := readEvent("message.created")
	createdPayload := createdEvt["payload"].(map[string]any)
	if int64(createdPayload["id"].(float64)) != created.ID {
		t.Fatalf("unexpected ws created message id: %+v", createdPayload)
	}

	// Normal member cannot delete messages (403).
	forbidResp := doJSON("DELETE", fmt.Sprintf("/api/v1/chat/messages/%d", created.ID), "", memberToken)
	forbidResp.Body.Close()
	if forbidResp.StatusCode != 403 {
		t.Fatalf("expected 403 for non-admin delete, got %d", forbidResp.StatusCode)
	}

	// Admin logically deletes the message (200) and WS broadcasts message.deleted.
	delResp := doJSON("DELETE", fmt.Sprintf("/api/v1/chat/messages/%d", created.ID), `{"reason":"测试删除"}`, adminToken)
	defer delResp.Body.Close()
	if delResp.StatusCode != 200 {
		body, _ := io.ReadAll(delResp.Body)
		t.Fatalf("expected 200 for admin delete, got %d %s", delResp.StatusCode, body)
	}
	delEvt := readEvent("message.deleted")
	delPayload := delEvt["payload"].(map[string]any)
	if int64(delPayload["messageId"].(float64)) != created.ID {
		t.Fatalf("unexpected ws deleted payload: %+v", delPayload)
	}

	// History endpoint must now return the message as deleted with empty content and attachments.
	listResp := doJSON("GET", "/api/v1/chat/rooms/lobby/messages?limit=20", "", memberToken)
	defer listResp.Body.Close()
	var listBody struct {
		Items []store.ChatMessage `json:"items"`
	}
	if err := json.NewDecoder(listResp.Body).Decode(&listBody); err != nil || len(listBody.Items) != 1 {
		t.Fatalf("unexpected list response: %+v %v", listBody, err)
	}
	if !listBody.Items[0].Deleted || listBody.Items[0].Content != "" || len(listBody.Items[0].Attachments) != 0 {
		t.Fatalf("deleted message leaked content/attachments: %+v", listBody.Items[0])
	}
}

func TestChatMentionsAPIAndMembersEndpoint(t *testing.T) {
	_, db := fixture(t)
	mailer := &releaseNotesMail{}
	accounts, err := auth.New(db, mailer, strings.Repeat("chat-mention-", 4))
	if err != nil {
		t.Fatal(err)
	}
	api := New(db, accounts, slog.New(slog.NewTextHandler(io.Discard, nil)), WithChat(db))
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

	login := func(email string) (string, int64, store.User) {
		t.Helper()
		resp := doJSON("POST", "/api/user/login/code", `{"email":"`+email+`"}`, "")
		resp.Body.Close()
		resp = doJSON("POST", "/api/user/login", `{"email":"`+email+`","code":"`+mailer.code+`"}`, "")
		defer resp.Body.Close()
		var out auth.LoginResponse
		if err := json.NewDecoder(resp.Body).Decode(&out); err != nil || resp.StatusCode != 200 {
			t.Fatalf("login failed: %d %v", resp.StatusCode, err)
		}
		uid, err := accounts.Introspect(context.Background(), "Bearer "+out.AccessToken)
		if err != nil {
			t.Fatal(err)
		}
		return out.AccessToken, uid, out.User
	}

	memberToken, _, memberUser := login("member@example.invalid")
	adminToken, adminID, adminUser := login("admin@example.invalid")
	if err := db.SetUserRole(context.Background(), adminID, "ADMIN"); err != nil {
		t.Fatal(err)
	}

	// Non-admin cannot send @all.
	forbidAll := doJSON("POST", "/api/v1/chat/rooms/lobby/messages", `{"content":"@所有人 test","mentionAll":true}`, memberToken)
	forbidAll.Body.Close()
	if forbidAll.StatusCode != 403 {
		t.Fatalf("expected 403 for non-admin mentionAll, got %d", forbidAll.StatusCode)
	}

	// Admin mentions member and @all.
	sendBody := fmt.Sprintf(`{"content":"@所有人 @%s 大家好","mentionPublicIds":[%q],"mentionAll":true}`, memberUser.Nickname, memberUser.PublicID)
	sendResp := doJSON("POST", "/api/v1/chat/rooms/lobby/messages", sendBody, adminToken)
	defer sendResp.Body.Close()
	if sendResp.StatusCode != 201 {
		b, _ := io.ReadAll(sendResp.Body)
		t.Fatalf("expected 201, got %d %s", sendResp.StatusCode, b)
	}
	var created store.ChatMessage
	if err := json.NewDecoder(sendResp.Body).Decode(&created); err != nil {
		t.Fatal(err)
	}
	if !created.MentionAll || len(created.Mentions) != 1 || created.Mentions[0].PublicID != memberUser.PublicID {
		t.Fatalf("unexpected created mentions: %+v", created)
	}

	// Room overview reports unread mention for member.
	ovResp := doJSON("GET", "/api/v1/chat/rooms/lobby", "", memberToken)
	defer ovResp.Body.Close()
	var ov struct {
		UnreadCount             int     `json:"unreadCount"`
		UnreadMentionCount      int     `json:"unreadMentionCount"`
		UnreadMentionMessageIDs []int64 `json:"unreadMentionMessageIds"`
	}
	if err := json.NewDecoder(ovResp.Body).Decode(&ov); err != nil || ovResp.StatusCode != 200 {
		t.Fatalf("overview failed: %d %v", ovResp.StatusCode, err)
	}
	if ov.UnreadCount != 1 || ov.UnreadMentionCount != 1 || len(ov.UnreadMentionMessageIDs) != 1 || ov.UnreadMentionMessageIDs[0] != created.ID {
		t.Fatalf("unexpected overview mentions: %+v", ov)
	}

	// Members endpoint lists speakers cleanly.
	memResp := doJSON("GET", "/api/v1/chat/rooms/lobby/members?limit=20", "", memberToken)
	defer memResp.Body.Close()
	var memBody struct {
		Items []store.ChatMember `json:"items"`
	}
	if err := json.NewDecoder(memResp.Body).Decode(&memBody); err != nil || memResp.StatusCode != 200 {
		t.Fatalf("members failed: %d %v", memResp.StatusCode, err)
	}
	if len(memBody.Items) != 1 || memBody.Items[0].PublicID != adminUser.PublicID {
		t.Fatalf("unexpected members response: %+v", memBody.Items)
	}

	// Members endpoint enforces per-user rate limit.
	var limited int
	for i := 0; i < chatMembersMaxPerWindow+5; i++ {
		r := doJSON("GET", "/api/v1/chat/rooms/lobby/members?limit=20", "", memberToken)
		status := r.StatusCode
		r.Body.Close()
		if status == http.StatusTooManyRequests {
			limited++
		}
	}
	if limited == 0 {
		t.Fatalf("expected members endpoint to rate-limit bursts")
	}
}
