package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func buildSanJuansFixtureBundle(t *testing.T) string {
	t.Helper()
	bounds := [4]float64{-107.95, 37.75, -107.25, 38.15}
	bundleDir := filepath.Join(t.TempDir(), "san-juans-fixture")
	libDir := filepath.Join(bundleDir, "library")
	if err := os.MkdirAll(libDir, 0755); err != nil {
		t.Fatal(err)
	}

	layers := []struct {
		file     string
		tileType byte
		role     string
		title    string
		meta     map[string]any
	}{
		{
			file:     "basemap.pmtiles",
			tileType: 1,
			role:     "basemap",
			title:    "San Juan Mountains Basemap",
			meta:     map[string]any{"vector_layers": []map[string]any{{"id": "roads"}, {"id": "places"}}},
		},
		{
			file:     "hillshade.pmtiles",
			tileType: 2,
			role:     "terrain",
			title:    "San Juan Mountains 3DEP Hillshade",
			meta:     map[string]any{"name": "3DEP Hillshade", "type": "overlay"},
		},
		{
			file:     "contours.pmtiles",
			tileType: 1,
			role:     "contours",
			title:    "San Juan Mountains 20m Contours",
			meta:     map[string]any{"vector_layers": []map[string]any{{"id": "contours"}}},
		},
		{
			file:     "blm.pmtiles",
			tileType: 1,
			role:     "land-management",
			title:    "San Juan BLM Surface Management",
			meta:     map[string]any{"vector_layers": []map[string]any{{"id": "land"}}},
		},
		{
			file:     "mvum.pmtiles",
			tileType: 1,
			role:     "mvum",
			title:    "Uncompahgre USFS MVUM",
			meta:     map[string]any{"vector_layers": []map[string]any{{"id": "mvum"}}},
		},
	}

	var basemapID string
	for _, l := range layers {
		pmPath := buildSyntheticPMTiles(t, l.file, l.tileType, 6, 14, bounds, l.meta)
		imported, err := importArchive(libDir, pmPath, entry{
			Role:        l.role,
			Vintage:     "2026-12-09",
			Title:       l.title,
			Source:      "https://example.org/san-juans/" + l.file,
			Attribution: "OSM / USGS / BLM / USFS",
			License:     "ODbL-1.0",
		}, "")
		if err != nil {
			t.Fatal(err)
		}
		if l.role == "basemap" {
			basemapID = imported.ID
		}
	}

	poisPath := filepath.Join(t.TempDir(), "san-juans-pois.geojson")
	poisJSON := `{
  "type": "FeatureCollection",
  "features": [
    {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-107.6714, 38.0228]}, "properties": {"name": "Ouray", "place": "town"}},
    {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-107.7362, 37.9319]}, "properties": {"name": "Imogene Pass", "natural": "saddle"}}
  ]
}`
	if err := os.WriteFile(poisPath, []byte(poisJSON), 0644); err != nil {
		t.Fatal(err)
	}

	packDir := filepath.Join(bundleDir, "trip-pack")
	seedManifest := packManifest{Version: 1}
	seedManifest.Places.Source = "https://download.geofabrik.de/north-america/us/colorado.html"
	seedManifest.Places.License = "ODbL-1.0"
	seedManifest.Places.Attribution = "© OpenStreetMap contributors"
	if err := buildPack(context.Background(), libDir, basemapID, poisPath, packDir, &seedManifest); err != nil {
		t.Fatal(err)
	}
	return bundleDir
}

