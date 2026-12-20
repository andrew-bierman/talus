import { QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, test } from "bun:test";
import { createStore, Provider as JotaiProvider } from "jotai";
import { renderToStaticMarkup } from "react-dom/server";
import type { EnginesResponse } from "@/lib/api";
import { createTalusQueryClient, invalidateApplianceQueries, queryKeys } from "@/lib/queries";
import {
  describeRollbackTarget,
  engineDotState,
  engineModeBadgeTone,
  EnginesSection,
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
      managedDefaultUrl: "http://martin:3000",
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
      url: "http://kiwix:8080",
      managedDefaultUrl: "http://kiwix:8080",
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
      managedDefaultUrl: "http://valhalla:8002",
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

describe("EnginesSection helpers and rendering", () => {
  test("maps engine health, mode badge tones, and rollback descriptions accurately", () => {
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
    expect(describeRollbackTarget({ previousMode: "managed", previousUrl: "http://martin:3000" })).toBe(
      "Managed (http://martin:3000)",
    );
  });

  test("renders Martin, Kiwix, and Valhalla cards with storage impact, rollback control, and boundary note", () => {
    const queryClient = createTalusQueryClient();
    queryClient.setQueryData(queryKeys.engines, SAMPLE_ENGINES);
    const store = createStore();

    const html = renderToStaticMarkup(
      <JotaiProvider store={store}>
        <QueryClientProvider client={queryClient}>
          <EnginesSection />
        </QueryClientProvider>
      </JotaiProvider>,
    );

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
  });

  test("invalidates engines query key alongside appliance queries", async () => {
    const client = createTalusQueryClient();
    client.setQueryData(queryKeys.engines, SAMPLE_ENGINES);
    await invalidateApplianceQueries(client);
    expect(client.getQueryState(queryKeys.engines)?.isInvalidated).toBe(true);
  });
});
