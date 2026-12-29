package server

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"os"
	"path/filepath"
	"testing"
)

func buildPMTilesFixtureBytes(t *testing.T, compression byte, tileType byte, minZoom, maxZoom byte, metadata []byte) []byte {
	t.Helper()

	var payload []byte
	switch compression {
	case 2:
		var buf bytes.Buffer
		gz := gzip.NewWriter(&buf)
		if _, err := gz.Write(metadata); err != nil {
			t.Fatalf("gzip write: %v", err)
		}
		if err := gz.Close(); err != nil {
			t.Fatalf("gzip close: %v", err)
		}
		payload = buf.Bytes()
	default:
		payload = metadata
	}

	var header [127]byte
	copy(header[:7], "PMTiles")
	header[7] = 3
	binary.LittleEndian.PutUint64(header[24:32], uint64(len(header)))
	binary.LittleEndian.PutUint64(header[32:40], uint64(len(payload)))
	header[97] = compression
	header[99] = tileType
	header[100] = minZoom
	header[101] = maxZoom

	out := make([]byte, 0, len(header)+len(payload))
	out = append(out, header[:]...)
	out = append(out, payload...)
	return out
}

func TestPMTilesTileTypeName(t *testing.T) {
	t.Parallel()

	cases := map[byte]string{
		0: "",
		1: "mvt",
		2: "png",
		3: "jpeg",
		4: "webp",
		5: "avif",
		9: "",
	}
	for code, want := range cases {
		if got := pmtilesTileTypeName(code); got != want {
			t.Errorf("pmtilesTileTypeName(%d) = %q, want %q", code, got, want)
		}
	}
}

func TestExtractDateOrVintage(t *testing.T) {
	t.Parallel()

	cases := []struct {
		input string
		want  string
	}{
		{"", ""},
		{"   ", ""},
		{"2026-08-15T12:00:00Z", "2026-08-15"},
		{"Leadville 2025-11-02 build", "2025-11-02"},
		{"naip-20230914-co", "2023-09-14"},
		{"invalid 2025-02-30 and 20251301", ""},
	}
	for _, tc := range cases {
		if got := extractDateOrVintage(tc.input); got != tc.want {
			t.Errorf("extractDateOrVintage(%q) = %q, want %q", tc.input, got, tc.want)
		}
	}
}

func TestInspectPMTiles(t *testing.T) {
	t.Parallel()

	t.Run("gzipped metadata with planetiler timestamp", func(t *testing.T) {
		t.Parallel()
		meta := []byte(`{"name":"Colorado Basemap","description":"OSM extract","type":"baselayer","planetiler:osm:osmosisreplicationtime":"2026-04-01T00:00:00Z"}`)
		raw := buildPMTilesFixtureBytes(t, 2, 1, 2, 14, meta)
		got := inspectPMTiles(bytes.NewReader(raw), int64(len(raw)))
		if got.tileType != "mvt" || !got.hasZoom || got.minZoom != 2 || got.maxZoom != 14 {
			t.Fatalf("unexpected header details: %+v", got)
		}
		if got.name != "Colorado Basemap" || got.layerType != "baselayer" || got.vintage != "2026-04-01" {
			t.Fatalf("unexpected metadata details: %+v", got)
		}
	})

	t.Run("uncompressed metadata with explicit vintage", func(t *testing.T) {
		t.Parallel()
		meta := []byte(`{"name":"3DEP","vintage":"2024 USGS 3DEP"}`)
		raw := buildPMTilesFixtureBytes(t, 1, 2, 9, 11, meta)
		got := inspectPMTiles(bytes.NewReader(raw), int64(len(raw)))
		if got.tileType != "png" || got.minZoom != 9 || got.maxZoom != 11 || got.vintage != "2024 USGS 3DEP" {
			t.Fatalf("unexpected details: %+v", got)
		}
	})

	t.Run("rejects short, bad magic, bad compression, and truncated metadata", func(t *testing.T) {
		t.Parallel()
		if got := inspectPMTiles(bytes.NewReader([]byte("short")), 5); got != (pmtilesDetails{}) {
			t.Fatalf("expected empty details for short file, got %+v", got)
		}

		badMagic := buildPMTilesFixtureBytes(t, 1, 1, 0, 5, []byte(`{}`))
		badMagic[0] = 'X'
		if got := inspectPMTiles(bytes.NewReader(badMagic), int64(len(badMagic))); got != (pmtilesDetails{}) {
			t.Fatalf("expected empty details for bad magic, got %+v", got)
		}

		badComp := buildPMTilesFixtureBytes(t, 3, 1, 0, 5, []byte(`{}`))
		got := inspectPMTiles(bytes.NewReader(badComp), int64(len(badComp)))
		if got.tileType != "mvt" || got.name != "" {
			t.Fatalf("expected header fields only for unsupported compression, got %+v", got)
		}
	})
}

