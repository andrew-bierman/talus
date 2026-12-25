import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, test } from "bun:test";
import {
  cleanupCachedBinary,
  ensureTalusBinary,
  getFreePort,
  makeWorkDir,
  REPO_ROOT,
  resolveSafeTmpBase,
  rmWorkDir,
  runCommandChecked,
  writeSyntheticPMTiles,
} from "./harness";

const FLORENCE_URL = "https://pmtiles.io/protomaps(vector)ODbL_firenze.pmtiles";
const FLORENCE_SHA256 = "7190f3d807a62f4f012b574007c96b809f6842f45a6b0c508639331fc68fd30a";
const FLORENCE_BYTES = 6601156;
const FLORENCE_VERIFIED_LINE = `Verified Florence, Italy (${FLORENCE_BYTES} bytes)`;

let talusBin: string;

beforeAll(() => {
  talusBin = ensureTalusBinary();
}, 60000);

afterAll(() => {
  cleanupCachedBinary();
}, 30000);

function encodeVarint(value: number): Uint8Array {
  const bytes: number[] = [];
  let v = value >>> 0;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return Uint8Array.from(bytes);
}

function encodeMvtLayer(name: string): Uint8Array {
  const nameBytes = new TextEncoder().encode(name);
  const lenVar = encodeVarint(nameBytes.length);
  const inner = new Uint8Array(3 + lenVar.length + nameBytes.length);
  inner.set([0x78, 0x02, 0x0a], 0);
  inner.set(lenVar, 3);
  inner.set(nameBytes, 3 + lenVar.length);

  const outerLen = encodeVarint(inner.length);
  const out = new Uint8Array(1 + outerLen.length + inner.length);
  out[0] = 0x1a;
  out.set(outerLen, 1);
  out.set(inner, 1 + outerLen.length);
  return out;
}

function runDemoScriptWithLocalArchive(
  localArchivePath: string,
  libraryDir: string,
  workDir: string,
): { stdout: string; stderr: string } {
  const demoScript = join(REPO_ROOT, "scripts/demo.sh");
  let runCwd = REPO_ROOT;
  if (!existsSync(join(REPO_ROOT, "talus"))) {
    const runnerDir = join(workDir, "demo-runner");
    mkdirSync(runnerDir, { recursive: true });
    cpSync(talusBin, join(runnerDir, "talus"));
    runCwd = runnerDir;
  }
  const resolvedArchivePath = resolve(localArchivePath);
  const resolvedLibraryDir = resolve(libraryDir);
  return runCommandChecked(["sh", demoScript, resolvedArchivePath], {
    cwd: runCwd,
    env: { TALUS_DATA: resolvedLibraryDir },
  });
}

function importSyntheticBasemap(libraryDir: string, scratchDir: string): { sha256: string; bytes: number; title: string } {
  const archivePath = join(scratchDir, "florence-synthetic.pmtiles");
  const title = "Florence Synthetic Basemap";
  writeSyntheticPMTiles(archivePath, {
    tileType: 1,
    tileBytes: encodeMvtLayer("earth"),
    bounds: [11.24, 43.76, 11.26, 43.78],
    metadata: { vector_layers: [{ id: "earth" }] },
  });
  const bytes = statSync(archivePath).size;
  const importRes = runCommandChecked([
    talusBin,
    "import",
    "-library",
    libraryDir,
    "-title",
    title,
    "-role",
    "basemap",
    "-source",
    FLORENCE_URL,
    "-attribution",
    "© OpenStreetMap contributors · Protomaps",
    "-license",
    "ODbL-1.0",
    archivePath,
  ]);
  const sha256 = importRes.stdout.trim().split(/\s+/)[0] ?? "";
  assert.match(sha256, /^[0-9a-f]{64}$/, `Expected 64-hex SHA-256 from talus import, got: ${importRes.stdout}`);
  return { sha256, bytes, title };
}

function findSingleArchiveSha(libraryDir: string): string {
  const dirs = readdirSync(libraryDir).filter(name => /^[0-9a-f]{64}$/.test(name));
  assert.equal(dirs.length, 1, `Expected exactly 1 archive in ${libraryDir}, found ${dirs.length}`);
  return dirs[0]!;
}

