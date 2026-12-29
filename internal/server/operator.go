package server

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"talus/internal/places"
)

type serveOptions struct {
	ListenAddr     string
	StateDir       string
	OperatorToken  string
	VolumeMarker   string
	AcquireScript  string
	Acquirer       *regionAcquirer
	MDNSEnabled    bool
	MDNSAdvertiser *mdnsAdvertiser
	HTTPClient     *http.Client
	Now            func() time.Time
}

func defaultServeOptions(root string) serveOptions {
	return serveOptions{
		ListenAddr:    "127.0.0.1:8090",
		StateDir:      resolveStateDir(root, ""),
		OperatorToken: os.Getenv("TALUS_OPERATOR_TOKEN"),
		VolumeMarker:  os.Getenv("TALUS_VOLUME_MARKER"),
		MDNSEnabled:   envMDNSEnabled(),
	}
}

type operatorAuthInput struct {
	Authorization string `header:"Authorization" doc:"Bearer token matching TALUS_OPERATOR_TOKEN"`
	OperatorToken string `header:"X-Talus-Operator-Token" doc:"Optional fallback header matching TALUS_OPERATOR_TOKEN"`
}

type activateCollectionInput struct {
	Authorization string `header:"Authorization" doc:"Bearer token matching TALUS_OPERATOR_TOKEN"`
	OperatorToken string `header:"X-Talus-Operator-Token" doc:"Optional fallback header matching TALUS_OPERATOR_TOKEN"`
	ID            string `path:"id" doc:"Collection ID or ID@version to promote from staging or installed versions"`
}

type collectionActionResponse struct {
	CacheControl string `header:"Cache-Control"`
	Body         struct {
		Collection CollectionSummary `json:"collection"`
	}
}

type operatorJobsResponse struct {
	CacheControl string `header:"Cache-Control"`
	Body         struct {
		StateDir string      `json:"stateDir"`
		Jobs     []JobRecord `json:"jobs"`
	}
}

type ServiceHealthStatus struct {
	Name       string `json:"name"`
	Configured bool   `json:"configured"`
	Status     string `json:"status" enum:"healthy,unhealthy,unconfigured"`
	URL        string `json:"url,omitempty"`
	ProbeURL   string `json:"probeUrl,omitempty"`
	HTTPStatus int    `json:"httpStatus,omitempty"`
	LatencyMs  int64  `json:"latencyMs,omitempty"`
	Error      string `json:"error,omitempty"`
}

type operatorServicesHealthResponse struct {
	CacheControl string `header:"Cache-Control"`
	Body         struct {
		Status           string                `json:"status" enum:"healthy,degraded,unavailable"`
		LibraryReady     bool                  `json:"libraryReady"`
		ArchiveCount     int                   `json:"archiveCount"`
		ActiveCollection *CollectionSummary    `json:"activeCollection,omitempty"`
		Services         []ServiceHealthStatus `json:"services"`
		Discovery        DiscoveryInfo         `json:"discovery"`
	}
}

type collectionsInventoryResponse struct {
	CacheControl string `header:"Cache-Control"`
	Body         struct {
		Active      *CollectionSummary  `json:"active,omitempty"`
		Collections []CollectionSummary `json:"collections"`
	}
}

type discoveryResponse struct {
	CacheControl string `header:"Cache-Control"`
	Body         DiscoveryInfo
}

type deleteLibraryArchiveInput struct {
	Authorization string `header:"Authorization" doc:"Bearer token matching TALUS_OPERATOR_TOKEN"`
	OperatorToken string `header:"X-Talus-Operator-Token" doc:"Optional fallback header matching TALUS_OPERATOR_TOKEN"`
	SHA256        string `path:"sha256" doc:"64-character lowercase hexadecimal SHA-256 archive digest"`
}

type deleteOperatorPackInput struct {
	Authorization string `header:"Authorization" doc:"Bearer token matching TALUS_OPERATOR_TOKEN"`
	OperatorToken string `header:"X-Talus-Operator-Token" doc:"Optional fallback header matching TALUS_OPERATOR_TOKEN"`
	ID            string `path:"id" doc:"Saved trip pack slug under <state>/packs/<id> (cannot be 'default')"`
}

