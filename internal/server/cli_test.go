package server

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime/debug"
	"strings"
	"testing"
)

func TestCommitFromBuildSettings(t *testing.T) {
	cases := []struct {
		name     string
		settings []debug.BuildSetting
		want     string
	}{
		{
			name:     "empty",
			settings: nil,
			want:     "",
		},
		{
			name: "clean revision truncated to 7 chars",
			settings: []debug.BuildSetting{
				{Key: "vcs.revision", Value: "279c52d1234567890abcdef"},
				{Key: "vcs.modified", Value: "false"},
			},
			want: "279c52d",
		},
		{
			name: "dirty revision appends suffix",
			settings: []debug.BuildSetting{
				{Key: "vcs.revision", Value: "279c52d1234567890abcdef"},
				{Key: "vcs.modified", Value: "true"},
			},
			want: "279c52d-dirty",
		},
		{
			name: "short revision kept intact",
			settings: []debug.BuildSetting{
				{Key: "vcs.revision", Value: "abc12"},
			},
			want: "abc12",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := commitFromBuildSettings(tc.settings); got != tc.want {
				t.Fatalf("commitFromBuildSettings() = %q, want %q", got, tc.want)
			}
		})
	}
}

func runCLI(t *testing.T, bin string, args ...string) (int, string, string) {
	t.Helper()
	cmd := exec.Command(bin, args...)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	err := cmd.Run()
	code := 0
	if err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			code = exitErr.ExitCode()
		} else {
			t.Fatalf("exec %s %v failed: %v", bin, args, err)
		}
	}
	return code, stdout.String(), stderr.String()
}

func buildTestBinary(t *testing.T, ldflags string) string {
	t.Helper()
	root := repoRootDir(t)
	bin := filepath.Join(t.TempDir(), "talus")
	buildArgs := []string{"build", "-trimpath"}
	if ldflags != "" {
		buildArgs = append(buildArgs, "-ldflags", ldflags)
	}
	buildArgs = append(buildArgs, "-o", bin, ".")
	cmd := exec.Command("go", buildArgs...)
	cmd.Dir = root
	cmd.Env = append(os.Environ(), "CGO_ENABLED=0")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("go %v failed: %v\n%s", buildArgs, err, out)
	}
	return bin
}

