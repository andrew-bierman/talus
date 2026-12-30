package server

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

// shellAssets reads the web shell. The service worker needs a secure context, so
// a phone on http://talus.local relies on these responses being small and
// revalidatable instead.
type shellAssets struct {
	files fs.FS
	// cached is set only for the embedded bundle, which cannot change while the
	// server runs. A -web directory is read again for every request.
	cached      bool
	entries     sync.Map // asset path to *shellAsset
	glyphs      sync.Map // vendor/glyphs/<stack>/<range>.pbf to []byte
	glyphStacks sync.Map // font stack name to bool (whether 0-255.pbf exists)
}

func (s *shellAssets) loadGlyph(path string) ([]byte, bool) {
	if s.cached {
		if data, ok := s.glyphs.Load(path); ok {
			return data.([]byte), true
		}
	}
	data, err := fs.ReadFile(s.files, path)
	if err != nil {
		return nil, false
	}
	if s.cached {
		shared, _ := s.glyphs.LoadOrStore(path, data)
		return shared.([]byte), true
	}
	return data, true
}

func (s *shellAssets) hasGlyphFontStack(stack string) bool {
	if s.cached {
		if known, ok := s.glyphStacks.Load(stack); ok {
			return known.(bool)
		}
	}
	info, err := fs.Stat(s.files, "vendor/glyphs/"+stack+"/0-255.pbf")
	exists := err == nil && !info.IsDir()
	// Only cache positive hits so arbitrary invalid stack names from clients
	// cannot grow the map unboundedly.
	if s.cached && exists {
		s.glyphStacks.Store(stack, true)
	}
	return exists
}

type shellAsset struct {
	data       []byte
	digest     string
	compressed func() []byte
}

func (s *shellAssets) load(path string) (*shellAsset, error) {
	if s.cached {
		if asset, ok := s.entries.Load(path); ok {
			return asset.(*shellAsset), nil
		}
	}
	data, err := fs.ReadFile(s.files, path)
	if err != nil {
		return nil, err
	}
	asset := &shellAsset{
		data:       data,
		digest:     fmt.Sprintf("%x", sha256.Sum256(data)),
		compressed: sync.OnceValue(func() []byte { return gzipBest(data) }),
	}
	if s.cached {
		shared, _ := s.entries.LoadOrStore(path, asset)
		return shared.(*shellAsset), nil
	}
	return asset, nil
}

func gzipBest(data []byte) []byte {
	var buf bytes.Buffer
	// The level is valid and a bytes.Buffer never fails a write.
	zw, _ := gzip.NewWriterLevel(&buf, gzip.BestCompression)
	_, _ = zw.Write(data)
	_ = zw.Close()
	return buf.Bytes()
}

// serveShellAsset sends one web shell file with a strong validator per encoding.
// Range requests get the identity bytes, so offsets always refer to the file.
func serveShellAsset(w http.ResponseWriter, r *http.Request, assets *shellAssets, path, contentType, cacheControl string) {
	asset, err := assets.load(path)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	body, etag := asset.data, `"`+asset.digest+`"`
	header := w.Header()
	header.Set("Content-Type", contentType)
	header.Set("Cache-Control", cacheControl)
	header.Add("Vary", "Accept-Encoding")
	if acceptsGzip(r.Header) && r.Header.Get("Range") == "" {
		body, etag = asset.compressed(), gzipETag(etag)
		header.Set("Content-Encoding", "gzip")
		// ServeContent leaves the length out of encoded responses. If-Match is the
		// one precondition it can fail with a bodiless 412 that keeps this header.
		if r.Header.Get("If-Match") == "" {
			header.Set("Content-Length", strconv.Itoa(len(body)))
		}
	}
	header.Set("ETag", etag)
	http.ServeContent(w, r, path, time.Time{}, bytes.NewReader(body))
}

