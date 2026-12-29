package server

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// serveWith sends one request. headers holds name and value pairs.
func serveWith(h http.Handler, method, path string, headers ...string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, nil)
	for i := 0; i+1 < len(headers); i += 2 {
		req.Header.Add(headers[i], headers[i+1])
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func gunzip(t *testing.T, data []byte) []byte {
	t.Helper()
	zr, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		t.Fatalf("response is not gzip: %v", err)
	}
	plain, err := io.ReadAll(zr)
	if err != nil {
		t.Fatalf("gunzip: %v", err)
	}
	return plain
}

func TestShellAssetNegotiatesGzipAndRevalidates(t *testing.T) {
	want, err := fs.ReadFile(bundledUIRoot(), "ui/app.js")
	if err != nil {
		t.Fatal(err)
	}
	srv := handler(t.TempDir(), "", nil)

	plain := serveWith(srv, http.MethodGet, "/app.js")
	zipped := serveWith(srv, http.MethodGet, "/app.js", "Accept-Encoding", "gzip, deflate")
	if plain.Code != http.StatusOK || plain.Header().Get("Content-Encoding") != "" || !bytes.Equal(plain.Body.Bytes(), want) {
		t.Fatalf("identity app.js = %d %v, %d bytes", plain.Code, plain.Header(), plain.Body.Len())
	}
	if zipped.Code != http.StatusOK || zipped.Header().Get("Content-Encoding") != "gzip" || !bytes.Equal(gunzip(t, zipped.Body.Bytes()), want) {
		t.Fatalf("gzip app.js = %d %v, %d bytes", zipped.Code, zipped.Header(), zipped.Body.Len())
	}
	if zipped.Body.Len() >= len(want) {
		t.Errorf("gzip app.js is %d bytes, identity is %d", zipped.Body.Len(), len(want))
	}
	if plain.Header().Get("ETag") == "" || plain.Header().Get("ETag") == zipped.Header().Get("ETag") {
		t.Errorf("ETags: identity %q, gzip %q", plain.Header().Get("ETag"), zipped.Header().Get("ETag"))
	}

	for name, check := range map[string]struct {
		first    *httptest.ResponseRecorder
		encoding string
	}{"identity": {plain, "identity"}, "gzip": {zipped, "gzip"}} {
		header := check.first.Header()
		if header.Get("Vary") != "Accept-Encoding" || header.Get("Cache-Control") != "no-cache" ||
			header.Get("Content-Type") != "text/javascript; charset=utf-8" ||
			header.Get("Content-Length") != strconv.Itoa(check.first.Body.Len()) {
			t.Errorf("%s headers = %v", name, header)
		}
		etag := header.Get("ETag")
		again := serveWith(srv, http.MethodGet, "/app.js", "Accept-Encoding", check.encoding, "If-None-Match", etag)
		if again.Code != http.StatusNotModified || again.Body.Len() != 0 || again.Header().Get("ETag") != etag || again.Header().Get("Vary") != "Accept-Encoding" {
			t.Errorf("%s revalidation = %d %v, %d bytes", name, again.Code, again.Header(), again.Body.Len())
		}
		stale := serveWith(srv, http.MethodGet, "/app.js", "Accept-Encoding", check.encoding, "If-None-Match", `"older-build"`)
		if stale.Code != http.StatusOK {
			t.Errorf("%s with a stale ETag = %d", name, stale.Code)
		}
		head := serveWith(srv, http.MethodHead, "/app.js", "Accept-Encoding", check.encoding)
		if head.Code != http.StatusOK || head.Body.Len() != 0 {
			t.Errorf("%s HEAD = %d, %d bytes", name, head.Code, head.Body.Len())
		}
		for _, field := range []string{"Content-Encoding", "Content-Length", "Content-Type", "ETag", "Vary", "Cache-Control"} {
			if head.Header().Get(field) != header.Get(field) {
				t.Errorf("%s HEAD %s = %q, GET sent %q", name, field, head.Header().Get(field), header.Get(field))
			}
		}
	}

	part := serveWith(srv, http.MethodGet, "/app.js", "Accept-Encoding", "gzip", "Range", "bytes=0-7")
	if part.Code != http.StatusPartialContent || part.Header().Get("Content-Encoding") != "" || !bytes.Equal(part.Body.Bytes(), want[:8]) {
		t.Errorf("range = %d %v %q", part.Code, part.Header(), part.Body)
	}

	// A failed If-Match has no body, so it must not announce the gzip length.
	failed := serveWith(srv, http.MethodGet, "/app.js", "Accept-Encoding", "gzip", "If-Match", `"older-build"`)
	if failed.Code != http.StatusPreconditionFailed || failed.Body.Len() != 0 || failed.Header().Get("Content-Length") != "" {
		t.Errorf("failed If-Match = %d %v, %d bytes", failed.Code, failed.Header(), failed.Body.Len())
	}
	matched := serveWith(srv, http.MethodGet, "/app.js", "Accept-Encoding", "gzip", "If-Match", zipped.Header().Get("ETag"))
	if matched.Code != http.StatusOK || !bytes.Equal(gunzip(t, matched.Body.Bytes()), want) {
		t.Errorf("matching If-Match = %d %v, %d bytes", matched.Code, matched.Header(), matched.Body.Len())
	}
}

