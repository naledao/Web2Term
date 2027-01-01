package config

import (
	"errors"
	"net"
	"net/mail"
	"net/url"
	"os"
	"strconv"
	"strings"
	"unicode"
)

const DefaultFileServiceUploadURL = "https://frp.kangnasi.xyz:51493/file-service/api/files/upload"

type Config struct {
	Addr, DBPath, JWTSecret string
	ReleaseNotesAdminToken  string
	SMTP                    SMTP
	FileService             FileService
}

type SMTP struct {
	Host, Port, Username, Password, From, Mode string
}

type FileService struct {
	UploadURL string
	AuthToken string
	Bucket    string
}

func (f FileService) Enabled() bool {
	return f.AuthToken != ""
}

func Load() (Config, error) {
	c := Config{
		Addr:        ":10088",
		DBPath:      "data/web2term.db",
		SMTP:        SMTP{Port: "465", Mode: "tls"},
		FileService: FileService{UploadURL: DefaultFileServiceUploadURL},
	}
	for name, target := range map[string]*string{
		"WEB2TERM_ADDR": &c.Addr, "WEB2TERM_DB_PATH": &c.DBPath, "WEB2TERM_JWT_SECRET": &c.JWTSecret,
		"RELEASE_NOTES_ADMIN_TOKEN": &c.ReleaseNotesAdminToken,
		"SMTP_HOST":                 &c.SMTP.Host, "SMTP_PORT": &c.SMTP.Port, "SMTP_USERNAME": &c.SMTP.Username,
		"SMTP_PASSWORD": &c.SMTP.Password, "SMTP_FROM": &c.SMTP.From, "SMTP_MODE": &c.SMTP.Mode,
		"FILE_SERVICE_UPLOAD_URL": &c.FileService.UploadURL,
		"FILE_SERVICE_AUTH_TOKEN": &c.FileService.AuthToken,
		"FILE_SERVICE_BUCKET":     &c.FileService.Bucket,
	} {
		if value, ok := os.LookupEnv(name); ok {
			*target = value
		}
	}
	if c.SMTP.From == "" {
		c.SMTP.From = c.SMTP.Username
	}
	if c.FileService.AuthToken == "" {
		if value, ok := os.LookupEnv("API_AUTH_TOKEN"); ok {
			c.FileService.AuthToken = value
		}
	}
	if c.FileService.UploadURL == "" {
		c.FileService.UploadURL = DefaultFileServiceUploadURL
	}
	return c, c.Validate()
}

func (c Config) Validate() error {
	_, port, err := net.SplitHostPort(c.Addr)
	if err != nil {
		return errors.New("WEB2TERM_ADDR must be host:port, for example :10088")
	}
	p, err := strconv.Atoi(port)
	if err != nil || p < 1 || p > 65535 {
		return errors.New("invalid WEB2TERM_ADDR port")
	}
	if strings.TrimSpace(c.DBPath) == "" || c.DBPath == ":memory:" || strings.HasPrefix(c.DBPath, "file:") {
		return errors.New("WEB2TERM_DB_PATH must be a persistent filesystem path")
	}
	if len(c.JWTSecret) < 32 {
		return errors.New("WEB2TERM_JWT_SECRET must contain at least 32 bytes of random secret data")
	}
	if strings.TrimSpace(c.ReleaseNotesAdminToken) != c.ReleaseNotesAdminToken {
		return errors.New("RELEASE_NOTES_ADMIN_TOKEN must not contain leading or trailing whitespace")
	}
	if err := c.FileService.Validate(); err != nil {
		return err
	}
	if c.SMTP.Host == "" && c.SMTP.Username == "" && c.SMTP.Password == "" && c.SMTP.From == "" {
		return nil
	}
	if c.SMTP.Host == "" || strings.ContainsAny(c.SMTP.Host, "\r\n /:") || c.SMTP.Username == "" || c.SMTP.Password == "" {
		return errors.New("SMTP_HOST, SMTP_USERNAME and SMTP_PASSWORD must be set together")
	}
	from, err := mail.ParseAddress(c.SMTP.From)
	if err != nil || from.Address != c.SMTP.From || strings.ContainsAny(c.SMTP.From, "\r\n") {
		return errors.New("SMTP_FROM must be a plain email address")
	}
	p, err = strconv.Atoi(c.SMTP.Port)
	if err != nil || p < 1 || p > 65535 {
		return errors.New("invalid SMTP_PORT")
	}
	if c.SMTP.Mode != "tls" && c.SMTP.Mode != "starttls" {
		return errors.New("SMTP_MODE must be tls or starttls")
	}
	return nil
}

func (f FileService) Validate() error {
	if strings.TrimSpace(f.AuthToken) != f.AuthToken || strings.IndexFunc(f.AuthToken, unicode.IsControl) != -1 {
		return errors.New("FILE_SERVICE_AUTH_TOKEN must not contain leading/trailing whitespace or control characters")
	}
	if f.AuthToken != "" && f.UploadURL == "" {
		return errors.New("FILE_SERVICE_UPLOAD_URL must be set when FILE_SERVICE_AUTH_TOKEN is configured")
	}
	if f.UploadURL != "" {
		if err := validateHTTPURL(f.UploadURL); err != nil {
			return err
		}
	}
	if f.Bucket != "" && !ValidFileServiceBucket(f.Bucket) {
		return errors.New("FILE_SERVICE_BUCKET must be a valid S3 bucket name (3-63 lowercase letters, digits, '.' or '-')")
	}
	return nil
}

func validateHTTPURL(raw string) error {
	if strings.TrimSpace(raw) != raw || strings.IndexFunc(raw, unicode.IsControl) != -1 {
		return errors.New("FILE_SERVICE_UPLOAD_URL must not contain leading/trailing whitespace or control characters")
	}
	parsed, err := url.Parse(raw)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" || parsed.Hostname() == "" {
		return errors.New("FILE_SERVICE_UPLOAD_URL must be a valid http or https URL")
	}
	if parsed.User != nil {
		return errors.New("FILE_SERVICE_UPLOAD_URL must not contain userinfo")
	}
	if parsed.RawQuery != "" || parsed.Fragment != "" {
		return errors.New("FILE_SERVICE_UPLOAD_URL must not contain query parameters or fragments")
	}
	return nil
}

// ValidFileServiceBucket checks S3 bucket naming rules: 3-63 chars of [a-z0-9.-],
// starting and ending with [a-z0-9], without consecutive dots.
func ValidFileServiceBucket(name string) bool {
	if len(name) < 3 || len(name) > 63 || strings.Contains(name, "..") {
		return false
	}
	isAlphaNum := func(b byte) bool {
		return (b >= 'a' && b <= 'z') || (b >= '0' && b <= '9')
	}
	if !isAlphaNum(name[0]) || !isAlphaNum(name[len(name)-1]) {
		return false
	}
	for i := 1; i < len(name)-1; i++ {
		b := name[i]
		if !isAlphaNum(b) && b != '.' && b != '-' {
			return false
		}
	}
	return true
}
