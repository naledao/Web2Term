package httpapi

import (
	"encoding/json"
	"net/http"
)

// Start only after authentication and multipart validation. Earlier failures
// retain their normal HTTP status and JSON body, even for streaming clients.
type uploadResponse struct {
	w        http.ResponseWriter
	stream   *json.Encoder
	progress func(loaded, total int64)
}

func newUploadResponse(w http.ResponseWriter, r *http.Request) *uploadResponse {
	out := &uploadResponse{w: w}
	if r.URL.Query().Get("stream") != "1" {
		return out
	}
	w.Header().Set("Content-Type", "application/x-ndjson; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store, no-transform")
	w.Header().Set("X-Accel-Buffering", "no")
	out.stream = json.NewEncoder(w)
	rc := http.NewResponseController(w)
	out.progress = func(loaded, total int64) {
		if err := out.stream.Encode(map[string]any{"type": "progress", "loaded": loaded, "total": total}); err == nil {
			_ = rc.Flush()
		}
	}
	return out
}

func (out *uploadResponse) fail(status int, code, message string) {
	if out.stream == nil {
		writeJSON(out.w, status, map[string]string{"code": code, "message": message})
		return
	}
	// A flushed progress record has already committed HTTP 200.
	_ = out.stream.Encode(map[string]any{"type": "error", "status": status, "code": code, "message": message})
}

func (out *uploadResponse) done(field string, value any) {
	if out.stream != nil {
		_ = out.stream.Encode(map[string]any{"type": "done", field: value})
		return
	}
	// The original avatar endpoint returns the user directly.
	if field == "user" {
		writeJSON(out.w, http.StatusOK, value)
		return
	}
	writeJSON(out.w, http.StatusOK, map[string]any{field: value})
}
