import { describe, expect, test } from "bun:test";
import { nextAdvisoryExpiry } from "@/features/map/useApplianceData";
import type { Advisory, LibraryEntry, LngLat } from "./api";
import { canonicalBounds, normalizeBounds, unwrapPath, wrapLng } from "./geo";
import { buildFeatureInspection, detectAgency } from "./inspector";

describe("coordinates past the antimeridian", () => {
  test("longitudes from other world copies become valid WGS84", () => {
    expect(wrapLng(-106.3)).toBe(-106.3);
    expect(wrapLng(180)).toBe(180);
    expect(wrapLng(190)).toBe(-170);
    expect(wrapLng(-185)).toBe(175);
    expect(wrapLng(528.5)).toBe(168.5);
  });

  test("boxes move to the world copy they were drawn in", () => {
    expect(normalizeBounds([-191.65, -45.25], [-190.9, -44.8])).toEqual([168.35, -45.25, 169.1, -44.8]);
    expect(canonicalBounds([170, -50, 185, -40])).toEqual([170, -50, 180, -40]);
    expect(canonicalBounds([-300, -95, 200, 95])).toEqual([-180, -90, 180, 90]);
  });

  test("a line across the antimeridian is not drawn around the globe", () => {
    const crossing: LngLat[] = [[179.9, -17], [-179.9, -17], [-179.7, -17]];
    const lons = unwrapPath(crossing).map(([lon]) => lon);
    expect(lons[1]).toBeCloseTo(180.1);
    expect(lons[2]).toBeCloseTo(180.3);
  });
});

describe("land manager shown for a tapped parcel", () => {
  const entry = { role: "land-management", attribution: "BLM", title: "Surface management" } as LibraryEntry;
  const inspect = (props: Record<string, unknown>) => buildFeatureInspection(props, [-106, 39], { entry });

  test("a state forest is state land, a national forest is federal", () => {
    expect(inspect({ adm_manage: "STA", ADMIN_UNIT_NAME: "Colorado State Forest" }).agency?.code).toBe("State");
    expect(detectAgency("Colorado State Forest")?.code).toBe("State");
    expect(detectAgency("United States Forest Service")?.code).toBe("USFS");
    expect(detectAgency("San Isabel National Forest")?.code).toBe("USFS");
  });

  test("a private parcel is not presented as public land because of its unit name", () => {
    const parcel = inspect({ adm_manage: "PRI", unit_name: "Pine Ridge Estates" });
    expect(parcel.agency?.code).toBe("Private");
    expect(inspect({ adm_manage: "PRI", unit_name: "Forest Lakes" }).agency?.code).toBe("Private");
  });

  test("an unrecognized manager is named, not badged as BLM", () => {
    const parcel = inspect({ adm_manage: "County Parks" });
    expect(parcel.agency).toBeUndefined();
    expect(parcel.rows[0]).toEqual(["Managing agency", "County Parks"]);
    expect(inspect({}).agency?.code).toBe("BLM");
  });
});

test("finds when the next advisory lapses", () => {
  const at = (iso: string) => ({ expiresAt: iso }) as Advisory;
  const now = Date.parse("2026-12-24T12:00:00Z");
  const advisories = [at("2026-12-20T00:00:00Z"), at("2026-12-30T00:00:00Z"), at("2026-12-25T00:00:00Z"), at("")];
  expect(nextAdvisoryExpiry(advisories, now)).toBe(Date.parse("2026-12-25T00:00:00Z"));
  expect(nextAdvisoryExpiry(advisories.slice(0, 1), now)).toBeNull();
  expect(nextAdvisoryExpiry(null, now)).toBeNull();
});
