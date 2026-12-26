---
title: "Talus: Follow a Line, Recordings That Last - Plan"
type: feat
date: 2026-12-25
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Talus: Follow a Line, Recordings That Last - Plan

## Goal Capsule

- **Objective:** A driver with no signal can open a GPX file on their phone, follow it out and back, and trust that an all-day recording is still there at the end.
- **Means:** Stream GPX (KTD1), append recordings to a journal (KTD2), and check line following on both phones with one fixture (KTD4).
- **Authority hierarchy:** Requirements R1-R17 win on behavior, KTD1-KTD8 on mechanism. Units carry only local deltas.
- **Stop conditions:** Stop and report if a change needs a store account, signing or an HTTP API change, or could lose a saved track, waypoint or trip pack.
- **Execution profile:** Four PRs: PR1 then PR2 for Android, PR3 for web and server tests, PR4 for iOS last.
- **Finisher:** `ce-work` implements, runs `ce-code-review`, and merges PR1, PR2 and PR3 once review and checks are clean. Merging PR4 to `main` starts a TestFlight upload, because it touches `apps/ios/**`: leave it open, reviewed and green for the owner's yes. Keep changelog notes under `[Unreleased]`, because a new version heading starts a release.

---

## Product Contract

### Summary

The phone apps can record a track but cannot open one, so a route planned at home has no way to be followed in the field.
This plan adds GPX import and line following, fixes long recordings, lets iOS record with the screen off, makes every web delete ask first, and tests the real Android app in CI.

### Problem Frame

Everything below was read at `e2f32bd`, the head of `main`, and compared with open PR #58 at `24d15db`.

- **No way in for a GPX.** `AndroidManifest.xml` accepts only `talus` links, and only the iOS demo seeder calls `GPXTrackStore.importGPX`.
- **Long Android tracks vanish or crawl.** `TrackRecorder.listSavedTracks` skips files over `MAX_GPX_BYTES` (16 MiB), so a multi-day track saves and never appears. Each fix copies all points, sums the whole distance (`TrackSession.publish`) and builds one JSON object per point (`trackGeoJson`). `openStoredData` parses every saved track before the map may open.
- **iOS stops when the screen locks.** `GPXTrackStore.appendPoint` also rewrites and syncs the whole GPX on each point.
- **Interruptions are silent.** Android recovers a killed recording but does not say that it stopped.
- **Web deletes differ.** Waypoints, tracks, advisories and manuals go on one click. Archives and packs ask first, but drop keyboard focus.
- **Phone E2E stops at the map.** The emulator proof does not cover recording, pins or process death.

### Requirements

**Recording**

- R1. The work done to record one new fix does not grow with the number of points already recorded.
- R2. Killing the app loses no accepted point. Cutting power loses at most the last 30 seconds.
- R3. Every GPX file in the tracks folder appears in the list. One that cannot be drawn says why and can still be shared and deleted.
- R4. After an interrupted recording, the next launch says when it stopped and which saved track holds it.
- R5. Default track names use the phone's local time, and two tracks on the same map get different names.
- R6. On iOS, a recording continues with the screen locked or another app open, shows the system location indicator, and ends background location use when it stops.

**Import**

- R7. A person can import a GPX file from a picker, or by opening or sharing it to Talus from another app.
- R8. Nothing is saved until the person has seen the names, distance and waypoint count, and confirmed.
- R9. Import keeps tracks, routes and segments separate, turns `<wpt>` entries into Talus waypoints, and draws no line across a gap.
- R10. A damaged, empty or oversized file, or one over the waypoint limit, is refused with a plain reason and saves nothing.

**Following a line**

- R11. A person can follow any saved track in either direction, and see the distance left and whether they are on the line.
- R12. Off the line, the readout gives distance and compass direction back to it, and does not flicker near the threshold.
- R13. While recording, a person can follow their own track back to its start without ending the recording.
- R14. The follow view says that it does not check closures, legal access or vehicle limits.

**Web and proof**

- R15. Every web delete asks once, in place, with the same control. Focus moves to Cancel, returns to Delete on cancel, and goes to the next row or the list heading after a delete.
- R16. The main Android journeys run in CI on an emulator with the real app, map library and `talus serve`.
- R17. Custom region download, multi-stop routing and resumed collection sync each have a test that fails when they break.

### Key Decisions

