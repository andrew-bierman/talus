package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/sys/unix"

	"talus/internal/places"
)

func createTestFlatLibrary(t *testing.T, title string, eastDeg int32) (string, entry, entry) {
	t.Helper()
	lib := t.TempDir()
	header := make([]byte, 256)
	copy(header, "PMTiles\x03")
	west := int32(-1065_000_000) // -106.5
	south := int32(391_000_000)  // 39.1
	north := int32(394_000_000)  // 39.4
	binary.LittleEndian.PutUint32(header[102:], uint32(west))
	binary.LittleEndian.PutUint32(header[106:], uint32(south))
	binary.LittleEndian.PutUint32(header[110:], uint32(eastDeg))
	binary.LittleEndian.PutUint32(header[114:], uint32(north))
	for i := 127; i < len(header); i++ {
		header[i] = byte(i) ^ byte(len(title))
	}
	pmFile := filepath.Join(t.TempDir(), "basemap.pmtiles")
	if err := os.WriteFile(pmFile, header, 0644); err != nil {
		t.Fatal(err)
	}
	basemap, err := importArchive(lib, pmFile, entry{
		Title:       title,
		Source:      "https://example.org/basemap.pmtiles",
		Attribution: "OpenStreetMap contributors",
		License:     "ODbL-1.0",
	}, "")
	if err != nil {
		t.Fatal(err)
	}

	overlayPath := filepath.Join(t.TempDir(), "mvum.geojson")
	overlayJSON := `{"type":"FeatureCollection","features":[{"type":"Feature","properties":{"route":"FS-105","title":"` + title + `"},"geometry":{"type":"LineString","coordinates":[[-106.45,39.18],[-106.25,39.32]]}}]}`
	if err := os.WriteFile(overlayPath, []byte(overlayJSON), 0644); err != nil {
		t.Fatal(err)
	}
	overlay, err := importArchive(lib, overlayPath, entry{
		Title:       title + " MVUM",
		Source:      "https://example.org/mvum.geojson",
		Attribution: "USFS",
		License:     "Public Domain",
	}, "")
	if err != nil {
		t.Fatal(err)
	}
	return lib, basemap, overlay
}

func TestStagedCollectionInterruptedUpdateRestartAndRollback(t *testing.T) {
	srcLibV1, basemapV1, _ := createTestFlatLibrary(t, "Leadville v1", -1061_000_000)
	srcLibV2, basemapV2, _ := createTestFlatLibrary(t, "Leadville v2", -1060_000_000)

	bundleV1 := filepath.Join(t.TempDir(), "leadville-v1")
	if err := run([]string{
		"collection", "build",
		"-from-library", srcLibV1,
		"-id", "leadville",
		"-version", "2026.11.01",
		"-title", "Leadville Corridor v1",
		"-vintage", "2026-11-01",
		"-source", "https://example.org/collections/leadville",
		"-license", "ODbL-1.0",
		"-attribution", "OpenStreetMap, USFS",
		"-out", bundleV1,
	}); err != nil {
		t.Fatalf("build v1 collection: %v", err)
	}

	bundleV2 := filepath.Join(t.TempDir(), "leadville-v2")
	if err := run([]string{
		"collection", "build",
		"-from-library", srcLibV2,
		"-id", "leadville",
		"-version", "2026.11.29",
		"-title", "Leadville Corridor v2",
		"-vintage", "2026-11-29",
		"-source", "https://example.org/collections/leadville",
		"-license", "ODbL-1.0",
		"-attribution", "OpenStreetMap, USFS",
		"-out", bundleV2,
	}); err != nil {
		t.Fatalf("build v2 collection: %v", err)
	}

	fieldRoot := t.TempDir()
	stateDir := filepath.Join(t.TempDir(), "state")

	// Stage and activate v1 via CLI.
	if err := run([]string{"collection", "stage", "-library", fieldRoot, "-state", stateDir, bundleV1}); err != nil {
		t.Fatalf("stage v1: %v", err)
	}
	if err := run([]string{"collection", "activate", "-library", fieldRoot, "-state", stateDir, "leadville@2026.11.01"}); err != nil {
		t.Fatalf("activate v1: %v", err)
	}

	assertServingArchive := func(serverHandler http.Handler, wantID, absentID string) {
		t.Helper()
		rec := httptest.NewRecorder()
		serverHandler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/library", nil))
		if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), wantID) {
			t.Fatalf("/api/library = %d %s, want archive %s", rec.Code, rec.Body.String(), wantID)
		}
		if absentID != "" && strings.Contains(rec.Body.String(), absentID) {
			t.Fatalf("/api/library unexpectedly exposed %s: %s", absentID, rec.Body.String())
		}
		arcRec := httptest.NewRecorder()
		serverHandler.ServeHTTP(arcRec, httptest.NewRequest(http.MethodGet, "/archives/"+wantID, nil))
		if arcRec.Code != http.StatusOK || arcRec.Body.Len() != int(basemapV1.Bytes) {
			t.Fatalf("GET /archives/%s = %d (%d bytes)", wantID, arcRec.Code, arcRec.Body.Len())
		}
	}

	assertServingArchive(handler(fieldRoot, "", nil), basemapV1.ID, "")

	// Simulate a corrupted update in bundleV2 (same-size byte flip in basemap) AND a leftover interrupted .partial dir.
	partialResidue := filepath.Join(fieldRoot, "staging", "leadville@2026.11.29.partial")
	if err := os.MkdirAll(partialResidue, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(partialResidue, "truncated.bin"), []byte("half-written"), 0600); err != nil {
		t.Fatal(err)
	}

	corruptV2 := filepath.Join(t.TempDir(), "corrupt-v2")
	if err := copyTreeForTest(bundleV2, corruptV2); err != nil {
		t.Fatal(err)
	}
	v2BasemapPath := filepath.Join(corruptV2, basemapV2.ID, "archive.pmtiles")
	rawV2, err := os.ReadFile(v2BasemapPath)
	if err != nil {
		t.Fatal(err)
	}
	rawV2[len(rawV2)-1] ^= 0xff // Same byte length, invalid SHA-256.
	if err := os.WriteFile(v2BasemapPath, rawV2, 0644); err != nil {
		t.Fatal(err)
	}

	if err := run([]string{"collection", "stage", "-library", fieldRoot, "-state", stateDir, corruptV2}); err == nil {
		t.Fatal("accepted corrupted v2 collection during staging")
	}
	if _, err := os.Stat(filepath.Join(fieldRoot, "staging", "leadville@2026.11.29")); !os.IsNotExist(err) {
		t.Fatalf("corrupted v2 promoted into verified staging: %v", err)
	}

	// Simulate full server restart after interrupted/failed update: recreate HTTP handler from disk state.
	restartedHandler := handler(fieldRoot, "", nil)
	assertServingArchive(restartedHandler, basemapV1.ID, basemapV2.ID)
	if err := verify(fieldRoot); err != nil {
		t.Fatalf("verify after failed update: %v", err)
	}

	// Confirm the failed stage was recorded in the persistent job ledger.
	jobs, err := readJobRecords(stateDir)
	if err != nil {
		t.Fatal(err)
	}
	if len(jobs) == 0 || jobs[0].Action != "stage" || jobs[0].Status != "failed" || !strings.Contains(jobs[0].Error, "checksum") {
		t.Fatalf("expected newest job to record failed stage checksum error, got %+v", jobs)
	}

	// Remove synthetic interrupted residue, cleanly stage and activate valid v2, then verify v2 serves.
	if err := os.RemoveAll(partialResidue); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"collection", "stage", "-library", fieldRoot, "-state", stateDir, "-activate", bundleV2}); err != nil {
		t.Fatalf("stage + activate valid v2: %v", err)
	}
	assertServingArchive(handler(fieldRoot, "", nil), basemapV2.ID, basemapV1.ID)

	// Roll back to v1 and prove v1 is restored cleanly across server restart.
	if err := run([]string{"collection", "rollback", "-library", fieldRoot, "-state", stateDir}); err != nil {
		t.Fatalf("rollback to v1: %v", err)
	}
	assertServingArchive(handler(fieldRoot, "", nil), basemapV1.ID, basemapV2.ID)
	if err := verify(fieldRoot); err != nil {
		t.Fatalf("verify after rollback: %v", err)
	}
}

