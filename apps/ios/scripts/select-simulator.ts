#!/usr/bin/env bun
// Prints the UDID of an installed simulator the selected Xcode can test on:
// an iPhone by default, or an Apple Watch with the argument "watch".
//
// Runner images change their device lists, so nothing here names a required
// model. Runtimes newer than the SDK are ignored because xcodebuild cannot
// target them. Foldable iPhones (iPhone Duo) are used only when nothing else
// is installed: the UI tests expect the compact phone layout.
import { spawnSync } from "node:child_process";

export interface SimulatorChoice {
  udid: string;
  name: string;
  runtime: string;
}

interface SimctlDevice {
  udid: string;
  name: string;
  isAvailable?: boolean;
}

export interface SimctlDevices {
  devices: Record<string, SimctlDevice[] | undefined>;
}

function versionKey(major: string, minor: string): number {
  return Number(major) * 1000 + Number(minor);
}

export type SimulatorKind = "iphone" | "watch";

const KINDS = {
  iphone: { platform: "iOS", device: "iPhone", sdk: "iphonesimulator" },
  watch: { platform: "watchOS", device: "Apple Watch", sdk: "watchsimulator" },
} as const;

function modelRank(name: string): number {
  if (/^Apple Watch Series \d+/.test(name)) return 0;
  if (/^iPhone \d+$/.test(name)) return 0;
  if (/\bDuo\b/i.test(name)) return 2;
  return 1;
}

export function chooseSimulator(list: SimctlDevices, sdkVersion: string, kind: SimulatorKind = "iphone"): SimulatorChoice {
  const { platform, device: family } = KINDS[kind];
  const sdk = /^(\d+)\.(\d+)/.exec(sdkVersion.trim());
  if (!sdk?.[1] || !sdk[2]) throw new Error(`Unrecognized ${family} Simulator SDK version "${sdkVersion}".`);
  const newest = versionKey(sdk[1], sdk[2]);

  const candidates: Array<SimulatorChoice & { version: number; rank: number }> = [];
  for (const [runtime, devices] of Object.entries(list.devices)) {
    const id = /\.(\w+)-(\d+)-(\d+)(?:-\d+)?$/.exec(runtime);
    if (id?.[1] !== platform || !id[2] || !id[3]) continue;
    const version = versionKey(id[2], id[3]);
    if (version > newest) continue;
    for (const device of devices ?? []) {
      if (device.isAvailable === false || !device.name.startsWith(family)) continue;
      candidates.push({
        udid: device.udid,
        name: device.name,
        runtime: `${platform} ${id[2]}.${id[3]}`,
        version,
        rank: modelRank(device.name),
      });
    }
  }
  const foldable = (rank: number): number => (rank === 2 ? 1 : 0);
  candidates.sort(
    (a, b) =>
      foldable(a.rank) - foldable(b.rank) ||
      b.version - a.version ||
      a.rank - b.rank ||
      b.name.localeCompare(a.name, "en", { numeric: true }) ||
      a.udid.localeCompare(b.udid),
  );
  const best = candidates[0];
  if (!best) throw new Error(`No available ${family} simulator with ${platform} ${sdkVersion.trim()} or older is installed.`);
  return { udid: best.udid, name: best.name, runtime: best.runtime };
}

function xcrun(args: string[]): string {
  const run = spawnSync("xcrun", args, { encoding: "utf8" });
  if (run.status !== 0) {
    throw new Error(`xcrun ${args.join(" ")} failed: ${run.error?.message ?? run.stderr}`);
  }
  return run.stdout;
}

if (import.meta.main) {
  try {
    const kind = process.argv[2] ?? "iphone";
    if (kind !== "iphone" && kind !== "watch") throw new Error(`Unknown simulator kind "${kind}"; use iphone or watch.`);
    const sdk = xcrun(["--sdk", KINDS[kind].sdk, "--show-sdk-version"]);
    const list = JSON.parse(xcrun(["simctl", "list", "devices", "available", "-j"])) as SimctlDevices;
    const choice = chooseSimulator(list, sdk, kind);
    console.error(`Using ${choice.name}, ${choice.runtime} (${choice.udid})`);
    console.log(choice.udid);
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
