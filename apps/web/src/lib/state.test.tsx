import { QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, test } from "bun:test";
import { createStore, Provider as JotaiProvider, useAtomValue } from "jotai";
import { renderToStaticMarkup } from "react-dom/server";
import { readOperatorToken, writeOperatorToken, type OperatorJob } from "./api";
import {
  activeViewAtom,
  layersOpenAtom,
  legendOpenAtom,
  operatorTokenAtom,
  qrTargetAtom,
  searchPackIdAtom,
  terrain3dAtom,
  themeAtom,
  unitsAtom,
} from "./atoms";
import {
  createTalusQueryClient,
  DEFAULT_JOB_POLL_MS,
  hasActiveOperatorJobs,
  invalidateApplianceQueries,
  operatorJobsPollInterval,
  queryKeys,
} from "./queries";

class MemoryStorage implements Storage {
  private readonly map = new Map<string, string>();

  get length(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }

  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
}

function makeJob(overrides: Partial<OperatorJob> = {}): OperatorJob {
  return {
    id: "job-1",
    kind: "acquire",
    regionId: "queenstown-southern-alps-nz",
    status: "queued",
    stage: "Queued",
    progress: 0,
    cancelable: true,
    startedAt: "2026-12-12T00:00:00Z",
    ...overrides,
  };
}

describe("TanStack Query client, typed queryKeys, and smart operator job polling", () => {
  test("configures offline-friendly QueryClient defaults and deterministic queryKeys", () => {
    const client = createTalusQueryClient();
    const defaults = client.getDefaultOptions();
    expect(defaults.queries?.retry).toBe(false);
    expect(defaults.queries?.refetchOnWindowFocus).toBe(false);
    expect(defaults.queries?.staleTime).toBe(15_000);
    expect(defaults.mutations?.retry).toBe(false);

    expect(queryKeys.capabilities).toEqual(["capabilities"]);
    expect(queryKeys.library).toEqual(["library"]);
    expect(queryKeys.packs).toEqual(["packs"]);
    expect(queryKeys.catalog).toEqual(["catalog"]);
    expect(queryKeys.collections).toEqual(["collections"]);
    expect(queryKeys.discovery).toEqual(["discovery"]);
    expect(queryKeys.waypoints).toEqual(["waypoints"]);
    expect(queryKeys.tracks).toEqual(["tracks"]);
    expect(queryKeys.documents).toEqual(["documents"]);
    expect(queryKeys.advisories).toEqual(["advisories"]);
    expect(queryKeys.operatorJobs(" secret ")).toEqual(["operatorJobs", "secret"]);
    expect(queryKeys.jobLogs("acq-1", " secret ")).toEqual(["jobLogs", "acq-1", "secret"]);
  });

  test("polls operatorJobs only while at least one job is active and invalidates appliance queries cleanly", async () => {
    expect(hasActiveOperatorJobs(undefined)).toBe(false);
    expect(hasActiveOperatorJobs([])).toBe(false);
    expect(hasActiveOperatorJobs([makeJob({ status: "completed" }), makeJob({ id: "job-2", status: "canceled" })])).toBe(false);
    expect(hasActiveOperatorJobs([makeJob({ status: "running" })])).toBe(true);
    expect(hasActiveOperatorJobs([makeJob({ status: "queued" })])).toBe(true);

    expect(operatorJobsPollInterval([makeJob({ status: "completed" })])).toBe(false);
    expect(operatorJobsPollInterval([makeJob({ status: "running" })])).toBe(DEFAULT_JOB_POLL_MS);
    expect(operatorJobsPollInterval([makeJob({ status: "completed" })], 1200, true)).toBe(1200);

    const client = createTalusQueryClient();
    client.setQueryData(queryKeys.library, { entries: [], unavailable: [], services: {} });
    client.setQueryData(queryKeys.packs, []);
    client.setQueryData(queryKeys.catalog, []);
    await invalidateApplianceQueries(client);

    expect(client.getQueryState(queryKeys.library)?.isInvalidated).toBe(true);
    expect(client.getQueryState(queryKeys.packs)?.isInvalidated).toBe(true);
    expect(client.getQueryState(queryKeys.catalog)?.isInvalidated).toBe(true);
  });
});

