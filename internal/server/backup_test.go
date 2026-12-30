package server

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestWithoutJobRecord(t *testing.T) {
	raw := []byte(`[
  {"id": "job-1", "kind": "activate"},
  {"id": "job-backup", "kind": "backup"},
  {"id": "job-2", "kind": "rollback"}
]
`)
	filtered := withoutJobRecord(raw, "job-backup")
	var records []JobRecord
	if err := json.Unmarshal(filtered, &records); err != nil {
		t.Fatalf("unmarshal filtered ledger: %v", err)
	}
	if len(records) != 2 || records[0].ID != "job-1" || records[1].ID != "job-2" {
		t.Fatalf("unexpected records after filtering: %+v", records)
	}

	malformed := []byte("{not-json")
	if got := withoutJobRecord(malformed, "job-backup"); string(got) != string(malformed) {
		t.Fatalf("expected malformed ledger to be preserved verbatim, got %q", got)
	}
}

func TestCreateRigBackupManifestAndCollisionSuffix(t *testing.T) {
	stateDir := filepath.Join(t.TempDir(), "state")
	if err := os.MkdirAll(stateDir, 0700); err != nil {
		t.Fatal(err)
	}
	store := newUserStore(stateDir)
	defer store.Close()

	// Seed jobs ledger with an earlier completed job and the in-flight backup job.
	seedLedger := []byte(`[
  {"id": "job-prev", "kind": "activate", "status": "succeeded"},
  {"id": "job-current", "kind": "backup", "status": "running"}
]
`)
	if err := os.WriteFile(filepath.Join(stateDir, "jobs.json"), seedLedger, 0600); err != nil {
		t.Fatal(err)
	}

	fixedNow := time.Date(2026, 12, 29, 4, 5, 6, 0, time.UTC)
	res1, err := createRigBackup(context.Background(), store, stateDir, "job-current", fixedNow)
	if err != nil {
		t.Fatalf("createRigBackup #1: %v", err)
	}
	if res1.Path != "backups/talus-backup-20261229T040506Z.tar.gz" {
		t.Fatalf("unexpected backup path: %s", res1.Path)
	}

	archivePath := filepath.Join(stateDir, filepath.FromSlash(res1.Path))
	gotDigest, gotSize, err := hashFile(archivePath)
	if err != nil {
		t.Fatal(err)
	}
	if gotDigest != res1.SHA256 || gotSize != res1.SizeBytes {
		t.Fatalf("archive hash/size mismatch: got (%s, %d), want (%s, %d)", gotDigest, gotSize, res1.SHA256, res1.SizeBytes)
	}

	// Inspect tar.gz entries and verify manifest digests + filtered jobs.json.
	entries := readTarGzEntries(t, archivePath)
	for _, required := range []string{"manifest.json", userDBFilename, "jobs.json"} {
		if _, ok := entries[required]; !ok {
			t.Fatalf("missing %s in backup archive", required)
		}
	}

	var manifest backupManifest
	if err := json.Unmarshal(entries["manifest.json"], &manifest); err != nil {
		t.Fatalf("unmarshal manifest: %v", err)
	}
	if manifest.CreatedAt != "2026-12-29T04:05:06Z" {
		t.Fatalf("unexpected manifest createdAt: %s", manifest.CreatedAt)
	}
	if len(manifest.Files) != 2 {
		t.Fatalf("expected 2 manifest files, got %d", len(manifest.Files))
	}
	for _, mf := range manifest.Files {
		data, ok := entries[mf.Name]
		if !ok {
			t.Fatalf("manifest references missing entry %s", mf.Name)
		}
		sum := sha256.Sum256(data)
		if hex.EncodeToString(sum[:]) != mf.SHA256 || int64(len(data)) != mf.Bytes {
			t.Fatalf("manifest digest/size mismatch for %s", mf.Name)
		}
	}

	var archivedJobs []JobRecord
	if err := json.Unmarshal(entries["jobs.json"], &archivedJobs); err != nil {
		t.Fatalf("unmarshal archived jobs.json: %v", err)
	}
	if len(archivedJobs) != 1 || archivedJobs[0].ID != "job-prev" {
		t.Fatalf("expected only job-prev in archived jobs.json, got %+v", archivedJobs)
	}

	// Second backup at the identical timestamp must not overwrite the first.
	res2, err := createRigBackup(context.Background(), store, stateDir, "job-current-2", fixedNow)
	if err != nil {
		t.Fatalf("createRigBackup #2: %v", err)
	}
	if res2.Path != "backups/talus-backup-20261229T040506Z-2.tar.gz" {
		t.Fatalf("expected -2 suffix on timestamp collision, got %s", res2.Path)
	}
}

