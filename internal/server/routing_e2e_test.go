package server

import (
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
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
