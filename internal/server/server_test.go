package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func repoRootDir(t *testing.T) string {
	t.Helper()
	for _, candidate := range []string{".", filepath.Join("..", "..")} {
		if _, err := os.Stat(filepath.Join(candidate, "go.mod")); err == nil {
			return candidate
		}
	}
	t.Fatal("unable to locate repository root containing go.mod")
	return ""
}

func importArchive(root, source string, item entry, expected string) (entry, error) {
	return importArchiveContext(context.Background(), root, source, item, expected)
}

func fixture(t *testing.T) ([]byte, string, entry) {
	t.Helper()
	header := make([]byte, 127)
	copy(header, "PMTiles\x03")
	binary.LittleEndian.PutUint32(header[110:], 10_000_000)
	binary.LittleEndian.PutUint32(header[114:], 10_000_000)
	source := filepath.Join(t.TempDir(), "sample.pmtiles")
	if err := os.WriteFile(source, header, 0644); err != nil {
		t.Fatal(err)
	}
	return header, source, entry{Title: "Demo", Source: "https://example.org/data", Attribution: "Example", License: "CC0"}
}

func TestConcurrentPublicationAndHTTPRange(t *testing.T) {
	contents, source, info := fixture(t)
	root := t.TempDir()
	var workers sync.WaitGroup
	for range 4 {
		workers.Add(1)
		go func() {
			defer workers.Done()
			if _, err := importArchive(root, source, info, ""); err != nil {
				t.Error(err)
			}
		}()
	}
	workers.Wait()
	data, err := scan(root)
	if err != nil || len(data.Entries) != 1 {
		t.Fatalf("scan = %+v, %v", data, err)
	}
	item := data.Entries[0]
	req := httptest.NewRequest(http.MethodGet, "/archives/"+item.ID, nil)
	req.Header.Set("Range", "bytes=0-7")
	recorder := httptest.NewRecorder()
	handler(root, t.TempDir(), nil).ServeHTTP(recorder, req)
	payload, err := io.ReadAll(recorder.Result().Body)
	if err != nil || recorder.Code != http.StatusPartialContent || string(payload) != string(contents[:8]) ||
		recorder.Header().Get("Content-Range") != "bytes 0-7/127" || recorder.Header().Get("ETag") != `"`+item.ID+`"` {
		t.Fatalf("range response = %d, %s, %q, %v", recorder.Code, recorder.Header(), payload, err)
	}
}

func TestRejectedImportAndCorruption(t *testing.T) {
	contents, source, info := fixture(t)
	root := t.TempDir()
	if _, err := importArchive(root, source, info, strings.Repeat("0", 64)); err == nil {
		t.Fatal("accepted a mismatched checksum")
	}
	dirs, err := os.ReadDir(root)
	if err != nil || len(dirs) != 0 {
		t.Fatalf("unexpected staging residue: %v %v", dirs, err)
	}

	item, err := importArchive(root, source, info, "")
	if err != nil {
		t.Fatal(err)
	}
	contents[101]++
	if err := os.WriteFile(filepath.Join(root, item.ID, "archive.pmtiles"), contents, 0644); err != nil {
		t.Fatal(err)
	}
	if err := verify(root); err == nil {
		t.Fatal("same-size corruption passed verification")
	}
	if _, err := importArchive(root, source, info, ""); err != nil {
		t.Fatalf("reimport over a corrupt archive: %v", err)
	}
	if err := verify(root); err != nil {
		t.Fatalf("reimport left the archive corrupt: %v", err)
	}
}