function prepareIsolatedSingleBasemapLibrary(workDir: string): { libraryDir: string; sha256: string } {
  const libraryDir = join(workDir, "library");
  const demoLibraryEnv = (process.env.TALUS_E2E_DEMO_LIBRARY ?? "").trim();
  const demoPmtilesEnv = (process.env.TALUS_E2E_DEMO_PMTILES ?? "").trim();

  if (demoLibraryEnv) {
    const resolvedDemoLibrary = resolve(demoLibraryEnv);
    assert.equal(existsSync(resolvedDemoLibrary), true, `TALUS_E2E_DEMO_LIBRARY does not exist: ${resolvedDemoLibrary}`);
    cpSync(resolvedDemoLibrary, libraryDir, { recursive: true });
    return { libraryDir, sha256: findSingleArchiveSha(libraryDir) };
  }

  if (demoPmtilesEnv) {
    const resolvedDemoPmtiles = resolve(demoPmtilesEnv);
    assert.equal(existsSync(resolvedDemoPmtiles), true, `TALUS_E2E_DEMO_PMTILES does not exist: ${resolvedDemoPmtiles}`);
    runDemoScriptWithLocalArchive(resolvedDemoPmtiles, libraryDir, workDir);
    return { libraryDir, sha256: FLORENCE_SHA256 };
  }

  const scratchDir = join(workDir, "scratch");
  mkdirSync(scratchDir, { recursive: true });
  const imported = importSyntheticBasemap(libraryDir, scratchDir);
  return { libraryDir, sha256: imported.sha256 };
}

interface WalkthroughServer {
  origin: string;
  stateDir: string;
  stop(): Promise<void>;
}

async function startWalkthroughServer(opts: {
  libraryDir: string;
  stateDir: string;
  operatorToken?: string;
}): Promise<WalkthroughServer> {
  mkdirSync(opts.stateDir, { recursive: true });
  const port = await getFreePort();
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && k !== "DISPLAY" && k !== "WAYLAND_DISPLAY") env[k] = v;
  }
  env.TMPDIR = resolveSafeTmpBase();
  delete env.TALUS_PACK;
  delete env.TALUS_ROUTING_URL;
  delete env.TALUS_OLLAMA_URL;
  delete env.TALUS_OLLAMA_MODEL;
  delete env.TALUS_SEARCH_URL;
  if (opts.operatorToken) {
    env.TALUS_OPERATOR_TOKEN = opts.operatorToken;
  } else {
    delete env.TALUS_OPERATOR_TOKEN;
  }

  const proc = Bun.spawn(
    [
      talusBin,
      "serve",
      "-library",
      opts.libraryDir,
      "-listen",
      `127.0.0.1:${port}`,
      "-state",
      opts.stateDir,
    ],
    {
      cwd: REPO_ROOT,
      env,
      stdout: "ignore",
      stderr: "pipe",
    },
  );

  const origin = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(`${origin}/health`);
      if (res.ok) {
        ready = true;
        break;
      }
    } catch {
      // Waiting for listener bind.
    }
    await Bun.sleep(60);
  }
  if (!ready) {
    proc.kill();
    const stderr = await new Response(proc.stderr).text();
    throw new Error(`talus serve failed readiness check on ${origin}: ${stderr}`);
  }

  return {
    origin,
    stateDir: opts.stateDir,
    async stop() {
      try {
        proc.kill();
        await proc.exited;
      } catch {
        // Already exited.
      }
    },
  };
}

