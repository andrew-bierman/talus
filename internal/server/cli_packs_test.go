package server

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

func importTestBasemap(t *testing.T, root, name string, maxZoom byte, bounds [4]float64) entry {
	t.Helper()
	file := buildSyntheticPMTiles(t, name+".pmtiles", 1, 0, maxZoom, bounds, map[string]any{
		"name":          name,
		"type":          "baselayer",
		"vector_layers": []map[string]any{{"id": "roads"}},
	})
	item, err := importArchive(root, file, entry{
		Title: name, Source: "https://example.org/data", Attribution: "Example", License: "CC0",
	}, "")
	if err != nil {
		t.Fatal(err)
	}
	return item
}

func postSlice(t *testing.T, router http.Handler, body map[string]any) (int, PackSummary, string) {
	t.Helper()
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/api/packs/slice", strings.NewReader(string(raw)))
	req.Header.Set("Content-Type", "application/json")
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, req)
	var summary PackSummary
	if recorder.Code == http.StatusCreated {
		if err := json.Unmarshal(recorder.Body.Bytes(), &summary); err != nil {
			t.Fatal(err)
		}
	}
	return recorder.Code, summary, recorder.Body.String()
}

func TestSlicePicksTheBasemapThatCoversTheRequest(t *testing.T) {
	t.Setenv("TALUS_SLICE_NO_PMTILES_CLI", "1")
	root := t.TempDir()
	importTestBasemap(t, root, "World Overview", 6, [4]float64{-180, -85, 180, 85})
	importTestBasemap(t, root, "Colorado", 14, [4]float64{-107, 38.8, -105.8, 39.6})
	importTestBasemap(t, root, "Utah", 14, [4]float64{-110, 38, -109, 39})
	router := handler(root, "", nil)

	for _, tc := range []struct {
		bbox [4]float64
		want string
	}{
		{[4]float64{-106.5, 39, -106, 39.3}, "Colorado"},
		{[4]float64{-109.8, 38.2, -109.3, 38.7}, "Utah"},
		{[4]float64{168.4, -45.2, 169, -44.9}, "World Overview"},
	} {
		// The title is the source archive's when the CLI gets no -name.
		out := filepath.Join(t.TempDir(), "pack")
		bbox, _ := json.Marshal(tc.bbox)
		if err := run([]string{"pack", "slice", "-library", root, "-bbox", strings.Trim(string(bbox), "[]"), "-out", out}); err != nil {
			t.Fatalf("slice %s: %v", tc.want, err)
		}
		manifest, err := readPackManifest(out)
		if err != nil || manifest.Map.Title != tc.want || manifest.Map.Bounds != tc.bbox {
			t.Fatalf("slice of %v used %q %v, want %q (%v)", tc.bbox, manifest.Map.Title, manifest.Map.Bounds, tc.want, err)
		}
		if code, summary, body := postSlice(t, router, map[string]any{"name": "Trip", "bbox": tc.bbox}); code != http.StatusCreated || summary.Bounds != tc.bbox {
			t.Fatalf("API slice of %v = %d %s", tc.bbox, code, body)
		}
	}
}

func TestSliceNeverPublishesAnUnreadablePack(t *testing.T) {
	t.Setenv("TALUS_SLICE_NO_PMTILES_CLI", "1")
	root := t.TempDir()
	importTestBasemap(t, root, "Colorado", 14, [4]float64{-107, 38.8, -105.8, 39.6})
	router := handler(root, "", nil)
	packs := filepath.Join(resolveStateDir(root, ""), packsSubdirName)

	// A GPX track names the pack when the request does not.
	gpx := `<gpx><trk><name>` + strings.Repeat("Ü", maxPackManifest) + `</name><trkseg><trkpt lat="39.2" lon="-106.2"/></trkseg></trk></gpx>`
	code, summary, body := postSlice(t, router, map[string]any{"name": "", "gpx": gpx})
	if code != http.StatusCreated || summary.Name != strings.Repeat("Ü", maxPackNameBytes/2) {
		t.Fatalf("slice with an oversized GPX name = %d %.200s", code, body)
	}
	if err := verifyPack(filepath.Join(packs, summary.ID)); err != nil {
		t.Fatal(err)
	}

	out := filepath.Join(t.TempDir(), "pack")
	slice := func(extra ...string) error {
		return run(append([]string{"pack", "slice", "-library", root, "-bbox", "-106.5,39,-106,39.3", "-out", out}, extra...))
	}
	var usage cliUsageError
	if err := slice("-source", "ftp://example.org/places"); !errors.As(err, &usage) {
		t.Fatalf("slice with an unusable place source = %v, want a usage error", err)
	}
	if err := slice("-name", strings.Repeat("n", maxPackManifest)); err == nil {
		t.Fatal("published a pack whose manifest is too large to read")
	}
	left, err := os.ReadDir(filepath.Dir(out))
	if err != nil || len(left) != 0 {
		t.Fatalf("rejected slices left %v, %v", left, err)
	}
}

