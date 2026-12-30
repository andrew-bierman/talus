package server

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"golang.org/x/sys/unix"
)

const (
	backupManifestName = "manifest.json"
	backupLedgerName   = "jobs.json"

	maxBackupManifestBytes = 1 << 20  // 1 MiB
	maxBackupLedgerBytes   = 64 << 20 // 64 MiB
	maxBackupDatabaseBytes = 64 << 30 // 64 GiB
	maxBackupPaddingBytes  = 1 << 20  // 1 MiB
)

// backupSynopses maps each backup subcommand to its argument summary.
var backupSynopses = map[string]string{
	"create":  "[options]",
	"list":    "[options]",
	"verify":  "<archive>",
	"restore": "[options] <archive>",
}

func isValidBackupSubcommand(sub string) bool {
	return backupSynopses[sub] != ""
}

func runBackup(ctx context.Context, args []string) error {
	if handled, err := handleGroupHelp("backup", backupUsageText(), args, isValidBackupSubcommand, func(sub string) error {
		return runBackup(ctx, []string{sub, "-h"})
	}); handled {
		return err
	}
	sub := args[0]
	if !isValidBackupSubcommand(sub) {
		return usageError(fmt.Sprintf("unknown backup command %q\nRun 'talus backup --help' for usage.", sub))
	}
	flags := flag.NewFlagSet("backup "+sub, flag.ContinueOnError)
	flags.Usage = func() {
		fmt.Fprintf(flags.Output(), "Usage of backup %s:\n  talus backup %s %s\n", sub, sub, backupSynopses[sub])
		flags.PrintDefaults()
	}

	if sub == "verify" {
		if err := parseCommandFlags(flags, args[1:]); err != nil {
			return err
		}
		if flags.NArg() != 1 {
			return usageError("supply one backup archive\nRun 'talus backup verify -h' for usage.")
		}
		return verifyRigBackup(ctx, flags.Arg(0))
	}

	root := flags.String("library", defaultLibraryRoot(), "library directory")
	state := flags.String("state", "", "operator state directory")
	var withLedger, dryRun *bool
	if sub == "restore" {
		withLedger = flags.Bool("with-ledger", false, "also replace the job history (jobs.json)")
		dryRun = flags.Bool("dry-run", false, "verify the archive and report without changing anything")
	}
	if err := parseCommandFlags(flags, args[1:]); err != nil {
		return err
	}
	wantArgs := 0
	if sub == "restore" {
		wantArgs = 1
	}
	if flags.NArg() != wantArgs {
		msg := "backup " + sub + " takes no positional arguments"
		if wantArgs == 1 {
			msg = "supply options first, then one backup archive"
		}
		return usageError(fmt.Sprintf("%s\nRun 'talus backup %s -h' for usage.", msg, sub))
	}
	stateDir := resolveStateDir(*root, *state)
	if stateDir == "" {
		return usageError(fmt.Sprintf("supply -state or -library\nRun 'talus backup %s -h' for usage.", sub))
	}
	stateDir, err := filepath.Abs(stateDir)
	if err != nil {
		return err
	}

	switch sub {
	case "create":
		return createRigBackupFromCLI(ctx, stateDir)
	case "list":
		return listRigBackups(stateDir)
	default:
		return restoreRigBackup(ctx, stateDir, flags.Arg(0), *withLedger, *dryRun, time.Now())
	}
}

func createRigBackupFromCLI(ctx context.Context, stateDir string) error {
	// The user store creates a missing database. Without this check, a mistyped
	// path or an unmounted drive would give cron an empty backup and no error.
	if _, err := os.Stat(filepath.Join(stateDir, userDBFilename)); err != nil {
		return fmt.Errorf("nothing to back up; check -state and -library: %w", err)
	}
	store := newUserStore(stateDir)
	defer store.Close()
	return runRecordedJobWithID(stateDir, "backup", "user-state", "cli", func(jobID string) (int64, string, error) {
		created, err := createRigBackup(ctx, store, stateDir, jobID, time.Now())
		if err != nil {
			return 0, "", err
		}
		fmt.Printf("Wrote %s (%d bytes)\nSHA-256 %s\n", filepath.Join(stateDir, filepath.FromSlash(created.Path)), created.SizeBytes, created.SHA256)
		return created.SizeBytes, fmt.Sprintf("wrote %s (sha256 %s)", filepath.Base(created.Path), created.SHA256), nil
	})
}

