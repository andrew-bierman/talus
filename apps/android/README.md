# Talus for Android

Native Android client for Talus offline overlanding trip packs, built on the repository's stable toolchain baseline:

- **Kotlin** `2.4.21` + Compose compiler plugin
- **Jetpack Compose BOM** `2026.11.01` (Material 3)
- **Android Gradle Plugin** `9.3.1`, **Android SDK** `37.1` (`buildToolsVersion = "37.0.0"`, `minSdk = 26`)
- **MapLibre Native** `13.8.0` rendering local `pmtiles://file:///.../map.pmtiles` directly from device storage without external glyph or tile requests
- **Bundled SQLite** (`androidx.sqlite:sqlite-bundled:2.7.1`, with `sqlite-bundled-jvm` substituted on host unit tests) querying `search.sqlite` read-only via FTS5 token-prefix match and R-Tree `place_bounds` spatial filtering

## Capabilities

1. **Rig connection & pack inspection (`TalusApiClient`)**: Connects to either a Talus rig root URL (resolving `services.PACK` from `GET /api/library` and checking `GET /health`) or a direct `/trip-pack/manifest.json` URL. Previews pack title, WGS84 coverage bounds, total and per-file byte sizes, place count, license, and attribution before downloading.
2. **Resumable staged transfer & SHA-256 verification (`PackStore`)**: Downloads `map.pmtiles` and `search.sqlite` into a `.partial` staging directory using `Range` + `If-Match` headers, verifies SHA-256 digests and exact file lengths against `manifest.json`, and atomically promotes the verified pack and `active` pointer. Corrupted or interrupted transfers are rejected cleanly while retaining any previously active verified pack.
3. **Full offline playback (`MainActivity`)**: Displays live connectivity / airplane-mode status (`Offline · Airplane mode` / `Offline · No network`), renders local `map.pmtiles` vector layers (`earth`, `landcover`, `landuse`, `water`, `buildings`, `boundaries`, `roads`, `pois`) with MapLibre Native, queries `search.sqlite` locally (FTS5 + R-Tree bounds), and centers the map with a GeoJSON pin on selected places.

## Build and unit tests

Requires JDK 21+, Android SDK Platform `37.1`, and Build-Tools `37.0.0`. From `apps/android`:

```sh
./gradlew :app:testDebugUnitTest :app:assembleDebug
```

When using the workspace-local SDK/JDK toolchain under `.local-tmp/android` (and a writable `TMPDIR` when `/tmp` is constrained):

```sh
export REPO_ROOT="$(git rev-parse --show-toplevel)"
export JAVA_HOME="$REPO_ROOT/.local-tmp/android/jdk"
export ANDROID_HOME="$REPO_ROOT/.local-tmp/android/sdk"
export GRADLE_USER_HOME="$REPO_ROOT/.local-tmp/android/gradle-cache"
export TMPDIR="${TMPDIR:-$REPO_ROOT/.local-tmp/android/tmp}"
export JAVA_TOOL_OPTIONS="-Djava.io.tmpdir=$TMPDIR -XX:+PerfDisableSharedMem"
export TALUS_PILOT_PACK_DIR="$REPO_ROOT/reference-data/pilot/leadville-trip"

cd "$REPO_ROOT/apps/android"
./gradlew --no-daemon :app:testDebugUnitTest :app:assembleDebug
```

`PackStoreTest` covers manifest validation (path traversal, non-PMTiles formats, digest/bounds/source checks), OpenAPI `/api/library` + `/health` rig discovery, HTTP `Range` resumption after mid-stream socket drops, SHA-256 corruption rejection while retaining a prior active pack, SQLite FTS5 + R-Tree spatial search, and verification against the Leadville pilot pack when `TALUS_PILOT_PACK_DIR` is present.

## Reproducible headless KVM emulator offline verification (FL-10 / Issue #5)

1. **Serve the verified Leadville trip pack on host loopback**:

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
   "$ANDROID_HOME/emulator/emulator" -avd talus \
     -no-window -no-audio -no-boot-anim -no-metrics -no-snapshot \
     -gpu swiftshader_indirect &
   EMU_PID=$!
   "$ADB" wait-for-device
   until [ "$("$ADB" shell getprop sys.boot_completed | tr -d '\r')" = "1" ]; do sleep 2; done

   "$ADB" install -r "$REPO_ROOT/apps/android/app/build/outputs/apk/debug/app-debug.apk"
   ```

3. **Connect to the rig (`10.0.2.2:18090` inside the emulator) and download + SHA-256 verify the pack**:

   ```sh
   "$ADB" shell am start -W -n dev.talus.mobile/.MainActivity \
     --es manifest_url "http://10.0.2.2:18090/trip-pack/manifest.json"
   ```

   Tap **Inspect pack** to preview metadata, then tap **Download trip pack** and wait for `SHA-256 verified · 2.99 MB · 133 places` and the local PMTiles map to appear.

4. **Cut all connectivity, stop Talus, cold-relaunch, and verify offline map + search**:

   ```sh
   kill "$TALUS_PID"
   "$ADB" shell 'cmd connectivity airplane-mode enable; svc wifi disable; svc data disable'
   "$ADB" shell am force-stop dev.talus.mobile
   "$ADB" shell am start -W -n dev.talus.mobile/.MainActivity
   ```

   Confirm the **`Offline · Airplane mode`** badge is shown, local `map.pmtiles` renders Leadville streets/buildings/water/landcover without any server or network routes, and searching **`Leadville`** returns local SQLite FTS5 + R-Tree matches (`Leadville`, `Leadville Junction`, `Leadville North`, etc.) and centers the map with a pin at `39.2508°N, 106.2925°W`.

5. **Capture screenshot and shut down headless emulator**:

   ```sh
   "$ADB" exec-out screencap -p > offline-leadville-android.png
   "$ADB" emu kill
   ```
