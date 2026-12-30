package server

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"golang.org/x/sys/unix"
)

const (
	enginesStateFilename = "engines.json"
	enginesLockFilename  = "engines.lock"
	maxEngineURLLength   = 512
)

type engineSpec struct {
	ID                string
	Name              string
	Capability        string
	Description       string
	EnvKey            string
	DefaultManagedURL string
	ComposeProfile    string
}

var allowlistedEngines = []engineSpec{
	{
		ID:                "martin",
		Name:              "Martin Tiles",
		Capability:        "tiles",
		Description:       "Serves PMTiles archives over standard HTTP tile endpoints for multi-device LAN map clients.",
		EnvKey:            "MARTIN",
		DefaultManagedURL: "http://tiles:3000",
		ComposeProfile:    "compose.pilot.yaml (service: tiles)",
	},
	{
		ID:                "kiwix",
		Name:              "Kiwix Reference",
		Capability:        "reference",
		Description:       "Serves offline ZIM encyclopedias, Wikivoyage travel guides, and field reference archives.",
		EnvKey:            "KIWIX",
		DefaultManagedURL: "http://knowledge:8080",
		ComposeProfile:    "compose.pilot.yaml (service: knowledge)",
	},
	{
		ID:                "valhalla",
		Name:              "Valhalla Routing",
		Capability:        "routing",
		Description:       "Computes offline turn-by-turn overland, auto, truck, bicycle, and pedestrian routes from local OSM tiles.",
		EnvKey:            "ROUTING",
		DefaultManagedURL: "http://routing:8002",
		ComposeProfile:    "compose.pilot.yaml (--profile routing, service: routing)",
	},
}

func lookupEngineSpec(id string) (engineSpec, bool) {
	normalized := strings.ToLower(strings.TrimSpace(id))
	for _, spec := range allowlistedEngines {
		if spec.ID == normalized {
			return spec, true
		}
	}
	return engineSpec{}, false
}

type EngineOperatorBoundary struct {
	ZeroHostContainerSocket bool     `json:"zeroHostContainerSocket"`
	TokenGatedMutations     bool     `json:"tokenGatedMutations"`
	AllowedEngines          []string `json:"allowedEngines"`
	ComposeFile             string   `json:"composeFile"`
	Summary                 string   `json:"summary"`
}

type EngineStatus struct {
	ID                string `json:"id" enum:"martin,kiwix,valhalla"`
	Name              string `json:"name"`
	Capability        string `json:"capability" enum:"tiles,reference,routing"`
	Description       string `json:"description"`
	Mode              string `json:"mode" enum:"disabled,managed,external"`
	URL               string `json:"url,omitempty"`
	ManagedDefaultURL string `json:"managedDefaultUrl"`
	ComposeProfile    string `json:"composeProfile"`
	Source            string `json:"source" enum:"env,operator,default"`
	Status            string `json:"status" enum:"healthy,unhealthy,unconfigured"`
	ProbeURL          string `json:"probeUrl,omitempty"`
	HTTPStatus        int    `json:"httpStatus,omitempty"`
	LatencyMs         int64  `json:"latencyMs,omitempty"`
	Error             string `json:"error,omitempty"`
	StorageBytes      int64  `json:"storageBytes"`
	StorageNote       string `json:"storageNote"`
	CanRollback       bool   `json:"canRollback"`
	PreviousMode      string `json:"previousMode,omitempty"`
	PreviousURL       string `json:"previousUrl,omitempty"`
	UpdatedAt         string `json:"updatedAt,omitempty"`
}

type enginesListResponse struct {
	CacheControl string `header:"Cache-Control"`
	Body         struct {
		Engines          []EngineStatus         `json:"engines"`
		OperatorBoundary EngineOperatorBoundary `json:"operatorBoundary"`
	}
}

type EngineVerifyResult struct {
	Engine     string `json:"engine"`
	Mode       string `json:"mode" enum:"disabled,managed,external"`
	URL        string `json:"url,omitempty"`
	Reachable  bool   `json:"reachable"`
	Status     string `json:"status" enum:"healthy,unhealthy,unconfigured"`
	ProbeURL   string `json:"probeUrl,omitempty"`
	HTTPStatus int    `json:"httpStatus,omitempty"`
	LatencyMs  int64  `json:"latencyMs,omitempty"`
	Error      string `json:"error,omitempty"`
}

