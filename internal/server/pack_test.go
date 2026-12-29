package server

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestIsValidPackSubcommand(t *testing.T) {
	t.Parallel()

	for _, valid := range []string{"build", "slice", "fetch", "sign", "verify", "find"} {
		if !isValidPackSubcommand(valid) {
			t.Errorf("isValidPackSubcommand(%q) = false, want true", valid)
		}
	}
	for _, invalid := range []string{"", "BUILD", "unknown", "help"} {
		if isValidPackSubcommand(invalid) {
			t.Errorf("isValidPackSubcommand(%q) = true, want false", invalid)
		}
	}
}

func TestDescribePackFile(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	payload := []byte("talus-pack-payload")
	if err := os.WriteFile(filepath.Join(dir, "data.bin"), payload, 0600); err != nil {
		t.Fatalf("write data.bin: %v", err)
	}

	got, err := describePackFile(dir, "data.bin")
	if err != nil {
		t.Fatalf("describePackFile error: %v", err)
	}
	wantSum := fmt.Sprintf("%x", sha256.Sum256(payload))
	if got.Name != "data.bin" || got.Bytes != int64(len(payload)) || got.SHA256 != wantSum {
		t.Fatalf("describePackFile = %+v, want bytes=%d sha256=%s", got, len(payload), wantSum)
	}

	if err := os.Mkdir(filepath.Join(dir, "subdir"), 0700); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if _, err := describePackFile(dir, "subdir"); err == nil || !strings.Contains(err.Error(), "regular file") {
		t.Fatalf("expected regular file error for directory, got %v", err)
	}
	if _, err := describePackFile(dir, "missing.bin"); err == nil {
		t.Fatalf("expected error for missing file")
	}
}

func TestVerifyPackAndVerifyPackFiles(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	mapData := []byte("pmtiles-bytes")
	searchData := []byte("sqlite-bytes")
	if err := os.WriteFile(filepath.Join(dir, packMap), mapData, 0600); err != nil {
		t.Fatalf("write map: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, packSearch), searchData, 0600); err != nil {
		t.Fatalf("write search: %v", err)
	}

	mapFile, err := describePackFile(dir, packMap)
	if err != nil {
		t.Fatalf("describe map: %v", err)
	}
	searchFile, err := describePackFile(dir, packSearch)
	if err != nil {
		t.Fatalf("describe search: %v", err)
	}

	manifest := packManifest{
		Version: 1,
		Map: entry{
			ID:     "leadville",
			Title:  "Leadville",
			Bytes:  mapFile.Bytes,
			SHA256: mapFile.SHA256,
			Bounds: [4]float64{-106.5, 39.1, -106.1, 39.4},
		},
		Files: []packFile{mapFile, searchFile},
	}
	manifest.Places.Source = "https://example.com/places.geojson"
	manifest.Places.License = "ODbL-1.0"
	manifest.Places.Attribution = "OpenStreetMap"
	raw, err := json.Marshal(manifest)
	if err != nil {
		t.Fatalf("marshal manifest: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, packManifestName), raw, 0600); err != nil {
		t.Fatalf("write manifest: %v", err)
	}

	if err := verifyPack(dir); err != nil {
		t.Fatalf("verifyPack unexpected error: %v", err)
	}

	bad := manifest
	bad.Files = []packFile{{Name: packMap, Bytes: mapFile.Bytes, SHA256: strings.Repeat("0", 64)}}
	if err := verifyPackFiles(dir, bad); err == nil || !strings.Contains(err.Error(), "checksum or file size mismatch") {
		t.Fatalf("expected checksum mismatch error, got %v", err)
	}
}
