#!/bin/sh
# Offline checks for scripts/demo.sh with stub curl and talus: the download goes
# to disk-backed scratch and is removed, and a missing binary stops the script
# before it downloads anything.
set -eu

script_dir=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
# shellcheck source=scripts/lib/tmpdir.sh
. "$script_dir/lib/tmpdir.sh"
tmp_base=$(talus_select_tmp_base 65536 0 "$(dirname "$script_dir")")
scratch=$(mktemp -d "$tmp_base/talus-demo-test.XXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
mkdir -p "$scratch/bin" "$scratch/user" "$scratch/run"

cat > "$scratch/bin/curl" <<'SH'
#!/bin/sh
while [ "$#" -gt 0 ]; do
  if [ "$1" = --output ]; then
    printf '%s\n' "$2" > "$DEMO_LOG"
    echo archive > "$2"
  fi
  shift
done
SH
# A bare mktemp means /tmp. Refuse it so this test never writes there either.
cat > "$scratch/bin/mktemp" <<SH
#!/bin/sh
[ "\$#" -gt 0 ] || { echo "mktemp was called without a template" >&2; exit 1; }
exec "$(command -v mktemp)" "\$@"
SH
chmod +x "$scratch/bin/curl" "$scratch/bin/mktemp"

run_demo() {
  (cd "$scratch/run" && unset TMPDIR XDG_CACHE_HOME && HOME="$scratch/user" DEMO_LOG="$scratch/log" \
    PATH="$scratch/bin:$PATH" sh "$script_dir/demo.sh" "$@")
}

if run_demo 2>/dev/null; then
  echo "demo.sh passed without a talus binary" >&2
  exit 1
fi
if [ -e "$scratch/log" ]; then
  echo "demo.sh downloaded the archive before checking for ./talus" >&2
  exit 1
fi

printf '#!/bin/sh\nexit 0\n' > "$scratch/run/talus"
chmod +x "$scratch/run/talus"
run_demo
archive=$(cat "$scratch/log")
case "$archive" in
  "$scratch/user/.cache/"*) ;;
  *)
    echo "demo.sh downloaded to $archive, want the cache directory" >&2
    exit 1
    ;;
esac
if [ -e "$archive" ]; then
  echo "demo.sh left its download behind: $archive" >&2
  exit 1
fi
run_demo --help | grep -q '^Usage: scripts/demo.sh'

echo "demo download test passed"
