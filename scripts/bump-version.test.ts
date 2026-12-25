import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { bumpRepositoryVersion, normalizeSemver, parseBumpArgs } from "./bump-version";

const REPO_ROOT = resolve(import.meta.dir, "..");

function makeSafeScratchDir(): string {
  const envTmp = (process.env.TMPDIR ?? "").trim();
  const base =
    envTmp && envTmp !== "/tmp" && !envTmp.startsWith("/tmp/")
      ? envTmp
      : join((process.env.XDG_CACHE_HOME ?? "").trim() || join(homedir(), ".cache"), "talus-dx-qa", "tmp");
  mkdirSync(base, { recursive: true });
  return mkdtempSync(join(base, "bump-test-"));
}

function writeFixtureTree(
  rootDir: string,
  opts: {
    pkgJson?: string;
    goVersion?: string;
    iosYml?: string;
    androidGradle?: string;
    androidStore?: string;
  } = {},
): void {
  const files: Array<[string, string]> = [
    [
      "package.json",
      opts.pkgJson ??
        JSON.stringify(
          {
            name: "talus",
            version: "0.1.0",
            private: true,
            packageManager: "bun@1.4.5",
          },
          null,
          2,
        ) + "\n",
    ],
    [
      "internal/server/version.go",
      opts.goVersion ?? 'package server\n\nvar Version = "0.1.0"\n',
    ],
    [
      "apps/ios/project.yml",
      opts.iosYml ??
        [
          "name: TalusIOS",
          "targets:",
          "  TalusIOS:",
          "    settings:",
          "      base:",
          "        PRODUCT_BUNDLE_IDENTIFIER: com.biermancollective.talus.app",
          '        MARKETING_VERSION: "0.1.0"',
          '        CURRENT_PROJECT_VERSION: "1"',
          "",
        ].join("\n"),
    ],
    [
      "apps/android/app/build.gradle.kts",
      opts.androidGradle ??
        [
          "android {",
          '    namespace = "dev.talus.mobile"',
          "    defaultConfig {",
          '        applicationId = "com.biermancollective.talus.app"',
          "        versionCode = 1",
          '        versionName = "0.1.0"',
          "    }",
          "}",
          "",
        ].join("\n"),
    ],
    ["apps/ios/STORE.md", "| Marketing Version | `0.1.0` | `MARKETING_VERSION` |\n"],
    ["apps/android/STORE.md", opts.androidStore ?? "| `versionName` | `0.1.0` | User-visible |\n"],
  ];

  for (const [rel, content] of files) {
    const abs = join(rootDir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
}

describe("bump-version", () => {
  test("validates SemVer 2.0.0 strings and rejects malformed versions", () => {
    expect(normalizeSemver("0.1.1")).toBe("0.1.1");
    expect(normalizeSemver("v1.2.3-rc.1+build.7")).toBe("1.2.3-rc.1+build.7");
    expect(() => normalizeSemver("")).toThrow(/Invalid semantic version/);
    expect(() => normalizeSemver("1.2")).toThrow(/Invalid semantic version/);
    expect(() => normalizeSemver("01.2.3")).toThrow(/Invalid semantic version/);
    expect(() => normalizeSemver("not-a-semver")).toThrow(/Invalid semantic version/);
  });

  test("parses --dry-run and --root flags in any argument position", () => {
    const a = parseBumpArgs(["--dry-run", "0.1.1"], "/repo");
    expect(a).toEqual({ version: "0.1.1", dryRun: true, rootDir: "/repo", help: false });

    const b = parseBumpArgs(["0.2.0-beta.1", "-n", "--root", "/custom/root"], "/repo");
    expect(b).toEqual({
      version: "0.2.0-beta.1",
      dryRun: true,
      rootDir: resolve("/custom/root"),
      help: false,
    });
  });

  test("updates package.json, internal/server/version.go, apps/ios/project.yml, build.gradle.kts, and both STORE.md files", () => {
    const dir = makeSafeScratchDir();
    try {
      writeFixtureTree(dir);
      const res = bumpRepositoryVersion({ rootDir: dir, version: "0.1.1" });
      expect(res.dryRun).toBe(false);
      expect(res.version).toBe("0.1.1");
      expect(res.changes).toEqual([
        { relativePath: "package.json", previous: "0.1.0", next: "0.1.1", changed: true },
        { relativePath: "internal/server/version.go", previous: "0.1.0", next: "0.1.1", changed: true },
        { relativePath: "apps/ios/project.yml", previous: "0.1.0", next: "0.1.1", changed: true },
        { relativePath: "apps/android/app/build.gradle.kts", previous: "0.1.0", next: "0.1.1", changed: true },
        { relativePath: "apps/ios/STORE.md", previous: "0.1.0", next: "0.1.1", changed: true },
        { relativePath: "apps/android/STORE.md", previous: "0.1.0", next: "0.1.1", changed: true },
      ]);

      const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { version: string };
      expect(pkg.version).toBe("0.1.1");
      expect(readFileSync(join(dir, "internal/server/version.go"), "utf8")).toContain('var Version = "0.1.1"');
      expect(readFileSync(join(dir, "apps/ios/project.yml"), "utf8")).toContain('MARKETING_VERSION: "0.1.1"');
      expect(readFileSync(join(dir, "apps/android/app/build.gradle.kts"), "utf8")).toContain(
        'versionName = "0.1.1"',
      );
      expect(readFileSync(join(dir, "apps/ios/STORE.md"), "utf8")).toBe(
        "| Marketing Version | `0.1.1` | `MARKETING_VERSION` |\n",
      );
      expect(readFileSync(join(dir, "apps/android/STORE.md"), "utf8")).toBe(
        "| `versionName` | `0.1.1` | User-visible |\n",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("--dry-run reports pending updates while leaving all files byte-for-byte untouched", () => {
    const dir = makeSafeScratchDir();
    try {
      writeFixtureTree(dir);
      const beforePkg = readFileSync(join(dir, "package.json"), "utf8");
      const beforeGo = readFileSync(join(dir, "internal/server/version.go"), "utf8");
      const beforeIos = readFileSync(join(dir, "apps/ios/project.yml"), "utf8");
      const beforeAndroid = readFileSync(join(dir, "apps/android/app/build.gradle.kts"), "utf8");

      const proc = Bun.spawnSync(
        ["bun", join(REPO_ROOT, "scripts/bump-version.ts"), "--dry-run", "0.1.1", "--root", dir],
        {
          cwd: REPO_ROOT,
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const stdout = new TextDecoder().decode(proc.stdout);
      expect(proc.exitCode).toBe(0);
      expect(stdout).toContain("[dry-run] Talus version -> 0.1.1");
      expect(stdout).toContain("internal/server/version.go: 0.1.0 -> 0.1.1");
      expect(stdout).toContain("apps/ios/project.yml: 0.1.0 -> 0.1.1");
      expect(stdout).toContain("apps/android/app/build.gradle.kts: 0.1.0 -> 0.1.1");

      expect(readFileSync(join(dir, "package.json"), "utf8")).toBe(beforePkg);
      expect(readFileSync(join(dir, "internal/server/version.go"), "utf8")).toBe(beforeGo);
      expect(readFileSync(join(dir, "apps/ios/project.yml"), "utf8")).toBe(beforeIos);
      expect(readFileSync(join(dir, "apps/android/app/build.gradle.kts"), "utf8")).toBe(beforeAndroid);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("aborts atomically without partial writes if any target file is missing its version field", () => {
    const dir = makeSafeScratchDir();
    try {
      writeFixtureTree(dir, {
        androidGradle: 'android {\n    defaultConfig {\n        versionCode = 1\n    }\n}\n',
      });
      const beforePkg = readFileSync(join(dir, "package.json"), "utf8");
      expect(() => bumpRepositoryVersion({ rootDir: dir, version: "0.2.0" })).toThrow(/versionName/);
      expect(readFileSync(join(dir, "package.json"), "utf8")).toBe(beforePkg);

      writeFixtureTree(dir, {
        goVersion: "package server\n",
      });
      const beforePkgGo = readFileSync(join(dir, "package.json"), "utf8");
      expect(() => bumpRepositoryVersion({ rootDir: dir, version: "0.2.0" })).toThrow(/var Version/);
      expect(readFileSync(join(dir, "package.json"), "utf8")).toBe(beforePkgGo);

      writeFixtureTree(dir, { androidStore: "# No version row\n" });
      expect(() => bumpRepositoryVersion({ rootDir: dir, version: "0.2.0" })).toThrow(/versionName row/);
      expect(readFileSync(join(dir, "package.json"), "utf8")).toBe(beforePkgGo);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("every version target in this repository matches package.json", () => {
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as { version: string };
    const res = bumpRepositoryVersion({ rootDir: REPO_ROOT, version: pkg.version, dryRun: true });
    expect(res.changes.filter((change) => change.previous !== pkg.version)).toEqual([]);
  });
});
