package server

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/binary"
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func buildSyntheticPMTiles(t *testing.T, name string, tileType byte, minZoom, maxZoom byte, bounds [4]float64, metadata map[string]any) string {
	t.Helper()
	rawMeta, err := json.Marshal(metadata)
	if err != nil {
		t.Fatal(err)
	}
	var gzBuf bytes.Buffer
	gz := gzip.NewWriter(&gzBuf)
	if _, err := gz.Write(rawMeta); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	compressedMeta := gzBuf.Bytes()

	header := make([]byte, 127)
	copy(header, "PMTiles\x03")
	binary.LittleEndian.PutUint64(header[24:32], 127)
	binary.LittleEndian.PutUint64(header[32:40], uint64(len(compressedMeta)))
	header[97] = 2 // gzip internal compression
	header[98] = 2
	header[99] = tileType
	header[100] = minZoom
	header[101] = maxZoom
	for i, deg := range bounds {
		binary.LittleEndian.PutUint32(header[102+i*4:], uint32(int32(math.Round(deg*1e7))))
	}

	archiveBytes := append(header, compressedMeta...)
	path := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(path, archiveBytes, 0644); err != nil {
		t.Fatal(err)
	}
	return path
}

func encodePolyline6(coords [][2]float64) string {
	var out strings.Builder
	var prevLat, prevLon int64
	writeVarint := func(delta int64) {
		v := uint64(delta << 1)
		if delta < 0 {
			v = ^v
		}
		for v >= 0x20 {
			out.WriteByte(byte((0x20 | (v & 0x1f)) + 63))
			v >>= 5
		}
		out.WriteByte(byte(v + 63))
	}
	for _, pt := range coords {
		lat := int64(math.Round(pt[1] * 1e6))
		lon := int64(math.Round(pt[0] * 1e6))
		writeVarint(lat - prevLat)
		writeVarint(lon - prevLon)
		prevLat = lat
		prevLon = lon
	}
	return out.String()
}

