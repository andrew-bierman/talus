package server

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/danielgtaylor/huma/v2"
	"golang.org/x/sys/unix"
)

const (
	acquisitionsSubdirName = "acquisitions"
	jobLogsSubdirName      = "job-logs"
	defaultAcquireScript   = "scripts/prepare-region.sh"
	maxJobLogBytes         = 256 << 10
	maxReturnedLogLines    = 400
	maxOutputLineBytes     = 16 << 10
	logTruncatedMarker     = "[talus] Log output capped at 256 KiB."
	maxCustomRegionSpanDeg = 6.0
	minCustomRegionSpanDeg = 0.001
	maxCustomTitleRunes    = 120
	serverLockFilename     = "server.lock"
	jobProcessFilename     = "process"
	subprocessStopGrace    = 3 * time.Second
	shutdownGrace          = 5 * time.Second
)

var (
	errJobAlreadyDone    = errors.New("job is already in a terminal state")
	errJobStillRunning   = errors.New("job is still running; cancel it before retrying")
	errNotAcquireJob     = errors.New("only regional acquisition jobs can be retried")
	errJobNotCancelable  = errors.New("only regional acquisition jobs can be canceled")
	errServerStopping    = errors.New("server is shutting down")
	curatedRegionIDAllow = map[string]bool{
		"leadville-central-rockies":   true,
		"san-juans-alpine-loop":       true,
		"moab-se-utah":                true,
		"colorado-statewide":          true,
		"utah-statewide":              true,
		"olympic-peninsula-wa":        true,
		"queenstown-southern-alps-nz": true,
	}
)

