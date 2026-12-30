import { describe, expect, it } from "bun:test";
import type { ElevationPoint, LngLat } from "./api";
import {
  elevationAtKm,
  elevationGradeAtKm,
  pathKm,
  pointAlongPath,
  prepareElevationProfile,
  preparePathIndex,
  sampleElevationAtKm,
  samplePathAtKm,
} from "./geo";

describe("indexed route scrubbing", () => {
  it("matches pointAlongPath across knots, duplicates, and clamping", () => {
    const line: LngLat[] = [
      [-106.3, 39.2],
      [-106.3, 39.2], // duplicate zero-length vertex
      [-106.25, 39.25],
      [-106.2, 39.22],
      [-106.15, 39.3],
    ];
    const index = preparePathIndex(line);
    const total = pathKm(line);
    expect(index.totalKm).toBeCloseTo(total, 9);

    for (const frac of [-0.5, 0, 0.1, 0.25, 0.5, 0.75, 1, 1.5]) {
      const km = frac * total;
      const expected = pointAlongPath(line, km);
      const actual = samplePathAtKm(index, km);
      expect(actual).not.toBeNull();
      expect(actual![0]).toBeCloseTo(expected![0], 9);
      expect(actual![1]).toBeCloseTo(expected![1], 9);
    }

    expect(samplePathAtKm(preparePathIndex([]), 1)).toBeNull();
    expect(samplePathAtKm(preparePathIndex([[-106.3, 39.2]]), 5)).toEqual([-106.3, 39.2]);
  });

  it("matches elevationAtKm and elevationGradeAtKm in a single binary search", () => {
    const profile: ElevationPoint[] = [
      { distanceKm: 0, elevationM: 3000 },
      { distanceKm: 1, elevationM: 3100 },
      { distanceKm: 2, elevationM: 3050 },
      { distanceKm: 4, elevationM: 3250 },
      { distanceKm: Number.NaN, elevationM: 9999 },
    ];
    const prepared = prepareElevationProfile(profile);
    expect(prepared?.length).toBe(4);

    for (const km of [-1, 0, 0.5, 1, 1.5, 2, 3, 4, 10]) {
      const sample = sampleElevationAtKm(prepared, km);
      expect(sample).not.toBeNull();
      expect(sample!.elevationM).toBeCloseTo(elevationAtKm(profile, km)!, 9);
      expect(sample!.gradePct!).toBeCloseTo(elevationGradeAtKm(profile, km)!, 9);
    }

    // Zero-span duplicate knot returns null grade safely.
    const dup = prepareElevationProfile([
      { distanceKm: 0, elevationM: 10 },
      { distanceKm: 0, elevationM: 20 },
    ]);
    expect(sampleElevationAtKm(dup, 0)?.gradePct).toBeNull();
    expect(prepareElevationProfile([])).toBeNull();
    expect(sampleElevationAtKm(prepareElevationProfile([{ distanceKm: 0, elevationM: 3000 }]), 1)).toEqual({
      elevationM: 3000,
      gradePct: null,
    });
  });
});
