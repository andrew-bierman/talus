package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

func TestOperatorAuthDisabledAndConstantTimeTokenEnforcement(t *testing.T) {
	srcV1, basemapV1, _ := createTestFlatLibrary(t, "Operator v1", -1061_000_000)
	bundleV1 := filepath.Join(t.TempDir(), "v1")
	if _, err := buildCollectionFromLibrary(buildCollectionInput{
		FromLibrary: srcV1,
		OutDir:      bundleV1,
		ID:          "leadville",
		Version:     "1.0.0",
		Title:       "Operator v1",
		Vintage:     "2026-11-01",
		Source:      "https://example.org/v1",
		License:     "ODbL-1.0",
		Attribution: "OSM",
	}); err != nil {
		t.Fatal(err)
	}

	fieldRoot := t.TempDir()
	stateDir := filepath.Join(t.TempDir(), "state")
	if _, err := stageCollection(fieldRoot, stateDir, bundleV1, "cli"); err != nil {
		t.Fatal(err)
	}

	// 1. Unset / whitespace token: ALL operator endpoints must return 503 Service Unavailable.
	disabledSrv := handlerWithOptions(fieldRoot, "", nil, serveOptions{
		ListenAddr:    "127.0.0.1:8090",
		StateDir:      stateDir,
		OperatorToken: "   ",
	})
	for _, tc := range []struct {
		method string
		path   string
	}{
		{http.MethodPost, "/api/operator/collections/leadville@1.0.0/activate"},
		{http.MethodPost, "/api/operator/collections/rollback"},
		{http.MethodGet, "/api/operator/jobs"},
		{http.MethodGet, "/api/operator/services/health"},
	} {
		req := httptest.NewRequest(tc.method, tc.path, nil)
		req.Header.Set("Authorization", "Bearer any-token-attempt")
		rec := httptest.NewRecorder()
		disabledSrv.ServeHTTP(rec, req)
		if rec.Code != http.StatusServiceUnavailable {
			t.Fatalf("disabled %s %s = %d (%s), want 503", tc.method, tc.path, rec.Code, rec.Body.String())
		}
	}

	// Confirm collection was NOT activated while operator controls were disabled.
	if _, err := os.Lstat(filepath.Join(fieldRoot, "active")); !os.IsNotExist(err) {
		t.Fatalf("collection mutated while operator token was unset: %v", err)
	}

	// 2. Configured token: reject missing (401) and wrong tokens (403) before permitting valid Bearer token.
	const realToken = "talus-rig-secret-token-2026"
	authSrv := handlerWithOptions(fieldRoot, "", nil, serveOptions{
		ListenAddr:    "127.0.0.1:8090",
		StateDir:      stateDir,
		OperatorToken: realToken,
	})

	recMissing := httptest.NewRecorder()
	authSrv.ServeHTTP(recMissing, httptest.NewRequest(http.MethodPost, "/api/operator/collections/leadville@1.0.0/activate", nil))
	if recMissing.Code != http.StatusUnauthorized {
		t.Fatalf("missing token = %d, want 401", recMissing.Code)
	}

	for _, wrong := range []string{
		"wrong",
		"talus-rig-secret-token-2027",
		"TALUS-RIG-SECRET-TOKEN-2026",
		realToken + "-extra",
	} {
		req := httptest.NewRequest(http.MethodPost, "/api/operator/collections/leadville@1.0.0/activate", nil)
		req.Header.Set("Authorization", "Bearer "+wrong)
		rec := httptest.NewRecorder()
		authSrv.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("wrong token %q = %d, want 403", wrong, rec.Code)
		}
	}
	if _, err := os.Lstat(filepath.Join(fieldRoot, "active")); !os.IsNotExist(err) {
		t.Fatal("unauthorized request mutated active collection")
	}

	// Valid Bearer token succeeds and activates v1.
	reqOK := httptest.NewRequest(http.MethodPost, "/api/operator/collections/leadville@1.0.0/activate", nil)
	reqOK.Header.Set("Authorization", "Bearer "+realToken)
	recOK := httptest.NewRecorder()
	authSrv.ServeHTTP(recOK, reqOK)
	if recOK.Code != http.StatusOK || !strings.Contains(recOK.Body.String(), `"state":"active"`) {
		t.Fatalf("authorized activate = %d %s", recOK.Code, recOK.Body.String())
	}

	libRec := httptest.NewRecorder()
	authSrv.ServeHTTP(libRec, httptest.NewRequest(http.MethodGet, "/api/library", nil))
	if libRec.Code != http.StatusOK || !strings.Contains(libRec.Body.String(), basemapV1.ID) {
		t.Fatalf("/api/library after operator activate = %d %s", libRec.Code, libRec.Body.String())
	}
}

