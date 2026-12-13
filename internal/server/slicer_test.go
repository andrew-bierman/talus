package server

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"talus/internal/places"
)

func setupRegionalLibraryWithMultiPlacePack(t *testing.T) (string, *packShare, entry, string) {
	t.Helper()
	ctx := context.Background()
	root := t.TempDir()
	regionBounds := [4]float64{-107.00, 38.80, -105.80, 39.60}

	basemapFile := buildSyntheticPMTiles(t, "central-rockies.pmtiles", 1, 0, 14, regionBounds, map[string]any{
		"name":          "Central Rockies Vector",
		"type":          "baselayer",
		"date":          "2026-11-30",
		"vector_layers": []map[string]any{{"id": "earth"}, {"id": "roads"}},
	})
	basemap, err := importArchive(root, basemapFile, entry{
		Title:       "Central Rockies",
		Source:      "https://build.protomaps.com/20261130.pmtiles",
		Attribution: "OpenStreetMap · Protomaps",
		License:     "ODbL-1.0",
	}, "")
	if err != nil {
		t.Fatal(err)
	}

	poisPath := filepath.Join(t.TempDir(), "pois.geojson")
	poisGeoJSON := `{"type":"FeatureCollection","features":[
		{"type":"Feature","geometry":{"type":"Point","coordinates":[-106.2925,39.2508]},"properties":{"name":"Leadville Plaza","place":"town"}},
		{"type":"Feature","geometry":{"type":"Point","coordinates":[-106.1850,39.2790]},"properties":{"name":"Mosquito Pass Summit","natural":"saddle"}},
		{"type":"Feature","geometry":{"type":"Point","coordinates":[-106.8500,38.9500]},"properties":{"name":"Taylor Park Outpost","tourism":"camp_site"}},
		{"type":"Feature","geometry":{"type":"Point","coordinates":[-105.9200,39.5000]},"properties":{"name":"Breckenridge Station","place":"town"}}
	]}`
	if err := os.WriteFile(poisPath, []byte(poisGeoJSON), 0600); err != nil {
		t.Fatal(err)
	}

	fullPackDir := filepath.Join(t.TempDir(), "full-region-pack")
	pm := packManifest{Version: 1}
	pm.Places.Source = "https://download.geofabrik.de/north-america/us/colorado.html"
	pm.Places.License = "ODbL-1.0"
	pm.Places.Attribution = "OpenStreetMap contributors"
	if err := buildPack(ctx, root, basemap.ID, poisPath, fullPackDir, &pm); err != nil {
		t.Fatal(err)
	}
	share, err := openPackShare(fullPackDir)
	if err != nil {
		t.Fatal(err)
	}
	return root, share, basemap, filepath.Join(fullPackDir, packSearch)
}

