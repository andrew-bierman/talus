package server

import (
	"strings"
	"testing"
)

func TestIsValidPackSlugMatchesPattern(t *testing.T) {
	for _, ok := range []string{"a", "leadville-1234abcd", "moab_v1.2-test", strings.Repeat("a", 80)} {
		if !isValidPackSlug(ok) || !packIDSlugPattern.MatchString(ok) {
			t.Fatalf("expected valid slug %q", ok)
		}
	}
	for _, bad := range []string{"", "-lead", ".hidden", "Upper", "bad/slash", "space here", strings.Repeat("a", 81)} {
		if isValidPackSlug(bad) || packIDSlugPattern.MatchString(bad) {
			t.Fatalf("expected invalid slug %q", bad)
		}
	}
}