func waitForOperatorJob(t *testing.T, srv http.Handler, token, jobID string, pred func(JobRecord) bool) JobRecord {
	t.Helper()
	deadline := time.Now().Add(8 * time.Second)
	var last JobRecord
	for time.Now().Before(deadline) {
		req := httptest.NewRequest(http.MethodGet, "/api/operator/jobs", nil)
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)
		if rec.Code == http.StatusOK {
			var payload struct {
				Jobs []JobRecord `json:"jobs"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &payload); err == nil {
				for _, j := range payload.Jobs {
					if j.ID == jobID {
						last = j
						if pred(j) {
							return j
						}
					}
				}
			}
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for job %s predicate; last=%+v", jobID, last)
	return last
}

func TestAcquireAuthAllowlistAndMissingScriptFailure(t *testing.T) {
	root := t.TempDir()
	stateDir := filepath.Join(t.TempDir(), "state")

	// 1. Unset token -> 503 across acquire, logs, cancel, retry.
	disabledSrv := handlerWithOptions(root, "", nil, serveOptions{
		StateDir:      stateDir,
		OperatorToken: "  ",
	})
	for _, ep := range []struct {
		method string
		path   string
	}{
		{http.MethodPost, "/api/operator/catalog/san-juans-alpine-loop/acquire"},
		{http.MethodGet, "/api/operator/jobs/job-20261209T000000.000Z-deadbeef/logs"},
		{http.MethodPost, "/api/operator/jobs/job-20261209T000000.000Z-deadbeef/cancel"},
		{http.MethodPost, "/api/operator/jobs/job-20261209T000000.000Z-deadbeef/retry"},
	} {
		req := httptest.NewRequest(ep.method, ep.path, nil)
		req.Header.Set("Authorization", "Bearer anything")
		rec := httptest.NewRecorder()
		disabledSrv.ServeHTTP(rec, req)
		if rec.Code != http.StatusServiceUnavailable {
			t.Fatalf("unset token %s %s = %d, want 503", ep.method, ep.path, rec.Code)
		}
	}

	// 2. Configured token -> 401 on missing token, 403 on wrong token, 404 on non-allowlisted region IDs.
	const token = "acquire-test-secret-token"
	missingScript := filepath.Join(stateDir, "does-not-exist.sh")
	srv := handlerWithOptions(root, "", nil, serveOptions{
		StateDir:      stateDir,
		OperatorToken: token,
		AcquireScript: missingScript,
	})

	for _, ep := range []struct {
		method string
		path   string
	}{
		{http.MethodPost, "/api/operator/catalog/san-juans-alpine-loop/acquire"},
		{http.MethodGet, "/api/operator/jobs/job-20261209T000000.000Z-deadbeef/logs"},
		{http.MethodPost, "/api/operator/jobs/job-20261209T000000.000Z-deadbeef/cancel"},
		{http.MethodPost, "/api/operator/jobs/job-20261209T000000.000Z-deadbeef/retry"},
	} {
		rec401 := httptest.NewRecorder()
		srv.ServeHTTP(rec401, httptest.NewRequest(ep.method, ep.path, nil))
		if rec401.Code != http.StatusUnauthorized {
			t.Fatalf("missing token %s %s = %d, want 401", ep.method, ep.path, rec401.Code)
		}

		req403 := httptest.NewRequest(ep.method, ep.path, nil)
		req403.Header.Set("Authorization", "Bearer wrong-token")
		rec403 := httptest.NewRecorder()
		srv.ServeHTTP(rec403, req403)
		if rec403.Code != http.StatusForbidden {
			t.Fatalf("wrong token %s %s = %d, want 403", ep.method, ep.path, rec403.Code)
		}
	}

	// Non-allowlisted IDs (including 'custom' and shell metacharacters) must strictly 404 without recording any job.
	for _, badRegion := range []string{
		"unknown-region",
		"custom",
		"moab-se-utah;id",
		"..%2Fleadville-central-rockies",
	} {
		req := httptest.NewRequest(http.MethodPost, "/api/operator/catalog/"+badRegion+"/acquire", nil)
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("non-allowlisted region %q = %d (%s), want 404", badRegion, rec.Code, rec.Body.String())
		}
	}
	if jobs, err := readJobRecords(stateDir); err != nil || len(jobs) != 0 {
		t.Fatalf("expected zero jobs after rejected allowlist attempts, got %+v (%v)", jobs, err)
	}

	// 3. Valid allowlisted region when script is missing records a clean failed job + readable log.
	acqReq := httptest.NewRequest(http.MethodPost, "/api/operator/catalog/moab-se-utah/acquire", nil)
	acqReq.Header.Set("Authorization", "Bearer "+token)
	acqRec := httptest.NewRecorder()
	srv.ServeHTTP(acqRec, acqReq)
	if acqRec.Code != http.StatusAccepted {
		t.Fatalf("acquire moab-se-utah = %d: %s", acqRec.Code, acqRec.Body.String())
	}
	var started AcquireJobEnvelope
	if err := json.Unmarshal(acqRec.Body.Bytes(), &started); err != nil {
		t.Fatal(err)
	}
	if started.ID == "" || started.Kind != "acquire" || started.RegionID != "moab-se-utah" || started.Job.ID != started.ID {
		t.Fatalf("unexpected acquire response envelope: %+v", started)
	}

	failedJob := waitForOperatorJob(t, srv, token, started.ID, func(j JobRecord) bool {
		return isTerminalJobStatus(j.Status)
	})
	if failedJob.Status != "failed" || failedJob.Cancelable || !strings.Contains(failedJob.Error, "acquisition script not found") {
		t.Fatalf("expected clean failed job for missing script, got %+v", failedJob)
	}

	logReq := httptest.NewRequest(http.MethodGet, "/api/operator/jobs/"+started.ID+"/logs", nil)
	logReq.Header.Set("Authorization", "Bearer "+token)
	logRec := httptest.NewRecorder()
	srv.ServeHTTP(logRec, logReq)
	if logRec.Code != http.StatusOK || !strings.Contains(logRec.Body.String(), "acquisition script not found") {
		t.Fatalf("GET job logs = %d: %s", logRec.Code, logRec.Body.String())
	}
}

func TestAcquireLiveProgressLogStreamingAndMidRunCancel(t *testing.T) {
	pilotRoot, pilotShare, _ := setupPilotStyleLibraryAndPack(t)
	initialInv, err := scan(pilotRoot)
	if err != nil {
		t.Fatal(err)
	}
	stateDir := filepath.Join(t.TempDir(), "state")
	readyMarker := filepath.Join(t.TempDir(), "stage2.ready")
	scriptPath := filepath.Join(t.TempDir(), "slow-acquire.sh")

	scriptBody := `#!/usr/bin/env bash
set -euo pipefail
OUT=""
REGION=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --region) REGION="$2"; shift 2 ;;
    --out) OUT="$2"; shift 2 ;;
    *) shift ;;
  esac