func TestCollectionSyncResumableCopyAndRsync(t *testing.T) {
	ctx := context.Background()
	srcLib, basemap, _ := createTestFlatLibrary(t, "Leadville Sync", -1061_500_000)
	bundle := filepath.Join(t.TempDir(), "bundle")
	manifest, err := buildCollectionFromLibrary(buildCollectionInput{
		FromLibrary: srcLib,
		OutDir:      bundle,
		ID:          "leadville",
		Version:     "1.2.0",
		Title:       "Leadville Sync",
		Vintage:     "2026-11-29",
		Source:      "https://example.org/sync",
		License:     "ODbL-1.0",
		Attribution: "OpenStreetMap",
	})
	if err != nil {
		t.Fatal(err)
	}

	// 1. Test resumable copy from valid partial prefix + corrupted partial prefix recovery.
	copyRoot := t.TempDir()
	stateDir := filepath.Join(t.TempDir(), "state")
	key := collectionKey(manifest.ID, manifest.Version)
	partialDir := filepath.Join(copyRoot, "staging", key+".partial")
	partialMap := filepath.Join(partialDir, basemap.ID, "archive.pmtiles")
	if err := os.MkdirAll(filepath.Dir(partialMap), 0700); err != nil {
		t.Fatal(err)
	}
	manifestBytes, _ := json.Marshal(manifest)
	if err := os.WriteFile(filepath.Join(partialDir, ".manifest.lock"), manifestBytes, 0600); err != nil {
		t.Fatal(err)
	}
	fullMapBytes, err := os.ReadFile(filepath.Join(bundle, basemap.ID, "archive.pmtiles"))
	if err != nil {
		t.Fatal(err)
	}
	// Pre-populate first 100 valid bytes to simulate an interrupted prior transfer.
	if err := os.WriteFile(partialMap, fullMapBytes[:100], 0644); err != nil {
		t.Fatal(err)
	}
	summary, err := syncCollection(ctx, copyRoot, stateDir, bundle, "copy", "cli")
	if err != nil {
		t.Fatalf("resumable copy sync: %v", err)
	}
	if summary.Key != key || summary.State != "staged" {
		t.Fatalf("unexpected sync summary: %+v", summary)
	}

	// Corrupt partial prefix case: ensure sync detects bad prefix, truncates, and recovers cleanly.
	corruptPrefixRoot := t.TempDir()
	badPartialDir := filepath.Join(corruptPrefixRoot, "staging", key+".partial")
	badPartialMap := filepath.Join(badPartialDir, basemap.ID, "archive.pmtiles")
	if err := os.MkdirAll(filepath.Dir(badPartialMap), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(badPartialDir, ".manifest.lock"), manifestBytes, 0600); err != nil {
		t.Fatal(err)
	}
	badPrefix := bytes.Repeat([]byte{0xaa}, 100)
	if err := os.WriteFile(badPartialMap, badPrefix, 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := syncCollection(ctx, corruptPrefixRoot, stateDir, bundle, "copy", "cli"); err != nil {
		t.Fatalf("sync with corrupt partial prefix failed to recover: %v", err)
	}

	// 2. Test rsync mode when rsync is available on the host.
	if _, lookErr := exec.LookPath("rsync"); lookErr == nil {
		rsyncRoot := t.TempDir()
		if err := run([]string{"collection", "sync", "-library", rsyncRoot, "-state", stateDir, "-method", "rsync", "-activate", bundle}); err != nil {
			t.Fatalf("rsync collection sync + activate: %v", err)
		}
		inv, err := scan(rsyncRoot)
		if err != nil || len(inv.Entries) != 2 {
			t.Fatalf("scan after rsync activate = %+v, %v", inv, err)
		}
	}
}

func TestCollectionSurfacesMissingDependenciesWhileKeepingLayersUsable(t *testing.T) {
	srcLib, basemap, overlay := createTestFlatLibrary(t, "Leadville Deps", -1061_200_000)
	bundle := filepath.Join(t.TempDir(), "deps-bundle")
	manifest, err := buildCollectionFromLibrary(buildCollectionInput{
		FromLibrary: srcLib,
		OutDir:      bundle,
		ID:          "leadville",
		Version:     "2.1.0",
		Title:       "Leadville Partial Capabilities",
		Vintage:     "2026-11-29",
		Source:      "https://example.org/deps",
		License:     "ODbL-1.0",
		Attribution: "OpenStreetMap",
		Dependencies: []CollectionDependency{
			{
				Name:         "regional-search",
				Kind:         "artifact",
				Role:         "search",
				ArtifactPath: "pack/search.sqlite",
				Description:  "Offline FTS5 place index",
			},
			{
				Name:        "valhalla-routing",
				Kind:        "service",
				Role:        "routing",
				Service:     "ROUTING",
				Description: "Local Valhalla routing engine",
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	// Also add an optional routing graph artifact to manifest.Artifacts that is absent on disk.
	manifest.Artifacts = append(manifest.Artifacts, CollectionArtifact{
		ID:       "routing-tiles",
		Role:     "routing",
		Path:     "routing/valhalla_tiles.tar",
		Bytes:    1024,
		SHA256:   strings.Repeat("a", 64),
		Optional: true,
	})
	manifest.TotalBytes += 1024
	if err := writeCollectionManifestFile(bundle, manifest); err != nil {
		t.Fatal(err)
	}

	fieldRoot := t.TempDir()
	stateDir := filepath.Join(t.TempDir(), "state")
	if _, err := stageCollection(fieldRoot, stateDir, bundle, "cli"); err != nil {
		t.Fatalf("stage with absent optional dependencies: %v", err)
	}
	if _, err := activateCollection(fieldRoot, stateDir, "leadville", "cli"); err != nil {
		t.Fatalf("activate with absent optional dependencies: %v", err)
	}

	ins, err := inspectCollection(fieldRoot, "active", nil)
	if err != nil {
		t.Fatal(err)
	}
	if !ins.Verified || len(ins.UsableLayers) != 2 {
		t.Fatalf("expected 2 usable layers and verified=true, got %+v", ins)
	}
	if len(ins.MissingDependencies) != 3 {
		t.Fatalf("expected 3 missing dependencies (optional artifact + declared search artifact + unconfigured ROUTING), got %+v", ins.MissingDependencies)
	}

	// Configuring ROUTING removes the service dependency warning while still surfacing missing artifacts.
	insWithRouting, err := inspectCollection(fieldRoot, "active", map[string]string{"ROUTING": "http://127.0.0.1:8093/status"})
	if err != nil {
		t.Fatal(err)
	}
	if len(insWithRouting.MissingDependencies) != 2 {
		t.Fatalf("expected 2 missing dependencies once ROUTING is configured, got %+v", insWithRouting.MissingDependencies)
	}

	// Verify both map layers remain completely usable over HTTP.
	srv := handler(fieldRoot, "", nil)
	for _, id := range []string{basemap.ID, overlay.ID} {
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/archives/"+id, nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("expected layer %s to remain usable, got HTTP %d", id, rec.Code)
		}
	}
}

func TestCollectionRejectsTraversalAndEscapingSymlink(t *testing.T) {
	badManifest := CollectionManifest{
		SchemaVersion: 1,
		ID:            "leadville",
		Version:       "1.0.0",
		Title:         "Bad",
		Bounds:        [4]float64{-106.5, 39.1, -106.1, 39.4},
		Vintage:       "2026-11-29",
		Source:        "https://example.org/bad",
		License:       "CC0",
		Attribution:   "Test",
		TotalBytes:    10,
		Artifacts: []CollectionArtifact{{
			ID:     "escape",
			Role:   "basemap",
			Path:   "../outside.pmtiles",
			Bytes:  10,
			SHA256: strings.Repeat("b", 64),
		}},
	}
	if err := validateCollectionManifest(badManifest); err == nil {
		t.Fatal("accepted path traversal in artifact path")
	}

	root := t.TempDir()
	outside := t.TempDir()
	if err := os.Symlink(outside, filepath.Join(root, "active")); err != nil {
		t.Fatal(err)
	}
	if _, err := scan(root); err == nil {
		t.Fatal("scan accepted absolute active symlink escaping library root")
	}
}

func TestCollectionStagingWriteFailureLeavesActiveIntact(t *testing.T) {
	srcV1, basemapV1, _ := createTestFlatLibrary(t, "Disk Gate v1", -1061_000_000)
	srcV2, _, _ := createTestFlatLibrary(t, "Disk Gate v2", -1060_000_000)

	bundleV1 := filepath.Join(t.TempDir(), "v1")
	bundleV2 := filepath.Join(t.TempDir(), "v2")
	for _, item := range []struct{ src, ver, out string }{{srcV1, "1.0.0", bundleV1}, {srcV2, "2.0.0", bundleV2}} {
		if _, err := buildCollectionFromLibrary(buildCollectionInput{
			FromLibrary: item.src,
			OutDir:      item.out,
			ID:          "leadville",
			Version:     item.ver,
			Title:       "Disk Gate " + item.ver,
			Vintage:     "2026-11-29",
			Source:      "https://example.org/disk",
			License:     "ODbL-1.0",
			Attribution: "OSM",
		}); err != nil {
			t.Fatal(err)
		}
	}

	for _, tc := range []struct {
		name         string
		breakStaging func(t *testing.T, stagingDir string)
	}{
		{
			// Write exhaustion or a read-only remount mid-deployment.
			name: "read-only staging directory",
			breakStaging: func(t *testing.T, stagingDir string) {
				if os.Geteuid() == 0 {
					t.Skip("root ignores directory permissions")
				}
				if err := os.Chmod(stagingDir, 0500); err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() { _ = os.Chmod(stagingDir, 0755) })
			},
		},
		{
			// A file left where the staging directory belongs, as a failed copy
			// or a backup tool can leave it. No user, root included, can stage
			// through it, so this covers the invariant on every host.
			name: "staging path is a file",
			breakStaging: func(t *testing.T, stagingDir string) {
				if err := os.RemoveAll(stagingDir); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(stagingDir, []byte("not a directory"), 0600); err != nil {
					t.Fatal(err)
				}
			},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fieldRoot := t.TempDir()
			stateDir := filepath.Join(t.TempDir(), "state")
			if _, err := stageCollection(fieldRoot, stateDir, bundleV1, "cli"); err != nil {
				t.Fatal(err)
			}
			if _, err := activateCollection(fieldRoot, stateDir, "leadville@1.0.0", "cli"); err != nil {
				t.Fatal(err)
			}

			tc.breakStaging(t, filepath.Join(fieldRoot, stagingDirName))

			if _, err := stageCollection(fieldRoot, stateDir, bundleV2, "cli"); err == nil {
				t.Fatal("staging succeeded although the staging directory was unusable")
			}

			// Active collection must continue serving v1 across restart.
			rec := httptest.NewRecorder()
			handler(fieldRoot, "", nil).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/library", nil))
			if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), basemapV1.ID) {
				t.Fatalf("active collection degraded after staging write failure: %d %s", rec.Code, rec.Body.String())
			}
		})
	}
}

