#!/usr/bin/env bun
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { Database } from "bun:sqlite";

const iosRoot = resolve(import.meta.dir, "..");
const repoRoot = resolve(iosRoot, "../..");

function fail(message) {
  console.error(`FAIL: ${message}`);
  process.exit(1);
}

function parsePackPathArg() {
  const idx = process.argv.indexOf("--pack");
  if (idx !== -1 && process.argv[idx + 1]) {
    return resolve(process.argv[idx + 1]);
  }
  if (process.env.TALUS_LEADVILLE_PACK_DIR) {
    return resolve(process.env.TALUS_LEADVILLE_PACK_DIR);
  }
  const localPack = join(repoRoot, "reference-data/pilot/leadville-trip");
  if (existsSync(join(localPack, "manifest.json"))) {
    return localPack;
  }
  return null;
}

function sha256File(filePath) {
  const hash = createHash("sha256");
  const bytes = readFileSync(filePath);
  hash.update(bytes);
  return { bytes: bytes.byteLength, sha256: hash.digest("hex"), buffer: bytes };
}

function verifyOpenAPIContract() {
  const syncedSpecPath = join(iosRoot, "Sources/TalusPackCore/openapi.json");
  if (!existsSync(syncedSpecPath)) {
    fail(`Missing synced OpenAPI contract at ${syncedSpecPath}`);
  }
  const syncedSpec = JSON.parse(readFileSync(syncedSpecPath, "utf8"));

  const liveRun = spawnSync("go", ["run", ".", "openapi"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (liveRun.status !== 0) {
    fail(`go run . openapi failed: ${liveRun.stderr}`);
  }
  const liveSpec = JSON.parse(liveRun.stdout);

  for (const [label, spec] of [
    ["synced openapi.json", syncedSpec],
    ["live talus openapi", liveSpec],
  ]) {
    if (spec.openapi !== "3.1.0") {
      fail(`${label}: expected openapi 3.1.0, got ${spec.openapi}`);
    }
    if (spec.paths?.["/api/library"]?.get?.operationId !== "getLibrary") {
      fail(`${label}: missing GET /api/library operationId getLibrary`);
    }
    if (spec.paths?.["/health"]?.get?.operationId !== "getHealth") {
      fail(`${label}: missing GET /health operationId getHealth`);
    }
    const schemas = spec.components?.schemas ?? {};
    const entryRequired = schemas.Entry?.required ?? [];
    for (const key of ["id", "title", "source", "attribution", "license", "bytes", "sha256", "bounds"]) {
      if (!entryRequired.includes(key)) {
        fail(`${label}: Entry.required missing '${key}'`);
      }
    }
    const inventoryRequired = schemas.Inventory?.required ?? [];
    for (const key of ["entries", "unavailable", "services"]) {
      if (!inventoryRequired.includes(key)) {
        fail(`${label}: Inventory.required missing '${key}'`);
      }
    }
    const healthEnums = schemas.HealthResponseBody?.properties?.status?.enum ?? [];
    if (!healthEnums.includes("ready")) {
      fail(`${label}: HealthResponseBody.status missing 'ready' enum`);
    }
  }

  const modelsSwift = readFileSync(
    join(iosRoot, "Sources/TalusPackCore/OpenAPI/TalusAPIModels.swift"),
    "utf8"
  );
  for (const field of [
    "public let format: String?",
    "public let id: String",
    "public let title: String",
    "public let source: String",
    "public let attribution: String",
    "public let license: String",
    "public let bytes: Int64",
    "public let sha256: String",
    "public let bounds: BoundingBox?",
    "public let entries: [LibraryEntry]",
    "public let unavailable: [String]",
    "public let services: [String: String]",
    "public let status: String",
  ]) {
    if (!modelsSwift.includes(field)) {
      fail(`TalusAPIModels.swift missing required contract field declaration: '${field}'`);
    }
  }

  const clientSwift = readFileSync(
    join(iosRoot, "Sources/TalusPackCore/OpenAPI/TalusAPIClient.swift"),
    "utf8"
  );
  for (const route of ['"/health"', '"/api/library"', '"/trip-pack/manifest.json"']) {
    if (!clientSwift.includes(route)) {
      fail(`TalusAPIClient.swift missing endpoint ${route}`);
    }
  }
  console.log("PASS: OpenAPI 3.1 contract parity verified against live `go run . openapi` and Swift models.");
}

function collectSwiftFiles(dir, acc = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".build" || entry.name === ".swiftpm") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectSwiftFiles(full, acc);
    } else if (entry.name.endsWith(".swift")) {
      acc.push(full);
    }
  }
  return acc;
}

