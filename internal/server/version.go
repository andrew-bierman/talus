package server

import (
	"fmt"
	"runtime/debug"
	"strings"
)

// Version is the semantic version of Talus. It reads 0.0.0 on main; a version tag holds the
// real number (.github/version.json). It is also overridable at link time via -ldflags "-X talus/internal/server.Version=...".
var Version = "0.23.4"

// Commit is the optional build VCS commit, overridable via -ldflags.
// When empty, Go build info vcs.revision (when stamped) is used.
var Commit = ""

func buildCommit() string {
	if c := strings.TrimSpace(Commit); c != "" {
		return c
	}
	info, ok := debug.ReadBuildInfo()
	if !ok {
		return ""
	}
	return commitFromBuildSettings(info.Settings)
}

func commitFromBuildSettings(settings []debug.BuildSetting) string {
	var rev string
	var dirty bool
	for _, setting := range settings {
		switch setting.Key {
		case "vcs.revision":
			rev = strings.TrimSpace(setting.Value)
		case "vcs.modified":
			dirty = setting.Value == "true"
		}
	}
	if rev == "" {
		return ""
	}
	if len(rev) > 7 {
		rev = rev[:7]
	}
	if dirty {
		return rev + "-dirty"
	}
	return rev
}

func formatVersion() string {
	v := strings.TrimSpace(Version)
	if v == "" {
		v = "dev"
	}
	if commit := buildCommit(); commit != "" {
		return fmt.Sprintf("talus %s (%s)", v, commit)
	}
	return fmt.Sprintf("talus %s", v)
}
