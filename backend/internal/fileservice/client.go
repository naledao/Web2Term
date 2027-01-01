// Package fileservice implements the HTTP client for uploading files to
// the external file-service (MinIO) API.
package fileservice

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"path"
	"strings"
	"time"
	"unicode"

	"web2term/backend/internal/config"
)

const (
	MinFiles         = 1
	MaxFiles         = 6
	MaxFileBytes     = 50 << 20  // 50 MiB per file
	MaxTotalBytes    = 300 << 20 // 300 MiB per request
	DefaultTimeout   = 60 * time.Second
	maxResponseBytes = 1 << 20 // 1 MiB JSON response cap
	maxErrorMsgRunes = 200
)

var (
	ErrNotConfigured   = errors.New("file service is not configured")
	ErrInvalidInput    = errors.New("invalid upload input")
	ErrPayloadTooLarge = errors.New("upload payload too large")
	ErrUnauthorized    = errors.New("file service authentication failed")
	ErrInvalidResponse = errors.New("invalid file service response")
)

// UpstreamError represents a non-200 HTTP response from file-service.
type UpstreamError struct {
	StatusCode int
	Message    string
}

func (e *UpstreamError) Error() string {
	if e.Message != "" {
		return fmt.Sprintf("file service returned HTTP %d: %s", e.StatusCode, e.Message)
	}
	return fmt.Sprintf("file service returned HTTP %d", e.StatusCode)
}

func (e *UpstreamError) Unwrap() error {
	switch e.StatusCode {
	case http.StatusUnauthorized:
		return ErrUnauthorized
	case http.StatusRequestEntityTooLarge:
		return ErrPayloadTooLarge
	case http.StatusBadRequest, http.StatusUnsupportedMediaType:
		return ErrInvalidInput
	default:
		return nil
	}
}

// File describes one file to upload in a multipart batch.
type File struct {
	Name        string    // Original filename; basename is sent to preserve the extension.
	ContentType string    // Optional MIME type; falls back to extension lookup or application/octet-stream.
	Size        int64     // Optional known byte length (> 0 validated upfront; 0 means stream until EOF).
	Body        io.Reader // Required content stream yielding at least 1 byte.
}

// NewBytesFile constructs a File backed by an in-memory byte slice.
func NewBytesFile(name, contentType string, data []byte) File {
	return File{
		Name:        name,
		ContentType: contentType,
		Size:        int64(len(data)),
		Body:        bytes.NewReader(data),
	}
}

// UploadOptions configures optional per-request parameters.
type UploadOptions struct {
	Bucket string // Optional bucket override; falls back to Client default, or omitted for upstream default.
	Prefix string // Optional directory prefix; leading/trailing '/' are trimmed and '..' is rejected.
	// Called serially before Upload returns. Counts file bytes written to the request
	// stream, excluding multipart framing. Total is zero until EOF for unsized files.
	OnProgress func(loaded, total int64)
}

// Client uploads batches of 1-6 files to file-service.
type Client struct {
	uploadURL     string
	authToken     string
	defaultBucket string
	http          *http.Client
}

type Option func(*Client)

// WithTimeout sets the HTTP client timeout for upload requests.
func WithTimeout(d time.Duration) Option {
	return func(c *Client) {
		if d > 0 {
			c.http.Timeout = d
		}
	}
}

// WithHTTPClient supplies a custom HTTP client (for example in tests).
// Redirects remain disabled so the Bearer token is never forwarded across hosts.
func WithHTTPClient(hc *http.Client) Option {
	return func(c *Client) {
		if hc == nil {
			return
		}
		clone := *hc
		clone.CheckRedirect = noRedirect
		if clone.Timeout == 0 {
			clone.Timeout = DefaultTimeout
		}
		c.http = &clone
	}
}

func noRedirect(*http.Request, []*http.Request) error {
	return http.ErrUseLastResponse
}

