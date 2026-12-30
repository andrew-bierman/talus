package server

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func makeUniquePMTilesFixture(t *testing.T, seed int) (string, entry) {
	t.Helper()
	header := make([]byte, 127+64)
	copy(header, "PMTiles\x03")
	// Distinct coverage bounds and trailing payload bytes so each fixture has a unique SHA-256 ID.
	west := int32(-110_000_000 + seed*1_000_000)
	south := int32(35_000_000)
	east := west + 500_000
	north := int32(36_000_000)
	binary.LittleEndian.PutUint32(header[102:], uint32(west))
	binary.LittleEndian.PutUint32(header[106:], uint32(south))
	binary.LittleEndian.PutUint32(header[110:], uint32(east))
	binary.LittleEndian.PutUint32(header[114:], uint32(north))
	binary.LittleEndian.PutUint64(header[127:], uint64(seed+1))
	source := filepath.Join(t.TempDir(), fmt.Sprintf("fixture-%d.pmtiles", seed))
	if err := os.WriteFile(source, header, 0644); err != nil {
		t.Fatal(err)
	}
	return source, entry{
		Title:       fmt.Sprintf("Fixture %d", seed),
		Source:      "https://example.org/data",
		Attribution: "Example",
		License:     "CC0",
	}
}

func TestReadEntryManifestCacheInvalidationAndNotExist(t *testing.T) {
	root := t.TempDir()

	// Missing manifest must still report fs.ErrNotExist so GET /archives/{id} answers 404.
	_, err := readEntry(root, strings.Repeat("a", 64))
	if !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("missing manifest error = %v, want fs.ErrNotExist", err)
	}

	source, info := makeUniquePMTilesFixture(t, 1)
	item, err := importArchive(root, source, info, "")
	if err != nil {
		t.Fatal(err)
	}

	first, err := readEntry(root, item.ID)
	if err != nil || first.Title != "Fixture 1" {
		t.Fatalf("first readEntry = %+v, %v", first, err)
	}
	second, err := readEntry(root, item.ID)
	if err != nil || second != first {
		t.Fatalf("cached readEntry = %+v, %v; want %+v", second, err, first)
	}

	// Updating manifest.json on disk must invalidate the cached entry immediately.
	updated := first
	updated.Title = "Updated Fixture Title"
	raw, err := json.MarshalIndent(updated, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	manifestPath := filepath.Join(root, item.ID, "manifest.json")
	if err := os.WriteFile(manifestPath, raw, 0644); err != nil {
		t.Fatal(err)
	}
	reloaded, err := readEntry(root, item.ID)
	if err != nil || reloaded.Title != "Updated Fixture Title" {
		t.Fatalf("reloaded readEntry = %+v, %v", reloaded, err)
	}

	// Corrupting manifest.json must not serve a stale cached entry.
	if err := os.WriteFile(manifestPath, []byte("{broken"), 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := readEntry(root, item.ID); err == nil {
		t.Fatal("expected error reading corrupted manifest after cache hit")
	}
}

func TestVerifyParallelValidAndCorruptArchives(t *testing.T) {
	root := t.TempDir()
	items := make([]entry, 0, 6)
	for i := range 6 {
		source, info := makeUniquePMTilesFixture(t, i+10)
		item, err := importArchive(root, source, info, "")
		if err != nil {
			t.Fatal(err)
		}
		items = append(items, item)
	}
	if err := verify(root); err != nil {
		t.Fatalf("verify valid library failed: %v", err)
	}

	// Corrupt two archives in place without changing file size so scan keeps them
	// in Entries and parallel verify must report both IDs.
	corrupted := []entry{items[1], items[4]}
	for _, target := range corrupted {
		archivePath := filepath.Join(root, target.ID, target.filename())
		data, err := os.ReadFile(archivePath)
		if err != nil {
			t.Fatal(err)
		}
		data[len(data)-1] ^= 0xff
		if err := os.WriteFile(archivePath, data, 0644); err != nil {
			t.Fatal(err)
		}
	}

	err := verify(root)
	if err == nil {
		t.Fatal("expected verify to fail on corrupted archives")
	}
	msg := err.Error()
	for _, target := range corrupted {
		if !strings.Contains(msg, target.ID) {
			t.Fatalf("verify error %q missing corrupted archive ID %s", msg, target.ID)
		}
	}
	if strings.Contains(msg, items[0].ID) {
		t.Fatalf("verify error %q unexpectedly flagged healthy archive %s", msg, items[0].ID)
	}
}

func TestInspectCapabilitiesRunsProbesConcurrently(t *testing.T) {
	root := t.TempDir()
	source, info := makeUniquePMTilesFixture(t, 20)
	if _, err := importArchive(root, source, info, ""); err != nil {
		t.Fatal(err)
	}

	var inFlight atomic.Int32
	var maxInFlight atomic.Int32
	probeHandler := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		cur := inFlight.Add(1)
		for {
			prev := maxInFlight.Load()
			if cur <= prev || maxInFlight.CompareAndSwap(prev, cur) {
				break
			}
		}
		time.Sleep(40 * time.Millisecond)
		inFlight.Add(-1)
		w.WriteHeader(http.StatusOK)
	})

	routingSrv := httptest.NewServer(probeHandler)
	defer routingSrv.Close()
	martinSrv := httptest.NewServer(probeHandler)
	defer martinSrv.Close()
	kiwixSrv := httptest.NewServer(probeHandler)
	defer kiwixSrv.Close()

	services := map[string]string{
		"ROUTING": routingSrv.URL,
		"MARTIN":  martinSrv.URL,
		"KIWIX":   kiwixSrv.URL,
	}
	body := inspectCapabilities(context.Background(), root, services, serverConfig{})
	if !body.Basemap.Available || !body.Routing.Available || !body.Martin.Available || !body.Kiwix.Available {
		t.Fatalf("expected all capabilities ready, got %+v", body)
	}
	if maxInFlight.Load() < 2 {
		t.Fatalf("expected external capability probes to overlap concurrently, maxInFlight=%d", maxInFlight.Load())
	}
}