type engineVerifyResponse struct {
	CacheControl string `header:"Cache-Control"`
	Body         EngineVerifyResult
}

type engineStatusResponse struct {
	CacheControl string `header:"Cache-Control"`
	Body         EngineStatus
}

type verifyEngineInput struct {
	Authorization string `header:"Authorization" doc:"Bearer token matching TALUS_OPERATOR_TOKEN"`
	OperatorToken string `header:"X-Talus-Operator-Token" doc:"Optional fallback header matching TALUS_OPERATOR_TOKEN"`
	Engine        string `path:"engine" doc:"Allowlisted optional engine ID (martin, kiwix, valhalla)"`
	Body          struct {
		Mode string `json:"mode" enum:"disabled,managed,external" doc:"Target deployment mode"`
		URL  string `json:"url,omitempty" doc:"Target HTTP(S) endpoint URL (required for external mode; defaults to managed endpoint in managed mode)"`
	}
}

type updateEngineInput struct {
	Authorization string `header:"Authorization" doc:"Bearer token matching TALUS_OPERATOR_TOKEN"`
	OperatorToken string `header:"X-Talus-Operator-Token" doc:"Optional fallback header matching TALUS_OPERATOR_TOKEN"`
	Engine        string `path:"engine" doc:"Allowlisted optional engine ID (martin, kiwix, valhalla)"`
	Body          struct {
		Mode        string `json:"mode" enum:"disabled,managed,external" doc:"Target deployment mode"`
		URL         string `json:"url,omitempty" doc:"Target HTTP(S) endpoint URL (required for external mode; defaults to managed endpoint in managed mode)"`
		VerifyFirst *bool  `json:"verifyFirst,omitempty" doc:"Probe the target endpoint before persisting (defaults to true for managed and external modes)"`
	}
}

type rollbackEngineInput struct {
	Authorization string `header:"Authorization" doc:"Bearer token matching TALUS_OPERATOR_TOKEN"`
	OperatorToken string `header:"X-Talus-Operator-Token" doc:"Optional fallback header matching TALUS_OPERATOR_TOKEN"`
	Engine        string `path:"engine" doc:"Allowlisted optional engine ID (martin, kiwix, valhalla)"`
}

type engineConfigSnapshot struct {
	Mode string `json:"mode"`
	URL  string `json:"url,omitempty"`
}

type enginePersistedRecord struct {
	Mode      string                `json:"mode"`
	URL       string                `json:"url,omitempty"`
	UpdatedAt string                `json:"updatedAt,omitempty"`
	Previous  *engineConfigSnapshot `json:"previous,omitempty"`
}

type enginesStateFile struct {
	SchemaVersion int                              `json:"schemaVersion"`
	Engines       map[string]enginePersistedRecord `json:"engines"`
}

type engineStore struct {
	mu          sync.RWMutex
	root        string
	stateDir    string
	envServices map[string]string
	records     map[string]enginePersistedRecord
	loadErr     error
	now         func() time.Time
}

func newEngineStore(root, stateDir string, envServices map[string]string, now func() time.Time) *engineStore {
	if now == nil {
		now = time.Now
	}
	copiedEnv := make(map[string]string, len(envServices))
	for k, v := range envServices {
		copiedEnv[k] = v
	}
	store := &engineStore{
		root:        root,
		stateDir:    strings.TrimSpace(stateDir),
		envServices: copiedEnv,
		records:     map[string]enginePersistedRecord{},
		now:         now,
	}
	store.loadFromDisk()
	return store
}

