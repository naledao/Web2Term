package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/coder/websocket"

	"web2term/backend/internal/fileservice"
	"web2term/backend/internal/store"
)

type ChatStore interface {
	GetChatRoom(context.Context, string) (store.ChatRoom, error)
	CreateChatMessage(context.Context, string, int64, store.ChatMessageInput, int64) (store.ChatMessage, error)
	ListChatMessages(context.Context, string, int64, int) ([]store.ChatMessage, bool, error)
	SyncChatMessages(context.Context, string, int64, int64, int) ([]store.ChatMessage, []int64, bool, error)
	SoftDeleteChatMessage(context.Context, int64, int64, string, int64) (store.ChatDeleteResult, error)
	RestoreChatMessage(context.Context, int64, int64, int64) (store.ChatMessage, bool, error)
	ListRestoredChatMessages(context.Context, string, int64, int64, int) ([]store.ChatMessage, bool, error)
	GetChatReadState(context.Context, int64, string) (int64, int, error)
	UpdateChatReadState(context.Context, int64, string, int64, int64) (int64, error)
}

const (
	chatMaxContentRunes       = 2000
	chatMaxDeleteReasonRunes  = 200
	chatMaxBodyBytes          = 64 << 10
	chatMaxAttachments        = fileservice.MaxFiles // 6
	chatMaxAttachmentBytes    = 20 << 20             // 20 MiB per chat file
	chatMaxUploadRequestBytes = 64 << 20             // 64 MiB per batch upload request
	chatUploadMemoryBytes     = 8 << 20
	chatDefaultPageLimit      = 50
	chatMaxPageLimit          = 100
	chatSendWindow            = 10 * time.Second
	chatSendMaxPerWindow      = 8
	chatUploadWindow          = time.Minute
	chatUploadMaxPerWindow    = 10
)

type chatAPI struct {
	store  ChatStore
	hub    *chatHub
	limits *chatUserLimits
	now    func() time.Time
}

// WithChat mounts the community group chat HTTP and WebSocket endpoints.
func WithChat(database ChatStore) Option {
	return func(s *Server) {
		s.chat = &chatAPI{
			store:  database,
			hub:    newChatHub(),
			limits: newChatUserLimits(),
			now:    time.Now,
		}
	}
}

type chatUserWindow struct {
	until time.Time
	count int
}

type chatUserLimits struct {
	mu      sync.Mutex
	windows map[string]chatUserWindow
}

func newChatUserLimits() *chatUserLimits {
	return &chatUserLimits{windows: make(map[string]chatUserWindow)}
}

func (l *chatUserLimits) allow(kind string, userID int64, now time.Time, window time.Duration, maximum int) bool {
	key := kind + ":" + strconv.FormatInt(userID, 10)
	l.mu.Lock()
	defer l.mu.Unlock()
	w := l.windows[key]
	if !now.Before(w.until) {
		if len(l.windows) >= 4096 {
			for k, v := range l.windows {
				if !now.Before(v.until) {
					delete(l.windows, k)
				}
			}
		}
		w = chatUserWindow{until: now.Add(window)}
	}
	if w.count >= maximum {
		return false
	}
	w.count++
	l.windows[key] = w
	return true
}

func chatFailure(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]string{"code": code, "message": message})
}

func normalizeChatRoomID(raw string) string {
	id := strings.TrimSpace(raw)
	if id == "" {
		return store.DefaultChatRoomID
	}
	if len(id) > 64 {
		return ""
	}
	for i := 0; i < len(id); i++ {
		b := id[i]
		if !((b >= 'a' && b <= 'z') || (b >= '0' && b <= '9') || b == '-' || b == '_') {
			return ""
		}
	}
	return id
}

func parsePositiveInt64(raw string) (int64, bool) {
	if raw == "" {
		return 0, true
	}
	v, err := strconv.ParseInt(raw, 10, 64)
	return v, err == nil && v > 0 && raw == strconv.FormatInt(v, 10)
}

func parseNonNegativeInt64(raw string) (int64, bool) {
	if raw == "" {
		return 0, true
	}
	v, err := strconv.ParseInt(raw, 10, 64)
	return v, err == nil && v >= 0 && raw == strconv.FormatInt(v, 10)
}

