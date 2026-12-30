package server

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestDecodeJSONDocumentBytesFastAndWhitespacePaths(t *testing.T) {
	payload := []byte("%PDF-1.7\nhello talus offline manual")
	encoded := base64.StdEncoding.EncodeToString(payload)

	// Clean base64 fast path (zero whitespace, no data URI).
	got, err := decodeJSONDocumentBytes(encoded, "", "")
	if err != nil || !bytes.Equal(got, payload) {
		t.Fatalf("clean base64: got=%q err=%v", got, err)
	}

	// Mixed-case data URI prefix with embedded newlines/spaces.
	wrapped := "DATA:application/pdf;base64," + encoded[:8] + "\r\n  " + encoded[8:16] + "\t" + encoded[16:]
	got, err = decodeJSONDocumentBytes("", wrapped, "")
	if err != nil || !bytes.Equal(got, payload) {
		t.Fatalf("data URI with whitespace: got=%q err=%v", got, err)
	}

	// Unpadded raw base64 fallback.
	rawB64 := base64.RawStdEncoding.EncodeToString(payload)
	got, err = decodeJSONDocumentBytes(rawB64, "", "")
	if err != nil || !bytes.Equal(got, payload) {
		t.Fatalf("raw base64: got=%q err=%v", got, err)
	}

	// Oversized clean & whitespace-padded payloads both reject before full decode.
	oversized := strings.Repeat("A", ((maxDocumentBytes*4)/3)+64)
	if _, err := decodeJSONDocumentBytes(oversized, "", ""); err == nil {
		t.Fatal("expected oversized clean base64 to fail")
	}
	if _, err := decodeJSONDocumentBytes(" \n"+oversized, "", ""); err == nil {
		t.Fatal("expected oversized padded base64 to fail")
	}
}

func TestUpdateWaypointSingleReturningQueryAndStatsFastPath(t *testing.T) {
	ctx := context.Background()
	store := newUserStore(t.TempDir())
	defer store.Close()

	lat, lon := 39.25, -106.30
	created, err := store.createWaypoint(ctx, "Twin Lakes", &lat, &lon, "initial note", "camp")
	if err != nil {
		t.Fatalf("createWaypoint: %v", err)
	}

	newName := "Twin Lakes Overlook"
	newCat := "trailhead"
	updated, err := store.updateWaypoint(ctx, created.ID, &newName, nil, &newCat)
	if err != nil {
		t.Fatalf("updateWaypoint: %v", err)
	}
	if updated.Name != newName || updated.Notes != "initial note" || updated.Category != newCat || updated.Lat != lat || updated.Lon != lon {
		t.Fatalf("unexpected updated waypoint: %+v", updated)
	}

	if _, err := store.updateWaypoint(ctx, "wpt-missing", &newName, nil, nil); !errors.Is(err, errUserItemNotFound) {
		t.Fatalf("expected errUserItemNotFound, got %v", err)
	}

	doc, err := store.createDocument(ctx, "Field Guide", "guide.md", "text/markdown; charset=utf-8", []byte("# Guide\n"))
	if err != nil {
		t.Fatalf("createDocument: %v", err)
	}
	count, totalBytes := store.documentStorageStats(ctx)
	if count != 1 || totalBytes != doc.Bytes {
		t.Fatalf("documentStorageStats = (%d, %d), want (1, %d)", count, totalBytes, doc.Bytes)
	}
}

func TestBackupVerifySkipsWritingLedgerWhileValidatingHash(t *testing.T) {
	ctx := context.Background()
	stateDir := t.TempDir()
	store := newUserStore(stateDir)
	lat, lon := 38.57, -109.55
	if _, err := store.createWaypoint(ctx, "Moab Rim", &lat, &lon, "camp", "camp"); err != nil {
		t.Fatalf("createWaypoint: %v", err)
	}
	created, err := createRigBackup(ctx, store, stateDir, "job-test", time.Now().UTC())
	if err != nil {
		t.Fatalf("createRigBackup: %v", err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}

	archivePath := filepath.Join(stateDir, filepath.FromSlash(created.Path))
	work := t.TempDir()
	if _, err := extractRigBackupWithOptions(ctx, archivePath, work, backupExtractOptions{
		syncFiles:   false,
		writeLedger: false,
	}); err != nil {
		t.Fatalf("extractRigBackupWithOptions verify mode: %v", err)
	}
	if _, err := os.Stat(filepath.Join(work, userDBFilename)); err != nil {
		t.Fatalf("expected user.sqlite to be extracted for quick_check: %v", err)
	}
	if _, err := os.Stat(filepath.Join(work, backupLedgerName)); !os.IsNotExist(err) {
		t.Fatalf("expected jobs.json not to be written to disk in verify-only mode, stat err=%v", err)
	}
}
