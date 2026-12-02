package httpapi

import (
	"database/sql"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"web2term/backend/internal/store"
)

const terminalNoteMaxBytes = 64 << 10
const terminalNoteMaxRequestBytes = 6*terminalNoteMaxBytes + 4096

func WithTerminalNotes(database *store.Store) Option {
	return func(s *Server) { s.terminalNotes = database }
}

func (s *Server) uploadTerminalNote(w http.ResponseWriter, r *http.Request) {
	userID, err := s.users.Introspect(r.Context(), r.Header.Get("Authorization"))
	if err != nil {
		writeFailure(w, err)
		return
	}
	var input store.TerminalNote
	// JSON can encode a single byte of Markdown as a six-byte Unicode escape.
	if !decodeLimited(w, r, &input, terminalNoteMaxRequestBytes) {
		return
	}
	input.ID = normalizeUUID(input.ID)
	if input.ID == "" {
		writeError(w, http.StatusBadRequest, "上传记录 ID 无效")
		return
	}
	title, validTitle := shortText(input.Title, 120)
	if !validTitle || title == "" {
		writeError(w, http.StatusBadRequest, "请输入 1–120 个字符的单行标题")
		return
	}
	if !validateTerminalNoteContent(w, input.ContentMD, false) {
		return
	}
	input.Title = title
	input.CreatedAt = time.Now().UnixMilli()
	item, created, err := s.terminalNotes.CreateTerminalNote(r.Context(), userID, input)
	if err != nil {
		s.writeTerminalNoteError(w, err)
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	writeJSON(w, status, item)
}

func (s *Server) updateTerminalNote(w http.ResponseWriter, r *http.Request) {
	userID, err := s.users.Introspect(r.Context(), r.Header.Get("Authorization"))
	if err != nil {
		writeFailure(w, err)
		return
	}
	id := normalizeUUID(r.PathValue("id"))
	if id == "" {
		writeError(w, http.StatusBadRequest, "上传记录 ID 无效")
		return
	}
	var input struct {
		ContentMD *string `json:"contentMd"`
		Revision  int64   `json:"revision"`
	}
	if !decodeLimited(w, r, &input, terminalNoteMaxRequestBytes) {
		return
	}
	if input.ContentMD == nil || input.Revision < 1 || input.Revision > (1<<53)-1 {
		writeError(w, http.StatusBadRequest, "补充说明同步参数无效")
		return
	}
	if !validateTerminalNoteContent(w, *input.ContentMD, true) {
		return
	}
	if err := s.terminalNotes.UpdateTerminalNote(r.Context(), userID, id, *input.ContentMD, input.Revision); err != nil {
		s.writeTerminalNoteError(w, err)
		return
	}
	writeBody(w, http.StatusNoContent, nil)
}

func validateTerminalNoteContent(w http.ResponseWriter, content string, allowEmpty bool) bool {
	if len(content) > terminalNoteMaxBytes {
		writeError(w, http.StatusRequestEntityTooLarge, "补充说明不能超过 64 KiB")
		return false
	}
	if (!allowEmpty && strings.TrimSpace(content) == "") || strings.ContainsRune(content, 0) {
		writeError(w, http.StatusBadRequest, "补充说明正文无效")
		return false
	}
	return true
}

func (s *Server) listTerminalNotes(w http.ResponseWriter, r *http.Request) {
	userID, err := s.users.Introspect(r.Context(), r.Header.Get("Authorization"))
	if err != nil {
		writeFailure(w, err)
		return
	}
	limit, validLimit := queryInt(r, "limit", 20, 1, 100)
	if !validLimit {
		writeError(w, http.StatusBadRequest, "分页参数无效")
		return
	}
	var before store.TerminalNoteSummary
	query := r.URL.Query()
	if query.Has("beforeId") || query.Has("beforeAt") {
		before.ID = normalizeUUID(query.Get("beforeId"))
		before.CreatedAt, err = strconv.ParseInt(query.Get("beforeAt"), 10, 64)
		if err != nil || before.ID == "" || before.CreatedAt < 0 {
			writeError(w, http.StatusBadRequest, "分页参数无效")
			return
		}
	}
	items, hasMore, err := s.terminalNotes.ListTerminalNotes(r.Context(), userID, limit, before)
	if err != nil {
		s.writeTerminalNoteError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "hasMore": hasMore})
}

func (s *Server) getTerminalNote(w http.ResponseWriter, r *http.Request) {
	userID, err := s.users.Introspect(r.Context(), r.Header.Get("Authorization"))
	if err != nil {
		writeFailure(w, err)
		return
	}
	id := normalizeUUID(r.PathValue("id"))
	if id == "" {
		writeError(w, http.StatusBadRequest, "上传记录 ID 无效")
		return
	}
	item, err := s.terminalNotes.GetTerminalNote(r.Context(), userID, id)
	if err != nil {
		s.writeTerminalNoteError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, item)
}

func (s *Server) deleteTerminalNote(w http.ResponseWriter, r *http.Request) {
	userID, err := s.users.Introspect(r.Context(), r.Header.Get("Authorization"))
	if err != nil {
		writeFailure(w, err)
		return
	}
	id := normalizeUUID(r.PathValue("id"))
	if id == "" {
		writeError(w, http.StatusBadRequest, "上传记录 ID 无效")
		return
	}
	if err := s.terminalNotes.DeleteTerminalNote(r.Context(), userID, id); err != nil {
		s.writeTerminalNoteError(w, err)
		return
	}
	writeBody(w, http.StatusNoContent, nil)
}

func (s *Server) writeTerminalNoteError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, sql.ErrNoRows):
		writeJSON(w, http.StatusNotFound, map[string]string{"code": "TERMINAL_NOTE_NOT_FOUND", "message": "此补充说明不存在"})
	case errors.Is(err, store.ErrTerminalNoteConflict):
		writeError(w, http.StatusConflict, "该上传记录 ID 已用于另一份补充说明")
	case errors.Is(err, store.ErrTerminalNoteRevisionConflict):
		writeError(w, http.StatusConflict, "账号中的补充说明已有更新")
	case errors.Is(err, store.ErrTerminalNoteDeleted):
		writeError(w, http.StatusGone, "这次上传的补充说明已删除")
	case errors.Is(err, store.ErrUserDisabled):
		writeError(w, http.StatusForbidden, "当前账号不可用")
	case store.IsBusy(err):
		writeError(w, http.StatusServiceUnavailable, "服务繁忙，请稍后重试")
	default:
		s.log.Error("terminal note operation failed")
		writeError(w, http.StatusInternalServerError, "补充说明服务暂时不可用")
	}
}
