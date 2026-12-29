package server

import (
	"context"
	"crypto/sha256"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"testing"
)

func TestExtractOrClipPMTilesSliceFallback(t *testing.T) {
	t.Setenv("TALUS_SLICE_NO_PMTILES_CLI", "1")

	root, basemap, _ := createTestFlatLibrary(t, "Leadville", -1061_000_000)
	srcPath := filepath.Join(root, basemap.ID, basemap.filename())
	dstPath := filepath.Join(t.TempDir(), "sliced.pmtiles")

	target := [4]float64{-106.45, 39.15, -106.20, 39.35}
	sliced, err := extractOrClipPMTilesSlice(context.Background(), srcPath, dstPath, basemap, target)
	if err != nil {
		t.Fatalf("extractOrClipPMTilesSlice: %v", err)
	}

	// Verify file bytes, SHA256, and stamped bounds
	data, err := os.ReadFile(dstPath)
	if err != nil {
		t.Fatal(err)
	}
	sum := fmt.Sprintf("%x", sha256.Sum256(data))
	if sliced.SHA256 != sum || sliced.ID != sum || sliced.Bytes != int64(len(data)) {
		t.Fatalf("unexpected digest/size: got (%s, %d), want (%s, %d)", sliced.SHA256, sliced.Bytes, sum, len(data))
	}
	for i := range 4 {
		if math.Abs(sliced.Bounds[i]-target[i]) > 1e-6 {
			t.Fatalf("bounds[%d] = %v, want %v", i, sliced.Bounds[i], target[i])
		}
	}

	// Existing dstPath must fail with os.O_EXCL
	if _, err := extractOrClipPMTilesSlice(context.Background(), srcPath, dstPath, basemap, target); err == nil {
		t.Fatal("expected error when destination file already exists")
	}
}
