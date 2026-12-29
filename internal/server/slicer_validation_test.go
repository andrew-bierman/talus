package server

import (
	"context"
	"math"
	"strings"
	"testing"
)

func TestComputeTargetSliceBoundsValidation(t *testing.T) {
	// Neither bbox nor gpx
	if _, _, err := computeTargetSliceBounds(nil, "", 5); err == nil {
		t.Fatal("expected error when neither bbox nor gpx is supplied")
	}

	// Both bbox and gpx
	validBox := [4]float64{-106.5, 39.1, -106.1, 39.4}
	if _, _, err := computeTargetSliceBounds(&validBox, "<gpx/>", 5); err == nil {
		t.Fatal("expected error when both bbox and gpx are supplied")
	}

	// Invalid bboxes (NaN, out-of-range, zero-width, inverted)
	badBoxes := [][4]float64{
		{math.NaN(), 39.0, -106.0, 39.5},
		{-181.0, 39.0, -106.0, 39.5},
		{-106.5, -91.0, -106.0, 39.5},
		{-106.0, 39.0, -106.0, 39.5},
		{-106.0, 39.5, -106.5, 39.0},
	}
	for _, box := range badBoxes {
		b := box
		if _, _, err := computeTargetSliceBounds(&b, "", 5); err == nil {
			t.Fatalf("expected error for invalid bbox %v", box)
		}
	}

	// Valid bbox
	name, gotBox, err := computeTargetSliceBounds(&validBox, "", 5)
	if err != nil {
		t.Fatalf("unexpected error for valid bbox: %v", err)
	}
	if name != "" || gotBox != validBox {
		t.Fatalf("got (%q, %v), want (%q, %v)", name, gotBox, "", validBox)
	}

	// Invalid bufferKm values
	sampleGPX := `<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1"><trk><name>Pass</name><trkseg><trkpt lat="39.20" lon="-106.30"/><trkpt lat="39.25" lon="-106.25"/></trkseg></trk></gpx>`
	for _, badBuf := range []float64{-1, 200.1, math.NaN(), math.Inf(1)} {
		if _, _, err := computeTargetSliceBounds(nil, sampleGPX, badBuf); err == nil {
			t.Fatalf("expected error for bufferKm=%v", badBuf)
		}
	}

	// bufferKm == 0 uses defaultSliceBufKm
	gpxName, bufferedBox, err := computeTargetSliceBounds(nil, sampleGPX, 0)
	if err != nil {
		t.Fatalf("unexpected error for bufferKm=0: %v", err)
	}
	if gpxName != "Pass" {
		t.Fatalf("expected derived GPX name %q, got %q", "Pass", gpxName)
	}
	if bufferedBox[0] >= -106.30 || bufferedBox[2] <= -106.25 || bufferedBox[1] >= 39.20 || bufferedBox[3] <= 39.25 {
		t.Fatalf("expected buffered bounds around GPX track, got %v", bufferedBox)
	}
}

func TestRunPackSliceCLIValidation(t *testing.T) {
	ctx := context.Background()
	cases := []struct {
		name    string
		args    []string
		wantSub string
	}{
		{
			name:    "missing out dir",
			args:    []string{"-bbox", "-106.5,39.1,-106.1,39.4"},
			wantSub: "usage: talus pack slice",
		},
		{
			name:    "non-http source",
			args:    []string{"-out", t.TempDir(), "-bbox", "-106.5,39.1,-106.1,39.4", "-source", "ftp://example.org/places"},
			wantSub: "-source must be an HTTP(S) URL",
		},
		{
			name:    "neither bbox nor gpx",
			args:    []string{"-out", t.TempDir()},
			wantSub: "supply exactly one of -bbox or -gpx",
		},
		{
			name:    "both bbox and gpx",
			args:    []string{"-out", t.TempDir(), "-bbox", "-106.5,39.1,-106.1,39.4", "-gpx", "track.gpx"},
			wantSub: "supply exactly one of -bbox or -gpx",
		},
		{
			name:    "zero-width bbox",
			args:    []string{"-out", t.TempDir(), "-bbox", "-106.5,39.1,-106.5,39.4"},
			wantSub: "non-zero width and height",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := runPackSlice(ctx, tc.args)
			if err == nil || !strings.Contains(err.Error(), tc.wantSub) {
				t.Fatalf("runPackSlice(%v) error = %v, want substring %q", tc.args, err, tc.wantSub)
			}
		})
	}
}