func (s *engineStore) loadFromDisk() {
	if s.stateDir == "" {
		return
	}
	path := filepath.Join(filepath.Clean(s.stateDir), enginesStateFilename)
	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return
		}
		s.mu.Lock()
		s.loadErr = fmt.Errorf("read %s: %w", enginesStateFilename, err)
		s.mu.Unlock()
		log.Printf("warning: failed to read %s: %v", path, err)
		return
	}
	if len(bytes.TrimSpace(data)) == 0 {
		return
	}
	var parsed enginesStateFile
	if err := json.Unmarshal(data, &parsed); err != nil {
		s.mu.Lock()
		s.loadErr = fmt.Errorf("parse %s: %w", enginesStateFilename, err)
		s.mu.Unlock()
		log.Printf("warning: failed to parse %s: %v", path, err)
		return
	}
	if parsed.Engines == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, rec := range parsed.Engines {
		spec, ok := lookupEngineSpec(id)
		if !ok {
			continue
		}
		if !isValidEngineMode(rec.Mode) {
			continue
		}
		if rec.Mode != "disabled" {
			cleanURL, err := validateEngineURL(rec.URL)
			if err != nil {
				continue
			}
			rec.URL = cleanURL
		} else {
			rec.URL = ""
		}
		if rec.Previous != nil {
			if !isValidEngineMode(rec.Previous.Mode) {
				rec.Previous = nil
			} else if rec.Previous.Mode == "disabled" {
				rec.Previous.URL = ""
			} else if cleanPrev, err := validateEngineURL(rec.Previous.URL); err != nil {
				rec.Previous = nil
			} else {
				rec.Previous.URL = cleanPrev
			}
		}
		s.records[spec.ID] = rec
	}
}

func (s *engineStore) managedDefaultURL(spec engineSpec) string {
	if raw := strings.TrimSpace(s.envServices[spec.EnvKey]); raw != "" {
		return raw
	}
	return spec.DefaultManagedURL
}

type resolvedEngineConfig struct {
	Mode              string
	URL               string
	ManagedDefaultURL string
	Source            string
	UpdatedAt         string
	Previous          *engineConfigSnapshot
}

func (s *engineStore) resolveEngineLocked(spec engineSpec) resolvedEngineConfig {
	managedDefault := s.managedDefaultURL(spec)
	if rec, ok := s.records[spec.ID]; ok {
		var prevCopy *engineConfigSnapshot
		if rec.Previous != nil {
			cp := *rec.Previous
			prevCopy = &cp
		}
		return resolvedEngineConfig{
			Mode:              rec.Mode,
			URL:               rec.URL,
			ManagedDefaultURL: managedDefault,
			Source:            "operator",
			UpdatedAt:         rec.UpdatedAt,
			Previous:          prevCopy,
		}
	}
	if envURL := strings.TrimSpace(s.envServices[spec.EnvKey]); envURL != "" {
		return resolvedEngineConfig{
			Mode:              "managed",
			URL:               envURL,
			ManagedDefaultURL: managedDefault,
			Source:            "env",
		}
	}
	return resolvedEngineConfig{
		Mode:              "disabled",
		URL:               "",
		ManagedDefaultURL: managedDefault,
		Source:            "default",
	}
}

func (s *engineStore) resolveEngine(spec engineSpec) resolvedEngineConfig {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.resolveEngineLocked(spec)
}

// effectiveServices returns a fresh non-nil map combining startup env services
// with any live operator engine overrides from <state>/engines.json.
func (s *engineStore) effectiveServices() map[string]string {
	s.mu.RLock()
	defer s.mu.RUnlock()

	merged := make(map[string]string, len(s.envServices)+len(allowlistedEngines))
	for k, v := range s.envServices {
		merged[k] = v
	}
	for _, spec := range allowlistedEngines {
		rec, hasOverride := s.records[spec.ID]
		if !hasOverride {
			continue
		}
		if rec.Mode == "disabled" || strings.TrimSpace(rec.URL) == "" {
			delete(merged, spec.EnvKey)
		} else {
			merged[spec.EnvKey] = rec.URL
		}
	}
	return merged
}

