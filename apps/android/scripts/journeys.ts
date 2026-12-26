#!/usr/bin/env bun
// Drives the real Android app on an emulator against a real `talus serve`, the way a person would: it finds
// controls in the accessibility tree, taps them and moves the emulator's GPS. Every wait is for a state.
//
//   bun apps/android/scripts/journeys.ts [--avd talus] [--boot-timeout 180] [--output <dir>] [--only <name>]
//                                        [--pack <dir>] [--library <dir>] [--apk <file>]
//
// Needs ANDROID_HOME, KVM, a debug APK and the Leadville trip pack (scripts/leadville-trip-pack.sh).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  cleanupHarness,
  ensureTalusBinary,
  makeWorkDir,
  REPO_ROOT,
  spawnTalusServe,
  type TalusProcess,
} from "../../../tests/e2e/harness";

const { values: options } = parseArgs({
  options: {
    avd: { type: "string", default: "talus" },
    "boot-timeout": { type: "string", default: "180" },
    output: { type: "string", default: join(homedir(), ".cache/talus-android-journeys") },
    only: { type: "string" },
    pack: { type: "string", default: join(REPO_ROOT, "reference-data/pilot/leadville-trip") },
    library: { type: "string", default: join(REPO_ROOT, "reference-data/pilot/library") },
    apk: { type: "string", default: join(REPO_ROOT, "apps/android/app/build/outputs/apk/debug/app-debug.apk") },
  },
});

const APP = "com.biermancollective.talus.app";
const ACTIVITY = `${APP}/dev.talus.mobile.MainActivity`;
const EMULATOR_SH = join(import.meta.dir, "lib/emulator.sh");
const sdk = process.env.ANDROID_HOME ?? "";
const adbPath = join(sdk, "platform-tools/adb");
const output = resolve(options.output);
const longitude = -106.29;
let serial = "";

interface Place {
  lat: number;
  lon: number;
}

interface UiNode {
  text: string;
  description: string;
  enabled: boolean;
  isFocusedField: boolean;
  x: number;
  y: number;
}

async function run(cmd: string[], timeoutMs = 60_000): Promise<string> {
  const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe", timeout: timeoutMs });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`${cmd.join(" ")} exited ${code}: ${out}${err}`);
  return out.replaceAll("\r", "");
}

const adb = (...args: string[]): Promise<string> => run([adbPath, "-s", serial, ...args], 180_000);
const shell = (command: string): Promise<string> => adb("shell", command);
const inApp = (command: string): Promise<string> => shell(`run-as ${APP} sh -c '${command}'`);

async function waitFor<T>(what: string, probe: () => Promise<T | undefined | false>, seconds = 45): Promise<T> {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    const found = await probe();
    if (found !== undefined && found !== false) return found;
    await Bun.sleep(400);
  }
  throw new Error(`Timed out after ${seconds} s waiting for ${what}`);
}

