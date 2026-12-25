#!/usr/bin/env bash
# Offline checks for the gate runner in scripts/check-local.sh, using a scratch
# repository and stub tools: a failing early command must fail its gate, an
# unknown gate must be refused, a skip must stay a skip, servers a gate started
# must stop with it, and shared data must be found in a main worktree whose
# path contains a space. Also checks that lib/tmpdir.sh refuses RAM-backed mounts.
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/lib/tmpdir.sh
. "$script_dir/lib/tmpdir.sh"
tmp_base="$(talus_select_tmp_base 65536 52 "$(dirname "$script_dir")")"
scratch="$(mktemp -d "$tmp_base/talus-check-test.XXXXXX")"
trap 'rm -rf -- "$scratch"' EXIT

fail() {
  echo "check-local.test.sh: $1" >&2
  [ ! -f "$scratch/log" ] || cat "$scratch/log" >&2
  exit 1
}

repo="$scratch/main repo"
linked="$scratch/linked"
bin="$scratch/bin"
mkdir -p "$repo/scripts/lib" "$repo/ui/vendor/glyphs/Noto Sans Regular" "$bin" "$scratch/user"
cp "$script_dir/check-local.sh" "$repo/scripts/"
cp "$script_dir/lib/tmpdir.sh" "$repo/scripts/lib/"
: > "$repo/ui/vendor/maplibre-gl.mjs"
: > "$repo/ui/vendor/glyphs/Noto Sans Regular/0-255.pbf"
git -C "$repo" init -q
git -C "$repo" add -A
git -C "$repo" -c user.name=Test -c user.email=test@example.org -c commit.gpgsign=false commit -qm fixture
git -C "$repo" worktree add -q "$linked"

run_check() { # directory, then check-local.sh arguments
  local dir="$1"
  shift
  (cd "$dir" && HOME="$scratch/user" TMPDIR="$tmp_base" PATH="$bin:$PATH" bash scripts/check-local.sh "$@") > "$scratch/log" 2>&1
}

# go vet fails and go test passes: the gate must fail.
cat > "$bin/go" <<'SH'
#!/bin/sh
[ "$1" != vet ]
SH
chmod +x "$bin/go"
if run_check "$repo" --only go-suite; then
  fail "a failing go vet was hidden by a passing go test"
fi
grep -q '^FAIL .*go-suite' "$scratch/log" || fail "the failing gate was not reported"

printf '#!/bin/sh\nexit 0\n' > "$bin/go"
run_check "$repo" --only go-suite || fail "a passing gate failed"
grep -q '^PASS .*go-suite' "$scratch/log" || fail "the passing gate was not reported"

for bad in go-sute ""; do
  rc=0
  run_check "$repo" --only "$bad" || rc=$?
  [ "$rc" -eq 2 ] || fail "--only '$bad' exited $rc, want 2"
done
rc=0
run_check "$repo" --only || rc=$?
[ "$rc" -eq 2 ] || fail "--only without a value exited $rc, want 2"

# Every listed gate must exist, and every gate must be listed.
listed="$(sed -n 's/^GATES="\(.*\)"$/\1/p' "$script_dir/check-local.sh" | tr ' ' '\n')"
defined="$(sed -n 's/^run_gate "\([a-z-]*\)".*/\1/p' "$script_dir/check-local.sh")"
[ -n "$listed" ] && [ "$listed" = "$defined" ] || fail "GATES does not match the run_gate calls"

# Without Compose the gate skips. With the plugin in the main worktree it runs.
printf '#!/bin/sh\nexit 1\n' > "$bin/docker"
chmod +x "$bin/docker"
run_check "$linked" --only docker-compose || fail "a skipped gate failed the run"
grep -q '^SKIP .*docker-compose' "$scratch/log" || fail "a missing prerequisite was not a skip"
plugin="$repo/.local-tmp/toolchains/docker/cli-plugins/docker-compose"
mkdir -p "$(dirname "$plugin")"
printf '#!/bin/sh\nexit 0\n' > "$plugin"
chmod +x "$plugin"
run_check "$linked" --only docker-compose || fail "the shared Compose plugin gate failed"
grep -q '^PASS .*docker-compose' "$scratch/log" || fail "a main worktree path with a space was not found"

# A gate that dies after starting a server must stop it, even if it ignores SIGTERM.
sed -i.bak "s|^run_gate \"repo-hygiene\".*|gate_leak() { (trap '' TERM; exec sleep 60) \& BG_PIDS+=(\"\$!\"); sleep 0.5; echo \"\$!\" > '$scratch/server.pid'; false; }\n&|; s|gate_repo_hygiene\$|gate_leak|" "$repo/scripts/check-local.sh"
SECONDS=0
if run_check "$repo" --only repo-hygiene; then
  fail "a gate that died was reported as passing"
fi
[ "$SECONDS" -lt 45 ] || fail "the run waited for a server that ignores SIGTERM"
server_pid="$(cat "$scratch/server.pid")"
if kill -0 "$server_pid" 2>/dev/null; then
  kill -9 "$server_pid"
  fail "a failed gate left its server running"
fi

# lib/tmpdir.sh skips a RAM-backed candidate that is not called /tmp.
cat > "$bin/df" <<'SH'
#!/bin/sh
for path in "$@"; do :; done
case "$path" in
  */ram) source=tmpfs ;;
  *) source=/dev/disk ;;
esac
printf 'Filesystem 1024-blocks Used Available Capacity Mounted\n%s 9999999 1 9999998 1%% /\n' "$source"
SH
chmod +x "$bin/df"
picked="$(PATH="$bin:$PATH" TMPDIR="$scratch/ram" XDG_CACHE_HOME="$scratch/disk" talus_select_tmp_base 1024 0)"
[ "$picked" = "$scratch/disk" ] || fail "RAM-backed scratch was selected: $picked"

echo "check-local runner test passed"