func TestShellAssetPoliciesUnderGzip(t *testing.T) {
	srv := handler(t.TempDir(), "", nil)
	chunks, err := fs.Glob(bundledUIRoot(), "ui/chunks/*.js")
	if err != nil || len(chunks) == 0 {
		t.Fatalf("no bundled chunks: %v", err)
	}
	for _, check := range []struct{ path, contentType, cacheControl string }{
		{"/", "text/html; charset=utf-8", "no-cache"},
		{"/docs", "text/html; charset=utf-8", "no-cache"},
		{"/style.css", "text/css; charset=utf-8", "no-cache"},
		{"/talus.svg", "image/svg+xml", "no-cache"},
		{"/sw.js", "text/javascript; charset=utf-8", "no-cache"},
		{"/manifest.webmanifest", "application/manifest+json; charset=utf-8", "public, max-age=3600"},
		{"/chunks/" + filepath.Base(chunks[0]), "text/javascript; charset=utf-8", "public, max-age=31536000, immutable"},
	} {
		plain := serveWith(srv, http.MethodGet, check.path)
		zipped := serveWith(srv, http.MethodGet, check.path, "Accept-Encoding", "gzip")
		header := zipped.Header()
		if zipped.Code != http.StatusOK || header.Get("Content-Encoding") != "gzip" || header.Get("ETag") == "" ||
			header.Get("Content-Type") != check.contentType || header.Get("Cache-Control") != check.cacheControl {
			t.Errorf("%s = %d %v", check.path, zipped.Code, header)
			continue
		}
		if header.Get("X-Content-Type-Options") != "nosniff" || header.Get("Content-Security-Policy") == "" {
			t.Errorf("%s lost its security headers: %v", check.path, header)
		}
		if !bytes.Equal(gunzip(t, zipped.Body.Bytes()), plain.Body.Bytes()) {
			t.Errorf("%s differs between encodings", check.path)
		}
	}
	if got := serveWith(srv, http.MethodGet, "/sw.js").Header().Get("Service-Worker-Allowed"); got != "/" {
		t.Errorf("Service-Worker-Allowed = %q", got)
	}
	if rec := serveWith(srv, http.MethodGet, "/index.html"); rec.Code != http.StatusMovedPermanently || rec.Header().Get("Location") != "./" {
		t.Errorf("/index.html = %d to %q", rec.Code, rec.Header().Get("Location"))
	}
	if rec := serveWith(srv, http.MethodGet, "/chunks/missing-chunk.js", "Accept-Encoding", "gzip"); rec.Code != http.StatusNotFound || rec.Header().Get("Content-Encoding") != "" {
		t.Errorf("missing chunk = %d %v", rec.Code, rec.Header())
	}
}

