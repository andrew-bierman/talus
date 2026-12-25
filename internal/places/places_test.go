package places

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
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
	// A place exactly on the edge of the box is inside it.
	edge := [4]float64{-106.4, 39.2, -106.35, 39.3}
	results, err = Find(ctx, path, "Leadville", &edge)
	if err != nil || len(results) != 1 || results[0].Name != "Leadville Campground" {
		t.Fatalf("edge search = %v, %v", results, err)
	}
}

func TestNameMatchOutranksCategoryMatches(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	point := func(name, key, value string) string {
		return fmt.Sprintf(`{"type":"Feature","geometry":{"type":"Point","coordinates":[-106.3,39.2]},"properties":{"name":%q,%q:%q}}`, name, key, value)
	}
	var features []string
	for i := range 60 {
		features = append(features, point(fmt.Sprintf("Aspen Park %d", i), "amenity", "parking"))
	}
	features = append(features, point("Park", "place", "town"))
	source := filepath.Join(dir, "points.geojson")
	if err := os.WriteFile(source, []byte(`{"type":"FeatureCollection","features":[`+strings.Join(features, ",")+`]}`), 0600); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "search.sqlite")
	if _, err := Build(ctx, source, path, [4]float64{-107, 39, -106, 40}); err != nil {
		t.Fatal(err)
	}
	results, err := Find(ctx, path, "park", nil)
	if err != nil || len(results) != 20 || results[0].Name != "Park" {
		t.Fatalf("park search = %v, %v", results, err)
	}
}