func TestEmptyVerificationFlagsAreUsageErrors(t *testing.T) {
	lib := t.TempDir()
	importTestBasemap(t, lib, "Colorado", 14, [4]float64{-107, 38.8, -105.8, 39.6})
	pack := filepath.Join(t.TempDir(), "pack")
	if err := run([]string{"pack", "slice", "-library", lib, "-bbox", "-106.5,39,-106,39.3", "-out", pack}); err != nil {
		t.Fatal(err)
	}
	bundle := filepath.Join(t.TempDir(), "bundle")
	if err := run([]string{"collection", "build", "-from-library", lib, "-id", "demo", "-version", "1", "-title", "Demo",
		"-vintage", "2026", "-source", "https://example.org/data", "-license", "CC0", "-attribution", "Example", "-out", bundle}); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(t.TempDir(), "library")
	archive := buildSyntheticPMTiles(t, "other.pmtiles", 1, 0, 5, [4]float64{0, 0, 1, 1}, map[string]any{})
	// Each is what `-pubkey "$UNSET"` expands to. Nothing here is signed.
	for _, args := range [][]string{
		{"pack", "verify", "-pubkey", "", pack},
		{"pack", "verify", "-pubkey= ", pack},
		{"collection", "stage", "-library", target, "-pubkey", "", "-activate", bundle},
		{"collection", "sync", "-library", target, "-method", "copy", "-pubkey", "", bundle},
		{"collection", "inspect", "-library", target, "-pubkey", "", bundle},
		{"import", "-library", target, "-title", "x", "-source", "https://example.org/data", "-license", "CC0", "-attribution", "x", "-sha256", "", archive},
	} {
		var usage cliUsageError
		if err := run(args); !errors.As(err, &usage) {
			t.Errorf("talus %q = %v, want a usage error", args, err)
		}
	}
	if _, err := os.Stat(target); !os.IsNotExist(err) {
		t.Errorf("a rejected command wrote to the library: %v", err)
	}
	if err := run([]string{"pack", "verify", pack}); err != nil {
		t.Errorf("verify without -pubkey: %v", err)
	}
}

func TestCollectionAcceptsEitherDashStyleBeforeTheSubcommand(t *testing.T) {
	t.Setenv("TALUS_DATA", filepath.Join(t.TempDir(), "missing"))
	lib, state := t.TempDir(), t.TempDir()
	for _, args := range [][]string{
		{"-library", lib, "-state", state, "list"},
		{"--library", lib, "--state=" + state, "list"},
		{"-library=" + lib, "list"},
	} {
		if err := run(append([]string{"collection"}, args...)); err != nil {
			t.Errorf("collection %q: %v", args, err)
		}
	}
	for _, args := range [][]string{{"--library"}, {"---library", lib, "list"}, {"-other", lib, "list"}} {
		var usage cliUsageError
		if err := run(append([]string{"collection"}, args...)); !errors.As(err, &usage) {
			t.Errorf("collection %q = %v, want a usage error", args, err)
		}
	}
}

func importArgs(file string, extra ...string) []string {
	return append(append([]string{"import", "-title", "Demo", "-source", "https://example.org/data", "-license", "CC0", "-attribution", "Example"}, extra...), file)
}

