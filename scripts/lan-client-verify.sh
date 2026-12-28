#!/usr/bin/env bash
set -euo pipefail

# Second-device WAN-disconnected LAN verification client for the Leadville pilot (#2).
# Run from a second physical device (laptop/workstation) on the same LAN/Wi-Fi as a Talus rig
# to verify basemap, terrain, imagery, knowledge (Kiwix), regional search, routing (+ MVUM
# disclaimer), companion Martin tile server, /api/discovery, and WAN isolation in one pass.

usage() {
  cat <<'USAGE'
Usage: scripts/lan-client-verify.sh --url http://<rig-lan-ip>:8090 [options]

Options:
  --url URL            Base URL of the Talus rig on the LAN (required, e.g. http://192.168.8.10:8090)
  --query TEXT         Search query to probe (default: Leadville)
  --bbox W,S,E,N       Bounding box for /api/search (default: -106.55,39.13,-106.14,39.40)
  --timeout SEC        Per-request HTTP timeout in seconds (default: 10)
  --allow-wan          Allow passing even if public WAN is reachable (records wanDisconnected=false)
  --json               Print structured JSON receipt instead of Markdown summary
  --output FILE        Write JSON receipt to FILE in addition to stdout output
  -h, --help           Show this help text

Environment overrides (primarily for automated tests):
  TALUS_LAN_WAN_PROBE_ADDR   host:port used for WAN-isolation probe (default: 1.1.1.1:443)
  TALUS_LAN_TREAT_AS_REMOTE  set to 1 to enforce non-loopback service URL checks on loopback --url
USAGE
}

BASE_URL=""
QUERY="Leadville"
BBOX="-106.55,39.13,-106.14,39.40"
TIMEOUT="10"
ALLOW_WAN="0"
AS_JSON="0"
OUTPUT_FILE=""

while [ $# -gt 0 ]; do
  case "$1" in
    --url)
      [ $# -ge 2 ] || { echo "error: --url requires a value" >&2; exit 2; }
      BASE_URL="$2"
      shift 2
      ;;
    --url=*)
      BASE_URL="${1#--url=}"
      shift
      ;;
    --query)
      [ $# -ge 2 ] || { echo "error: --query requires a value" >&2; exit 2; }
      QUERY="$2"
      shift 2
      ;;
    --query=*)
      QUERY="${1#--query=}"
      shift
      ;;
    --bbox)
      [ $# -ge 2 ] || { echo "error: --bbox requires a value" >&2; exit 2; }
      BBOX="$2"
      shift 2
      ;;
    --bbox=*)
      BBOX="${1#--bbox=}"
      shift
      ;;
    --timeout)
      [ $# -ge 2 ] || { echo "error: --timeout requires a value" >&2; exit 2; }
      TIMEOUT="$2"
      shift 2
      ;;
    --timeout=*)
      TIMEOUT="${1#--timeout=}"
      shift
      ;;
    --allow-wan)
      ALLOW_WAN="1"
      shift
      ;;
    --json)
      AS_JSON="1"
      shift
      ;;
    --output)
      [ $# -ge 2 ] || { echo "error: --output requires a value" >&2; exit 2; }
      OUTPUT_FILE="$2"
      shift 2
      ;;
    --output=*)
      OUTPUT_FILE="${1#--output=}"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "error: unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [ -z "$BASE_URL" ]; then
  echo "error: --url is required" >&2
  usage >&2
  exit 2
fi

if ! command -v python3 >/dev/null 2>&1; then
  echo "error: python3 is required" >&2
  exit 2
fi

python3 - "$BASE_URL" "$QUERY" "$BBOX" "$TIMEOUT" "$ALLOW_WAN" "$AS_JSON" "$OUTPUT_FILE" <<'PY'
import datetime
import ipaddress
import json
import os
import platform
import socket
import statistics
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

base_url = sys.argv[1].rstrip("/")
query = sys.argv[2]
bbox = sys.argv[3]
try:
    timeout = float(sys.argv[4])
    if timeout <= 0:
        raise ValueError
except ValueError:
    print(f"error: invalid --timeout {sys.argv[4]!r}", file=sys.stderr)
    sys.exit(2)
allow_wan = sys.argv[5] == "1"
as_json = sys.argv[6] == "1"
output_file = sys.argv[7]

parsed_base = urllib.parse.urlparse(base_url)
if parsed_base.scheme not in ("http", "https") or not parsed_base.hostname:
    print(f"error: invalid --url {base_url!r} (expected http:// or https:// URL)", file=sys.stderr)
    sys.exit(2)


