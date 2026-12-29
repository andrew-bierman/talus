package server

import (
	"crypto/sha256"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestServeSlicedPackAssetGuardsAndHeaders(t *testing.T) {
	// Blank stateDir -> 404
	req := httptest.NewRequest(http.MethodGet, "/api/packs/leadville/manifest.json", nil)
	req.SetPathValue("id", "leadville")
	req.SetPathValue("file", packManifestName)
	rec := httptest.NewRecorder()
	serveSlicedPackAsset(rec, req, "   ")
	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for blank stateDir, got %d", rec.Code)
	}

	stateDir := t.TempDir()
	packID := "leadville-1234abcd"
	packDir := filepath.Join(stateDir, packsSubdirName, packID)
	if err := os.MkdirAll(packDir, 0755); err != nil {
		t.Fatal(err)
	}

	mapBytes := []byte("pmtiles-payload")
	searchBytes := []byte("sqlite-payload")
	mapHash := fmt.Sprintf("%x", sha256.Sum256(mapBytes))
	searchHash := fmt.Sprintf("%x", sha256.Sum256(searchBytes))

	manifestJSON := fmt.Sprintf(`{
  "version": 1,
  "map": {
    "id": %q,
    "title": "Leadville",
    "source": "https://example.org/map",
    "attribution": "OSM",
    "license": "ODbL-1.0",
    "bytes": %d,
    "sha256": %q,
    "bounds": [-106.5, 39.1, -106.1, 39.4]
  },
  "files": [
    {"name": "map.pmtiles", "bytes": %d, "sha256": %q},
    {"name": "search.sqlite", "bytes": %d, "sha256": %q}
  ],
  "places": {
    "count": 5,
    "source": "https://example.org/places",
    "license": "ODbL-1.0",
    "attribution": "OSM"
  }
}
`, mapHash, len(mapBytes), mapHash, len(mapBytes), mapHash, len(searchBytes), searchHash)

	if err := os.WriteFile(filepath.Join(packDir, packManifestName), []byte(manifestJSON), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(packDir, packMap), mapBytes, 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(packDir, packSearch), searchBytes, 0644); err != nil {
		t.Fatal(err)
	}

	serve := func(id, file string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, "/api/packs/"+id+"/"+file, nil)
		r.SetPathValue("id", id)
		r.SetPathValue("file", file)
		w := httptest.NewRecorder()
		serveSlicedPackAsset(w, r, stateDir)
		return w
	}

	// Invalid IDs / unknown files -> 404
	for _, badID := range []string{"../escape", "UPPER", ".hidden"} {
		if got := serve(badID, packManifestName).Code; got != http.StatusNotFound {
			t.Fatalf("expected 404 for id %q, got %d", badID, got)
		}
	}
	if got := serve(packID, "secret.txt").Code; got != http.StatusNotFound {
		t.Fatalf("expected 404 for unknown file, got %d", got)
	}

	// Valid manifest.json & map.pmtiles -> 200 with security/cache headers
	if got := serve(packID, packManifestName).Code; got != http.StatusOK {
		t.Fatalf("expected 200 for manifest.json, got %d", got)
	}
	mapRes := serve(packID, packMap)
	if mapRes.Code != http.StatusOK {
		t.Fatalf("expected 200 for map.pmtiles, got %d", mapRes.Code)
	}
	if mapRes.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("missing nosniff header: %q", mapRes.Header().Get("X-Content-Type-Options"))
	}
	if mapRes.Header().Get("Cache-Control") != "no-cache" {
		t.Fatalf("unexpected Cache-Control: %q", mapRes.Header().Get("Cache-Control"))
	}
	if mapRes.Header().Get("ETag") != `"`+mapHash+`"` {
		t.Fatalf("unexpected ETag: %q", mapRes.Header().Get("ETag"))
	}

	// Corrupted size on search.sqlite -> 404
	if err := os.WriteFile(filepath.Join(packDir, packSearch), []byte("short"), 0644); err != nil {
		t.Fatal(err)
	}
	if got := serve(packID, packSearch).Code; got != http.StatusNotFound {
		t.Fatalf("expected 404 for size-mismatched search.sqlite, got %d", got)
	}
}