func TestReimportRepairsADamagedArchive(t *testing.T) {
	file := buildSyntheticPMTiles(t, "colorado.pmtiles", 1, 0, 14, [4]float64{-107, 38.8, -105.8, 39.6}, map[string]any{})
	for name, damage := range map[string]func(t *testing.T, dir string){
		"missing archive": func(t *testing.T, dir string) {
			if err := os.Remove(filepath.Join(dir, "archive.pmtiles")); err != nil {
				t.Fatal(err)
			}
		},
		"empty manifest": func(t *testing.T, dir string) {
			if err := os.WriteFile(filepath.Join(dir, "manifest.json"), nil, 0644); err != nil {
				t.Fatal(err)
			}
		},
		"flipped bytes": func(t *testing.T, dir string) {
			path := filepath.Join(dir, "archive.pmtiles")
			data, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			data[len(data)-1] ^= 0xff
			if err := os.WriteFile(path, data, 0644); err != nil {
				t.Fatal(err)
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			root := t.TempDir()
			if err := run(importArgs(file, "-library", root)); err != nil {
				t.Fatal(err)
			}
			installed, err := os.ReadDir(root)
			if err != nil || len(installed) != 1 {
				t.Fatalf("library = %v, %v", installed, err)
			}
			damage(t, filepath.Join(root, installed[0].Name()))
			if err := verify(root); err == nil {
				t.Fatal("verify missed the damage")
			}
			if err := run(importArgs(file, "-library", root)); err != nil {
				t.Fatalf("reimport: %v", err)
			}
			if err := verify(root); err != nil {
				t.Fatalf("verify after reimport: %v", err)
			}
			if left, err := os.ReadDir(root); err != nil || len(left) != 1 {
				t.Fatalf("reimport left %v, %v", left, err)
			}
		})
	}
}

func TestImportIsServedWhileACollectionIsActive(t *testing.T) {
	flat, root := t.TempDir(), filepath.Join(t.TempDir(), "library")
	importTestBasemap(t, flat, "Colorado", 14, [4]float64{-107, 38.8, -105.8, 39.6})
	bundle := filepath.Join(t.TempDir(), "bundle")
	for _, args := range [][]string{
		{"collection", "build", "-from-library", flat, "-id", "demo", "-version", "1", "-title", "Demo",
			"-vintage", "2026", "-source", "https://example.org/data", "-license", "CC0", "-attribution", "Example", "-out", bundle},
		{"collection", "stage", "-library", root, "-activate", bundle},
	} {
		if err := run(args); err != nil {
			t.Fatal(err)
		}
	}
	file := buildSyntheticPMTiles(t, "utah.pmtiles", 1, 0, 14, [4]float64{-110, 38, -109, 39}, map[string]any{})
	for range 2 { // The second import finds the first.
		if err := run(importArgs(file, "-library", root)); err != nil {
			t.Fatal(err)
		}
	}
	recorder := httptest.NewRecorder()
	handler(root, "", nil).ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/api/library", nil))
	var library inventory
	if err := json.Unmarshal(recorder.Body.Bytes(), &library); err != nil || len(library.Entries) != 2 {
		t.Fatalf("library after import = %s, %v", recorder.Body, err)
	}
	if err := verify(root); err != nil {
		t.Fatal(err)
	}

	// Repairing one of the collection's own archives keeps the collection valid.
	original, err := filepath.Glob(filepath.Join(flat, "*", "archive.pmtiles"))
	if err != nil || len(original) != 1 {
		t.Fatalf("flat library = %v, %v", original, err)
	}
	id := filepath.Base(filepath.Dir(original[0]))
	if err := os.Truncate(filepath.Join(root, activeLinkName, id, "archive.pmtiles"), 5); err != nil {
		t.Fatal(err)
	}
	if err := verify(root); err == nil {
		t.Fatal("verify missed the truncated archive")
	}
	if err := run(importArgs(original[0], "-library", root)); err != nil {
		t.Fatal(err)
	}
	if err := verify(root); err != nil {
		t.Fatalf("verify after repair: %v", err)
	}
}