// isValidJobID matches ^job-[0-9TZ.:-]+-[0-9a-f]{8}$ without regex overhead.
func isValidJobID(s string) bool {
	if len(s) < 14 || !strings.HasPrefix(s, "job-") || s[len(s)-9] != '-' {
		return false
	}
	for i := 4; i < len(s)-9; i++ {
		c := s[i]
		if !((c >= '0' && c <= '9') || c == 'T' || c == 'Z' || c == '.' || c == ':' || c == '-') {
			return false
		}
	}
	for i := len(s) - 8; i < len(s); i++ {
		c := s[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

// isValidCustomRegionSlug matches ^[a-z0-9][a-z0-9._-]{0,63}$ without regex overhead.
func isValidCustomRegionSlug(s string) bool {
	if len(s) == 0 || len(s) > 64 {
		return false
	}
	c0 := s[0]
	if !((c0 >= 'a' && c0 <= 'z') || (c0 >= '0' && c0 <= '9')) {
		return false
	}
	for i := 1; i < len(s); i++ {
		c := s[i]
		if !((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '.' || c == '_' || c == '-') {
			return false
		}
	}
	return true
}

func isAcquireASCIIWhitespace(b byte) bool {
	return b == ' ' || b == '\t' || b == '\n' || b == '\f' || b == '\r'
}

// parseProgressKV matches (?:^|\s)PROGRESS=([0-9]{1,3})(?:\s|$) without regex overhead.
func parseProgressKV(s string) (int, bool) {
	const prefix = "PROGRESS="
	for offset := 0; offset < len(s); {
		rel := strings.Index(s[offset:], prefix)
		if rel < 0 {
			return 0, false
		}
		idx := offset + rel
		if idx == 0 || isAcquireASCIIWhitespace(s[idx-1]) {
			dStart := idx + len(prefix)
			dEnd := dStart
			val := 0
			for dEnd < len(s) && dEnd-dStart < 3 && s[dEnd] >= '0' && s[dEnd] <= '9' {
				val = val*10 + int(s[dEnd]-'0')
				dEnd++
			}
			if dEnd > dStart && (dEnd == len(s) || isAcquireASCIIWhitespace(s[dEnd])) {
				return val, true
			}
		}
		offset = idx + len(prefix)
	}
	return 0, false
}

// parseStageBanner matches ^==>\s*\[([^\]]+)\]\s*(.*)$ without regex overhead.
func parseStageBanner(s string) (bracket, tail string, ok bool) {
	if !strings.HasPrefix(s, "==>") {
		return "", "", false
	}
	i := 3
	for i < len(s) && isAcquireASCIIWhitespace(s[i]) {
		i++
	}
	if i >= len(s) || s[i] != '[' {
		return "", "", false
	}
	closeRel := strings.IndexByte(s[i+1:], ']')
	if closeRel <= 0 {
		return "", "", false
	}
	bracket = s[i+1 : i+1+closeRel]
	j := i + 1 + closeRel + 1
	for j < len(s) && isAcquireASCIIWhitespace(s[j]) {
		j++
	}
	tail = s[j:]
	if strings.IndexByte(tail, '\n') >= 0 {
		return "", "", false
	}
	return bracket, tail, true
}

type acquireJobSpec struct {
	Region       CatalogRegion
	IsCustom     bool
	SkipAerial   bool
	BuildRouting bool
}

type runningAcquireJob struct {
	cancel    context.CancelFunc
	startedAt time.Time
	mu        sync.Mutex
	canceled  bool
}

func (r *runningAcquireJob) markCanceled() {
	r.mu.Lock()
	r.canceled = true
	r.mu.Unlock()
	if r.cancel != nil {
		r.cancel()
	}
}

func (r *runningAcquireJob) isCanceled() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.canceled
}

type regionAcquirer struct {
	root          string
	stateDir      string
	defaultScript string

	mu        sync.Mutex
	running   map[string]*runningAcquireJob
	workerSem chan struct{}
	importMu  sync.Mutex
	wg        sync.WaitGroup
	stopping  bool
	stateLock *os.File
}

func newRegionAcquirer(root, stateDir, configuredScript string) *regionAcquirer {
	return &regionAcquirer{
		root:          root,
		stateDir:      stateDir,
		defaultScript: strings.TrimSpace(configuredScript),
		running:       map[string]*runningAcquireJob{},
		workerSem:     make(chan struct{}, 1),
	}
}

func allowlistedCatalogRegion(root, id string) (CatalogRegion, bool) {
	trimmed := strings.TrimSpace(id)
	if !curatedRegionIDAllow[trimmed] {
		return CatalogRegion{}, false
	}
	regions := evaluateCatalogRegions(root)
	for i := range regions {
		if regions[i].ID == trimmed {
			return regions[i], true
		}
	}
	return CatalogRegion{}, false
}

func slugifyCustomRegionID(title string) string {
	var b strings.Builder
	prevDash := false
	for _, r := range strings.ToLower(title) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
			prevDash = false
		} else if !prevDash && b.Len() > 0 {
			b.WriteByte('-')
			prevDash = true
		}
		if b.Len() >= 56 {
			break
		}
	}
	slug := strings.Trim(b.String(), "-._")
	if slug == "" || slug == "custom" || slug == "default" {
		var rnd [3]byte
		_, _ = rand.Read(rnd[:])
		slug = "region-" + hex.EncodeToString(rnd[:])
	}
	return slug
}

func validateCustomRegionRequest(rawID, rawTitle string, rawBBox []float64, skipAerial, buildRouting bool) (acquireJobSpec, error) {
	title := strings.TrimSpace(rawTitle)
	if title == "" {
		return acquireJobSpec{}, errValidation{"region title is required"}
	}
	if utf8.RuneCountInString(title) > maxCustomTitleRunes {
		return acquireJobSpec{}, errValidation{fmt.Sprintf("region title must not exceed %d characters", maxCustomTitleRunes)}
	}
	for _, r := range title {
		if unicode.IsControl(r) {
			return acquireJobSpec{}, errValidation{"region title must not contain control characters"}
		}
	}

	slug := strings.TrimSpace(rawID)
	if slug != "" {
		if slug == "custom" || slug == "default" || strings.Contains(slug, "..") || !isValidCustomRegionSlug(slug) {
			return acquireJobSpec{}, errValidation{"id must match ^[a-z0-9][a-z0-9._-]{0,63}$ and cannot be 'custom' or 'default'"}
		}
	} else {
		slug = slugifyCustomRegionID(title)
	}

	if len(rawBBox) != 4 {
		return acquireJobSpec{}, errValidation{"bbox must be [west, south, east, north] in WGS84 degrees"}
	}
	w, s, e, n := rawBBox[0], rawBBox[1], rawBBox[2], rawBBox[3]
	if math.IsNaN(w) || math.IsNaN(s) || math.IsNaN(e) || math.IsNaN(n) ||
		math.IsInf(w, 0) || math.IsInf(s, 0) || math.IsInf(e, 0) || math.IsInf(n, 0) {
		return acquireJobSpec{}, errValidation{"bbox coordinates must be finite numbers"}
	}
	if w < -180.0 || e > 180.0 || w >= e {
		return acquireJobSpec{}, errValidation{"bbox longitude must satisfy -180 <= west < east <= 180"}
	}
	if s < -85.0 || n > 85.0 || s >= n {
		return acquireJobSpec{}, errValidation{"bbox latitude must satisfy -85 <= south < north <= 85"}
	}
	lonSpan := e - w
	latSpan := n - s
	if lonSpan < minCustomRegionSpanDeg || latSpan < minCustomRegionSpanDeg {
		return acquireJobSpec{}, errValidation{"bbox width and height must each be at least 0.001 degrees"}
	}
	if lonSpan > maxCustomRegionSpanDeg+1e-9 || latSpan > maxCustomRegionSpanDeg+1e-9 {
		return acquireJobSpec{}, errValidation{fmt.Sprintf("custom region bbox span (%.2f° × %.2f°) exceeds the 6° × 6° limit", lonSpan, latSpan)}
	}

	bounds := [4]float64{w, s, e, n}
	bboxArg := formatCustomBBoxArg(bounds)
	areaDeg2 := lonSpan * latSpan
	estMB := max(int64(8), int64(math.Round(areaDeg2*28.0)))
	estBytes := estMB * 1024 * 1024

	recipe := fmt.Sprintf("scripts/prepare-region.sh --region custom --id %s --bbox %s --title %q --out reference-data/%s", slug, bboxArg, title, slug)
	if skipAerial {
		recipe += " --skip-aerial"
	}
	if buildRouting {
		recipe += " --with-routing-pbf"
	}

	region := CatalogRegion{
		ID:              slug,
		Name:            title,
		Subtitle:        fmt.Sprintf("Custom WGS84 corridor (%s)", bboxArg),
		Bounds:          bounds,
		EstimatedBytes:  estBytes,
		InstalledLayers: []string{},
		Datasets: []CatalogDataset{
			{
				Role:           "basemap",
				Title:          "Protomaps OpenStreetMap Vector Basemap (z0–z14)",
				EstimatedBytes: estBytes / 2,
				Source:         "https://docs.protomaps.com/basemaps/downloads",
				License:        "ODbL-1.0",
			},
			{
				Role:           "terrain",
				Title:          "USGS 3DEP / AWS Mapzen Terrarium Multidirectional Hillshade",
				EstimatedBytes: estBytes / 5,
				Source:         "https://registry.opendata.aws/terrain-tiles/",
				License:        "ODbL-1.0 / Public Domain",
			},
			{
				Role:           "elevation-dem",
				Title:          "Terrarium RGB 3D Elevation DEM (z9–z11)",
				EstimatedBytes: estBytes / 10,
				Source:         "https://registry.opendata.aws/terrain-tiles/",
				License:        "ODbL-1.0 / Public Domain",
			},
			{
				Role:           "contours",
				Title:          "20 m Topographic Vector Contour Lines",
				EstimatedBytes: estBytes - (estBytes / 2) - (estBytes / 5) - (estBytes / 10),
				Source:         "https://registry.opendata.aws/terrain-tiles/",
				License:        "ODbL-1.0 / Public Domain",
			},
		},
		RecipeCommand: recipe,
	}
	return acquireJobSpec{
		Region:       region,
		IsCustom:     true,
		SkipAerial:   skipAerial,
		BuildRouting: buildRouting,
	}, nil
}

func formatCustomBBoxArg(b [4]float64) string {
	return fmt.Sprintf("%.6f,%.6f,%.6f,%.6f", b[0], b[1], b[2], b[3])
}

func (a *regionAcquirer) enrichJobList(jobs []JobRecord) {
	a.mu.Lock()
	defer a.mu.Unlock()
	for i := range jobs {
		normalizeJobRecord(&jobs[i])
		if isTerminalJobStatus(jobs[i].Status) {
			jobs[i].Cancelable = false
			continue
		}
		if jobs[i].Kind == "acquire" || jobs[i].Action == "acquire" {
			_, inFlight := a.running[jobs[i].ID]
			jobs[i].Cancelable = inFlight || !isTerminalJobStatus(jobs[i].Status)
		}
	}
}

// claimStateDir takes the lock that marks this process as the server running
// jobs in the state directory. The kernel drops it when the process dies, so
// holding it proves that no earlier server is still working on its jobs.
func (a *regionAcquirer) claimStateDir() (bool, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.stateLock != nil {
		return true, nil
	}
	lock, err := os.OpenFile(filepath.Join(a.stateDir, serverLockFilename), os.O_CREATE|os.O_RDWR|unix.O_NOFOLLOW, 0600)
	if err != nil {
		return false, err
	}
	if err := unix.Flock(int(lock.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		lock.Close()
		if errors.Is(err, unix.EWOULDBLOCK) {
			return false, nil
		}
		return false, err
	}
	a.stateLock = lock
	return true, nil
}

// recoverInterruptedJobs closes out jobs a previous server left unfinished and
// removes their partial downloads and half-finished swaps. It does nothing while another live server
// uses the same state directory.
func (a *regionAcquirer) recoverInterruptedJobs() error {
	if strings.TrimSpace(a.stateDir) == "" {
		return nil
	}
	if _, err := os.Stat(a.stateDir); os.IsNotExist(err) {
		return nil // No job history. Do not create directories on an unmounted library.
	}
	claimed, err := a.claimStateDir()
	if err != nil || !claimed {
		return err
	}
	if err := failServerJobs(a.stateDir, time.Now().UTC()); err != nil {
		return err
	}
	err = recoverInterruptedSwaps(filepath.Clean(a.root), a.stateDir)
	workRoot := filepath.Join(a.stateDir, acquisitionsSubdirName)
	entries, readErr := readDirIfPresent(workRoot)
	err = errors.Join(err, readErr)
	for _, e := range entries {
		// Older releases let the script stage in .prep-* directories next to its output.
		jobDir := filepath.Join(workRoot, e.Name())
		stopOrphan(jobDir)
		if isValidJobID(e.Name()) || strings.HasPrefix(e.Name(), ".prep-") {
			err = errors.Join(err, os.RemoveAll(jobDir))
		}
	}
	return err
}

// stop refuses new jobs, records the unfinished ones as interrupted, and
// terminates their subprocesses. Use Wait to let the workers clean up.
func (a *regionAcquirer) stop() {
	a.mu.Lock()
	a.stopping = true
	handles := make(map[string]*runningAcquireJob, len(a.running))
	for id, handle := range a.running {
		handles[id] = handle
	}
	a.mu.Unlock()
	for id, handle := range handles {
		a.failJob(id, handle.startedAt, staleInterruptedJobError)
		handle.markCanceled()
	}
}

func (a *regionAcquirer) Wait(ctx context.Context) error {
	done := make(chan struct{})
	go func() {
		a.wg.Wait()
		close(done)
	}()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (a *regionAcquirer) resolveScriptPath() string {
	if a.defaultScript != "" {
		return a.defaultScript
	}
	if env := strings.TrimSpace(os.Getenv("TALUS_ACQUIRE_SCRIPT")); env != "" {
		return env
	}
	if _, err := os.Stat(defaultAcquireScript); err != nil {
		candidate := filepath.Join("..", "..", defaultAcquireScript)
		if _, candidateErr := os.Stat(candidate); candidateErr == nil {
			return candidate
		}
	}
	return defaultAcquireScript
}

func (a *regionAcquirer) startAcquire(region CatalogRegion, buildRouting bool, trigger string) (JobRecord, error) {
	if !curatedRegionIDAllow[region.ID] {
		return JobRecord{}, fmt.Errorf("region %q is not allowlisted", region.ID)
	}
	return a.startAcquireSpec(acquireJobSpec{Region: region, IsCustom: false, BuildRouting: buildRouting}, trigger)
}

func (a *regionAcquirer) startAcquireSpec(spec acquireJobSpec, trigger string) (JobRecord, error) {
	if strings.TrimSpace(a.stateDir) == "" {
		return JobRecord{}, errors.New("operator state directory is not configured")
	}
	if !spec.IsCustom && !curatedRegionIDAllow[spec.Region.ID] {
		return JobRecord{}, fmt.Errorf("region %q is not allowlisted", spec.Region.ID)
	}
	if !packIDSlugPattern.MatchString(spec.Region.ID) || strings.Contains(spec.Region.ID, "..") {
		return JobRecord{}, fmt.Errorf("invalid region ID %q", spec.Region.ID)
	}

	now := time.Now().UTC()
	boundsCopy := spec.Region.Bounds
	job := JobRecord{
		ID:             newJobID(now),
		Kind:           "acquire",
		Action:         "acquire",
		RegionID:       spec.Region.ID,
		Title:          spec.Region.Name,
		BBox:           &boundsCopy,
		Custom:         spec.IsCustom,
		SkipAerial:     spec.SkipAerial,
		BuildRouting:   spec.BuildRouting,
		Target:         spec.Region.ID,
		Trigger:        trigger,
		Status:         "queued",
		Stage:          "queued",
		Progress:       0,
		Cancelable:     true,
		StartedAt:      now.Format(time.RFC3339Nano),
		DurationMs:     0,
		BytesProcessed: spec.Region.EstimatedBytes,
		Detail:         fmt.Sprintf("queued regional acquisition for %s", spec.Region.Name),
	}

	jobCtx, cancel := context.WithCancel(context.Background())
	handle := &runningAcquireJob{
		cancel:    cancel,
		startedAt: now,
	}

	a.mu.Lock()
	if a.stopping {
		a.mu.Unlock()
		cancel()
		return JobRecord{}, errServerStopping
	}
	a.running[job.ID] = handle
	a.wg.Add(1)
	a.mu.Unlock()

	if err := upsertJobRecord(a.stateDir, job); err != nil {
		a.mu.Lock()
		delete(a.running, job.ID)
		a.mu.Unlock()
		a.wg.Done()
		cancel()
		return JobRecord{}, err
	}
	// Claim here too: the state directory may not have existed at startup.
	if _, err := a.claimStateDir(); err != nil {
		log.Printf("warning: lock operator state: %v", err)
	}

	go func() {
		defer a.wg.Done()
		defer func() {
			cancel()
			a.mu.Lock()
			delete(a.running, job.ID)
			a.mu.Unlock()
		}()
		a.runAcquireWorker(jobCtx, handle, job.ID, now, spec)
	}()

	return job, nil
}

func (a *regionAcquirer) cancelJob(jobID string) (JobRecord, error) {
	trimmed := strings.TrimSpace(jobID)
	if !isValidJobID(trimmed) {
		return JobRecord{}, os.ErrNotExist
	}

	a.mu.Lock()
	handle := a.running[trimmed]
	a.mu.Unlock()

	if handle != nil {
		handle.markCanceled()
	}

	now := time.Now().UTC()
	updated, err := mutateJobRecord(a.stateDir, trimmed, func(rec *JobRecord) error {
		if isTerminalJobStatus(rec.Status) {
			return errJobAlreadyDone
		}
		if rec.Kind != "acquire" && rec.Action != "acquire" {
			return errJobNotCancelable // Nothing would stop, and the job overwrites the record when it ends.
		}
		started, parseErr := time.Parse(time.RFC3339Nano, rec.StartedAt)
		if parseErr != nil {
			started = now
		}
		rec.Status = "canceled"
		rec.Stage = "canceled"
		rec.Cancelable = false
		rec.FinishedAt = now.Format(time.RFC3339Nano)
		rec.DurationMs = max(int64(0), now.Sub(started).Milliseconds())
		rec.Error = "canceled by operator"
		rec.Detail = fmt.Sprintf("canceled acquisition for %s", rec.RegionID)
		return nil
	})
	if err != nil {
		return JobRecord{}, err
	}

	_ = appendSingleJobLogLine(a.stateDir, trimmed, "[talus] Acquisition canceled by operator.")
	return updated, nil
}

func (a *regionAcquirer) retryJob(jobID string) (JobRecord, CatalogRegion, error) {
	trimmed := strings.TrimSpace(jobID)
	if !isValidJobID(trimmed) {
		return JobRecord{}, CatalogRegion{}, os.ErrNotExist
	}
	records, err := readJobRecords(a.stateDir)
	if err != nil {
		return JobRecord{}, CatalogRegion{}, err
	}
	var found *JobRecord
	for i := range records {
		if records[i].ID == trimmed {
			rec := records[i]
			found = &rec
			break
		}
	}
	if found == nil {
		return JobRecord{}, CatalogRegion{}, os.ErrNotExist
	}
	if found.Kind != "acquire" && found.Action != "acquire" {
		return JobRecord{}, CatalogRegion{}, errNotAcquireJob
	}
	if !isTerminalJobStatus(found.Status) {
		return JobRecord{}, CatalogRegion{}, errJobStillRunning
	}

	regionID := strings.TrimSpace(found.RegionID)
	if regionID == "" {
		regionID = strings.TrimSpace(found.Target)
	}

	if found.Custom {
		if found.BBox == nil {
			return JobRecord{}, CatalogRegion{}, errValidation{"custom acquisition job is missing stored bbox"}
		}
		b := *found.BBox
		spec, vErr := validateCustomRegionRequest(regionID, found.Title, []float64{b[0], b[1], b[2], b[3]}, found.SkipAerial, found.BuildRouting)
		if vErr != nil {
			return JobRecord{}, CatalogRegion{}, vErr
		}
		newJob, startErr := a.startAcquireSpec(spec, "operator-retry")
		if startErr != nil {
			return JobRecord{}, CatalogRegion{}, startErr
		}
		return newJob, spec.Region, nil
	}

	region, ok := allowlistedCatalogRegion(a.root, regionID)
	if !ok {
		return JobRecord{}, CatalogRegion{}, os.ErrNotExist
	}
	newJob, err := a.startAcquire(region, found.BuildRouting, "operator-retry")
	if err != nil {
		return JobRecord{}, CatalogRegion{}, err
	}
	return newJob, region, nil
}

func buildAcquireScriptArgs(spec acquireJobSpec, outDir string) []string {
	var args []string
	if !spec.IsCustom {
		args = []string{"--region", spec.Region.ID, "--out", outDir}
	} else {
		args = []string{
			"--region", "custom",
			"--id", spec.Region.ID,
			"--bbox", formatCustomBBoxArg(spec.Region.Bounds),
			"--title", spec.Region.Name,
			"--out", outDir,
		}
		if spec.SkipAerial {
			args = append(args, "--skip-aerial")
		}
	}
	if spec.BuildRouting {
		args = append(args, "--with-routing-pbf")
	}
	return args
}

func (a *regionAcquirer) runAcquireWorker(ctx context.Context, handle *runningAcquireJob, jobID string, startedAt time.Time, spec acquireJobSpec) {
	// Single-active-job execution semaphore: at most one prepare-region.sh subprocess runs at a time,
	// while queued jobs can still be canceled instantaneously via ctx.Done().
	select {
	case a.workerSem <- struct{}{}:
		defer func() { <-a.workerSem }()
	case <-ctx.Done():
		return
	}

	region := spec.Region
	logWriter, err := openCappedJobLog(a.stateDir, jobID)
	if err != nil {
		a.failJob(jobID, startedAt, fmt.Sprintf("open job log: %v", err))
		return
	}
	defer logWriter.Close()

	_ = logWriter.WriteLine(fmt.Sprintf("[talus] Starting regional acquisition for %s (%s) [%s]", region.ID, region.Name, formatCustomBBoxArg(region.Bounds)))

	if handle.isCanceled() || ctx.Err() != nil {
		return
	}

	rawScript := a.resolveScriptPath()
	absScript, absErr := filepath.Abs(rawScript)
	if absErr != nil {
		absScript = rawScript
	}
	scriptInfo, statErr := os.Stat(absScript)
	if statErr != nil || scriptInfo.IsDir() {
		msg := fmt.Sprintf("acquisition script not found: %s", rawScript)
		_ = logWriter.WriteLine("[talus] ERROR: " + msg)
		a.failJob(jobID, startedAt, msg)
		return
	}

	acqBaseDir, err := filepath.Abs(filepath.Join(a.stateDir, acquisitionsSubdirName))
	if err != nil {
		_ = logWriter.WriteLine(fmt.Sprintf("[talus] ERROR: resolve acquisitions dir: %v", err))
		a.failJob(jobID, startedAt, err.Error())
		return
	}
	if err := os.MkdirAll(acqBaseDir, 0700); err != nil {
		_ = logWriter.WriteLine(fmt.Sprintf("[talus] ERROR: prepare acquisitions dir: %v", err))
		a.failJob(jobID, startedAt, err.Error())
		return
	}
	// The script stages next to --out, so a private parent lets the server remove
	// everything a killed run leaves behind.
	jobDir := filepath.Join(acqBaseDir, jobID)
	if err := os.Mkdir(jobDir, 0700); err != nil {
		_ = logWriter.WriteLine(fmt.Sprintf("[talus] ERROR: prepare job dir: %v", err))
		a.failJob(jobID, startedAt, err.Error())
		return
	}
	defer os.RemoveAll(jobDir)
	// Do NOT pre-create outDir: scripts/prepare-region.sh enforces no-clobber and atomically renames into --out.
	outDir := filepath.Join(jobDir, "out")

	curStage := "starting"
	curProgress := 5
	_, _ = mutateJobRecord(a.stateDir, jobID, func(rec *JobRecord) error {
		if isTerminalJobStatus(rec.Status) {
			return nil
		}
		rec.Status = "running"
		rec.Stage = curStage
		rec.Progress = curProgress
		rec.Cancelable = true
		rec.Detail = fmt.Sprintf("running regional preparation for %s", region.Name)
		return nil
	})

	scriptArgs := buildAcquireScriptArgs(spec, outDir)
	var cmd *exec.Cmd
	if scriptInfo.Mode()&0111 != 0 {
		cmd = exec.CommandContext(ctx, absScript, scriptArgs...)
	} else {
		bashArgs := append([]string{absScript}, scriptArgs...)
		cmd = exec.CommandContext(ctx, "bash", bashArgs...)
	}
	cmd.Env = buildAcquireCommandEnv(a.stateDir)
	reapGroup := terminateGroupOnCancel(cmd)

	pr, pw := io.Pipe()
	cmd.Stdout = pw
	cmd.Stderr = pw

	if startErr := cmd.Start(); startErr != nil {
		_ = pw.Close()
		_ = pr.Close()
		msg := fmt.Sprintf("start acquisition script: %v", startErr)
		_ = logWriter.WriteLine("[talus] ERROR: " + msg)
		a.failJob(jobID, startedAt, msg)
		return
	}

	recordProcess(jobDir, cmd.Process.Pid)
	streamDone := make(chan struct{})
	var lastNonEmptyLine string
	go func() {
		defer close(streamDone)
		forEachOutputLine(pr, func(line string) {
			_ = logWriter.WriteLine(line)
			if trimmed := strings.TrimSpace(line); trimmed != "" {
				lastNonEmptyLine = trimmed
			}
			nextStage, nextProg, changed := parseAcquireProgressLine(line, curStage, curProgress)
			if changed && !handle.isCanceled() {
				curStage = nextStage
				curProgress = nextProg
				stageCopy := curStage
				progCopy := curProgress
				_, _ = mutateJobRecord(a.stateDir, jobID, func(rec *JobRecord) error {
					if isTerminalJobStatus(rec.Status) {
						return nil
					}
					rec.Status = "running"
					rec.Stage = stageCopy
					rec.Progress = progCopy
					rec.Cancelable = true
					return nil
				})
			}
		})
	}()

	waitErr := cmd.Wait()
	reapGroup()
	_ = pw.Close()
	<-streamDone
	_ = pr.Close()

	if handle.isCanceled() || ctx.Err() != nil {
		return
	}
	if waitErr != nil {
		errDetail := waitErr.Error()
		if lastNonEmptyLine != "" {
			errDetail = fmt.Sprintf("%s (%v)", lastNonEmptyLine, waitErr)
		}
		_ = logWriter.WriteLine("[talus] ERROR: " + errDetail)
		a.failJob(jobID, startedAt, errDetail)
		return
	}

	_, _ = mutateJobRecord(a.stateDir, jobID, func(rec *JobRecord) error {
		if isTerminalJobStatus(rec.Status) {
			return nil
		}
		rec.Status = "running"
		rec.Stage = "importing"
		rec.Progress = 95
		rec.Cancelable = true
		rec.Detail = fmt.Sprintf("verifying and importing %s archives and trip pack", region.ID)
		return nil
	})
	_ = logWriter.WriteLine("[talus] Verifying regional archives and trip pack before live import...")

	a.importMu.Lock()
	if handle.isCanceled() || ctx.Err() != nil {
		a.importMu.Unlock()
		return
	}
	importedIDs, packID, importedBytes, impErr := importAcquiredRegionOutput(a.root, a.stateDir, region.ID, outDir, handle.isCanceled)
	a.importMu.Unlock()

	if handle.isCanceled() || ctx.Err() != nil {
		return
	}
	if impErr != nil {
		_ = logWriter.WriteLine("[talus] ERROR: verification/import failed: " + impErr.Error())
		a.failJob(jobID, startedAt, impErr.Error())
		return
	}

	if spec.BuildRouting {
		if handle.isCanceled() || ctx.Err() != nil {
			return
		}
		_, _ = mutateJobRecord(a.stateDir, jobID, func(rec *JobRecord) error {
			if isTerminalJobStatus(rec.Status) {
				return nil
			}
			rec.Status = "running"
			rec.Stage = "building-routing"
			rec.Progress = 97
			rec.Cancelable = true
			rec.Detail = fmt.Sprintf("building Valhalla routing graph for %s", region.ID)
			return nil
		})
		a.maybeBuildValhallaRoutingTiles(ctx, handle, logWriter, jobID, region.ID, outDir)
		if handle.isCanceled() || ctx.Err() != nil {
			return
		}
	}

	_ = logWriter.WriteLine(fmt.Sprintf("[talus] Completed live import for %s: %d archives, pack %s (%d bytes).", region.ID, len(importedIDs), packID, importedBytes))
	finish := time.Now().UTC()
	_, _ = mutateJobRecord(a.stateDir, jobID, func(rec *JobRecord) error {
		if isTerminalJobStatus(rec.Status) {
			return nil
		}
		rec.Status = "completed"
		rec.Stage = "completed"
		rec.Progress = 100
		rec.Cancelable = false
		rec.FinishedAt = finish.Format(time.RFC3339Nano)
		rec.DurationMs = max(int64(0), finish.Sub(startedAt).Milliseconds())
		rec.BytesProcessed = importedBytes
		rec.ImportedArchives = importedIDs
		rec.PackID = packID
		rec.Detail = fmt.Sprintf("imported %d regional archives and trip pack %s", len(importedIDs), packID)
		rec.Error = ""
		return nil
	})
}

// forEachOutputLine reads a subprocess's output to the end. Progress meters
// redraw one line with carriage returns, so only the last state of each line
// counts. Overlong lines arrive in pieces: an unread pipe blocks the writer.
func forEachOutputLine(output io.Reader, handle func(line string)) {
	reader := bufio.NewReaderSize(output, maxOutputLineBytes)
	for {
		raw, _, err := reader.ReadLine()
		if err != nil {
			return
		}
		line := strings.TrimRight(string(raw), "\r")
		handle(strings.ToValidUTF8(line[strings.LastIndexByte(line, '\r')+1:], ""))
	}
}

// terminateGroupOnCancel runs cmd in its own process group. Canceling its
// context sends SIGTERM so preparation scripts can remove their scratch files.
// The returned function, called after Wait, kills whatever is left: processes
// that ignored the signal, or children of a script that died on its own.
func terminateGroupOnCancel(cmd *exec.Cmd) func() {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		return syscall.Kill(-cmd.Process.Pid, syscall.SIGTERM)
	}
	cmd.WaitDelay = subprocessStopGrace
	return func() { _ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
}

// processStart identifies a running process beyond its reusable ID. It is empty
// when the process is gone or the system has no /proc.
func processStart(pid int) string {
	stat, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
	if err != nil {
		return ""
	}
	// The command name may contain spaces. The start time is field 22.
	fields := strings.Fields(string(stat[bytes.LastIndexByte(stat, ')')+1:]))
	if len(fields) < 20 {
		return ""
	}
	return fields[19]
}

// recordProcess notes a job's process group so that the next server can stop it
// if this one is killed.
func recordProcess(jobDir string, pid int) {
	if start := processStart(pid); start != "" {
		_ = os.WriteFile(filepath.Join(jobDir, jobProcessFilename), fmt.Appendf(nil, "%d %s", pid, start), 0600)
	}
}

// stopOrphan ends the process group a killed server left working in jobDir.
func stopOrphan(jobDir string) {
	data, err := os.ReadFile(filepath.Join(jobDir, jobProcessFilename))
	if err != nil {
		return
	}
	pidText, start, _ := strings.Cut(string(data), " ")
	pid, err := strconv.Atoi(pidText)
	if err != nil || pid <= 1 || start == "" || processStart(pid) != start {
		return
	}
	log.Printf("stopping acquisition process group %d left by a killed server", pid)
	_ = syscall.Kill(-pid, syscall.SIGTERM)
	for deadline := time.Now().Add(subprocessStopGrace); time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		if syscall.Kill(-pid, 0) == syscall.ESRCH {
			return
		}
	}
	_ = syscall.Kill(-pid, syscall.SIGKILL)
}

func (a *regionAcquirer) failJob(jobID string, startedAt time.Time, errMsg string) {
	finish := time.Now().UTC()
	_, _ = mutateJobRecord(a.stateDir, jobID, func(rec *JobRecord) error {
		if isTerminalJobStatus(rec.Status) {
			return nil
		}
		rec.Status = "failed"
		rec.Stage = "failed"
		rec.Cancelable = false
		rec.FinishedAt = finish.Format(time.RFC3339Nano)
		rec.DurationMs = max(int64(0), finish.Sub(startedAt).Milliseconds())
		rec.Error = errMsg
		return nil
	})
}

func buildAcquireCommandEnv(stateDir string) []string {
	env := os.Environ()
	hasValidTmp := false
	for _, kv := range env {
		if val, ok := strings.CutPrefix(kv, "TMPDIR="); ok {
			cleaned := filepath.Clean(strings.TrimSpace(val))
			if cleaned != "" && cleaned != "/tmp" && !strings.HasPrefix(cleaned, "/tmp/") {
				hasValidTmp = true
			}
		}
	}
	if !hasValidTmp && strings.TrimSpace(stateDir) != "" {
		safeTmp := filepath.Join(filepath.Clean(stateDir), "tmp")
		_ = os.MkdirAll(safeTmp, 0700)
		filtered := make([]string, 0, len(env)+1)
		for _, kv := range env {
			if !strings.HasPrefix(kv, "TMPDIR=") {
				filtered = append(filtered, kv)
			}
		}
		filtered = append(filtered, "TMPDIR="+safeTmp)
		return filtered
	}
	return env
}

func parseAcquireProgressLine(line, curStage string, curProgress int) (string, int, bool) {
	trimmed := strings.TrimSpace(line)
	if trimmed == "" {
		return curStage, curProgress, false
	}

	nextStage := curStage
	nextProg := curProgress

	if v, ok := parseProgressKV(trimmed); ok {
		clamped := min(94, max(curProgress, v))
		nextProg = clamped
	}
	if rest, ok := strings.CutPrefix(trimmed, "STAGE="); ok && len(rest) > 0 && strings.IndexByte(rest, '\n') < 0 {
		if label := strings.TrimSpace(rest); label != "" {
			nextStage = label
		}
	}

	switch {
	case strings.HasPrefix(trimmed, "==> [Stage 1]"):
		nextStage = "Stage 1/4: Extracting Protomaps basemap"
		nextProg = max(nextProg, 15)
	case strings.HasPrefix(trimmed, "==> [Stage 2]"):
		if strings.Contains(trimmed, "Skipping") {
			nextStage = "Stage 2/4: Skipping US-only land overlays"
		} else {
			nextStage = "Stage 2/4: Acquiring BLM & USFS MVUM overlays"
		}
		nextProg = max(nextProg, 35)
	case strings.HasPrefix(trimmed, "==> [Stage 3b]"):
		nextStage = "Stage 3b/4: Acquiring USGS aerial imagery"
		nextProg = max(nextProg, 70)
	case strings.HasPrefix(trimmed, "==> [Stage 3]"):
		if strings.Contains(trimmed, "Skipping") {
			nextStage = "Stage 3/4: Skipping US-only 3DEP terrain"
		} else {
			nextStage = "Stage 3/4: Building 3DEP hillshade & contours"
		}
		nextProg = max(nextProg, 55)
	case strings.HasPrefix(trimmed, "==> [Stage 4b]"):
		nextStage = "Stage 4b/4: Building trip pack & collection"
		nextProg = max(nextProg, 88)
	case strings.HasPrefix(trimmed, "==> [Stage 4]"):
		nextStage = "Stage 4/4: Extracting regional POIs"
		nextProg = max(nextProg, 80)
	case strings.HasPrefix(trimmed, "==> [Synthetic]"):
		nextStage = "Generating regional layers"
		nextProg = max(nextProg, 40)
	case strings.HasPrefix(trimmed, "==> Completed"):
		nextStage = "Finalizing regional bundle"
		nextProg = max(nextProg, 92)
	default:
		if bracket, tail, ok := parseStageBanner(trimmed); ok {
			label := strings.TrimSpace(tail)
			if label == "" {
				label = strings.TrimSpace(bracket)
			}
			if label != "" {
				nextStage = label
			}
			nextProg = min(90, max(nextProg, curProgress+15))
		}
	}

	return nextStage, nextProg, nextStage != curStage || nextProg != curProgress
}

type cappedJobLog struct {
	mu      sync.Mutex
	file    *os.File
	written int64
	capped  bool
}

func jobLogFilePath(stateDir, jobID string) (string, error) {
	if strings.TrimSpace(stateDir) == "" || !isValidJobID(jobID) {
		return "", errors.New("invalid job log path")
	}
	return filepath.Join(filepath.Clean(stateDir), jobLogsSubdirName, jobID+".log"), nil
}

func openCappedJobLog(stateDir, jobID string) (*cappedJobLog, error) {
	path, err := jobLogFilePath(stateDir, jobID)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY|unix.O_NOFOLLOW, 0600)
	if err != nil {
		return nil, err
	}
	info, err := f.Stat()
	var size int64
	if err == nil {
		size = info.Size()
	}
	return &cappedJobLog{file: f, written: size, capped: size >= maxJobLogBytes}, nil
}

func (l *cappedJobLog) WriteLine(line string) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.file == nil || l.capped {
		return nil
	}
	clean := strings.TrimRight(line, "\r\n") + "\n"
	remaining := int64(maxJobLogBytes) - l.written
	if int64(len(clean)) > remaining {
		if remaining > 0 {
			_, _ = l.file.WriteString(clean[:remaining])
		}
		_, _ = l.file.WriteString("\n" + logTruncatedMarker + "\n")
		l.written = maxJobLogBytes
		l.capped = true
		return nil
	}
	n, err := l.file.WriteString(clean)
	l.written += int64(n)
	return err
}

