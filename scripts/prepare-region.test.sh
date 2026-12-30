#!/usr/bin/env bash
# Fast offline checks for scripts/prepare-region.sh. Bad options must be refused
# before any build or download, and a failing vector encoder must report failure
# so the caller keeps the GeoJSON layer. `--self-test` covers full synthetic runs.
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
recipe="$script_dir/prepare-region.sh"
# shellcheck source=scripts/lib/tmpdir.sh
. "$script_dir/lib/tmpdir.sh"
tmp_base="$(talus_select_tmp_base 1048576 52 "$(dirname "$script_dir")")"
scratch="$(mktemp -d "$tmp_base/talus-region-test.XXXXXX")"
trap 'rm -rf -- "$scratch"' EXIT
mkdir -p "$scratch/bin" "$scratch/user"

fail() {
  echo "prepare-region.test.sh: $1" >&2
  exit 1
}

# An accepted bad option stops at the first of these instead of doing real work.
for tool in go bun curl docker; do
  printf '#!/bin/sh\nexit 97\n' > "$scratch/bin/$tool"
  chmod +x "$scratch/bin/$tool"
done

refuse() { # expected message, then prepare-region.sh arguments
  local want="$1" rc=0
  shift
  HOME="$scratch/user" PATH="$scratch/bin:$PATH" bash "$recipe" "$@" > "$scratch/log" 2>&1 || rc=$?
  [ "$rc" -eq 2 ] || fail "'$*' exited $rc, want 2"
  grep -Fq -- "$want" "$scratch/log" || fail "'$*' did not say '$want'"
}
for option in --region --id --bbox --out --title --osm-pbf --contour-interval; do
  refuse "$option needs a value" "$option"
done
for interval in 0 12.5 abc ""; do
  refuse "--contour-interval must be" --region moab-se-utah --synthetic --out "$scratch/out" --contour-interval "$interval"
done
refuse "--contour-interval must be" --region moab-se-utah --synthetic --out "$scratch/out" --contour-interval=0
refuse "--osm-pbf file not found" --region moab-se-utah --synthetic --out "$scratch/out" --osm-pbf "$scratch/missing.osm.pbf"
[ ! -e "$scratch/out" ] || fail "a refused option left an output directory"

# A source archive has no .git. The recipe must get past its worktree lookup,
# which used to exit 128 without a message, and reach the stubbed go build.
mkdir -p "$scratch/src/scripts" "$scratch/src/ui/vendor"
cp -R "$recipe" "$script_dir/lib" "$scratch/src/scripts/"
: > "$scratch/src/ui/vendor/maplibre-gl.mjs"
rc=0
HOME="$scratch/user" PATH="$scratch/bin:$PATH" TMPDIR="$tmp_base" GIT_CEILING_DIRECTORIES="$scratch" \
  bash "$scratch/src/scripts/prepare-region.sh" --region moab-se-utah --synthetic --out "$scratch/out" \
  > "$scratch/log" 2>&1 || rc=$?
[ "$rc" -eq 97 ] || fail "outside a git checkout the recipe exited $rc before its build step"

# Load the encoder from the recipe and call it the way the recipe does.
eval "$(sed -n -e '/^  encoder_failed() {$/,/^  }$/p' -e '/^  encode_vector_pmtiles() {$/,/^  }$/p' "$recipe")"
declare -F encode_vector_pmtiles >/dev/null || fail "encode_vector_pmtiles was not found in the recipe"
export WORK_TMP="$scratch" REGION_TITLE=Test BBOX=0,0,1,1 WEST=0 SOUTH=0 EAST=1 NORTH=1
VECTOR_ENCODER=none
available=""
broken=""
has_gis_tool() { [[ " $available " == *" $1 "* ]]; }
run_gis() {
  if [ "$1" = tippecanoe ]; then echo partial > "$scratch/layer.pmtiles"; fi
  if [ "$1" = "$broken" ]; then echo "$1 broke" >&2; return 1; fi
}
encode() { encode_vector_pmtiles "$scratch/in.geojson" "$scratch/layer.pmtiles" land 5 14 polygons 2> "$scratch/log"; }
for case in "tippecanoe:tippecanoe" "tippecanoe:pmtiles" "ogr2ogr pmtiles:ogr2ogr" "ogr2ogr pmtiles:pmtiles"; do
  available="${case%%:*}"
  broken="${case#*:}"
  if encode; then
    fail "a failing $broken with '$available' was reported as an encoded layer"
  fi
  [ ! -e "$scratch/layer.pmtiles" ] || fail "a failing $broken left a partial archive"
  grep -Fq "$broken broke" "$scratch/log" || fail "the $broken error was hidden"
