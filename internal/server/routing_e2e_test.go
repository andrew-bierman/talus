package server

import (
	"encoding/json"
	"encoding/xml"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

// stubValhalla answers /route with the given legs. Its /height measures range
// along the shape it is sent, like Valhalla, and takes heights from elevation.
func stubValhalla(t *testing.T, legs []map[string]any, elevation func(lon, lat float64) float64) string {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/route" {
			_ = json.NewEncoder(w).Encode(map[string]any{"trip": map[string]any{"legs": legs}})
			return
		}
		var req struct {
			Shape []struct{ Lat, Lon float64 }
		}
		if elevation == nil || r.URL.Path != "/height" || json.NewDecoder(r.Body).Decode(&req) != nil {
			http.NotFound(w, r)
			return
		}
		meters := 0.0
		var heights [][2]float64
		for i, p := range req.Shape {
			if i > 0 {
				prev := req.Shape[i-1]
				meters += 111_195 * math.Hypot(p.Lat-prev.Lat, (p.Lon-prev.Lon)*math.Cos(p.Lat*math.Pi/180))
			}
			heights = append(heights, [2]float64{math.Round(meters), elevation(p.Lon, p.Lat)})
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"range_height": heights})
	}))
	t.Cleanup(server.Close)
	return server.URL
}

func routeLegJSON(km float64, coords ...[2]float64) map[string]any {
	return map[string]any{"summary": map[string]any{"length": km, "time": 60}, "shape": encodePolyline6(coords)}
}

func postRoute(t *testing.T, base string, stops int) routeBody {
	t.Helper()
	waypoints := make([]map[string]float64, stops)
	for i := range waypoints {
		waypoints[i] = map[string]float64{"longitude": -106.3, "latitude": 39.2}
	}
	var body routeBody
	if code := userDataJSON(t, base, http.MethodPost, "/api/route", map[string]any{"waypoints": waypoints}, &body); code != http.StatusOK {
		t.Fatalf("route = %d", code)
	}
	return body
}

func TestRouteBetweenInstalledRegionsWarnsAboutTheGap(t *testing.T) {
	library := t.TempDir()
	bin := buildTestBinary(t, "")
	for name, bounds := range map[string][4]float64{"west": {-110, 38, -109, 39}, "east": {-107, 38, -106, 39}} {
		archive := buildSyntheticPMTiles(t, name+".pmtiles", 1, 0, 14, bounds, map[string]any{"name": name})
		if code, _, stderr := runCLI(t, bin, "import", "-library", library, "-title", name, "-source", "https://example.org", "-attribution", "A", "-license", "CC0", archive); code != 0 {
			t.Fatalf("import = %d %s", code, stderr)
		}
	}
	for name, tc := range map[string]struct {
		coords [][2]float64
		within bool
	}{
		"across the gap":   {[][2]float64{{-109.5, 38.5}, {-108, 38.5}, {-106.5, 38.5}}, false},
		"in one region":    {[][2]float64{{-109.5, 38.5}, {-109.1, 38.5}}, true},
		"in the other one": {[][2]float64{{-106.9, 38.5}, {-106.1, 38.5}}, true},
	} {
		t.Run(name, func(t *testing.T) {
			valhalla := stubValhalla(t, []map[string]any{routeLegJSON(1, tc.coords...)}, nil)
			t.Setenv("TALUS_ROUTING_URL", valhalla)
			_, address := startServe(t, bin, "-library", library, "-state", t.TempDir())
			body := postRoute(t, "http://"+address, 2)
			if body.WithinMapBounds != tc.within || (body.CoverageWarning == "") != tc.within {
				t.Fatalf("within = %v, warning %q", body.WithinMapBounds, body.CoverageWarning)
			}
		})
	}
}

func TestHeightProfileFollowsTheRouteThroughSwitchbacks(t *testing.T) {
	// A flat leg of tight bends, then a straight climb.
	var bends, climb [][2]float64
	for i := range 401 {
		bends = append(bends, [2]float64{-106.6 + float64(i)*1e-5, 39 + float64(i%2)*0.003})
	}
	top := bends[len(bends)-1]
	for i := range 201 {
		climb = append(climb, [2]float64{top[0] + float64(i)*0.001, top[1]})
	}
	valhalla := stubValhalla(t, []map[string]any{routeLegJSON(133, bends...), routeLegJSON(17, climb...)}, func(lon, _ float64) float64 {
		return 1000 + max(0, lon-top[0])*5000
	})
	server := httptest.NewServer(handler(t.TempDir(), "", map[string]string{"ROUTING": valhalla}))
	defer server.Close()
	body := postRoute(t, server.URL, 3)
	if last := body.ElevationProfile[len(body.ElevationProfile)-1]; last.DistanceKm != 150 {
		t.Fatalf("profile ends at %v km of 150", last.DistanceKm)
	}
	if flat, up := body.Legs[0].AscentMeters, body.Legs[1].AscentMeters; flat > 30 || up < 970 || math.Abs(flat+up-1000) > 0.2 {
		t.Fatalf("ascent = %v on the flat leg and %v on the climb, want about 0 and 1000", flat, up)
	}
}

