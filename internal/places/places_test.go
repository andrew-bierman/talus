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

func TestSearchCacheReusesHandleAndInvalidatesOnReplace(t *testing.T) {
	ctx := context.Background()
	defaultSearchDBCache.reset()
	t.Cleanup(defaultSearchDBCache.reset)

	dir := t.TempDir()
	path := filepath.Join(dir, "search.sqlite")

	srcA := filepath.Join(dir, "a.geojson")
	if err := os.WriteFile(srcA, []byte(`{"type":"FeatureCollection","features":[
		{"type":"Feature","geometry":{"type":"Point","coordinates":[-106.3,39.2]},"properties":{"name":"Alpha Pass","natural":"saddle"}}
	]}`), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := Build(ctx, srcA, path, [4]float64{-107, 39, -106, 40}); err != nil {
		t.Fatal(err)
	}

	first, err := defaultSearchDBCache.acquire(path)
	if err != nil {
		t.Fatalf("first acquire: %v", err)
	}
	defaultSearchDBCache.release(first)

	second, err := defaultSearchDBCache.acquire(path)
	if err != nil {
		t.Fatalf("second acquire: %v", err)
	}
	defaultSearchDBCache.release(second)
	if first != second {
		t.Fatal("expected repeat acquire on unchanged file to reuse cached SQLite handle")
	}

	hits, err := Find(ctx, path, "Alpha", nil)
	if err != nil || len(hits) != 1 || hits[0].Name != "Alpha Pass" {
		t.Fatalf("Find(Alpha) = %+v, %v", hits, err)
	}

	// Atomically replace path with a new index containing different places.
	srcB := filepath.Join(dir, "b.geojson")
	if err := os.WriteFile(srcB, []byte(`{"type":"FeatureCollection","features":[
		{"type":"Feature","geometry":{"type":"Point","coordinates":[-106.35,39.25]},"properties":{"name":"Bravo Summit","natural":"peak"}}
	]}`), 0600); err != nil {
		t.Fatal(err)
	}
	staged := filepath.Join(dir, "search-b.sqlite")
	if _, err := Build(ctx, srcB, staged, [4]float64{-107, 39, -106, 40}); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(staged, path); err != nil {
		t.Fatal(err)
	}

	alphaAfter, err := Find(ctx, path, "Alpha", nil)
	if err != nil || len(alphaAfter) != 0 {
		t.Fatalf("expected replaced index to stop returning Alpha, got %+v, %v", alphaAfter, err)
	}
	bravoAfter, err := Find(ctx, path, "Bravo", nil)
	if err != nil || len(bravoAfter) != 1 || bravoAfter[0].Name != "Bravo Summit" {
		t.Fatalf("expected replaced index to return Bravo Summit, got %+v, %v", bravoAfter, err)
	}

	// Deleting the file must evict the cached handle and return an error.
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if _, err := Find(ctx, path, "Bravo", nil); err == nil {
		t.Fatal("expected error after deleting index file")
	}
	if got := defaultSearchDBCache.cachedCount(); got != 0 {
		t.Fatalf("cachedCount after delete = %d, want 0", got)
	}
}

func TestSearchCacheLRUEviction(t *testing.T) {
	ctx := context.Background()
	defaultSearchDBCache.reset()
	t.Cleanup(defaultSearchDBCache.reset)

	dir := t.TempDir()
	src := filepath.Join(dir, "points.geojson")
	if err := os.WriteFile(src, []byte(twoLeadvillePoints), 0600); err != nil {
		t.Fatal(err)
	}
	templatePath := filepath.Join(dir, "template.sqlite")
	if _, err := Build(ctx, src, templatePath, [4]float64{-107, 39, -106, 40}); err != nil {
		t.Fatal(err)
	}
	templateBytes, err := os.ReadFile(templatePath)
	if err != nil {
		t.Fatal(err)
	}
	paths := make([]string, maxCachedSearchDBs+3)
	for i := range paths {
		paths[i] = filepath.Join(dir, fmt.Sprintf("search-%d.sqlite", i))
		if err := os.WriteFile(paths[i], templateBytes, 0600); err != nil {
			t.Fatal(err)
		}
	}
	for _, p := range paths {
		hits, err := Find(ctx, p, "Leadville", nil)
		if err != nil || len(hits) != 2 {
			t.Fatalf("Find(%s) = %+v, %v", p, hits, err)
		}
		if got := defaultSearchDBCache.cachedCount(); got > maxCachedSearchDBs {
			t.Fatalf("cachedCount = %d, exceeds limit %d", got, maxCachedSearchDBs)
		}
	}
	// Evicted oldest index must still open and query cleanly.
	hits, err := Find(ctx, paths[0], "Leadville", nil)
	if err != nil || len(hits) != 2 {
		t.Fatalf("re-query evicted index = %+v, %v", hits, err)
	}
}

func TestSearchCacheConcurrentReplaceAndQuery(t *testing.T) {
	ctx := context.Background()
	defaultSearchDBCache.reset()
	t.Cleanup(defaultSearchDBCache.reset)

	dir := t.TempDir()
	srcA := filepath.Join(dir, "a.geojson")
	srcB := filepath.Join(dir, "b.geojson")
	if err := os.WriteFile(srcA, []byte(`{"type":"FeatureCollection","features":[
		{"type":"Feature","geometry":{"type":"Point","coordinates":[-106.3,39.2]},"properties":{"name":"Leadville North","place":"town"}}
	]}`), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(srcB, []byte(`{"type":"FeatureCollection","features":[
		{"type":"Feature","geometry":{"type":"Point","coordinates":[-106.4,39.25]},"properties":{"name":"Leadville South","place":"town"}}
	]}`), 0600); err != nil {
		t.Fatal(err)
	}

	idxA := filepath.Join(dir, "idx-a.sqlite")
	idxB := filepath.Join(dir, "idx-b.sqlite")
	if _, err := Build(ctx, srcA, idxA, [4]float64{-107, 39, -106, 40}); err != nil {
		t.Fatal(err)
	}
	if _, err := Build(ctx, srcB, idxB, [4]float64{-107, 39, -106, 40}); err != nil {
		t.Fatal(err)
	}

	active := filepath.Join(dir, "active.sqlite")
	rawA, err := os.ReadFile(idxA)
	if err != nil {
		t.Fatal(err)
	}
	rawB, err := os.ReadFile(idxB)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(active, rawA, 0600); err != nil {
		t.Fatal(err)
	}

	var wg sync.WaitGroup
	errs := make(chan error, 64)
	done := make(chan struct{})

	// Writer repeatedly atomically swaps active.sqlite between A and B.
	wg.Add(1)
	go func() {
		defer wg.Done()
		defer close(done)
		for i := range 8 {
			tmp := filepath.Join(dir, fmt.Sprintf("swap-%d.sqlite", i))
			payload := rawB
			if i%2 == 1 {
				payload = rawA
			}
			if err := os.WriteFile(tmp, payload, 0600); err != nil {
				errs <- err
				return
			}
			if err := os.Rename(tmp, active); err != nil {
				errs <- err
				return
			}
		}
	}()

	for range 4 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				select {
				case <-done:
					return
				default:
				}
				hits, err := Find(ctx, active, "Leadville", nil)
				if err != nil {
					errs <- err
					return
				}
				if len(hits) != 1 || (hits[0].Name != "Leadville North" && hits[0].Name != "Leadville South") {
					errs <- fmt.Errorf("unexpected hits during swap: %+v", hits)
					return
				}
			}
		}()
	}

	wg.Wait()
	close(errs)
	for err := range errs {
		t.Error(err)
	}
}