done
[ "$VECTOR_ENCODER" = none ] || fail "a failed encoder was recorded as $VECTOR_ENCODER"
available=tippecanoe
broken=""
encode || fail "a working encoder was reported as failed"
[ "$VECTOR_ENCODER" = tippecanoe ] || fail "the encoder was recorded as $VECTOR_ENCODER"

# Offline fault-injection tests for Stage 2 BLM SMA & USFS MVUM ArcGIS downloads.
arcgis_script="$script_dir/lib/arcgis-acquire.py"
[ -f "$arcgis_script" ] || fail "missing $arcgis_script"
python3 - "$arcgis_script" "$scratch" <<'PY'
import http.server, json, os, socketserver, subprocess, sys, threading, urllib.parse

arcgis_script, scratch = sys.argv[1:3]

state = {"mode": "bisect"}

class MockArcGISHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        return

    def send_json(self, obj, status=200, truncate_len=None):
        body = json.dumps(obj).encode("utf-8")
        if truncate_len is not None:
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body[:truncate_len])
            return
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        params = urllib.parse.parse_qs(self.rfile.read(length).decode("utf-8"))
        is_blm = self.path.startswith("/blm/")
        mode = state["mode"]

        if params.get("returnIdsOnly") == ["true"]:
            if mode == "ids_error" and is_blm:
                self.send_json({"error": {"code": 500, "message": "ArcGIS backend timeout"}})
                return
            if mode == "ids_truncated" and is_blm:
                self.send_json({"objectIdFieldName": "OBJECTID", "objectIds": [1, 2], "exceededTransferLimit": True})
                return
            if mode == "truncated_http" and is_blm:
                self.send_json({"objectIdFieldName": "OBJECTID", "objectIds": [1, 2, 3]}, truncate_len=15)
                return
            ids = [10, 20, 30, 40] if is_blm else [101, 102]
            self.send_json({"objectIdFieldName": "OBJECTID", "objectIds": ids})
            return

        req_ids = [int(x) for x in params.get("objectIds", [""])[0].split(",") if x]
        if mode == "bisect" and is_blm and len(req_ids) > 2:
            self.send_json({"type": "FeatureCollection", "exceededTransferLimit": True, "features": []})
            return
        if mode == "silent_drop" and is_blm:
            # Drop objectId 30 without setting exceededTransferLimit (silent partial download).
            req_ids = [oid for oid in req_ids if oid != 30]
        if mode == "mvum_silent_drop" and not is_blm:
            req_ids = [oid for oid in req_ids if oid != 102]

        feats = []
        for oid in req_ids:
            if is_blm:
                feats.append({
                    "type": "Feature",
                    "id": oid,
                    "geometry": {"type": "Polygon", "coordinates": [[[-106.3, 39.2], [-106.2, 39.2], [-106.2, 39.3], [-106.3, 39.3], [-106.3, 39.2]]]},
                    "properties": {"OBJECTID": oid, "adm_manage": "ST" if oid == 20 else "BLM", "ADMIN_ST": "CO"},
                })
            else:
                feats.append({
                    "type": "Feature",
                    "id": oid,
                    "geometry": {"type": "LineString", "coordinates": [[-106.3, 39.2], [-106.2, 39.3]]},
                    "properties": {"OBJECTID": oid, "NAME": f"Road {oid}"},
                })
        self.send_json({"type": "FeatureCollection", "features": feats})

class ReuseTCPServer(socketserver.TCPServer):
    allow_reuse_address = True

server = ReuseTCPServer(("127.0.0.1", 0), MockArcGISHandler)
port = server.server_address[1]
thread = threading.Thread(target=server.serve_forever, daemon=True)
thread.start()

env = dict(os.environ, TALUS_ARCGIS_RETRY_DELAY="0")
blm_url = f"http://127.0.0.1:{port}/blm"
mvum_url = f"http://127.0.0.1:{port}/mvum"

