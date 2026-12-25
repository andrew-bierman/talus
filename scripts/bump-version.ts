import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

const IOS_MARKETING_VERSION_RE =
  /^([ \t]*MARKETING_VERSION:[ \t]*)(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^\s#\r\n]+))([ \t]*(?:#[^\r\n]*)?)$/gm;

const ANDROID_VERSION_NAME_RE =
  /^([ \t]*versionName[ \t]*=[ \t]*)"([^"\r\n]*)"([ \t]*(?:\/\/[^\r\n]*)?)$/gm;

const GO_VERSION_RE =
  /^([ \t]*var[ \t]+Version[ \t]*=[ \t]*)"([^"\r\n]*)"([ \t]*(?:\/\/[^\r\n]*)?)$/gm;

const IOS_STORE_VERSION_RE = /^(\| Marketing Version \| )`([^`\r\n]*)`( \|.*)$/gm;

const ANDROID_STORE_VERSION_RE = /^(\| `versionName` \| )`([^`\r\n]*)`( \|.*)$/gm;

export interface BumpFileChange {
  relativePath: string;
  previous: string;
  next: string;
  changed: boolean;
}

export interface BumpResult {
  version: string;
  dryRun: boolean;
  changes: BumpFileChange[];
}

export interface ParsedBumpArgs {
  version: string;
  dryRun: boolean;
  rootDir: string;
  help: boolean;
}

export function normalizeSemver(raw: string): string {
  const trimmed = raw.trim().replace(/^v(?=\d)/, "");
  if (!SEMVER_RE.test(trimmed)) {
    throw new Error(
      `Invalid semantic version "${raw}". Expected SemVer 2.0.0 format (for example: 0.1.1 or 0.2.0-rc.1).`,
    );
  }
  return trimmed;
}

export function parseBumpArgs(
  argv: readonly string[],
  defaultRoot = resolve(import.meta.dir, ".."),
): ParsedBumpArgs {
  let dryRun = false;
  let help = false;
  let rootDir = defaultRoot;
  let versionArg = "";

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--dry-run" || arg === "-n") {
      dryRun = true;
    } else if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--root") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("Flag --root requires a directory path.");
      }
      rootDir = resolve(next);
      i++;
    } else if (arg.startsWith("--root=")) {
      const val = arg.slice("--root=".length).trim();
      if (!val) throw new Error("Flag --root requires a directory path.");
      rootDir = resolve(val);
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option "${arg}". Usage: bun scripts/bump-version.ts [--dry-run] <version>`);
    } else if (!versionArg) {
      versionArg = arg;
    } else {
      throw new Error(`Unexpected extra argument "${arg}". Usage: bun scripts/bump-version.ts [--dry-run] <version>`);
    }
  }

  if (help) {
    return { version: "", dryRun, rootDir, help: true };
  }
  if (!versionArg) {
    throw new Error("Missing target version. Usage: bun scripts/bump-version.ts [--dry-run] <version>");
  }
  return {
    version: normalizeSemver(versionArg),
    dryRun,
    rootDir,
    help: false,
  };
}

function updatePackageJsonContent(raw: string, nextVersion: string): { updated: string; previous: string } {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>;
  } catch (err) {
    throw new Error(`Failed to parse package.json: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("package.json root must be a JSON object.");
  }

  const previous = typeof parsed.version === "string" ? parsed.version : "(unset)";
  const ordered: Record<string, unknown> = {};
  let inserted = false;
  for (const [key, value] of Object.entries(parsed)) {
    if (key === "version") {
      ordered.version = nextVersion;
      inserted = true;
      continue;
    }
    ordered[key] = value;
    if (key === "name" && !("version" in parsed) && !inserted) {
      ordered.version = nextVersion;
      inserted = true;
    }
  }
  if (!inserted) {
    ordered.version = nextVersion;
  }

  const updated = `${JSON.stringify(ordered, null, 2)}\n`;
  return { updated, previous };
}

function updateIosProjectYmlContent(raw: string, nextVersion: string): { updated: string; previous: string } {
  let matchCount = 0;
  let previous = "";
  const updated = raw.replace(
    IOS_MARKETING_VERSION_RE,
    (_full, prefix: string, dq?: string, sq?: string, bare?: string, suffix = "") => {
      matchCount++;
      if (matchCount === 1) {
        previous = dq ?? sq ?? bare ?? "";
      }
      return `${prefix}"${nextVersion}"${suffix}`;
    },
  );
  if (matchCount === 0) {
    throw new Error("Could not locate MARKETING_VERSION in apps/ios/project.yml.");
  }
  return { updated, previous };
}