func (l *cappedJobLog) Close() error {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.file == nil {
		return nil
	}
	_ = l.file.Sync()
	err := l.file.Close()
	l.file = nil
	return err
}

func appendSingleJobLogLine(stateDir, jobID, line string) error {
	logger, err := openCappedJobLog(stateDir, jobID)
	if err != nil {
		return err
	}
	defer logger.Close()
	return logger.WriteLine(line)
}

func readJobLogLines(stateDir, jobID string) ([]string, bool, error) {
	path, err := jobLogFilePath(stateDir, jobID)
	if err != nil {
		return nil, false, err
	}
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return []string{}, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	if len(data) == 0 {
		return []string{}, false, nil
	}
	truncated := len(data) >= maxJobLogBytes || bytes.Contains(data, []byte(logTruncatedMarker))
	body := bytes.TrimSuffix(data, []byte("\n"))
	// Scan backwards to decode at most maxReturnedLogLines without allocating strings for discarded prefix lines.
	start := 0
	lineCount := 1
	for i := len(body) - 1; i >= 0; i-- {
		if body[i] == '\n' {
			if lineCount == maxReturnedLogLines {
				start = i + 1
				truncated = true
				break
			}
			lineCount++
		}
	}
	tail := body[start:]
	lines := make([]string, 0, lineCount)
	for {
		nl := bytes.IndexByte(tail, '\n')
		var lineBytes []byte
		if nl < 0 {
			lineBytes = tail
		} else {
			lineBytes = tail[:nl]
		}
		for len(lineBytes) > 0 && lineBytes[len(lineBytes)-1] == '\r' {
			lineBytes = lineBytes[:len(lineBytes)-1]
		}
		lines = append(lines, string(lineBytes))
		if nl < 0 {
			break
		}
		tail = tail[nl+1:]
	}
	return lines, truncated, nil
}