describe("QA walkthrough E2E contract (T1, T2, T3)", () => {
  test(
    "T1: talus binary, demo.sh contract, and library import + verify",
    () => {
      assert.equal(existsSync(talusBin), true, `Expected compiled talus binary at ${talusBin}`);

      const demoScriptPath = join(REPO_ROOT, "scripts/demo.sh");
      const demoSource = readFileSync(demoScriptPath, "utf8");
      assert.ok(
        demoSource.includes(FLORENCE_URL),
        `scripts/demo.sh must pin Florence URL ${FLORENCE_URL}`,
      );
      assert.ok(
        demoSource.includes(FLORENCE_SHA256),
        `scripts/demo.sh must pin Florence SHA-256 ${FLORENCE_SHA256}`,
      );

      const badArgs = Bun.spawnSync(["sh", demoScriptPath, "extra-one", "extra-two"], {
        cwd: REPO_ROOT,
        env: { ...process.env, TMPDIR: resolveSafeTmpBase() },
        stdout: "pipe",
        stderr: "pipe",
      });
      assert.equal(badArgs.exitCode, 2, "scripts/demo.sh must reject >1 arguments with exit 2");
      assert.match(new TextDecoder().decode(badArgs.stderr), /Usage: scripts\/demo\.sh/);

      const workDir = makeWorkDir("qa-t1-");
      try {
        const demoPmtiles = (process.env.TALUS_E2E_DEMO_PMTILES ?? "").trim();
        const demoLibrary = (process.env.TALUS_E2E_DEMO_LIBRARY ?? "").trim();

        if (demoPmtiles) {
          const resolvedDemoPmtiles = resolve(demoPmtiles);
          assert.equal(existsSync(resolvedDemoPmtiles), true, `TALUS_E2E_DEMO_PMTILES does not exist: ${resolvedDemoPmtiles}`);
          const outLib = join(workDir, "florence-demo-lib");
          const demoOut = runDemoScriptWithLocalArchive(resolvedDemoPmtiles, outLib, workDir);
          assert.ok(
            demoOut.stdout.includes(FLORENCE_VERIFIED_LINE),
            `Expected demo.sh stdout to include "${FLORENCE_VERIFIED_LINE}", got: ${demoOut.stdout}`,
          );
          const verifyOut = runCommandChecked([talusBin, "verify", "-library", outLib]);
          assert.ok(
            verifyOut.stdout.includes(FLORENCE_VERIFIED_LINE),
            `Expected talus verify stdout to include "${FLORENCE_VERIFIED_LINE}", got: ${verifyOut.stdout}`,
          );
        } else if (demoLibrary) {
          const resolvedDemoLibrary = resolve(demoLibrary);
          assert.equal(existsSync(resolvedDemoLibrary), true, `TALUS_E2E_DEMO_LIBRARY does not exist: ${resolvedDemoLibrary}`);
          const verifyOut = runCommandChecked([talusBin, "verify", "-library", resolvedDemoLibrary]);
          assert.match(verifyOut.stdout, /Verified .+ \(\d+ bytes\)/);
          if (existsSync(join(resolvedDemoLibrary, FLORENCE_SHA256))) {
            assert.ok(
              verifyOut.stdout.includes(FLORENCE_VERIFIED_LINE),
              `Expected Florence verification line "${FLORENCE_VERIFIED_LINE}", got: ${verifyOut.stdout}`,
            );
          }
        } else {
          const outLib = join(workDir, "synthetic-t1-lib");
          const scratch = join(workDir, "scratch");
          mkdirSync(scratch, { recursive: true });
          const imported = importSyntheticBasemap(outLib, scratch);
          const verifyOut = runCommandChecked([talusBin, "verify", "-library", outLib]);
          const expectedLine = `Verified ${imported.title} (${imported.bytes} bytes)`;
          assert.ok(
            verifyOut.stdout.includes(expectedLine),
            `Expected talus verify output "${expectedLine}", got: ${verifyOut.stdout}`,
          );
        }
      } finally {
        rmWorkDir(workDir);
      }
    },
    30000,
  );

  test(
    "T2: serve read-only without operator token or trip pack",
    async () => {
      const workDir = makeWorkDir("qa-t2-");
      let server: WalkthroughServer | null = null;
      try {
        const { libraryDir, sha256 } = prepareIsolatedSingleBasemapLibrary(workDir);
        server = await startWalkthroughServer({
          libraryDir,
          stateDir: join(workDir, "state"),
        });

        // /health -> 200 {"status":"ready"}
        const healthRes = await fetch(`${server.origin}/health`);
        assert.equal(healthRes.status, 200);
        assert.deepEqual(await healthRes.json(), { status: "ready" });

        // /api/library -> 200 with 1 basemap entry matching imported sha256
        const libraryRes = await fetch(`${server.origin}/api/library`);
        assert.equal(libraryRes.status, 200);
        const libraryBody = (await libraryRes.json()) as {
          entries: Array<{ id: string; role?: string; sha256: string }>;
        };
        assert.equal(libraryBody.entries.length, 1, `Expected 1 library entry, got ${libraryBody.entries.length}`);
        assert.equal(libraryBody.entries[0]?.role, "basemap");
        assert.equal(libraryBody.entries[0]?.sha256, sha256);

        // /api/capabilities -> 200 with basemap.state === "ready"
        const capRes = await fetch(`${server.origin}/api/capabilities`);
        assert.equal(capRes.status, 200);
        const capBody = (await capRes.json()) as { basemap?: { state?: string } };
        assert.equal(capBody.basemap?.state, "ready");

        // /openapi.json -> 200 with >= 32 paths
        const openapiRes = await fetch(`${server.origin}/openapi.json`);
        assert.equal(openapiRes.status, 200);
        const openapiSpec = (await openapiRes.json()) as { paths?: Record<string, unknown> };
        const pathCount = Object.keys(openapiSpec.paths ?? {}).length;
        assert.ok(pathCount >= 32, `Expected >= 32 OpenAPI paths, got ${pathCount}`);

        // /manifest.webmanifest -> 200 valid JSON manifest
        const manifestRes = await fetch(`${server.origin}/manifest.webmanifest`);
        assert.equal(manifestRes.status, 200);
        const manifestBody = (await manifestRes.json()) as {
          name?: string;
          short_name?: string;
          display?: string;
          icons?: unknown[];
        };
        assert.ok(Boolean(manifestBody.name || manifestBody.short_name), "Manifest must include name or short_name");
        assert.equal(manifestBody.display, "standalone");
        assert.ok(Array.isArray(manifestBody.icons) && manifestBody.icons.length >= 1);

        // /sw.js -> 200 non-empty JavaScript body
        const swRes = await fetch(`${server.origin}/sw.js`);
        assert.equal(swRes.status, 200);
        assert.match(swRes.headers.get("content-type") ?? "", /javascript/i);
        const swBody = await swRes.text();
        assert.ok(swBody.trim().length > 0, "/sw.js body must be non-empty");

        // /api/search?q=Duomo without a pack -> 503 with application/problem+json (never 500)
        const searchRes = await fetch(`${server.origin}/api/search?q=Duomo`);
        assert.equal(searchRes.status, 503, "Search without a mounted pack must return 503");
        assert.ok(
          (searchRes.headers.get("content-type") ?? "").toLowerCase().includes("application/problem+json"),
          `Expected application/problem+json content-type, got ${searchRes.headers.get("content-type")}`,
        );

        // Unknown paths -> 404
        const nopeRes = await fetch(`${server.origin}/nope`);
        assert.equal(nopeRes.status, 404, "GET /nope must return 404");
        const apiNopeRes = await fetch(`${server.origin}/api/nope`);
        assert.equal(apiNopeRes.status, 404, "GET /api/nope must return 404");
      } finally {
        if (server) await server.stop();
        rmWorkDir(workDir);
      }
    },
    30000,
  );

  test(
    "T3: operator gating returns 503 when unconfigured, 401 without bearer token, and 200 with bearer token",
    async () => {
      const workDir = makeWorkDir("qa-t3-");
      let noTokenServer: WalkthroughServer | null = null;
      let tokenServer: WalkthroughServer | null = null;
      try {
        const { libraryDir, sha256 } = prepareIsolatedSingleBasemapLibrary(workDir);
        const archiveDir = join(libraryDir, sha256);
        const manifestFile = join(archiveDir, "manifest.json");
        const archiveFile = join(archiveDir, "archive.pmtiles");
        assert.equal(existsSync(archiveDir), true);
        assert.equal(existsSync(manifestFile), true);
        assert.equal(existsSync(archiveFile), true);

        // Phase 1: NO TALUS_OPERATOR_TOKEN -> 503 and disk untouched
        noTokenServer = await startWalkthroughServer({
          libraryDir,
          stateDir: join(workDir, "state-no-token"),
        });

        const jobsDisabledRes = await fetch(`${noTokenServer.origin}/api/operator/jobs`);
        assert.equal(jobsDisabledRes.status, 503, "GET /api/operator/jobs must return 503 when token is unset");

        const delDisabledRes = await fetch(`${noTokenServer.origin}/api/operator/library/${sha256}`, {
          method: "DELETE",
        });
        assert.equal(delDisabledRes.status, 503, "DELETE /api/operator/library/<sha> must return 503 when token is unset");
        assert.equal(existsSync(archiveDir), true, "503 delete must leave archive directory on disk");
        assert.equal(existsSync(manifestFile), true, "503 delete must leave manifest.json on disk");
        assert.equal(existsSync(archiveFile), true, "503 delete must leave archive.pmtiles on disk");

        await noTokenServer.stop();
        noTokenServer = null;

        // Phase 2: TALUS_OPERATOR_TOKEN configured -> 401 without Authorization, 200 with Bearer token
        const operatorToken = "qa-walkthrough-operator-token-2026";
        tokenServer = await startWalkthroughServer({
          libraryDir,
          stateDir: join(workDir, "state-with-token"),
          operatorToken,
        });

        const jobsUnauthRes = await fetch(`${tokenServer.origin}/api/operator/jobs`);
        assert.equal(jobsUnauthRes.status, 401, "GET /api/operator/jobs without Authorization must return 401");

        const delUnauthRes = await fetch(`${tokenServer.origin}/api/operator/library/${sha256}`, {
          method: "DELETE",
        });
        assert.equal(delUnauthRes.status, 401, "DELETE /api/operator/library/<sha> without Authorization must return 401");
        assert.equal(existsSync(archiveDir), true, "401 delete must leave archive directory on disk");
        assert.equal(existsSync(manifestFile), true, "401 delete must leave manifest.json on disk");
        assert.equal(existsSync(archiveFile), true, "401 delete must leave archive.pmtiles on disk");

        const authHeaders = { Authorization: `Bearer ${operatorToken}` };
        const jobsAuthRes = await fetch(`${tokenServer.origin}/api/operator/jobs`, {
          headers: authHeaders,
        });
        assert.equal(jobsAuthRes.status, 200, "GET /api/operator/jobs with Bearer token must return 200");
        const jobsBody = (await jobsAuthRes.json()) as { jobs?: unknown[] };
        assert.ok(Array.isArray(jobsBody.jobs), "Authorized /api/operator/jobs must return a jobs array");

        const delAuthRes = await fetch(`${tokenServer.origin}/api/operator/library/${sha256}`, {
          method: "DELETE",
          headers: authHeaders,
        });
        assert.equal(delAuthRes.status, 200, "DELETE /api/operator/library/<sha> with Bearer token must return 200");
        const delBody = (await delAuthRes.json()) as { deleted?: boolean; freedBytes?: number };
        assert.equal(delBody.deleted, true, `Expected deleted === true, got ${JSON.stringify(delBody)}`);
        assert.ok(
          typeof delBody.freedBytes === "number" && delBody.freedBytes > 0,
          `Expected freedBytes > 0, got ${JSON.stringify(delBody)}`,
        );
        assert.equal(existsSync(archiveDir), false, "Authorized delete must remove archive directory from disk");

        const libAfter = (await (await fetch(`${tokenServer.origin}/api/library`)).json()) as {
          entries: Array<{ sha256: string }>;
        };
        assert.equal(
          libAfter.entries.some(e => e.sha256 === sha256),
          false,
          "Deleted archive must no longer appear in /api/library",
        );
      } finally {
        if (noTokenServer) await noTokenServer.stop();
        if (tokenServer) await tokenServer.stop();
        rmWorkDir(workDir);
      }
    },
    30000,
  );
});
