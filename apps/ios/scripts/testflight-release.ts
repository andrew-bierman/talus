#!/usr/bin/env bun
// Decides whether the TestFlight workflow can upload and which build number it uses.
//
// Build number: <CURRENT_PROJECT_VERSION in project.yml>.<run number>.<run attempt>
//   project.yml "2", run 37, attempt 1  ->  2.37.1
// Every part only grows, so each upload is above the committed value and above
// the previous run, and a re-run differs from the attempt before it. Nothing is
// committed back to main.
import { appendFileSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const REQUIRED_SECRETS = ["APPLE_TEAM_ID", "ASC_KEY_ID", "ASC_ISSUER_ID", "ASC_KEY_P8"] as const;

// App Store Connect rejects CFBundleVersion strings longer than this.
const MAX_BUILD_NUMBER_LENGTH = 18;

export function missingSecrets(env: Readonly<Record<string, string | undefined>>): string[] {
  return REQUIRED_SECRETS.filter((name) => !(env[name] ?? "").trim());
}

export function projectBuildNumber(projectYml: string): string {
  const match = /^[ \t]*CURRENT_PROJECT_VERSION:[ \t]*["']?([^"'\s#]+)["']?[ \t]*(?:#.*)?$/m.exec(projectYml);
  if (!match?.[1]) {
    throw new Error("Could not locate CURRENT_PROJECT_VERSION in apps/ios/project.yml.");
  }
  return match[1];
}

function positiveInteger(label: string, raw: string): string {
  if (!/^[1-9]\d*$/.test(raw)) {
    throw new Error(`${label} must be a positive integer without leading zeros, got "${raw}".`);
  }
  return raw;
}

export function testflightBuildNumber(base: string, runNumber: string, runAttempt: string): string {
  const build = [
    positiveInteger("CURRENT_PROJECT_VERSION", base),
    positiveInteger("GITHUB_RUN_NUMBER", runNumber),
    positiveInteger("GITHUB_RUN_ATTEMPT", runAttempt),
  ].join(".");
  if (build.length > MAX_BUILD_NUMBER_LENGTH) {
    throw new Error(`Build number ${build} is longer than ${MAX_BUILD_NUMBER_LENGTH} characters.`);
  }
  return build;
}

function emit(fileVariable: string, text: string): void {
  const file = process.env[fileVariable];
  if (file) appendFileSync(file, `${text}\n`, "utf8");
}

function preflight(): void {
  const missing = missingSecrets(process.env);
  if (missing.length > 0) {
    // Names only: values never reach the log.
    const level = missing.length === REQUIRED_SECRETS.length ? "notice" : "warning";
    const message = `No TestFlight build was uploaded. Missing repository secrets: ${missing.join(", ")}. See apps/ios/STORE.md.`;
    console.log(`::${level} title=TestFlight upload skipped::${message}`);
    emit("GITHUB_STEP_SUMMARY", `### TestFlight upload skipped\n\n${message}`);
    emit("GITHUB_OUTPUT", "configured=false");
    return;
  }
  emit("GITHUB_OUTPUT", "configured=true");
  console.log("TestFlight secrets are configured.");
}

function buildNumber(): void {
  const projectYml = readFileSync(join(resolve(import.meta.dir, ".."), "project.yml"), "utf8");
  const build = testflightBuildNumber(
    projectBuildNumber(projectYml),
    process.env.GITHUB_RUN_NUMBER ?? "",
    process.env.GITHUB_RUN_ATTEMPT ?? "",
  );
  emit("GITHUB_OUTPUT", `build_number=${build}`);
  console.log(`TestFlight build number: ${build}`);
}

if (import.meta.main) {
  try {
    const command = process.argv[2];
    if (command === "preflight") preflight();
    else if (command === "build-number") buildNumber();
    else throw new Error("Usage: bun apps/ios/scripts/testflight-release.ts <preflight|build-number>");
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
