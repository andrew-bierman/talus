package server

import (
	"context"
	"path/filepath"
	"testing"

	"talus/internal/places"
)

func TestWriteAndSubsetSearchSQLite(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()

	// Empty write produces valid, queryable empty search.sqlite
	emptyDB := filepath.Join(dir, "empty.sqlite")
	if err := writeFilteredPlacesSQLite(ctx, nil, emptyDB); err != nil {
		t.Fatalf("writeFilteredPlacesSQLite(nil): %v", err)
	}
	emptyHits, err := places.FindLimit(ctx, emptyDB, "camp", nil, 10)
	if err != nil {
		t.Fatalf("FindLimit on empty.sqlite: %v", err)
	}
	if len(emptyHits) != 0 {
		t.Fatalf("expected 0 hits on empty.sqlite, got %d", len(emptyHits))
	}

	// Seed source DB with 2 in-bounds places and 1 out-of-bounds place
	srcDB := filepath.Join(dir, "src.sqlite")
	seed := []places.Place{
		{Name: "Twin Lakes Camp", Category: "camp", Longitude: -106.38, Latitude: 39.08},
		{Name: "Hope Pass", Category: "pass", Longitude: -106.35, Latitude: 39.02},
		{Name: "Denver Union", Category: "town", Longitude: -105.00, Latitude: 39.75},
	}
	if err := writeFilteredPlacesSQLite(ctx, seed, srcDB); err != nil {
		t.Fatalf("writeFilteredPlacesSQLite(seed): %v", err)
	}

	dstDB := filepath.Join(dir, "subset.sqlite")
	count, err := subsetSearchSQLite(ctx, srcDB, dstDB, [4]float64{-106.5, 39.0, -106.2, 39.2})
	if err != nil {
		t.Fatalf("subsetSearchSQLite: %v", err)
	}
	if count != 2 {
		t.Fatalf("expected 2 subset places, got %d", count)
	}

	campHits, err := places.FindLimit(ctx, dstDB, "Twin", nil, 10)
	if err != nil {
		t.Fatalf("FindLimit(Twin): %v", err)
	}
	if len(campHits) != 1 || campHits[0].Name != "Twin Lakes Camp" {
		t.Fatalf("unexpected Twin hits: %+v", campHits)
	}

	denverHits, err := places.FindLimit(ctx, dstDB, "Denver", nil, 10)
	if err != nil {
		t.Fatalf("FindLimit(Denver): %v", err)
	}
	if len(denverHits) != 0 {
		t.Fatalf("expected Denver to be excluded from subset, got %+v", denverHits)
	}
}