func acquireParallel(count int, fn func(int) error) error {
	if count <= 1 {
		for i := 0; i < count; i++ {
			if err := fn(i); err != nil {
				return err
			}
		}
		return nil
	}
	workers := min(count, max(1, min(4, runtime.GOMAXPROCS(0))))
	errs := make([]error, count)
	var next atomic.Int64
	var wg sync.WaitGroup
	wg.Add(workers)
	for range workers {
		go func() {
			defer wg.Done()
			for {
				idx := int(next.Add(1) - 1)
				if idx >= count {
					return
				}
				errs[idx] = fn(idx)
			}
		}()
	}
	wg.Wait()
	for _, err := range errs {
		if err != nil {
			return err
		}
	}
	return nil
}

func importAcquiredRegionOutput(root, stateDir, regionID, outDir string, isCanceled func() bool) ([]string, string, int64, error) {
	if !packIDSlugPattern.MatchString(regionID) || strings.Contains(regionID, "..") {
		return nil, "", 0, fmt.Errorf("invalid region pack ID %q", regionID)
	}
	libOut := filepath.Join(outDir, "library")
	libDirs, err := os.ReadDir(libOut)
	if err != nil {
		return nil, "", 0, fmt.Errorf("acquired output is missing library directory: %w", err)
	}

	var verifiedEntries []entry
	var totalBytes int64
	for _, d := range libDirs {
		if !d.IsDir() || strings.HasPrefix(d.Name(), ".") {
			continue
		}
		if !digest.MatchString(d.Name()) {
			return nil, "", 0, fmt.Errorf("unexpected non-digest directory in acquired library: %s", d.Name())
		}
		item, err := readFlatEntry(libOut, d.Name())
		if err != nil {
			return nil, "", 0, fmt.Errorf("invalid archive manifest %s: %w", d.Name(), err)
		}
		verifiedEntries = append(verifiedEntries, item)
		totalBytes += item.Bytes
	}
	if len(verifiedEntries) == 0 {
		return nil, "", 0, errors.New("acquired library contains zero verified archives")
	}
	sort.Slice(verifiedEntries, func(i, j int) bool {
		return verifiedEntries[i].ID < verifiedEntries[j].ID
	})

	packOut := filepath.Join(outDir, "trip-pack")
	packManifest, err := readPackManifest(packOut)
	if err != nil {
		return nil, "", 0, fmt.Errorf("acquired trip-pack manifest invalid: %w", err)
	}
	for _, pf := range packManifest.Files {
		totalBytes += pf.Bytes
	}

	packsRoot := filepath.Join(filepath.Clean(stateDir), packsSubdirName)
	if err := os.MkdirAll(packsRoot, 0755); err != nil {
		return nil, "", 0, err
	}

	cleanRoot := filepath.Clean(root)
	if err := os.MkdirAll(cleanRoot, 0755); err != nil {
		return nil, "", 0, err
	}
	var stageMu sync.Mutex
	var cancelMu sync.Mutex
	checkCanceled := func() bool {
		if isCanceled == nil {
			return false
		}
		cancelMu.Lock()
		defer cancelMu.Unlock()
		return isCanceled()
	}
	stagedArchives := map[string]string{} // archive ID to staging directory
	verifiedSource := map[string]bool{}   // archive ID already SHA-256 verified in libOut
	var stagedPackDir string
	committed := false
	defer func() {
		if !committed {
			stageMu.Lock()
			for _, stageDir := range stagedArchives {
				_ = os.RemoveAll(stageDir)
			}
			stageMu.Unlock()
			if stagedPackDir != "" {
				_ = os.RemoveAll(stagedPackDir)
			}
		}
	}()

	// Stage and SHA-256 verify the archives activeRoot lacks in a single parallel
	// copy+hash pass before any live rename. Archives already present in activeRoot
	// still verify their acquired copy once so tampered outputs are always rejected.
	stageMissing := func(activeRoot string) error {
		return acquireParallel(len(verifiedEntries), func(i int) error {
			item := verifiedEntries[i]
			if checkCanceled() {
				return context.Canceled
			}
			stageMu.Lock()
			alreadyStaged := stagedArchives[item.ID] != ""
			alreadyVerified := verifiedSource[item.ID]
			stageMu.Unlock()
			if alreadyStaged {
				return nil
			}
			existingItem, readErr := readFlatEntry(activeRoot, item.ID)
			if readErr == nil && verifyFlatArchive(activeRoot, existingItem) == nil {
				if !alreadyVerified {
					if err := verifyFlatArchive(libOut, item); err != nil {
						return fmt.Errorf("archive %s failed SHA-256 verification: %w", item.ID, err)
					}
					stageMu.Lock()
					verifiedSource[item.ID] = true
					stageMu.Unlock()
				}
				return nil
			}
			stageDir, err := os.MkdirTemp(cleanRoot, ".acquire-archive-")
			if err != nil {
				return err
			}
			stageMu.Lock()
			stagedArchives[item.ID] = stageDir
			stageMu.Unlock()

			srcArchive := filepath.Join(libOut, item.ID, item.filename())
			dstArchive := filepath.Join(stageDir, item.filename())
			copiedBytes, copiedHash, err := copyAndSyncFile(srcArchive, dstArchive)
			if err != nil {
				return fmt.Errorf("archive %s failed SHA-256 verification: %w", item.ID, err)
			}
			if copiedBytes != item.Bytes || copiedHash != item.SHA256 {
				return fmt.Errorf("archive %s failed SHA-256 verification: checksum or size mismatch", item.ID)
			}
			srcManifest := filepath.Join(libOut, item.ID, "manifest.json")
			dstManifest := filepath.Join(stageDir, "manifest.json")
			if _, _, err := copyAndSyncFile(srcManifest, dstManifest); err != nil {
				return err
			}
			if err := os.Chmod(stageDir, 0755); err != nil {
				return err
			}
			if err := syncDirectory(stageDir); err != nil {
				return err
			}
			stageMu.Lock()
			verifiedSource[item.ID] = true
			stageMu.Unlock()
			return nil
		})
	}

	// Stage trip-pack into <state>/packs/.acquire-pack-* in a single parallel
	// copy+hash pass, checking each file's copied size and SHA-256 against the
	// manifest instead of hashing the multi-GB files three separate times.
	stagedPackDir, err = os.MkdirTemp(packsRoot, ".acquire-pack-"+regionID+"-")
	if err != nil {
		return nil, "", 0, err
	}
	if _, _, err := copyAndSyncFile(filepath.Join(packOut, packManifestName), filepath.Join(stagedPackDir, packManifestName)); err != nil {
		return nil, "", 0, fmt.Errorf("acquired trip-pack manifest copy failed: %w", err)
	}
	if sigInfo, sigErr := os.Stat(filepath.Join(packOut, packSigFilename)); sigErr == nil && sigInfo.Mode().IsRegular() && sigInfo.Size() <= maxSigFileBytes {
		if _, _, err := copyAndSyncFile(filepath.Join(packOut, packSigFilename), filepath.Join(stagedPackDir, packSigFilename)); err != nil {
			return nil, "", 0, err
		}
	}
	if err := acquireParallel(len(packManifest.Files), func(i int) error {
		if checkCanceled() {
			return context.Canceled
		}
		pf := packManifest.Files[i]
		copiedBytes, copiedHash, err := copyAndSyncFile(filepath.Join(packOut, pf.Name), filepath.Join(stagedPackDir, pf.Name))
		if err != nil {
			return fmt.Errorf("acquired trip-pack failed SHA-256 verification: %w", err)
		}
		if copiedBytes != pf.Bytes || copiedHash != pf.SHA256 {
			return fmt.Errorf("acquired trip-pack failed SHA-256 verification: checksum or file size mismatch: %s", pf.Name)
		}
		return nil
	}); err != nil {
		return nil, "", 0, err
	}
	if _, err := readPackManifest(stagedPackDir); err != nil {
		return nil, "", 0, fmt.Errorf("staged trip-pack verification failed: %w", err)
	}
	if err := os.Chmod(stagedPackDir, 0755); err != nil {
		return nil, "", 0, err
	}
	if err := syncDirectory(stagedPackDir); err != nil {
		return nil, "", 0, err
	}

	// Copy without the library lock, then hold it only for the renames. If another
	// collection went live in between, stage what that one lacks and look again.
	liveDir := func() (string, os.FileInfo, error) {
		dir, err := resolveActiveLibrary(cleanRoot)
		if err != nil {
			return "", nil, fmt.Errorf("resolve active library: %w", err)
		}
		info, err := os.Stat(dir)
		return dir, info, err
	}
	var activeRoot string
	for {
		dir, before, err := liveDir()
		if err != nil {
			return nil, "", 0, err
		}
		if err := stageMissing(dir); err != nil {
			return nil, "", 0, err
		}
		if checkCanceled() {
			return nil, "", 0, context.Canceled
		}
		unlock, err := lockLibrary(cleanRoot)
		if err != nil {
			return nil, "", 0, err
		}
		if _, after, err := liveDir(); err == nil && os.SameFile(before, after) {
			defer unlock()
			activeRoot = dir
			break
		}
		unlock()
	}

	// Atomically promote staged archives into activeRoot.
	for id, stageDir := range stagedArchives {
		targetDir := filepath.Join(activeRoot, id)
		if _, statErr := os.Lstat(targetDir); statErr == nil {
			if existing, rErr := readFlatEntry(activeRoot, id); rErr == nil && verifyFlatArchive(activeRoot, existing) == nil {
				_ = os.RemoveAll(stageDir)
				continue
			}
			_ = os.RemoveAll(targetDir)
		}
		if err := os.Rename(stageDir, targetDir); err != nil {
			return nil, "", 0, err
		}
	}
	if err := syncDirectory(activeRoot); err != nil {
		return nil, "", 0, err
	}

	// Atomically swap staged pack into <state>/packs/<regionID>.
	targetPackDir := filepath.Join(packsRoot, regionID)
	var backupPackDir string
	if _, statErr := os.Lstat(targetPackDir); statErr == nil {
		var rnd [4]byte
		_, _ = rand.Read(rnd[:])
		backupPackDir = filepath.Join(packsRoot, fmt.Sprintf(".prev-%s-%s", regionID, hex.EncodeToString(rnd[:])))
		if err := os.Rename(targetPackDir, backupPackDir); err != nil {
			return nil, "", 0, err
		}
	}
	if err := os.Rename(stagedPackDir, targetPackDir); err != nil {
		if backupPackDir != "" {
			_ = os.Rename(backupPackDir, targetPackDir)
		}
		return nil, "", 0, err
	}
	if backupPackDir != "" {
		_ = os.RemoveAll(backupPackDir)
	}
	if err := syncDirectory(packsRoot); err != nil {
		return nil, "", 0, err
	}

	committed = true
	importedIDs := make([]string, 0, len(verifiedEntries))
	for _, item := range verifiedEntries {
		importedIDs = append(importedIDs, item.ID)
	}
	return importedIDs, regionID, totalBytes, nil
}

