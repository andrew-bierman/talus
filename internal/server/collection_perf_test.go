package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
)

func TestVerifyCollectionDirHashesEachArtifactOnce(t *testing.T) {
	root, basemap, overlay := createTestFlatLibrary(t, "Leadville", -1061_000_000)
	colDir := filepath.Join(t.TempDir(), "col")
	manifest, err := buildCollectionFromLibrary(buildCollectionInput{
		FromLibrary: root,
		OutDir:      colDir,
		ID:          "leadville",
		Version:     "1.0.0",
		Title:       "Leadville",
		Vintage:     "2026-12-30",
		Source:      "https://example.org/leadville",
		License:     "ODbL-1.0",
		Attribution: "OSM",
	})
	if err != nil {
		t.Fatalf("buildCollectionFromLibrary: %v", err)
	}

	var mu sync.Mutex
	counts := map[string]int{}
	countingHasher := func(path string) (int64, string, error) {
		rel, err := filepath.Rel(colDir, path)
		if err != nil {
			rel = path
		}
		rel = filepath.ToSlash(rel)
		mu.Lock()
		counts[rel]++
		mu.Unlock()
		return hashRegularFile(path)
	}

	verifiedManifest, installedBytes, err := verifyCollectionDirWith(colDir, countingHasher)
	if err != nil {
		t.Fatalf("verifyCollectionDirWith: %v", err)
	}
	if installedBytes != manifest.TotalBytes || len(verifiedManifest.Artifacts) != len(manifest.Artifacts) {
		t.Fatalf("unexpected verified totals: bytes=%d want=%d", installedBytes, manifest.TotalBytes)
	}

	for _, rel := range []string{
		basemap.ID + "/" + basemap.filename(),
		overlay.ID + "/" + overlay.filename(),
	} {
		if got := counts[rel]; got != 1 {
			t.Fatalf("expected %s to be hashed exactly once, got %d", rel, got)
		}
	}
}

