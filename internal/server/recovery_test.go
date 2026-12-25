package server

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

func eventually(t *testing.T, what string, check func() bool) {
	t.Helper()
	deadline := time.Now().Add(20 * time.Second)
	for !check() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func writeTestScript(t *testing.T, body string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "script.sh")
	if err := os.WriteFile(path, []byte("#!/usr/bin/env bash\nset -euo pipefail\n"+body), 0755); err != nil {
		t.Fatal(err)
	}
	return path
}

// stagingScript stages like scripts/prepare-region.sh: next to --out and in
// TMPDIR, with an EXIT trap that removes only the TMPDIR part.
const stagingScript = `
while [ "$#" -gt 0 ]; do case "$1" in --out) OUT="$2"; shift 2 ;; *) shift ;; esac; done
STAGE="$(mktemp -d "$(dirname "$OUT")/.prep-test.XXXXXX")"
WORK="$(mktemp -d "$TMPDIR/tpr.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
echo partial > "$STAGE/basemap.pmtiles"
sleep 300 &
echo "$! $WORK" > "$MARKER.tmp"
mv "$MARKER.tmp" "$MARKER"
wait
`

type servedProcess struct {
	cmd  *exec.Cmd
	base string
	done chan error
	log  bytes.Buffer // Read it only after done.
}

func startServeProcess(t *testing.T, bin, library, state string, env ...string) *servedProcess {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := listener.Addr().String()
	listener.Close()
	p := &servedProcess{cmd: exec.Command(bin, "serve", "-library", library, "-state", state, "-listen", addr), base: "http://" + addr, done: make(chan error, 1)}
	p.cmd.Env = append(os.Environ(), append([]string{"TALUS_OPERATOR_TOKEN=recovery-token"}, env...)...)
	p.cmd.Stderr = &p.log
	if err := p.cmd.Start(); err != nil {
		t.Fatal(err)
	}
	go func() { p.done <- p.cmd.Wait() }()
	t.Cleanup(func() { _ = p.cmd.Process.Kill() })
	eventually(t, "server readiness", func() bool {
		resp, err := http.Get(p.base + "/health")
		if err != nil {
			return false
		}
		resp.Body.Close()
		return resp.StatusCode == http.StatusOK
	})
	return p
}

func (p *servedProcess) operator(t *testing.T, method, path string, out any) int {
	t.Helper()
	req, err := http.NewRequest(method, p.base+path, nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer recovery-token")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	if out != nil {
		if err := json.Unmarshal(body, out); err != nil {
			t.Fatalf("%s %s = %d %s: %v", method, path, resp.StatusCode, body, err)
		}
	}
	return resp.StatusCode
}

func (p *servedProcess) acquire(t *testing.T) string {
	t.Helper()
	var job AcquireJobEnvelope
	if code := p.operator(t, http.MethodPost, "/api/operator/catalog/moab-se-utah/acquire", &job); code != http.StatusAccepted {
		t.Fatalf("acquire = %d", code)
	}
	return job.ID
}

func ledgerJob(t *testing.T, state, id string) JobRecord {
	t.Helper()
	records, err := readJobRecords(state)
	if err != nil {
		t.Fatal(err)
	}
	for _, rec := range records {
		if rec.ID == id {
			return rec
		}
	}
	t.Fatalf("job %s missing from %+v", id, records)
	return JobRecord{}
}

func readMarker(t *testing.T, path string) (pid int, work string) {
	t.Helper()
	var raw []byte
	eventually(t, "acquisition script start", func() bool {
		var err error
		raw, err = os.ReadFile(path)
		return err == nil
	})
	pidText, work, _ := strings.Cut(strings.TrimSpace(string(raw)), " ")
	pid, err := strconv.Atoi(pidText)
	if err != nil {
		t.Fatal(err)
	}
	return pid, work
}

