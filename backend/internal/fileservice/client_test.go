package fileservice

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"web2term/backend/internal/config"
)

func TestUploadBatchSuccess(t *testing.T) {
	const testToken = "test-file-service-token"
	var gotAuth, gotBucket, gotPrefix string
	type receivedFile struct {
		name        string
		contentType string
		body        string
	}
	var gotFiles []receivedFile

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			t.Errorf("expected POST, got %s", r.Method)
		}
		gotAuth = r.Header.Get("Authorization")
		reader, err := r.MultipartReader()
		if err != nil {
			t.Fatalf("MultipartReader: %v", err)
		}
		for {
			part, err := reader.NextPart()
			if errors.Is(err, io.EOF) {
				break
			}
			if err != nil {
				t.Fatalf("NextPart: %v", err)
			}
			data, err := io.ReadAll(part)
			if err != nil {
				t.Fatalf("ReadAll: %v", err)
			}
			switch part.FormName() {
			case "bucket":
				gotBucket = string(data)
			case "prefix":
				gotPrefix = string(data)
			case "files":
				gotFiles = append(gotFiles, receivedFile{
					name:        part.FileName(),
					contentType: part.Header.Get("Content-Type"),
					body:        string(data),
				})
			}
		}
		w.Header().Set("Content-Type", "application/json; charset=UTF-8")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"urls": []string{
				"https://frp.kangnasi.xyz:51493/minio/custom-bucket/feedback/2027/a.png",
				"https://frp.kangnasi.xyz:51493/minio/custom-bucket/feedback/2027/b.txt",
			},
		})
	}))
	defer srv.Close()

	client, err := New(config.FileService{
		UploadURL: srv.URL,
		AuthToken: testToken,
		Bucket:    "default-bucket",
	}, WithHTTPClient(srv.Client()))
	if err != nil {
		t.Fatal(err)
	}

	urls, err := client.Upload(context.Background(), []File{
		NewBytesFile(`C:\tmp\a.png`, "image/png", []byte("png-bytes")),
		NewBytesFile("notes/b.txt", "", []byte("hello world")),
	}, UploadOptions{
		Bucket: "custom-bucket",
		Prefix: "/feedback//2027/",
	})
	if err != nil {
		t.Fatal(err)
	}
	if gotAuth != "Bearer "+testToken {
		t.Fatalf("unexpected Authorization header: %q", gotAuth)
	}
	if gotBucket != "custom-bucket" {
		t.Fatalf("unexpected bucket: %q", gotBucket)
	}
	if gotPrefix != "feedback/2027" {
		t.Fatalf("unexpected normalized prefix: %q", gotPrefix)
	}
	if len(gotFiles) != 2 {
		t.Fatalf("expected 2 uploaded files, got %d", len(gotFiles))
	}
	if gotFiles[0].name != "a.png" || gotFiles[0].contentType != "image/png" || gotFiles[0].body != "png-bytes" {
		t.Fatalf("unexpected first file: %+v", gotFiles[0])
	}
	if gotFiles[1].name != "b.txt" || !strings.HasPrefix(gotFiles[1].contentType, "text/plain") || gotFiles[1].body != "hello world" {
		t.Fatalf("unexpected second file: %+v", gotFiles[1])
	}
	if len(urls) != 2 || urls[0] != "https://frp.kangnasi.xyz:51493/minio/custom-bucket/feedback/2027/a.png" {
		t.Fatalf("unexpected urls: %+v", urls)
	}
}

func TestUploadOneUsesConfiguredDefaultBucket(t *testing.T) {
	var gotBucket string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseMultipartForm(1 << 20); err != nil {
			t.Fatal(err)
		}
		gotBucket = r.FormValue("bucket")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"urls": []string{"https://example.invalid/minio/web2term/2027/01/01/id.txt"},
		})
	}))
	defer srv.Close()

	client, err := New(config.FileService{
		UploadURL: srv.URL,
		AuthToken: "token",
		Bucket:    "web2term",
	}, WithHTTPClient(srv.Client()))
	if err != nil {
		t.Fatal(err)
	}
	u, err := client.UploadOne(context.Background(), NewBytesFile("hello.txt", "text/plain", []byte("hi")), UploadOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if gotBucket != "web2term" {
		t.Fatalf("expected default bucket web2term, got %q", gotBucket)
	}
	if u != "https://example.invalid/minio/web2term/2027/01/01/id.txt" {
		t.Fatalf("unexpected url: %q", u)
	}
}

type slowUploadSink struct{}

func (slowUploadSink) Write(p []byte) (int, error) {
	time.Sleep(100 * time.Millisecond) // virtual time inside synctest
	return len(p), nil
}

func TestUploadReportsProgress(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		files, total, err := prepareFiles([]File{
			NewBytesFile("a.bin", "", []byte("abc")),
			NewBytesFile("b.bin", "", []byte("defgh")),
		})
		if err != nil {
			t.Fatal(err)
		}
		mw := multipart.NewWriter(slowUploadSink{})
		last := int64(-1)
		var intermediate bool
		err = writeMultipart(mw, "bucket", "chat", files, total, func(loaded, size int64) {
			if size != 8 || loaded <= last || loaded > size {
				t.Fatalf("unexpected progress %d/%d after %d bytes", loaded, size, last)
			}
			intermediate = intermediate || (loaded > 0 && loaded < size)
			last = loaded
		})
		if err != nil || !intermediate || last != 8 {
			t.Fatalf("expected intermediate progress and 8 final bytes, got %d, %v", last, err)
		}
	})
}

