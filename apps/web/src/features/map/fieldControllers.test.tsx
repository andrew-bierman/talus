import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { routeLineData, useWaypointAndRecorderController } from "./useFieldControllers";
import type { useGeolocation } from "./useGeolocation";
import type { RouteResponse, SearchMatch } from "@/lib/api";
import { createTalusQueryClient } from "@/lib/queries";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

type Controller = ReturnType<typeof useWaypointAndRecorderController>;

function renderController(): Controller {
  let controller: Controller | null = null;
  const geo = { breadcrumbs: [], recording: false } as unknown as ReturnType<typeof useGeolocation>;
  function Probe() {
    controller = useWaypointAndRecorderController({
      geo, units: "metric", applyGPX: () => {}, saveTrack: async () => {}, onFallbackTrips: () => {},
    });
    return null;
  }
  renderToStaticMarkup(<QueryClientProvider client={createTalusQueryClient()}><Probe /></QueryClientProvider>);
  return controller!;
}

const match = { name: "Mosquito Pass", category: "pass", longitude: -106.18, latitude: 39.28, inBounds: true } as SearchMatch;

describe("pinning a search result", () => {
  test("a double tap saves one waypoint and both taps report it", async () => {
    let posts = 0;
    globalThis.fetch = (async () => {
      posts++;
      await Bun.sleep(5);
      return Response.json({ id: "wp-1", name: match.name });
    }) as unknown as typeof fetch;
    const { pinSearchResult } = renderController();
    const outcomes = await Promise.all([pinSearchResult(match), pinSearchResult(match)]);
    expect(posts).toBe(1);
    expect(outcomes.map(outcome => outcome.error)).toEqual([false, false]);
    expect(outcomes[0]!.text).toContain("Mosquito Pass");

    await pinSearchResult(match);
    expect(posts).toBe(2);
  });

  test("a failed pin says why", async () => {
    globalThis.fetch = (async () => Response.json({ detail: "User data store unavailable" }, { status: 503 })) as unknown as typeof fetch;
    expect(await renderController().pinSearchResult(match)).toEqual({ text: "User data store unavailable", error: true });
  });
});

describe("route field across the antimeridian", () => {
  test("the rendered route LineString takes the short way across ±180", () => {
    const route = {
      geometry: { type: "LineString", coordinates: [[179.9, -17], [-179.9, -17]] },
    } as RouteResponse;
    const line = routeLineData(route).features.find(feature => feature.geometry.type === "LineString");
    const lons = (line!.geometry.coordinates as [number, number][]).map(([lon]) => lon);
    expect(Math.max(...lons) - Math.min(...lons)).toBeLessThan(1);
  });
});
