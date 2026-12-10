# Talus for Android

Native Android field cartography client for Talus offline overlanding trip packs, built on the repository's stable toolchain baseline:

- **Kotlin** `2.4.21` + Compose compiler plugin
- **Jetpack Compose BOM** `2026.11.01` (Material 3, Precision Cartographic Daylight & Night Cabin palettes)
- **Android Gradle Plugin** `9.3.1`, **Android SDK** `37.1` (`buildToolsVersion = "37.0.0"`, `minSdk = 26`)
- **MapLibre Native** `13.8.0` rendering a full-bleed edge-to-edge `pmtiles://file:///.../map.pmtiles` vector canvas, optional local raster/vector overlays, live GPS blue-dot markers, and offline GPX 1.1 polylines directly from device storage without external glyph or tile requests
- **Bundled SQLite** (`androidx.sqlite:sqlite-bundled:2.7.1`, with `sqlite-bundled-jvm` substituted on host unit tests) querying `search.sqlite` read-only via FTS5 token-prefix match and R-Tree `place_bounds` spatial filtering

## Capabilities

1. **Full-bleed map-first mobile cockpit (`MainActivity`)**: Edge-to-edge MapLibre Native canvas occupying 85%+ of the viewport, paired with an architectural floating top omnibox (`Find a place…`, active pack summary, `Packs (N)` & `Rig sync` drawer triggers, and live connectivity status), a right-side precision vector tool rail (**Layers**, **Daylight / Night Cabin**, **Follow GPS**, and **Record / Stop GPX**), and a bottom tabular telemetry bar (`lat/lon`, elevation, active GPX trail, and `Tracks (N)` trigger).
2. **Rig connection & multi-pack catalog inspection (`TalusApiClient`)**: Connects to a Talus rig root URL (resolving `services.PACK` from `GET /api/library`, checking `GET /health`, and listing sliced packs from `GET /api/packs`) or a direct `/trip-pack/manifest.json` URL. Previews pack title, WGS84 coverage bounds, byte sizes, place count, license, and attribution before downloading.
3. **Multi-pack manager, resumable staged transfer & SHA-256 verification (`PackStore`)**: Stores multiple verified regional packs side-by-side under `files/packs/<pack-id>/`, stages `map.pmtiles` and `search.sqlite` via HTTP `Range` + `If-Match`, verifies SHA-256 digests and exact byte lengths against `manifest.json`, and atomically updates the `active` pack pointer across cold restarts. Supports instant offline pack switching and clean pack deletion inside a hairline Material 3 bottom sheet.
4. **Live GPS blue-dot follow & offline GPX 1.1 breadcrumb recording (`TrackRecorder` + `LocationManager`)**: Subscribes to Android hardware/emulator GPS fixes (`LocationManager.GPS_PROVIDER`, working completely offline in Airplane Mode), renders a live blue-dot GPS marker with one-tap **Follow GPS** camera tracking, records `(lat, lon, ele, time)` breadcrumbs with live Haversine distance (`km` / `mi`), and exports standard **GPX 1.1 XML** files under `files/tracks/<id>.gpx` that reload across cold restarts.
5. **Offline layer toggles & Daylight / Night Cabin themes (`MapStyleBuilder`)**: Hairline Material 3 **Layers** bottom sheet toggling **Daylight** and low-glare **Night Cabin** themes, PMTiles basemap visibility, GPS/GPX track visibility, and optional local regional overlays (`hillshade.pmtiles`, `aerial.pmtiles`, `blm.*`, `mvum.*`, `contours.*`).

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
export TMPDIR="${TMPDIR:-$HOME/.cache/talus-android-ux/tmp}"
mkdir -p "$TMPDIR"
export JAVA_TOOL_OPTIONS="-Djava.io.tmpdir=$TMPDIR -XX:+PerfDisableSharedMem"
export TALUS_PILOT_PACK_DIR="$REPO_ROOT/reference-data/pilot/leadville-trip"

cd "$REPO_ROOT/apps/android"
nice -n 10 ./gradlew --no-daemon --max-workers=3 :app:testDebugUnitTest :app:assembleDebug
```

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
   "$ADB" shell am start -W -n dev.talus.mobile/.MainActivity \
     --es manifest_url "http://10.0.2.2:18090/trip-pack/manifest.json"
   # Tap "Download trip pack" to verify and activate the full-bleed PMTiles map

   kill "$TALUS_PID"
   "$ADB" shell 'cmd connectivity airplane-mode enable; svc wifi disable; svc data disable'

   # Seed trailhead GPS fix, tap "Follow GPS" and "Record track" on the right tool rail, and inject trail fixes:
   "$ADB" emu geo fix -106.2925 39.2508 3094
   "$ADB" emu geo fix -106.2990 39.2540 3105
   "$ADB" emu geo fix -106.3065 39.2575 3118
   "$ADB" emu geo fix -106.3140 39.2610 3132
   # Tap "Stop & save GPX" on the crimson recording pill, then cold-relaunch offline:

   "$ADB" shell am force-stop dev.talus.mobile
   "$ADB" shell am start -W -n dev.talus.mobile/.MainActivity
   ```

4. **Capture screenshot and shut down the headless emulator**:

   ```sh
   "$ADB" exec-out screencap -p > android-v3-fullbleed-cockpit.png
   "$ADB" emu kill
   "$ADB" kill-server
   ```
