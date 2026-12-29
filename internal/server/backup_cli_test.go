package server

import (
	"archive/tar"
	"bufio"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"io/fs"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

func addTestWaypoint(t *testing.T, stateDir, name string) {
	t.Helper()
	store := newUserStore(stateDir)
	defer store.Close()
	lat, lon := 39.2508, -106.2925
	if _, err := store.createWaypoint(context.Background(), name, &lat, &lon, "", "camp"); err != nil {
		t.Fatal(err)
	}
}

func testWaypointNames(t *testing.T, stateDir string) []string {
	t.Helper()
	store := newUserStore(stateDir)
	defer store.Close()
	items, err := store.listWaypoints(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	names := []string{}
	for _, item := range items {
		names = append(names, item.Name)
	}
	slices.Sort(names)
	return names
}

func wantWaypoints(t *testing.T, stateDir string, want ...string) {
	t.Helper()
	if got := testWaypointNames(t, stateDir); !slices.Equal(got, want) {
		t.Fatalf("waypoints in %s = %q, want %q", stateDir, got, want)
	}
}

// createTestBackup runs `talus backup create` and returns the archive's path.
func createTestBackup(t *testing.T, stateDir string) string {
	t.Helper()
	if err := run([]string{"backup", "create", "-state", stateDir}); err != nil {
		t.Fatalf("backup create: %v", err)
	}
	found, err := filepath.Glob(filepath.Join(stateDir, backupsSubdirName, "talus-backup-*.tar.gz"))
	if err != nil || len(found) != 1 {
		t.Fatalf("backups = %q, %v, want one", found, err)
	}
	return found[0]
}

// readTree returns the content of every file under dir, with an entry for every
// directory, so two calls differ if anything was added, removed or changed.
func readTree(t *testing.T, dir string) map[string]string {
	t.Helper()
	tree := map[string]string{}
	err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			tree[path] = "directory"
			return nil
		}
		data, err := os.ReadFile(path)
		tree[path] = string(data)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return tree
}

func wantSameTree(t *testing.T, before, after map[string]string) {
	t.Helper()
	if maps.Equal(before, after) {
		return
	}
	for path, data := range after {
		if old, existed := before[path]; !existed {
			t.Errorf("%s was added", path)
		} else if old != data {
			t.Errorf("%s was changed", path)
		}
	}
	for path := range before {
		if _, kept := after[path]; !kept {
			t.Errorf("%s was removed", path)
		}
	}
}

// wantSetAside opens the one database a restore set aside, with its side files.
func wantSetAside(t *testing.T, stateDir string, want ...string) {
	t.Helper()
	found, err := filepath.Glob(filepath.Join(stateDir, userDBFilename+".pre-restore-*Z"))
	if err != nil || len(found) != 1 {
		t.Fatalf("set-aside databases = %q, %v, want one", found, err)
	}
	reopened := t.TempDir()
	copyDatabaseFiles(t, found[0], filepath.Join(reopened, userDBFilename))
	wantWaypoints(t, reopened, want...)
}

func copyDatabaseFiles(t *testing.T, from, to string) {
	t.Helper()
	for _, side := range []string{"", "-wal", "-shm"} {
		data, err := os.ReadFile(from + side)
		if os.IsNotExist(err) && side != "" {
			continue
		}
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(to+side, data, 0600); err != nil {
			t.Fatal(err)
		}
	}
}

func TestBackupCLIRestoresDeletedWaypoint(t *testing.T) {
	stateDir := filepath.Join(t.TempDir(), "state")
	addTestWaypoint(t, stateDir, "Camp")
	archive := createTestBackup(t, stateDir)

	jobs, err := readJobRecords(stateDir)
	if err != nil || len(jobs) != 1 || jobs[0].Action != "backup" || jobs[0].Trigger != "cli" || jobs[0].Status != "succeeded" {
		t.Fatalf("jobs after backup create = %+v, %v", jobs, err)
	}
	for _, args := range [][]string{{"backup", "list", "-state", stateDir}, {"backup", "verify", archive}} {
		if err := run(args); err != nil {
			t.Fatalf("talus %v: %v", args, err)
		}
	}

	store := newUserStore(stateDir)
	items, err := store.listWaypoints(context.Background())
	if err != nil || len(items) != 1 {
		t.Fatalf("waypoints = %+v, %v", items, err)
	}
	if err := store.deleteByID(context.Background(), "waypoints", items[0].ID); err != nil {
		t.Fatal(err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	addTestWaypoint(t, stateDir, "Added later")
	ledger, err := os.ReadFile(filepath.Join(stateDir, "jobs.json"))
	if err != nil {
		t.Fatal(err)
	}

	if err := run([]string{"backup", "restore", "-state", stateDir, archive}); err != nil {
		t.Fatalf("backup restore: %v", err)
	}
	wantWaypoints(t, stateDir, "Camp")
	wantSetAside(t, stateDir, "Added later")
	if after, err := os.ReadFile(filepath.Join(stateDir, "jobs.json")); err != nil || string(after) != string(ledger) {
		t.Fatalf("restore without -with-ledger changed jobs.json: %q, %v", after, err)
	}
	if left, _ := filepath.Glob(filepath.Join(stateDir, ".restore-*")); len(left) != 0 {
		t.Fatalf("restore left staging behind: %q", left)
	}
}

// After a power cut the newest changes are only in the write-ahead log. They must
// go aside with their database, and must not be replayed into the restored one.
func TestBackupRestoreSetsWriteAheadLogAside(t *testing.T) {
	source := t.TempDir()
	addTestWaypoint(t, source, "Camp")
	archive := createTestBackup(t, source)

	store := newUserStore(source)
	defer store.Close()
	lat, lon := 39.0, -106.0
	if _, err := store.createWaypoint(context.Background(), "Only in the log", &lat, &lon, "", ""); err != nil {
		t.Fatal(err)
	}
	stateDir := t.TempDir()
	live := filepath.Join(stateDir, userDBFilename)
	copyDatabaseFiles(t, filepath.Join(source, userDBFilename), live)
	if info, err := os.Stat(live + "-wal"); err != nil || info.Size() == 0 {
		t.Fatalf("the test needs a write-ahead log that was not checkpointed: %v, %v", info, err)
	}

	if err := run([]string{"backup", "restore", "-state", stateDir, archive}); err != nil {
		t.Fatalf("backup restore: %v", err)
	}
	if _, err := os.Stat(live + "-wal"); !os.IsNotExist(err) {
		t.Fatalf("the old write-ahead log is still next to the restored database: %v", err)
	}
	wantWaypoints(t, stateDir, "Camp")
	wantSetAside(t, stateDir, "Camp", "Only in the log")
}

func TestBackupRestoreRefusedWhileServerRuns(t *testing.T) {
	stateDir := t.TempDir()
	addTestWaypoint(t, stateDir, "Camp")
	archive := createTestBackup(t, stateDir)
	lock, err := os.OpenFile(filepath.Join(stateDir, serverLockFilename), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Close()
	if err := unix.Flock(int(lock.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		t.Fatal(err)
	}

	before := readTree(t, stateDir)
	for _, extra := range [][]string{nil, {"-dry-run"}} {
		args := append(append([]string{"backup", "restore", "-state", stateDir}, extra...), archive)
		if err := run(args); err == nil || !strings.Contains(err.Error(), "stop talus serve") {
			t.Fatalf("talus %v with a running server = %v, want a refusal", args, err)
		}
	}
	wantSameTree(t, before, readTree(t, stateDir))

	lock.Close()
	if err := run([]string{"backup", "restore", "-state", stateDir, archive}); err != nil {
		t.Fatalf("restore after the server stopped: %v", err)
	}
}

const holdDatabaseEnv = "TALUS_TEST_HOLD_USER_DATABASE"

// TestHoldUserDatabase is not a test of its own: the next test runs it in a
// second process, because SQLite's file locks do not conflict within one.
func TestHoldUserDatabase(t *testing.T) {
	stateDir := os.Getenv(holdDatabaseEnv)
	if stateDir == "" {
		t.Skip("helper process for TestBackupRestoreRefusedWhileDatabaseIsOpen")
	}
	store := newUserStore(stateDir)
	defer store.Close()
	if _, err := store.listWaypoints(context.Background()); err != nil {
		t.Fatal(err)
	}
	os.Stdout.WriteString("database open\n")
	_, _ = io.Copy(io.Discard, os.Stdin)
}

// A server that started before its state directory existed holds no server.lock.
func TestBackupRestoreRefusedWhileDatabaseIsOpen(t *testing.T) {
	stateDir := t.TempDir()
	addTestWaypoint(t, stateDir, "Camp")
	archive := createTestBackup(t, stateDir)

	holder := exec.Command(os.Args[0], "-test.run=^TestHoldUserDatabase$")
	holder.Env = append(os.Environ(), holdDatabaseEnv+"="+stateDir)
	stdin, err := holder.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	stdout, err := holder.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := holder.Start(); err != nil {
		t.Fatal(err)
	}
	defer holder.Process.Kill()
	output := bufio.NewReader(stdout)
	if line, err := output.ReadString('\n'); err != nil || line != "database open\n" {
		t.Fatalf("helper process said %q, %v", line, err)
	}

	if err := run([]string{"backup", "restore", "-state", stateDir, archive}); err == nil || !strings.Contains(err.Error(), "stop talus serve") {
		t.Fatalf("restore under an open database = %v, want a refusal", err)
	}
	if aside, _ := filepath.Glob(filepath.Join(stateDir, "*.pre-restore-*")); len(aside) != 0 {
		t.Fatalf("a refused restore moved files: %q", aside)
	}

	stdin.Close()
	_, _ = io.Copy(io.Discard, output)
	if err := holder.Wait(); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"backup", "restore", "-state", stateDir, archive}); err != nil {
		t.Fatalf("restore after the database was closed: %v", err)
	}
}

type testTarEntry struct {
	name string
	body []byte
	link string // Makes the entry a symbolic link.
}

func writeTestTarGz(t *testing.T, path string, entries []testTarEntry) {
	t.Helper()
	out, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer out.Close()
	gz := gzip.NewWriter(out)
	tw := tar.NewWriter(gz)
	for _, entry := range entries {
		header := &tar.Header{Name: entry.name, Mode: 0600, Size: int64(len(entry.body)), Typeflag: tar.TypeReg}
		if entry.link != "" {
			header.Typeflag, header.Linkname = tar.TypeSymlink, entry.link
		}
		if err := tw.WriteHeader(header); err != nil {
			t.Fatal(err)
		}
		if _, err := tw.Write(entry.body); err != nil {
			t.Fatal(err)
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
}

// testManifest describes the given user.sqlite and jobs.json contents.
func testManifest(t *testing.T, database, ledger []byte, edit func(*backupManifest)) testTarEntry {
	t.Helper()
	manifest := backupManifest{CreatedAt: "2026-12-29T04:05:06Z"}
	for _, file := range []testTarEntry{{name: userDBFilename, body: database}, {name: "jobs.json", body: ledger}} {
		sum := sha256.Sum256(file.body)
		manifest.Files = append(manifest.Files, backupManifestFile{Name: file.name, Bytes: int64(len(file.body)), SHA256: hex.EncodeToString(sum[:])})
	}
	if edit != nil {
		edit(&manifest)
	}
	data, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}
	return testTarEntry{name: "manifest.json", body: data}
}

func TestBackupRestoreRejectsDamagedArchives(t *testing.T) {
	stateDir := t.TempDir()
	addTestWaypoint(t, stateDir, "Camp")
	good := createTestBackup(t, stateDir)
	contents := readTarGzEntries(t, good)
	database, ledger := contents[userDBFilename], contents["jobs.json"]
	raw, err := os.ReadFile(good)
	if err != nil {
		t.Fatal(err)
	}
	manifest := testManifest(t, database, ledger, nil)
	databaseEntry := testTarEntry{name: userDBFilename, body: database}
	ledgerEntry := testTarEntry{name: "jobs.json", body: ledger}
	tampered := slices.Clone(database)
	tampered[len(tampered)/2] ^= 0xff
	notDatabase := []byte(strings.Repeat("not a database ", 100))

	work := t.TempDir()
	control := filepath.Join(work, "control.tar.gz")
	writeTestTarGz(t, control, []testTarEntry{manifest, databaseEntry, ledgerEntry})
	if err := run([]string{"backup", "verify", control}); err != nil {
		t.Fatalf("an unmodified archive must verify, or the cases below prove nothing: %v", err)
	}

	cases := []struct {
		name    string
		entries []testTarEntry
		raw     []byte
	}{
		{name: "tampered database byte", entries: []testTarEntry{manifest, {name: userDBFilename, body: tampered}, ledgerEntry}},
		{name: "wrong manifest digest", entries: []testTarEntry{testManifest(t, database, ledger, func(m *backupManifest) {
			m.Files[0].SHA256 = strings.Repeat("0", 64)
		}), databaseEntry, ledgerEntry}},
		{name: "wrong manifest size", entries: []testTarEntry{testManifest(t, database, ledger, func(m *backupManifest) {
			m.Files[0].Bytes++
		}), databaseEntry, ledgerEntry}},
		{name: "size over the limit", entries: []testTarEntry{testManifest(t, database, ledger, func(m *backupManifest) {
			m.Files[1].Bytes = maxBackupLedgerBytes + 1
		}), databaseEntry, ledgerEntry}},
		{name: "manifest without the ledger", entries: []testTarEntry{testManifest(t, database, ledger, func(m *backupManifest) {
			m.Files = m.Files[:1]
		}), databaseEntry}},
		{name: "manifest lists a path outside", entries: []testTarEntry{testManifest(t, database, ledger, func(m *backupManifest) {
			m.Files[1].Name = "../jobs.json"
		}), databaseEntry, {name: "../jobs.json", body: ledger}}},
		{name: "manifest not first", entries: []testTarEntry{databaseEntry, manifest, ledgerEntry}},
		{name: "extra entry", entries: []testTarEntry{manifest, databaseEntry, ledgerEntry, {name: "server.lock", body: []byte("x")}}},
		{name: "parent path entry", entries: []testTarEntry{manifest, databaseEntry, ledgerEntry, {name: "../escaped.txt", body: []byte("x")}}},
		{name: "repeated entry", entries: []testTarEntry{manifest, databaseEntry, databaseEntry, ledgerEntry}},
		{name: "missing entry", entries: []testTarEntry{manifest, databaseEntry}},
		{name: "symbolic link entry", entries: []testTarEntry{manifest, {name: userDBFilename, link: "/etc/hostname"}, ledgerEntry}},
		{name: "not a SQLite database", entries: []testTarEntry{testManifest(t, notDatabase, ledger, nil), {name: userDBFilename, body: notDatabase}, ledgerEntry}},
		{name: "gzip cut in half", raw: raw[:len(raw)/2]},
		{name: "gzip without its checksum", raw: raw[:len(raw)-8]},
		{name: "not gzip", raw: []byte("plain text")},
	}
	if err := os.WriteFile(filepath.Join(stateDir, serverLockFilename), nil, 0600); err != nil {
		t.Fatal(err) // A restore attempt creates it, which is the only change allowed.
	}
	before := readTree(t, stateDir)
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			archive := filepath.Join(dir, "bad.tar.gz")
			if tc.raw != nil {
				if err := os.WriteFile(archive, tc.raw, 0600); err != nil {
					t.Fatal(err)
				}
			} else {
				writeTestTarGz(t, archive, tc.entries)
			}
			for _, args := range [][]string{
				{"backup", "verify", archive},
				{"backup", "restore", "-dry-run", "-state", stateDir, archive},
				{"backup", "restore", "-state", stateDir, archive},
			} {
				if err := run(args); err == nil {
					t.Errorf("talus %v accepted the archive", args)
				}
			}
			wantSameTree(t, before, readTree(t, stateDir))
		})
	}
	wantWaypoints(t, stateDir, "Camp")
}

func TestBackupRestoreDryRunChangesNothing(t *testing.T) {
	stateDir := t.TempDir()
	addTestWaypoint(t, stateDir, "Camp")
	archive := createTestBackup(t, stateDir)
	addTestWaypoint(t, stateDir, "Added later")

	before := readTree(t, stateDir)
	if err := run([]string{"backup", "restore", "-dry-run", "-with-ledger", "-state", stateDir, archive}); err != nil {
		t.Fatalf("dry run: %v", err)
	}
	wantSameTree(t, before, readTree(t, stateDir))
	wantWaypoints(t, stateDir, "Added later", "Camp")

	missing := filepath.Join(t.TempDir(), "state")
	if err := run([]string{"backup", "restore", "-dry-run", "-state", missing, archive}); err != nil {
		t.Fatalf("dry run for a new rig: %v", err)
	}
	if _, err := os.Stat(missing); !os.IsNotExist(err) {
		t.Fatalf("dry run created the state directory: %v", err)
	}
}

func TestBackupRestoreWithLedger(t *testing.T) {
	stateDir := t.TempDir()
	addTestWaypoint(t, stateDir, "Camp")
	if err := runRecordedJob(stateDir, "activate", "before-backup", "cli", func() (int64, string, error) { return 0, "", nil }); err != nil {
		t.Fatal(err)
	}
	archive := createTestBackup(t, stateDir)
	live, err := os.ReadFile(filepath.Join(stateDir, "jobs.json"))
	if err != nil {
		t.Fatal(err)
	}

	if err := run([]string{"backup", "restore", "-with-ledger", "-state", stateDir, archive}); err != nil {
		t.Fatalf("restore with ledger: %v", err)
	}
	jobs, err := readJobRecords(stateDir)
	if err != nil || len(jobs) != 1 || jobs[0].Target != "before-backup" {
		t.Fatalf("restored jobs = %+v, %v", jobs, err)
	}
	aside, _ := filepath.Glob(filepath.Join(stateDir, "jobs.json.pre-restore-*"))
	if len(aside) != 1 {
		t.Fatalf("set-aside ledgers = %q, want one", aside)
	}
	if kept, err := os.ReadFile(aside[0]); err != nil || string(kept) != string(live) {
		t.Fatalf("set-aside ledger = %q, %v, want the live one", kept, err)
	}

	// createRigBackup keeps a ledger it cannot parse, so such an archive verifies.
	contents := readTarGzEntries(t, archive)
	damaged := []byte("{not-json")
	bad := filepath.Join(t.TempDir(), "damaged-ledger.tar.gz")
	writeTestTarGz(t, bad, []testTarEntry{
		testManifest(t, contents[userDBFilename], damaged, nil),
		{name: userDBFilename, body: contents[userDBFilename]},
		{name: "jobs.json", body: damaged},
	})
	before := readTree(t, stateDir)
	if err := run([]string{"backup", "restore", "-with-ledger", "-state", stateDir, bad}); err == nil {
		t.Fatal("restore -with-ledger accepted a damaged job history")
	}
	wantSameTree(t, before, readTree(t, stateDir))
	if err := run([]string{"backup", "restore", "-state", stateDir, bad}); err != nil {
		t.Fatalf("a damaged job history must not block the user data: %v", err)
	}
	wantWaypoints(t, stateDir, "Camp")
}

func TestRepeatedRestoreKeepsEverySetAsideCopy(t *testing.T) {
	stateDir := t.TempDir()
	addTestWaypoint(t, stateDir, "Camp")
	archive := createTestBackup(t, stateDir)
	now := time.Date(2026, 12, 29, 4, 5, 6, 0, time.UTC)
	for range 3 {
		if err := restoreRigBackup(context.Background(), stateDir, archive, false, false, now); err != nil {
			t.Fatal(err)
		}
	}
	for _, suffix := range []string{"", "-2", "-3"} {
		if _, err := os.Stat(filepath.Join(stateDir, "user.sqlite.pre-restore-20261229T040506Z"+suffix)); err != nil {
			t.Error(err)
		}
	}
}

func TestApplyRestoreUndoesEarlierRenames(t *testing.T) {
	dir := t.TempDir()
	live, aside := filepath.Join(dir, "live"), filepath.Join(dir, "aside")
	if err := os.WriteFile(live, []byte("current"), 0600); err != nil {
		t.Fatal(err)
	}
	before := readTree(t, dir)
	if err := applyRestore([]restoreMove{{live, aside}, {filepath.Join(dir, "missing"), live}}); err == nil {
		t.Fatal("applyRestore succeeded without a replacement file")
	}
	wantSameTree(t, before, readTree(t, dir))
}

func TestBackupFromAPIRestoresOnNewRig(t *testing.T) {
	stateDir := t.TempDir()
	addTestWaypoint(t, stateDir, "Camp")
	srv := handlerWithOptions(t.TempDir(), "", nil, serveOptions{
		ListenAddr:    "127.0.0.1:8090",
		StateDir:      stateDir,
		OperatorToken: "secret-op-token",
	})
	req := httptest.NewRequest(http.MethodPost, "/api/operator/backup", nil)
	req.Header.Set("Authorization", "Bearer secret-op-token")
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	var result BackupResult
	if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil || rec.Code != http.StatusOK {
		t.Fatalf("backup = %d %s, %v", rec.Code, rec.Body, err)
	}

	newRig := filepath.Join(t.TempDir(), "library", "state")
	if err := run([]string{"backup", "restore", "-state", newRig, filepath.Join(stateDir, filepath.FromSlash(result.Path))}); err != nil {
		t.Fatalf("restore: %v", err)
	}
	wantWaypoints(t, newRig, "Camp")
}

func TestBackupCreateRefusesMissingDatabase(t *testing.T) {
	stateDir := filepath.Join(t.TempDir(), "unmounted", "state")
	if err := run([]string{"backup", "create", "-state", stateDir}); err == nil {
		t.Fatal("backup create succeeded without a user database")
	}
	if _, err := os.Stat(stateDir); !os.IsNotExist(err) {
		t.Fatalf("backup create made the state directory: %v", err)
	}
}
