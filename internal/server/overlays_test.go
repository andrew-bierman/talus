package server

import (
	"bytes"
	"strings"
	"testing"
)

func TestOverlayBoundsValidGeometries(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name string
		body string
		want [4]float64
	}{
		{
			name: "point and null geometry",
			body: `{
				"type": "FeatureCollection",
				"features": [
					{"type": "Feature", "geometry": null},
					{"type": "Feature", "geometry": {"type": "Point", "coordinates": [-106.2925, 39.2508]}}
				]
			}`,
			want: [4]float64{-106.2925, 39.2508, -106.2925, 39.2508},
		},
		{
			name: "multipoint and linestring",
			body: `{
				"type": "FeatureCollection",
				"features": [
					{"type": "Feature", "geometry": {"type": "MultiPoint", "coordinates": [[-106.5, 39.1], [-106.1, 39.4]]}},
					{"type": "Feature", "geometry": {"type": "LineString", "coordinates": [[-106.8, 39.0], [-106.0, 39.5]]}}
				]
			}`,
			want: [4]float64{-106.8, 39.0, -106.0, 39.5},
		},
		{
			name: "multilinestring polygon and multipolygon",
			body: `{
				"type": "FeatureCollection",
				"features": [
					{"type": "Feature", "geometry": {"type": "MultiLineString", "coordinates": [[[-107.0, 38.5], [-106.5, 38.8]]]}},
					{"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [[[-106.4, 39.2], [-106.2, 39.2], [-106.2, 39.3], [-106.4, 39.2]]]}},
					{"type": "Feature", "geometry": {"type": "MultiPolygon", "coordinates": [[[[-105.9, 39.6], [-105.8, 39.6], [-105.8, 39.7], [-105.9, 39.6]]]]}}
				]
			}`,
			want: [4]float64{-107.0, 38.5, -105.8, 39.7},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			raw := []byte(tc.body)
			got, err := overlayBounds(bytes.NewReader(raw), int64(len(raw)))
			if err != nil {
				t.Fatalf("overlayBounds unexpected error: %v", err)
			}
			if got != tc.want {
				t.Fatalf("overlayBounds = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestOverlayBoundsRejectsInvalidInputs(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name    string
		body    string
		size    int64
		wantErr string
	}{
		{
			name:    "oversize",
			body:    `{}`,
			size:    overlayLimit + 1,
			wantErr: "limited to 32 MiB",
		},
		{
			name:    "malformed json",
			body:    `{"type":`,
			wantErr: "EOF",
		},
		{
			name:    "trailing json token",
			body:    `{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[0,0]}}]} {"extra":1}`,
			wantErr: "nonempty GeoJSON FeatureCollection",
		},
		{
			name:    "not feature collection",
			body:    `{"type":"Feature","features":[]}`,
			wantErr: "nonempty GeoJSON FeatureCollection",
		},
		{
			name:    "empty features",
			body:    `{"type":"FeatureCollection","features":[]}`,
			wantErr: "nonempty GeoJSON FeatureCollection",
		},
		{
			name:    "only null geometries",
			body:    `{"type":"FeatureCollection","features":[{"type":"Feature","geometry":null}]}`,
			wantErr: "no feature with a geometry",
		},
		{
			name:    "bad feature type",
			body:    `{"type":"FeatureCollection","features":[{"type":"NotFeature","geometry":{"type":"Point","coordinates":[0,0]}}]}`,
			wantErr: "unsupported GeoJSON feature",
		},
		{
			name:    "unsupported geometry type",
			body:    `{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"GeometryCollection","coordinates":[]}}]}`,
			wantErr: "unsupported GeoJSON feature geometry",
		},
		{
			name:    "empty coordinates",
			body:    `{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"LineString","coordinates":[]}}]}`,
			wantErr: "empty or invalid GeoJSON coordinate array",
		},
		{
			name:    "longitude out of range",
			body:    `{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[180.5, 39.0]}}]}`,
			wantErr: "invalid WGS84 GeoJSON position",
		},
		{
			name:    "latitude out of range",
			body:    `{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[-106.0, -90.5]}}]}`,
			wantErr: "invalid WGS84 GeoJSON position",
		},
		{
			name:    "null coordinate element",
			body:    `{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[null, 39.0]}}]}`,
			wantErr: "invalid WGS84 GeoJSON position",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			raw := []byte(tc.body)
			size := tc.size
			if size == 0 {
				size = int64(len(raw))
			}
			_, err := overlayBounds(bytes.NewReader(raw), size)
			if err == nil {
				t.Fatalf("expected error containing %q, got nil", tc.wantErr)
			}
			if !strings.Contains(err.Error(), tc.wantErr) {
				t.Fatalf("error = %q, want substring %q", err.Error(), tc.wantErr)
			}
		})
	}
}

func TestEntryFilenameAndCoverage(t *testing.T) {
	t.Parallel()

	raw := []byte(`{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[-106.3,39.2]}}]}`)
	geo := entry{Format: "geojson", Bytes: int64(len(raw))}
	if got := geo.filename(); got != "overlay.geojson" {
		t.Fatalf("geojson filename = %q, want overlay.geojson", got)
	}
	bounds, err := geo.coverage(bytes.NewReader(raw))
	if err != nil {
		t.Fatalf("geo.coverage error: %v", err)
	}
	if bounds != [4]float64{-106.3, 39.2, -106.3, 39.2} {
		t.Fatalf("geo.coverage bounds = %v", bounds)
	}

	pm := entry{Format: "pmtiles"}
	if got := pm.filename(); got != "archive.pmtiles" {
		t.Fatalf("pmtiles filename = %q, want archive.pmtiles", got)
	}
}
