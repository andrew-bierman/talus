package server

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestTripPackFetchPreservesManifestQueryOnSiblingURLs(t *testing.T) {
	ctx := context.Background()
	_, source, info := fixture(t)
	library := t.TempDir()
	item, err := importArchive(library, source, info, "")
	if err != nil {
		t.Fatal(err)
	}
	workspace := t.TempDir()
	points := filepath.Join(workspace, "points.geojson")
	if err := os.WriteFile(points, []byte(`{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[0.25,0.25]},"properties":{"name":"Camp East"}}]}`), 0600); err != nil {
		t.Fatal(err)
	}
	published := filepath.Join(workspace, "published")
	manifest := packManifest{Version: 1}
	manifest.Places.Source = info.Source
	if err := buildPack(ctx, library, item.ID, points, published, &manifest); err != nil {
		t.Fatal(err)
	}
	share, err := openPackShare(published)
	if err != nil {
		t.Fatal(err)
	}
	handler := share.wrap(http.NotFoundHandler())
	const queryToken = "manifest-query-token"
	var mu sync.Mutex
	var mapRequests []string
	seenPaths := map[string]bool{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("token") != queryToken {
			http.Error(w, "missing manifest query parameter", http.StatusForbidden)
			return
		}
		mu.Lock()
		seenPaths[r.URL.Path] = true
		mu.Unlock()
		if r.URL.Path == "/trip-pack/map.pmtiles" {
			mu.Lock()
			mapRequests = append(mapRequests, r.Header.Get("Range"))
			first := len(mapRequests) == 1
			mu.Unlock()
			if first {
				result := httptest.NewRecorder()
				handler.ServeHTTP(result, r)
				for name, values := range result.Header() {
					w.Header()[name] = values
				}
				w.WriteHeader(result.Code)
				_, _ = io.CopyN(w, result.Body, 12)
				return
			}
		}
		handler.ServeHTTP(w, r)
	}))
	defer server.Close()
	destination := filepath.Join(workspace, "received")
	address := server.URL + "/trip-pack/manifest.json?token=" + queryToken
	if err := fetchPack(ctx, address, destination); err == nil {
		t.Fatal("interrupted pack published")
	}
	if _, err := os.Stat(destination); !os.IsNotExist(err) {
		t.Fatalf("pack available after interruption: %v", err)
	}
	if err := fetchPack(ctx, address, destination); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	requests := append([]string(nil), mapRequests...)
	seen := make(map[string]bool, len(seenPaths))
	paths := make([]string, 0, len(seenPaths))
	for path := range seenPaths {
		seen[path] = true
		paths = append(paths, path)
	}
	mu.Unlock()
	if len(requests) != 2 || requests[1] != "bytes=12-" {
		t.Fatalf("resume requests = %v", requests)
	}
	for _, path := range []string{"/trip-pack/manifest.json", "/trip-pack/" + packSigFilename, "/trip-pack/" + packMap, "/trip-pack/" + packSearch} {
		if !seen[path] {
			t.Fatalf("pack path %s was not requested with manifest query (seen %v)", path, paths)
		}
	}
	if err := run([]string{"pack", "verify", destination}); err != nil {
		t.Fatal(err)
	}
}

func TestTripPackHTTPResumeAndOfflineSearch(t *testing.T) {
	ctx := context.Background()
	_, source, info := fixture(t)
	library := t.TempDir()
	item, err := importArchive(library, source, info, "")
	if err != nil {
		t.Fatal(err)
	}
	workspace := t.TempDir()
	points := filepath.Join(workspace, "points.geojson")
	if err := os.WriteFile(points, []byte(`{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[0.25,0.25]},"properties":{"name":"Camp East"}}]}`), 0600); err != nil {
		t.Fatal(err)
	}
	published := filepath.Join(workspace, "published")
	manifest := packManifest{Version: 1}
	manifest.Places.Source = info.Source
	if err := buildPack(ctx, library, item.ID, points, published, &manifest); err != nil {
		t.Fatal(err)
	}
	share, err := openPackShare(published)
	if err != nil {
		t.Fatal(err)
	}
	handler := share.wrap(http.NotFoundHandler())
	var mu sync.Mutex
	var mapRequests []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/trip-pack/map.pmtiles" {
			mu.Lock()
			mapRequests = append(mapRequests, r.Header.Get("Range"))
			first := len(mapRequests) == 1
			mu.Unlock()
			if first {
				result := httptest.NewRecorder()
				handler.ServeHTTP(result, r)
				for name, values := range result.Header() {
					w.Header()[name] = values
				}
				w.WriteHeader(result.Code)
				_, _ = io.CopyN(w, result.Body, 12)
				return
			}
		}
		handler.ServeHTTP(w, r)
	}))
	defer server.Close()
	destination := filepath.Join(workspace, "received")
	address := server.URL + "/trip-pack/manifest.json"
	if err := fetchPack(ctx, address, destination); err == nil {
		t.Fatal("interrupted pack published")
	}
	if _, err := os.Stat(destination); !os.IsNotExist(err) {
		t.Fatalf("pack available after interruption: %v", err)
	}
	if err := fetchPack(ctx, address, destination); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	requests := append([]string(nil), mapRequests...)
	mu.Unlock()
	if len(requests) != 2 || requests[1] != "bytes=12-" {
		t.Fatalf("resume requests = %v", requests)
	}
	server.Close()
	if err := run([]string{"pack", "verify", destination}); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"pack", "find", destination, "Camp East"}); err != nil {
		t.Fatal(err)
	}

	corrupt := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/trip-pack/map.pmtiles" {
			handler.ServeHTTP(w, r)
			return
		}
		payload := bytes.Repeat([]byte{'x'}, int(manifest.Map.Bytes))
		w.Header().Set("ETag", fileETag(manifest.Files[0]))
		http.ServeContent(w, r, packMap, time.Time{}, bytes.NewReader(payload))
	}))
	defer corrupt.Close()
	damaged := filepath.Join(workspace, "damaged")
	if err := fetchPack(ctx, corrupt.URL+"/trip-pack/manifest.json", damaged); err == nil || !strings.Contains(err.Error(), "checksum") {
		t.Fatalf("fetch corrupt pack = %v", err)
	}
	if _, err := os.Stat(damaged); !os.IsNotExist(err) {
		t.Fatalf("corrupt pack published: %v", err)
	}
	claimed := filepath.Join(workspace, "claimed")
	lateDirectory := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/trip-pack/search.sqlite" {
			if err := os.Mkdir(claimed, 0700); err != nil {
				http.Error(w, err.Error(), 500)
				return
			}
		}
		handler.ServeHTTP(w, r)
	}))
	defer lateDirectory.Close()
	if err := fetchPack(ctx, lateDirectory.URL+"/trip-pack/manifest.json", claimed); err == nil || !strings.Contains(err.Error(), "destination already exists") {
		t.Fatalf("fetch into destination created during transfer = %v", err)
	}
	if entries, err := os.ReadDir(claimed); err != nil || len(entries) != 0 {
		t.Fatalf("destination created during transfer was modified: %v, %v", entries, err)
	}

}
