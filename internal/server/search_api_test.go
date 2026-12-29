package server

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/humatest"
)

func TestPointInBounds(t *testing.T) {
	t.Parallel()

	bounds := [4]float64{-107.0, 38.5, -106.0, 39.5}
	if !pointInBounds(-106.5, 39.0, bounds) || !pointInBounds(-107.0, 38.5, bounds) {
		t.Fatalf("expected interior and boundary points in bounds")
	}
	if pointInBounds(-107.1, 39.0, bounds) || pointInBounds(-106.5, 39.6, bounds) {
		t.Fatalf("expected outside points out of bounds")
	}
}

func TestParseSearchBounds(t *testing.T) {
	t.Parallel()

	if got, err := parseSearchBounds(""); err != nil || got != nil {
		t.Fatalf("empty bbox = (%v, %v), want (nil, nil)", got, err)
	}
	got, err := parseSearchBounds("-107,38.5,-106,39.5")
	if err != nil || got == nil || *got != [4]float64{-107, 38.5, -106, 39.5} {
		t.Fatalf("valid bbox = (%v, %v)", got, err)
	}
	for _, bad := range []string{"1,2,3", "a,2,3,4", "-181,0,0,10", "10,0,-10,10", "0,50,10,40"} {
		if _, err := parseSearchBounds(bad); err == nil {
			t.Errorf("expected error for invalid bbox %q", bad)
		}
	}
}

func TestPackSearchFile(t *testing.T) {
	t.Parallel()

	if _, ok := packSearchFile(nil); ok {
		t.Fatalf("expected false for nil packShare")
	}

	dir := t.TempDir()
	path := filepath.Join(dir, packSearch)
	if err := os.WriteFile(path, []byte("sqlite"), 0600); err != nil {
		t.Fatalf("write search file: %v", err)
	}

	valid := &packShare{
		dir: dir,
		manifest: packManifest{
			Files: []packFile{{Name: packSearch, Bytes: 6}},
		},
	}
	if got, ok := packSearchFile(valid); !ok || got != path {
		t.Fatalf("packSearchFile(valid) = (%q, %v), want (%q, true)", got, ok, path)
	}

	mismatch := &packShare{
		dir: dir,
		manifest: packManifest{
			Files: []packFile{{Name: packSearch, Bytes: 99}},
		},
	}
	if _, ok := packSearchFile(mismatch); ok {
		t.Fatalf("expected false when file size mismatches manifest")
	}
}

func TestSearchAPIValidation(t *testing.T) {
	t.Parallel()

	_, api := humatest.New(t, huma.DefaultConfig("Talus Test", "1.0.0"))
	dir := t.TempDir()
	searchPath := filepath.Join(dir, packSearch)
	if err := os.WriteFile(searchPath, []byte("12345"), 0600); err != nil {
		t.Fatalf("write dummy search.sqlite: %v", err)
	}
	cfg := serverConfig{
		pack: &packShare{
			dir: dir,
			manifest: packManifest{
				Files: []packFile{{Name: packSearch, Bytes: 5}},
			},
		},
	}
	registerSearchAPI(api, cfg, "")

	if resp := api.Get("/api/search?pack=../bad&q=leadville"); resp.Code != http.StatusBadRequest {
		t.Fatalf("invalid pack ID status = %d, want 400", resp.Code)
	}
	if resp := api.Get("/api/search?pack=missing&q=leadville"); resp.Code != http.StatusNotFound {
		t.Fatalf("missing pack without stateDir status = %d, want 404", resp.Code)
	}
	if resp := api.Get("/api/search?q="); resp.Code != http.StatusBadRequest {
		t.Fatalf("empty query status = %d, want 400", resp.Code)
	}
	manyWords := strings.Repeat("word ", 13)
	if resp := api.Get("/api/search?q=" + strings.ReplaceAll(strings.TrimSpace(manyWords), " ", "+")); resp.Code != http.StatusBadRequest {
		t.Fatalf("13-word query status = %d, want 400", resp.Code)
	}
	if resp := api.Get("/api/search?q=leadville&bbox=bad"); resp.Code != http.StatusBadRequest {
		t.Fatalf("invalid bbox status = %d, want 400", resp.Code)
	}
}