func chatMessageContent(raw string) (string, bool) {
	value := strings.TrimSpace(strings.ReplaceAll(strings.ReplaceAll(raw, "\r\n", "\n"), "\r", "\n"))
	if !utf8.ValidString(value) || utf8.RuneCountInString(value) > chatMaxContentRunes {
		return "", false
	}
	return value, strings.IndexFunc(value, func(r rune) bool { return unicode.IsControl(r) && r != '\n' && r != '\t' }) == -1
}

func validateChatAttachments(list []store.ChatAttachment) ([]store.ChatAttachment, bool) {
	if len(list) == 0 {
		return []store.ChatAttachment{}, true
	}
	if len(list) > chatMaxAttachments {
		return nil, false
	}
	cleaned := make([]store.ChatAttachment, 0, len(list))
	for _, a := range list {
		rawURL := strings.TrimSpace(a.URL)
		if rawURL == "" || len(rawURL) > 1024 || strings.IndexFunc(rawURL, unicode.IsControl) != -1 {
			return nil, false
		}
		parsed, err := url.Parse(rawURL)
		if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" || parsed.Hostname() == "" {
			return nil, false
		}
		name, okName := shortText(a.Name, 255)
		mimeType, okMime := shortText(a.MimeType, 128)
		if !okName || name == "" || !okMime || a.Size <= 0 || a.Size > fileservice.MaxFileBytes {
			return nil, false
		}
		if mimeType == "" {
			mimeType = "application/octet-stream"
		}
		kind := strings.TrimSpace(a.Kind)
		if kind != "image" && kind != "file" {
			kind = chatAttachmentKind(mimeType)
		}
		cleaned = append(cleaned, store.ChatAttachment{
			URL:      rawURL,
			Name:     name,
			MimeType: mimeType,
			Size:     a.Size,
			Kind:     kind,
		})
	}
	return cleaned, true
}

func chatAttachmentKind(mimeType string) string {
	lower := strings.ToLower(strings.TrimSpace(mimeType))
	if strings.HasPrefix(lower, "image/") && lower != "image/svg+xml" {
		return "image"
	}
	return "file"
}

func (s *Server) chatGetRoom(w http.ResponseWriter, r *http.Request) {
	user, ok := s.currentUser(w, r)
	if !ok {
		return
	}
	roomID := normalizeChatRoomID(r.PathValue("roomId"))
	if roomID == "" {
		chatFailure(w, http.StatusNotFound, "CHAT_ROOM_NOT_FOUND", "群聊房间不存在")
		return
	}
	room, err := s.chat.store.GetChatRoom(r.Context(), roomID)
	if errors.Is(err, store.ErrNotFound) {
		chatFailure(w, http.StatusNotFound, "CHAT_ROOM_NOT_FOUND", "群聊房间不存在")
		return
	}
	if err != nil {
		s.log.Error("chat room lookup failed")
		chatFailure(w, http.StatusInternalServerError, "INTERNAL_ERROR", "读取群聊信息失败，请稍后重试")
		return
	}
	lastReadID, unreadCount, err := s.chat.store.GetChatReadState(r.Context(), user.ID, roomID)
	if err != nil {
		s.log.Error("chat read state lookup failed")
		chatFailure(w, http.StatusInternalServerError, "INTERNAL_ERROR", "读取未读状态失败，请稍后重试")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"room":              room,
		"onlineUsers":       s.chat.hub.onlineUsers(roomID),
		"lastReadMessageId": lastReadID,
		"unreadCount":       unreadCount,
		"uploadsEnabled":    s.fileUploader != nil,
		"serverTime":        s.chat.now().UnixMilli(),
	})
}

