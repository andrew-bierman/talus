import assert from "node:assert/strict";
import { afterAll, beforeAll, describe, test } from "bun:test";
import { cleanupHarness, ensureTalusBinary, startTalusServer } from "./harness";

interface AssistantCapability {
  state: string;
  configured: boolean;
  available: boolean;
  url?: string;
  profiles?: string[];
}

interface AssistantAnswer {
  answer: string;
  model: string;
  grounded: boolean;
  sources: Array<{ kind: string; id?: string; title: string }>;
}

beforeAll(() => {
  ensureTalusBinary();
}, 60000);

afterAll(async () => {
  await cleanupHarness();
}, 30000);

async function assistantCapability(origin: string): Promise<AssistantCapability> {
  const caps = (await (await fetch(`${origin}/api/capabilities`)).json()) as { assistant: AssistantCapability };
  return caps.assistant;
}

function askNotes(origin: string): Promise<Response> {
  return fetch(`${origin}/api/assistant/ask`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ topic: "notes", question: "Where can I get water?" }),
  });
}

describe("Local assistant E2E", () => {
  test(
    "answers from saved notes through loopback Ollama and leaves the rest of the rig up when Ollama stops",
    async () => {
      const prompts: string[] = [];
      const ollama = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(req) {
          const { pathname } = new URL(req.url);
          if (req.method === "GET" && pathname === "/api/tags") {
            return Response.json({ models: [{ name: "gemma4:e2b", model: "gemma4:e2b", size: 7_200_000_000 }] });
          }
          if (req.method === "POST" && pathname === "/api/chat") {
            const body = (await req.json()) as { messages: Array<{ role: string; content: string }> };
            prompts.push(body.messages.at(-1)?.content ?? "");
            return Response.json({
              model: "gemma4:e2b",
              message: { role: "assistant", content: "Use Halfmoon spring." },
              done: true,
              done_reason: "stop",
            });
          }
          return new Response("Not Found", { status: 404 });
        },
      });
      const server = await startTalusServer({ ollamaURL: `http://127.0.0.1:${ollama.port}` });
      try {
        const ready = await assistantCapability(server.origin);
        assert.equal(ready.state, "ready");
        assert.equal(ready.available, true);
        assert.equal(ready.url, "/api/assistant/ask");
        assert.deepEqual(ready.profiles, ["gemma4:e2b"]);

        const created = await fetch(`${server.origin}/api/user/waypoints`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Halfmoon spring", lat: 39.16, lon: -106.42, category: "water", notes: "Flows all year" }),
        });
        assert.equal(created.ok, true);

        const res = await askNotes(server.origin);
        assert.equal(res.status, 200);
        assert.equal(res.headers.get("cache-control"), "no-store");
        const answer = (await res.json()) as AssistantAnswer;
        assert.equal(answer.answer, "Use Halfmoon spring.");
        assert.equal(answer.model, "gemma4:e2b");
        assert.equal(answer.grounded, true);
        assert.deepEqual(answer.sources.map(source => source.title), ["Halfmoon spring"]);
        assert.equal(prompts.length, 1);
        assert.match(prompts[0] ?? "", /Flows all year/);

        await ollama.stop(true);
        assert.equal((await askNotes(server.origin)).status, 503);
        const stopped = await assistantCapability(server.origin);
        assert.equal(stopped.state, "unavailable");
        assert.equal(stopped.configured, true);
        assert.equal((await fetch(`${server.origin}/health`)).status, 200);
        const library = await fetch(`${server.origin}/api/library`);
        assert.equal(library.status, 200);
        assert.equal((await library.text()).includes(`:${ollama.port}`), false, "The library must not expose the Ollama URL");
      } finally {
        await server.stop();
        await ollama.stop(true);
      }
    },
    60000,
  );
});
