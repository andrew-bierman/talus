#!/usr/bin/env bash
# Offline checks for scripts/field-power-thermal.sh against a fixture sysfs tree.
set -euo pipefail

script_dir=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
recipe="$script_dir/field-power-thermal.sh"

for tool in jq awk; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "Missing required tool on PATH: $tool" >&2
    exit 1
  fi
done

scratch=$(mktemp -d "${TMPDIR:-/tmp}/talus-power-test-XXXXXX")
trap 'rm -rf -- "$scratch"' EXIT

root="$scratch/sys"
mkdir -p "$root/class/power_supply/BAT0" "$root/class/hwmon/hwmon0" "$root/class/hwmon/hwmon1" "$root/class/thermal/thermal_zone0"
printf 'BAT0\n' > "$root/class/power_supply/BAT0/name"
printf '12000000\n' > "$root/class/power_supply/BAT0/power_now"
printf 'acpitz\n' > "$root/class/hwmon/hwmon0/name"
printf '55000\n' > "$root/class/hwmon/hwmon0/temp1_input"
printf 'temp1\n' > "$root/class/hwmon/hwmon0/temp1_label"
printf 'amdgpu\n' > "$root/class/hwmon/hwmon1/name"
printf '28000000\n' > "$root/class/hwmon/hwmon1/power1_input"
printf 'PPT\n' > "$root/class/hwmon/hwmon1/power1_label"
printf '70000\n' > "$root/class/thermal/thermal_zone0/temp"

"$recipe" --sysfs-root "$root" --duration 2 --interval 0 --label fixture --output "$scratch/receipt.json" >/dev/null

jq -e '.schemaVersion == 1 and .issue == "andrew-bierman/talus#3" and .target == "fixture"' "$scratch/receipt.json" >/dev/null
jq -e '.wallWatts == null' "$scratch/receipt.json" >/dev/null
jq -e '([.sources[] | select(.id == "power_supply/BAT0")] | length) == 1' "$scratch/receipt.json" >/dev/null
jq -e '(.sources[] | select(.id == "power_supply/BAT0") | .kind == "board-watts")' "$scratch/receipt.json" >/dev/null
jq -e '(.sources[] | select(.id == "power_supply/BAT0") | .unit == "W" and .min == 12 and .max == 12 and .samples == 2)' "$scratch/receipt.json" >/dev/null
jq -e '(.sources[] | select(.id == "hwmon/hwmon0/temp1") | .kind == "temperature" and .unit == "C" and .min == 55)' "$scratch/receipt.json" >/dev/null
jq -e '(.sources[] | select(.id == "hwmon/hwmon1/power1") | .kind == "board-watts" and .label == "amdgpu/PPT" and .min == 28)' "$scratch/receipt.json" >/dev/null
jq -e '(.sources[] | select(.id == "thermal/thermal_zone0") | .kind == "temperature" and .min == 70)' "$scratch/receipt.json" >/dev/null

# An externally metered wall draw is recorded next to, never instead of, board readings.
"$recipe" --sysfs-root "$root" --duration 1 --interval 0 --label fixture \
  --wall-watts 18.4 --wall-watts-source "Kill AWT" --output "$scratch/metered.json" >/dev/null
jq -e '.wallWatts.value == 18.4 and .wallWatts.source == "Kill AWT"' "$scratch/metered.json" >/dev/null
jq -e '([.sources[] | select(.kind == "board-watts")] | length) == 2' "$scratch/metered.json" >/dev/null

# A non-numeric meter reading is refused rather than recorded as a silent zero.
if "$recipe" --sysfs-root "$root" --duration 1 --interval 0 --wall-watts "about eighteen" >/dev/null 2>&1; then
  echo "A non-numeric wall-watts value was accepted" >&2
  exit 1
fi

echo "field-power-thermal.test.sh: power rail, thermal, metered and validation checks passed"
