package main

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"syscall"
	"time"
	"unsafe"
)

const trialTimeout = 90 * time.Second

type launcher struct {
	root   string
	apps   string
	update string
	lock   syscall.Handle
}

type versionManifest struct {
	Format   int    `json:"format"`
	Version  string `json:"version"`
	Previous string `json:"previous,omitempty"`
}

type updateRequest struct {
	Session string `json:"session"`
	Version string `json:"version"`
	Size    int64  `json:"size"`
	SHA256  string `json:"sha256"`
}

type updateTrial struct {
	Previous string `json:"previous"`
	Version  string `json:"version"`
	Obsolete string `json:"obsolete,omitempty"`
}

func main() {
	if err := runLauncher(); err != nil {
		title, _ := syscall.UTF16PtrFromString("Web2Term 便携版")
		message, _ := syscall.UTF16PtrFromString(err.Error())
		_, _, _ = syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxW").Call(0,
			uintptr(unsafe.Pointer(message)), uintptr(unsafe.Pointer(title)), 0x10)
	}
}

func runLauncher() error {
	executable, err := os.Executable()
	if err != nil {
		return err
	}
	executable, err = filepath.EvalSymlinks(executable)
	if err != nil {
		return err
	}
	root := filepath.Dir(executable)
	apps := filepath.Join(root, "App")
	if err := standaloneDirectory(apps, false); err != nil {
		return err
	}
	update := filepath.Join(apps, ".update")
	if err := standaloneDirectory(update, true); err != nil {
		return err
	}
	lock, err := lockLauncher(filepath.Join(update, "launcher.lock"))
	if err != nil {
		if errors.Is(err, syscall.Errno(32)) {
			return errors.New("这个便携工作区正在运行或更新，请使用已打开的 Web2Term。")
		}
		return err
	}
	defer syscall.CloseHandle(lock)
	return (launcher{root: root, apps: apps, update: update, lock: lock}).run()
}

func lockLauncher(path string) (syscall.Handle, error) {
	if err := regularFile(path, true); err != nil {
		return syscall.InvalidHandle, err
	}
	name, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return syscall.InvalidHandle, err
	}
	// Keep the exclusive handle alive in the app as well. A second launcher cannot
	// recover or alter the workspace while an orphaned app is still shutting down.
	attributes := syscall.SecurityAttributes{Length: uint32(unsafe.Sizeof(syscall.SecurityAttributes{})), InheritHandle: 1}
	return syscall.CreateFile(name, syscall.GENERIC_READ|syscall.GENERIC_WRITE, 0, &attributes,
		syscall.OPEN_ALWAYS, syscall.FILE_ATTRIBUTE_NORMAL|syscall.FILE_FLAG_OPEN_REPARSE_POINT, 0)
}

func (l launcher) run() error {
	var current versionManifest
	if err := readJSON(filepath.Join(l.apps, "current.json"), &current); err != nil {
		return err
	}
	if current.Format != 1 || !versionPattern.MatchString(current.Version) {
		return errors.New("无法识别便携版程序目录里的当前版本。")
	}
	notice, err := l.recoverTrial(current.Version)
	if err != nil {
		return err
	}
	var running *launchProcess
	args := os.Args[1:]
	for {
		if running == nil {
			running, err = l.start(current.Version, args, false, notice)
			if err != nil {
				return err
			}
		}
		notice, args = "", nil
		if err := <-running.exited; err != nil {
			return fmt.Errorf("Web2Term 退出异常：%w", err)
		}
		session := running.session
		running = nil
		var request updateRequest
		pending := filepath.Join(l.update, "pending.json")
		err = readJSON(pending, &request)
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		if err := os.Remove(pending); err != nil {
			return err
		}
		if request.Session != session {
			return nil
		}
		if request.Version == "" { // Restart requested by the installed-workspace import flow.
			continue
		}
		previous := current.Version
		running, err = l.applyUpdate(current, request)
		if err != nil {
			if _, recoveryErr := l.recoverTrial(previous); recoveryErr != nil {
				return fmt.Errorf("更新失败，工作区回退尚未完成：%w", recoveryErr)
			}
			notice = fmt.Sprintf("更新到 %s 失败，已恢复 %s。\n%s", request.Version, previous, err)
			continue
		}
		current.Previous, current.Version = previous, request.Version
	}
}