func TestUploadValidationRejectsBeforeNetworkCall(t *testing.T) {
	called := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called = true
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	client, err := New(config.FileService{
		UploadURL: srv.URL,
		AuthToken: "token",
	}, WithHTTPClient(srv.Client()))
	if err != nil {
		t.Fatal(err)
	}

	validFile := func() File { return NewBytesFile("ok.txt", "text/plain", []byte("ok")) }

	cases := []struct {
		name    string
		files   []File
		opts    UploadOptions
		wantErr error
	}{
		{name: "no files", files: nil, wantErr: ErrInvalidInput},
		{name: "too many files", files: []File{validFile(), validFile(), validFile(), validFile(), validFile(), validFile(), validFile()}, wantErr: ErrInvalidInput},
		{name: "empty file", files: []File{NewBytesFile("empty.txt", "text/plain", nil)}, wantErr: ErrInvalidInput},
		{name: "nil body", files: []File{{Name: "nil.txt"}}, wantErr: ErrInvalidInput},
		{name: "invalid filename", files: []File{NewBytesFile("..", "text/plain", []byte("x"))}, wantErr: ErrInvalidInput},
		{name: "invalid bucket", files: []File{validFile()}, opts: UploadOptions{Bucket: "Bad_Bucket"}, wantErr: ErrInvalidInput},
		{name: "prefix traversal", files: []File{validFile()}, opts: UploadOptions{Prefix: "images/../secret"}, wantErr: ErrInvalidInput},
		{name: "prefix backslash", files: []File{validFile()}, opts: UploadOptions{Prefix: `images\sub`}, wantErr: ErrInvalidInput},
		{name: "size exceeds single limit", files: []File{{Name: "big.bin", Size: MaxFileBytes + 1, Body: bytes.NewReader([]byte("x"))}}, wantErr: ErrPayloadTooLarge},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := client.Upload(context.Background(), tc.files, tc.opts)
			if !errors.Is(err, tc.wantErr) {
				t.Fatalf("expected error matching %v, got %v", tc.wantErr, err)
			}
		})
	}
	if called {
		t.Fatal("upstream server should not have been called for locally invalid requests")
	}
}

func TestUploadUpstreamErrorsAndRedirectProtection(t *testing.T) {
	const secret = "super-secret-token"

	t.Run("401 unauthorized redacts token", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"status":401,"error":"Unauthorized","message":"Missing or invalid API token ` + secret + `"}`))
		}))
		defer srv.Close()

		client, err := New(config.FileService{UploadURL: srv.URL, AuthToken: secret}, WithHTTPClient(srv.Client()))
		if err != nil {
			t.Fatal(err)
		}
		_, err = client.UploadOne(context.Background(), NewBytesFile("a.txt", "", []byte("abc")), UploadOptions{})
		if !errors.Is(err, ErrUnauthorized) {
			t.Fatalf("expected ErrUnauthorized, got %v", err)
		}
		if strings.Contains(err.Error(), secret) {
			t.Fatalf("error leaked secret token: %v", err)
		}
	})

	t.Run("413 payload too large", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusRequestEntityTooLarge)
			_, _ = w.Write([]byte(`{"status":413,"message":"too big"}`))
		}))
		defer srv.Close()

		client, err := New(config.FileService{UploadURL: srv.URL, AuthToken: secret}, WithHTTPClient(srv.Client()))
		if err != nil {
			t.Fatal(err)
		}
		_, err = client.UploadOne(context.Background(), NewBytesFile("a.txt", "", []byte("abc")), UploadOptions{})
		if !errors.Is(err, ErrPayloadTooLarge) {
			t.Fatalf("expected ErrPayloadTooLarge, got %v", err)
		}
	})

	t.Run("does not follow redirects", func(t *testing.T) {
		redirected := false
		target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			redirected = true
			w.WriteHeader(http.StatusOK)
		}))
		defer target.Close()

		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, target.URL, http.StatusTemporaryRedirect)
		}))
		defer srv.Close()

		client, err := New(config.FileService{UploadURL: srv.URL, AuthToken: secret}, WithHTTPClient(srv.Client()))
		if err != nil {
			t.Fatal(err)
		}
		_, err = client.UploadOne(context.Background(), NewBytesFile("a.txt", "", []byte("abc")), UploadOptions{})
		var upErr *UpstreamError
		if !errors.As(err, &upErr) || upErr.StatusCode != http.StatusTemporaryRedirect {
			t.Fatalf("expected 307 UpstreamError, got %v", err)
		}
		if redirected {
			t.Fatal("client followed redirect and could leak Authorization header")
		}
	})

	t.Run("mismatched url count rejected", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_ = json.NewEncoder(w).Encode(map[string]any{"urls": []string{"https://example.invalid/only-one"}})
		}))
		defer srv.Close()

		client, err := New(config.FileService{UploadURL: srv.URL, AuthToken: secret}, WithHTTPClient(srv.Client()))
		if err != nil {
			t.Fatal(err)
		}
		_, err = client.Upload(context.Background(), []File{
			NewBytesFile("a.txt", "", []byte("1")),
			NewBytesFile("b.txt", "", []byte("2")),
		}, UploadOptions{})
		if !errors.Is(err, ErrInvalidResponse) {
			t.Fatalf("expected ErrInvalidResponse, got %v", err)
		}
	})
}

func TestNewNotConfigured(t *testing.T) {
	if _, err := New(config.FileService{}); !errors.Is(err, ErrNotConfigured) {
		t.Fatalf("expected ErrNotConfigured, got %v", err)
	}
	var nilClient *Client
	if _, err := nilClient.UploadOne(context.Background(), NewBytesFile("a.txt", "", []byte("x")), UploadOptions{}); !errors.Is(err, ErrNotConfigured) {
		t.Fatalf("expected ErrNotConfigured for nil client, got %v", err)
	}
}