func (s *engineStore) persistLocked() error {
	if s.loadErr != nil {
		return fmt.Errorf("existing %s is unreadable or corrupt; repair or remove it before saving: %w", enginesStateFilename, s.loadErr)
	}
	if s.stateDir == "" {
		return nil
	}
	cleanState := filepath.Clean(s.stateDir)
	if err := os.MkdirAll(cleanState, 0700); err != nil {
		return err
	}
	lockPath := filepath.Join(cleanState, enginesLockFilename)
	lock, err := os.OpenFile(lockPath, os.O_CREATE|os.O_RDWR|unix.O_NOFOLLOW, 0600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := unix.Flock(int(lock.Fd()), unix.LOCK_EX); err != nil {
		return err
	}
	defer unix.Flock(int(lock.Fd()), unix.LOCK_UN)

	stateDoc := enginesStateFile{
		SchemaVersion: 1,
		Engines:       s.records,
	}
	payload, err := json.MarshalIndent(stateDoc, "", "  ")
	if err != nil {
		return err
	}
	payload = append(payload, '\n')

	var suffix [4]byte
	_, _ = rand.Read(suffix[:])
	pending := filepath.Join(cleanState, fmt.Sprintf(".%s.%x.tmp", enginesStateFilename, suffix))
	f, err := os.OpenFile(pending, os.O_CREATE|os.O_TRUNC|os.O_WRONLY|unix.O_NOFOLLOW, 0600)
	if err != nil {
		return err
	}
	defer os.Remove(pending)
	if _, err := f.Write(payload); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	target := filepath.Join(cleanState, enginesStateFilename)
	if err := os.Rename(pending, target); err != nil {
		return err
	}
	return syncDirectory(cleanState)
}

func isValidEngineMode(mode string) bool {
	switch mode {
	case "disabled", "managed", "external":
		return true
	default:
		return false
	}
}

func validateEngineURL(raw string) (string, error) {
	for _, r := range raw {
		if r < 0x20 || r == 0x7f {
			return "", errors.New("engine URL must not contain control characters")
		}
	}
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", errors.New("engine URL is required")
	}
	if len(trimmed) > maxEngineURLLength {
		return "", fmt.Errorf("engine URL exceeds %d characters", maxEngineURLLength)
	}
	if strings.ContainsAny(trimmed, " \t\r\n") {
		return "", errors.New("engine URL must not contain whitespace")
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return "", errors.New("invalid HTTP(S) engine URL")
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return "", errors.New("engine URL must use http:// or https://")
	}
	if parsed.Opaque != "" {
		return "", errors.New("engine URL must include //host")
	}
	if parsed.User != nil {
		return "", errors.New("engine URL must not embed credentials or userinfo")
	}
	if parsed.Hostname() == "" {
		return "", errors.New("engine URL must include a hostname")
	}
	if port := parsed.Port(); port != "" {
		n, err := strconv.Atoi(port)
		if err != nil || n < 1 || n > 65535 {
			return "", errors.New("engine URL contains an invalid port")
		}
	}
	return trimmed, nil
}

func (s *engineStore) resolveTargetConfig(spec engineSpec, rawMode, rawURL string) (mode string, targetURL string, err error) {
	mode = strings.ToLower(strings.TrimSpace(rawMode))
	if !isValidEngineMode(mode) {
		return "", "", fmt.Errorf("unsupported engine mode %q (must be disabled, managed, or external)", rawMode)
	}
	switch mode {
	case "disabled":
		return "disabled", "", nil
	case "managed":
		candidate := strings.TrimSpace(rawURL)
		if candidate == "" {
			candidate = s.managedDefaultURL(spec)
		}
		validURL, err := validateEngineURL(candidate)
		if err != nil {
			return "", "", err
		}
		return "managed", validURL, nil
	case "external":
		validURL, err := validateEngineURL(rawURL)
		if err != nil {
			return "", "", err
		}
		return "external", validURL, nil
	default:
		return "", "", errors.New("unsupported engine mode")
	}
}

func sameHostProbeRedirect(req *http.Request, via []*http.Request) error {
	if len(via) >= 2 ||
		(req.URL.Scheme != "http" && req.URL.Scheme != "https") ||
		req.URL.User != nil ||
		req.URL.Host != via[0].URL.Host {
		return http.ErrUseLastResponse
	}
	return nil
}

var defaultEngineProbeClient = func() *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.ResponseHeaderTimeout = 3 * time.Second
	return &http.Client{
		Transport:     transport,
		Timeout:       3 * time.Second,
		CheckRedirect: sameHostProbeRedirect,
	}
}()

func engineProbeClient(base *http.Client) (*http.Client, func()) {
	if base != nil {
		return base, func() {}
	}
	return defaultEngineProbeClient, func() {}
}

func measureDirBytesIfPresent(dir string) int64 {
	if strings.TrimSpace(dir) == "" {
		return 0
	}
	info, err := os.Stat(dir)
	if err != nil || !info.IsDir() {
		return 0
	}
	total, err := sumDirectoryBytes(dir)
	if err != nil {
		return 0
	}
	return total
}

