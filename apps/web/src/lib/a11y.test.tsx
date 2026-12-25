import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Rail } from "@/components/chrome/Rail";
import { LiquidSheet } from "@/components/liquid";
import { copyText, Message, Segmented } from "@/components/ui/primitives";
import { nextScrubRatio, RouteSummaryBlock } from "@/features/map/RouteBuilderParts";
import { WaypointCategoryPicker } from "@/features/trips/WaypointParts";
import type { RouteResponse } from "./api";
import { captureFocusReturn, nextRadioIndex } from "./a11y";

const tabStops = (html: string) =>
  [...html.matchAll(/<button[^>]*role="radio"[^>]*>/g)].map(([tag]) => /tabindex="(-?\d)"/i.exec(tag)?.[1]);

describe("keyboard and screen reader behavior", () => {
  test("radio groups are one tab stop with arrow-key movement", () => {
    const options = [{ value: "a", label: "A" }, { value: "b", label: "B" }, { value: "c", label: "C" }];
    const group = (value: string) =>
      tabStops(renderToStaticMarkup(<Segmented label="Mode" value={value} options={options} onChange={() => {}} />));
    expect(group("b")).toEqual(["-1", "0", "-1"]);
    expect(group("unknown")).toEqual(["0", "-1", "-1"]);
    expect(tabStops(renderToStaticMarkup(<WaypointCategoryPicker value="camp" onChange={() => {}} />)).filter(stop => stop === "0")).toHaveLength(1);

    expect(nextRadioIndex("ArrowRight", 2, 3)).toBe(0);
    expect(nextRadioIndex("ArrowUp", 0, 3)).toBe(2);
    expect(nextRadioIndex("End", 0, 3)).toBe(2);
    expect(nextRadioIndex("Tab", 0, 3)).toBeNull();
  });

  test("closing a panel returns focus to its opener only when focus was inside", () => {
    let focused = 0;
    const opener = { isConnected: true, focus: () => focused++ } as unknown as HTMLElement;
    const inside = {} as Element;
    const elsewhere = {} as Element;
    const root: { activeElement: Element | null } = { activeElement: opener };
    const panel = { contains: (node: Node | null) => node === inside };

    const release = captureFocusReturn(panel, root);
    root.activeElement = elsewhere;
    release();
    expect(focused).toBe(0);
    root.activeElement = inside;
    release();
    expect(focused).toBe(1);
  });

  test("errors are announced at once and running GPS updates are not", () => {
    expect(renderToStaticMarkup(<Message text="Failed" error quiet />)).toMatch(/role="alert"(?!.*aria-live="off")/);
    expect(renderToStaticMarkup(<Message text="12 pts" quiet />)).toContain('aria-live="off"');
    expect(renderToStaticMarkup(<Message text="Saved" />)).not.toContain("aria-live");
  });

  test("workspace tabs and side panels expose valid roles and the advisory count", () => {
    const rail = renderToStaticMarkup(<Rail view="map" onView={() => {}} health="ok" expiredAdvisories={2} />);
    expect(rail).not.toContain('role="tablist"');
    expect(rail).toContain('aria-label="Field &amp; rig, 2 expired advisories"');
    const sheet = renderToStaticMarkup(<LiquidSheet open title="Map Layers" onOpenChange={() => {}}>x</LiquidSheet>);
    expect(sheet).toMatch(/role="region"[^>]*aria-label="Map Layers"/);
  });

  test("the elevation profile can be scrubbed from the keyboard", () => {
    const route = {
      costing: "auto", distanceKm: 10, durationSeconds: 600, withinMapBounds: true,
      geometry: { type: "LineString", coordinates: [[0, 0], [0.09, 0]] }, bounds: [0, 0, 0.09, 0],
      elevationProfile: [{ distanceKm: 0, elevationM: 100 }, { distanceKm: 10, elevationM: 300 }],
    } as unknown as RouteResponse;
    const html = renderToStaticMarkup(<RouteSummaryBlock route={route} units="metric" keyedSteps={[]} />);
    expect(html).toMatch(/<svg[^>]*role="slider"[^>]*tabindex="0"[^>]*aria-valuenow="0"/i);
    expect(nextScrubRatio("ArrowRight", 0.5)).toBeCloseTo(0.52);
    expect(nextScrubRatio("ArrowLeft", 0.01)).toBe(0);
    expect(nextScrubRatio("End", 0)).toBe(1);
    expect(nextScrubRatio("Tab", 0.5)).toBeNull();
  });
});

describe("copying on a plain-HTTP rig address", () => {
  const scope = globalThis as unknown as Record<string, unknown>;
  const saved = { document: scope.document, HTMLElement: scope.HTMLElement };
  afterEach(() => {
    Object.assign(scope, saved);
  });

  function fakeDocument(copies: boolean) {
    const log: string[] = [];
    const area = { value: "", style: {}, select: () => log.push("select"), remove: () => log.push("remove") };
    scope.HTMLElement = class {};
    scope.document = {
      activeElement: null,
      body: { appendChild: () => log.push("body") },
      createElement: () => area,
      querySelectorAll: () => [{ appendChild: () => log.push("dialog") }],
      execCommand: (command: string) => {
        log.push(`${command}:${area.value}`);
        return copies;
      },
    };
    return log;
  }

  test("falls back to a selection inside the open dialog", async () => {
    const log = fakeDocument(true);
    expect(await copyText("http://talus.local")).toBe(true);
    expect(log).toEqual(["dialog", "select", "copy:http://talus.local", "remove"]);
  });

  test("still reports failure when the browser refuses", async () => {
    fakeDocument(false);
    expect(await copyText("x")).toBe(false);
  });
});
