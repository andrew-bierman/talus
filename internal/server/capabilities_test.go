package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestInspectCapabilitiesMissingRootAndUnconfiguredServices(t *testing.T) {
	t.Parallel()

	missing := filepath.Join(t.TempDir(), "does-not-exist")
	body := inspectCapabilities(context.Background(), missing, nil, serverConfig{})

	if body.Basemap.State != "unavailable" || body.Terrain.State != "unavailable" || body.Imagery.State != "unavailable" {
		t.Fatalf("expected unavailable archive states for missing root, got basemap=%q terrain=%q imagery=%q",
			body.Basemap.State, body.Terrain.State, body.Imagery.State)
	}
	if body.Search.State != "unconfigured" || body.TripPack.State != "unconfigured" {
		t.Fatalf("expected unconfigured pack states, got search=%q tripPack=%q", body.Search.State, body.TripPack.State)
	}
	if body.Routing.State != "unconfigured" || body.Martin.State != "unconfigured" || body.Kiwix.State != "unconfigured" {
		t.Fatalf("expected unconfigured service states, got routing=%q martin=%q kiwix=%q",
			body.Routing.State, body.Martin.State, body.Kiwix.State)
	}
}

func TestProbeServiceAndRoutingCapabilities(t *testing.T) {
	t.Parallel()

	okServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer okServer.Close()

	failServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer failServer.Close()

	cfg := resolveServerConfig([]serverOption{
		withHTTPClient(okServer.Client()),
	})

	readyMartin := probeServiceCapability(context.Background(), "martin", "Martin tile server", okServer.URL, cfg.httpClient())
	if readyMartin.State != "ready" || !readyMartin.Configured || !readyMartin.Available {
		t.Fatalf("expected ready Martin capability, got %+v", readyMartin)
	}

	failKiwix := probeServiceCapability(context.Background(), "kiwix", "Kiwix offline reader", failServer.URL, cfg.httpClient())
	if failKiwix.State != "unavailable" || !failKiwix.Configured || failKiwix.Available || !strings.Contains(failKiwix.Detail, "HTTP 503") {
		t.Fatalf("expected unavailable Kiwix capability with HTTP 503, got %+v", failKiwix)
	}

	readyRouting := probeRoutingCapability(context.Background(), okServer.URL, cfg.httpClient())
	if readyRouting.State != "ready" || !readyRouting.Available || len(readyRouting.Profiles) == 0 {
		t.Fatalf("expected ready routing capability with profiles, got %+v", readyRouting)
	}

	badRouting := probeRoutingCapability(context.Background(), "://invalid-url", cfg.httpClient())
	if badRouting.State != "unavailable" || !badRouting.Configured || badRouting.Available {
		t.Fatalf("expected unavailable routing capability for invalid URL, got %+v", badRouting)
	}
}

func TestArchiveAndOverlayGroupStatusAndBounds(t *testing.T) {
	t.Parallel()

	emptyArchive := archiveGroupStatus(nil, "basemap")
	if emptyArchive.State != "unconfigured" || emptyArchive.Configured {
		t.Fatalf("expected unconfigured empty archive status, got %+v", emptyArchive)
	}

	emptyOverlay := overlayGroupStatus(nil)
	if emptyOverlay.State != "unconfigured" || emptyOverlay.Configured {
		t.Fatalf("expected unconfigured empty overlay status, got %+v", emptyOverlay)
	}

	archives := []entry{
		{ID: "a", Role: "terrain", Vintage: "2025", Bounds: [4]float64{-107, 38, -106, 39}},
		{ID: "b", Role: "terrain", Vintage: "2025", Bounds: [4]float64{-106.5, 38.5, -105.5, 39.5}},
		{ID: "c", Role: "elevation-dem", Vintage: "2025", Bounds: [4]float64{-107.2, 38.2, -106.2, 39.2}},
	}
	gotArchive := archiveGroupStatus(archives, "terrain / hillshade")
	if gotArchive.State != "ready" || gotArchive.Count != 3 || len(gotArchive.Roles) != 2 {
		t.Fatalf("unexpected archiveGroupStatus: %+v", gotArchive)
	}
	if gotArchive.Bounds == nil || *gotArchive.Bounds != [4]float64{-107.2, 38, -105.5, 39.5} {
		t.Fatalf("unexpected union bounds: %v", gotArchive.Bounds)
	}

	overlays := []entry{
		{ID: "o1", Format: "geojson", Role: "", Bounds: [4]float64{-106.4, 39.1, -106.2, 39.3}},
		{ID: "o2", Format: "geojson", Role: "mvum", Bounds: [4]float64{-106.5, 39.0, -106.1, 39.4}},
	}
	gotOverlay := overlayGroupStatus(overlays)
	if gotOverlay.State != "ready" || len(gotOverlay.Roles) != 2 || gotOverlay.Roles[0] != "overlay" || gotOverlay.Roles[1] != "mvum" {
		t.Fatalf("unexpected overlayGroupStatus: %+v", gotOverlay)
	}
}

func TestUnionEntryBoundsAndStatRegularFile(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	filePath := filepath.Join(dir, "sample.txt")
	if err := os.WriteFile(filePath, []byte("hello"), 0600); err != nil {
		t.Fatalf("write file: %v", err)
	}

	size, err := statRegularFile(dir, "sample.txt")
	if err != nil || size != 5 {
		t.Fatalf("statRegularFile = (%d, %v), want (5, nil)", size, err)
	}
	if _, err := statRegularFile(dir, "missing.txt"); err == nil {
		t.Fatalf("expected error for missing file")
	}

	sub := filepath.Join(dir, "subdir")
	if err := os.Mkdir(sub, 0700); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if _, err := statRegularFile(dir, "subdir"); err == nil {
		t.Fatalf("expected error for directory")
	}

	got := unionEntryBounds([]entry{
		{Bounds: [4]float64{-106.5, 39.1, -106.1, 39.4}},
		{Bounds: [4]float64{-107.0, 39.0, -106.2, 39.5}},
	})
	if got != [4]float64{-107.0, 39.0, -106.1, 39.5} {
		t.Fatalf("unionEntryBounds = %v", got)
	}
}
