#!/bin/sh
# Offline checks for scripts/photon-region.sh. A tiny Photon-style dump must
# keep the header and in-state places, drop the other fixtures below, refuse a
# truncated archive, and refuse a listener that is not the Photon process.
set -eu

script_dir=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
recipe=$script_dir/photon-region.sh
repo_root=$(dirname "$script_dir")
# shellcheck source=scripts/lib/tmpdir.sh
. "$script_dir/lib/tmpdir.sh"
tmp_base=$(talus_select_tmp_base 65536 52 "$repo_root")
scratch=$(mktemp -d "$tmp_base/.photon-test-XXXXXX")
helper_pids=""
cleanup() {
  for pid in $helper_pids; do
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  done
  rm -rf -- "$scratch"
}
trap cleanup EXIT

place() { # id lon lat state-fragment
  printf ' {"type":"Place","content":[{"place_id":"%s","name":{"name":"P%s"},"centroid":[%s,%s]%s}]}\n' "$1" "$1" "$2" "$3" "$4"
}

# Line 3 is a place the bbox drops. Treating three leading lines as a header
# would keep it. "Colorado Springs" only starts with the state name.
{
  printf '{"type":"NominatimDumpFile","content":{"version":"0.1.0","database_version":"1.0.0-4"}}\n'
  printf ' {"type":"CountryInfo","content":[{"country_code":"us","name":{"name":"United States"}}]}\n'
  place 4 -104.8 41.3 ',"address":{"state":"Colorado"}'            # dropped: centroid in Wyoming
  place 1 -106.2925 39.2508 ',"address":{"state":"Colorado"}'      # kept: Leadville
  place 2 -105.9 39.1 ''                                           # kept: no state in address
  place 3 -104.99 39.74 ',"address":{"state":"Colorado","city":"Denver"}' # kept
  place 5 -111.9 40.7 ',"address":{"state":"Colorado"}'            # dropped: centroid in Utah
  place 6 -108.0 40.9 ',"address":{"state":"Utah"}'                # dropped: names Utah
  place 7 -97.0 38.0 ''                                            # dropped: Kansas
  place 8 -105.5 38.8 ',"address":{"state":"Colorado Springs"}'    # dropped: not the state
} > "$scratch/dump.jsonl"
zstd -q -c "$scratch/dump.jsonl" > "$scratch/dump.jsonl.zst"

# A complete first frame followed by a cut second frame. zstd writes the first
# frame, reports a read error, and exits non-zero. The places in that frame are
# enough to pass the minimum, so a recipe that ignores zstd's status still exits 0.
zstd -q -c "$scratch/dump.jsonl" > "$scratch/frame1.zst"
frame2_src=$scratch/frame2.jsonl
i=0
while [ "$i" -lt 40 ]; do
  place 9 -106.2 39.2 ',"address":{"state":"Colorado"}' >> "$frame2_src"
  i=$((i + 1))
done
zstd -q -c "$frame2_src" > "$scratch/frame2.zst"
frame1_bytes=$(wc -c < "$scratch/frame1.zst" | tr -d ' ')
frame2_bytes=$(wc -c < "$scratch/frame2.zst" | tr -d ' ')
dd if="$scratch/frame1.zst" of="$scratch/trunc.zst" bs="$frame1_bytes" count=1 status=none
dd if="$scratch/frame2.zst" bs=1 count=$((frame2_bytes * 60 / 100)) status=none >> "$scratch/trunc.zst"
if PHOTON_FILTER_ONLY=1 PHOTON_MIN_PLACES=1 "$recipe" "$scratch/trunc.zst" /nonexistent.jar "$scratch/trunc-out"; then
  echo "A truncated archive was accepted" >&2
  exit 1
fi
test ! -e "$scratch/trunc-out"

PHOTON_FILTER_ONLY=1 PHOTON_MIN_PLACES=1 "$recipe" "$scratch/dump.jsonl.zst" /nonexistent.jar "$scratch/out"
got=$(sed -n '3,$p' "$scratch/out/colorado.jsonl" | grep -o '"place_id":"[0-9]*"' | tr -d '"place_id:' | paste -sd, -)
if [ "$got" != "1,2,3" ]; then
  echo "Colorado filter kept places '$got', want 1,2,3" >&2
  exit 1
fi
if ! sed -n 1p "$scratch/out/colorado.jsonl" | grep -q '"type":"NominatimDumpFile"' ||
  ! sed -n 2p "$scratch/out/colorado.jsonl" | grep -q '"type":"CountryInfo"'; then
  echo "Dump header lines were not kept" >&2
  exit 1
fi
if [ ! -f "$scratch/out/photon-trial.json" ]; then
  echo "Filter did not record the place count" >&2
  exit 1
