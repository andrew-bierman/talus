import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from "bun:test";
import { shellBuild } from "../shell";

const ORIGIN = "http://rig.local";
type Handler = (event: unknown) => void;
type Network = (request: Request) => Promise<Response>;

class FakeCache {
  readonly entries = new Map<string, Response>();
  full = false;

  async match(key: Request | string): Promise<Response | undefined> {
    return this.entries.get(new URL(typeof key === "string" ? key : key.url, ORIGIN).pathname)?.clone();
  }

  async put(key: Request | string, response: Response): Promise<void> {
    if (this.full) throw new DOMException("disk full", "QuotaExceededError");
    this.entries.set(new URL(typeof key === "string" ? key : key.url, ORIGIN).pathname, response);
  }
}

const handlers = new Map<string, Handler>();
const stores = new Map<string, FakeCache>();
let network: Network = async () => new Response("ok");
let skippedWaiting = 0;

const caches = {
  open: async (name: string) => {
    const store = stores.get(name) ?? new FakeCache();
    stores.set(name, store);
    return store;
  },
  keys: async () => [...stores.keys()],
  delete: async (name: string) => stores.delete(name),
};

const scope = globalThis as unknown as Record<string, unknown>;
const saved = { self: scope.self, fetch: scope.fetch };

beforeAll(async () => {
  scope.TALUS_SHELL_BUILD = { version: "v2", assets: "a1", chunks: ["/chunks/LibraryView-abc.js"] };
  scope.self = {
    location: new URL(ORIGIN),
    caches,
    clients: { claim: async () => {} },
    skipWaiting: async () => {
      skippedWaiting++;
    },
    addEventListener: (type: string, handler: Handler) => handlers.set(type, handler),
  };
  scope.fetch = (request: Request) => network(request);
  await import("./sw");
});

afterAll(() => {
  jest.useRealTimers();
  Object.assign(scope, saved);
  delete scope.TALUS_SHELL_BUILD;
});

beforeEach(() => {
  stores.clear();
  skippedWaiting = 0;
});

async function lifecycle(type: "install" | "activate"): Promise<void> {
  const work: Promise<unknown>[] = [];
  handlers.get(type)!({ waitUntil: (promise: Promise<unknown>) => work.push(promise) });
  await Promise.all(work);
}

function request(path: string, navigate = false): { response: Promise<Response> | null; background: Promise<unknown> } {
  let response: Promise<Response> | null = null;
  const work: Promise<unknown>[] = [];
  const target = new Request(`${ORIGIN}${path}`);
  if (navigate) Object.defineProperty(target, "mode", { value: "navigate" });
  handlers.get("fetch")!({
    request: target,
    respondWith: (promise: Promise<Response>) => {
      response = Promise.resolve(promise);
    },
    waitUntil: (promise: Promise<unknown>) => work.push(promise),
  });
  return { response, background: Promise.all(work) };
}

const shellCache = () => caches.open("talus-shell-v2");
const offline: Network = async () => {
  throw new TypeError("Failed to fetch");
};

