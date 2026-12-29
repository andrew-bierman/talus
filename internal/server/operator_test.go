package server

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

func TestOperatorServicesHealthInProcessPackSearch(t *testing.T) {
	martinSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{}`))
	}))
	defer martinSrv.Close()

	kiwixSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("<html>Kiwix</html>"))
	}))
	defer kiwixSrv.Close()

	valhallaSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/status" {
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"version":"3.5.1"}`))
			return
		}
		http.NotFound(w, r)
	}))
	defer valhallaSrv.Close()

	fieldRoot, share, _ := setupPilotStyleLibraryAndPack(t)
	const token = "pack-search-health-token"

	// Mirrors `talus serve -pack ...`, which wires services["SEARCH"] = "/api/search".
	srv := handlerWithOptions(fieldRoot, "", map[string]string{
		"MARTIN":  martinSrv.URL + "/catalog",
		"KIWIX":   kiwixSrv.URL,
		"ROUTING": valhallaSrv.URL,
		"SEARCH":  "/api/search",
	}, serveOptions{
		ListenAddr:    "127.0.0.1:8090",
		StateDir:      t.TempDir(),
		OperatorToken: token,
	}, withPackShare(share))

	type healthBody struct {
		Status   string                `json:"status"`
		Services []ServiceHealthStatus `json:"services"`
	}
	health := func() healthBody {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "/api/operator/services/health", nil)
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("services/health = %d %s", rec.Code, rec.Body.String())
		}
		var body healthBody
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		return body
	}
	body := health()
	if body.Status != "healthy" {
		t.Fatalf("expected overall status healthy with in-process /api/search, got %q (%+v)", body.Status, body.Services)
	}
	byName := make(map[string]ServiceHealthStatus, len(body.Services))
	for _, svc := range body.Services {
		byName[svc.Name] = svc
	}
	for _, name := range []string{"MARTIN", "KIWIX", "ROUTING", "SEARCH"} {
		svc, ok := byName[name]
		if !ok || !svc.Configured || svc.Status != "healthy" {
			t.Fatalf("expected %s healthy, got %+v", name, svc)
		}
	}
	searchSvc := byName["SEARCH"]
	if searchSvc.ProbeURL != "/api/search" || searchSvc.HTTPStatus != http.StatusOK {
		t.Fatalf("expected SEARCH probeUrl=/api/search httpStatus=200, got %+v", searchSvc)
	}

	// A damaged index keeps its name and size; a lost one does not. Neither can search.
	index := filepath.Join(share.dir, packSearch)
	info, err := os.Stat(index)
	if err != nil {
		t.Fatal(err)
	}
	for name, breakIndex := range map[string]func() error{
		"zeroed":  func() error { return os.WriteFile(index, make([]byte, info.Size()), 0600) },
		"missing": func() error { return os.Rename(index, index+".gone") },
	} {
		original, err := os.ReadFile(index)
		if err != nil {
			t.Fatal(err)
		}
		if err := breakIndex(); err != nil {
			t.Fatal(err)
		}
		broken := health()
		if broken.Status != "degraded" {
			t.Fatalf("%s index: overall status = %q, want degraded", name, broken.Status)
		}
		for _, svc := range broken.Services {
			if svc.Name == "SEARCH" && (svc.Status != "unhealthy" || svc.Error == "") {
				t.Fatalf("%s index: SEARCH = %+v, want unhealthy with a reason", name, svc)
			}
		}
		if err := os.WriteFile(index, original, 0600); err != nil {
			t.Fatal(err)
		}
	}

	// Non-/api/search relative URLs must still fail validation as unhealthy.
	bad := probeSingleHTTPService(t.Context(), http.DefaultClient, "SEARCH", "/not-search")
	if bad.Status != "unhealthy" || !strings.Contains(bad.Error, "invalid HTTP(S) service URL") {
		t.Fatalf("expected invalid relative SEARCH URL to be unhealthy, got %+v", bad)
	}
	badOther := probeSingleHTTPService(t.Context(), http.DefaultClient, "MARTIN", "/api/search")
	if badOther.Status != "unhealthy" || !strings.Contains(badOther.Error, "invalid HTTP(S) service URL") {
		t.Fatalf("expected relative URL for non-SEARCH service to be unhealthy, got %+v", badOther)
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
		"deleteOperatorLibraryArchive",
		"deleteOperatorPack",
		"listCollections",
		"getDiscovery",
		"listEngines",
		"verifyOperatorEngine",
		"updateOperatorEngine",
		"rollbackOperatorEngine",
		"operatorBearer",
	} {
		if !strings.Contains(doc, needle) {
			t.Errorf("/openapi.json missing %q", needle)
		}
	}

	// Security invariant (FL-09): browser-facing Go server and Compose files must NEVER mount or touch docker.sock.
	repoRoot := repoRootDir(t)
	var sawCompose, sawMainGo bool
	for _, scanDir := range []string{".", repoRoot} {
		entries, err := os.ReadDir(scanDir)
		if err != nil {
			t.Fatal(err)
		}
		for _, e := range entries {
			name := e.Name()
			if e.IsDir() || strings.HasSuffix(name, "_test.go") {
				continue
			}
			isGo := strings.HasSuffix(name, ".go")
			isCompose := strings.HasPrefix(name, "compose") && strings.HasSuffix(name, ".yaml")
			isDockerfile := name == "Dockerfile"
			if isGo || isCompose || isDockerfile {
				if name == "compose.yaml" {
					sawCompose = true
				}
				if name == "main.go" {
					sawMainGo = true
				}
				targetPath := filepath.Join(scanDir, name)
				content, err := os.ReadFile(targetPath)
				if err != nil {
					t.Fatal(err)
				}
				text := strings.ToLower(string(content))
				if strings.Contains(text, "docker.sock") || strings.Contains(text, "/var/run/docker") {
					t.Fatalf("security violation: %s references host Docker socket", targetPath)
				}
			}
		}
	}
	if !sawCompose || !sawMainGo {
		t.Fatalf("expected Docker-socket audit to inspect compose.yaml (%v) and main.go (%v)", sawCompose, sawMainGo)
	}
}

