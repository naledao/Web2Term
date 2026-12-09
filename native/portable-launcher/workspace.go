package main

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
)

func (l launcher) snapshotData() error {
	data := filepath.Join(l.root, "Data")
	if err := standaloneDirectory(data, false); err != nil {
		return err
	}
	stage := filepath.Join(l.update, "backup.new")
	backup := filepath.Join(l.update, "backup")
	for _, path := range []string{stage, backup} {
		if err := os.RemoveAll(path); err != nil {
			return err
		}
	}
	if err := filepath.WalkDir(data, func(source string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		relative, err := filepath.Rel(data, source)
		if err != nil {
			return err
		}
		target := filepath.Join(stage, relative)
		if entry.IsDir() {
			return os.Mkdir(target, 0700)
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			return fmt.Errorf("工作区包含无法备份的特殊文件：%s", source)
		}
		return copyDataFile(source, target, info.Mode())
	}); err != nil {
		_ = os.RemoveAll(stage)
		return fmt.Errorf("无法备份升级前的工作区：%w", err)
	}
	return move(stage, backup, 8)
}

func (l launcher) recoverTrial(current string) (string, error) {
	journal := filepath.Join(l.update, "trial.json")
	var trial updateTrial
	if err := readJSON(journal, &trial); errors.Is(err, os.ErrNotExist) {
		return "", nil
	} else if err != nil {
		return "", err
	}
	if !newerVersion(trial.Version, trial.Previous) || (current != trial.Version && current != trial.Previous) {
		return "", errors.New("便携更新记录与当前程序版本不一致。")
	}
	backup := filepath.Join(l.update, "backup")
	failedData := filepath.Join(l.update, "failed-data")
	if current == trial.Version {
		if err := os.Remove(journal); err != nil {
			return "", err
		}
		_ = os.RemoveAll(backup)
		if newerVersion(trial.Previous, trial.Obsolete) {
			_ = os.RemoveAll(filepath.Join(l.apps, trial.Obsolete))
		}
		return "", nil
	}
	data := filepath.Join(l.root, "Data")
	if err := restoreSnapshot(data, backup, failedData); err != nil {
		return "", err
	}
	if err := os.Remove(journal); err != nil {
		return "", err
	}
	_ = os.RemoveAll(failedData)
	_ = os.RemoveAll(filepath.Join(l.apps, trial.Version))
	return "上次更新未完成，已恢复升级前的便携工作区。", nil
}

// If interrupted between the two moves, the next launcher can tell whether
// Data is still the trial copy, missing, or already the pre-update snapshot.
func restoreSnapshot(data, backup, failedData string) error {
	backupErr := standaloneDirectory(backup, false)
	dataErr := standaloneDirectory(data, false)
	failedErr := standaloneDirectory(failedData, false)
	if errors.Is(backupErr, os.ErrNotExist) && dataErr == nil && failedErr == nil {
		return nil
	}
	if backupErr != nil {
		return backupErr
	}
	if dataErr == nil && errors.Is(failedErr, os.ErrNotExist) {
		if err := move(data, failedData, 8); err != nil {
			return err
		}
	} else if !(errors.Is(dataErr, os.ErrNotExist) && failedErr == nil) {
		return errors.New("无法确定升级前的数据状态，请保留便携目录和 App/.update 下的备份。")
	}
	return move(backup, data, 8)
}
