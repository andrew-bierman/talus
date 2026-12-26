#!/usr/bin/env bash
# Starts and stops one headless Android emulator. Source it for the functions, or run it:
#
#   emulator.sh start <avd> <port> <log> [boot-timeout]   prints the emulator's process id
#   emulator.sh stop <port> <pid>
#   emulator.sh free-port
#
# Needs ANDROID_HOME, and ANDROID_AVD_HOME when the AVDs live elsewhere.

pick_free_emu_port() {
  python3 - <<'PY'
import socket, sys
for port in range(5584, 5600, 2):
    s1 = socket.socket()
    s2 = socket.socket()
    try:
        s1.bind(("127.0.0.1", port))
        s2.bind(("127.0.0.1", port + 1))
        print(port)
        sys.exit(0)
    except OSError:
        pass
    finally:
        s1.close()
        s2.close()
raise SystemExit("ERROR: No free even emulator console port in 5584..5598.")
PY
}

stop_process_bounded() {
  local pid="$1"
  if [ -z "$pid" ] || ! kill -0 "$pid" 2>/dev/null; then
    return 0
  fi
  kill "$pid" 2>/dev/null || true
  local waited=0
  while [ "$waited" -lt 10 ] && kill -0 "$pid" 2>/dev/null; do
    sleep 1
    waited=$((waited + 1))
  done
  if kill -0 "$pid" 2>/dev/null; then
    kill -9 "$pid" 2>/dev/null || true
  fi
  wait "$pid" 2>/dev/null || true
}

# start_emulator <avd> <port> <log> [boot-timeout]
# Sets EMU_PID as soon as the process exists, so a caller's trap can stop a boot that fails.
start_emulator() {
  local avd="$1" port="$2" log="$3" boot_timeout="${4:-180}"
  local adb="$ANDROID_HOME/platform-tools/adb" serial="emulator-$2" waited=0 state=""
  "$adb" start-server >&2
  nice -n 10 "$ANDROID_HOME/emulator/emulator" -avd "$avd" -port "$port" \
    -no-window -no-audio -no-boot-anim -no-metrics -no-snapshot \
    -gpu swiftshader_indirect \
    >"$log" 2>&1 &
  EMU_PID=$!
  while [ "$state" != "1" ]; do
    if ! kill -0 "$EMU_PID" 2>/dev/null; then
      echo "ERROR: Android emulator exited prematurely before boot completed:" >&2
      tail -n 60 "$log" >&2 || true
      return 1
    fi
    if [ "$waited" -ge "$boot_timeout" ]; then
      echo "ERROR: Timed out after ${boot_timeout}s waiting for $serial to boot:" >&2
      tail -n 60 "$log" >&2 || true
      return 1
    fi
    sleep 2
    waited=$((waited + 2))
    state="$("$adb" -s "$serial" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r\n' || true)"
  done
  waited=0
  until "$adb" -s "$serial" shell pm path android >/dev/null 2>&1; do
    if [ "$waited" -ge 120 ]; then
      echo "ERROR: package manager not ready after boot" >&2
      return 1
    fi
    sleep 2
    waited=$((waited + 2))
  done
}

# stop_emulator <port> <pid>
stop_emulator() {
  local port="$1" pid="$2" waited=0
  "$ANDROID_HOME/platform-tools/adb" -s "emulator-$port" emu kill >/dev/null 2>&1 || true
  while [ "$waited" -lt 10 ] && [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; do
    sleep 1
    waited=$((waited + 1))
  done
  stop_process_bounded "$pid"
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  set -euo pipefail
  command="${1:-}"
  shift || true
  case "$command" in
    start)
      EMU_PID=""
      if ! start_emulator "$@"; then
        stop_emulator "$2" "$EMU_PID"
        exit 1
      fi
      echo "$EMU_PID"
      ;;
    stop) stop_emulator "$@" ;;
    free-port) pick_free_emu_port ;;
    *)
      sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//' >&2
      exit 2
      ;;
  esac
fi
