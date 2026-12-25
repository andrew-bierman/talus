package server

import (
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func decodeEngineList(t *testing.T, rec *httptest.ResponseRecorder) (map[string]EngineStatus, EngineOperatorBoundary) {
	t.Helper()
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/engines = %d: %s", rec.Code, rec.Body.String())
	}
	var payload struct {
		Engines          []EngineStatus         `json:"engines"`
		OperatorBoundary EngineOperatorBoundary `json:"operatorBoundary"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode /api/engines: %v (%s)", err, rec.Body.String())
	}
	if len(payload.Engines) != 3 {
		t.Fatalf("expected 3 optional engines, got %d: %+v", len(payload.Engines), payload.Engines)
	}
	byID := make(map[string]EngineStatus, len(payload.Engines))
	for _, eng := range payload.Engines {
		byID[eng.ID] = eng
	}
	return byID, payload.OperatorBoundary
}

func TestEnginesDefaultEnvPreservationAndStorageImpact(t *testing.T) {
	parentDir := t.TempDir()
	libRoot := filepath.Join(parentDir, "library")
	stateDir := filepath.Join(parentDir, "state")

	// Import real archives (basemap + overlay) into library for Martin storage impact.
	srcLib, basemap, overlay := createTestFlatLibrary(t, "Engines Storage Basemap", -1061_000_000)
	if err := os.Rename(srcLib, libRoot); err != nil {
		t.Fatal(err)
	}

	// Create sibling zim/ and routing/ directories with measured bytes.
	zimDir := filepath.Join(parentDir, "zim")
	if err := os.MkdirAll(zimDir, 0755); err != nil {
		t.Fatal(err)
	}
	zimPayload := bytes.Repeat([]byte("Z"), 4096)
	if err := os.WriteFile(filepath.Join(zimDir, "wikivoyage.zim"), zimPayload, 0644); err != nil {
		t.Fatal(err)
	}

	routingDir := filepath.Join(parentDir, "routing")
	if err := os.MkdirAll(routingDir, 0755); err != nil {
		t.Fatal(err)
	}
	routingPayload := bytes.Repeat([]byte("V"), 8192)
	if err := os.WriteFile(filepath.Join(routingDir, "valhalla_tiles.tar"), routingPayload, 0644); err != nil {
		t.Fatal(err)
	}

	martinSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/health" {
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("OK"))
			return
		}
		http.NotFound(w, r)
	}))
	defer martinSrv.Close()

	kiwixSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("<html>Kiwix</html>"))
	}))
	defer kiwixSrv.Close()

	services := map[string]string{
		"MARTIN": martinSrv.URL,
		"KIWIX":  kiwixSrv.URL,
	}
	srv := handlerWithOptions(libRoot, "", services, serveOptions{
		StateDir:      stateDir,
		OperatorToken: "engines-storage-token",
	})

	// Upload one offline manual into user.sqlite so Kiwix storage includes both zim/ and stored manuals.
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	_ = writer.WriteField("title", "Trail Recovery Guide")
	part, err := writer.CreateFormFile("file", "recovery.txt")
	if err != nil {
		t.Fatal(err)
	}
	manualBytes := bytes.Repeat([]byte("M"), 1024)
	if _, err := part.Write(manualBytes); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	uploadReq := httptest.NewRequest(http.MethodPost, "/api/user/documents", &body)
	uploadReq.Header.Set("Content-Type", writer.FormDataContentType())
	uploadRec := httptest.NewRecorder()
	srv.ServeHTTP(uploadRec, uploadReq)
	if uploadRec.Code != http.StatusCreated {
		t.Fatalf("upload manual = %d: %s", uploadRec.Code, uploadRec.Body.String())
	}

	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/engines", nil))
	engines, boundary := decodeEngineList(t, rec)

	if !boundary.ZeroHostContainerSocket || !boundary.TokenGatedMutations || len(boundary.AllowedEngines) != 3 {
		t.Fatalf("unexpected operatorBoundary: %+v", boundary)
	}

	martin := engines["martin"]
	if martin.Mode != "managed" || martin.Source != "env" || martin.URL != martinSrv.URL || martin.ManagedDefaultURL != martinSrv.URL {
		t.Fatalf("unexpected martin env preservation: %+v", martin)
	}
	expectedMartinBytes := basemap.Bytes + overlay.Bytes
	if martin.Status != "healthy" || martin.HTTPStatus != http.StatusOK || martin.StorageBytes != expectedMartinBytes {
		t.Fatalf("unexpected martin health/storage: %+v (want storage=%d)", martin, expectedMartinBytes)
	}
	if martin.CanRollback {
		t.Fatalf("fresh env martin must not report canRollback=true: %+v", martin)
	}

	kiwix := engines["kiwix"]
	expectedKiwixBytes := int64(len(zimPayload) + len(manualBytes))
	if kiwix.Mode != "managed" || kiwix.Source != "env" || kiwix.Status != "healthy" || kiwix.StorageBytes != expectedKiwixBytes {
		t.Fatalf("unexpected kiwix status/storage: %+v (want storage=%d)", kiwix, expectedKiwixBytes)
	}

	valhalla := engines["valhalla"]
	if valhalla.Mode != "disabled" || valhalla.Source != "default" || valhalla.Status != "unconfigured" ||
		valhalla.ManagedDefaultURL != "http://routing:8002" || valhalla.StorageBytes != int64(len(routingPayload)) {
		t.Fatalf("unexpected valhalla default/storage: %+v (want storage=%d)", valhalla, len(routingPayload))
	}
}

func TestEnginesEdgeCasesContractsProbesAndCorruptState(t *testing.T) {
	libRoot, _, _ := createTestFlatLibrary(t, "Engines Edge Cases", -1061_000_000)
	stateDir := filepath.Join(t.TempDir(), "state")

	const token = "edge-cases-operator-token"
	srv := handlerWithOptions(libRoot, "", nil, serveOptions{
		StateDir:      stateDir,
		OperatorToken: token,
	})

	callJSON := func(h http.Handler, method, path string, body any) *httptest.ResponseRecorder {
		t.Helper()
		var reader *bytes.Reader
		if body != nil {
			raw, err := json.Marshal(body)
			if err != nil {
				t.Fatal(err)
			}
			reader = bytes.NewReader(raw)
		} else {
			reader = bytes.NewReader(nil)
		}
		req := httptest.NewRequest(method, path, reader)
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}

	// 1. GET /api/library returns "services":{} (never null) when unconfigured, and default managed URLs match compose.pilot.yaml.
	libRec := httptest.NewRecorder()
	srv.ServeHTTP(libRec, httptest.NewRequest(http.MethodGet, "/api/library", nil))
	if libRec.Code != http.StatusOK {
		t.Fatalf("GET /api/library = %d: %s", libRec.Code, libRec.Body.String())
	}
	if !strings.Contains(libRec.Body.String(), `"services":{}`) {
		t.Fatalf("expected non-null empty services object in /api/library, got %s", libRec.Body.String())
	}
	listRec := httptest.NewRecorder()
	srv.ServeHTTP(listRec, httptest.NewRequest(http.MethodGet, "/api/engines", nil))
	defaults, _ := decodeEngineList(t, listRec)
	if defaults["martin"].ManagedDefaultURL != "http://tiles:3000" ||
		defaults["kiwix"].ManagedDefaultURL != "http://knowledge:8080" ||
		defaults["valhalla"].ManagedDefaultURL != "http://routing:8002" {
		t.Fatalf("managedDefaultUrl mismatch with compose.pilot.yaml: %+v", defaults)
	}

	// 2. POST .../verify returns HTTP 200 with reachable:false on 500 server and status:"unconfigured" for mode:"disabled".
	failingSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer failingSrv.Close()

	verifyFailRec := callJSON(srv, http.MethodPost, "/api/operator/engines/martin/verify", map[string]any{
		"mode": "external",
		"url":  failingSrv.URL,
	})
	if verifyFailRec.Code != http.StatusOK {
		t.Fatalf("verify 500 server = %d: %s", verifyFailRec.Code, verifyFailRec.Body.String())
	}
	var verifyFail EngineVerifyResult
	if err := json.Unmarshal(verifyFailRec.Body.Bytes(), &verifyFail); err != nil {
		t.Fatal(err)
	}
	if verifyFail.Reachable || verifyFail.Status != "unhealthy" || verifyFail.HTTPStatus != http.StatusInternalServerError {
		t.Fatalf("unexpected verify result for 500 server: %+v", verifyFail)
	}

	verifyOffRec := callJSON(srv, http.MethodPost, "/api/operator/engines/martin/verify", map[string]any{
		"mode": "disabled",
	})
	if verifyOffRec.Code != http.StatusOK {
		t.Fatalf("verify disabled = %d: %s", verifyOffRec.Code, verifyOffRec.Body.String())
	}
	var verifyOff EngineVerifyResult
	if err := json.Unmarshal(verifyOffRec.Body.Bytes(), &verifyOff); err != nil {
		t.Fatal(err)
	}
	if verifyOff.Reachable || verifyOff.Status != "unconfigured" || verifyOff.Mode != "disabled" {
		t.Fatalf("unexpected verify result for disabled mode: %+v", verifyOff)
	}

	// 3. Managed mode: default Compose URL fallback (verifyFirst:false) + explicit managed URL (verify + PUT).
	managedUnreachable := callJSON(srv, http.MethodPut, "/api/operator/engines/martin", map[string]any{
		"mode":        "managed",
		"verifyFirst": false,
	})
	if managedUnreachable.Code != http.StatusOK {
		t.Fatalf("PUT managed default with verifyFirst:false = %d: %s", managedUnreachable.Code, managedUnreachable.Body.String())
	}
	var managedDefaultStatus EngineStatus
	if err := json.Unmarshal(managedUnreachable.Body.Bytes(), &managedDefaultStatus); err != nil {
		t.Fatal(err)
	}
	if managedDefaultStatus.Mode != "managed" || managedDefaultStatus.URL != "http://tiles:3000" {
		t.Fatalf("expected managed default fallback http://tiles:3000, got %+v", managedDefaultStatus)
	}

	// Explicit managed URL verified and saved.
	managedTileSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/health" {
			w.WriteHeader(http.StatusOK)
			return
		}
		http.NotFound(w, r)
	}))
	defer managedTileSrv.Close()

	verifyManagedRec := callJSON(srv, http.MethodPost, "/api/operator/engines/martin/verify", map[string]any{
		"mode": "managed",
		"url":  managedTileSrv.URL,
	})
	if verifyManagedRec.Code != http.StatusOK || !strings.Contains(verifyManagedRec.Body.String(), `"reachable":true`) {
		t.Fatalf("verify explicit managed URL = %d: %s", verifyManagedRec.Code, verifyManagedRec.Body.String())
	}
	putManagedRec := callJSON(srv, http.MethodPut, "/api/operator/engines/martin", map[string]any{
		"mode": "managed",
		"url":  managedTileSrv.URL,
	})
	if putManagedRec.Code != http.StatusOK || !strings.Contains(putManagedRec.Body.String(), `"status":"healthy"`) {
		t.Fatalf("PUT explicit managed URL = %d: %s", putManagedRec.Code, putManagedRec.Body.String())
	}

	// PUT with verifyFirst:false against an unreachable endpoint persists config without failing.
	closedSrv := httptest.NewServer(http.NotFoundHandler())
	closedURL := closedSrv.URL
	closedSrv.Close()
	putSkipVerify := callJSON(srv, http.MethodPut, "/api/operator/engines/kiwix", map[string]any{
		"mode":        "external",
		"url":         closedURL,
		"verifyFirst": false,
	})
	if putSkipVerify.Code != http.StatusOK {
		t.Fatalf("PUT verifyFirst:false unreachable = %d: %s", putSkipVerify.Code, putSkipVerify.Body.String())
	}
	var skippedStatus EngineStatus
	if err := json.Unmarshal(putSkipVerify.Body.Bytes(), &skippedStatus); err != nil {
		t.Fatal(err)
	}
	if skippedStatus.Mode != "external" || skippedStatus.URL != closedURL || skippedStatus.Status != "unhealthy" {
		t.Fatalf("unexpected status for verifyFirst:false unreachable: %+v", skippedStatus)
	}

	// 4. Valhalla probe rejects non-Valhalla server returning 404 on /status and 200 on /, and succeeds on /valhalla subpath (/valhalla/status).
	notValhalla := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" {
			w.WriteHeader(http.StatusOK)
			return
		}
		http.NotFound(w, r)
	}))
	defer notValhalla.Close()

	rejectNonValhalla := callJSON(srv, http.MethodPut, "/api/operator/engines/valhalla", map[string]any{
		"mode": "external",
		"url":  notValhalla.URL,
	})
	if rejectNonValhalla.Code != http.StatusUnprocessableEntity {
		t.Fatalf("non-Valhalla 404 /status + 200 / must fail verification with 422, got %d: %s", rejectNonValhalla.Code, rejectNonValhalla.Body.String())
	}

	subpathValhalla := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/valhalla/status" {
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"version":"3.5.1"}`))
			return
		}
		http.NotFound(w, r)
	}))
	defer subpathValhalla.Close()

	putSubpathValhalla := callJSON(srv, http.MethodPut, "/api/operator/engines/valhalla", map[string]any{
		"mode": "external",
		"url":  subpathValhalla.URL + "/valhalla",
	})
	if putSubpathValhalla.Code != http.StatusOK {
		t.Fatalf("subpath /valhalla PUT = %d: %s", putSubpathValhalla.Code, putSubpathValhalla.Body.String())
	}
	capRec := httptest.NewRecorder()
	srv.ServeHTTP(capRec, httptest.NewRequest(http.MethodGet, "/api/capabilities", nil))
	var caps capabilitiesBody
	if err := json.Unmarshal(capRec.Body.Bytes(), &caps); err != nil {
		t.Fatal(err)
	}
	if caps.Routing.State != "ready" || !caps.Routing.Available {
		t.Fatalf("expected /api/capabilities routing ready for /valhalla subpath, got %+v", caps.Routing)
	}

	// 5. Corrupt engines.json refuses silent overwrite on subsequent update.
	corruptState := t.TempDir()
	corruptPath := filepath.Join(corruptState, enginesStateFilename)
	corruptContent := []byte(`{"schemaVersion": 1, "engines": { INVALID JSON`)
	if err := os.WriteFile(corruptPath, corruptContent, 0600); err != nil {
		t.Fatal(err)
	}
	corruptSrv := handlerWithOptions(libRoot, "", nil, serveOptions{
		StateDir:      corruptState,
		OperatorToken: token,
	})
	corruptPut := callJSON(corruptSrv, http.MethodPut, "/api/operator/engines/martin", map[string]any{
		"mode": "disabled",
	})
	if corruptPut.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500 when refusing to overwrite corrupt engines.json, got %d: %s", corruptPut.Code, corruptPut.Body.String())
	}
	afterDisk, err := os.ReadFile(corruptPath)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(afterDisk, corruptContent) {
		t.Fatalf("corrupt engines.json was overwritten: %q", string(afterDisk))
	}

	// 6. Relative -library ./library measures sibling ./zim directory cleanly.
	relWork := t.TempDir()
	relLib := filepath.Join(relWork, "library")
	relZim := filepath.Join(relWork, "zim")
	if err := os.MkdirAll(relLib, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(relZim, 0755); err != nil {
		t.Fatal(err)
	}
	zimBytes := bytes.Repeat([]byte("K"), 2048)
	if err := os.WriteFile(filepath.Join(relZim, "field.zim"), zimBytes, 0644); err != nil {
		t.Fatal(err)
	}
	origWD, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir(relWork); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = os.Chdir(origWD) }()

	relSrv := handlerWithOptions("./library", "", nil, serveOptions{
		StateDir:      filepath.Join(relWork, "state"),
		OperatorToken: token,
	})
	relRec := httptest.NewRecorder()
	relSrv.ServeHTTP(relRec, httptest.NewRequest(http.MethodGet, "/api/engines", nil))
	relEngines, _ := decodeEngineList(t, relRec)
	if relEngines["kiwix"].StorageBytes != int64(len(zimBytes)) {
		t.Fatalf("expected relative ./library to measure sibling ./zim (%d bytes), got %+v", len(zimBytes), relEngines["kiwix"])
	}
}