func (s *Server) chatListMessages(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.currentUser(w, r); !ok {
		return
	}
	roomID := normalizeChatRoomID(r.PathValue("roomId"))
	if roomID == "" {
		chatFailure(w, http.StatusNotFound, "CHAT_ROOM_NOT_FOUND", "群聊房间不存在")
		return
	}
	beforeID, okBefore := parsePositiveInt64(r.URL.Query().Get("beforeId"))
	limit, okLimit := queryInt(r, "limit", chatDefaultPageLimit, 1, chatMaxPageLimit)
	if !okBefore || !okLimit {
		chatFailure(w, http.StatusBadRequest, "INVALID_PAGINATION", "分页参数无效")
		return
	}
	items, hasMore, err := s.chat.store.ListChatMessages(r.Context(), roomID, beforeID, limit)
	if errors.Is(err, store.ErrNotFound) {
		chatFailure(w, http.StatusNotFound, "CHAT_ROOM_NOT_FOUND", "群聊房间不存在")
		return
	}
	if err != nil {
		s.log.Error("chat message list failed")
		chatFailure(w, http.StatusInternalServerError, "INTERNAL_ERROR", "读取历史消息失败，请稍后重试")
		return
	}
	var nextBeforeID *int64
	if hasMore && len(items) > 0 {
		id := items[0].ID
		nextBeforeID = &id
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items":        items,
		"hasMore":      hasMore,
		"nextBeforeId": nextBeforeID,
		"onlineUsers":  s.chat.hub.onlineUsers(roomID),
		"serverTime":   s.chat.now().UnixMilli(),
	})
}

func (s *Server) chatSyncMessages(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.currentUser(w, r); !ok {
		return
	}
	roomID := normalizeChatRoomID(r.PathValue("roomId"))
	if roomID == "" {
		chatFailure(w, http.StatusNotFound, "CHAT_ROOM_NOT_FOUND", "群聊房间不存在")
		return
	}
	afterID, okAfter := parseNonNegativeInt64(r.URL.Query().Get("afterId"))
	deletedSince, okDeleted := parseNonNegativeInt64(r.URL.Query().Get("deletedSince"))
	limit, okLimit := queryInt(r, "limit", chatMaxPageLimit, 1, chatMaxPageLimit)
	if !okAfter || !okDeleted || !okLimit {
		chatFailure(w, http.StatusBadRequest, "INVALID_PAGINATION", "同步参数无效")
		return
	}
	items, deletedIDs, hasMore, err := s.chat.store.SyncChatMessages(r.Context(), roomID, afterID, deletedSince, limit)
	if errors.Is(err, store.ErrNotFound) {
		chatFailure(w, http.StatusNotFound, "CHAT_ROOM_NOT_FOUND", "群聊房间不存在")
		return
	}
	if err != nil {
		s.log.Error("chat message sync failed")
		chatFailure(w, http.StatusInternalServerError, "INTERNAL_ERROR", "同步群聊消息失败，请稍后重试")
		return
	}
	restored, moreRestored, err := s.chat.store.ListRestoredChatMessages(r.Context(), roomID, afterID, deletedSince, limit)
	if err != nil {
		s.log.Error("chat restoration sync failed")
		chatFailure(w, http.StatusInternalServerError, "INTERNAL_ERROR", "同步已恢复消息失败，请稍后重试")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items":       items,
		"deletedIds":  deletedIDs,
		"restored":    restored,
		"hasMore":     hasMore || moreRestored,
		"onlineUsers": s.chat.hub.onlineUsers(roomID),
		"serverTime":  s.chat.now().UnixMilli(),
	})
}