func resolveValhallaBuildTilesBin() (string, bool) {
	if override, ok := os.LookupEnv("TALUS_VALHALLA_BUILD_TILES_BIN"); ok {
		trimmed := strings.TrimSpace(override)
		if trimmed == "" {
			return "", false
		}
		if info, err := os.Stat(trimmed); err == nil && !info.IsDir() && info.Mode()&0111 != 0 {
			return trimmed, true
		}
		return "", false
	}
	found, err := exec.LookPath("valhalla_build_tiles")
	if err != nil {
		return "", false
	}
	return found, true
}

func (a *regionAcquirer) maybeBuildValhallaRoutingTiles(ctx context.Context, handle *runningAcquireJob, logWriter *cappedJobLog, jobID, regionID, outDir string) {
	valhallaBin, ok := resolveValhallaBuildTilesBin()
	if !ok {
		_ = logWriter.WriteLine("[talus] Routing tile build skipped: valhalla_build_tiles is not available on this rig (map & search layers imported normally).")
		return
	}

	routingSrcDir := filepath.Join(outDir, "routing")
	entries, err := os.ReadDir(routingSrcDir)
	if err != nil {
		_ = logWriter.WriteLine("[talus] Routing tile build skipped: no routing .osm.pbf extract produced for region (map & search layers imported normally).")
		return
	}
	var srcPBF string
	for _, e := range entries {
		if !e.IsDir() && strings.HasSuffix(strings.ToLower(e.Name()), ".osm.pbf") {
			candidate := filepath.Join(routingSrcDir, e.Name())
			if info, statErr := os.Stat(candidate); statErr == nil && info.Mode().IsRegular() && info.Size() > 0 {
				srcPBF = candidate
				break
			}
		}
	}
	if srcPBF == "" {
		_ = logWriter.WriteLine("[talus] Routing tile build skipped: no non-empty .osm.pbf extract found in region output (map & search layers imported normally).")
		return
	}

	routingRoot := filepath.Join(filepath.Clean(a.stateDir), "routing")
	if err := os.MkdirAll(routingRoot, 0755); err != nil {
		_ = logWriter.WriteLine(fmt.Sprintf("[talus] WARNING: prepare routing dir failed (%v); skipping Valhalla tile build.", err))
		return
	}
	workDir, err := os.MkdirTemp(routingRoot, ".valhalla-"+regionID+"-")
	if err != nil {
		_ = logWriter.WriteLine(fmt.Sprintf("[talus] WARNING: create routing staging dir failed (%v); skipping Valhalla tile build.", err))
		return
	}
	defer os.RemoveAll(workDir)

	stagedPBF := filepath.Join(workDir, regionID+".osm.pbf")
	if _, _, err := copyAndSyncFile(srcPBF, stagedPBF); err != nil {
		_ = logWriter.WriteLine(fmt.Sprintf("[talus] WARNING: stage routing PBF failed (%v); skipping Valhalla tile build.", err))
		return
	}

	stagedTileDir := filepath.Join(workDir, "valhalla_tiles")
	if err := os.MkdirAll(stagedTileDir, 0755); err != nil {
		_ = logWriter.WriteLine(fmt.Sprintf("[talus] WARNING: create Valhalla tile dir failed (%v); skipping Valhalla tile build.", err))
		return
	}
	stagedCfgPath := filepath.Join(workDir, "valhalla.json")
	cfgPayload := map[string]any{
		"mjolnir": map[string]any{
			"tile_dir":     stagedTileDir,
			"tile_extract": filepath.Join(routingRoot, "valhalla_tiles.tar"),
			"concurrency":  2,
			"admin":        "",
			"timezone":     "",
		},
		"additional_data": map[string]any{
			"elevation": "",
		},
	}
	cfgBytes, _ := json.MarshalIndent(cfgPayload, "", "  ")
	if err := os.WriteFile(stagedCfgPath, append(cfgBytes, '\n'), 0644); err != nil {
		_ = logWriter.WriteLine(fmt.Sprintf("[talus] WARNING: write Valhalla config failed (%v); skipping Valhalla tile build.", err))
		return
	}

	_ = logWriter.WriteLine(fmt.Sprintf("[talus] Building Valhalla routing tiles for %s into %s...", regionID, routingRoot))
	cmd := exec.CommandContext(ctx, valhallaBin, "-c", stagedCfgPath, stagedPBF)
	cmd.Env = buildAcquireCommandEnv(a.stateDir)
	reapGroup := terminateGroupOnCancel(cmd)

	pr, pw := io.Pipe()
	cmd.Stdout = pw
	cmd.Stderr = pw
	if startErr := cmd.Start(); startErr != nil {
		_ = pw.Close()
		_ = pr.Close()
		_ = logWriter.WriteLine(fmt.Sprintf("[talus] Routing tile build skipped: start valhalla_build_tiles failed (%v).", startErr))
		return
	}

	recordProcess(filepath.Join(a.stateDir, acquisitionsSubdirName, jobID), cmd.Process.Pid)
	done := make(chan struct{})
	go func() {
		defer close(done)
		forEachOutputLine(pr, func(line string) { _ = logWriter.WriteLine("[valhalla] " + line) })
	}()

	waitErr := cmd.Wait()
	reapGroup()
	_ = pw.Close()
	<-done
	_ = pr.Close()

	if handle.isCanceled() || ctx.Err() != nil {
		return
	}
	if waitErr != nil {
		_ = logWriter.WriteLine(fmt.Sprintf("[talus] Routing tile build skipped: valhalla_build_tiles exited with %v (map & search layers remain active).", waitErr))
		return
	}

	finalTileDir := filepath.Join(routingRoot, "valhalla_tiles")
	var prevTileDir string
	if _, statErr := os.Lstat(finalTileDir); statErr == nil {
		prevTileDir = filepath.Join(routingRoot, ".prev-valhalla-"+jobID)
		_ = os.RemoveAll(prevTileDir)
		if err := os.Rename(finalTileDir, prevTileDir); err != nil {
			_ = logWriter.WriteLine(fmt.Sprintf("[talus] WARNING: rotate existing valhalla_tiles failed (%v).", err))
			return
		}
	}
	if err := os.Rename(stagedTileDir, finalTileDir); err != nil {
		if prevTileDir != "" {
			_ = os.Rename(prevTileDir, finalTileDir)
		}
		_ = logWriter.WriteLine(fmt.Sprintf("[talus] WARNING: promote valhalla_tiles failed (%v).", err))
		return
	}
	if prevTileDir != "" {
		_ = os.RemoveAll(prevTileDir)
	}

	finalPBF := filepath.Join(routingRoot, regionID+".osm.pbf")
	_ = os.Remove(finalPBF)
	_ = os.Rename(stagedPBF, finalPBF)

	finalCfgPayload := map[string]any{
		"mjolnir": map[string]any{
			"tile_dir":     finalTileDir,
			"tile_extract": filepath.Join(routingRoot, "valhalla_tiles.tar"),
			"concurrency":  2,
		},
	}
	finalCfgBytes, _ := json.MarshalIndent(finalCfgPayload, "", "  ")
	_ = os.WriteFile(filepath.Join(routingRoot, "valhalla.json"), append(finalCfgBytes, '\n'), 0644)
	_ = syncDirectory(routingRoot)
	_ = logWriter.WriteLine(fmt.Sprintf("[talus] Built Valhalla routing tiles in %s.", finalTileDir))
}