def is_loopback_host(host: str) -> bool:
    if not host:
        return True
    h = host.strip().lower().rstrip(".")
    if h in ("localhost", "ip6-localhost", "ip6-loopback"):
        return True
    try:
        return ipaddress.ip_address(h).is_loopback
    except ValueError:
        return False


remote_target = (not is_loopback_host(parsed_base.hostname)) or (
    os.environ.get("TALUS_LAN_TREAT_AS_REMOTE", "0") == "1"
)

checks = []
details = {}


def record(name: str, ok: bool, detail: str, extra: dict | None = None):
    item = {"name": name, "ok": bool(ok), "detail": detail}
    if extra:
        item["extra"] = extra
    checks.append(item)


def http_req(url: str, *, method: str = "GET", headers: dict | None = None, body: bytes | None = None):
    req = urllib.request.Request(url, data=body, headers=headers or {}, method=method)
    t0 = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = resp.read()
            ms = round((time.perf_counter() - t0) * 1000.0, 1)
            return resp.status, dict(resp.headers.items()), data, ms, None
    except urllib.error.HTTPError as err:
        ms = round((time.perf_counter() - t0) * 1000.0, 1)
        data = err.read() if hasattr(err, "read") else b""
        return err.code, dict(err.headers.items()) if err.headers else {}, data, ms, f"HTTP {err.code}"
    except Exception as exc:
        ms = round((time.perf_counter() - t0) * 1000.0, 1)
        return 0, {}, b"", ms, str(exc)


def get_json(path: str):
    url = base_url + path
    st, _, data, ms, err = http_req(url, headers={"Accept": "application/json"})
    if err or st != 200:
        return st, None, ms, err or f"HTTP {st}"
    try:
        return st, json.loads(data.decode("utf-8")), ms, None
    except Exception as exc:
        return st, None, ms, f"invalid JSON: {exc}"


# 1. Health
st, health, ms, err = get_json("/health")
if health and health.get("status") == "ready":
    record("health", True, f"ready ({ms} ms)")
else:
    record("health", False, f"/health failed: {err or health}")

# 2. Discovery
st, disc, ms, err = get_json("/api/discovery")
if isinstance(disc, dict) and disc:
    details["discovery"] = disc
    record("discovery", True, f"ok ({ms} ms)")
else:
    record("discovery", False, f"/api/discovery failed: {err or st}")

# 3. Capabilities (core 6 + companion 3)
required_caps = ("basemap", "terrain", "imagery", "overlays", "search", "routing", "martin", "kiwix", "tripPack")
st, caps, ms, err = get_json("/api/capabilities")
if isinstance(caps, dict):
    cap_map = caps.get("capabilities", caps)
    not_ready = []
    states = {}
    for key in required_caps:
        item = cap_map.get(key)
        state = item.get("state") if isinstance(item, dict) else item
        states[key] = state
        if state != "ready":
            not_ready.append(f"{key}={state!r}")
    details["capabilities"] = states
    if not not_ready:
        record("capabilities", True, f"{len(required_caps)}/{len(required_caps)} ready ({ms} ms)")
    else:
        record("capabilities", False, "not ready: " + ", ".join(not_ready))
else:
    record("capabilities", False, f"/api/capabilities failed: {err or st}")

# 4. Library & PMTiles HTTP 206 range reads across basemap, terrain, imagery
st, lib, ms, err = get_json("/api/library")
services = {}
if isinstance(lib, dict):
    entries = lib.get("entries") or []
    unavailable = lib.get("unavailable") or []
    services = lib.get("services") or {}
    roles_present = sorted({str(e.get("role", "")).lower() for e in entries if e.get("role")})
    missing_roles = [r for r in ("basemap", "terrain", "imagery") if r not in roles_present]
    details["library"] = {
        "entryCount": len(entries),
        "unavailable": unavailable,
        "roles": roles_present,
        "archives": [
            {
                "id": e.get("id", ""),
                "title": e.get("title", ""),
                "role": e.get("role", ""),
                "vintage": e.get("vintage", ""),
                "bytes": e.get("bytes", 0),
            }
            for e in entries
        ],
    }
    if unavailable:
        record("library", False, f"{len(unavailable)} unavailable archive(s): {unavailable}")
    elif missing_roles:
        record("library", False, f"missing required layer roles: {', '.join(missing_roles)} (have: {roles_present})")
    else:
        record("library", True, f"{len(entries)} archive(s), roles={','.join(roles_present)} ({ms} ms)")

    # Probe HTTP 206 PMTiles magic header on basemap, terrain, imagery archives
    pmtiles_targets = [
        e for e in entries
        if str(e.get("role", "")).lower() in ("basemap", "terrain", "imagery")
        and str(e.get("format", "pmtiles")).lower() in ("", "pmtiles")
    ]
    bad_ranges = []
    verified_ranges = []
    for e in pmtiles_targets:
        aid = e.get("id", "")
        role = e.get("role", "")
        rst, _, rdata, rms, rerr = http_req(
            f"{base_url}/archives/{urllib.parse.quote(aid, safe='')}",
            headers={"Range": "bytes=0-126"},
        )
        if rerr or rst != 206 or len(rdata) < 8 or not rdata.startswith(b"PMTiles\x03"):
            bad_ranges.append(f"{role}:{aid} (status={rst}, bytes={len(rdata)}, err={rerr or 'bad magic'})")
        else:
            verified_ranges.append({"id": aid, "role": role, "ms": rms})
    if not pmtiles_targets:
        record("pmtiles_range", False, "no basemap/terrain/imagery PMTiles archives found")
    elif bad_ranges:
        record("pmtiles_range", False, "; ".join(bad_ranges))
    else:
        record("pmtiles_range", True, f"{len(verified_ranges)} PMTiles layer(s) verified via HTTP 206 PMTiles v3")