func TestOperatorLifecycleRollbackAndPersistentJobs(t *testing.T) {
	srcV1, basemapV1, _ := createTestFlatLibrary(t, "Rig v1", -1061_000_000)
	srcV2, basemapV2, _ := createTestFlatLibrary(t, "Rig v2", -1060_500_000)
	srcV3, basemapV3, _ := createTestFlatLibrary(t, "Rig v3", -1060_000_000)

	makeBundle := func(src, ver string) string {
		out := filepath.Join(t.TempDir(), "bundle-"+ver)
		if _, err := buildCollectionFromLibrary(buildCollectionInput{
			FromLibrary: src,
			OutDir:      out,
			ID:          "leadville",
			Version:     ver,
			Title:       "Leadville " + ver,
			Vintage:     "2026-11-29",
			Source:      "https://example.org/leadville",
			License:     "ODbL-1.0",
			Attribution: "OSM",
		}); err != nil {
			t.Fatal(err)
		}
		return out
	}

	fieldRoot := t.TempDir()
	stateDir := filepath.Join(t.TempDir(), "operator-state")
	for _, b := range []string{makeBundle(srcV1, "1.0.0"), makeBundle(srcV2, "2.0.0"), makeBundle(srcV3, "3.0.0")} {
		if _, err := stageCollection(fieldRoot, stateDir, b, "cli"); err != nil {
			t.Fatal(err)
		}
	}

	// Tamper with staged 3.0.0 after staging to verify activate re-checks SHA-256 and records failure.
	tamperedFile := filepath.Join(fieldRoot, "staging", "leadville@3.0.0", basemapV3.ID, "archive.pmtiles")
	raw, err := os.ReadFile(tamperedFile)
	if err != nil {
		t.Fatal(err)
	}
	raw[len(raw)-1] ^= 0x55
	if err := os.WriteFile(tamperedFile, raw, 0644); err != nil {
		t.Fatal(err)
	}

	const token = "operator-lifecycle-token"
	opts := serveOptions{
		ListenAddr:    "192.168.4.1:8090",
		StateDir:      stateDir,
		OperatorToken: token,
	}
	srv := handlerWithOptions(fieldRoot, "", nil, opts)
	callOp := func(method, path string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, nil)
		req.Header.Set("X-Talus-Operator-Token", token)
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)
		return rec
	}

	// Rollback before any previous version exists -> 409 Conflict.
	if rec := callOp(http.MethodPost, "/api/operator/collections/rollback"); rec.Code != http.StatusConflict {
		t.Fatalf("rollback without previous = %d %s, want 409", rec.Code, rec.Body.String())
	}

	if rec := callOp(http.MethodPost, "/api/operator/collections/leadville@1.0.0/activate"); rec.Code != http.StatusOK {
		t.Fatalf("activate 1.0.0 = %d %s", rec.Code, rec.Body.String())
	}
	if rec := callOp(http.MethodPost, "/api/operator/collections/leadville@2.0.0/activate"); rec.Code != http.StatusOK {
		t.Fatalf("activate 2.0.0 = %d %s", rec.Code, rec.Body.String())
	}

	// Activating tampered 3.0.0 must fail with 422 and keep 2.0.0 serving!
	if rec := callOp(http.MethodPost, "/api/operator/collections/leadville@3.0.0/activate"); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("activate tampered 3.0.0 = %d %s, want 422", rec.Code, rec.Body.String())
	}
	libRec := httptest.NewRecorder()
	srv.ServeHTTP(libRec, httptest.NewRequest(http.MethodGet, "/api/library", nil))
	if !strings.Contains(libRec.Body.String(), basemapV2.ID) || strings.Contains(libRec.Body.String(), basemapV3.ID) {
		t.Fatalf("expected v2 to remain active after failed v3 activation, got %s", libRec.Body.String())
	}

	// Rollback restores 1.0.0.
	if rec := callOp(http.MethodPost, "/api/operator/collections/rollback"); rec.Code != http.StatusOK {
		t.Fatalf("rollback to 1.0.0 = %d %s", rec.Code, rec.Body.String())
	}
	libAfterRollback := httptest.NewRecorder()
	srv.ServeHTTP(libAfterRollback, httptest.NewRequest(http.MethodGet, "/api/library", nil))
	if !strings.Contains(libAfterRollback.Body.String(), basemapV1.ID) {
		t.Fatalf("expected v1 after rollback, got %s", libAfterRollback.Body.String())
	}

	// Recreate server to verify persistent job ledger survives process restart.
	restarted := handlerWithOptions(fieldRoot, "", nil, opts)
	jobsReq := httptest.NewRequest(http.MethodGet, "/api/operator/jobs", nil)
	jobsReq.Header.Set("Authorization", "Bearer "+token)
	jobsRec := httptest.NewRecorder()
	restarted.ServeHTTP(jobsRec, jobsReq)
	if jobsRec.Code != http.StatusOK {
		t.Fatalf("GET /api/operator/jobs = %d %s", jobsRec.Code, jobsRec.Body.String())
	}
	var parsed struct {
		Jobs []JobRecord `json:"jobs"`
	}
	if err := json.Unmarshal(jobsRec.Body.Bytes(), &parsed); err != nil {
		t.Fatal(err)
	}
	if len(parsed.Jobs) < 7 {
		t.Fatalf("expected at least 7 persistent job records, got %d: %+v", len(parsed.Jobs), parsed.Jobs)
	}
	foundFailedV3 := false
	for _, j := range parsed.Jobs {
		if j.Action == "activate" && j.Target == "leadville@3.0.0" && j.Status == "failed" && strings.Contains(j.Error, "checksum") {
			foundFailedV3 = true
		}
	}
	if !foundFailedV3 {
		t.Fatalf("did not find failed leadville@3.0.0 activation in job ledger: %+v", parsed.Jobs)
	}
}