type StorageDeleteResult struct {
	Deleted    bool   `json:"deleted"`
	ID         string `json:"id,omitempty"`
	FreedBytes int64  `json:"freedBytes"`
}

type storageDeleteResponse struct {
	CacheControl string `header:"Cache-Control"`
	Body         StorageDeleteResult
}

func sumDirectoryBytes(dir string) (int64, error) {
	var total int64
	err := filepath.WalkDir(dir, func(_ string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.IsDir() || d.Type()&fs.ModeSymlink != 0 {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		if info.Mode().IsRegular() {
			total += info.Size()
		}
		return nil
	})
	return total, err
}

// activeCollectionReferencesArchive fails when the live collection cannot say
// what it needs, because an archive must not be deleted on a guess.
func activeCollectionReferencesArchive(root, activeRoot, sha string) (string, bool, error) {
	if activeRoot == filepath.Clean(root) {
		return "", false, nil // No collection is active.
	}
	manifest, err := readCollectionManifest(activeRoot)
	if err != nil {
		return "", false, err
	}
	key := collectionKey(manifest.ID, manifest.Version)
	for _, art := range manifest.Artifacts {
		if art.ID == sha || art.SHA256 == sha {
			return key, true, nil
		}
		cleanPath := filepath.ToSlash(filepath.Clean(art.Path))
		if cleanPath == sha || strings.HasPrefix(cleanPath, sha+"/") {
			return key, true, nil
		}
	}
	for _, dep := range manifest.Dependencies {
		if dep.SHA256 == sha {
			return key, true, nil
		}
		cleanPath := filepath.ToSlash(filepath.Clean(dep.ArtifactPath))
		if cleanPath == sha || strings.HasPrefix(cleanPath, sha+"/") {
			return key, true, nil
		}
	}
	return "", false, nil
}

func authorizeOperator(configuredToken string, authHeader, tokenHeader string) error {
	configured := strings.TrimSpace(configuredToken)
	if configured == "" {
		return huma.Error503ServiceUnavailable("Operator controls are disabled: TALUS_OPERATOR_TOKEN is not configured")
	}
	candidate := extractOperatorToken(authHeader, tokenHeader)
	if candidate == "" {
		return huma.Error401Unauthorized("Missing operator bearer token")
	}
	expectedHash := sha256.Sum256([]byte(configured))
	providedHash := sha256.Sum256([]byte(candidate))
	if subtle.ConstantTimeCompare(expectedHash[:], providedHash[:]) != 1 {
		return huma.Error403Forbidden("Invalid operator token")
	}
	return nil
}

func extractOperatorToken(authHeader, fallbackHeader string) string {
	trimmedAuth := strings.TrimSpace(authHeader)
	if len(trimmedAuth) >= 7 && strings.EqualFold(trimmedAuth[:7], "Bearer ") {
		return strings.TrimSpace(trimmedAuth[7:])
	}
	return strings.TrimSpace(fallbackHeader)
}

func registerOperatorRoutes(api huma.API, root string, services map[string]string, opts serveOptions, cfg serverConfig, acquirers ...*regionAcquirer) {
	var acquirer *regionAcquirer
	if len(acquirers) > 0 {
		acquirer = acquirers[0]
	}
	liveServices := func() map[string]string {
		return cfg.resolveServices(services)
	}
	spec := api.OpenAPI()
	if spec.Components == nil {
		spec.Components = &huma.Components{}
	}
	if spec.Components.SecuritySchemes == nil {
		spec.Components.SecuritySchemes = map[string]*huma.SecurityScheme{}
	}
	spec.Components.SecuritySchemes["operatorBearer"] = &huma.SecurityScheme{
		Type:        "http",
		Scheme:      "bearer",
		Description: "Constant-time verified operator token configured via TALUS_OPERATOR_TOKEN.",
	}
	operatorSecurity := []map[string][]string{{"operatorBearer": {}}}

	// Enforce operator authentication before Huma unmarshals or validates request
	// bodies so unauthenticated callers never receive 400/422 schema feedback.
	api.UseMiddleware(func(ctx huma.Context, next func(huma.Context)) {
		if strings.HasPrefix(ctx.URL().Path, "/api/operator/") {
			if err := authorizeOperator(opts.OperatorToken, ctx.Header("Authorization"), ctx.Header("X-Talus-Operator-Token")); err != nil {
				var se huma.StatusError
				if errors.As(err, &se) {
					_ = huma.WriteErr(api, ctx, se.GetStatus(), se.Error())
					return
				}
				_ = huma.WriteErr(api, ctx, http.StatusInternalServerError, err.Error())
				return
			}
		}
		next(ctx)
	})

	var mutationMu sync.Mutex

	huma.Get(api, "/api/collections", func(_ context.Context, _ *struct{}) (*collectionsInventoryResponse, error) {
		if err := verifyVolumeMarker(root, opts.VolumeMarker); err != nil {
			return nil, huma.Error503ServiceUnavailable("Library unavailable")
		}
		items, err := listCollections(root, liveServices())
		if err != nil {
			return nil, huma.Error503ServiceUnavailable("Library unavailable")
		}
		resp := &collectionsInventoryResponse{CacheControl: "no-store"}
		resp.Body.Collections = items
		for i := range items {
			if items[i].State == "active" {
				activeCopy := items[i]
				resp.Body.Active = &activeCopy
				break
			}
		}
		return resp, nil
	}, func(op *huma.Operation) {
		op.OperationID = "listCollections"
		op.Summary = "List staged, active, and retained collections with dependency status"
		op.Errors = []int{http.StatusServiceUnavailable}
	})

	huma.Get(api, "/api/discovery", func(_ context.Context, _ *struct{}) (*discoveryResponse, error) {
		svcs := liveServices()
		hasPack := svcs != nil && svcs["PACK"] != ""
		info := buildDiscoveryInfo(opts.ListenAddr, opts.MDNSEnabled, opts.MDNSAdvertiser, hasPack)
		return &discoveryResponse{CacheControl: "no-store", Body: info}, nil
	}, func(op *huma.Operation) {
		op.OperationID = "getDiscovery"
		op.Summary = "Inspect local mDNS advertisement and manual LAN connection URLs"
	})

	huma.Post(api, "/api/operator/collections/{id}/activate", func(_ context.Context, input *activateCollectionInput) (*collectionActionResponse, error) {
		if err := authorizeOperator(opts.OperatorToken, input.Authorization, input.OperatorToken); err != nil {
			return nil, err
		}
		if err := verifyVolumeMarker(root, opts.VolumeMarker); err != nil {
			return nil, huma.Error503ServiceUnavailable(err.Error())
		}
		mutationMu.Lock()
		defer mutationMu.Unlock()

		stateDir := resolveStateDir(root, opts.StateDir)
		summary, err := activateCollection(root, stateDir, input.ID, "operator-api")
		if err != nil {
			if strings.Contains(err.Error(), "not found") {
				return nil, huma.Error404NotFound(err.Error())
			}
			return nil, huma.Error422UnprocessableEntity(err.Error())
		}
		resp := &collectionActionResponse{CacheControl: "no-store"}
		resp.Body.Collection = summary
		return resp, nil
	}, func(op *huma.Operation) {
		op.OperationID = "activateOperatorCollection"
		op.Summary = "Verify and atomically promote a staged or installed collection"
		op.Security = operatorSecurity
		op.Errors = []int{
			http.StatusUnauthorized,
			http.StatusForbidden,
			http.StatusNotFound,
			http.StatusUnprocessableEntity,
			http.StatusServiceUnavailable,
		}
	})

	huma.Post(api, "/api/operator/collections/rollback", func(_ context.Context, input *operatorAuthInput) (*collectionActionResponse, error) {
		if err := authorizeOperator(opts.OperatorToken, input.Authorization, input.OperatorToken); err != nil {
			return nil, err
		}
		if err := verifyVolumeMarker(root, opts.VolumeMarker); err != nil {
			return nil, huma.Error503ServiceUnavailable(err.Error())
		}
		mutationMu.Lock()
		defer mutationMu.Unlock()

		stateDir := resolveStateDir(root, opts.StateDir)
		summary, err := rollbackCollection(root, stateDir, "operator-api")
		if err != nil {
			if strings.Contains(err.Error(), "no previous verified collection") {
				return nil, huma.Error409Conflict(err.Error())
			}
			return nil, huma.Error422UnprocessableEntity(err.Error())
		}
		resp := &collectionActionResponse{CacheControl: "no-store"}
		resp.Body.Collection = summary
		return resp, nil
	}, func(op *huma.Operation) {
		op.OperationID = "rollbackOperatorCollection"
		op.Summary = "Verify and atomically restore the previous active collection"
		op.Security = operatorSecurity
		op.Errors = []int{
			http.StatusUnauthorized,
			http.StatusForbidden,
			http.StatusConflict,
			http.StatusUnprocessableEntity,
			http.StatusServiceUnavailable,
		}
	})

	huma.Get(api, "/api/operator/jobs", func(_ context.Context, input *operatorAuthInput) (*operatorJobsResponse, error) {
		if err := authorizeOperator(opts.OperatorToken, input.Authorization, input.OperatorToken); err != nil {
			return nil, err
		}
		stateDir := resolveStateDir(root, opts.StateDir)
		jobs, err := readJobRecords(stateDir)
		if err != nil {
			return nil, huma.Error500InternalServerError("Unable to read persistent job ledger")
		}
		if acquirer != nil {
			acquirer.enrichJobList(jobs)
		}
		resp := &operatorJobsResponse{CacheControl: "no-store"}
		resp.Body.StateDir = stateDir
		resp.Body.Jobs = jobs
		return resp, nil
	}, func(op *huma.Operation) {
		op.OperationID = "listOperatorJobs"
		op.Summary = "Read persistent stage, sync, activate, and rollback job history"
		op.Security = operatorSecurity
		op.Errors = []int{
			http.StatusUnauthorized,
			http.StatusForbidden,
			http.StatusInternalServerError,
			http.StatusServiceUnavailable,
		}
	})

	huma.Get(api, "/api/operator/services/health", func(ctx context.Context, input *operatorAuthInput) (*operatorServicesHealthResponse, error) {
		if err := authorizeOperator(opts.OperatorToken, input.Authorization, input.OperatorToken); err != nil {
			return nil, err
		}
		resp := &operatorServicesHealthResponse{CacheControl: "no-store"}
		inv, scanErr := scanLibraryWithMarker(root, opts.VolumeMarker)
		resp.Body.LibraryReady = scanErr == nil
		if scanErr == nil {
			resp.Body.ArchiveCount = len(inv.Entries)
		}

		svcs := liveServices()
		if ins, err := inspectCollection(root, "active", svcs); err == nil {
			s := ins.summary()
			resp.Body.ActiveCollection = &s
		}

		client := opts.HTTPClient
		if client == nil {
			transport := http.DefaultTransport.(*http.Transport).Clone()
			transport.ResponseHeaderTimeout = 3 * time.Second
			defer transport.CloseIdleConnections()
			client = &http.Client{
				Transport:     transport,
				Timeout:       3 * time.Second,
				CheckRedirect: sameHostProbeRedirect,
			}
		}

		resp.Body.Services = probeAllServices(ctx, client, svcs, cfg.pack)
		hasPack := svcs != nil && svcs["PACK"] != ""
		resp.Body.Discovery = buildDiscoveryInfo(opts.ListenAddr, opts.MDNSEnabled, opts.MDNSAdvertiser, hasPack)

		overall := "healthy"
		if !resp.Body.LibraryReady {
			overall = "unavailable"
		} else {
			for _, svc := range resp.Body.Services {
				if svc.Configured && svc.Status != "healthy" {
					overall = "degraded"
					break
				}
			}
			if overall == "healthy" && resp.Body.ActiveCollection != nil && len(resp.Body.ActiveCollection.MissingDependencies) > 0 {
				overall = "degraded"
			}
		}
		resp.Body.Status = overall
		return resp, nil
	}, func(op *huma.Operation) {
		op.OperationID = "getOperatorServicesHealth"
		op.Summary = "Probe configured HTTP services and inspect library and mDNS readiness"
		op.Security = operatorSecurity
		op.Errors = []int{
			http.StatusUnauthorized,
			http.StatusForbidden,
			http.StatusServiceUnavailable,
		}
	})

	huma.Delete(api, "/api/operator/library/{sha256}", func(_ context.Context, input *deleteLibraryArchiveInput) (*storageDeleteResponse, error) {
		if err := authorizeOperator(opts.OperatorToken, input.Authorization, input.OperatorToken); err != nil {
			return nil, err
		}
		sha := strings.TrimSpace(input.SHA256)
		if !digest.MatchString(sha) {
			return nil, huma.Error400BadRequest("archive sha256 must be a strict 64-character lowercase hex SHA-256 digest")
		}

		mutationMu.Lock()
		defer mutationMu.Unlock()
		if acquirer != nil {
			acquirer.importMu.Lock()
			defer acquirer.importMu.Unlock()
		}

		// A command line activation or import must not change the live library
		// between the check below and the removal.
		unlock, err := lockLibrary(root)
		if err != nil {
			return nil, huma.Error503ServiceUnavailable("Library unavailable")
		}
		defer unlock()
		activeRoot, err := resolveActiveLibrary(root)
		if err != nil {
			return nil, huma.Error503ServiceUnavailable("Library unavailable")
		}
		colKey, referenced, err := activeCollectionReferencesArchive(root, activeRoot, sha)
		if err != nil {
			return nil, huma.Error503ServiceUnavailable("Active collection manifest cannot be read, so the archive may still be in use")
		}
		if referenced {
			return nil, huma.Error409Conflict(fmt.Sprintf("archive %s is referenced by active collection %s", sha, colKey))
		}
		cleanActiveRoot := filepath.Clean(activeRoot)
		targetDir := filepath.Join(cleanActiveRoot, sha)
		if filepath.Dir(targetDir) != cleanActiveRoot {
			return nil, huma.Error400BadRequest("invalid archive path")
		}
		info, statErr := os.Lstat(targetDir)
		if os.IsNotExist(statErr) {
			return nil, huma.Error404NotFound(fmt.Sprintf("library archive %q not found", sha))
		}
		if statErr != nil {
			return nil, huma.Error500InternalServerError("Unable to inspect library archive")
		}
		if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			return nil, huma.Error400BadRequest("library archive entry is not a directory")
		}

		freedBytes, sumErr := sumDirectoryBytes(targetDir)
		if sumErr != nil {
			return nil, huma.Error500InternalServerError("Unable to measure archive size before deletion")
		}

		stateDir := resolveStateDir(root, opts.StateDir)
		if err := runRecordedJob(stateDir, "delete-archive", sha, "operator-api", func() (int64, string, error) {
			if err := os.RemoveAll(targetDir); err != nil {
				return 0, "", err
			}
			_ = syncDirectory(cleanActiveRoot)
			return freedBytes, fmt.Sprintf("deleted library archive %s (%d bytes freed)", sha, freedBytes), nil
		}); err != nil {
			return nil, huma.Error500InternalServerError("Unable to delete library archive")
		}

		return &storageDeleteResponse{
			CacheControl: "no-store",
			Body: StorageDeleteResult{
				Deleted:    true,
				ID:         sha,
				FreedBytes: freedBytes,
			},
		}, nil
	}, func(op *huma.Operation) {
		op.OperationID = "deleteOperatorLibraryArchive"
		op.Summary = "Delete a non-active content-addressed archive from the library volume"
		op.Security = operatorSecurity
		op.Errors = []int{
			http.StatusBadRequest,
			http.StatusUnauthorized,
			http.StatusForbidden,
			http.StatusNotFound,
			http.StatusConflict,
			http.StatusInternalServerError,
			http.StatusServiceUnavailable,
		}
	})

	huma.Delete(api, "/api/operator/packs/{id}", func(_ context.Context, input *deleteOperatorPackInput) (*storageDeleteResponse, error) {
		if err := authorizeOperator(opts.OperatorToken, input.Authorization, input.OperatorToken); err != nil {
			return nil, err
		}
		id := strings.TrimSpace(input.ID)
		if id == "default" {
			return nil, huma.Error400BadRequest("cannot delete the default mounted trip pack")
		}
		if !packIDSlugPattern.MatchString(id) || strings.Contains(id, "..") || strings.HasPrefix(id, ".") {
			return nil, huma.Error400BadRequest("pack ID must match ^[a-z0-9][a-z0-9._-]{0,79}$ and cannot be 'default'")
		}

		mutationMu.Lock()
		defer mutationMu.Unlock()
		if acquirer != nil {
			acquirer.importMu.Lock()
			defer acquirer.importMu.Unlock()
		}

		stateDir := resolveStateDir(root, opts.StateDir)
		if strings.TrimSpace(stateDir) == "" {
			return nil, huma.Error503ServiceUnavailable("Operator state directory is not configured")
		}
		packsRoot := filepath.Join(filepath.Clean(stateDir), packsSubdirName)
		targetDir := filepath.Join(packsRoot, id)
		if filepath.Dir(targetDir) != packsRoot {
			return nil, huma.Error400BadRequest("invalid pack path")
		}
		info, statErr := os.Lstat(targetDir)
		if os.IsNotExist(statErr) {
			return nil, huma.Error404NotFound(fmt.Sprintf("trip pack %q not found", id))
		}
		if statErr != nil {
			return nil, huma.Error500InternalServerError("Unable to inspect trip pack")
		}
		if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			return nil, huma.Error400BadRequest("trip pack entry is not a directory")
		}
		if cfg.pack != nil {
			// The shared pack may be one of the saved packs. Without its files the
			// server cannot serve it, or start again with the same -pack.
			if shared, err := os.Stat(cfg.pack.dir); err == nil && os.SameFile(shared, info) {
				return nil, huma.Error400BadRequest("cannot delete the default mounted trip pack")
			}
		}

		freedBytes, sumErr := sumDirectoryBytes(targetDir)
		if sumErr != nil {
			return nil, huma.Error500InternalServerError("Unable to measure pack size before deletion")
		}

		if err := runRecordedJob(stateDir, "delete-pack", id, "operator-api", func() (int64, string, error) {
			if err := os.RemoveAll(targetDir); err != nil {
				return 0, "", err
			}
			_ = syncDirectory(packsRoot)
			return freedBytes, fmt.Sprintf("deleted trip pack %s (%d bytes freed)", id, freedBytes), nil
		}); err != nil {
			return nil, huma.Error500InternalServerError("Unable to delete trip pack")
		}

		return &storageDeleteResponse{
			CacheControl: "no-store",
			Body: StorageDeleteResult{
				Deleted:    true,
				ID:         id,
				FreedBytes: freedBytes,
			},
		}, nil
	}, func(op *huma.Operation) {
		op.OperationID = "deleteOperatorPack"
		op.Summary = "Delete a sliced or acquired trip pack from operator state storage"
		op.Security = operatorSecurity
		op.Errors = []int{
			http.StatusBadRequest,
			http.StatusUnauthorized,
			http.StatusForbidden,
			http.StatusNotFound,
			http.StatusInternalServerError,
			http.StatusServiceUnavailable,
		}
	})
}

