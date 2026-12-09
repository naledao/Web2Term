package main

import (
	"archive/zip"
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func TestRestoreInterruptedTrial(t *testing.T) {
	for _, interrupted := range []bool{false, true} {
		root := t.TempDir()
		apps := filepath.Join(root, "App")
		l := launcher{root: root, apps: apps, update: filepath.Join(apps, ".update")}
		data := filepath.Join(root, "Data")
		projects := filepath.Join(root, "Projects")
		for _, dir := range []string{l.update, data, projects} {
			if err := os.MkdirAll(dir, 0700); err != nil {
				t.Fatal(err)
			}
		}
		shared := filepath.Join(data, "conversations.db")
		project := filepath.Join(projects, "user.txt")
		writeFixture(t, shared, "before update")
		writeFixture(t, project, "original project")
		if err := l.snapshotData(); err != nil {
			t.Fatal(err)
		}
		trial := updateTrial{Previous: "0.1.261", Version: "0.1.262"}
		if err := writeJSON(filepath.Join(l.update, "trial.json"), trial); err != nil {
			t.Fatal(err)
		}
		writeFixture(t, shared, "failed migration")
		if interrupted {
			if err := os.Rename(data, filepath.Join(l.update, "failed-data")); err != nil {
				t.Fatal(err)
			}
		}
		if notice, err := l.recoverTrial(trial.Previous); err != nil || notice == "" {
			t.Fatalf("recovery returned %q, %v", notice, err)
		}
		for path, expected := range map[string]string{shared: "before update", project: "original project"} {
			content, err := os.ReadFile(path)
			if err != nil || string(content) != expected {
				t.Fatalf("%s = %q, %v", path, content, err)
			}
		}
	}
}

func TestPortableArchiveKeepsWorkspaceOutsideTheProgramPayload(t *testing.T) {
	for _, unexpected := range []string{"", "Web2Term/Data/workspace.json", "Web2Term/App/0.1.262/../outside.exe"} {
		var buffer bytes.Buffer
		writer := zip.NewWriter(&buffer)
		files := map[string]string{
			"Web2Term/Web2Term.exe":                   "launcher",
			"Web2Term/App/current.json":               `{"format":1,"version":"0.1.262"}`,
			"Web2Term/App/0.1.262/Web2Term.exe":       "new app",
			"Web2Term/App/0.1.262/resources/app.asar": "resource",
		}
		if unexpected != "" {
			files[unexpected] = "unexpected"
		}
		for path, content := range files {
			entry, err := writer.Create(path)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := entry.Write([]byte(content)); err != nil {
				t.Fatal(err)
			}
		}
		if err := writer.Close(); err != nil {
			t.Fatal(err)
		}
		archive, err := zip.NewReader(bytes.NewReader(buffer.Bytes()), int64(buffer.Len()))
		if err != nil {
			t.Fatal(err)
		}
		stage := t.TempDir()
		if err := unpackVersion(archive, "0.1.262", stage); (err == nil) != (unexpected == "") {
			t.Fatalf("unpacking with unexpected entry %q: %v", unexpected, err)
		}
	}
}

func writeFixture(t *testing.T, path, data string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(data), 0600); err != nil {
		t.Fatal(err)
	}
}