// New validates cfg and creates a ready-to-use file-service upload client.
func New(cfg config.FileService, options ...Option) (*Client, error) {
	if !cfg.Enabled() {
		return nil, ErrNotConfigured
	}
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	c := &Client{
		uploadURL:     cfg.UploadURL,
		authToken:     cfg.AuthToken,
		defaultBucket: cfg.Bucket,
		http: &http.Client{
			Timeout:       DefaultTimeout,
			CheckRedirect: noRedirect,
		},
	}
	for _, opt := range options {
		if opt != nil {
			opt(c)
		}
	}
	return c, nil
}

// UploadOne uploads a single file and returns its public read-only URL.
func (c *Client) UploadOne(ctx context.Context, file File, opts UploadOptions) (string, error) {
	urls, err := c.Upload(ctx, []File{file}, opts)
	if err != nil {
		return "", err
	}
	return urls[0], nil
}

type preparedFile struct {
	name        string
	contentType string
	body        io.Reader
}

// Upload streams 1 to 6 files to file-service and returns their public read-only URLs
// in the exact order of files.
func (c *Client) Upload(ctx context.Context, files []File, opts UploadOptions) ([]string, error) {
	if c == nil || c.authToken == "" || c.uploadURL == "" {
		return nil, ErrNotConfigured
	}
	if len(files) < MinFiles || len(files) > MaxFiles {
		return nil, fmt.Errorf("%w: file count must be between %d and %d", ErrInvalidInput, MinFiles, MaxFiles)
	}

	bucket := strings.TrimSpace(opts.Bucket)
	if bucket == "" {
		bucket = c.defaultBucket
	}
	if bucket != "" && !config.ValidFileServiceBucket(bucket) {
		return nil, fmt.Errorf("%w: invalid bucket name", ErrInvalidInput)
	}

	prefix, err := NormalizePrefix(opts.Prefix)
	if err != nil {
		return nil, err
	}

	prepared, expectedTotal, err := prepareFiles(files)
	if err != nil {
		return nil, err
	}

	pr, pw := io.Pipe()
	mw := multipart.NewWriter(pw)
	formContentType := mw.FormDataContentType()

	writerDone := make(chan struct{})
	var writeErr error
	go func() {
		defer close(writerDone)
		writeErr = writeMultipart(mw, bucket, prefix, prepared, expectedTotal, opts.OnProgress)
		if closeErr := mw.Close(); closeErr != nil && writeErr == nil {
			writeErr = closeErr
		}
		if writeErr != nil {
			_ = pw.CloseWithError(writeErr)
		} else {
			_ = pw.Close()
		}
	}()

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.uploadURL, pr)
	if err != nil {
		_ = pr.Close()
		<-writerDone
		return nil, fmt.Errorf("%w: cannot build upload request", ErrInvalidInput)
	}
	req.Header.Set("Authorization", "Bearer "+c.authToken)
	req.Header.Set("Content-Type", formContentType)
	req.Header.Set("Accept", "application/json")

	resp, doErr := c.http.Do(req)
	// Always unblock the pipe writer (e.g., if upstream responded early with 401/413).
	_ = pr.Close()
	<-writerDone

	if doErr != nil {
		if writeErr != nil && !errors.Is(writeErr, io.ErrClosedPipe) {
			return nil, writeErr
		}
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		// Never expose raw transport errors verbatim in case they include sensitive headers/URLs.
		return nil, errors.New("file service request failed or timed out")
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes+1))
	if err != nil || len(raw) > maxResponseBytes {
		return nil, fmt.Errorf("%w: failed to read response body", ErrInvalidResponse)
	}
	if resp.StatusCode != http.StatusOK {
		return nil, parseUpstreamError(resp.StatusCode, raw, c.authToken)
	}

	var payload struct {
		URLs []string `json:"urls"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return nil, fmt.Errorf("%w: malformed JSON payload", ErrInvalidResponse)
	}
	if len(payload.URLs) != len(files) {
		return nil, fmt.Errorf("%w: expected %d urls, got %d", ErrInvalidResponse, len(files), len(payload.URLs))
	}
	for _, u := range payload.URLs {
		if !validPublicURL(u) {
			return nil, fmt.Errorf("%w: upstream returned invalid url", ErrInvalidResponse)
		}
	}
	return payload.URLs, nil
}

func prepareFiles(files []File) ([]preparedFile, int64, error) {
	prepared := make([]preparedFile, 0, len(files))
	var knownTotal int64
	allSized := true
	for i, f := range files {
		name, err := sanitizeFilename(f.Name)
		if err != nil {
			return nil, 0, fmt.Errorf("%w: file[%d]: %v", ErrInvalidInput, i, err)
		}
		if f.Body == nil {
			return nil, 0, fmt.Errorf("%w: file[%d] body is nil", ErrInvalidInput, i)
		}
		if f.Size < 0 {
			return nil, 0, fmt.Errorf("%w: file[%d] size is negative", ErrInvalidInput, i)
		}
		if f.Size > MaxFileBytes {
			return nil, 0, fmt.Errorf("%w: file %q exceeds %d bytes", ErrPayloadTooLarge, name, MaxFileBytes)
		}
		if f.Size == 0 {
			allSized = false
		}
		knownTotal += f.Size
		if knownTotal > MaxTotalBytes {
			return nil, 0, fmt.Errorf("%w: batch exceeds %d bytes", ErrPayloadTooLarge, MaxTotalBytes)
		}
		var first [1]byte
		n, err := io.ReadFull(f.Body, first[:])
		if errors.Is(err, io.EOF) || n == 0 {
			return nil, 0, fmt.Errorf("%w: file %q is empty", ErrInvalidInput, name)
		}
		if err != nil {
			return nil, 0, fmt.Errorf("read file %q: %w", name, err)
		}
		prepared = append(prepared, preparedFile{
			name:        name,
			contentType: normalizeContentType(f.ContentType, name),
			body:        io.MultiReader(bytes.NewReader(first[:n]), f.Body),
		})
	}
	if !allSized {
		knownTotal = 0
	}
	return prepared, knownTotal, nil
}

type progressWriter struct {
	total      int64
	written    int64
	lastReport time.Time
	onProgress func(loaded, total int64)
}

// io.MultiWriter calls this only after the multipart part accepted the bytes.
func (pw *progressWriter) Write(p []byte) (int, error) {
	pw.written += int64(len(p))
	if (pw.total == 0 || pw.written < pw.total) && time.Since(pw.lastReport) >= 80*time.Millisecond {
		pw.lastReport = time.Now()
		pw.onProgress(pw.written, pw.total)
	}
	return len(p), nil
}

func writeMultipart(mw *multipart.Writer, bucket, prefix string, files []preparedFile, expectedTotal int64, onProgress func(loaded, total int64)) error {
	if bucket != "" {
		if err := mw.WriteField("bucket", bucket); err != nil {
			return err
		}
	}
	if prefix != "" {
		if err := mw.WriteField("prefix", prefix); err != nil {
			return err
		}
	}
	var totalBytes int64
	progress := progressWriter{total: expectedTotal, onProgress: onProgress}
	if onProgress != nil {
		onProgress(0, expectedTotal)
		progress.lastReport = time.Now()
	}
	for _, f := range files {
		h := make(textproto.MIMEHeader)
		h.Set("Content-Disposition", fmt.Sprintf(`form-data; name="files"; filename="%s"`, escapeQuotes(f.name)))
		h.Set("Content-Type", f.contentType)
		part, err := mw.CreatePart(h)
		if err != nil {
			return err
		}
		remainingTotal := MaxTotalBytes - totalBytes
		limit := min(MaxFileBytes, remainingTotal)
		if onProgress != nil {
			part = io.MultiWriter(part, &progress)
		}
		written, err := io.Copy(part, io.LimitReader(f.body, limit+1))
		if err != nil {
			return err
		}
		totalBytes += written
		if written > MaxFileBytes || totalBytes > MaxTotalBytes {
			return fmt.Errorf("%w: file %q exceeds size limit", ErrPayloadTooLarge, f.name)
		}
	}
	if onProgress != nil {
		onProgress(totalBytes, totalBytes)
	}
	return nil
}

// NormalizePrefix trims leading/trailing slashes and rejects path traversal or control characters.
func NormalizePrefix(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", nil
	}
	if strings.IndexFunc(trimmed, unicode.IsControl) != -1 || strings.Contains(trimmed, `\`) {
		return "", fmt.Errorf("%w: prefix contains illegal characters", ErrInvalidInput)
	}
	trimmed = strings.Trim(trimmed, "/")
	if trimmed == "" {
		return "", nil
	}
	parts := strings.Split(trimmed, "/")
	cleaned := make([]string, 0, len(parts))
	for _, part := range parts {
		if part == "" {
			continue
		}
		if part == "." || part == ".." || strings.Contains(part, "..") {
			return "", fmt.Errorf("%w: prefix must not contain path traversal segments", ErrInvalidInput)
		}
		cleaned = append(cleaned, part)
	}
	return strings.Join(cleaned, "/"), nil
}

func sanitizeFilename(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || strings.IndexFunc(trimmed, unicode.IsControl) != -1 {
		return "", errors.New("filename is empty or contains control characters")
	}
	base := path.Base(strings.ReplaceAll(trimmed, `\`, "/"))
	if base == "" || base == "." || base == ".." || base == "/" {
		return "", errors.New("invalid filename")
	}
	return base, nil
}

func normalizeContentType(raw, filename string) string {
	if candidate := strings.TrimSpace(raw); candidate != "" && strings.IndexFunc(candidate, unicode.IsControl) == -1 {
		if mediaType, params, err := mime.ParseMediaType(candidate); err == nil && mediaType != "" {
			if formatted := mime.FormatMediaType(mediaType, params); formatted != "" {
				return formatted
			}
			return mediaType
		}
	}
	if ext := strings.ToLower(path.Ext(filename)); ext != "" {
		if guessed := mime.TypeByExtension(ext); guessed != "" {
			if mediaType, _, err := mime.ParseMediaType(guessed); err == nil && mediaType != "" {
				return mediaType
			}
		}
	}
	return "application/octet-stream"
}

var quoteEscaper = strings.NewReplacer(`\`, `\\`, `"`, `\"`)

func escapeQuotes(s string) string {
	return quoteEscaper.Replace(s)
}

func parseUpstreamError(status int, raw []byte, token string) error {
	var body struct {
		Error   string `json:"error"`
		Message string `json:"message"`
	}
	_ = json.Unmarshal(raw, &body)
	msg := strings.TrimSpace(body.Message)
	if msg == "" {
		msg = strings.TrimSpace(body.Error)
	}
	if token != "" && msg != "" {
		msg = strings.ReplaceAll(msg, token, "[REDACTED]")
	}
	msg = sanitizeMessage(msg)
	return &UpstreamError{StatusCode: status, Message: msg}
}

func sanitizeMessage(raw string) string {
	cleaned := strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, strings.TrimSpace(raw))
	runes := []rune(cleaned)
	if len(runes) > maxErrorMsgRunes {
		return string(runes[:maxErrorMsgRunes])
	}
	return cleaned
}

func validPublicURL(raw string) bool {
	if raw == "" || strings.TrimSpace(raw) != raw || strings.IndexFunc(raw, unicode.IsControl) != -1 {
		return false
	}
	parsed, err := url.Parse(raw)
	return err == nil && (parsed.Scheme == "http" || parsed.Scheme == "https") && parsed.Host != "" && parsed.Hostname() != ""
}