func TestInlineElevationKeepsThePointAfterAMissingLegStart(t *testing.T) {
	out, back := routeLegJSON(10, [2]float64{1, 1}, [2]float64{1.1, 1}), routeLegJSON(10, [2]float64{1.1, 1}, [2]float64{1, 1})
	out["elevation"], back["elevation"] = []any{100, 200}, []any{nil, 900, 100}
	server := httptest.NewServer(handler(t.TempDir(), "", map[string]string{"ROUTING": stubValhalla(t, []map[string]any{out, back}, nil)}))
	defer server.Close()
	if body := postRoute(t, server.URL, 3); body.AscentMeters != 800 || body.DescentMeters != 800 {
		t.Fatalf("ascent and descent = %v, %v, want 800 each: %+v", body.AscentMeters, body.DescentMeters, body.ElevationProfile)
	}
}

func TestVintageComesFromPMTilesTimestamps(t *testing.T) {
	for _, key := range []string{"planetiler:osm:osmosisreplicationtime", "planetiler:buildtime"} {
		archive := buildSyntheticPMTiles(t, "map.pmtiles", 1, 0, 14, [4]float64{0, 0, 1, 1}, map[string]any{key: "2026-11-29T04:00:00Z"})
		item, err := importArchive(t.TempDir(), archive, entry{Title: "Map", Source: "https://example.org", Attribution: "A", License: "CC0"}, "")
		if err != nil || item.Vintage != "2026-11-29" {
			t.Fatalf("%s: vintage = %q, %v", key, item.Vintage, err)
		}
	}
}

func TestOverlayFeaturesWithoutAGeometryAreAccepted(t *testing.T) {
	const located = `{"type":"Feature","properties":{},"geometry":{"type":"LineString","coordinates":[[-106.5,39.2],[-106.2,39.4]]}}`
	const unlocated = `{"type":"Feature","properties":{"name":"No location"},"geometry":null}`
	root := t.TempDir()
	load := func(features string) (entry, error) {
		path := filepath.Join(t.TempDir(), "overlay.geojson")
		if err := os.WriteFile(path, []byte(`{"type":"FeatureCollection","features":[`+features+`]}`), 0644); err != nil {
			t.Fatal(err)
		}
		return importArchive(root, path, entry{Title: "Roads", Source: "https://example.org", Attribution: "A", License: "CC0"}, "")
	}
	item, err := load(unlocated + "," + located)
	if err != nil || item.Bounds != ([4]float64{-106.5, 39.2, -106.2, 39.4}) {
		t.Fatalf("overlay = %+v, %v", item, err)
	}
	if err := verify(root); err != nil {
		t.Fatal(err)
	}
	if _, err := load(unlocated); err == nil {
		t.Fatal("accepted an overlay with nothing to draw")
	}
}

func TestGPXExportReadsTimesWithoutAnOffsetAsUTC(t *testing.T) {
	base := newUserDataServer(t, t.TempDir())
	const gpx = `<gpx version="1.1"><trk><name>Ridge</name><trkseg>` +
		`<trkpt lat="1" lon="2"><time>2026-01-01T12:00:00</time></trkpt>` +
		`<trkpt lat="1" lon="3"><time>2026-01-01T12:00:00.5</time></trkpt>` +
		`<trkpt lat="1" lon="4"><time>2026-01-01T12:00:00+05:30</time></trkpt>` +
		`<trkpt lat="1" lon="5"><time>yesterday</time></trkpt></trkseg></trk></gpx>`
	if code := userDataJSON(t, base, http.MethodPost, "/api/user/tracks", map[string]string{"gpx": gpx}, nil); code != http.StatusCreated {
		t.Fatalf("save = %d", code)
	}
	resp, err := http.Get(base + "/api/user/export.gpx")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	exported, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	var doc gpxOutDoc
	if err := xml.Unmarshal(exported, &doc); err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, p := range doc.Tracks[0].Segments[0].Points {
		got = append(got, p.Time)
	}
	if want := []string{"2026-01-01T12:00:00Z", "2026-01-01T12:00:00.5Z", "2026-01-01T06:30:00Z", ""}; !slices.Equal(got, want) {
		t.Fatalf("times = %q, want %q", got, want)
	}
}
