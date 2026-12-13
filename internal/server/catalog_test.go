package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestCatalogRegionsLiveIntersectionAndOperatorAcquire(t *testing.T) {
	// Empty library: all 5 regions returned with installed=false.
	emptyRoot := t.TempDir()
	emptySrv := handler(emptyRoot, "", nil)
	emptyRec := httptest.NewRecorder()
	emptySrv.ServeHTTP(emptyRec, httptest.NewRequest(http.MethodGet, "/api/catalog", nil))
	if emptyRec.Code != http.StatusOK {
		t.Fatalf("empty GET /api/catalog = %d", emptyRec.Code)
	}
	var emptyPayload struct {
		Regions []CatalogRegion `json:"regions"`
	}
	if err := json.Unmarshal(emptyRec.Body.Bytes(), &emptyPayload); err != nil {
		t.Fatal(err)
	}
	if len(emptyPayload.Regions) != 7 {
		t.Fatalf("expected 7 catalog regions, got %d", len(emptyPayload.Regions))
	}
	wantIDs := []string{
		"leadville-central-rockies",
		"san-juans-alpine-loop",
		"moab-se-utah",
		"colorado-statewide",
		"utah-statewide",
		"olympic-peninsula-wa",
		"queenstown-southern-alps-nz",
	}
	for i, want := range wantIDs {
		if emptyPayload.Regions[i].ID != want || emptyPayload.Regions[i].Installed {
			t.Fatalf("region[%d] = %+v, want id=%s installed=false", i, emptyPayload.Regions[i], want)
		}
	}

	// Populate Leadville pilot-style layers [-106.55, 39.13, -106.14, 39.40] and verify intersection!
	pilotRoot, _, _ := setupPilotStyleLibraryAndPack(t)
	stateDir := filepath.Join(t.TempDir(), "state")
	t.Setenv("TALUS_ACQUIRE_SCRIPT", filepath.Join(stateDir, "nonexistent-acquire-stub.sh"))
	const opToken = "catalog-operator-secret"

	srv := handlerWithOptions(pilotRoot, "", nil, serveOptions{
		ListenAddr:    "127.0.0.1:8090",
		StateDir:      stateDir,
		OperatorToken: opToken,
	})

	catRec := httptest.NewRecorder()
	srv.ServeHTTP(catRec, httptest.NewRequest(http.MethodGet, "/api/catalog", nil))
	if catRec.Code != http.StatusOK {
		t.Fatalf("GET /api/catalog = %d", catRec.Code)
	}
	var catPayload struct {
		Regions []CatalogRegion `json:"regions"`
	}
	if err := json.Unmarshal(catRec.Body.Bytes(), &catPayload); err != nil {
		t.Fatal(err)
	}

	byID := map[string]CatalogRegion{}
	for _, r := range catPayload.Regions {
		byID[r.ID] = r
	}

	// Leadville intersects leadville-central-rockies and colorado-statewide, NOT san-juans, moab, or utah-statewide!
	leadvilleReg := byID["leadville-central-rockies"]
	if leadvilleReg.Installed || !slices.Contains(leadvilleReg.InstalledLayers, "basemap") ||
		!slices.Contains(leadvilleReg.InstalledLayers, "terrain") || !slices.Contains(leadvilleReg.InstalledLayers, "imagery") {
		t.Fatalf("expected leadville-central-rockies partial coverage with basemap/terrain/imagery, got %+v", leadvilleReg)
	}
	if statewide := byID["colorado-statewide"]; statewide.Installed || !slices.Contains(statewide.InstalledLayers, "basemap") {
		t.Fatalf("expected colorado-statewide partial coverage: %+v", byID["colorado-statewide"])
	}
	for _, uninstalledID := range []string{
		"san-juans-alpine-loop",
		"moab-se-utah",
		"utah-statewide",
		"olympic-peninsula-wa",
		"queenstown-southern-alps-nz",
	} {
		if byID[uninstalledID].Installed || len(byID[uninstalledID].InstalledLayers) != 0 {
			t.Fatalf("expected %s to remain uninstalled, got %+v", uninstalledID, byID[uninstalledID])
		}
	}

	// Verify operator acquire endpoint: disabled (503) when token unset, 401/403 on bad auth, 404 on unknown ID, 202 + job ledger on valid ID!
	disabledSrv := handlerWithOptions(pilotRoot, "", nil, serveOptions{StateDir: stateDir})
	disRec := httptest.NewRecorder()
	disabledSrv.ServeHTTP(disRec, httptest.NewRequest(http.MethodPost, "/api/operator/catalog/san-juans-alpine-loop/acquire", nil))
	if disRec.Code != http.StatusServiceUnavailable {
		t.Fatalf("unset token acquire = %d, want 503", disRec.Code)
	}

	unauthRec := httptest.NewRecorder()
	srv.ServeHTTP(unauthRec, httptest.NewRequest(http.MethodPost, "/api/operator/catalog/san-juans-alpine-loop/acquire", nil))
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("missing token acquire = %d, want 401", unauthRec.Code)
	}

	notFoundReq := httptest.NewRequest(http.MethodPost, "/api/operator/catalog/unknown-region/acquire", nil)
	notFoundReq.Header.Set("Authorization", "Bearer "+opToken)
	notFoundRec := httptest.NewRecorder()
	srv.ServeHTTP(notFoundRec, notFoundReq)
	if notFoundRec.Code != http.StatusNotFound {
		t.Fatalf("unknown region acquire = %d, want 404", notFoundRec.Code)
	}

	acqReq := httptest.NewRequest(http.MethodPost, "/api/operator/catalog/san-juans-alpine-loop/acquire", nil)
	acqReq.Header.Set("Authorization", "Bearer "+opToken)
	acqRec := httptest.NewRecorder()
	srv.ServeHTTP(acqRec, acqReq)
	if acqRec.Code != http.StatusAccepted || !strings.Contains(acqRec.Body.String(), `"status":"queued"`) {
		t.Fatalf("valid acquire = %d %s, want 202 queued", acqRec.Code, acqRec.Body.String())
	}

	jobs, err := readJobRecords(stateDir)
	if err != nil || len(jobs) == 0 || jobs[0].Action != "acquire" || jobs[0].Target != "san-juans-alpine-loop" {
		t.Fatalf("expected recorded acquire job in jobs.json, got %+v, %v", jobs, err)
	}
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		cur, rErr := readJobRecords(stateDir)
		if rErr == nil && len(cur) > 0 && isTerminalJobStatus(cur[0].Status) {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestCatalogFullBasemapCoverage(t *testing.T) {
	regions := curatedWesternUSCatalog()
	bounds := regions[0].Bounds
	applyCatalogCoverage(regions, []entry{
		{Role: "basemap", Bounds: bounds},
		{Role: "terrain", Bounds: [4]float64{bounds[0], bounds[1], bounds[2] - 0.1, bounds[3]}},
	})
	region := regions[0]
	if !region.Installed || !slices.Contains(region.InstalledLayers, "terrain") {
		t.Fatalf("expected a full basemap with partial terrain, got %+v", region)
	}
	for _, dataset := range region.Datasets {
		if dataset.Installed != (dataset.Role == "basemap") {
			t.Errorf("unexpected full coverage for dataset %+v", dataset)
		}
	}
}

func TestCatalogGeoJSONDoesNotSupplyBasemapCoverage(t *testing.T) {
	regions := curatedWesternUSCatalog()
	applyCatalogCoverage(regions, []entry{
		{Role: "basemap", Format: "geojson", Bounds: regions[0].Bounds},
	})
	region := regions[0]
	if region.Installed || slices.Contains(region.InstalledLayers, "basemap") {
		t.Fatalf("expected GeoJSON to contribute overlay coverage only, got %+v", region)
	}
}

func TestCatalogGlobalPresetsSouthernEasternAndPacificNorthwest(t *testing.T) {
	regions := curatedWesternUSCatalog()
	var olympic, queenstown *CatalogRegion
	for i := range regions {
		switch regions[i].ID {
		case "olympic-peninsula-wa":
			olympic = &regions[i]
		case "queenstown-southern-alps-nz":
			queenstown = &regions[i]
		}
	}
	if olympic == nil || queenstown == nil {
		t.Fatalf("missing global catalog presets: olympic=%v queenstown=%v", olympic, queenstown)
	}
	if olympic.Bounds != ([4]float64{-124.30, 47.60, -123.30, 48.20}) {
		t.Fatalf("unexpected olympic bounds: %v", olympic.Bounds)
	}
	if queenstown.Bounds != ([4]float64{168.35, -45.25, 169.10, -44.80}) {
		t.Fatalf("unexpected queenstown SE-hemisphere bounds: %v", queenstown.Bounds)
	}
	var qRoles []string
	for _, ds := range queenstown.Datasets {
		if ds.Role == "land-management" || ds.Role == "mvum" || ds.Role == "imagery" {
			t.Fatalf("non-US preset queenstown-southern-alps-nz should not list US-only dataset %+v", ds)
		}
		qRoles = append(qRoles, ds.Role)
	}
	if !slices.Contains(qRoles, "basemap") || !slices.Contains(qRoles, "terrain") || !slices.Contains(qRoles, "elevation-dem") || !slices.Contains(qRoles, "contours") {
		t.Fatalf("expected queenstown-southern-alps-nz to advertise basemap + Terrarium terrain + elevation-dem + contours, got %v", qRoles)
	}

	// Verify SE-hemisphere (+lon, -lat) coverage activates Queenstown (including elevation-dem dataset) without false-matching Northern/Western regions.
	applyCatalogCoverage(regions, []entry{
		{Role: "basemap", Format: "pmtiles", Bounds: [4]float64{168.35, -45.25, 169.10, -44.80}},
		{Role: "elevation-dem", Format: "pmtiles", Bounds: [4]float64{168.35, -45.25, 169.10, -44.80}},
	})
	for _, r := range regions {
		wantInstalled := r.ID == "queenstown-southern-alps-nz"
		if r.Installed != wantInstalled {
			t.Fatalf("region %s installed=%v, want %v", r.ID, r.Installed, wantInstalled)
		}
		if r.ID == "queenstown-southern-alps-nz" && !slices.Contains(r.InstalledLayers, "elevation-dem") {
			t.Fatalf("expected queenstown InstalledLayers to include elevation-dem, got %v", r.InstalledLayers)
		}
	}
}
