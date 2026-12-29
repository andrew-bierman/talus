package server

import (
	"math"
	"net/http"
	"net/http/httptest"
	"testing"
)

// postRouteWithWaypoints asks the server for a route between the given stops.
func postRouteWithWaypoints(t *testing.T, base string, waypoints [][2]float64) routeBody {
	t.Helper()
	stops := make([]map[string]float64, len(waypoints))
	for i, wp := range waypoints {
		stops[i] = map[string]float64{"longitude": wp[0], "latitude": wp[1]}
	}
	var body routeBody
	if code := userDataJSON(t, base, http.MethodPost, "/api/route", map[string]any{"waypoints": stops}, &body); code != http.StatusOK {
		t.Fatalf("route = %d", code)
	}
	return body
}

func TestRouteBoundsStayTightAcrossTheAntimeridian(t *testing.T) {
	// A shape that crosses the antimeridian eastward, as the routing engine
	// returns it: canonical longitudes with a jump at the crossing.
	shape := [][2]float64{{179.5, -16.8}, {179.9, -16.9}, {-179.9, -16.9}, {-179.5, -16.8}}
	valhalla := stubValhalla(t, []map[string]any{routeLegJSON(30, shape...)}, nil)
	server := httptest.NewServer(handler(t.TempDir(), "", map[string]string{"ROUTING": valhalla}))
	defer server.Close()

	body := postRouteWithWaypoints(t, server.URL, [][2]float64{{179.5, -16.8}, {-179.5, -16.8}})

	// The box follows the route the short way round instead of spanning the world.
	if body.Bounds[0] != 179.5 || body.Bounds[2] != 180.5 {
		t.Fatalf("bounds = %v, want a tight box from 179.5 to 180.5", body.Bounds)
	}
	if body.Bounds[1] != -16.9 || body.Bounds[3] != -16.8 {
		t.Fatalf("bounds = %v, want latitudes from -16.9 to -16.8", body.Bounds)
	}
	// The geometry stays canonical, so every client can read it as WGS84.
	for _, pt := range body.Geometry.Coordinates {
		if pt[0] < -180 || pt[0] > 180 || pt[1] < -90 || pt[1] > 90 {
			t.Fatalf("geometry point %v is not a canonical WGS84 coordinate", pt)
		}
	}
}

func TestRouteBoundsCrossingTheAntimeridianWestward(t *testing.T) {
	shape := [][2]float64{{-179.5, -16.8}, {-179.9, -16.9}, {179.9, -16.9}, {179.5, -16.8}}
	valhalla := stubValhalla(t, []map[string]any{routeLegJSON(30, shape...)}, nil)
	server := httptest.NewServer(handler(t.TempDir(), "", map[string]string{"ROUTING": valhalla}))
	defer server.Close()

	body := postRouteWithWaypoints(t, server.URL, [][2]float64{{-179.5, -16.8}, {179.5, -16.8}})

	if body.Bounds[0] != -180.5 || body.Bounds[2] != -179.5 {
		t.Fatalf("bounds = %v, want a tight box from -180.5 to -179.5", body.Bounds)
	}
	if body.Bounds[2]-body.Bounds[0] >= 2 {
		t.Fatalf("bounds = %v, want a box narrower than two degrees", body.Bounds)
	}
}

func TestRouteBoundsWithoutACrossingAreUnchanged(t *testing.T) {
	shape := [][2]float64{{-106.5, 39.1}, {-106.3, 39.3}}
	valhalla := stubValhalla(t, []map[string]any{routeLegJSON(10, shape...)}, nil)
	server := httptest.NewServer(handler(t.TempDir(), "", map[string]string{"ROUTING": valhalla}))
	defer server.Close()

	body := postRouteWithWaypoints(t, server.URL, [][2]float64{{-106.5, 39.1}, {-106.3, 39.3}})

	want := [4]float64{-106.5, 39.1, -106.3, 39.3}
	if body.Bounds != want {
		t.Fatalf("bounds = %v, want %v", body.Bounds, want)
	}
}

func TestUnwrapLongitudesMatchesTheWebClient(t *testing.T) {
	// The web client draws routes with unwrapPath in apps/web/src/lib/geo.ts.
	// These are the longitudes it produces for the same inputs.
	for _, tc := range []struct {
		name string
		in   []float64
		want []float64
	}{
		{"eastward crossing", []float64{179.5, 179.9, -179.9, -179.5}, []float64{179.5, 179.9, 180.1, 180.5}},
		{"westward crossing", []float64{-179.5, -179.9, 179.9, 179.5}, []float64{-179.5, -179.9, -180.1, -180.5}},
		{"no crossing", []float64{-106.5, -106.3}, []float64{-106.5, -106.3}},
		{"exactly half a world apart", []float64{0, -180}, []float64{0, -180}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := unwrapLongitudes(tc.in)
			if len(got) != len(tc.want) {
				t.Fatalf("got %v, want %v", got, tc.want)
			}
			for i := range got {
				if got[i] != tc.want[i] {
					t.Fatalf("got %v, want %v", got, tc.want)
				}
			}
		})
	}
}

func TestJSRoundMatchesJavaScriptMathRound(t *testing.T) {
	// Math.round breaks ties towards positive infinity, so -0.5 rounds to zero
	// and not away from it. The web client unwraps with Math.round, so the
	// server has to break the same ties or the two frames disagree.
	for _, tc := range []struct {
		name string
		in   float64
		want float64
	}{
		{"0.5", 0.5, 1},
		{"-0.5", -0.5, 0},
		{"1.5", 1.5, 2},
		{"-1.5", -1.5, -1},
		{"2.5", 2.5, 3},
		{"-2.5", -2.5, -2},
		{"0.4", 0.4, 0},
		{"-0.4", -0.4, 0},
		{"just below 0.5", 0.49999999999999994, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := jsRound(tc.in); got != tc.want {
				t.Fatalf("jsRound(%v) = %v, want %v", tc.in, got, tc.want)
			}
		})
	}
}

func TestCoordinatesBoundsOfAnEmptyRouteKeepTheSentinel(t *testing.T) {
	if got := coordinatesBounds(nil); got != [4]float64{180, 90, -180, -90} {
		t.Fatalf("bounds = %v, want the empty sentinel", got)
	}
}

func TestRouteBoundsMatchTheFrameTheWebClientDraws(t *testing.T) {
	// The client draws the geometry with unwrapPath and frames the route with
	// the bounds the server sends, so both have to agree on the world copy.
	shape := [][2]float64{{179.5, -16.8}, {179.9, -16.9}, {-179.9, -16.9}, {-179.5, -16.8}}
	valhalla := stubValhalla(t, []map[string]any{routeLegJSON(30, shape...)}, nil)
	server := httptest.NewServer(handler(t.TempDir(), "", map[string]string{"ROUTING": valhalla}))
	defer server.Close()

	body := postRouteWithWaypoints(t, server.URL, [][2]float64{{179.5, -16.8}, {-179.5, -16.8}})

	lons := make([]float64, len(body.Geometry.Coordinates))
	for i, pt := range body.Geometry.Coordinates {
		lons[i] = pt[0]
	}
	drawn := unwrapLongitudes(lons)
	for _, lon := range drawn {
		if lon < body.Bounds[0] || lon > body.Bounds[2] {
			t.Fatalf("drawn longitude %v falls outside the bounds %v", lon, body.Bounds)
		}
	}
	if math.Abs(drawn[len(drawn)-1]-body.Bounds[2]) > 1e-9 {
		t.Fatalf("drawn route ends at %v but the bounds end at %v", drawn[len(drawn)-1], body.Bounds[2])
	}
}
