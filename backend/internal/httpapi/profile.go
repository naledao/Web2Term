package httpapi

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"web2term/backend/internal/fileservice"
	"web2term/backend/internal/store"
)

type ProfileStore interface {
	UpdateUserProfile(ctx context.Context, userID int64, nickname *string, avatarURL *string, clearAvatar bool) (store.User, error)
}

const (
	profileNicknameMaxRunes    = 32
	profileAvatarMaxBytes      = 5 << 20 // 5 MiB
	profileAvatarRequestMax    = 6 << 20
	profileAvatarWindow        = 10 * time.Minute
	profileAvatarMaxPerWindow  = 10
)

type profileAPI struct {
	store  ProfileStore
	limits *chatUserLimits
	now    func() time.Time
}

// WithProfile mounts PATCH /api/user/me and POST /api/user/me/avatar for signed-in users.
func WithProfile(database ProfileStore) Option {
	return func(s *Server) {
		s.profile = &profileAPI{
			store:  database,
			limits: newChatUserLimits(),
			now:    time.Now,
		}
	}
}

func validNickname(raw string) (string, bool) {
	name := strings.TrimSpace(raw)
	if name == "" || !utf8.ValidString(name) || utf8.RuneCountInString(name) > profileNicknameMaxRunes {
		return "", false
	}
	return name, strings.IndexFunc(name, unicode.IsControl) == -1
}

func avatarContentTypeExt(contentType string) (string, bool) {
	switch contentType {
	case "image/png":
		return ".png", true
	case "image/jpeg":
		return ".jpg", true
	case "image/webp":
		return ".webp", true
	case "image/gif":
		return ".gif", true
	default:
		return "", false
	}
}

func (s *Server) broadcastChatProfileUpdate(user store.User) {
	if s.chat == nil {
		return
	}
	displayName := user.Nickname
	if strings.TrimSpace(displayName) == "" || strings.EqualFold(strings.TrimSpace(displayName), strings.TrimSpace(user.Email)) {
		// Mirror store.chatDisplayName masking if nickname matches email.
		local, domain, ok := strings.Cut(strings.TrimSpace(user.Email), "@")
		if ok && local != "" {
			runes := []rune(local)
			switch {
			case len(runes) <= 1:
				displayName = "*@" + domain
			case len(runes) == 2:
				displayName = string(runes[:1]) + "*@" + domain
			default:
				displayName = string(runes[:2]) + "***@" + domain
			}
		}
	}
	s.chat.hub.broadcast(store.DefaultChatRoomID, map[string]any{
		"type": "profile.updated",
		"payload": map[string]any{
			"publicId":  user.PublicID,
			"nickname":  displayName,
			"avatarUrl": user.AvatarURL,
		},
	})
}

func (s *Server) updateMe(w http.ResponseWriter, r *http.Request) {
	user, ok := s.currentUser(w, r)
	if !ok {
		return
	}
	var payload struct {
		Nickname    *string `json:"nickname"`
		ClearAvatar bool    `json:"clearAvatar"`
	}
	if !decode(w, r, &payload) {
		return
	}
	if payload.Nickname == nil && !payload.ClearAvatar {
		feedbackFailure(w, http.StatusBadRequest, "EMPTY_UPDATE", "没有需要保存的修改")
		return
	}
	var nextNickname *string
	if payload.Nickname != nil {
		name, okName := validNickname(*payload.Nickname)
		if !okName {
			feedbackFailure(w, http.StatusBadRequest, "INVALID_NICKNAME", "昵称需为 1～32 个字符，不能包含换行或控制字符")
			return
		}
		nextNickname = &name
	}
	updated, err := s.profile.store.UpdateUserProfile(r.Context(), user.ID, nextNickname, nil, payload.ClearAvatar)
	switch {
	case errors.Is(err, store.ErrUserDisabled):
		feedbackFailure(w, http.StatusForbidden, "USER_DISABLED", "账号已被禁用")
	case errors.Is(err, store.ErrNotFound):
		feedbackFailure(w, http.StatusUnauthorized, "UNAUTHORIZED", "当前请求尚未认证")
	case store.IsBusy(err):
		feedbackFailure(w, http.StatusServiceUnavailable, "PROFILE_BUSY", "服务繁忙，请稍后重试")
	case err != nil:
		s.log.Error("profile update failed")
		feedbackFailure(w, http.StatusInternalServerError, "INTERNAL_ERROR", "保存资料失败，请稍后重试")
	default:
		writeJSON(w, http.StatusOK, updated)
		s.broadcastChatProfileUpdate(updated)
	}
}