- **Follow a line (planner's proposal).** It carries the web planner's GPX export to the phone and works with all radios off. Governs R7-R14.
- **Web deletes confirm, not undo.** Undo would give a record a new id, and the native apps already confirm. Governs R15.

### Key Flows

- F1. Follow a planned route
  - **Steps:** The person opens a GPX file; a sheet shows what is inside; they save it; the track opens with a Follow button; the readout shows distance left, points back when they stray, and says when they arrive.
  - **Covered by:** R7, R8, R9, R11, R12, R14
- F2. Go back the way you came
  - **Steps:** While recording, the person taps "Follow back"; the points so far become the line, reversed; recording continues; the readout counts down.
  - **Covered by:** R13

### Acceptance Examples

- AE1. Covers R2, R4. Kill the app during a 50-point recording and reopen it: a 50-point track is listed and a notice names it. A second launch shows no notice.
- AE2. Covers R9. A file with one `<trk>` of two segments, one `<rte>` and three `<wpt>` adds two tracks and three waypoints. The first track's distance leaves out the gap.
- AE3. Covers R11. On an out-and-back line, a person walking out sees the distance left from the outbound pass, not the return pass beside it.
- AE4. Covers R12. Fixes at 45, 55, 45 and 55 m from the line with 5 m accuracy do not change the state. At 80 m it reads as off the line.

### Success Criteria

- F1 and F2 pass on the emulator in airplane mode with the rig stopped.

### Scope Boundaries

- Open PR #58 changes most of `internal/server`, the web map controllers, `TripsPanel.tsx`, `WaypointParts.tsx`, `lib/{api,atoms,gpx,queries}.ts`, `web-client.e2e.test.ts` and `ui/`. Do not repeat its fixes and do not merge it.
- The three decisions in entry 39 of its `docs/handoff.md` belong to the owner. Leave that behavior as it is.
- Issues #2, #3 and #5 need field hardware.
- No HTTP API change, because the schema copy lives in `apps/ios` and would ship an iOS build.
- Out: turn-by-turn directions, phone routing, syncing tracks with the rig, and watch or CarPlay follow screens.

### Open Questions

Deferred. Build with the default.

- Should leaving the line make a sound or a notification? Default: a short vibration and the on-screen readout.
- How far counts as off the line? Default: 50 m, as in KTD5, with no setting.

---

## Planning Contract

### Key Technical Decisions

- KTD1. **One streaming GPX reader on Android.** Replace the DOM in `parseGpx11Xml` with SAX, refuse DOCTYPE, and return tracks, routes and waypoints with segment breaks. Listing keeps only name, count and distance; points load when a track is shown or followed. Draw limit: 250,000 points. Import limit: 64 MiB.
- KTD2. **The journal is the live recording, the GPX is written once.** Keep Android's `.recording-*.jsonl` open, append one line per point, and sync every 30 seconds from a background thread and on finish. iOS adopts the same format in place of its full rewrite.
- KTD3. **2 m minimum spacing on Android.** It matches `minimumSampleDisplacementMeters` on iOS.
- KTD4. **One pure line-following function per platform, checked by one fixture.** Input: line, direction, fix, last position along the line. Output: state, distance left, distance and bearing to the line. Both test suites read `tests/fixtures/follow-cases.json`.
- KTD5. **Prefer the part of the line near the last position.** Search from 200 m behind to 1 km ahead first, and the whole line only when nothing there is within 200 m. Off beyond 50 m plus the fix accuracy (capped at 50 m); on again at 40 m plus the same.
- KTD6. **Live line drawn from a compact string.** Build GeoJSON with a `StringBuilder`: a line per segment plus start and end points, with no point per crumb. Keep a running distance.
- KTD7. **Drive Android journeys from Bun over `adb`.** An in-app test cannot survive killing its own process. Find controls in a `uiautomator` dump, set GPS with `adb emu geo fix`, and reuse `tests/e2e/harness.ts` for the rig and pack. Wait on state, not fixed sleeps.
- KTD8. **Background location only while recording on iOS.** Set `allowsBackgroundLocationUpdates` and `showsBackgroundLocationIndicator` at start and clear both at finish. Turn off automatic pausing while recording. Ask for no new permission: When-In-Use is enough.

### Assumptions

- The emulator image in `native.yaml` (API 35) accepts `adb emu geo fix` for the GPS provider.
- MapLibre Native draws the harness's synthetic pack. If not, use the job's Leadville pack.

### Risks & Dependencies

| Risk | Mitigation |
| --- | --- |
| No Android SDK or Mac on the build machine | Use the hosted Android and Apple jobs in `native.yaml` as proof |
| Journal change loses a track during an upgrade | Test that journals and GPX files written by the current version are still read |
| `ui/` conflicts with PR #58 | Start PR3 from `main` after #58 merges, and rebuild with Bun 1.4.5 exactly |

### Sources

- `docs/handoff.md` entry 36 lists the iOS background, iOS rewrite and 16 MiB gaps.
- `AGENTS.md` for commit and test rules.

---

## Implementation Units

### PR1: Android recordings that last

Waits on: nothing.

### U1. Streaming GPX reader

- **Goal:** Any track opens or explains itself, and the map does not wait for tracks.
- **Requirements:** R3
- **Dependencies:** none
- **Files:** `apps/android/app/src/main/java/dev/talus/mobile/TrackRecorder.kt`, new `GpxReader.kt`, `MainActivity.kt`, `TrackRecorderTest.kt`
- **Approach:** Per KTD1. `SavedTrack` holds a summary and an optional reason it cannot be drawn. In `openStoredData`, publish the pack first and load tracks after.
- **Test scenarios:**
  - A generated GPX over 16 MiB is listed with the right count and distance.
  - A damaged GPX is listed with a reason; Show is unavailable, Share and Delete work.
  - Two segments produce two lines and a distance without the gap. A DOCTYPE is refused.
  - With a slow track folder, the map appears before the track list.
- **Verification:** No `DocumentBuilderFactory` remains in the app.

### U2. Constant-cost recording, honest interruptions

- **Goal:** Hour ten records as smoothly as minute one, and a crash is explained.
- **Requirements:** R1, R2, R4, R5
- **Dependencies:** U1
- **Files:** `TrackRecorder.kt`, `TrackSession.kt`, `MapStyleBuilder.kt`, `MainActivity.kt`, `TrackRecorderTest.kt`, `CockpitScreenTest.kt`
- **Approach:** Per KTD2, KTD3 and KTD6. Publish count, distance and a revision on each fix; the map reads points only when it redraws. Recovery returns the saved track and the time of its last point, shown as a notice with a Show action. Names add local date and time after the map title. Stored times stay in UTC.
- **Test scenarios:**
  - Fixes under 2 m apart add no point.
  - A journal written by the current version, and one torn mid-line, are recovered.
  - Many fixes within 30 seconds cause one sync, and finish causes another.
  - 100,000 points: total append time grows in line with count, not faster.
  - AE1; a recovery blocked by a full disk succeeds on the next launch; names in a zone other than UTC.
- **Verification:** The PR records per-fix times at 1,000 and 100,000 points.

### PR2: Follow a line on Android

Waits on: PR1 to merge first.

### U3. GPX import on Android

- **Goal:** The first half of F1 works.
- **Requirements:** R7, R8, R9, R10
- **Dependencies:** U1
- **Files:** new `GpxImport.kt`, `AndroidManifest.xml`, `MainActivity.kt`, `WaypointStore.kt`, new `GpxImportTest.kt`, `CockpitScreenTest.kt`
- **Approach:** Register open and share for GPX types only. The picker accepts any type, because many file apps do not know GPX. Copy the stream to a private temporary file, read it, then show the sheet. Add `WaypointStore.addAll` as one write. If any part fails, remove what this import added.
- **Test scenarios:**
  - AE2, plus files shaped like the web app's `buildRouteGPX` and `buildGPX` output.
  - Cancel saves nothing and removes the temporary file.
  - Each refusal in R10 shows its reason and saves nothing.
  - A disk failure while saving waypoints also removes the imported tracks. Rotation does not import twice.
- **Verification:** Opening a file from another app never saves without a tap.

### U4. Line-following logic

- **Goal:** One answer to "where am I on this line".
- **Requirements:** R11, R12
- **Dependencies:** U1
- **Files:** new `LineFollower.kt`, new `LineFollowerTest.kt`, new `tests/fixtures/follow-cases.json`
- **Approach:** Per KTD4 and KTD5. Start in the direction whose first point is nearer. Reuse `haversineMeters` and `initialBearingDegrees`.
- **Test scenarios:** Fixture rows for a straight line, AE3, AE4, a loop, a figure eight, a segment gap, reversing, joining halfway, arrival, one point, duplicate points, the antimeridian, and a 5 km jump.
- **Verification:** A fixture row with no expectation fails the test.

### U5. Follow view on Android

- **Goal:** F1 and F2 work with one hand.
- **Requirements:** R11, R12, R13, R14
- **Dependencies:** U3, U4
- **Files:** new `FollowPanel.kt`, `MainActivity.kt`, `TrackSession.kt`, `CockpitScreenTest.kt`
- **Approach:** Follow sits on a track row, "Follow back" on the recording. The panel shows state, distance left, Reverse and Stop. Vibrate once on leaving the line. Keep the line and direction across a restart. A line and a target waypoint replace each other.
- **Test scenarios:**
  - On, off, on again and arrived, with fixes fed to `TrackSession`.
  - Follow back: recording continues and later points do not extend the line.
  - Deleting the followed track stops following. No fix yet shows a waiting state. A state change is announced once.
- **Verification:** R14's text is visible in the panel, not behind a menu.

### U6. Android journeys on the emulator

- **Goal:** CI proves the phone flows.
- **Requirements:** R16
- **Dependencies:** U2, U5
- **Files:** new `apps/android/scripts/journeys.ts`, new `apps/android/scripts/lib/emulator.sh`, `apps/android/scripts/verify-offline-playback.sh`, `.github/workflows/native.yaml`, `apps/android/README.md`
- **Approach:** Per KTD7. Share emulator start and stop with the proof script and keep its self-test passing. Run in the existing emulator job after the proof.
- **Test scenarios:**
  - Enter a rig address, download, see the map, search, save a pin, restart, pin still there.
  - Record, lock the screen, keep moving, unlock, stop: the pulled GPX holds the points made while locked.
  - Record, `am force-stop`, reopen: AE1.
  - Airplane mode on and rig stopped: push a GPX, open it, save, follow, leave the line, return, arrive.
- **Verification:** Break recovery in a scratch copy and see the force-stop journey fail.

### PR3: Web deletes and missing proof

Waits on: PR #58 to merge first, because both change the trips panel, its E2E test and `ui/`.

### U7. One delete confirmation for the web

- **Goal:** R15 holds for all six kinds of delete.
- **Requirements:** R15
- **Dependencies:** none
- **Files:** new `apps/web/src/components/ui/ConfirmDelete.tsx`, `TripsPanel.tsx`, `WaypointParts.tsx`, `FieldAdvisoriesSection.tsx`, `OfflineManualsSection.tsx`, `LibraryInstalledSections.tsx`, `tests/e2e/web-client.e2e.test.ts`, `ui/`
- **Approach:** Turn the two existing confirm rows into one control for all six kinds. Keep the `data-delete-*` and `data-confirm-delete-*` attributes. Escape cancels without closing the panel.
- **Test scenarios:**
  - For each kind: Cancel sends no request, Confirm sends one, a double press sends one.
  - The focus steps in R15 by keyboard, including the last row, checked with `document.activeElement`.
  - A failed delete keeps the row, shows the error, and returns focus to Delete.
- **Verification:** No `onDelete` prop is called from a trash button directly.

### U8. Close three proof gaps

- **Goal:** Three working features cannot break unnoticed.
- **Requirements:** R17
- **Dependencies:** none
- **Files:** new `tests/e2e/planning.e2e.test.ts`, `tests/e2e/harness.ts`, `internal/server/collection_test.go`
- **Approach:** Have `createDeterministicAcquireStub` record its arguments. Use a loopback Valhalla stub as `web-client.e2e.test.ts` does. Fix any bug found in the same PR.
- **Test scenarios:**
  - Custom region: no title, an unreadable box and a box over 6 degrees are refused in the form; a valid one passes the exact box, title and routing choice to the script.
  - Multi-stop: add two stops, reorder, remove one, submit; the stub receives the stops in the shown order.
  - Sync: with a valid 100-byte prefix, `resumableCopyFile` returns size minus 100; with a wrong prefix, it returns the full size.
- **Verification:** Swapped coordinates, a dropped stop and a forced `offset = 0` each fail a test in a scratch copy.

### PR4: iOS recording, import and following

Waits on: PR2 to merge first, for the fixture. Leave open for the owner when green.

### U9. iOS recording journal

- **Goal:** iOS cost per point is constant.
- **Requirements:** R1, R2, R4
- **Dependencies:** U2 for the format
- **Files:** `apps/ios/Sources/TalusPackCore/Navigation/GPXTrackStore.swift`, `TalusAppModel.swift`, `NavigationAndMultiPackTests.swift`, `NavigationRecoveryTests.swift`
- **Approach:** Per KTD2. Keep a running distance and ascent on the live track, because the watch and CarPlay read them. Recover journals in `listTracks`. Report a recovered track in the existing status notice. Tests that read the GPX during recording check journal recovery instead, with the same guarantees.
- **Test scenarios:** AE1 with a new store on the same folder; a torn last line; an unwritable journal still records in memory and saves; a GPX left by the current version still lists; bytes written per point do not grow.
- **Verification:** `swift test` passes on Linux.

### U10. iOS recording with the screen off

- **Goal:** Locking the phone no longer ends a track.
- **Requirements:** R6
- **Dependencies:** U9
- **Files:** `apps/ios/project.yml`, `FieldLocationManager.swift`, `TalusAppModel.swift`, `FieldNavigationSheet.swift`, `apps/ios/STORE.md`, `UITests/TalusUITests.swift`
- **Approach:** Per KTD8. Add the `location` background mode to the iPhone target only. Replace the "Keep Talus on screen" text. Draft App Review notes in `STORE.md`.
- **Test scenarios:** UI test: record, press Home, move with `XCUIDevice.shared.location`, return, and see the added points; GPS on without a recording stops in the background; a watch start with the phone app in the background is still refused.
- **Verification:** The flag is true only while recording.

### U11. Import and follow on iOS

- **Goal:** F1 and F2 work on iPhone, iPad and Mac.
- **Requirements:** R7-R14
- **Dependencies:** U4, U9
- **Files:** new `LineFollower.swift`, `FollowPanel.swift` and `LineFollowerTests.swift`, `GPXTrackStore.swift`, `FieldWaypointStore.swift`, `FieldNavigationSheet.swift`, `OfflineMapView.swift`, `project.yml`, `TalusMac.entitlements`
- **Approach:** Extend the parser, which ignores routes and joins segments. Declare the GPX type, handle opened files, and add a file importer. The Mac sandbox needs read access to user-selected files. Import is all or nothing, as in U3.
- **Test scenarios:** Every row of `follow-cases.json`; AE2; refused files save nothing; UI test for F1 with moving location; following survives a relaunch.
- **Verification:** No copy of the fixture file exists under `apps/`.

---

## Verification Contract

| Check | Command | Where |
| --- | --- | --- |
| Local gates, Go included | `bun run check` | Linux |
| Web | `bun run --cwd apps/web typecheck && bun run --cwd apps/web test && bun run tsc -p tests` | Linux |
| Browser E2E | `bun run build && TALUS_E2E_SYNTHETIC=1 bun run test:e2e` | Linux |
| Android unit | `./gradlew :app:testDebugUnitTest :app:testReleaseUnitTest :app:assembleDebug` in `apps/android` | SDK 37.1 or CI |
| Android journeys | `bun apps/android/scripts/journeys.ts` | KVM emulator or CI |
| Swift core | `swift test` in `apps/ios`, in the `swift:6.0-noble` image | Linux |
| iOS UI, Mac, watch | `apple-ui` and `apple-companion` jobs | CI |

`android-unit` skips without an SDK, and a skipped gate is not evidence. Record the hosted run and tested SHA in each PR.

### Polish checklist

- Android in both themes and iOS, small phone and tablet, largest system text: no clipped readout, and Stop is always reachable.
- Long, right-to-left and emoji track names do not break rows or the panel.
- Empty, reading, refused, waiting for GPS and arrived states have deliberate copy.
- Touch targets are at least 44 pt or 48 dp. State is never shown by color alone.
- Web confirm controls fit at 390 px wide.

## Definition of Done

- R1-R17 are met, and each acceptance example has a named automated test.
- PR1 to PR3 are merged with a completed `ce-code-review`, no unresolved P0-P2 finding, and required checks passing on the merged commit. PR4 is open with the same evidence.
- No test is removed, skipped or loosened. One that must change keeps its guarantee.
- `docs/handoff.md`, `apps/android/README.md`, `apps/ios/README.md` and `CHANGELOG.md` under `[Unreleased]` describe what shipped.
- Abandoned attempts are gone.
- The final report lists the owner's steps: approve PR4, answer the open questions, submit the App Review notes.
