import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { describe, expect, test } from "bun:test";
import { createStore, Provider as JotaiProvider } from "jotai";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { api, APIError, type AssistantAnswer, type Capabilities, type Capability } from "@/lib/api";
import { createTalusQueryClient, queryKeys, useAskAssistantMutation } from "@/lib/queries";
import { AssistantAnswerCard, AssistantSection, availableAssistant, buildAssistantAsk } from "./AssistantSection";
import { ReferenceView } from "./ReferenceView";

const ENGINE: Capability = { state: "ready", configured: true, available: true };
const OLDER_RIG: Capabilities = {
  basemap: ENGINE,
  terrain: ENGINE,
  imagery: ENGINE,
  overlays: ENGINE,
  search: ENGINE,
  routing: ENGINE,
  martin: ENGINE,
  kiwix: ENGINE,
  tripPack: ENGINE,
};
const READY: Capability = {
  state: "ready",
  configured: true,
  available: true,
  profiles: ["gemma4:e2b"],
  disclaimer: "Check answers against the map.",
};
const withAssistant = (assistant: Capability): Capabilities => ({ ...OLDER_RIG, assistant });

const HIDDEN_CASES: [string, Capabilities | null | undefined][] = [
  ["undefined capabilities", undefined],
  ["null capabilities", null],
  ["missing key from an older rig", OLDER_RIG],
  ["unconfigured", withAssistant({ state: "unconfigured", configured: false, available: false })],
  ["unavailable", withAssistant({ state: "unavailable", configured: true, available: false })],
  ["degraded", withAssistant({ state: "degraded", configured: true, available: false, detail: "Run ollama pull gemma4:e2b" })],
];

const ANSWER: AssistantAnswer = {
  answer: "Elbert Creek.\nTurquoise Lake.",
  topic: "places",
  model: "gemma4:e2b",
  grounded: true,
  sources: [{ kind: "place", id: "p1", title: "Elbert Creek Campground", latitude: 39.1512, longitude: -106.4128 }],
  truncated: false,
  disclaimer: "Answers can be wrong.",
};

function render(node: ReactNode, queryClient: QueryClient = createTalusQueryClient()): string {
  return renderToStaticMarkup(
    <JotaiProvider store={createStore()}>
      <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>
    </JotaiProvider>,
  );
}

function renderReference(capabilities: Capabilities | null): string {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "location");
  Object.defineProperty(globalThis, "location", { value: { origin: "http://talus.local" }, configurable: true });
  try {
    return render(
      <ReferenceView
        advisories={[]}
        documents={[]}
        discovery={null}
        capabilities={capabilities}
        onShowQR={() => {}}
        onClose={() => {}}
      />,
    );
  } finally {
    if (previous) Object.defineProperty(globalThis, "location", previous);
    else Reflect.deleteProperty(globalThis, "location");
  }
}

async function withFetch(handler: (url: string, init?: RequestInit) => Response, run: () => Promise<void>): Promise<void> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => handler(String(input), init)) as typeof fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

const busyProblem = () =>
  Response.json(
    { title: "Service Unavailable", status: 503, detail: "The assistant is answering another question." },
    { status: 503, headers: { "Content-Type": "application/problem+json" } },
  );

describe("assistant availability gate", () => {
  test.each(HIDDEN_CASES)("stays hidden for %s", (_name, capabilities) => {
    expect(availableAssistant(capabilities)).toBeNull();
    const html = renderReference(capabilities ?? null);
    expect(html).toContain("Field Advisories");
    expect(html).not.toContain("assistant-section");
    expect(html).not.toContain("Local Assistant");
  });

  test("shows the section first in the left column when ready", () => {
    expect(availableAssistant(withAssistant(READY))).toBe(READY);
    const html = renderReference(withAssistant(READY));
    expect(html).toContain('id="assistant-section"');
    expect(html.indexOf("assistant-section")).toBeLessThan(html.indexOf("Field Advisories"));
  });
});

describe("assistant diagnostics row", () => {
  test("lists the assistant with its state, and omits the row on an older rig", () => {
    const degraded = renderReference(withAssistant({ state: "degraded", configured: true, available: false, detail: "Run ollama pull" }));
    expect(degraded).toContain('data-capability-cell="assistant" data-state="degraded"');
    expect(degraded).toContain("Run ollama pull");

    const older = renderReference(OLDER_RIG);
    expect(older).toContain('data-capability-cell="tripPack"');
    expect(older).not.toContain('data-capability-cell="assistant"');
  });
});

