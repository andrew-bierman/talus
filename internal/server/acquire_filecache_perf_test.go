package server

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

func TestFileCacheRunsDistinctPathsConcurrentlyAndCoalescesSamePath(t *testing.T) {
	dir := t.TempDir()
	pathA := filepath.Join(dir, "a")
	pathB := filepath.Join(dir, "b")
	mustWrite(t, pathA, "alpha")
	mustWrite(t, pathB, "beta")

	var cache fileCache[string]

	// Two distinct paths must load concurrently; a global lock across load() would deadlock on this barrier.
	entered := make(chan struct{}, 2)
	release := make(chan struct{})
	var wg sync.WaitGroup
	wg.Add(2)
	for _, pair := range [][2]string{{pathA, "alpha"}, {pathB, "beta"}} {
		go func(p, want string) {
			defer wg.Done()
			got, err := cache.get(p, func() (string, error) {
				entered <- struct{}{}
				<-release
				return want, nil
			})
			if err != nil || got != want {
				t.Errorf("cache.get(%s) = (%q, %v), want (%q, nil)", p, got, err, want)
			}
		}(pair[0], pair[1])
	}
	<-entered
	<-entered
	close(release)
	wg.Wait()

	// Concurrent requests for the exact same uncached path must coalesce into a single load().
	pathC := filepath.Join(dir, "c")
	mustWrite(t, pathC, "gamma")
	var loads atomic.Int32
	gate := make(chan struct{})
	started := make(chan struct{}, 1)
	const waiters = 6
	wg.Add(waiters)
	for range waiters {
		go func() {
			defer wg.Done()
			got, err := cache.get(pathC, func() (string, error) {
				loads.Add(1)
				select {
				case started <- struct{}{}:
				default:
				}
				<-gate
				return "gamma", nil
			})
			if err != nil || got != "gamma" {
				t.Errorf("coalesced cache.get(c) = (%q, %v), want (gamma, nil)", got, err)
			}
		}()
	}
	<-started
	close(gate)
	wg.Wait()
	if got := loads.Load(); got != 1 {
		t.Fatalf("same-path concurrent loads = %d, want 1", got)
	}
}

func TestFileCacheRecoversWaitersOnLoaderPanic(t *testing.T) {
	path := filepath.Join(t.TempDir(), "panic-file")
	mustWrite(t, path, "ok")

	var cache fileCache[string]
	started := make(chan struct{})
	releasePanic := make(chan struct{})

	var panicDone sync.WaitGroup
	panicDone.Add(1)
	go func() {
		defer panicDone.Done()
		defer func() { _ = recover() }()
		_, _ = cache.get(path, func() (string, error) {
			close(started)
			<-releasePanic
			panic("boom")
		})
	}()

	<-started
	waiterDone := make(chan string, 1)
	go func() {
		got, err := cache.get(path, func() (string, error) {
			return "recovered", nil
		})
		if err != nil {
			t.Errorf("waiter failed after panic: %v", err)
		}
		waiterDone <- got
	}()
	close(releasePanic)
	panicDone.Wait()
	if got := <-waiterDone; got != "recovered" {
		t.Fatalf("waiter got %q after leader panic, want recovered", got)
	}
}

func TestAcquireFastValidatorsAndProgressParity(t *testing.T) {
	jobRe := regexp.MustCompile(`^job-[0-9TZ.:-]+-[0-9a-f]{8}$`)
	for _, s := range []string{
		"",
		"job--01234567",
		"job---01234567",
		"job-2026-12-30T11:22:33.123456Z-deadbeef",
		"job-2026-12-30T11:22:33Z-DEADBEEF",
		"job-2026-12-30T11:22:33Z-deadbee",
		"job-2026-12-30T11:22:33Z-deadbeef0",
		"job-abc-01234567",
		"xjob-2026-01234567",
		"job-1-01234567",
	} {
		if got, want := isValidJobID(s), jobRe.MatchString(s); got != want {
			t.Fatalf("isValidJobID(%q) = %v, want %v", s, got, want)
		}
	}

	slugRe := regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,63}$`)
	for _, s := range []string{
		"",
		"a",
		"0",
		"moab_se-utah.v1",
		"-leading-dash",
		".leading-dot",
		"UpperCase",
		strings.Repeat("a", 64),
		strings.Repeat("a", 65),
		"bad/slash",
	} {
		if got, want := isValidCustomRegionSlug(s), slugRe.MatchString(s); got != want {
			t.Fatalf("isValidCustomRegionSlug(%q) = %v, want %v", s, got, want)
		}
	}

	type progCase struct {
		line       string
		curStage   string
		curProg    int
		wantStage  string
		wantProg   int
		wantChange bool
	}
	cases := []progCase{
		{"PROGRESS=42", "starting", 5, "starting", 42, true},
		{"foo PROGRESS=77 bar", "starting", 5, "starting", 77, true},
		{"XPROGRESS=80", "starting", 5, "starting", 5, false},
		{"PROGRESS=1234", "starting", 5, "starting", 5, false},
		{"STAGE=Custom Stage", "starting", 5, "Custom Stage", 5, true},
		{"==> [Custom]   Doing Work", "starting", 10, "Doing Work", 25, true},
		{"==> [OnlyTag]", "starting", 10, "OnlyTag", 25, true},
		{"==> [] EmptyBracket", "starting", 10, "starting", 10, false},
		{"==> [Stage 3b] Aerial", "starting", 5, "Stage 3b/4: Acquiring USGS aerial imagery", 70, true},
	}
	for _, tc := range cases {
		stage, prog, changed := parseAcquireProgressLine(tc.line, tc.curStage, tc.curProg)
		if stage != tc.wantStage || prog != tc.wantProg || changed != tc.wantChange {
			t.Fatalf("parseAcquireProgressLine(%q) = (%q, %d, %v), want (%q, %d, %v)",
				tc.line, stage, prog, changed, tc.wantStage, tc.wantProg, tc.wantChange)
		}
	}
}

func TestReadJobLogLinesTailScanMatchesSliceBehavior(t *testing.T) {
	stateDir := t.TempDir()
	jobID := "job-2026-12-30T11:22:33Z-01234567"
	logPath, err := jobLogFilePath(stateDir, jobID)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(logPath), 0700); err != nil {
		t.Fatal(err)
	}

	var b strings.Builder
	for i := 1; i <= 520; i++ {
		fmt.Fprintf(&b, "line-%04d\r\n", i)
	}
	if err := os.WriteFile(logPath, []byte(b.String()), 0600); err != nil {
		t.Fatal(err)
	}
	lines, truncated, err := readJobLogLines(stateDir, jobID)
	if err != nil {
		t.Fatal(err)
	}
	if !truncated || len(lines) != maxReturnedLogLines {
		t.Fatalf("got len=%d truncated=%v, want len=%d truncated=true", len(lines), truncated, maxReturnedLogLines)
	}
	if lines[0] != "line-0121" || lines[len(lines)-1] != "line-0520" {
		t.Fatalf("unexpected tail bounds: first=%q last=%q", lines[0], lines[len(lines)-1])
	}
}
