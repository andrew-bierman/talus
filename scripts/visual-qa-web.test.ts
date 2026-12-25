import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { cleanVisualQaOutput } from "./visual-qa-web";

function scratchDir(): string {
  const envTmp = (process.env.TMPDIR ?? "").trim();
  const base = envTmp && !/^\/tmp(\/|$)/.test(envTmp) ? envTmp : join(homedir(), ".cache", "talus-dx-qa", "tmp");
  mkdirSync(base, { recursive: true });
  return mkdtempSync(join(base, "visual-qa-test-"));
}

test("--clean removes earlier captures and leaves everything else", () => {
  const dir = scratchDir();
  try {
    const captures = ["mobile-390x844-light-map.png", "desktop-1440x900-dark-reference.png", "visual-qa-report.json"];
    for (const name of [...captures, "notes.md", "photo.png"]) writeFileSync(join(dir, name), "x");
    mkdirSync(join(dir, "project"));
    writeFileSync(join(dir, "project", "main.go"), "x");

    expect(cleanVisualQaOutput(dir)).toEqual([...captures].sort());
    expect(readdirSync(dir).sort()).toEqual(["notes.md", "photo.png", "project"]);
    expect(readdirSync(join(dir, "project"))).toEqual(["main.go"]);
    expect(cleanVisualQaOutput(join(dir, "missing"))).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
