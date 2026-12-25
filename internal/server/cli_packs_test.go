package server

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func importTestBasemap(t *testing.T, root, name string, maxZoom byte, bounds [4]float64) entry {
	t.Helper()
	file := buildSyntheticPMTiles(t, name+".pmtiles", 1, 0, maxZoom, bounds, map[string]any{
		"name":          name,
		"type":          "baselayer",
		"vector_layers": []map[string]any{{"id": "roads"}},
	})
	item, err := importArchive(root, file, entry{
		Title: name, Source: "https://example.org/data", Attribution: "Example", License: "CC0",
	}, "")
	if err != nil {
		t.Fatal(err)
	}
	return item
}

func postSlice(t *testing.T, router http.Handler, body map[string]any) (int, PackSummary, string) {
	t.Helper()
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/api/packs/slice", strings.NewReader(string(raw)))
	req.Header.Set("Content-Type", "application/json")
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, req)
	var summary PackSummary
	if recorder.Code == http.StatusCreated {
		if err := json.Unmarshal(recorder.Body.Bytes(), &summary); err != nil {
			t.Fatal(err)
		}
	}
	return recorder.Code, summary, recorder.Body.String()
}

func TestSlicePicksTheBasemapThatCoversTheRequest(t *testing.T) {
	t.Setenv("TALUS_SLICE_NO_PMTILES_CLI", "1")
	root := t.TempDir()
	importTestBasemap(t, root, "World Overview", 6, [4]float64{-180, -85, 180, 85})
	importTestBasemap(t, root, "Colorado", 14, [4]float64{-107, 38.8, -105.8, 39.6})
	importTestBasemap(t, root, "Utah", 14, [4]float64{-110, 38, -109, 39})
	router := handler(root, "", nil)

	for _, tc := range []struct {
		bbox [4]float64
		want string
	}{
		{[4]float64{-106.5, 39, -106, 39.3}, "Colorado"},
		{[4]float64{-109.8, 38.2, -109.3, 38.7}, "Utah"},
		{[4]float64{168.4, -45.2, 169, -44.9}, "World Overview"},
	} {
		// The title is the source archive's when the CLI gets no -name.
		out := filepath.Join(t.TempDir(), "pack")
		bbox, _ := json.Marshal(tc.bbox)
		if err := run([]string{"pack", "slice", "-library", root, "-bbox", strings.Trim(string(bbox), "[]"), "-out", out}); err != nil {
			t.Fatalf("slice %s: %v", tc.want, err)
		}
		manifest, err := readPackManifest(out)
		if err != nil || manifest.Map.Title != tc.want || manifest.Map.Bounds != tc.bbox {
			t.Fatalf("slice of %v used %q %v, want %q (%v)", tc.bbox, manifest.Map.Title, manifest.Map.Bounds, tc.want, err)
		}
		if code, summary, body := postSlice(t, router, map[string]any{"name": "Trip", "bbox": tc.bbox}); code != http.StatusCreated || summary.Bounds != tc.bbox {
			t.Fatalf("API slice of %v = %d %s", tc.bbox, code, body)
		}
	}
}

func TestSliceNeverPublishesAnUnreadablePack(t *testing.T) {
	t.Setenv("TALUS_SLICE_NO_PMTILES_CLI", "1")
	root := t.TempDir()
	importTestBasemap(t, root, "Colorado", 14, [4]float64{-107, 38.8, -105.8, 39.6})
	router := handler(root, "", nil)
	packs := filepath.Join(resolveStateDir(root, ""), packsSubdirName)

	// A GPX track names the pack when the request does not.
	gpx := `<gpx><trk><name>` + strings.Repeat("Ü", maxPackManifest) + `</name><trkseg><trkpt lat="39.2" lon="-106.2"/></trkseg></trk></gpx>`
	code, summary, body := postSlice(t, router, map[string]any{"name": "", "gpx": gpx})
	if code != http.StatusCreated || summary.Name != strings.Repeat("Ü", maxPackNameBytes/2) {
		t.Fatalf("slice with an oversized GPX name = %d %.200s", code, body)
	}
	if err := verifyPack(filepath.Join(packs, summary.ID)); err != nil {
		t.Fatal(err)
	}

	out := filepath.Join(t.TempDir(), "pack")
	slice := func(extra ...string) error {
		return run(append([]string{"pack", "slice", "-library", root, "-bbox", "-106.5,39,-106,39.3", "-out", out}, extra...))
	}
	var usage cliUsageError
	if err := slice("-source", "ftp://example.org/places"); !errors.As(err, &usage) {
		t.Fatalf("slice with an unusable place source = %v, want a usage error", err)
	}
	if err := slice("-name", strings.Repeat("n", maxPackManifest)); err == nil {
		t.Fatal("published a pack whose manifest is too large to read")
	}
	left, err := os.ReadDir(filepath.Dir(out))
	if err != nil || len(left) != 0 {
		t.Fatalf("rejected slices left %v, %v", left, err)
	}
}