func processGone(pid int) bool {
	stat, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
	if err != nil {
		return syscall.Kill(pid, 0) == syscall.ESRCH
	}
	return strings.Contains(string(stat), ") Z ")
}

func emptyOrMissing(dir string) bool {
	entries, err := os.ReadDir(dir)
	return os.IsNotExist(err) || (err == nil && len(entries) == 0)
}

func TestServeSignalStopsAcquisitionAndCrashIsRecovered(t *testing.T) {
	bin := buildTestBinary(t, "")
	library, state, scratch := t.TempDir(), t.TempDir(), t.TempDir()
	marker := filepath.Join(t.TempDir(), "started")
	env := []string{
		"TALUS_ACQUIRE_SCRIPT=" + writeTestScript(t, stagingScript), "MARKER=" + marker, "TMPDIR=" + scratch,
	}
	work := filepath.Join(state, acquisitionsSubdirName)

	// SIGTERM ends the subprocess tree and records both the running and the queued job.
	server := startServeProcess(t, bin, library, state, env...)
	running := server.acquire(t)
	child, scriptTmp := readMarker(t, marker)
	queued := server.acquire(t)
	if err := server.cmd.Process.Signal(syscall.SIGTERM); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-server.done:
		if err != nil {
			t.Errorf("serve after SIGTERM = %v, want a clean exit", err)
		}
	case <-time.After(20 * time.Second):
		t.Fatal("serve did not stop after SIGTERM")
	}
	if !processGone(child) {
		_ = syscall.Kill(child, syscall.SIGKILL)
		t.Error("acquisition subprocess outlived the server")
	}
	for _, id := range []string{running, queued} {
		if rec := ledgerJob(t, state, id); rec.Status != "failed" || rec.Error != staleInterruptedJobError || rec.FinishedAt == "" {
			t.Errorf("job after shutdown = %+v", rec)
		}
	}
	if _, err := os.Stat(scriptTmp); !os.IsNotExist(err) || !emptyOrMissing(work) {
		t.Errorf("shutdown left partial downloads: %v", err)
	}

	// SIGKILL leaves the ledger untouched, so the next server has to settle it.
	if err := os.Remove(marker); err != nil {
		t.Fatal(err)
	}
	crashed := startServeProcess(t, bin, library, state, env...)
	lost := crashed.acquire(t)
	child, scriptTmp = readMarker(t, marker)
	t.Cleanup(func() { _ = syscall.Kill(child, syscall.SIGKILL) })

	// A second server on the same state must not disturb the live one's job.
	startServeProcess(t, bin, library, state, env...).cmd.Process.Kill()
	if rec := ledgerJob(t, state, lost); rec.Status != "running" {
		t.Fatalf("live job was closed by another server: %+v", rec)
	}

	if err := crashed.cmd.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	<-crashed.done
	if rec := ledgerJob(t, state, lost); rec.Status != "running" || emptyOrMissing(work) {
		t.Fatalf("test did not reproduce a crash: %+v", rec)
	}
	restarted := startServeProcess(t, bin, library, state, env...)
	if rec := ledgerJob(t, state, lost); rec.Status != "failed" || rec.Error != staleInterruptedJobError {
		t.Errorf("job after crash and restart = %+v", rec)
	}
	if !emptyOrMissing(work) {
		t.Error("restart kept the dead job's partial download")
	}
	if _, err := os.Stat(scriptTmp); !processGone(child) || !os.IsNotExist(err) {
		t.Errorf("the dead server's script is still running (gone %v, scratch %v)", processGone(child), err)
	}
	if code := restarted.operator(t, http.MethodPost, "/api/operator/jobs/"+lost+"/retry", nil); code != http.StatusAccepted {
		t.Errorf("retry after crash = %d, want 202", code)
	}
	// Stop cleanly so the retried job's subprocess does not outlive the test.
	_ = restarted.cmd.Process.Signal(syscall.SIGTERM)
	<-restarted.done
}

