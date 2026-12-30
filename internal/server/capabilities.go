package server

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/danielgtaylor/huma/v2"
)

type serverConfig struct {
	pack      *packShare
	client    *http.Client
	engines   *engineStore
	assistant *assistant
}

func (cfg serverConfig) resolveServices(fallback map[string]string) map[string]string {
	if cfg.engines != nil {
		return cfg.engines.effectiveServices()
	}
	return fallback
}

type serverOption func(*serverConfig)

func withPackShare(share *packShare) serverOption {
	return func(cfg *serverConfig) {
		cfg.pack = share
	}
}

func withHTTPClient(client *http.Client) serverOption {
	return func(cfg *serverConfig) {
		if client != nil {
			cfg.client = client
		}
	}
}

func resolveServerConfig(opts []serverOption) serverConfig {
	var cfg serverConfig
	for _, opt := range opts {
		if opt != nil {
			opt(&cfg)
		}
	}
	return cfg
}

var defaultProbeClient = &http.Client{
	CheckRedirect: sameHostProbeRedirect,
}

func (cfg serverConfig) httpClient() *http.Client {
	if cfg.client != nil {
		return cfg.client
	}
	return defaultProbeClient
}

type capabilityStatus struct {
	State       string      `json:"state" enum:"ready,degraded,unavailable,unconfigured"`
	Configured  bool        `json:"configured"`
	Available   bool        `json:"available"`
	Count       int         `json:"count,omitempty"`
	Bounds      *[4]float64 `json:"bounds,omitempty"`
	Vintage     string      `json:"vintage,omitempty"`
	URL         string      `json:"url,omitempty"`
	Profiles    []string    `json:"profiles,omitempty"`
	Roles       []string    `json:"roles,omitempty"`
	Attribution string      `json:"attribution,omitempty"`
	License     string      `json:"license,omitempty"`
	Detail      string      `json:"detail,omitempty"`
	Disclaimer  string      `json:"disclaimer,omitempty"`
}

type capabilitiesBody struct {
	CoverageBounds      *[4]float64      `json:"coverageBounds,omitempty"`
	UnavailableArchives int              `json:"unavailableArchives"`
	Basemap             capabilityStatus `json:"basemap"`
	Terrain             capabilityStatus `json:"terrain"`
	Imagery             capabilityStatus `json:"imagery"`
	Overlays            capabilityStatus `json:"overlays"`
	Search              capabilityStatus `json:"search"`
	Routing             capabilityStatus `json:"routing"`
	Martin              capabilityStatus `json:"martin"`
	Kiwix               capabilityStatus `json:"kiwix"`
	TripPack            capabilityStatus `json:"tripPack"`
	Assistant           capabilityStatus `json:"assistant"`
}

type capabilitiesResponse struct {
	CacheControl string `header:"Cache-Control"`
	Body         capabilitiesBody
}

func registerCapabilitiesAPI(api huma.API, root string, services map[string]string, cfg serverConfig) {
	huma.Get(api, "/api/capabilities", func(ctx context.Context, _ *struct{}) (*capabilitiesResponse, error) {
		body := inspectCapabilities(ctx, root, cfg.resolveServices(services), cfg)
		return &capabilitiesResponse{CacheControl: "no-store", Body: body}, nil
	}, func(operation *huma.Operation) {
		operation.OperationID = "getCapabilities"
		operation.Summary = "Report independent availability of installed layers, local search, trip pack, and external services"
	})
}

