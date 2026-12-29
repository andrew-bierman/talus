package server

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/binary"
	"encoding/json"
	"encoding/xml"
	"io"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestGPXExportHardening(t *testing.T) {
	t.Parallel()

	if got := sanitizeXMLCommentText("trk--123-->bad-"); strings.Contains(got, "--") || strings.HasSuffix(got, "-") {
		t.Fatalf("sanitizeXMLCommentText produced illegal XML comment text: %q", got)
	}
	if got := sanitizeXMLCommentText("  ----  "); got != "" {
		t.Fatalf("expected empty sanitized dashes, got %q", got)
	}

	now := time.Date(2026, 12, 29, 2, 0, 0, 0, time.UTC)
	validGPX := `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1">
  <wpt lat="39.25" lon="-106.29"><ele>--</ele><time>2026-12-28T10:00:00</time><name>Trailhead</name></wpt>
  <wpt lat="95.0" lon="-106.29"><name>InvalidLat</name></wpt>
  <trk><trkseg>
    <trkpt lat="39.26" lon="-106.30"><ele>3100.5</ele><time>2026-12-28T10:15:00Z</time></trkpt>
    <trkpt lat="39.27" lon="200.0"><ele>3120</ele></trkpt>
  </trkseg></trk>
</gpx>`

	waypoints := []UserWaypoint{
		{ID: "wp-ok", Name: "Camp", Lat: 39.24, Lon: -106.28, CreatedAt: "2026-12-28T09:00:00Z"},
		{ID: "wp-nan", Name: "Corrupt", Lat: math.NaN(), Lon: -106.28},
		{ID: "wp-oob", Name: "OutOfBounds", Lat: 39.24, Lon: -181},
	}
	tracks := []UserTrack{
		{ID: "tr-ok", Name: "Fallback Name", GPX: validGPX},
		{ID: "tr--bad-->inject", Name: "Broken", GPX: "<gpx><unclosed>"},
	}

	doc, skipped := buildGPXExport(waypoints, tracks, now)
	if len(skipped) != 1 || skipped[0] != "tr--bad-->inject" {
		t.Fatalf("unexpected skipped tracks: %v", skipped)
	}
	if len(doc.Waypoints) != 2 {
		t.Fatalf("expected 2 valid waypoints (Camp + Trailhead), got %d: %+v", len(doc.Waypoints), doc.Waypoints)
	}
	if doc.Waypoints[1].Ele != "" || doc.Waypoints[1].Time != "2026-12-28T10:00:00Z" {
		t.Fatalf("unexpected GPX waypoint normalization: %+v", doc.Waypoints[1])
	}
	if len(doc.Tracks) != 1 || doc.Tracks[0].Name != "Fallback Name" {
		t.Fatalf("expected fallback track name, got %+v", doc.Tracks)
	}
	if len(doc.Tracks[0].Segments) != 1 || len(doc.Tracks[0].Segments[0].Points) != 1 {
		t.Fatalf("expected invalid lon trackpoint to be skipped, got %+v", doc.Tracks[0].Segments)
	}

	// Verify serialized document + sanitized skipped comment parses strictly as XML.
	payload, err := xml.MarshalIndent(doc, "", "  ")
	if err != nil {
		t.Fatalf("marshal GPX: %v", err)
	}
	full := append([]byte(xml.Header), payload...)
	full = append(full, []byte("\n<!-- skipped unreadable track "+sanitizeXMLCommentText(skipped[0])+" -->\n")...)
	dec := xml.NewDecoder(bytes.NewReader(full))
	for {
		if _, err := dec.Token(); err != nil {
			if err == io.EOF {
				break
			}
			t.Fatalf("exported GPX XML failed strict decode: %v\n%s", err, string(full))
		}
	}
}

func TestExtractDateOrVintageValidation(t *testing.T) {
	t.Parallel()

	cases := []struct {
		input string
		want  string
	}{
		{"", ""},
		{"2026-19-39 bogus date", ""},
		{"2026-02-30 impossible leap", ""},
		{"id-20260000-archive", ""},
		{"bad 2026-19-39 then real 2026-04-15T12:00:00Z", "2026-04-15"},
		{"bad 20261345 then compact 20261228", "2026-12-28"},
		{"planetiler 2025-11-03", "2025-11-03"},
	}
	for _, tc := range cases {
		if got := extractDateOrVintage(tc.input); got != tc.want {
			t.Errorf("extractDateOrVintage(%q) = %q, want %q", tc.input, got, tc.want)
		}
	}
}

