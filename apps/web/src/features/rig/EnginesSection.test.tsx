import { QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, test } from "bun:test";
import { createStore, Provider as JotaiProvider } from "jotai";
import { renderToStaticMarkup } from "react-dom/server";
import { api, APIError, type EnginesResponse } from "@/lib/api";
import { createTalusQueryClient, invalidateApplianceQueries, queryKeys } from "@/lib/queries";
import {
  describeRollbackTarget,
  engineDotState,
  engineModeBadgeTone,
  EnginesSection,
  formatSaveFeedback,
} from "./EnginesSection";

const SAMPLE_ENGINES: EnginesResponse = {
  engines: [
    {
      id: "martin",
      name: "Martin Tiles",
      capability: "tiles",
      description: "Serves PMTiles archives over standard HTTP tile endpoints.",
      mode: "external",
      url: "http://127.0.0.1:8092/catalog",
      managedDefaultUrl: "http://tiles:3000",
      composeProfile: "compose.pilot.yaml (service: tiles)",
      source: "operator",
      status: "healthy",
      httpStatus: 200,
      latencyMs: 4,
      storageBytes: 12_582_912,
      storageNote: "2 shared library archive(s) measured on disk.",
      canRollback: true,
      previousMode: "disabled",
    },
    {
      id: "kiwix",
      name: "Kiwix Reference",
      capability: "reference",
      description: "Serves offline ZIM encyclopedias and field reference archives.",
      mode: "managed",
      url: "http://knowledge:8080",
      managedDefaultUrl: "http://knowledge:8080",
      composeProfile: "compose.pilot.yaml (service: knowledge)",
      source: "env",
      status: "unhealthy",
      error: "connection refused",
      storageBytes: 4_194_304,
      storageNote: "Measured 4.0 MiB in local zim/ reference directory.",
      canRollback: false,
    },
    {
      id: "valhalla",
      name: "Valhalla Routing",
      capability: "routing",
      description: "Computes offline turn-by-turn routes from local OSM tiles.",
      mode: "disabled",
      managedDefaultUrl: "http://routing:8002",
      composeProfile: "compose.pilot.yaml (--profile routing, service: routing)",
      source: "default",
      status: "unconfigured",
      storageBytes: 0,
      storageNote: "No local routing/ graph detected.",
      canRollback: false,
    },
  ],
  operatorBoundary: {
    zeroHostContainerSocket: true,
    tokenGatedMutations: true,
    allowedEngines: ["martin", "kiwix", "valhalla"],
    composeFile: "compose.pilot.yaml",
    summary: "Constrained operator boundary: allowlisted HTTP endpoints, token-gated writes, zero host container socket access.",
  },
};

function renderWithEnginesCache(cached: EnginesResponse | null | undefined): string {
  const queryClient = createTalusQueryClient();
  if (cached !== undefined) {
    queryClient.setQueryData(queryKeys.engines, cached);
  }
  const store = createStore();
  return renderToStaticMarkup(
    <JotaiProvider store={store}>
      <QueryClientProvider client={queryClient}>
        <EnginesSection />
      </QueryClientProvider>
    </JotaiProvider>,
  );
}

