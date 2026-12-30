package server

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
)

type panicReader struct{}

func (panicReader) Read([]byte) (int, error) {
	panic("unexpected read from body after Content-Length exceeded maxBytes")
}

func TestDecodePolyline6IntoParityAndDedup(t *testing.T) {
	t.Parallel()

	leg1 := [][2]float64{{-106.451234, 39.248765}, {-106.449001, 39.251200}, {-106.442500, 39.255800}}
	leg2 := [][2]float64{{-106.442500, 39.255800}, {-106.435111, 39.260123}, {-106.428000, 39.265432}}
	leg3 := [][2]float64{{-106.420000, 39.270000}, {-106.410000, 39.275000}}

	enc1 := encodePolyline6(leg1)
	enc2 := encodePolyline6(leg2)
	enc3 := encodePolyline6(leg3)

	single, err := decodePolyline6(enc1)
	if err != nil {
		t.Fatalf("decodePolyline6(enc1): %v", err)
	}
	if !slices.Equal(single, leg1) {
		t.Fatalf("single = %v, want %v", single, leg1)
	}

	coords := make([][2]float64, 0, (len(enc1)+len(enc2)+len(enc3))/4)
	var count int
	coords, count, err = decodePolyline6Into(coords, enc1, false)
	if err != nil || count != len(leg1) {
		t.Fatalf("leg1 decode = count %d err %v", count, err)
	}
	coords, count, err = decodePolyline6Into(coords, enc2, true)
	if err != nil || count != len(leg2) {
		t.Fatalf("leg2 decode = count %d err %v", count, err)
	}
	coords, count, err = decodePolyline6Into(coords, enc3, true)
	if err != nil || count != len(leg3) {
		t.Fatalf("leg3 decode = count %d err %v", count, err)
	}

	want := append(append(append([][2]float64(nil), leg1...), leg2[1:]...), leg3...)
	if !slices.Equal(coords, want) {
		t.Fatalf("multi-leg coords = %v, want %v", coords, want)
	}

	for _, bad := range []string{"", "!", "_p~iF~ps|U~", encodePolyline6([][2]float64{{181.0, 0.0}}), encodePolyline6([][2]float64{{0.0, 91.0}})} {
		if _, err := decodePolyline6(bad); err == nil {
			t.Errorf("decodePolyline6(%q) unexpectedly succeeded", bad)
		}
	}
}

func TestReadBoundedResponseContentLengthAndChunked(t *testing.T) {
	t.Parallel()

	payload := bytes.Repeat([]byte("route-json-"), 1024)

	got, tooLarge, err := readBoundedResponse(bytes.NewReader(payload), int64(len(payload)), int64(len(payload)))
	if err != nil || tooLarge || !bytes.Equal(got, payload) {
		t.Fatalf("known exact Content-Length: len=%d tooLarge=%v err=%v", len(got), tooLarge, err)
	}

	got, tooLarge, err = readBoundedResponse(bytes.NewReader(payload), -1, int64(len(payload)))
	if err != nil || tooLarge || !bytes.Equal(got, payload) {
		t.Fatalf("chunked exact limit: len=%d tooLarge=%v err=%v", len(got), tooLarge, err)
	}

	_, tooLarge, err = readBoundedResponse(panicReader{}, 101, 100)
	if err != nil || !tooLarge {
		t.Fatalf("Content-Length > maxBytes: tooLarge=%v err=%v, want true, nil", tooLarge, err)
	}

	_, tooLarge, err = readBoundedResponse(bytes.NewReader(payload), -1, int64(len(payload)-1))
	if err != nil || !tooLarge {
		t.Fatalf("chunked > maxBytes: tooLarge=%v err=%v, want true, nil", tooLarge, err)
	}

	readErr := errors.New("boom")
	_, tooLarge, err = readBoundedResponse(io.MultiReader(bytes.NewReader([]byte("abc")), errReader{err: readErr}), -1, 100)
	if !errors.Is(err, readErr) || tooLarge {
		t.Fatalf("error propagation: tooLarge=%v err=%v, want false, %v", tooLarge, err, readErr)
	}
}

type errReader struct{ err error }

func (e errReader) Read([]byte) (int, error) { return 0, e.err }

func TestValhallaTypedRouteAndHeightRequests(t *testing.T) {
	t.Parallel()

	var capturedRoute map[string]any
	var capturedHeight map[string]any
	valhalla := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/route":
			if err := json.NewDecoder(r.Body).Decode(&capturedRoute); err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"trip": map[string]any{
					"summary": map[string]any{"length": 12.5, "time": 900},
					"legs": []map[string]any{
						routeLegJSON(12.5, [2]float64{-106.4, 39.2}, [2]float64{-106.3, 39.3}),
					},
				},
			})
		case "/height":
			if err := json.NewDecoder(r.Body).Decode(&capturedHeight); err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"range_height": [][2]float64{{0, 3000}, {12500, 3450}},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer valhalla.Close()

	srv := httptest.NewServer(handler(t.TempDir(), "", map[string]string{"ROUTING": valhalla.URL}))
	defer srv.Close()

	var body routeBody
	code := userDataJSON(t, srv.URL, http.MethodPost, "/api/route", map[string]any{
		"costing": "overland_4x4",
		"waypoints": []map[string]float64{
			{"longitude": -106.4, "latitude": 39.2},
			{"longitude": -106.3, "latitude": 39.3},
		},
	}, &body)
	if code != http.StatusOK {
		t.Fatalf("POST /api/route = %d, want 200", code)
	}
	if capturedRoute["costing"] != "auto" {
		t.Fatalf("outbound Valhalla costing = %v, want auto", capturedRoute["costing"])
	}
	costingOpts, ok := capturedRoute["costing_options"].(map[string]any)
	if !ok {
		t.Fatalf("missing costing_options in %v", capturedRoute)
	}
	autoOpts, ok := costingOpts["auto"].(map[string]any)
	if !ok || autoOpts["use_tracks"] != 0.9 || autoOpts["use_highways"] != 0.15 || autoOpts["include_unpaved"] != true || autoOpts["exclude_unpaved"] != false {
		t.Fatalf("unexpected overland costing_options.auto: %v", autoOpts)
	}
	if capturedHeight["range"] != true {
		t.Fatalf("outbound /height range = %v, want true", capturedHeight["range"])
	}
	if body.AscentMeters != 450 {
		t.Fatalf("ascentMeters = %v, want 450", body.AscentMeters)
	}
}

func TestMergeInlineElevationEdgeCases(t *testing.T) {
	t.Parallel()

	f := func(v float64) *float64 { return &v }
	nan := math.NaN()
	legs := []routeLeg{{DistanceKm: 10}, {DistanceKm: 20}}

	merged := mergeInlineElevation(legs, []routeLegInput{
		{Elevation: []*float64{f(1000.04), f(1200.06)}},
		{Elevation: []*float64{f(1200.06), &nan, f(1500.04)}},
	})
	want := []elevationPoint{
		{DistanceKm: 0, ElevationM: 1000},
		{DistanceKm: 10, ElevationM: 1200.1},
		{DistanceKm: 30, ElevationM: 1500},
	}
	if !slices.Equal(merged, want) {
		t.Fatalf("merged = %+v, want %+v", merged, want)
	}

	if got := mergeInlineElevation(legs, []routeLegInput{
		{Elevation: []*float64{f(1000), f(1200)}},
		{Elevation: []*float64{f(1200), &nan}},
	}); got != nil {
		t.Fatalf("leg with <2 valid elevations = %+v, want nil", got)
	}
}
