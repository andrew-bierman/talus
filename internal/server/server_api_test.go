package server

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func getStatus(t *testing.T, address string) int {
	t.Helper()
	resp, err := http.Get(address)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	return resp.StatusCode
}

func TestArchiveRequestsTellAnUnavailableLibraryFromAMissingArchive(t *testing.T) {
	library, basemap, _ := createTestFlatLibrary(t, "Unmounted", -1061_000_000)
	server := startServeProcess(t, buildTestBinary(t, ""), library, t.TempDir())
	archive := server.base + "/archives/" + basemap.ID
	missing := server.base + "/archives/" + strings.Repeat("0", 64)
	expect := func(when, address string, want int) {
		t.Helper()
		if got := getStatus(t, address); got != want {
			t.Fatalf("%s: GET %s = %d, want %d", when, address, got, want)
		}
	}
	expect("mounted", archive, http.StatusOK)
	expect("mounted", missing, http.StatusNotFound)
	expect("mounted", server.base+"/archives/not-a-digest", http.StatusNotFound)

	away := library + "-away"
	if err := os.Rename(library, away); err != nil {
		t.Fatal(err)
	}
	expect("unmounted", archive, http.StatusServiceUnavailable)
	if err := os.Rename(away, library); err != nil {
		t.Fatal(err)
	}
	expect("mounted again", archive, http.StatusOK)

	// A link to itself fails to open for every user, like a disk error does.
	file := filepath.Join(library, basemap.ID, basemap.filename())
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Base(file), file); err != nil {
		t.Fatal(err)
	}
	expect("unreadable", archive, http.StatusServiceUnavailable)
}
