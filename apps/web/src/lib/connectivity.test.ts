import { onlineManager, QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, test } from "bun:test";
import { api, APIError, ApplianceUnreachableError, isApplianceUnreachable } from "./api";
import { createTalusQueryClient, queryKeys, UNREACHABLE_RETRY_MS } from "./queries";

const realFetch = globalThis.fetch;
const respondWith = (handler: (url: string, init?: RequestInit) => Response | Promise<Response>) => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => handler(String(input), init)) as typeof fetch;
};
const dropConnection = () => {
  throw new TypeError("Failed to fetch");
};

afterEach(() => {
  globalThis.fetch = realFetch;
  onlineManager.setOnline(true);
});

describe("appliance connectivity", () => {
  test("an endpoint the rig does not provide reads as absent, any other failure throws", async () => {
    for (const status of [404, 501]) {
      respondWith(() => new Response("{}", { status }));
      expect(await api.waypoints()).toBeNull();
    }
    for (const status of [500, 503]) {
      respondWith(() => new Response("{}", { status }));
      await expect(api.waypoints()).rejects.toBeInstanceOf(APIError);
    }
    respondWith(dropConnection);
    await expect(api.waypoints()).rejects.toBeInstanceOf(ApplianceUnreachableError);
  });

  test("a dropped connection is explained instead of leaking browser wording", async () => {
    respondWith(dropConnection);
    const error = await api.createWaypoint({ name: "Camp", lat: 1, lon: 2, notes: "" }).catch((e: unknown) => e);
    expect(isApplianceUnreachable(error)).toBe(true);
    expect((error as Error).message).toContain("Can’t reach the Talus appliance");
    expect(isApplianceUnreachable(new APIError("bad gateway", 502))).toBe(true);
    expect(isApplianceUnreachable(new APIError("bad token", 401))).toBe(false);
  });

  test("reads, routing and saves give up on a silent rig, long-running writes do not", async () => {
    const signals: Record<string, boolean> = {};
    respondWith((url, init) => {
      signals[url] = Boolean(init?.signal);
      return Response.json({});
    });
    await api.library();
    await api.route({ costing: "auto", waypoints: [] });
    await api.createWaypoint({ name: "Camp", lat: 1, lon: 2, notes: "" });
    await api.deleteTrack("t1");
    await api.slicePack({ name: "Big slice" });
    await api.uploadDocument(new FormData());
    expect(signals).toEqual({
      "/api/library": true, "/api/route": true, "/api/user/waypoints": true, "/api/user/tracks/t1": true,
      "/api/packs/slice": false, "/api/user/documents": false,
    });

    respondWith(() => {
      throw new DOMException("signal timed out", "TimeoutError");
    });
    await expect(api.library()).rejects.toBeInstanceOf(ApplianceUnreachableError);
  });

  test("queries and mutations run while the browser reports no internet", async () => {
    respondWith(() => Response.json({ entries: [], unavailable: [] }));
    const client = createTalusQueryClient();
    onlineManager.setOnline(false);

    const settled = <T,>(work: Promise<T>) => Promise.race([work.then(() => "done"), Bun.sleep(200).then(() => "paused")]);
    expect(await settled(client.fetchQuery({ queryKey: queryKeys.library, queryFn: () => api.library() }))).toBe("done");
    const mutation = client.getMutationCache().build(client, { mutationFn: () => api.deleteWaypoint("wp-1") });
    expect(await settled(mutation.execute(undefined))).toBe("done");
  });

  test("loaded waypoints survive a refetch out of range, and the query keeps retrying", async () => {
    const client = createTalusQueryClient();
    respondWith(() => Response.json({ waypoints: [{ id: "wp-1" }] }));
    const observer = new QueryObserver(client, { queryKey: queryKeys.waypoints, queryFn: () => api.waypoints() });
    const unsubscribe = observer.subscribe(() => {});
    try {
      await Bun.sleep(5);
      respondWith(dropConnection);
      const failed = await observer.refetch();
      expect(failed.isError).toBe(true);
      expect(failed.data?.waypoints).toHaveLength(1);

      const interval = observer.options.refetchInterval;
      if (typeof interval !== "function") throw new Error("expected a computed refetchInterval");
      expect(interval(observer.getCurrentQuery())).toBe(UNREACHABLE_RETRY_MS);

      respondWith(() => Response.json({ detail: "User data store unavailable" }, { status: 503 }));
      const busy = await observer.refetch();
      expect(busy.isError).toBe(true);
      expect(busy.data?.waypoints).toHaveLength(1);
      expect(interval(observer.getCurrentQuery())).toBe(UNREACHABLE_RETRY_MS);

      respondWith(() => Response.json({ waypoints: [] }));
      await observer.refetch();
      expect(interval(observer.getCurrentQuery())).toBe(false);
    } finally {
      unsubscribe();
      client.clear();
    }
  });
});
