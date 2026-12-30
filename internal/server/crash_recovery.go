package server

import (
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"golang.org/x/sys/unix"
)

// Publishing over an existing directory takes two renames: the live copy moves
// aside, then its replacement moves in. A crash between them leaves only the
// copy that was set aside.
var (
	replacedCollectionPattern = regexp.MustCompile(`^\.replaced-(.+)-[0-9a-f]{8}$`)
	previousPackPattern       = regexp.MustCompile(`^\.prev-(.+)-[0-9a-f]{8}$`)
	previousRoutingPattern    = regexp.MustCompile(`^\.prev-valhalla-.+$`)
)

// recoverInterruptedSwaps puts back live directories a crash left set aside and
// removes the server's abandoned staging. The caller must hold the state lock.
// Staging that a running CLI command still holds (.import-, .slice-, .stage-,
// .pack-, .collection-build-, .restore-) stays locked and untouched; unlocked
// leftovers from crashed runs are removed.
func recoverInterruptedSwaps(root, stateDir string) error {
	packsRoot := filepath.Join(stateDir, packsSubdirName)
	routingRoot := filepath.Join(stateDir, "routing")
	versionsRoot := filepath.Join(root, versionsDirName)
	err := errors.Join(
		restoreSetAside(versionsRoot, replacedCollectionPattern, ""),
		restoreSetAside(packsRoot, previousPackPattern, ""),
		restoreSetAside(routingRoot, previousRoutingPattern, "valhalla_tiles"),
		removeStaging(root, ".acquire-archive-"),
		removeStaging(packsRoot, ".acquire-pack-"),
		removeStaging(routingRoot, ".valhalla-"),
		removeStaging(filepath.Join(stateDir, "backups"), ".work-"),
		removeStaging(filepath.Join(stateDir, "tmp"), "tpr."),
		removeUnlockedStaging(packsRoot, ".slice-"),
		removeUnlockedStaging(packsRoot, ".pack-"),
		removeUnlockedStaging(root, ".pack-"),
		removeUnlockedStaging(root, ".import-"),
		removeUnlockedStaging(filepath.Join(root, stagingDirName), ".stage-"),
		removeUnlockedStaging(versionsRoot, ".collection-build-"),
		removeUnlockedStaging(root, ".collection-build-"),
		removeUnlockedStaging(stateDir, ".restore-"),
	)
	// Older releases staged inside the active collection. Resolve it last: its
	// link may point at a restored collection.
	activeRoot, activeErr := resolveActiveLibrary(root)
	if activeErr != nil {
		return err // The library may simply not be mounted yet.
	}
	return errors.Join(err, removeStaging(activeRoot, ".acquire-archive-"))
}

// restoreSetAside handles each directory in parent whose name matches pattern.
// Its live name is target, or the pattern's first group when target is empty.
func restoreSetAside(parent string, pattern *regexp.Regexp, target string) error {
	entries, err := readDirIfPresent(parent)
	for _, e := range entries {
		match := pattern.FindStringSubmatch(e.Name())
		if match == nil || !e.IsDir() {
			continue
		}
		live := target
		if live == "" {
			live = match[1]
		}
		aside, livePath := filepath.Join(parent, e.Name()), filepath.Join(parent, live)
		_, statErr := os.Lstat(livePath)
		switch {
		case statErr == nil:
			err = errors.Join(err, os.RemoveAll(aside))
		case errors.Is(statErr, fs.ErrNotExist):
			if renameErr := os.Rename(aside, livePath); renameErr != nil {
				err = errors.Join(err, renameErr)
				continue
			}
			log.Printf("restored %s after an interrupted update", livePath)
			err = errors.Join(err, syncDirectory(parent))
		default:
			err = errors.Join(err, statErr)
		}
	}
	return err
}

func removeStaging(parent, prefix string) error {
	entries, err := readDirIfPresent(parent)
	for _, e := range entries {
		if e.IsDir() && strings.HasPrefix(e.Name(), prefix) {
			err = errors.Join(err, os.RemoveAll(filepath.Join(parent, e.Name())))
		}
	}
	return err
}

// makeLockedStaging creates a staging directory that stays locked until discard
// removes it. The kernel drops the lock if the process dies, which is how
// removeUnlockedStaging recognizes an abandoned one.
func makeLockedStaging(parent, prefix string) (string, func(), error) {
	// Creating a directory and locking it take two steps, so a recovery pass in
	// another process can find it unlocked and remove it. Locking a directory
	// that was unlinked still succeeds, so start over when the name no longer
	// refers to what was locked.
	for range 3 {
		staged, lock, createErr := newStagingDir(parent, prefix)
		if createErr != nil {
			return "", nil, createErr
		}
		if lockStagingDir(staged, lock) {
			return staged, func() {
				_ = os.RemoveAll(staged)
				lock.Close()
			}, nil
		}
		_ = os.RemoveAll(staged)
		lock.Close()
	}
	return "", nil, fmt.Errorf("staging directory in %s kept disappearing before it could be locked", parent)
}

// newStagingDir creates an empty staging directory and opens it for locking.
func newStagingDir(parent, prefix string) (string, *os.File, error) {
	dir, err := os.MkdirTemp(parent, prefix)
	if err != nil {
		return "", nil, err
	}
	lock, err := os.Open(dir)
	if err != nil {
		return "", nil, errors.Join(err, os.RemoveAll(dir))
	}
	return dir, lock, nil
}

// lockStagingDir locks dir and reports whether dir still names the locked
// directory. A directory that recovery removed in the meantime cannot hold
// staged files even though its lock is still available.
func lockStagingDir(dir string, lock *os.File) bool {
	// Where directories cannot be locked, recovery cannot lock this one either and leaves it.
	_ = unix.Flock(int(lock.Fd()), unix.LOCK_EX)
	locked, err := lock.Stat()
	if err != nil {
		return false
	}
	named, err := os.Lstat(dir)
	return err == nil && os.SameFile(locked, named)
}

func removeUnlockedStaging(parent, prefix string) error {
	entries, err := readDirIfPresent(parent)
	for _, e := range entries {
		if !e.IsDir() || !strings.HasPrefix(e.Name(), prefix) {
			continue
		}
		_, removeErr := removeUnlockedStagingDir(filepath.Join(parent, e.Name()))
		err = errors.Join(err, removeErr)
	}
	return err
}

// removeUnlockedStagingDir removes dir unless a running command still holds its
// lock, and reports whether it removed anything. A directory that disappeared
// after the parent was listed is already clean, not a failure.
func removeUnlockedStagingDir(dir string) (bool, error) {
	lock, err := os.Open(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	defer lock.Close()
	if unix.Flock(int(lock.Fd()), unix.LOCK_EX|unix.LOCK_NB) != nil {
		return false, nil // A running command holds it, or locking is unavailable here.
	}
	return true, os.RemoveAll(dir)
}

func readDirIfPresent(dir string) ([]fs.DirEntry, error) {
	entries, err := os.ReadDir(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	return entries, err
}

// syncTree flushes every file and directory under dir to disk.
func syncTree(dir string) error {
	return filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !d.IsDir() && !d.Type().IsRegular() {
			return nil
		}
		return syncDirectory(path)
	})
}