func TestStorageDisconnectAndLiveReattachRecovery(t *testing.T) {
	srcV1, basemapV1, _ := createTestFlatLibrary(t, "Remount v1", -1061_000_000)
	bundleV1 := filepath.Join(t.TempDir(), "v1")
	if _, err := buildCollectionFromLibrary(buildCollectionInput{
		FromLibrary: srcV1,
		OutDir:      bundleV1,
		ID:          "leadville",
		Version:     "1.0.0",
		Title:       "Remount v1",
		Vintage:     "2026-11-29",
		Source:      "https://example.org/remount",
		License:     "ODbL-1.0",
		Attribution: "OSM",
	}); err != nil {
		t.Fatal(err)
	}

	usbVolume := t.TempDir()
	mountParent := t.TempDir()
	mountLink := filepath.Join(mountParent, "usb-mount")
	if err := os.Symlink(usbVolume, mountLink); err != nil {
		t.Fatal(err)
	}
	stateDir := t.TempDir()
	if _, err := stageCollection(mountLink, stateDir, bundleV1, "cli"); err != nil {
		t.Fatal(err)
	}
	if _, err := activateCollection(mountLink, stateDir, "leadville@1.0.0", "cli"); err != nil {
		t.Fatal(err)
	}

	srv := handlerWithOptions(mountLink, "", nil, serveOptions{
		ListenAddr:    "127.0.0.1:8090",
		StateDir:      stateDir,
		OperatorToken: "remount-token",
	})

	// Initial healthy read.
	rec1 := httptest.NewRecorder()
	srv.ServeHTTP(rec1, httptest.NewRequest(http.MethodGet, "/health", nil))
	if rec1.Code != http.StatusOK {
		t.Fatalf("initial /health = %d, want 200", rec1.Code)
	}

	// Simulate surprise drive disconnect while server stays up.
	if err := os.Remove(mountLink); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/health", "/api/library", "/api/collections"} {
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusServiceUnavailable {
			t.Fatalf("disconnected %s = %d, want 503", path, rec.Code)
		}
	}

	// Simulate drive re-attach -> same running server recovers immediately to 200.
	if err := os.Symlink(usbVolume, mountLink); err != nil {
		t.Fatal(err)
	}
	rec2 := httptest.NewRecorder()
	srv.ServeHTTP(rec2, httptest.NewRequest(http.MethodGet, "/api/library", nil))
	if rec2.Code != http.StatusOK || !strings.Contains(rec2.Body.String(), basemapV1.ID) {
		t.Fatalf("reattached /api/library = %d %s", rec2.Code, rec2.Body.String())
	}
}