func TestPackSliceCLIBBoxGPXAndRTreePlaceSubsetting(t *testing.T) {
	t.Setenv("TALUS_SLICE_NO_PMTILES_CLI", "1")
	ctx := context.Background()
	root, _, basemap, regionalSearchDB := setupRegionalLibraryWithMultiPlacePack(t)

	// 1. Slice tight Leadville/Mosquito Pass bbox [-106.35, 39.20, -106.15, 39.32] via CLI.
	slicedDir := filepath.Join(t.TempDir(), "leadville-mosquito-pack")
	if err := run([]string{
		"pack", "slice",
		"-library", root,
		"-archive", basemap.ID,
		"-bbox", "-106.35,39.20,-106.15,39.32",
		"-places", regionalSearchDB,
		"-name", "Mosquito Corridor",
		"-out", slicedDir,
	}); err != nil {
		t.Fatalf("cli pack slice bbox: %v", err)
	}
	if err := verifyPack(slicedDir); err != nil {
		t.Fatalf("verify sliced pack: %v", err)
	}
	manifest, err := readPackManifest(slicedDir)
	if err != nil {
		t.Fatal(err)
	}
	if manifest.Places.Count != 2 {
		t.Fatalf("expected exactly 2 in-bbox places (Leadville Plaza + Mosquito Pass Summit), got %d", manifest.Places.Count)
	}

	slicedDB := filepath.Join(slicedDir, packSearch)
	hitsLeadville, err := places.Find(ctx, slicedDB, "Leadville", nil)
	if err != nil || len(hitsLeadville) != 1 {
		t.Fatalf("expected Leadville in sliced search.sqlite, got %+v, %v", hitsLeadville, err)
	}
	// Out-of-bbox places (Taylor Park & Breckenridge) MUST NOT leak into the sliced search.sqlite!
	for _, excluded := range []string{"Taylor", "Breckenridge"} {
		leaked, err := places.Find(ctx, slicedDB, excluded, nil)
		if err != nil {
			t.Fatal(err)
		}
		if len(leaked) != 0 {
			t.Fatalf("out-of-bbox place %q leaked into sliced search.sqlite: %+v", excluded, leaked)
		}
	}

	// 2. Slice buffered GPX corridor via CLI (-gpx + -buffer-km 4).
	gpxFile := filepath.Join(t.TempDir(), "mosquito.gpx")
	gpxPayload := `<gpx version="1.1"><trk><name>Mosquito Pass Track</name><trkseg>
		<trkpt lat="39.2508" lon="-106.2925"/>
		<trkpt lat="39.2790" lon="-106.1850"/>
	</trkseg></trk></gpx>`
	if err := os.WriteFile(gpxFile, []byte(gpxPayload), 0600); err != nil {
		t.Fatal(err)
	}
	gpxSliceDir := filepath.Join(t.TempDir(), "gpx-corridor")
	if err := run([]string{
		"pack", "slice",
		"-library", root,
		"-gpx", gpxFile,
		"-buffer-km", "4",
		"-places", regionalSearchDB,
		"-out", gpxSliceDir,
	}); err != nil {
		t.Fatalf("cli pack slice gpx: %v", err)
	}
	gpxMan, err := readPackManifest(gpxSliceDir)
	if err != nil {
		t.Fatal(err)
	}
	if gpxMan.Map.Title != "Mosquito Pass Track" || gpxMan.Places.Count != 2 {
		t.Fatalf("unexpected GPX corridor manifest: %+v", gpxMan)
	}

	// 3. Disjoint bbox via CLI must fail.
	disjointOut := filepath.Join(t.TempDir(), "disjoint")
	if err := run([]string{
		"pack", "slice",
		"-library", root,
		"-bbox", "-110.50,38.40,-109.40,38.80",
		"-out", disjointOut,
	}); err == nil {
		t.Fatal("disjoint CLI pack slice succeeded")
	}
}

