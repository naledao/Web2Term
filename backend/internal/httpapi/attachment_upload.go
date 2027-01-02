package httpapi

import (
	"errors"
	"io"
	"mime"
	"net/http"
	"path"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"web2term/backend/internal/fileservice"
	"web2term/backend/internal/store"
)

func attachmentKind(mimeType string) string {
	lower := strings.ToLower(strings.TrimSpace(mimeType))
	if strings.HasPrefix(lower, "image/") && lower != "image/svg+xml" {
		return "image"
	}
	return "file"
}

// Callers authenticate and rate-limit before reading any files. Only start
// streaming after validation. The caller finishes the response after saving.
func (s *Server) uploadAttachments(w http.ResponseWriter, r *http.Request, scope string, now time.Time, maxFiles int) (*uploadResponse, []store.Attachment) {
	out := &uploadResponse{w: w}
	code := strings.ToUpper(scope)
	// Extend deadlines for this upload handler without weakening other endpoints.
	rc := http.NewResponseController(w)
	_ = rc.SetReadDeadline(time.Now().Add(2 * time.Minute))
	_ = rc.SetWriteDeadline(time.Now().Add(2 * time.Minute))

	r.Body = http.MaxBytesReader(w, r.Body, min(64<<20, int64(maxFiles)*(20<<20)+(1<<20)))
	if err := r.ParseMultipartForm(8 << 20); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			out.fail(http.StatusRequestEntityTooLarge, code+"_UPLOAD_TOO_LARGE", "上传请求超过大小限制")
			return nil, nil
		}
		out.fail(http.StatusBadRequest, "INVALID_MULTIPART", "请使用 multipart/form-data 上传文件")
		return nil, nil
	}
	defer func() {
		if r.MultipartForm != nil {
			_ = r.MultipartForm.RemoveAll()
		}
	}()

	headers := r.MultipartForm.File["files"]
	if len(r.MultipartForm.File) != 1 || len(headers) < fileservice.MinFiles || len(headers) > maxFiles {
		message := "单次可上传 1～6 个文件"
		if maxFiles == 1 {
			message = "请每次上传一个文件"
		}
		out.fail(http.StatusBadRequest, "INVALID_FILE_COUNT", message)
		return nil, nil
	}

	opened := make([]io.Closer, 0, len(headers))
	defer func() {
		for _, f := range opened {
			_ = f.Close()
		}
	}()

	uploadFiles := make([]fileservice.File, 0, len(headers))
	attachments := make([]store.Attachment, 0, len(headers))
	for _, fh := range headers {
		if fh.Size <= 0 {
			out.fail(http.StatusBadRequest, "EMPTY_FILE", "不能上传空文件")
			return nil, nil
		}
		if fh.Size > 20<<20 {
			out.fail(http.StatusRequestEntityTooLarge, "FILE_TOO_LARGE", "单个文件不能超过 20MB")
			return nil, nil
		}
		baseName := strings.TrimSpace(path.Base(strings.ReplaceAll(fh.Filename, `\`, "/")))
		if baseName == "" || baseName == "." || baseName == ".." || !utf8.ValidString(baseName) || len(baseName) > 255 || strings.IndexFunc(baseName, unicode.IsControl) != -1 {
			out.fail(http.StatusBadRequest, "INVALID_FILENAME", "文件名无效")
			return nil, nil
		}
		file, err := fh.Open()
		if err != nil {
			out.fail(http.StatusBadRequest, "FILE_OPEN_FAILED", "读取上传文件失败")
			return nil, nil
		}
		opened = append(opened, file)

		mimeType := detectUploadMIME(fh.Header.Get("Content-Type"), baseName)
		uploadFiles = append(uploadFiles, fileservice.File{
			Name:        baseName,
			ContentType: mimeType,
			Size:        fh.Size,
			Body:        file,
		})
		attachments = append(attachments, store.Attachment{
			Name:     baseName,
			MimeType: mimeType,
			Size:     fh.Size,
			Kind:     attachmentKind(mimeType),
		})
	}

	prefix := scope + "/" + now.UTC().Format("2006/01/02")
	out = newUploadResponse(w, r)
	urls, err := s.fileUploader.Upload(r.Context(), uploadFiles, fileservice.UploadOptions{Prefix: prefix, OnProgress: out.progress})
	if err != nil {
		switch {
		case errors.Is(err, fileservice.ErrPayloadTooLarge):
			out.fail(http.StatusRequestEntityTooLarge, "FILE_TOO_LARGE", "上传文件超过大小限制")
		case errors.Is(err, fileservice.ErrInvalidInput):
			out.fail(http.StatusBadRequest, "INVALID_UPLOAD", "文件参数未通过校验")
		case errors.Is(err, fileservice.ErrNotConfigured):
			out.fail(http.StatusServiceUnavailable, code+"_UPLOAD_DISABLED", "后端尚未配置文件上传服务")
		default:
			s.log.Error("attachment upload failed", "scope", scope)
			out.fail(http.StatusBadGateway, code+"_UPLOAD_FAILED", "文件上传服务暂时不可用，请稍后重试")
		}
		return nil, nil
	}

	if len(urls) != len(attachments) {
		out.fail(http.StatusBadGateway, code+"_UPLOAD_FAILED", "文件上传结果不完整，请重试")
		return nil, nil
	}
	for i, u := range urls {
		attachments[i].URL = u
	}
	return out, attachments
}

func detectUploadMIME(headerValue, filename string) string {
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
