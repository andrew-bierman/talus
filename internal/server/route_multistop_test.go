package server

import (
	"math"
	"testing"
)

func TestBuildRouteLegsFallbacks(t *testing.T) {
	t.Parallel()

	waypoints := []routeWaypoint{
		{Latitude: 39.25, Longitude: -106.29},
		{Latitude: 39.30, Longitude: -106.35},
		{Latitude: 39.35, Longitude: -106.40},
	}

	multi := buildRouteLegs(waypoints, []routeLegInput{
		{LengthKm: 5.2, TimeSec: 600, ManeuverKm: 9.9, ManeuverSec: 999},
		{LengthKm: 0, TimeSec: 0, ManeuverKm: 3.4, ManeuverSec: 420},
	}, 99, 9999)
	if len(multi) != 2 {
		t.Fatalf("len(multi) = %d, want 2", len(multi))
	}
	if multi[0].DistanceKm != 5.2 || multi[0].DistanceMeters != 5200 || multi[0].DurationSeconds != 600 {
		t.Fatalf("leg 0 = %+v", multi[0])
	}
	if multi[1].DistanceKm != 3.4 || multi[1].DistanceMeters != 3400 || multi[1].DurationSeconds != 420 {
		t.Fatalf("leg 1 = %+v", multi[1])
	}

	single := buildRouteLegs(waypoints[:2], []routeLegInput{
		{LengthKm: 0, TimeSec: 0, ManeuverKm: 0, ManeuverSec: 0},
	}, 12.34, 1500)
	if single[0].DistanceKm != 12.34 || single[0].DistanceMeters != 12340 || single[0].DurationSeconds != 1500 {
		t.Fatalf("single trip fallback = %+v", single[0])
	}
}

func TestMergeInlineElevation(t *testing.T) {
	t.Parallel()

	f := func(v float64) *float64 { return &v }
	legs := []routeLeg{{DistanceKm: 2.0}, {DistanceKm: 3.0}}

	merged := mergeInlineElevation(legs, []routeLegInput{
		{Elevation: []*float64{f(3000), f(3100)}},
		{Elevation: []*float64{f(3100), f(3050), f(3200)}},
	})
	if len(merged) != 4 {
		t.Fatalf("merged len = %d, want 4 (deduped boundary): %+v", len(merged), merged)
	}
	if merged[0].DistanceKm != 0 || merged[1].DistanceKm != 2.0 || merged[3].DistanceKm != 5.0 {
		t.Fatalf("unexpected merged distances: %+v", merged)
	}

	if got := mergeInlineElevation(legs, []routeLegInput{
		{Elevation: []*float64{f(3000), f(3100)}},
		{Elevation: []*float64{f(3100)}},
	}); got != nil {
		t.Fatalf("expected nil when a leg has <2 elevation points, got %+v", got)
	}

	if got := mergeInlineElevation(nil, nil); got != nil {
		t.Fatalf("expected nil for empty legs, got %+v", got)
	}
}

func TestDistancesAlongRoute(t *testing.T) {
	t.Parallel()

	coords := [][2]float64{
		{-106.29, 39.25},
		{-106.30, 39.26},
		{-106.31, 39.27},
		{-106.32, 39.28},
	}
	legs := []routeLeg{{DistanceKm: 4.0}, {DistanceKm: 6.0}}
	got := distancesAlongRoute(coords, []int{2, 3}, legs)
	if len(got) != 4 || got[0] != 0 || math.Abs(got[2]-4.0) > 1e-9 || math.Abs(got[3]-10.0) > 1e-9 {
		t.Fatalf("distancesAlongRoute = %v, want [0, ..., 4.0, 10.0]", got)
	}
}

func TestElevationAtAndSlice(t *testing.T) {
	t.Parallel()

	profile := []elevationPoint{
		{DistanceKm: 0, ElevationM: 3000},
		{DistanceKm: 2, ElevationM: 3200},
		{DistanceKm: 4, ElevationM: 3100},
	}
	if got := elevationAt(profile, -1); got != 3000 {
		t.Fatalf("clamp low = %v, want 3000", got)
	}
	if got := elevationAt(profile, 1); math.Abs(got-3100) > 1e-9 {
		t.Fatalf("interp = %v, want 3100", got)
	}
	if got := elevationAt(profile, 10); got != 3100 {
		t.Fatalf("clamp high = %v, want 3100", got)
	}

	sliced := sliceElevation(profile, 1, 3)
	if len(sliced) != 3 || sliced[0].ElevationM != 3100 || sliced[1].DistanceKm != 2 || sliced[2].ElevationM != 3150 {
		t.Fatalf("sliceElevation = %+v", sliced)
	}
}

func TestAnnotateLegElevation(t *testing.T) {
	t.Parallel()

	legs := []routeLeg{{DistanceKm: 2.0}, {DistanceKm: 2.0}}
	profile := []elevationPoint{
		{DistanceKm: 0, ElevationM: 3000},
		{DistanceKm: 2, ElevationM: 3150.5},
		{DistanceKm: 4, ElevationM: 3090.2},
	}
	ascent, descent := annotateLegElevation(legs, profile)
	if ascent != 150.5 || descent != 60.3 {
		t.Fatalf("totals = (%v, %v), want (150.5, 60.3)", ascent, descent)
	}
	if legs[0].AscentMeters != 150.5 || legs[0].DescentMeters != 0 {
		t.Fatalf("leg 0 = %+v", legs[0])
	}
	if legs[1].AscentMeters != 0 || legs[1].DescentMeters != 60.3 {
		t.Fatalf("leg 1 = %+v", legs[1])
	}

	emptyAsc, emptyDesc := annotateLegElevation(legs, profile[:1])
	if emptyAsc != 0 || emptyDesc != 0 {
		t.Fatalf("expected (0, 0) for short profile, got (%v, %v)", emptyAsc, emptyDesc)
	}
}

func TestElevationBinarySearchEdgeCasesAndParity(t *testing.T) {
	t.Parallel()

	// Duplicate distance points (zero-span plateau) + multi-leg fractional boundaries.
	profile := []elevationPoint{
		{DistanceKm: 0, ElevationM: 2000},
		{DistanceKm: 1.5, ElevationM: 2150},
		{DistanceKm: 1.5, ElevationM: 2180},
		{DistanceKm: 3.0, ElevationM: 2050},
		{DistanceKm: 5.5, ElevationM: 2400},
		{DistanceKm: 8.0, ElevationM: 2200},
	}
	for _, pair := range [][2]float64{{0, 1.5}, {0.5, 4.0}, {1.5, 5.5}, {3.0, 8.0}, {4.0, 4.0}, {6.0, 10.0}} {
		wantGain, wantLoss := elevationGainLoss(sliceElevation(profile, pair[0], pair[1]))
		gotGain, gotLoss := elevationGainLossRange(profile, pair[0], pair[1])
		if math.Abs(gotGain-wantGain) > 1e-9 || math.Abs(gotLoss-wantLoss) > 1e-9 {
			t.Errorf("range [%v,%v]: got (%v,%v), want (%v,%v)", pair[0], pair[1], gotGain, gotLoss, wantGain, wantLoss)
		}
	}
}