// Huma v2 HTTP inputs & responses for regional acquisition and job control.

type acquireCatalogRegionBody struct {
	BuildRouting bool `json:"buildRouting,omitempty" doc:"Export routing OSM PBF and build Valhalla routing tiles into <state>/routing/ when valhalla_build_tiles is available"`
}

type acquireCatalogRegionInput struct {
	Authorization string                    `header:"Authorization" doc:"Bearer token matching TALUS_OPERATOR_TOKEN"`
	OperatorToken string                    `header:"X-Talus-Operator-Token" doc:"Optional fallback header matching TALUS_OPERATOR_TOKEN"`
	ID            string                    `path:"id" doc:"Allowlisted catalog region ID"`
	BuildRouting  bool                      `query:"buildRouting" doc:"Optional query toggle to build Valhalla routing tiles"`
	Body          *acquireCatalogRegionBody `doc:"Optional JSON acquisition options"`
}

type acquireCustomRegionInput struct {
	Authorization string `header:"Authorization" doc:"Bearer token matching TALUS_OPERATOR_TOKEN"`
	OperatorToken string `header:"X-Talus-Operator-Token" doc:"Optional fallback header matching TALUS_OPERATOR_TOKEN"`
	Body          struct {
		ID           string    `json:"id,omitempty" doc:"Optional region/pack slug (a-z0-9._-); derived from title when omitted"`
		Title        string    `json:"title" doc:"Human-readable display title for the custom region"`
		BBox         []float64 `json:"bbox" doc:"Target [west, south, east, north] bounds in WGS84 (-180..180, -85..85, <= 6x6 deg)"`
		SkipAerial   bool      `json:"skipAerial,omitempty" doc:"Skip USGS aerial orthoimagery when acquiring a US region"`
		BuildRouting bool      `json:"buildRouting,omitempty" doc:"Export routing OSM PBF and build Valhalla routing tiles into <state>/routing/ when valhalla_build_tiles is available"`
	}
}