func (s *Server) chatSendMessage(w http.ResponseWriter, r *http.Request) {
	user, ok := s.currentUser(w, r)
	if !ok {
		return
	}
	roomID := normalizeChatRoomID(r.PathValue("roomId"))
	if roomID == "" {
		chatFailure(w, http.StatusNotFound, "CHAT_ROOM_NOT_FOUND", "群聊房间不存在")
		return
	}
	now := s.chat.now()
	if !s.chat.limits.allow("send", user.ID, now, chatSendWindow, chatSendMaxPerWindow) {
		chatFailure(w, http.StatusTooManyRequests, "CHAT_RATE_LIMITED", "发言太快了，请稍后再试")
		return
	}
	var payload struct {
		Content     string                 `json:"content"`
		Attachments []store.ChatAttachment `json:"attachments"`
		ReplyToID   *int64                 `json:"replyToId"`
	}
	if !decodeLimited(w, r, &payload, chatMaxBodyBytes) {
		return
	}
	content, okContent := chatMessageContent(payload.Content)
	if !okContent {
		chatFailure(w, http.StatusBadRequest, "INVALID_CHAT_CONTENT", "消息内容不能超过 2000 字且不能包含非法控制字符")
		return
	}
	attachments, okAttach := validateChatAttachments(payload.Attachments)
	if !okAttach {
		chatFailure(w, http.StatusBadRequest, "INVALID_CHAT_ATTACHMENTS", "附件信息无效或超过数量限制")
		return
	}
	if content == "" && len(attachments) == 0 {
		chatFailure(w, http.StatusBadRequest, "EMPTY_CHAT_MESSAGE", "消息内容和附件不能同时为空")
		return
	}
	if payload.ReplyToID != nil && *payload.ReplyToID <= 0 {
		chatFailure(w, http.StatusBadRequest, "INVALID_REPLY_TARGET", "引用的消息无效")
		return
	}
	msg, err := s.chat.store.CreateChatMessage(r.Context(), roomID, user.ID, store.ChatMessageInput{
		Content:     content,
		Attachments: attachments,
		ReplyToID:   payload.ReplyToID,
	}, now.UnixMilli())
	switch {
	case errors.Is(err, store.ErrNotFound):
		chatFailure(w, http.StatusNotFound, "CHAT_ROOM_NOT_FOUND", "群聊房间不存在")
	case errors.Is(err, store.ErrChatReplyNotFound):
		chatFailure(w, http.StatusBadRequest, "INVALID_REPLY_TARGET", "引用的消息不存在")
	case errors.Is(err, store.ErrUserDisabled):
		chatFailure(w, http.StatusForbidden, "USER_DISABLED", "账号已被禁用")
	case store.IsBusy(err):
		chatFailure(w, http.StatusServiceUnavailable, "CHAT_BUSY", "服务繁忙，请稍后重试")
	case err != nil:
		s.log.Error("chat message create failed")
		chatFailure(w, http.StatusInternalServerError, "INTERNAL_ERROR", "发送消息失败，请稍后重试")
	default:
		writeJSON(w, http.StatusCreated, msg)
		s.chat.hub.broadcast(roomID, map[string]any{
			"type":    "message.created",
			"payload": msg,
		})
	}
}