done
echo "==> [Stage 1] Extracting Protomaps basemap for $REGION"
mkdir -p "$OUT/library/partial"
echo "partial-data" > "$OUT/library/partial/temp.bin"
echo "==> [Stage 2] Acquiring intersecting BLM surface management & USFS MVUM roads"
touch "` + readyMarker + `"
sleep 30
`
	if err := os.WriteFile(scriptPath, []byte(scriptBody), 0755); err != nil {
		t.Fatal(err)
	}

	const token = "cancel-stream-secret"
	srv := handlerWithOptions(pilotRoot, "", nil, serveOptions{
		StateDir:      stateDir,
		OperatorToken: token,
		AcquireScript: scriptPath,
	}, withPackShare(pilotShare))

	acqReq := httptest.NewRequest(http.MethodPost, "/api/operator/catalog/san-juans-alpine-loop/acquire", nil)
	acqReq.Header.Set("Authorization", "Bearer "+token)
	acqRec := httptest.NewRecorder()
	srv.ServeHTTP(acqRec, acqReq)
	if acqRec.Code != http.StatusAccepted {
		t.Fatalf("acquire = %d: %s", acqRec.Code, acqRec.Body.String())
	}
	var started AcquireJobEnvelope
	if err := json.Unmarshal(acqRec.Body.Bytes(), &started); err != nil {
		t.Fatal(err)
	}

	// Wait until the script reaches Stage 2 and writes the marker file.
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if _, err := os.Stat(readyMarker); err == nil {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	runningJob := waitForOperatorJob(t, srv, token, started.ID, func(j JobRecord) bool {
		return j.Status == "running" && j.Progress >= 35
	})
	if !runningJob.Cancelable || !strings.Contains(runningJob.Stage, "Stage 2") {
		t.Fatalf("expected running cancelable Stage 2 job, got %+v", runningJob)
	}

	// Verify live log streaming while job is still running.
	logReq := httptest.NewRequest(http.MethodGet, "/api/operator/jobs/"+started.ID+"/logs", nil)
	logReq.Header.Set("Authorization", "Bearer "+token)
	logRec := httptest.NewRecorder()
	srv.ServeHTTP(logRec, logReq)
	if logRec.Code != http.StatusOK {
		t.Fatalf("GET running logs = %d: %s", logRec.Code, logRec.Body.String())
	}
	var logPayload struct {
		ID        string   `json:"id"`
		Status    string   `json:"status"`
		Stage     string   `json:"stage"`
		Progress  int      `json:"progress"`
		Lines     []string `json:"lines"`
		Truncated bool     `json:"truncated"`
	}
	if err := json.Unmarshal(logRec.Body.Bytes(), &logPayload); err != nil {
		t.Fatal(err)
	}
	joinedLogs := strings.Join(logPayload.Lines, "\n")
	if logPayload.Status != "running" || logPayload.Truncated ||
		!strings.Contains(joinedLogs, "Extracting Protomaps basemap") ||
		!strings.Contains(joinedLogs, "BLM surface management") {
		t.Fatalf("unexpected live log payload: %+v", logPayload)
	}

	// Retrying while still running must return 409 Conflict.
	retryWhileRunning := httptest.NewRequest(http.MethodPost, "/api/operator/jobs/"+started.ID+"/retry", nil)
	retryWhileRunning.Header.Set("Authorization", "Bearer "+token)
	retryRunningRec := httptest.NewRecorder()
	srv.ServeHTTP(retryRunningRec, retryWhileRunning)
	if retryRunningRec.Code != http.StatusConflict {
		t.Fatalf("retry while running = %d, want 409", retryRunningRec.Code)
	}

	// Cancel mid-run -> 200 OK with status=canceled, cancelable=false.
	cancelReq := httptest.NewRequest(http.MethodPost, "/api/operator/jobs/"+started.ID+"/cancel", nil)
	cancelReq.Header.Set("Authorization", "Bearer "+token)
	cancelRec := httptest.NewRecorder()
	srv.ServeHTTP(cancelRec, cancelReq)
	if cancelRec.Code != http.StatusOK {
		t.Fatalf("POST cancel = %d: %s", cancelRec.Code, cancelRec.Body.String())
	}
	var canceled AcquireJobEnvelope
	if err := json.Unmarshal(cancelRec.Body.Bytes(), &canceled); err != nil {
		t.Fatal(err)
	}
	if canceled.Status != "canceled" || canceled.Cancelable || canceled.Job.Status != "canceled" {
		t.Fatalf("expected canceled job response, got %+v", canceled)
	}

	// Second cancel on already-terminal job -> 409 Conflict.
	cancelAgainReq := httptest.NewRequest(http.MethodPost, "/api/operator/jobs/"+started.ID+"/cancel", nil)
	cancelAgainReq.Header.Set("Authorization", "Bearer "+token)
	cancelAgainRec := httptest.NewRecorder()
	srv.ServeHTTP(cancelAgainRec, cancelAgainReq)
	if cancelAgainRec.Code != http.StatusConflict {
		t.Fatalf("second cancel on terminal job = %d, want 409", cancelAgainRec.Code)
	}

	// Ensure active library, catalog, and packs remain 100% untouched.
	time.Sleep(60 * time.Millisecond)
	afterInv, err := scan(pilotRoot)
	if err != nil || len(afterInv.Entries) != len(initialInv.Entries) || len(afterInv.Unavailable) != 0 {
		t.Fatalf("library mutated after canceled acquisition: before=%d after=%+v err=%v", len(initialInv.Entries), afterInv, err)
	}
	packsRec := httptest.NewRecorder()
	srv.ServeHTTP(packsRec, httptest.NewRequest(http.MethodGet, "/api/packs", nil))
	if strings.Contains(packsRec.Body.String(), "san-juans-alpine-loop") {
		t.Fatalf("canceled acquisition leaked pack into /api/packs: %s", packsRec.Body.String())
	}
}

func TestAcquireFailureRetryAndLiveLibraryPackImport(t *testing.T) {
	pilotRoot, pilotShare, _ := setupPilotStyleLibraryAndPack(t)
	initialInv, err := scan(pilotRoot)
	if err != nil {
		t.Fatal(err)
	}
	sanJuansFixture := buildSanJuansFixtureBundle(t)

	stateDir := filepath.Join(t.TempDir(), "state")
	attemptFile := filepath.Join(t.TempDir(), "attempt.count")
	scriptPath := filepath.Join(t.TempDir(), "flaky-then-good-acquire.sh")

	// Attempt 1 copies fixture but corrupts trip-pack/map.pmtiles to prove atomic verification rejects tampered output.
	// Attempt 2 copies intact verified fixture so retry succeeds and live-imports archives + trip-pack.
	scriptBody := `#!/usr/bin/env bash
