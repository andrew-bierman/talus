package server

import (
	"archive/tar"
	"bufio"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/danielgtaylor/huma/v2"
)

const backupsSubdirName = "backups"

type backupInput struct {
	Authorization string `header:"Authorization" doc:"Bearer token matching TALUS_OPERATOR_TOKEN"`
	OperatorToken string `header:"X-Talus-Operator-Token" doc:"Optional fallback header matching TALUS_OPERATOR_TOKEN"`
}

type BackupResult struct {
	Path      string `json:"path" doc:"Backup archive path relative to the operator state directory"`
	SizeBytes int64  `json:"sizeBytes"`
	SHA256    string `json:"sha256" doc:"SHA-256 of the .tar.gz file"`
}

type backupResponse struct {
	CacheControl string `header:"Cache-Control"`
	Body         BackupResult
}

type backupManifestFile struct {
	Name   string `json:"name"`
	Bytes  int64  `json:"bytes"`
	SHA256 string `json:"sha256"`
}

type backupManifest struct {
	CreatedAt string               `json:"createdAt"`
	Files     []backupManifestFile `json:"files"`
}

// createRigBackup writes <state>/backups/talus-backup-<utc>.tar.gz holding a
// consistent VACUUM INTO snapshot of user.sqlite, the job ledger, and a
// manifest with per-file digests. The archive appears atomically under its
// final name and an existing backup is never overwritten.
func createRigBackup(ctx context.Context, store *userStore, stateDir, jobID string, now time.Time) (BackupResult, error) {
	var result BackupResult
	absState, err := filepath.Abs(stateDir)
	if err != nil {
		return result, err
	}
	backupsDir := filepath.Join(absState, backupsSubdirName)
	if err := os.MkdirAll(backupsDir, 0700); err != nil {
		return result, err
	}
	work, err := os.MkdirTemp(backupsDir, ".work-")
	if err != nil {
		return result, err
	}
	defer os.RemoveAll(work)

	snapshot := filepath.Join(work, userDBFilename)
	if err := store.snapshotUserDatabase(ctx, snapshot); err != nil {
		return result, fmt.Errorf("snapshot user.sqlite: %w", err)
	}
	ledger, err := os.ReadFile(filepath.Join(absState, "jobs.json"))
	if errors.Is(err, os.ErrNotExist) {
		ledger = []byte("[]\n")
	} else if err != nil {
		return result, fmt.Errorf("read job ledger: %w", err)
	}
	ledger = withoutJobRecord(ledger, jobID)

	userDBFile, err := describeBackupFile(snapshot, userDBFilename)
	if err != nil {
		return result, err
	}
	jobsSum := sha256.Sum256(ledger)
	manifest := backupManifest{
		CreatedAt: now.UTC().Format(time.RFC3339),
		Files: []backupManifestFile{
			userDBFile,
			{Name: "jobs.json", Bytes: int64(len(ledger)), SHA256: hex.EncodeToString(jobsSum[:])},
		},
	}
	manifestJSON, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return result, err
	}
	manifestBytes := append(manifestJSON, '\n')

	tmpArchive := filepath.Join(work, "backup.tar.gz")
	digest, size, err := writeBackupArchiveHashed(tmpArchive, now, []backupArchiveEntry{
		{name: "manifest.json", data: manifestBytes},
		{name: userDBFilename, path: snapshot},
		{name: "jobs.json", data: ledger},
	})
	if err != nil {
		return result, err
	}

	base := "talus-backup-" + now.UTC().Format("20060102T150405Z")
	for attempt := 0; attempt < 100; attempt++ {
		name := base + ".tar.gz"
		if attempt > 0 {
			name = fmt.Sprintf("%s-%d.tar.gz", base, attempt+1)
		}
		final := filepath.Join(backupsDir, name)
		// Link fails when the name exists, so earlier backups are never replaced.
		linkErr := os.Link(tmpArchive, final)
		if linkErr == nil {
			_ = syncDirectory(backupsDir)
			relPath := filepath.ToSlash(filepath.Join(backupsSubdirName, name))
			return BackupResult{Path: relPath, SizeBytes: size, SHA256: digest}, nil
		}
		if !errors.Is(linkErr, os.ErrExist) {
			return result, linkErr
		}
	}
	return result, errors.New("unable to choose a unique backup file name")
}

// withoutJobRecord drops the backup's own unfinished entry, which a restored rig
// would report as a failed job. A ledger it cannot parse is kept as it is.
func withoutJobRecord(ledger []byte, jobID string) []byte {
	var records []JobRecord
	if json.Unmarshal(ledger, &records) != nil {
		return ledger
	}
	records = slices.DeleteFunc(records, func(rec JobRecord) bool { return rec.ID == jobID })
	trimmed, err := json.MarshalIndent(records, "", "  ")
	if err != nil {
		return ledger
	}
	return append(trimmed, '\n')
}

func describeBackupFile(path, name string) (backupManifestFile, error) {
	digest, size, err := hashFile(path)
	if err != nil {
		return backupManifestFile{}, err
	}
	return backupManifestFile{Name: name, Bytes: size, SHA256: digest}, nil
}