describe("offline service worker", () => {
  test("precaches the lazy chunks and replaces older shells, keeping glyphs", async () => {
    network = async () => new Response("asset");
    await caches.open("talus-shell-v0.1.0");
    await caches.open("talus-glyphs-a1");
    await lifecycle("install");
    await lifecycle("activate");
    expect((await shellCache()).entries.has("/chunks/LibraryView-abc.js")).toBe(true);
    expect([...stores.keys()].sort()).toEqual(["talus-glyphs-a1", "talus-shell-v2"]);
  });

  test("an install that loses the rig halfway does not take over", async () => {
    network = async req => (req.url.endsWith("/style.css") ? offline(req) : new Response("asset"));
    await expect(lifecycle("install")).rejects.toThrow();
    await Bun.sleep(1);
    expect(skippedWaiting).toBe(0);
  });

  test("a full disk does not fail a response the network delivered", async () => {
    (await shellCache()).full = true;
    network = async () => new Response("fresh");
    for (const path of ["/app.js", "/chunks/Other-def.js"]) {
      const { response, background } = request(path);
      expect(await (await response)!.text()).toBe("fresh");
      await background;
    }
  });

  test("an upgraded vendor file reaches clients that cached the old one", async () => {
    await (await shellCache()).put("/vendor/pmtiles.js", new Response("old"));
    network = async () => new Response("new");
    expect(await (await request("/vendor/pmtiles.js").response)!.text()).toBe("new");
  });

  test("an upgrade cut short leaves the older shell able to start offline", async () => {
    const shell = await shellCache();
    await shell.put("/", new Response("page v2"));
    await shell.put("/app.js", new Response("app v2"));
    // The rig was upgraded, but went away before this worker's successor installed.
    network = async () => new Response("v3");
    for (const [path, navigate] of [["/", true], ["/?view=trips", true], ["/app.js", false]] as const) {
      const { response, background } = request(path, navigate);
      expect(await (await response)!.text()).toBe("v3");
      await background;
    }
    network = offline;
    expect(await (await request("/", true).response)!.text()).toBe("page v2");
    expect(await (await request("/app.js").response)!.text()).toBe("app v2");
  });

  test("serves the cached shell when a proxy answers for a sleeping rig", async () => {
    await (await shellCache()).put("/", new Response("shell"));
    network = async () => new Response("bad gateway", { status: 502 });
    expect(await (await request("/", true).response)!.text()).toBe("shell");
  });

  test("leaves live data and byte ranges to the network", () => {
    expect(request("/api/library").response).toBeNull();
    expect(request("/archives/abc").response).toBeNull();
  });

  test("stops waiting for a rig that never answers", async () => {
    await (await shellCache()).put("/", new Response("shell"));
    await (await shellCache()).put("/app.js", new Response("app"));
    network = () => new Promise(() => {});
    jest.useFakeTimers();
    try {
      const { response } = request("/", true);
      for (let i = 0; i < 20; i++) await Promise.resolve();
      jest.advanceTimersByTime(4_000);
      expect(await (await response)!.text()).toBe("shell");
      // The next asset does not wait again.
      expect(await (await request("/app.js").response)!.text()).toBe("app");
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("shell build identity", () => {
  const files = [{ path: "/app.js", data: "a" }, { path: "/chunks/x-1.js", data: "b" }];

  test("is stable for equal input and changes with any file or vendored package", () => {
    const base = shellBuild(files, "maplibre 6.20.0");
    expect(shellBuild([...files].reverse(), "maplibre 6.20.0")).toEqual(base);
    expect(base.chunks).toEqual(["/chunks/x-1.js"]);
    expect(shellBuild([files[0]!, { path: "/chunks/x-1.js", data: "c" }], "maplibre 6.20.0").version).not.toBe(base.version);
    const upgraded = shellBuild(files, "maplibre 6.21.0");
    expect(upgraded.version).not.toBe(base.version);
    expect(upgraded.assets).not.toBe(base.assets);
  });

  test("is compiled into the worker", async () => {
    const shell = shellBuild(files, "maplibre 6.20.0");
    const output = await Bun.build({
      entrypoints: [`${import.meta.dir}/sw.ts`],
      format: "iife",
      minify: true,
      define: { TALUS_SHELL_BUILD: JSON.stringify(shell) },
    });
    const source = await output.outputs[0]!.text();
    expect(source).toContain(shell.version);
    expect(source).toContain("/chunks/x-1.js");
    expect(source).not.toContain("TALUS_SHELL_BUILD");
    // Prefixes other checks look for in the generated file.
    for (const literal of ["/chunks/", "/api/", "/archives/", "/packs/", "/trip-pack/", "/manifest.webmanifest"]) {
      expect(source).toContain(`"${literal}"`);
    }
  });
});