func TestEnginesTokenGatingAndValidation(t *testing.T) {
	libRoot, _, _ := createTestFlatLibrary(t, "Engines Auth", -1061_000_000)
	stateDir := t.TempDir()

	// 1. Unset operator token -> 503 across verify, update, rollback.
	disabledSrv := handlerWithOptions(libRoot, "", nil, serveOptions{
		StateDir:      stateDir,
		OperatorToken: "  ",
	})
	for _, tc := range []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodPost, "/api/operator/engines/martin/verify", `{"mode":"external","url":"http://127.0.0.1:3000"}`},
		{http.MethodPut, "/api/operator/engines/martin", `{"mode":"disabled"}`},
		{http.MethodPost, "/api/operator/engines/martin/rollback", ""},
	} {
		req := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
		if tc.body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		req.Header.Set("Authorization", "Bearer anything")
		rec := httptest.NewRecorder()
		disabledSrv.ServeHTTP(rec, req)
		if rec.Code != http.StatusServiceUnavailable {
			t.Fatalf("disabled %s %s = %d (%s), want 503", tc.method, tc.path, rec.Code, rec.Body.String())
		}
	}

	// 2. Missing token -> 401; wrong token -> 403.
	const token = "strict-engines-operator-token"
	srv := handlerWithOptions(libRoot, "", nil, serveOptions{
		StateDir:      stateDir,
		OperatorToken: token,
	})
	for _, tc := range []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodPost, "/api/operator/engines/martin/verify", `{"mode":"external","url":"http://127.0.0.1:3000"}`},
		{http.MethodPut, "/api/operator/engines/martin", `{"mode":"disabled"}`},
		{http.MethodPost, "/api/operator/engines/martin/rollback", ""},
	} {
		req401 := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
		if tc.body != "" {
			req401.Header.Set("Content-Type", "application/json")
		}
		rec401 := httptest.NewRecorder()
		srv.ServeHTTP(rec401, req401)
		if rec401.Code != http.StatusUnauthorized {
			t.Fatalf("missing token %s %s = %d, want 401", tc.method, tc.path, rec401.Code)
		}

		req403 := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
		if tc.body != "" {
			req403.Header.Set("Content-Type", "application/json")
		}
		req403.Header.Set("Authorization", "Bearer wrong-token")
		rec403 := httptest.NewRecorder()
		srv.ServeHTTP(rec403, req403)
		if rec403.Code != http.StatusForbidden {
			t.Fatalf("wrong token %s %s = %d, want 403", tc.method, tc.path, rec403.Code)
		}
	}

	// 3. Unknown engine IDs rejected with 404.
	for _, tc := range []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodPost, "/api/operator/engines/postgres/verify", `{"mode":"external","url":"http://127.0.0.1:5432"}`},
		{http.MethodPut, "/api/operator/engines/shell", `{"mode":"disabled"}`},
		{http.MethodPost, "/api/operator/engines/unknown/rollback", ""},
	} {
		req := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
		if tc.body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("unknown engine %s %s = %d (%s), want 404", tc.method, tc.path, rec.Code, rec.Body.String())
		}
	}

	// 4. Reject invalid URLs (file://, javascript:, userinfo, control chars, overly long, empty external URL).
	badURLs := []string{
		"",
		"file:///etc/passwd",
		"javascript:alert(1)",
		"http://user:pass@127.0.0.1:3000",
		"http://127.0.0.1:3000/\r\nX-Injected: 1",
		"http://127.0.0.1:3000/" + strings.Repeat("a", 520),
		"http:no-slashes",
		"ftp://127.0.0.1:21",
	}
	for _, bad := range badURLs {
		payload, _ := json.Marshal(map[string]any{"mode": "external", "url": bad})
		for _, ep := range []struct {
			method string
			path   string
		}{
			{http.MethodPost, "/api/operator/engines/martin/verify"},
			{http.MethodPut, "/api/operator/engines/martin"},
		} {
			req := httptest.NewRequest(ep.method, ep.path, bytes.NewReader(payload))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Authorization", "Bearer "+token)
			rec := httptest.NewRecorder()
			srv.ServeHTTP(rec, req)
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("bad URL %q on %s %s = %d (%s), want 400", bad, ep.method, ep.path, rec.Code, rec.Body.String())
			}
		}
	}
}

