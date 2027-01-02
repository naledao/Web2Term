package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"

	"web2term/backend/internal/auth"
	"web2term/backend/internal/fileservice"
	"web2term/backend/internal/releasenotes"
	"web2term/backend/internal/store"
)

type FileUploader interface {
	Upload(context.Context, []fileservice.File, fileservice.UploadOptions) ([]string, error)
	UploadOne(context.Context, fileservice.File, fileservice.UploadOptions) (string, error)
}

type DeviceStore interface {
	Auth(context.Context, string) (store.AuthState, bool, error)
	Connect(context.Context, int64, string, string) (bool, error)
	Heartbeat(context.Context, int64, string) (bool, error)
	Disconnect(context.Context, int64, string) error
	Rename(context.Context, int64, string, string) (bool, error)
	List(context.Context, int64) ([]store.Device, error)
}

type AuthService interface {
	SendCode(context.Context, string) error
	Login(context.Context, string, string) (auth.LoginResponse, error)
	Introspect(context.Context, string) (int64, error)
	Authenticate(context.Context, string) (store.User, error)
}

type Server struct {
	devices       DeviceStore
	users         AuthService
	hub           *hub
	log           *slog.Logger
	limits        *loginLimits
	releaseNotes  http.Handler
	feedback      *feedbackAPI
	terminalNotes *store.Store
	admin          *adminAPI
	profile        *profileAPI
	deepSeekModel  *deepSeekModelAPI
	onlineMachines *onlineMachinesAPI
	chat           *chatAPI
	fileUploader   FileUploader
	// Background feedback emails; Shutdown waits for them before the database closes.
	feedbackNotifier FeedbackNotifier
	notifications    sync.WaitGroup
	notifyMu         sync.Mutex
	notifyClosed     bool
}

type Option func(*Server)

// WithFileUploader attaches the external file-service upload client for backend features.
func WithFileUploader(uploader FileUploader) Option {
	return func(s *Server) { s.fileUploader = uploader }
}

// Mount the release-note API on the same listener and use the caller's database.
// Administration accepts the static token or an administrator account's login token.
func WithReleaseNotes(database *store.Store, adminToken string) Option {
	return func(s *Server) {
		accounts := func(ctx context.Context, authorization string) error {
			user, err := lookupAccount(ctx, s.users, authorization)
			switch {
			case errors.Is(err, errUnauthenticated):
				return releasenotes.ErrUnauthenticated
			case err != nil:
				return err
			case user.Role != roleAdmin:
				return releasenotes.ErrNotAdmin
			}
			return nil
		}
		s.releaseNotes = releasenotes.New(database, adminToken, s.log, accounts)
	}
}