func TestUnavailableArchiveAndPrivateFiles(t *testing.T) {
	_, source, info := fixture(t)
	root := t.TempDir()
	item, err := importArchive(root, source, info, "")
	if err != nil {
		t.Fatal(err)
	}
	if err = os.Remove(filepath.Join(root, item.ID, "archive.pmtiles")); err != nil {
		t.Fatal(err)
	}
	web := t.TempDir()
	if err = os.WriteFile(filepath.Join(web, "private"), []byte("private"), 0644); err != nil {
		t.Fatal(err)
	}
	router := handler(root, web, nil)
	for _, check := range []struct {
		path string
		code int
	}{
		{"/api/library", 200}, {"/archives/" + item.ID, 404}, {"/private", 404}, {"/archives/" + item.ID + "/manifest.json", 404},
	} {
		recorder := httptest.NewRecorder()
		router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, check.path, nil))
		if recorder.Code != check.code {
			t.Errorf("%s: got status %d", check.path, recorder.Code)
		}
		if check.path == "/api/library" && !strings.Contains(recorder.Body.String(), `"unavailable":["`+item.ID+`"]`) {
			t.Error(recorder.Body.String())
		}
	}
}

func TestUnreadableArchiveIsReportedUnavailable(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root ignores file permissions")
	}
	_, source, info := fixture(t)
	root := t.TempDir()
	item, err := importArchive(root, source, info, "")
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(handler(root, "", nil))
	defer server.Close()
	get := func(path string, out any) int {
		t.Helper()
		resp, err := http.Get(server.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		if out != nil {
			if err := json.NewDecoder(resp.Body).Decode(out); err != nil {
				t.Fatal(err)
			}
		}
		return resp.StatusCode
	}
	archive := filepath.Join(root, item.ID, item.filename())
	for _, step := range []struct {
		mode                 os.FileMode
		ready, broken, serve int
	}{{0600, 1, 0, http.StatusOK}, {0, 0, 1, http.StatusServiceUnavailable}, {0600, 1, 0, http.StatusOK}} {
		if err := os.Chmod(archive, step.mode); err != nil {
			t.Fatal(err)
		}
		var library inventory
		var capabilities capabilitiesBody
		get("/api/library", &library)
		get("/api/capabilities", &capabilities)
		if code := get("/archives/"+item.ID, nil); code != step.serve {
			t.Fatalf("mode %o: archive = %d, want %d", step.mode, code, step.serve)
		}
		if len(library.Entries) != step.ready || len(library.Unavailable) != step.broken || capabilities.UnavailableArchives != step.broken {
			t.Errorf("mode %o: %d ready, %v unavailable, capabilities count %d", step.mode, len(library.Entries), library.Unavailable, capabilities.UnavailableArchives)
		}
	}
}

func TestMissingLibraryIsUnavailable(t *testing.T) {
	root := filepath.Join(t.TempDir(), "missing")
	if err := verify(root); err == nil {
		t.Fatal("verification succeeded without the library directory")
	}
	recorder := httptest.NewRecorder()
	handler(root, t.TempDir(), nil).ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/api/library", nil))
	if recorder.Code != http.StatusServiceUnavailable {
		t.Fatalf("HTTP status = %d, want 503", recorder.Code)
	}
}

func TestOverlayImportAndDelivery(t *testing.T) {
	root := t.TempDir()
	source := filepath.Join(t.TempDir(), "roads.geojson")
	collection := `{"type":"FeatureCollection","features":[{"type":"Feature","properties":{"seasonal":"yes"},"geometry":{"type":"LineString","coordinates":[[-106.5,39.2],[-106.2,39.4]]}}]}`
	write := func(payload string) {
		t.Helper()
		if err := os.WriteFile(source, []byte(payload), 0644); err != nil {
			t.Fatal(err)
		}
	}
	write(collection)
	info := entry{Title: "Roads", Source: "https://example.org/source", Attribution: "Example", License: "CC0"}
	item, err := importArchive(root, source, info, "")
	if err != nil {
		t.Fatal(err)
	}
	if item.Format != "geojson" || item.Bounds != ([4]float64{-106.5, 39.2, -106.2, 39.4}) {
		t.Fatalf("unexpected manifest %+v", item)
	}
	if err := verify(root); err != nil {
		t.Fatal(err)
	}
	recorder := httptest.NewRecorder()
	handler(root, t.TempDir(), nil).ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/archives/"+item.ID, nil))
	if recorder.Code != 200 || recorder.Header().Get("Content-Type") != "application/geo+json" || recorder.Body.String() != collection {
		t.Fatalf("unexpected overlay response: %d %v %s", recorder.Code, recorder.Header(), recorder.Body)
	}
	for _, invalid := range []string{
		collection + " {}",
		strings.Replace(collection, "-106.5", "null", 1),
		strings.Replace(collection, "-106.5", "-186.5", 1),
	} {
		write(invalid)
		if _, err := importArchive(root, source, info, ""); err == nil {
			t.Fatalf("accepted invalid overlay: %s", invalid)
		}
	}
}

