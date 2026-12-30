package server

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCopyContextPooledChunksAndCancellation(t *testing.T) {
	payload := bytes.Repeat([]byte("talus-pack-buffer-"), 4096)
	var dst bytes.Buffer
	n, err := copyContext(context.Background(), &dst, bytes.NewReader(payload))
	if err != nil {
		t.Fatalf("copyContext: %v", err)
	}
	if n != int64(len(payload)) || !bytes.Equal(dst.Bytes(), payload) {
		t.Fatalf("copied %d bytes (want %d), match=%v", n, len(payload), bytes.Equal(dst.Bytes(), payload))
	}

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	dst.Reset()
	if _, err := copyContext(ctx, &dst, bytes.NewReader(payload)); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled copyContext err = %v, want context.Canceled", err)
	}
}

func TestBuildPackConcurrentAndCorruptSourceRejection(t *testing.T) {
	ctx := context.Background()
	_, source, info := fixture(t)
	library := t.TempDir()
	item, err := importArchive(library, source, info, "")
	if err != nil {
		t.Fatal(err)
	}
	workspace := t.TempDir()
	points := filepath.Join(workspace, "points.geojson")
	if err := os.WriteFile(points, []byte(`{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[0.25,0.25]},"properties":{"name":"Ridge Camp"}}]}`), 0600); err != nil {
		t.Fatal(err)
	}

	published := filepath.Join(workspace, "published")
	manifest := packManifest{Version: 1}
	manifest.Places.Source = info.Source
	manifest.Places.License = info.License
	manifest.Places.Attribution = info.Attribution
	if err := buildPack(ctx, library, item.ID, points, published, &manifest); err != nil {
		t.Fatalf("buildPack: %v", err)
	}
	if manifest.Places.Count != 1 {
		t.Fatalf("places count = %d, want 1", manifest.Places.Count)
	}
	if err := verifyPack(published); err != nil {
		t.Fatalf("verifyPack: %v", err)
	}

	// Corrupt the installed source archive and confirm concurrent buildPack
	// rejects it without publishing the destination directory.
	activeRoot, err := resolveActiveLibrary(library)
	if err != nil {
		t.Fatal(err)
	}
	archivePath := filepath.Join(activeRoot, item.ID, item.filename())
	raw, err := os.ReadFile(archivePath)
	if err != nil {
		t.Fatal(err)
	}
	raw[len(raw)-1] ^= 0xFF
	if err := os.WriteFile(archivePath, raw, 0644); err != nil {
		t.Fatal(err)
	}

	corruptOut := filepath.Join(workspace, "corrupt-out")
	badManifest := packManifest{Version: 1}
	badManifest.Places.Source = info.Source
	badManifest.Places.License = info.License
	badManifest.Places.Attribution = info.Attribution
	if err := buildPack(ctx, library, item.ID, points, corruptOut, &badManifest); err == nil || !strings.Contains(err.Error(), "checksum") {
		t.Fatalf("expected checksum error for corrupted source archive, got %v", err)
	}
	if _, statErr := os.Stat(corruptOut); !os.IsNotExist(statErr) {
		t.Fatalf("corrupted buildPack published destination: %v", statErr)
	}
}

func TestBuildSlicedPackSinglePassSourceVerificationRejectsTamperedArchive(t *testing.T) {
	t.Setenv("TALUS_SLICE_NO_PMTILES_CLI", "1")
	ctx := context.Background()
	_, source, info := fixture(t)
	origBytes, err := os.ReadFile(source)
	if err != nil {
		t.Fatal(err)
	}
	// Append payload bytes past the 127-byte PMTiles header so tampering
	// preserves header bounds and file length while breaking the SHA-256.
	extendedSource := filepath.Join(t.TempDir(), "extended.pmtiles")
	payload := append(append([]byte(nil), origBytes...), bytes.Repeat([]byte("tile-payload-"), 32)...)
	if err := os.WriteFile(extendedSource, payload, 0644); err != nil {
		t.Fatal(err)
	}

	library := t.TempDir()
	item, err := importArchive(library, extendedSource, info, "")
	if err != nil {
		t.Fatal(err)
	}

	// Corrupt a byte past the 127-byte header in the installed archive while
	// keeping its file length and header bounds intact.
	activeRoot, err := resolveActiveLibrary(library)
	if err != nil {
		t.Fatal(err)
	}
	archivePath := filepath.Join(activeRoot, item.ID, item.filename())
	raw, err := os.ReadFile(archivePath)
	if err != nil {
		t.Fatal(err)
	}
	if len(raw) <= 127 {
		t.Fatalf("fixture archive too short (%d bytes)", len(raw))
	}
	raw[len(raw)-1] ^= 0xFF
	if err := os.WriteFile(archivePath, raw, 0644); err != nil {
		t.Fatal(err)
	}

	outDir := filepath.Join(t.TempDir(), "tampered-slice")
	bbox := [4]float64{item.Bounds[0], item.Bounds[1], item.Bounds[2], item.Bounds[3]}
	_, err = buildSlicedPack(ctx, slicePackOptions{
		LibraryRoot: library,
		ArchiveID:   item.ID,
		TargetBBox:  &bbox,
		OutDir:      outDir,
		Name:        "Tampered",
	})
	if err == nil || !strings.Contains(err.Error(), "source archive failed verification") {
		t.Fatalf("expected source verification error, got %v", err)
	}
	if _, statErr := os.Stat(outDir); !os.IsNotExist(statErr) {
		t.Fatalf("tampered slice was published: %v", statErr)
	}
}
