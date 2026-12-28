package server

import (
	"errors"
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
// Staging that a running CLI command still holds (.import-, .slice-, .stage-)
// stays locked and untouched; unlocked leftovers from crashed runs are removed.
func recoverInterruptedSwaps(root, stateDir string) error {
	packsRoot := filepath.Join(stateDir, packsSubdirName)
	routingRoot := filepath.Join(stateDir, "routing")
	err := errors.Join(
		restoreSetAside(filepath.Join(root, versionsDirName), replacedCollectionPattern, ""),
		restoreSetAside(packsRoot, previousPackPattern, ""),
		restoreSetAside(routingRoot, previousRoutingPattern, "valhalla_tiles"),
		removeStaging(root, ".acquire-archive-"),
		removeStaging(packsRoot, ".acquire-pack-"),
		removeStaging(routingRoot, ".valhalla-"),
		removeStaging(filepath.Join(stateDir, "backups"), ".work-"),
		removeStaging(filepath.Join(stateDir, "tmp"), "tpr."),
		removeUnlockedStaging(packsRoot, ".slice-"),
		removeUnlockedStaging(root, ".import-"),
		removeUnlockedStaging(filepath.Join(root, stagingDirName), ".stage-"),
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
func makeLockedStaging(parent, prefix string) (dir string, discard func(), err error) {
	dir, err = os.MkdirTemp(parent, prefix)
	if err != nil {
		return "", nil, err
	}
	lock, err := os.Open(dir)
	if err != nil {
		return "", nil, errors.Join(err, os.RemoveAll(dir))
	}
	// Where directories cannot be locked, recovery cannot lock this one either and leaves it.
	_ = unix.Flock(int(lock.Fd()), unix.LOCK_EX)
	return dir, func() {
		_ = os.RemoveAll(dir)
		lock.Close()
	}, nil
}

func removeUnlockedStaging(parent, prefix string) error {
	entries, err := readDirIfPresent(parent)
	for _, e := range entries {
		if !e.IsDir() || !strings.HasPrefix(e.Name(), prefix) {
			continue
		}
		dir := filepath.Join(parent, e.Name())
		lock, openErr := os.Open(dir)
		if openErr != nil {
			err = errors.Join(err, openErr)
			continue
		}
		if unix.Flock(int(lock.Fd()), unix.LOCK_EX|unix.LOCK_NB) == nil {
			err = errors.Join(err, os.RemoveAll(dir))
		}
		lock.Close()
	}
	return err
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
