package places

import (
	"context"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strings"
	"sync"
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

const twoLeadvillePoints = `{"type":"FeatureCollection","features":[
 {"type":"Feature","geometry":{"type":"Point","coordinates":[-106.3,39.2]},"properties":{"name":"Café Leadville","amenity":"cafe"}},
 {"type":"Feature","geometry":{"type":"Point","coordinates":[-106.4,39.2]},"properties":{"name":"Leadville Campground","tourism":"camp_site"}}
 ]}`

// A box no query can honor must be an error. Comparisons against NaN are all
// false, so an unchecked NaN box keeps every point in Build and drops every hit
// in FindLimit, and an inverted box answers with nothing at all.
func TestUnusableBoundsAreRejected(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	source := filepath.Join(dir, "points.geojson")
	if err := os.WriteFile(source, []byte(twoLeadvillePoints), 0600); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "search.sqlite")
	if _, err := Build(ctx, source, path, [4]float64{-107, 39, -106, 40}); err != nil {
		t.Fatal(err)
	}

	for name, bounds := range map[string][4]float64{
		"nan west":               {math.NaN(), 39, -106, 40},
		"nan north":              {-107, 39, -106, math.NaN()},
		"infinite east":          {-107, 39, math.Inf(1), 40},
		"negative infinity":      {math.Inf(-1), 39, -106, 40},
		"longitude inverted":     {-106, 39, -107, 40},
		"latitude inverted":      {-107, 40, -106, 39},
		"longitude out of WGS84": {-181, 39, -106, 40},
		"latitude out of WGS84":  {-107, 39, -106, 91},
	} {
		t.Run(name, func(t *testing.T) {
			results, err := Find(ctx, path, "Leadville", &bounds)
			if err == nil || len(results) != 0 {
				t.Errorf("Find = %v, %v; want an error and no results", results, err)
			}
			out := filepath.Join(t.TempDir(), "search.sqlite")
			count, err := Build(ctx, source, out, bounds)
			if err == nil || count != 0 {
				t.Errorf("Build = %d, %v; want an error", count, err)
			}
			if _, statErr := os.Stat(out); !os.IsNotExist(statErr) {
				t.Errorf("a rejected build left %s behind (%v)", out, statErr)
			}
		})
	}
}

// The rejection must not narrow what a legitimate box does: a box whose edges
// touch is still an ordered box, and the whole world is still the whole world.
func TestOrderedBoundsStillFilter(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	source := filepath.Join(dir, "points.geojson")
	if err := os.WriteFile(source, []byte(twoLeadvillePoints), 0600); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "search.sqlite")
	if _, err := Build(ctx, source, path, [4]float64{-180, -90, 180, 90}); err != nil {
		t.Fatal(err)
	}
	results, err := Find(ctx, path, "Leadville", nil)
	if err != nil || len(results) != 2 {
		t.Fatalf("world search = %v, %v", results, err)
	}
	pinpoint := [4]float64{-106.3, 39.2, -106.3, 39.2}
	results, err = Find(ctx, path, "Leadville", &pinpoint)
	if err != nil || len(results) != 1 || results[0].Name != "Café Leadville" {
		t.Fatalf("pinpoint search = %v, %v", results, err)
	}
	degenerate := filepath.Join(dir, "degenerate.sqlite")
	count, err := Build(ctx, source, degenerate, pinpoint)
	if err != nil || count != 1 {
		t.Fatalf("pinpoint build = %d, %v", count, err)
	}
}

// Every rejection that happens after the index file is opened must clean up
// after itself. A leftover path reads as "index exists" to anything that probes
// the staged directory, and it answers queries with an empty database instead
// of reporting a missing index.
func TestFailedBuildLeavesNoIndexBehind(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	for name, data := range map[string]string{
		"short coordinates": `{"type":"FeatureCollection","features":[
 {"type":"Feature","geometry":{"type":"Point","coordinates":[-106.3]},"properties":{"name":"Leadville"}}]}`,
		"null coordinate": `{"type":"FeatureCollection","features":[
 {"type":"Feature","geometry":{"type":"Point","coordinates":[-106.3,null]},"properties":{"name":"Leadville"}}]}`,
		"non-WGS84 point": `{"type":"FeatureCollection","features":[
 {"type":"Feature","geometry":{"type":"Point","coordinates":[-106.3,95]},"properties":{"name":"Leadville"}}]}`,
		"no named points": `{"type":"FeatureCollection","features":[
 {"type":"Feature","geometry":{"type":"Point","coordinates":[-106.3,39.2]},"properties":{"name":"   "}}]}`,
	} {
		t.Run(name, func(t *testing.T) {
			source := filepath.Join(t.TempDir(), "points.geojson")
			if err := os.WriteFile(source, []byte(data), 0600); err != nil {
				t.Fatal(err)
			}
			output := filepath.Join(dir, name+".sqlite")
			count, err := Build(ctx, source, output, [4]float64{-180, -90, 180, 90})
			if err == nil || count != 0 {
				t.Fatalf("Build = %d, %v; want an error", count, err)
			}
			if _, statErr := os.Stat(output); !os.IsNotExist(statErr) {
				t.Fatalf("a rejected build left %s behind (%v)", output, statErr)
			}
		})
	}
}