type operatorJobIDInput struct {
	Authorization string `header:"Authorization" doc:"Bearer token matching TALUS_OPERATOR_TOKEN"`
	OperatorToken string `header:"X-Talus-Operator-Token" doc:"Optional fallback header matching TALUS_OPERATOR_TOKEN"`
	ID            string `path:"id" doc:"Operator job ID"`
}

type AcquireJobEnvelope struct {
	JobRecord
	Job    JobRecord      `json:"job"`
	Region *CatalogRegion `json:"region,omitempty"`
}

func makeAcquireJobEnvelope(job JobRecord, region *CatalogRegion) AcquireJobEnvelope {
	normalizeJobRecord(&job)
	return AcquireJobEnvelope{
		JobRecord: job,
		Job:       job,
		Region:    region,
	}
}

type acquireJobResponse struct {
	CacheControl string `header:"Cache-Control"`
	Body         AcquireJobEnvelope
}

type operatorJobLogsResponse struct {
	CacheControl string `header:"Cache-Control"`
	Body         struct {
		ID        string   `json:"id"`
		Status    string   `json:"status"`
		Stage     string   `json:"stage"`
		Progress  int      `json:"progress"`
		Lines     []string `json:"lines"`
		Truncated bool     `json:"truncated"`
	}
}

func registerAcquireRoutes(api huma.API, opts serveOptions, acquirer *regionAcquirer) {
	operatorSecurity := []map[string][]string{{"operatorBearer": {}}}

	huma.Register(api, huma.Operation{
		OperationID:   "acquireCatalogRegion",
		Method:        http.MethodPost,
		Path:          "/api/operator/catalog/{id}/acquire",
		Summary:       "Launch an allowlisted background regional acquisition job with live import",
		DefaultStatus: http.StatusAccepted,
		Security:      operatorSecurity,
		Errors: []int{
			http.StatusUnauthorized,
			http.StatusForbidden,
			http.StatusNotFound,
			http.StatusUnprocessableEntity,
			http.StatusServiceUnavailable,
		},
	}, func(_ context.Context, in *acquireCatalogRegionInput) (*acquireJobResponse, error) {
		if err := authorizeOperator(opts.OperatorToken, in.Authorization, in.OperatorToken); err != nil {
			return nil, err
		}
		buildRouting := in.BuildRouting || (in.Body != nil && in.Body.BuildRouting)
		region, ok := allowlistedCatalogRegion(acquirer.root, in.ID)
		if !ok {
			return nil, huma.Error404NotFound(fmt.Sprintf("catalog region %q not found", strings.TrimSpace(in.ID)))
		}
		job, err := acquirer.startAcquire(region, buildRouting, "operator-api")
		if err != nil {
			return nil, huma.Error503ServiceUnavailable("Unable to start regional acquisition job")
		}
		regionCopy := region
		return &acquireJobResponse{
			CacheControl: "no-store",
			Body:         makeAcquireJobEnvelope(job, &regionCopy),
		}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "acquireCustomRegion",
		Method:        http.MethodPost,
		Path:          "/api/operator/regions/acquire",
		Summary:       "Launch a live background regional acquisition job for any valid WGS84 bounding box (<= 6x6 degrees)",
		DefaultStatus: http.StatusAccepted,
		Security:      operatorSecurity,
		Errors: []int{
			http.StatusUnauthorized,
			http.StatusForbidden,
			http.StatusUnprocessableEntity,
			http.StatusServiceUnavailable,
		},
	}, func(_ context.Context, in *acquireCustomRegionInput) (*acquireJobResponse, error) {
		if err := authorizeOperator(opts.OperatorToken, in.Authorization, in.OperatorToken); err != nil {
			return nil, err
		}
		spec, err := validateCustomRegionRequest(in.Body.ID, in.Body.Title, in.Body.BBox, in.Body.SkipAerial, in.Body.BuildRouting)
		if err != nil {
			var vErr errValidation
			if errors.As(err, &vErr) {
				return nil, huma.Error422UnprocessableEntity(vErr.msg)
			}
			return nil, huma.Error422UnprocessableEntity(err.Error())
		}
		job, err := acquirer.startAcquireSpec(spec, "operator-api")
		if err != nil {
			return nil, huma.Error503ServiceUnavailable("Unable to start custom regional acquisition job")
		}
		regionCopy := spec.Region
		return &acquireJobResponse{
			CacheControl: "no-store",
			Body:         makeAcquireJobEnvelope(job, &regionCopy),
		}, nil
	})

	huma.Get(api, "/api/operator/jobs/{id}/logs", func(_ context.Context, in *operatorJobIDInput) (*operatorJobLogsResponse, error) {
		if err := authorizeOperator(opts.OperatorToken, in.Authorization, in.OperatorToken); err != nil {
			return nil, err
		}
		jobID := strings.TrimSpace(in.ID)
		if !isValidJobID(jobID) {
			return nil, huma.Error404NotFound(fmt.Sprintf("job %q not found", jobID))
		}
		jobs, err := readJobRecords(acquirer.stateDir)
		if err != nil {
			return nil, huma.Error500InternalServerError("Unable to read persistent job ledger")
		}
		acquirer.enrichJobList(jobs)
		var matched *JobRecord
		for i := range jobs {
			if jobs[i].ID == jobID {
				rec := jobs[i]
				matched = &rec
				break
			}
		}
		if matched == nil {
			return nil, huma.Error404NotFound(fmt.Sprintf("job %q not found", jobID))
		}
		lines, truncated, err := readJobLogLines(acquirer.stateDir, jobID)
		if err != nil {
			return nil, huma.Error500InternalServerError("Unable to read job log")
		}
		resp := &operatorJobLogsResponse{CacheControl: "no-store"}
		resp.Body.ID = matched.ID
		resp.Body.Status = matched.Status
		resp.Body.Stage = matched.Stage
		resp.Body.Progress = matched.Progress
		resp.Body.Lines = lines
		resp.Body.Truncated = truncated
		return resp, nil
	}, func(op *huma.Operation) {
		op.OperationID = "getOperatorJobLogs"
		op.Summary = "Stream recent log output and progress for an operator job"
		op.Security = operatorSecurity
		op.Errors = []int{
			http.StatusUnauthorized,
			http.StatusForbidden,
			http.StatusNotFound,
			http.StatusInternalServerError,
			http.StatusServiceUnavailable,
		}
	})

	huma.Post(api, "/api/operator/jobs/{id}/cancel", func(_ context.Context, in *operatorJobIDInput) (*acquireJobResponse, error) {
		if err := authorizeOperator(opts.OperatorToken, in.Authorization, in.OperatorToken); err != nil {
			return nil, err
		}
		updated, err := acquirer.cancelJob(in.ID)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return nil, huma.Error404NotFound(fmt.Sprintf("job %q not found", strings.TrimSpace(in.ID)))
			}
			if errors.Is(err, errJobAlreadyDone) || errors.Is(err, errJobNotCancelable) {
				return nil, huma.Error409Conflict(err.Error())
			}
			return nil, huma.Error500InternalServerError("Unable to cancel job")
		}
		return &acquireJobResponse{
			CacheControl: "no-store",
			Body:         makeAcquireJobEnvelope(updated, nil),
		}, nil
	}, func(op *huma.Operation) {
		op.OperationID = "cancelOperatorJob"
		op.Summary = "Cancel a running or queued regional acquisition job"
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

	huma.Register(api, huma.Operation{
		OperationID:   "retryOperatorJob",
		Method:        http.MethodPost,
		Path:          "/api/operator/jobs/{id}/retry",
		Summary:       "Start a new regional acquisition job for a previously failed or canceled job",
		DefaultStatus: http.StatusAccepted,
		Security:      operatorSecurity,
		Errors: []int{
			http.StatusUnauthorized,
			http.StatusForbidden,
			http.StatusNotFound,
			http.StatusConflict,
			http.StatusUnprocessableEntity,
			http.StatusServiceUnavailable,
		},
	}, func(_ context.Context, in *operatorJobIDInput) (*acquireJobResponse, error) {
		if err := authorizeOperator(opts.OperatorToken, in.Authorization, in.OperatorToken); err != nil {
			return nil, err
		}
		newJob, region, err := acquirer.retryJob(in.ID)
		if err != nil {
			var vErr errValidation
			switch {
			case errors.Is(err, os.ErrNotExist):
				return nil, huma.Error404NotFound(fmt.Sprintf("job or allowlisted region for %q not found", strings.TrimSpace(in.ID)))
			case errors.Is(err, errJobStillRunning):
				return nil, huma.Error409Conflict(err.Error())
			case errors.Is(err, errNotAcquireJob):
				return nil, huma.Error422UnprocessableEntity(err.Error())
			case errors.As(err, &vErr):
				return nil, huma.Error422UnprocessableEntity(vErr.msg)
			default:
				return nil, huma.Error503ServiceUnavailable("Unable to retry acquisition job")
			}
		}
		regionCopy := region
		return &acquireJobResponse{
			CacheControl: "no-store",
			Body:         makeAcquireJobEnvelope(newJob, &regionCopy),
		}, nil
	})
}