func formatCompactBytes(n int64) string {
	switch {
	case n >= 1<<30:
		return fmt.Sprintf("%.1f GiB", float64(n)/(1<<30))
	case n >= 1<<20:
		return fmt.Sprintf("%.1f MiB", float64(n)/(1<<20))
	case n >= 1<<10:
		return fmt.Sprintf("%.1f KiB", float64(n)/(1<<10))
	default:
		return fmt.Sprintf("%d B", n)
	}
}

func (s *engineStore) measureEngineStorage(ctx context.Context, spec engineSpec, userStore *userStore) (int64, string) {
	cleanRoot := ""
	if strings.TrimSpace(s.root) != "" {
		cleanRoot = filepath.Clean(s.root)
	}
	parentDir := ""
	if cleanRoot != "" {
		parentDir = filepath.Dir(cleanRoot)
	}

	switch spec.ID {
	case "martin":
		if cleanRoot == "" {
			return 0, "No local library directory configured."
		}
		inv, err := scan(cleanRoot)
		if err != nil || len(inv.Entries) == 0 {
			return 0, "No local PMTiles or GeoJSON archives installed yet; Martin serves shared library archives."
		}
		var total int64
		for _, item := range inv.Entries {
			total += item.Bytes
		}
		return total, fmt.Sprintf("%d shared library archive(s) measured on disk (Martin reuses installed archives).", len(inv.Entries))

	case "kiwix":
		seen := map[string]bool{}
		var zimBytes int64
		if cleanRoot != "" {
			for _, candidate := range []string{
				filepath.Join(parentDir, "zim"),
				filepath.Join(cleanRoot, "zim"),
			} {
				abs, err := filepath.Abs(candidate)
				if err != nil {
					abs = candidate
				}
				if seen[abs] {
					continue
				}
				seen[abs] = true
				zimBytes += measureDirBytesIfPresent(abs)
			}
		}
		manualCount, manualBytes := userStore.documentStorageStats(ctx)
		total := zimBytes + manualBytes
		switch {
		case zimBytes > 0 && manualCount > 0:
			return total, fmt.Sprintf("Local zim/ archives (%s) plus %d offline manual(s) (%s) stored on rig.", formatCompactBytes(zimBytes), manualCount, formatCompactBytes(manualBytes))
		case zimBytes > 0:
			return total, fmt.Sprintf("Measured %s in local zim/ reference directory.", formatCompactBytes(zimBytes))
		case manualCount > 0:
			return total, fmt.Sprintf("%d offline manual(s) (%s) stored in rig state; no local zim/ directory detected.", manualCount, formatCompactBytes(manualBytes))
		default:
			return 0, "No local zim/ directory or offline manuals detected; ZIM archives typically range from 100 MiB to 100 GiB."
		}

	case "valhalla":
		seen := map[string]bool{}
		var routingBytes int64
		candidates := []string{}
		if cleanRoot != "" {
			candidates = append(candidates, filepath.Join(parentDir, "routing"), filepath.Join(cleanRoot, "routing"))
		}
		if s.stateDir != "" {
			candidates = append(candidates, filepath.Join(filepath.Clean(s.stateDir), "routing"))
		}
		for _, candidate := range candidates {
			abs, err := filepath.Abs(candidate)
			if err != nil {
				abs = candidate
			}
			if seen[abs] {
				continue
			}
			seen[abs] = true
			routingBytes += measureDirBytesIfPresent(abs)
		}
		if cleanRoot != "" {
			if activeDir, err := resolveActiveLibrary(cleanRoot); err == nil {
				if manifest, err := readCollectionManifest(activeDir); err == nil {
					for _, art := range manifest.Artifacts {
						if art.Role == "routing" {
							if info, statErr := os.Stat(filepath.Join(activeDir, art.Path)); statErr == nil && info.Mode().IsRegular() {
								routingBytes += info.Size()
							}
						}
					}
				}
			}
		}
		if routingBytes > 0 {
			return routingBytes, fmt.Sprintf("Measured %s in local Valhalla routing graph storage.", formatCompactBytes(routingBytes))
		}
		return 0, "No local routing/ graph detected; regional Valhalla tiles typically use 200 MiB to 4 GiB."

	default:
		return 0, ""
	}
}