func TestBuildCollectionFromLibrarySinglePassDetectsTampering(t *testing.T) {
	root, basemap, _ := createTestFlatLibrary(t, "Moab", -1061_000_000)

	// Build a valid trip pack alongside the flat library.
	placesPath := filepath.Join(t.TempDir(), "places.geojson")
	placesGeoJSON := `{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[-106.3,39.25]},"properties":{"name":"Leadville Trailhead","tourism":"camp_site"}}]}`
	if err := os.WriteFile(placesPath, []byte(placesGeoJSON), 0644); err != nil {
		t.Fatal(err)
	}
	packDir := filepath.Join(t.TempDir(), "trip-pack")
	packMeta := packManifest{Version: 1}
	packMeta.Places.Source = "https://example.org/places"
	packMeta.Places.License = "ODbL-1.0"
	packMeta.Places.Attribution = "OSM"
	if err := buildPack(context.Background(), root, basemap.ID, placesPath, packDir, &packMeta); err != nil {
		t.Fatalf("buildPack: %v", err)
	}

	// Happy path: single-pass parallel build with pack produces a verifiable collection.
	colDir := filepath.Join(t.TempDir(), "col-valid")
	manifest, err := buildCollectionFromLibrary(buildCollectionInput{
		FromLibrary: root,
		PackDir:     packDir,
		OutDir:      colDir,
		ID:          "moab",
		Version:     "1.0.0",
		Title:       "Moab",
		Vintage:     "2026-12-30",
		Source:      "https://example.org/moab",
		License:     "ODbL-1.0",
		Attribution: "OSM",
	})
	if err != nil {
		t.Fatalf("buildCollectionFromLibrary valid: %v", err)
	}
	if _, _, err := verifyCollectionDir(colDir); err != nil {
		t.Fatalf("verifyCollectionDir on built collection: %v", err)
	}
	if len(manifest.Artifacts) != 7 {
		t.Fatalf("expected 7 artifacts (2 archives x2 + 3 pack files), got %d", len(manifest.Artifacts))
	}

	// Stage the built collection using preverified digests.
	destLib := t.TempDir()
	stateDir := filepath.Join(destLib, "state")
	summary, err := stageCollection(destLib, stateDir, colDir, "test")
	if err != nil {
		t.Fatalf("stageCollection valid: %v", err)
	}
	if summary.InstalledBytes != manifest.TotalBytes {
		t.Fatalf("staged InstalledBytes=%d, want %d", summary.InstalledBytes, manifest.TotalBytes)
	}

	// Tamper 1 byte in pack map.pmtiles (keeping identical file size) -> single-pass copy must reject.
	packMapPath := filepath.Join(packDir, packMap)
	origPackMap, err := os.ReadFile(packMapPath)
	if err != nil {
		t.Fatal(err)
	}
	tamperedPackMap := append([]byte(nil), origPackMap...)
	tamperedPackMap[len(tamperedPackMap)-1] ^= 0xff
	if err := os.WriteFile(packMapPath, tamperedPackMap, 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := buildCollectionFromLibrary(buildCollectionInput{
		FromLibrary: root,
		PackDir:     packDir,
		OutDir:      filepath.Join(t.TempDir(), "col-bad-pack"),
		ID:          "moab",
		Version:     "1.0.1",
		Title:       "Moab",
		Vintage:     "2026-12-30",
		Source:      "https://example.org/moab",
		License:     "ODbL-1.0",
		Attribution: "OSM",
	}); err == nil || !strings.Contains(err.Error(), "verify trip pack:") {
		t.Fatalf("expected tampered trip pack error, got %v", err)
	}

	// Tamper 1 byte in flat archive payload (keeping identical file size) -> single-pass copy must reject.
	archivePath := filepath.Join(root, basemap.ID, basemap.filename())
	rawArchive, err := os.ReadFile(archivePath)
	if err != nil {
		t.Fatal(err)
	}
	rawArchive[len(rawArchive)-1] ^= 0xff
	if err := os.WriteFile(archivePath, rawArchive, 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := buildCollectionFromLibrary(buildCollectionInput{
		FromLibrary: root,
		OutDir:      filepath.Join(t.TempDir(), "col-bad-archive"),
		ID:          "moab",
		Version:     "1.0.2",
		Title:       "Moab",
		Vintage:     "2026-12-30",
		Source:      "https://example.org/moab",
		License:     "ODbL-1.0",
		Attribution: "OSM",
	}); err == nil || !strings.Contains(err.Error(), "size or SHA-256 mismatch") {
		t.Fatalf("expected tampered archive error, got %v", err)
	}
}

func TestFastPathValidatorsAndGlyphCache(t *testing.T) {
	validSHA := strings.Repeat("a0", 32)
	if !isSHA256Hex(validSHA) {
		t.Fatal("expected valid 64-char lowercase hex SHA")
	}
	for _, bad := range []string{"", strings.Repeat("a", 63), strings.Repeat("a", 65), strings.Repeat("A", 64), strings.Repeat("g", 64)} {
		if isSHA256Hex(bad) {
			t.Fatalf("expected isSHA256Hex(%q) == false", bad)
		}
	}

	for _, ok := range []string{"Open Sans Regular", "Noto Sans,Open Sans_01-2.3", "a"} {
		if !isValidGlyphStack(ok) {
			t.Fatalf("expected isValidGlyphStack(%q) == true", ok)
		}
	}
	for _, bad := range []string{"", " LeadingSpace", "../escape", "Font/Name", strings.Repeat("a", 129)} {
		if isValidGlyphStack(bad) {
			t.Fatalf("expected isValidGlyphStack(%q) == false", bad)
		}
	}

	for _, ok := range []string{"0-255.pbf", "65280-65535.pbf"} {
		if !isValidGlyphRange(ok) {
			t.Fatalf("expected isValidGlyphRange(%q) == true", ok)
		}
	}
	for _, bad := range []string{"", ".pbf", "-255.pbf", "0-.pbf", "0-255", "0-255-511.pbf", "a-255.pbf"} {
		if isValidGlyphRange(bad) {
			t.Fatalf("expected isValidGlyphRange(%q) == false", bad)
		}
	}

	for _, ok := range []string{"app.chunk-1_2.js", "a.js"} {
		if !isValidChunkFile(ok) {
			t.Fatalf("expected isValidChunkFile(%q) == true", ok)
		}
	}
	for _, bad := range []string{"", ".js", "sub/chunk.js", "chunk.mjs", "chunk .js"} {
		if isValidChunkFile(bad) {
			t.Fatalf("expected isValidChunkFile(%q) == false", bad)
		}
	}

	// Verify serveVendorGlyph uses bytes.NewReader and caches embedded glyphs.
	glyphBytes := []byte("fake-glyph-pbf-payload")
	memFS := fstest.MapFS{
		"vendor/glyphs/Open Sans Regular/0-255.pbf": &fstest.MapFile{Data: glyphBytes},
	}
	shell := &shellAssets{files: memFS, cached: true}

	req := httptest.NewRequest(http.MethodGet, "/vendor/glyphs/Open%20Sans%20Regular/0-255.pbf", nil)
	req.SetPathValue("fontstack", "Open%20Sans%20Regular")
	req.SetPathValue("range", "0-255.pbf")
	rec := httptest.NewRecorder()
	serveVendorGlyph(rec, req, shell)
	if rec.Code != http.StatusOK || rec.Body.String() != string(glyphBytes) {
		t.Fatalf("serveVendorGlyph hit: status=%d body=%q", rec.Code, rec.Body.String())
	}

	// Removing from backing FS proves the second request is served from embedded glyph cache.
	delete(memFS, "vendor/glyphs/Open Sans Regular/0-255.pbf")
	rec2 := httptest.NewRecorder()
	serveVendorGlyph(rec2, req, shell)
	if rec2.Code != http.StatusOK || rec2.Body.String() != string(glyphBytes) {
		t.Fatalf("serveVendorGlyph cached hit: status=%d body=%q", rec2.Code, rec2.Body.String())
	}

	// Fallback empty range also succeeds via cached fontstack presence.
	memFS["vendor/glyphs/Open Sans Regular/0-255.pbf"] = &fstest.MapFile{Data: glyphBytes}
	reqEmpty := httptest.NewRequest(http.MethodGet, "/vendor/glyphs/Open%20Sans%20Regular/256-511.pbf", nil)
	reqEmpty.SetPathValue("fontstack", "Open%20Sans%20Regular")
	reqEmpty.SetPathValue("range", "256-511.pbf")
	recEmpty := httptest.NewRecorder()
	serveVendorGlyph(recEmpty, reqEmpty, shell)
	if recEmpty.Code != http.StatusOK || recEmpty.Body.Len() == 0 {
		t.Fatalf("serveVendorGlyph empty fallback: status=%d len=%d", recEmpty.Code, recEmpty.Body.Len())
	}

	// Enrich short-circuits inspect callback when all metadata is already present.
	inspectCalls := 0
	complete := entry{
		Title:       "Complete Basemap",
		Source:      "https://example.org/base.pmtiles",
		Attribution: "OSM",
		License:     "ODbL-1.0",
		TileType:    "mvt",
		MaxZoom:     14,
		Role:        "basemap",
		Vintage:     "2026-12-30",
	}
	enrichEntry(&complete, func() pmtilesDetails {
		inspectCalls++
		return pmtilesDetails{}
	})
	if inspectCalls != 0 {
		t.Fatalf("expected enrichEntry to skip inspect for complete basemap, got %d calls", inspectCalls)
	}
}