func New(devices DeviceStore, users AuthService, log *slog.Logger, options ...Option) *Server {
	s := &Server{devices: devices, users: users, hub: newHub(devices), log: log, limits: newLoginLimits()}
	for _, option := range options {
		option(s)
	}
	if s.onlineMachines != nil {
		s.onlineMachines.start(s.hub, s.log)
	}
	return s
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	if s.releaseNotes != nil {
		mux.Handle("/api/v1/release-notes", s.releaseNotes)
		mux.Handle("/api/v1/release-notes/", s.releaseNotes)
		mux.Handle("/api/v1/admin/release-notes", s.releaseNotes)
		mux.Handle("/api/v1/admin/release-notes/", s.releaseNotes)
	}
	if s.feedback != nil {
		mux.HandleFunc("POST /api/v1/feedback/attachments", s.uploadFeedbackAttachment)
		mux.HandleFunc("POST /api/v1/feedback", s.createFeedback)
		mux.HandleFunc("GET /api/v1/feedback", s.listFeedback)
	}
	if s.terminalNotes != nil {
		mux.HandleFunc("POST /api/v1/terminal-notes", s.uploadTerminalNote)
		mux.HandleFunc("GET /api/v1/terminal-notes", s.listTerminalNotes)
		mux.HandleFunc("GET /api/v1/terminal-notes/{id}", s.getTerminalNote)
		mux.HandleFunc("PUT /api/v1/terminal-notes/{id}", s.updateTerminalNote)
		mux.HandleFunc("DELETE /api/v1/terminal-notes/{id}", s.deleteTerminalNote)
	}
	if s.admin != nil {
		mux.HandleFunc("GET /api/user/me", s.me)
		mux.HandleFunc("GET /api/v1/admin/feedback", s.adminListFeedback)
		mux.HandleFunc("GET /api/v1/admin/feedback/{id}", s.adminGetFeedback)
		mux.HandleFunc("PATCH /api/v1/admin/feedback/{id}", s.adminUpdateFeedback)
		mux.HandleFunc("GET /api/v1/admin/users", s.adminListUsers)
		mux.HandleFunc("GET /api/v1/admin/users/{publicId}", s.adminGetUser)
		mux.HandleFunc("PATCH /api/v1/admin/users/{publicId}", s.adminUpdateUser)
		mux.HandleFunc("POST /api/v1/admin/users/{publicId}/revoke-sessions", s.adminRevokeUserSessions)
		mux.HandleFunc("GET /api/v1/admin/stats", s.adminStats)
		mux.HandleFunc("GET /api/v1/admin/machines", s.adminListMachines)
	}
	if s.profile != nil {
		mux.HandleFunc("PATCH /api/user/me", s.updateMe)
		mux.HandleFunc("POST /api/user/me/avatar", s.uploadMyAvatar)
	}
	if s.deepSeekModel != nil {
		mux.HandleFunc("GET /api/v1/deepseek-model", s.getDeepSeekModel)
		mux.HandleFunc("GET /api/v1/admin/deepseek-model", s.adminGetDeepSeekModel)
		mux.HandleFunc("PUT /api/v1/admin/deepseek-model", s.adminUpdateDeepSeekModel)
	}
	if s.admin != nil || s.onlineMachines != nil {
		s.registerAdminWebRoutes(mux)
	}
	if s.onlineMachines != nil {
		mux.HandleFunc("GET /api/v1/admin/online-machines", s.adminListOnlineMachines)
		mux.HandleFunc("GET /api/v1/admin/online-machines/unique-devices", s.adminCountDistinctOnlineMachineDevices)
		mux.HandleFunc("GET /api/v1/admin/online-machines/{id}", s.adminGetOnlineMachineSnapshot)
		mux.HandleFunc("POST /api/v1/admin/online-machines/snapshot", s.adminCreateOnlineMachineSnapshot)
		mux.HandleFunc("DELETE /api/v1/admin/online-machines/{id}", s.adminDeleteOnlineMachineSnapshot)
	}
	if s.chat != nil {
		mux.HandleFunc("GET /api/v1/chat/rooms/{roomId}", s.chatGetRoom)
		mux.HandleFunc("GET /api/v1/chat/rooms/{roomId}/members", s.chatListMembers)
		mux.HandleFunc("GET /api/v1/chat/rooms/{roomId}/messages", s.chatListMessages)
		mux.HandleFunc("GET /api/v1/chat/rooms/{roomId}/sync", s.chatSyncMessages)
		mux.HandleFunc("POST /api/v1/chat/rooms/{roomId}/messages", s.chatSendMessage)
		mux.HandleFunc("POST /api/v1/chat/rooms/{roomId}/attachments", s.chatUploadAttachments)
		mux.HandleFunc("POST /api/v1/chat/rooms/{roomId}/read", s.chatUpdateReadState)
		mux.HandleFunc("DELETE /api/v1/chat/messages/{id}", s.chatDeleteMessage)
		mux.HandleFunc("POST /api/v1/chat/messages/{id}/restore", s.chatRestoreMessage)
		mux.HandleFunc("GET /ws/chat", s.chatSocket)
	}
	mux.HandleFunc("POST /api/user/login/code", s.loginCode)
	mux.HandleFunc("POST /api/user/login", s.login)
	mux.HandleFunc("GET /api/user/devices", s.listDevices)
	mux.HandleFunc("PATCH /api/user/devices/{deviceId}", s.renameDevice)
	mux.HandleFunc("POST /api/user/devices/{deviceId}/disconnect", s.disconnectDevice)
	mux.HandleFunc("GET /ws/agent", s.agent)
	mux.HandleFunc("GET /ws/desktop", s.desktop)
	mux.HandleFunc("GET /ws/client-presence", s.desktopPresence)
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	return mux
}

func (s *Server) Shutdown() {
	if s.onlineMachines != nil {
		s.onlineMachines.stop()
	}
	if s.chat != nil {
		s.chat.hub.shutdown()
	}
	s.hub.shutdown()
	s.notifyMu.Lock()
	s.notifyClosed = true
	s.notifyMu.Unlock()
	s.notifications.Wait()
}