else:
    record("library", False, f"/api/library failed: {err or st}")
    record("pmtiles_range", False, "skipped: /api/library failed")

# 5. Regional Search (cold + 3 warm probes)
search_qs = urllib.parse.urlencode({"q": query, "bbox": bbox, "limit": 5})
search_path = f"/api/search?{search_qs}"
st, search_data, cold_ms, err = get_json(search_path)
if isinstance(search_data, dict):
    results = search_data.get("results") or []
    matched = [r for r in results if query.lower() in str(r.get("name", "")).lower()]
    warm_times = []
    for _ in range(3):
        _, _, wms, werr = get_json(search_path)
        if not werr:
            warm_times.append(wms)
    warm_med = round(statistics.median(warm_times), 1) if warm_times else cold_ms
    details["search"] = {
        "query": query,
        "count": len(results),
        "topHit": results[0].get("name") if results else None,
        "coldMs": cold_ms,
        "warmMedianMs": warm_med,
    }
    if matched:
        record("search", True, f"{len(results)} hit(s), top={results[0].get('name')!r} (cold={cold_ms}ms, warm={warm_med}ms)")
    else:
        record("search", False, f"no hit matching {query!r} (count={len(results)})")
else:
    record("search", False, f"/api/search failed: {err or st}")

# 6. Routing + elevation profile + MVUM disclaimer
route_payload = json.dumps({
    "costing": "auto",
    "waypoints": [
        {"longitude": -106.2925, "latitude": 39.2508, "name": "Leadville"},
        {"longitude": -106.4250, "latitude": 39.1605, "name": "Halfmoon"},
    ],
}).encode("utf-8")
rst, _, rdata, rms, rerr = http_req(
    base_url + "/api/route",
    method="POST",
    headers={"Content-Type": "application/json", "Accept": "application/json"},
    body=route_payload,
)
if not rerr and rst == 200:
    try:
        route = json.loads(rdata.decode("utf-8"))
    except Exception as exc:
        route = None
        rerr = f"invalid JSON: {exc}"
    if isinstance(route, dict):
        dist = route.get("distanceMeters", 0) or 0
        steps = route.get("steps") or route.get("maneuvers") or []
        elev = route.get("elevationProfile") or []
        disclaimer = str(route.get("disclaimer", ""))
        within = route.get("withinMapBounds")
        problems = []
        if dist <= 0:
            problems.append(f"distanceMeters={dist}")
        if len(steps) < 1:
            problems.append("no steps/maneuvers")
        if len(elev) < 2:
            problems.append("missing elevationProfile")
        if within is not True:
            problems.append(f"withinMapBounds={within!r}")
        if "MVUM" not in disclaimer:
            problems.append("missing MVUM disclaimer")
        details["routing"] = {
            "distanceMeters": dist,
            "steps": len(steps),
            "elevationSamples": len(elev),
            "withinMapBounds": within,
            "hasMVUMDisclaimer": "MVUM" in disclaimer,
            "ms": rms,
        }
        if not problems:
            record("routing", True, f"{dist / 1000.0:.2f} km, {len(steps)} steps, {len(elev)} elev pts, MVUM ok ({rms} ms)")
        else:
            record("routing", False, "route checks failed: " + ", ".join(problems))
    else:
        record("routing", False, f"/api/route invalid response: {rerr}")
else:
    record("routing", False, f"/api/route failed: {rerr or rst}")