func TestWebOverridePicksUpChangedFile(t *testing.T) {
	web := t.TempDir()
	srv := handler(t.TempDir(), web, nil)
	var previous string
	for _, content := range []string{"console.log(1)", "console.log(2)"} {
		if err := os.WriteFile(filepath.Join(web, "app.js"), []byte(content), 0644); err != nil {
			t.Fatal(err)
		}
		rec := serveWith(srv, http.MethodGet, "/app.js", "Accept-Encoding", "gzip", "If-None-Match", previous)
		if rec.Code != http.StatusOK || string(gunzip(t, rec.Body.Bytes())) != content {
			t.Fatalf("after writing %q: %d %v", content, rec.Code, rec.Header())
		}
		if plain := serveWith(srv, http.MethodGet, "/app.js"); plain.Body.String() != content {
			t.Fatalf("identity after writing %q = %q", content, plain.Body)
		}
		previous = rec.Header().Get("ETag")
	}
}

func TestAcceptsGzip(t *testing.T) {
	for value, want := range map[string]bool{
		"":                         false,
		"identity":                 false,
		"br, deflate":              false,
		"gzip":                     true,
		"GZIP":                     true,
		"br;q=1.0, gzip;q=0.8":     true,
		"gzip;q=0":                 false,
		"gzip; q=0.000, *":         false,
		"*":                        true,
		"*;q=0":                    false,
		"identity;q=1, *;q=0":      false,
		"*;q=0, gzip":              true,
		"gzip;q=not-a-number, br":  false,
		"x-gzip-like, gzipped;q=1": false,
	} {
		if got := acceptsGzip(http.Header{"Accept-Encoding": {value}}); got != want {
			t.Errorf("acceptsGzip(%q) = %v, want %v", value, got, want)
		}
	}
	if !acceptsGzip(http.Header{"Accept-Encoding": {"br", "gzip"}}) {
		t.Error("ignored the second Accept-Encoding line")
	}
}

func TestArchiveDeliveryUnderGzip(t *testing.T) {
	root, _, basemap := setupPilotStyleLibraryAndPack(t)
	overlay := []byte(`{"type":"FeatureCollection","features":[{"type":"Feature","properties":{"note":"` +
		strings.Repeat("seasonal closure ", 200) + `"},"geometry":{"type":"Point","coordinates":[-106.3,39.2]}}]}`)
	source := filepath.Join(t.TempDir(), "closures.geojson")
	if err := os.WriteFile(source, overlay, 0644); err != nil {
		t.Fatal(err)
	}
	item, err := importArchive(root, source, entry{Title: "Closures", Source: "https://example.org/closures", Attribution: "Example", License: "CC0"}, "")
	if err != nil {
		t.Fatal(err)
	}
	srv := handler(root, t.TempDir(), nil)
	identityTag, gzipTag := `"`+item.ID+`"`, `"`+item.ID+`-gzip"`

	zipped := serveWith(srv, http.MethodGet, "/archives/"+item.ID, "Accept-Encoding", "gzip")
	header := zipped.Header()
	if zipped.Code != http.StatusOK || header.Get("Content-Encoding") != "gzip" || header.Get("Content-Length") != "" || header.Get("Accept-Ranges") != "" ||
		header.Get("Vary") != "Accept-Encoding" || header.Get("ETag") != gzipTag || header.Get("Content-Type") != "application/geo+json" {
		t.Fatalf("overlay = %d %v", zipped.Code, header)
	}
	if !bytes.Equal(gunzip(t, zipped.Body.Bytes()), overlay) || zipped.Body.Len() >= len(overlay) {
		t.Fatalf("overlay body: %d bytes for %d", zipped.Body.Len(), len(overlay))
	}
	for _, check := range []struct{ encoding, sent, want string }{
		{"gzip", gzipTag, gzipTag},
		{"gzip", `"unrelated", ` + gzipTag, gzipTag},
		{"gzip", identityTag, identityTag},
		{"identity", identityTag, identityTag},
	} {
		rec := serveWith(srv, http.MethodGet, "/archives/"+item.ID, "Accept-Encoding", check.encoding, "If-None-Match", check.sent)
		if rec.Code != http.StatusNotModified || rec.Body.Len() != 0 || rec.Header().Get("ETag") != check.want {
			t.Errorf("If-None-Match %s with %s = %d %v", check.sent, check.encoding, rec.Code, rec.Header())
		}
	}
	if rec := serveWith(srv, http.MethodGet, "/archives/"+item.ID, "If-None-Match", gzipTag); rec.Code != http.StatusOK || !bytes.Equal(rec.Body.Bytes(), overlay) {
		t.Errorf("identity client holding the gzip ETag = %d, %d bytes", rec.Code, rec.Body.Len())
	}
	head := serveWith(srv, http.MethodHead, "/archives/"+item.ID, "Accept-Encoding", "gzip")
	if head.Code != http.StatusOK || head.Body.Len() != 0 || head.Header().Get("Content-Encoding") != "" ||
		head.Header().Get("ETag") != identityTag || head.Header().Get("Content-Length") != strconv.Itoa(len(overlay)) {
		t.Errorf("overlay HEAD = %d %v", head.Code, head.Header())
	}

	for _, headers := range [][]string{{"Accept-Encoding", "gzip", "Range", "bytes=0-7"}, {"Range", "bytes=0-7"}} {
		rec := serveWith(srv, http.MethodGet, "/archives/"+basemap.ID, headers...)
		wantRange := "bytes 0-7/" + strconv.FormatInt(basemap.Bytes, 10)
		if rec.Code != http.StatusPartialContent || rec.Header().Get("Content-Range") != wantRange || rec.Header().Get("Content-Encoding") != "" ||
			rec.Header().Get("ETag") != `"`+basemap.ID+`"` || rec.Body.Len() != 8 {
			t.Errorf("PMTiles range %v = %d %v", headers, rec.Code, rec.Header())
		}
	}
	whole := serveWith(srv, http.MethodGet, "/archives/"+basemap.ID, "Accept-Encoding", "gzip")
	if whole.Code != http.StatusOK || whole.Header().Get("Content-Encoding") != "" || int64(whole.Body.Len()) != basemap.Bytes {
		t.Errorf("whole PMTiles = %d %v, %d bytes", whole.Code, whole.Header(), whole.Body.Len())
	}
}

