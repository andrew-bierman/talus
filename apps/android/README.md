# Talus for Android

Native Android field cartography client for Talus offline overlanding trip packs, built on the repository's stable toolchain baseline:

- **Kotlin** `2.4.21` + Compose compiler plugin
- **Jetpack Compose BOM** `2026.11.01` (Material 3, Apple Maps / iOS 18 HIG Daylight & Night Cabin vibrancy surfaces)
- **Android Gradle Plugin** `9.3.1`, **Android SDK** `37.1` (`applicationId = "com.biermancollective.talus.app"`, `namespace = "dev.talus.mobile"`, `buildToolsVersion = "37.0.0"`, `minSdk = 26`)
- **MapLibre Native** `13.8.0` rendering a full-bleed edge-to-edge `pmtiles://file:///.../map.pmtiles` Apple Maps Topographic canvas, optional local raster/vector overlays, live GPS blue location pucks, and offline GPX 1.1 polylines directly from device storage without external glyph or tile requests
- **Bundled SQLite** (`androidx.sqlite:sqlite-bundled:2.7.1`, with `sqlite-bundled-jvm` substituted on host unit tests) querying `search.sqlite` read-only via FTS5 token-prefix match and R-Tree `place_bounds` spatial filtering

## Capabilities

1. **Apple Maps inspired full-bleed mobile cockpit (`MainActivity`)**: 100% edge-to-edge MapLibre Native canvas paired with a translucent floating capsule search bar (`Search Leadville…` + live connectivity capsule), a unified `44.dp`-wide right-edge frosted glass control pill (**Layers**, **Daylight / Night Cabin**, **Locate / Follow GPS**, and **Record / Stop GPX**), and an Apple Maps bottom grabber sheet bar (`36.dp × 5.dp` handle, active region summary, `Packs`, `Pins`, & `Tracks` capsule actions, `Rig sync` button, live target waypoint distance & true bearing HUD strip, and tabular GPS/GPX telemetry strip) that expands into `#F2F2F7` / `#1C1C1E` inset-grouped bottom sheets.
2. **Rig connection, QR / deep-link parser & multi-pack catalog inspection (`TalusApiClient` + `RigLinkParser`)**: Normalizes rig URLs from `http(s)://` web QR codes, `talus://` / `talus+https://` deep links (`Intent.ACTION_VIEW`), bare `talus.local:8090` / LAN `host:port` addresses, JSON QR payloads (`manifest` / `manifestUrl` / `url` / `rig`), or clipboard text (**Paste QR / Link**), resolving `services.PACK` from `GET /api/library`, checking `GET /health`, and listing sliced packs from `GET /api/packs`.
3. **Multi-pack manager, resumable staged transfer & SHA-256 verification (`PackStore`)**: Stores multiple verified regional packs side-by-side under `files/packs/<pack-id>/`, stages `map.pmtiles` and `search.sqlite` via HTTP `Range` + `If-Match`, verifies SHA-256 digests and exact byte lengths against `manifest.json`, and atomically updates the `active` pack pointer across cold restarts.
4. **Offline waypoints, live true-bearing HUD & native Android GPX 1.1 sharing (`WaypointStore`, `Navigation`, `FileProvider`)**: Drop categorized pins (`Camp`, `Trailhead`, `Water`, `Hazard`, `Fuel`, `Pass`, `Other`) by long-pressing anywhere on the offline MapLibre canvas or tapping **+ Pin** on offline search results; renders category-colored pins on the map, displays live great-circle distance and true initial compass bearing (`000°..359°` + 16-wind direction) from the active GPS fix, and shares both exported waypoint GPX 1.1 files (`files/exports/talus-waypoints-*.gpx`) and recorded trail GPX 1.1 files (`files/tracks/*.gpx`) via Android's system share sheet (`Intent.ACTION_SEND` + `FileProvider`).
5. **Live GPS blue-puck follow & offline GPX 1.1 breadcrumb recording (`TrackRecorder` + `LocationManager`)**: Subscribes to Android hardware/emulator GPS fixes (`LocationManager.GPS_PROVIDER`, working completely offline in Airplane Mode), renders a 3D white-ringed `#007AFF` blue location puck with one-tap **Follow GPS** camera tracking, records `(lat, lon, ele, time)` breadcrumbs with live Haversine distance, and exports standard **GPX 1.1 XML** files under `files/tracks/<id>.gpx` that reload across cold restarts.
   - The live recording is `files/tracks/.recording-<id>.jsonl` (`RecordingJournal`): one line per point at least 2 m from the last, synced every 30 seconds. The GPX is written once, when the recording stops. If the app was killed, the next start saves the journal as `<name> (recovered)` and says when it stopped.
   - `GpxReader` streams GPX files. The list keeps only name, point count and distance. Points load when a track is shown, up to 250,000.