func TestImportFollowsACollectionSwitch(t *testing.T) {
	source, _, _ := createTestFlatLibrary(t, "Switched", -1061_000_000)
	root, state := t.TempDir(), t.TempDir()
	for _, version := range []string{"1.0.0", "2.0.0"} {
		bundle := buildTestCollection(t, source, version)
		if err := run([]string{"collection", "stage", "-activate", "-library", root, "-state", state, bundle}); err != nil {
			t.Fatal(err)
		}
	}
	other, err := readRelativeLinkTarget(root, previousLinkName)
	if err != nil {
		t.Fatal(err)
	}
	unlock, err := lockLibrary(root)
	if err != nil {
		t.Fatal(err)
	}
	unlock = sync.OnceFunc(unlock)
	defer unlock()
	file := buildSyntheticPMTiles(t, "utah.pmtiles", 1, 0, 14, [4]float64{-110, 38, -109, 39}, map[string]any{})
	imported := make(chan error, 1)
	go func() { imported <- run(importArgs(file, "-library", root)) }()
	eventually(t, "a fully staged import", func() bool {
		found, _ := filepath.Glob(filepath.Join(root, ".import-*", "manifest.json"))
		return len(found) == 1
	})
	select {
	case err := <-imported:
		t.Fatalf("import published while the library was locked: %v", err)
	case <-time.After(300 * time.Millisecond):
	}
	if err := atomicSymlink(root, activeLinkName, other); err != nil {
		t.Fatal(err)
	}
	unlock()
	if err := <-imported; err != nil {
		t.Fatal(err)
	}
	inv, err := scan(root)
	if err != nil || len(inv.Entries) != 3 { // The collection holds two archives.
		t.Fatalf("live library after the switch has %d entries, %v, want 3", len(inv.Entries), err)
	}
}

func TestLibraryDefaultsToTalusDataForEveryCommand(t *testing.T) {
	t.Chdir(t.TempDir())
	root := filepath.Join(t.TempDir(), "library")
	t.Setenv("TALUS_DATA", root)
	file := buildSyntheticPMTiles(t, "colorado.pmtiles", 1, 0, 14, [4]float64{-107, 38.8, -105.8, 39.6}, map[string]any{})
	if err := run(importArgs(file)); err != nil {
		t.Fatal(err)
	}
	if library, err := scan(root); err != nil || len(library.Entries) != 1 {
		t.Fatalf("TALUS_DATA library = %+v, %v", library, err)
	}
	if err := run([]string{"verify"}); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"pack", "slice", "-bbox", "-106.5,39,-106,39.3", "-out", "pack"}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat("library"); !os.IsNotExist(err) {
		t.Fatalf("a command used ./library instead of TALUS_DATA: %v", err)
	}
}

// startServe runs `talus serve` on a port the kernel picks and returns the
// address it reports.
func startServe(t *testing.T, bin string, args ...string) (*exec.Cmd, string) {
	t.Helper()
	cmd := exec.Command(bin, append([]string{"serve", "-listen", "127.0.0.1:0"}, args...)...)
	stderr, err := cmd.StderrPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
	})
	lines := bufio.NewScanner(stderr)
	for lines.Scan() {
		if _, address, ok := strings.Cut(lines.Text(), "Listening on "); ok {
			go func() { _, _ = io.Copy(io.Discard, stderr) }()
			return cmd, address
		}
	}
	t.Fatalf("serve exited before listening: %v", lines.Err())
	return nil, ""
}

func TestServeReportsTheAddressItReallyListensOn(t *testing.T) {
	bin := buildTestBinary(t, "")
	library := t.TempDir()
	server, address := startServe(t, bin, "-library", library)
	resp, err := http.Get("http://" + address + "/health")
	if err != nil {
		t.Fatalf("the reported address %s does not answer: %v", address, err)
	}
	resp.Body.Close()

	code, _, stderr := runCLI(t, bin, "serve", "-library", t.TempDir(), "-listen", address)
	if code != 1 || !strings.Contains(stderr, "address already in use") || strings.Contains(stderr, "Listening on") {
		t.Fatalf("serve on an occupied port = %d %q", code, stderr)
	}

	if err := server.Process.Signal(syscall.SIGTERM); err != nil {
		t.Fatal(err)
	}
	if state, err := server.Process.Wait(); err != nil || state.ExitCode() != 0 {
		t.Fatalf("serve after SIGTERM = %v, %v", state, err)
	}
}