func inspectCapabilities(ctx context.Context, root string, services map[string]string, cfg serverConfig) capabilitiesBody {
	var body capabilitiesBody

	// Overlap external service HTTP probes with local library scanning and pack
	// checks; each goroutine writes to a disjoint field of body.
	client := cfg.httpClient()
	var wg sync.WaitGroup
	wg.Add(4)
	go func() {
		defer wg.Done()
		body.Routing = probeRoutingCapability(ctx, services["ROUTING"], client)
	}()
	go func() {
		defer wg.Done()
		body.Martin = probeServiceCapability(ctx, "MARTIN", "Martin tile server", services["MARTIN"], client)
	}()
	go func() {
		defer wg.Done()
		body.Kiwix = probeServiceCapability(ctx, "KIWIX", "Kiwix offline reader", services["KIWIX"], client)
	}()
	go func() {
		defer wg.Done()
		body.Assistant = probeAssistantCapability(ctx, cfg.assistant)
	}()

	inv, scanErr := scan(root)
	if scanErr != nil {
		detail := "Library directory is unreadable or missing"
		body.Basemap = capabilityStatus{State: "unavailable", Configured: true, Available: false, Detail: detail}
		body.Terrain = capabilityStatus{State: "unavailable", Configured: false, Available: false, Detail: detail}
		body.Imagery = capabilityStatus{State: "unavailable", Configured: false, Available: false, Detail: detail}
		body.Overlays = capabilityStatus{State: "unavailable", Configured: false, Available: false, Detail: detail}
	} else {
		body.UnavailableArchives = len(inv.Unavailable)
		var basemaps, terrains, imageries, overlays []entry
		for _, item := range inv.Entries {
			switch {
			case item.Format == "geojson" || item.Role == "land-management" || item.Role == "mvum" || item.Role == "overlay":
				overlays = append(overlays, item)
			case item.Role == "terrain" || item.Role == "contours" || item.Role == "elevation-dem":
				terrains = append(terrains, item)
			case item.Role == "imagery":
				imageries = append(imageries, item)
			default:
				basemaps = append(basemaps, item)
			}
		}
		body.Basemap = archiveGroupStatus(basemaps, "basemap")
		body.Terrain = archiveGroupStatus(terrains, "terrain / hillshade")
		body.Imagery = archiveGroupStatus(imageries, "aerial imagery")
		body.Overlays = overlayGroupStatus(overlays)
		if body.Basemap.Bounds != nil {
			bounds := *body.Basemap.Bounds
			body.CoverageBounds = &bounds
		} else if len(inv.Entries) > 0 {
			union := unionEntryBounds(inv.Entries)
			body.CoverageBounds = &union
		}
	}

	if cfg.pack == nil {
		body.Search = capabilityStatus{
			State:      "unconfigured",
			Configured: false,
			Available:  false,
			Detail:     "No verified trip pack configured (-pack / TALUS_PACK)",
		}
		body.TripPack = capabilityStatus{
			State:      "unconfigured",
			Configured: false,
			Available:  false,
			Detail:     "Trip pack sharing is not enabled",
		}
	} else {
		packBounds := cfg.pack.manifest.Map.Bounds
		if body.CoverageBounds == nil {
			bounds := packBounds
			body.CoverageBounds = &bounds
		}
		_, searchOK := packSearchFile(cfg.pack)
		if searchOK {
			body.Search = capabilityStatus{
				State:       "ready",
				Configured:  true,
				Available:   true,
				Count:       cfg.pack.manifest.Places.Count,
				Bounds:      &packBounds,
				URL:         "/api/search",
				Attribution: cfg.pack.manifest.Places.Attribution,
				License:     cfg.pack.manifest.Places.License,
				Detail:      fmt.Sprintf("%d indexed places ready offline", cfg.pack.manifest.Places.Count),
			}
		} else {
			body.Search = capabilityStatus{
				State:      "unavailable",
				Configured: true,
				Available:  false,
				Bounds:     &packBounds,
				Detail:     "Trip pack search.sqlite is missing or failed size check",
			}
		}
		if err := verifyPackFilesExistWithSearch(cfg.pack, searchOK); err == nil {
			body.TripPack = capabilityStatus{
				State:      "ready",
				Configured: true,
				Available:  true,
				Count:      len(cfg.pack.manifest.Files),
				Bounds:     &packBounds,
				URL:        "/trip-pack/manifest.json",
				Detail:     "Verified trip pack available for resumable download",
			}
		} else {
			body.TripPack = capabilityStatus{
				State:      "unavailable",
				Configured: true,
				Available:  false,
				URL:        "/trip-pack/manifest.json",
				Detail:     "Trip pack files are unavailable on disk",
			}
		}
	}

	wg.Wait()

	return body
}

func archiveGroupStatus(items []entry, label string) capabilityStatus {
	if len(items) == 0 {
		return capabilityStatus{
			State:      "unconfigured",
			Configured: false,
			Available:  false,
			Detail:     fmt.Sprintf("No %s archive installed", label),
		}
	}
	bounds := unionEntryBounds(items)
	seen := map[string]bool{}
	var roles []string
	for _, item := range items {
		if item.Role != "" && !seen[item.Role] {
			seen[item.Role] = true
			roles = append(roles, item.Role)
		}
	}
	return capabilityStatus{
		State:      "ready",
		Configured: true,
		Available:  true,
		Count:      len(items),
		Bounds:     &bounds,
		Vintage:    items[0].Vintage,
		Roles:      roles,
		Detail:     fmt.Sprintf("%d %s archive(s) ready", len(items), label),
	}
}

func overlayGroupStatus(items []entry) capabilityStatus {
	if len(items) == 0 {
		return capabilityStatus{
			State:      "unconfigured",
			Configured: false,
			Available:  false,
			Detail:     "No GeoJSON overlays installed",
		}
	}
	bounds := unionEntryBounds(items)
	seen := map[string]bool{}
	roles := make([]string, 0, len(items))
	for _, item := range items {
		role := item.Role
		if role == "" {
			role = "overlay"
		}
		if !seen[role] {
			seen[role] = true
			roles = append(roles, role)
		}
	}
	return capabilityStatus{
		State:      "ready",
		Configured: true,
		Available:  true,
		Count:      len(items),
		Bounds:     &bounds,
		Roles:      roles,
		Detail:     fmt.Sprintf("%d GeoJSON overlay(s) ready", len(items)),
	}
}

func verifyPackFilesExist(share *packShare) error {
	for _, expected := range share.manifest.Files {
		if _, ok := packAssetStat(share.dir, expected); !ok {
			return fmt.Errorf("%s unavailable", expected.Name)
		}
	}
	return nil
}