function verifySwiftSourceHygiene() {
  const swiftFiles = collectSwiftFiles(iosRoot);
  if (swiftFiles.length === 0) {
    fail("No Swift files found under apps/ios");
  }

  for (const file of swiftFiles) {
    const source = readFileSync(file, "utf8");
    const lines = source.split("\n");
    let conditionalDepth = 0;
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (/^#if\b/.test(trimmed)) conditionalDepth++;
      if (/^#endif\b/.test(trimmed)) conditionalDepth--;
      if (conditionalDepth < 0) {
        fail(`${file}:${i + 1} unmatched #endif`);
      }
    }
    if (conditionalDepth !== 0) {
      fail(`${file}: unbalanced #if / #endif directives (remaining=${conditionalDepth})`);
    }

    if (file.includes("/Sources/TalusApp/") && !source.includes("#if canImport(SwiftUI)")) {
      fail(`${file}: TalusApp target files must guard SwiftUI code with #if canImport(SwiftUI)`);
    }

    for (const iosOnlyAPI of [".navigationBarTitleDisplayMode(", ".textInputAutocapitalization(", ".keyboardType("]) {
      if (source.includes(iosOnlyAPI) && !source.includes("#if os(iOS)")) {
        fail(`${file}: iOS-only modifier ${iosOnlyAPI} must be guarded with #if os(iOS) for macOS SwiftPM builds`);
      }
    }
  }
  console.log(`PASS: Audited ${swiftFiles.length} Swift 6 files for platform guards and preprocessor balance.`);
}

function verifyLeadvillePackParity(packDir) {
  const manifestPath = join(packDir, "manifest.json");
  const rawBytes = readFileSync(manifestPath);
  if (rawBytes.byteLength > 64 * 1024) {
    fail("Leadville manifest exceeds 64 KiB cap");
  }
  const manifest = JSON.parse(rawBytes.toString("utf8"));
  if (manifest.version !== 1) {
    fail(`Expected manifest version 1, got ${manifest.version}`);
  }
  if (
    !Array.isArray(manifest.files) ||
    manifest.files.length !== 2 ||
    manifest.files[0].name !== "map.pmtiles" ||
    manifest.files[1].name !== "search.sqlite"
  ) {
    fail("Manifest files array does not match [map.pmtiles, search.sqlite]");
  }
  const hex64 = /^[0-9a-f]{64}$/;
  for (const file of manifest.files) {
    if (file.bytes <= 0 || !hex64.test(file.sha256)) {
      fail(`Invalid file metadata in manifest for ${file.name}`);
    }
    const observed = sha256File(join(packDir, file.name));
    if (observed.bytes !== file.bytes || observed.sha256 !== file.sha256) {
      fail(`Checksum/size mismatch for ${file.name}: expected ${file.bytes}/${file.sha256}, got ${observed.bytes}/${observed.sha256}`);
    }
  }
  if (manifest.map.bytes !== manifest.files[0].bytes || manifest.map.sha256 !== manifest.files[0].sha256) {
    fail("Manifest map entry does not match map.pmtiles digest/bytes");
  }

  // Verify PMTiles v3 binary header matching PMTilesHeader.swift
  const mapBuffer = readFileSync(join(packDir, "map.pmtiles"));
  const magic = mapBuffer.subarray(0, 7).toString("utf8");
  const specVersion = mapBuffer[7];
  if (magic !== "PMTiles" || specVersion !== 3) {
    fail(`Invalid PMTiles header: magic=${magic} version=${specVersion}`);
  }
  const headerBounds = [
    mapBuffer.readInt32LE(102) / 1e7,
    mapBuffer.readInt32LE(106) / 1e7,
    mapBuffer.readInt32LE(110) / 1e7,
    mapBuffer.readInt32LE(114) / 1e7,
  ];
  for (let i = 0; i < 4; i++) {
    if (Math.abs(headerBounds[i] - manifest.map.bounds[i]) > 1e-7) {
      fail(`PMTiles header bounds ${JSON.stringify(headerBounds)} differ from manifest ${JSON.stringify(manifest.map.bounds)}`);
    }
  }

  // Verify SQLite schema, quick_check, and exact SQL parity with Go `talus pack find`
  const searchSwift = readFileSync(
    join(iosRoot, "Sources/TalusPackCore/Search/PlaceSearchIndex.swift"),
    "utf8"
  );
  if (!searchSwift.includes("ORDER BY bm25(place_search), p.name, p.id LIMIT")) {
    fail("PlaceSearchIndex.swift missing canonical BM25 ordering clause");
  }

  const db = new Database(join(packDir, "search.sqlite"), { readonly: true });
  try {
    const userVer = db.query("PRAGMA user_version;").get();
    if (userVer.user_version !== 1) {
      fail(`Expected search.sqlite user_version = 1, got ${userVer.user_version}`);
    }
    const quick = db.query("PRAGMA quick_check;").get();
    if (String(quick.quick_check).toLowerCase() !== "ok") {
      fail(`search.sqlite failed quick_check: ${JSON.stringify(quick)}`);
    }

    const swiftQueryRows = db
      .query(
        `SELECT p.name AS name, p.category AS category, p.longitude AS longitude, p.latitude AS latitude
         FROM place_search
         JOIN places p ON p.id = place_search.rowid
         WHERE place_search MATCH ?
         ORDER BY bm25(place_search), p.name, p.id LIMIT 20`
      )
      .all('"Leadville"*');

    const goFind = spawnSync("go", ["run", ".", "pack", "find", packDir, "Leadville"], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    if (goFind.status !== 0) {
      fail(`go run . pack find failed: ${goFind.stderr}`);
    }
    const goRows = JSON.parse(goFind.stdout.trim());
    if (JSON.stringify(swiftQueryRows) !== JSON.stringify(goRows)) {
      fail("PlaceSearchIndex SQL results diverged from `talus pack find` output");
    }
    console.log(
      `PASS: Leadville trip pack verified (${manifest.files[0].bytes + manifest.files[1].bytes} bytes, PMTiles v3 z${mapBuffer[100]}-z${mapBuffer[101]}, ${swiftQueryRows.length} 'Leadville' matches identical to Go CLI).`
    );
  } finally {
    db.close();
  }
}

function verifyAppStoreReadiness() {
  const projectYmlPath = join(iosRoot, "project.yml");
  if (!existsSync(projectYmlPath)) {
    fail("Missing apps/ios/project.yml");
  }
  const projectYml = readFileSync(projectYmlPath, "utf8");
  for (const requiredToken of [
    'MARKETING_VERSION: "0.1.0"',
    'CURRENT_PROJECT_VERSION: "1"',
    "ASSETCATALOG_COMPILER_APPICON_NAME: AppIcon",
    "ITSAppUsesNonExemptEncryption: false",
    "NSLocationWhenInUseUsageDescription:",
    "NSLocalNetworkUsageDescription:",
    "PrivacyInfo.xcprivacy",
  ]) {
    if (!projectYml.includes(requiredToken)) {
      fail(`project.yml missing App Store requirement: '${requiredToken}'`);
    }
  }

  const privacyPath = join(iosRoot, "AppHost/PrivacyInfo.xcprivacy");
  if (!existsSync(privacyPath)) {
    fail("Missing apps/ios/AppHost/PrivacyInfo.xcprivacy");
  }
  const privacyXml = readFileSync(privacyPath, "utf8");
  for (const token of [
    "<key>NSPrivacyTracking</key>",
    "NSPrivacyAccessedAPICategoryUserDefaults",
    "CA92.1",
    "NSPrivacyAccessedAPICategoryFileTimestamp",
    "C617.1",
    "NSPrivacyAccessedAPICategoryDiskSpace",
    "E174.1",
  ]) {
    if (!privacyXml.includes(token)) {
      fail(`PrivacyInfo.xcprivacy missing '${token}'`);
    }
  }

  const iconPath = join(iosRoot, "AppHost/Assets.xcassets/AppIcon.appiconset/AppIcon.png");
  if (!existsSync(iconPath)) {
    fail("Missing 1024x1024 AppIcon.png in AppHost/Assets.xcassets/AppIcon.appiconset/");
  }
  const iconBuf = readFileSync(iconPath);
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (iconBuf.byteLength < 33 || !iconBuf.subarray(0, 8).equals(pngSig)) {
    fail("AppIcon.png does not have a valid PNG signature");
  }
  let offset = 8;
  let ihdrChecked = false;
  while (offset + 8 <= iconBuf.byteLength) {
    const length = iconBuf.readUInt32BE(offset);
    const type = iconBuf.subarray(offset + 4, offset + 8).toString("ascii");
    const chunk = iconBuf.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      const width = chunk.readUInt32BE(0);
      const height = chunk.readUInt32BE(4);
      const bitDepth = chunk[8];
      const colorType = chunk[9];
      if (width !== 1024 || height !== 1024) {
        fail(`AppIcon.png must be 1024x1024, got ${width}x${height}`);
      }
      if (bitDepth !== 8 || colorType !== 2) {
        fail(`AppIcon.png must be 8-bit opaque RGB (colorType=2, no alpha), got bitDepth=${bitDepth} colorType=${colorType}`);
      }
      ihdrChecked = true;
    } else if (type === "tRNS") {
      fail("AppIcon.png must not contain a transparency (tRNS) chunk");
    }
    offset += 12 + length;
  }
  if (!ihdrChecked) {
    fail("AppIcon.png missing IHDR chunk");
  }

  const exportTemplatePath = join(iosRoot, "ExportOptions.plist.example");
  if (!existsSync(exportTemplatePath)) {
    fail("Missing apps/ios/ExportOptions.plist.example");
  }
  const exportTemplate = readFileSync(exportTemplatePath, "utf8");
  if (!exportTemplate.includes("__DEVELOPMENT_TEAM__") || !exportTemplate.includes("app-store-connect")) {
    fail("ExportOptions.plist.example must parameterize __DEVELOPMENT_TEAM__ for app-store-connect");
  }

  const archiveScriptPath = join(iosRoot, "scripts/archive-testflight.sh");
  if (!existsSync(archiveScriptPath)) {
    fail("Missing apps/ios/scripts/archive-testflight.sh");
  }
  const archiveScript = readFileSync(archiveScriptPath, "utf8");
  if (!archiveScript.includes("DEVELOPMENT_TEAM")) {
    fail("archive-testflight.sh must read DEVELOPMENT_TEAM from environment");
  }

  if (!existsSync(join(iosRoot, "STORE.md"))) {
    fail("Missing apps/ios/STORE.md");
  }
  console.log("PASS: App Store & TestFlight metadata, PrivacyInfo.xcprivacy, and 1024x1024 opaque RGB AppIcon verified.");
}

verifyOpenAPIContract();
verifySwiftSourceHygiene();
verifyAppStoreReadiness();

const packDir = parsePackPathArg();
if (packDir) {
  verifyLeadvillePackParity(packDir);
} else {
  console.log("NOTE: No local Leadville trip pack directory supplied (pass --pack <dir> to verify fixture parity).");
}

const swiftCheck = spawnSync("which", ["swift"], { encoding: "utf8" });
if (swiftCheck.status === 0) {
  console.log(`Toolchain: swift found at ${swiftCheck.stdout.trim()} — run 'swift test' in apps/ios.`);
} else {
  console.log(
    "Toolchain: swift is NOT installed on this Linux host; Swift compilation and iOS Simulator playback remain gated on macOS with Xcode 27.2 (Swift 6.4.2)."
  );
}