func TestInterruptedCommandsRemoveTheirStaging(t *testing.T) {
	bin := buildTestBinary(t, "")
	bounds := [4]float64{-107, 38.8, -105.8, 39.6}
	big := buildSyntheticPMTiles(t, "big.pmtiles", 1, 0, 14, bounds, map[string]any{})
	if err := os.Truncate(big, 6<<30); err != nil { // Sparse, so it costs no disk to hold.
		t.Skipf("no sparse files here: %v", err)
	}
	for _, sig := range []syscall.Signal{syscall.SIGINT, syscall.SIGTERM} {
		t.Run(sig.String(), func(t *testing.T) {
			root := t.TempDir()
			// A background job may start with SIGINT ignored, which the command would
			// inherit and respect. Handling the signal here gives it the default again.
			handled := make(chan os.Signal, 1)
			signal.Notify(handled, sig)
			defer signal.Stop(handled)
			cmd := exec.Command(bin, importArgs(big, "-library", root)...)
			if err := cmd.Start(); err != nil {
				t.Fatal(err)
			}
			staged := func() []string {
				found, _ := filepath.Glob(filepath.Join(root, ".import-*", "archive.pmtiles"))
				return found
			}
			for deadline := time.Now().Add(20 * time.Second); len(staged()) == 0 && time.Now().Before(deadline); {
				time.Sleep(2 * time.Millisecond)
			}
			_ = cmd.Process.Signal(sig)
			_ = cmd.Wait()
			status := cmd.ProcessState.Sys().(syscall.WaitStatus)
			if !status.Signaled() || status.Signal() != sig {
				t.Fatalf("import ended with %v, want %v", cmd.ProcessState, sig)
			}
			if left, err := os.ReadDir(root); err != nil || len(left) != 0 {
				t.Fatalf("interrupted import left %v, %v", left, err)
			}
		})
	}
}

func TestCanceledPackCommandsRemoveTheirStaging(t *testing.T) {
	t.Setenv("TALUS_SLICE_NO_PMTILES_CLI", "1")
	root := t.TempDir()
	item := importTestBasemap(t, root, "Colorado", 14, [4]float64{-107, 38.8, -105.8, 39.6})
	points := filepath.Join(t.TempDir(), "points.geojson")
	if err := os.WriteFile(points, []byte(`{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[-106.2,39.2]},"properties":{"name":"Camp"}}]}`), 0600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	out := t.TempDir()
	for _, args := range [][]string{
		{"slice", "-library", root, "-bbox", "-106.5,39,-106,39.3", "-out", filepath.Join(out, "slice")},
		{"build", "-library", root, "-archive", item.ID, "-places", points, "-source", "https://example.org/data", "-license", "CC0", "-attribution", "Example", "-out", filepath.Join(out, "build")},
	} {
		if err := runPack(ctx, args); !errors.Is(err, context.Canceled) {
			t.Errorf("canceled pack %s = %v", args[0], err)
		}
	}
	if left, err := os.ReadDir(out); err != nil || len(left) != 0 {
		t.Fatalf("canceled pack commands left %v, %v", left, err)
	}
}

func TestFetchStartsOverWhenRangeIsIgnored(t *testing.T) {
	root := t.TempDir()
	importTestBasemap(t, root, "Colorado", 14, [4]float64{-107, 38.8, -105.8, 39.6})
	published := filepath.Join(t.TempDir(), "published")
	if err := run([]string{"pack", "slice", "-library", root, "-bbox", "-106.5,39,-106,39.3", "-out", published}); err != nil {
		t.Fatal(err)
	}
	share, err := openPackShare(published)
	if err != nil {
		t.Fatal(err)
	}
	pack := share.wrap(http.NotFoundHandler())
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Header.Del("Range")
		pack.ServeHTTP(w, r)
	}))
	defer server.Close()

	out := filepath.Join(t.TempDir(), "received")
	if err := os.Mkdir(out+".partial", 0700); err != nil {
		t.Fatal(err)
	}
	// What an interrupted attempt leaves, with a byte that must not survive.
	if err := os.WriteFile(filepath.Join(out+".partial", packMap), []byte("PMTilesX"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"pack", "fetch", "-out", out, server.URL + "/trip-pack/manifest.json"}); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"pack", "verify", out}); err != nil {
		t.Fatal(err)
	}
}
