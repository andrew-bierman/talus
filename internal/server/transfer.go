package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/sys/unix"
)

const maxPackManifest = 64 << 10

func decodePackManifest(input io.Reader) (packManifest, error) {
	var manifest packManifest
	data, err := io.ReadAll(io.LimitReader(input, maxPackManifest+1))
	if err != nil {
		return manifest, err
	}
	if len(data) > maxPackManifest {
		return manifest, errors.New("trip pack manifest exceeds 64 KiB")
	}
	if err = json.Unmarshal(data, &manifest); err != nil {
		return manifest, err
	}
	if manifest.Version != 1 || len(manifest.Files) != 2 ||
		manifest.Files[0].Name != packMap || manifest.Files[1].Name != packSearch ||
		manifest.Map.Format != "" || manifest.Map.Bytes != manifest.Files[0].Bytes || manifest.Map.SHA256 != manifest.Files[0].SHA256 ||
		manifest.Places.Count < 0 || !webURL(manifest.Places.Source) {
		return manifest, errors.New("invalid trip pack manifest")
	}
	for _, file := range manifest.Files {
		if file.Bytes <= 0 || !digest.MatchString(file.SHA256) {
			return manifest, errors.New("invalid trip pack file metadata")
		}
	}
	return manifest, nil
}

type packShare struct {
	dir      string
	manifest packManifest
}

func openPackShare(dir string) (*packShare, error) {
	manifest, err := readPackManifest(dir)
	if err != nil {
		return nil, err
	}
	if err := verifyPackFiles(dir, manifest); err != nil {
		return nil, err
	}
	return &packShare{dir: dir, manifest: manifest}, nil
}

func (s *packShare) wrap(fallback http.Handler) http.Handler {
	router := http.NewServeMux()
	router.Handle("/", fallback)
	router.HandleFunc("GET /trip-pack/manifest.json", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		_ = json.NewEncoder(w).Encode(s.manifest)
	})
	for _, expected := range s.manifest.Files {
		router.HandleFunc("GET /trip-pack/"+expected.Name, func(w http.ResponseWriter, r *http.Request) {
			file, err := os.Open(filepath.Join(s.dir, expected.Name))
			if err != nil {
				http.NotFound(w, r)
				return
			}
			defer file.Close()
			info, err := file.Stat()
			if err != nil || !info.Mode().IsRegular() || info.Size() != expected.Bytes {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Content-Type", "application/octet-stream")
			w.Header().Set("X-Content-Type-Options", "nosniff")
			w.Header().Set("Cache-Control", "no-cache")
			w.Header().Set("ETag", fileETag(expected))
			http.ServeContent(w, r, expected.Name, time.Time{}, file)
		})
	}
	return router
}

func fileETag(file packFile) string { return `"` + file.SHA256 + `"` }