func (s *Server) uploadMyAvatar(w http.ResponseWriter, r *http.Request) {
	user, ok := s.currentUser(w, r)
	if !ok {
		return
	}
	if s.fileUploader == nil {
		feedbackFailure(w, http.StatusServiceUnavailable, "AVATAR_UPLOAD_DISABLED", "后端尚未配置文件上传服务")
		return
	}
	if !s.profile.limits.allow("avatar", user.ID, s.profile.now(), profileAvatarWindow, profileAvatarMaxPerWindow) {
		feedbackFailure(w, http.StatusTooManyRequests, "AVATAR_RATE_LIMITED", "更换头像过于频繁，请稍后再试")
		return
	}

	rc := http.NewResponseController(w)
	_ = rc.SetReadDeadline(time.Now().Add(time.Minute))
	_ = rc.SetWriteDeadline(time.Now().Add(time.Minute))

	r.Body = http.MaxBytesReader(w, r.Body, profileAvatarRequestMax)
	if err := r.ParseMultipartForm(profileAvatarMaxBytes); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			feedbackFailure(w, http.StatusRequestEntityTooLarge, "AVATAR_TOO_LARGE", "头像图片不能超过 5MB")
			return
		}
		feedbackFailure(w, http.StatusBadRequest, "INVALID_MULTIPART", "请使用 multipart/form-data 上传头像")
		return
	}
	defer func() {
		if r.MultipartForm != nil {
			_ = r.MultipartForm.RemoveAll()
		}
	}()

	headers := r.MultipartForm.File["file"]
	if len(headers) == 0 {
		headers = r.MultipartForm.File["files"]
	}
	if len(headers) != 1 {
		feedbackFailure(w, http.StatusBadRequest, "INVALID_AVATAR_FILE", "请选择一张头像图片")
		return
	}
	fh := headers[0]
	if fh.Size <= 0 {
		feedbackFailure(w, http.StatusBadRequest, "EMPTY_FILE", "头像文件为空")
		return
	}
	if fh.Size > profileAvatarMaxBytes {
		feedbackFailure(w, http.StatusRequestEntityTooLarge, "AVATAR_TOO_LARGE", "头像图片不能超过 5MB")
		return
	}

	file, err := fh.Open()
	if err != nil {
		feedbackFailure(w, http.StatusBadRequest, "FILE_OPEN_FAILED", "读取头像文件失败")
		return
	}
	defer file.Close()

	data, err := io.ReadAll(io.LimitReader(file, profileAvatarMaxBytes+1))
	if err != nil {
		feedbackFailure(w, http.StatusBadRequest, "FILE_READ_FAILED", "读取头像文件失败")
		return
	}
	if len(data) == 0 {
		feedbackFailure(w, http.StatusBadRequest, "EMPTY_FILE", "头像文件为空")
		return
	}
	if len(data) > profileAvatarMaxBytes {
		feedbackFailure(w, http.StatusRequestEntityTooLarge, "AVATAR_TOO_LARGE", "头像图片不能超过 5MB")
		return
	}

	contentType := http.DetectContentType(data)
	ext, okType := avatarContentTypeExt(contentType)
	if !okType {
		feedbackFailure(w, http.StatusBadRequest, "UNSUPPORTED_AVATAR_TYPE", "头像仅支持 PNG、JPG、WebP 或 GIF 图片")
		return
	}

	out := newUploadResponse(w, r)
	uploadedURL, err := s.fileUploader.UploadOne(r.Context(), fileservice.File{
		Name:        "avatar" + ext,
		ContentType: contentType,
		Size:        int64(len(data)),
		Body:        bytes.NewReader(data),
	}, fileservice.UploadOptions{
		Prefix:     "avatars/" + user.PublicID,
		OnProgress: out.progress,
	})
	if err != nil {
		s.log.Error("avatar upload failed", "error", err)
		out.fail(http.StatusBadGateway, "AVATAR_UPLOAD_FAILED", "头像上传失败，请稍后重试")
		return
	}

	updated, err := s.profile.store.UpdateUserProfile(r.Context(), user.ID, nil, &uploadedURL, false)
	if err != nil {
		s.log.Error("avatar url save failed")
		out.fail(http.StatusInternalServerError, "INTERNAL_ERROR", "头像保存失败，请稍后重试")
		return
	}
	out.done("user", updated)
	s.broadcastChatProfileUpdate(updated)
}
