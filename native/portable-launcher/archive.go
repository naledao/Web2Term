package main

import (
	"archive/zip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

const maxUnpackedSize = 8 << 30

func (l launcher) stageArchive(request updateRequest) error {
	archivePath := filepath.Join(l.update, "download.zip")
	archive, err := openVerifiedInput(archivePath)
	if err != nil {
		return err
	}
	defer os.Remove(archivePath)
	defer archive.Close()
	info, err := archive.Stat()
	if err != nil {
		return err
	}
	hash := sha256.New()
	if read, err := io.Copy(hash, io.LimitReader(archive, request.Size+1)); err != nil ||
		info.Size() != request.Size || read != request.Size || hex.EncodeToString(hash.Sum(nil)) != request.SHA256 {
		return errors.New("便携安装包的长度或 SHA-256 校验失败。")
	}
	contents, err := zip.NewReader(archive, info.Size())
	if err != nil {
		return err
	}
	stage := filepath.Join(l.update, "unpack")
	if err := os.RemoveAll(stage); err != nil {
		return err
	}
	if err := os.Mkdir(stage, 0700); err != nil {
		return err
	}
	defer os.RemoveAll(stage)
	if err := unpackVersion(contents, request.Version, stage); err != nil {
		return err
	}
	destination := filepath.Join(l.apps, request.Version)
	// Any same-version directory here is a candidate from an interrupted attempt.
	if err := os.RemoveAll(destination); err != nil {
		return err
	}
	return move(stage, destination, 8)
}

func unpackVersion(archive *zip.Reader, version, stage string) error {
	if len(archive.File) > 30000 {
		return errors.New("便携安装包的文件数过多。")
	}
	prefix := "Web2Term/App/" + version + "/"
	seen := make(map[string]bool)
	var unpacked uint64
	var manifest versionManifest
	for _, entry := range archive.File {
		name := entry.Name
		mode := entry.Mode()
		if name == "Web2Term/" || name == "Web2Term/App/" || name == prefix {
			if !mode.IsDir() {
				return errors.New("便携安装包目录格式无效。")
			}
			continue
		}
		if name == "Web2Term/Web2Term.exe" && mode.IsRegular() {
			continue // The original launcher stays at the workspace root.
		}
		if name == "Web2Term/App/current.json" && mode.IsRegular() && manifest.Format == 0 && entry.UncompressedSize64 <= 4096 {
			input, err := entry.Open()
			if err != nil {
				return err
			}
			data, readErr := io.ReadAll(io.LimitReader(input, 4097))
			_ = input.Close()
			if readErr != nil || len(data) > 4096 || json.Unmarshal(data, &manifest) != nil || manifest.Format != 1 || manifest.Version != version {
				return errors.New("便携安装包的版本或目录格式不匹配。")
			}
			continue
		}
		relative := strings.TrimSuffix(strings.TrimPrefix(name, prefix), "/")
		key := strings.ToLower(relative)
		if !strings.HasPrefix(name, prefix) || !safeRelativePath(relative) || seen[key] || (!mode.IsDir() && !mode.IsRegular()) {
			return fmt.Errorf("便携安装包包含无效的文件路径：%s", name)
		}
		seen[key] = true
		if entry.UncompressedSize64 > maxUnpackedSize-unpacked {
			return errors.New("便携安装包的解压大小超出限制。")
		}
		unpacked += entry.UncompressedSize64
		if err := unpackEntry(entry, filepath.Join(stage, filepath.FromSlash(relative))); err != nil {
			return err
		}
	}
	if manifest.Format != 1 || !seen["web2term.exe"] || !seen["resources/app.asar"] {
		return errors.New("新版 ZIP 缺少程序文件或便携版版本记录。")
	}
	if err := regularFile(filepath.Join(stage, "Web2Term.exe"), false); err != nil {
		return err
	}
	return regularFile(filepath.Join(stage, "resources", "app.asar"), false)
}

func safeRelativePath(path string) bool {
	for _, component := range strings.Split(path, "/") {
		if component == "" || component == "." || component == ".." || strings.HasSuffix(component, ".") ||
			strings.HasSuffix(component, " ") || strings.ContainsAny(component, "\\:<>\"|?*\x00") || !filepath.IsLocal(component) {
			return false
		}
	}
	return true
}

func unpackEntry(entry *zip.File, target string) error {
	if entry.Mode().IsDir() {
		return os.MkdirAll(target, 0700)
	}
	if err := os.MkdirAll(filepath.Dir(target), 0700); err != nil {
		return err
	}
	input, err := entry.Open()
	if err != nil {
		return err
	}
	defer input.Close()
	output, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	written, err := io.Copy(output, io.LimitReader(input, int64(entry.UncompressedSize64)+1))
	if err == nil && written != int64(entry.UncompressedSize64) {
		err = errors.New("便携安装包中有文件长度不符。")
	}
	if err == nil {
		err = output.Sync()
	}
	return errors.Join(err, output.Close())
}
