#!/usr/bin/env bash
# Capture power draw and thermal readings for a field rig.
#
# Usage: scripts/field-power-thermal.sh [options]
#
# Options:
#   --output FILE        Write the JSON receipt to FILE (default: stdout only)
#   --duration SEC       Sampling window in seconds (default: 30)
#   --interval SEC       Sampling interval in seconds (default: 1)
#   --label TEXT         Name of the measured target (default: hostname)
#   --wall-watts VALUE   Wall-plug or 12V DC draw read from an external meter
#   --wall-watts-source TEXT
#                        How the metered draw was taken (for example "Kill AWT watt meter")
#   --sysfs-root DIR     Read the sysfs tree under DIR instead of /sys (for tests)
#   -h, --help           Show this help message
#
# Software can only read what the kernel exposes. A board, GPU or battery rail
# reading is NOT wall-plug watts: it excludes the CPU, storage, PSU conversion
# loss and peripherals. Every reading is therefore tagged with a kind:
#   wall-watts   measured with an external meter (--wall-watts)
#   board-watts  a power rail reported by the kernel
#   temperature  a sensor reading in degrees Celsius
# A receipt without a wall-watts entry states that no external meter was used.
set -euo pipefail

OUTPUT=""
DURATION=30
INTERVAL=1
LABEL="$(hostname 2>/dev/null || echo unknown)"
WALL_WATTS=""
WALL_WATTS_SOURCE=""
SYSFS_ROOT=/sys

usage() { sed -n '2,27p' "$0" | sed 's/^# \{0,1\}//'; }

while [ $# -gt 0 ]; do
  case "$1" in
    --output) OUTPUT="${2:?--output requires a file}"; shift 2 ;;
    --duration) DURATION="${2:?--duration requires seconds}"; shift 2 ;;
    --interval) INTERVAL="${2:?--interval requires seconds}"; shift 2 ;;
    --label) LABEL="${2:?--label requires text}"; shift 2 ;;
    --wall-watts) WALL_WATTS="${2:?--wall-watts requires a number}"; shift 2 ;;
    --wall-watts-source) WALL_WATTS_SOURCE="${2:?--wall-watts-source requires text}"; shift 2 ;;
    --sysfs-root) SYSFS_ROOT="${2:?--sysfs-root requires a directory}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

case "$WALL_WATTS" in
  "") ;;
  *[!0-9.]*) echo "--wall-watts must be a number" >&2; exit 2 ;;
esac

sample_dir=$(mktemp -d "${TMPDIR:-/tmp}/talus-power-XXXXXX")
trap 'rm -rf -- "$sample_dir"' EXIT

