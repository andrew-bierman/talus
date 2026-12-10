# Talus for Android

Native Android client for Talus offline overlanding trip packs, built on the repository's stable toolchain baseline:

- **Kotlin** `2.4.21` + Compose compiler plugin
- **Jetpack Compose BOM** `2026.11.01` (Material 3, Daylight & Night Cabin palettes)
- **Android Gradle Plugin** `9.3.1`, **Android SDK** `37.1` (`buildToolsVersion = "37.0.0"`, `minSdk = 26`)
- **MapLibre Native** `13.8.0` rendering local `pmtiles://file:///.../map.pmtiles` vector basemaps, optional local raster/vector overlays, live GPS blue-dot markers, and offline GPX 1.1 polylines directly from device storage without external glyph or tile requests
- **Bundled SQLite** (`androidx.sqlite:sqlite-bundled:2.7.1`, with `sqlite-bundled-jvm` substituted on host unit tests) querying `search.sqlite` read-only via FTS5 token-prefix match and R-Tree `place_bounds` spatial filtering

## Capabilities

1. **Rig connection & multi-pack catalog inspection (`TalusApiClient`)**: Connects to a Talus rig root URL (resolving `services.PACK` from `GET /api/library`, checking `GET /health`, and listing sliced packs from `GET /api/packs`) or a direct `/trip-pack/manifest.json` URL. Previews pack title, WGS84 coverage bounds, total and per-file byte sizes, place count, license, and attribution before downloading.
2. **Multi-pack manager, resumable staged transfer & SHA-256 verification (`PackStore`)**: Stores multiple verified regional packs side-by-side under `files/packs/<pack-id>/`, downloads `map.pmtiles` and `search.sqlite` into `.partial` staging directories using HTTP `Range` + `If-Match` headers, verifies SHA-256 digests and exact file lengths against `manifest.json`, and atomically updates the `active` pack pointer across cold restarts. Supports instant offline pack switching (`Leadville`, `San Juans`, `Moab`, etc.) and clean pack deletion with automatic fallback to remaining verified packs.
3. **Live GPS blue-dot follow & offline GPX 1.1 breadcrumb recording (`TrackRecorder` + `LocationManager`)**: Subscribes to Android hardware/emulator GPS fixes (`LocationManager.GPS_PROVIDER`, working completely offline in Airplane Mode), renders a live blue-dot GPS marker with one-tap **Follow GPS** camera tracking, records `(lat, lon, ele, time)` breadcrumbs with live Haversine distance (`km` / `mi`) and point counts, and exports standard **GPX 1.1 XML** files under `files/tracks/*.gpx` that reload and render offline across cold restarts.
4. **Offline layer toggles & Daylight / Night Cabin themes (`MapStyleBuilder` + `MainActivity`)**: Material 3 **Layers** bottom sheet and quick theme chip toggling **Daylight** and low-glare **Night Cabin** themes, PMTiles basemap visibility, GPS/GPX track visibility, and optional local regional overlays (`hillshade.pmtiles`, `aerial.pmtiles`, `blm.*`, `mvum.*`, `contours.*` in the active pack or `files/overlays/`).

## Build and unit tests

Requires JDK 21+, Android SDK Platform `37.1`, and Build-Tools `37.0.0`. From `apps/android`:

```sh
./gradlew :app:testDebugUnitTest :app:assembleDebug
```

When using the workspace-local SDK/JDK toolchain under `.local-tmp/android` (pointing `TMPDIR` at disk-backed cache storage rather than `tmpfs`):

```sh
export REPO_ROOT="$(git rev-parse --show-toplevel)"
export JAVA_HOME="$REPO_ROOT/.local-tmp/android/jdk"
export ANDROID_HOME="$REPO_ROOT/.local-tmp/android/sdk"
export GRADLE_USER_HOME="$REPO_ROOT/.local-tmp/android/gradle-cache"
export TMPDIR="${TMPDIR:-$HOME/.cache/talus-android/tmp}"
mkdir -p "$TMPDIR"
export JAVA_TOOL_OPTIONS="-Djava.io.tmpdir=$TMPDIR -XX:+PerfDisableSharedMem"
export TALUS_PILOT_PACK_DIR="$REPO_ROOT/reference-data/pilot/leadville-trip"

cd "$REPO_ROOT/apps/android"
nice -n 10 ./gradlew --no-daemon --max-workers=3 :app:testDebugUnitTest :app:assembleDebug
```