// acceptsGzip follows RFC 9110 section 12.5.3: a named coding wins over "*", and
// q=0 refuses it.
func acceptsGzip(header http.Header) bool {
	wildcard := false
	for _, line := range header.Values("Accept-Encoding") {
		for line != "" {
			var item string
			item, line, _ = strings.Cut(line, ",")
			coding, params, _ := strings.Cut(item, ";")
			coding = strings.TrimSpace(coding)
			isGzip := strings.EqualFold(coding, "gzip")
			if !isGzip && coding != "*" {
				continue
			}
			accepted := true
			for params != "" {
				var param string
				param, params, _ = strings.Cut(params, ";")
				name, value, _ := strings.Cut(param, "=")
				if strings.EqualFold(strings.TrimSpace(name), "q") {
					weight, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
					accepted = err == nil && weight > 0
				}
			}
			if isGzip {
				return accepted
			}
			wildcard = accepted
		}
	}
	return wildcard
}

// gzipETag names the gzip representation of a strong ETag. The bytes differ from
// the identity ones, so the two cannot share a strong validator. Weak and absent
// tags are returned as they are.
func gzipETag(etag string) string {
	if len(etag) < 2 || !strings.HasPrefix(etag, `"`) || !strings.HasSuffix(etag, `"`) {
		return etag
	}
	return strings.TrimSuffix(etag, `"`) + `-gzip"`
}

// gzipMinBytes is the body size below which gzip saves too little to be worth it.
const gzipMinBytes = 1024

var gzipWriters = sync.Pool{New: func() any {
	zw, _ := gzip.NewWriterLevel(io.Discard, gzip.BestSpeed) // The level is valid.
	return zw
}}

// gzipResponses compresses text responses as they are written. Range requests
// and trip-pack files pass through untouched: pack downloads are resumable, are
// checked against their published size, and are refused when encoded.
func gzipResponses(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.Header.Get("Range") != "" || !acceptsGzip(r.Header) ||
			strings.HasPrefix(r.URL.Path, "/trip-pack/") || strings.HasPrefix(r.URL.Path, "/packs/") {
			next.ServeHTTP(w, r)
			return
		}
		zipped := &gzipResponseWriter{ResponseWriter: w, declared: -1}
		if tags := r.Header.Values("If-None-Match"); len(tags) > 0 {
			if len(tags) == 1 {
				zipped.ifNoneMatch = tags[0]
			} else {
				zipped.ifNoneMatch = strings.Join(tags, ", ")
			}
			rewritten := withIdentityETags(zipped.ifNoneMatch)
			if len(tags) > 1 || rewritten != zipped.ifNoneMatch {
				r = r.Clone(r.Context())
				r.Header.Set("If-None-Match", rewritten)
			}
		}
		next.ServeHTTP(zipped, r)
		// Not deferred: after a panic the response must stay visibly incomplete.
		zipped.finish()
	})
}

// withIdentityETags adds the identity form of every gzip ETag, which is the one
// the wrapped handlers know. The gzip forms stay, because serveShellAsset
// matches those itself.
func withIdentityETags(tags string) string {
	identity := strings.ReplaceAll(tags, `-gzip"`, `"`)
	if identity == tags {
		return tags
	}
	return tags + ", " + identity
}

func hasASCIIFoldPrefix(s, prefix string) bool {
	return len(s) >= len(prefix) && strings.EqualFold(s[:len(prefix)], prefix)
}

func hasASCIIFoldSuffix(s, suffix string) bool {
	return len(s) >= len(suffix) && strings.EqualFold(s[len(s)-len(suffix):], suffix)
}

func compressibleType(contentType string) bool {
	mediaType, _, _ := strings.Cut(contentType, ";")
	mediaType = strings.TrimSpace(mediaType)
	return strings.EqualFold(mediaType, "application/json") ||
		hasASCIIFoldPrefix(mediaType, "text/") ||
		hasASCIIFoldSuffix(mediaType, "+json") ||
		hasASCIIFoldSuffix(mediaType, "+xml")
}

// gzipResponseWriter decides at the first header or body write whether to
// compress. When a compressible response has no declared length, it holds the
// body back until that reaches gzipMinBytes, is flushed, or ends.
type gzipResponseWriter struct {
	http.ResponseWriter
	ifNoneMatch string // as the client sent it
	status      int
	holding     bool
	held        []byte
	zw          *gzip.Writer
	declared    int64 // the handler's Content-Length, or -1
	written     int64 // identity bytes given to zw
}

