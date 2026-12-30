package server

import (
	"bytes"
	"fmt"
	"strings"
	"testing"
)

func TestOverlayBoundsZeroAllocScannerEdgeCasesAndScale(t *testing.T) {
	t.Parallel()

	// 3D positions, null altitude, and scientific notation.
	body := `{
		"type": "FeatureCollection",
		"features": [
			{"type": "Feature", "geometry": {"type": "Point", "coordinates": [-1.0625e2, 3.925e1, 3100.5]}},
			{"type": "Feature", "geometry": {"type": "LineString", "coordinates": [[-106.5, 39.1, null], [-106.0, 39.5, 3200]]}}
		]
	}`
	got, err := overlayBounds(bytes.NewReader([]byte(body)), int64(len(body)))
	if err != nil {
		t.Fatalf("overlayBounds valid 3D/sci error: %v", err)
	}
	want := [4]float64{-106.5, 39.1, -106.0, 39.5}
	if got != want {
		t.Fatalf("overlayBounds = %v, want %v", got, want)
	}

	// Strict RFC 8259 rejections.
	invalid := []struct {
		name    string
		body    string
		wantErr string
	}{
		{
			name:    "non-numeric altitude string",
			body:    `{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[-106.0,39.0,"high"]}}]}`,
			wantErr: "invalid WGS84 GeoJSON position",
		},
		{
			name:    "only one coordinate",
			body:    `{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[-106.0]}}]}`,
			wantErr: "invalid WGS84 GeoJSON position",
		},
		{
			name:    "wrong nesting depth for polygon",
			body:    `{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Polygon","coordinates":[[-106.0,39.0],[-105.0,40.0]]}}]}`,
			wantErr: "invalid WGS84 GeoJSON position",
		},
		{
			name:    "empty inner ring",
			body:    `{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Polygon","coordinates":[[]]}}]}`,
			wantErr: "empty or invalid GeoJSON coordinate array",
		},
	}
	for _, tc := range invalid {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			_, err := overlayBounds(bytes.NewReader([]byte(tc.body)), int64(len(tc.body)))
			if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
				t.Fatalf("error = %v, want substring %q", err, tc.wantErr)
			}
		})
	}

	// Large MultiPolygon overlay (10,000 vertices) scans accurately.
	var sb strings.Builder
	sb.WriteString(`{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"MultiPolygon","coordinates":[[[`)
	for i := range 10_000 {
		if i > 0 {
			sb.WriteByte(',')
		}
		lon := -107.0 + float64(i)*0.0001
		lat := 38.0 + float64(i)*0.0001
		fmt.Fprintf(&sb, "[%.4f,%.4f]", lon, lat)
	}
	sb.WriteString(`]]]}}]}`)
	large := []byte(sb.String())
	gotLarge, err := overlayBounds(bytes.NewReader(large), int64(len(large)))
	if err != nil {
		t.Fatalf("large overlayBounds error: %v", err)
	}
	if gotLarge[0] != -107.0 || gotLarge[1] != 38.0 || gotLarge[2] < -106.001 || gotLarge[3] < 38.999 {
		t.Fatalf("large overlayBounds = %v", gotLarge)
	}
}

func TestPMTilesMetadataTypedParseAndZeroRegexDates(t *testing.T) {
	t.Parallel()

	// Ignores non-string values and huge vector_layers arrays, extracts known strings cleanly.
	meta := []byte(`{"name":"  Leadville Topo  ","description":42,"type":"BaseLayer","date":20250101,"planetiler:buildtime":"2024-02-29T08:30:00Z","vector_layers":[{"id":"roads","fields":{"class":"String"}}]}`)
	raw := buildPMTilesFixtureBytes(t, 2, 1, 2, 14, meta)
	// Call twice to exercise gzip.Reader pool reuse.
	for i := range 2 {
		got := inspectPMTiles(bytes.NewReader(raw), int64(len(raw)))
		if got.name != "Leadville Topo" || got.description != "" || got.layerType != "baselayer" || got.vintage != "2024-02-29" {
			t.Fatalf("iter %d: unexpected details %+v", i, got)
		}
	}

	// Date scanner parity: leap years, word boundaries, ISO priority across fields.
	cases := []struct {
		in   string
		want string
	}{
		{"2024-02-29T00:00:00Z", "2024-02-29"},
		{"2025-02-29", ""},
		{"prefix2025-05-01", ""},
		{"2025-05-01suffix", ""},
		{"2025-05-01Z", ""},
		{"bad 2025-02-30 good 2025-03-01", "2025-03-01"},
		{"compact 20240229 and iso 2025-04-05", "2025-04-05"},
		{"x20240229y 20240229", "2024-02-29"},
	}
	for _, tc := range cases {
		if got := extractDateOrVintage(tc.in); got != tc.want {
			t.Fatalf("extractDateOrVintage(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
	if got := extractDateOrVintageFromFields("naip-20230914", "Updated 2025-11-02"); got != "2025-11-02" {
		t.Fatalf("extractDateOrVintageFromFields ISO priority = %q, want 2025-11-02", got)
	}
}