func (s *engineStore) buildEngineStatus(
	ctx context.Context,
	client *http.Client,
	userStore *userStore,
	spec engineSpec,
	precomputedProbe *ServiceHealthStatus,
) EngineStatus {
	resolved := s.resolveEngine(spec)

	var probe ServiceHealthStatus
	var probeDone chan struct{}
	if resolved.Mode != "disabled" && resolved.URL != "" {
		if precomputedProbe != nil {
			probe = *precomputedProbe
		} else {
			probeDone = make(chan struct{})
			go func() {
				defer close(probeDone)
				probe = probeSingleHTTPService(ctx, client, spec.EnvKey, resolved.URL)
			}()
		}
	}

	storageBytes, storageNote := s.measureEngineStorage(ctx, spec, userStore)

	status := EngineStatus{
		ID:                spec.ID,
		Name:              spec.Name,
		Capability:        spec.Capability,
		Description:       spec.Description,
		Mode:              resolved.Mode,
		URL:               resolved.URL,
		ManagedDefaultURL: resolved.ManagedDefaultURL,
		ComposeProfile:    spec.ComposeProfile,
		Source:            resolved.Source,
		Status:            "unconfigured",
		StorageBytes:      storageBytes,
		StorageNote:       storageNote,
		CanRollback:       resolved.Previous != nil,
		UpdatedAt:         resolved.UpdatedAt,
	}
	if resolved.Previous != nil {
		status.PreviousMode = resolved.Previous.Mode
		status.PreviousURL = resolved.Previous.URL
	}
	if resolved.Mode == "disabled" || resolved.URL == "" {
		return status
	}

	if probeDone != nil {
		<-probeDone
	}
	status.Status = probe.Status
	status.ProbeURL = probe.ProbeURL
	status.HTTPStatus = probe.HTTPStatus
	status.LatencyMs = probe.LatencyMs
	status.Error = probe.Error
	return status
}

func defaultEngineOperatorBoundary() EngineOperatorBoundary {
	allowed := make([]string, len(allowlistedEngines))
	for i, spec := range allowlistedEngines {
		allowed[i] = spec.ID
	}
	return EngineOperatorBoundary{
		ZeroHostContainerSocket: true,
		TokenGatedMutations:     true,
		AllowedEngines:          allowed,
		ComposeFile:             "compose.pilot.yaml",
		Summary:                 "Constrained operator boundary: allowlisted Martin, Kiwix, and Valhalla HTTP endpoints only, token-gated writes with atomic rollback, independent Compose service lifecycle, and zero host container socket access.",
	}
}