var orderedServiceKeys = []string{"MARTIN", "KIWIX", "ROUTING", "SEARCH", "ATLAS"}

func probeAllServices(ctx context.Context, client *http.Client, configured map[string]string, pack *packShare) []ServiceHealthStatus {
	results := make([]ServiceHealthStatus, len(orderedServiceKeys))
	var wg sync.WaitGroup
	for idx, name := range orderedServiceKeys {
		rawURL := ""
		if configured != nil {
			rawURL = strings.TrimSpace(configured[name])
		}
		if rawURL == "" {
			results[idx] = ServiceHealthStatus{
				Name:       name,
				Configured: false,
				Status:     "unconfigured",
			}
			continue
		}
		wg.Add(1)
		go func(slot int, svcName, svcURL string) {
			defer wg.Done()
			if svcName == "SEARCH" && svcURL == packSearchURL {
				results[slot] = probePackSearch(ctx, pack)
				return
			}
			results[slot] = probeSingleHTTPService(ctx, client, svcName, svcURL)
		}(idx, name, rawURL)
	}
	wg.Wait()
	return results
}

const packSearchURL = "/api/search"

// probePackSearch queries the trip pack's place index, because a damaged index
// still has the right name and size.
func probePackSearch(ctx context.Context, pack *packShare) ServiceHealthStatus {
	status := ServiceHealthStatus{
		Name:       "SEARCH",
		Configured: true,
		Status:     "unhealthy",
		URL:        packSearchURL,
		ProbeURL:   packSearchURL,
		HTTPStatus: http.StatusServiceUnavailable,
	}
	searchPath, ok := packSearchFile(pack)
	if !ok {
		status.Error = "trip-pack search index is missing or incomplete"
		return status
	}
	start := time.Now()
	_, err := places.FindLimit(ctx, searchPath, "talus", nil, 1)
	status.LatencyMs = time.Since(start).Milliseconds()
	if err != nil {
		status.Error = "trip-pack search index cannot be read"
		return status
	}
	status.Status = "healthy"
	status.HTTPStatus = http.StatusOK
	return status
}

