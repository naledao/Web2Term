package httpapi

import (
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"web2term/backend/internal/auth"
	"web2term/backend/internal/store"
)

func TestTerminalNotesUploadReplayAndAccountIsolation(t *testing.T) {
	_, db := fixture(t)
	mailer := &releaseNotesMail{}
	accounts, err := auth.New(db, mailer, strings.Repeat("fixture-secret-", 3))
	if err != nil {
		t.Fatal(err)
	}
	login := func(email string) string {
		t.Helper()
		if err := accounts.SendCode(t.Context(), email); err != nil {
			t.Fatal(err)
		}
		response, err := accounts.Login(t.Context(), email, mailer.code)
		if err != nil {
			t.Fatal(err)
		}
		return response.AccessToken
	}
	owner := login("notes-owner@example.invalid")
	other := login("notes-other@example.invalid")
	api := New(db, accounts, slog.New(slog.NewTextHandler(io.Discard, nil)), WithTerminalNotes(db))
	defer api.Shutdown()
	handler := api.Handler()
	const path = "/api/v1/terminal-notes"
	call := func(method, suffix, token string, payload any, wantStatus int) *httptest.ResponseRecorder {
		t.Helper()
		data, err := json.Marshal(payload)
		if err != nil {
			t.Fatal(err)
		}
		request := httptest.NewRequest(method, path+suffix, strings.NewReader(string(data)))
		if token != "" {
			request.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, request)
		if w.Code != wantStatus {
			t.Fatalf("%s %s returned %d, want %d: %s", method, suffix, w.Code, wantStatus, w.Body)
		}
		return w
	}

	const id = "58f58d34-04a3-4f9b-b8ed-4a3a3eeef840"
	const markdown = "  # 项目约定\r\n\r\n    go build ./...\r\n"
	payload := map[string]string{"id": id, "title": " 项目说明 ", "contentMd": markdown}
	call(http.MethodPost, "", "", payload, http.StatusUnauthorized)
	call(http.MethodGet, "", "", nil, http.StatusUnauthorized)
	call(http.MethodGet, "/"+id, "", nil, http.StatusUnauthorized)
	created := call(http.MethodPost, "", owner, payload, http.StatusCreated)
	replayed := call(http.MethodPost, "", owner, payload, http.StatusOK)
	if created.Body.String() != replayed.Body.String() {
		t.Fatalf("retry changed the original record: %s", replayed.Body)
	}
	payload["contentMd"] = "另外一份正文"
	call(http.MethodPost, "", owner, payload, http.StatusConflict)
	call(http.MethodGet, "/"+id, other, nil, http.StatusNotFound)
	call(http.MethodPost, "", other, payload, http.StatusCreated)
	var detail store.TerminalNote
	w := call(http.MethodGet, "/"+id, owner, nil, http.StatusOK)
	if err := json.Unmarshal(w.Body.Bytes(), &detail); err != nil || detail.ContentMD != markdown || detail.Title != "项目说明" {
		t.Fatalf("upload did not preserve the owner's Markdown: %s, %v", w.Body, err)
	}

	const secondID = "6290ef7e-f0ca-4844-9084-595920bc8ede"
	payload["id"] = secondID
	payload["contentMd"] = strings.Repeat("中", terminalNoteMaxBytes/3+1)
	call(http.MethodPost, "", owner, payload, http.StatusRequestEntityTooLarge)
	payload["contentMd"] = "   \n\t"
	call(http.MethodPost, "", owner, payload, http.StatusBadRequest)
	payload["contentMd"] = "第二份说明"
	call(http.MethodPost, "", owner, payload, http.StatusCreated)

	type page struct {
		Items   []store.TerminalNoteSummary `json:"items"`
		HasMore bool                        `json:"hasMore"`
	}
	readPage := func(w *httptest.ResponseRecorder) page {
		t.Helper()
		var result page
		if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil || strings.Contains(w.Body.String(), "contentMd") {
			t.Fatalf("invalid summary page: %s, %v", w.Body, err)
		}
		return result
	}
	first := readPage(call(http.MethodGet, "?limit=1", owner, nil, http.StatusOK))
	if len(first.Items) != 1 || !first.HasMore || first.Items[0].ID != secondID {
		t.Fatalf("unexpected first page: %+v", first)
	}
	cursor := fmt.Sprintf("?limit=1&beforeId=%s&beforeAt=%d", first.Items[0].ID, first.Items[0].CreatedAt)
	second := readPage(call(http.MethodGet, cursor, owner, nil, http.StatusOK))
	if len(second.Items) != 1 || second.HasMore || second.Items[0].ID != id {
		t.Fatalf("unexpected second page: %+v", second)
	}
	otherPage := readPage(call(http.MethodGet, "", other, nil, http.StatusOK))
	if len(otherPage.Items) != 1 || otherPage.Items[0].ID != id {
		t.Fatalf("unexpected other account page: %+v", otherPage)
	}

	update := map[string]any{"revision": 2, "contentMd": "最新保存的正文"}
	call(http.MethodPut, "/"+secondID, "", update, http.StatusUnauthorized)
	call(http.MethodPut, "/"+secondID, other, update, http.StatusNotFound)
	call(http.MethodPut, "/"+id, owner, update, http.StatusConflict)
	call(http.MethodPut, "/"+id, owner, map[string]any{"revision": 1, "contentMd": "首次同步"}, http.StatusNoContent)
	call(http.MethodPut, "/"+id, owner, update, http.StatusNoContent)
	call(http.MethodPut, "/"+id, owner, update, http.StatusNoContent)
	call(http.MethodPut, "/"+id, owner, map[string]any{"revision": 1, "contentMd": "迟到的正文"}, http.StatusConflict)
	call(http.MethodPut, "/"+id, owner, map[string]any{"revision": 2, "contentMd": "同版本不同正文"}, http.StatusConflict)
	w = call(http.MethodGet, "/"+id, owner, nil, http.StatusOK)
	if err := json.Unmarshal(w.Body.Bytes(), &detail); err != nil || detail.ContentMD != "最新保存的正文" ||
		detail.Title != "项目说明" || detail.CreatedAt != second.Items[0].CreatedAt || detail.Revision != 2 {
		t.Fatalf("update did not preserve record identity and metadata: %s, %v", w.Body, err)
	}
	w = call(http.MethodGet, "/"+id, other, nil, http.StatusOK)
	if err := json.Unmarshal(w.Body.Bytes(), &detail); err != nil || detail.ContentMD != "另外一份正文" {
		t.Fatalf("update leaked across accounts: %s, %v", w.Body, err)
	}
	call(http.MethodPut, "/"+id, owner, map[string]any{"revision": 3}, http.StatusBadRequest)
	call(http.MethodPut, "/"+id, owner, map[string]any{"revision": 3, "contentMd": ""}, http.StatusNoContent)
	w = call(http.MethodGet, "/"+id, owner, nil, http.StatusOK)
	if err := json.Unmarshal(w.Body.Bytes(), &detail); err != nil || detail.ContentMD != "" {
		t.Fatalf("clearing a linked note should store an empty body: %s, %v", w.Body, err)
	}

	call(http.MethodDelete, "/"+secondID, "", nil, http.StatusUnauthorized)
	call(http.MethodDelete, "/"+secondID, other, nil, http.StatusNotFound)
	call(http.MethodDelete, "/"+id, owner, nil, http.StatusNoContent)
	call(http.MethodDelete, "/"+id, owner, nil, http.StatusNoContent)
	call(http.MethodGet, "/"+id, owner, nil, http.StatusNotFound)
	call(http.MethodPut, "/"+id, owner, map[string]any{"revision": 4, "contentMd": "过期同步"}, http.StatusNotFound)
	call(http.MethodPost, "", owner, map[string]string{"id": id, "title": "项目说明", "contentMd": markdown}, http.StatusGone)
	afterDelete := readPage(call(http.MethodGet, "", owner, nil, http.StatusOK))
	if len(afterDelete.Items) != 1 || afterDelete.Items[0].ID != secondID {
		t.Fatalf("deleted upload is still in the account list: %+v", afterDelete)
	}
	w = call(http.MethodGet, "/"+id, other, nil, http.StatusOK)
	if err := json.Unmarshal(w.Body.Bytes(), &detail); err != nil || detail.ContentMD != "另外一份正文" {
		t.Fatalf("deleting one account's upload changed another account's upload: %s, %v", w.Body, err)
	}
}
