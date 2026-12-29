package server

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"talus/internal/places"
)

func TestExtractOrClipPMTilesSliceTruncatedSourceCleansUpDestination(t *testing.T) {
	t.Setenv("TALUS_SLICE_NO_PMTILES_CLI", "1")

	dir := t.TempDir()
	srcPath := filepath.Join(dir, "truncated.pmtiles")
	if err := os.WriteFile(srcPath, []byte("PMTiles\x03short"), 0644); err != nil {
		t.Fatal(err)
	}
	dstPath := filepath.Join(dir, "out.pmtiles")

	_, err := extractOrClipPMTilesSlice(context.Background(), srcPath, dstPath, entry{Title: "Short"}, [4]float64{-106.5, 39.1, -106.2, 39.3})
	if err == nil {
		t.Fatal("expected error for truncated PMTiles source")
	}
	if _, statErr := os.Stat(dstPath); !os.IsNotExist(statErr) {
		t.Fatalf("failed fallback clip left partial %s behind (%v)", dstPath, statErr)
	}
}

func TestSubsetSearchSQLitePortableHeaderAndLargeStream(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()

	seed := make([]places.Place, 0, 250)
	for i := range 250 {
		lon := -106.5 + float64(i%25)*0.02
		lat := 39.0 + float64(i/25)*0.02
		seed = append(seed, places.Place{
			Name:      fmt.Sprintf("Trailhead %03d", i),
			Category:  "camp site",
			Longitude: lon,
			Latitude:  lat,
		})
	}
	srcDB := filepath.Join(dir, "src.sqlite")
	if err := writeFilteredPlacesSQLite(ctx, seed, srcDB); err != nil {
		t.Fatalf("writeFilteredPlacesSQLite(seed): %v", err)
	}

	dstDB := filepath.Join(dir, "subset.sqlite")
	count, err := subsetSearchSQLite(ctx, srcDB, dstDB, [4]float64{-106.45, 39.02, -106.25, 39.12})
	if err != nil {
		t.Fatalf("subsetSearchSQLite: %v", err)
	}
	if count == 0 || count >= len(seed) {
		t.Fatalf("unexpected subset count %d out of %d", count, len(seed))
	}

	// Verify portable SQLite rollback-journal format (bytes 18..19 == 1, 1).
	raw, err := os.ReadFile(dstDB)
	if err != nil || len(raw) < 20 {
		t.Fatalf("read subset header: %v", err)
	}
	if raw[18] != 1 || raw[19] != 1 {
		t.Fatalf("SQLite format version = (%d, %d), want (1, 1)", raw[18], raw[19])
	}

	hits, err := places.FindLimit(ctx, dstDB, "Trailhead", nil, 50)
	if err != nil {
		t.Fatalf("FindLimit on subset: %v", err)
	}
	if len(hits) == 0 {
		t.Fatal("expected FTS5 search hits in streamed subset")
	}
	for _, h := range hits {
		if h.Longitude < -106.45 || h.Longitude > -106.25 || h.Latitude < 39.02 || h.Latitude > 39.12 {
			t.Fatalf("hit outside slice bounds: %+v", h)
		}
	}
}

func TestPackSummaryFromDirRefreshesWhenManifestChanges(t *testing.T) {
	dir := t.TempDir()
	packDir := filepath.Join(dir, "pack-a")
	if err := os.MkdirAll(packDir, 0755); err != nil {
		t.Fatal(err)
	}
	writeManifest := func(title string, count int) {
		t.Helper()
		m := packManifest{
			Version: 1,
			Map: entry{
				ID:          "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
				SHA256:      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
				Title:       title,
				Bounds:      [4]float64{-106.5, 39.1, -106.2, 39.3},
				Bytes:       1024,
				TileType:    "mvt",
				Source:      "https://example.org/map",
				Attribution: "Example",
				License:     "ODbL",
			},
			Files: []packFile{
				{Name: packMap, Bytes: 1024, SHA256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},
				{Name: packSearch, Bytes: 4096, SHA256: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"},
			},
		}
		m.Places.Count = count
		m.Places.Source = "https://example.org/places"
		m.Places.Attribution = "Example"
		m.Places.License = "ODbL"
		raw, err := json.MarshalIndent(m, "", "  ")
		if err != nil {
			t.Fatal(err)
		}
		tmp := filepath.Join(packDir, "manifest.json.tmp")
		if err := os.WriteFile(tmp, raw, 0644); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(tmp, filepath.Join(packDir, packManifestName)); err != nil {
			t.Fatal(err)
		}
	}

	writeManifest("Leadville Alpha", 12)
	s1, err := packSummaryFromDir("pack-a", packDir, "/packs/pack-a/manifest.json")
	if err != nil {
		t.Fatalf("first packSummaryFromDir: %v", err)
	}
	if s1.Name != "Leadville Alpha" || s1.PlaceCount != 12 {
		t.Fatalf("first summary = %+v", s1)
	}

	// Replace manifest.json atomically: cache must invalidate and return new values.
	writeManifest("Leadville Bravo", 42)
	s2, err := packSummaryFromDir("pack-a", packDir, "/packs/pack-a/manifest.json")
	if err != nil {
		t.Fatalf("second packSummaryFromDir: %v", err)
	}
	if s2.Name != "Leadville Bravo" || s2.PlaceCount != 42 {
		t.Fatalf("updated summary = %+v, want Leadville Bravo / 42", s2)
	}
}

func BenchmarkSubsetSearchSQLite(b *testing.B) {
	ctx := context.Background()
	dir := b.TempDir()
	seed := make([]places.Place, 0, 1500)
	for i := range 1500 {
		lon := -106.6 + float64(i%50)*0.01
		lat := 39.0 + float64(i/50)*0.02
		seed = append(seed, places.Place{
			Name:      fmt.Sprintf("Leadville Point %d", i),
			Category:  "camp site",
			Longitude: lon,
			Latitude:  lat,
		})
	}
	srcDB := filepath.Join(dir, "src.sqlite")
	if err := writeFilteredPlacesSQLite(ctx, seed, srcDB); err != nil {
		b.Fatal(err)
	}
	bounds := [4]float64{-106.5, 39.1, -106.2, 39.4}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		dst := filepath.Join(dir, fmt.Sprintf("sub-%d.sqlite", i))
		if _, err := subsetSearchSQLite(ctx, srcDB, dst, bounds); err != nil {
			b.Fatal(err)
		}
		_ = os.Remove(dst)
	}
}