func setupPilotStyleLibraryAndPack(t *testing.T) (string, *packShare, entry) {
	t.Helper()
	ctx := context.Background()
	root := t.TempDir()
	bounds := [4]float64{-106.55, 39.13, -106.14, 39.40}

	basemapPath := buildSyntheticPMTiles(t, "leadville.pmtiles", 1, 0, 14, bounds, map[string]any{
		"name":                                    "Protomaps Basemap",
		"type":                                    "baselayer",
		"planetiler:osm:osmosisreplicationtime":   "2026-11-29T04:00:00Z",
		"vector_layers":                           []map[string]any{{"id": "roads"}},
	})
	hillshadePath := buildSyntheticPMTiles(t, "hillshade.pmtiles", 2, 9, 12, bounds, map[string]any{
		"name":        "Leadville hillshade",
		"description": "hillshade",
		"type":        "overlay",
	})
	aerialPath := buildSyntheticPMTiles(t, "aerial.pmtiles", 3, 9, 13, bounds, map[string]any{
		"name":        "Leadville aerial imagery",
		"description": "aerial",
		"type":        "overlay",
	})

	basemap, err := importArchive(root, basemapPath, entry{
		Title:       "Leadville, Colorado",
		Source:      "https://build.protomaps.com/20261129.pmtiles",
		Attribution: "© OpenStreetMap contributors · Protomaps",
		License:     "ODbL-1.0",
	}, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := importArchive(root, hillshadePath, entry{
		Title:       "Leadville hillshade",
		Source:      "https://www.usgs.gov/3d-elevation-program/about-3dep-products-services",
		Attribution: "U.S. Geological Survey · 3D Elevation Program",
		License:     "U.S. public domain",
	}, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := importArchive(root, aerialPath, entry{
		Title:       "Leadville aerial imagery",
		Source:      "https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer",
		Attribution: "USDA, USGS The National Map: Orthoimagery",
		License:     "See publisher metadata",
	}, ""); err != nil {
		t.Fatal(err)
	}

	blmPath := filepath.Join(t.TempDir(), "land.geojson")
	if err := os.WriteFile(blmPath, []byte(`{"type":"FeatureCollection","features":[{"type":"Feature","properties":{"adm_manage":"BLM"},"geometry":{"type":"Polygon","coordinates":[[[-106.5,39.2],[-106.3,39.2],[-106.3,39.35],[-106.5,39.35],[-106.5,39.2]]]}}]}`), 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := importArchive(root, blmPath, entry{
		Title:       "BLM surface management",
		Source:      "https://gis.blm.gov/coarcgis/rest/services/lands/BLM_Colorado_Surface_Management_Agency/FeatureServer/1",
		Attribution: "U.S. Bureau of Land Management",
		License:     "See publisher metadata",
	}, ""); err != nil {
		t.Fatal(err)
	}

	mvumPath := filepath.Join(t.TempDir(), "mvum.geojson")
	if err := os.WriteFile(mvumPath, []byte(`{"type":"FeatureCollection","features":[{"type":"Feature","properties":{"name":"HALFMOON CREEK","seasonal":"seasonal","highclearancevehicle_datesopen":"07/01-11/30"},"geometry":{"type":"LineString","coordinates":[[-106.45,39.18],[-106.38,39.22]]}}]}`), 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := importArchive(root, mvumPath, entry{
		Title:       "USFS motor vehicle use roads",
		Source:      "https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_MVUM_02/MapServer/1",
		Attribution: "U.S. Forest Service",
		License:     "See publisher metadata",
	}, ""); err != nil {
		t.Fatal(err)
	}

	poisPath := filepath.Join(t.TempDir(), "pois.geojson")
	pois := `{"type":"FeatureCollection","features":[
		{"type":"Feature","geometry":{"type":"Point","coordinates":[-106.2925,39.2508]},"properties":{"name":"Leadville Ranger Station","amenity":"ranger_station"}},
		{"type":"Feature","geometry":{"type":"Point","coordinates":[-106.4250,39.1605]},"properties":{"name":"Halfmoon West Campground","tourism":"camp_site"}},
		{"type":"Feature","geometry":{"type":"Point","coordinates":[-106.3850,39.0800]},"properties":{"name":"Outside Pack Bounds","tourism":"viewpoint"}}
	]}`
	if err := os.WriteFile(poisPath, []byte(pois), 0600); err != nil {
		t.Fatal(err)
	}
	packDir := filepath.Join(t.TempDir(), "leadville-trip")
	manifest := packManifest{Version: 1}
	manifest.Places.Source = "https://download.geofabrik.de/north-america/us/colorado.html"
	manifest.Places.License = "ODbL-1.0"
	manifest.Places.Attribution = "© OpenStreetMap contributors"
	if err := buildPack(ctx, root, basemap.ID, poisPath, packDir, &manifest); err != nil {
		t.Fatal(err)
	}
	share, err := openPackShare(packDir)
	if err != nil {
		t.Fatal(err)
	}
	return root, share, basemap
}

func TestRasterAndOverlayMetadataEnrichment(t *testing.T) {
	root, _, basemap := setupPilotStyleLibraryAndPack(t)
	inv, err := scan(root)
	if err != nil || len(inv.Entries) != 5 {
		t.Fatalf("scan = %d entries, err=%v", len(inv.Entries), err)
	}

	byRole := map[string]entry{}
	for _, item := range inv.Entries {
		byRole[item.Role] = item
	}
	if got := byRole["basemap"]; got.TileType != "mvt" || got.Vintage != "2026-11-29" || got.MaxZoom != 14 {
		t.Fatalf("unexpected basemap metadata: %+v", got)
	}
	if got := byRole["terrain"]; got.TileType != "png" || got.MinZoom != 9 || got.MaxZoom != 12 || got.Vintage == "" || got.AccessNote == "" {
		t.Fatalf("unexpected terrain metadata: %+v", got)
	}
	if got := byRole["imagery"]; got.TileType != "jpeg" || got.MinZoom != 9 || got.MaxZoom != 13 || !strings.Contains(got.Vintage, "2017–2021") || got.AccessNote == "" {
		t.Fatalf("unexpected imagery metadata: %+v", got)
	}
	if got := byRole["land-management"]; got.Format != "geojson" || got.AccessNote == "" {
		t.Fatalf("unexpected BLM metadata: %+v", got)
	}
	if got := byRole["mvum"]; got.Format != "geojson" || !strings.Contains(got.AccessNote, "seasonal") {
		t.Fatalf("unexpected MVUM metadata: %+v", got)
	}

	// Simulate a legacy manifest written before role/tileType/vintage fields existed.
	legacy := entry{
		ID:          basemap.ID,
		Title:       basemap.Title,
		Source:      basemap.Source,
		Attribution: basemap.Attribution,
		License:     basemap.License,
		Bytes:       basemap.Bytes,
		SHA256:      basemap.SHA256,
		Bounds:      basemap.Bounds,
	}
	legacyBytes, err := json.Marshal(legacy)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, basemap.ID, "manifest.json"), legacyBytes, 0644); err != nil {
		t.Fatal(err)
	}
	rescan, err := scan(root)
	if err != nil {
		t.Fatal(err)
	}
	var enriched entry
	for _, item := range rescan.Entries {
		if item.ID == basemap.ID {
			enriched = item
		}
	}
	if enriched.Role != "basemap" || enriched.TileType != "mvt" || enriched.Vintage != "2026-11-29" {
		t.Fatalf("legacy manifest was not enriched on scan: %+v", enriched)
	}

	if err := run([]string{"import", "-library", t.TempDir(), "-title", "Bad", "-source", "https://example.org", "-attribution", "Ex", "-license", "CC0", "-role", "invalid-role", filepath.Join(root, basemap.ID, "archive.pmtiles")}); err == nil {
		t.Fatal("accepted unsupported -role flag")
	}
}

func TestElevationDEMRoleImportCapabilitiesAndAutoInference(t *testing.T) {
	root := t.TempDir()
	bounds := [4]float64{168.35, -45.25, 169.10, -44.80}

	basemapPath := buildSyntheticPMTiles(t, "qnz-basemap.pmtiles", 1, 0, 14, bounds, map[string]any{
		"name":          "Queenstown Basemap",
		"vector_layers": []map[string]any{{"id": "earth"}, {"id": "roads"}},
	})
	hillshadePath := buildSyntheticPMTiles(t, "qnz-hillshade.pmtiles", 2, 9, 12, bounds, map[string]any{
		"name": "Queenstown Terrarium Hillshade",
		"type": "overlay",
	})
	demPath := buildSyntheticPMTiles(t, "qnz-elevation-dem.pmtiles", 2, 9, 11, bounds, map[string]any{
		"name":     "Queenstown 3D Elevation DEM",
		"encoding": "terrarium",
		"tileSize": 256,
		"type":     "overlay",
	})
	contoursPath := buildSyntheticPMTiles(t, "qnz-contours.pmtiles", 1, 9, 14, bounds, map[string]any{
		"name":          "Queenstown Contours (20 m)",
		"vector_layers": []map[string]any{{"id": "contours"}},
	})

	if _, err := importArchive(root, basemapPath, entry{
		Role:        "basemap",
		Title:       "Queenstown Basemap",
		Source:      "https://build.protomaps.com/20261212.pmtiles",
		Attribution: "© OpenStreetMap contributors · Protomaps",
		License:     "ODbL-1.0",
	}, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := importArchive(root, hillshadePath, entry{
		Role:        "terrain",
		Title:       "Queenstown Terrarium Hillshade",
		Source:      "https://registry.opendata.aws/terrain-tiles/",
		Attribution: "AWS Mapzen Terrarium",
		License:     "ODbL-1.0 / Public Domain",
	}, ""); err != nil {
		t.Fatal(err)
	}
	demEntry, err := importArchive(root, demPath, entry{
		Role:        "elevation-dem",
		Title:       "Queenstown 3D Elevation DEM",
		Source:      "https://registry.opendata.aws/terrain-tiles/",
		Attribution: "AWS Mapzen Terrarium",
		License:     "ODbL-1.0 / Public Domain",
	}, "")
	if err != nil {
		t.Fatalf("import elevation-dem failed: %v", err)
	}
	if demEntry.Role != "elevation-dem" || demEntry.TileType != "png" || demEntry.MinZoom != 9 || demEntry.MaxZoom != 11 || demEntry.AccessNote == "" {
		t.Fatalf("unexpected imported elevation-dem metadata: %+v", demEntry)
	}
	if _, err := importArchive(root, contoursPath, entry{
		Role:        "contours",
		Title:       "Queenstown Contours (20 m)",
		Source:      "https://registry.opendata.aws/terrain-tiles/",
		Attribution: "AWS Mapzen Terrarium",
		License:     "ODbL-1.0 / Public Domain",
	}, ""); err != nil {
		t.Fatal(err)
	}

	if err := verify(root); err != nil {
		t.Fatalf("verify library with elevation-dem failed: %v", err)
	}

	// Verify /api/capabilities surfaces elevation-dem inside Terrain capability alongside hillshade & contours without polluting Basemap.
	srv := handler(root, "", nil)
	capRec := httptest.NewRecorder()
	srv.ServeHTTP(capRec, httptest.NewRequest(http.MethodGet, "/api/capabilities", nil))
	if capRec.Code != http.StatusOK {
		t.Fatalf("GET /api/capabilities = %d: %s", capRec.Code, capRec.Body.String())
	}
	var caps capabilitiesBody
	if err := json.Unmarshal(capRec.Body.Bytes(), &caps); err != nil {
		t.Fatal(err)
	}
	if !caps.Basemap.Available || caps.Basemap.Count != 1 {
		t.Fatalf("expected 1 basemap archive, got %+v", caps.Basemap)
	}
	if !caps.Terrain.Available || caps.Terrain.State != "ready" || caps.Terrain.Count != 3 {
		t.Fatalf("expected 3 terrain archives (terrain, elevation-dem, contours), got %+v", caps.Terrain)
	}
	for _, wantRole := range []string{"terrain", "elevation-dem", "contours"} {
		found := false
		for _, r := range caps.Terrain.Roles {
			if r == wantRole {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("expected terrain capability roles %v to include %q", caps.Terrain.Roles, wantRole)
		}
	}

	// Also verify auto-inference when importing an unlabelled Terrarium RGB elevation-dem PMTiles archive.
	autoRoot := t.TempDir()
	autoDEMPath := buildSyntheticPMTiles(t, "auto-dem.pmtiles", 2, 9, 11, bounds, map[string]any{
		"name":        "Terrarium RGB elevation-dem",
		"description": "raster-dem 256x256",
	})
	autoImported, err := importArchive(autoRoot, autoDEMPath, entry{
		Title:       "Queenstown Terrarium RGB elevation-dem",
		Source:      "https://registry.opendata.aws/terrain-tiles/",
		Attribution: "AWS Mapzen Terrarium",
		License:     "ODbL-1.0 / Public Domain",
	}, "")
	if err != nil {
		t.Fatal(err)
	}
	if autoImported.Role != "elevation-dem" {
		t.Fatalf("expected auto-inferred role 'elevation-dem', got %q", autoImported.Role)
	}
}

func TestCapabilitiesIndependentDegradation(t *testing.T) {
	root, share, _ := setupPilotStyleLibraryAndPack(t)

	kiwix := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer kiwix.Close()

	martin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer martin.Close()

	closedRouting := httptest.NewServer(http.NotFoundHandler())
	closedRoutingURL := closedRouting.URL + "/status"
	closedRouting.Close()

	services := map[string]string{
		"KIWIX":   kiwix.URL,
		"MARTIN":  martin.URL + "/catalog",
		"ROUTING": closedRoutingURL,
		"PACK":    "/trip-pack/manifest.json",
		"SEARCH":  "/api/search",
	}
	router := handler(root, "", services, withPackShare(share))

	capRec := httptest.NewRecorder()
	router.ServeHTTP(capRec, httptest.NewRequest(http.MethodGet, "/api/capabilities", nil))
	if capRec.Code != http.StatusOK {
		t.Fatalf("capabilities status = %d: %s", capRec.Code, capRec.Body.String())
	}
	var caps capabilitiesBody
	if err := json.Unmarshal(capRec.Body.Bytes(), &caps); err != nil {
		t.Fatal(err)
	}
	if !caps.Basemap.Available || !caps.Terrain.Available || !caps.Imagery.Available || !caps.Overlays.Available {
		t.Fatalf("expected all map layers ready: %+v", caps)
	}
	if !caps.Search.Available || caps.Search.Count != 2 || !caps.TripPack.Available {
		t.Fatalf("expected search and trip pack ready: search=%+v pack=%+v", caps.Search, caps.TripPack)
	}
	if !caps.Kiwix.Available || caps.Kiwix.State != "ready" {
		t.Fatalf("expected Kiwix ready: %+v", caps.Kiwix)
	}
	if caps.Martin.Available || caps.Martin.State != "unavailable" {
		t.Fatalf("expected Martin unavailable when returning 500: %+v", caps.Martin)
	}
	if caps.Routing.Available || caps.Routing.State != "unavailable" {
		t.Fatalf("expected Valhalla unavailable when closed: %+v", caps.Routing)
	}

	// Failing Martin and Valhalla must not break /api/library or /api/search.
	for _, path := range []string{"/api/library", "/api/search?q=Leadville"} {
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("%s degraded unexpectedly with status %d: %s", path, rec.Code, rec.Body.String())
		}
	}
}

func TestSearchAPIOfflinePackAndValidation(t *testing.T) {
	root, share, _ := setupPilotStyleLibraryAndPack(t)

	// Unconfigured search pack -> 503.
	unconfigured := handler(root, "", nil)
	rec := httptest.NewRecorder()
	unconfigured.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/search?q=Leadville", nil))
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("unconfigured search status = %d, want 503", rec.Code)
	}

	router := handler(root, "", nil, withPackShare(share))

	// Token-prefix match + attribution + coverage metadata.
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/search?q=rang&limit=5", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("search status = %d: %s", rec.Code, rec.Body.String())
	}
	var body searchBody
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Count != 1 || body.Results[0].Name != "Leadville Ranger Station" || !body.Results[0].InBounds ||
		body.Attribution != "© OpenStreetMap contributors" || body.License != "ODbL-1.0" {
		t.Fatalf("unexpected search body: %+v", body)
	}

	// Bounding-box filter narrows to Halfmoon West Campground only.
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/search?q=camp+OR+ranger&bbox=-106.50,39.14,-106.38,39.20", nil))
	// Note: multi-word query is AND token prefix in places.Find; query "Halfmoon" with bbox vs outside bbox.
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/search?q=Halfmoon&bbox=-106.50,39.14,-106.38,39.20", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("bounded search status = %d: %s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Count != 1 || body.Results[0].Name != "Halfmoon West Campground" {
		t.Fatalf("bounded search expected Halfmoon West Campground, got %+v", body)
	}

	// Non-intersecting bbox excludes Halfmoon West Campground.
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/search?q=Halfmoon&bbox=-106.32,39.22,-106.20,39.30", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("disjoint bbox status = %d", rec.Code)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Count != 0 {
		t.Fatalf("disjoint bbox returned results: %+v", body.Results)
	}

	// Invalid inputs -> 400/422.
	for _, invalid := range []string{
		"/api/search?q=",
		"/api/search?q=Leadville&bbox=bad",
		"/api/search?q=Leadville&bbox=-106.1,39.4,-106.5,39.1",
		"/api/search?q=Leadville&limit=99",
	} {
		rec = httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, invalid, nil))
		if rec.Code != http.StatusBadRequest && rec.Code != http.StatusUnprocessableEntity {
			t.Fatalf("%s returned %d, expected 400/422", invalid, rec.Code)
		}
	}
}

