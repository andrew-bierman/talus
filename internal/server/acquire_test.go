package server

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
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
		body   string
	}{
		{http.MethodPost, "/api/operator/catalog/san-juans-alpine-loop/acquire", ""},
		{http.MethodPost, "/api/operator/regions/acquire", `{"title":"Test","bbox":[6.7,45.8,7.0,46.0]}`},
		{http.MethodGet, "/api/operator/jobs/job-20261209T000000.000Z-deadbeef/logs", ""},
		{http.MethodPost, "/api/operator/jobs/job-20261209T000000.000Z-deadbeef/cancel", ""},
		{http.MethodPost, "/api/operator/jobs/job-20261209T000000.000Z-deadbeef/retry", ""},
	} {
		req := httptest.NewRequest(ep.method, ep.path, strings.NewReader(ep.body))
		if ep.body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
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
		body   string
	}{
		{http.MethodPost, "/api/operator/catalog/san-juans-alpine-loop/acquire", ""},
		{http.MethodPost, "/api/operator/regions/acquire", `{"title":"Test","bbox":[6.7,45.8,7.0,46.0]}`},
		{http.MethodGet, "/api/operator/jobs/job-20261209T000000.000Z-deadbeef/logs", ""},
		{http.MethodPost, "/api/operator/jobs/job-20261209T000000.000Z-deadbeef/cancel", ""},
		{http.MethodPost, "/api/operator/jobs/job-20261209T000000.000Z-deadbeef/retry", ""},
	} {
		req401 := httptest.NewRequest(ep.method, ep.path, strings.NewReader(ep.body))
		if ep.body != "" {
			req401.Header.Set("Content-Type", "application/json")
		}
		rec401 := httptest.NewRecorder()
		srv.ServeHTTP(rec401, req401)
		if rec401.Code != http.StatusUnauthorized {
			t.Fatalf("missing token %s %s = %d, want 401", ep.method, ep.path, rec401.Code)
		}

		req403 := httptest.NewRequest(ep.method, ep.path, strings.NewReader(ep.body))
		if ep.body != "" {
			req403.Header.Set("Content-Type", "application/json")
		}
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

func buildCustomHemisphereFixtureBundle(t *testing.T, slug, title, placeName string, bounds [4]float64, placeLon, placeLat float64) string {
	t.Helper()
	bundleDir := filepath.Join(t.TempDir(), slug+"-fixture")
	libDir := filepath.Join(bundleDir, "library")
	if err := os.MkdirAll(libDir, 0755); err != nil {
		t.Fatal(err)
	}

	pmPath := buildSyntheticPMTiles(t, slug+"-basemap.pmtiles", 1, 4, 14, bounds, map[string]any{
		"vector_layers": []map[string]any{{"id": "earth"}, {"id": "roads"}, {"id": "places"}},
	})
	imported, err := importArchive(libDir, pmPath, entry{
		Role:        "basemap",
		Vintage:     "2026-12-10",
		Title:       title + " Basemap",
		Source:      "https://build.protomaps.com/20261210.pmtiles",
		Attribution: "© OpenStreetMap contributors, Protomaps",
		License:     "ODbL-1.0",
	}, "")
	if err != nil {
		t.Fatal(err)
	}

	poisPath := filepath.Join(t.TempDir(), slug+"-pois.geojson")
	poisJSON := fmt.Sprintf(`{
  "type": "FeatureCollection",
  "features": [
    {"type": "Feature", "geometry": {"type": "Point", "coordinates": [%.5f, %.5f]}, "properties": {"name": %q, "natural": "peak"}}
  ]
}`, placeLon, placeLat, placeName)
	if err := os.WriteFile(poisPath, []byte(poisJSON), 0644); err != nil {
		t.Fatal(err)
	}

	packDir := filepath.Join(bundleDir, "trip-pack")
	seedManifest := packManifest{Version: 1}
	seedManifest.Places.Source = "https://overpass-api.de/api/interpreter"
	seedManifest.Places.License = "ODbL-1.0"
	seedManifest.Places.Attribution = "© OpenStreetMap contributors"
	if err := buildPack(context.Background(), libDir, imported.ID, poisPath, packDir, &seedManifest); err != nil {
		t.Fatal(err)
	}
	return bundleDir
}

func TestCustomRegionAcquireAllFourHemispheresValidationAndRetry(t *testing.T) {
	// Start with an empty library + empty state directory (zero Leadville data!).
	root := t.TempDir()
	stateDir := filepath.Join(t.TempDir(), "state")
	const token = "global-custom-acquire-token"

	type hemisphereCase struct {
		hemisphere string
		reqID      string
		expectSlug string
		title      string
		bounds     [4]float64
		skipAerial bool
		placeName  string
		placeLon   float64
		placeLat   float64
		fixtureDir string
	}

	cases := []hemisphereCase{
		{
			hemisphere: "NW",
			reqID:      "olympic-high-country",
			expectSlug: "olympic-high-country",
			title:      "Olympic High Country",
			bounds:     [4]float64{-123.90, 47.75, -123.45, 48.05},
			skipAerial: true,
			placeName:  "Mount Olympus",
			placeLon:   -123.7066,
			placeLat:   47.7998,
		},
		{
			hemisphere: "NE",
			reqID:      "", // derived slug from title
			expectSlug: "chamonix-mont-blanc",
			title:      "Chamonix Mont-Blanc",
			bounds:     [4]float64{6.70, 45.80, 7.05, 46.05},
			skipAerial: false,
			placeName:  "Aiguille du Midi",
			placeLon:   6.8874,
			placeLat:   45.8789,
		},
		{
			hemisphere: "SW",
			reqID:      "el-chalten-fitz-roy",
			expectSlug: "el-chalten-fitz-roy",
			title:      "El Chalten Fitz Roy",
			bounds:     [4]float64{-73.15, -49.45, -72.75, -49.15},
			skipAerial: false,
			placeName:  "Cerro Fitz Roy",
			placeLon:   -73.0432,
			placeLat:   -49.2713,
		},
		{
			hemisphere: "SE",
			reqID:      "queenstown-remarkables",
			expectSlug: "queenstown-remarkables",
			// Include shell metacharacters in title to prove exec.CommandContext arg slice never invokes shell interpolation.
			title:      "Queenstown $(touch /nonexistent/pwned); `id`",
			bounds:     [4]float64{168.35, -45.25, 169.10, -44.80},
			skipAerial: true,
			placeName:  "The Remarkables",
			placeLon:   168.8130,
			placeLat:   -45.0540,
		},
	}

	fixtureMapPath := filepath.Join(t.TempDir(), "fixtures.json")
	fixtureBySlug := map[string]string{}
	for i := range cases {
		cases[i].fixtureDir = buildCustomHemisphereFixtureBundle(
			t,
			cases[i].expectSlug,
			cases[i].title,
			cases[i].placeName,
			cases[i].bounds,
			cases[i].placeLon,
			cases[i].placeLat,
		)
		fixtureBySlug[cases[i].expectSlug] = cases[i].fixtureDir
	}
	fixtureJSON, err := json.Marshal(fixtureBySlug)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(fixtureMapPath, fixtureJSON, 0644); err != nil {
		t.Fatal(err)
	}

	argvLogPath := filepath.Join(t.TempDir(), "argv-records.jsonl")
	overlapLogPath := filepath.Join(t.TempDir(), "active-concurrency.log")
	failOnceMarker := filepath.Join(t.TempDir(), "se-fail-once.marker")
	scriptPath := filepath.Join(t.TempDir(), "custom-global-acquire.sh")

	// Python helper script records exact argv (proving zero shell expansion), tracks active subprocess concurrency,
	// simulates one failure on queenstown-remarkables first run to test custom job retry, and copies the verified fixture.
	scriptBody := `#!/usr/bin/env python3
import json, os, shutil, sys, time

argv = sys.argv[1:]
parsed = {"flags": []}
i = 0
while i < len(argv):
    k = argv[i]
    if k in ("--region", "--id", "--bbox", "--title", "--out") and i + 1 < len(argv):
        parsed[k[2:]] = argv[i + 1]
        i += 2
    else:
        parsed["flags"].append(k)
        i += 1

lock_path = ` + fmt.Sprintf("%q", overlapLogPath) + ` + ".active"
overlap_detected = os.path.exists(lock_path)
open(lock_path, "w").write(parsed.get("id", ""))
try:
    with open(` + fmt.Sprintf("%q", overlapLogPath) + `, "a") as fh:
        fh.write(f"start:{parsed.get('id')}:overlap={overlap_detected}\n")
    with open(` + fmt.Sprintf("%q", argvLogPath) + `, "a") as fh:
        fh.write(json.dumps(parsed) + "\n")

    print(f"==> [Stage 1] Extracting Protomaps basemap for {parsed.get('id')} ({parsed.get('bbox')})", flush=True)
    time.sleep(0.04)
    print("==> [Stage 2] Skipping US federal BLM SMA & USFS MVUM overlays (outside US coverage or --no-us-overlays)", flush=True)
    print("==> [Stage 3] Skipping USGS 3DEP terrain & USGS aerial imagery (outside US coverage or --no-us-overlays)", flush=True)

    slug = parsed["id"]
    if slug == "queenstown-remarkables" and not os.path.exists(` + fmt.Sprintf("%q", failOnceMarker) + `):
        open(` + fmt.Sprintf("%q", failOnceMarker) + `, "w").write("1")
        print("simulated transient upstream mirror timeout", file=sys.stderr, flush=True)
        sys.exit(1)

    fixtures = json.load(open(` + fmt.Sprintf("%q", fixtureMapPath) + `))
    shutil.copytree(fixtures[slug], parsed["out"])
    print(f"==> Completed {slug}", flush=True)
finally:
    if os.path.exists(lock_path):
        os.remove(lock_path)
`
	if err := os.WriteFile(scriptPath, []byte(scriptBody), 0755); err != nil {
		t.Fatal(err)
	}

	srv := handlerWithOptions(root, "", nil, serveOptions{
		StateDir:      stateDir,
		OperatorToken: token,
		AcquireScript: scriptPath,
	})

	// 1. Strict 422 validation against oversized (> 6x6 deg), inverted, out-of-range, degenerate boxes, and bad slugs/titles.
	invalidBodies := []struct {
		name string
		body string
	}{
		{"oversized_lon_span", `{"title":"Too Wide NZ","bbox":[168.0,-45.2,174.5,-44.8]}`},
		{"oversized_lat_span", `{"title":"Too Tall Alps","bbox":[6.5,40.0,7.5,46.5]}`},
		{"inverted_west_east", `{"title":"Inverted Lon","bbox":[7.05,45.8,6.70,46.05]}`},
		{"inverted_south_north", `{"title":"Inverted Lat","bbox":[-73.15,-49.15,-72.75,-49.45]}`},
		{"west_below_minus_180", `{"title":"Out of WGS84 W","bbox":[-181.0,10.0,-179.0,11.0]}`},
		{"east_above_180", `{"title":"Out of WGS84 E","bbox":[179.0,-45.0,181.0,-44.0]}`},
		{"south_below_minus_85", `{"title":"Polar South","bbox":[10.0,-86.0,11.0,-84.0]}`},
		{"north_above_85", `{"title":"Polar North","bbox":[10.0,84.0,11.0,86.0]}`},
		{"degenerate_zero_area", `{"title":"Tiny Point","bbox":[6.80,45.90,6.8002,45.9002]}`},
		{"wrong_bbox_arity", `{"title":"Three Coords","bbox":[6.7,45.8,7.0]}`},
		{"empty_title", `{"title":"   ","bbox":[6.7,45.8,7.0,46.0]}`},
		{"control_char_title", "{\"title\":\"Bad\\nTitle\",\"bbox\":[6.7,45.8,7.0,46.0]}"},
		{"reserved_custom_id", `{"id":"custom","title":"Reserved Slug","bbox":[6.7,45.8,7.0,46.0]}`},
		{"path_traversal_id", `{"id":"../escape","title":"Traversal Slug","bbox":[6.7,45.8,7.0,46.0]}`},
	}
	for _, tc := range invalidBodies {
		req := httptest.NewRequest(http.MethodPost, "/api/operator/regions/acquire", strings.NewReader(tc.body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnprocessableEntity {
			t.Fatalf("case %s = %d (%s), want 422", tc.name, rec.Code, rec.Body.String())
		}
	}
	if jobs, err := readJobRecords(stateDir); err != nil || len(jobs) != 0 {
		t.Fatalf("expected zero jobs recorded after invalid 422 requests, got %+v (%v)", jobs, err)
	}

	// 2. Fire NW, NE, SW concurrently to prove single-active-job mutex serialization + all hemispheres succeeding!
	startedJobs := make([]AcquireJobEnvelope, 3)
	for i := 0; i < 3; i++ {
		c := cases[i]
		payload, _ := json.Marshal(map[string]any{
			"id":         c.reqID,
			"title":      c.title,
			"bbox":       c.bounds,
			"skipAerial": c.skipAerial,
		})
		req := httptest.NewRequest(http.MethodPost, "/api/operator/regions/acquire", bytes.NewReader(payload))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)
		if rec.Code != http.StatusAccepted {
			t.Fatalf("%s POST /api/operator/regions/acquire = %d: %s", c.hemisphere, rec.Code, rec.Body.String())
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &startedJobs[i]); err != nil {
			t.Fatal(err)
		}
		if startedJobs[i].RegionID != c.expectSlug || !startedJobs[i].Custom {
			t.Fatalf("%s unexpected started envelope: %+v", c.hemisphere, startedJobs[i])
		}
	}

	for i := 0; i < 3; i++ {
		done := waitForOperatorJob(t, srv, token, startedJobs[i].ID, func(j JobRecord) bool {
			return isTerminalJobStatus(j.Status)
		})
		if done.Status != "completed" || done.PackID != cases[i].expectSlug || len(done.ImportedArchives) != 1 {
			t.Fatalf("%s custom acquire failed: %+v", cases[i].hemisphere, done)
		}
	}

	// 3. Fire SE (Queenstown): first attempt fails cleanly, then POST /api/operator/jobs/{id}/retry succeeds with preserved custom BBox & title!
	se := cases[3]
	seBody, _ := json.Marshal(map[string]any{
		"id":         se.reqID,
		"title":      se.title,
		"bbox":       se.bounds,
		"skipAerial": se.skipAerial,
	})
	seReq := httptest.NewRequest(http.MethodPost, "/api/operator/regions/acquire", bytes.NewReader(seBody))
	seReq.Header.Set("Content-Type", "application/json")
	seReq.Header.Set("Authorization", "Bearer "+token)
	seRec := httptest.NewRecorder()
	srv.ServeHTTP(seRec, seReq)
	if seRec.Code != http.StatusAccepted {
		t.Fatalf("SE POST /api/operator/regions/acquire = %d: %s", seRec.Code, seRec.Body.String())
	}
	var seFirst AcquireJobEnvelope
	if err := json.Unmarshal(seRec.Body.Bytes(), &seFirst); err != nil {
		t.Fatal(err)
	}
	seFailed := waitForOperatorJob(t, srv, token, seFirst.ID, func(j JobRecord) bool {
		return isTerminalJobStatus(j.Status)
	})
	if seFailed.Status != "failed" || !seFailed.Custom || seFailed.BBox == nil || *seFailed.BBox != se.bounds {
		t.Fatalf("expected failed custom SE job preserving bbox, got %+v", seFailed)
	}

	retryReq := httptest.NewRequest(http.MethodPost, "/api/operator/jobs/"+seFirst.ID+"/retry", nil)
	retryReq.Header.Set("Authorization", "Bearer "+token)
	retryRec := httptest.NewRecorder()
	srv.ServeHTTP(retryRec, retryReq)
	if retryRec.Code != http.StatusAccepted {
		t.Fatalf("SE custom job retry = %d: %s", retryRec.Code, retryRec.Body.String())
	}
	var seRetried AcquireJobEnvelope
	if err := json.Unmarshal(retryRec.Body.Bytes(), &seRetried); err != nil {
		t.Fatal(err)
	}
	seDone := waitForOperatorJob(t, srv, token, seRetried.ID, func(j JobRecord) bool {
		return isTerminalJobStatus(j.Status)
	})
	if seDone.Status != "completed" || seDone.PackID != se.expectSlug || len(seDone.ImportedArchives) != 1 {
		t.Fatalf("expected completed SE custom job on retry, got %+v", seDone)
	}

	// 4. Verify zero concurrent subprocess overlap (single-active-job semaphore).
	overlapData, err := os.ReadFile(overlapLogPath)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(overlapData), "overlap=True") {
		t.Fatalf("single-active-job semaphore violated: %s", string(overlapData))
	}

	// 5. Verify exact argv passed to prepare-region.sh (including literal unexpanded shell metacharacters in SE title).
	argvRaw, err := os.ReadFile(argvLogPath)
	if err != nil {
		t.Fatal(err)
	}
	type argvRecord struct {
		Region string   `json:"region"`
		ID     string   `json:"id"`
		BBox   string   `json:"bbox"`
		Title  string   `json:"title"`
		Flags  []string `json:"flags"`
	}
	bySlugArgv := map[string]argvRecord{}
	for _, line := range strings.Split(strings.TrimSpace(string(argvRaw)), "\n") {
		var rec argvRecord
		if err := json.Unmarshal([]byte(line), &rec); err != nil {
			t.Fatal(err)
		}
		if rec.Region != "custom" {
			t.Fatalf("expected --region custom, got %+v", rec)
		}
		bySlugArgv[rec.ID] = rec
	}
	for _, c := range cases {
		rec, ok := bySlugArgv[c.expectSlug]
		if !ok {
			t.Fatalf("missing argv record for %s (%s)", c.hemisphere, c.expectSlug)
		}
		if rec.Title != c.title || rec.BBox != formatCustomBBoxArg(c.bounds) {
			t.Fatalf("%s argv mismatch: got %+v, want title=%q bbox=%q", c.hemisphere, rec, c.title, formatCustomBBoxArg(c.bounds))
		}
		if slices.Contains(rec.Flags, "--skip-aerial") != c.skipAerial {
			t.Fatalf("%s --skip-aerial flag mismatch: got %v, want %v", c.hemisphere, rec.Flags, c.skipAerial)
		}
	}

	// 6. Verify GET /api/library, GET /api/packs, and GET /api/search immediately serve all 4 hemispheres with zero Leadville data!
	libRec := httptest.NewRecorder()
	srv.ServeHTTP(libRec, httptest.NewRequest(http.MethodGet, "/api/library", nil))
	if libRec.Code != http.StatusOK || strings.Contains(strings.ToLower(libRec.Body.String()), "leadville") {
		t.Fatalf("unexpected /api/library response: %d %s", libRec.Code, libRec.Body.String())
	}
	var liveInv inventory
	if err := json.Unmarshal(libRec.Body.Bytes(), &liveInv); err != nil {
		t.Fatal(err)
	}
	if len(liveInv.Entries) != 4 {
		t.Fatalf("expected 4 global archives across 4 hemispheres, got %d", len(liveInv.Entries))
	}

	for _, c := range cases {
		q := strings.Fields(c.placeName)[len(strings.Fields(c.placeName))-1]
		sRec := httptest.NewRecorder()
		srv.ServeHTTP(sRec, httptest.NewRequest(http.MethodGet, "/api/search?pack="+c.expectSlug+"&q="+q, nil))
		if sRec.Code != http.StatusOK || !strings.Contains(sRec.Body.String(), c.placeName) {
			t.Fatalf("%s search for %q in pack %s failed: %d %s", c.hemisphere, c.placeName, c.expectSlug, sRec.Code, sRec.Body.String())
		}
	}
}

func TestAcquireBuildRoutingValhallaPresentAndAbsent(t *testing.T) {
	root := t.TempDir()
	stateDir := filepath.Join(t.TempDir(), "state")
	const token = "routing-acquire-token"

	nzBounds := [4]float64{168.35, -45.25, 169.10, -44.80}
	nzFixture := buildCustomHemisphereFixtureBundle(
		t,
		"queenstown-southern-alps-nz",
		"Queenstown & Southern Alps, NZ",
		"The Remarkables",
		nzBounds,
		168.8130,
		-45.0540,
	)

	argvLog := filepath.Join(t.TempDir(), "routing-argv.log")
	scriptPath := filepath.Join(t.TempDir(), "routing-prep.sh")
	scriptBody := `#!/usr/bin/env python3
import os, shutil, sys
argv = sys.argv[1:]
with open(` + fmt.Sprintf("%q", argvLog) + `, "a") as fh:
    fh.write(" ".join(argv) + "\n")
out = argv[argv.index("--out") + 1]
shutil.copytree(` + fmt.Sprintf("%q", nzFixture) + `, out)
if "--with-routing-pbf" in argv:
    os.makedirs(os.path.join(out, "routing"), exist_ok=True)
    with open(os.path.join(out, "routing", "region.osm.pbf"), "wb") as pbf:
        pbf.write(b"MOCK-OSM-PBF-HIGHWAYS")
print("==> Completed routing-capable bundle", flush=True)
`
	if err := os.WriteFile(scriptPath, []byte(scriptBody), 0755); err != nil {
		t.Fatal(err)
	}

	srv := handlerWithOptions(root, "", nil, serveOptions{
		StateDir:      stateDir,
		OperatorToken: token,
		AcquireScript: scriptPath,
	})

	// Case 1: valhalla_build_tiles unavailable -> non-fatal skip notice in job logs, job still completes cleanly!
	t.Setenv("TALUS_VALHALLA_BUILD_TILES_BIN", "")
	catReq := httptest.NewRequest(http.MethodPost, "/api/operator/catalog/queenstown-southern-alps-nz/acquire", strings.NewReader(`{"buildRouting":true}`))
	catReq.Header.Set("Content-Type", "application/json")
	catReq.Header.Set("Authorization", "Bearer "+token)
	catRec := httptest.NewRecorder()
	srv.ServeHTTP(catRec, catReq)
	if catRec.Code != http.StatusAccepted {
		t.Fatalf("catalog acquire with buildRouting = %d: %s", catRec.Code, catRec.Body.String())
	}
	var catJob AcquireJobEnvelope
	if err := json.Unmarshal(catRec.Body.Bytes(), &catJob); err != nil {
		t.Fatal(err)
	}
	if !catJob.BuildRouting {
		t.Fatalf("expected buildRouting=true on job record, got %+v", catJob)
	}
	catDone := waitForOperatorJob(t, srv, token, catJob.ID, func(j JobRecord) bool {
		return isTerminalJobStatus(j.Status)
	})
	if catDone.Status != "completed" {
		t.Fatalf("expected completed job when valhalla_build_tiles is absent, got %+v", catDone)
	}
	logReq1 := httptest.NewRequest(http.MethodGet, "/api/operator/jobs/"+catJob.ID+"/logs", nil)
	logReq1.Header.Set("Authorization", "Bearer "+token)
	logRec1 := httptest.NewRecorder()
	srv.ServeHTTP(logRec1, logReq1)
	if !strings.Contains(logRec1.Body.String(), "valhalla_build_tiles is not available") {
		t.Fatalf("expected non-fatal Valhalla skip notice in job logs, got %s", logRec1.Body.String())
	}

	// Case 2: valhalla_build_tiles available -> builds Valhalla tiles into <state>/routing/valhalla_tiles!
	mockValhallaBin := filepath.Join(t.TempDir(), "mock-valhalla-build-tiles")
	mockValhallaBody := `#!/usr/bin/env python3
import json, os, sys
args = sys.argv[1:]
cfg_path = args[args.index("-c") + 1]
pbf_path = args[-1]
assert os.path.isfile(pbf_path), pbf_path
cfg = json.load(open(cfg_path))
tile_dir = cfg["mjolnir"]["tile_dir"]
out_tile = os.path.join(tile_dir, "0", "000", "000.gph")
os.makedirs(os.path.dirname(out_tile), exist_ok=True)
with open(out_tile, "wb") as fh:
    fh.write(b"VALHALLA-GRAPH-TILE")
print("Built 1 routing graph tile", flush=True)
`
	if err := os.WriteFile(mockValhallaBin, []byte(mockValhallaBody), 0755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("TALUS_VALHALLA_BUILD_TILES_BIN", mockValhallaBin)

	custReq := httptest.NewRequest(http.MethodPost, "/api/operator/regions/acquire", strings.NewReader(`{
		"id": "queenstown-4x4-corridor",
		"title": "Queenstown 4x4 Corridor",
		"bbox": [168.35, -45.25, 169.10, -44.80],
		"buildRouting": true
	}`))
	custReq.Header.Set("Content-Type", "application/json")
	custReq.Header.Set("Authorization", "Bearer "+token)
	custRec := httptest.NewRecorder()
	srv.ServeHTTP(custRec, custReq)
	if custRec.Code != http.StatusAccepted {
		t.Fatalf("custom acquire with buildRouting = %d: %s", custRec.Code, custRec.Body.String())
	}
	var custJob AcquireJobEnvelope
	if err := json.Unmarshal(custRec.Body.Bytes(), &custJob); err != nil {
		t.Fatal(err)
	}
	custDone := waitForOperatorJob(t, srv, token, custJob.ID, func(j JobRecord) bool {
		return isTerminalJobStatus(j.Status)
	})
	if custDone.Status != "completed" || !custDone.BuildRouting {
		t.Fatalf("expected completed custom job with buildRouting=true, got %+v", custDone)
	}

	if _, err := os.Stat(filepath.Join(stateDir, "routing", "valhalla_tiles", "0", "000", "000.gph")); err != nil {
		t.Fatalf("expected built Valhalla graph tile in <state>/routing/valhalla_tiles: %v", err)
	}
	if _, err := os.Stat(filepath.Join(stateDir, "routing", "queenstown-4x4-corridor.osm.pbf")); err != nil {
		t.Fatalf("expected saved routing PBF in <state>/routing/: %v", err)
	}
	if _, err := os.Stat(filepath.Join(stateDir, "routing", "valhalla.json")); err != nil {
		t.Fatalf("expected valhalla.json in <state>/routing/: %v", err)
	}

	argvData, err := os.ReadFile(argvLog)
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(argvData)), "\n")
	if len(lines) != 2 || !strings.Contains(lines[0], "--with-routing-pbf") || !strings.Contains(lines[1], "--with-routing-pbf") {
		t.Fatalf("expected --with-routing-pbf on both catalog and custom invocations, got %v", lines)
	}
}
