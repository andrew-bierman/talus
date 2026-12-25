import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { onTestFinished, test } from "bun:test";

const exec = promisify(execFile);
const REPO_ROOT = resolve(import.meta.dir, "../..");

test("the Turborepo dev command serves Talus through the named Portless route", async () => {
  const scratchBase = process.env.TMPDIR || process.env.XDG_CACHE_HOME || tmpdir();
  const root = await mkdtemp(join(scratchBase, "talus-dev-"));
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const address = socket.address();
  if (!address || typeof address === "string") {
    throw new Error("Expected TCP AddressInfo for ephemeral Portless port");
  }
  const { port } = address;
  await new Promise<void>((resolve, reject) =>
    socket.close(error => (error ? reject(error) : resolve())),
  );
  const library = join(root, "library");
  await mkdir(library);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PORTLESS: "1",
    PORTLESS_HTTPS: "0",
    PORTLESS_LAN: "0",
    PORTLESS_TLD: "localhost",
    PORTLESS_PREFIX: "",
    PORTLESS_PORT: String(port),
    PORTLESS_STATE_DIR: join(root, "proxy"),
    TALUS_DATA: library,
  };
  const dev = spawn(process.execPath, ["run", "dev"], {
    cwd: REPO_ROOT,
    env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  for (const stream of [dev.stdout, dev.stderr]) {
    stream?.on("data", (chunk: Buffer | string) => {
      output += String(chunk);
    });
  }
  onTestFinished(async () => {
    try {
      if (dev.exitCode === null && dev.signalCode === null && dev.pid !== undefined) {
        const exited = once(dev, "exit");
        process.kill(-dev.pid, "SIGTERM");
        if (!(await Promise.race([exited.then(() => true), delay(10_000, false)]))) {
          process.kill(-dev.pid, "SIGKILL");
          await exited;
        }
      }
      await exec(
        process.execPath,
        [join(REPO_ROOT, "node_modules/.bin/portless"), "proxy", "stop"],
        { cwd: REPO_ROOT, env, timeout: 15_000 },
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  const request = (path: string): Promise<Response> =>
    fetch(`http://talus.localhost:${port}${path}`, {
      signal: AbortSignal.timeout(2_000),
    });
  let health: Response | undefined;
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline && dev.exitCode === null && dev.signalCode === null) {
    health = await request("/health").catch(() => undefined);
    if (health?.ok) break;
    await health?.body?.cancel();
    await delay(200);
  }
  assert.ok(health, output);
  assert.equal(health.status, 200, output);
  assert.equal(health.headers.get("x-portless"), "1");
  assert.deepEqual(await health.json(), { status: "ready" });

  const page = await request("/");
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<title>Talus<\/title>/);

  const assets = await request("/vendor/maplibre-gl-worker.mjs");
  assert.equal(assets.status, 200);
  assert.match(assets.headers.get("content-type") ?? "", /javascript/);
  await assets.body?.cancel();
}, 150_000);