func (s *Server) chatUploadAttachments(w http.ResponseWriter, r *http.Request) {
	user, ok := s.currentUser(w, r)
	if !ok {
		return
	}
	roomID := normalizeChatRoomID(r.PathValue("roomId"))
	if roomID == "" {
		chatFailure(w, http.StatusNotFound, "CHAT_ROOM_NOT_FOUND", "群聊房间不存在")
		return
	}
	if s.fileUploader == nil {
		chatFailure(w, http.StatusServiceUnavailable, "CHAT_UPLOAD_DISABLED", "后端尚未配置文件上传服务")
		return
	}
	if _, err := s.chat.store.GetChatRoom(r.Context(), roomID); errors.Is(err, store.ErrNotFound) {
		chatFailure(w, http.StatusNotFound, "CHAT_ROOM_NOT_FOUND", "群聊房间不存在")
		return
	} else if err != nil {
		chatFailure(w, http.StatusInternalServerError, "INTERNAL_ERROR", "读取群聊房间失败")
		return
	}
	now := s.chat.now()
	if !s.chat.limits.allow("upload", user.ID, now, chatUploadWindow, chatUploadMaxPerWindow) {
		chatFailure(w, http.StatusTooManyRequests, "CHAT_UPLOAD_RATE_LIMITED", "上传过于频繁，请稍后再试")
		return
	}

	// Extend deadlines for this upload handler without weakening other endpoints.
	rc := http.NewResponseController(w)
	_ = rc.SetReadDeadline(time.Now().Add(2 * time.Minute))
	_ = rc.SetWriteDeadline(time.Now().Add(2 * time.Minute))

	r.Body = http.MaxBytesReader(w, r.Body, chatMaxUploadRequestBytes)
	if err := r.ParseMultipartForm(chatUploadMemoryBytes); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			chatFailure(w, http.StatusRequestEntityTooLarge, "CHAT_UPLOAD_TOO_LARGE", "单次上传文件总大小超过限制（64MB）")
			return
		}
		chatFailure(w, http.StatusBadRequest, "INVALID_MULTIPART", "请使用 multipart/form-data 上传文件")
		return
	}
	defer func() {
		if r.MultipartForm != nil {
			_ = r.MultipartForm.RemoveAll()
		}
	}()

	headers := r.MultipartForm.File["files"]
	if len(headers) < fileservice.MinFiles || len(headers) > chatMaxAttachments {
		chatFailure(w, http.StatusBadRequest, "INVALID_FILE_COUNT", "单次可上传 1～6 个文件")
		return
	}

	type fileMeta struct {
		name     string
		mimeType string
		size     int64
		kind     string
	}
	opened := make([]io.Closer, 0, len(headers))
	defer func() {
		for _, f := range opened {
			_ = f.Close()
		}
	}()

	uploadFiles := make([]fileservice.File, 0, len(headers))
	metas := make([]fileMeta, 0, len(headers))
	for _, fh := range headers {
		if fh.Size <= 0 {
			chatFailure(w, http.StatusBadRequest, "EMPTY_FILE", "不能上传空文件")
			return
		}
		if fh.Size > chatMaxAttachmentBytes {
			chatFailure(w, http.StatusRequestEntityTooLarge, "FILE_TOO_LARGE", "单个文件不能超过 20MB")
			return
		}
		baseName := strings.TrimSpace(path.Base(strings.ReplaceAll(fh.Filename, `\`, "/")))
		if baseName == "" || baseName == "." || baseName == ".." || len(baseName) > 255 || strings.IndexFunc(baseName, unicode.IsControl) != -1 {
			chatFailure(w, http.StatusBadRequest, "INVALID_FILENAME", "文件名无效")
			return
		}
		file, err := fh.Open()
		if err != nil {
			chatFailure(w, http.StatusBadRequest, "FILE_OPEN_FAILED", "读取上传文件失败")
			return
		}
		opened = append(opened, file)

		mimeType := detectChatUploadMIME(fh.Header.Get("Content-Type"), baseName)
		uploadFiles = append(uploadFiles, fileservice.File{
			Name:        baseName,
			ContentType: mimeType,
			Size:        fh.Size,
			Body:        file,
		})
		metas = append(metas, fileMeta{
			name:     baseName,
			mimeType: mimeType,
			size:     fh.Size,
			kind:     chatAttachmentKind(mimeType),
		})
	}

	prefix := "chat/" + now.UTC().Format("2006/01/02")
	out := newUploadResponse(w, r)
	urls, err := s.fileUploader.Upload(r.Context(), uploadFiles, fileservice.UploadOptions{Prefix: prefix, OnProgress: out.progress})
	if err != nil {
		switch {
		case errors.Is(err, fileservice.ErrPayloadTooLarge):
			out.fail(http.StatusRequestEntityTooLarge, "FILE_TOO_LARGE", "上传文件超过大小限制")
		case errors.Is(err, fileservice.ErrInvalidInput):
			out.fail(http.StatusBadRequest, "INVALID_UPLOAD", "文件参数未通过校验")
		case errors.Is(err, fileservice.ErrNotConfigured):
			out.fail(http.StatusServiceUnavailable, "CHAT_UPLOAD_DISABLED", "后端尚未配置文件上传服务")
		default:
			s.log.Error("chat attachment upload failed", "error", err)
			out.fail(http.StatusBadGateway, "CHAT_UPLOAD_FAILED", "文件上传服务暂时不可用，请稍后重试")
		}
		return
	}

	attachments := make([]store.ChatAttachment, len(urls))
	for i, u := range urls {
		attachments[i] = store.ChatAttachment{
			URL:      u,
			Name:     metas[i].name,
			MimeType: metas[i].mimeType,
			Size:     metas[i].size,
			Kind:     metas[i].kind,
		}
	}
	out.done("attachments", attachments)
}

func detectChatUploadMIME(headerValue, filename string) string {
	if raw := strings.TrimSpace(headerValue); raw != "" {
		if mt, _, err := mime.ParseMediaType(raw); err == nil && mt != "" && mt != "application/octet-stream" {
			return mt
		}
	}
	if ext := strings.ToLower(path.Ext(filename)); ext != "" {
		if guessed := mime.TypeByExtension(ext); guessed != "" {
			if mt, _, err := mime.ParseMediaType(guessed); err == nil && mt != "" {
				return mt
			}
		}
	}
	return "application/octet-stream"
}

func (s *Server) chatUpdateReadState(w http.ResponseWriter, r *http.Request) {
	user, ok := s.currentUser(w, r)
	if !ok {
		return
	}
	roomID := normalizeChatRoomID(r.PathValue("roomId"))
	if roomID == "" {
		chatFailure(w, http.StatusNotFound, "CHAT_ROOM_NOT_FOUND", "群聊房间不存在")
		return
	}
	var payload struct {
		LastReadMessageID int64 `json:"lastReadMessageId"`
	}
	if !decode(w, r, &payload) {
		return
	}
	if payload.LastReadMessageID < 0 {
		chatFailure(w, http.StatusBadRequest, "INVALID_MESSAGE_ID", "消息编号无效")
		return
	}
	saved, err := s.chat.store.UpdateChatReadState(r.Context(), user.ID, roomID, payload.LastReadMessageID, s.chat.now().UnixMilli())
	if errors.Is(err, store.ErrNotFound) {
		chatFailure(w, http.StatusNotFound, "CHAT_ROOM_NOT_FOUND", "群聊房间不存在")
		return
	}
	if err != nil {
		s.log.Error("chat read state update failed")
		chatFailure(w, http.StatusInternalServerError, "INTERNAL_ERROR", "更新已读状态失败")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"lastReadMessageId": saved})
}

func chatMessageID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	rawID := r.PathValue("id")
	messageID, err := strconv.ParseInt(rawID, 10, 64)
	if err != nil || messageID <= 0 || rawID != strconv.FormatInt(messageID, 10) {
		chatFailure(w, http.StatusNotFound, "CHAT_MESSAGE_NOT_FOUND", "消息不存在")
		return 0, false
	}
	return messageID, true
}

func (s *Server) chatRestoreMessage(w http.ResponseWriter, r *http.Request) {
	admin, ok := s.requireAdminUser(w, r)
	if !ok {
		return
	}
	messageID, ok := chatMessageID(w, r)
	if !ok {
		return
	}
	msg, changed, err := s.chat.store.RestoreChatMessage(r.Context(), messageID, admin.ID, s.chat.now().UnixMilli())
	switch {
	case errors.Is(err, store.ErrNotFound):
		chatFailure(w, http.StatusNotFound, "CHAT_MESSAGE_NOT_FOUND", "消息不存在")
	case store.IsBusy(err):
		chatFailure(w, http.StatusServiceUnavailable, "CHAT_BUSY", "服务繁忙，请稍后重试")
	case err != nil:
		s.log.Error("chat message restore failed", "messageId", messageID)
		chatFailure(w, http.StatusInternalServerError, "INTERNAL_ERROR", "恢复消息失败，请稍后重试")
	default:
		writeJSON(w, http.StatusOK, msg)
		if changed {
			s.chat.hub.broadcast(msg.RoomID, map[string]any{"type": "message.restored", "payload": msg})
		}
	}
}

func (s *Server) chatDeleteMessage(w http.ResponseWriter, r *http.Request) {
	admin, ok := s.requireAdminUser(w, r)
	if !ok {
		return
	}
	messageID, ok := chatMessageID(w, r)
	if !ok {
		return
	}

	var reason string
	if r.Body != nil && r.ContentLength != 0 {
		var payload struct {
			Reason string `json:"reason"`
		}
		raw, readErr := io.ReadAll(io.LimitReader(r.Body, 4<<10+1))
		if readErr != nil || len(raw) > 4<<10 {
			chatFailure(w, http.StatusBadRequest, "INVALID_DELETE_REASON", "删除原因无效")
			return
		}
		if len(strings.TrimSpace(string(raw))) > 0 {
			if json.Unmarshal(raw, &payload) != nil {
				chatFailure(w, http.StatusBadRequest, "INVALID_JSON", "请求格式无效")
				return
			}
			rtext, okReason := shortText(payload.Reason, chatMaxDeleteReasonRunes)
			if !okReason {
				chatFailure(w, http.StatusBadRequest, "INVALID_DELETE_REASON", "删除原因需为 200 字以内的单行文本")
				return
			}
			reason = rtext
		}
	}

	result, err := s.chat.store.SoftDeleteChatMessage(r.Context(), messageID, admin.ID, reason, s.chat.now().UnixMilli())
	switch {
	case errors.Is(err, store.ErrNotFound):
		chatFailure(w, http.StatusNotFound, "CHAT_MESSAGE_NOT_FOUND", "消息不存在")
	case store.IsBusy(err):
		chatFailure(w, http.StatusServiceUnavailable, "CHAT_BUSY", "服务繁忙，请稍后重试")
	case err != nil:
		s.log.Error("chat message soft delete failed", "messageId", messageID)
		chatFailure(w, http.StatusInternalServerError, "INTERNAL_ERROR", "删除消息失败，请稍后重试")
	default:
		writeJSON(w, http.StatusOK, map[string]any{
			"messageId":      result.MessageID,
			"roomId":         result.RoomID,
			"deletedAt":      result.DeletedAt,
			"alreadyDeleted": result.AlreadyDeleted,
		})
		if !result.AlreadyDeleted {
			s.chat.hub.broadcast(result.RoomID, map[string]any{
				"type": "message.deleted",
				"payload": map[string]any{
					"roomId":    result.RoomID,
					"messageId": result.MessageID,
					"deletedAt": result.DeletedAt,
				},
			})
		}
	}
}

func (s *Server) chatSocket(w http.ResponseWriter, r *http.Request) {
	user, ok := s.currentUser(w, r)
	if !ok {
		return
	}
	roomID := normalizeChatRoomID(r.URL.Query().Get("roomId"))
	if roomID == "" {
		chatFailure(w, http.StatusNotFound, "CHAT_ROOM_NOT_FOUND", "群聊房间不存在")
		return
	}
	if _, err := s.chat.store.GetChatRoom(r.Context(), roomID); errors.Is(err, store.ErrNotFound) {
		chatFailure(w, http.StatusNotFound, "CHAT_ROOM_NOT_FOUND", "群聊房间不存在")
		return
	} else if err != nil {
		chatFailure(w, http.StatusInternalServerError, "INTERNAL_ERROR", "群聊服务暂时不可用")
		return
	}

	client := &chatClient{
		userID: user.ID,
		roomID: roomID,
		source: desktopPresenceSource(r.RemoteAddr),
		send:   make(chan []byte, chatSendQueueSize),
	}
	if status := s.chat.hub.reserve(client); status != 0 {
		writeError(w, status, http.StatusText(status))
		return
	}
	defer func() {
		online, changed := s.chat.hub.leave(client)
		if changed {
			s.chat.hub.broadcast(roomID, map[string]any{
				"type": "presence.update",
				"payload": map[string]any{
					"roomId":      roomID,
					"onlineUsers": online,
				},
			})
		}
	}()

	conn, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(4 << 10)

	attached, online, changed := s.chat.hub.attach(client, conn)
	if !attached {
		_ = conn.Close(websocket.StatusGoingAway, "server shutting down")
		return
	}
	if changed {
		s.chat.hub.broadcast(roomID, map[string]any{
			"type": "presence.update",
			"payload": map[string]any{
				"roomId":      roomID,
				"onlineUsers": online,
			},
		})
	}

	// Send an immediate presence snapshot to the newly connected socket.
	if hello, err := json.Marshal(map[string]any{
		"type": "presence.update",
		"payload": map[string]any{
			"roomId":      roomID,
			"onlineUsers": online,
		},
	}); err == nil {
		select {
		case client.send <- hello:
		default:
		}
	}

	// CloseRead drains control frames (Pong/Close) and cancels ctx when the peer closes.
	ctx := conn.CloseRead(context.Background())
	client.writeLoop(ctx)
}