func TestOperatorStorageDeleteLibraryArchiveAndPack(t *testing.T) {
	const opToken = "storage-delete-operator-secret"
	missingSHA := strings.Repeat("a", 64)

	// Part A — Active collection protection (409 Conflict) + Auth (503 / 401 / 403) + Validation (400 / 404).
	srcActive, activeBasemap, _ := createTestFlatLibrary(t, "Active Rig v1", -1061_000_000)
	bundleActive := filepath.Join(t.TempDir(), "active-v1")
	if _, err := buildCollectionFromLibrary(buildCollectionInput{
		FromLibrary: srcActive,
		OutDir:      bundleActive,
		ID:          "queenstown",
		Version:     "1.0.0",
		Title:       "Queenstown Active v1",
		Vintage:     "2026-12-10",
		Source:      "https://example.org/queenstown",
		License:     "ODbL-1.0",
		Attribution: "OSM",
	}); err != nil {
		t.Fatal(err)
	}

	colRoot := t.TempDir()
	colState := filepath.Join(t.TempDir(), "col-state")
	if _, err := stageCollection(colRoot, colState, bundleActive, "cli"); err != nil {
		t.Fatal(err)
	}
	if _, err := activateCollection(colRoot, colState, "queenstown@1.0.0", "cli"); err != nil {
		t.Fatal(err)
	}

	// 1. Unset token -> 503 on both storage delete endpoints.
	disabledSrv := handlerWithOptions(colRoot, "", nil, serveOptions{
		StateDir:      colState,
		OperatorToken: "  ",
	})
	for _, path := range []string{
		"/api/operator/library/" + activeBasemap.ID,
		"/api/operator/packs/sliced-pack-1",
	} {
		req := httptest.NewRequest(http.MethodDelete, path, nil)
		req.Header.Set("Authorization", "Bearer anything")
		rec := httptest.NewRecorder()
		disabledSrv.ServeHTTP(rec, req)
		if rec.Code != http.StatusServiceUnavailable {
			t.Fatalf("unset token DELETE %s = %d, want 503", path, rec.Code)
		}
	}

	colSrv := handlerWithOptions(colRoot, "", nil, serveOptions{
		StateDir:      colState,
		OperatorToken: opToken,
	})

	// 2. Missing token -> 401; wrong token -> 403.
	for _, path := range []string{
		"/api/operator/library/" + activeBasemap.ID,
		"/api/operator/packs/sliced-pack-1",
	} {
		rec401 := httptest.NewRecorder()
		colSrv.ServeHTTP(rec401, httptest.NewRequest(http.MethodDelete, path, nil))
		if rec401.Code != http.StatusUnauthorized {
			t.Fatalf("missing token DELETE %s = %d, want 401", path, rec401.Code)
		}

		req403 := httptest.NewRequest(http.MethodDelete, path, nil)
		req403.Header.Set("Authorization", "Bearer wrong-token")
		rec403 := httptest.NewRecorder()
		colSrv.ServeHTTP(rec403, req403)
		if rec403.Code != http.StatusForbidden {
			t.Fatalf("wrong token DELETE %s = %d, want 403", path, rec403.Code)
		}
	}

	// 3. Invalid SHA-256 format -> 400; "default" or invalid pack slug -> 400.
	for _, badSHA := range []string{
		"not-a-sha256",
		strings.Repeat("a", 63),
		strings.Repeat("A", 64),
		strings.Repeat("g", 64),
	} {
		req := httptest.NewRequest(http.MethodDelete, "/api/operator/library/"+badSHA, nil)
		req.Header.Set("Authorization", "Bearer "+opToken)
		rec := httptest.NewRecorder()
		colSrv.ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("bad sha %q = %d (%s), want 400", badSHA, rec.Code, rec.Body.String())
		}
	}
	for _, badPack := range []string{"default", "_bad_slug", "UPPERCASE"} {
		req := httptest.NewRequest(http.MethodDelete, "/api/operator/packs/"+badPack, nil)
		req.Header.Set("Authorization", "Bearer "+opToken)
		rec := httptest.NewRecorder()
		colSrv.ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("bad pack id %q = %d (%s), want 400", badPack, rec.Code, rec.Body.String())
		}
	}

	// 4. Deleting an archive referenced by the active collection MUST return 409 Conflict and preserve disk bytes.
	conflictReq := httptest.NewRequest(http.MethodDelete, "/api/operator/library/"+activeBasemap.ID, nil)
	conflictReq.Header.Set("Authorization", "Bearer "+opToken)
	conflictRec := httptest.NewRecorder()
	colSrv.ServeHTTP(conflictRec, conflictReq)
	if conflictRec.Code != http.StatusConflict {
		t.Fatalf("active collection archive delete = %d (%s), want 409", conflictRec.Code, conflictRec.Body.String())
	}
	activeLibDir, err := resolveActiveLibrary(colRoot)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(activeLibDir, activeBasemap.ID, "archive.pmtiles")); err != nil {
		t.Fatalf("409 conflict deleted active archive file: %v", err)
	}

	// 5. Missing archive / missing pack -> 404 Not Found.
	notFoundLib := httptest.NewRequest(http.MethodDelete, "/api/operator/library/"+missingSHA, nil)
	notFoundLib.Header.Set("Authorization", "Bearer "+opToken)
	notFoundLibRec := httptest.NewRecorder()
	colSrv.ServeHTTP(notFoundLibRec, notFoundLib)
	if notFoundLibRec.Code != http.StatusNotFound {
		t.Fatalf("missing archive delete = %d, want 404", notFoundLibRec.Code)
	}

	notFoundPack := httptest.NewRequest(http.MethodDelete, "/api/operator/packs/nonexistent-pack", nil)
	notFoundPack.Header.Set("Authorization", "Bearer "+opToken)
	notFoundPackRec := httptest.NewRecorder()
	colSrv.ServeHTTP(notFoundPackRec, notFoundPack)
	if notFoundPackRec.Code != http.StatusNotFound {
		t.Fatalf("missing pack delete = %d, want 404", notFoundPackRec.Code)
	}

	// Part B — Flat library archive deletion & sliced pack deletion (200 OK + freedBytes + jobs.json + disappearance).
	flatRoot, defaultShare, _ := setupPilotStyleLibraryAndPack(t)
	flatState := filepath.Join(t.TempDir(), "flat-state")
	flatSrv := handlerWithOptions(flatRoot, "", nil, serveOptions{
		StateDir:      flatState,
		OperatorToken: opToken,
	}, withPackShare(defaultShare))

	// Slice a custom pack so <state>/packs/<id> exists alongside "default".
	sliceReq := httptest.NewRequest(http.MethodPost, "/api/packs/slice", strings.NewReader(`{
		"name": "Wakatipu Corridor",
		"bbox": [-106.40, 39.18, -106.20, 39.32]
	}`))
	sliceReq.Header.Set("Content-Type", "application/json")
	sliceReq.Header.Set("Authorization", "Bearer "+opToken)
	sliceRec := httptest.NewRecorder()
	flatSrv.ServeHTTP(sliceRec, sliceReq)
	if sliceRec.Code != http.StatusCreated {
		t.Fatalf("POST /api/packs/slice = %d: %s", sliceRec.Code, sliceRec.Body.String())
	}
	var createdPack PackSummary
	if err := json.Unmarshal(sliceRec.Body.Bytes(), &createdPack); err != nil {
		t.Fatal(err)
	}

	// Delete the sliced pack -> 200 OK, freedBytes > 0, disappears from /api/packs & /packs/<id>/manifest.json & disk, "default" stays intact.
	delPackReq := httptest.NewRequest(http.MethodDelete, "/api/operator/packs/"+createdPack.ID, nil)
	delPackReq.Header.Set("Authorization", "Bearer "+opToken)
	delPackRec := httptest.NewRecorder()
	flatSrv.ServeHTTP(delPackRec, delPackReq)
	if delPackRec.Code != http.StatusOK {
		t.Fatalf("DELETE /api/operator/packs/%s = %d: %s", createdPack.ID, delPackRec.Code, delPackRec.Body.String())
	}
	var packDelBody StorageDeleteResult
	if err := json.Unmarshal(delPackRec.Body.Bytes(), &packDelBody); err != nil {
		t.Fatal(err)
	}
	if !packDelBody.Deleted || packDelBody.ID != createdPack.ID || packDelBody.FreedBytes < createdPack.Bytes {
		t.Fatalf("unexpected pack delete response: %+v (pack.Bytes=%d)", packDelBody, createdPack.Bytes)
	}
	if _, err := os.Stat(filepath.Join(flatState, packsSubdirName, createdPack.ID)); !os.IsNotExist(err) {
		t.Fatalf("pack directory still exists on disk after delete: %v", err)
	}
	packManifestRec := httptest.NewRecorder()
	flatSrv.ServeHTTP(packManifestRec, httptest.NewRequest(http.MethodGet, "/packs/"+createdPack.ID+"/manifest.json", nil))
	if packManifestRec.Code != http.StatusNotFound {
		t.Fatalf("deleted pack manifest still served: %d", packManifestRec.Code)
	}
	packsListRec := httptest.NewRecorder()
	flatSrv.ServeHTTP(packsListRec, httptest.NewRequest(http.MethodGet, "/api/packs", nil))
	if strings.Contains(packsListRec.Body.String(), createdPack.ID) || !strings.Contains(packsListRec.Body.String(), `"id":"default"`) {
		t.Fatalf("unexpected /api/packs after pack delete: %s", packsListRec.Body.String())
	}

	// Delete one unreferenced archive from flat library -> 200 OK, freedBytes > 0, disappears from /api/library & disk, recorded in jobs.json.
	beforeInv, err := scan(flatRoot)
	if err != nil || len(beforeInv.Entries) < 2 {
		t.Fatalf("expected >= 2 archives in flatRoot, got %d (%v)", len(beforeInv.Entries), err)
	}
	targetArchive := beforeInv.Entries[len(beforeInv.Entries)-1]

	delArchReq := httptest.NewRequest(http.MethodDelete, "/api/operator/library/"+targetArchive.ID, nil)
	delArchReq.Header.Set("Authorization", "Bearer "+opToken)
	delArchRec := httptest.NewRecorder()
	flatSrv.ServeHTTP(delArchRec, delArchReq)
	if delArchRec.Code != http.StatusOK {
		t.Fatalf("DELETE /api/operator/library/%s = %d: %s", targetArchive.ID, delArchRec.Code, delArchRec.Body.String())
	}
	var archDelBody StorageDeleteResult
	if err := json.Unmarshal(delArchRec.Body.Bytes(), &archDelBody); err != nil {
		t.Fatal(err)
	}
	if !archDelBody.Deleted || archDelBody.ID != targetArchive.ID || archDelBody.FreedBytes < targetArchive.Bytes {
		t.Fatalf("unexpected archive delete response: %+v (archive.Bytes=%d)", archDelBody, targetArchive.Bytes)
	}
	if _, err := os.Stat(filepath.Join(flatRoot, targetArchive.ID)); !os.IsNotExist(err) {
		t.Fatalf("archive directory still exists on disk after delete: %v", err)
	}
	libAfterRec := httptest.NewRecorder()
	flatSrv.ServeHTTP(libAfterRec, httptest.NewRequest(http.MethodGet, "/api/library", nil))
	if strings.Contains(libAfterRec.Body.String(), targetArchive.ID) {
		t.Fatalf("deleted archive %s still listed in /api/library: %s", targetArchive.ID, libAfterRec.Body.String())
	}

	// Verify both delete-pack and delete-archive jobs were recorded in jobs.json!
	jobs, err := readJobRecords(flatState)
	if err != nil {
		t.Fatal(err)
	}
	var sawDeletePack, sawDeleteArchive bool
	for _, j := range jobs {
		if j.Action == "delete-pack" && j.Target == createdPack.ID && j.Status == "succeeded" && j.BytesProcessed == packDelBody.FreedBytes {
			sawDeletePack = true
		}
		if j.Action == "delete-archive" && j.Target == targetArchive.ID && j.Status == "succeeded" && j.BytesProcessed == archDelBody.FreedBytes {
			sawDeleteArchive = true
		}
	}
	if !sawDeletePack || !sawDeleteArchive {
		t.Fatalf("expected delete-pack and delete-archive jobs in jobs.json, got %+v", jobs)
	}
}