function unescapeXml(value: string): string {
  return value
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

/**
 * What is on the screen now, or nothing while the screen is still moving. A slow machine can make Android's own System
 * UI stop responding, and its dialog covers the app. Only that dialog is answered: one about Talus is a failure.
 */
async function screen(): Promise<UiNode[]> {
  const nodes = await dumpScreen();
  if (!nodes.some(says("System UI isn't responding"))) return nodes;
  const wait = nodes.find(says("Wait"));
  if (wait) await shell(`input tap ${wait.x} ${wait.y}`);
  return [];
}

async function dumpScreen(): Promise<UiNode[]> {
  const xml = await adb("exec-out", "uiautomator", "dump", "/dev/tty").catch(() => "");
  return [...xml.matchAll(/<node ([^>]*)>/g)].map(([, attributes = ""]) => {
    const read = (name: string): string => unescapeXml(new RegExp(`(?:^| )${name}="([^"]*)"`).exec(attributes)?.[1] ?? "");
    const [left = 0, top = 0, right = 0, bottom = 0] = [...read("bounds").matchAll(/\d+/g)].map(Number);
    return {
      text: read("text"),
      description: read("content-desc"),
      enabled: read("enabled") === "true",
      isFocusedField: read("focused") === "true" && read("class") === "android.widget.EditText",
      x: Math.round((left + right) / 2),
      y: Math.round((top + bottom) / 2),
    };
  });
}

const says = (label: string | RegExp) => (node: UiNode): boolean =>
  [node.text, node.description].some(value => (typeof label === "string" ? value === label : label.test(value)));

const see = (label: string | RegExp, seconds?: number): Promise<UiNode> =>
  waitFor(`"${label}" on the screen`, async () => (await screen()).find(says(label)), seconds);

async function tap(label: string | RegExp, seconds?: number): Promise<void> {
  const node = await waitFor(
    `"${label}" to tap`,
    async () => (await screen()).find(item => item.enabled && says(label)(item)),
    seconds,
  );
  await shell(`input tap ${node.x} ${node.y}`);
}

async function type(field: string, value: string): Promise<void> {
  await tap(field);
  // Like a person, wait for the keyboard. Letters sent while it opens can move the focus and get lost.
  await waitFor(`the keyboard for ${field}`, async () => {
    const isOpen = (await shell("dumpsys input_method")).includes("mInputShown=true");
    return isOpen && (await screen()).some(node => node.isFocusedField);
  });
  await shell(`input text '${value}'`);
  await waitFor(`"${value}" in ${field}`, async () => (await screen()).some(node => node.text === value));
  await shell("input keyevent KEYCODE_ENTER");
}

const proofLog = (): Promise<string> => adb("logcat", "-d", "-s", "TalusProof:V");

const logged = (pattern: RegExp, seconds?: number): Promise<string> =>
  waitFor(`${pattern} in the log`, async () => pattern.exec(await proofLog())?.[0], seconds);

async function open(...extras: string[]): Promise<void> {
  await adb("logcat", "-c");
  await adb("shell", "am", "start", "-W", "-n", ACTIVITY, ...extras);
}

const kill = (): Promise<string> => shell(`am force-stop ${APP}`);

async function moveTo(place: Place): Promise<void> {
  const answer = await adb("emu", "geo", "fix", String(place.lon), String(place.lat), "3094");
  assert.match(answer, /OK/, "the emulator refused a GPS fix");
}

/** Moves and waits until the app shows the new position, which its bottom bar gives to four decimals. */
async function standAt(place: Place): Promise<void> {
  await moveTo(place);
  await see(new RegExp(place.lat.toFixed(4)));
}

async function journalPoints(): Promise<Place[]> {
  const lines = await inApp("cat files/tracks/.recording-*.jsonl").catch(() => "");
  return lines
    .split("\n")
    .filter(line => line.includes('"lat"') && line.endsWith("}"))
    .map(line => JSON.parse(line) as Place);
}

/** Records one point per place. Works with the screen off, because it watches the journal on disk. */
async function recordAlong(places: Place[]): Promise<void> {
  for (const place of places) {
    await moveTo(place);
    await waitFor(`the point at ${place.lat}`, async () => (await journalPoints()).some(point => near(point, place)));
  }
}

const near = (a: Place, b: Place): boolean => Math.abs(a.lat - b.lat) < 0.00005 && Math.abs(a.lon - b.lon) < 0.00005;

const northFrom = (lat: number, count: number, step = 0.0005): Place[] =>
  Array.from({ length: count }, (_, index) => ({ lat: Number((lat + index * step).toFixed(6)), lon: longitude }));

async function savedTracks(): Promise<{ name: string; points: Place[] }[]> {
  const files = (await inApp("ls files/tracks").catch(() => "")).split("\n").filter(name => name.endsWith(".gpx"));
  return Promise.all(
    files.map(async file => {
      const xml = await inApp(`cat "files/tracks/${file}"`);
      return {
        name: unescapeXml(/<trk>\s*<name>([^<]*)<\/name>/.exec(xml)?.[1] ?? ""),
        points: [...xml.matchAll(/<trkpt lat="([^"]+)" lon="([^"]+)"/g)].map(([, lat, lon]) => ({
          lat: Number(lat),
          lon: Number(lon),
        })),
      };
    }),
  );
}

let rig: TalusProcess | undefined;

async function startRig(): Promise<TalusProcess> {
  if (rig) return rig;
  rig = await spawnTalusServe({
    talusBin: ensureTalusBinary(),
    libraryDir: resolve(options.library),
    packDir: resolve(options.pack),
    stateDir: join(makeWorkDir("journeys-"), "state"),
  });
  const port = new URL(rig.origin).port;
  await adb("reverse", `tcp:${port}`, `tcp:${port}`);
  return rig;
}

/** A clean app that may use location, online. */
async function reset(): Promise<void> {
  await shell("cmd connectivity airplane-mode disable; svc wifi enable; svc data enable");
  await shell("input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard");
  await shell(`pm clear ${APP}`);
  for (const permission of ["ACCESS_FINE_LOCATION", "ACCESS_COARSE_LOCATION", "POST_NOTIFICATIONS"]) {
    await shell(`pm grant ${APP} android.permission.${permission}`);
  }
  await startRig();
}

async function installPack(): Promise<void> {
  const { origin } = await startRig();
  await open("--es", "manifest_url", `${origin}/trip-pack/manifest.json`, "--ez", "auto_download", "true");
  await logged(/pack_installed id=\S+ sha256_verified=true/, 240);
  await see("Tracks (0)");
}

/** Stops the rig, turns every radio off and checks that neither is left. */
async function goOffline(): Promise<void> {
  const { origin } = await startRig();
  await rig?.stop();
  rig = undefined;
  await shell("cmd connectivity airplane-mode enable; svc wifi disable; svc data disable");
  assert.equal((await shell("settings get global airplane_mode_on")).trim(), "1");
  await assert.rejects(fetch(`${origin}/health`), "the rig still answers");
}

/** Shows a GPX file in the phone's Downloads and opens it the way a file app does. */
async function openGpxFromDownloads(xml: string): Promise<void> {
  const local = join(makeWorkDir("gpx-"), "to-the-lake.gpx");
  writeFileSync(local, xml);
  await adb("push", local, "/sdcard/Download/to-the-lake.gpx");
  const uri = await waitFor("the file in the media store", async () => {
    await shell("content call --uri content://media --method scan_volume --arg external_primary").catch(() => "");
    const rows = await shell(
      `content query --uri content://media/external/file --projection _id --where "_display_name='to-the-lake.gpx'"`,
    );
    const id = /_id=(\d+)/.exec(rows)?.[1];
    return id && `content://media/external/file/${id}`;
  });
  await shell(`am start -W -a android.intent.action.VIEW -t application/gpx+xml --grant-read-uri-permission -d ${uri} ${APP}`);
}

const journeys: Record<string, () => Promise<void>> = {
  async "download, search and pin"() {
    await open();
    await type("Trip pack manifest or rig URL", (await startRig()).origin);
    await tap("Download trip pack");
    await logged(/pack_installed id=\S+ sha256_verified=true/, 240);
    await logged(/map_rendered fully=true pack_features=[1-9]/, 120);

    await type("Find a place", "Leadville");
    await tap("Pin Leadville as waypoint");
    await tap("Save Waypoint");
    await see("Waypoints (1)");

    await kill();
    await open();
    await tap("Waypoints (1)");
    await see("Delete waypoint Leadville");
  },

  async "record with the screen off"() {
    await installPack();
    const before = northFrom(39.25, 4);
    const locked = northFrom(39.26, 6);
    const after = northFrom(39.27, 3);
    await standAt(before[0]!);
    await tap("Record track");
    await recordAlong(before);

    await shell("input keyevent KEYCODE_SLEEP");
    await waitFor("the screen to go off", async () => /mWakefulness=(Asleep|Dozing)/.test(await shell("dumpsys power")));
    await recordAlong(locked);
    assert.match(await shell("dumpsys power"), /mWakefulness=(Asleep|Dozing)/, "the screen came on by itself");

    await shell("input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard");
    await recordAlong(after);
    await tap("Stop & save GPX");
    const track = await waitFor("the saved track", async () => (await savedTracks())[0]);
    for (const place of [...before, ...locked, ...after]) {
      assert.ok(track.points.some(point => near(point, place)), `the track misses ${place.lat}`);
    }
  },

  async "recover a killed recording"() {
    await installPack();
    const places = northFrom(39.25, 50);
    await standAt(places[0]!);
    await tap("Record track");
    await recordAlong(places);
    const recorded = await journalPoints();
    assert.equal(recorded.length, 50);

    await kill();
    await open();
    const notice = await see(/^Recording was cut off after .+ It is saved as “.+”\.$/);
    const [track, ...others] = await savedTracks();
    assert.equal(others.length, 0);
    assert.ok(track && notice.text.includes(`“${track.name}”`), `the notice names another track: ${notice.text}`);
    assert.equal(track.points.length, 50);
    await tap("Tracks (1)");
    await see(/^50 pts · /);

    await kill();
    await open();
    await see("Tracks (1)");
    assert.ok(!(await screen()).some(says(/^Recording was cut off/)), "the notice came back");
  },

  async "follow an imported line offline"() {
    await installPack();
    await goOffline();
    const line = northFrom(39.25, 21, 0.001);
    const point = (place: Place): string => `<trkpt lat="${place.lat}" lon="${place.lon}"/>`;
    await openGpxFromDownloads(
      `<?xml version="1.0" encoding="UTF-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="Talus">
  <wpt lat="39.27" lon="${longitude}"><name>Destination</name></wpt>
  <trk><name>To the lake</name><trkseg>${line.map(point).join("")}</trkseg></trk>
</gpx>`,
    );
    await see("1 track and 1 waypoint");
    assert.deepEqual(await savedTracks(), [], "something was saved before the tap");
    await moveTo(line[0]!);
    await tap("Save import");
    await tap("Follow");
    await see("On the line");
    await see("Talus does not check closures, legal access or vehicle limits.");
    await see(/^2\.2\d km .* left$/);
    await moveTo({ lat: 39.253, lon: -106.286 });
    await see("Off the line");
    await see(/^Line is 3\d\d m W · /);
    await moveTo(line[4]!);
    await see("On the line");
    await moveTo(line[20]!);
    await see("You have arrived");
    await tap("Stop following");
    await see("Follow");
  },

  async "follow a recording back offline"() {
    await installPack();
    await goOffline();
    const out = northFrom(39.25, 12, 0.001);
    const back = out.slice(0, 11).reverse();
    await standAt(out[0]!);
    await tap("Record track");
    await recordAlong(out);
    await tap("Follow back");
    await see("To the start · Your recording");
    await see(/^1\.2\d km .* left$/);
    const total = out.length + back.length;
    for (const [index, place] of back.entries()) {
      await moveTo(place);
      await waitFor(`point ${out.length + index + 1}`, async () => (await journalPoints()).length === out.length + index + 1);
    }
    await see("You have arrived");
    await tap("Stop & save GPX");
    const track = await waitFor("the saved track", async () => (await savedTracks())[0]);
    assert.equal(track.points.length, total, "the recording did not go on");
  },
};

journeys["panel at every size"] = async () => {
  await installPack();
  const point = (place: Place): string => `<trkpt lat="${place.lat}" lon="${place.lon}"/>`;
  await openGpxFromDownloads(
    `<gpx version="1.1"><trk><name>🏔️ مسار البحيرة الطويل جدا Ein sehr langer Name ohne Ende bis zum See</name><trkseg>${northFrom(39.25, 21, 0.001).map(point).join("")}</trkseg></trk></gpx>`,
  );
  await moveTo({ lat: 39.25, lon: longitude });
  await tap("Save import");
  await tap("Follow");
  await see("On the line");
  await moveTo({ lat: 39.253, lon: -106.286 });
  await see("Off the line");
  const sizes = { phone: ["1080x2400", 420], small: ["720x1280", 360], tablet: ["1600x2560", 320], "tablet-wide": ["2560x1600", 320] } as const;
  const problems: string[] = [];
  try {
    for (const theme of ["light", "night"]) {
      if (theme === "night") {
        await tap("Night Cabin");
        await see("Daylight");
      }
      for (const [size, [pixels, density]] of Object.entries(sizes)) {
        for (const text of ["1.0", "2.0"]) {
          await shell(`wm size ${pixels}; wm density ${density}; settings put system font_scale ${text}`);
          await Bun.sleep(6_000);
          const label = `${theme} ${size} text ${text}`;
          for (const words of ["Off the line", "Reverse", "Stop following"]) {
            await see(words, 30).catch(() => problems.push(`${label}: no "${words}"`));
          }
          await keepEvidence(`panel ${label}`);
        }
      }
      await shell("wm size reset; wm density reset; settings put system font_scale 1.0");
      await Bun.sleep(6_000);
    }
    await tap("Stop following");
    await see("Follow");
  } finally {
    await shell("wm size reset; wm density reset; settings put system font_scale 1.0");
  }
  assert.deepEqual(problems, []);
};

async function keepEvidence(name: string): Promise<void> {
  const file = join(output, name.replaceAll(" ", "-"));
  const png = Bun.spawn([adbPath, "-s", serial, "exec-out", "screencap", "-p"], { stdout: Bun.file(`${file}.png`), stderr: "ignore" });
  await png.exited;
  writeFileSync(`${file}.xml`, await adb("exec-out", "uiautomator", "dump", "/dev/tty").catch(String));
  writeFileSync(`${file}.log`, await adb("logcat", "-d", "-t", "3000").catch(String));
}

async function main(): Promise<number> {
  assert.ok(existsSync(adbPath), "Set ANDROID_HOME to an Android SDK with platform-tools and the emulator.");
  assert.ok(existsSync(options.apk), `No debug APK at ${options.apk}. Run ./gradlew :app:assembleDebug.`);
  assert.ok(existsSync(join(options.pack, "manifest.json")), `No trip pack at ${options.pack}.`);
  const chosen = Object.entries(journeys).filter(([name]) => !options.only || name === options.only);
  assert.ok(chosen.length > 0, `No journey is called "${options.only}". Choose from: ${Object.keys(journeys).join(", ")}.`);
  mkdirSync(output, { recursive: true });

  const port = (await run(["bash", EMULATOR_SH, "free-port"])).trim();
  serial = `emulator-${port}`;
  const emulatorLog = join(output, "emulator.log");
  console.log(`Booting ${options.avd} on ${serial}`);
  const start = Bun.spawn(["bash", EMULATOR_SH, "start", options.avd, port, emulatorLog, options["boot-timeout"]], {
    stdout: "pipe",
    stderr: "inherit",
  });
  const pid = (await new Response(start.stdout).text()).trim();
  if ((await start.exited) !== 0) throw new Error(`The emulator did not start:\n${readFileSync(emulatorLog, "utf8").slice(-4000)}`);

  const failed: string[] = [];
  try {
    await adb("install", "-r", options.apk);
    await shell("cmd location set-location-enabled true; settings put system screen_off_timeout 1800000");
    for (const [name, journey] of chosen) {
      const began = Date.now();
      try {
        await reset();
        await journey();
        console.log(`pass  ${name} (${Math.round((Date.now() - began) / 1000)} s)`);
      } catch (error) {
        failed.push(name);
        console.error(`FAIL  ${name}\n${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      }
      await keepEvidence(name);
    }
  } finally {
    await rig?.stop();
    await run(["bash", EMULATOR_SH, "stop", port, pid]);
    await cleanupHarness();
  }
  console.log(`${chosen.length - failed.length} of ${chosen.length} journeys passed`);
  return failed.length === 0 ? 0 : 1;
}

process.exit(await main());