set -euo pipefail
OUT=""
REGION=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --region) REGION="$2"; shift 2 ;;
    --out) OUT="$2"; shift 2 ;;
    *) shift ;;
  esac
done
COUNT=0
if [ -f "` + attemptFile + `" ]; then
  COUNT="$(cat "` + attemptFile + `")"
fi
COUNT=$((COUNT + 1))
printf '%s' "$COUNT" > "` + attemptFile + `"

echo "==> [Stage 1] Extracting Protomaps basemap for $REGION"
cp -R "` + sanJuansFixture + `" "$OUT"
echo "==> [Stage 4b] Importing layers into Talus library, building search.sqlite trip pack & collection"
if [ "$COUNT" -eq 1 ]; then
  printf 'CORRUPT' >> "$OUT/trip-pack/map.pmtiles"
fi
echo "==> Completed $REGION"
`
	if err := os.WriteFile(scriptPath, []byte(scriptBody), 0755); err != nil {
		t.Fatal(err)
	}

	const token = "retry-import-secret"
	srv := handlerWithOptions(pilotRoot, "", nil, serveOptions{
		StateDir:      stateDir,
		OperatorToken: token,
		AcquireScript: scriptPath,
	}, withPackShare(pilotShare))

	// 1. Attempt 1 fails atomic SHA-256 verification and leaves existing library/packs untouched.
	acqReq := httptest.NewRequest(http.MethodPost, "/api/operator/catalog/san-juans-alpine-loop/acquire", nil)
	acqReq.Header.Set("Authorization", "Bearer "+token)
	acqRec := httptest.NewRecorder()
	srv.ServeHTTP(acqRec, acqReq)
	if acqRec.Code != http.StatusAccepted {
		t.Fatalf("attempt 1 acquire = %d: %s", acqRec.Code, acqRec.Body.String())
	}
	var firstJob AcquireJobEnvelope
	if err := json.Unmarshal(acqRec.Body.Bytes(), &firstJob); err != nil {
		t.Fatal(err)
	}

	failed := waitForOperatorJob(t, srv, token, firstJob.ID, func(j JobRecord) bool {
		return isTerminalJobStatus(j.Status)
	})
	if failed.Status != "failed" || failed.Cancelable || !strings.Contains(failed.Error, "trip-pack") {
		t.Fatalf("expected failed verification on attempt 1, got %+v", failed)
	}

	midInv, err := scan(pilotRoot)
	if err != nil || len(midInv.Entries) != len(initialInv.Entries) {
		t.Fatalf("corrupted attempt 1 leaked archives into active library: before=%d after=%d", len(initialInv.Entries), len(midInv.Entries))
	}

	// 2. Retry via POST /api/operator/jobs/{id}/retry -> 202 Accepted, succeeds, and hot-imports without restart!
	retryReq := httptest.NewRequest(http.MethodPost, "/api/operator/jobs/"+firstJob.ID+"/retry", nil)
	retryReq.Header.Set("Authorization", "Bearer "+token)
	retryRec := httptest.NewRecorder()
	srv.ServeHTTP(retryRec, retryReq)
	if retryRec.Code != http.StatusAccepted {
		t.Fatalf("POST retry = %d: %s", retryRec.Code, retryRec.Body.String())
	}
	var secondJob AcquireJobEnvelope
	if err := json.Unmarshal(retryRec.Body.Bytes(), &secondJob); err != nil {
		t.Fatal(err)
	}
	if secondJob.ID == "" || secondJob.ID == firstJob.ID || secondJob.RegionID != "san-juans-alpine-loop" {
		t.Fatalf("unexpected retry response: %+v", secondJob)
	}

	completed := waitForOperatorJob(t, srv, token, secondJob.ID, func(j JobRecord) bool {
		return isTerminalJobStatus(j.Status)
	})
	if completed.Status != "completed" || completed.Progress != 100 || completed.Cancelable ||
		len(completed.ImportedArchives) != 5 || completed.PackID != "san-juans-alpine-loop" {
		t.Fatalf("expected completed job with 5 imported archives and packId, got %+v", completed)
	}

	// 3. Verify GET /api/library immediately reflects all 5 new San Juans archives alongside Leadville!
	libRec := httptest.NewRecorder()
	srv.ServeHTTP(libRec, httptest.NewRequest(http.MethodGet, "/api/library", nil))
	if libRec.Code != http.StatusOK {
		t.Fatalf("GET /api/library = %d", libRec.Code)
	}
	var liveInv inventory
	if err := json.Unmarshal(libRec.Body.Bytes(), &liveInv); err != nil {
		t.Fatal(err)
	}
	if len(liveInv.Entries) != len(initialInv.Entries)+5 {
		t.Fatalf("expected %d total archives after live import, got %d", len(initialInv.Entries)+5, len(liveInv.Entries))
	}

	// 4. Verify GET /api/catalog immediately marks san-juans-alpine-loop installed=true!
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
	var sanJuansReg *CatalogRegion
	for i := range catPayload.Regions {
		if catPayload.Regions[i].ID == "san-juans-alpine-loop" {
			sanJuansReg = &catPayload.Regions[i]
			break
		}
	}
	if sanJuansReg == nil || !sanJuansReg.Installed ||
		!slices.Contains(sanJuansReg.InstalledLayers, "basemap") ||
		!slices.Contains(sanJuansReg.InstalledLayers, "contours") ||
		!slices.Contains(sanJuansReg.InstalledLayers, "land-management") ||
		!slices.Contains(sanJuansReg.InstalledLayers, "mvum") {
		t.Fatalf("expected san-juans-alpine-loop installed in /api/catalog, got %+v", sanJuansReg)
	}

	// 5. Verify GET /api/packs, GET /packs/san-juans-alpine-loop/manifest.json, and offline pack place search work immediately!
	packsRec := httptest.NewRecorder()
	srv.ServeHTTP(packsRec, httptest.NewRequest(http.MethodGet, "/api/packs", nil))
	if packsRec.Code != http.StatusOK {
		t.Fatalf("GET /api/packs = %d", packsRec.Code)
	}
	var packsPayload struct {
		Packs []PackSummary `json:"packs"`
	}
	if err := json.Unmarshal(packsRec.Body.Bytes(), &packsPayload); err != nil {
		t.Fatal(err)
	}
	foundSanJuansPack := false
	for _, p := range packsPayload.Packs {
		if p.ID == "san-juans-alpine-loop" && p.ManifestURL == "/packs/san-juans-alpine-loop/manifest.json" && p.PlaceCount == 2 {
			foundSanJuansPack = true
		}
	}
	if !foundSanJuansPack {
		t.Fatalf("expected san-juans-alpine-loop in /api/packs, got %+v", packsPayload.Packs)
	}

	manifestRec := httptest.NewRecorder()
	srv.ServeHTTP(manifestRec, httptest.NewRequest(http.MethodGet, "/packs/san-juans-alpine-loop/manifest.json", nil))
	if manifestRec.Code != http.StatusOK {
		t.Fatalf("GET /packs/san-juans-alpine-loop/manifest.json = %d", manifestRec.Code)
	}

	searchRec := httptest.NewRecorder()
	srv.ServeHTTP(searchRec, httptest.NewRequest(http.MethodGet, "/api/search?pack=san-juans-alpine-loop&q=Imogene", nil))
	if searchRec.Code != http.StatusOK || !strings.Contains(searchRec.Body.String(), "Imogene Pass") {
		t.Fatalf("GET /api/search?pack=san-juans-alpine-loop&q=Imogene = %d: %s", searchRec.Code, searchRec.Body.String())
	}
}

func TestAcquireLogByteAndLineCapping(t *testing.T) {
	root := t.TempDir()
	stateDir := filepath.Join(t.TempDir(), "state")
	scriptPath := filepath.Join(t.TempDir(), "noisy-script.sh")

	// Emit > 300 KiB of log lines and exit non-zero to verify capped log writer never deadlocks or bloats disk.
	scriptBody := `#!/usr/bin/env bash