func TestBuildHandlesNonStringProperties3DCoordsAndPortableHeader(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	source := filepath.Join(dir, "points.geojson")
	data := `{"type":"FeatureCollection","features":[
		{"type":"Feature","geometry":{"type":"Point","coordinates":[-106.3,39.2,3094]},"properties":{"name":"Café \"High\" Pass","amenity":true,"tourism":"camp_site","extra_num":42,"extra_arr":[1,2]}},
		{"type":"Feature","geometry":{"type":"Point","coordinates":[-106.35,39.22]},"properties":{"name":12345,"amenity":"cafe"}},
		{"type":"Feature","geometry":{"type":"Point","coordinates":[-106.36,39.23]},"properties":{"name":"Twin Lakes","shop":null,"natural":"water"}}
	]}`
	if err := os.WriteFile(source, []byte(data), 0600); err != nil {
		t.Fatal(err)
	}
	out := filepath.Join(dir, "search.sqlite")
	count, err := Build(ctx, source, out, [4]float64{-107, 39, -106, 40})
	if err != nil || count != 2 {
		t.Fatalf("Build = %d, %v; want 2", count, err)
	}

	// Verify SQLite header uses rollback-journal format (bytes 18..19 == 1, 1), never WAL (2, 2).
	header, err := os.ReadFile(out)
	if err != nil || len(header) < 20 {
		t.Fatalf("read header: %v", err)
	}
	if header[18] != 1 || header[19] != 1 {
		t.Fatalf("SQLite format version = (%d, %d), want (1, 1)", header[18], header[19])
	}

	hits, err := Find(ctx, out, "High Pass", nil)
	if err != nil || len(hits) != 1 || hits[0].Name != `Café "High" Pass` || hits[0].Category != "camp site" {
		t.Fatalf("Find(High Pass) = %+v, %v", hits, err)
	}
	waterHits, err := Find(ctx, out, "Twin Lakes", nil)
	if err != nil || len(waterHits) != 1 || waterHits[0].Category != "water" {
		t.Fatalf("Find(Twin Lakes) = %+v, %v", waterHits, err)
	}
}