type launchProcess struct {
	process *os.Process
	session string
	exited  chan error
}

func (l launcher) start(version string, args []string, trial bool, notice string) (*launchProcess, error) {
	if !versionPattern.MatchString(version) {
		return nil, errors.New("无效的便携版版本号。")
	}
	dir := filepath.Join(l.apps, version)
	if err := standaloneDirectory(dir, false); err != nil {
		return nil, err
	}
	executable := filepath.Join(dir, "Web2Term.exe")
	if err := regularFile(executable, false); err != nil {
		return nil, err
	}
	var token [16]byte
	if _, err := rand.Read(token[:]); err != nil {
		return nil, err
	}
	session := hex.EncodeToString(token[:])
	cmd := exec.Command(executable, args...)
	cmd.Dir = l.root
	cmd.Env = append(os.Environ(), "WEB2TERM_PORTABLE_SESSION="+session,
		"WEB2TERM_PORTABLE_TRIAL="+strconv.FormatBool(trial), "WEB2TERM_PORTABLE_NOTICE="+notice)
	cmd.SysProcAttr = &syscall.SysProcAttr{AdditionalInheritedHandles: []syscall.Handle{l.lock}}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	process := &launchProcess{process: cmd.Process, session: session, exited: make(chan error, 1)}
	go func() { process.exited <- cmd.Wait() }()
	return process, nil
}

func (l launcher) applyUpdate(current versionManifest, request updateRequest) (*launchProcess, error) {
	if !newerVersion(request.Version, current.Version) || request.Size <= 0 || request.Size > maxUnpackedSize || !digestPattern.MatchString(request.SHA256) {
		return nil, errors.New("更新版本或 ZIP 校验信息无效。")
	}
	// The previous and candidate program versions live in separate directories.
	if err := l.stageArchive(request); err != nil {
		return nil, err
	}
	if err := l.snapshotData(); err != nil {
		return nil, err
	}
	trial := updateTrial{Previous: current.Version, Version: request.Version, Obsolete: current.Previous}
	if err := writeJSON(filepath.Join(l.update, "trial.json"), trial); err != nil {
		return nil, err
	}
	candidate, err := l.start(request.Version, nil, true, "")
	if err != nil {
		return nil, err
	}
	if err := l.acceptTrial(candidate, versionManifest{Format: 1, Version: trial.Version, Previous: trial.Previous}); err != nil {
		return nil, err
	}
	// The durable current pointer is also the acknowledgement that allows the app
	// to expose the workspace and resume tasks. Cleanup can be retried next time.
	_, _ = l.recoverTrial(request.Version)
	return candidate, nil
}

func (l launcher) acceptTrial(candidate *launchProcess, manifest versionManifest) error {
	ready := filepath.Join(l.update, "ready-"+candidate.session)
	defer os.Remove(ready)
	deadline := time.NewTimer(trialTimeout)
	defer deadline.Stop()
	poll := time.NewTicker(100 * time.Millisecond)
	defer poll.Stop()
	for {
		select {
		case <-candidate.exited:
			return errors.New("新版在完成启动检查前已退出。")
		case <-deadline.C:
			_ = candidate.process.Kill()
			<-candidate.exited
			return errors.New("新版启动检查超时。")
		case <-poll.C:
			if err := regularFile(ready, false); errors.Is(err, os.ErrNotExist) {
				continue
			} else if err != nil {
				_ = candidate.process.Kill()
				<-candidate.exited
				return err
			}
			select {
			case <-candidate.exited:
				return errors.New("新版在更新确认前已退出。")
			default:
			}
			if err := writeJSON(filepath.Join(l.apps, "current.json"), manifest); err != nil {
				_ = candidate.process.Kill()
				<-candidate.exited
				return err
			}
			return nil
		}
	}
}