func buildTestPMTiles(t *testing.T, compression byte, tileType byte, minZ, maxZ byte, metaJSON string) []byte {
	t.Helper()
	var metaBytes []byte
	if compression == 2 {
		var buf bytes.Buffer
		gz := gzip.NewWriter(&buf)
		if _, err := gz.Write([]byte(metaJSON)); err != nil {
			t.Fatal(err)
		}
		if err := gz.Close(); err != nil {
			t.Fatal(err)
		}
		metaBytes = buf.Bytes()
	} else {
		metaBytes = []byte(metaJSON)
	}
	var header [127]byte
	copy(header[:7], "PMTiles")
	header[7] = 3
	binary.LittleEndian.PutUint64(header[24:32], 127)
	binary.LittleEndian.PutUint64(header[32:40], uint64(len(metaBytes)))
	header[97] = compression
	header[99] = tileType
	header[100] = minZ
	header[101] = maxZ
	return append(header[:], metaBytes...)
}

func TestInspectPMTilesAndEnrichEntry(t *testing.T) {
	t.Parallel()

	raw := buildTestPMTiles(t, 2, 2, 9, 11, `{"name":"Terrarium RGB Elevation","description":"3D elevation DEM","date":"2026-06-15"}`)
	details := inspectPMTiles(bytes.NewReader(raw), int64(len(raw)))
	if details.tileType != "png" || !details.hasZoom || details.minZoom != 9 || details.maxZoom != 11 || details.vintage != "2026-06-15" {
		t.Fatalf("unexpected PMTiles details: %+v", details)
	}

	item := entry{ID: "dem", Title: "Leadville DEM"}
	enrichEntryFromReader(bytes.NewReader(raw), int64(len(raw)), &item)
	if item.Role != "elevation-dem" || item.Vintage != "2026-06-15" || item.AccessNote == "" {
		t.Fatalf("unexpected enriched DEM entry: %+v", item)
	}

	// Invalid/truncated PMTiles yields zero details without panicking.
	if bad := inspectPMTiles(bytes.NewReader([]byte("not-pmtiles")), 11); bad.tileType != "" || bad.hasZoom {
		t.Fatalf("expected empty details for truncated header, got %+v", bad)
	}
	// Unsupported compression byte (3 = brotli) still keeps header tileType/zoom safely.
	uncomp := buildTestPMTiles(t, 3, 1, 0, 14, `{}`)
	if d := inspectPMTiles(bytes.NewReader(uncomp), int64(len(uncomp))); d.tileType != "mvt" || d.name != "" {
		t.Fatalf("unexpected details for unsupported compression: %+v", d)
	}

	// GeoJSON MVUM role/vintage/access note enrichment.
	mvum := entry{ID: "mvum", Format: "geojson", Title: "San Isabel MVUM 20260501"}
	enrichEntry(&mvum, func() pmtilesDetails { return pmtilesDetails{} })
	if mvum.Role != "mvum" || mvum.Vintage != "2026-05-01" || mvum.AccessNote == "" {
		t.Fatalf("unexpected enriched GeoJSON MVUM entry: %+v", mvum)
	}
}

