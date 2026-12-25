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

func TestSharedPackSavedOnTheRigCannotBeDeleted(t *testing.T) {
	library, basemap, _ := createTestFlatLibrary(t, "Shared", -1061_000_000)
	points := filepath.Join(t.TempDir(), "points.geojson")
	if err := os.WriteFile(points, []byte(`{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[-106.29,39.25]},"properties":{"name":"Leadville"}}]}`), 0600); err != nil {
		t.Fatal(err)
	}
	state := t.TempDir()
	packs := filepath.Join(state, packsSubdirName)
	if err := os.Mkdir(packs, 0755); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"shared", "spare"} {
		if err := run([]string{"pack", "build", "-library", library, "-archive", basemap.ID, "-places", points,
			"-out", filepath.Join(packs, id), "-source", "https://example.org/p", "-license", "ODbL-1.0", "-attribution", "OSM"}); err != nil {
			t.Fatal(err)
		}
	}
	// Share it through a link: the check must compare directories, not paths.
	link := filepath.Join(t.TempDir(), "current")
	if err := os.Symlink(filepath.Join(packs, "shared"), link); err != nil {
		t.Fatal(err)
	}
	server := startServeProcess(t, buildTestBinary(t, ""), library, state, "TALUS_PACK="+link)
	if code := server.operator(t, http.MethodDelete, "/api/operator/packs/shared", nil); code != http.StatusBadRequest {
		t.Fatalf("DELETE of the shared pack = %d, want 400", code)
	}
	for _, path := range []string{"/trip-pack/map.pmtiles", "/api/search?q=leadville"} {
		if code := getStatus(t, server.base+path); code != http.StatusOK {
			t.Fatalf("GET %s = %d after the refused delete", path, code)
		}
	}
	if code := server.operator(t, http.MethodDelete, "/api/operator/packs/spare", nil); code != http.StatusOK {
		t.Fatalf("DELETE of another saved pack = %d, want 200", code)
	}
}