func registerEnginesAPI(
	api huma.API,
	store *engineStore,
	userStore *userStore,
	opts serveOptions,
) {
	operatorSecurity := []map[string][]string{{"operatorBearer": {}}}
	var mutationMu sync.Mutex

	huma.Get(api, "/api/engines", func(ctx context.Context, _ *struct{}) (*enginesListResponse, error) {
		client, cleanup := engineProbeClient(opts.HTTPClient)
		defer cleanup()

		statuses := make([]EngineStatus, len(allowlistedEngines))
		var wg sync.WaitGroup
		for i, spec := range allowlistedEngines {
			wg.Add(1)
			go func(idx int, sp engineSpec) {
				defer wg.Done()
				statuses[idx] = store.buildEngineStatus(ctx, client, userStore, sp, nil)
			}(i, spec)
		}
		wg.Wait()

		resp := &enginesListResponse{CacheControl: "no-store"}
		resp.Body.Engines = statuses
		resp.Body.OperatorBoundary = defaultEngineOperatorBoundary()
		return resp, nil
	}, func(op *huma.Operation) {
		op.OperationID = "listEngines"
		op.Summary = "List optional engines (Martin, Kiwix, Valhalla) with live health, storage impact, and rollback state"
	})

	huma.Post(api, "/api/operator/engines/{engine}/verify", func(ctx context.Context, input *verifyEngineInput) (*engineVerifyResponse, error) {
		if err := authorizeOperator(opts.OperatorToken, input.Authorization, input.OperatorToken); err != nil {
			return nil, err
		}
		spec, ok := lookupEngineSpec(input.Engine)
		if !ok {
			return nil, huma.Error404NotFound(fmt.Sprintf("unknown optional engine %q (allowed: martin, kiwix, valhalla)", input.Engine))
		}
		mode, targetURL, err := store.resolveTargetConfig(spec, input.Body.Mode, input.Body.URL)
		if err != nil {
			return nil, huma.Error400BadRequest(err.Error())
		}
		result := EngineVerifyResult{
			Engine: spec.ID,
			Mode:   mode,
			URL:    targetURL,
			Status: "unconfigured",
		}
		if mode != "disabled" {
			client, cleanup := engineProbeClient(opts.HTTPClient)
			defer cleanup()
			probe := probeSingleHTTPService(ctx, client, spec.EnvKey, targetURL)
			result.Reachable = probe.Status == "healthy"
			result.Status = probe.Status
			result.ProbeURL = probe.ProbeURL
			result.HTTPStatus = probe.HTTPStatus
			result.LatencyMs = probe.LatencyMs
			result.Error = probe.Error
		}
		return &engineVerifyResponse{
			CacheControl: "no-store",
			Body:         result,
		}, nil
	}, func(op *huma.Operation) {
		op.OperationID = "verifyOperatorEngine"
		op.Summary = "Dry-run verify an optional engine endpoint without mutating persisted rig configuration"
		op.Security = operatorSecurity
		op.Errors = []int{
			http.StatusBadRequest,
			http.StatusUnauthorized,
			http.StatusForbidden,
			http.StatusNotFound,
			http.StatusServiceUnavailable,
		}
	})

	huma.Put(api, "/api/operator/engines/{engine}", func(ctx context.Context, input *updateEngineInput) (*engineStatusResponse, error) {
		if err := authorizeOperator(opts.OperatorToken, input.Authorization, input.OperatorToken); err != nil {
			return nil, err
		}
		spec, ok := lookupEngineSpec(input.Engine)
		if !ok {
			return nil, huma.Error404NotFound(fmt.Sprintf("unknown optional engine %q (allowed: martin, kiwix, valhalla)", input.Engine))
		}
		mode, targetURL, err := store.resolveTargetConfig(spec, input.Body.Mode, input.Body.URL)
		if err != nil {
			return nil, huma.Error400BadRequest(err.Error())
		}

		verifyFirst := true
		if input.Body.VerifyFirst != nil {
			verifyFirst = *input.Body.VerifyFirst
		}

		mutationMu.Lock()
		defer mutationMu.Unlock()

		client, cleanup := engineProbeClient(opts.HTTPClient)
		defer cleanup()

		stateDir := resolveStateDir(store.root, opts.StateDir)
		var verifiedProbe *ServiceHealthStatus

		if mode != "disabled" && verifyFirst {
			probe := probeSingleHTTPService(ctx, client, spec.EnvKey, targetURL)
			if probe.Status != "healthy" {
				reason := probe.Error
				if reason == "" {
					reason = "endpoint unreachable"
				}
				probeErr := fmt.Errorf("verification failed for %s (%s): %s. Active configuration preserved; check endpoint or use rollback to recover.", spec.Name, targetURL, reason)
				_ = runRecordedJob(stateDir, "engine-update", spec.ID, "operator-api", func() (int64, string, error) {
					return 0, fmt.Sprintf("rejected %s %s (%s)", spec.ID, mode, targetURL), probeErr
				})
				return nil, huma.Error422UnprocessableEntity(probeErr.Error())
			}
			verifiedProbe = &probe
		}

		if err := runRecordedJob(stateDir, "engine-update", spec.ID, "operator-api", func() (int64, string, error) {
			store.mu.Lock()
			defer store.mu.Unlock()

			current := store.resolveEngineLocked(spec)
			previous := current.Previous
			if current.Mode != mode || current.URL != targetURL {
				previous = &engineConfigSnapshot{
					Mode: current.Mode,
					URL:  current.URL,
				}
			}

			backupRecords := make(map[string]enginePersistedRecord, len(store.records))
			for k, v := range store.records {
				backupRecords[k] = v
			}

			store.records[spec.ID] = enginePersistedRecord{
				Mode:      mode,
				URL:       targetURL,
				UpdatedAt: store.now().UTC().Format(time.RFC3339),
				Previous:  previous,
			}
			if err := store.persistLocked(); err != nil {
				store.records = backupRecords
				return 0, "", err
			}
			if mode == "disabled" {
				return 0, fmt.Sprintf("disabled %s engine", spec.Name), nil
			}
			return 0, fmt.Sprintf("configured %s (%s: %s)", spec.Name, mode, targetURL), nil
		}); err != nil {
			if strings.Contains(err.Error(), "unreadable or corrupt") {
				return nil, huma.Error500InternalServerError("Unable to persist engine configuration: existing engines.json is unreadable or corrupt")
			}
			return nil, huma.Error500InternalServerError("Unable to persist engine configuration")
		}

		status := store.buildEngineStatus(ctx, client, userStore, spec, verifiedProbe)
		return &engineStatusResponse{
			CacheControl: "no-store",
			Body:         status,
		}, nil
	}, func(op *huma.Operation) {
		op.OperationID = "updateOperatorEngine"
		op.Summary = "Verify and atomically update an optional engine mode and endpoint with rollback snapshot"
		op.Security = operatorSecurity
		op.Errors = []int{
			http.StatusBadRequest,
			http.StatusUnauthorized,
			http.StatusForbidden,
			http.StatusNotFound,
			http.StatusUnprocessableEntity,
			http.StatusInternalServerError,
			http.StatusServiceUnavailable,
		}
	})

	huma.Post(api, "/api/operator/engines/{engine}/rollback", func(ctx context.Context, input *rollbackEngineInput) (*engineStatusResponse, error) {
		if err := authorizeOperator(opts.OperatorToken, input.Authorization, input.OperatorToken); err != nil {
			return nil, err
		}
		spec, ok := lookupEngineSpec(input.Engine)
		if !ok {
			return nil, huma.Error404NotFound(fmt.Sprintf("unknown optional engine %q (allowed: martin, kiwix, valhalla)", input.Engine))
		}

		mutationMu.Lock()
		defer mutationMu.Unlock()

		stateDir := resolveStateDir(store.root, opts.StateDir)

		var noPrevious bool
		err := runRecordedJob(stateDir, "engine-rollback", spec.ID, "operator-api", func() (int64, string, error) {
			store.mu.Lock()
			defer store.mu.Unlock()

			rec, exists := store.records[spec.ID]
			if !exists || rec.Previous == nil {
				noPrevious = true
				return 0, "", fmt.Errorf("no previous verified configuration available for %s", spec.Name)
			}

			backupRecords := make(map[string]enginePersistedRecord, len(store.records))
			for k, v := range store.records {
				backupRecords[k] = v
			}

			restored := *rec.Previous
			store.records[spec.ID] = enginePersistedRecord{
				Mode:      restored.Mode,
				URL:       restored.URL,
				UpdatedAt: store.now().UTC().Format(time.RFC3339),
				Previous:  nil,
			}
			if err := store.persistLocked(); err != nil {
				store.records = backupRecords
				return 0, "", err
			}
			if restored.Mode == "disabled" {
				return 0, fmt.Sprintf("rolled back %s to disabled", spec.Name), nil
			}
			return 0, fmt.Sprintf("rolled back %s to %s (%s)", spec.Name, restored.Mode, restored.URL), nil
		})
		if err != nil {
			if noPrevious {
				return nil, huma.Error409Conflict(err.Error())
			}
			return nil, huma.Error500InternalServerError("Unable to rollback engine configuration")
		}

		client, cleanup := engineProbeClient(opts.HTTPClient)
		defer cleanup()
		status := store.buildEngineStatus(ctx, client, userStore, spec, nil)
		return &engineStatusResponse{
			CacheControl: "no-store",
			Body:         status,
		}, nil
	}, func(op *huma.Operation) {
		op.OperationID = "rollbackOperatorEngine"
		op.Summary = "Atomically restore the previous verified configuration for an optional engine"
		op.Security = operatorSecurity
		op.Errors = []int{
			http.StatusUnauthorized,
			http.StatusForbidden,
			http.StatusNotFound,
			http.StatusConflict,
			http.StatusInternalServerError,
			http.StatusServiceUnavailable,
		}
	})
}
