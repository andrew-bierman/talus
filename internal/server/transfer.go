package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"time"

	"golang.org/x/sys/unix"
)

const maxPackManifest = 64 << 10

// decodePackManifest returns the validated manifest and its exact source
// bytes, which is what a detached signature covers.
func decodePackManifest(input io.Reader) (packManifest, []byte, error) {
	return decodePackManifestSized(input, -1)
}

func decodePackManifestSized(input io.Reader, contentLength int64) (packManifest, []byte, error) {
	data, tooLarge, err := readBoundedResponse(input, contentLength, maxPackManifest)
	if err != nil {
		return packManifest{}, nil, err
	}
	if tooLarge {
		return packManifest{}, nil, errors.New("trip pack manifest exceeds 64 KiB")
	}
	manifest, err := parsePackManifest(data)
	return manifest, data, err
}

func parsePackManifest(data []byte) (packManifest, error) {
	var manifest packManifest
	if err := json.Unmarshal(data, &manifest); err != nil {
		return manifest, err
	}
	if manifest.Version != 1 || len(manifest.Files) != 2 ||
		manifest.Files[0].Name != packMap || manifest.Files[1].Name != packSearch ||
		manifest.Map.Format != "" || manifest.Map.Bytes != manifest.Files[0].Bytes || manifest.Map.SHA256 != manifest.Files[0].SHA256 ||
		manifest.Places.Count < 0 || !webURL(manifest.Places.Source) {
		return manifest, errors.New("invalid trip pack manifest")
	}
	for _, file := range manifest.Files {
		if file.Bytes <= 0 || !isLowerHexSHA256(file.SHA256) {
			return manifest, errors.New("invalid trip pack file metadata")
		}
	}
	return manifest, nil
}

type packShare struct {
	dir         string
	manifest    packManifest
	raw         []byte
	compactJSON []byte
}

func openPackShare(dir string) (*packShare, error) {
	manifest, raw, err := readRawPackManifest(dir)
	if err != nil {
		return nil, err
	}
	if err := verifyPackFiles(dir, manifest); err != nil {
		return nil, err
	}
	compact, err := json.Marshal(manifest)
	if err != nil {
		return nil, err
	}
	compact = append(compact, '\n')
	return &packShare{dir: dir, manifest: manifest, raw: raw, compactJSON: compact}, nil
}

// servePackManifest sends a signed pack's manifest byte for byte, because its
// detached signature covers those bytes. Unsigned packs keep the compact
// encoding: Android derives its installed pack version from the served bytes.
func servePackManifest(w http.ResponseWriter, dir string, manifest packManifest, raw []byte) {
	servePackManifestBytes(w, dir, manifest, raw, nil)
}

func servePackManifestBytes(w http.ResponseWriter, dir string, manifest packManifest, raw, compactJSON []byte) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if info, err := os.Stat(filepath.Join(dir, packSigFilename)); err == nil && info.Mode().IsRegular() && len(raw) > 0 {
		_, _ = w.Write(raw)
		return
	}
	if len(compactJSON) > 0 {
		_, _ = w.Write(compactJSON)
		return
	}
	_ = json.NewEncoder(w).Encode(manifest)
}

func servePackSignature(w http.ResponseWriter, r *http.Request, dir string) {
	f, err := os.Open(filepath.Join(dir, packSigFilename))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxSigFileBytes {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, packSigFilename, info.ModTime(), f)
}