func (s *Server) loginCode(w http.ResponseWriter, r *http.Request) {
	if !s.limits.allow(r.RemoteAddr, "code", 5) {
		writeJSON(w, 429, map[string]string{"code": "LOGIN_CODE_TOO_FREQUENT", "message": "验证码发送过于频繁"})
		return
	}
	var payload struct {
		Email string `json:"email"`
	}
	if !decode(w, r, &payload) {
		return
	}
	if err := s.users.SendCode(r.Context(), payload.Email); err != nil {
		writeFailure(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) login(w http.ResponseWriter, r *http.Request) {
	if !s.limits.allow(r.RemoteAddr, "login", 30) {
		writeJSON(w, 429, map[string]string{"code": "RATE_LIMITED", "message": "登录尝试过于频繁"})
		return
	}
	var payload struct {
		Email string `json:"email"`
		Code  string `json:"code"`
	}
	if !decode(w, r, &payload) {
		return
	}
	response, err := s.users.Login(r.Context(), payload.Email, payload.Code)
	if err != nil {
		writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, response)
}

func (s *Server) listDevices(w http.ResponseWriter, r *http.Request) {
	userID, err := s.users.Introspect(r.Context(), r.Header.Get("Authorization"))
	if err != nil {
		writeFailure(w, err)
		return
	}
	devices, err := s.devices.List(r.Context(), userID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "device query failed")
		return
	}
	for i := range devices {
		online, clientConnected := s.hub.deviceStatus(devices[i].DeviceID)
		devices[i].OnlineStatus = 0
		if online {
			devices[i].OnlineStatus = 1
		}
		devices[i].ClientConnected = clientConnected
	}
	writeJSON(w, http.StatusOK, devices)
}

func (s *Server) disconnectDevice(w http.ResponseWriter, r *http.Request) {
	userID, err := s.users.Introspect(r.Context(), r.Header.Get("Authorization"))
	if err != nil {
		writeFailure(w, err)
		return
	}
	id := normalizeUUID(r.PathValue("deviceId"))
	if id == "" {
		writeError(w, http.StatusBadRequest, "invalid device id")
		return
	}
	state, found, err := s.devices.Auth(r.Context(), id)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "device lookup failed")
		return
	}
	if !found || state.UserID != userID {
		writeError(w, http.StatusNotFound, "device not found")
		return
	}
	disconnected := s.hub.disconnectDesktop(userID, id)
	if disconnected {
		s.log.Info("desktop disconnected by user", "userId", userID, "agentId", id)
	}
	writeJSON(w, http.StatusOK, map[string]bool{"disconnected": disconnected})
}

func (s *Server) renameDevice(w http.ResponseWriter, r *http.Request) {
	userID, err := s.users.Introspect(r.Context(), r.Header.Get("Authorization"))
	if err != nil {
		writeFailure(w, err)
		return
	}
	id := normalizeUUID(r.PathValue("deviceId"))
	if id == "" {
		writeError(w, http.StatusBadRequest, "invalid device id")
		return
	}
	var payload struct {
		DeviceName string `json:"deviceName"`
	}
	if !decode(w, r, &payload) {
		return
	}
	name := strings.TrimSpace(payload.DeviceName)
	if !validName(name) {
		writeError(w, http.StatusBadRequest, "invalid device name")
		return
	}
	ok, err := s.devices.Rename(r.Context(), userID, id, name)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "device rename failed")
	} else if !ok {
		writeError(w, http.StatusNotFound, "device not found")
	} else {
		w.WriteHeader(http.StatusNoContent)
	}
}

var uuidPattern = regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

func normalizeUUID(raw string) string {
	value := strings.TrimSpace(raw)
	if !uuidPattern.MatchString(value) {
		return ""
	}
	return strings.ToLower(value)
}

func validName(name string) bool {
	return name != "" && utf8.ValidString(name) && len(utf16.Encode([]rune(name))) <= 100 &&
		strings.IndexFunc(name, unicode.IsControl) == -1
}

func decode(w http.ResponseWriter, r *http.Request, target any) bool {
	return decodeLimited(w, r, target, 16<<10)
}

func decodeLimited(w http.ResponseWriter, r *http.Request, target any, maximum int64) bool {
	r.Body = http.MaxBytesReader(w, r.Body, maximum)
	d := json.NewDecoder(r.Body)
	var body json.RawMessage
	if err := d.Decode(&body); err != nil {
		decodeError(w, err)
		return false
	}
	if len(body) == 0 || body[0] != '{' || json.Unmarshal(body, target) != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON object")
		return false
	}
	if err := d.Decode(new(any)); err != io.EOF {
		decodeError(w, err)
		return false
	}
	return true
}

func decodeError(w http.ResponseWriter, err error) {
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		writeError(w, http.StatusRequestEntityTooLarge, "request too large")
	} else {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
	}
}

func writeFailure(w http.ResponseWriter, err error) {
	failure := auth.FailureOf(err)
	writeJSON(w, failure.Status, map[string]string{"code": failure.Code, "message": failure.Message})
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"message": message})
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	data, _ := json.Marshal(body)
	writeBody(w, status, data)
}

func writeBody(w http.ResponseWriter, status int, body []byte) {
	w.Header().Set("Cache-Control", "no-store")
	if len(body) > 0 && status != http.StatusNoContent {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
	}
	w.WriteHeader(status)
	if status != http.StatusNoContent {
		_, _ = w.Write(body)
	}
}
