package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

var (
	versionPattern = regexp.MustCompile(`^[0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9}$`)
	digestPattern  = regexp.MustCompile(`^[a-f0-9]{64}$`)
	moveFileEx     = syscall.NewLazyDLL("kernel32.dll").NewProc("MoveFileExW")
)

func newerVersion(candidate, current string) bool {
	if !versionPattern.MatchString(candidate) || !versionPattern.MatchString(current) {
		return false
	}
	previous := strings.Split(current, ".")
	for index, part := range strings.Split(candidate, ".") {
		nextNumber, _ := strconv.Atoi(part)
		oldNumber, _ := strconv.Atoi(previous[index])
		if nextNumber != oldNumber {
			return nextNumber > oldNumber
		}
	}
	return false
}

func standaloneDirectory(path string, create bool) error {
	if create {
		if err := os.Mkdir(path, 0700); err != nil && !errors.Is(err, os.ErrExist) {
			return err
		}
	}
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("不是可用的便携目录：%s", path)
	}
	return nil
}

func regularFile(path string, missingOK bool) error {
	info, err := os.Lstat(path)
	if missingOK && errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("不是普通文件：%s", path)
	}
	return nil
}

func openVerifiedInput(path string) (*os.File, error) {
	if err := regularFile(path, false); err != nil {
		return nil, err
	}
	name, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	// Keep the same file handle from checksum verification through extraction,
	// and prevent writes or replacement during that interval.
	handle, err := syscall.CreateFile(name, syscall.GENERIC_READ, syscall.FILE_SHARE_READ, nil,
		syscall.OPEN_EXISTING, syscall.FILE_ATTRIBUTE_NORMAL|syscall.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return nil, err
	}
	file := os.NewFile(uintptr(handle), path)
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		_ = file.Close()
		return nil, fmt.Errorf("无法读取便携安装包：%s", path)
	}
	return file, nil
}

func readJSON(path string, dest any) error {
	if err := regularFile(path, false); err != nil {
		return err
	}
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, 4097))
	if err != nil {
		return err
	}
	if len(data) > 4096 {
		return errors.New("便携更新记录过大。")
	}
	return json.Unmarshal(data, dest)
}

func writeJSON(path string, value any) error {
	if err := regularFile(path, true); err != nil {
		return err
	}
	file, err := os.CreateTemp(filepath.Dir(path), ".record-")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	err = json.NewEncoder(file).Encode(value)
	if err == nil {
		err = file.Sync()
	}
	closeErr := file.Close()
	if err != nil || closeErr != nil {
		return errors.Join(err, closeErr)
	}
	return move(file.Name(), path, 1|8) // REPLACE_EXISTING | WRITE_THROUGH
}

func move(source, target string, flags uintptr) error {
	from, err := syscall.UTF16PtrFromString(source)
	if err != nil {
		return err
	}
	to, err := syscall.UTF16PtrFromString(target)
	if err != nil {
		return err
	}
	// Short retries let Chromium's child processes and antivirus release their handles.
	for attempt := 0; ; attempt++ {
		result, _, callErr := moveFileEx.Call(uintptr(unsafe.Pointer(from)), uintptr(unsafe.Pointer(to)), flags)
		if result != 0 {
			return nil
		}
		if attempt >= 15 || !(errors.Is(callErr, syscall.ERROR_ACCESS_DENIED) || errors.Is(callErr, syscall.Errno(32))) {
			return &os.LinkError{Op: "MoveFileEx", Old: source, New: target, Err: callErr}
		}
		time.Sleep(200 * time.Millisecond)
	}
}

func copyDataFile(source, target string, mode os.FileMode) error {
	input, err := os.Open(source)
	if err != nil {
		return err
	}
	defer input.Close()
	output, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_EXCL, mode.Perm())
	if err != nil {
		return err
	}
	_, err = io.Copy(output, input)
	if err == nil {
		err = output.Sync()
	}
	return errors.Join(err, output.Close())
}