func TestShutdownWithHungClientDoesNotBlameAcquisitions(t *testing.T) {
	server := startServeProcess(t, buildTestBinary(t, ""), t.TempDir(), t.TempDir())
	conn, err := net.Dial("tcp", strings.TrimPrefix(server.base, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if _, err := io.WriteString(conn, "POST /api/packs/slice HTTP/1.1\r\nHost: rig\r\nContent-Type: application/json\r\nContent-Length: 100\r\nExpect: 100-continue\r\n\r\n"); err != nil {
		t.Fatal(err)
	}
	// The server asks for the body once the handler waits for it.
	if line, err := bufio.NewReader(conn).ReadString('\n'); err != nil || !strings.Contains(line, "100") {
		t.Fatalf("hung request got %q, %v, want 100 Continue", line, err)
	}
	started := time.Now()
	if err := server.cmd.Process.Signal(syscall.SIGTERM); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-server.done:
		if err != nil {
			t.Errorf("serve after SIGTERM = %v, want a clean exit", err)
		}
	case <-time.After(4 * shutdownGrace):
		t.Fatal("a hung client blocked shutdown")
	}
	if time.Since(started) < shutdownGrace/2 {
		t.Fatal("test did not hold the connection open during shutdown")
	}
	if log := server.log.String(); strings.Contains(log, "acquisition cleanup") {
		t.Errorf("shutdown without acquisitions logged:\n%s", log)
	}
}

func TestCanceledAcquisitionRemovesScriptStaging(t *testing.T) {
	state, scratch := filepath.Join(t.TempDir(), "state"), t.TempDir()
	marker := filepath.Join(t.TempDir(), "started")
	t.Setenv("MARKER", marker)
	t.Setenv("TMPDIR", scratch)
	const token = "cancel-staging"
	srv := handlerWithOptions(t.TempDir(), "", nil, serveOptions{StateDir: state, OperatorToken: token, AcquireScript: writeTestScript(t, stagingScript)})
	post := func(path string, out any) int {
		req := httptest.NewRequest(http.MethodPost, path, nil)
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)
		if out != nil {
			if err := json.Unmarshal(rec.Body.Bytes(), out); err != nil {
				t.Fatal(err)
			}
		}
		return rec.Code
	}
	var job AcquireJobEnvelope
	if code := post("/api/operator/catalog/moab-se-utah/acquire", &job); code != http.StatusAccepted {
		t.Fatalf("acquire = %d", code)
	}
	child, scriptTmp := readMarker(t, marker)
	if code := post("/api/operator/jobs/"+job.ID+"/cancel", nil); code != http.StatusOK {
		t.Fatalf("cancel = %d", code)
	}
	eventually(t, "canceled subprocess and its staging to disappear", func() bool {
		_, err := os.Stat(scriptTmp)
		return processGone(child) && os.IsNotExist(err) && emptyOrMissing(filepath.Join(state, acquisitionsSubdirName))
	})
}

func TestCancelLeavesNonAcquisitionJobsAlone(t *testing.T) {
	state := t.TempDir()
	id := newJobID(time.Now())
	if err := upsertJobRecord(state, JobRecord{ID: id, Action: "sync", Target: "leadville@1", Trigger: "cli", Status: "running", StartedAt: time.Now().UTC().Format(time.RFC3339Nano)}); err != nil {
		t.Fatal(err)
	}
	srv := handlerWithOptions(t.TempDir(), "", nil, serveOptions{StateDir: state, OperatorToken: "cancel-sync"})
	req := httptest.NewRequest(http.MethodPost, "/api/operator/jobs/"+id+"/cancel", nil)
	req.Header.Set("Authorization", "Bearer cancel-sync")
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if job := ledgerJob(t, state, id); rec.Code != http.StatusConflict || job.Status != "running" {
		t.Fatalf("cancel running sync = %d %s, ledger %+v", rec.Code, rec.Body, job)
	}
}

