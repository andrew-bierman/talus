package places

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestSearchPortableIndex(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	source := filepath.Join(dir, "points.geojson")
	data := `{"type":"FeatureCollection","features":[
 {"type":"Feature","geometry":{"type":"Point","coordinates":[-106.3,39.2]},"properties":{"name":"Café Leadville","amenity":"cafe"}},
 {"type":"Feature","geometry":{"type":"Point","coordinates":[-106.4,39.2]},"properties":{"name":"Leadville Campground","tourism":"camp_site"}},
 {"type":"Feature","geometry":{"type":"Point","coordinates":[-108,39.2]},"properties":{"name":"Leadville Outside"}}
 ]}`
	if err := os.WriteFile(source, []byte(data), 0600); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "trip ? search.sqlite")
	count, err := Build(ctx, source, path, [4]float64{-106.7, 39, -106.1, 40})
	if err != nil || count != 2 {
		t.Fatalf("build = %v, %v", count, err)
	}
	if err := os.Remove(source); err != nil {
		t.Fatal(err)
	}
	results, err := Find(ctx, path, "cafe lead", nil)
	if err != nil || len(results) != 1 || results[0].Name != "Café Leadville" {
		t.Fatalf("prefix search = %v, %v", results, err)
	}
	limits := [4]float64{-106.5, 39.1, -106.35, 39.3}
	results, err = Find(ctx, path, "Leadville", &limits)
	if err != nil || len(results) != 1 || results[0].Category != "camp site" {
		t.Fatalf("bounded search = %v, %v", results, err)
	}
}
