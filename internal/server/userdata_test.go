package server

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"encoding/xml"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestUserDataWaypointsTracksDocumentsAndAdvisoriesLifecycle(t *testing.T) {
	fieldRoot, _, _ := createTestFlatLibrary(t, "User Notes Lib", -1061_000_000)
	stateDir := filepath.Join(t.TempDir(), "state")

	var clockMu sync.Mutex
	currentTime := time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)
	nowFn := func() time.Time {
		clockMu.Lock()
		defer clockMu.Unlock()
		return currentTime
	}

	srv := handlerWithOptions(fieldRoot, "", nil, serveOptions{
		ListenAddr: "127.0.0.1:8090",
		StateDir:   stateDir,
		Now:        nowFn,
	})

	doJSON := func(method, path string, payload any) *httptest.ResponseRecorder {
		t.Helper()
		var body io.Reader
		if payload != nil {
			raw, err := json.Marshal(payload)
			if err != nil {
				t.Fatal(err)
			}
			body = bytes.NewReader(raw)
		}
		req := httptest.NewRequest(method, path, body)
		if payload != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)
		return rec
	}

	// 1. Waypoints: empty list -> create -> reject invalid -> delete.
	if rec := doJSON(http.MethodGet, "/api/user/waypoints", nil); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"waypoints":[]`) {
		t.Fatalf("empty waypoints = %d %s", rec.Code, rec.Body.String())
	}

	wptRec := doJSON(http.MethodPost, "/api/user/waypoints", map[string]any{
		"name":  "Halfmoon Trailhead",
		"lat":   39.1932,
		"lon":   -106.3865,
		"notes": "Dispersed camp staging before Mount Elbert",
	})
	if wptRec.Code != http.StatusCreated {
		t.Fatalf("create waypoint = %d %s", wptRec.Code, wptRec.Body.String())
	}
	var createdWpt UserWaypoint
	if err := json.Unmarshal(wptRec.Body.Bytes(), &createdWpt); err != nil {
		t.Fatal(err)
	}
	if createdWpt.ID == "" || createdWpt.Name != "Halfmoon Trailhead" || createdWpt.Lat != 39.1932 {
		t.Fatalf("unexpected created waypoint: %+v", createdWpt)
	}

	// Zero coordinates (0, 0) are valid, while out-of-range or missing coordinates must fail with 422.
	if zeroRec := doJSON(http.MethodPost, "/api/user/waypoints", map[string]any{"name": "Origin", "lat": 0, "lon": 0}); zeroRec.Code != http.StatusCreated {
		t.Fatalf("expected (0,0) waypoint to succeed, got %d %s", zeroRec.Code, zeroRec.Body.String())
	}
	for _, bad := range []map[string]any{
		{"name": "", "lat": 39.2, "lon": -106.3},
		{"name": "NoLon", "lat": 39.2},
		{"name": "BadLat", "lat": 91.5, "lon": -106.3},
		{"name": "BadLon", "lat": 39.2, "lon": -185.0},
	} {
		if rec := doJSON(http.MethodPost, "/api/user/waypoints", bad); rec.Code != http.StatusUnprocessableEntity {
			t.Fatalf("expected 422 for %+v, got %d %s", bad, rec.Code, rec.Body.String())
		}
	}

	// Verify SQLite WAL mode is enabled on user.sqlite.
	dbURI := url.URL{Scheme: "file", Path: filepath.Join(stateDir, userDBFilename), RawQuery: "mode=ro"}
	rawDB, err := sql.Open("sqlite", dbURI.String())
	if err != nil {
		t.Fatal(err)
	}
	var journalMode string
	if err := rawDB.QueryRow(`PRAGMA journal_mode;`).Scan(&journalMode); err != nil {
		rawDB.Close()
		t.Fatal(err)
	}
	rawDB.Close()
	if !strings.EqualFold(journalMode, "wal") {
		t.Fatalf("expected user.sqlite journal_mode=wal, got %q", journalMode)
	}

	// 2. GPX Tracks: validate XML, compute bounds & point count, reject malformed GPX.
	gpxDoc := `<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1">
		<trk><name>Hagerman Pass</name><trkseg>
			<trkpt lat="39.2508" lon="-106.2925"/>
			<trkpt lat="39.2615" lon="-106.4820"/>
		</trkseg></trk>
		<wpt lat="39.2400" lon="-106.3500"/>
	</gpx>`
	trkRec := doJSON(http.MethodPost, "/api/user/tracks", map[string]any{"gpx": gpxDoc})
	if trkRec.Code != http.StatusCreated {
		t.Fatalf("create track = %d %s", trkRec.Code, trkRec.Body.String())
	}
	var createdTrk UserTrack
	if err := json.Unmarshal(trkRec.Body.Bytes(), &createdTrk); err != nil {
		t.Fatal(err)
	}
	if createdTrk.Name != "Hagerman Pass" || createdTrk.Points != 3 ||
		createdTrk.Bounds != ([4]float64{-106.482, 39.24, -106.2925, 39.2615}) {
		t.Fatalf("unexpected parsed GPX track: %+v", createdTrk)
	}

	for _, badGPX := range []string{
		`<gpx></gpx>`,
		`<gpx><trk></gpx>`,
		`<gpx><wpt lat="95.0" lon="-106.3"/></gpx>`,
		`<notgpx><wpt lat="39.2" lon="-106.3"/></notgpx>`,
	} {
		if rec := doJSON(http.MethodPost, "/api/user/tracks", map[string]any{"name": "Bad", "gpx": badGPX}); rec.Code != http.StatusUnprocessableEntity {
			t.Fatalf("expected 422 for invalid GPX %q, got %d", badGPX, rec.Code)
		}
	}

	// 3. Offline Documents: JSON base64 PDF + multipart/form-data Markdown + safe nosniff download + reject XSS HTML.
	pdfPayload := []byte("%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n")
	docRec := doJSON(http.MethodPost, "/api/user/documents", map[string]any{
		"title":       "San Isabel MVUM Legend",
		"filename":    "../../san-isabel\"\r\n.pdf",
		"contentType": "application/pdf",
		"data":        "data:application/pdf;base64," + base64.StdEncoding.EncodeToString(pdfPayload),
	})
	if docRec.Code != http.StatusCreated {
		t.Fatalf("upload PDF JSON = %d %s", docRec.Code, docRec.Body.String())
	}
	var createdPDF UserDocument
	if err := json.Unmarshal(docRec.Body.Bytes(), &createdPDF); err != nil {
		t.Fatal(err)
	}
	if createdPDF.Filename != "san-isabel.pdf" || createdPDF.Bytes != int64(len(pdfPayload)) {
		t.Fatalf("unexpected sanitized PDF metadata: %+v", createdPDF)
	}

	// Multipart upload of Markdown field checklist.
	var mpBuf bytes.Buffer
	mw := multipart.NewWriter(&mpBuf)
	_ = mw.WriteField("title", "Winter Recovery Checklist")
	partHdr := make(textproto.MIMEHeader)
	partHdr.Set("Content-Disposition", `form-data; name="file"; filename="recovery.md"`)
	partHdr.Set("Content-Type", "text/markdown")
	part, err := mw.CreatePart(partHdr)
	if err != nil {
		t.Fatal(err)
	}
	mdBytes := []byte("# Recovery Gear\n- Traction boards\n- Tire deflator\n")
	_, _ = part.Write(mdBytes)
	_ = mw.Close()

	mpReq := httptest.NewRequest(http.MethodPost, "/api/user/documents", &mpBuf)
	mpReq.Header.Set("Content-Type", mw.FormDataContentType())
	mpRec := httptest.NewRecorder()
	srv.ServeHTTP(mpRec, mpReq)
	if mpRec.Code != http.StatusCreated {
		t.Fatalf("multipart upload = %d %s", mpRec.Code, mpRec.Body.String())
	}

	// Reject HTML/SVG script payloads disguised as documents.
	if htmlRec := doJSON(http.MethodPost, "/api/user/documents", map[string]any{
		"filename":    "trap.html",
		"contentType": "text/html",
		"data":        base64.StdEncoding.EncodeToString([]byte("<script>alert(1)</script>")),
	}); htmlRec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("accepted HTML upload = %d, want 422", htmlRec.Code)
	}

	// Verify download headers and exact bytes.
	dlRec := httptest.NewRecorder()
	srv.ServeHTTP(dlRec, httptest.NewRequest(http.MethodGet, "/api/user/documents/"+createdPDF.ID+"/download", nil))
	if dlRec.Code != http.StatusOK ||
		dlRec.Header().Get("X-Content-Type-Options") != "nosniff" ||
		!strings.Contains(dlRec.Header().Get("Content-Disposition"), `attachment; filename="san-isabel.pdf"`) ||
		!bytes.Equal(dlRec.Body.Bytes(), pdfPayload) {
		t.Fatalf("unexpected download response: %d %v %q", dlRec.Code, dlRec.Header(), dlRec.Body.Bytes())
	}

	// 4. Field Advisories: dynamic UTC expiration evaluation!
	advRec := doJSON(http.MethodPost, "/api/user/advisories", map[string]any{
		"title":     "Independence Pass Seasonal Closure Watch",
		"source":    "CDOT Region 3",
		"body":      "High-elevation snow squalls forecast above 11,000 ft.",
		"issuedAt":  "2026-11-30T08:00:00Z",
		"expiresAt": "2026-11-30T18:00:00Z",
	})
	if advRec.Code != http.StatusCreated {
		t.Fatalf("create advisory = %d %s", advRec.Code, advRec.Body.String())
	}
	var initialAdv UserAdvisory
	if err := json.Unmarshal(advRec.Body.Bytes(), &initialAdv); err != nil {
		t.Fatal(err)
	}
	if initialAdv.Expired {
		t.Fatalf("advisory at 12:00Z expiring 18:00Z was marked expired: %+v", initialAdv)
	}

	// Advance clock past 18:00Z and verify GET /api/user/advisories dynamically marks expired=true.
	clockMu.Lock()
	currentTime = time.Date(2026, 11, 30, 18, 30, 0, 0, time.UTC)
	clockMu.Unlock()

	listAdvRec := doJSON(http.MethodGet, "/api/user/advisories", nil)
	if listAdvRec.Code != http.StatusOK {
		t.Fatalf("list advisories = %d %s", listAdvRec.Code, listAdvRec.Body.String())
	}
	var advEnvelope struct {
		Advisories []UserAdvisory `json:"advisories"`
	}
	if err := json.Unmarshal(listAdvRec.Body.Bytes(), &advEnvelope); err != nil {
		t.Fatal(err)
	}
	if len(advEnvelope.Advisories) != 1 || !advEnvelope.Advisories[0].Expired {
		t.Fatalf("expected advisory to dynamically become expired=true after 18:00Z, got %+v", advEnvelope.Advisories)
	}

	// 5. Delete endpoints return 204, and subsequent delete returns 404.
	for _, target := range []string{
		"/api/user/waypoints/" + createdWpt.ID,
		"/api/user/tracks/" + createdTrk.ID,
		"/api/user/documents/" + createdPDF.ID,
		"/api/user/advisories/" + initialAdv.ID,
	} {
		if del := doJSON(http.MethodDelete, target, nil); del.Code != http.StatusNoContent {
			t.Fatalf("DELETE %s = %d, want 204", target, del.Code)
		}
		if delAgain := doJSON(http.MethodDelete, target, nil); delAgain.Code != http.StatusNotFound {
			t.Fatalf("repeat DELETE %s = %d, want 404", target, delAgain.Code)
		}
	}
}

func TestUserDataIsolatedAcrossCollectionRollbackAndBackupRestore(t *testing.T) {
	ctx := context.Background()
	srcV1, basemapV1, _ := createTestFlatLibrary(t, "Backup v1", -1061_000_000)
	srcV2, basemapV2, _ := createTestFlatLibrary(t, "Backup v2", -1060_000_000)

	bundleV1 := filepath.Join(t.TempDir(), "v1")
	bundleV2 := filepath.Join(t.TempDir(), "v2")
	for _, spec := range []struct{ src, ver, out string }{{srcV1, "1.0.0", bundleV1}, {srcV2, "2.0.0", bundleV2}} {
		if _, err := buildCollectionFromLibrary(buildCollectionInput{
			FromLibrary: spec.src,
			OutDir:      spec.out,
			ID:          "leadville",
			Version:     spec.ver,
			Title:       "Backup " + spec.ver,
			Vintage:     "2026-11-30",
			Source:      "https://example.org/backup",
			License:     "ODbL-1.0",
			Attribution: "OSM",
		}); err != nil {
			t.Fatal(err)
		}
	}

	fieldRoot := t.TempDir()
	stateDir := filepath.Join(fieldRoot, "state")
	if _, err := stageCollection(fieldRoot, stateDir, bundleV1, "cli"); err != nil {
		t.Fatal(err)
	}
	if _, err := activateCollection(fieldRoot, stateDir, "leadville@1.0.0", "cli"); err != nil {
		t.Fatal(err)
	}

	store := newUserStore(stateDir)
	t.Cleanup(func() { _ = store.Close() })
	lat, lon := 39.2508, -106.2925
	wpt, err := store.createWaypoint(ctx, "Leadville Courthouse", &lat, &lon, "Resupply stop", "fuel")
	if err != nil {
		t.Fatal(err)
	}
	trk, err := store.createTrack(ctx, "Turquoise Lake Loop", `<gpx version="1.1"><trk><trkseg><trkpt lat="39.26" lon="-106.37"/><trkpt lat="39.28" lon="-106.39"/></trkseg></trk></gpx>`)
	if err != nil {
		t.Fatal(err)
	}
	doc, err := store.createDocument(ctx, "USFS Fire Order", "fire-order.pdf", "application/pdf", []byte("%PDF-1.4\nstage-1-restrictions\n"))
	if err != nil {
		t.Fatal(err)
	}
	adv, err := store.createAdvisory(ctx, "Stage 1 Fire Restrictions", "USFS Leadville RD", "Campfires in developed rings only.", "", "2026-12-15T00:00:00Z", time.Date(2026, 11, 30, 0, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}

	// Stage & activate v2, then roll back to v1 -> user.sqlite must stay completely untouched!
	if _, err := stageCollection(fieldRoot, stateDir, bundleV2, "cli"); err != nil {
		t.Fatal(err)
	}
	if _, err := activateCollection(fieldRoot, stateDir, "leadville@2.0.0", "cli"); err != nil {
		t.Fatal(err)
	}
	if inv, err := scan(fieldRoot); err != nil || !strings.Contains(inv.Entries[0].ID+inv.Entries[1].ID, basemapV2.ID) {
		t.Fatalf("expected v2 active, got %+v %v", inv, err)
	}
	if _, err := rollbackCollection(fieldRoot, stateDir, "cli"); err != nil {
		t.Fatal(err)
	}

	// Snapshot backup of user.sqlite + active collection into a clean restore directory, then boot a fresh server!
	backupDir := t.TempDir()
	snapshotDB := filepath.Join(backupDir, "user.sqlite")
	if err := store.snapshotUserDatabase(ctx, snapshotDB); err != nil {
		t.Fatalf("snapshotUserDatabase: %v", err)
	}
	activeSrc, err := resolveActiveLibrary(fieldRoot)
	if err != nil {
		t.Fatal(err)
	}
	if err := copyTreeForTest(activeSrc, filepath.Join(backupDir, "collection")); err != nil {
		t.Fatal(err)
	}

	restoredRoot := t.TempDir()
	restoredState := filepath.Join(t.TempDir(), "restored-state")
	if err := os.MkdirAll(restoredState, 0700); err != nil {
		t.Fatal(err)
	}
	if _, _, err := copyAndSyncFile(snapshotDB, filepath.Join(restoredState, userDBFilename)); err != nil {
		t.Fatal(err)
	}
	if _, err := stageCollection(restoredRoot, restoredState, filepath.Join(backupDir, "collection"), "cli"); err != nil {
		t.Fatal(err)
	}
	if _, err := activateCollection(restoredRoot, restoredState, "leadville@1.0.0", "cli"); err != nil {
		t.Fatal(err)
	}

	restoredSrv := handlerWithOptions(restoredRoot, "", nil, serveOptions{
		ListenAddr: "127.0.0.1:8090",
		StateDir:   restoredState,
		Now:        func() time.Time { return time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC) },
	})
	for _, check := range []struct {
		path   string
		needle string
	}{
		{"/api/library", basemapV1.ID},
		{"/api/user/waypoints", wpt.ID},
		{"/api/user/tracks", trk.ID},
		{"/api/user/documents", doc.ID},
		{"/api/user/documents/" + doc.ID + "/download", "stage-1-restrictions"},
		{"/api/user/advisories", adv.ID},
	} {
		rec := httptest.NewRecorder()
		restoredSrv.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, check.path, nil))
		if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), check.needle) {
			t.Fatalf("restored GET %s = %d %s, want %q", check.path, rec.Code, rec.Body.String(), check.needle)
		}
	}
}

func TestLongDocumentFilenameKeepsExtensionAndValidUTF8(t *testing.T) {
	srv := handlerWithOptions(t.TempDir(), "", nil, serveOptions{StateDir: t.TempDir()})
	body, err := json.Marshal(map[string]string{"filename": "x" + strings.Repeat("é", 90) + ".md", "text": "# Winch recovery"})
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/api/user/documents", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	var doc UserDocument
	if err := json.Unmarshal(rec.Body.Bytes(), &doc); err != nil || rec.Code != http.StatusCreated {
		t.Fatalf("upload = %d %s, %v", rec.Code, rec.Body, err)
	}
	if !strings.HasPrefix(doc.ContentType, "text/markdown") || !strings.HasSuffix(doc.Filename, "é.md") ||
		strings.ContainsRune(doc.Filename, '\uFFFD') || len(doc.Filename) > maxDocumentFilenameBytes {
		t.Fatalf("stored document = %+v", doc)
	}
}

func userDataJSON(t *testing.T, base, method, path string, in, out any) int {
	t.Helper()
	var body io.Reader
	if in != nil {
		raw, err := json.Marshal(in)
		if err != nil {
			t.Fatal(err)
		}
		body = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, base+path, body)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	if out != nil && resp.StatusCode < 300 {
		if err := json.Unmarshal(raw, out); err != nil {
			t.Fatalf("%s %s = %d %s: %v", method, path, resp.StatusCode, raw, err)
		}
	}
	return resp.StatusCode
}

func newUserDataServer(t *testing.T, stateDir string) string {
	t.Helper()
	server := httptest.NewServer(handlerWithOptions(t.TempDir(), "", nil, serveOptions{StateDir: stateDir}))
	t.Cleanup(server.Close)
	return server.URL
}

func TestConcurrentEditsOfDifferentFieldsAreAllKept(t *testing.T) {
	base := newUserDataServer(t, t.TempDir())
	for round := range 60 {
		var created UserWaypoint
		if code := userDataJSON(t, base, http.MethodPost, "/api/user/waypoints", map[string]any{"name": "old", "lat": 1, "lon": 2}, &created); code != http.StatusCreated {
			t.Fatalf("create = %d", code)
		}
		var wg sync.WaitGroup
		for _, patch := range []map[string]string{{"name": "new"}, {"notes": "dry"}, {"category": "water"}} {
			wg.Go(func() {
				if code := userDataJSON(t, base, http.MethodPatch, "/api/user/waypoints/"+created.ID, patch, nil); code != http.StatusOK {
					t.Errorf("patch %v = %d", patch, code)
				}
			})
		}
		wg.Wait()
		var list struct{ Waypoints []UserWaypoint }
		userDataJSON(t, base, http.MethodGet, "/api/user/waypoints", nil, &list)
		i := slices.IndexFunc(list.Waypoints, func(w UserWaypoint) bool { return w.ID == created.ID })
		if got := list.Waypoints[i]; got.Name != "new" || got.Notes != "dry" || got.Category != "water" {
			t.Fatalf("round %d lost an edit: %+v", round, got)
		}
	}
}

func TestSettingsSurviveAnInterruptedQuery(t *testing.T) {
	store := newUserStore(t.TempDir())
	t.Cleanup(func() { _ = store.Close() })
	db, err := store.openWritable(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
	defer cancel()
	var n int
	err = db.QueryRowContext(ctx, `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c) SELECT COUNT(*) FROM c`).Scan(&n)
	if err == nil {
		t.Fatal("endless query was not interrupted")
	}
	for pragma, want := range map[string]string{"busy_timeout": "5000", "journal_mode": "wal", "synchronous": "2", "foreign_keys": "1"} {
		var got string
		if err := db.QueryRow("PRAGMA " + pragma).Scan(&got); err != nil || got != want {
			t.Errorf("%s = %q, %v after an interrupted query, want %q", pragma, got, err, want)
		}
	}
}

func TestLimitsCountCharactersAndFilenamesKeepTheirMarks(t *testing.T) {
	base := newUserDataServer(t, t.TempDir())
	name, notes := strings.Repeat("山", 200), strings.Repeat("水", 4000)
	var created UserWaypoint
	if code := userDataJSON(t, base, http.MethodPost, "/api/user/waypoints", map[string]any{"name": name, "notes": notes, "lat": 1, "lon": 2}, &created); code != http.StatusCreated || created.Name != name || created.Notes != notes {
		t.Fatalf("waypoint at the character limit = %d", code)
	}
	if code := userDataJSON(t, base, http.MethodPatch, "/api/user/waypoints/"+created.ID, map[string]any{"name": name, "notes": notes}, nil); code != http.StatusOK {
		t.Fatalf("patch at the character limit = %d", code)
	}
	if code := userDataJSON(t, base, http.MethodPost, "/api/user/waypoints", map[string]any{"name": name + "x", "lat": 1, "lon": 2}, nil); code != http.StatusUnprocessableEntity {
		t.Fatalf("name over the limit = %d, want 422", code)
	}
	for _, filename := range []string{"हिन्दी.txt", "Cafe\u0301.txt"} { // macOS sends accents as separate marks.
		var doc UserDocument
		if code := userDataJSON(t, base, http.MethodPost, "/api/user/documents", map[string]any{"filename": filename, "title": name, "text": "x"}, &doc); code != http.StatusCreated || doc.Filename != filename {
			t.Errorf("filename %q = %d, stored as %q", filename, code, doc.Filename)
		}
	}
}

func TestAdvisoryExpiryWithoutAUTCFormIsRejected(t *testing.T) {
	base := newUserDataServer(t, t.TempDir())
	advisory := map[string]any{"title": "Bridge out", "source": "County", "body": "Closed", "expiresAt": "9999-12-31T23:59:59-08:00"}
	// Stored in UTC this is year 10000, which reads back as already expired.
	if code := userDataJSON(t, base, http.MethodPost, "/api/user/advisories", advisory, nil); code != http.StatusUnprocessableEntity {
		t.Fatalf("expiry past year 9999 in UTC = %d, want 422", code)
	}
	advisory["expiresAt"] = "9999-12-31T23:59:59Z"
	if code := userDataJSON(t, base, http.MethodPost, "/api/user/advisories", advisory, nil); code != http.StatusCreated {
		t.Fatalf("latest expiry = %d", code)
	}
	var list struct{ Advisories []UserAdvisory }
	userDataJSON(t, base, http.MethodGet, "/api/user/advisories", nil, &list)
	if len(list.Advisories) != 1 || list.Advisories[0].Expired {
		t.Fatalf("advisories = %+v", list.Advisories)
	}
}

func TestGPXDeclaringAnotherEncodingIsSavedAsUTF8(t *testing.T) {
	base := newUserDataServer(t, t.TempDir())
	const body = `<gpx version="1.1"><trk><name>Zinalé</name><trkseg><trkpt lat="46" lon="7"/></trkseg></trk></gpx>`
	for _, declaration := range []string{`<?xml version="1.0" encoding="ISO-8859-1"?>`, "\ufeff<?xml version='1.0' encoding='UTF-16' standalone='no'?>"} {
		var track UserTrack
		if code := userDataJSON(t, base, http.MethodPost, "/api/user/tracks", map[string]string{"gpx": declaration + body}, &track); code != http.StatusCreated {
			t.Fatalf("%s = %d", declaration, code)
		}
		if track.Name != "Zinalé" || !strings.Contains(track.GPX, "UTF-8") || !strings.HasSuffix(track.GPX, body) {
			t.Fatalf("%s saved as %q: %s", declaration, track.Name, track.GPX)
		}
	}
	const untouched = `<?xml version="1.0" encoding="utf-8"?>` + body
	var track UserTrack
	if userDataJSON(t, base, http.MethodPost, "/api/user/tracks", map[string]string{"gpx": untouched}, &track); track.GPX != untouched {
		t.Fatalf("UTF-8 document was rewritten: %s", track.GPX)
	}
}

func TestGPXExportKeepsTracksWithUnreadableElevation(t *testing.T) {
	base := newUserDataServer(t, t.TempDir())
	const gpx = `<gpx version="1.1"><trk><name>Ridge</name><trkseg>` +
		`<trkpt lat="1" lon="2"><ele>--</ele><time>2026-01-01T00:00:00.250Z</time></trkpt>` +
		`<trkpt lat="1" lon="3"><ele></ele><time> 2026-01-01T00:00:00.750Z </time></trkpt>` +
		`<trkpt lat="1" lon="4"><ele>NaN</ele></trkpt>` +
		`<trkpt lat="1" lon="5"><ele> 12.5 </ele></trkpt></trkseg></trk></gpx>`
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
	if err := xml.Unmarshal(exported, &doc); err != nil || len(doc.Tracks) != 1 {
		t.Fatalf("export lost the track (%v): %s", err, exported)
	}
	var got []string
	for _, p := range doc.Tracks[0].Segments[0].Points {
		got = append(got, p.Ele+"|"+p.Time)
	}
	if want := []string{"|2026-01-01T00:00:00.25Z", "|2026-01-01T00:00:00.75Z", "|", "12.5|"}; !slices.Equal(got, want) {
		t.Fatalf("elevation|time = %q, want %q", got, want)
	}
}

func TestRestoredBackupHoldsAcknowledgedWritesAndNoFailedJob(t *testing.T) {
	library, state, restored := t.TempDir(), t.TempDir(), t.TempDir()
	bin := buildTestBinary(t, "")
	rig := startServeProcess(t, bin, library, state)
	var acknowledged []string
	for i := range 20 {
		var w UserWaypoint
		if code := userDataJSON(t, rig.base, http.MethodPost, "/api/user/waypoints", map[string]any{"name": strconv.Itoa(i), "lat": 1, "lon": 2}, &w); code != http.StatusCreated {
			t.Fatalf("save = %d", code)
		}
		acknowledged = append(acknowledged, w.ID)
	}
	stop := make(chan struct{})
	var writer sync.WaitGroup
	writer.Go(func() {
		for {
			select {
			case <-stop:
				return
			default:
				userDataJSON(t, rig.base, http.MethodPost, "/api/user/waypoints", map[string]any{"name": "during", "lat": 1, "lon": 2}, nil)
			}
		}
	})
	var first, second BackupResult
	codes := []int{rig.operator(t, http.MethodPost, "/api/operator/backup", &first), rig.operator(t, http.MethodPost, "/api/operator/backup", &second)}
	close(stop)
	writer.Wait()
	if !slices.Equal(codes, []int{http.StatusOK, http.StatusOK}) {
		t.Fatalf("backups = %v", codes)
	}

	archive := filepath.Join(state, filepath.FromSlash(second.Path))
	if out, err := exec.Command("tar", "-C", restored, "-xzf", archive).CombinedOutput(); err != nil {
		t.Fatalf("extract: %v %s", err, out)
	}
	raw, err := os.ReadFile(filepath.Join(restored, "manifest.json"))
	if err != nil {
		t.Fatal(err)
	}
	var manifest backupManifest
	if err := json.Unmarshal(raw, &manifest); err != nil || len(manifest.Files) != 2 {
		t.Fatalf("manifest %s: %v", raw, err)
	}
	for _, file := range manifest.Files {
		if digest, size, err := hashFile(filepath.Join(restored, file.Name)); err != nil || digest != file.SHA256 || size != file.Bytes {
			t.Fatalf("%s does not match its manifest entry: %v", file.Name, err)
		}
	}

	replacement := startServeProcess(t, bin, library, restored)
	var list struct{ Waypoints []UserWaypoint }
	userDataJSON(t, replacement.base, http.MethodGet, "/api/user/waypoints", nil, &list)
	for _, id := range acknowledged {
		if !slices.ContainsFunc(list.Waypoints, func(w UserWaypoint) bool { return w.ID == id }) {
			t.Fatalf("restored rig is missing %s", id)
		}
	}
	jobs, err := readJobRecords(restored)
	if err != nil || len(jobs) != 1 || jobs[0].Status != "succeeded" {
		t.Fatalf("restored jobs = %+v, %v, want only the earlier finished backup", jobs, err)
	}
}