6. **Inset-grouped layer toggles & Daylight / Night Cabin themes (`MapStyleBuilder`)**: iOS-styled inset-grouped **Map layers & cockpit theme** sheet with segmented **Daylight** / **Night Cabin** switching and `#34C759` Apple Green switches for basemap visibility, GPS/GPX trails & pins, and optional local regional overlays (`hillshade.pmtiles`, `aerial.pmtiles`, `blm.*`, `mvum.*`, `contours.*`).
7. **GPX import (`GpxImport`, `GpxImportSheet`)**: Opens a GPX file from the picker (**Tracks → Import GPX**), or one another app opens in or shares to Talus. A sheet shows the names, distances and waypoint count, and nothing is saved until **Save import**. Each `<trk>` and `<rte>` becomes a track with its segments kept apart, and each `<wpt>` becomes a pin. Files that are damaged, empty, over 64 MB, over 250,000 points, over 500 tracks and routes or over the 5,000-pin limit are refused with the reason. If any part of a save fails, all of it is undone.
8. **Following a line (`LineFollower`, `FollowPanel`)**: Follows a saved track in either direction, or the live recording back to its start (**Follow back**) while it goes on. The panel shows on or off the line, the distance left, and the way back to it. It reads off the line beyond 50 m plus the GPS accuracy (at most 50 m more), and on it again within 40 m plus the same or, if less, the accuracy at which the person left it. The phone buzzes once on leaving. It reads arrived with 30 m or less of the line left, and until the person is 100 m from its end. The line and the progress along it survive a restart. Without a recording, following stops while Talus is not on screen, and the panel says so. Talus does not check closures, legal access or vehicle limits, and the panel says so. The cases in `tests/fixtures/follow-cases.json` define the behavior.

## Build and unit tests

Requires JDK 21+, Android SDK Platform `37.1`, and Build-Tools `37.0.0`. From `apps/android`:

```sh
./gradlew :app:testDebugUnitTest :app:testReleaseUnitTest :app:assembleDebug
```

When using the workspace-local SDK/JDK toolchain under `.local-tmp/android` (pointing `TMPDIR` at disk-backed cache storage rather than `tmpfs`):

```sh
export REPO_ROOT="$(git rev-parse --show-toplevel)"
export JAVA_HOME="$REPO_ROOT/.local-tmp/android/jdk"
export ANDROID_HOME="$REPO_ROOT/.local-tmp/android/sdk"
export GRADLE_USER_HOME="$REPO_ROOT/.local-tmp/android/gradle-cache"
export TMPDIR="${TMPDIR:-$HOME/.cache/talus-apple-android/tmp}"
mkdir -p "$TMPDIR"
export JAVA_TOOL_OPTIONS="-Djava.io.tmpdir=$TMPDIR -XX:+PerfDisableSharedMem"
export TALUS_PILOT_PACK_DIR="$REPO_ROOT/reference-data/pilot/leadville-trip"

cd "$REPO_ROOT/apps/android"
nice -n 10 ./gradlew --no-daemon --max-workers=3 :app:testDebugUnitTest :app:testReleaseUnitTest :app:assembleDebug
```

## Google Play Store release bundle (`.aab`)

Release builds enable R8 code shrinking, obfuscation, and resource shrinking (`app/proguard-rules.pro`) and sign with Play App Signing upload credentials (`TALUS_UPLOAD_*` environment variables or an untracked `keystore.properties` copied from [keystore.properties.example](keystore.properties.example)).