func TestCLIBinaryHelpVersionAndExitCodes(t *testing.T) {
	root := repoRootDir(t)
	rawPkg, err := os.ReadFile(filepath.Join(root, "package.json"))
	if err != nil {
		t.Fatalf("read package.json: %v", err)
	}
	var pkg struct {
		Version string `json:"version"`
	}
	if err := json.Unmarshal(rawPkg, &pkg); err != nil || strings.TrimSpace(pkg.Version) == "" {
		t.Fatalf("parse package.json version: %v (%+v)", err, pkg)
	}

	bin := buildTestBinary(t, "")

	t.Run("root help flags and command", func(t *testing.T) {
		required := []string{"import", "verify", "serve", "openapi", "pack", "collection", "backup", "keygen", "version", "help"}
		for _, flagArg := range []string{"--help", "-h", "-help", "help"} {
			code, stdout, stderr := runCLI(t, bin, flagArg)
			if code != 0 {
				t.Fatalf("talus %s exited %d (stderr=%q)", flagArg, code, stderr)
			}
			if stderr != "" {
				t.Fatalf("talus %s wrote unexpected stderr: %q", flagArg, stderr)
			}
			for _, cmdName := range required {
				if !strings.Contains(stdout, cmdName) {
					t.Errorf("talus %s stdout missing %q:\n%s", flagArg, cmdName, stdout)
				}
			}
		}
	})

	t.Run("version flag and command match package.json", func(t *testing.T) {
		wantPrefix := "talus " + pkg.Version
		for _, arg := range []string{"--version", "-version", "version"} {
			code, stdout, stderr := runCLI(t, bin, arg)
			if code != 0 {
				t.Fatalf("talus %s exited %d (stderr=%q)", arg, code, stderr)
			}
			if stderr != "" {
				t.Fatalf("talus %s wrote unexpected stderr: %q", arg, stderr)
			}
			trimmed := strings.TrimSpace(stdout)
			if !strings.HasPrefix(trimmed, wantPrefix) {
				t.Errorf("talus %s stdout = %q, want prefix %q", arg, trimmed, wantPrefix)
			}
		}
	})

	t.Run("subcommand -h and --help exit 0 with Usage of <cmd>", func(t *testing.T) {
		topLevel := []string{"import", "verify", "serve", "openapi", "pack", "collection", "backup", "keygen", "version"}
		for _, cmdName := range topLevel {
			for _, helpFlag := range []string{"-h", "--help"} {
				code, stdout, stderr := runCLI(t, bin, cmdName, helpFlag)
				if code != 0 {
					t.Fatalf("talus %s %s exited %d (stdout=%q stderr=%q)", cmdName, helpFlag, code, stdout, stderr)
				}
				wantPrefix := "Usage of " + cmdName
				if !strings.HasPrefix(stdout, wantPrefix) && !strings.HasPrefix(stderr, wantPrefix) {
					t.Errorf("talus %s %s output did not start with %q (stdout=%q stderr=%q)", cmdName, helpFlag, wantPrefix, stdout, stderr)
				}
				if strings.Contains(stdout+stderr, "flag: help requested") {
					t.Errorf("talus %s %s leaked flag: help requested", cmdName, helpFlag)
				}
			}
		}

		nested := [][]string{
			{"pack", "build"},
			{"pack", "slice"},
			{"pack", "fetch"},
			{"pack", "sign"},
			{"pack", "verify"},
			{"pack", "find"},
			{"collection", "list"},
			{"collection", "inspect"},
			{"collection", "build"},
			{"collection", "sign"},
			{"collection", "stage"},
			{"collection", "sync"},
			{"collection", "activate"},
			{"collection", "rollback"},
			{"backup", "create"},
			{"backup", "list"},
			{"backup", "verify"},
			{"backup", "restore"},
		}
		for _, parts := range nested {
			args := append(append([]string{}, parts...), "-h")
			code, stdout, stderr := runCLI(t, bin, args...)
			if code != 0 {
				t.Fatalf("talus %v exited %d (stdout=%q stderr=%q)", args, code, stdout, stderr)
			}
			wantPrefix := "Usage of " + strings.Join(parts, " ")
			if !strings.HasPrefix(stdout, wantPrefix) && !strings.HasPrefix(stderr, wantPrefix) {
				t.Errorf("talus %v output did not start with %q (stdout=%q stderr=%q)", args, wantPrefix, stdout, stderr)
			}
		}
	})

	t.Run("help topic routing", func(t *testing.T) {
		for _, tc := range []struct {
			args       []string
			wantPrefix string
		}{
			{[]string{"help", "serve"}, "Usage of serve"},
			{[]string{"help", "pack"}, "Usage of pack"},
			{[]string{"help", "pack", "--help"}, "Usage of pack"},
			{[]string{"help", "pack", "slice"}, "Usage of pack slice"},
			{[]string{"help", "collection"}, "Usage of collection"},
			{[]string{"help", "collection", "-h"}, "Usage of collection"},
			{[]string{"help", "collection", "stage"}, "Usage of collection stage"},
			{[]string{"pack", "help"}, "Usage of pack"},
			{[]string{"pack", "help", "--help"}, "Usage of pack"},
			{[]string{"pack", "help", "build"}, "Usage of pack build"},
			{[]string{"collection", "help"}, "Usage of collection"},
			{[]string{"collection", "help", "-h"}, "Usage of collection"},
			{[]string{"collection", "help", "list"}, "Usage of collection list"},
			{[]string{"collection", "-library", "/nonexistent", "--help"}, "Usage of collection"},
			{[]string{"help", "backup"}, "Usage of backup"},
			{[]string{"help", "backup", "restore"}, "Usage of backup restore"},
			{[]string{"backup", "help"}, "Usage of backup"},
			{[]string{"backup", "help", "verify"}, "Usage of backup verify"},
		} {
			code, stdout, stderr := runCLI(t, bin, tc.args...)
			if code != 0 {
				t.Fatalf("talus %v exited %d (stdout=%q stderr=%q)", tc.args, code, stdout, stderr)
			}
			if !strings.HasPrefix(stdout, tc.wantPrefix) && !strings.HasPrefix(stderr, tc.wantPrefix) {
				t.Errorf("talus %v output did not start with %q (stdout=%q stderr=%q)", tc.args, tc.wantPrefix, stdout, stderr)
			}
		}
	})

	t.Run("unknown commands and bare invocation exit 2", func(t *testing.T) {
		code, stdout, stderr := runCLI(t, bin, "bogus")
		if code != 2 {
			t.Fatalf("talus bogus exited %d, want 2 (stdout=%q stderr=%q)", code, stdout, stderr)
		}
		if !strings.Contains(stderr, "--help") || !strings.Contains(stderr, `unknown command "bogus"`) {
			t.Errorf("talus bogus stderr = %q, want unknown command and --help hint", stderr)
		}

		for _, badArgs := range [][]string{
			{"pack", "bogus"},
			{"collection", "bogus"},
			{"backup", "bogus"},
			{"help", "bogus"},
			{"help", "serve", "extra"},
			{"help", "pack", "bogus"},
			{"help", "collection", "bogus"},
			{"help", "backup", "bogus"},
		} {
			c, _, se := runCLI(t, bin, badArgs...)
			if c != 2 {
				t.Fatalf("talus %v exited %d, want 2 (stderr=%q)", badArgs, c, se)
			}
			if !strings.Contains(se, "--help") {
				t.Errorf("talus %v stderr = %q, want --help hint", badArgs, se)
			}
		}

		for _, tc := range []struct {
			args     []string
			wantText string
		}{
			{[]string{"pack"}, "Usage of pack"},
			{[]string{"collection"}, "Usage of collection"},
			{[]string{"backup"}, "Usage of backup"},
			{[]string{"--version", "extra"}, "version takes no arguments"},
			{[]string{"version", "extra"}, "version takes no arguments"},
			{[]string{"openapi", "extra"}, "openapi takes no arguments"},
			{[]string{"import"}, "talus import -h"},
			{[]string{"verify", "extra"}, "talus verify -h"},
			{[]string{"serve", "extra"}, "talus serve -h"},
			{[]string{"keygen"}, "talus keygen -h"},
			{[]string{"pack", "slice"}, "talus pack slice -h"},
			{[]string{"backup", "create", "extra"}, "talus backup create -h"},
			{[]string{"backup", "verify"}, "talus backup verify -h"},
			{[]string{"backup", "restore"}, "talus backup restore -h"},
			{[]string{"backup", "restore", "rig.tar.gz", "-dry-run"}, "talus backup restore -h"},
		} {
			c, _, se := runCLI(t, bin, tc.args...)
			if c != 2 {
				t.Fatalf("talus %v exited %d, want 2 (stderr=%q)", tc.args, c, se)
			}
			if !strings.Contains(se, tc.wantText) {
				t.Errorf("talus %v stderr = %q, want %q", tc.args, se, tc.wantText)
			}
		}

		bareCode, _, bareStderr := runCLI(t, bin)
		if bareCode != 2 {
			t.Fatalf("bare talus exited %d, want 2 (stderr=%q)", bareCode, bareStderr)
		}
		if !strings.Contains(bareStderr, "Usage: talus") {
			t.Errorf("bare talus stderr = %q, want Usage: talus", bareStderr)
		}

		flagCode, _, flagStderr := runCLI(t, bin, "serve", "--not-a-real-flag")
		if flagCode != 2 {
			t.Fatalf("talus serve --not-a-real-flag exited %d, want 2 (stderr=%q)", flagCode, flagStderr)
		}
		if !strings.Contains(flagStderr, "Usage of serve") {
			t.Errorf("invalid flag stderr = %q, want Usage of serve", flagStderr)
		}
	})

	t.Run("ldflags version and commit override", func(t *testing.T) {
		overrideBin := buildTestBinary(t, "-X talus/internal/server.Version=9.9.9 -X talus/internal/server.Commit=deadbee")
		code, stdout, stderr := runCLI(t, overrideBin, "--version")
		if code != 0 || stderr != "" {
			t.Fatalf("override --version exited %d (stderr=%q)", code, stderr)
		}
		if got := strings.TrimSpace(stdout); got != "talus 9.9.9 (deadbee)" {
			t.Fatalf("override --version = %q, want %q", got, "talus 9.9.9 (deadbee)")
		}

		devBin := buildTestBinary(t, "-X talus/internal/server.Version= -X talus/internal/server.Commit=deadbee")
		devCode, devStdout, devStderr := runCLI(t, devBin, "--version")
		if devCode != 0 || devStderr != "" {
			t.Fatalf("empty-version --version exited %d (stderr=%q)", devCode, devStderr)
		}
		if got := strings.TrimSpace(devStdout); got != "talus dev (deadbee)" {
			t.Fatalf("empty-version --version = %q, want %q", got, "talus dev (deadbee)")
		}
	})
}
