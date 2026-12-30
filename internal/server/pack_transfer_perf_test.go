package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestVerifyPackFilesFailFastAndSiblingCancellation(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	mapBytes := bytes.Repeat([]byte("pmtiles-data-block-"), 1024)
	searchBytes := []byte("sqlite-bytes")
	if err := os.WriteFile(filepath.Join(dir, packMap), mapBytes, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, packSearch), searchBytes, 0600); err != nil {
		t.Fatal(err)
	}
	mapFile, err := describePackFile(dir, packMap)
	if err != nil {
		t.Fatal(err)
	}
	searchFile, err := describePackFile(dir, packSearch)
	if err != nil {
		t.Fatal(err)
	}

	// Wrong byte size fails fast at Stat().
	wrongSize := packManifest{Files: []packFile{
		{Name: packMap, Bytes: mapFile.Bytes + 1, SHA256: mapFile.SHA256},
		searchFile,
	}}
	if err := verifyPackFiles(dir, wrongSize); err == nil || !strings.Contains(err.Error(), "checksum or file size mismatch: "+packMap) {
		t.Fatalf("wrong size err = %v", err)
	}

	// Uppercase / malformed SHA-256 fails fast without ever matching.
	upperDigest := packManifest{Files: []packFile{
		mapFile,
		{Name: packSearch, Bytes: searchFile.Bytes, SHA256: strings.ToUpper(searchFile.SHA256)},
	}}
	if err := verifyPackFiles(dir, upperDigest); err == nil || !strings.Contains(err.Error(), "checksum or file size mismatch: "+packSearch) || errors.Is(err, context.Canceled) {
		t.Fatalf("uppercase digest err = %v", err)
	}

	// Missing second file must report the real open error, never context.Canceled.
	missingSibling := packManifest{Files: []packFile{
		mapFile,
		{Name: "missing.sqlite", Bytes: 10, SHA256: strings.Repeat("a", 64)},
	}}
	if err := verifyPackFiles(dir, missingSibling); err == nil || !os.IsNotExist(err) || errors.Is(err, context.Canceled) {
		t.Fatalf("missing sibling err = %v, want os.ErrNotExist", err)
	}
}

func TestParseSearchBoundsZeroSplitEdgeCases(t *testing.T) {
	t.Parallel()

	if got, err := parseSearchBounds(""); err != nil || got != nil {
		t.Fatalf("empty bbox = (%v, %v), want (nil, nil)", got, err)
	}
	got, err := parseSearchBounds("-180,-90,180,90")
	if err != nil || got == nil || *got != ([4]float64{-180, -90, 180, 90}) {
		t.Fatalf("world bbox = (%v, %v)", got, err)
	}
	for _, bad := range []string{
		"1,2,3",
		"1,2,3,4,5",
		"1,2,3,",
		"a,2,3,4",
		"NaN,0,1,1",
		"-181,0,0,1",
		"10,0,5,1",
		"0,10,1,5",
	} {
		if _, err := parseSearchBounds(bad); !errors.Is(err, errInvalidSearchBounds) {
			t.Errorf("parseSearchBounds(%q) err = %v, want errInvalidSearchBounds", bad, err)
		}
	}
}

func TestServePackManifestPreSerializedCompactParity(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	mapData := []byte("pmtiles-bytes")
	searchData := []byte("sqlite-bytes")
	if err := os.WriteFile(filepath.Join(dir, packMap), mapData, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, packSearch), searchData, 0600); err != nil {
		t.Fatal(err)
	}
	mapFile, err := describePackFile(dir, packMap)
	if err != nil {
		t.Fatal(err)
	}
	searchFile, err := describePackFile(dir, packSearch)
	if err != nil {
		t.Fatal(err)
	}
	manifest := packManifest{
		Version: 1,
		Map: entry{
			ID:     mapFile.SHA256,
			Title:  "Leadville",
			Bytes:  mapFile.Bytes,
			SHA256: mapFile.SHA256,
			Bounds: [4]float64{-106.5, 39.1, -106.1, 39.4},
		},
		Files: []packFile{mapFile, searchFile},
	}
	manifest.Places.Count = 12
	manifest.Places.Source = "https://example.com/places.geojson"
	manifest.Places.License = "ODbL-1.0"
	manifest.Places.Attribution = "OSM"
	pretty, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, packManifestName), append(pretty, '\n'), 0600); err != nil {
		t.Fatal(err)
	}

	share, err := openPackShare(dir)
	if err != nil {
		t.Fatalf("openPackShare: %v", err)
	}

	var want bytes.Buffer
	if err := json.NewEncoder(&want).Encode(manifest); err != nil {
		t.Fatal(err)
	}

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/trip-pack/manifest.json", nil)
	share.wrap(http.NotFoundHandler()).ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if !bytes.Equal(rec.Body.Bytes(), want.Bytes()) {
		t.Fatalf("unsigned compact manifest mismatch:\ngot:  %q\nwant: %q", rec.Body.String(), want.String())
	}

	// Once signed, raw on-disk manifest bytes are served byte-for-byte.
	if err := os.WriteFile(filepath.Join(dir, packSigFilename), []byte(`{"manifest":"manifest.json"}`), 0600); err != nil {
		t.Fatal(err)
	}
	recSigned := httptest.NewRecorder()
	share.wrap(http.NotFoundHandler()).ServeHTTP(recSigned, req)
	if !bytes.Equal(recSigned.Body.Bytes(), append(pretty, '\n')) {
		t.Fatalf("signed raw manifest mismatch")
	}
}