describe("Jotai UI state atoms and backward-compatible raw storage persistence", () => {
  test("persists raw unquoted theme & units to localStorage while keeping operator token strictly in memory", () => {
    const prevLocal = globalThis.localStorage;
    const prevSession = globalThis.sessionStorage;
    const local = new MemoryStorage();
    const session = new MemoryStorage();
    Object.defineProperty(globalThis, "localStorage", { value: local, configurable: true, writable: true });
    Object.defineProperty(globalThis, "sessionStorage", { value: session, configurable: true, writable: true });
    writeOperatorToken("");

    try {
      const store = createStore();
      expect(store.get(themeAtom)).toBe("day");
      expect(store.get(unitsAtom)).toBe("imperial");
      expect(store.get(activeViewAtom)).toBe("map");
      expect(store.get(searchPackIdAtom)).toBe("");
      expect(store.get(layersOpenAtom)).toBe(false);
      expect(store.get(legendOpenAtom)).toBe(false);
      expect(store.get(qrTargetAtom)).toBeNull();
      expect(store.get(operatorTokenAtom)).toBe("");

      store.set(themeAtom, "night");
      expect(store.get(themeAtom)).toBe("night");
      expect(local.getItem("talus-theme")).toBe("night");
      expect(local.getItem("talus.theme")).toBe("night");

      store.set(themeAtom, current => (current === "day" ? "night" : "day"));
      expect(store.get(themeAtom)).toBe("day");
      expect(local.getItem("talus-theme")).toBe("day");

      store.set(unitsAtom, "metric");
      expect(store.get(unitsAtom)).toBe("metric");
      expect(local.getItem("talus-units")).toBe("metric");
      expect(local.getItem("talus.units")).toBe("metric");

      expect(store.get(terrain3dAtom)).toBe(false);
      store.set(terrain3dAtom, true);
      expect(store.get(terrain3dAtom)).toBe(true);
      expect(local.getItem("talus-terrain-3d")).toBe("true");
      expect(local.getItem("talus.terrain3d")).toBe("true");
      store.set(terrain3dAtom, prev => !prev);
      expect(store.get(terrain3dAtom)).toBe(false);
      expect(local.getItem("talus-terrain-3d")).toBe("false");

      store.set(operatorTokenAtom, "  rig-secret-token  ");
      expect(store.get(operatorTokenAtom)).toBe("rig-secret-token");
      expect(readOperatorToken()).toBe("rig-secret-token");
      expect(session.getItem("talus-operator-token")).toBeNull();
      expect(local.getItem("talus-operator-token")).toBeNull();

      store.set(activeViewAtom, "library");
      store.set(searchPackIdAtom, "queenstown-nz");
      store.set(layersOpenAtom, true);
      store.set(legendOpenAtom, true);
      store.set(qrTargetAtom, {
        title: "Queenstown Pack",
        subtitle: "Offline manifest",
        urls: [{ label: "Manifest", url: "http://talus.local:8090/trip-pack/manifest.json" }],
      });

      function Probe() {
        const view = useAtomValue(activeViewAtom);
        const theme = useAtomValue(themeAtom);
        const units = useAtomValue(unitsAtom);
        const pack = useAtomValue(searchPackIdAtom);
        return <div data-probe={`${view}:${theme}:${units}:${pack}`} />;
      }

      const client = createTalusQueryClient();
      const markup = renderToStaticMarkup(
        <QueryClientProvider client={client}>
          <JotaiProvider store={store}>
            <Probe />
          </JotaiProvider>
        </QueryClientProvider>,
      );
      expect(markup).toContain('data-probe="library:day:metric:queenstown-nz"');
    } finally {
      writeOperatorToken("");
      Object.defineProperty(globalThis, "localStorage", { value: prevLocal, configurable: true, writable: true });
      Object.defineProperty(globalThis, "sessionStorage", { value: prevSession, configurable: true, writable: true });
    }
  });

  test("honors prefers-color-scheme: dark when no theme is saved in localStorage and lets explicit user choice override it", () => {
    const prevLocal = globalThis.localStorage;
    const prevWindow = (globalThis as { window?: unknown }).window;
    const local = new MemoryStorage();
    let prefersDark = true;
    const mockWindow = {
      matchMedia: (query: string) => ({
        matches: query === "(prefers-color-scheme: dark)" ? prefersDark : false,
        media: query,
        addEventListener() {},
        removeEventListener() {},
      }),
    };
    Object.defineProperty(globalThis, "localStorage", { value: local, configurable: true, writable: true });
    Object.defineProperty(globalThis, "window", { value: mockWindow, configurable: true, writable: true });

    try {
      const darkStore = createStore();
      expect(darkStore.get(themeAtom)).toBe("night");
      expect(local.getItem("talus-theme")).toBeNull();

      local.setItem("talus-theme", "day");
      const explicitDayStore = createStore();
      expect(explicitDayStore.get(themeAtom)).toBe("day");

      local.clear();
      prefersDark = false;
      const lightStore = createStore();
      expect(lightStore.get(themeAtom)).toBe("day");
    } finally {
      Object.defineProperty(globalThis, "localStorage", { value: prevLocal, configurable: true, writable: true });
      if (prevWindow === undefined) {
        Reflect.deleteProperty(globalThis, "window");
      } else {
        Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true, writable: true });
      }
    }
  });
});
