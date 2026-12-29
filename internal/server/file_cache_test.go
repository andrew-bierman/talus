package server

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestFileCacheReloadsOnlyChangedFiles(t *testing.T) {
	path := filepath.Join(t.TempDir(), "file")
	mustWrite(t, path, "one")
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	var cache fileCache[string]
	loads := 0
	read := func(want string) {
		t.Helper()
		got, err := cache.get(path, func() (string, error) {
			loads++
			raw, err := os.ReadFile(path)
			return string(raw), err
		})
		if err != nil || got != want {
			t.Fatalf("get = %q, %v, want %q", got, err, want)
		}
	}
	read("one")
	read("one")
	if loads != 1 {
		t.Fatalf("unchanged file loaded %d times", loads)
	}

	// Same size and restored mtime, as a careful copy tool would leave it.
	time.Sleep(20 * time.Millisecond)
	mustWrite(t, path, "two")
	if err := os.Chtimes(path, time.Now(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	read("two")

	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if _, err := cache.get(path, func() (string, error) { return "stale", nil }); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("removed file = %v, want not exist", err)
	}
}

func TestCollectionStatusNoticesDamageAfterACachedCheck(t *testing.T) {
	source, basemap, _ := createTestFlatLibrary(t, "Cached Status", -1061_000_000)
	root := t.TempDir()
	if err := run([]string{"collection", "stage", "-library", root, "-state", t.TempDir(), "-activate", buildTestCollection(t, source, "1.0.0")}); err != nil {
		t.Fatal(err)
	}
	verified := func() bool {
		t.Helper()
		items, err := listCollections(root, nil)
		if err != nil || len(items) != 1 {
			t.Fatalf("collections = %+v, %v", items, err)
		}
		return items[0].InstalledBytes > 0 // Zero when verification fails.
	}
	if !verified() || !verified() {
		t.Fatal("intact collection is not verified")
	}
	archive := filepath.Join(root, activeLinkName, basemap.ID, "archive.pmtiles")
	raw, err := os.ReadFile(archive)
	if err != nil {
		t.Fatal(err)
	}
	raw[len(raw)-1] ^= 0xff
	time.Sleep(20 * time.Millisecond)
	if err := os.WriteFile(archive, raw, 0644); err != nil {
		t.Fatal(err)
	}
	if verified() {
		t.Fatal("damaged collection still reported as verified")
	}
}

func TestFileCacheDropsTheLeastRecentlyUsed(t *testing.T) {
	dir := t.TempDir()
	cache := fileCache[string]{limit: 2}
	loads := map[string]int{}
	read := func(name string) {
		t.Helper()
		path := filepath.Join(dir, name)
		if _, err := cache.get(path, func() (string, error) {
			loads[name]++
			return name, nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range []string{"a", "b", "c"} {
		mustWrite(t, filepath.Join(dir, name), name)
	}
	read("a")
	read("b")
	read("a") // b is now the oldest.
	read("c")
	read("a")
	read("b")
	if loads["a"] != 1 || loads["b"] != 2 || loads["c"] != 1 || len(cache.entries) != 2 {
		t.Fatalf("loads = %v, %d entries", loads, len(cache.entries))
	}
}