func TestCheckLocalRepoHygieneGuard(t *testing.T) {
	scriptSrc, err := os.ReadFile(filepath.Join(repoRootDir(t), "scripts", "check-local.sh"))
	if err != nil {
		t.Fatal(err)
	}
	tmpdirLibSrc, err := os.ReadFile(filepath.Join(repoRootDir(t), "scripts", "lib", "tmpdir.sh"))
	if err != nil {
		t.Fatal(err)
	}
	repo := t.TempDir()
	if err := os.MkdirAll(filepath.Join(repo, "scripts", "lib"), 0755); err != nil {
		t.Fatal(err)
	}
	scriptDst := filepath.Join(repo, "scripts", "check-local.sh")
	if err := os.WriteFile(scriptDst, scriptSrc, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, "scripts", "lib", "tmpdir.sh"), tmpdirLibSrc, 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, "bun.lock"), []byte("lock\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, "compose.yaml"), []byte("services:\n  library:\n    image: talus\n"), 0644); err != nil {
		t.Fatal(err)
	}

	runGit := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = repo
		cmd.Env = append(os.Environ(),
			"GIT_AUTHOR_NAME=Test", "GIT_AUTHOR_EMAIL=test@example.org",
			"GIT_COMMITTER_NAME=Test", "GIT_COMMITTER_EMAIL=test@example.org",
		)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v (%s)", args, err, out)
		}
	}
	runHygiene := func() error {
		cmd := exec.Command("bash", "scripts/check-local.sh", "--only", "repo-hygiene")
		cmd.Dir = repo
		cmd.Env = append(os.Environ(), "TMPDIR="+t.TempDir())
		_, err := cmd.CombinedOutput()
		return err
	}

	runGit("init", "-q")
	runGit("add", ".")
	runGit("commit", "-qm", "clean baseline")

	if err := runHygiene(); err != nil {
		t.Fatalf("expected clean repo to pass repo-hygiene, got %v", err)
	}

	// 1. Simulated home-directory path leak must fail.
	leakPath := "/" + "home" + "/operator-laptop/private-notes.md"
	if err := os.WriteFile(filepath.Join(repo, "NOTES.md"), []byte("See "+leakPath+"\n"), 0644); err != nil {
		t.Fatal(err)
	}
	runGit("add", "NOTES.md")
	runGit("commit", "-qm", "leak path")
	if err := runHygiene(); err == nil {
		t.Fatal("expected repo-hygiene to fail on home-directory path leak")
	}
	runGit("rm", "-q", "NOTES.md")
	runGit("commit", "-qm", "remove leak")

	// 2. Non-Bun lockfile must fail.
	npmLock := filepath.Join(repo, "package-lock.json")
	if err := os.WriteFile(npmLock, []byte("{}"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := runHygiene(); err == nil {
		t.Fatal("expected repo-hygiene to fail when package-lock.json exists")
	}
	_ = os.Remove(npmLock)

	// 3. Host Docker socket mount in compose.yaml must fail.
	sockRef := "/var/run/" + "docker.sock"
	if err := os.WriteFile(filepath.Join(repo, "compose.yaml"), []byte("volumes:\n  - "+sockRef+":"+sockRef+"\n"), 0644); err != nil {
		t.Fatal(err)
	}
	runGit("add", "compose.yaml")
	runGit("commit", "-qm", "mount docker sock")
	if err := runHygiene(); err == nil {
		t.Fatal("expected repo-hygiene to fail on docker.sock exposure")
	}
}

func TestCollectionBuildStageAndActivateWithElevationDEM(t *testing.T) {
	flatLib := t.TempDir()
	bounds := [4]float64{168.35, -45.25, 169.10, -44.80}

	basemapPM := buildSyntheticPMTiles(t, "col-basemap.pmtiles", 1, 0, 14, bounds, map[string]any{
		"vector_layers": []map[string]any{{"id": "earth"}},
	})
	demPM := buildSyntheticPMTiles(t, "col-elevation-dem.pmtiles", 2, 9, 11, bounds, map[string]any{
		"name":     "Terrarium RGB 3D Elevation DEM",
		"encoding": "terrarium",
	})

	if _, err := importArchive(flatLib, basemapPM, entry{
		Role:        "basemap",
		Title:       "Queenstown Basemap",
		Source:      "https://build.protomaps.com/20261212.pmtiles",
		Attribution: "OSM · Protomaps",
		License:     "ODbL-1.0",
	}, ""); err != nil {
		t.Fatal(err)
	}
	demItem, err := importArchive(flatLib, demPM, entry{
		Role:        "elevation-dem",
		Title:       "Queenstown 3D Elevation DEM",
		Source:      "https://registry.opendata.aws/terrain-tiles/",
		Attribution: "AWS Mapzen Terrarium",
		License:     "ODbL-1.0 / Public Domain",
	}, "")
	if err != nil {
		t.Fatal(err)
	}

	colBundle := filepath.Join(t.TempDir(), "queenstown-col")
	manifest, err := buildCollectionFromLibrary(buildCollectionInput{
		FromLibrary: flatLib,
		OutDir:      colBundle,
		ID:          "queenstown-southern-alps-nz",
		Version:     "2026.12.12",
		Title:       "Queenstown & Southern Alps, NZ",
		Vintage:     "2026-12-12",
		Source:      "https://build.protomaps.com/20261212.pmtiles",
		License:     "ODbL-1.0 / Public Domain",
		Attribution: "OSM · Protomaps · AWS Mapzen Terrarium",
	})
	if err != nil {
		t.Fatalf("buildCollectionFromLibrary with elevation-dem failed: %v", err)
	}
	sawDEMArtifact := false
	for _, art := range manifest.Artifacts {
		if art.ID == demItem.ID && art.Role == "elevation-dem" {
			sawDEMArtifact = true
		}
	}
	if !sawDEMArtifact {
		t.Fatalf("expected elevation-dem artifact in collection.json, got %+v", manifest.Artifacts)
	}

	rigRoot := t.TempDir()
	stateDir := filepath.Join(t.TempDir(), "state")
	if _, err := stageCollection(rigRoot, stateDir, colBundle, "test"); err != nil {
		t.Fatalf("stageCollection with elevation-dem failed: %v", err)
	}
	if _, err := activateCollection(rigRoot, stateDir, "queenstown-southern-alps-nz@2026.12.12", "test"); err != nil {
		t.Fatalf("activateCollection with elevation-dem failed: %v", err)
	}
	if err := verify(rigRoot); err != nil {
		t.Fatalf("verify active collection with elevation-dem failed: %v", err)
	}
}

func TestSyncReconcilesStaleRunningCLIJobs(t *testing.T) {
	srcLib, _, _ := createTestFlatLibrary(t, "Leadville Stale Sync", -1061_000_000)
	bundle := filepath.Join(t.TempDir(), "leadville-v2")
	if err := run([]string{
		"collection", "build",
		"-from-library", srcLib,
		"-id", "leadville",
		"-version", "2026.11.29",
		"-title", "Leadville Corridor v2",
		"-vintage", "2026-11-29",
		"-source", "https://example.org/collections/leadville",
		"-license", "ODbL-1.0",
		"-attribution", "OpenStreetMap, USFS",
		"-out", bundle,
	}); err != nil {
		t.Fatalf("build collection: %v", err)
	}

	fieldRoot := t.TempDir()
	stateDir := filepath.Join(t.TempDir(), "state")
	earlier := time.Now().UTC().Add(-2 * time.Minute).Format(time.RFC3339Nano)

	// Seed an orphaned running CLI sync job (as left behind after SIGKILL),
	// plus an unrelated target and a non-CLI job that must remain untouched.
	seedJobs := []JobRecord{
		{
			ID:        "job-stale-sync",
			Kind:      "sync",
			Action:    "sync",
			Target:    "leadville@2026.11.29",
			Trigger:   "cli",
			Status:    "running",
			Stage:     "running",
			StartedAt: earlier,
		},
		{
			ID:        "job-other-target",
			Kind:      "sync",
			Action:    "sync",
			Target:    "moab@2026.11.29",
			Trigger:   "cli",
			Status:    "running",
			Stage:     "running",
			StartedAt: earlier,
		},
		{
			ID:        "job-api-acquire",
			Kind:      "acquire",
			Action:    "acquire",
			Target:    "leadville@2026.11.29",
			Trigger:   "operator-api",
			Status:    "running",
			Stage:     "running",
			StartedAt: earlier,
		},
	}
	for _, rec := range seedJobs {
		if err := upsertJobRecord(stateDir, rec); err != nil {
			t.Fatalf("seed job %s: %v", rec.ID, err)
		}
	}

	// First verify a live flock holder prevents a contending sync from falsely reconciling.
	partialDir := filepath.Join(fieldRoot, "staging", "leadville@2026.11.29.partial")
	if err := os.MkdirAll(partialDir, 0700); err != nil {
		t.Fatal(err)
	}
	heldLock, err := os.OpenFile(partialDir, os.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW, 0)
	if err != nil {
		t.Fatal(err)
	}
	if err := unix.Flock(int(heldLock.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		heldLock.Close()
		t.Fatal(err)
	}
	if err := run([]string{"collection", "sync", "-library", fieldRoot, "-state", stateDir, "-method", "copy", bundle}); err == nil {
		heldLock.Close()
		t.Fatal("expected sync to fail while partial lock is held by a live process")
	}
	heldLock.Close()

	jobsBeforeRetry, err := readJobRecords(stateDir)
	if err != nil {
		t.Fatalf("readJobRecords before retry: %v", err)
	}
	for _, j := range jobsBeforeRetry {
		if j.ID == "job-stale-sync" && j.Status != "running" {
			t.Fatalf("live-locked sync must not reconcile active job, got status=%q", j.Status)
		}
	}

	// Once the prior process terminates and releases the flock, resumed sync reconciles the stale job.
	if err := run([]string{"collection", "sync", "-library", fieldRoot, "-state", stateDir, "-method", "copy", bundle}); err != nil {
		t.Fatalf("resumed sync failed: %v", err)
	}

	jobs, err := readJobRecords(stateDir)
	if err != nil {
		t.Fatalf("readJobRecords: %v", err)
	}
	byID := make(map[string]JobRecord, len(jobs))
	var succeededSync bool
	for _, j := range jobs {
		byID[j.ID] = j
		if j.Action == "sync" && j.Target == "leadville@2026.11.29" && j.Status == "succeeded" {
			succeededSync = true
		}
	}
	if !succeededSync {
		t.Fatalf("expected resumed sync job to succeed, got %+v", jobs)
	}

	stale, ok := byID["job-stale-sync"]
	if !ok {
		t.Fatalf("missing job-stale-sync in %+v", jobs)
	}
	if stale.Status != "failed" || stale.Stage != "failed" {
		t.Fatalf("expected job-stale-sync to transition to failed, got status=%q stage=%q", stale.Status, stale.Stage)
	}
	if stale.Error != staleInterruptedJobError {
		t.Fatalf("expected error %q, got %q", staleInterruptedJobError, stale.Error)
	}
	if stale.FinishedAt == "" {
		t.Fatalf("expected FinishedAt to be set on reconciled stale job: %+v", stale)
	}
	if byID["job-other-target"].Status != "running" {
		t.Fatalf("unrelated target job must remain running, got %+v", byID["job-other-target"])
	}
	if byID["job-api-acquire"].Status != "running" {
		t.Fatalf("non-CLI job must remain running, got %+v", byID["job-api-acquire"])
	}
}

func copyTreeForTest(src, dst string) error {
	return filepath.Walk(src, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		if info.IsDir() {
			return os.MkdirAll(target, info.Mode())
		}
		in, err := os.Open(path)
		if err != nil {
			return err
		}
		defer in.Close()
		out, err := os.OpenFile(target, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, info.Mode())
		if err != nil {
			return err
		}
		if _, err := io.Copy(out, in); err != nil {
			out.Close()
			return err
		}
		return out.Close()
	})
}

func BenchmarkLeadvillePackSearch(b *testing.B) {
	ctx := context.Background()
	dbPath := os.Getenv("TALUS_BENCH_SEARCH_DB")
	query := os.Getenv("TALUS_BENCH_SEARCH_QUERY")
	if query == "" {
		query = "Leadville"
	}
	bbox := [4]float64{-106.55, 39.13, -106.14, 39.40}
	if dbPath == "" {
		tmp := b.TempDir()
		pts := filepath.Join(tmp, "points.geojson")
		payload := `{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[-106.2925,39.2508]},"properties":{"name":"Leadville","place":"town"}},{"type":"Feature","geometry":{"type":"Point","coordinates":[-106.3812,39.0825]},"properties":{"name":"Twin Lakes","natural":"water"}}]}`
		if err := os.WriteFile(pts, []byte(payload), 0600); err != nil {
			b.Fatal(err)
		}
		dbPath = filepath.Join(tmp, "search.sqlite")
		if _, err := places.Build(ctx, pts, dbPath, [4]float64{-107, 39, -106, 40}); err != nil {
			b.Fatal(err)
		}
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		res, err := places.Find(ctx, dbPath, query, &bbox)
		if err != nil || len(res) == 0 {
			b.Fatalf("places.Find(%q) = %v, %v", query, res, err)
		}
	}
}

func buildTestCollection(t *testing.T, library, version string) string {
	t.Helper()
	out := filepath.Join(t.TempDir(), "bundle")
	if err := run([]string{"collection", "build", "-from-library", library, "-id", "leadville", "-version", version,
		"-title", "Leadville", "-vintage", "2026-12-24", "-source", "https://example.org/c", "-license", "ODbL-1.0",
		"-attribution", "OSM", "-out", out}); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestPackBuildReadsArchiveFromActiveCollection(t *testing.T) {
	source, basemap, _ := createTestFlatLibrary(t, "Active Build", -1061_000_000)
	root := t.TempDir()
	if err := run([]string{"collection", "stage", "-library", root, "-state", t.TempDir(), "-activate", buildTestCollection(t, source, "1.0.0")}); err != nil {
		t.Fatal(err)
	}
	points := filepath.Join(t.TempDir(), "points.geojson")
	if err := os.WriteFile(points, []byte(`{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[-106.29,39.25]},"properties":{"name":"Leadville"}}]}`), 0600); err != nil {
		t.Fatal(err)
	}
	out := filepath.Join(t.TempDir(), "trip")
	if err := run([]string{"pack", "build", "-library", root, "-archive", basemap.ID, "-places", points, "-out", out,
		"-source", "https://example.org/p", "-license", "ODbL-1.0", "-attribution", "OSM"}); err != nil {
		t.Fatalf("pack build from an active collection: %v", err)
	}
	if err := run([]string{"pack", "verify", out}); err != nil {
		t.Fatal(err)
	}
}

func TestFailedReactivationKeepsLiveCollection(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root ignores directory permissions")
	}
	source, basemap, _ := createTestFlatLibrary(t, "Reactivate", -1061_000_000)
	bundle := buildTestCollection(t, source, "1.0.0")
	root, state := t.TempDir(), t.TempDir()
	stage := func(extra ...string) {
		t.Helper()
		if err := run(append(append([]string{"collection", "stage", "-library", root, "-state", state}, extra...), bundle)); err != nil {
			t.Fatal(err)
		}
	}
	stage("-activate")
	stage() // The live version is staged again, for example to repair it.
	staging := filepath.Join(root, stagingDirName)
	if err := os.Chmod(staging, 0500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(staging, 0755) })
	activate := []string{"collection", "activate", "-library", root, "-state", state, "leadville@1.0.0"}
	if err := run(activate); err == nil {
		t.Fatal("activation succeeded although the candidate could not be moved")
	}
	rec := httptest.NewRecorder()
	handler(root, "", nil).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/archives/"+basemap.ID, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("live archive after failed activation = %d", rec.Code)
	}
	if err := os.Chmod(staging, 0755); err != nil {
		t.Fatal(err)
	}
	if err := run(activate); err != nil {
		t.Fatal(err)
	}
	if entries, err := os.ReadDir(filepath.Join(root, versionsDirName)); err != nil || len(entries) != 1 {
		t.Fatalf("versions after replacement = %v, %v", entries, err)
	}
}