func listRigBackups(stateDir string) error {
	dir := filepath.Join(stateDir, backupsSubdirName)
	entries, err := readDirIfPresent(dir)
	if err != nil {
		return err
	}
	found := false
	for _, e := range entries {
		if !e.Type().IsRegular() || !strings.HasPrefix(e.Name(), "talus-backup-") || !strings.HasSuffix(e.Name(), ".tar.gz") {
			continue
		}
		info, err := e.Info()
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		found = true
		path := filepath.Join(dir, e.Name())
		created := "unreadable"
		if archive, err := openBackupArchive(path); err == nil {
			created = "created " + archive.manifest.CreatedAt
			archive.Close()
		}
		fmt.Printf("%s  %d bytes  %s\n", path, info.Size(), created)
	}
	if !found {
		fmt.Printf("No backups in %s\n", dir)
	}
	return nil
}

func verifyRigBackup(ctx context.Context, path string) error {
	work, err := os.MkdirTemp("", "talus-backup-verify-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(work)
	manifest, err := extractRigBackupWithOptions(ctx, path, work, backupExtractOptions{
		syncFiles:   false,
		writeLedger: false,
	})
	if err != nil {
		return err
	}
	printVerifiedBackup(path, manifest)
	return nil
}

func printVerifiedBackup(path string, manifest backupManifest) {
	fmt.Printf("Verified %s (created %s)\n", path, manifest.CreatedAt)
	for _, file := range manifest.Files {
		fmt.Printf("  %s  %d bytes  sha256 %s\n", file.Name, file.Bytes, file.SHA256)
	}
}

// backupArchive reads a rig backup whose first entry, the manifest, was already
// read and validated.
type backupArchive struct {
	file     *os.File
	gz       *gzip.Reader
	entries  *tar.Reader
	manifest backupManifest
}

func (a *backupArchive) Close() {
	a.gz.Close()
	a.file.Close()
}

func openBackupArchive(path string) (*backupArchive, error) {
	info, err := os.Stat(path) // Before opening, which would block on a named pipe.
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, errors.New("backup archive must be a regular file")
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	gz, err := gzip.NewReader(file)
	if err != nil {
		file.Close()
		return nil, err
	}
	archive := &backupArchive{file: file, gz: gz, entries: tar.NewReader(gz)}
	if archive.manifest, err = readBackupManifest(archive.entries); err != nil {
		archive.Close()
		return nil, err
	}
	return archive, nil
}

func readBackupManifest(entries *tar.Reader) (backupManifest, error) {
	var manifest backupManifest
	header, err := entries.Next()
	if err == io.EOF {
		return manifest, errors.New("archive is empty")
	}
	if err != nil {
		return manifest, err
	}
	if header.Name != backupManifestName || header.Typeflag != tar.TypeReg || header.Size > maxBackupManifestBytes {
		return manifest, fmt.Errorf("first entry must be a regular %s of at most %d bytes", backupManifestName, maxBackupManifestBytes)
	}
	data, err := io.ReadAll(entries)
	if err != nil {
		return manifest, err
	}
	if err := json.Unmarshal(data, &manifest); err != nil {
		return manifest, fmt.Errorf("%s: %w", backupManifestName, err)
	}
	if _, err := time.Parse(time.RFC3339, manifest.CreatedAt); err != nil {
		return manifest, fmt.Errorf("%s: %w", backupManifestName, err)
	}
	limits := map[string]int64{userDBFilename: maxBackupDatabaseBytes, backupLedgerName: maxBackupLedgerBytes}
	for _, file := range manifest.Files {
		limit, expected := limits[file.Name]
		if !expected {
			return manifest, fmt.Errorf("%s lists an unexpected or repeated file %q", backupManifestName, file.Name)
		}
		delete(limits, file.Name)
		if file.Bytes < 0 || file.Bytes > limit || !digest.MatchString(file.SHA256) {
			return manifest, fmt.Errorf("%s has an invalid size or SHA-256 for %s", backupManifestName, file.Name)
		}
	}
	if len(limits) > 0 {
		return manifest, fmt.Errorf("%s must list %s and %s", backupManifestName, userDBFilename, backupLedgerName)
	}
	return manifest, nil
}

type backupExtractOptions struct {
	syncFiles   bool
	writeLedger bool
}

// extractRigBackup writes the archive's user.sqlite and jobs.json into dir and
// returns the manifest they were checked against. It accepts nothing beyond the
// files createRigBackup writes, so no name from the archive can leave dir.
func extractRigBackup(ctx context.Context, path, dir string) (backupManifest, error) {
	return extractRigBackupWithOptions(ctx, path, dir, backupExtractOptions{
		syncFiles:   true,
		writeLedger: true,
	})
}

func extractRigBackupWithOptions(ctx context.Context, path, dir string, opts backupExtractOptions) (backupManifest, error) {
	manifest, err := extractBackupEntries(ctx, path, dir, opts)
	if err == nil {
		err = verifyUserDatabaseFile(ctx, filepath.Join(dir, userDBFilename))
	}
	if err != nil {
		return manifest, fmt.Errorf("backup %s cannot be used: %w", path, err)
	}
	return manifest, nil
}

func extractBackupEntries(ctx context.Context, path, dir string, opts backupExtractOptions) (backupManifest, error) {
	archive, err := openBackupArchive(path)
	if err != nil {
		return backupManifest{}, err
	}
	defer archive.Close()
	pending := map[string]backupManifestFile{}
	for _, file := range archive.manifest.Files {
		pending[file.Name] = file
	}
	for {
		header, err := archive.entries.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return archive.manifest, err
		}
		file, expected := pending[header.Name]
		if !expected {
			return archive.manifest, fmt.Errorf("unexpected or repeated entry %q", header.Name)
		}
		delete(pending, header.Name)
		if header.Typeflag != tar.TypeReg {
			return archive.manifest, fmt.Errorf("%s is not a regular file", file.Name)
		}
		if header.Size != file.Bytes {
			return archive.manifest, fmt.Errorf("%s has %d bytes, manifest says %d", file.Name, header.Size, file.Bytes)
		}
		if file.Name == backupLedgerName && !opts.writeLedger {
			if err := verifyBackupStream(ctx, archive.entries, file); err != nil {
				return archive.manifest, fmt.Errorf("%s: %w", file.Name, err)
			}
			continue
		}
		if err := extractBackupFile(ctx, archive.entries, file, filepath.Join(dir, file.Name), opts.syncFiles); err != nil {
			return archive.manifest, fmt.Errorf("%s: %w", file.Name, err)
		}
	}
	for _, file := range archive.manifest.Files {
		if _, missing := pending[file.Name]; missing {
			return archive.manifest, fmt.Errorf("%s is missing", file.Name)
		}
	}
	// The tar reader stops before the end of the gzip stream, whose checksum is
	// only compared there.
	extra, err := io.Copy(io.Discard, io.LimitReader(archive.gz, maxBackupPaddingBytes+1))
	if err != nil {
		return archive.manifest, err
	}
	if extra > maxBackupPaddingBytes {
		return archive.manifest, errors.New("unexpected data after the last entry")
	}
	return archive.manifest, nil
}