func TestOperatorRoutesEnforceAuthBeforeBodyValidation(t *testing.T) {
	root := setupCollectionTestRoot(t)
	stateDir := filepath.Join(t.TempDir(), "state")

	routes := []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodPost, "/api/operator/regions/acquire", `{`},
		{http.MethodPost, "/api/operator/regions/acquire", `{}`},
		{http.MethodPut, "/api/operator/engines/martin", `{`},
		{http.MethodPut, "/api/operator/engines/martin", `{"mode":"invalid"}`},
		{http.MethodPost, "/api/operator/engines/martin/verify", `{`},
		{http.MethodPost, "/api/operator/engines/martin/verify", `{"mode":"invalid"}`},
		{http.MethodPost, "/api/operator/packs/slice", `{`},
		{http.MethodPost, "/api/operator/packs/slice", `{}`},
	}

	disabledSrv := handlerWithOptions(root, "", nil, serveOptions{
		StateDir: stateDir,
	})
	for _, tc := range routes {
		req := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		disabledSrv.ServeHTTP(rec, req)
		if rec.Code != http.StatusServiceUnavailable {
			t.Fatalf("unset token %s %s (%s) = %d (%s), want 503", tc.method, tc.path, tc.body, rec.Code, rec.Body.String())
		}
	}

	srv := handlerWithOptions(root, "", nil, serveOptions{
		StateDir:      stateDir,
		OperatorToken: "secret-operator-token",
	})
	for _, tc := range routes {
		missingReq := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
		missingReq.Header.Set("Content-Type", "application/json")
		missingRec := httptest.NewRecorder()
		srv.ServeHTTP(missingRec, missingReq)
		if missingRec.Code != http.StatusUnauthorized {
			t.Fatalf("missing token %s %s (%s) = %d (%s), want 401", tc.method, tc.path, tc.body, missingRec.Code, missingRec.Body.String())
		}

		wrongReq := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
		wrongReq.Header.Set("Content-Type", "application/json")
		wrongReq.Header.Set("Authorization", "Bearer wrong-token")
		wrongRec := httptest.NewRecorder()
		srv.ServeHTTP(wrongRec, wrongReq)
		if wrongRec.Code != http.StatusForbidden {
			t.Fatalf("wrong token %s %s (%s) = %d (%s), want 403", tc.method, tc.path, tc.body, wrongRec.Code, wrongRec.Body.String())
		}
	}
}