func TestOperatorBackupEndpointAuthAndSuccess(t *testing.T) {
	fieldRoot := t.TempDir()
	stateDir := filepath.Join(t.TempDir(), "state")
	fixedNow := time.Date(2026, 12, 29, 5, 0, 0, 0, time.UTC)

	srv := handlerWithOptions(fieldRoot, "", nil, serveOptions{
		ListenAddr:    "127.0.0.1:8090",
		StateDir:      stateDir,
		OperatorToken: "secret-op-token",
		Now:           func() time.Time { return fixedNow },
	})

	// Missing auth -> 401
	unauthReq := httptest.NewRequest(http.MethodPost, "/api/operator/backup", nil)
	unauthRec := httptest.NewRecorder()
	srv.ServeHTTP(unauthRec, unauthReq)
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated backup request, got %d", unauthRec.Code)
	}

	// Wrong auth -> 403
	badReq := httptest.NewRequest(http.MethodPost, "/api/operator/backup", nil)
	badReq.Header.Set("Authorization", "Bearer wrong-token")
	badRec := httptest.NewRecorder()
	srv.ServeHTTP(badRec, badReq)
	if badRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for wrong token, got %d", badRec.Code)
	}

	// Valid auth -> 200 with Cache-Control: no-store and valid archive
	okReq := httptest.NewRequest(http.MethodPost, "/api/operator/backup", nil)
	okReq.Header.Set("Authorization", "Bearer secret-op-token")
	okRec := httptest.NewRecorder()
	srv.ServeHTTP(okRec, okReq)
	if okRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for authorized backup request, got %d: %s", okRec.Code, okRec.Body.String())
	}
	if cc := okRec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("expected Cache-Control: no-store, got %q", cc)
	}

	var result BackupResult
	if err := json.Unmarshal(okRec.Body.Bytes(), &result); err != nil {
		t.Fatalf("decode backup response: %v", err)
	}
	if !strings.HasPrefix(result.Path, "backups/talus-backup-20261229T050000Z") || result.SizeBytes <= 0 || len(result.SHA256) != 64 {
		t.Fatalf("unexpected backup result: %+v", result)
	}
	if _, err := os.Stat(filepath.Join(stateDir, filepath.FromSlash(result.Path))); err != nil {
		t.Fatalf("expected backup archive on disk: %v", err)
	}
}

func TestWriteBackupArchiveHashedSinglePassParity(t *testing.T) {
	dir := t.TempDir()
	largePayload := make([]byte, 300<<10)
	for i := range largePayload {
		largePayload[i] = byte((i * 31) % 251)
	}
	filePath := filepath.Join(dir, "large.bin")
	if err := os.WriteFile(filePath, largePayload, 0600); err != nil {
		t.Fatal(err)
	}
	inlinePayload := []byte("{\"ok\":true}\n")
	archivePath := filepath.Join(dir, "singlepass.tar.gz")
	now := time.Date(2026, 12, 29, 6, 0, 0, 0, time.UTC)

	digest, size, err := writeBackupArchiveHashed(archivePath, now, []backupArchiveEntry{
		{name: "manifest.json", data: inlinePayload},
		{name: "large.bin", path: filePath},
	})
	if err != nil {
		t.Fatalf("writeBackupArchiveHashed: %v", err)
	}
	wantDigest, wantSize, err := hashFile(archivePath)
	if err != nil {
		t.Fatalf("hashFile: %v", err)
	}
	if digest != wantDigest || size != wantSize {
		t.Fatalf("single-pass (digest=%s, size=%d) != disk (digest=%s, size=%d)", digest, size, wantDigest, wantSize)
	}
	entries := readTarGzEntries(t, archivePath)
	if string(entries["manifest.json"]) != string(inlinePayload) {
		t.Fatalf("manifest.json mismatch: %q", string(entries["manifest.json"]))
	}
	if len(entries["large.bin"]) != len(largePayload) || entries["large.bin"][0] != largePayload[0] || entries["large.bin"][len(largePayload)-1] != largePayload[len(largePayload)-1] {
		t.Fatalf("large.bin content mismatch (len=%d want=%d)", len(entries["large.bin"]), len(largePayload))
	}
}

func readTarGzEntries(t *testing.T, path string) map[string][]byte {
	t.Helper()
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()

	gz, err := gzip.NewReader(f)
	if err != nil {
		t.Fatal(err)
	}
	defer gz.Close()

	tr := tar.NewReader(gz)
	entries := make(map[string][]byte)
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(tr)
		if err != nil {
			t.Fatal(err)
		}
		entries[hdr.Name] = data
	}
	return entries
}