func verifyPackFilesExistWithSearch(share *packShare, searchAlreadyVerified bool) error {
	for _, expected := range share.manifest.Files {
		if expected.Name == packSearch {
			if !searchAlreadyVerified {
				return fmt.Errorf("%s unavailable", expected.Name)
			}
			continue
		}
		if _, ok := packAssetStat(share.dir, expected); !ok {
			return fmt.Errorf("%s unavailable", expected.Name)
		}
	}
	return nil
}

func statRegularFile(dir, name string) (int64, error) {
	info, err := os.Stat(filepath.Join(dir, name))
	if err != nil {
		return 0, err
	}
	if !info.Mode().IsRegular() {
		return 0, fmt.Errorf("%s is not a regular file", name)
	}
	return info.Size(), nil
}

func packAssetStat(dir string, expected packFile) (int64, bool) {
	size, err := statRegularFile(dir, expected.Name)
	if err != nil || size != expected.Bytes {
		return 0, false
	}
	return size, true
}

func probeRoutingCapability(ctx context.Context, rawURL string, client *http.Client) capabilityStatus {
	if rawURL == "" {
		return capabilityStatus{
			State:      "unconfigured",
			Configured: false,
			Available:  false,
			Detail:     "Valhalla routing is not configured (TALUS_ROUTING_URL unset)",
			Disclaimer: routingMVUMDisclaimer,
		}
	}
	statusURL, _, err := valhallaEndpoints(rawURL)
	if err != nil {
		return capabilityStatus{
			State:      "unavailable",
			Configured: true,
			Available:  false,
			URL:        rawURL,
			Detail:     "Invalid Valhalla URL configuration",
			Disclaimer: routingMVUMDisclaimer,
		}
	}
	if err := probeHTTP2xx(ctx, statusURL, client); err != nil {
		return capabilityStatus{
			State:      "unavailable",
			Configured: true,
			Available:  false,
			URL:        rawURL,
			Detail:     "Valhalla engine unreachable: " + err.Error(),
			Disclaimer: routingMVUMDisclaimer,
		}
	}
	return capabilityStatus{
		State:      "ready",
		Configured: true,
		Available:  true,
		URL:        rawURL,
		Profiles:   []string{"auto", "overland_4x4", "truck", "bicycle", "pedestrian"},
		Detail:     "Local Valhalla routing ready",
		Disclaimer: routingMVUMDisclaimer,
	}
}

func probeServiceCapability(ctx context.Context, serviceKey, label, rawURL string, client *http.Client) capabilityStatus {
	if rawURL == "" {
		return capabilityStatus{
			State:      "unconfigured",
			Configured: false,
			Available:  false,
			Detail:     label + " is not configured",
		}
	}
	probeCtx, cancel := context.WithTimeout(ctx, 1200*time.Millisecond)
	defer cancel()
	probe := probeSingleHTTPService(probeCtx, client, serviceKey, rawURL)
	if probe.Status != "healthy" {
		reason := probe.Error
		if reason == "" {
			reason = "connection failed"
		}
		return capabilityStatus{
			State:      "unavailable",
			Configured: true,
			Available:  false,
			URL:        rawURL,
			Detail:     label + " unreachable: " + reason,
		}
	}
	return capabilityStatus{
		State:      "ready",
		Configured: true,
		Available:  true,
		URL:        rawURL,
		Detail:     label + " reachable",
	}
}

func probeHTTP2xx(ctx context.Context, target string, client *http.Client) error {
	probeCtx, cancel := context.WithTimeout(ctx, 1200*time.Millisecond)
	defer cancel()
	req, err := http.NewRequestWithContext(probeCtx, http.MethodGet, target, nil)
	if err != nil {
		return fmt.Errorf("invalid URL")
	}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("connection failed")
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return nil
}

func unionEntryBounds(items []entry) [4]float64 {
	bounds := [4]float64{180, 90, -180, -90}
	for _, item := range items {
		bounds[0] = min(bounds[0], item.Bounds[0])
		bounds[1] = min(bounds[1], item.Bounds[1])
		bounds[2] = max(bounds[2], item.Bounds[2])
		bounds[3] = max(bounds[3], item.Bounds[3])
	}
	return bounds
}

// installedCoverage lists the box of every installed basemap. Boxes stay
// separate because their union also spans the unmapped land between regions.
func installedCoverage(root string, share *packShare) [][4]float64 {
	if inv, err := scan(root); err == nil {
		var basemaps, archives [][4]float64
		for _, item := range inv.Entries {
			if item.Format == "geojson" {
				continue
			}
			archives = append(archives, item.Bounds)
			if item.Role == "basemap" || item.Role == "" {
				basemaps = append(basemaps, item.Bounds)
			}
		}
		if len(basemaps) > 0 {
			return basemaps
		}
		if len(archives) > 0 {
			return archives
		}
	}
	if share != nil {
		return [][4]float64{share.manifest.Map.Bounds}
	}
	return nil
}
