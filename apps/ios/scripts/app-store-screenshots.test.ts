import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";

const SCRIPTS = import.meta.dir;
const spec = JSON.parse(readFileSync(join(SCRIPTS, "screenshots.json"), "utf8")) as {
  targets: Record<string, { width: number; height: number; slides?: string[] }>;
  slides: { id: string; filename: string }[];
};
const hasPillow = Bun.spawnSync(["python3", "-c", "import PIL"]).exitCode === 0;
if (!hasPillow && process.env.CI) throw new Error("CI must install Pillow for the screenshot tests");

let work = "";
beforeAll(() => {
  const base = join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "talus-ios-screenshots");
  mkdirSync(base, { recursive: true });
  work = mkdtempSync(join(base, "test-"));
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

function chunk(type: string, data: Uint8Array): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/** RGB PNG; "map" varies across the image and "blank" is one flat color. */
function writePng(path: string, width: number, height: number, kind: "map" | "blank"): void {
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * (width * 3 + 1) + 1 + x * 3;
      const value = kind === "blank" ? 220 : (x * 7 + y * 13) % 256;
      rows[at] = value;
      rows[at + 1] = kind === "blank" ? 220 : (x * 3) % 256;
      rows[at + 2] = value;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  writeFileSync(
    path,
    Buffer.concat([signature, chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]),
  );
}

function rawSet(name: string, target: string, map: "map" | "blank" = "map"): string {
  const dir = join(work, name, "raw", target);
  mkdirSync(dir, { recursive: true });
  const wanted = spec.targets[target]?.slides;
  for (const slide of spec.slides) {
    if (wanted && !wanted.includes(slide.id)) continue;
    writePng(join(dir, slide.filename), 330, 717, slide.id === "map" ? map : "map");
  }
  return join(work, name);
}

async function frame(root: string, target: string, ...extra: string[]) {
  const run = Bun.spawn(["bash", join(SCRIPTS, "app_store_screenshots.sh"), "--skip-capture", "--targets", target, ...extra], {
    env: { ...process.env, RAW_DIR: join(root, "raw"), FRAMED_DIR: join(root, "framed") },
    stdout: "ignore",
    stderr: "pipe",
  });
  const [code, stderr] = await Promise.all([run.exited, new Response(run.stderr).text()]);
  return { code, stderr };
}

describe.skipIf(!hasPillow)("App Store framing", () => {
  for (const target of Object.keys(spec.targets)) {
    test.concurrent(`frames every ${target} slide at its exact App Store size without alpha`, async () => {
      const root = rawSet(`ok-${target}`, target);
      const readme = join(root, "readme");
      const result = await frame(root, target, "--readme", readme);
      expect(result).toEqual({ code: 0, stderr: "" });

      const size = spec.targets[target]!;
      const expected = spec.slides.filter((s) => !size.slides || size.slides.includes(s.id)).map((s) => s.filename);
      const dir = join(root, "framed", target);
      expect(readdirSync(dir).sort()).toEqual(expected.sort());
      for (const file of expected) {
        const png = readFileSync(join(dir, file));
        expect([png.readUInt32BE(16), png.readUInt32BE(20), png[25]]).toEqual([size.width, size.height, 2]);
      }
      expect(existsSync(readme) ? readdirSync(readme).length : 0).toBe(target === "iphone-6-9" ? expected.length : 0);
    }, 60_000);
  }

  test.concurrent("refuses a blank map", async () => {
    const root = rawSet("blank", "iphone-6-9", "blank");
    const result = await frame(root, "iphone-6-9");
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/blank (map|screen)/);
    expect(existsSync(join(root, "framed/iphone-6-9/01-map.png"))).toBe(false);
  }, 60_000);

  test.concurrent("fails when a target has no captures instead of reusing iPhone ones", async () => {
    const root = rawSet("missing", "iphone-6-9");
    const result = await frame(root, "ipad-13");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("missing raw captures: ipad-13/01-map.png");
  });
});

describe("trip pack install", () => {
  function pack(name: string, sha?: string): string {
    const dir = join(work, name);
    mkdirSync(dir, { recursive: true });
    const files = ["map.pmtiles", "search.sqlite"].map((file) => {
      writeFileSync(join(dir, file), `${file} bytes`);
      const digest = createHash("sha256").update(`${file} bytes`).digest("hex");
      return { name: file, bytes: file.length + 6, sha256: sha ?? digest };
    });
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ version: 1, map: { title: "Test © Pack" }, files }));
    return dir;
  }
  const install = (dir: string, root: string) =>
    Bun.spawnSync(["python3", join(SCRIPTS, "install_trip_pack.py"), dir, root]);

  test("copies the pack and activates it", () => {
    const root = join(work, "packs-ok");
    const dir = pack("pack-ok");
    expect(install(dir, root).exitCode).toBe(0);
    const active = readFileSync(join(root, "active"), "utf8");
    expect(active).toMatch(/^[0-9a-f]{64}$/);
    expect(readFileSync(join(root, active, "manifest.json"))).toEqual(readFileSync(join(dir, "manifest.json")));
    expect(readFileSync(join(root, active, "map.pmtiles"), "utf8")).toBe("map.pmtiles bytes");
  });

  test("refuses a corrupt pack", () => {
    const root = join(work, "packs-bad");
    expect(install(pack("pack-bad", "0".repeat(64)), root).exitCode).not.toBe(0);
    expect(existsSync(root)).toBe(false);
  });
});