func verifyBackupStream(ctx context.Context, src io.Reader, want backupManifestFile) error {
	hash := sha256.New()
	size, err := copyContext(ctx, hash, src)
	if err != nil {
		return err
	}
	if size != want.Bytes || hex.EncodeToString(hash.Sum(nil)) != want.SHA256 {
		return errors.New("size or SHA-256 does not match the manifest")
	}
	return nil
}

func extractBackupFile(ctx context.Context, src io.Reader, want backupManifestFile, dest string, syncFile bool) error {
	out, err := os.OpenFile(dest, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer out.Close()
	hash := sha256.New()
	size, err := copyContext(ctx, io.MultiWriter(out, hash), src)
	if err != nil {
		return err
	}
	if size != want.Bytes || hex.EncodeToString(hash.Sum(nil)) != want.SHA256 {
		return errors.New("size or SHA-256 does not match the manifest")
	}
	if syncFile {
		if err := out.Sync(); err != nil {
			return err
		}
	}
	return out.Close()
}

// restoreRigBackup replaces user.sqlite, and with withLedger also jobs.json, by
// the verified copies in the archive. The files it replaces are set aside, not
// deleted. The state directory must not be in use.
func restoreRigBackup(ctx context.Context, stateDir, path string, withLedger, dryRun bool, now time.Time) error {
	if !dryRun {
		if err := os.MkdirAll(stateDir, 0700); err != nil {
			return err
		}
	}
	unlock, err := claimStateForRestore(stateDir, !dryRun)
	if err != nil {
		return err
	}
	defer unlock()

	var work string
	if dryRun {
		if work, err = os.MkdirTemp("", "talus-backup-verify-"); err != nil {
			return err
		}
		defer os.RemoveAll(work)
	} else {
		if err := removeUnlockedStaging(stateDir, ".restore-"); err != nil {
			return err
		}
		var discard func()
		// Renaming into place needs the same file system.
		if work, discard, err = makeLockedStaging(stateDir, ".restore-"); err != nil {
			return err
		}
		defer discard()
	}
	manifest, err := extractRigBackupWithOptions(ctx, path, work, backupExtractOptions{
		syncFiles:   !dryRun,
		writeLedger: withLedger,
	})
	if err != nil {
		return err
	}
	printVerifiedBackup(path, manifest)

	replaced := []string{userDBFilename}
	if withLedger {
		data, err := os.ReadFile(filepath.Join(work, backupLedgerName))
		if err != nil {
			return err
		}
		var records []JobRecord
		if err := json.Unmarshal(data, &records); err != nil {
			return fmt.Errorf("the archived job history is damaged; restore without -with-ledger: %w", err)
		}
		if !dryRun {
			unlockLedger, err := lockJobLedger(stateDir)
			if err != nil {
				return err
			}
			defer unlockLedger()
		}
		replaced = []string{backupLedgerName, userDBFilename}
	}
	moves, setAside, err := planRestore(stateDir, work, replaced, now)
	if err != nil {
		return err
	}
	if dryRun {
		for _, move := range setAside {
			fmt.Printf("Would set aside %s as %s\n", move.from, filepath.Base(move.to))
		}
		fmt.Printf("Would restore %s in %s\nDry run: nothing was changed\n", strings.Join(replaced, " and "), stateDir)
		return nil
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	// Extracting a large database takes a while, and a server that starts in the
	// meantime does not wait for the lock. Look again before moving its files.
	if open, err := userDatabaseOpenElsewhere(filepath.Join(stateDir, userDBFilename)); err != nil {
		return err
	} else if open {
		return errStateInUse(stateDir)
	}
	if err := applyRestore(moves); err != nil {
		return err
	}
	for _, move := range setAside {
		fmt.Printf("Set aside %s as %s\n", move.from, filepath.Base(move.to))
	}
	if err := syncDirectory(stateDir); err != nil {
		return fmt.Errorf("restored %s, but could not flush the directory to disk: %w", strings.Join(replaced, " and "), err)
	}
	fmt.Printf("Restored %s in %s\nStart talus serve again to use the restored data\n", strings.Join(replaced, " and "), stateDir)
	return nil
}

func errStateInUse(stateDir string) error {
	return fmt.Errorf("%s is in use; stop talus serve and run the restore again", stateDir)
}

// claimStateForRestore holds the lock that marks a running server and refuses
// when anything still has the user database open. With create unset it leaves no
// lock file behind.
func claimStateForRestore(stateDir string, create bool) (func(), error) {
	inUse := errStateInUse(stateDir)
	openFlags := os.O_RDWR | unix.O_NOFOLLOW
	if create {
		openFlags |= os.O_CREATE
	}
	unlock := func() {}
	lock, err := os.OpenFile(filepath.Join(stateDir, serverLockFilename), openFlags, 0600)
	if err == nil {
		unlock = func() { lock.Close() }
		if err := unix.Flock(int(lock.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
			unlock()
			if errors.Is(err, unix.EWOULDBLOCK) {
				return nil, inUse
			}
			return nil, fmt.Errorf("lock %s: %w", stateDir, err)
		}
	} else if create || !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	// A server started before the state directory existed does not hold the lock.
	open, err := userDatabaseOpenElsewhere(filepath.Join(stateDir, userDBFilename))
	if err != nil || open {
		unlock()
		if err != nil {
			return nil, err
		}
		return nil, inUse
	}
	return unlock, nil
}

// userDatabaseOpenElsewhere reports whether another process has the database
// open. In WAL mode a SQLite connection keeps a shared lock on this byte range,
// SHARED_FIRST and SHARED_SIZE in its source, until it closes.
func userDatabaseOpenElsewhere(path string) (bool, error) {
	file, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	defer file.Close()
	probe := unix.Flock_t{Type: unix.F_WRLCK, Whence: io.SeekStart, Start: 0x40000002, Len: 510}
	if err := unix.FcntlFlock(file.Fd(), unix.F_GETLK, &probe); err != nil {
		return false, fmt.Errorf("check whether %s is open: %w", path, err)
	}
	return probe.Type != unix.F_UNLCK, nil
}

// lockJobLedger takes the lock every job ledger update holds.
func lockJobLedger(stateDir string) (func(), error) {
	lock, err := os.OpenFile(filepath.Join(stateDir, "jobs.lock"), os.O_CREATE|os.O_RDWR|unix.O_NOFOLLOW, 0600)
	if err != nil {
		return nil, err
	}
	if err := unix.Flock(int(lock.Fd()), unix.LOCK_EX); err != nil {
		lock.Close()
		return nil, err
	}
	return func() { lock.Close() }, nil
}

type restoreMove struct{ from, to string }

// planRestore lists the renames that put the replaced files from work into
// stateDir, and which of those renames set a current file aside. SQLite's side
// files move before their database: a write-ahead log left next to a different
// database would be replayed into it.
func planRestore(stateDir, work string, replaced []string, now time.Time) (moves, setAside []restoreMove, err error) {
	base := ".pre-restore-" + now.UTC().Format("20060102T150405Z")
	suffix := base
	for attempt := 2; ; attempt++ {
		taken, err := restoreSuffixTaken(stateDir, suffix)
		if err != nil {
			return nil, nil, err
		}
		if !taken {
			break
		}
		suffix = fmt.Sprintf("%s-%d", base, attempt)
	}
	for _, name := range replaced {
		sideFiles := []string{""}
		if name == userDBFilename {
			sideFiles = []string{"-wal", "-shm", "-journal", ""}
		}
		for _, side := range sideFiles {
			live := filepath.Join(stateDir, name+side)
			if _, err := os.Lstat(live); errors.Is(err, os.ErrNotExist) {
				continue
			} else if err != nil {
				return nil, nil, err
			}
			move := restoreMove{live, filepath.Join(stateDir, name+suffix+side)}
			moves, setAside = append(moves, move), append(setAside, move)
		}
		moves = append(moves, restoreMove{filepath.Join(work, name), filepath.Join(stateDir, name)})
	}
	return moves, setAside, nil
}

// restoreSuffixTaken reports whether an earlier restore already used suffix, so
// its files are never replaced.
func restoreSuffixTaken(stateDir, suffix string) (bool, error) {
	entries, err := readDirIfPresent(stateDir)
	return slices.ContainsFunc(entries, func(e os.DirEntry) bool { return strings.Contains(e.Name(), suffix) }), err
}

// applyRestore performs the renames in order and undoes them all if one fails.
func applyRestore(moves []restoreMove) error {
	for i, move := range moves {
		if err := os.Rename(move.from, move.to); err != nil {
			err = fmt.Errorf("restore failed, so the current files stay in place: %w", err)
			for _, done := range slices.Backward(moves[:i]) {
				if undoErr := os.Rename(done.to, done.from); undoErr != nil {
					err = errors.Join(err, fmt.Errorf("could not move %s back to %s: %w", done.to, done.from, undoErr))
				}
			}
			return err
		}
	}
	return nil
}