func TestEnrichEntryAndEnrichEntryFile(t *testing.T) {
	t.Parallel()

	t.Run("geojson mvum and land-management defaults", func(t *testing.T) {
		t.Parallel()
		mvum := entry{Format: "geojson", Title: "San Isabel MVUM"}
		enrichEntry(&mvum, func() pmtilesDetails { return pmtilesDetails{} })
		if mvum.Role != "mvum" || mvum.Vintage == "" || mvum.AccessNote == "" {
			t.Fatalf("unexpected mvum enrichment: %+v", mvum)
		}

		blm := entry{Format: "geojson", Source: "BLM Surface Management 2025-07-01"}
		enrichEntry(&blm, func() pmtilesDetails { return pmtilesDetails{} })
		if blm.Role != "land-management" || blm.Vintage != "2025-07-01" || blm.AccessNote == "" {
			t.Fatalf("unexpected blm enrichment: %+v", blm)
		}
	})

	t.Run("pmtiles elevation-dem and imagery roles", func(t *testing.T) {
		t.Parallel()
		dem := entry{Title: "Leadville Terrarium RGB"}
		enrichEntry(&dem, func() pmtilesDetails {
			return pmtilesDetails{tileType: "png", minZoom: 9, maxZoom: 11, hasZoom: true}
		})
		if dem.Role != "elevation-dem" || dem.MinZoom != 9 || dem.MaxZoom != 11 || dem.AccessNote == "" {
			t.Fatalf("unexpected elevation-dem enrichment: %+v", dem)
		}

		naip := entry{Source: "https://example.com/USGSImageryOnly"}
		enrichEntry(&naip, func() pmtilesDetails {
			return pmtilesDetails{tileType: "jpeg"}
		})
		if naip.Role != "imagery" || naip.Vintage == "" || naip.AccessNote == "" {
			t.Fatalf("unexpected naip enrichment: %+v", naip)
		}
	})

	t.Run("enrichEntryFile reads real file and ignores directories", func(t *testing.T) {
		t.Parallel()
		dir := t.TempDir()
		path := filepath.Join(dir, "contours.pmtiles")
		raw := buildPMTilesFixtureBytes(t, 2, 1, 8, 13, []byte(`{"name":"Leadville Contours","date":"2026-01-10"}`))
		if err := os.WriteFile(path, raw, 0600); err != nil {
			t.Fatalf("write pmtiles: %v", err)
		}
		item := entry{ID: "contours"}
		enrichEntryFile(path, &item)
		if item.Role != "contours" || item.Vintage != "2026-01-10" || item.MaxZoom != 13 {
			t.Fatalf("unexpected file enrichment: %+v", item)
		}

		dirItem := entry{ID: "dir"}
		enrichEntryFile(dir, &dirItem)
		if dirItem.Role != "" {
			t.Fatalf("expected directory path to be ignored, got %+v", dirItem)
		}
	})
}