func probeSingleHTTPService(ctx context.Context, client *http.Client, name, configuredURL string) ServiceHealthStatus {
	status := ServiceHealthStatus{
		Name:       name,
		Configured: true,
		Status:     "unhealthy",
		URL:        configuredURL,
	}
	parsed, err := url.Parse(configuredURL)
	if err != nil || !webURL(configuredURL) {
		status.Error = "invalid HTTP(S) service URL"
		return status
	}

	candidates := buildServiceProbeCandidates(name, parsed)
	for i, probeURL := range candidates {
		start := time.Now()
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, probeURL, nil)
		if err != nil {
			status.Error = err.Error()
			return status
		}
		resp, err := client.Do(req)
		elapsed := max(int64(0), time.Since(start).Milliseconds())
		status.ProbeURL = probeURL
		status.LatencyMs = elapsed
		if err != nil {
			status.Error = err.Error()
			return status
		}
		_, bodyErr := io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		resp.Body.Close()
		status.HTTPStatus = resp.StatusCode
		if bodyErr != nil {
			status.Error = fmt.Sprintf("reply did not finish: %v", bodyErr)
			return status
		}
		if resp.StatusCode >= 200 && resp.StatusCode < 300 {
			status.Status = "healthy"
			status.Error = ""
			return status
		}
		// Fall back to base root if synthetic /health or /status returned 404.
		if resp.StatusCode == http.StatusNotFound && i+1 < len(candidates) {
			continue
		}
		status.Error = fmt.Sprintf("HTTP %d", resp.StatusCode)
		return status
	}
	return status
}

func buildServiceProbeCandidates(name string, base *url.URL) []string {
	if name == "ROUTING" {
		if statusURL, _, err := valhallaEndpoints(base.String()); err == nil {
			return []string{statusURL}
		}
		return []string{base.String()}
	}
	if base.Path != "" && base.Path != "/" {
		return []string{base.String()}
	}
	withPath := func(p string) string {
		clone := *base
		clone.Path = p
		return clone.String()
	}
	switch name {
	case "MARTIN", "ATLAS", "SEARCH":
		return []string{withPath("/health"), withPath("/")}
	default:
		return []string{withPath("/")}
	}
}
