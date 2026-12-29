package server

import (
	"runtime/debug"
	"testing"
)

func TestCommitFromBuildSettingsWhitespace(t *testing.T) {
	settings := []debug.BuildSetting{
		{Key: "vcs.revision", Value: "   "},
		{Key: "vcs.modified", Value: "true"},
	}
	if got := commitFromBuildSettings(settings); got != "" {
		t.Fatalf("commitFromBuildSettings(whitespace) = %q, want empty", got)
	}
}

func TestBuildCommitAndFormatVersion(t *testing.T) {
	origVersion := Version
	origCommit := Commit
	t.Cleanup(func() {
		Version = origVersion
		Commit = origCommit
	})

	Commit = "  deadbee  "
	if got := buildCommit(); got != "deadbee" {
		t.Fatalf("buildCommit() = %q, want %q", got, "deadbee")
	}

	Version = "1.4.0"
	if got := formatVersion(); got != "talus 1.4.0 (deadbee)" {
		t.Fatalf("formatVersion() = %q, want %q", got, "talus 1.4.0 (deadbee)")
	}

	Version = "   "
	if got := formatVersion(); got != "talus dev (deadbee)" {
		t.Fatalf("formatVersion() with blank version = %q, want %q", got, "talus dev (deadbee)")
	}

	Commit = ""
	Version = "2.0.0"
	if got := formatVersion(); got != "talus 2.0.0" && buildCommit() == "" {
		t.Fatalf("formatVersion() without commit = %q, want %q", got, "talus 2.0.0")
	}
}