func TestOverlayBoundsValidation(t *testing.T) {
	t.Parallel()

	valid := `{"type":"FeatureCollection","features":[
		{"type":"Feature","geometry":null,"properties":{"note":"unlocated"}},
		{"type":"Feature","geometry":{"type":"Point","coordinates":[-106.5,39.1]}},
		{"type":"Feature","geometry":{"type":"MultiPoint","coordinates":[[-106.4,39.2],[-106.3,39.3]]}},
		{"type":"Feature","geometry":{"type":"LineString","coordinates":[[-106.6,39.0],[-106.2,39.4]]}},
		{"type":"Feature","geometry":{"type":"MultiLineString","coordinates":[[[-106.1,39.5],[-106.0,39.6]]]}},
		{"type":"Feature","geometry":{"type":"Polygon","coordinates":[[[-107.0,38.9],[-106.9,38.9],[-106.9,39.0],[-107.0,38.9]]]}},
		{"type":"Feature","geometry":{"type":"MultiPolygon","coordinates":[[[[-105.9,39.7],[-105.8,39.7],[-105.8,39.8],[-105.9,39.7]]]]}}
	]}`
	got, err := overlayBounds(strings.NewReader(valid), int64(len(valid)))
	if err != nil {
		t.Fatalf("overlayBounds valid failed: %v", err)
	}
	want := [4]float64{-107.0, 38.9, -105.8, 39.8}
	if got != want {
		t.Fatalf("overlayBounds = %v, want %v", got, want)
	}

	if _, err := overlayBounds(strings.NewReader(valid), overlayLimit+1); err == nil {
		t.Fatal("expected size limit error")
	}

	invalidCases := []string{
		`{"type":"FeatureCollection","features":[]}`,
		`{"type":"FeatureCollection","features":[{"type":"Feature","geometry":null}]}`,
		`{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[-181,39]}}]}`,
		`{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[null,39]}}]}`,
		`{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"GeometryCollection","coordinates":[]}}]}`,
		`{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[0,0]}}]} {"trailing":true}`,
	}
	for _, raw := range invalidCases {
		if _, err := overlayBounds(strings.NewReader(raw), int64(len(raw))); err == nil {
			t.Errorf("expected overlayBounds error for %s", raw)
		}
	}
}

func TestCreateRigBackupAndWithoutJobRecord(t *testing.T) {
	t.Parallel()

	if raw := withoutJobRecord([]byte("not-json"), "job-1"); string(raw) != "not-json" {
		t.Fatalf("unparseable ledger must be preserved verbatim, got %q", string(raw))
	}

	stateDir := t.TempDir()
	store := newUserStore(stateDir)
	defer store.Close()

	lat, lon := 39.25, -106.29
	if _, err := store.createWaypoint(context.Background(), "Summit", &lat, &lon, "", ""); err != nil {
		t.Fatalf("createWaypoint: %v", err)
	}
	ledger := []JobRecord{
		{ID: "job-prev", Kind: "prepare", Target: "co", Status: "succeeded"},
		{ID: "job-self", Kind: "backup", Target: "user-state", Status: "running"},
	}
	ledgerBytes, err := json.Marshal(ledger)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(stateDir, "jobs.json"), ledgerBytes, 0600); err != nil {
		t.Fatal(err)
	}

	now := time.Date(2026, 12, 29, 3, 4, 5, 0, time.UTC)
	first, err := createRigBackup(context.Background(), store, stateDir, "job-self", now)
	if err != nil {
		t.Fatalf("first createRigBackup: %v", err)
	}
	if first.Path != "backups/talus-backup-20261229T030405Z.tar.gz" || first.SizeBytes <= 0 || len(first.SHA256) != 64 {
		t.Fatalf("unexpected first backup result: %+v", first)
	}

	// Same-second collision must write -2.tar.gz without overwriting the first archive.
	second, err := createRigBackup(context.Background(), store, stateDir, "job-self", now)
	if err != nil {
		t.Fatalf("second createRigBackup: %v", err)
	}
	if second.Path != "backups/talus-backup-20261229T030405Z-2.tar.gz" {
		t.Fatalf("expected unique collision path, got %q", second.Path)
	}

	// Verify archive contents: manifest.json, user.sqlite, and jobs.json (with job-self stripped).
	f, err := os.Open(filepath.Join(stateDir, filepath.FromSlash(first.Path)))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		t.Fatal(err)
	}
	defer gz.Close()
	tr := tar.NewReader(gz)
	entries := map[string][]byte{}
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(tr)
		if err != nil {
			t.Fatal(err)
		}
		entries[hdr.Name] = data
	}
	for _, wantName := range []string{"manifest.json", userDBFilename, "jobs.json"} {
		if len(entries[wantName]) == 0 {
			t.Fatalf("missing or empty archive entry %q", wantName)
		}
	}
	var backedUpJobs []JobRecord
	if err := json.Unmarshal(entries["jobs.json"], &backedUpJobs); err != nil {
		t.Fatalf("decode backed up jobs.json: %v", err)
	}
	if len(backedUpJobs) != 1 || backedUpJobs[0].ID != "job-prev" {
		t.Fatalf("expected job-self to be excluded from backup ledger, got %+v", backedUpJobs)
	}
}