# Discover every readable sensor once, so a sensor that disappears mid-run
# cannot silently change what the receipt describes.
discover() {
  local power_root="$SYSFS_ROOT/class/power_supply"
  local hwmon_root="$SYSFS_ROOT/class/hwmon"
  local thermal_root="$SYSFS_ROOT/class/thermal"
  local dir name input base label
  if [ -d "$power_root" ]; then
    for dir in "$power_root"/*; do
      [ -r "$dir/power_now" ] || continue
      name=$(cat "$dir/name" 2>/dev/null || basename "$dir")
      echo "power_supply/$(basename "$dir")|$dir/power_now|board-watts|$name"
    done
  fi
  if [ -d "$hwmon_root" ]; then
    for dir in "$hwmon_root"/hwmon*; do
      [ -d "$dir" ] || continue
      name=$(cat "$dir/name" 2>/dev/null || basename "$dir")
      for input in "$dir"/power*_input; do
        [ -r "$input" ] || continue
        base=$(basename "$input" _input)
        label=$(cat "$dir/${base}_label" 2>/dev/null || printf '%s' "$base")
        echo "hwmon/$(basename "$dir")/$base|$input|board-watts|$name/$label"
      done
      for input in "$dir"/temp*_input; do
        [ -r "$input" ] || continue
        base=$(basename "$input" _input)
        label=$(cat "$dir/${base}_label" 2>/dev/null || printf '%s' "$base")
        echo "hwmon/$(basename "$dir")/$base|$input|temperature|$name/$label"
      done
    done
  fi
  if [ -d "$thermal_root" ]; then
    for dir in "$thermal_root"/thermal_zone*; do
      [ -r "$dir/temp" ] || continue
      echo "thermal/$(basename "$dir")|$dir/temp|temperature|$(basename "$dir")"
    done
  fi
}

discover > "$sample_dir/sources"

reads=0
while [ "$reads" -lt "$DURATION" ]; do
  while IFS='|' read -r id path kind label; do
    [ -n "$id" ] || continue
    value=$(cat "$path" 2>/dev/null || true)
    case "$value" in
      ""|*[!0-9]*) continue ;;
    esac
    # Kernel power rails report microwatts and sensors millidegrees Celsius.
    if [ "$kind" = "temperature" ]; then
      scaled=$(awk -v v="$value" 'BEGIN { printf "%.3f", v / 1000 }')
    else
      scaled=$(awk -v v="$value" 'BEGIN { printf "%.3f", v / 1000000 }')
    fi
    printf '%s %s\n' "$id" "$scaled" >> "$sample_dir/values"
  done < "$sample_dir/sources"
  reads=$((reads + 1))
  [ "$reads" -ge "$DURATION" ] || sleep "$INTERVAL"
done

wall_json=null
if [ -n "$WALL_WATTS" ]; then
  wall_json=$(jq -n --argjson v "$WALL_WATTS" --arg s "$WALL_WATTS_SOURCE" '{value: $v, source: (if $s == "" then null else $s end)}')
fi

# One tab-separated row per sensor: id, kind, unit, label, min, max, mean, samples.
: > "$sample_dir/stats"
while IFS='|' read -r id path kind label; do
  [ -n "$id" ] || continue
  stats=$(awk -v id="$id" '$1 == id { n++; s += $2; if (min == "" || $2 < min) min = $2; if ($2 > max) max = $2 } END { if (n == 0) exit 0; printf "%.3f %.3f %.3f %d", min, max, s / n, n }' "$sample_dir/values")
  [ -n "$stats" ] || continue
  read -r min max mean nsamp <<EOF
$stats
EOF
  unit=W
  [ "$kind" = "temperature" ] && unit=C
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$id" "$kind" "$unit" "$label" "$min" "$max" "$mean" "$nsamp" >> "$sample_dir/stats"
done < "$sample_dir/sources"

{
  printf '{\n'
  printf '  "schemaVersion": 1,\n'
  printf '  "issue": "andrew-bierman/talus#3",\n'
  printf '  "timestampUtc": "%s",\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  printf '  "target": %s,\n' "$(jq -n --arg v "$LABEL" '$v')"
  printf '  "sampleSeconds": %s,\n' "$DURATION"
  printf '  "wallWatts": %s,\n' "$wall_json"
  printf '  "sources": ['
  first=1
  while IFS=$'\t' read -r id kind unit label min max mean nsamp; do
    [ -n "$id" ] || continue
    [ "$first" -eq 1 ] || printf ','
    first=0
    printf '\n    {"id": %s, "kind": %s, "unit": %s, "label": %s, "samples": %s, "min": %s, "max": %s, "mean": %s}' \
      "$(jq -n --arg v "$id" '$v')" \
      "$(jq -n --arg v "$kind" '$v')" \
      "$(jq -n --arg v "$unit" '$v')" \
      "$(jq -n --arg v "$label" '$v')" \
      "$nsamp" "$min" "$max" "$mean"
  done < "$sample_dir/stats"
  printf '\n  ],\n'
  printf '  "note": "board-watts readings are kernel power rails, not wall-plug draw. Use --wall-watts for an externally metered value."\n'
  printf '}\n'
} > "$sample_dir/receipt.json"

if [ -n "$OUTPUT" ]; then
  mkdir -p "$(dirname "$OUTPUT")"
  cp "$sample_dir/receipt.json" "$OUTPUT"
fi
cat "$sample_dir/receipt.json"
