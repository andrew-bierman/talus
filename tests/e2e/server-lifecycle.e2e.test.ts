import assert from "node:assert/strict";
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, test } from "bun:test";
import {
  cleanupHarness,
  ensureTalusBinary,
  makeWorkDir,
  prepareIsolatedLeadvilleFixtures,
  REPO_ROOT,
  rmWorkDir,
  spawnTalusServe,
  type TalusProcess,
} from "./harness";

let talusBin: string;

beforeAll(() => {
  talusBin = ensureTalusBinary();
}, 120000);

afterAll(async () => {
  await cleanupHarness();
}, 30000);

async function send(url: string, method: string, body?: unknown): Promise<Response> {
  return fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10000),
  });
}

async function listWaypoints(origin: string): Promise<Array<{ id: string; name: string; category?: string }>> {
  const res = await send(`${origin}/api/user/waypoints`, "GET");
  assert.equal(res.status, 200);
  return ((await res.json()) as { waypoints: Array<{ id: string; name: string; category?: string }> }).waypoints;
}

// No browser: these run anywhere the talus binary does.
describe("Talus server process E2E", () => {
  test(
    "the binary serves exactly the ui/ bundle in this checkout, including every code-split chunk",
    async () => {
      const workDir = makeWorkDir("ui-embed-");
      let server: TalusProcess | null = null;
      try {
        const libraryDir = join(workDir, "library");
        mkdirSync(libraryDir);
        server = await spawnTalusServe({
          talusBin,
          libraryDir,
          stateDir: join(workDir, "state"),
        });
        const chunks = readdirSync(join(REPO_ROOT, "ui/chunks")).filter(name => name.endsWith(".js"));
        assert.ok(chunks.length > 0, "ui/chunks must not be empty");
        const assets: Array<[string, string]> = [
          ["/", "index.html"],
          ["/app.js", "app.js"],
          ["/style.css", "style.css"],
          ["/sw.js", "sw.js"],
          ["/manifest.webmanifest", "manifest.webmanifest"],
          ...chunks.map((name): [string, string] => [`/chunks/${name}`, `chunks/${name}`]),
        ];
        for (const [path, file] of assets) {
          const res = await send(`${server.origin}${path}`, "GET");
          assert.equal(res.status, 200, `GET ${path}`);
          assert.match(res.headers.get("content-security-policy") ?? "", /default-src 'self'/, `CSP on ${path}`);
          const served = Buffer.from(await res.arrayBuffer());
          assert.ok(
            served.equals(readFileSync(join(REPO_ROOT, "ui", file))),
            `GET ${path} differs from ui/${file}: the binary was built from another bundle`,
          );
        }
        const missing = await send(`${server.origin}/chunks/main-00000000.js`, "GET");
        assert.equal(missing.status, 404, "An unknown chunk must be a 404, not the HTML shell");
      } finally {
        await server?.stop();
        rmWorkDir(workDir);
      }
    },
    60000,
  );

  test(
    "acknowledged field data survives SIGKILL and a restart on the same state directory",
    async () => {
      const workDir = makeWorkDir("crash-");
      let server: TalusProcess | null = null;
      try {
        const { libraryDir, packDir } = prepareIsolatedLeadvilleFixtures(workDir, talusBin);
        const run = { talusBin, libraryDir, packDir, stateDir: join(workDir, "state") };
        server = await spawnTalusServe(run);

        const created: string[] = [];
        for (const name of ["Halfmoon Camp", "Wrong Turn"]) {
          const res = await send(`${server.origin}/api/user/waypoints`, "POST", {
            name,
            lat: 39.1605,
            lon: -106.425,
            notes: "",
          });
          assert.equal(res.status, 201);
          created.push(((await res.json()) as { id: string }).id);
        }
        const [kept, removed] = created;
        const patched = await send(`${server.origin}/api/user/waypoints/${kept}`, "PATCH", { category: "camp" });
        assert.equal(patched.status, 200, await patched.clone().text());
        const deleted = await send(`${server.origin}/api/user/waypoints/${removed}`, "DELETE");
        assert.equal(deleted.status, 204);

        // No graceful shutdown: this is the power cut.
        await server.crash();
        await assert.rejects(send(`${server.origin}/health`, "GET"), "The first process must be gone");
        server = await spawnTalusServe(run);

        const after = await listWaypoints(server.origin);
        assert.deepEqual(
          after.map(({ id, name, category }) => ({ id, name, category })),
          [{ id: kept, name: "Halfmoon Camp", category: "camp" }],
          "The patched waypoint must survive and the deleted one must stay deleted",
        );
        const search = await send(`${server.origin}/api/search?q=Leadville`, "GET");
        assert.equal(search.status, 200);
        const hits = ((await search.json()) as { results: Array<{ name: string }> }).results;
        assert.ok(hits.some(hit => hit.name === "Leadville"), `Offline search after restart returned ${JSON.stringify(hits)}`);
      } finally {
        await server?.stop();
        rmWorkDir(workDir);
      }
    },
    60000,
  );

  test(
    "a trip pack with one flipped byte stops startup instead of being served",
    async () => {
      const workDir = makeWorkDir("bad-pack-");
      try {
        const fixtures = prepareIsolatedLeadvilleFixtures(workDir, talusBin);
        // The fixture pack can be the developer's shared pilot data, so damage a copy.
        const packDir = join(workDir, "damaged-pack");
        cpSync(fixtures.packDir, packDir, { recursive: true });
        const mapPath = join(packDir, "map.pmtiles");
        const bytes = readFileSync(mapPath);
        bytes.writeUInt8(bytes.readUInt8(bytes.length - 1) ^ 0xff, bytes.length - 1);
        writeFileSync(mapPath, bytes);

        const started = Date.now();
        await assert.rejects(
          spawnTalusServe({ talusBin, libraryDir: fixtures.libraryDir, packDir, stateDir: join(workDir, "state") }),
          /exited early \(1\)[\s\S]*share trip pack/,
        );
        assert.ok(Date.now() - started < 10000, "A dead server must be reported at once, not after the readiness timeout");
      } finally {
        rmWorkDir(workDir);
      }
    },
    60000,
  );
});
