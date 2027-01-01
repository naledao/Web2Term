package config

import (
	"strings"
	"testing"
)

func TestStandaloneEnvironment(t *testing.T) {
	t.Setenv("WEB2TERM_ADDR", "127.0.0.1:10088")
	t.Setenv("WEB2TERM_DB_PATH", "custom/devices.db")
	t.Setenv("WEB2TERM_JWT_SECRET", strings.Repeat("x", 32))
	t.Setenv("RELEASE_NOTES_ADMIN_TOKEN", "fixture-admin-token")
	t.Setenv("SMTP_HOST", "smtp.example.invalid")
	t.Setenv("SMTP_USERNAME", "sender@example.invalid")
	t.Setenv("SMTP_PASSWORD", "fixture")
	t.Setenv("SMTP_FROM", "")
	c, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if c.Addr != "127.0.0.1:10088" || c.DBPath != "custom/devices.db" || c.SMTP.From != c.SMTP.Username || c.ReleaseNotesAdminToken != "fixture-admin-token" {
		t.Fatal("environment not applied")
	}
}

func TestReleaseNotesAdminTokenValidation(t *testing.T) {
	c := Config{Addr: ":10088", DBPath: "data/backend.db", JWTSecret: strings.Repeat("x", 32)}
	if err := c.Validate(); err != nil {
		t.Fatal(err)
	}
	c.ReleaseNotesAdminToken = "fixture-token"
	if err := c.Validate(); err != nil {
		t.Fatal(err)
	}
	for _, token := range []string{" token", "token\n", "\t"} {
		c.ReleaseNotesAdminToken = token
		if err := c.Validate(); err == nil {
			t.Fatal("accepted whitespace around an admin token")
		}
	}
}

func TestRejectsWeakSecretAndPlaintextMail(t *testing.T) {
	c := Config{Addr: ":10088", DBPath: "data/backend.db"}
	if c.Validate() == nil {
		t.Fatal("missing JWT secret was accepted")
	}
	c.JWTSecret = strings.Repeat("x", 32)
	c.SMTP = SMTP{Host: "smtp.example.invalid", Port: "465", Username: "sender@example.invalid", Password: "fixture", From: "sender@example.invalid", Mode: "none"}
	if c.Validate() == nil {
		t.Fatal("plaintext SMTP was accepted")
	}
	c.SMTP.Mode = "tls"
	if err := c.Validate(); err != nil {
		t.Fatal(err)
	}
}

func TestFileServiceEnvironmentAndValidation(t *testing.T) {
	t.Setenv("WEB2TERM_JWT_SECRET", strings.Repeat("x", 32))
	t.Setenv("FILE_SERVICE_UPLOAD_URL", "")
	t.Setenv("FILE_SERVICE_AUTH_TOKEN", "")
	t.Setenv("API_AUTH_TOKEN", "fallback-token")
	t.Setenv("FILE_SERVICE_BUCKET", "web2term-uploads")
	c, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if c.FileService.UploadURL != DefaultFileServiceUploadURL {
		t.Fatalf("expected default upload URL, got %q", c.FileService.UploadURL)
	}
	if c.FileService.AuthToken != "fallback-token" || !c.FileService.Enabled() {
		t.Fatalf("expected API_AUTH_TOKEN fallback, got %q", c.FileService.AuthToken)
	}
	if c.FileService.Bucket != "web2term-uploads" {
		t.Fatalf("expected bucket to be applied, got %q", c.FileService.Bucket)
	}

	t.Setenv("FILE_SERVICE_AUTH_TOKEN", "primary-token")
	t.Setenv("FILE_SERVICE_UPLOAD_URL", "http://127.0.0.1:8088/api/files/upload")
	c, err = Load()
	if err != nil {
		t.Fatal(err)
	}
	if c.FileService.AuthToken != "primary-token" {
		t.Fatalf("expected FILE_SERVICE_AUTH_TOKEN to take precedence, got %q", c.FileService.AuthToken)
	}
	if c.FileService.UploadURL != "http://127.0.0.1:8088/api/files/upload" {
		t.Fatalf("expected custom upload URL, got %q", c.FileService.UploadURL)
	}

	for _, invalid := range []FileService{
		{UploadURL: DefaultFileServiceUploadURL, AuthToken: " token"},
		{UploadURL: DefaultFileServiceUploadURL, AuthToken: "tok\nen"},
		{UploadURL: "", AuthToken: "valid-token"},
		{UploadURL: "ftp://example.invalid/upload", AuthToken: "valid-token"},
		{UploadURL: "https://user:pass@example.invalid/upload", AuthToken: "valid-token"},
		{UploadURL: "https://example.invalid/upload?a=1", AuthToken: "valid-token"},
		{UploadURL: DefaultFileServiceUploadURL, AuthToken: "valid-token", Bucket: "ab"},
		{UploadURL: DefaultFileServiceUploadURL, AuthToken: "valid-token", Bucket: "BadBucket"},
		{UploadURL: DefaultFileServiceUploadURL, AuthToken: "valid-token", Bucket: "-bad"},
		{UploadURL: DefaultFileServiceUploadURL, AuthToken: "valid-token", Bucket: "bad..bucket"},
	} {
		if err := invalid.Validate(); err == nil {
			t.Fatalf("expected FileService %+v to fail validation", invalid)
		}
	}
}