function updateQuotedVersionContent(
  raw: string,
  nextVersion: string,
  pattern: RegExp,
  notFoundMessage: string,
  quote = '"',
): { updated: string; previous: string } {
  let matchCount = 0;
  let previous = "";
  const updated = raw.replace(
    pattern,
    (_full, prefix: string, current: string, suffix = "") => {
      matchCount++;
      if (matchCount === 1) {
        previous = current;
      }
      return `${prefix}${quote}${nextVersion}${quote}${suffix}`;
    },
  );
  if (matchCount === 0) {
    throw new Error(notFoundMessage);
  }
  return { updated, previous };
}

function updateAndroidGradleContent(raw: string, nextVersion: string): { updated: string; previous: string } {
  return updateQuotedVersionContent(
    raw,
    nextVersion,
    ANDROID_VERSION_NAME_RE,
    'Could not locate versionName = "..." in apps/android/app/build.gradle.kts.',
  );
}

function updateGoVersionContent(raw: string, nextVersion: string): { updated: string; previous: string } {
  return updateQuotedVersionContent(
    raw,
    nextVersion,
    GO_VERSION_RE,
    'Could not locate var Version = "..." in internal/server/version.go.',
  );
}

function updateIosStoreContent(raw: string, nextVersion: string): { updated: string; previous: string } {
  return updateQuotedVersionContent(
    raw,
    nextVersion,
    IOS_STORE_VERSION_RE,
    "Could not locate the Marketing Version row in apps/ios/STORE.md.",
    "`",
  );
}

function updateAndroidStoreContent(raw: string, nextVersion: string): { updated: string; previous: string } {
  return updateQuotedVersionContent(
    raw,
    nextVersion,
    ANDROID_STORE_VERSION_RE,
    "Could not locate the versionName row in apps/android/STORE.md.",
    "`",
  );
}

export function bumpRepositoryVersion(opts: {
  rootDir: string;
  version: string;
  dryRun?: boolean;
}): BumpResult {
  const version = normalizeSemver(opts.version);
  const dryRun = Boolean(opts.dryRun);

  const targets: Array<{
    relativePath: string;
    transform: (raw: string, nextVersion: string) => { updated: string; previous: string };
  }> = [
    { relativePath: "package.json", transform: updatePackageJsonContent },
    { relativePath: "internal/server/version.go", transform: updateGoVersionContent },
    { relativePath: "apps/ios/project.yml", transform: updateIosProjectYmlContent },
    { relativePath: "apps/android/app/build.gradle.kts", transform: updateAndroidGradleContent },
    { relativePath: "apps/ios/STORE.md", transform: updateIosStoreContent },
    { relativePath: "apps/android/STORE.md", transform: updateAndroidStoreContent },
  ];

  // Validate and compute all replacements in memory before touching disk so failures are atomic.
  const prepared: Array<{
    absPath: string;
    relativePath: string;
    previous: string;
    originalContent: string;
    updatedContent: string;
  }> = [];

  for (const target of targets) {
    const absPath = join(opts.rootDir, target.relativePath);
    if (!existsSync(absPath)) {
      throw new Error(`Missing version target file: ${target.relativePath}`);
    }
    const originalContent = readFileSync(absPath, "utf8");
    const { updated, previous } = target.transform(originalContent, version);
    prepared.push({
      absPath,
      relativePath: target.relativePath,
      previous,
      originalContent,
      updatedContent: updated,
    });
  }

  const changes: BumpFileChange[] = [];
  for (const item of prepared) {
    const changed = item.originalContent !== item.updatedContent;
    if (!dryRun && changed) {
      writeFileSync(item.absPath, item.updatedContent, "utf8");
    }
    changes.push({
      relativePath: item.relativePath,
      previous: item.previous,
      next: version,
      changed,
    });
  }

  return { version, dryRun, changes };
}

function printUsage(): void {
  console.log("Usage: bun scripts/bump-version.ts [--dry-run] [--root <dir>] <semver>");
  console.log("");
  console.log("Updates Talus release versions across:");
  console.log("  - package.json (version)");
  console.log("  - internal/server/version.go (Version)");
  console.log("  - apps/ios/project.yml (MARKETING_VERSION)");
  console.log("  - apps/android/app/build.gradle.kts (versionName)");
  console.log("  - apps/ios/STORE.md and apps/android/STORE.md (version rows)");
}

if (import.meta.main) {
  try {
    const parsed = parseBumpArgs(process.argv.slice(2));
    if (parsed.help) {
      printUsage();
      process.exit(0);
    }
    const result = bumpRepositoryVersion({
      rootDir: parsed.rootDir,
      version: parsed.version,
      dryRun: parsed.dryRun,
    });
    const modePrefix = result.dryRun ? "[dry-run] " : "";
    console.log(`${modePrefix}Talus version -> ${result.version}`);
    for (const change of result.changes) {
      const status = change.changed ? `${change.previous} -> ${change.next}` : `unchanged (${change.next})`;
      console.log(`  ${modePrefix}${change.relativePath}: ${status}`);
    }
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