func TestRouteAPIValhallaProxyAndCoverage(t *testing.T) {
	root, share, _ := setupPilotStyleLibraryAndPack(t)

	// Unconfigured Valhalla -> 503.
	unconfigured := handler(root, "", nil, withPackShare(share))
	postRoute := func(h http.Handler, payload string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/api/route", strings.NewReader(payload))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}
	validReq := `{"costing":"auto","waypoints":[{"longitude":-106.2925,"latitude":39.2508,"name":"Leadville"},{"longitude":-106.3812,"latitude":39.0825,"name":"Twin Lakes"}]}`
	if rec := postRoute(unconfigured, validReq); rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("unconfigured route = %d, want 503", rec.Code)
	}

	inBoundsCoords := [][2]float64{{-106.2925, 39.2508}, {-106.3400, 39.2100}, {-106.4250, 39.1605}}
	outOfMapCoords := [][2]float64{{-106.2925, 39.2508}, {-106.3812, 39.0825}}

	valhalla := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/status":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"version":"3.5.1","tileset_last_modified":1730000000}`))
		case "/route":
			var req struct {
				Locations []struct {
					Lat float64 `json:"lat"`
					Lon float64 `json:"lon"`
				} `json:"locations"`
				Costing string `json:"costing"`
			}
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			// Simulate out-of-graph-coverage for coordinates far west.
			if req.Locations[len(req.Locations)-1].Lon < -107.0 {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusBadRequest)
				_, _ = w.Write([]byte(`{"error_code":171,"error":"No suitable edges near location","status_code":400,"status":"Bad Request"}`))
				return
			}
			shapeCoords := inBoundsCoords
			if req.Locations[len(req.Locations)-1].Lat < 39.13 {
				shapeCoords = outOfMapCoords
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"trip": map[string]any{
					"summary": map[string]any{"length": 18.42, "time": 1340.5},
					"legs": []map[string]any{
						{
							"shape": encodePolyline6(shapeCoords),
							"maneuvers": []map[string]any{
								{"instruction": "Drive south on US 24.", "length": 12.1, "time": 780.0, "street_names": []string{"US 24"}},
								{"instruction": "Turn right onto Halfmoon Road.", "length": 6.32, "time": 560.5, "street_names": []string{"CR 11"}},
							},
						},
					},
				},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer valhalla.Close()

	// Configure with /status suffix to verify docs/leadville-pilot.md compatibility.
	router := handler(root, "", map[string]string{"ROUTING": valhalla.URL + "/status"}, withPackShare(share))

	// 1. In-bounds route succeeds without coverage warning and includes MVUM disclaimer.
	inBoundsReq := `{"costing":"auto","waypoints":[{"longitude":-106.2925,"latitude":39.2508},{"longitude":-106.4250,"latitude":39.1605}]}`
	rec := postRoute(router, inBoundsReq)
	if rec.Code != http.StatusOK {
		t.Fatalf("in-bounds route status = %d: %s", rec.Code, rec.Body.String())
	}
	var routed routeBody
	if err := json.Unmarshal(rec.Body.Bytes(), &routed); err != nil {
		t.Fatal(err)
	}
	if !routed.WithinMapBounds || routed.CoverageWarning != "" || len(routed.Geometry.Coordinates) != 3 ||
		math.Abs(routed.DistanceKm-18.42) > 0.001 || !strings.Contains(routed.Disclaimer, "MVUM") {
		t.Fatalf("unexpected in-bounds route response: %+v", routed)
	}
	if math.Abs(routed.Geometry.Coordinates[2][0]-(-106.4250)) > 1e-5 || math.Abs(routed.Geometry.Coordinates[2][1]-39.1605) > 1e-5 {
		t.Fatalf("decoded polyline mismatch: %+v", routed.Geometry.Coordinates)
	}

	// 2. Route extending outside installed basemap bounds flags CoverageWarning.
	rec = postRoute(router, validReq)
	if rec.Code != http.StatusOK {
		t.Fatalf("edge-crossing route status = %d: %s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &routed); err != nil {
		t.Fatal(err)
	}
	if routed.WithinMapBounds || routed.CoverageWarning == "" {
		t.Fatalf("expected map-bounds coverageWarning when route exits basemap: %+v", routed)
	}

	// 3. Outside Valhalla graph coverage -> 422 Unprocessable Entity.
	outOfGraphReq := `{"costing":"auto","waypoints":[{"longitude":-106.2925,"latitude":39.2508},{"longitude":-108.50,"latitude":39.10}]}`
	rec = postRoute(router, outOfGraphReq)
	if rec.Code != http.StatusUnprocessableEntity || !strings.Contains(rec.Body.String(), "No suitable edges") {
		t.Fatalf("out-of-graph route = %d: %s", rec.Code, rec.Body.String())
	}
}

func TestRouteAPIExplainsEngineFailures(t *testing.T) {
	root, share, _ := setupPilotStyleLibraryAndPack(t)
	const payload = `{"costing":"auto","waypoints":[{"longitude":-106.2925,"latitude":39.2508},{"longitude":-106.4250,"latitude":39.1605}]}`

	for name, tc := range map[string]struct {
		status, want int
		body, detail string
	}{
		"distance limit": {400, 422, `{"error_code":154,"error":"Path distance exceeds the max distance limit"}`, "too long for this profile"},
		"no path":        {400, 422, `{"error_code":442,"error":"No path could be found for input"}`, "No route found between these stops"},
		"off the graph":  {400, 422, `{"error_code":171,"error":"No suitable edges near location"}`, "outside local Valhalla routing coverage"},
		"overloaded":     {429, 503, `{"error":"busy"}`, "routing engine failed"},
	} {
		t.Run(name, func(t *testing.T) {
			valhalla := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer valhalla.Close()
			assertRouteFailure(t, handler(root, "", map[string]string{"ROUTING": valhalla.URL}, withPackShare(share)), payload, tc.want, tc.detail)
		})
	}

	for name, stall := range map[string]func(http.ResponseWriter){
		"slow to answer":  func(http.ResponseWriter) {},
		"stalls mid-body": func(w http.ResponseWriter) { _, _ = w.Write([]byte(`{"trip":`)); w.(http.Flusher).Flush() },
	} {
		t.Run(name, func(t *testing.T) {
			release := make(chan struct{})
			valhalla := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				stall(w)
				<-release
			}))
			defer valhalla.Close()
			defer close(release)
			client := &http.Client{Timeout: 100 * time.Millisecond}
			assertRouteFailure(t, handler(root, "", map[string]string{"ROUTING": valhalla.URL}, withPackShare(share), withHTTPClient(client)), payload, 503, "timed out")
		})
	}
}