func TestLibraryJSONIsGzippedAboveThreshold(t *testing.T) {
	root := t.TempDir()
	srv := handler(root, t.TempDir(), nil)
	small := serveWith(srv, http.MethodGet, "/api/library", "Accept-Encoding", "gzip")
	if small.Code != http.StatusOK || small.Header().Get("Content-Encoding") != "" || !json.Valid(small.Body.Bytes()) {
		t.Fatalf("empty library = %d %v %s", small.Code, small.Header(), small.Body)
	}

	_, source, info := fixture(t)
	info.Attribution = strings.Repeat("Example contributors, ", 100)
	if _, err := importArchive(root, source, info, ""); err != nil {
		t.Fatal(err)
	}
	plain := serveWith(srv, http.MethodGet, "/api/library")
	large := serveWith(srv, http.MethodGet, "/api/library", "Accept-Encoding", "gzip")
	if large.Code != http.StatusOK || large.Header().Get("Content-Encoding") != "gzip" || large.Header().Get("Vary") != "Accept-Encoding" ||
		large.Header().Get("Cache-Control") != "no-store" || !bytes.Equal(gunzip(t, large.Body.Bytes()), plain.Body.Bytes()) {
		t.Fatalf("library = %d %v", large.Code, large.Header())
	}
	head := serveWith(srv, http.MethodHead, "/api/library", "Accept-Encoding", "gzip")
	if head.Code != http.StatusOK || head.Header().Get("Content-Encoding") != "" {
		t.Errorf("library HEAD = %d %v", head.Code, head.Header())
	}
}

