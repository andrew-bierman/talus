import { describe, expect, test } from "bun:test";
import { agencyColor, basemapLayers, fieldLayers, roadColor } from "./cartography";

describe("cartography hoisted expressions and cached layers", () => {
  test("returns stable references for static expressions and field layers", () => {
    expect(roadColor("day")).toBe(roadColor("day"));
    expect(roadColor("night")).toBe(roadColor("night"));
    expect(roadColor("day")).not.toBe(roadColor("night"));
    expect(agencyColor()).toBe(agencyColor());
    expect(fieldLayers()).toBe(fieldLayers());
    expect(fieldLayers().length).toBe(24);
  });

  test("preserves basemap ordering with unknown extra layers appended in insertion order", () => {
    const style = basemapLayers(["custom_z", "roads", "earth", "custom_a", "water"], "day", true, 1, null);
    const fillIDs = style.meta.filter(m => m.kind === "fill").map(m => m.name);
    expect(fillIDs).toEqual(["earth", "water", "roads", "custom_z", "custom_a"]);
  });
});