// Unwrap lets http.ResponseController reach the connection's deadlines.
func (w *gzipResponseWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (w *gzipResponseWriter) WriteHeader(status int) {
	if w.status != 0 {
		return
	}
	if status >= 100 && status < 200 {
		w.ResponseWriter.WriteHeader(status)
		return
	}
	w.status = status
	header := w.Header()
	if status == http.StatusNotModified {
		// The client's copy is the gzip one, so confirm it under its own name.
		if etag := header.Get("ETag"); etag != "" {
			if zipped := gzipETag(etag); zipped != etag && strings.Contains(w.ifNoneMatch, zipped) {
				header.Set("ETag", zipped)
				header.Add("Vary", "Accept-Encoding")
			}
		}
	}
	if status != http.StatusOK || header.Get("Content-Encoding") != "" || !compressibleType(header.Get("Content-Type")) {
		w.ResponseWriter.WriteHeader(status)
		return
	}
	size, err := strconv.ParseInt(header.Get("Content-Length"), 10, 64)
	switch {
	case err != nil:
		w.holding = true
	case size < gzipMinBytes:
		w.ResponseWriter.WriteHeader(status)
	default:
		w.declared = size
		_ = w.startGzip() // Nothing is held yet, so nothing can fail.
	}
}

func (w *gzipResponseWriter) startGzip() error {
	header := w.Header()
	header.Del("Content-Length")
	// Range requests are answered with identity bytes, so this stream has no
	// byte ranges to offer.
	header.Del("Accept-Ranges")
	header.Set("Content-Encoding", "gzip")
	header.Add("Vary", "Accept-Encoding")
	if etag := header.Get("ETag"); etag != "" {
		header.Set("ETag", gzipETag(etag))
	}
	w.ResponseWriter.WriteHeader(w.status)
	w.zw = gzipWriters.Get().(*gzip.Writer)
	w.zw.Reset(w.ResponseWriter)
	held := w.held
	w.holding, w.held = false, nil
	if len(held) == 0 {
		return nil
	}
	n, err := w.zw.Write(held)
	w.written += int64(n)
	return err
}

func (w *gzipResponseWriter) Write(p []byte) (int, error) {
	if w.status == 0 {
		w.WriteHeader(http.StatusOK)
	}
	if w.holding {
		w.held = append(w.held, p...)
		if len(w.held) >= gzipMinBytes {
			if err := w.startGzip(); err != nil {
				return 0, err
			}
		}
		return len(p), nil
	}
	if w.zw == nil {
		return w.ResponseWriter.Write(p)
	}
	n, err := w.zw.Write(p)
	w.written += int64(n)
	return n, err
}

// ReadFrom keeps sendfile available for archives that are not compressed.
func (w *gzipResponseWriter) ReadFrom(src io.Reader) (int64, error) {
	if w.status == 0 {
		w.WriteHeader(http.StatusOK)
	}
	if !w.holding && w.zw == nil {
		return io.Copy(w.ResponseWriter, src)
	}
	return io.Copy(struct{ io.Writer }{w}, src) // Hides ReadFrom from io.Copy.
}

func (w *gzipResponseWriter) Flush() { _ = w.FlushError() }

// FlushError sends everything written so far. The final size is unknown at that
// point, so a held body is compressed.
func (w *gzipResponseWriter) FlushError() error {
	if w.status == 0 {
		w.WriteHeader(http.StatusOK)
	}
	if w.holding {
		if err := w.startGzip(); err != nil {
			return err
		}
	}
	if w.zw != nil {
		if err := w.zw.Flush(); err != nil {
			return err
		}
	}
	return http.NewResponseController(w.ResponseWriter).Flush()
}

func (w *gzipResponseWriter) finish() {
	if w.holding {
		w.holding = false
		w.ResponseWriter.WriteHeader(w.status)
		if len(w.held) > 0 {
			_, _ = w.ResponseWriter.Write(w.held)
		}
		return
	}
	if w.zw == nil {
		return
	}
	if w.written < w.declared {
		// Without Content-Length the client could not tell that a failing disk cut
		// the body short, and would cache the rest. Drop the connection instead.
		panic(http.ErrAbortHandler)
	}
	_ = w.zw.Close()
	w.zw.Reset(io.Discard)
	gzipWriters.Put(w.zw)
	w.zw = nil
}