# 7. Knowledge (Kiwix) + non-loopback LAN check
kiwix_url = services.get("KIWIX", "")
if not kiwix_url:
    record("knowledge_kiwix", False, "services.KIWIX missing from /api/library")
else:
    kp = urllib.parse.urlparse(kiwix_url)
    if remote_target and is_loopback_host(kp.hostname or ""):
        record(
            "knowledge_kiwix",
            False,
            f"advertised KIWIX URL {kiwix_url!r} uses loopback on a remote LAN target (set TALUS_KIWIX_URL to rig LAN IP)",
        )
    else:
        kst, _, kdata, kms, kerr = http_req(kiwix_url)
        if not kerr and kst == 200 and len(kdata) > 0:
            record("knowledge_kiwix", True, f"HTTP 200 from {kiwix_url} ({len(kdata)} B, {kms} ms)")
        else:
            record("knowledge_kiwix", False, f"{kiwix_url} failed: {kerr or kst}")

# 8. Martin companion tile server + non-loopback LAN check
martin_url = services.get("MARTIN", "")
if not martin_url:
    record("martin", False, "services.MARTIN missing from /api/library")
else:
    mp = urllib.parse.urlparse(martin_url)
    if remote_target and is_loopback_host(mp.hostname or ""):
        record(
            "martin",
            False,
            f"advertised MARTIN URL {martin_url!r} uses loopback on a remote LAN target (set TALUS_MARTIN_URL to rig LAN IP)",
        )
    else:
        martin_health = f"{mp.scheme}://{mp.netloc}/health"
        mst, _, mdata, mms, merr = http_req(martin_health)
        if not merr and mst == 200:
            record("martin", True, f"HTTP 200 from {martin_health} ({mms} ms)")
        else:
            record("martin", False, f"{martin_health} failed: {merr or mst}")

# 9. WAN isolation check
wan_probe = os.environ.get("TALUS_LAN_WAN_PROBE_ADDR", "1.1.1.1:443")
wan_host, _, wan_port_raw = wan_probe.rpartition(":")
wan_port = int(wan_port_raw) if wan_port_raw.isdigit() else 443
wan_reachable = False
try:
    with socket.create_connection((wan_host, wan_port), timeout=1.0):
        wan_reachable = True
except OSError:
    wan_reachable = False

wan_disconnected = not wan_reachable
if wan_disconnected:
    record("wan_isolation", True, f"WAN disconnected ({wan_probe} unreachable)")
elif allow_wan:
    record("wan_isolation", True, f"WAN reachable ({wan_probe}), allowed via --allow-wan (not a disconnected field sign-off)")
else:
    record("wan_isolation", False, f"WAN is reachable ({wan_probe}); disconnect LAN from WAN or pass --allow-wan for connected dry-run")

passed = sum(1 for c in checks if c["ok"])
failed = len(checks) - passed
overall = "PASS" if failed == 0 else "FAIL"

receipt = {
    "issue": "andrew-bierman/talus#2",
    "timestampUtc": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "clientHost": socket.gethostname(),
    "clientPlatform": f"{platform.system()} {platform.release()} ({platform.machine()})",
    "targetUrl": base_url,
    "remoteTarget": remote_target,
    "wanDisconnected": wan_disconnected,
    "overall": overall,
    "checksPassed": passed,
    "checksTotal": len(checks),
    "checks": checks,
    "details": details,
}

if output_file:
    parent = os.path.dirname(os.path.abspath(output_file))
    if parent:
        os.makedirs(parent, exist_ok=True)
    with open(output_file, "w", encoding="utf-8") as fh:
        json.dump(receipt, fh, indent=2, sort_keys=True)
        fh.write("\n")

if as_json:
    print(json.dumps(receipt, indent=2, sort_keys=True))
else:
    print(f"# Talus Second-Device LAN Verification ({overall})")
    print()
    print(f"- **Timestamp (UTC):** `{receipt['timestampUtc']}`")
    print(f"- **Client:** `{receipt['clientHost']}` (`{receipt['clientPlatform']}`)")
    print(f"- **Target Rig:** `{base_url}`")
    print(f"- **WAN Disconnected:** `{wan_disconnected}`")
    print(f"- **Result:** `{passed}/{len(checks)}` checks passed")
    print()
    print("| Check | Status | Detail |")
    print("| --- | --- | --- |")
    for c in checks:
        mark = "PASS" if c["ok"] else "FAIL"
        print(f"| `{c['name']}` | {mark} | {c['detail']} |")

sys.exit(0 if failed == 0 else 1)
PY