func BenchmarkFindLimit(b *testing.B) {
	ctx := context.Background()
	dir := b.TempDir()
	var features []string
	for i := range 2000 {
		lon := -106.6 + float64(i%100)*0.005
		lat := 39.0 + float64(i/100)*0.02
		features = append(features, fmt.Sprintf(
			`{"type":"Feature","geometry":{"type":"Point","coordinates":[%.5f,%.5f]},"properties":{"name":"Leadville Trailhead %d","tourism":"camp_site","ele":"3100","surface":"gravel"}}`,
			lon, lat, i,
		))
	}
	src := filepath.Join(dir, "points.geojson")
	if err := os.WriteFile(src, []byte(`{"type":"FeatureCollection","features":[`+strings.Join(features, ",")+`]}`), 0600); err != nil {
		b.Fatal(err)
	}
	dbPath := filepath.Join(dir, "search.sqlite")
	if _, err := Build(ctx, src, dbPath, [4]float64{-107, 38.9, -106, 40}); err != nil {
		b.Fatal(err)
	}
	bounds := [4]float64{-106.5, 39.1, -106.2, 39.3}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, err := FindLimit(ctx, dbPath, "Leadville Trail", &bounds, 20); err != nil {
			b.Fatal(err)
		}
	}
}

func BenchmarkBuild(b *testing.B) {
	ctx := context.Background()
	dir := b.TempDir()
	var features []string
	for i := range 2000 {
		lon := -106.6 + float64(i%100)*0.005
		lat := 39.0 + float64(i/100)*0.02
		features = append(features, fmt.Sprintf(
			`{"type":"Feature","geometry":{"type":"Point","coordinates":[%.5f,%.5f]},"properties":{"name":"Leadville Trailhead %d","tourism":"camp_site","ele":"3100","surface":"gravel","operator":"USFS","fee":"no"}}`,
			lon, lat, i,
		))
	}
	src := filepath.Join(dir, "points.geojson")
	if err := os.WriteFile(src, []byte(`{"type":"FeatureCollection","features":[`+strings.Join(features, ",")+`]}`), 0600); err != nil {
		b.Fatal(err)
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		out := filepath.Join(dir, fmt.Sprintf("bench-%d.sqlite", i))
		if _, err := Build(ctx, src, out, [4]float64{-107, 38.9, -106, 40}); err != nil {
			b.Fatal(err)
		}
		_ = os.Remove(out)
	}
}

func TestFindMatchesDiacriticsInsensitiveNFCAndNFD(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	src := filepath.Join(dir, "diacritics.geojson")
	// Mix NFC precomposed and NFD combining-mark spellings across Latin accents.
	geojson := `{"type":"FeatureCollection","features":[
		{"type":"Feature","geometry":{"type":"Point","coordinates":[-105.2425,38.4410]},"properties":{"name":"Cañon City","place":"town"}},
		{"type":"Feature","geometry":{"type":"Point","coordinates":[-105.3100,38.4900]},"properties":{"name":"Can\u0303on Creek","natural":"spring"}},
		{"type":"Feature","geometry":{"type":"Point","coordinates":[-106.3100,39.2400]},"properties":{"name":"Peña Blanca Pass","natural":"saddle"}},
		{"type":"Feature","geometry":{"type":"Point","coordinates":[-106.3200,39.2500]},"properties":{"name":"San José Camp","tourism":"camp_site"}},
		{"type":"Feature","geometry":{"type":"Point","coordinates":[-106.3300,39.2600]},"properties":{"name":"Café Montréal","amenity":"cafe"}}
	]}`
	if err := os.WriteFile(src, []byte(geojson), 0600); err != nil {
		t.Fatal(err)
	}
	dbPath := filepath.Join(dir, "search.sqlite")
	count, err := Build(ctx, src, dbPath, [4]float64{-107.0, 38.0, -105.0, 40.0})
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	if count != 5 {
		t.Fatalf("Build count = %d, want 5", count)
	}

	cases := []struct {
		query     string
		wantNames []string
	}{
		{"canon", []string{"Cañon City", "Can\u0303on Creek"}},
		{"cañon", []string{"Cañon City", "Can\u0303on Creek"}},
		{"can\u0303on", []string{"Cañon City", "Can\u0303on Creek"}},
		{"ca", []string{"Café Montréal", "Can\u0303on Creek", "Cañon City", "San José Camp"}},
		{"pena blanca", []string{"Peña Blanca Pass"}},
		{"peña", []string{"Peña Blanca Pass"}},
		{"san jose", []string{"San José Camp"}},
		{"montreal", []string{"Café Montréal"}},
		{"cafe", []string{"Café Montréal"}},
	}
	for _, tc := range cases {
		hits, err := Find(ctx, dbPath, tc.query, nil)
		if err != nil {
			t.Fatalf("Find(%q): %v", tc.query, err)
		}
		got := make(map[string]bool, len(hits))
		for _, h := range hits {
			got[h.Name] = true
		}
		for _, want := range tc.wantNames {
			if !got[want] {
				t.Errorf("Find(%q) = %+v, missing %q", tc.query, hits, want)
			}
		}
	}
}
