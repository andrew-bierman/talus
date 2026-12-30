package server

import (
	"math"
	"strings"
	"testing"
	"time"
)

func TestGPXTimeAndCoord(t *testing.T) {
	t.Parallel()

	if got := gpxTime("2026-08-15T12:30:00Z"); got != "2026-08-15T12:30:00Z" {
		t.Fatalf("gpxTime RFC3339 = %q", got)
	}
	if got := gpxTime(" 2026-08-15T12:30:00 "); got != "2026-08-15T12:30:00Z" {
		t.Fatalf("gpxTime naive UTC = %q", got)
	}
	if got := gpxTime("not-a-timestamp"); got != "" {
		t.Fatalf("gpxTime invalid = %q, want empty", got)
	}
	if got := gpxCoord(-106.2925); got != "-106.2925" {
		t.Fatalf("gpxCoord = %q", got)
	}
}

func TestSanitizeXMLCommentText(t *testing.T) {
	t.Parallel()

	cases := []struct {
		in   string
		want string
	}{
		{"track-1", "track-1"},
		{"a--b---c--", "a-b-c"},
		{"line1\r\nline2\n", "line1  line2"},
		{"---", ""},
	}
	for _, tc := range cases {
		if got := sanitizeXMLCommentText(tc.in); got != tc.want {
			t.Errorf("sanitizeXMLCommentText(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestBuildGPXExportMergesAndFiltersInvalid(t *testing.T) {
	t.Parallel()

	now := time.Date(2026, 8, 15, 14, 0, 0, 0, time.UTC)
	waypoints := []UserWaypoint{
		{ID: "w1", Name: "Trailhead", Lat: 39.25, Lon: -106.29, Notes: "Parking", Category: "camp", CreatedAt: "2026-08-15T10:00:00Z"},
		{ID: "w-bad-nan", Name: "Bad", Lat: math.NaN(), Lon: -106.29},
		{ID: "w-bad-range", Name: "Out", Lat: 95.0, Lon: -106.29},
	}
	tracks := []UserTrack{
		{
			ID: "tr-ok",
			GPX: `<gpx version="1.1">
				<wpt lat="39.3" lon="-106.3"><name>Pass</name><ele>3500.5</ele></wpt>
				<wpt lat="199" lon="-106.3"><name>Invalid</name></wpt>
				<rte><name>Loop</name><rtept lat="39.2" lon="-106.2"/><rtept lat="39.3" lon="-106.3"/></rte>
				<trk><name>Ridge</name><trkseg><trkpt lat="39.21" lon="-106.21"><time>2026-08-15T11:00:00</time></trkpt></trkseg></trk>
			</gpx>`,
		},
		{ID: "tr-corrupt", GPX: "<gpx><unclosed>"},
	}

	doc, skipped := buildGPXExport(waypoints, tracks, now)
	if doc.Xmlns != gpxExportNamespace || doc.Version != "1.1" || doc.Metadata.Time != "2026-08-15T14:00:00Z" {
		t.Fatalf("unexpected metadata: %+v", doc.Metadata)
	}
	if len(skipped) != 1 || skipped[0] != "tr-corrupt" {
		t.Fatalf("skipped = %v, want [tr-corrupt]", skipped)
	}
	if len(doc.Waypoints) != 2 {
		t.Fatalf("waypoints len = %d, want 2", len(doc.Waypoints))
	}
	if doc.Waypoints[0].Type != "camp" || doc.Waypoints[1].Ele != "3500.5" {
		t.Fatalf("unexpected waypoints: %+v", doc.Waypoints)
	}
	if len(doc.Routes) != 1 || len(doc.Routes[0].Points) != 2 {
		t.Fatalf("unexpected routes: %+v", doc.Routes)
	}
	if len(doc.Tracks) != 1 || len(doc.Tracks[0].Segments) != 1 || doc.Tracks[0].Segments[0].Points[0].Time != "2026-08-15T11:00:00Z" {
		t.Fatalf("unexpected tracks: %+v", doc.Tracks)
	}

	// Verify reverse chronological ordering + single-buffer encoding + skipped comments.
	revDoc, revSkipped := buildGPXExportOrder(
		[]UserWaypoint{
			{ID: "w2", Name: "Second", Lat: 39.26, Lon: -106.28},
			{ID: "w1", Name: "First", Lat: 39.25, Lon: -106.29},
		},
		tracks,
		now,
		true,
	)
	if len(revDoc.Waypoints) < 2 || revDoc.Waypoints[0].Name != "First" || revDoc.Waypoints[1].Name != "Second" {
		t.Fatalf("reverse order waypoints = %+v", revDoc.Waypoints)
	}
	encoded, err := encodeGPXExportDocument(revDoc, revSkipped)
	if err != nil {
		t.Fatalf("encodeGPXExportDocument: %v", err)
	}
	text := string(encoded)
	if !strings.HasPrefix(text, "<?xml ") || !strings.Contains(text, "<!-- skipped unreadable track tr-corrupt -->") {
		t.Fatalf("unexpected encoded GPX output: %s", text)
	}
}

func TestCompressibleTypeCaseInsensitiveAndGPXPrologFastPath(t *testing.T) {
	t.Parallel()

	for ct, want := range map[string]bool{
		"application/json":                   true,
		"APPLICATION/JSON; charset=utf-8":    true,
		"TEXT/HTML; charset=utf-8":           true,
		"application/gpx+XML":                true,
		"application/geo+json; charset=UTF8": true,
		"application/octet-stream":           false,
		"application/vnd.pmtiles":            false,
	} {
		if got := compressibleType(ct); got != want {
			t.Errorf("compressibleType(%q) = %v, want %v", ct, got, want)
		}
	}

	noProlog := `<gpx version="1.1"><wpt lat="39.25" lon="-106.29"><name>Camp</name></wpt></gpx>`
	if got := declareGPXUTF8(noProlog); got != noProlog {
		t.Fatalf("declareGPXUTF8 modified prolog-free doc: %q", got)
	}
	latin1 := "\xef\xbb\xbf  <?xml version=\"1.0\" encoding='ISO-8859-1'?><GPX><Trk><Name>Peak</Name><TrkSeg><TrkPt LAT=\"39.2\" LON=\"-106.2\"/></TrkSeg></Trk></GPX>"
	norm, name, _, pts, err := parseAndValidateGPXNormalized(latin1)
	if err != nil {
		t.Fatalf("parseAndValidateGPXNormalized: %v", err)
	}
	if !strings.Contains(norm, "encoding='UTF-8'") || name != "Peak" || pts != 1 {
		t.Fatalf("got norm=%q name=%q pts=%d", norm, name, pts)
	}
}
