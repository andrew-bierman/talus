package server

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSlugifyPackID(t *testing.T) {
	normal := slugifyPackID("  Leadville_Loop.2026  ")
	if !strings.HasPrefix(normal, "leadville-loop-2026-") {
		t.Fatalf("unexpected slug prefix: %q", normal)
	}
	if !packIDSlugPattern.MatchString(normal) {
		t.Fatalf("slug %q does not match packIDSlugPattern", normal)
	}

	fallback := slugifyPackID("!!!@@@")
	if !strings.HasPrefix(fallback, "corridor-") || !packIDSlugPattern.MatchString(fallback) {
		t.Fatalf("expected corridor-* fallback slug, got %q", fallback)
	}

	longName := strings.Repeat("alpine-", 12)
	truncated := slugifyPackID(longName)
	if len(truncated) > 45 || !packIDSlugPattern.MatchString(truncated) {
		t.Fatalf("expected truncated valid slug <= 45 chars, got %q (len=%d)", truncated, len(truncated))
	}
}

func TestPackSummaryFromDirAndListAvailablePacks(t *testing.T) {
	if _, err := packSummaryFromDir("missing", filepath.Join(t.TempDir(), "nope"), "/api/packs/missing/manifest.json"); err == nil {
		t.Fatal("expected error for missing pack directory")
	}

	dir := t.TempDir()
	mapHash := strings.Repeat("a", 64)
	searchHash := strings.Repeat("b", 64)
	manifestJSON := `{
  "version": 1,
  "map": {
    "id": "` + mapHash + `",
    "title": "Leadville Pack",
    "source": "https://example.org/map",
    "attribution": "OSM",
    "license": "ODbL-1.0",
    "bytes": 1200,
    "sha256": "` + mapHash + `",
    "bounds": [-106.5, 39.1, -106.1, 39.4]
  },
  "files": [
    {"name": "map.pmtiles", "bytes": 1200, "sha256": "` + mapHash + `"},
    {"name": "search.sqlite", "bytes": 300, "sha256": "` + searchHash + `"}
  ],
  "places": {
    "count": 42,
    "source": "https://example.org/places",
    "license": "ODbL-1.0",
    "attribution": "OSM"
  }
}
`
	if err := os.WriteFile(filepath.Join(dir, packManifestName), []byte(manifestJSON), 0644); err != nil {
		t.Fatal(err)
	}

	unsigned, err := packSummaryFromDir("leadville", dir, "/api/packs/leadville/manifest.json")
	if err != nil {
		t.Fatalf("packSummaryFromDir unsigned: %v", err)
	}
	if unsigned.ID != "leadville" || unsigned.Name != "Leadville Pack" || unsigned.Bytes != 1500 || unsigned.PlaceCount != 42 || unsigned.Signed {
		t.Fatalf("unexpected unsigned summary: %+v", unsigned)
	}

	if err := os.WriteFile(filepath.Join(dir, packSigFilename), []byte("sig"), 0644); err != nil {
		t.Fatal(err)
	}
	signed, err := packSummaryFromDir("leadville", dir, "/api/packs/leadville/manifest.json")
	if err != nil {
		t.Fatalf("packSummaryFromDir signed: %v", err)
	}
	if !signed.Signed {
		t.Fatal("expected Signed == true when pack.sig is present")
	}

	// listAvailablePacks with empty stateDir & nil defaultShare returns empty slice
	emptyPacks, err := listAvailablePacks("", nil)
	if err != nil {
		t.Fatalf("listAvailablePacks empty: %v", err)
	}
	if len(emptyPacks) != 0 {
		t.Fatalf("expected 0 packs, got %d", len(emptyPacks))
	}

	withDefault, err := listAvailablePacks("", &packShare{dir: dir})
	if err != nil {
		t.Fatalf("listAvailablePacks with default: %v", err)
	}
	if len(withDefault) != 1 || withDefault[0].ID != "default" || withDefault[0].ManifestURL != "/trip-pack/manifest.json" {
		t.Fatalf("unexpected default pack list: %+v", withDefault)
	}
}
