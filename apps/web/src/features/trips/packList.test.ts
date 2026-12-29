import { describe, expect, test } from "bun:test";
import type { Pack } from "@/lib/api";
import {
  filterAndSortPacks,
  filterPacks,
  packCountLabel,
  packDisplayName,
  packPlacesLabel,
  packTotals,
  sortPacks,
} from "./packList";

function pack(overrides: Partial<Pack> & Pick<Pack, "id">): Pack {
  return {
    name: "",
    bounds: [-106.5, 39.1, -106.2, 39.4],
    bytes: 1_000,
    placeCount: 10,
    manifestUrl: `/packs/${overrides.id}/manifest.json`,
    createdAt: "2026-12-01T12:00:00Z",
    signed: false,
    ...overrides,
  };
}

const packs: Pack[] = [
  pack({ id: "leadville-weekend", name: "Leadville Weekend", bytes: 4_000, placeCount: 80, createdAt: "2026-12-20T10:00:00Z" }),
  pack({ id: "halfmoon-slice", name: "Halfmoon Slice", bytes: 2_000, placeCount: 140, createdAt: "2026-12-29T10:00:00Z" }),
  pack({ id: "default", name: "", bytes: 9_000, placeCount: 20, createdAt: "" }),
];

describe("saved pack list filtering and sorting", () => {
  test("filters on display name and id without altering the source list", () => {
    expect(filterPacks(packs, "  LEADVILLE ").map(item => item.id)).toEqual(["leadville-weekend"]);
    expect(filterPacks(packs, "halfmoon").map(item => item.id)).toEqual(["halfmoon-slice"]);
    expect(filterPacks(packs, "default").map(item => item.id)).toEqual(["default"]);
    expect(filterPacks(packs, "  ").map(item => item.id)).toEqual(packs.map(item => item.id));
    expect(filterPacks(packs, "")).not.toBe(packs);
  });

  test("sorts newest first and keeps packs without dates in their original order", () => {
    expect(sortPacks(packs, "recent").map(item => item.id)).toEqual(["halfmoon-slice", "leadville-weekend", "default"]);
    const undated = sortPacks([
      pack({ id: "first", createdAt: "not-a-date" }),
      pack({ id: "second", createdAt: "" }),
      pack({ id: "dated", createdAt: "2026-12-25T00:00:00Z" }),
    ], "recent").map(item => item.id);
    expect(undated).toEqual(["dated", "first", "second"]);
  });

  test("sorts by name, size, and places with deterministic ties", () => {
    expect(sortPacks(packs, "name").map(item => item.id)).toEqual(["default", "halfmoon-slice", "leadville-weekend"]);
    expect(sortPacks(packs, "size").map(item => item.id)).toEqual(["default", "leadville-weekend", "halfmoon-slice"]);
    expect(sortPacks(packs, "places").map(item => item.id)).toEqual(["halfmoon-slice", "leadville-weekend", "default"]);
    const named = sortPacks([
      pack({ id: "b", name: "Pack 10" }),
      pack({ id: "a", name: "Pack 2" }),
    ], "name");
    expect(named.map(item => item.id)).toEqual(["a", "b"]);
  });

  test("composes filtering and sorting and totals the visible packs", () => {
    const visible = filterAndSortPacks(packs, "pack", "size");
    expect(visible).toEqual([]);
    const sliceVisible = filterAndSortPacks(packs, "slice", "name");
    expect(sliceVisible.map(item => item.id)).toEqual(["halfmoon-slice"]);
    expect(packTotals(visible)).toEqual({ packs: 0, bytes: 0, places: 0 });
    expect(packTotals(packs)).toEqual({ packs: 3, bytes: 15_000, places: 240 });
    expect(packCountLabel(1)).toBe("1 pack");
    expect(packCountLabel(2)).toBe("2 packs");
    expect(packPlacesLabel(1)).toBe("1 place");
    expect(packPlacesLabel(1_200)).toBe("1,200 places");
    expect(packDisplayName(packs[2]!)).toBe("default");
  });
});