func TestSyncResumeReplacesSameSizeStaleSignature(t *testing.T) {
	source, _, _ := createTestFlatLibrary(t, "Resigned", -1061_000_000)
	bundle := buildTestCollection(t, source, "1.0.0")
	keys := t.TempDir()
	sign := func(name string) []byte {
		t.Helper()
		prefix := filepath.Join(keys, name)
		if err := run([]string{"keygen", "-out", prefix}); err != nil {
			t.Fatal(err)
		}
		if err := run([]string{"collection", "sign", "-key", prefix + ".key", bundle}); err != nil {
			t.Fatal(err)
		}
		sig, err := os.ReadFile(filepath.Join(bundle, collectionSigName))
		if err != nil {
			t.Fatal(err)
		}
		return sig
	}
	retired := sign("retired")
	current := sign("current")
	if len(retired) != len(current) {
		t.Fatalf("signature sizes differ: %d and %d", len(retired), len(current))
	}
	root := t.TempDir()
	partial := filepath.Join(root, stagingDirName, "leadville@1.0.0.partial")
	if err := os.MkdirAll(partial, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(partial, collectionSigName), retired, 0600); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"collection", "sync", "-library", root, "-state", t.TempDir(), "-method", "copy",
		"-pubkey", filepath.Join(keys, "current.pub"), bundle}); err != nil {
		t.Fatalf("resume after re-signing: %v", err)
	}
}