describe("assistant form", () => {
  test("labels the question, limits its length, and offers installed packs for places", () => {
    const queryClient = createTalusQueryClient();
    const pack = { bounds: [0, 0, 1, 1] as [number, number, number, number], bytes: 1, placeCount: 1, manifestUrl: "", createdAt: "", signed: false };
    queryClient.setQueryData(queryKeys.packs, [{ ...pack, id: "default", name: "Default" }, { ...pack, id: "sawatch", name: "Sawatch" }]);
    const html = render(<AssistantSection capability={READY} />, queryClient);
    expect(html).toContain('<label for="assistant-question"');
    expect(html).toMatch(/<textarea[^>]*id="assistant-question"[^>]*maxLength="1000"/i);
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('<option value="sawatch">Sawatch</option>');
    expect(html).not.toContain('<option value="default">');
    expect(html).not.toContain("assistant-answer");
  });

  test("sends only the scope that belongs to the topic", () => {
    expect(buildAssistantAsk("places", "  Water? ", "sawatch", "t1")).toEqual({ question: "Water?", topic: "places", packId: "sawatch" });
    expect(buildAssistantAsk("gpx", "Climb?", "sawatch", "t1")).toEqual({ question: "Climb?", topic: "gpx", trackId: "t1" });
    expect(buildAssistantAsk("gpx", "Climb?", "", "")).toEqual({ question: "Climb?", topic: "gpx" });
    expect(buildAssistantAsk("notes", "Hazards?", "sawatch", "t1")).toEqual({ question: "Hazards?", topic: "notes" });
  });
});

describe("assistant answer", () => {
  test("escapes HTML and leaves Markdown as typed", () => {
    const html = render(
      <AssistantAnswerCard
        question="<b>q</b>"
        result={{
          ...ANSWER,
          answer: '<img src=x onerror="alert(1)">\n**bold** [link](javascript:alert(1))',
          sources: [{ kind: "waypoint", title: "<script>alert(2)</script>" }],
        }}
      />,
    );
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<b>");
    expect(html).not.toContain("<a ");
    expect(html).toContain("&lt;img src=x");
    expect(html).toContain("\n**bold** [link](javascript:alert(1))");
    expect(html).toContain("whitespace-pre-wrap");
  });

  test("shows sources, model, and disclaimer without notes for a grounded answer", () => {
    const html = render(<AssistantAnswerCard question="Where?" result={ANSWER} />);
    expect(html).toContain("Elbert Creek Campground");
    expect(html).toContain("39.1512° N");
    expect(html).toContain("gemma4:e2b");
    expect(html).toContain("Answers can be wrong.");
    expect(html).not.toContain("data-note");
  });

  test("notes truncated and ungrounded answers and keeps the disclaimer", () => {
    const truncated = render(<AssistantAnswerCard question="Where?" result={{ ...ANSWER, truncated: true }} />);
    expect(truncated).toContain('data-note="truncated"');
    expect(truncated).not.toContain('data-note="ungrounded"');
    expect(truncated).toContain("Answers can be wrong.");

    const ungrounded = render(
      <AssistantAnswerCard
        question="Where?"
        result={{ ...ANSWER, grounded: false, sources: null, disclaimer: "" }}
        fallbackDisclaimer={READY.disclaimer}
      />,
    );
    expect(ungrounded).toContain('data-note="ungrounded"');
    expect(ungrounded).not.toContain("Answered by");
    expect(ungrounded).toContain("Check answers against the map.");
  });
});

describe("api.askAssistant", () => {
  test("posts the question as JSON and returns the answer", async () => {
    const calls: { url: string; method?: string; type: string | null; body: unknown }[] = [];
    await withFetch((url, init) => {
      calls.push({
        url,
        method: init?.method,
        type: new Headers(init?.headers).get("Content-Type"),
        body: JSON.parse(String(init?.body)),
      });
      return Response.json(ANSWER);
    }, async () => {
      expect(await api.askAssistant({ question: "Climb?", topic: "gpx", trackId: "t1" })).toEqual(ANSWER);
    });
    expect(calls).toEqual([{
      url: "/api/assistant/ask",
      method: "POST",
      type: "application/json",
      body: { question: "Climb?", topic: "gpx", trackId: "t1" },
    }]);
  });

  test("reports the problem detail from a 503", async () => {
    await withFetch(busyProblem, async () => {
      const error = await api.askAssistant({ question: "Water?", topic: "places" }).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(APIError);
      expect(error).toMatchObject({ status: 503, message: "The assistant is answering another question." });
    });
  });

  test("rechecks capabilities after a 503 but not after other errors", async () => {
    const invalidatedAfter = async (status: number): Promise<boolean | undefined> => {
      const queryClient = createTalusQueryClient();
      queryClient.setQueryData(queryKeys.capabilities, withAssistant(READY));
      let ask: ReturnType<typeof useAskAssistantMutation> | undefined;
      function Probe() {
        ask = useAskAssistantMutation();
        return null;
      }
      render(<Probe />, queryClient);
      await withFetch(() => Response.json({ detail: "no" }, { status }), async () => {
        await expect(ask!.mutateAsync({ question: "Water?", topic: "places" })).rejects.toBeInstanceOf(APIError);
      });
      return queryClient.getQueryState(queryKeys.capabilities)?.isInvalidated;
    };
    expect(await invalidatedAfter(503)).toBe(true);
    expect(await invalidatedAfter(422)).toBe(false);
  });
});