func TestPacksAPISliceListRangeServeAndResumableFetch(t *testing.T) {
	t.Setenv("TALUS_SLICE_NO_PMTILES_CLI", "1")
	ctx := context.Background()
	root, share, _, _ := setupRegionalLibraryWithMultiPlacePack(t)
	stateDir := filepath.Join(t.TempDir(), "state")

	// Unconfigured operator token allows local explorer pack slicing cleanly.
	srvHandler := handlerWithOptions(root, "", map[string]string{"PACK": "/trip-pack/manifest.json"}, serveOptions{
		ListenAddr: "127.0.0.1:8090",
		StateDir:   stateDir,
	}, withPackShare(share))
	srvHandler = share.wrap(srvHandler)
	httpSrv := httptest.NewServer(srvHandler)
	defer httpSrv.Close()

	postSlice := func(payload map[string]any) *httptest.ResponseRecorder {
		t.Helper()
		raw, _ := json.Marshal(payload)
		req := httptest.NewRequest(http.MethodPost, "/api/packs/slice", bytes.NewReader(raw))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		srvHandler.ServeHTTP(rec, req)
		return rec
	}

	// 1. Disjoint bbox (Moab vs Central Rockies) must return 422 Unprocessable Entity!
	disjointRec := postSlice(map[string]any{
		"name": "Moab Out of Coverage",
		"bbox": []float64{-109.95, 38.30, -109.15, 38.90},
	})
	if disjointRec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("disjoint POST /api/packs/slice = %d %s, want 422", disjointRec.Code, disjointRec.Body.String())
	}

	// 2. Valid bbox slice -> 201 Created, subsets to 2 places, listed in GET /api/packs.
	okRec := postSlice(map[string]any{
		"name": "Mosquito Pass Slice",
		"bbox": []float64{-106.35, 39.20, -106.15, 39.32},
	})
	if okRec.Code != http.StatusCreated {
		t.Fatalf("valid POST /api/packs/slice = %d %s, want 201", okRec.Code, okRec.Body.String())
	}
	var created PackSummary
	if err := json.Unmarshal(okRec.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	if created.PlaceCount != 2 || !strings.HasPrefix(created.ManifestURL, "/packs/") {
		t.Fatalf("unexpected created PackSummary: %+v", created)
	}

	listRec := httptest.NewRecorder()
	srvHandler.ServeHTTP(listRec, httptest.NewRequest(http.MethodGet, "/api/packs", nil))
	if listRec.Code != http.StatusOK || !strings.Contains(listRec.Body.String(), created.ID) || !strings.Contains(listRec.Body.String(), "/trip-pack/manifest.json") {
		t.Fatalf("GET /api/packs = %d %s", listRec.Code, listRec.Body.String())
	}

	// 3. Verify HTTP 206 Range read + full resumable `fetchPack` against /packs/{id}/manifest.json!
	rangeReq := httptest.NewRequest(http.MethodGet, "/packs/"+created.ID+"/map.pmtiles", nil)
	rangeReq.Header.Set("Range", "bytes=0-15")
	rangeRec := httptest.NewRecorder()
	srvHandler.ServeHTTP(rangeRec, rangeReq)
	if rangeRec.Code != http.StatusPartialContent || rangeRec.Body.Len() != 16 {
		t.Fatalf("Range GET /packs/%s/map.pmtiles = %d (%d bytes)", created.ID, rangeRec.Code, rangeRec.Body.Len())
	}

	fetchedOut := filepath.Join(t.TempDir(), "downloaded-slice")
	if err := fetchPack(ctx, httpSrv.URL+created.ManifestURL, fetchedOut); err != nil {
		t.Fatalf("fetchPack from sliced pack route: %v", err)
	}
	if err := verifyPack(fetchedOut); err != nil {
		t.Fatalf("verifyPack downloaded slice: %v", err)
	}

	// 4. Reject traversal & disallowed filenames on /packs/{id}/{file}.
	for _, bad := range []string{
		"/packs/" + created.ID + "/secret.txt",
		"/packs/..%2Fsecret/manifest.json",
	} {
		rec := httptest.NewRecorder()
		srvHandler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, bad, nil))
		if rec.Code != http.StatusNotFound {
			t.Fatalf("expected 404 for %s, got %d", bad, rec.Code)
		}
	}

	// 5. When TALUS_OPERATOR_TOKEN IS configured, POST /api/packs/slice enforces token auth.
	lockedSrv := handlerWithOptions(root, "", nil, serveOptions{
		ListenAddr:    "127.0.0.1:8090",
		StateDir:      stateDir,
		OperatorToken: "locked-appliance-token",
	})
	rawBody, _ := json.Marshal(map[string]any{"name": "Unauthorized Slice", "bbox": []float64{-106.35, 39.20, -106.15, 39.32}})
	unauthRec := httptest.NewRecorder()
	lockedSrv.ServeHTTP(unauthRec, httptest.NewRequest(http.MethodPost, "/api/packs/slice", bytes.NewReader(rawBody)))
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated slice on token-locked server = %d, want 401", unauthRec.Code)
	}
}
