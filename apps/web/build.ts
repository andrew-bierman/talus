// Compiles the field explorer into the embedded ui/ directory so the Go binary
// serves it as static files: ui/app.js, code-split ui/chunks/*.js, ui/sw.js, and ui/style.css.
// MapLibre and PMTiles stay as the vendored ui/vendor/* files from @talus/web-assets.
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import { shellBuild } from "./shell";

const MAX_ASSET_BYTES = 524_288; // 512 KiB repo-hygiene ceiling per file
const webDir = import.meta.dir;
const uiDir = join(webDir, "..", "..", "ui");
const chunksDir = join(uiDir, "chunks");

rmSync(chunksDir, { recursive: true, force: true });
mkdirSync(chunksDir, { recursive: true });

const bundle = await Bun.build({
  entrypoints: [join(webDir, "src", "main.tsx")],
  outdir: uiDir,
  target: "browser",
  format: "esm",
  splitting: true,
  minify: true,
  sourcemap: "none",
  external: ["/vendor/*"],
  naming: {
    entry: "app.js",
    chunk: "chunks/[name]-[hash].[ext]",
  },
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
});
if (!bundle.success) {
  for (const log of bundle.logs) console.error(log);
  process.exit(1);
}

const entryOutputs = bundle.outputs.filter(output => output.kind === "entry-point");
if (entryOutputs.length !== 1) {
  console.error(`Expected 1 entry-point output (ui/app.js), got ${entryOutputs.length}`);
  process.exit(1);
}

const tailwindCLI = join(Bun.resolveSync("@tailwindcss/cli/package.json", webDir), "..", "dist", "index.mjs");
const css = Bun.spawnSync(
  [process.execPath, tailwindCLI, "-i", join(webDir, "src", "styles.css"), "-o", join(uiDir, "style.css"), "--minify"],
  { cwd: webDir, stdout: "inherit", stderr: "pipe" },
);
if (css.exitCode !== 0) {
  console.error(css.stderr.toString());
  process.exit(css.exitCode ?? 1);
}

const outputPath = (path: string) => `/${relative(uiDir, path).replaceAll("\\", "/")}`;
const shell = shellBuild(
  [
    ...(await Promise.all(bundle.outputs.map(async output => ({ path: outputPath(output.path), data: await output.text() })))),
    ...["style.css", "index.html", "manifest.webmanifest", "talus.svg"].map(name => ({
      path: `/${name}`,
      data: readFileSync(join(uiDir, name)),
    })),
  ],
  readFileSync(join(webDir, "..", "..", "packages", "web-assets", "package.json"), "utf8"),
);

const swBundle = await Bun.build({
  entrypoints: [join(webDir, "src", "sw.ts")],
  outdir: uiDir,
  target: "browser",
  format: "iife",
  splitting: false,
  minify: true,
  sourcemap: "none",
  naming: {
    entry: "sw.js",
  },
  define: { TALUS_SHELL_BUILD: JSON.stringify(shell) },
});
if (!swBundle.success) {
  for (const log of swBundle.logs) console.error(log);
  process.exit(1);
}

for (const output of [...bundle.outputs, ...swBundle.outputs]) {
  if (output.size > MAX_ASSET_BYTES) {
    console.error(`Build artifact ${relative(uiDir, output.path)} (${output.size} B) exceeds ${MAX_ASSET_BYTES} B limit`);
    process.exit(1);
  }
}
