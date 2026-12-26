import { QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { isApplianceUnreachable } from "./api";
import * as queries from "./queries";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const waypoint = { name: "Camp", lat: 1, lon: 2, notes: "" };
const advisory = { title: "Closed", source: "BLM", body: "Slide", expiresAt: "2027-01-01T00:00:00Z" };
const writes: [name: string, list: string, use: () => { mutateAsync(input: never): Promise<unknown> }, input: unknown][] = [
  ["create waypoint", "waypoints", queries.useCreateWaypointMutation, waypoint],
  ["update waypoint", "waypoints", queries.useUpdateWaypointMutation, { id: "w1", body: { notes: "x" } }],
  ["delete waypoint", "waypoints", queries.useDeleteWaypointMutation, "w1"],
  ["create track", "tracks", queries.useCreateTrackMutation, { name: "T", gpx: "<gpx/>" }],
  ["delete track", "tracks", queries.useDeleteTrackMutation, "t1"],
  ["create advisory", "advisories", queries.useCreateAdvisoryMutation, advisory],
  ["delete advisory", "advisories", queries.useDeleteAdvisoryMutation, "a1"],
  ["upload manual", "documents", queries.useUploadDocumentMutation, new FormData()],
  ["delete manual", "documents", queries.useDeleteDocumentMutation, "d1"],
];

describe("writes whose answer is lost", () => {
  test.each(writes)("%s reports the failure at once and refreshes the list", async (_name, list, use, input) => {
    let listReads = 0;
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method) throw new TypeError("Failed to fetch");
      listReads++;
      return new Promise<Response>(() => {}); // The refetch hangs on the same dead link.
    }) as typeof fetch;

    const client = queries.createTalusQueryClient();
    client.setQueryData([list], []);
    const unsubscribe = new QueryObserver(client, { queryKey: [list], queryFn: () => fetch("/list") }).subscribe(() => {});
    let mutation: ReturnType<typeof use> | undefined;
    function Capture() {
      mutation = use();
      return null;
    }
    renderToStaticMarkup(<QueryClientProvider client={client}><Capture /></QueryClientProvider>);
    try {
      const outcome = await Promise.race([
        mutation!.mutateAsync(input as never).catch((error: unknown) => error),
        Bun.sleep(1000).then(() => "still waiting"),
      ]);
      expect(isApplianceUnreachable(outcome)).toBe(true);
      expect(listReads).toBe(1);
    } finally {
      unsubscribe();
      client.clear();
    }
  });
});