func TestEnginesLiveUpdateRecoveryRollbackAndPersistence(t *testing.T) {
	libRoot, _, _ := createTestFlatLibrary(t, "Engines Lifecycle", -1061_000_000)
	stateDir := filepath.Join(t.TempDir(), "state")

	// Healthy Martin mock serving /health.
	martinA := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/health" {
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("OK"))
			return
		}
		http.NotFound(w, r)
	}))
	defer martinA.Close()

	// Second healthy Martin mock serving /catalog.
	martinB := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/catalog" {
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"tiles":{}}`))
			return
		}
		http.NotFound(w, r)
	}))
	defer martinB.Close()

	// Failing 500 mock.
	failingSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer failingSrv.Close()

	// Healthy Valhalla mock supporting /status and /route so we verify live /api/route integration.
	valhallaSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/status":
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"version":"3.5.1"}`))
		case "/route":
			w.Header().Set("Content-Type", "application/json")
			// Precision-6 polyline for two Leadville points: (39.2508, -106.2925) -> (39.2550, -106.2880)
			_, _ = w.Write([]byte(`{
				"trip": {
					"summary": {"length": 1.4, "time": 120},
					"legs": [{
						"summary": {"length": 1.4, "time": 120},
						"shape": "e` + "`" + `in}Ab|l~vE{xFm` + "`" + `G",
						"maneuvers": [{"instruction": "Head northeast", "length": 1.4, "time": 120}]
					}]
				}
			}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer valhallaSrv.Close()

	const token = "lifecycle-engines-token"
	opts := serveOptions{
		StateDir:      stateDir,
		OperatorToken: token,
	}
	srv := handlerWithOptions(libRoot, "", nil, opts)

	callJSON := func(handler http.Handler, method, path string, body any) *httptest.ResponseRecorder {
		t.Helper()
		var reader *bytes.Reader
		if body != nil {
			raw, err := json.Marshal(body)
			if err != nil {
				t.Fatal(err)
			}
			reader = bytes.NewReader(raw)
		} else {
			reader = bytes.NewReader(nil)
		}
		req := httptest.NewRequest(method, path, reader)
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}

	// 1. Rollback before any update returns 409 Conflict.
	if rec := callJSON(srv, http.MethodPost, "/api/operator/engines/martin/rollback", nil); rec.Code != http.StatusConflict {
		t.Fatalf("rollback before updates = %d (%s), want 409", rec.Code, rec.Body.String())
	}

	// 2. Verify dry-run succeeds against martinA but MUST NOT mutate state or create engines.json.
	verifyRec := callJSON(srv, http.MethodPost, "/api/operator/engines/martin/verify", map[string]any{
		"mode": "external",
		"url":  martinA.URL,
	})
	if verifyRec.Code != http.StatusOK {
		t.Fatalf("verify martinA = %d: %s", verifyRec.Code, verifyRec.Body.String())
	}
	var verifyBody EngineVerifyResult
	if err := json.Unmarshal(verifyRec.Body.Bytes(), &verifyBody); err != nil {
		t.Fatal(err)
	}
	if !verifyBody.Reachable || verifyBody.Status != "healthy" || verifyBody.HTTPStatus != http.StatusOK {
		t.Fatalf("expected reachable verify result, got %+v", verifyBody)
	}
	if _, err := os.Stat(filepath.Join(stateDir, enginesStateFilename)); !os.IsNotExist(err) {
		t.Fatalf("dry-run verify must not write engines.json: %v", err)
	}
	beforeCap := httptest.NewRecorder()
	srv.ServeHTTP(beforeCap, httptest.NewRequest(http.MethodGet, "/api/capabilities", nil))
	if !strings.Contains(beforeCap.Body.String(), `"martin":{"state":"unconfigured"`) {
		t.Fatalf("verify mutated /api/capabilities: %s", beforeCap.Body.String())
	}

	// 3. Switch Martin from disabled -> external (martinA) and verify live propagation to /api/capabilities, /api/library, and /api/operator/services/health.
	updateARec := callJSON(srv, http.MethodPut, "/api/operator/engines/martin", map[string]any{
		"mode": "external",
		"url":  martinA.URL,
	})
	if updateARec.Code != http.StatusOK {
		t.Fatalf("PUT martinA = %d: %s", updateARec.Code, updateARec.Body.String())
	}
	var statusA EngineStatus
	if err := json.Unmarshal(updateARec.Body.Bytes(), &statusA); err != nil {
		t.Fatal(err)
	}
	if statusA.Mode != "external" || statusA.URL != martinA.URL || statusA.Status != "healthy" || !statusA.CanRollback || statusA.PreviousMode != "disabled" {
		t.Fatalf("unexpected martinA status: %+v", statusA)
	}

	capAfterA := httptest.NewRecorder()
	srv.ServeHTTP(capAfterA, httptest.NewRequest(http.MethodGet, "/api/capabilities", nil))
	var caps capabilitiesBody
	if err := json.Unmarshal(capAfterA.Body.Bytes(), &caps); err != nil {
		t.Fatal(err)
	}
	if caps.Martin.State != "ready" || !caps.Martin.Available || caps.Martin.URL != martinA.URL {
		t.Fatalf("expected live /api/capabilities Martin ready, got %+v", caps.Martin)
	}

	libAfterA := httptest.NewRecorder()
	srv.ServeHTTP(libAfterA, httptest.NewRequest(http.MethodGet, "/api/library", nil))
	var inv inventory
	if err := json.Unmarshal(libAfterA.Body.Bytes(), &inv); err != nil {
		t.Fatal(err)
	}
	if inv.Services["MARTIN"] != martinA.URL {
		t.Fatalf("expected live /api/library services[MARTIN]=%s, got %+v", martinA.URL, inv.Services)
	}

	healthAfterA := callJSON(srv, http.MethodGet, "/api/operator/services/health", nil)
	if healthAfterA.Code != http.StatusOK || !strings.Contains(healthAfterA.Body.String(), martinA.URL) {
		t.Fatalf("expected live /api/operator/services/health to probe %s, got %d %s", martinA.URL, healthAfterA.Code, healthAfterA.Body.String())
	}

	// 4. Configure Valhalla live and verify POST /api/route works immediately without restart!
	routeBefore := callJSON(srv, http.MethodPost, "/api/route", map[string]any{
		"costing": "auto",
		"waypoints": []map[string]any{
			{"longitude": -106.2925, "latitude": 39.2508},
			{"longitude": -106.2880, "latitude": 39.2550},
		},
	})
	if routeBefore.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected /api/route 503 while valhalla disabled, got %d", routeBefore.Code)
	}

	updateValhalla := callJSON(srv, http.MethodPut, "/api/operator/engines/valhalla", map[string]any{
		"mode": "external",
		"url":  valhallaSrv.URL,
	})
	if updateValhalla.Code != http.StatusOK {
		t.Fatalf("PUT valhalla = %d: %s", updateValhalla.Code, updateValhalla.Body.String())
	}

	routeAfter := callJSON(srv, http.MethodPost, "/api/route", map[string]any{
		"costing": "auto",
		"waypoints": []map[string]any{
			{"longitude": -106.2925, "latitude": 39.2508},
			{"longitude": -106.2880, "latitude": 39.2550},
		},
	})
	if routeAfter.Code != http.StatusOK {
		t.Fatalf("expected /api/route 200 after live valhalla update, got %d: %s", routeAfter.Code, routeAfter.Body.String())
	}

	// 5. Failed update (verifyFirst default true against 500 server) -> 422, preserves martinA, logs failed job.
	failRec := callJSON(srv, http.MethodPut, "/api/operator/engines/martin", map[string]any{
		"mode": "external",
		"url":  failingSrv.URL,
	})
	if failRec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("failing update = %d (%s), want 422", failRec.Code, failRec.Body.String())
	}
	listAfterFail := httptest.NewRecorder()
	srv.ServeHTTP(listAfterFail, httptest.NewRequest(http.MethodGet, "/api/engines", nil))
	enginesAfterFail, _ := decodeEngineList(t, listAfterFail)
	if enginesAfterFail["martin"].URL != martinA.URL || enginesAfterFail["martin"].Status != "healthy" {
		t.Fatalf("failed update clobbered active martinA config: %+v", enginesAfterFail["martin"])
	}

	// 6. Update Martin to martinB/catalog -> previous becomes martinA.
	updateBRec := callJSON(srv, http.MethodPut, "/api/operator/engines/martin", map[string]any{
		"mode": "external",
		"url":  martinB.URL + "/catalog",
	})
	if updateBRec.Code != http.StatusOK {
		t.Fatalf("PUT martinB = %d: %s", updateBRec.Code, updateBRec.Body.String())
	}
	var statusB EngineStatus
	if err := json.Unmarshal(updateBRec.Body.Bytes(), &statusB); err != nil {
		t.Fatal(err)
	}
	if statusB.URL != martinB.URL+"/catalog" || !statusB.CanRollback || statusB.PreviousURL != martinA.URL {
		t.Fatalf("unexpected martinB status: %+v", statusB)
	}

	// 7. Cold restart persistence: new server instance loads engines.json with martinB active & martinA as rollback target.
	restarted := handlerWithOptions(libRoot, "", nil, opts)
	listAfterRestart := httptest.NewRecorder()
	restarted.ServeHTTP(listAfterRestart, httptest.NewRequest(http.MethodGet, "/api/engines", nil))
	enginesAfterRestart, _ := decodeEngineList(t, listAfterRestart)
	if enginesAfterRestart["martin"].URL != martinB.URL+"/catalog" || !enginesAfterRestart["martin"].CanRollback || enginesAfterRestart["martin"].PreviousURL != martinA.URL {
		t.Fatalf("cold restart lost persisted martin config: %+v", enginesAfterRestart["martin"])
	}
	if enginesAfterRestart["valhalla"].URL != valhallaSrv.URL || enginesAfterRestart["valhalla"].Status != "healthy" {
		t.Fatalf("cold restart lost persisted valhalla config: %+v", enginesAfterRestart["valhalla"])
	}

	// 8. Rollback on restarted server restores martinA and logs engine-rollback job; second rollback returns 409.
	rbRec := callJSON(restarted, http.MethodPost, "/api/operator/engines/martin/rollback", nil)
	if rbRec.Code != http.StatusOK {
		t.Fatalf("rollback martin = %d: %s", rbRec.Code, rbRec.Body.String())
	}
	var statusRB EngineStatus
	if err := json.Unmarshal(rbRec.Body.Bytes(), &statusRB); err != nil {
		t.Fatal(err)
	}
	if statusRB.URL != martinA.URL || statusRB.Mode != "external" || statusRB.CanRollback {
		t.Fatalf("unexpected status after rollback: %+v", statusRB)
	}
	if secondRB := callJSON(restarted, http.MethodPost, "/api/operator/engines/martin/rollback", nil); secondRB.Code != http.StatusConflict {
		t.Fatalf("second rollback = %d, want 409", secondRB.Code)
	}

	// 9. Verify persistent job ledger recorded failed engine-update, succeeded engine-update, and engine-rollback.
	jobs, err := readJobRecords(stateDir)
	if err != nil {
		t.Fatal(err)
	}
	var sawFailedUpdate, sawSucceededUpdate, sawRollback bool
	for _, j := range jobs {
		if j.Action == "engine-update" && j.Target == "martin" && j.Status == "failed" {
			sawFailedUpdate = true
		}
		if j.Action == "engine-update" && j.Target == "martin" && j.Status == "succeeded" {
			sawSucceededUpdate = true
		}
		if j.Action == "engine-rollback" && j.Target == "martin" && j.Status == "succeeded" {
			sawRollback = true
		}
	}
	if !sawFailedUpdate || !sawSucceededUpdate || !sawRollback {
		t.Fatalf("missing expected engine jobs in jobs.json: failed=%v ok=%v rollback=%v jobs=%+v", sawFailedUpdate, sawSucceededUpdate, sawRollback, jobs)
	}
}

func TestEnginesDisableEnvConfiguredAndRollback(t *testing.T) {
	libRoot, _, _ := createTestFlatLibrary(t, "Engines Env Override", -1061_000_000)
	stateDir := filepath.Join(t.TempDir(), "state")

	kiwixSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer kiwixSrv.Close()

	const token = "env-override-token"
	srv := handlerWithOptions(libRoot, "", map[string]string{"KIWIX": kiwixSrv.URL}, serveOptions{
		StateDir:      stateDir,
		OperatorToken: token,
	})

	// Disable env-configured Kiwix.
	req := httptest.NewRequest(http.MethodPut, "/api/operator/engines/kiwix", strings.NewReader(`{"mode":"disabled"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("disable kiwix = %d: %s", rec.Code, rec.Body.String())
	}
	var disabled EngineStatus
	if err := json.Unmarshal(rec.Body.Bytes(), &disabled); err != nil {
		t.Fatal(err)
	}
	if disabled.Mode != "disabled" || disabled.URL != "" || disabled.Status != "unconfigured" || !disabled.CanRollback || disabled.PreviousMode != "managed" || disabled.PreviousURL != kiwixSrv.URL {
		t.Fatalf("unexpected disabled kiwix status: %+v", disabled)
	}

	// /api/capabilities should immediately reflect kiwix unconfigured.
	capRec := httptest.NewRecorder()
	srv.ServeHTTP(capRec, httptest.NewRequest(http.MethodGet, "/api/capabilities", nil))
	if !strings.Contains(capRec.Body.String(), `"kiwix":{"state":"unconfigured"`) {
		t.Fatalf("expected kiwix unconfigured in /api/capabilities: %s", capRec.Body.String())
	}

	// Rollback restores env-configured Kiwix endpoint.
	rbReq := httptest.NewRequest(http.MethodPost, "/api/operator/engines/kiwix/rollback", nil)
	rbReq.Header.Set("Authorization", "Bearer "+token)
	rbRec := httptest.NewRecorder()
	srv.ServeHTTP(rbRec, rbReq)
	if rbRec.Code != http.StatusOK {
		t.Fatalf("rollback kiwix = %d: %s", rbRec.Code, rbRec.Body.String())
	}
	var restored EngineStatus
	if err := json.Unmarshal(rbRec.Body.Bytes(), &restored); err != nil {
		t.Fatal(err)
	}
	if restored.Mode != "managed" || restored.URL != kiwixSrv.URL || restored.Status != "healthy" || restored.CanRollback {
		t.Fatalf("unexpected restored kiwix status: %+v", restored)
	}
}


func TestEngineThatStallsMidReplyIsNotHealthy(t *testing.T) {
	release := make(chan struct{})
	stalled := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Length", "100")
		w.WriteHeader(http.StatusOK)
		w.(http.Flusher).Flush()
		<-release
	}))
	defer stalled.Close()
	defer close(release)
	srv := handlerWithOptions(t.TempDir(), "", nil, serveOptions{StateDir: t.TempDir(), OperatorToken: "stall"})
	req := httptest.NewRequest(http.MethodPut, "/api/operator/engines/kiwix", strings.NewReader(`{"mode":"external","url":"`+stalled.URL+`"}`))
	req.Header.Set("Authorization", "Bearer stall")
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnprocessableEntity || !strings.Contains(rec.Body.String(), "did not finish") {
		t.Fatalf("PUT stalled engine = %d %s", rec.Code, rec.Body)
	}
}