var backupCopyBufPool = sync.Pool{
	New: func() any {
		buf := make([]byte, 256<<10)
		return &buf
	},
}

type backupArchiveEntry struct {
	name string
	path string
	data []byte
}

type backupCountingWriter struct {
	w io.Writer
	n int64
}

func (c *backupCountingWriter) Write(p []byte) (int, error) {
	n, err := c.w.Write(p)
	c.n += int64(n)
	return n, err
}

func hashFile(path string) (digest string, size int64, err error) {
	f, err := os.Open(path)
	if err != nil {
		return "", 0, err
	}
	defer f.Close()
	bufPtr := backupCopyBufPool.Get().(*[]byte)
	defer backupCopyBufPool.Put(bufPtr)
	h := sha256.New()
	size, err = io.CopyBuffer(h, f, *bufPtr)
	if err != nil {
		return "", 0, err
	}
	return hex.EncodeToString(h.Sum(nil)), size, nil
}

func writeBackupArchiveHashed(dest string, modTime time.Time, entries []backupArchiveEntry) (digest string, size int64, err error) {
	out, err := os.OpenFile(dest, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return "", 0, err
	}
	cw := &backupCountingWriter{w: out}
	h := sha256.New()
	bw := bufio.NewWriterSize(io.MultiWriter(cw, h), 64<<10)
	gz := gzip.NewWriter(bw)
	tw := tar.NewWriter(gz)
	for _, entry := range entries {
		if entry.path != "" {
			if err := addBackupEntry(tw, entry.path, entry.name, modTime); err != nil {
				out.Close()
				return "", 0, err
			}
		} else {
			if err := addBackupBytesEntry(tw, entry.name, entry.data, modTime); err != nil {
				out.Close()
				return "", 0, err
			}
		}
	}
	if err := tw.Close(); err != nil {
		out.Close()
		return "", 0, err
	}
	if err := gz.Close(); err != nil {
		out.Close()
		return "", 0, err
	}
	if err := bw.Flush(); err != nil {
		out.Close()
		return "", 0, err
	}
	if err := out.Sync(); err != nil {
		out.Close()
		return "", 0, err
	}
	if err := out.Close(); err != nil {
		return "", 0, err
	}
	return hex.EncodeToString(h.Sum(nil)), cw.n, nil
}

func addBackupBytesEntry(tw *tar.Writer, name string, data []byte, modTime time.Time) error {
	header := &tar.Header{Name: name, Mode: 0600, Size: int64(len(data)), ModTime: modTime.UTC(), Typeflag: tar.TypeReg}
	if err := tw.WriteHeader(header); err != nil {
		return err
	}
	_, err := tw.Write(data)
	return err
}

func addBackupEntry(tw *tar.Writer, path, name string, modTime time.Time) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return err
	}
	header := &tar.Header{Name: name, Mode: 0600, Size: info.Size(), ModTime: modTime.UTC(), Typeflag: tar.TypeReg}
	if err := tw.WriteHeader(header); err != nil {
		return err
	}
	bufPtr := backupCopyBufPool.Get().(*[]byte)
	defer backupCopyBufPool.Put(bufPtr)
	_, err = io.CopyBuffer(tw, f, *bufPtr)
	return err
}

func registerBackupRoutes(api huma.API, root string, opts serveOptions, store *userStore) {
	var backupMu sync.Mutex
	nowFn := opts.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	operatorSecurity := []map[string][]string{{"operatorBearer": {}}}

	huma.Post(api, "/api/operator/backup", func(ctx context.Context, input *backupInput) (*backupResponse, error) {
		if err := authorizeOperator(opts.OperatorToken, input.Authorization, input.OperatorToken); err != nil {
			return nil, err
		}
		stateDir := resolveStateDir(root, opts.StateDir)
		if strings.TrimSpace(stateDir) == "" {
			return nil, huma.Error503ServiceUnavailable("Operator state directory is not configured")
		}
		backupMu.Lock()
		defer backupMu.Unlock()

		var result BackupResult
		err := runRecordedJobWithID(stateDir, "backup", "user-state", "operator-api", func(jobID string) (int64, string, error) {
			created, err := createRigBackup(ctx, store, stateDir, jobID, nowFn())
			if err != nil {
				return 0, "", err
			}
			result = created
			return created.SizeBytes, fmt.Sprintf("wrote %s (sha256 %s)", filepath.Base(created.Path), created.SHA256), nil
		})
		if err != nil {
			return nil, huma.Error500InternalServerError("Backup failed; see /api/operator/jobs for details")
		}
		return &backupResponse{CacheControl: "no-store", Body: result}, nil
	}, func(op *huma.Operation) {
		op.OperationID = "createOperatorBackup"
		op.Summary = "Snapshot user.sqlite and the job ledger into a verified tar.gz under the state directory"
		op.Security = operatorSecurity
		op.Errors = []int{
			http.StatusUnauthorized,
			http.StatusForbidden,
			http.StatusInternalServerError,
			http.StatusServiceUnavailable,
		}
	})
}