```sh
# Verify unit tests + R8-minified release App Bundle:
bash "$REPO_ROOT/apps/android/scripts/build-aab.sh"

# Require a verified upload-key signature for Play Console submission:
bash "$REPO_ROOT/apps/android/scripts/build-aab.sh" --require-signed
```

See [STORE.md](STORE.md) for the complete Play Console Data Safety / zero-telemetry offline declaration, upload keystore generation, R8 `mapping.txt` symbolication, and release checklist.

## Journeys on an emulator

`bun apps/android/scripts/journeys.ts` boots a headless AVD and drives the debug app over `adb` against a real `talus serve`. It needs KVM, `ANDROID_HOME`, an AVD called `talus` and the Leadville pack from `scripts/leadville-trip-pack.sh`. CI runs it after the offline proof. `--only "<name>"` runs one journey:

- `download, search and pin`
- `record with the screen off`
- `recover a killed recording`
- `follow an imported line offline`
- `follow a recording back offline`

A screenshot, screen dump and log of each journey go to `--output`. `scripts/lib/emulator.sh` starts and stops the emulator for both this and the offline proof.

## Reproducible headless KVM emulator offline verification

1. **Serve verified regional trip packs on host loopback**:

   ```sh
   "$REPO_ROOT/talus" serve \
     -listen 127.0.0.1:18090 \
     -library "$REPO_ROOT/reference-data/pilot/library" \
     -pack "$REPO_ROOT/reference-data/pilot/leadville-trip" &
   TALUS_PID=$!
   ```

2. **Boot the workspace KVM AVD headlessly (`-no-window`) and install the debug APK**:

   ```sh
   export ANDROID_USER_HOME="$REPO_ROOT/.local-tmp/android"
   export ANDROID_AVD_HOME="$ANDROID_USER_HOME/avd"
   export ANDROID_TMP="$TMPDIR"
   ADB="$ANDROID_HOME/platform-tools/adb"

   "$ADB" start-server
   nice -n 10 "$ANDROID_HOME/emulator/emulator" -avd talus \
     -no-window -no-audio -no-boot-anim -no-metrics -no-snapshot \
     -gpu swiftshader_indirect &
   "$ADB" wait-for-device
   until [ "$("$ADB" shell getprop sys.boot_completed | tr -d '\r')" = "1" ]; do sleep 2; done

   "$ADB" install -r -g "$REPO_ROOT/apps/android/app/build/outputs/apk/debug/app-debug.apk"
   "$ADB" shell cmd location set-location-enabled true
   ```

3. **Download regional packs, cut over to Airplane Mode, record a 4-point GPX 1.1 trail, and cold-relaunch offline**:

   ```sh
   "$ADB" shell am start -W -n com.biermancollective.talus.app/dev.talus.mobile.MainActivity \
     --es manifest_url "http://10.0.2.2:18090/trip-pack/manifest.json"
   # Tap "Download trip pack" to verify and activate the full-bleed Apple Maps Topo basemap

   kill "$TALUS_PID"
   "$ADB" shell 'cmd connectivity airplane-mode enable; svc wifi disable; svc data disable'

   # Seed trailhead GPS fix, tap "Follow GPS" and "Record track" on the right control pill, and inject trail fixes:
   "$ADB" emu geo fix -106.2925 39.2508 3094
   "$ADB" emu geo fix -106.2990 39.2540 3105
   "$ADB" emu geo fix -106.3065 39.2575 3118
   "$ADB" emu geo fix -106.3140 39.2610 3132
   # Tap "Stop & save GPX", then cold-relaunch offline:

   "$ADB" shell am force-stop com.biermancollective.talus.app
   "$ADB" shell am start -W -n com.biermancollective.talus.app/dev.talus.mobile.MainActivity
   ```

4. **Capture screenshot and shut down the headless emulator**:

   ```sh
   "$ADB" exec-out screencap -p > apple-android-cockpit.png
   "$ADB" emu kill
   "$ADB" kill-server
   ```