describe("EnginesSection helpers, API client, and rendering", () => {
  test("maps engine health, mode badge tones, rollback descriptions, and save feedback accurately", () => {
    expect(engineDotState({ mode: "disabled", status: "unconfigured" })).toBe("off");
    expect(engineDotState({ mode: "external", status: "healthy" })).toBe("ok");
    expect(engineDotState({ mode: "managed", status: "unhealthy" })).toBe("error");

    expect(engineModeBadgeTone({ mode: "disabled", status: "unconfigured" })).toBe("neutral");
    expect(engineModeBadgeTone({ mode: "external", status: "healthy" })).toBe("ok");
    expect(engineModeBadgeTone({ mode: "managed", status: "unhealthy" })).toBe("warn");

    expect(describeRollbackTarget({ previousMode: "disabled" })).toBe("Off");
    expect(describeRollbackTarget({ previousMode: "external", previousUrl: "http://127.0.0.1:3000" })).toBe(
      "External (http://127.0.0.1:3000)",
    );
    expect(describeRollbackTarget({ previousMode: "managed", previousUrl: "http://tiles:3000" })).toBe(
      "Managed (http://tiles:3000)",
    );

    const baseEngine = SAMPLE_ENGINES.engines[0]!;
    expect(formatSaveFeedback({ ...baseEngine, mode: "disabled", url: "", canRollback: false })).toEqual({
      text: "Martin Tiles disabled.",
      error: false,
    });
    expect(formatSaveFeedback({ ...baseEngine, mode: "disabled", url: "", canRollback: true })).toEqual({
      text: "Martin Tiles disabled. Rollback remains available.",
      error: false,
    });
    expect(formatSaveFeedback(baseEngine)).toEqual({
      text: "Saved External endpoint http://127.0.0.1:8092/catalog (healthy · 4 ms).",
      error: false,
    });
  });

  test("renders Martin, Kiwix, and Valhalla cards with storage impact, rollback control, and loading/unavailable states", () => {
    const html = renderWithEnginesCache(SAMPLE_ENGINES);
    expect(html).toContain("Optional Engines");
    expect(html).toContain("Martin Tiles");
    expect(html).toContain("Kiwix Reference");
    expect(html).toContain("Valhalla Routing");
    expect(html).toContain("12.6 MB");
    expect(html).toContain("4.2 MB");
    expect(html).toContain("Verify Setup");
    expect(html).toContain("Save &amp; Verify");
    expect(html).toContain("Rollback");
    expect(html).toContain("Constrained operator boundary");
    // Secondary engine editors remain mounted (hidden) so collapsing/switching preserves mutation locks.
    expect(html).toContain('id="engine-panel-kiwix" hidden=""');
    expect(html).toContain('id="engine-panel-valhalla" hidden=""');

    const loadingHtml = renderWithEnginesCache(undefined);
    expect(loadingHtml).toContain("Checking optional engines…");

    const unavailableHtml = renderWithEnginesCache(null);
    expect(unavailableHtml).toContain("Optional engine management unavailable.");
  });

  test("wires api.engines, verifyEngine, updateEngine, and rollbackEngine with Bearer auth and problem parsing", async () => {
    const calls: Array<{ url: string; method: string; auth: string | null; body: string | null }> = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      calls.push({
        url,
        method: init?.method ?? "GET",
        auth: headers.get("Authorization"),
        body: typeof init?.body === "string" ? init.body : null,
      });

      if (url === "/api/engines") {
        return Response.json(SAMPLE_ENGINES);
      }
      if (url === "/api/operator/engines/martin/verify") {
        return Response.json({
          engine: "martin",
          mode: "external",
          url: "http://127.0.0.1:3000",
          reachable: true,
          status: "healthy",
          probeUrl: "http://127.0.0.1:3000/health",
          httpStatus: 200,
          latencyMs: 3,
        });
      }
      if (url === "/api/operator/engines/martin" && init?.method === "PUT") {
        return Response.json(SAMPLE_ENGINES.engines[0]);
      }
      if (url === "/api/operator/engines/martin/rollback") {
        return Response.json({ ...SAMPLE_ENGINES.engines[0], mode: "disabled", url: "", canRollback: false });
      }
      return Response.json({ detail: "verification failed" }, { status: 422 });
    }) as typeof fetch;

    try {
      const list = await api.engines();
      expect(list?.engines.length).toBe(3);

      const verified = await api.verifyEngine("martin", { mode: "external", url: "http://127.0.0.1:3000" }, " tok-1 ");
      expect(verified.reachable).toBe(true);
      expect(verified.httpStatus).toBe(200);

      const updated = await api.updateEngine(
        "martin",
        { mode: "external", url: "http://127.0.0.1:8092/catalog", verifyFirst: true },
        "tok-1",
      );
      expect(updated.id).toBe("martin");

      const rolledBack = await api.rollbackEngine("martin", "tok-1");
      expect(rolledBack.mode).toBe("disabled");

      await expect(api.updateEngine("valhalla", { mode: "external", url: "http://bad" }, "tok-1")).rejects.toBeInstanceOf(
        APIError,
      );

      expect(calls[0]).toEqual({ url: "/api/engines", method: "GET", auth: null, body: null });
      expect(calls[1]).toEqual({
        url: "/api/operator/engines/martin/verify",
        method: "POST",
        auth: "Bearer tok-1",
        body: JSON.stringify({ mode: "external", url: "http://127.0.0.1:3000" }),
      });
      expect(calls[2]).toEqual({
        url: "/api/operator/engines/martin",
        method: "PUT",
        auth: "Bearer tok-1",
        body: JSON.stringify({ mode: "external", url: "http://127.0.0.1:8092/catalog", verifyFirst: true }),
      });
      expect(calls[3]).toEqual({
        url: "/api/operator/engines/martin/rollback",
        method: "POST",
        auth: "Bearer tok-1",
        body: null,
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("invalidates engines query key alongside appliance queries", async () => {
    const client = createTalusQueryClient();
    client.setQueryData(queryKeys.engines, SAMPLE_ENGINES);
    await invalidateApplianceQueries(client);
    expect(client.getQueryState(queryKeys.engines)?.isInvalidated).toBe(true);
  });
});
