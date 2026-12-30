package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

func mustMkdir(t *testing.T, dir string) string {
	t.Helper()
	if err := os.MkdirAll(dir, 0755); err != nil {
		t.Fatal(err)
	}
	return dir
}

func mustWrite(t *testing.T, path, body string) {
	t.Helper()
	mustMkdir(t, filepath.Dir(path))
	if err := os.WriteFile(path, []byte(body), 0600); err != nil {
		t.Fatal(err)
	}
}

func TestRestartRestoresDirectoriesACrashSetAside(t *testing.T) {
	source, _, _ := createTestFlatLibrary(t, "Interrupted Swap", -1061_000_000)
	library, state := t.TempDir(), t.TempDir()
	if err := run([]string{"collection", "stage", "-library", library, "-state", state, "-activate", buildTestCollection(t, source, "1.0.0")}); err != nil {
		t.Fatal(err)
	}
	// The state each two-rename swap leaves when the process dies in the middle.
	live := filepath.Join(library, versionsDirName, "leadville@1.0.0")
	if err := os.Rename(live, filepath.Join(library, versionsDirName, ".replaced-leadville@1.0.0-0a1b2c3d")); err != nil {
		t.Fatal(err)
	}
	packs, routing := filepath.Join(state, packsSubdirName), filepath.Join(state, "routing")
	mustWrite(t, filepath.Join(packs, ".prev-moab-se-utah-0a1b2c3d", "kept"), "pack")
	mustWrite(t, filepath.Join(routing, ".prev-valhalla-job1", "kept"), "tiles")
	// A swap that finished but was not cleaned up must not roll back.
	mustWrite(t, filepath.Join(packs, "san-juan", "kept"), "new")
	mustWrite(t, filepath.Join(packs, ".prev-san-juan-0a1b2c3d", "kept"), "old")

	abandoned := []string{
		mustMkdir(t, filepath.Join(packs, ".acquire-pack-moab-1")),
		mustMkdir(t, filepath.Join(library, ".acquire-archive-1")),
		mustMkdir(t, filepath.Join(routing, ".valhalla-moab-1")),
		mustMkdir(t, filepath.Join(state, "backups", ".work-1")),
		mustMkdir(t, filepath.Join(state, "tmp", "tpr.abc")),
		mustMkdir(t, filepath.Join(packs, ".slice-1")),
		mustMkdir(t, filepath.Join(library, ".import-1")),
		mustMkdir(t, filepath.Join(library, stagingDirName, ".stage-1")),
		mustMkdir(t, filepath.Join(library, versionsDirName, ".replaced-leadville@1.0.0-0a1b2c3d", ".acquire-archive-1")),
	}
	cliOwned, discardCLIOwned, err := makeLockedStaging(filepath.Join(library, stagingDirName), ".stage-active-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(discardCLIOwned)

	// startServeProcess waits for /health, which is 503 while the active collection is missing.
	server := startServeProcess(t, buildTestBinary(t, ""), library, state)
	resp, err := http.Get(server.base + "/api/library")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var body struct {
		Entries []entry `json:"entries"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil || resp.StatusCode != http.StatusOK || len(body.Entries) == 0 {
		t.Fatalf("library after restart = %d, %d entries, %v", resp.StatusCode, len(body.Entries), err)
	}
	for path, want := range map[string]string{
		filepath.Join(packs, "moab-se-utah", "kept"):     "pack",
		filepath.Join(packs, "san-juan", "kept"):         "new",
		filepath.Join(routing, "valhalla_tiles", "kept"): "tiles",
	} {
		if got, err := os.ReadFile(path); err != nil || string(got) != want {
			t.Errorf("%s = %q, %v, want %q", path, got, err, want)
		}
	}
	abandoned[len(abandoned)-1] = filepath.Join(live, ".acquire-archive-1")
	for _, dir := range append(abandoned, filepath.Join(packs, ".prev-san-juan-0a1b2c3d")) {
		if _, err := os.Stat(dir); !os.IsNotExist(err) {
			t.Errorf("restart kept %s: %v", dir, err)
		}
	}
	if _, err := os.Stat(cliOwned); err != nil {
		t.Errorf("restart removed staging a CLI command may be using: %v", err)
	}
}

// A recovery pass in another process can look at a staging directory between
// its creation and its lock. The owner must notice that the name is gone and
// start over, not write gigabytes into a directory nothing can reach.
func TestStagingIsRebuiltWhenRecoveryRemovesItBeforeItIsLocked(t *testing.T) {
	parent := t.TempDir()
	dir, lock, err := newStagingDir(parent, ".stage-leadville@1.0.0-")
	if err != nil {
		t.Fatal(err)
	}
	if err := removeUnlockedStaging(parent, ".stage-"); err != nil {
		t.Fatalf("recovery pass over an unlocked staging directory: %v", err)
	}
	if lockStagingDir(dir, lock) {
		_ = lock.Close()
		t.Fatal("accepted a staging directory that recovery had already removed")
	}
	_ = lock.Close()

	staged, discard, err := makeLockedStaging(parent, ".stage-leadville@1.0.0-")
	if err != nil {
		t.Fatal(err)
	}
	defer discard()
	if err := os.WriteFile(filepath.Join(staged, "archive.pmtiles"), []byte("payload"), 0600); err != nil {
		t.Fatalf("staging after a lost race: %v", err)
	}
	if err := removeUnlockedStaging(parent, ".stage-"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(staged, "archive.pmtiles")); err != nil {
		t.Fatalf("recovery removed a locked staging directory: %v", err)
	}
}

// Staging that vanished between listing a directory and opening it is already
// clean. Reporting it as a failure would turn a harmless race into a startup
// warning and, for a caller that stops on error, into a refused restart.
func TestRecoveryTellsLiveVanishedAndAbandonedStagingApart(t *testing.T) {
	parent := t.TempDir()
	if removed, err := removeUnlockedStagingDir(filepath.Join(parent, ".import-1")); err != nil || removed {
		t.Fatalf("missing staging = %v, %v; want not removed and no error", removed, err)
	}
	live, discard, err := makeLockedStaging(parent, ".import-")
	if err != nil {
		t.Fatal(err)
	}
	defer discard()
	if removed, err := removeUnlockedStagingDir(live); err != nil || removed {
		t.Fatalf("locked staging = %v, %v; want not removed and no error", removed, err)
	}
	if _, err := os.Stat(live); err != nil {
		t.Fatalf("a live staging directory was removed: %v", err)
	}
	abandoned := mustMkdir(t, filepath.Join(parent, ".import-abandoned"))
	if removed, err := removeUnlockedStagingDir(abandoned); err != nil || !removed {
		t.Fatalf("abandoned staging = %v, %v; want removed and no error", removed, err)
	}
	if _, err := os.Stat(abandoned); !os.IsNotExist(err) {
		t.Fatalf("abandoned staging survived: %v", err)
	}
}

func TestRestartKeepsRunningSliceStagingAndRemovesItOnceKilled(t *testing.T) {
	library, _, basemap := setupPilotStyleLibraryAndPack(t)
	state, tools, bin := t.TempDir(), t.TempDir(), buildTestBinary(t, "")
	packs := mustMkdir(t, filepath.Join(state, packsSubdirName))
	mustWrite(t, filepath.Join(tools, "pmtiles"), "#!/bin/sh\nexec sleep 60\n")
	if err := os.Chmod(filepath.Join(tools, "pmtiles"), 0700); err != nil {
		t.Fatal(err)
	}
	b := basemap.Bounds
	slice := exec.Command(bin, "pack", "slice", "-library", library, "-archive", basemap.ID,
		"-bbox", fmt.Sprintf("%f,%f,%f,%f", b[0], b[1], b[2], b[3]), "-out", filepath.Join(packs, "corridor"))
	slice.Env = append(os.Environ(), "PATH="+tools+":"+os.Getenv("PATH"))
	slice.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := slice.Start(); err != nil {
		t.Fatal(err)
	}
	kill := sync.OnceFunc(func() {
		_ = syscall.Kill(-slice.Process.Pid, syscall.SIGKILL)
		_ = slice.Wait()
	})
	t.Cleanup(kill)
	staging := func() []string {
		found, _ := filepath.Glob(filepath.Join(packs, ".slice-*"))
		return found
	}
	eventually(t, "slice staging", func() bool { return len(staging()) == 1 })

	server := startServeProcess(t, bin, library, state)
	if len(staging()) != 1 {
		t.Fatal("a starting server removed the staging of a running slice")
	}
	_ = server.cmd.Process.Kill()
	<-server.done

	kill()
	if len(staging()) != 1 {
		t.Fatal("test did not reproduce an abandoned slice")
	}
	startServeProcess(t, bin, library, state)
	if left := staging(); len(left) != 0 {
		t.Errorf("restart kept abandoned staging %v", left)
	}
}

func TestFreeingSpaceWorksWhenTheLedgerCannotBeWritten(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root ignores directory permissions")
	}
	root, _, basemap := setupPilotStyleLibraryAndPack(t)
	state := t.TempDir()
	const token = "full-disk"
	srv := handlerWithOptions(root, "", nil, serveOptions{StateDir: state, OperatorToken: token})
	if err := os.Chmod(state, 0500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(state, 0700) })

	req := httptest.NewRequest(http.MethodDelete, "/api/operator/library/"+basemap.ID, nil)
	req.Header.Set("Authorization", "Bearer "+token)
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("delete with an unwritable ledger = %d %s", rec.Code, rec.Body)
	}
	if _, err := os.Stat(filepath.Join(root, basemap.ID)); !os.IsNotExist(err) {
		t.Fatalf("archive still on disk: %v", err)
	}
}

func TestCorruptLedgerIsSetAsideAndOperationsContinue(t *testing.T) {
	state := t.TempDir()
	const torn = `[{"id":"job-1","action":"sy`
	mustWrite(t, filepath.Join(state, "jobs.json"), torn)
	if records, err := readJobRecords(state); err != nil || len(records) != 0 {
		t.Fatalf("read corrupt ledger = %v, %v", records, err)
	}
	if err := runRecordedJob(state, "backup", "rig", "cli", func() (int64, string, error) { return 1, "ok", nil }); err != nil {
		t.Fatalf("job after corruption: %v", err)
	}
	if records, err := readJobRecords(state); err != nil || len(records) != 1 || records[0].Status != "succeeded" {
		t.Fatalf("new ledger = %+v, %v", records, err)
	}
	kept, err := filepath.Glob(filepath.Join(state, "jobs.json.corrupt-*"))
	if err != nil || len(kept) != 1 {
		t.Fatalf("set-aside ledgers = %v, %v", kept, err)
	}
	if got, err := os.ReadFile(kept[0]); err != nil || string(got) != torn {
		t.Fatalf("set-aside ledger = %q, %v", got, err)
	}
}

func TestSyncRecoversFromPowerLossInThePartialWorkspace(t *testing.T) {
	source, basemap, _ := createTestFlatLibrary(t, "Power Loss", -1061_000_000)
	bundle := buildTestCollection(t, source, "1.0.0")
	archive := filepath.Join(basemap.ID, "archive.pmtiles")
	info, err := os.Stat(filepath.Join(bundle, archive))
	if err != nil {
		t.Fatal(err)
	}
	for _, method := range []string{"copy", "rsync"} {
		t.Run(method, func(t *testing.T) {
			if _, err := exec.LookPath("rsync"); method == "rsync" && err != nil {
				t.Skip("rsync is not installed")
			}
			root := t.TempDir()
			partial := filepath.Join(root, stagingDirName, "leadville@1.0.0.partial")
			// The lock file was cut short, and the archive kept its size and time but not its data.
			mustWrite(t, filepath.Join(partial, ".manifest.lock"), `{"id":"lead`)
			lost := filepath.Join(partial, archive)
			mustWrite(t, lost, strings.Repeat("\x00", int(info.Size())))
			if err := os.Chtimes(lost, time.Now(), info.ModTime()); err != nil {
				t.Fatal(err)
			}
			if _, err := syncCollection(t.Context(), root, t.TempDir(), bundle, method, "cli"); err != nil {
				t.Fatalf("sync after power loss: %v", err)
			}
		})
	}
}

func TestSavedUserDataIsFlushedOnEveryCommit(t *testing.T) {
	store := newUserStore(t.TempDir())
	t.Cleanup(func() { _ = store.Close() })
	db, err := store.openWritable(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	var level int
	if err := db.QueryRow("PRAGMA synchronous;").Scan(&level); err != nil || level != 2 {
		t.Fatalf("synchronous = %d, %v, want 2 (FULL)", level, err)
	}
}

func TestRecoverCleansUnlockedPackAndCollectionBuildButKeepsLocked(t *testing.T) {
	root, state := t.TempDir(), t.TempDir()
	packsRoot := filepath.Join(state, packsSubdirName)
	versionsRoot := filepath.Join(root, versionsDirName)
	mustMkdir(t, packsRoot)
	mustMkdir(t, versionsRoot)

	abandoned := []string{
		mustMkdir(t, filepath.Join(packsRoot, ".pack-crashed-1")),
		mustMkdir(t, filepath.Join(root, ".pack-crashed-2")),
		mustMkdir(t, filepath.Join(versionsRoot, ".collection-build-crashed-1")),
		mustMkdir(t, filepath.Join(root, ".collection-build-crashed-2")),
		mustMkdir(t, filepath.Join(state, ".restore-crashed-1")),
	}
	for _, dir := range abandoned {
		mustWrite(t, filepath.Join(dir, "partial.bin"), "stale")
	}

	lockedPack, discardPack, err := makeLockedStaging(packsRoot, ".pack-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(discardPack)
	lockedCollection, discardCollection, err := makeLockedStaging(versionsRoot, ".collection-build-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(discardCollection)
	lockedRestore, discardRestore, err := makeLockedStaging(state, ".restore-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(discardRestore)

	if err := recoverInterruptedSwaps(root, state); err != nil {
		t.Fatalf("recoverInterruptedSwaps: %v", err)
	}
	for _, dir := range abandoned {
		if _, err := os.Stat(dir); !os.IsNotExist(err) {
			t.Errorf("recovery left abandoned staging behind: %s (%v)", dir, err)
		}
	}
	for _, live := range []string{lockedPack, lockedCollection, lockedRestore} {
		if _, err := os.Stat(live); err != nil {
			t.Errorf("recovery removed actively locked staging %s: %v", live, err)
		}
	}
}

func TestBuildPackAndCollectionCleanUnlockedSiblingsAndKeepLocked(t *testing.T) {
	source, _, _ := createTestFlatLibrary(t, "Locked Staging", -1061_000_000)
	packParent := t.TempDir()
	abandonedPack := mustMkdir(t, filepath.Join(packParent, ".pack-abandoned"))
	lockedPack, discardPack, err := makeLockedStaging(packParent, ".pack-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(discardPack)

	pointsPath := filepath.Join(t.TempDir(), "places.geojson")
	mustWrite(t, pointsPath, `{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[-106.29,39.25]},"properties":{"name":"Leadville","place":"town"}}]}`)
	inv, err := scan(source)
	if err != nil || len(inv.Entries) == 0 {
		t.Fatalf("scan: %v", err)
	}
	var basemapID string
	for _, e := range inv.Entries {
		if e.Format == "" {
			basemapID = e.ID
			break
		}
	}
	if basemapID == "" {
		t.Fatalf("no PMTiles basemap entry in %+v", inv.Entries)
	}
	packOut := filepath.Join(packParent, "leadville-pack")
	manifest := packManifest{Version: 1}
	if err := buildPack(t.Context(), source, basemapID, pointsPath, packOut, &manifest); err != nil {
		t.Fatalf("buildPack: %v", err)
	}
	if _, err := os.Stat(abandonedPack); !os.IsNotExist(err) {
		t.Errorf("buildPack left abandoned .pack- staging behind: %v", err)
	}
	if _, err := os.Stat(lockedPack); err != nil {
		t.Errorf("buildPack removed locked sibling .pack- staging: %v", err)
	}

	colParent := t.TempDir()
	abandonedCol := mustMkdir(t, filepath.Join(colParent, ".collection-build-abandoned"))
	lockedCol, discardCol, err := makeLockedStaging(colParent, ".collection-build-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(discardCol)

	colOut := filepath.Join(colParent, "bundle")
	if _, err := buildCollectionFromLibrary(buildCollectionInput{
		FromLibrary: source,
		ID:          "leadville",
		Version:     "1.0.0",
		Title:       "Leadville",
		Vintage:     "2026-12-24",
		Source:      "https://example.org/c",
		License:     "ODbL-1.0",
		Attribution: "OSM",
		OutDir:      colOut,
	}); err != nil {
		t.Fatalf("buildCollectionFromLibrary: %v", err)
	}
	if _, err := os.Stat(abandonedCol); !os.IsNotExist(err) {
		t.Errorf("buildCollection left abandoned .collection-build- staging behind: %v", err)
	}
	if _, err := os.Stat(lockedCol); err != nil {
		t.Errorf("buildCollection removed locked sibling .collection-build- staging: %v", err)
	}
}
