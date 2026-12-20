package httpapi

import (
	"bytes"
	"embed"
	"encoding/base64"
	"net/http"
	"strings"
)

const adminWebCSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

//go:embed admin_web/index.html admin_web/styles.css admin_web/brand-icon.png admin_web/core.js admin_web/overview.js admin_web/feedback.js admin_web/release-notes.js admin_web/users.js admin_web/machines.js admin_web/online-machines.js admin_web/deepseek-model.js admin_web/app.js
var adminWebFS embed.FS

var adminWebJSFiles = []string{
	"admin_web/core.js",
	"admin_web/overview.js",
	"admin_web/feedback.js",
	"admin_web/release-notes.js",
	"admin_web/users.js",
	"admin_web/machines.js",
	"admin_web/online-machines.js",
	"admin_web/deepseek-model.js",
	"admin_web/app.js",
}

var adminConsoleHTML = buildAdminConsoleHTML()

func buildAdminConsoleHTML() []byte {
	htmlBytes, err := adminWebFS.ReadFile("admin_web/index.html")
	if err != nil {
		panic("admin_web/index.html missing: " + err.Error())
	}
	cssBytes, err := adminWebFS.ReadFile("admin_web/styles.css")
	if err != nil {
		panic("admin_web/styles.css missing: " + err.Error())
	}
	if strings.Contains(strings.ToLower(string(cssBytes)), "</style") {
		panic("admin_web/styles.css contains forbidden </style sequence")
	}
	iconBytes, err := adminWebFS.ReadFile("admin_web/brand-icon.png")
	if err != nil {
		panic("admin_web/brand-icon.png missing: " + err.Error())
	}
	iconDataURI := []byte("data:image/png;base64," + base64.StdEncoding.EncodeToString(iconBytes))
	const iconMarker = "__BRAND_ICON_DATA_URI__"
	if bytes.Count(cssBytes, []byte(iconMarker)) == 0 {
		panic("admin_web/styles.css missing brand icon placeholder")
	}
	cssBytes = bytes.ReplaceAll(cssBytes, []byte(iconMarker), iconDataURI)

	var jsBuf bytes.Buffer
	jsBuf.WriteString("(function () {\n'use strict';\n")
	for _, name := range adminWebJSFiles {
		chunk, readErr := adminWebFS.ReadFile(name)
		if readErr != nil {
			panic(name + " missing: " + readErr.Error())
		}
		if strings.Contains(strings.ToLower(string(chunk)), "</script") {
			panic(name + " contains forbidden </script sequence")
		}
		jsBuf.WriteString("\n/* --- " + name + " --- */\n")
		jsBuf.Write(chunk)
		jsBuf.WriteByte('\n')
	}
	jsBuf.WriteString("})();\n")

	const cssMarker = "/*__ADMIN_CSS__*/"
	const jsMarker = "/*__ADMIN_JS__*/"
	if bytes.Count(htmlBytes, []byte(cssMarker)) != 1 {
		panic("admin_web/index.html must contain exactly one CSS placeholder")
	}
	if bytes.Count(htmlBytes, []byte(jsMarker)) != 1 {
		panic("admin_web/index.html must contain exactly one JS placeholder")
	}
	out := bytes.Replace(htmlBytes, []byte(cssMarker), cssBytes, 1)
	out = bytes.Replace(out, []byte(jsMarker), jsBuf.Bytes(), 1)
	out = bytes.ReplaceAll(out, []byte(iconMarker), iconDataURI)
	return out
}

func (s *Server) registerAdminWebRoutes(mux *http.ServeMux) {
	paths := []string{
		"GET /admin",
		"GET /admin/{$}",
		"GET /admin/overview",
		"GET /admin/feedback",
		"GET /admin/release-notes",
		"GET /admin/users",
		"GET /admin/machines",
		"GET /admin/online-machines",
		"GET /admin/deepseek-model",
	}
	for _, pattern := range paths {
		mux.HandleFunc(pattern, s.adminConsolePage)
	}
}

func (s *Server) adminConsolePage(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Content-Security-Policy", adminWebCSP)
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(adminConsoleHTML)
}
