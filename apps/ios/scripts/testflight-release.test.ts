import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { missingSecrets, projectBuildNumber, REQUIRED_SECRETS, testflightBuildNumber } from "./testflight-release";

const SCRIPTS = import.meta.dir;
const scratchBase = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "talus-testflight-test");
mkdirSync(scratchBase, { recursive: true });
const scratch = mkdtempSync(join(scratchBase, "run-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function components(version: string): number[] {
  return [...version.split(".").map(Number), 0, 0].slice(0, 3);
}

function isHigher(a: string, b: string): boolean {
  const left = components(a);
  const right = components(b);
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return (left[i] ?? 0) > (right[i] ?? 0);
  }
  return false;
}

describe("TestFlight build number", () => {
  test("grows past project.yml, earlier runs and earlier attempts", () => {
    expect(testflightBuildNumber("2", "37", "1")).toBe("2.37.1");
    const ordered = ["2", "2.9.1", "2.9.2", "2.10.1", "3", "3.11.1"];
    expect(testflightBuildNumber("2", "9", "2")).toBe("2.9.2");
    for (let i = 1; i < ordered.length; i++) {
      expect(isHigher(ordered[i] ?? "", ordered[i - 1] ?? "")).toBe(true);
    }
  });

  test("rejects values App Store Connect would refuse", () => {
    expect(() => testflightBuildNumber("2.1", "9", "1")).toThrow(/CURRENT_PROJECT_VERSION/);
    expect(() => testflightBuildNumber("2", "", "1")).toThrow(/GITHUB_RUN_NUMBER/);
    expect(() => testflightBuildNumber("2", "9", "01")).toThrow(/GITHUB_RUN_ATTEMPT/);
    expect(() => testflightBuildNumber("2", "123456789012345", "1")).toThrow(/18 characters/);
  });

  test("reads the committed project.yml", () => {
    expect(projectBuildNumber('    CURRENT_PROJECT_VERSION: "2" # note\n')).toBe("2");
    expect(projectBuildNumber(readFileSync(resolve(SCRIPTS, "../project.yml"), "utf8"))).toMatch(/^[1-9]\d*$/);
    expect(() => projectBuildNumber("name: TalusIOS\n")).toThrow(/CURRENT_PROJECT_VERSION/);
  });
});

