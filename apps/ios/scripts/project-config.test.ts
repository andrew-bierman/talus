import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const IOS = resolve(import.meta.dir, "..");

type Yaml = string | number | boolean | null | Yaml[] | { [key: string]: Yaml };
type Mapping = { [key: string]: Yaml };

const isMapping = (value: Yaml | undefined): value is Mapping =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const load = (name: string): Mapping => Bun.YAML.parse(readFileSync(join(IOS, name), "utf8")) as Mapping;

/** XcodeGen's rule: the including file wins, mappings merge and lists append. */
function mergeOnto(base: Mapping, top: Mapping): Mapping {
  const merged: Mapping = { ...base };
  for (const [key, value] of Object.entries(top)) {
    const under = merged[key];
    if (isMapping(value) && isMapping(under)) merged[key] = mergeOnto(under, value);
    else if (Array.isArray(value) && Array.isArray(under)) merged[key] = [...under, ...value];
    else merged[key] = value;
  }
  return merged;
}

function at(root: Yaml, ...path: string[]): Yaml | undefined {
  let value: Yaml | undefined = root;
  for (const key of path) value = isMapping(value) ? value[key] : undefined;
  return value;
}

const off = load("project.yml");
const on = mergeOnto(load("carplay.yml"), off);
const setting = (project: Mapping, target: string, name: string) => at(project, "targets", target, "settings", "base", name);
const info = (project: Mapping, target: string, name: string) => at(project, "targets", target, "info", "properties", name);

describe("Files and background use", () => {
  test("only the iPhone app may use the location in the background", () => {
    expect(info(off, "TalusIOS", "UIBackgroundModes")).toEqual(["location"]);
    expect(info(off, "TalusMac", "UIBackgroundModes")).toBeUndefined();
    expect(info(off, "TalusWatch", "UIBackgroundModes")).toBeUndefined();
  });

  test("the phone and the Mac open GPX files, which the Mac sandbox may read", () => {
    for (const target of ["TalusIOS", "TalusMac"]) {
      expect(JSON.stringify(info(off, target, "CFBundleDocumentTypes") ?? null)).toContain("com.topografix.gpx");
      expect(JSON.stringify(info(off, target, "UTImportedTypeDeclarations") ?? null)).toContain('"gpx"');
    }
    const entitlements = readFileSync(join(IOS, "AppHost/TalusMac.entitlements"), "utf8");
    expect(entitlements).toMatch(/files\.user-selected\.read-write<\/key>\s*<true\/>/);
  });
});

describe("CarPlay flag", () => {
  test("off: nothing about CarPlay reaches the project", () => {
    expect(off.include).toEqual([{ path: "carplay.yml", enable: "${ENABLE_CARPLAY}" }]);
    const { include: _include, ...rest } = off;
    const text = JSON.stringify(rest).replaceAll("scripts/check-carplay-flag.sh", "").replaceAll('"TalusCarPlay.entitlements"', "");
    expect(text).not.toMatch(/carplay|CPTemplate/i);
    expect(setting(off, "TalusIOS", "CODE_SIGN_ENTITLEMENTS")).toBeUndefined();
  });

  test("on: sources, scene, multiple scenes and entitlement all arrive", () => {
    expect(at(on, "targets", "TalusIOS", "sources")).toContainEqual({ path: "CarPlay" });
    expect(info(on, "TalusIOS", "UIApplicationSceneManifest")).toEqual({
      UIApplicationSupportsMultipleScenes: true,
      UISceneConfigurations: {
        CPTemplateApplicationSceneSessionRoleApplication: [
          {
            UISceneConfigurationName: "Talus CarPlay",
            UISceneClassName: "CPTemplateApplicationScene",
            UISceneDelegateClassName: "$(PRODUCT_MODULE_NAME).CarPlaySceneDelegate",
          },
        ],
      },
    });
    const entitlements = readFileSync(join(IOS, String(setting(on, "TalusIOS", "CODE_SIGN_ENTITLEMENTS"))), "utf8");
    expect(entitlements.match(/<key>[^<]+<\/key>\s*<true\/>/g)).toEqual([
      "<key>com.apple.developer.carplay-driving-task</key>\n\t<true/>",
    ]);
    for (const target of ["TalusMac", "TalusWatch"]) {
      expect(at(on, "targets", target)).toEqual(at(off, "targets", target) as Yaml);
    }
  });

  test("generation stops for values XcodeGen would guess at", () => {
    expect(at(off, "options", "preGenCommand")).toBe("bash scripts/check-carplay-flag.sh");
    const check = (flag?: string) =>
      Bun.spawnSync(["/bin/bash", join(IOS, "scripts/check-carplay-flag.sh")], {
        env: { PATH: process.env.PATH ?? "", ...(flag === undefined ? {} : { ENABLE_CARPLAY: flag }) },
        stderr: "pipe",
      }).exitCode;
    for (const flag of [undefined, "", "0", "1"]) expect(check(flag)).toBe(0);
    for (const flag of ["2", "01", "yes", "true", "on", "false", " 1"]) expect(check(flag)).not.toBe(0);
  });
});

describe("watch app", () => {
  const appId = String(at(off, "settings", "base", "PRODUCT_BUNDLE_IDENTIFIER"));

  test("is embedded in the iPhone app only", () => {
    const embedding = ["TalusIOS", "TalusMac"].filter((target) =>
      (at(off, "targets", target, "dependencies") as Mapping[]).some((d) => d.target === "TalusWatch" && d.embed !== false),
    );
    expect(embedding).toEqual(["TalusIOS"]);
  });

  test("meets the rules App Store Connect checks on nested apps", () => {
    expect(String(setting(off, "TalusWatch", "PRODUCT_BUNDLE_IDENTIFIER"))).toStartWith(`${appId}.`);
    expect(info(off, "TalusWatch", "WKCompanionAppBundleIdentifier")).toBe(appId);
    expect(info(off, "TalusWatch", "WKApplication")).toBe(true);
    // Bun's YAML 1.2 keeps YES as text; XcodeGen's YAML 1.1 reads a boolean.
    expect(setting(off, "TalusWatch", "SKIP_INSTALL")).toBe("YES");
    for (const key of ["CFBundleShortVersionString", "CFBundleVersion", "ITSAppUsesNonExemptEncryption"]) {
      expect(info(off, "TalusWatch", key)).toEqual(info(off, "TalusIOS", key) as Yaml);
    }
    for (const name of ["MARKETING_VERSION", "CURRENT_PROJECT_VERSION"]) {
      expect(setting(off, "TalusWatch", name)).toBeUndefined();
    }
  });
});
