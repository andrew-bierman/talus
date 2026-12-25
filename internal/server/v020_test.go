package server

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"database/sql"
	"encoding/json"
	"encoding/xml"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestMultiStopRouteLegsAndElevation(t *testing.T) {
	root, share, _ := setupPilotStyleLibraryAndPack(t)

	leg0Coords := [][2]float64{{-106.2925, 39.2508}, {-106.3400, 39.2100}}
	leg1Coords := [][2]float64{{-106.3400, 39.2100}, {-106.3850, 39.1850}, {-106.4250, 39.1605}}

	var useHeightEndpoint bool
	var omitAllElevation bool
	var gotLocationsCount int

	valhalla := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/status":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"version":"3.5.1"}`))
		case "/route":
			var req struct {
				Locations []struct {
					Lat  float64 `json:"lat"`
					Lon  float64 `json:"lon"`
					Type string  `json:"type"`
				} `json:"locations"`
			}
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			gotLocationsCount = len(req.Locations)
			leg0 := map[string]any{
				"summary": map[string]any{"length": 8.0, "time": 600.0},
				"shape":   encodePolyline6(leg0Coords),
				"maneuvers": []map[string]any{
					{"instruction": "Head southwest on US 24.", "length": 8.0, "time": 600.0, "street_names": []string{"US 24"}},
				},
			}
			leg1 := map[string]any{
				"summary": map[string]any{"length": 10.5, "time": 900.0},
				"shape":   encodePolyline6(leg1Coords),
				"maneuvers": []map[string]any{
					{"instruction": "Turn right onto Halfmoon Rd.", "length": 6.0, "time": 500.0, "street_names": []string{"CR 11"}},
					{"instruction": "Arrive at trailhead.", "length": 4.5, "time": 400.0},
				},
			}
			if !useHeightEndpoint && !omitAllElevation {
				leg0["elevation"] = []float64{3090.0, 3210.0}               // +120m, -0m
				leg1["elevation"] = []float64{3210.0, 3150.0, 3360.0}       // +210m, -60m
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"trip": map[string]any{
					"summary": map[string]any{"length": 18.5, "time": 1500.0},
					"legs":    []map[string]any{leg0, leg1},
				},
			})
		case "/height":
			if omitAllElevation {
				http.Error(w, "no elevation tiles", http.StatusNotFound)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"range_height": [][]float64{
					{0.0, 3090.0},
					{8000, 3210.0},
					{13000, 3150.0},
					{18500, 3360.0},
				},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer valhalla.Close()

	srv := handler(root, "", map[string]string{"ROUTING": valhalla.URL}, withPackShare(share))
	payload := `{"costing":"overland_4x4","waypoints":[` +
		`{"longitude":-106.2925,"latitude":39.2508,"name":"Leadville"},` +
		`{"longitude":-106.3400,"latitude":39.2100,"name":"Junction"},` +
		`{"longitude":-106.4250,"latitude":39.1605,"name":"Halfmoon TH"}` +
		`]}`

	// 1. Inline multi-leg elevation profile + per-leg ascent/descent + maneuver legIndex.
	req := httptest.NewRequest(http.MethodPost, "/api/route", strings.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("multi-stop route status = %d: %s", rec.Code, rec.Body.String())
	}
	if gotLocationsCount != 3 {
		t.Fatalf("Valhalla received %d locations, want 3", gotLocationsCount)
	}
	var body routeBody
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if len(body.Geometry.Coordinates) != 4 {
		t.Fatalf("stitched coordinates = %d, want 4 (deduped shared stop): %+v", len(body.Geometry.Coordinates), body.Geometry.Coordinates)
	}
	if len(body.Legs) != 2 {
		t.Fatalf("legs = %d, want 2: %+v", len(body.Legs), body.Legs)
	}
	if body.Legs[0].DistanceKm != 8.0 || body.Legs[0].DistanceMeters != 8000 || body.Legs[0].DurationSeconds != 600 ||
		body.Legs[0].AscentMeters != 120.0 || body.Legs[0].DescentMeters != 0.0 {
		t.Fatalf("unexpected leg[0]: %+v", body.Legs[0])
	}
	if body.Legs[1].DistanceKm != 10.5 || body.Legs[1].DistanceMeters != 10500 || body.Legs[1].DurationSeconds != 900 ||
		body.Legs[1].AscentMeters != 210.0 || body.Legs[1].DescentMeters != 60.0 {
		t.Fatalf("unexpected leg[1]: %+v", body.Legs[1])
	}
	if body.AscentMeters != 330.0 || body.DescentMeters != 60.0 {
		t.Fatalf("route ascent/descent = (%v, %v), want (330, 60)", body.AscentMeters, body.DescentMeters)
	}
	if len(body.Maneuvers) != 3 || body.Maneuvers[0].LegIndex != 0 || body.Maneuvers[1].LegIndex != 1 || body.Maneuvers[2].LegIndex != 1 {
		t.Fatalf("unexpected maneuvers legIndex mapping: %+v", body.Maneuvers)
	}

	// 2. Fallback to /height endpoint produces matching ascent/descent across legs.
	useHeightEndpoint = true
	req2 := httptest.NewRequest(http.MethodPost, "/api/route", strings.NewReader(payload))
	req2.Header.Set("Content-Type", "application/json")
	rec2 := httptest.NewRecorder()
	srv.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusOK {
		t.Fatalf("/height multi-stop route status = %d: %s", rec2.Code, rec2.Body.String())
	}
	var body2 routeBody
	if err := json.Unmarshal(rec2.Body.Bytes(), &body2); err != nil {
		t.Fatal(err)
	}
	if body2.AscentMeters != 330.0 || body2.DescentMeters != 60.0 || len(body2.ElevationProfile) != 4 {
		t.Fatalf("/height route body mismatch: ascent=%v descent=%v profile=%+v", body2.AscentMeters, body2.DescentMeters, body2.ElevationProfile)
	}
	if last := body2.ElevationProfile[3]; last.DistanceKm != body2.DistanceKm {
		t.Fatalf("/height profile ends at %v km, want the route distance %v km", last.DistanceKm, body2.DistanceKm)
	}
	if body2.Legs[0].AscentMeters != 120.0 || body2.Legs[0].DescentMeters != 0 ||
		body2.Legs[1].AscentMeters != 210.0 || body2.Legs[1].DescentMeters != 60.0 {
		t.Fatalf("/height per-leg climb mismatch: %+v", body2.Legs)
	}

	// 3. No elevation available -> ascentMeters=0 and descentMeters=0 (never NaN/null).
	omitAllElevation = true
	req3 := httptest.NewRequest(http.MethodPost, "/api/route", strings.NewReader(payload))
	req3.Header.Set("Content-Type", "application/json")
	rec3 := httptest.NewRecorder()
	srv.ServeHTTP(rec3, req3)
	if rec3.Code != http.StatusOK {
		t.Fatalf("no-elevation route status = %d: %s", rec3.Code, rec3.Body.String())
	}
	var body3 routeBody
	if err := json.Unmarshal(rec3.Body.Bytes(), &body3); err != nil {
		t.Fatal(err)
	}
	if body3.AscentMeters != 0 || body3.DescentMeters != 0 || len(body3.Legs) != 2 {
		t.Fatalf("expected zero ascent/descent when elevation unavailable, got %+v", body3)
	}
}