def run_case(mode, subdir):
    state["mode"] = mode
    out_dir = os.path.join(scratch, subdir)
    os.makedirs(out_dir, exist_ok=True)
    return out_dir, subprocess.run(
        [sys.executable, arcgis_script, blm_url, mvum_url, "-106.55,39.13,-106.14,39.40", out_dir, "colorado"],
        capture_output=True, text=True, env=env,
    )

try:
    # 1. Oversized batch with exceededTransferLimit=true bisects and completes cleanly.
    out_ok, res = run_case("bisect", "arcgis-ok")
    assert res.returncode == 0, f"bisect failed: {res.stderr}"
    counts = json.load(open(os.path.join(out_ok, "overlay-counts.json")))
    assert counts["verifiedComplete"] is True
    assert counts["blmExpectedIds"] == 4 and counts["blmReceivedIds"] == 4 and counts["blmFeatures"] == 4
    assert counts["mvumExpectedIds"] == 2 and counts["mvumReceivedIds"] == 2 and counts["mvumFeatures"] == 2
    land = json.load(open(os.path.join(out_ok, "land.geojson")))
    agencies = {f["properties"]["OBJECTID"]: f["properties"]["agency"] for f in land["features"]}
    assert agencies == {10: "BLM", 20: "STATE", 30: "BLM", 40: "BLM"}, agencies

    # 2. Silent partial download (dropped BLM objectId without exceededTransferLimit) MUST fail.
    out_drop, res = run_case("silent_drop", "arcgis-drop")
    assert res.returncode != 0, "silent BLM drop was accepted"
    assert "Partial/truncated download" in res.stderr, res.stderr
    assert not os.path.exists(os.path.join(out_drop, "land.geojson"))

    # 3. Silent partial download on USFS MVUM MUST fail.
    out_mvum, res = run_case("mvum_silent_drop", "arcgis-mvum-drop")
    assert res.returncode != 0, "silent MVUM drop was accepted"
    assert "Partial/truncated download" in res.stderr, res.stderr
    assert not os.path.exists(os.path.join(out_mvum, "mvum.geojson"))

    # 4. ArcGIS HTTP 200 JSON {"error": ...} on returnIdsOnly MUST fail (never silently skip).
    out_err, res = run_case("ids_error", "arcgis-ids-error")
    assert res.returncode != 0, "ArcGIS returnIdsOnly error was accepted"
    assert "ArcGIS returnIdsOnly error" in res.stderr, res.stderr

    # 5. Truncated returnIdsOnly (exceededTransferLimit=true) MUST fail.
    out_trunc_ids, res = run_case("ids_truncated", "arcgis-ids-trunc")
    assert res.returncode != 0, "truncated returnIdsOnly was accepted"
    assert "exceededTransferLimit=true" in res.stderr, res.stderr

    # 6. Truncated HTTP body (Content-Length mismatch) MUST fail.
    out_trunc_http, res = run_case("truncated_http", "arcgis-http-trunc")
    assert res.returncode != 0, "truncated HTTP body was accepted"
finally:
    server.shutdown()
    server.server_close()
PY

# Offline provenance receipt checks for scripts/naip.sh and scripts/terrain.sh using stub GIS binaries.
stub_bin="$scratch/gis-bin"
mkdir -p "$stub_bin"
cat > "$stub_bin/gdalinfo" <<'STUB'
#!/bin/sh
target=""
for a in "$@"; do target="$a"; done
case "$target" in
  *elevation-30m.tif)
    printf '{"size":[1194,981],"bands":[{"type":"Float32","minimum":2800.0,"maximum":4300.0,"metadata":{"":{"STATISTICS_VALID_PERCENT":"100"}}}]}'
    ;;
  *naip-z17.tif|*aerial-z13.tif)
    printf '{"size":[3200,3200],"bands":[{"type":"Byte","minimum":1,"maximum":250,"mean":110},{"type":"Byte","minimum":1,"maximum":250,"mean":120},{"type":"Byte","minimum":1,"maximum":250,"mean":130}]}'
    ;;