func (s *packShare) wrap(fallback http.Handler) http.Handler {
	router := http.NewServeMux()
	router.Handle("/", fallback)
	router.HandleFunc("GET /trip-pack/manifest.json", func(w http.ResponseWriter, r *http.Request) {
		servePackManifestBytes(w, s.dir, s.manifest, s.raw, s.compactJSON)
	})
	router.HandleFunc("GET /trip-pack/"+packSigFilename, func(w http.ResponseWriter, r *http.Request) {
		servePackSignature(w, r, s.dir)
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
	manifest, data, err := decodePackManifestSized(resp.Body, resp.ContentLength)
	if err != nil {
		return err
	}
	resp.Body.Close()
	signature, err := fetchPackSignature(ctx, client, packSiblingURL(manifestURL, packSigFilename).String())
	if err != nil {
		return fmt.Errorf("%s: %w", packSigFilename, err)
	}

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
	path := filepath.Join(stage, packManifestName)
	stored, err := os.ReadFile(path)
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	if err == nil && !bytes.Equal(data, stored) {
		// The same pack may be re-encoded, for example when it is signed mid-transfer.
		previous, parseErr := parsePackManifest(stored)
		if parseErr != nil || !reflect.DeepEqual(previous, manifest) {
			return errors.New("partial pack has a different manifest; choose a new destination")
		}
	}
	if err != nil || !bytes.Equal(data, stored) {
		if err = writePackMetadata(stage, path, data); err != nil {
			return err
		}
	}
	signaturePath := filepath.Join(stage, packSigFilename)
	if signature != nil {
		if err = writePackMetadata(stage, signaturePath, signature); err != nil {
			return err
		}
	} else if err = os.Remove(signaturePath); err != nil && !os.IsNotExist(err) {
		return err
	}

	// Download and verify pack assets concurrently; each fetchPackFile verifies
	// exact byte length and SHA-256 in flight, avoiding a second full-file disk
	// pass after transfer completes.
	if len(manifest.Files) <= 1 {
		for _, file := range manifest.Files {
			assetURL := packSiblingURL(manifestURL, file.Name)
			if err = fetchPackFile(ctx, client, assetURL.String(), stage, file); err != nil {
				return fmt.Errorf("%s: %w", file.Name, err)
			}
		}
	} else {
		fetchCtx, cancel := context.WithCancel(ctx)
		defer cancel()
		errs := make([]error, len(manifest.Files))
		var wg sync.WaitGroup
		wg.Add(len(manifest.Files))
		for i, file := range manifest.Files {
			assetURL := packSiblingURL(manifestURL, file.Name).String()
			go func(idx int, expected packFile, address string) {
				defer wg.Done()
				if err := fetchPackFile(fetchCtx, client, address, stage, expected); err != nil {
					errs[idx] = fmt.Errorf("%s: %w", expected.Name, err)
					cancel()
				}
			}(i, file, assetURL)
		}
		wg.Wait()
		var canceledErr error
		for _, err := range errs {
			if err == nil {
				continue
			}
			if ctx.Err() == nil && errors.Is(err, context.Canceled) {
				if canceledErr == nil {
					canceledErr = err
				}
				continue
			}
			return err
		}
		if canceledErr != nil {
			return canceledErr
		}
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

// packSiblingURL resolves a sibling pack file while preserving the manifest
// URL's query string, which static hosts may require on every path.
func packSiblingURL(manifestURL *url.URL, name string) *url.URL {
	resolved := manifestURL.ResolveReference(&url.URL{Path: name})
	resolved.RawQuery = manifestURL.RawQuery
	resolved.ForceQuery = manifestURL.ForceQuery
	return resolved
}

// fetchPackSignature returns the pack's detached signature, or nil when the
// server does not offer one. Trust is decided later by pack verify -pubkey.
func fetchPackSignature(ctx context.Context, client *http.Client, address string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 500 {
		return nil, fmt.Errorf("signature request: %s", resp.Status)
	}
	if resp.StatusCode != http.StatusOK {
		return nil, nil
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxSigFileBytes+1))
	if err != nil {
		return nil, err
	}
	var sig ManifestSignature
	if len(data) > maxSigFileBytes || json.Unmarshal(data, &sig) != nil || sig.Manifest != packManifestName {
		return nil, nil // For example, a static host's fallback page.
	}
	return data, nil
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
		hash := sha256.New()
		n, hashErr := copyContext(ctx, hash, file)
		if hashErr != nil {
			return hashErr
		}
		var sum [sha256.Size]byte
		var hexSum [sha256.Size * 2]byte
		hex.Encode(hexSum[:], hash.Sum(sum[:0]))
		if n == expected.Bytes && string(hexSum[:]) == expected.SHA256 {
			return file.Sync()
		}
	}
	if offset >= expected.Bytes {
		if err = file.Truncate(0); err != nil {
			return err
		}
		offset = 0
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
	if offset > 0 && resp.StatusCode == http.StatusOK {
		// Something between here and the pack ignores Range and sent the whole
		// file. Take it: every later attempt would get the same answer.
		if err = file.Truncate(0); err != nil {
			return err
		}
		if _, err = file.Seek(0, io.SeekStart); err != nil {
			return err
		}
		offset = 0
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
	hash := sha256.New()
	if _, err = file.Seek(0, io.SeekStart); err != nil {
		return err
	}
	if offset > 0 {
		prefixed, err := copyContext(ctx, hash, io.LimitReader(file, offset))
		if err != nil {
			return err
		}
		if prefixed != offset {
			return io.ErrUnexpectedEOF
		}
	}
	remaining := expected.Bytes - offset
	written, err := copyContext(ctx, io.MultiWriter(file, hash), io.LimitReader(resp.Body, remaining))
	if err != nil {
		return err
	}
	if written != remaining {
		return io.ErrUnexpectedEOF
	}
	var extra [1]byte
	if _, err = io.ReadFull(resp.Body, extra[:]); err != io.EOF {
		return errors.New("asset response exceeded the expected length or did not finish")
	}
	var sum [sha256.Size]byte
	var hexSum [sha256.Size * 2]byte
	hex.Encode(hexSum[:], hash.Sum(sum[:0]))
	if string(hexSum[:]) != expected.SHA256 {
		return fmt.Errorf("checksum or file size mismatch: %s", expected.Name)
	}
	if err = file.Sync(); err != nil {
		return err
	}
	return nil
}

func writePackMetadata(stage, path string, data []byte) error {
	pending := filepath.Join(stage, ".metadata.pending")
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
