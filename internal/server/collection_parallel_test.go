package server

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestParallelIndexDeterministicFirstError(t *testing.T) {
	errFirst := errors.New("first index failed")
	errLater := errors.New("later index failed faster")

	got := parallelIndex(4, func(i int) error {
		switch i {
		case 1:
			time.Sleep(25 * time.Millisecond)
			return errFirst
		case 3:
			return errLater
		default:
			return nil
		}
	})
	if !errors.Is(got, errFirst) {
		t.Fatalf("parallelIndex error = %v, want %v", got, errFirst)
	}
}

func TestParallelCollectionVerifyWithDeterministicOrder(t *testing.T) {
	root, _, _ := createTestFlatLibrary(t, "Leadville", -1061_000_000)
	colDir := filepath.Join(t.TempDir(), "col")
	if _, err := buildCollectionFromLibrary(buildCollectionInput{
		FromLibrary: root,
		OutDir:      colDir,
		ID:          "leadville",
		Version:     "1.0.0",
		Title:       "Leadville",
		Vintage:     "2026-12-29",
		Source:      "https://example.org/leadville",
		License:     "ODbL-1.0",
		Attribution: "OSM",
	}); err != nil {
		t.Fatalf("buildCollectionFromLibrary: %v", err)
	}
	if _, _, err := verifyCollectionDirWith(colDir, hashRegularFile); err != nil {
		t.Fatalf("verifyCollectionDirWith valid: %v", err)
	}

	// Corrupting the first artifact should deterministically report it first
	manifest, err := readCollectionManifest(colDir)
	if err != nil || len(manifest.Artifacts) == 0 {
		t.Fatalf("readCollectionManifest: %v", err)
	}
	if err := os.WriteFile(filepath.Join(colDir, manifest.Artifacts[0].Path), []byte("corrupt"), 0644); err != nil {
		t.Fatal(err)
	}
	if _, _, err := verifyCollectionDirWith(colDir, hashRegularFile); err == nil || !strings.Contains(err.Error(), manifest.Artifacts[0].Path) {
		t.Fatalf("expected deterministic error naming %s, got %v", manifest.Artifacts[0].Path, err)
	}
}