esac
STUB
cat > "$stub_bin/gdal_translate" <<'STUB'
#!/bin/sh
out=""
for a in "$@"; do out="$a"; done
printf 'mbtiles-fixture' > "$out"
STUB
cat > "$stub_bin/gdalwarp" <<'STUB'
#!/bin/sh
out=""
for a in "$@"; do out="$a"; done
printf 'warped-fixture' > "$out"
STUB
cat > "$stub_bin/gdaldem" <<'STUB'
#!/bin/sh
out=""
for a in "$@"; do out="$a"; done
printf 'hillshade-fixture' > "$out"
STUB
cat > "$stub_bin/gdaladdo" <<'STUB'
#!/bin/sh
exit 0
STUB
cat > "$stub_bin/gdalbuildvrt" <<'STUB'
#!/bin/sh
exit 0
STUB
cat > "$stub_bin/pmtiles" <<'STUB'
#!/bin/sh
if [ "$1" = "convert" ]; then
  printf 'pmtiles-fixture' > "$3"
fi
exit 0
STUB
chmod +x "$stub_bin"/*

# NAIP rebuild emits valid provenance.json and rejects signed-token leakage.
mkdir -p "$scratch/naip-in" "$scratch/naip-bad"
printf 'naip-tif-bytes' > "$scratch/naip-in/naip-z17.tif"
printf 'Retrieved 2026-01-01T00:00:00Z\n' > "$scratch/naip-in/source.txt"
printf '[{"id":"co_2023_01","datetime":"2023-08-01T00:00:00Z","year":2023,"epsg":26913,"gsd":0.6,"href":"https://naipeuwest.blob.core.windows.net/naip/v002/co/2023/sample.tif"}]' > "$scratch/naip-in/stac-items.json"
PATH="$stub_bin:$PATH" sh "$script_dir/naip.sh" "$scratch/naip-out" "$scratch/naip-in"
jq -e '.schemaVersion == 1 and .dataset == "leadville-naip" and .source.acquisitionYear == 2023 and (.artifacts["naip.pmtiles"].sha256 | test("^[0-9a-f]{64}$"))' "$scratch/naip-out/provenance.json" >/dev/null || fail "naip.sh did not emit valid provenance.json"
cp "$scratch/naip-in/naip-z17.tif" "$scratch/naip-in/stac-items.json" "$scratch/naip-bad/"
printf 'leaked sig=secret123\n' > "$scratch/naip-bad/source.txt"
if PATH="$stub_bin:$PATH" sh "$script_dir/naip.sh" "$scratch/naip-bad-out" "$scratch/naip-bad" 2>/dev/null; then
  fail "naip.sh accepted a source.txt containing a leaked SAS token"
fi
[ ! -e "$scratch/naip-bad-out" ] || fail "rejected naip.sh run left output directory"

# Terrain rebuild emits valid provenance.json and rejects non-200 DEM headers.
mkdir -p "$scratch/terrain-in" "$scratch/terrain-bad"
printf 'elev-tif-bytes' > "$scratch/terrain-in/elevation-30m.tif"
printf 'aerial-tif-bytes' > "$scratch/terrain-in/aerial-z13.tif"
printf 'Retrieved 2026-01-01T00:00:00Z\n' > "$scratch/terrain-in/source.txt"
printf 'HTTP/1.1 200 OK\r\nETag: "abc123"\r\nContent-Length: 420000\r\n' > "$scratch/terrain-in/dem-headers.txt"
printf '{"tileInfo":{"spatialReference":{"latestWkid":3857},"rows":256,"cols":256}}' > "$scratch/terrain-in/imagery-service.json"
PATH="$stub_bin:$PATH" sh "$script_dir/terrain.sh" "$scratch/terrain-out" "$scratch/terrain-in"
jq -e '.schemaVersion == 1 and .dataset == "leadville-terrain" and .sources.demEtag == "\"abc123\"" and (.artifacts | length == 4)' "$scratch/terrain-out/provenance.json" >/dev/null || fail "terrain.sh did not emit valid provenance.json"
cp "$scratch/terrain-in/elevation-30m.tif" "$scratch/terrain-in/aerial-z13.tif" "$scratch/terrain-in/source.txt" "$scratch/terrain-in/imagery-service.json" "$scratch/terrain-bad/"
printf 'HTTP/1.1 503 Service Unavailable\r\n' > "$scratch/terrain-bad/dem-headers.txt"
if PATH="$stub_bin:$PATH" sh "$script_dir/terrain.sh" "$scratch/terrain-bad-out" "$scratch/terrain-bad" 2>/dev/null; then
  fail "terrain.sh accepted HTTP 503 dem-headers.txt"
fi
[ ! -e "$scratch/terrain-bad-out" ] || fail "rejected terrain.sh run left output directory"

echo "prepare-region option, encoder, ArcGIS partial-download, and provenance tests passed"