`PackStoreTest` covers manifest validation, `/api/library` + `/api/packs` + `/health` rig discovery, HTTP `Range` resumption after mid-stream drops, SHA-256 corruption rejection while retaining a prior active pack, multi-pack install/list/switch/persist/delete flows, `TrackRecorder` GPX 1.1 XML serialization + XXE rejection + Haversine distance + cold-reload, local overlay discovery + Daylight / Night Cabin MapLibre style generation, and SQLite FTS5 + R-Tree search against the Leadville pilot pack.

## Reproducible headless KVM emulator offline verification (Multi-Pack + GPS GPX)

1. **Serve multiple verified regional trip packs on host loopback** (for example Leadville on `:18090` and San Juans on `:18091`):

   ```sh
   "$REPO_ROOT/talus" serve \
     -listen 127.0.0.1:18090 \
     -library "$REPO_ROOT/reference-data/pilot/library" \
     -pack "$REPO_ROOT/reference-data/pilot/leadville-trip" &
   TALUS_LEADVILLE_PID=$!

   "$REPO_ROOT/talus" serve \
     -listen 127.0.0.1:18091 \
     -library "$REPO_ROOT/reference-data/pilot/library" \
     -pack "$REPO_ROOT/.local-tmp/pilot/san-juans/trip-pack" &
   TALUS_SANJUANS_PID=$!
   ```

2. **Boot the workspace KVM AVD headlessly (`-no-window`) and install the debug APK with location permissions granted**:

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

3. **Download and SHA-256 verify both regional packs (`10.0.2.2` inside the emulator)**:

   ```sh
   "$ADB" shell am start -W -n dev.talus.mobile/.MainActivity \
     --es manifest_url "http://10.0.2.2:18091/trip-pack/manifest.json"
   # Tap "Download trip pack" (installs San Juan Mountains & Alpine Loop, CO)

   "$ADB" shell am start -W -n dev.talus.mobile/.MainActivity \
     --es manifest_url "http://10.0.2.2:18090/trip-pack/manifest.json"
   # Tap "Download trip pack" (installs Leadville, Colorado; Packs (2) now shows both verified packs)
   ```

4. **Stop all Talus servers, enable Airplane Mode, record a 4-point GPS GPX track, and cold-relaunch offline**:

   ```sh
   kill "$TALUS_LEADVILLE_PID" "$TALUS_SANJUANS_PID"
   "$ADB" shell 'cmd connectivity airplane-mode enable; svc wifi disable; svc data disable'

   # Tap "Follow GPS" and "Record track" in the app, then inject a 4-point trail (lon lat ele_m):
   "$ADB" emu geo fix -106.2925 39.2508 3094
   "$ADB" emu geo fix -106.2990 39.2540 3105
   "$ADB" emu geo fix -106.3065 39.2575 3118
   "$ADB" emu geo fix -106.3140 39.2610 3132
   # Tap "Stop & save GPX" to persist the GPX 1.1 trail under files/tracks/*.gpx

   "$ADB" shell am force-stop dev.talus.mobile
   "$ADB" shell am start -W -n dev.talus.mobile/.MainActivity
   ```

   Confirm **`Offline · Airplane mode`** is displayed, **`Packs (2)`** retains both SHA-256 verified regional packs for offline switching, the saved **GPX 1.1** trail polyline and distance reload onto the local MapLibre PMTiles map, and offline FTS5 + R-Tree search (`Leadville`) works with zero network connectivity.

5. **Capture screenshot and shut down the headless emulator**:

   ```sh
   "$ADB" exec-out screencap -p > android-v2-offline-trail.png
   "$ADB" emu kill
   "$ADB" kill-server
   ```
