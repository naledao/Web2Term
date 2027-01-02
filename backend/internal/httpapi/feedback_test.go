package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"web2term/backend/internal/auth"
	"web2term/backend/internal/store"
)

func TestFeedbackRequiresLoginAndListsOnlyOwnItems(t *testing.T) {
	_, db := fixture(t)
	mailer := &releaseNotesMail{}
	accounts, err := auth.New(db, mailer, strings.Repeat("fixture-secret-", 3))
	if err != nil {
		t.Fatal(err)
	}
	api := New(db, accounts, slog.New(slog.NewTextHandler(io.Discard, nil)), WithFeedback(db))
	defer api.Shutdown()
	h := api.Handler()
	call := func(method, path, body, token string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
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

	valid := `{"machineId":"F15F800E-0123-4123-8123-123456789ABC","category":"bug","content":"  第一行\r\n第二行  ","email":"","appVersion":"0.1.242","platform":"win32-x64"}`
	if w := call("POST", "/api/v1/feedback", valid, ""); w.Code != 401 {
		t.Fatalf("anonymous submit: %d", w.Code)
	}
	if w := call("GET", "/api/v1/feedback", "", ""); w.Code != 401 {
		t.Fatalf("anonymous list: %d", w.Code)
	}

	owner := login("owner@example.invalid")
	w := call("POST", "/api/v1/feedback", valid, owner)
	var created store.Feedback
	if err := json.Unmarshal(w.Body.Bytes(), &created); err != nil || w.Code != 201 {
		t.Fatalf("submit: %d %s", w.Code, w.Body.String())
	}
	if created.Content != "第一行\n第二行" || created.Email != "owner@example.invalid" || created.Category != "bug" || created.Status != 0 || created.ID <= 0 {
		t.Fatalf("unexpected created feedback: %+v", created)
	}
	if strings.Contains(w.Body.String(), "adminNote") || strings.Contains(w.Body.String(), "machine") {
		t.Fatalf("internal fields leaked: %s", w.Body.String())
	}

	for _, body := range []string{
		`{"category":"praise","content":"x"}`,
		`{"category":"bug","content":"   "}`,
		`{"category":"bug","content":"` + strings.Repeat("长", 5001) + `"}`,
		`{"category":"bug","content":"x","email":"not-an-email"}`,
		`{"category":"bug","content":"x","machineId":"nope"}`,
		`{"category":"bug","content":"x","platform":"` + strings.Repeat("p", 65) + `"}`,
		`{"category":"bug","content":"bad\u0000byte"}`,
	} {
		if w := call("POST", "/api/v1/feedback", body, owner); w.Code != 400 {
			t.Fatalf("invalid body accepted (%d): %.80s", w.Code, body)
		}
	}
	// 5000 CJK characters are about 15 KB of UTF-8 and must fit the request limit.
	long := `{"category":"feature","content":"` + strings.Repeat("长", 5000) + `"}`
	if w := call("POST", "/api/v1/feedback", long, owner); w.Code != 201 {
		t.Fatalf("maximum length rejected: %d %s", w.Code, w.Body.String())
	}

	other := login("other@example.invalid")
	if w := call("POST", "/api/v1/feedback", `{"category":"other","content":"别人的反馈"}`, other); w.Code != 201 {
		t.Fatalf("other submit: %d", w.Code)
	}
	w = call("GET", "/api/v1/feedback?limit=10", "", owner)
	var page struct {
		Items  []store.Feedback `json:"items"`
		Total  int              `json:"total"`
		Limit  int              `json:"limit"`
		Offset int              `json:"offset"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil || w.Code != 200 {
		t.Fatalf("list: %d %s", w.Code, w.Body.String())
	}
	if page.Total != 2 || len(page.Items) != 2 || page.Limit != 10 || page.Offset != 0 || page.Items[1].ID != created.ID {
		t.Fatalf("owner page: %+v", page)
	}
	for _, item := range page.Items {
		if item.Content == "别人的反馈" {
			t.Fatal("another user's feedback leaked into the list")
		}
	}
	for _, query := range []string{"?limit=0", "?limit=101", "?offset=-1", "?limit=abc"} {
		if w := call("GET", "/api/v1/feedback"+query, "", owner); w.Code != 400 {
			t.Fatalf("bad pagination %s: %d", query, w.Code)
		}
	}
}

type recordingNotifier struct {
	calls chan store.Feedback
	users chan int64
}

func (n recordingNotifier) Notify(_ context.Context, userID int64, item store.Feedback) (int, error) {
	n.users <- userID
	n.calls <- item
	return 1, nil
}

func TestStoredFeedbackNotifiesAdministratorsAfterResponding(t *testing.T) {
	_, db := fixture(t)
	mailer := &releaseNotesMail{}
	accounts, err := auth.New(db, mailer, strings.Repeat("fixture-secret-", 3))
	if err != nil {
		t.Fatal(err)
	}
	notifier := recordingNotifier{calls: make(chan store.Feedback, 4), users: make(chan int64, 4)}
	api := New(db, accounts, slog.New(slog.NewTextHandler(io.Discard, nil)), WithFeedback(db), WithFeedbackNotifier(notifier))
	h := api.Handler()
	call := func(method, path, body, token string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	if w := call("POST", "/api/user/login/code", `{"email":"owner@example.invalid"}`, ""); w.Code != 204 {
		t.Fatalf("login code: %d", w.Code)
	}
	var login auth.LoginResponse
	w := call("POST", "/api/user/login", `{"email":"owner@example.invalid","code":"`+mailer.code+`"}`, "")
	if err := json.Unmarshal(w.Body.Bytes(), &login); err != nil || w.Code != 200 {
		t.Fatalf("login: %d %s", w.Code, w.Body.String())
	}
	if w := call("POST", "/api/v1/feedback", `{"category":"praise","content":"x"}`, login.AccessToken); w.Code != 400 {
		t.Fatalf("invalid submit: %d", w.Code)
	}
	w = call("POST", "/api/v1/feedback", `{"category":"feature","content":"想要导出"}`, login.AccessToken)
	var created store.Feedback
	if err := json.Unmarshal(w.Body.Bytes(), &created); err != nil || w.Code != 201 {
		t.Fatalf("submit: %d %s", w.Code, w.Body.String())
	}
	api.Shutdown() // waits for the background notification
	if len(notifier.calls) != 1 {
		t.Fatalf("notifications: %d, want 1", len(notifier.calls))
	}
	if got := <-notifier.calls; got.ID != created.ID || got.Content != "想要导出" || got.Email != "owner@example.invalid" {
		t.Fatalf("notified item: %+v", got)
	}
	user, err := db.UserByID(t.Context(), <-notifier.users)
	if err != nil || user.Email != "owner@example.invalid" {
		t.Fatalf("notified user: %+v %v", user, err)
	}
}

func TestFeedbackPreuploadAndSubmit(t *testing.T) {
	f := newAdminFixture(t)
	owner, _ := f.login("owner@example.invalid")
	admin, adminID := f.login("admin@example.invalid")
	if err := f.db.SetUserRole(t.Context(), adminID, "ADMIN"); err != nil {
		t.Fatal(err)
	}
	const path = "/api/v1/feedback"
	upload := func(token string, data ...string) *httptest.ResponseRecorder {
		var buf bytes.Buffer
		form := multipart.NewWriter(&buf)
		for _, content := range data {
			part, err := form.CreateFormFile("files", "截图.png")
			if err != nil {
				t.Fatal(err)
			}
			_, _ = io.WriteString(part, content)
		}
		_ = form.Close()
		req := httptest.NewRequest("POST", path+"/attachments?stream=1", &buf)
		req.Header.Set("Content-Type", form.FormDataContentType())
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		f.api.Handler().ServeHTTP(w, req)
		return w
	}
	if w := upload("", "x"); w.Code != 401 {
		t.Fatalf("anonymous: %d", w.Code)
	}
	if w := upload(owner, "x"); w.Code != 503 {
		t.Fatalf("disabled: %d", w.Code)
	}
	uploader := &stubFileUploader{}
	WithFileUploader(uploader)(f.api)
	for _, files := range [][]string{{}, {""}, {"x", "y"}} {
		if w := upload(owner, files...); w.Code != 400 {
			t.Fatalf("invalid files: %d %s", w.Code, w.Body)
		}
	}
	w := upload(owner, "bytes")
	var done struct {
		Type        string
		Attachments []struct{ ID string }
	}
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &done) != nil || done.Type != "done" ||
		len(done.Attachments) != 1 || done.Attachments[0].ID == "" || len(uploader.names) != 1 ||
		!strings.HasPrefix(uploader.prefix, "feedback/") {
		t.Fatalf("preupload: %d %s", w.Code, w.Body)
	}
	if w := f.call("GET", path, "", owner); !strings.Contains(w.Body.String(), `"total":0`) {
		t.Fatalf("preupload created feedback: %s", w.Body)
	}
	id := done.Attachments[0].ID
	body := `{"category":"bug","content":"说明","attachmentIds":["` + id + `"]}`
	if w := f.call("POST", path, body, admin); w.Code != 400 || !strings.Contains(w.Body.String(), "INVALID_FEEDBACK_ATTACHMENT") {
		t.Fatalf("foreign ID: %d %s", w.Code, w.Body)
	}
	w = f.call("POST", path, body, owner)
	var item store.Feedback
	if w.Code != 201 || json.Unmarshal(w.Body.Bytes(), &item) != nil || len(item.Attachments) != 1 ||
		item.Attachments[0].Name != "截图.png" || item.Attachments[0].Size != 5 || item.Attachments[0].Kind != "image" ||
		strings.Contains(w.Body.String(), id) {
		t.Fatalf("submit: %d %s", w.Code, w.Body)
	}
	if w := f.call("POST", path, body, owner); w.Code != 400 {
		t.Fatalf("replay: %d", w.Code)
	}
	for _, url := range []string{path, "/api/v1/admin/feedback", "/api/v1/admin/feedback/" + strconv.FormatInt(item.ID, 10)} {
		token := admin
		if url == path {
			token = owner
		}
		w := f.call("GET", url, "", token)
		if w.Code != 200 || !strings.Contains(w.Body.String(), item.Attachments[0].URL) {
			t.Fatalf("read %s: %d %s", url, w.Code, w.Body)
		}
	}
}
