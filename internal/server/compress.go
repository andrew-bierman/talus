package server

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"fmt"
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
	cached  bool
	entries sync.Map // asset path to *shellAsset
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
	for _, item := range strings.Split(strings.Join(header.Values("Accept-Encoding"), ","), ",") {
		coding, params, _ := strings.Cut(item, ";")
		coding = strings.ToLower(strings.TrimSpace(coding))
		if coding != "gzip" && coding != "*" {
			continue
		}
		accepted := true
		for _, param := range strings.Split(params, ";") {
			name, value, _ := strings.Cut(param, "=")
			if strings.EqualFold(strings.TrimSpace(name), "q") {
				weight, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
				accepted = err == nil && weight > 0
			}
		}
		if coding == "gzip" {
			return accepted
		}
		wildcard = accepted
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
