import { describe, expect, test } from "bun:test";
import type { SearchResponse } from "@/lib/api";
import {
  buildSearchParams,
  highlightMatchSegments,
  nextSearchSelection,
  SearchResponseCache,
  shouldTriggerLiveSearch,
} from "./searchModel";

function makeResponse(query: string, names: string[]): SearchResponse {
  return {
    query,
    count: names.length,
    attribution: "OSM",
    license: "ODbL-1.0",
    source: "https://example.org",
    results: names.map((name, idx) => ({
      name,
      category: "place",
      longitude: -106.3 + idx * 0.01,
      latitude: 39.2,
      inBounds: true,
    })),
  };
}

describe("SearchResponseCache", () => {
  test("promotes accessed entries and evicts the least recently used entry", () => {
    const cache = new SearchResponseCache(2);
    cache.set("a", makeResponse("alpha", ["Alpha"]));
    cache.set("b", makeResponse("bravo", ["Bravo"]));
    expect(cache.size).toBe(2);

    // Touch "a" so "b" becomes least recently used.
    expect(cache.get("a")?.query).toBe("alpha");
    cache.set("c", makeResponse("charlie", ["Charlie"]));

    expect(cache.size).toBe(2);
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")?.query).toBe("alpha");
    expect(cache.get("c")?.query).toBe("charlie");

    cache.clear();
    expect(cache.size).toBe(0);
  });
});

describe("search helpers", () => {
  test("live search triggers at 2+ non-whitespace characters", () => {
    expect(shouldTriggerLiveSearch("")).toBe(false);
    expect(shouldTriggerLiveSearch("  a ")).toBe(false);
    expect(shouldTriggerLiveSearch("le")).toBe(true);
    expect(shouldTriggerLiveSearch("  Leadville  ")).toBe(true);
  });

  test("buildSearchParams normalizes pack and rounds view bounds", () => {
    const params = buildSearchParams("  Leadville ", "co-rockies", [-106.512349, 39.10001, -106.10009, 39.41236]);
    expect(params.get("q")).toBe("Leadville");
    expect(params.get("limit")).toBe("12");
    expect(params.get("pack")).toBe("co-rockies");
    expect(params.get("bbox")).toBe("-106.5123,39.1,-106.1001,39.4124");
  });

  test("nextSearchSelection wraps cleanly in both directions", () => {
    expect(nextSearchSelection(-1, 0, 1)).toBe(-1);
    expect(nextSearchSelection(-1, 3, 1)).toBe(0);
    expect(nextSearchSelection(-1, 3, -1)).toBe(2);
    expect(nextSearchSelection(2, 3, 1)).toBe(0);
    expect(nextSearchSelection(0, 3, -1)).toBe(2);
    expect(nextSearchSelection(1, 3, 1)).toBe(2);
  });

  test("highlightMatchSegments matches diacritic-insensitive word prefixes", () => {
    const segs = highlightMatchSegments("Café Leadville Campground", "cafe lead");
    expect(segs).toEqual([
      { text: "Café", matched: true },
      { text: " ", matched: false },
      { text: "Lead", matched: true },
      { text: "ville Campground", matched: false },
    ]);

    expect(highlightMatchSegments("Hope Pass", "")).toEqual([{ text: "Hope Pass", matched: false }]);
    expect(highlightMatchSegments("Hope Pass", "pass")).toEqual([
      { text: "Hope ", matched: false },
      { text: "Pass", matched: true },
    ]);
  });
});