func TestOperatorServicesHealthProbesHTTPBoundaries(t *testing.T) {
	var routingHealthy atomic.Bool
	martinSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/catalog" {
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"tiles":{}}`))
			return
		}
		http.NotFound(w, r)
	}))
	defer martinSrv.Close()

	kiwixSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("<html>Kiwix</html>"))
	}))
	defer kiwixSrv.Close()

	valhallaSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/status" && routingHealthy.Load() {
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"version":"3.5.1"}`))
			return
		}
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer valhallaSrv.Close()

	fieldRoot, _, _ := createTestFlatLibrary(t, "Health Probe Lib", -1061_000_000)
	services := map[string]string{
		"MARTIN":  martinSrv.URL + "/catalog",
		"KIWIX":   kiwixSrv.URL,
		"ROUTING": valhallaSrv.URL, // Base URL without /status -> probes /status automatically!
	}
	const token = "health-check-token"
	srv := handlerWithOptions(fieldRoot, "", services, serveOptions{
		ListenAddr:    "192.168.10.5:8090",
		StateDir:      t.TempDir(),
		OperatorToken: token,
	})

	fetchHealth := func() map[string]any {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "/api/operator/services/health", nil)
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("services/health = %d %s", rec.Code, rec.Body.String())
		}
		var body map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		return body
	}

	// Initially Valhalla returns 503 -> overall degraded, Martin & Kiwix healthy, Search & Atlas unconfigured.
	degraded := fetchHealth()
	if degraded["status"] != "degraded" {
		t.Fatalf("expected overall status degraded while Valhalla is 503, got %v", degraded["status"])
	}

	// Bring Valhalla healthy -> overall healthy.
	routingHealthy.Store(true)
	healthy := fetchHealth()
	if healthy["status"] != "healthy" {
		t.Fatalf("expected overall status healthy once Valhalla recovered, got %+v", healthy)
	}
}

func TestOpenAPIAndZeroDockerSocketExposure(t *testing.T) {
	srv := handler(t.TempDir(), "", nil)
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/openapi.json", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("/openapi.json = %d", rec.Code)
	}
	doc := rec.Body.String()
	for _, needle := range []string{
		"activateOperatorCollection",
		"rollbackOperatorCollection",
		"listOperatorJobs",
		"getOperatorServicesHealth",
		"listCollections",
		"getDiscovery",
		"operatorBearer",
	} {
		if !strings.Contains(doc, needle) {
			t.Errorf("/openapi.json missing %q", needle)
		}
	}

	// Security invariant (FL-09): browser-facing Go server and Compose files must NEVER mount or touch docker.sock.
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || strings.HasSuffix(name, "_test.go") {
			continue
		}
		if strings.HasSuffix(name, ".go") || (strings.HasPrefix(name, "compose") && strings.HasSuffix(name, ".yaml")) {
			content, err := os.ReadFile(name)
			if err != nil {
				t.Fatal(err)
			}
			text := strings.ToLower(string(content))
			if strings.Contains(text, "docker.sock") || strings.Contains(text, "/var/run/docker") {
				t.Fatalf("security violation: %s references host Docker socket", name)
			}
		}
	}
}