func TestSyncTransfersOnlyDeclaredFiles(t *testing.T) {
	if _, err := exec.LookPath("rsync"); err != nil {
		t.Skip("rsync is not installed")
	}
	source, _, _ := createTestFlatLibrary(t, "Declared", -1061_000_000)
	bundle := buildTestCollection(t, source, "1.0.0")
	prefix := filepath.Join(t.TempDir(), "publisher")
	if err := run([]string{"keygen", "-out", prefix}); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"collection", "sign", "-key", prefix + ".key", bundle}); err != nil {
		t.Fatal(err)
	}
	// Valid on its own, but not covered by the publisher's signature.
	overlay := filepath.Join(t.TempDir(), "extra.geojson")
	mustWrite(t, overlay, `{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[-106.29,39.25]},"properties":{}}]}`)
	extra, err := importArchive(bundle, overlay, entry{Title: "Undeclared", Source: "https://example.org", License: "x", Attribution: "x"}, "")
	if err != nil {
		t.Fatal(err)
	}
	mustWrite(t, filepath.Join(bundle, "notes.txt"), "private")
	for _, method := range []string{"copy", "rsync"} {
		root := t.TempDir()
		if err := run([]string{"collection", "sync", "-library", root, "-state", t.TempDir(), "-method", method,
			"-pubkey", prefix + ".pub", "-activate", bundle}); err != nil {
			t.Fatalf("%s: %v", method, err)
		}
		live := filepath.Join(root, activeLinkName)
		for _, name := range []string{extra.ID, "notes.txt"} {
			if _, err := os.Stat(filepath.Join(live, name)); !os.IsNotExist(err) {
				t.Errorf("%s installed undeclared %s (stat error %v)", method, name, err)
			}
		}
		if _, err := os.Stat(filepath.Join(live, collectionSigName)); err != nil {
			t.Errorf("%s dropped the signature: %v", method, err)
		}
	}
}

func TestSyncFromReadOnlySourceCanBeRepeated(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root ignores directory permissions")
	}
	source, _, _ := createTestFlatLibrary(t, "Read-only", -1061_000_000)
	bundle := buildTestCollection(t, source, "1.0.0")
	setDirs := func(mode os.FileMode) {
		_ = filepath.WalkDir(bundle, func(path string, d os.DirEntry, err error) error {
			if err == nil && d.IsDir() {
				return os.Chmod(path, mode)
			}
			return err
		})
	}
	setDirs(0555) // As on an ISO image or a read-only export.
	t.Cleanup(func() { setDirs(0755) })
	root, state := t.TempDir(), t.TempDir()
	for attempt := 1; attempt <= 2; attempt++ {
		if err := run([]string{"collection", "sync", "-library", root, "-state", state, bundle}); err != nil {
			t.Fatalf("sync %d: %v", attempt, err)
		}
	}
}

func TestActivateByIDPicksTheHighestVersion(t *testing.T) {
	source, _, _ := createTestFlatLibrary(t, "Newest", -1061_000_000)
	root, state := t.TempDir(), t.TempDir()
	for _, version := range []string{"1.10.0", "1.9.0"} {
		if err := run([]string{"collection", "stage", "-library", root, "-state", state, buildTestCollection(t, source, version)}); err != nil {
			t.Fatal(err)
		}
	}
	if err := run([]string{"collection", "activate", "-library", root, "-state", state, "leadville"}); err != nil {
		t.Fatal(err)
	}
	if target, _ := os.Readlink(filepath.Join(root, activeLinkName)); target != "versions/leadville@1.10.0" {
		t.Fatalf("activated %s", target)
	}
	ascending := []string{"a@1", "a@1.2", "a@1.09", "a@1.10", "a@2", "a@2026.9.30", "a@2026.12.01", "a@v3"}
	for i := 1; i < len(ascending); i++ {
		if compareVersions(ascending[i-1], ascending[i]) >= 0 || compareVersions(ascending[i], ascending[i-1]) <= 0 {
			t.Errorf("%s is not older than %s", ascending[i-1], ascending[i])
		}
	}
}

func TestSecondRollbackFromDamagedCollectionIsRefused(t *testing.T) {
	source, basemap, _ := createTestFlatLibrary(t, "Damaged", -1061_000_000)
	root, state := t.TempDir(), t.TempDir()
	for _, version := range []string{"1.0.0", "2.0.0"} {
		if err := run([]string{"collection", "stage", "-activate", "-library", root, "-state", state, buildTestCollection(t, source, version)}); err != nil {
			t.Fatal(err)
		}
	}
	mustWrite(t, filepath.Join(root, versionsDirName, "leadville@2.0.0", basemap.ID, basemap.filename()), "damaged")
	rollback := []string{"collection", "rollback", "-library", root, "-state", state}
	if err := run(rollback); err != nil {
		t.Fatal(err)
	}
	if err := run(rollback); err == nil {
		t.Error("a second rollback reported success without changing anything")
	}
	if target, _ := os.Readlink(filepath.Join(root, activeLinkName)); target != "versions/leadville@1.0.0" {
		t.Errorf("active collection = %s", target)
	}
}

func TestRegionImportFollowsACollectionSwitch(t *testing.T) {
	source, _, _ := createTestFlatLibrary(t, "Switched", -1061_000_000)
	first, second := buildTestCollection(t, source, "1.0.0"), buildTestCollection(t, source, "2.0.0")
	region := buildSanJuansFixtureBundle(t)
	// Activation can replace the live version itself, or make another one live.
	for name, next := range map[string]string{"same version": first, "new version": second} {
		t.Run(name, func(t *testing.T) {
			root, state := t.TempDir(), t.TempDir()
			activate := func(bundle string) {
				t.Helper()
				if err := run([]string{"collection", "stage", "-activate", "-library", root, "-state", state, bundle}); err != nil {
					t.Fatal(err)
				}
			}
			activate(first)
			// The import polls for cancellation before each archive it copies.
			polls := 0
			imported, _, _, err := importAcquiredRegionOutput(root, state, "san-juans-alpine-loop", region, func() bool {
				if polls++; polls == 3 {
					activate(next)
				}
				return false
			})
			if err != nil {
				t.Fatalf("import during activation: %v", err)
			}
			inv, err := scan(root)
			if err != nil {
				t.Fatal(err)
			}
			visible := map[string]bool{}
			for _, item := range inv.Entries {
				visible[item.ID] = true
			}
			for _, id := range imported {
				if !visible[id] {
					t.Errorf("imported archive %s is missing from the live library", id)
				}
			}
			for _, dir := range []string{root, filepath.Join(root, activeLinkName)} {
				if left, _ := filepath.Glob(filepath.Join(dir, ".acquire-archive-*")); len(left) != 0 {
					t.Errorf("import left staging behind: %v", left)
				}
			}
		})
	}
}