describe("TestFlight preflight", () => {
  function preflight(env: Record<string, string>): { log: string; output: string } {
    const output = join(scratch, "output");
    writeFileSync(output, "");
    const run = Bun.spawnSync([process.execPath, join(SCRIPTS, "testflight-release.ts"), "preflight"], {
      env: { GITHUB_OUTPUT: output, ...env },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(run.exitCode).toBe(0);
    return { log: `${run.stdout}${run.stderr}`, output: readFileSync(output, "utf8") };
  }
  const all = Object.fromEntries(REQUIRED_SECRETS.map((name) => [name, `value-of-${name}`]));

  test("skips with a notice when no secret is set", () => {
    const run = preflight({ ASC_KEY_ID: " " });
    expect(run.output).toBe("configured=false\n");
    expect(run.log).toContain("::notice title=TestFlight upload skipped::");
  });

  test("names a partly configured secret set without printing values", () => {
    const run = preflight({ ...all, ASC_KEY_P8: "" });
    expect(run.output).toBe("configured=false\n");
    expect(run.log).toContain("::warning title=TestFlight upload skipped::");
    expect(run.log).toContain("Missing repository secrets: ASC_KEY_P8.");
    expect(run.log).not.toContain("value-of-");
  });

  test("proceeds when every secret is set", () => {
    expect(missingSecrets(all)).toEqual([]);
    const run = preflight(all);
    expect(run.output).toBe("configured=true\n");
    expect(run.log).not.toContain("value-of-");
  });
});

describe("archive-testflight.sh", () => {
  const bin = join(scratch, "bin");
  const calls = join(scratch, "xcodebuild.log");
  const key = join(scratch, "AuthKey.p8");
  mkdirSync(bin);
  // Stands in for an archive: with SAMPLE=1 the app in it carries the sample region.
  writeFileSync(
    join(bin, "xcodebuild"),
    `#!/bin/bash
printf "%s\\n" "$*" >> "$CALLS"
while [ $# -gt 0 ]; do
  if [ "$1" = -archivePath ] && [ "\${SAMPLE:-1}" = 1 ]; then
    app=TalusIOS.app/SampleRegion
    case "$2" in *TalusMac.xcarchive) app=Talus.app/Contents/Resources/SampleRegion ;; esac
    case "$2" in *"\${NO_SAMPLE_IN:-none}".xcarchive) shift; continue ;; esac
    mkdir -p "$2/Products/Applications/$app"
    echo "{}" > "$2/Products/Applications/$app/manifest.json"
  fi
  shift
done
`,
    { mode: 0o755 },
  );
  const generated = join(scratch, "xcodegen.log");
  writeFileSync(join(bin, "xcodegen"), '#!/bin/bash\nprintf "%s" "${ENABLE_CARPLAY-unset}" > "$GENERATED"\n', { mode: 0o755 });
  writeFileSync(join(bin, "plutil"), '#!/bin/bash\n[ "$1" = -extract ] && echo "$ARCHIVED"\nexit 0\n', { mode: 0o755 });
  const signed = join(scratch, "codesign.log");
  writeFileSync(join(bin, "codesign"), '#!/bin/bash\nprintf "%s\\n" "$*" >> "$SIGNED"\n', { mode: 0o755 });
  writeFileSync(key, "not a real key\n");

  function archive(args: string[], env: Record<string, string> = {}): { code: number; stdout: string; stderr: string; calls: string[] } {
    writeFileSync(calls, "");
    // /bin/bash is 3.2 on macOS, where empty arrays trip `set -u`.
    const run = Bun.spawnSync(["/bin/bash", join(SCRIPTS, "archive-testflight.sh"), ...args], {
      env: {
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        HOME: scratch,
        CALLS: calls,
        GENERATED: generated,
        SIGNED: signed,
        OUTPUT_DIR: join(scratch, "out"),
        DEVELOPMENT_TEAM: "ABCDE12345",
        ...env,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    return {
      code: run.exitCode,
      stdout: run.stdout.toString(),
      stderr: run.stderr.toString(),
      calls: readFileSync(calls, "utf8").split("\n").filter(Boolean),
    };
  }
  const asc = { ASC_KEY_PATH: key, ASC_KEY_ID: "KEYID", ASC_ISSUER_ID: "ISSUER" };

  test("exports without any version override", () => {
    const run = archive([]);
    expect(run.stderr).toBe("");
    expect(run.code).toBe(0);
    expect(run.calls).toHaveLength(2);
    expect(run.calls[0]).toContain("-scheme TalusIOS");
    expect(run.calls[0]).not.toContain("CURRENT_PROJECT_VERSION");
  });

  test("CI mode archives unsigned and authenticates only the export and upload", () => {
    const run = archive(["--unsigned-archive", "--upload"], { ...asc, MARKETING_VERSION: "0.2.1", CURRENT_PROJECT_VERSION: "2.37.1" });
    expect(run.code).toBe(0);
    expect(run.calls[0]).toContain("CURRENT_PROJECT_VERSION=2.37.1");
    expect(run.calls[0]).toContain("CODE_SIGNING_ALLOWED=NO");
    expect(run.calls[0]).not.toContain("-authenticationKey");
    expect(run.calls[0]).not.toContain("-allowProvisioningUpdates");
    expect(run.calls[1]).toContain("-exportArchive");
    expect(run.calls[1]).toContain(`-allowProvisioningUpdates -authenticationKeyPath ${key}`);
    expect(readFileSync(join(scratch, "out/ExportOptions.plist"), "utf8")).toContain("<string>upload</string>");
  });

  test("signs an unsigned Mac archive ad hoc so export keeps its entitlements", () => {
    writeFileSync(signed, "");
    const run = archive(["--platform", "macos", "--unsigned-archive", "--upload"], { ...asc, MARKETING_VERSION: "0.2.1" });
    expect(run.stderr).toBe("");
    expect(run.calls[0]).toContain("CODE_SIGNING_ALLOWED=NO");
    expect(readFileSync(signed, "utf8")).toContain("--sign - --options runtime --entitlements");
    expect(readFileSync(signed, "utf8")).toContain("TalusMac.entitlements");
  });

  test("does not upload an archive without the sample region", () => {
    const run = archive(["--unsigned-archive", "--upload"], { ...asc, MARKETING_VERSION: "0.2.1", SAMPLE: "0" });
    expect(run.code).not.toBe(0);
    expect(run.stderr).toContain("carries no sample region");
    expect(run.calls).toHaveLength(1);
    expect(archive([], { SAMPLE: "0" }).code).toBe(0);
    const mac = archive(["--platform", "both", "--upload"], { ...asc, MARKETING_VERSION: "0.2.1", NO_SAMPLE_IN: "TalusMac" });
    expect(mac.code).not.toBe(0);
    expect(mac.stderr).toContain("carries no sample region");
    expect(archive(["--platform", "both", "--upload"], { ...asc, MARKETING_VERSION: "0.2.1" }).code).toBe(0);
  });

  test("stops before the export when the archive holds another version", () => {
    const wrong = archive([], { EXPECTED_VERSION: "0.2.1", ARCHIVED: "0.0.0" });
    expect(wrong.code).not.toBe(0);
    expect(wrong.stderr).toContain("The archive says 0.0.0, but the expected version is 0.2.1");
    expect(wrong.calls).toHaveLength(1);
    const right = archive([], { EXPECTED_VERSION: "0.2.1", ARCHIVED: "0.2.1" });
    expect(right.code).toBe(0);
    expect(right.calls).toHaveLength(2);
  });

  test("archives both platforms with the same build number", () => {
    const run = archive(["--platform", "both"], { ...asc, CURRENT_PROJECT_VERSION: "7" });
    expect(run.code).toBe(0);
    const archives = run.calls.filter((call) => call.startsWith("archive"));
    expect(archives.map((call) => /-scheme (\w+)/.exec(call)?.[1])).toEqual(["TalusIOS", "TalusMac"]);
    expect(archives.every((call) => call.includes("CURRENT_PROJECT_VERSION=7"))).toBe(true);
  });

  test("generates without CarPlay unless ENABLE_CARPLAY=1", () => {
    for (const [env, flag] of [[{}, "0"], [{ ENABLE_CARPLAY: "" }, "0"], [{ ENABLE_CARPLAY: "1" }, "1"]] as const) {
      expect(archive(["--dry-run"], env).stdout).toContain(`  ENABLE_CARPLAY=${flag}\n`);
      expect(archive(["--archive-only"], env).code).toBe(0);
      expect(readFileSync(generated, "utf8")).toBe(flag);
    }
  });

  test("rejects invalid input before running xcodebuild", () => {
    const cases: Array<[string[], Record<string, string>, RegExp]> = [
      [[], { CURRENT_PROJECT_VERSION: "2-beta" }, /CURRENT_PROJECT_VERSION/],
      [[], { MARKETING_VERSION: "0.2.0-rc.1" }, /MARKETING_VERSION/],
      [[], { ASC_KEY_ID: "KEYID" }, /must all be provided together/],
      [["--upload", "--archive-only"], {}, /cannot be combined/],
      [["--upload"], { MARKETING_VERSION: "0.0.0" }, /Check out a version tag/],
      [["--unsigned-archive"], { ENABLE_CARPLAY: "1" }, /needs a signed archive/],
      [[], { ENABLE_CARPLAY: "yes" }, /ENABLE_CARPLAY must be 0 or 1/],
    ];
    for (const [args, env, message] of cases) {
      const run = archive(args, env);
      expect(run.code).not.toBe(0);
      expect(run.stderr).toMatch(message);
      expect(run.calls).toEqual([]);
    }
  });
});