// The cleanup must not reach past what this call created: a rejected rebuild
// over an existing index leaves that index readable and untouched.
func TestRejectedRebuildKeepsExistingIndex(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	source := filepath.Join(dir, "points.geojson")
	if err := os.WriteFile(source, []byte(twoLeadvillePoints), 0600); err != nil {
		t.Fatal(err)
	}
	output := filepath.Join(dir, "search.sqlite")
	if _, err := Build(ctx, source, output, [4]float64{-180, -90, 180, 90}); err != nil {
		t.Fatal(err)
	}
	count, err := Build(ctx, source, output, [4]float64{math.NaN(), 39, -106, 40})
	if err == nil || count != 0 {
		t.Fatalf("rejected rebuild = %d, %v; want an error", count, err)
	}
	results, err := Find(ctx, output, "Leadville", nil)
	if err != nil || len(results) != 2 {
		t.Fatalf("search after rejected rebuild = %v, %v", results, err)
	}
}

// The documented edges of the limit and query contract: 1 and 50 are legal,
// 0 and 51 are not, and the query window ends at 12 words and 256 bytes.
func TestLimitAndQueryEdges(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	source := filepath.Join(dir, "points.geojson")
	if err := os.WriteFile(source, []byte(twoLeadvillePoints), 0600); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "search.sqlite")
	if _, err := Build(ctx, source, path, [4]float64{-180, -90, 180, 90}); err != nil {
		t.Fatal(err)
	}

	for limit, want := range map[int]int{1: 1, 50: 2} {
		results, err := FindLimit(ctx, path, "Leadville", nil, limit)
		if err != nil || len(results) != want {
			t.Errorf("FindLimit(limit=%d) = %v, %v; want %d results", limit, results, err, want)
		}
	}
	for _, limit := range []int{-1, 0, 51} {
		results, err := FindLimit(ctx, path, "Leadville", nil, limit)
		if err == nil || len(results) != 0 {
			t.Errorf("FindLimit(limit=%d) = %v, %v; want an error and no results", limit, results, err)
		}
	}

	twelve := strings.TrimSpace(strings.Repeat("Leadville ", 12))
	results, err := Find(ctx, path, twelve, nil)
	if err != nil || len(results) != 2 {
		t.Errorf("12-word query = %v, %v; want 2 results", results, err)
	}
	results, err = Find(ctx, path, twelve+" Leadville", nil)
	if err == nil || len(results) != 0 {
		t.Errorf("13-word query = %v, %v; want an error and no results", results, err)
	}

	bytes256 := strings.Repeat("a", 256)
	if _, err := Find(ctx, path, bytes256, nil); err != nil {
		t.Errorf("256-byte query = %v; want it accepted", err)
	}
	results, err = Find(ctx, path, bytes256+"a", nil)
	if err == nil || len(results) != 0 {
		t.Errorf("257-byte query = %v, %v; want an error and no results", results, err)
	}

	// A canceled context is a failed search, never a short answer.
	canceled, cancel := context.WithCancel(ctx)
	cancel()
	results, err = Find(canceled, path, "Leadville", nil)
	if err == nil || len(results) != 0 {
		t.Errorf("canceled search = %v, %v; want an error and no results", results, err)
	}
}

// Search is read-only, so concurrent readers of one index must each get the
// full answer instead of tripping over each other's handles.
func TestConcurrentSearchesShareOneIndex(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	source := filepath.Join(dir, "points.geojson")
	if err := os.WriteFile(source, []byte(twoLeadvillePoints), 0600); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "search.sqlite")
	if _, err := Build(ctx, source, path, [4]float64{-180, -90, 180, 90}); err != nil {
		t.Fatal(err)
	}
	bounds := [4]float64{-106.35, 39.1, -106.2, 39.3}
	var wg sync.WaitGroup
	errs := make(chan error, 16)
	for i := range 16 {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			var box *[4]float64
			want := 2
			if i%2 == 1 {
				box, want = &bounds, 1
			}
			results, err := FindLimit(ctx, path, "Leadville", box, 20)
			if err != nil {
				errs <- err
				return
			}
			if len(results) != want {
				errs <- fmt.Errorf("search %d = %d results, want %d", i, len(results), want)
			}
		}(i)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Error(err)
	}
}