func TestRouteCoveredWithBoundsAndSinglePassBounds(t *testing.T) {
	singleBox := [][4]float64{{-107, 38, -105, 40}}
	inside := [][2]float64{{-106.5, 38.5}, {-106.0, 39.2}, {-105.5, 39.8}}
	insideBounds := coordinatesBounds(inside)
	if !routeCoveredWithBounds(inside, insideBounds, singleBox) {
		t.Fatal("expected single-box fast path to accept covered route")
	}

	outside := [][2]float64{{-106.5, 38.5}, {-104.9, 39.2}}
	outsideBounds := coordinatesBounds(outside)
	if routeCoveredWithBounds(outside, outsideBounds, singleBox) {
		t.Fatal("expected single-box fast path to reject uncovered route")
	}

	// Adjacent stitched regions: route spans both boxes with no gap.
	stitched := [][4]float64{
		{-107, 38, -106, 40},
		{-106, 38, -105, 40},
	}
	if !routeCoveredWithBounds(inside, insideBounds, stitched) {
		t.Fatal("expected stitched boxes to cover route spanning both")
	}
	gapped := [][4]float64{
		{-107, 38, -106.2, 40},
		{-105.8, 38, -105, 40},
	}
	if routeCoveredWithBounds(inside, insideBounds, gapped) {
		t.Fatal("expected gapped boxes to reject route crossing the gap")
	}

	// Antimeridian crossing: continuous bounds extend beyond 180 so single-box
	// fast path is skipped and point-wise check evaluates raw WGS84 coordinates.
	antimeridian := [][2]float64{{179.5, 10}, {-179.5, 10.5}}
	antiBounds := coordinatesBounds(antimeridian)
	if antiBounds[0] != 179.5 || antiBounds[2] != 180.5 {
		t.Fatalf("unexpected antimeridian bounds = %v", antiBounds)
	}
	antiBoxes := [][4]float64{
		{170, 0, 180, 20},
		{-180, 0, -170, 20},
	}
	if !routeCoveredWithBounds(antimeridian, antiBounds, antiBoxes) {
		t.Fatal("expected antimeridian boxes to cover crossing route")
	}
	if routeCoveredWithBounds(antimeridian, antiBounds, antiBoxes[:1]) {
		t.Fatal("expected single hemisphere box to reject antimeridian crossing route")
	}
}