func TestWaypointCategoryMigrationPatchAndGPXExport(t *testing.T) {
	root := t.TempDir()
	stateDir := t.TempDir()

	// Seed a legacy v0.1.0 user.sqlite WITHOUT the category column to prove seamless ALTER TABLE migration.
	legacyDBPath := filepath.Join(stateDir, userDBFilename)
	uri := url.URL{Scheme: "file", Path: legacyDBPath, RawQuery: "mode=rwc"}
	legacyDB, err := sql.Open("sqlite", uri.String())
	if err != nil {
		t.Fatal(err)
	}
	_, err = legacyDB.Exec(`
		CREATE TABLE waypoints (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL,
			lat REAL NOT NULL,
			lon REAL NOT NULL,
			notes TEXT NOT NULL DEFAULT '',
			created_at TEXT NOT NULL
		);
		INSERT INTO waypoints(id, name, lat, lon, notes, created_at)
		VALUES ('wpt-legacy01', 'Legacy Trailhead', 39.2200, -106.3100, 'Pre-v0.2.0 pin', '2026-12-10T10:00:00Z');
	`)
	_ = legacyDB.Close()
	if err != nil {
		t.Fatal(err)
	}

	fixedNow := time.Date(2026, 12, 15, 19, 30, 0, 0, time.UTC)
	opts := defaultServeOptions(root)
	opts.StateDir = stateDir
	opts.Now = func() time.Time { return fixedNow }
	srv := handlerWithOptions(root, "", nil, opts)

	// 1. Empty-store GPX export check on a fresh state dir.
	emptySrv := handlerWithOptions(root, "", nil, serveOptions{StateDir: t.TempDir(), Now: opts.Now})
	emptyRec := httptest.NewRecorder()
	emptySrv.ServeHTTP(emptyRec, httptest.NewRequest(http.MethodGet, "/api/user/export.gpx", nil))
	if emptyRec.Code != http.StatusOK {
		t.Fatalf("empty export.gpx = %d: %s", emptyRec.Code, emptyRec.Body.String())
	}
	if ct := emptyRec.Header().Get("Content-Type"); ct != "application/gpx+xml" {
		t.Fatalf("Content-Type = %q, want application/gpx+xml", ct)
	}
	if cd := emptyRec.Header().Get("Content-Disposition"); cd != `attachment; filename="talus-export.gpx"` {
		t.Fatalf("Content-Disposition = %q", cd)
	}
	var emptyDoc gpxOutDoc
	if err := xml.Unmarshal(emptyRec.Body.Bytes(), &emptyDoc); err != nil || emptyDoc.Version != "1.1" || len(emptyDoc.Waypoints) != 0 {
		t.Fatalf("invalid empty GPX 1.1 doc: err=%v doc=%+v", err, emptyDoc)
	}

	// 2. Verify legacy DB migrated cleanly and returns wpt-legacy01.
	listRec := httptest.NewRecorder()
	srv.ServeHTTP(listRec, httptest.NewRequest(http.MethodGet, "/api/user/waypoints", nil))
	if listRec.Code != http.StatusOK || !strings.Contains(listRec.Body.String(), "Legacy Trailhead") {
		t.Fatalf("migrated GET /api/user/waypoints = %d: %s", listRec.Code, listRec.Body.String())
	}

	// 3. Create categorized waypoint with XML-special characters + invalid category check.
	badCatReq := httptest.NewRequest(http.MethodPost, "/api/user/waypoints", strings.NewReader(
		`{"name":"Bad Cat","lat":39.25,"lon":-106.29,"category":"airport"}`,
	))
	badCatReq.Header.Set("Content-Type", "application/json")
	badCatRec := httptest.NewRecorder()
	srv.ServeHTTP(badCatRec, badCatReq)
	if badCatRec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("invalid category status = %d, want 422", badCatRec.Code)
	}

	createReq := httptest.NewRequest(http.MethodPost, "/api/user/waypoints", strings.NewReader(
		`{"name":"Camp & <Creek> \"Ridge\"","lat":39.2504,"lon":-106.2931,"notes":"Flat spot","category":"camp"}`,
	))
	createReq.Header.Set("Content-Type", "application/json")
	createRec := httptest.NewRecorder()
	srv.ServeHTTP(createRec, createReq)
	if createRec.Code != http.StatusCreated {
		t.Fatalf("POST /api/user/waypoints = %d: %s", createRec.Code, createRec.Body.String())
	}
	var created UserWaypoint
	if err := json.Unmarshal(createRec.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	if created.Category != "camp" {
		t.Fatalf("created category = %q, want camp", created.Category)
	}

	// 4. PATCH /api/user/waypoints/{id} updates notes & category in place (preserving ID & createdAt).
	patchReq := httptest.NewRequest(http.MethodPatch, "/api/user/waypoints/"+created.ID, strings.NewReader(
		`{"notes":"Filtered spring nearby","category":"water"}`,
	))
	patchReq.Header.Set("Content-Type", "application/json")
	patchRec := httptest.NewRecorder()
	srv.ServeHTTP(patchRec, patchReq)
	if patchRec.Code != http.StatusOK {
		t.Fatalf("PATCH /api/user/waypoints = %d: %s", patchRec.Code, patchRec.Body.String())
	}
	var patched UserWaypoint
	if err := json.Unmarshal(patchRec.Body.Bytes(), &patched); err != nil {
		t.Fatal(err)
	}
	if patched.ID != created.ID || patched.CreatedAt != created.CreatedAt ||
		patched.Notes != "Filtered spring nearby" || patched.Category != "water" ||
		patched.Name != `Camp & <Creek> "Ridge"` {
		t.Fatalf("unexpected patched waypoint: %+v", patched)
	}

	// PATCH unknown ID -> 404.
	notFoundReq := httptest.NewRequest(http.MethodPatch, "/api/user/waypoints/wpt-doesnotexist", strings.NewReader(`{"notes":"x"}`))
	notFoundReq.Header.Set("Content-Type", "application/json")
	notFoundRec := httptest.NewRecorder()
	srv.ServeHTTP(notFoundRec, notFoundReq)
	if notFoundRec.Code != http.StatusNotFound {
		t.Fatalf("PATCH unknown waypoint = %d, want 404", notFoundRec.Code)
	}

	// 5. Save a GPX track and export combined GPX 1.1 document.
	trackXML := `<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="test"><trk><name>Mosquito Pass</name><trkseg><trkpt lat="39.2508" lon="-106.2925"><ele>3094</ele></trkpt><trkpt lat="39.2810" lon="-106.1860"><ele>4018</ele></trkpt></trkseg></trk></gpx>`
	trkPayload, _ := json.Marshal(map[string]string{"name": "Mosquito Pass", "gpx": trackXML})
	trkReq := httptest.NewRequest(http.MethodPost, "/api/user/tracks", bytes.NewReader(trkPayload))
	trkReq.Header.Set("Content-Type", "application/json")
	trkRec := httptest.NewRecorder()
	srv.ServeHTTP(trkRec, trkReq)
	if trkRec.Code != http.StatusCreated {
		t.Fatalf("POST /api/user/tracks = %d: %s", trkRec.Code, trkRec.Body.String())
	}

	expRec := httptest.NewRecorder()
	srv.ServeHTTP(expRec, httptest.NewRequest(http.MethodGet, "/api/user/export.gpx", nil))
	if expRec.Code != http.StatusOK {
		t.Fatalf("GET /api/user/export.gpx = %d: %s", expRec.Code, expRec.Body.String())
	}
	var exported gpxOutDoc
	if err := xml.Unmarshal(expRec.Body.Bytes(), &exported); err != nil {
		t.Fatalf("exported GPX invalid XML: %v\n%s", err, expRec.Body.String())
	}
	if exported.Version != "1.1" || len(exported.Waypoints) != 2 || len(exported.Tracks) != 1 {
		t.Fatalf("unexpected exported GPX contents: %+v", exported)
	}
	if exported.Waypoints[0].Name != "Legacy Trailhead" || exported.Waypoints[0].Type != "" {
		t.Fatalf("unexpected first exported waypoint: %+v", exported.Waypoints[0])
	}
	if exported.Waypoints[1].Name != `Camp & <Creek> "Ridge"` || exported.Waypoints[1].Type != "water" ||
		exported.Waypoints[1].Desc != "Filtered spring nearby" {
		t.Fatalf("unexpected second exported waypoint: %+v", exported.Waypoints[1])
	}
	if exported.Tracks[0].Name != "Mosquito Pass" || len(exported.Tracks[0].Segments) != 1 ||
		len(exported.Tracks[0].Segments[0].Points) != 2 {
		t.Fatalf("unexpected exported track: %+v", exported.Tracks[0])
	}
}

