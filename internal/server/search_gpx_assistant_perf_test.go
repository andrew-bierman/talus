package server

import (
	"bytes"
	"encoding/xml"
	"strings"
	"testing"
	"time"
	"unicode"
)

func TestCountSearchWordsMatchesFieldsFunc(t *testing.T) {
	t.Parallel()

	inputs := []string{
		"",
		"   --- !!!  ",
		"Leadville",
		"Mount Elbert Trailhead",
		"Café Cañón — 14er",
		"one two three four five six seven eight nine ten eleven twelve",
		"one two three four five six seven eight nine ten eleven twelve thirteen fourteen",
		"a-b_c/d.e,f;g:h+i=j(k)l[m]",
		"北京 登山口 2026",
	}
	for _, q := range inputs {
		ref := strings.FieldsFunc(q, func(r rune) bool {
			return !unicode.IsLetter(r) && !unicode.IsNumber(r) && !unicode.IsMark(r)
		})
		want := len(ref)
		if want > 13 {
			want = 13
		}
		got := countSearchWords(q, 12)
		if got != want {
			t.Errorf("countSearchWords(%q, 12) = %d, want %d (ref len %d)", q, got, want, len(ref))
		}
	}
}

func TestGPXTimeFastPathMatchesTimeParse(t *testing.T) {
	t.Parallel()

	inputs := []string{
		"",
		"   ",
		"2026-08-15T12:30:00Z",
		"2026-08-15T12:30:00.123Z",
		"2026-08-15T12:30:00.100Z",
		"2026-08-15T12:30:00.000000000Z",
		"2024-02-29T23:59:59Z",
		"2025-02-29T23:59:59Z",
		"2026-08-15T12:30:00-07:00",
		"2026-08-15T12:30:00+05:30",
		"2026-08-15T12:30:00",
		"2026-08-15T24:00:00Z",
		"2026-13-01T00:00:00Z",
		"2026-08-15T12:30:00.Z",
		"2026-08-15t12:30:00z",
		"not-a-timestamp",
	}
	for _, raw := range inputs {
		got := gpxTime(raw)
		want := ""
		trimmed := strings.TrimSpace(raw)
		if trimmed != "" {
			for _, layout := range gpxTimeLayouts {
				if parsed, err := time.Parse(layout, trimmed); err == nil {
					want = parsed.UTC().Format(time.RFC3339Nano)
					break
				}
			}
		}
		if got != want {
			t.Errorf("gpxTime(%q) = %q, want %q", raw, got, want)
		}
	}
	if !isCanonicalUTCRFC3339("2026-08-15T12:30:00.123Z") {
		t.Fatal("expected canonical fractional UTC timestamp to hit fast path")
	}
	if isCanonicalUTCRFC3339("2026-08-15T12:30:00.100Z") {
		t.Fatal("expected trailing-zero fractional timestamp to bypass fast path for RFC3339Nano normalization")
	}
}

func TestEncodeGPXExportDocumentMatchesEncodingXML(t *testing.T) {
	t.Parallel()

	doc := gpxOutDoc{
		Xmlns:   gpxExportNamespace,
		Version: "1.1",
		Creator: "Talus",
		Waypoints: []gpxOutPoint{
			{Lat: "39.25", Lon: "-106.29", Ele: "3094.5", Time: "2026-08-15T10:00:00Z", Name: `Camp & "Pass" <1>`, Desc: "Line1\nLine2\t'ok'\x01", Type: "camp"},
			{Lat: "39.26", Lon: "-106.3"},
		},
		Routes: []gpxOutRoute{
			{Name: "Empty Route"},
			{
				Name: "Loop & Spur",
				Desc: "4x4 > 2wd",
				Points: []gpxOutPoint{
					{Lat: "39.2", Lon: "-106.2", Name: "Start"},
					{Lat: "39.3", Lon: "-106.3"},
				},
			},
		},
		Tracks: []gpxOutTrack{
			{Name: "Empty Track"},
			{
				Name: "Mosquito Pass 🏔️",
				Desc: "Ridge line",
				Segments: []gpxOutSegment{
					{Points: nil},
					{Points: []gpxOutPoint{
						{Lat: "39.21", Lon: "-106.21", Ele: "3500", Time: "2026-08-15T11:00:00Z"},
						{Lat: "39.22", Lon: "-106.22"},
					}},
				},
			},
		},
	}
	doc.Metadata.Name = "Talus export"
	doc.Metadata.Time = "2026-08-15T14:00:00Z"

	skipped := []string{"bad--track--1--", "   ", "ok-id"}

	got, err := encodeGPXExportDocument(doc, skipped)
	if err != nil {
		t.Fatalf("encodeGPXExportDocument: %v", err)
	}

	var refBuf bytes.Buffer
	refBuf.WriteString(xml.Header)
	enc := xml.NewEncoder(&refBuf)
	enc.Indent("", "  ")
	if err := enc.Encode(doc); err != nil {
		t.Fatalf("xml.Encoder.Encode: %v", err)
	}
	if err := enc.Flush(); err != nil {
		t.Fatalf("xml.Encoder.Flush: %v", err)
	}
	for _, id := range skipped {
		safeID := sanitizeXMLCommentText(id)
		if safeID == "" {
			safeID = "unknown"
		}
		refBuf.WriteString("\n<!-- skipped unreadable track ")
		refBuf.WriteString(safeID)
		refBuf.WriteString(" -->")
	}
	refBuf.WriteByte('\n')

	if !bytes.Equal(got, refBuf.Bytes()) {
		t.Fatalf("encodeGPXExportDocument diverged from encoding/xml:\nGOT:\n%s\nWANT:\n%s", got, refBuf.Bytes())
	}
}

func TestTermScoreFieldsClipAndJoinLowerHints(t *testing.T) {
	t.Parallel()

	stems := termStems([]string{"water", "camp", "trailhead"})
	if got := termScoreFields(stems, "Campground Spring", "Clean Water at Trailheads!"); got != 3 {
		t.Fatalf("ASCII all-match score = %d, want 3", got)
	}
	if got := termScoreFields(stems, "CAMP", "campground", "no match"); got != 1 {
		t.Fatalf("duplicate match score = %d, want 1", got)
	}
	if got := termScoreFields(termStems([]string{"café", "pass"}), "Café Pass", "Alpine"); got != 2 {
		t.Fatalf("Unicode score = %d, want 2", got)
	}

	var g grounding
	if got := g.clip("  Leadville  ", 20); got != "Leadville" || g.truncated {
		t.Fatalf("short clip = %q truncated=%v", got, g.truncated)
	}
	if got := g.clip("北京登山口", 3); got != "北京登…" || !g.truncated {
		t.Fatalf("multibyte clip = %q truncated=%v", got, g.truncated)
	}
	if got := g.clip("café", 4); got != "café" {
		t.Fatalf("exact rune-boundary clip = %q", got)
	}

	for _, tc := range [][3]string{
		{"USGS 3DEP Hillshade", "https://Example.COM/Map", "Public Domain"},
		{"Cañón del Cobre", "https://example.org", "CC-BY"},
		{"", "", ""},
	} {
		want := strings.ToLower(strings.Join([]string{tc[0], tc[1], tc[2]}, " "))
		if got := joinLowerHints(tc[0], tc[1], tc[2]); got != want {
			t.Errorf("joinLowerHints(%q,%q,%q) = %q, want %q", tc[0], tc[1], tc[2], got, want)
		}
	}
}