func TestConcurrentRollbacksEachSwapTheLinks(t *testing.T) {
	source, _, _ := createTestFlatLibrary(t, "Contended", -1061_000_000)
	root, state := t.TempDir(), t.TempDir()
	for _, version := range []string{"1.0.0", "2.0.0"} {
		if err := run([]string{"collection", "stage", "-activate", "-library", root, "-state", state, buildTestCollection(t, source, version)}); err != nil {
			t.Fatal(err)
		}
	}
	for round := range 15 {
		var wg sync.WaitGroup
		for range 4 { // An even number of swaps ends where it started.
			wg.Go(func() {
				if _, err := rollbackCollection(root, state, "cli"); err != nil {
					t.Errorf("rollback: %v", err)
				}
			})
		}
		wg.Wait()
		active, _ := os.Readlink(filepath.Join(root, activeLinkName))
		previous, _ := os.Readlink(filepath.Join(root, previousLinkName))
		if active != "versions/leadville@2.0.0" || previous != "versions/leadville@1.0.0" {
			t.Fatalf("round %d ended with active=%s previous=%s", round, active, previous)
		}
	}
}

func TestResumableCopyOnlySendsWhatIsMissing(t *testing.T) {
	source := bytes.Repeat([]byte("talus trip pack "), 64)
	src := filepath.Join(t.TempDir(), "source")
	if err := os.WriteFile(src, source, 0600); err != nil {
		t.Fatal(err)
	}
	size := int64(len(source))
	sum := sha256.Sum256(source)

	for name, tc := range map[string]struct {
		partial []byte
		want    int64
	}{
		"nothing yet":          {nil, size},
		"valid 100 bytes":      {source[:100], size - 100},
		"wrong 100 bytes":      {bytes.Repeat([]byte{0xaa}, 100), size},
		"complete":             {source, 0},
		"longer than source":   {append(bytes.Clone(source), 'x'), size},
		"same size, all wrong": {bytes.Repeat([]byte{0xaa}, len(source)), size},
	} {
		t.Run(name, func(t *testing.T) {
			dst := filepath.Join(t.TempDir(), "partial")
			if err := os.WriteFile(dst, tc.partial, 0600); err != nil {
				t.Fatal(err)
			}
			copied, err := resumableCopyFile(src, dst, size, hex.EncodeToString(sum[:]))
			if err != nil {
				t.Fatal(err)
			}
			if copied != tc.want {
				t.Errorf("copied %d bytes, want %d", copied, tc.want)
			}
			if got, err := os.ReadFile(dst); err != nil || !bytes.Equal(got, source) {
				t.Errorf("the copy differs from its source (%v)", err)
			}
		})
	}
}

func TestResumableCopyCollectionParallelDedupAndLargePrefix(t *testing.T) {
	srcDir := t.TempDir()
	partialDir := t.TempDir()

	// Build 5 files including one >64 KiB to exercise concurrent prefix hashing.
	large := bytes.Repeat([]byte("talus-large-tile-"), 8192) // 139,264 bytes
	med := bytes.Repeat([]byte("talus-search-db-"), 1024)    // 16,384 bytes
	small := []byte("talus-small-manifest-payload")
	depOnly := bytes.Repeat([]byte("talus-dep-data-"), 512)

	writeSrc := func(rel string, data []byte) (int64, string) {
		full := filepath.Join(srcDir, rel)
		if err := os.MkdirAll(filepath.Dir(full), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, data, 0644); err != nil {
			t.Fatal(err)
		}
		sum := sha256.Sum256(data)
		return int64(len(data)), hex.EncodeToString(sum[:])
	}

	largeLen, largeSum := writeSrc("maps/base.pmtiles", large)
	medLen, medSum := writeSrc("pack/search.sqlite", med)
	smallLen, smallSum := writeSrc("overlays/trails.geojson", small)
	depLen, depSum := writeSrc("deps/extra.bin", depOnly)

	// Pre-populate partialDir:
	// - maps/base.pmtiles has 70 KiB matching prefix (exercises concurrent prefix check + resume)
	// - pack/search.sqlite has corrupted prefix (exercises full restart)
	// - overlays/trails.geojson is already complete (exercises 0-byte skip)
	prefixBytes := int64(70 << 10)
	if err := os.MkdirAll(filepath.Join(partialDir, "maps"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(partialDir, "maps/base.pmtiles"), large[:prefixBytes], 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(partialDir, "pack"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(partialDir, "pack/search.sqlite"), bytes.Repeat([]byte{0xff}, 512), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(partialDir, "overlays"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(partialDir, "overlays/trails.geojson"), small, 0644); err != nil {
		t.Fatal(err)
	}

	manifest := CollectionManifest{
		Artifacts: []CollectionArtifact{
			{Path: "maps/base.pmtiles", Bytes: largeLen, SHA256: largeSum},
			{Path: "pack/search.sqlite", Bytes: medLen, SHA256: medSum},
			{Path: "overlays/trails.geojson", Bytes: smallLen, SHA256: smallSum},
			{Path: "optional/missing.pmtiles", Bytes: 123, Optional: true},
		},
		Dependencies: []CollectionDependency{
			// Duplicate of an artifact path should be deduplicated and not copied twice.
			{Kind: "artifact", ArtifactPath: "maps/base.pmtiles", SHA256: largeSum},
			{Kind: "artifact", ArtifactPath: "deps/extra.bin", SHA256: depSum},
		},
	}

	// Cancelled context must fail fast without copying.
	cancelledCtx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := resumableCopyCollection(cancelledCtx, srcDir, partialDir, manifest); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled context err = %v, want context.Canceled", err)
	}

	copied, err := resumableCopyCollection(context.Background(), srcDir, partialDir, manifest)
	if err != nil {
		t.Fatalf("resumableCopyCollection failed: %v", err)
	}
	wantCopied := (largeLen - prefixBytes) + medLen + 0 + depLen
	if copied != wantCopied {
		t.Fatalf("copied %d bytes, want %d", copied, wantCopied)
	}

	for rel, want := range map[string][]byte{
		"maps/base.pmtiles":       large,
		"pack/search.sqlite":      med,
		"overlays/trails.geojson": small,
		"deps/extra.bin":          depOnly,
	} {
		got, err := os.ReadFile(filepath.Join(partialDir, rel))
		if err != nil || !bytes.Equal(got, want) {
			t.Fatalf("file %s mismatch (err=%v, len=%d want=%d)", rel, err, len(got), len(want))
		}
	}
}

func TestVolumeMarkerGuardsStageSyncAndServe(t *testing.T) {
	source, basemap, _ := createTestFlatLibrary(t, "Marker Guard", -1061_000_000)
	bundle := buildTestCollection(t, source, "1.0.0")
	mountRoot := t.TempDir()
	libraryRoot := filepath.Join(mountRoot, "library")
	stateDir := t.TempDir()
	absMarker := filepath.Join(mountRoot, ".talus-volume")

	// Missing marker must reject stage & sync before creating staging/ on an unmounted root.
	if err := run([]string{"collection", "stage", "-library", libraryRoot, "-state", stateDir, "-volume-marker", absMarker, bundle}); err == nil || !strings.Contains(err.Error(), "volume marker missing") {
		t.Fatalf("stage without volume marker = %v, want volume marker missing", err)
	}
	if _, err := os.Stat(filepath.Join(libraryRoot, stagingDirName)); !os.IsNotExist(err) {
		t.Fatalf("stage created staging dir despite missing volume marker: %v", err)
	}
	if err := run([]string{"collection", "sync", "-library", libraryRoot, "-state", stateDir, "-volume-marker", ".talus-volume", "-method", "copy", bundle}); err == nil || !strings.Contains(err.Error(), "volume marker missing") {
		t.Fatalf("sync without relative volume marker = %v, want volume marker missing", err)
	}

	// A directory masquerading as the marker must also be rejected.
	if err := os.MkdirAll(absMarker, 0755); err != nil {
		t.Fatal(err)
	}
	if err := verifyVolumeMarker(libraryRoot, absMarker); err == nil {
		t.Fatal("verifyVolumeMarker accepted a directory instead of a regular file")
	}
	if err := os.Remove(absMarker); err != nil {
		t.Fatal(err)
	}

	// Creating the regular marker allows sync + activation and live serving.
	if err := os.WriteFile(absMarker, []byte("ssd-mounted\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"collection", "sync", "-library", libraryRoot, "-state", stateDir, "-volume-marker", absMarker, "-method", "copy", "-activate", bundle}); err != nil {
		t.Fatalf("sync with marker failed: %v", err)
	}

	const token = "marker-op-token"
	srv := handlerWithOptions(libraryRoot, "", nil, serveOptions{
		StateDir:      stateDir,
		OperatorToken: token,
		VolumeMarker:  absMarker,
	})
	for _, path := range []string{"/health", "/api/library", "/api/collections", "/archives/" + basemap.ID} {
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("%s with marker = %d, want 200", path, rec.Code)
		}
	}

	// Removing the marker while the directory still exists simulates an unmounted Linux mountpoint.
	if err := os.Remove(absMarker); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/health", "/api/library", "/api/collections", "/archives/" + basemap.ID} {
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusServiceUnavailable {
			t.Fatalf("%s without marker = %d, want 503", path, rec.Code)
		}
	}
	healthReq := httptest.NewRequest(http.MethodGet, "/api/operator/services/health", nil)
	healthReq.Header.Set("Authorization", "Bearer "+token)
	healthRec := httptest.NewRecorder()
	srv.ServeHTTP(healthRec, healthReq)
	if healthRec.Code != http.StatusOK {
		t.Fatalf("services/health = %d %s", healthRec.Code, healthRec.Body.String())
	}
	var opHealth struct {
		Status       string `json:"status"`
		LibraryReady bool   `json:"libraryReady"`
	}
	if err := json.Unmarshal(healthRec.Body.Bytes(), &opHealth); err != nil || opHealth.Status != "unavailable" || opHealth.LibraryReady {
		t.Fatalf("services/health without marker = %+v (%v), want unavailable/false", opHealth, err)
	}

	// Restoring the marker restores 200 immediately without restarting the server.
	if err := os.WriteFile(absMarker, []byte("ssd-mounted\n"), 0644); err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/health", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("/health after marker restored = %d, want 200", rec.Code)
	}
}

