package server

import (
	"strings"
	"testing"
)

func TestExpandAndIntersectBounds(t *testing.T) {
	// Clamps at dateline (-180..180) and poles (-90..90)
	clamped := expandBoundsByKm([4]float64{-179.99, -89.99, 179.99, 89.99}, 50)
	if clamped[0] != -180 || clamped[1] != -90 || clamped[2] != 180 || clamped[3] != 90 {
		t.Fatalf("expected dateline/pole clamping, got %v", clamped)
	}

	// Normal expansion around Leadville
	expanded := expandBoundsByKm([4]float64{-106.30, 39.20, -106.25, 39.25}, 5)
	if expanded[0] >= -106.30 || expanded[1] >= 39.20 || expanded[2] <= -106.25 || expanded[3] <= 39.25 {
		t.Fatalf("expected expanded bounds, got %v", expanded)
	}

	// Overlapping boxes
	inter, ok := intersectBounds([4]float64{-107, 38, -105, 40}, [4]float64{-106, 39, -104, 41})
	if !ok || inter != [4]float64{-106, 39, -105, 40} {
		t.Fatalf("unexpected overlap: (%v, %v)", inter, ok)
	}

	// Touching edge is not an overlap
	if _, ok := intersectBounds([4]float64{-107, 38, -106, 40}, [4]float64{-106, 38, -105, 40}); ok {
		t.Fatal("expected touching-edge boxes not to overlap")
	}

	// Disjoint boxes
	if _, ok := intersectBounds([4]float64{-107, 38, -106, 40}, [4]float64{-105, 38, -104, 40}); ok {
		t.Fatal("expected disjoint boxes not to overlap")
	}
}

func TestSelectSliceBasemapValidation(t *testing.T) {
	// Empty library -> no PMTiles archive installed
	emptyLib := t.TempDir()
	if _, _, err := selectSliceBasemap(emptyLib, "", [4]float64{-106.5, 39.1, -106.1, 39.4}); err == nil || !strings.Contains(err.Error(), "no PMTiles archive") {
		t.Fatalf("expected no PMTiles archive error, got %v", err)
	}

	root, basemap, overlay := createTestFlatLibrary(t, "Leadville", -1061_000_000)

	// Missing explicit archive ID
	if _, _, err := selectSliceBasemap(root, "does-not-exist", basemap.Bounds); err == nil || !strings.Contains(err.Error(), "was not found") {
		t.Fatalf("expected not-found error for unknown archive ID, got %v", err)
	}

	// GeoJSON overlay archive ID rejected
	if _, _, err := selectSliceBasemap(root, overlay.ID, basemap.Bounds); err == nil || !strings.Contains(err.Error(), "not GeoJSON") {
		t.Fatalf("expected GeoJSON rejection error, got %v", err)
	}

	// Explicit basemap ID succeeds
	gotRoot, gotItem, err := selectSliceBasemap(root, basemap.ID, basemap.Bounds)
	if err != nil {
		t.Fatalf("selectSliceBasemap explicit basemap failed: %v", err)
	}
	if gotRoot == "" || gotItem.ID != basemap.ID {
		t.Fatalf("unexpected basemap selection: root=%q item=%s", gotRoot, gotItem.ID)
	}

	// Auto-select picks the basemap
	_, autoItem, err := selectSliceBasemap(root, "", basemap.Bounds)
	if err != nil {
		t.Fatalf("selectSliceBasemap auto-select failed: %v", err)
	}
	if autoItem.ID != basemap.ID {
		t.Fatalf("expected auto-select %s, got %s", basemap.ID, autoItem.ID)
	}
}