func TestPackDownloadsAreNeverEncoded(t *testing.T) {
	root, share, _ := setupPilotStyleLibraryAndPack(t)
	opts := defaultServeOptions(root)
	opts.StateDir = t.TempDir()
	const packID = "leadville-1234abcd"
	if err := os.CopyFS(filepath.Join(opts.StateDir, packsSubdirName, packID), os.DirFS(share.dir)); err != nil {
		t.Fatal(err)
	}
	srv := share.wrap(handlerWithOptions(root, t.TempDir(), nil, opts, withPackShare(share)))
	for _, prefix := range []string{"/trip-pack/", "/packs/" + packID + "/"} {
		for _, name := range []string{packManifestName, packMap, packSearch} {
			plain := serveWith(srv, http.MethodGet, prefix+name)
			rec := serveWith(srv, http.MethodGet, prefix+name, "Accept-Encoding", "gzip")
			if rec.Code != http.StatusOK || rec.Header().Get("Content-Encoding") != "" || !bytes.Equal(rec.Body.Bytes(), plain.Body.Bytes()) ||
				rec.Header().Get("ETag") != plain.Header().Get("ETag") || rec.Header().Get("Content-Length") != plain.Header().Get("Content-Length") {
				t.Errorf("%s%s = %d %v", prefix, name, rec.Code, rec.Header())
			}
		}
	}

	// The manifests above can be under the threshold, so check the paths alone too.
	body := strings.Repeat(`"pack" `, gzipMinBytes)
	big := gzipResponses(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, body)
	}))
	for path, encoding := range map[string]string{"/trip-pack/manifest.json": "", "/packs/x/manifest.json": "", "/api/packs": "gzip"} {
		if got := serveWith(big, http.MethodGet, path, "Accept-Encoding", "gzip").Header().Get("Content-Encoding"); got != encoding {
			t.Errorf("%s Content-Encoding = %q, want %q", path, got, encoding)
		}
	}
}

func TestGzipResponsesLeavesOtherResponsesAlone(t *testing.T) {
	body := strings.Repeat("plain text ", gzipMinBytes)
	for name, check := range map[string]struct {
		status  int
		headers map[string]string
	}{
		"error":           {http.StatusServiceUnavailable, map[string]string{"Content-Type": "application/problem+json"}},
		"already encoded": {http.StatusOK, map[string]string{"Content-Type": "text/plain", "Content-Encoding": "br"}},
		"PDF":             {http.StatusOK, map[string]string{"Content-Type": "application/pdf"}},
		"glyphs":          {http.StatusOK, map[string]string{"Content-Type": "application/x-protobuf"}},
		"PMTiles":         {http.StatusOK, map[string]string{"Content-Type": "application/vnd.pmtiles"}},
	} {
		srv := gzipResponses(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			for field, value := range check.headers {
				w.Header().Set(field, value)
			}
			w.WriteHeader(check.status)
			_, _ = io.WriteString(w, body)
		}))
		rec := serveWith(srv, http.MethodGet, "/", "Accept-Encoding", "gzip")
		if rec.Code != check.status || rec.Header().Get("Content-Encoding") != check.headers["Content-Encoding"] || rec.Body.String() != body {
			t.Errorf("%s = %d %v, %d bytes", name, rec.Code, rec.Header(), rec.Body.Len())
		}
	}
}

func TestGzipResponsesFlushesPartialBody(t *testing.T) {
	release := make(chan struct{})
	srv := httptest.NewServer(gzipResponses(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
		_, _ = io.WriteString(w, "first")
		if err := http.NewResponseController(w).Flush(); err != nil {
			t.Error(err)
		}
		<-release
		_, _ = io.WriteString(w, " second")
	})))
	defer srv.Close()
	defer close(release) // Runs before srv.Close, which waits for the handler.

	resp, err := http.Get(srv.URL) // The Go client asks for gzip and decodes it.
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	first := make([]byte, len("first"))
	if _, err := io.ReadFull(resp.Body, first); err != nil || string(first) != "first" || !resp.Uncompressed {
		t.Fatalf("flushed part = %q, %v, decoded %v", first, err, resp.Uncompressed)
	}
}

func TestGzipResponsesDropsConnectionOnShortBody(t *testing.T) {
	srv := httptest.NewServer(gzipResponses(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/geo+json")
		w.Header().Set("Content-Length", strconv.Itoa(4*gzipMinBytes))
		_, _ = io.WriteString(w, strings.Repeat("x", 2*gzipMinBytes))
	})))
	defer srv.Close()
	resp, err := http.Get(srv.URL)
	if err != nil {
		return // The connection closed before the headers were sent.
	}
	defer resp.Body.Close()
	if body, err := io.ReadAll(resp.Body); err == nil {
		t.Fatalf("a truncated body of %d bytes looked complete", len(body))
	}
}