// The preflight reads the disk-space probe from whichever request goroutine is
// staging, while a test may be replacing it. Both sides must go through the
// lock, or the detector reports a data race on a plain function variable.
func TestDiskSpaceProbeSwapDoesNotRaceStagingPreflight(t *testing.T) {
	staging := mustMkdir(t, filepath.Join(t.TempDir(), stagingDirName))
	manifest := CollectionManifest{Artifacts: []CollectionArtifact{{Path: "basemap.pmtiles", Bytes: 4096}}}
	restore := setAvailableDiskBytes(func(string) (uint64, error) { return 1 << 40, nil })
	t.Cleanup(func() { setAvailableDiskBytes(restore) })

	var wg sync.WaitGroup
	start := make(chan struct{})
	decisions := make(chan error, 100)
	wg.Add(2)
	go func() {
		defer wg.Done()
		<-start
		for i := range 100 {
			setAvailableDiskBytes(func(string) (uint64, error) { return uint64(i), nil })
		}
	}()
	go func() {
		defer wg.Done()
		<-start
		for range 100 {
			decisions <- checkStagingDiskSpace(staging, "", manifest, "")
		}
	}()
	close(start)
	wg.Wait()
	close(decisions)
	if len(decisions) != 100 {
		t.Fatalf("preflight ran %d times, want 100", len(decisions))
	}

	// Outside the race, whichever probe is installed decides the answer.
	setAvailableDiskBytes(func(string) (uint64, error) { return 4095, nil })
	if err := checkStagingDiskSpace(staging, "", manifest, ""); err == nil || !strings.Contains(err.Error(), "insufficient disk space") {
		t.Errorf("preflight with 4095 free bytes = %v, want insufficient disk space", err)
	}
	setAvailableDiskBytes(func(string) (uint64, error) { return 4096, nil })
	if err := checkStagingDiskSpace(staging, "", manifest, ""); err != nil {
		t.Errorf("preflight with 4096 free bytes = %v, want none", err)
	}
}

func TestStagingAndSyncDiskSpacePreflight(t *testing.T) {
	source, basemap, _ := createTestFlatLibrary(t, "Tight Disk", -1061_000_000)
	bundle := buildTestCollection(t, source, "1.0.0")
	manifest, err := readCollectionManifest(bundle)
	if err != nil {
		t.Fatal(err)
	}
	fullNeed := remainingTransferBytes(bundle, manifest, "")
	if fullNeed <= 1024 {
		t.Fatalf("unexpectedly small test bundle: %d bytes", fullNeed)
	}

	origAvail := setAvailableDiskBytes(func(string) (uint64, error) { return uint64(fullNeed - 1), nil })
	t.Cleanup(func() { setAvailableDiskBytes(origAvail) })

	// 1. Tight disk rejects both stage and fresh sync before copying files and records failed jobs.
	root, state := t.TempDir(), t.TempDir()
	if _, err := stageCollection(root, state, bundle, "cli"); err == nil || !strings.Contains(err.Error(), "insufficient disk space") {
		t.Fatalf("stage with tight disk = %v, want insufficient disk space", err)
	}
	if _, err := os.Stat(filepath.Join(root, stagingDirName, "leadville@1.0.0")); !os.IsNotExist(err) {
		t.Fatalf("failed stage left staged collection behind: %v", err)
	}
	if _, err := syncCollection(t.Context(), root, state, bundle, "copy", "cli"); err == nil || !strings.Contains(err.Error(), "insufficient disk space") {
		t.Fatalf("sync with tight disk = %v, want insufficient disk space", err)
	}
	jobs, err := readJobRecords(state)
	if err != nil || len(jobs) < 2 || jobs[len(jobs)-1].Status != "failed" || !strings.Contains(jobs[len(jobs)-1].Error, "insufficient disk space") {
		t.Fatalf("expected failed disk-space jobs in ledger, got %+v (%v)", jobs, err)
	}

	// 2. Resuming a partial sync subtracts already-present partial bytes from the headroom check.
	archiveRel := filepath.Join(basemap.ID, basemap.filename())
	srcBytes, err := os.ReadFile(filepath.Join(bundle, archiveRel))
	if err != nil {
		t.Fatal(err)
	}
	partialDir := filepath.Join(root, stagingDirName, "leadville@1.0.0.partial")
	partialLen := len(srcBytes) - 16
	mustWrite(t, filepath.Join(partialDir, archiveRel), string(srcBytes[:partialLen]))
	resumedNeed := remainingTransferBytes(bundle, manifest, partialDir)
	if resumedNeed >= fullNeed {
		t.Fatalf("expected resumed need (%d) < full need (%d)", resumedNeed, fullNeed)
	}
	setAvailableDiskBytes(func(string) (uint64, error) { return uint64(resumedNeed + 4096), nil })
	if _, err := syncCollection(t.Context(), root, state, bundle, "copy", "cli"); err != nil {
		t.Fatalf("resumed sync with sufficient remaining space failed: %v", err)
	}
}