func assertRouteFailure(t *testing.T, h http.Handler, payload string, status int, detail string) {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/api/route", strings.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != status || !strings.Contains(rec.Body.String(), detail) {
		t.Fatalf("route = %d %s, want %d mentioning %q", rec.Code, rec.Body.String(), status, detail)
	}
}

func TestOverland4x4RoutingElevationContoursAndOfflineGlyphs(t *testing.T) {
	root, share, _ := setupPilotStyleLibraryAndPack(t)
	bounds := [4]float64{-106.55, 39.13, -106.14, 39.40}

	// Import vector MVT contours and vector MVT MVUM without explicit -role to verify auto-classification.
	contourArchive := buildSyntheticPMTiles(t, "contours.pmtiles", 1, 9, 14, bounds, map[string]any{
		"name":          "USGS 3DEP 40ft Contours",
		"description":   "Topographic contour lines",
		"vector_layers": []map[string]any{{"id": "contours"}},
	})
	contourEntry, err := importArchive(root, contourArchive, entry{
		Title:       "USGS 3DEP 40ft Contours",
		Source:      "https://www.usgs.gov/3d-elevation-program",
		Attribution: "USGS",
		License:     "Public Domain",
	}, "")
	if err != nil {
		t.Fatal(err)
	}
	if contourEntry.Role != "contours" || contourEntry.TileType != "mvt" {
		t.Fatalf("expected vector contours role='contours' tileType='mvt', got %+v", contourEntry)
	}

	mvumVectorArchive := buildSyntheticPMTiles(t, "mvum.pmtiles", 1, 8, 14, bounds, map[string]any{
		"name":          "San Isabel USFS MVUM",
		"vector_layers": []map[string]any{{"id": "mvum_roads"}},
	})
	mvumVecEntry, err := importArchive(root, mvumVectorArchive, entry{
		Title:       "San Isabel USFS MVUM Roads",
		Source:      "https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_MVUM_02/MapServer/1",
		Attribution: "USFS",
		License:     "Public Domain",
	}, "")
	if err != nil {
		t.Fatal(err)
	}
	if mvumVecEntry.Role != "mvum" || mvumVecEntry.TileType != "mvt" {
		t.Fatalf("expected vector MVUM role='mvum' tileType='mvt', got %+v", mvumVecEntry)
	}

	// Mock Valhalla verifying overland_4x4 costing_options AND /height range_height elevation profile.
	var capturedValhallaReq map[string]any
	valhalla := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/status":
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"version":"3.5.1"}`))
		case "/route":
			if err := json.NewDecoder(r.Body).Decode(&capturedValhallaReq); err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			coords := [][2]float64{{-106.2925, 39.2508}, {-106.3450, 39.2250}, {-106.4100, 39.2050}}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"trip": map[string]any{
					"summary": map[string]any{"length": 14.8, "time": 1920.0},
					"legs": []map[string]any{{
						"shape": encodePolyline6(coords),
						"maneuvers": []map[string]any{
							{"instruction": "Continue onto Mosquito Pass Road.", "length": 14.8, "time": 1920.0, "street_names": []string{"CR 3"}},
						},
					}},
				},
			})
		case "/height":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"range_height": [][]float64{{0, 3094.2}, {7400, 3560.8}, {14800, 4018.5}},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer valhalla.Close()

	// Set up a web override directory containing an offline glyph PBF to verify /vendor/glyphs/{fontstack}/{range}.
	webDir := t.TempDir()
	glyphDir := filepath.Join(webDir, "vendor", "glyphs", "Noto Sans Regular")
	if err := os.MkdirAll(glyphDir, 0755); err != nil {
		t.Fatal(err)
	}
	glyphPayload := []byte{0x0a, 0x06, 'T', 'a', 'l', 'u', 's', 0x00}
	if err := os.WriteFile(filepath.Join(glyphDir, "0-255.pbf"), glyphPayload, 0644); err != nil {
		t.Fatal(err)
	}

	srv := handler(root, webDir, map[string]string{"ROUTING": valhalla.URL + "/status"}, withPackShare(share))

	// 1. Verify overland_4x4 route request & elevationProfile.
	routeReq := httptest.NewRequest(http.MethodPost, "/api/route", strings.NewReader(
		`{"costing":"overland_4x4","waypoints":[{"longitude":-106.2925,"latitude":39.2508},{"longitude":-106.4100,"latitude":39.2050}]}`,
	))
	routeReq.Header.Set("Content-Type", "application/json")
	routeRec := httptest.NewRecorder()
	srv.ServeHTTP(routeRec, routeReq)
	if routeRec.Code != http.StatusOK {
		t.Fatalf("overland_4x4 route = %d: %s", routeRec.Code, routeRec.Body.String())
	}
	if capturedValhallaReq["costing"] != "auto" {
		t.Fatalf("expected Valhalla wire costing='auto', got %v", capturedValhallaReq["costing"])
	}
	costOpts, _ := capturedValhallaReq["costing_options"].(map[string]any)
	autoOpts, _ := costOpts["auto"].(map[string]any)
	if autoOpts["use_tracks"] != 0.9 || autoOpts["use_highways"] != 0.15 || autoOpts["include_unpaved"] != true {
		t.Fatalf("unexpected overland_4x4 costing_options: %+v", capturedValhallaReq["costing_options"])
	}

	var routed routeBody
	if err := json.Unmarshal(routeRec.Body.Bytes(), &routed); err != nil {
		t.Fatal(err)
	}
	if routed.Costing != "overland_4x4" || len(routed.ElevationProfile) != 3 ||
		routed.ElevationProfile[2].ElevationM != 4018.5 || routed.ElevationProfile[2].DistanceKm != 14.8 || !strings.Contains(routed.Disclaimer, "High-clearance 4x4") {
		t.Fatalf("unexpected overland_4x4 routeBody: %+v", routed)
	}

	// 2. Verify HEAD and GET on /vendor/glyphs/{fontstack}/{range}, comma fallback, and traversal protection.
	for _, method := range []string{http.MethodHead, http.MethodGet} {
		gRec := httptest.NewRecorder()
		srv.ServeHTTP(gRec, httptest.NewRequest(method, "/vendor/glyphs/Noto%20Sans%20Regular/0-255.pbf", nil))
		if gRec.Code != http.StatusOK || gRec.Header().Get("Content-Type") != "application/x-protobuf" ||
			!strings.Contains(gRec.Header().Get("Cache-Control"), "immutable") {
			t.Fatalf("%s glyph = %d %v", method, gRec.Code, gRec.Header())
		}
		if method == http.MethodGet && !bytes.Equal(gRec.Body.Bytes(), glyphPayload) {
			t.Fatalf("glyph body mismatch: %v", gRec.Body.Bytes())
		}
	}

	// Comma-separated fontstack falls back cleanly to available Noto Sans Regular.
	commaRec := httptest.NewRecorder()
	srv.ServeHTTP(commaRec, httptest.NewRequest(http.MethodGet, "/vendor/glyphs/Noto%20Sans%20Medium,Noto%20Sans%20Regular/0-255", nil))
	if commaRec.Code != http.StatusOK || !bytes.Equal(commaRec.Body.Bytes(), glyphPayload) {
		t.Fatalf("comma fontstack fallback = %d", commaRec.Code)
	}

	// Installed fontstack requesting an unbundled Unicode range (e.g. Cyrillic 1024-1279 or CJK 19968-20223)
	// returns a valid minimal empty MapLibre glyphs protobuf so MapLibre's glyph loader never stalls on 404.
	unbundledRec := httptest.NewRecorder()
	srv.ServeHTTP(unbundledRec, httptest.NewRequest(http.MethodGet, "/vendor/glyphs/Noto%20Sans%20Regular/1024-1279.pbf", nil))
	if unbundledRec.Code != http.StatusOK || unbundledRec.Header().Get("Content-Type") != "application/x-protobuf" {
		t.Fatalf("unbundled glyph range = %d %v", unbundledRec.Code, unbundledRec.Header())
	}
	gotStack, gotRange, gotGlyphCount, err := decodeTestGlyphsPBF(unbundledRec.Body.Bytes())
	if err != nil || gotStack != "Noto Sans Regular" || gotRange != "1024-1279" || gotGlyphCount != 0 {
		t.Fatalf("decoded empty glyphs PBF = (%q, %q, %d, %v), want (Noto Sans Regular, 1024-1279, 0, nil)", gotStack, gotRange, gotGlyphCount, err)
	}

	commaUnbundledRec := httptest.NewRecorder()
	srv.ServeHTTP(commaUnbundledRec, httptest.NewRequest(http.MethodGet, "/vendor/glyphs/Unknown%20Stack,Noto%20Sans%20Regular/19968-20223.pbf", nil))
	if commaUnbundledRec.Code != http.StatusOK {
		t.Fatalf("comma unbundled glyph range = %d", commaUnbundledRec.Code)
	}
	if s, rng, cnt, decErr := decodeTestGlyphsPBF(commaUnbundledRec.Body.Bytes()); decErr != nil || s != "Noto Sans Regular" || rng != "19968-20223" || cnt != 0 {
		t.Fatalf("decoded comma empty glyphs PBF = (%q, %q, %d, %v)", s, rng, cnt, decErr)
	}

	// Unknown fontstacks (and fontstack dirs missing 0-255.pbf), path traversal, and invalid range names must 404.
	brokenStackDir := filepath.Join(webDir, "vendor", "glyphs", "Broken Stack")
	if err := os.MkdirAll(brokenStackDir, 0755); err != nil {
		t.Fatal(err)
	}
	for _, badPath := range []string{
		"/vendor/glyphs/Nonexistent%20Font/0-255.pbf",
		"/vendor/glyphs/Nonexistent%20Font/1024-1279.pbf",
		"/vendor/glyphs/Broken%20Stack/1024-1279.pbf",
		"/vendor/glyphs/..%2F..%2Fsecret/0-255.pbf",
		"/vendor/glyphs/Noto%20Sans%20Regular/..%2F..%2Fapp.js",
		"/vendor/glyphs/Noto%20Sans%20Regular/not-a-range.txt",
	} {
		badRec := httptest.NewRecorder()
		srv.ServeHTTP(badRec, httptest.NewRequest(http.MethodGet, badPath, nil))
		if badRec.Code != http.StatusNotFound {
			t.Fatalf("expected 404 for %s, got %d", badPath, badRec.Code)
		}
	}
}

func decodeTestGlyphsPBF(raw []byte) (stackName, rangeLabel string, glyphCount int, err error) {
	if len(raw) == 0 {
		return "", "", 0, os.ErrInvalid
	}
	outerTag, n := binary.Uvarint(raw)
	if n <= 0 || outerTag != ((1<<3)|2) {
		return "", "", 0, os.ErrInvalid
	}
	raw = raw[n:]
	outerLen, n := binary.Uvarint(raw)
	if n <= 0 || uint64(len(raw[n:])) != outerLen {
		return "", "", 0, os.ErrInvalid
	}
	inner := raw[n:]
	for len(inner) > 0 {
		tag, tn := binary.Uvarint(inner)
		if tn <= 0 || (tag&7) != 2 {
			return "", "", 0, os.ErrInvalid
		}
		inner = inner[tn:]
		l, ln := binary.Uvarint(inner)
		if ln <= 0 || uint64(len(inner[ln:])) < l {
			return "", "", 0, os.ErrInvalid
		}
		val := inner[ln : ln+int(l)]
		inner = inner[ln+int(l):]
		switch tag >> 3 {
		case 1:
			stackName = string(val)
		case 2:
			rangeLabel = string(val)
		case 3:
			glyphCount++
		}
	}
	return stackName, rangeLabel, glyphCount, nil
}

func TestSearchAPINamedPackWithoutDefault(t *testing.T) {
	root, share, _ := setupPilotStyleLibraryAndPack(t)
	state := t.TempDir()
	named := filepath.Join(state, packsSubdirName, "field-trip")
	if err := os.MkdirAll(named, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{packManifestName, packSearch} {
		data, err := os.ReadFile(filepath.Join(share.dir, name))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(named, name), data, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	router := handlerWithOptions(root, "", nil, serveOptions{StateDir: state})
	for _, tc := range []struct {
		pack string
		code int
	}{
		{"field-trip", http.StatusOK},
		{"default", http.StatusServiceUnavailable},
		{"missing", http.StatusNotFound},
		{"..%2fsecret", http.StatusBadRequest},
	} {
		t.Run(tc.pack, func(t *testing.T) {
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/search?q=rang&pack="+tc.pack, nil))
			if rec.Code != tc.code {
				t.Fatalf("search status = %d, want %d: %s", rec.Code, tc.code, rec.Body.String())
			}
			if tc.code == http.StatusOK {
				var body searchBody
				if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
					t.Fatal(err)
				}
				if body.Count != 1 || body.Results[0].Name != "Leadville Ranger Station" ||
					body.PackBounds != share.manifest.Map.Bounds || body.Source != share.manifest.Places.Source {
					t.Fatalf("unexpected pack search response: %+v", body)
				}
			}
		})
	}
}
