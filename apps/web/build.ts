// Compiles the field explorer into the embedded ui/ directory so the Go binary
// serves it as static files: ui/app.js (React bundle) and ui/style.css (Tailwind).
// MapLibre and PMTiles stay as the vendored ui/vendor/* files from @talus/web-assets.
import { join } from "node:path";

const webDir = import.meta.dir;
const uiDir = join(webDir, "..", "..", "ui");

const bundle = await Bun.build({
  entrypoints: [join(webDir, "src", "main.tsx")],
  target: "browser",
  format: "esm",
  minify: true,
  sourcemap: "none",
  external: ["/vendor/*"],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
});
if (!bundle.success) {
  for (const log of bundle.logs) console.error(log);
  process.exit(1);
}
const entries = bundle.outputs.filter(output => output.kind === "entry-point");
if (entries.length !== 1 || bundle.outputs.length !== 1) {
  console.error(`Expected one self-contained bundle, got ${bundle.outputs.length} outputs`);
  process.exit(1);
}
await Bun.write(join(uiDir, "app.js"), entries[0]!);

const tailwindCLI = join(Bun.resolveSync("@tailwindcss/cli/package.json", webDir), "..", "dist", "index.mjs");
const css = Bun.spawnSync(
  [process.execPath, tailwindCLI, "-i", join(webDir, "src", "styles.css"), "-o", join(uiDir, "style.css"), "--minify"],
  { cwd: webDir, stdout: "inherit", stderr: "pipe" },
);
if (css.exitCode !== 0) {
  console.error(css.stderr.toString());
  process.exit(css.exitCode ?? 1);
}