func TestOperatorBackupAuthSnapshotAndLedger(t *testing.T) {
	root := t.TempDir()
	fixedNow := time.Date(2026, 12, 15, 20, 15, 30, 0, time.UTC)

	// 1. Token unconfigured -> 503 and no backups dir created.
	lockedState := t.TempDir()
	lockedSrv := handlerWithOptions(root, "", nil, serveOptions{StateDir: lockedState, Now: func() time.Time { return fixedNow }})
	lockedRec := httptest.NewRecorder()
	lockedSrv.ServeHTTP(lockedRec, httptest.NewRequest(http.MethodPost, "/api/operator/backup", nil))
	if lockedRec.Code != http.StatusServiceUnavailable {
		t.Fatalf("locked backup status = %d, want 503", lockedRec.Code)
	}
	if _, err := os.Stat(filepath.Join(lockedState, backupsSubdirName)); !os.IsNotExist(err) {
		t.Fatalf("locked backup must not create backups directory: err=%v", err)
	}

	// 2. Configured operator token: 401 missing, 403 wrong, 200 valid.
	stateDir := t.TempDir()
	const token = "v020-backup-secret-token"
	srv := handlerWithOptions(root, "", nil, serveOptions{
		StateDir:      stateDir,
		OperatorToken: token,
		Now:           func() time.Time { return fixedNow },
	})

	wpReq := httptest.NewRequest(http.MethodPost, "/api/user/waypoints", strings.NewReader(
		`{"name":"Backup Ridge Camp","lat":39.2406,"lon":-106.2801,"notes":"Survived VACUUM INTO","category":"camp"}`,
	))
	wpReq.Header.Set("Content-Type", "application/json")
	wpRec := httptest.NewRecorder()
	srv.ServeHTTP(wpRec, wpReq)
	if wpRec.Code != http.StatusCreated {
		t.Fatalf("seed waypoint = %d: %s", wpRec.Code, wpRec.Body.String())
	}

	noAuthRec := httptest.NewRecorder()
	srv.ServeHTTP(noAuthRec, httptest.NewRequest(http.MethodPost, "/api/operator/backup", nil))
	if noAuthRec.Code != http.StatusUnauthorized {
		t.Fatalf("missing token status = %d, want 401", noAuthRec.Code)
	}

	badAuthReq := httptest.NewRequest(http.MethodPost, "/api/operator/backup", nil)
	badAuthReq.Header.Set("Authorization", "Bearer wrong-token")
	badAuthRec := httptest.NewRecorder()
	srv.ServeHTTP(badAuthRec, badAuthReq)
	if badAuthRec.Code != http.StatusForbidden {
		t.Fatalf("wrong token status = %d, want 403", badAuthRec.Code)
	}
	if _, err := os.Stat(filepath.Join(stateDir, backupsSubdirName)); !os.IsNotExist(err) {
		t.Fatalf("unauthorized backup attempts must not create backups directory")
	}

	okReq := httptest.NewRequest(http.MethodPost, "/api/operator/backup", nil)
	okReq.Header.Set("Authorization", "Bearer "+token)
	okRec := httptest.NewRecorder()
	srv.ServeHTTP(okRec, okReq)
	if okRec.Code != http.StatusOK {
		t.Fatalf("authorized backup = %d: %s", okRec.Code, okRec.Body.String())
	}
	var res BackupResult
	if err := json.Unmarshal(okRec.Body.Bytes(), &res); err != nil {
		t.Fatal(err)
	}
	const wantRelPath = "backups/talus-backup-20261215T201530Z.tar.gz"
	if res.Path != wantRelPath || filepath.IsAbs(res.Path) {
		t.Fatalf("backup path = %q, want relative %q", res.Path, wantRelPath)
	}
	archivePath := filepath.Join(stateDir, filepath.FromSlash(res.Path))
	gotHash, gotSize, err := hashFile(archivePath)
	if err != nil {
		t.Fatalf("stat backup archive: %v", err)
	}
	if gotSize != res.SizeBytes || gotHash != res.SHA256 || res.SizeBytes <= 0 {
		t.Fatalf("backup size/hash mismatch: got (%d, %s), response (%d, %s)", gotSize, gotHash, res.SizeBytes, res.SHA256)
	}

	// 3. Extract tar.gz and verify user.sqlite integrity + seeded waypoint + jobs.json.
	extractDir := t.TempDir()
	f, err := os.Open(archivePath)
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
	seenEntries := map[string]bool{}
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		if filepath.IsAbs(hdr.Name) || strings.Contains(hdr.Name, "..") {
			t.Fatalf("unsafe tar entry path: %q", hdr.Name)
		}
		seenEntries[hdr.Name] = true
		data, err := io.ReadAll(tr)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(extractDir, filepath.Base(hdr.Name)), data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	for _, required := range []string{"manifest.json", "user.sqlite", "jobs.json"} {
		if !seenEntries[required] {
			t.Fatalf("backup archive missing %q (saw %+v)", required, seenEntries)
		}
	}
	extractedDB := filepath.Join(extractDir, "user.sqlite")
	if err := verifyUserDatabaseFile(context.Background(), extractedDB); err != nil {
		t.Fatalf("backed-up user.sqlite failed quick_check: %v", err)
	}
	restoredStore := newUserStore(extractDir)
	defer restoredStore.Close()
	wps, err := restoredStore.listWaypoints(context.Background())
	if err != nil || len(wps) != 1 || wps[0].Name != "Backup Ridge Camp" || wps[0].Category != "camp" {
		t.Fatalf("restored waypoints = %+v, err=%v", wps, err)
	}

	// 4. Verify backup job recorded as succeeded in stateDir/jobs.json.
	jobs, err := readJobRecords(stateDir)
	if err != nil || len(jobs) == 0 || jobs[0].Action != "backup" || jobs[0].Status != "succeeded" {
		t.Fatalf("expected succeeded backup job in jobs.json, got %+v (err=%v)", jobs, err)
	}
}