func TestOfflineAPIContract(t *testing.T) {
	router := handler(t.TempDir(), "", map[string]string{"KIWIX": "http://talus.local:8091"})
	for _, check := range []struct{ path, expected string }{
		{"/health", `"status":"ready"`},
		{"/api/library", `"KIWIX":"http://talus.local:8091"`},
		{"/openapi.json", `"operationId":"getLibrary"`},
		{"/docs", "Developer API"},
		{"/", "Map library"},
	} {
		response := httptest.NewRecorder()
		router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, check.path, nil))
		if response.Code != 200 || !strings.Contains(response.Body.String(), check.expected) {
			t.Errorf("%s: status %d or expected text missing", check.path, response.Code)
		}
	}
}

func TestTripPackStagingAndIntegrity(t *testing.T) {
	ctx := context.Background()
	_, source, info := fixture(t)
	root := t.TempDir()
	item, err := importArchive(root, source, info, "")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	points := filepath.Join(dir, "points.geojson")
	pack := filepath.Join(dir, "trip")
	document := `{"type":"FeatureCollection","features":[
 {"type":"Feature","geometry":{"type":"Point","coordinates":[0.25,0.25]},"properties":{"name":"Camp East","tourism":"camp_site"}}
 ]}`
	if err := os.WriteFile(points, []byte(document), 0600); err != nil {
		t.Fatal(err)
	}
	build := func() error {
		manifest := packManifest{Version: 1}
		manifest.Places.Source = "https://example.org/data"
		return buildPack(ctx, root, item.ID, points, pack, &manifest)
	}
	if err := build(); err != nil {
		t.Fatal(err)
	}
	if err := build(); err == nil {
		t.Fatal("pack was overwritten")
	}
	if err := verifyPack(pack); err != nil {
		t.Fatal(err)
	}
	if err := runPack(ctx, []string{"find", pack, "Camp"}); err != nil {
		t.Fatal(err)
	}
	db, err := os.OpenFile(filepath.Join(pack, packSearch), os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.WriteString("tampered"); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	if err := verifyPack(pack); err == nil {
		t.Fatal("accepted changed search index")
	}
}

func TestPackBuildRejectsCorruptArchiveAndAllowsRetry(t *testing.T) {
	original, source, info := fixture(t)
	root := t.TempDir()
	if err := run([]string{"import", "-library", root, "-title", info.Title,
		"-source", info.Source, "-license", info.License, "-attribution", info.Attribution, source}); err != nil {
		t.Fatal(err)
	}
	archiveID := fmt.Sprintf("%x", sha256.Sum256(original))
	installed := filepath.Join(root, archiveID, "archive.pmtiles")
	damaged := bytes.Clone(original)
	damaged[len(damaged)-1] ^= 1 // Preserve file size and the header fields used for coverage.
	if err := os.WriteFile(installed, damaged, 0644); err != nil {
		t.Fatal(err)
	}

	parent := t.TempDir()
	points := filepath.Join(t.TempDir(), "points.geojson")
	payload := `{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[0.25,0.25]},"properties":{"name":"Camp East"}}]}`
	if err := os.WriteFile(points, []byte(payload), 0600); err != nil {
		t.Fatal(err)
	}
	destination := filepath.Join(parent, "trip")
	args := []string{"pack", "build", "-library", root, "-archive", archiveID, "-out", destination,
		"-places", points, "-source", info.Source, "-license", info.License, "-attribution", info.Attribution}
	if err := run(args); err == nil || !strings.Contains(err.Error(), "source archive failed its checksum") {
		t.Fatalf("trip pack build with corrupted source = %v", err)
	}
	entries, err := os.ReadDir(parent)
	if err != nil || len(entries) != 0 {
		t.Fatalf("failed build left files at the destination: %v, %v", entries, err)
	}
	if err := os.WriteFile(installed, original, 0644); err != nil {
		t.Fatal(err)
	}
	if err := run(args); err != nil {
		t.Fatalf("retry after restoring the archive: %v", err)
	}
	if err := run([]string{"pack", "verify", destination}); err != nil {
		t.Fatalf("verification after retry: %v", err)
	}
}

func TestBundledPWAManifestServiceWorkerAndChunks(t *testing.T) {
	srv := handler(t.TempDir(), "", nil)

	manifestRec := httptest.NewRecorder()
	srv.ServeHTTP(manifestRec, httptest.NewRequest(http.MethodGet, "/manifest.webmanifest", nil))
	if manifestRec.Code != http.StatusOK {
		t.Fatalf("GET /manifest.webmanifest status = %d", manifestRec.Code)
	}
	if ct := manifestRec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/manifest+json") {
		t.Fatalf("GET /manifest.webmanifest Content-Type = %q", ct)
	}
	if csp := manifestRec.Header().Get("Content-Security-Policy"); !strings.Contains(csp, "manifest-src 'self'") {
		t.Fatalf("CSP missing manifest-src 'self': %q", csp)
	}
	var manifest struct {
		Name       string `json:"name"`
		Display    string `json:"display"`
		ThemeColor string `json:"theme_color"`
		Icons      []struct {
			Src string `json:"src"`
		} `json:"icons"`
	}
	if err := json.Unmarshal(manifestRec.Body.Bytes(), &manifest); err != nil {
		t.Fatalf("invalid manifest JSON: %v", err)
	}
	if manifest.Name == "" || manifest.Display != "standalone" || manifest.ThemeColor != "#0b0d10" || len(manifest.Icons) == 0 {
		t.Fatalf("unexpected manifest payload: %+v", manifest)
	}

	swRec := httptest.NewRecorder()
	srv.ServeHTTP(swRec, httptest.NewRequest(http.MethodGet, "/sw.js", nil))
	if swRec.Code != http.StatusOK {
		t.Fatalf("GET /sw.js status = %d", swRec.Code)
	}
	if ct := swRec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/javascript") {
		t.Fatalf("GET /sw.js Content-Type = %q", ct)
	}
	if cc := swRec.Header().Get("Cache-Control"); cc != "no-cache" {
		t.Fatalf("GET /sw.js Cache-Control = %q", cc)
	}
	swBody := swRec.Body.String()
	if strings.Contains(swBody, "http://") || strings.Contains(swBody, "https://") {
		t.Fatalf("service worker must contain zero external URLs")
	}

	chunks, err := fs.ReadDir(bundledUIRoot(), "ui/chunks")
	if err != nil || len(chunks) == 0 {
		t.Fatalf("expected embedded code-split chunks in ui/chunks: %v, %v", chunks, err)
	}
	var testedChunk bool
	for _, item := range chunks {
		if item.IsDir() || !strings.HasSuffix(item.Name(), ".js") {
			continue
		}
		testedChunk = true
		chunkRec := httptest.NewRecorder()
		srv.ServeHTTP(chunkRec, httptest.NewRequest(http.MethodGet, "/chunks/"+item.Name(), nil))
		if chunkRec.Code != http.StatusOK || !strings.HasPrefix(chunkRec.Header().Get("Content-Type"), "text/javascript") || chunkRec.Body.Len() == 0 {
			t.Fatalf("GET /chunks/%s = %d, %q, len=%d", item.Name(), chunkRec.Code, chunkRec.Header().Get("Content-Type"), chunkRec.Body.Len())
		}
	}
	if !testedChunk {
		t.Fatal("expected at least one .js chunk in ui/chunks")
	}

	for _, bad := range []string{"/chunks/..%2Fapp.js", "/chunks/readme.txt"} {
		badRec := httptest.NewRecorder()
		srv.ServeHTTP(badRec, httptest.NewRequest(http.MethodGet, bad, nil))
		if badRec.Code != http.StatusNotFound {
			t.Fatalf("GET %s status = %d, want 404", bad, badRec.Code)
		}
	}
}