python3 - <<'PY'
for i in range(4500):
    print(f"line-{i:04d} " + ("x" * 80))
PY
exit 1
`
	if err := os.WriteFile(scriptPath, []byte(scriptBody), 0755); err != nil {
		t.Fatal(err)
	}

	const token = "cap-log-secret"
	srv := handlerWithOptions(root, "", nil, serveOptions{
		StateDir:      stateDir,
		OperatorToken: token,
		AcquireScript: scriptPath,
	})

	acqReq := httptest.NewRequest(http.MethodPost, "/api/operator/catalog/moab-se-utah/acquire", nil)
	acqReq.Header.Set("Authorization", "Bearer "+token)
	acqRec := httptest.NewRecorder()
	srv.ServeHTTP(acqRec, acqReq)
	if acqRec.Code != http.StatusAccepted {
		t.Fatalf("acquire = %d", acqRec.Code)
	}
	var started AcquireJobEnvelope
	if err := json.Unmarshal(acqRec.Body.Bytes(), &started); err != nil {
		t.Fatal(err)
	}

	_ = waitForOperatorJob(t, srv, token, started.ID, func(j JobRecord) bool {
		return isTerminalJobStatus(j.Status)
	})

	logFile, err := jobLogFilePath(stateDir, started.ID)
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(logFile)
	if err != nil {
		t.Fatal(err)
	}
	if info.Size() > maxJobLogBytes+256 {
		t.Fatalf("expected capped log file <= %d bytes, got %d", maxJobLogBytes+256, info.Size())
	}

	logReq := httptest.NewRequest(http.MethodGet, "/api/operator/jobs/"+started.ID+"/logs", nil)
	logReq.Header.Set("Authorization", "Bearer "+token)
	logRec := httptest.NewRecorder()
	srv.ServeHTTP(logRec, logReq)
	if logRec.Code != http.StatusOK {
		t.Fatalf("GET capped logs = %d", logRec.Code)
	}
	var logPayload struct {
		Lines     []string `json:"lines"`
		Truncated bool     `json:"truncated"`
	}
	if err := json.Unmarshal(logRec.Body.Bytes(), &logPayload); err != nil {
		t.Fatal(err)
	}
	if !logPayload.Truncated || len(logPayload.Lines) > maxReturnedLogLines {
		t.Fatalf("expected truncated=true and <= %d lines, got truncated=%v len=%d", maxReturnedLogLines, logPayload.Truncated, len(logPayload.Lines))
	}
}
