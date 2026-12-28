#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRIPT="$REPO_ROOT/scripts/lan-client-verify.sh"

bash -n "$SCRIPT"

# shellcheck source=scripts/lib/tmpdir.sh
. "$REPO_ROOT/scripts/lib/tmpdir.sh"
TMP_BASE="$(talus_select_tmp_base 10240 80 "$REPO_ROOT")"
WORK="$(mktemp -d "$TMP_BASE/lan-verify.XXXXXX")"
trap 'kill "${MOCK_PID:-}" 2>/dev/null || true; rm -rf "$WORK"' EXIT

# 1. --help exits 0 and missing --url exits 2.
"$SCRIPT" --help >/dev/null
set +e
"$SCRIPT" >/dev/null 2>&1
rc=$?
set -e
[ "$rc" -eq 2 ] || { echo "FAIL: missing --url exited $rc, want 2" >&2; exit 1; }

# Start a self-contained stdlib mock Talus + Kiwix + Martin server on loopback.
PORT_FILE="$WORK/port"
MODE_FILE="$WORK/mode"
echo "ok" > "$MODE_FILE"

python3 - "$PORT_FILE" "$MODE_FILE" <<'PY' &
import http.server
import json
import sys

port_file, mode_file = sys.argv[1], sys.argv[2]

class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def mode(self):
        with open(mode_file, "r", encoding="utf-8") as fh:
            return fh.read().strip()

    def send_json(self, code, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        port = self.server.server_port
        mode = self.mode()
        if self.path == "/health":
            return self.send_json(200, {"status": "ready"})
        if self.path == "/api/discovery":
            return self.send_json(200, {"name": "talus", "port": port, "mdns": "talus.local"})
        if self.path == "/api/capabilities":
            caps = {k: {"state": "ready"} for k in ("basemap", "terrain", "imagery", "overlays", "search", "routing", "martin", "kiwix", "tripPack")}
            if mode == "bad_cap":
                caps["terrain"] = {"state": "unavailable"}
            return self.send_json(200, {"capabilities": caps})
        if self.path == "/api/library":
            return self.send_json(200, {
                "entries": [
                    {"id": "a" * 64, "title": "Leadville basemap", "role": "basemap", "format": "pmtiles", "vintage": "2026-11-29", "bytes": 1000},
                    {"id": "b" * 64, "title": "Leadville hillshade", "role": "terrain", "format": "pmtiles", "vintage": "2026-11-12", "bytes": 2000},
                    {"id": "c" * 64, "title": "Leadville NAIP 2023", "role": "imagery", "format": "pmtiles", "vintage": "2023-09-07", "bytes": 3000},
                ],
                "unavailable": [],
                "services": {
                    "KIWIX": f"http://127.0.0.1:{port}/kiwix/leadville",
                    "MARTIN": f"http://127.0.0.1:{port}/catalog",
                },
            })
        if self.path.startswith("/archives/"):
            data = (b"NOTMAGIC" if mode == "bad_pmtiles" else b"PMTiles\x03") + (b"\x00" * 119)
            self.send_response(206)
            self.send_header("Content-Type", "application/vnd.pmtiles")
            self.send_header("Content-Range", "bytes 0-126/1024")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        if self.path.startswith("/api/search"):
            results = [] if mode == "empty_search" else [{"name": "Leadville", "category": "place", "longitude": -106.2925, "latitude": 39.2508, "inBounds": True}]
            return self.send_json(200, {"query": "Leadville", "results": results, "count": len(results)})
        if self.path.startswith("/kiwix/"):
            body = b"<html><body>Leadville Wikivoyage</body></html>"
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        self.send_response(404)
        self.end_headers()

    def do_POST(self):
        mode = self.mode()
        length = int(self.headers.get("Content-Length", "0"))
        if length:
            self.rfile.read(length)
        if self.path == "/api/route":
            disclaimer = "General route note." if mode == "no_mvum" else "Does not apply USFS MVUM designations."
            return self.send_json(200, {
                "distanceMeters": 16420,
                "steps": [{"instruction": "Head west"}],
                "elevationProfile": [{"distanceMeters": 0, "elevationMeters": 3094}, {"distanceMeters": 16420, "elevationMeters": 2980}],
                "withinMapBounds": True,
                "disclaimer": disclaimer,
            })
        self.send_response(404)
        self.end_headers()

srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
with open(port_file, "w", encoding="utf-8") as fh:
    fh.write(str(srv.server_port))
srv.serve_forever()
PY
MOCK_PID=$!

for _ in $(seq 1 50); do
  [ -s "$PORT_FILE" ] && break
  sleep 0.05
done
PORT="$(cat "$PORT_FILE")"
URL="http://127.0.0.1:$PORT"

# 2. Happy path (WAN unreachable -> PASS + valid JSON receipt file).
RECEIPT="$WORK/receipt.json"
TALUS_LAN_WAN_PROBE_ADDR="127.0.0.1:1" \
  "$SCRIPT" --url "$URL" --output "$RECEIPT" >/dev/null

python3 - "$RECEIPT" <<'PY'
import json, sys
r = json.load(open(sys.argv[1], encoding="utf-8"))
assert r["overall"] == "PASS", r
assert r["wanDisconnected"] is True, r
assert r["checksPassed"] == r["checksTotal"] == 10, r
PY

# 3. WAN reachable without --allow-wan fails; with --allow-wan passes with wanDisconnected=false.
set +e
OUT="$(TALUS_LAN_WAN_PROBE_ADDR="127.0.0.1:$PORT" "$SCRIPT" --url "$URL" --json 2>&1)"
rc=$?
set -e
[ "$rc" -eq 1 ] || { echo "FAIL: WAN-reachable without --allow-wan exited $rc, want 1" >&2; exit 1; }
echo "$OUT" | grep -q '"wanDisconnected": false'

OUT_ALLOW="$(TALUS_LAN_WAN_PROBE_ADDR="127.0.0.1:$PORT" "$SCRIPT" --url "$URL" --allow-wan --json)"
echo "$OUT_ALLOW" | grep -q '"overall": "PASS"'
echo "$OUT_ALLOW" | grep -q '"wanDisconnected": false'

# 4. Remote target flags loopback KIWIX/MARTIN leak.
set +e
OUT_REMOTE="$(TALUS_LAN_WAN_PROBE_ADDR="127.0.0.1:1" TALUS_LAN_TREAT_AS_REMOTE=1 "$SCRIPT" --url "$URL" --json 2>&1)"
rc=$?
set -e
[ "$rc" -eq 1 ] || { echo "FAIL: loopback leak on remote target exited $rc, want 1" >&2; exit 1; }
echo "$OUT_REMOTE" | grep -q 'TALUS_KIWIX_URL'
echo "$OUT_REMOTE" | grep -q 'TALUS_MARTIN_URL'

# 5. Fault injections each fail cleanly.
for fault in bad_cap bad_pmtiles empty_search no_mvum; do
  echo "$fault" > "$MODE_FILE"
  set +e
  TALUS_LAN_WAN_PROBE_ADDR="127.0.0.1:1" "$SCRIPT" --url "$URL" --json >/dev/null 2>&1
  rc=$?
  set -e
  [ "$rc" -eq 1 ] || { echo "FAIL: fault $fault exited $rc, want 1" >&2; exit 1; }
done

echo "PASS: lan-client-verify tests"