fi
reported=$(jq -r '.places' "$scratch/out/photon-trial.json")
data_lines=$(awk 'NR > 2' "$scratch/out/colorado.jsonl" | wc -l | tr -d ' ')
if [ "$reported" != "$data_lines" ]; then
  echo "Recorded $reported Colorado places, the extract has $data_lines" >&2
  exit 1
fi

if PHOTON_FILTER_ONLY=1 "$recipe" "$scratch/dump.jsonl.zst" /nonexistent.jar "$scratch/under" 2>/dev/null; then
  echo "A dump with too few Colorado places was accepted" >&2
  exit 1
fi
if PHOTON_FILTER_ONLY=1 PHOTON_MIN_PLACES=1 "$recipe" "$scratch/dump.jsonl.zst" /nonexistent.jar "$scratch/out" 2>/dev/null; then
  echo "An existing output directory was accepted" >&2
  exit 1
fi

if ! command -v python3 >/dev/null 2>&1; then
  echo "python3 is required to check the Photon readiness poll" >&2
  exit 1
fi

free_port() {
  python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()'
}

cat > "$scratch/status_server.py" <<'PY'
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        body = b'{"name":"Foreign"}'
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    def log_message(self, format, *args):
        return

port = int(sys.argv[1])
ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
PY

mkdir -p "$scratch/bin"
cat > "$scratch/bin/java-sleep" <<'EOF'
#!/bin/sh
mode=
data_dir=
prev=
for arg in "$@"; do
  case $prev in
    -data-dir) data_dir=$arg ;;
  esac
  case $arg in
    import|serve) mode=$arg ;;
  esac
  prev=$arg
done
if [ "$mode" = import ]; then
  mkdir -p "$data_dir/photon_data"
  exit 0
fi
if [ "$mode" = serve ]; then
  sleep 60
  exit 0
fi
exit 1
EOF
chmod +x "$scratch/bin/java-sleep"

cat > "$scratch/bin/java-serve" <<'EOF'
#!/bin/sh
mode=
data_dir=
port=
prev=
for arg in "$@"; do
  case $prev in
    -data-dir) data_dir=$arg ;;
    -listen-port) port=$arg ;;
  esac
  case $arg in
    import|serve) mode=$arg ;;
  esac
  prev=$arg
done
if [ "$mode" = import ]; then
  mkdir -p "$data_dir/photon_data"
  exit 0
fi
if [ "$mode" = serve ]; then
  exec python3 "$PHOTON_TEST_SERVER" "$port"
fi
exit 1
EOF
chmod +x "$scratch/bin/java-serve"

mkdir -p "$scratch/bin-mv"
cat > "$scratch/bin-mv/mv" <<'EOF'
#!/bin/sh
if [ "$1" = "-T" ] && [ "$2" = "--no-clobber" ] && [ -d "$3" ] && [ -f "$3/photon-trial.json" ]; then
  mkdir -p "$4"
fi
exec /usr/bin/mv "$@"
EOF
chmod +x "$scratch/bin-mv/mv"

foreign_port=$(free_port)
python3 "$scratch/status_server.py" "$foreign_port" &
helper_pids="$helper_pids $!"
ready=0
i=0
while [ "$i" -lt 50 ]; do
  if curl -fsS "http://127.0.0.1:$foreign_port/status" >/dev/null 2>&1; then
    ready=1
    break
  fi
  i=$((i + 1))
  sleep 0.05
done
if [ "$ready" -ne 1 ]; then
  echo "Test listener did not start" >&2
  exit 1
fi
ln -sfn java-sleep "$scratch/bin/java"
set +e
PATH="$scratch/bin:$PATH" timeout 25 env PHOTON_MIN_PLACES=1 PHOTON_PORT="$foreign_port" \
  "$recipe" "$scratch/dump.jsonl.zst" /nonexistent.jar "$scratch/foreign-out"
foreign_status=$?
set -e
if [ "$foreign_status" -eq 0 ] || [ "$foreign_status" -eq 124 ]; then
  echo "A listener that is not the Photon process was accepted (exit $foreign_status)" >&2
  exit 1
fi
test ! -e "$scratch/foreign-out"

ln -sfn java-serve "$scratch/bin/java"
set +e
PATH="$scratch/bin-mv:$scratch/bin:$PATH" timeout 25 env PHOTON_MIN_PLACES=1 PHOTON_PORT="$(free_port)" \
  PHOTON_TEST_SERVER="$scratch/status_server.py" \
  "$recipe" "$scratch/dump.jsonl.zst" /nonexistent.jar "$scratch/clobber-out"
clobber_status=$?
set -e
if [ "$clobber_status" -eq 0 ] || [ "$clobber_status" -eq 124 ]; then
  echo "Publishing over an output that appeared at the end was accepted (exit $clobber_status)" >&2
  exit 1
fi
test ! -e "$scratch/clobber-out/photon-trial.json"
test -z "$(find "$scratch" -mindepth 1 -maxdepth 1 -name '.photon-*' -print -quit)"

echo "photon-region filter test passed"