func TestRoutingBuildSurvivesOverlongOutputLine(t *testing.T) {
	out, state := t.TempDir(), t.TempDir()
	if err := os.MkdirAll(filepath.Join(out, "routing"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(out, "routing", "region.osm.pbf"), []byte("pbf"), 0644); err != nil {
		t.Fatal(err)
	}
	// A progress meter without newlines, larger than the scanner limit and the OS pipe buffer.
	t.Setenv("TALUS_VALHALLA_BUILD_TILES_BIN", writeTestScript(t, "head -c 1000000 /dev/zero | tr '\\0' '.'\necho\necho finished\n"))
	acquirer := newRegionAcquirer(t.TempDir(), state, "")
	id := newJobID(time.Now())
	logs, err := openCappedJobLog(state, id)
	if err != nil {
		t.Fatal(err)
	}
	defer logs.Close()
	done := make(chan struct{})
	go func() {
		defer close(done)
		acquirer.maybeBuildValhallaRoutingTiles(t.Context(), &runningAcquireJob{}, logs, id, "moab", out)
	}()
	select {
	case <-done:
	case <-time.After(15 * time.Second):
		t.Fatal("routing build blocked on its own output")
	}
	if _, err := os.Stat(filepath.Join(state, "routing", "valhalla_tiles")); err != nil {
		t.Fatalf("routing tiles were not published: %v", err)
	}
}

func TestSlowDocumentUploadIsAccepted(t *testing.T) {
	t.Parallel()
	server := httptest.NewServer(handlerWithOptions(t.TempDir(), "", nil, serveOptions{StateDir: t.TempDir()}))
	defer server.Close()
	conn, err := net.Dial("tcp", server.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	body := `{"filename":"manual.txt","text":"Torque the lug nuts."}`
	fmt.Fprintf(conn, "POST /api/user/documents HTTP/1.1\r\nHost: talus\r\nContent-Type: application/json\r\nContent-Length: %d\r\n\r\n%s", len(body), body[:20])
	time.Sleep(5500 * time.Millisecond) // Huma's default body deadline is five seconds.
	fmt.Fprint(conn, body[20:])
	resp, err := http.ReadResponse(bufio.NewReader(conn), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		detail, _ := io.ReadAll(resp.Body)
		t.Fatalf("slow upload = %d %s", resp.StatusCode, detail)
	}
}

func TestFailedScriptLeavesNoProcessBehind(t *testing.T) {
	marker := filepath.Join(t.TempDir(), "started")
	script := writeTestScript(t, "sleep 300 &\necho \"$! x\" > \"$MARKER\"\nkill -KILL $$\n") // As the OOM killer would.
	state := t.TempDir()
	server := startServeProcess(t, buildTestBinary(t, ""), t.TempDir(), state, "TALUS_ACQUIRE_SCRIPT="+script, "MARKER="+marker, "TMPDIR="+t.TempDir())
	id := server.acquire(t)
	child, _ := readMarker(t, marker)
	t.Cleanup(func() { _ = syscall.Kill(child, syscall.SIGKILL) })
	eventually(t, "the job to fail", func() bool { return ledgerJob(t, state, id).Status == "failed" })
	if !processGone(child) {
		t.Error("a child of the dead script is still running")
	}
}

func TestProgressMeterKeepsTheJobLogReadable(t *testing.T) {
	// Tools such as pmtiles redraw one line with carriage returns for the whole download.
	script := writeTestScript(t, `echo '==> [Stage 1] Extracting'
awk 'BEGIN { for (i = 1; i <= 6000; i++) printf "\rfetching chunks %d/6000 [==========>          ] (12/40 MB, 1.2 MB/s)", i; print "" }' >&2
echo '==> [Stage 4] Indexing'
echo 'disk quota exceeded' >&2
exit 3
`)
	state := t.TempDir()
	server := startServeProcess(t, buildTestBinary(t, ""), t.TempDir(), state, "TALUS_ACQUIRE_SCRIPT="+script, "TMPDIR="+t.TempDir())
	id := server.acquire(t)
	eventually(t, "the job to fail", func() bool { return ledgerJob(t, state, id).Status == "failed" })
	var logs struct {
		Lines     []string `json:"lines"`
		Truncated bool     `json:"truncated"`
	}
	server.operator(t, http.MethodGet, "/api/operator/jobs/"+id+"/logs", &logs)
	all := strings.Join(logs.Lines, "\n")
	for _, want := range []string{"fetching chunks 6000/6000", "[Stage 4] Indexing", "disk quota exceeded"} {
		if !strings.Contains(all, want) {
			t.Errorf("log lost %q", want)
		}
	}
	if logs.Truncated || strings.Contains(all, "\r") {
		t.Errorf("progress meter filled the log: %d lines, %d bytes, truncated %v", len(logs.Lines), len(all), logs.Truncated)
	}

	// A meter that never ends its line must not end up in the ledger whole.
	endless := writeTestScript(t, "head -c 1000000 /dev/zero | tr '\\0' '.'\nexit 3\n")
	state2 := t.TempDir()
	server = startServeProcess(t, buildTestBinary(t, ""), t.TempDir(), state2, "TALUS_ACQUIRE_SCRIPT="+endless, "TMPDIR="+t.TempDir())
	id = server.acquire(t)
	eventually(t, "the job to fail", func() bool { return ledgerJob(t, state2, id).Status == "failed" })
	if n := len(ledgerJob(t, state2, id).Error); n > 20<<10 {
		t.Errorf("job error is %d bytes", n)
	}
}

func TestFullLedgerKeepsUnfinishedJobsAndDropsOldLogs(t *testing.T) {
	state, marker := t.TempDir(), filepath.Join(t.TempDir(), "started")
	server := startServeProcess(t, buildTestBinary(t, ""), t.TempDir(), state,
		"TALUS_ACQUIRE_SCRIPT="+writeTestScript(t, stagingScript), "MARKER="+marker, "TMPDIR="+t.TempDir())
	finished := func() JobRecord {
		now := time.Now().UTC()
		return JobRecord{ID: newJobID(now), Action: "acquire", RegionID: "moab-se-utah", Status: "failed", StartedAt: now.Format(time.RFC3339Nano)}
	}
	oldest := finished()
	if err := upsertJobRecord(state, oldest); err != nil {
		t.Fatal(err)
	}
	oldLog, err := jobLogFilePath(state, oldest.ID)
	if err != nil {
		t.Fatal(err)
	}
	mustWrite(t, oldLog, "old")
	running := server.acquire(t)
	child, _ := readMarker(t, marker)
	t.Cleanup(func() { _ = syscall.Kill(child, syscall.SIGKILL) })

	records, err := readJobRecords(state)
	if err != nil {
		t.Fatal(err)
	}
	slices.Reverse(records) // The file is oldest first.
	for len(records) < maxJobRecords {
		records = append(records, finished())
	}
	if err := writeLockedJobRecords(state, filepath.Join(state, "jobs.json"), records); err != nil {
		t.Fatal(err)
	}
	for range 2 { // The first pushes out the oldest job. The running one is next.
		if err := upsertJobRecord(state, finished()); err != nil {
			t.Fatal(err)
		}
	}
	if code := server.operator(t, http.MethodPost, "/api/operator/jobs/"+running+"/cancel", nil); code != http.StatusOK {
		t.Errorf("cancel a running job after 500 later ones = %d", code)
	}
	if records, _ = readJobRecords(state); len(records) != maxJobRecords {
		t.Errorf("ledger holds %d jobs", len(records))
	}
	if _, err := os.Stat(oldLog); !os.IsNotExist(err) {
		t.Errorf("the log of a forgotten job remains: %v", err)
	}
}