func fetchPack(ctx context.Context, manifestAddress, out string) error {
	if !webURL(manifestAddress) {
		return errors.New("expected an HTTP(S) trip pack manifest URL")
	}
	manifestURL, err := url.Parse(manifestAddress)
	if err != nil {
		return err
	}
	out = filepath.Clean(out)
	if err = checkPackDestination(out); err != nil {
		return err
	}

	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.ResponseHeaderTimeout = 30 * time.Second
	defer transport.CloseIdleConnections()
	client := &http.Client{
		Transport:     transport,
		Timeout:       time.Hour,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, manifestURL.String(), nil)
	if err != nil {
		return err
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("manifest request: %s", resp.Status)
	}
	manifest, err := decodePackManifest(resp.Body)
	if err != nil {
		return err
	}
	resp.Body.Close()

	stage := out + ".partial"
	if err = os.Mkdir(stage, 0700); err != nil && !os.IsExist(err) {
		return err
	}
	lock, err := os.OpenFile(stage, os.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW, 0)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err = unix.Flock(int(lock.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		return fmt.Errorf("lock partial pack: %w", err)
	}
	if err = checkPackDestination(out); err != nil {
		return err
	}
	data, err := json.Marshal(manifest)
	if err != nil {
		return err
	}
	path := filepath.Join(stage, packManifestName)
	stored, err := os.ReadFile(path)
	if err == nil && !bytes.Equal(data, stored) {
		return errors.New("partial pack has a different manifest; choose a new destination")
	}
	if os.IsNotExist(err) {
		if err = writePackManifest(stage, path, data); err != nil {
			return err
		}
	} else if err != nil {
		return err
	}

	for _, file := range manifest.Files {
		assetURL := manifestURL.ResolveReference(&url.URL{Path: file.Name})
		if err = fetchPackFile(ctx, client, assetURL.String(), stage, file); err != nil {
			return fmt.Errorf("%s: %w", file.Name, err)
		}
	}
	if err = verifyPackFiles(stage, manifest); err != nil {
		return err
	}
	if err = lock.Sync(); err != nil {
		return err
	}
	if err = checkPackDestination(out); err != nil {
		return err
	}
	if err = os.Rename(stage, out); err != nil {
		return err
	}
	return syncDirectory(filepath.Dir(out))
}

func checkPackDestination(out string) error {
	_, err := os.Lstat(out)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	return errors.New("trip pack destination already exists")
}

func fetchPackFile(ctx context.Context, client *http.Client, address, stage string, expected packFile) error {
	path := filepath.Join(stage, expected.Name)
	file, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE|unix.O_NOFOLLOW|unix.O_NONBLOCK, 0600)
	if err != nil {
		return err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return errors.New("partial asset must be a regular file")
	}
	offset := info.Size()
	if offset == expected.Bytes {
		observed, err := describePackFile(stage, expected.Name)
		if err != nil {
			return err
		}
		if observed == expected {
			return file.Sync()
		}
	}
	if offset >= expected.Bytes {
		if err = file.Truncate(0); err != nil {
			return err
		}
		offset = 0
	}
	if _, err = file.Seek(offset, io.SeekStart); err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return err
	}
	req.Header.Set("If-Match", fileETag(expected))
	req.Header.Set("Accept-Encoding", "identity")
	if offset > 0 {
		req.Header.Set("Range", fmt.Sprintf("bytes=%d-", offset))
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.Header.Get("ETag") != fileETag(expected) {
		return fmt.Errorf("asset version mismatch (%s)", resp.Status)
	}
	if offset > 0 {
		rangeHeader := fmt.Sprintf("bytes %d-%d/%d", offset, expected.Bytes-1, expected.Bytes)
		if resp.StatusCode != http.StatusPartialContent || resp.Header.Get("Content-Range") != rangeHeader {
			return errors.New("server did not return the requested byte range")
		}
	} else if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("asset request: %s", resp.Status)
	}
	if encoding := resp.Header.Get("Content-Encoding"); encoding != "" && !strings.EqualFold(encoding, "identity") {
		return errors.New("unexpected asset content encoding")
	}
	if resp.ContentLength >= 0 && resp.ContentLength != expected.Bytes-offset {
		return errors.New("unexpected asset length")
	}
	if _, err = io.CopyN(file, resp.Body, expected.Bytes-offset); err != nil {
		return err
	}
	if _, err = io.ReadFull(resp.Body, make([]byte, 1)); err != io.EOF {
		return errors.New("asset response exceeded the expected length or did not finish")
	}
	return file.Sync()
}

func writePackManifest(stage, path string, data []byte) error {
	pending := filepath.Join(stage, ".manifest.pending")
	file, err := os.OpenFile(pending, os.O_WRONLY|os.O_CREATE|os.O_TRUNC|unix.O_NOFOLLOW, 0600)
	if err != nil {
		return err
	}
	defer os.Remove(pending)
	defer file.Close()
	if _, err = file.Write(data); err != nil {
		return err
	}
	if err = file.Sync(); err != nil {
		return err
	}
	if err = file.Close(); err != nil {
		return err
	}
	if err = os.Rename(pending, path); err != nil {
		return err
	}
	return syncDirectory(stage)
}
